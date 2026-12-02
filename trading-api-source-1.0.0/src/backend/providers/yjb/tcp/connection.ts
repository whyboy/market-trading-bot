import { connect, getCACertificates, type TLSSocket } from "node:tls";
import { observeTcpSocket } from "../../../runtime/tcp-lifecycle";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeEnvelope,
  encodeTable,
  frame,
  FrameDecoder,
  parseEnvelope,
  parseTables,
  type Envelope,
  type Table,
} from "../protocol";

export const SERVER_NAME = "itrade.yongjinbao.com.cn";
export const OPERATIONS = {
  configuration: [130, 1001],
  login: [103, 200],
  keepAlive: [103, 303],
  funds: [103, 30003],
  available: [103, 30004],
  positions: [103, 403],
  shareholders: [103, 407],
  security: [103, 105],
  buyable: [103, 301],
  sellable: [103, 300],
  orders: [103, 401],
  submitOrder: [103, 302],
  cancelOrder: [103, 304],
  cancelBeijingOrder: [103, 334],
  systemTime: [103, 100],
  trades: [103, 402],
  queryService: [519, 1000],
  bankCards: [103, 9601],
  bankAccounts: [103, 9609],
  bankFunds: [103, 32519],
  bankBalance: [103, 61502],
  bankTransfer: [103, 500],
  bankReceipt: [103, 501],
} as const;
export type Operation = keyof typeof OPERATIONS;
export class BrokerFailure extends Error {
  constructor(
    message: string,
    readonly outcomeUnknown = false,
    readonly connectionLost = false,
  ) {
    super(message);
  }
}
export class BrokerRejection extends BrokerFailure {}
export class BrokerSessionExpired extends BrokerRejection {}
// Confirmed by the broker's 330030 expiry response and the unauthenticated 9006 response.
// Generic -61 / -17 errors do not establish that authentication expired.
export function sessionExpiredCode(value: unknown) {
  return value === "330030" || value === "9006";
}
function rejectionDetail(value: unknown, request: Record<string, string>) {
  if (typeof value !== "string") return "";
  let message = [...value]
    .map((character) =>
      character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127 ? " " : character,
    )
    .join("")
    .trim();
  // Keep the broker's explanation, but never expose echoed credentials or account identifiers.
  const secrets = Object.entries(request)
    .filter(
      ([key, secret]) =>
        secret.length >= 4 &&
        /password|token|account|client_id|usercode|userparam|session|sysnode|station|mobile_uuid/i.test(
          key,
        ),
    )
    .map(([, secret]) => secret)
    .sort((left, right) => right.length - left.length);
  for (const secret of secrets) message = message.replaceAll(secret, "***");
  // Preserve business error codes and YYYYMMDD dates; exact account/token echoes were removed above.
  return message.replace(/\b(?:\d{9,}|[A-Za-z0-9_+/=-]{24,})\b/g, "***").slice(0, 320);
}

export function checkedTables(response: Envelope, request?: Record<string, string>): Table[] {
  const tables = Buffer.isBuffer(response["8"]) ? parseTables(response["8"]) : [];
  const values = [
    response["7"],
    response["19"],
    ...tables.flatMap((table) => table.rows.flatMap((row) => [row.error_no, row.error_no_src])),
  ];
  const failure = values.find((value) => value !== undefined && value !== "" && value !== "0");
  if (failure !== undefined) {
    const expired = values.some(sessionExpiredCode);
    // A receipt and an error in the same response do not prove non-acceptance.
    if (
      tables.some((table) =>
        table.rows.some(
          (row) =>
            typeof row.entrust_no === "string" && row.entrust_no !== "" && row.entrust_no !== "0",
        ),
      )
    )
      throw expired
        ? new BrokerSessionExpired("券商会话已失效，响应同时包含委托编号与错误，需核对委托。", true)
        : new BrokerFailure("券商响应同时包含委托编号与错误，需核对委托。", true);
    if (typeof failure !== "string" || !/^-?\d{1,12}$/.test(failure))
      throw new BrokerFailure("券商错误码 未知，无法确认请求结果。", true);
    const detail = request
      ? [...tables.flatMap((table) => table.rows.map((row) => row.error_info)), response["20"]]
          .map((value) => rejectionDetail(value, request))
          .find(Boolean)
      : undefined;
    const codes = [
      ...new Set(
        values.filter(
          (value) => typeof value === "string" && /^-?\d{1,12}$/.test(value) && value !== "0",
        ),
      ),
    ];
    const message = `${detail || "券商拒绝请求"}（错误码 ${codes.join(" / ")}）。`;
    throw expired ? new BrokerSessionExpired(message) : new BrokerRejection(message);
  }
  return tables;
}
export interface BrokerTransport {
  onClose?: (error: BrokerFailure) => void;
  readonly localAddress: string;
  readonly open: boolean;
  request(action: Operation, row: Record<string, string>, signal: AbortSignal): Promise<Table[]>;
  close(): void;
}
function loadIntermediateCert(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.TRADING_API_RESOURCE_ROOT,
    resolve(here, "../../../../resources"),
    resolve(here, "../../../../../resources"),
    resolve(here, "../../resources"),
  ].filter((root): root is string => typeof root === "string" && root.length > 0);
  for (const root of candidates) {
    const file = resolve(root, "yjb", "wotrus-intermediate.pem");
    try {
      return readFileSync(file, "utf8");
    } catch {
      continue;
    }
  }
  throw new BrokerFailure("未找到券商 TLS 中间证书 resources/yjb/wotrus-intermediate.pem。");
}

export class BrokerConnection implements BrokerTransport {
  onClose?: (error: BrokerFailure) => void;
  private closed = false;
  private registered = false;
  private heartbeatTimer?: ReturnType<typeof setTimeout>;
  private receiveTimer?: ReturnType<typeof setTimeout>;
  private decoder = new FrameDecoder();
  private sequence = 1;
  private metadata: Record<string, string> = {};
  private pending = new Map<
    string,
    {
      group: string;
      id: string;
      sequence: string;
      ignored: number;
      resolve: (data: Envelope) => void;
      reject: (error: Error) => void;
    }
  >();
  get localAddress() {
    return this.socket.localAddress ?? "NA";
  }
  get open() {
    return !this.closed && !this.socket.destroyed;
  }
  private constructor(private readonly socket: TLSSocket) {
    socket.on("data", (data: Buffer) => {
      if (this.closed) return;
      if (data.length) this.watchReceive();
      try {
        for (const body of this.decoder.feed(data)) {
          const response = parseEnvelope(body),
            pending =
              this.pending.get(String(response["11"])) ??
              ((response["4"] ?? "0") === "0" && response["5"] === "32"
                ? this.pending.get("1")
                : undefined);
          // NetworkService consumes 0/33 independently of business request correlation.
          // It carries neither a business sequence nor a PackV2 table.
          if ((response["4"] ?? "0") === "0" && response["5"] === "33") continue;
          if (!pending) continue;
          // The gateway's 0/32 reply omits sequence and group. Business replies do not.
          const registration = pending.group === "0" && pending.id === "32";
          if (
            (!registration && response["11"] !== pending.sequence) ||
            (response["4"] ?? "0") !== pending.group ||
            response["5"] !== pending.id
          ) {
            if (++pending.ignored > 16) throw new BrokerFailure("券商未返回匹配的业务响应。");
            continue;
          }
          if (Buffer.isBuffer(response["69"])) {
            const metadata = parseEnvelope(response["69"]);
            for (const key of ["vtk", "markid"])
              if (typeof metadata[key] === "string") this.metadata[key] = metadata[key];
          }
          pending.resolve(response);
        }
      } catch {
        this.fail("国金证券报文解析失败，连接已关闭。");
      }
    });
    socket.on("error", () => this.fail("券商网络连接失败。", true));
    socket.on("close", () => this.fail("券商连接已断开。", true));
  }
  static async connect(host: string, port: number, signal: AbortSignal): Promise<BrokerConnection> {
    signal.throwIfAborted();
    const intermediate = loadIntermediateCert();
    const socket = connect({
      host,
      port,
      servername: SERVER_NAME,
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      maxVersion: "TLSv1.2",
      allowPartialTrustChain: false,
      ca: [...getCACertificates("default"), intermediate],
    });
    socket.setNoDelay(true);
    observeTcpSocket(socket, "guojin", "secureConnect");
    const connection = new BrokerConnection(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        const done = (error?: Error) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          socket.off("secureConnect", ready);
          socket.off("error", failed);
          socket.off("close", failed);
          if (error) reject(error);
          else resolve();
        };
        const abort = () => done(new BrokerFailure("券商连接已取消。"));
        const failed = () => done(new BrokerFailure("无法建立经过证书验证的券商 TLS 连接。"));
        const ready = () => done();
        const timer = setTimeout(failed, 8000);
        signal.addEventListener("abort", abort, { once: true });
        socket.once("secureConnect", ready);
        socket.once("error", failed);
        socket.once("close", failed);
      });
      const response = await connection.exchange(
        {
          "11": "1",
          "13": "8",
          "5": "32",
          "3": "2",
          "57": "1",
          "31": "or0x9LDq+tvEFUvD+LXstm3sMla/DorT1G57wiMbcvlF2/FxhWkxBwklFRRh",
          "30": "gjzq",
          "73": "32",
          "75": "1",
          "77": "1",
          "4": "0",
          "46": "0",
          "61": "-1",
        },
        {},
        signal,
      );
      checkedTables(response);
      connection.registered = true;
      connection.scheduleHeartbeat();
      connection.watchReceive();
      return connection;
    } catch (error) {
      connection.close();
      throw error;
    }
  }
  async request(action: Operation, row: Record<string, string>, signal: AbortSignal) {
    if (!Object.hasOwn(OPERATIONS, action)) throw new BrokerFailure("未实现的券商业务接口。");
    const [group, id] = OPERATIONS[action];
    try {
      return checkedTables(
        await this.exchange(
          {
            "11": String(++this.sequence),
            "13": "8",
            "4": String(group),
            "5": String(id),
            "46": "0",
            "61": "-1",
          },
          row,
          signal,
        ),
        row,
      );
    } catch (error) {
      if (error instanceof BrokerSessionExpired)
        throw new BrokerSessionExpired(
          `命令 ${group}/${id}：${error.message}`,
          error.outcomeUnknown,
        );
      if (error instanceof BrokerRejection)
        throw new BrokerRejection(`命令 ${group}/${id}：${error.message}`);
      throw error;
    }
  }
  private exchange(
    fields: Record<string, string>,
    row: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Envelope> {
    signal.throwIfAborted();
    if (!this.open || this.pending.size >= 1024)
      throw new BrokerFailure("券商连接不可用或在途请求已达上限。");
    const raw: Record<string, Buffer> = { "8": encodeTable(row) };
    if (Object.keys(this.metadata).length) raw["69"] = encodeEnvelope(this.metadata);
    const packet = frame(encodeEnvelope(fields, raw));
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.pending.delete(fields["11"]!);
      };
      const abort = () => this.fail("券商请求已取消，连接已关闭。");
      const timer = setTimeout(() => this.fail("券商业务响应超时。", true), 12000);
      signal.addEventListener("abort", abort, { once: true });
      this.pending.set(fields["11"]!, {
        group: fields["4"]!,
        id: fields["5"]!,
        sequence: fields["11"]!,
        ignored: 0,
        resolve: (value) => {
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
      this.write(packet);
    });
  }
  private write(packet: Buffer) {
    try {
      this.socket.write(packet, (error) => {
        packet.fill(0);
        if (error) this.fail("券商请求发送失败。", true);
      });
      this.scheduleHeartbeat();
    } catch {
      packet.fill(0);
      this.fail("券商请求发送失败。", true);
    }
  }
  private scheduleHeartbeat() {
    clearTimeout(this.heartbeatTimer);
    if (!this.registered || !this.open) return;
    this.heartbeatTimer = setTimeout(() => {
      if (!this.open) return;
      // App NetworkService.J / X(): raw TLS frame, no sequence, metadata or table.
      this.write(Buffer.from("09000009353d333300333d3200", "hex"));
    }, 12_000);
    this.heartbeatTimer.unref();
  }
  private watchReceive() {
    if (!this.registered || !this.open) return;
    clearTimeout(this.receiveTimer);
    // NetChannel uses two consecutive 14-second receive timeouts.
    this.receiveTimer = setTimeout(() => this.fail("券商连接连续28秒未收到数据。", true), 28_000);
    this.receiveTimer.unref();
  }
  private fail(message: string, connectionLost = false) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.heartbeatTimer);
    clearTimeout(this.receiveTimer);
    const error = new BrokerFailure(message, false, connectionLost);
    for (const pending of [...this.pending.values()]) pending.reject(error);
    this.socket.destroy();
    this.decoder.clear();
    this.metadata = {};
    this.onClose?.(error);
  }
  close() {
    this.fail("券商连接已关闭。");
  }
}
