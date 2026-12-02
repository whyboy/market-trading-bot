import { randomUUID } from "node:crypto";
import type { BrokerRecordsRequest, BrokerRecords } from "@shared/contracts/broker-query";
import { BrokerFailure, type BrokerTransport } from "./tcp/connection";
import { rows } from "./fields";
import { array, bankTransferRow, cell, object, presentRecords, type JsonRow } from "./query-fields";
import { YongjinbaoQueryService } from "./query-service";
import type { Row } from "./protocol";

type Cursor = {
  scope: string;
  page: number;
  remote: Record<string, string>;
  seen: string[];
  expires: number;
  months: string[];
};
type BankScope = (
  id: string,
  signal: AbortSignal,
) => Promise<{ fund_account: string; money_type: string; bankNames?: Record<string, string> }>;
export class YongjinbaoQueries {
  private readonly cursors = new Map<string, Cursor>();
  constructor(
    private readonly transport: BrokerTransport,
    private readonly auth: () => Record<string, string>,
    private readonly services: YongjinbaoQueryService,
    private readonly bankScope: BankScope,
    private readonly readOrders: (
      signal: AbortSignal,
      stockCode: string,
      readRevision?: number,
    ) => Promise<{ rows: Row[] }>,
  ) {}

  async records(
    input: BrokerRecordsRequest,
    signal: AbortSignal,
    readRevision?: number,
  ): Promise<Omit<BrokerRecords, "sessionId" | "receivedAt">> {
    const { scope } = input;
    const canonical = JSON.stringify({ sessionId: input.sessionId, scope });
    for (const [key, cursor] of this.cursors)
      if (cursor.expires < Date.now()) this.cursors.delete(key);
    const current = input.cursor ? this.cursors.get(input.cursor) : undefined;
    if (input.cursor && (!current || current.scope !== canonical))
      throw new BrokerFailure("查询游标已过期或不属于当前条件，请刷新。");
    const page = current?.page ?? 1;
    const remote = current?.remote ?? {};
    const months = new Set(current?.months ?? []);
    let records: JsonRow[],
      next: Record<string, string> | null = null,
      note: string | null = null;
    const kind = scope.kind;
    const compact = (value: string | null) => value?.replaceAll("-", "") ?? "";
    if (kind === "todayOrders") {
      records = array((await this.readOrders(signal, scope.stockCode, readRevision)).rows);
    } else if (kind === "positions" || kind === "todayTrades") {
      const position = kind === "positions";
      const tables = await this.transport.request(
        position ? "positions" : "trades",
        {
          ...this.auth(),
          request_num: "1000",
          ...(position ? remote : { query_direction: "1", sort_direction: "1", query_mode: "0" }),
          ...(scope.stockCode ? { stock_code: scope.stockCode } : {}),
        },
        signal,
      );
      const field = position ? "current_amount" : "business_amount";
      const data = tables.filter((table) => table.columns.some((column) => column.name === field));
      if (!data.length) throw new BrokerFailure("券商查询缺少预期数据表。");
      records = array(rows(data));
      if (records.length === 1000) {
        if (!position)
          throw new BrokerFailure("当日记录达到1000条，尚未确认后续分页；请在国金证券核对完整记录。");
        next = { position_str: requiredCursor(records.at(-1)!.position_str) };
      }
      if (kind === "todayTrades" && records.some((row) => !cell(row.business_date))) {
        const clock = rows(await this.transport.request("systemTime", { ...this.auth() }, signal));
        const day = clock.length === 1 ? cell(clock[0]!.init_date) : null;
        if (!day || !/^\d{8}$/.test(day))
          throw new BrokerFailure("柜台账务日期无效，无法确定当日成交日期。");
        records = records.map((row) => ({ ...row, business_date: cell(row.business_date) ?? day }));
      }
    } else if (kind === "historyOrders" || kind === "historyTrades") {
      const result = object(
        await this.services.request(
          kind,
          {
            start_date: scope.startDate ?? "",
            end_date: scope.endDate ?? "",
            business_flag: "",
            stock_code: scope.stockCode,
            page_no: remote.page_no ?? "",
            page_size: "50",
            ...(kind === "historyOrders" ? { sort_direction: "1" } : {}),
          },
          signal,
        ),
      );
      records = array(result.result, 50);
      if (records.length === 50) next = { page_no: requiredCursor(result.pageNo) };
      records = records.map((row) =>
        String(row.combFlag) === "1"
          ? {
              ...row,
              stockName: row.combstockName,
              stockCode: row.combstockCode,
              ...(kind === "historyTrades" ? { entrustNo: row.combentrustNo } : {}),
            }
          : row,
      );
    } else if (kind === "closedPositions") {
      const result = object(
        await this.services.request(
          kind,
          {
            assetProp: "0",
            anaSecuType: "201000000001",
            periodType: "0",
            startDate: scope.startDate ?? "",
            endDate: scope.endDate ?? "",
            page: String(page),
            " queryDate": "",
          },
          signal,
        ),
      );
      records = array(result.dataList);
      const total = Number(result.totalPages),
        actual = Number(result.currentPage);
      if (
        !Number.isInteger(total) ||
        total < 0 ||
        !Number.isInteger(actual) ||
        (records.length > 0 && actual !== page)
      )
        throw new BrokerFailure("已清仓查询页码无效。");
      if (actual < total) next = { page: String(page + 1) };
      note = "普通账户 · 股票 · 按清仓日期查询";
    } else if (kind === "cashFlows") {
      records = array(
        await this.services.request(
          kind,
          {
            fund_date_from: compact(scope.startDate),
            fund_date_to: compact(scope.endDate),
            money_type: scope.currency,
            stock_code: scope.stockCode,
            filter_item: "",
            page_no: String(page),
            page_size: "20",
            config_used: "0",
          },
          signal,
        ),
        20,
      );
      if (records.length === 20) next = { page_no: String(page + 1) };
      note = "资金流水数据更新延迟15分钟";
    } else if (kind === "bankTransfers") {
      if (!scope.cardId) throw new BrokerFailure("请选择要查询的银行卡。");
      const {
        fund_account,
        money_type,
        bankNames = {},
      } = await this.bankScope(scope.cardId, signal);
      const result = object(
        await this.services.request(
          kind,
          {
            fund_account,
            money_type,
            query_month: compact(scope.startDate).slice(0, 6),
            page_size: "20",
            position_str_trans: "",
            position_str_internal: "",
            query_t2_trans: "",
            query_t2_internal: "",
            last_month: "",
            ...remote,
          },
          signal,
        ),
      );
      const groups = array(result.data);
      let displayCount = 0;
      records = groups.flatMap((group) =>
        Object.entries(group).flatMap(([month, value]) => {
          if (!/^\d{6}$/.test(month)) throw new BrokerFailure("转账流水月份无效。");
          const entries = array(value);
          // The official presenter counts one placeholder for each new empty month.
          displayCount += entries.length || (months.has(month) ? 0 : 1);
          months.add(month);
          return entries.map((row) => bankTransferRow(row, month, fund_account, bankNames));
        }),
      );
      note = "从所选月份向前加载 · 含银证转账和内部资金调拨";
      if (displayCount >= 20)
        next = Object.fromEntries(
          [
            ["position_str_trans", "positionStrTrans"],
            ["position_str_internal", "positionStrInternal"],
            ["query_t2_trans", "queryT2Trans"],
            ["query_t2_internal", "queryT2Internal"],
            ["last_month", "lastMonth"],
          ].map(([parameter, field]) => [parameter!, cell(result[field!]) ?? ""]),
        );
    } else {
      const result = object(
        await this.services.request(
          kind,
          {
            page_size: "50",
            ...(kind === "taxPending"
              ? { page_no: String(page) }
              : {
                  begin_date: compact(scope.startDate),
                  end_date: compact(scope.endDate),
                  ...remote,
                }),
          },
          signal,
        ),
      );
      records = array(result.data, 50);
      if (
        records.some(
          (row) => !cell(row.stock_code) || !/^-?\d+(?:\.\d+)?$/.test(cell(row.dividend_tax) ?? ""),
        )
      )
        throw new BrokerFailure("税款明细缺少证券代码或有效税额。");
      if (![0, 1, "0", "1"].includes(result.has_next_page as string | number))
        throw new BrokerFailure("税款查询缺少分页标志。");
      if (String(result.has_next_page) === "1") {
        if (!records.length) throw new BrokerFailure("税款空页仍标记有后续数据，分页未确认。");
        next =
          kind === "taxPending"
            ? { page_no: String(page + 1) }
            : { position_str: requiredCursor(records.at(-1)!.position_str) };
      }
      note =
        kind === "taxPending" && cell(result.dividend_tax_sum)
          ? `待扣缴税款合计：${cell(result.dividend_tax_sum)}`
          : null;
    }
    let nextCursor: string | null = null;
    if (next) {
      const signature = JSON.stringify(next);
      if (
        (!records.length && kind !== "bankTransfers") ||
        signature === JSON.stringify(remote) ||
        current?.seen.includes(signature) ||
        page >= 200
      )
        throw new BrokerFailure("券商分页未前进或已达到查询上限，请缩小日期范围。");
      if (this.cursors.size >= 1000) this.cursors.delete(this.cursors.keys().next().value!);
      nextCursor = randomUUID();
      this.cursors.set(nextCursor, {
        scope: canonical,
        page: page + 1,
        remote: next,
        seen: [...(current?.seen ?? []), signature],
        expires: Date.now() + 10 * 60_000,
        months: [...months],
      });
    }
    return { scope, ...presentRecords(kind, records, page), nextCursor, note };
  }
}
function requiredCursor(value: unknown) {
  const cursor = cell(value);
  if (!cursor) throw new BrokerFailure("券商满页响应缺少后续游标。");
  return cursor;
}
