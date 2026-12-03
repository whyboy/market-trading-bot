import { release } from "node:os";
import {
  BrokerFailure,
  BrokerRejection,
  BrokerSessionExpired,
  sessionExpiredCode,
  type BrokerTransport,
} from "./tcp/connection";
import { rows } from "./fields";
import { object } from "./query-fields";
import { APP_VERSION } from "./routes";

export const queryServices = {
  historyPrice: "trade.stock.query.hisPrice",
  holdProfitLoss: "trade.stock.query.holdProfitLoss",
  historyOrders: "trade.capital.query.hisSecuEntrustList",
  historyTrades: "trade.capital.query.hisSecuDeliverList",
  closedPositions: "asset.analysis.liquidation.period.timelist",
  cashFlows: "trade.stock.getFundHistory",
  taxPending: "trade.features.dividendTax.await.list",
  taxOverdue: "trade.features.dividendTax.notWithheld.list",
  taxPaid: "trade.features.dividendTax.withheld.list",
  bankTransfers: "bstransfer.banktransferInnercapital.recordsQuery",
  bankInfo: "bank.queryBankInfo",
  bankRestrictions: "counter.web.investment.imprison.query",
} as const;
export class YongjinbaoQueryService {
  constructor(
    private readonly connection:
      BrokerTransport | ((signal: AbortSignal) => Promise<BrokerTransport>),
    private readonly auth: () => Record<string, string>,
  ) {}
  async request(
    service: keyof typeof queryServices,
    parameters: Record<string, string>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const auth = this.auth();
    const connection =
      typeof this.connection === "function" ? await this.connection(signal) : this.connection;
    const tables = await connection.request(
      "queryService",
      {
        ...auth,
        _serviceName: queryServices[service],
        _appVersion: APP_VERSION,
        _platform: "Android",
        systemName: "Android",
        systemVersion: release(),
        appVersion: APP_VERSION,
        userId: "",
        clientId: auth.client_id!,
        passportId: "",
        uniqueId: auth.mobile_uuid!,
        ...parameters,
      },
      signal,
    );
    const resultRows = rows(tables).filter((row) => typeof row.result === "string");
    if (resultRows.length !== 1) throw new BrokerFailure("券商服务响应缺少唯一结果。");
    let result: Record<string, unknown>;
    try {
      result = object(JSON.parse(resultRows[0]!.result as string));
    } catch {
      throw new BrokerFailure("券商服务响应不是有效JSON。");
    }
    if (result.code !== 0 && result.code !== "0") {
      const code = String(result.code);
      if (sessionExpiredCode(code))
        throw new BrokerSessionExpired(`券商服务登录已失效（错误码 ${code}）。`);
      throw new BrokerRejection(
        /^-?\d{1,12}$/.test(code)
          ? `券商服务拒绝请求（错误码 ${code}）。`
          : "券商服务未返回成功标志。",
      );
    }
    if (!("result" in result)) throw new BrokerFailure("券商服务缺少业务结果。");
    return result.result;
  }
}
