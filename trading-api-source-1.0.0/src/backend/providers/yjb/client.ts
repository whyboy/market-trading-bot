import { release } from "node:os";
import {
  BrokerConnection,
  BrokerFailure,
  BrokerRejection,
  type BrokerTransport,
} from "./tcp/connection";
import {
  APP_VERSION as VERSION,
  ROUTE_REFRESH_MS,
  connectRoutes,
  discoverRoutes,
  type BrokerRoutes,
  type Connect,
} from "./routes";
import type { Row } from "./protocol";
import { rows, stringField } from "./fields";
import type {
  BrokerCapacityRequest,
  BrokerOrderAccountsRequest,
  BrokerSubmitOrder,
  BrokerCancelOrder,
  BrokerCancelOrders,
  BrokerCancelOrderResult,
} from "@shared/contracts/broker-trading";
import {
  YongjinbaoTrading,
  type StrategySellInstrument,
  type TradingCapacity,
  type TradingOrderAccounts,
} from "./trading";

import type {
  BrokerBankBalance,
  BrokerBankBalanceRequest,
  BrokerBankFunds,
  BrokerBankFundsRequest,
  BrokerBankCards,
  BrokerBankTransfer,
  BrokerRecords,
  BrokerRecordsRequest,
  BrokerPositionSummary,
} from "@shared/contracts/broker-query";
import { YongjinbaoQueryService } from "./query-service";
import { YongjinbaoQueries } from "./queries";
import { YongjinbaoBanking, type BankTransferCompletion } from "./banking";
import { cancelOrder, cancelOrders, PreparedCancellations } from "./cancellation";
import { PositionReferences, positionSummary } from "./position-summary";
import { InFlightQueries } from "../../runtime/query-cache";

const SESSION_FIELDS = [
  "fund_account",
  "branch_no",
  "client_id",
  "UserCode",
  "SessionNo",
  "session_no",
  "UserParam1",
  "UserParam2",
  "UserParam3",
  "user_token",
  "iar_access_token",
  "sysnode_id",
];
export interface TradingClient {
  onClose?: (error: BrokerFailure) => void;
  readonly accountIdentity?: string;
  readonly accountProfile?: { clientName: string | null; companyName: string | null };
  readonly open: boolean;
  login(account: string, password: string, signal: AbortSignal): Promise<void>;
  keepAlive(signal: AbortSignal): Promise<void>;
  funds(signal: AbortSignal): Promise<{ summary: Row; available: Row }>;
  positions(signal: AbortSignal): Promise<{ rows: Row[]; pages: number }>;
  shareholders(signal: AbortSignal): Promise<Row[]>;
  orderAccounts(
    input: BrokerOrderAccountsRequest,
    signal: AbortSignal,
  ): Promise<TradingOrderAccounts>;
  prepareStrategySell(input: StrategySellInstrument, signal: AbortSignal): Promise<void>;
  capacity(input: BrokerCapacityRequest, signal: AbortSignal): Promise<TradingCapacity>;
  orders(signal: AbortSignal, readRevision?: number): Promise<{ rows: Row[]; pages: number }>;
  // beforeWrite runs after preflight and before each irreversible dispatch; signal owns transport/receipts.
  submitOrder(
    input: BrokerSubmitOrder,
    signal: AbortSignal,
    beforeWrite?: () => void,
    automatic?: boolean,
  ): Promise<string>;
  cancelOrder(
    input: BrokerCancelOrder,
    signal: AbortSignal,
    beforeWrite?: () => void,
    automatic?: boolean,
  ): Promise<void>;
  cancelOrders(
    input: BrokerCancelOrders,
    signal: AbortSignal,
    onDispatched: () => void,
    beforeWrite?: () => void,
  ): Promise<BrokerCancelOrderResult[]>;
  positionSummary(
    signal: AbortSignal,
    positions?: Row[],
  ): Promise<Omit<BrokerPositionSummary, "sessionId" | "receivedAt">>;
  records(
    input: BrokerRecordsRequest,
    signal: AbortSignal,
    readRevision?: number,
  ): Promise<Omit<BrokerRecords, "sessionId" | "receivedAt">>;
  bankCards(signal: AbortSignal): Promise<Pick<BrokerBankCards, "cards">>;
  bankBalance(
    input: BrokerBankBalanceRequest,
    signal: AbortSignal,
  ): Promise<Omit<BrokerBankBalance, "sessionId" | "receivedAt">>;
  bankFunds(
    input: BrokerBankFundsRequest,
    signal: AbortSignal,
  ): Promise<Omit<BrokerBankFunds, "sessionId" | "receivedAt">>;
  bankTransfer(
    input: BrokerBankTransfer,
    signal: AbortSignal,
    beforeWrite?: () => void,
  ): Promise<BankTransferCompletion>;
  close(): void;
}
export class YongjinbaoClient implements TradingClient {
  onClose?: (error: BrokerFailure) => void;
  private trading: YongjinbaoTrading;
  private readonly cancellations = new PreparedCancellations();
  private readonly fullOrders = new InFlightQueries<{ rows: Row[]; pages: number }>();
  private queries: YongjinbaoQueries;
  private banking: YongjinbaoBanking;
  private services: YongjinbaoQueryService;
  private references = new PositionReferences();
  private business?: BrokerTransport;
  private businessOpening?: Promise<BrokerTransport>;
  private readonly businessLifetime = new AbortController();
  private businessAttempted = false;
  private closed = false;
  private authenticated: Record<string, string> = {};
  private profile?: TradingClient["accountProfile"];
  get accountProfile() {
    return this.profile ? { ...this.profile } : { clientName: null, companyName: null };
  }
  get accountIdentity() {
    return this.authenticated.fund_account;
  }
  get open() {
    return !this.closed && this.connection.open;
  }
  private constructor(
    private readonly connection: BrokerTransport,
    private readonly common: Record<string, string>,
    private routing: BrokerRoutes,
    private readonly connect: Connect = BrokerConnection.connect,
  ) {
    this.trading = new YongjinbaoTrading(connection, () => this.auth());
    const services = (this.services = new YongjinbaoQueryService(
      (signal) => this.businessConnection(signal),
      () => this.auth(),
    ));
    this.banking = new YongjinbaoBanking(connection, () => this.auth(), services);
    this.queries = new YongjinbaoQueries(
      connection,
      () => this.auth(),
      services,
      (id, signal) => this.banking.scope(id, signal),
      (signal, stockCode, revision) =>
        stockCode ? this.trading.orders(signal, stockCode) : this.orders(signal, revision),
    );
    connection.onClose = (error) => {
      this.businessLifetime.abort();
      this.closed = true;
      this.trading.clearMetadata();
      this.authenticated = {};
      this.profile = undefined;
      this.business?.close();
      this.business = undefined;
      this.onClose?.(error);
    };
  }
  private async businessConnection(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.open) throw new BrokerFailure("券商交易会话已关闭。");
    if (this.business?.open) return this.business;
    if (!this.businessOpening) {
      const opening = this.openBusinessConnection()
        .catch((error: unknown) => {
          if (!this.open) throw new BrokerFailure("券商交易会话已关闭。");
          throw error;
        })
        .finally(() => {
          if (this.businessOpening === opening) this.businessOpening = undefined;
        });
      this.businessOpening = opening;
    }
    const opening = this.businessOpening;
    // Concurrent business queries share the dial, but not cancellation.
    return new Promise<BrokerTransport>((resolve, reject) => {
      const abort = () => {
        cleanup();
        reject(new BrokerFailure("券商查询已取消，尚未发送。"));
      };
      const cleanup = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      opening.then(
        (connection) => {
          cleanup();
          if (signal.aborted) abort();
          else resolve(connection);
        },
        (error: unknown) => {
          cleanup();
          reject(error);
        },
      );
    });
  }
  private async openBusinessConnection() {
    const signal = this.businessLifetime.signal;
    // Reuse a healthy socket; refresh discovery before rebuilding a failed/aged service route.
    if (this.businessAttempted || Date.now() - this.routing.fetchedAt >= ROUTE_REFRESH_MS)
      this.routing = await discoverRoutes(signal, this.connect);
    this.businessAttempted = true;
    const connection = await connectRoutes(
      this.routing.businessEndpoints,
      signal,
      this.connect,
      "无法连接券商业务站点；尚未发送业务请求。",
    );
    if (!this.open) {
      connection.close();
      throw new BrokerFailure("券商交易会话已关闭。");
    }
    this.business = connection;
    return connection;
  }
  static async create(
    deviceId: string,
    signal: AbortSignal,
    connect: Connect = BrokerConnection.connect,
  ) {
    const routing = await discoverRoutes(signal, connect);
    const connection = await connectRoutes(
      routing.endpoints,
      signal,
      connect,
      "无法连接券商交易站点；尚未发送账号凭证。",
    ); // Failover ends before any account credentials are sent.
    const station =
      `MA;IIP=${routing.externalIp};IPORT=${routing.externalPort};LIP=${connection.localAddress};MAC=NA;IMEI=NA;RMPN=NA;UMPN=NA;ICCID=NA;OSV=Windows;IMSI=NA@YJB3;V${VERSION};M:Meme;B:PC`.slice(
        0,
        255,
      );
    return new YongjinbaoClient(
      connection,
      {
        asset_prop: "0",
        exchange_business_ver: "qmzcz",
        op_entrust_way: "i",
        entrust_safety: "1",
        version: "200",
        mac_addr: "",
        client_ver: VERSION,
        internal_ip: "000000000000",
        cpuid: "",
        safety_info: "",
        op_station: station,
        disk_serial_id: "",
        machine_code: "",
        imei_code: "",
        mobile_uuid: deviceId,
        terminal_way: "1201",
        terminal_device: "Windows",
        terminal_os: `Windows ${release()}`,
        terminal_platform: VERSION,
        op_branch_no: "0",
      },
      routing,
      connect,
    );
  }
  async login(account: string, password: string, signal: AbortSignal) {
    if (!this.open) throw new BrokerFailure("券商交易连接已关闭。");
    if (Object.keys(this.authenticated).length) throw new BrokerFailure("当前连接已经登录。");
    let response: Row[];
    try {
      response = rows(
        await this.connection.request(
          "login",
          {
            ...this.common,
            input_content: "1",
            content_type: "0",
            account_content: account,
            password,
            branch_no: "1001",
          },
          signal,
        ),
      );
    } catch (error) {
      this.close();
      if (error instanceof BrokerRejection) throw error;
      throw new BrokerFailure(
        "券商登录结果未确认，请核对后手动重试。",
        true,
        error instanceof BrokerFailure && error.connectionLost,
      );
    }
    const text = (value: unknown) => typeof value === "string" && !!value.trim();
    const sessions = response.filter(
      (row) =>
        text(row.fund_account) &&
        text(row.client_id) &&
        (text(row.user_token) || text(row.iar_access_token)),
    );
    if (sessions.length !== 1) {
      this.close();
      throw new BrokerFailure("登录响应没有唯一有效会话，需手动核对。", true);
    }
    const result = sessions[0]!;
    this.authenticated = { ...this.common, password };
    const displayText = (value: unknown) =>
      typeof value === "string" && value.trim().length <= 256 && !/\p{Cc}/u.test(value)
        ? value.trim() || null
        : null;
    this.profile = {
      clientName: displayText(result.client_name),
      companyName: displayText(result.company_name),
    };
    for (const key of SESSION_FIELDS)
      if (typeof result[key] === "string" && result[key]) this.authenticated[key] = result[key];
  }
  private auth() {
    if (!this.authenticated.fund_account) throw new BrokerFailure("请先登录券商账户。");
    return this.authenticated;
  }
  async funds(signal: AbortSignal) {
    const summary = rows(
      await this.connection.request("funds", { ...this.auth(), money_type: "0" }, signal),
    );
    const available = rows(
      await this.connection.request("available", { ...this.auth(), money_type: "0" }, signal),
    );
    if (
      summary.length !== 1 ||
      available.length !== 1 ||
      summary[0]!.money_type !== "0" ||
      available[0]!.money_type !== "0"
    )
      throw new BrokerFailure("人民币资金响应不完整。");
    return { summary: summary[0]!, available: available[0]! };
  }
  async keepAlive(signal: AbortSignal) {
    // LoginKeepAlive (t6/t.java) uses 103/303 with the common authenticated fields.
    await this.connection.request("keepAlive", { ...this.auth() }, signal);
  }
  shareholders(signal: AbortSignal) {
    return this.trading.shareholders(signal);
  }
  orderAccounts(input: BrokerOrderAccountsRequest, signal: AbortSignal) {
    return this.trading.orderAccounts(input, signal);
  }
  prepareStrategySell(input: StrategySellInstrument, signal: AbortSignal) {
    return this.trading.prepareStrategySell(input, signal);
  }
  capacity(input: BrokerCapacityRequest, signal: AbortSignal) {
    return this.trading.capacity(input, signal);
  }
  orders(signal: AbortSignal, readRevision?: number) {
    const read = (shared: AbortSignal) =>
      this.cancellations.refresh(() => this.trading.orders(shared));
    // The panel refresh and post-cancel reentry check can share the same post-write 401.
    return readRevision === undefined
      ? read(signal)
      : this.fullOrders.get(String(readRevision), signal, read, "immediate");
  }
  submitOrder(
    input: BrokerSubmitOrder,
    signal: AbortSignal,
    beforeWrite?: () => void,
    automatic = false,
  ) {
    return this.trading.submitOrder(input, signal, beforeWrite, automatic);
  }
  cancelOrder(
    input: BrokerCancelOrder,
    signal: AbortSignal,
    beforeWrite?: () => void,
    automatic = false,
  ) {
    return cancelOrder(
      this.connection,
      this.auth(),
      input,
      automatic ? undefined : () => this.orders(signal),
      signal,
      beforeWrite,
      this.cancellations,
    );
  }
  cancelOrders(
    input: BrokerCancelOrders,
    signal: AbortSignal,
    onDispatched: () => void,
    beforeWrite?: () => void,
  ) {
    return cancelOrders(
      this.connection,
      this.auth(),
      input,
      () => this.orders(signal),
      signal,
      onDispatched,
      beforeWrite,
      this.cancellations,
    );
  }
  async positionSummary(signal: AbortSignal, positions?: Row[]) {
    const source = positions ?? (await this.readPositions(signal)).rows;
    return positionSummary(
      this.connection,
      this.auth(),
      this.services,
      source,
      signal,
      this.references,
    );
  }
  async positions(signal: AbortSignal) {
    return this.readPositions(signal);
  }
  records(input: BrokerRecordsRequest, signal: AbortSignal, readRevision?: number) {
    return this.queries.records(input, signal, readRevision);
  }
  bankCards(signal: AbortSignal) {
    return this.banking.list(signal);
  }
  bankBalance(input: BrokerBankBalanceRequest, signal: AbortSignal) {
    return this.banking.balance(input, signal);
  }
  bankTransfer(input: BrokerBankTransfer, signal: AbortSignal, beforeWrite?: () => void) {
    return this.banking.transfer(input, signal, beforeWrite);
  }
  bankFunds(input: BrokerBankFundsRequest, signal: AbortSignal) {
    return this.banking.funds(input, signal);
  }
  private async readPositions(signal: AbortSignal) {
    const result: Row[] = [],
      cursors = new Set<string>();
    let cursor = "";
    for (let page = 1; page <= 10; page++) {
      const tables = await this.connection.request(
        "positions",
        { ...this.auth(), request_num: "1000", ...(cursor ? { position_str: cursor } : {}) },
        signal,
      );
      if (
        !tables.some(
          (table) =>
            table.columns.some((c) => c.name === "stock_code") &&
            table.columns.some((c) => c.name === "current_amount"),
        )
      )
        throw new BrokerFailure("持仓响应缺少预期数据表。");
      const items = rows(tables);
      if (items.length > 1000) throw new BrokerFailure("持仓分页超过预期容量。");
      result.push(...items);
      if (items.length < 1000) return { rows: result, pages: page };
      cursor = stringField(items.at(-1)!, "position_str");
      if (!cursor || cursors.has(cursor))
        throw new BrokerFailure("持仓分页游标无效，未返回不完整结果。");
      cursors.add(cursor);
    }
    throw new BrokerFailure("持仓超过十页，未返回不完整结果。");
  }
  close() {
    this.businessLifetime.abort();
    this.closed = true;
    this.trading.clearMetadata();
    this.authenticated = {};
    this.profile = undefined;
    this.business?.close();
    this.business = undefined;
    this.connection.close();
  }
}
