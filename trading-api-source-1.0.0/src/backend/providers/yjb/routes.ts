import { isIP } from "node:net";
import { release } from "node:os";
import {
  BrokerConnection,
  BrokerFailure,
  SERVER_NAME,
  type BrokerTransport,
} from "./tcp/connection";
import { rows } from "./fields";

export const APP_VERSION = "9.05.005";
export const ROUTE_REFRESH_MS = 15 * 60 * 1000;
export type Connect = (host: string, port: number, signal: AbortSignal) => Promise<BrokerTransport>;
type Endpoint = { host: string; port: number };
export type BrokerRoutes = {
  endpoints: Endpoint[];
  businessEndpoints: Endpoint[];
  externalIp: string;
  externalPort: string;
  fetchedAt: number;
};

// Official network/b.y bootstrap and c8/a.p/q standard-IAR defaults (9.05.005).
// Published iarBiz/iarTrade take priority; iarSslTrade/MACS are different transports.
const DEFAULT_BUSINESS: Endpoint[] = [
  { host: "114.141.171.135", port: 17002 },
  { host: "109.244.46.227", port: 17002 },
  { host: "221.236.15.61", port: 17002 },
];
const DEFAULT_TRADE: Endpoint[] = [{ host: "114.141.171.135", port: 19004 }];
const BOOTSTRAP = [{ host: SERVER_NAME, port: 17002 }, ...DEFAULT_BUSINESS];

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function unique(endpoints: Endpoint[]) {
  const seen = new Set<string>();
  return endpoints.filter(({ host, port }) => {
    const key = `${host.toLowerCase()}|${port}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function hostName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 253 &&
    (!!isIP(value) ||
      /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(
        value,
      ))
  );
}
function published(value: unknown): Endpoint[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new BrokerFailure("券商站点列表格式无效。");
  return value.slice(0, 32).flatMap((entry): Endpoint[] => {
    let endpoint: Record<string, unknown> | undefined;
    try {
      endpoint = object(typeof entry === "string" ? JSON.parse(entry) : entry);
    } catch {
      return []; // One malformed address must not discard other published candidates.
    }
    if (!endpoint) return [];
    const rawPort = endpoint.port;
    if (
      (typeof rawPort !== "number" && typeof rawPort !== "string") ||
      !/^\d{1,5}$/.test(String(rawPort))
    )
      return [];
    const port = Number(rawPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return [];
    const hosts: string[] = [];
    if (hostName(endpoint.ip)) hosts.push(endpoint.ip);
    if (
      String(endpoint.ipv6Open) === "1" &&
      typeof endpoint.ipv6 === "string" &&
      isIP(endpoint.ipv6) === 6
    )
      hosts.push(endpoint.ipv6);
    return hosts.map((host) => ({ host, port }));
  });
}

export async function connectRoutes(
  endpoints: Endpoint[],
  signal: AbortSignal,
  connect: Connect,
  failureMessage: string,
  attempts = 3,
) {
  for (const endpoint of endpoints.slice(0, attempts)) {
    signal.throwIfAborted();
    try {
      const connection = await connect(endpoint.host, endpoint.port, signal);
      if (signal.aborted) {
        connection.close();
        signal.throwIfAborted();
      }
      return connection;
    } catch {
      signal.throwIfAborted();
    }
  }
  throw new BrokerFailure(failureMessage);
}

export async function discoverRoutes(
  signal: AbortSignal,
  connect: Connect = BrokerConnection.connect,
): Promise<BrokerRoutes> {
  const gateway = await connectRoutes(
    BOOTSTRAP,
    signal,
    connect,
    "无法连接券商配置入口；尚未发送账号凭证。",
    BOOTSTRAP.length,
  );
  try {
    const response = rows(
      await gateway.request(
        "configuration",
        {
          version: APP_VERSION,
          client_from: "android_officially",
          sys_version: release(),
          uid: "",
          user_id: "",
          client_id: "",
          platform: "android",
          machine: "",
          mobile_no: "",
        },
        signal,
      ),
    ).filter((row) => typeof row.result === "string");
    if (response.length !== 1) throw new BrokerFailure("券商未返回唯一站点配置。");
    const row = response[0]!;
    let envelope: Record<string, unknown> | undefined;
    try {
      envelope = object(JSON.parse(row.result as string));
    } catch {
      throw new BrokerFailure("券商站点配置不是有效JSON。");
    }
    if (!envelope || (envelope.code !== 0 && envelope.code !== "0"))
      throw new BrokerFailure("券商站点配置未返回成功标志。");
    const config = object(envelope.result);
    if (!config || (!Array.isArray(config.iarTrade) && !Array.isArray(config.iarBiz)))
      throw new BrokerFailure("券商未发布标准IAR站点配置。");
    return {
      endpoints: unique([...published(config.iarTrade), ...DEFAULT_TRADE]),
      businessEndpoints: unique([...published(config.iarBiz), ...DEFAULT_BUSINESS]),
      externalIp: typeof row.ipInfo === "string" && isIP(row.ipInfo) ? row.ipInfo : "NA",
      externalPort:
        typeof row.clientPort === "string" && /^\d{1,5}$/.test(row.clientPort)
          ? row.clientPort
          : "NA",
      fetchedAt: Date.now(),
    };
  } finally {
    gateway.close();
  }
}
