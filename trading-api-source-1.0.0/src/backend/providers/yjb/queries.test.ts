import { expect, it, vi } from "vitest";
import { YongjinbaoQueries } from "./queries";
import { YongjinbaoTrading } from "./trading";
import { YongjinbaoQueryService } from "./query-service";
import { YongjinbaoBanking } from "./banking";
import { bankTransferRow, presentRecords } from "./query-fields";
import { BrokerSessionExpired, OPERATIONS, type BrokerTransport } from "./tcp/connection";
import type { Row, Table } from "./protocol";
import {
  brokerRecordsSchema,
  type BrokerQueryKind,
  type BrokerRecordsRequest,
} from "@shared/contracts/broker-query";
const sessionId = "11111111-1111-4111-8111-111111111111";
const signal = new AbortController().signal;
const input = (kind: BrokerQueryKind): BrokerRecordsRequest => ({
  sessionId,
  queryId: sessionId,
  cursor: null,
  scope: {
    kind,
    startDate: "2026-10-01",
    endDate: "2026-10-28",
    stockCode: "",
    currency: "0",
    cardId: null,
  },
});
const table = (records: Row[], columns = Object.keys(records[0] ?? {})): Table[] => [
  { name: "", columns: columns.map((name) => ({ name, kind: "S" })), rows: records },
];
function fixture(responses: unknown[]) {
  const request = vi.fn<BrokerTransport["request"]>(async () =>
    table([{ result: JSON.stringify({ code: 0, result: responses.shift() }) }]),
  );
  const transport: BrokerTransport = {
    request,
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
  };
  const auth = () => ({
    fund_account: "SYNTHETIC_FUND",
    client_id: "SYNTHETIC_CLIENT",
    user_token: "SYNTHETIC_TOKEN",
    mobile_uuid: sessionId,
  });
  const service = new YongjinbaoQueryService(transport, auth);
  const banking = new YongjinbaoBanking(transport, auth, service);
  const trading = new YongjinbaoTrading(transport, auth);
  const readOrders = trading.orders.bind(trading);
  const queries = new YongjinbaoQueries(
    transport,
    auth,
    service,
    (id, signal) => banking.scope(id, signal),
    readOrders,
  );
  return { queries, service, banking, request, transport, auth, readOrders };
}
it.each([330030, "330030", "9006"])("独立JSON查询连接也传播认证失效：%s", async (code) => {
  const f = fixture([]);
  f.request.mockResolvedValueOnce(table([{ result: JSON.stringify({ code }) }]));
  await expect(f.service.request("historyTrades", {}, signal)).rejects.toBeInstanceOf(
    BrokerSessionExpired,
  );
});
it("当日委托先检查原始1000条截断，再过滤指令记录", async () => {
  const { queries, request } = fixture([]);
  request.mockResolvedValueOnce(
    table(
      Array.from({ length: 1000 }, () => ({
        entrust_no: "SYNTHETIC_CANCEL",
        entrust_type: "2",
        entrust_status: "6",
      })),
    ),
  );
  await expect(queries.records(input("todayOrders"), signal)).rejects.toThrow("1000条");
});
it("当日成交缺日期时使用柜台账务日，已有成交日期不覆盖", async () => {
  const { queries, request } = fixture([]);
  request
    .mockResolvedValueOnce(
      table([
        { stock_code: "000001", business_amount: "100", business_date: "" },
        { stock_code: "000002", business_amount: "200", business_date: "20261028" },
      ]),
    )
    .mockResolvedValueOnce(table([{ init_date: "20261029", curr_date: "20261030" }]));
  const result = await queries.records(input("todayTrades"), signal);
  expect(result.rows.map((row) => row.cells.date)).toEqual(["20261029", "20261028"]);
  expect(request.mock.calls.map(([operation]) => operation)).toEqual(["trades", "systemTime"]);
});
it("柜台日期缺失时拒绝猜测本机日期", async () => {
  const { queries, request } = fixture([]);
  request
    .mockResolvedValueOnce(table([{ business_amount: "100" }]))
    .mockResolvedValueOnce(table([{ curr_date: "20261029" }]));
  await expect(queries.records(input("todayTrades"), signal)).rejects.toThrow("账务日期");
});
it("历史查询按返回的不透明页码续页，列白名单隔离认证数据", async () => {
  const row = {
    stockName: "合成证券",
    stockCode: "600000",
    entrustPrice: "12345678901234567.89",
    user_token: "DO_NOT_RETURN",
    fund_account: "DO_NOT_RETURN",
  };
  const { queries, request } = fixture([
    { pageNo: "opaque-page-2", result: Array.from({ length: 50 }, () => row) },
    { pageNo: "", result: [] },
  ]);
  const first = await queries.records(input("historyOrders"), signal);
  expect(first.nextCursor).toBeTruthy();
  expect(first.rows[0]!.cells.price).toBe(row.entrustPrice);
  expect(JSON.stringify(first)).not.toContain("DO_NOT_RETURN");
  brokerRecordsSchema.parse({ ...first, sessionId, receivedAt: Date.now() });
  await expect(
    queries.records(
      {
        ...input("historyOrders"),
        cursor: first.nextCursor,
        scope: { ...input("historyOrders").scope, stockCode: "000001" },
      },
      signal,
    ),
  ).rejects.toThrow("游标");
  const second = await queries.records(
    { ...input("historyOrders"), cursor: first.nextCursor },
    signal,
  );
  expect(second.nextCursor).toBeNull();
  expect(request.mock.calls[0]![1]).toMatchObject({
    _serviceName: "trade.capital.query.hisSecuEntrustList",
    start_date: "2026-10-01",
    page_size: "50",
    page_no: "",
    sort_direction: "1",
  });
  expect(request.mock.calls[1]![1].page_no).toBe("opaque-page-2");
  expect(OPERATIONS.queryService).toEqual([519, 1000]);
});
it("满页重复游标和缺失结果报错，不返回假空列表", async () => {
  const row = { stockCode: "600000", stockName: "合成证券" };
  const { queries } = fixture([
    { pageNo: "same", result: Array(50).fill(row) },
    { pageNo: "same", result: Array(50).fill(row) },
  ]);
  const first = await queries.records(input("historyTrades"), signal);
  await expect(
    queries.records({ ...input("historyTrades"), cursor: first.nextCursor }, signal),
  ).rejects.toThrow("未前进");
  await expect(fixture([{}]).queries.records(input("historyTrades"), signal)).rejects.toThrow(
    "列表缺失",
  );
});
it("资金流水按20条续页、保留币种和官方延迟提示", async () => {
  const { queries, request } = fixture([
    Array(20).fill({ init_date: "20261028", occur_balance: "-100.05" }),
    [],
  ]);
  const first = await queries.records(input("cashFlows"), signal);
  expect(first.note).toContain("15分钟");
  await queries.records({ ...input("cashFlows"), cursor: first.nextCursor }, signal);
  expect(request.mock.calls[1]![1]).toMatchObject({
    page_no: "2",
    page_size: "20",
    money_type: "0",
    config_used: "0",
  });
});
it("当日成交使用402，达到上限明确拒绝不完整列表", async () => {
  const { queries, request } = fixture([]);
  request.mockResolvedValueOnce(table([], ["stock_code", "business_amount"]));
  expect((await queries.records(input("todayTrades"), signal)).rows).toEqual([]);
  expect(request.mock.calls[0]![0]).toBe("trades");
  expect(request.mock.calls[0]![1]).toMatchObject({
    request_num: "1000",
    sort_direction: "1",
    query_direction: "1",
    query_mode: "0",
  });
  request.mockResolvedValueOnce(table(Array(1000).fill({ business_amount: "1" })));
  await expect(queries.records(input("todayTrades"), signal)).rejects.toThrow("1000条");
});
it("服务拒绝不泄露远端消息，税款缺失字段不显示成空记录", async () => {
  const { service, request } = fixture([]);
  request.mockResolvedValueOnce(
    table([{ result: JSON.stringify({ code: 55, message: "SYNTHETIC_SECRET" }) }]),
  );
  await expect(service.request("bankInfo", {}, signal)).rejects.toThrow("错误码 55");
  await expect(
    fixture([{ data: [{ tax: 100 }], has_next_page: 0 }]).queries.records(input("taxPaid"), signal),
  ).rejects.toThrow("有效税额");
});
it("银行卡只返回脱敏卡号和经核对的密码规则", async () => {
  const { banking, request } = fixture([]);
  request
    .mockResolvedValueOnce(
      table([
        {
          bank_no: "B01",
          fund_account: "SYNTHETIC_FUND",
          bank_account: "6222000012345678",
          money_type: "0",
          asset_prop: "0",
          bank_name: "合成银行",
        },
      ]),
    )
    .mockResolvedValueOnce(table([{ fund_account: "SYNTHETIC_FUND", main_flag: "1" }]))
    .mockResolvedValueOnce(
      table([
        {
          result: JSON.stringify({
            code: 0,
            result: {
              B01: { queryMode: "2", transferCheckType: "3", amOpen: "73000", pmClose: "160000" },
            },
          }),
        },
      ]),
    );
  const result = await banking.list(signal);
  expect(result.cards[0]).toMatchObject({
    accountMasked: "****5678",
    primary: true,
    queryPasswordLabel: "银行卡取款密码",
    depositPasswordLabel: "银行卡电话银行密码",
    transferHours: "交易日 07:30–16:00",
  });
  expect(JSON.stringify(result)).not.toContain("SYNTHETIC_FUND");
  expect(JSON.stringify(result)).not.toContain("62220000");
  expect(result.cards[0]!.withdrawPassword).toBe("fund");
});
it("税款采用官方扣款日期和后续定位串，待扣缴使用页号", async () => {
  const row = {
    stock_code: "600000",
    stock_name: "合成证券",
    dividend_tax: "12.34",
    tax_date: "20261028",
    position_str: "p2",
  };
  const f = fixture([
    { data: [row], has_next_page: 1 },
    { data: [], has_next_page: 0 },
  ]);
  const first = await f.queries.records(input("taxPaid"), signal);
  expect(first.rows[0]!.cells).toMatchObject({ date: "20261028", amount: "12.34" });
  await f.queries.records({ ...input("taxPaid"), cursor: first.nextCursor }, signal);
  expect(f.request.mock.calls[1]![1]).toMatchObject({ begin_date: "20261001", position_str: "p2" });
  const pending = fixture([
    { data: [{ ...row, last_tax_date: "20261101" }], has_next_page: 1 },
    { data: [], has_next_page: 0 },
  ]);
  const page = await pending.queries.records(input("taxPending"), signal);
  expect(page.rows[0]!.cells.date).toBe("20261101");
  await pending.queries.records({ ...input("taxPending"), cursor: page.nextCursor }, signal);
  expect(pending.request.mock.calls[1]![1].page_no).toBe("2");
});
it("状态码表、内部调拨方向与银行目标字段按官方规则转换", () => {
  expect(
    presentRecords("todayOrders", [{ entrust_bs: "2", entrust_status: "4" }], 1).rows[0]!.cells,
  ).toMatchObject({ side: "卖出", status: "部成待撤" });
  const row = bankTransferRow(
    {
      dataType: "2",
      fundAccountDest: "DEST",
      bankNoDest: "B01",
      transType: "03",
      dealStatus: "0",
      occurBalance: "100.01",
    },
    "202610",
    "DEST",
    { B01: "合成银行" },
  );
  expect(presentRecords("bankTransfers", [row], 1).rows[0]!.cells).toMatchObject({
    amount: "+100.01",
    status: "未处理",
    direction: "内部资金调拨",
    month: "2026-10",
    bank: "合成银行",
  });
});
it("转账流水空月份参与分页计数，仍可向前加载而不伪造交易行", async () => {
  const groups = Array.from({ length: 20 }, (_, index) => ({
    [`${2026 - Math.floor(index / 12)}${String(12 - (index % 12)).padStart(2, "0")}`]: [],
  }));
  const f = fixture([{ data: groups, lastMonth: "202505" }, { data: [] }]);
  const queries = new YongjinbaoQueries(
    f.transport,
    f.auth,
    f.service,
    async () => ({
      fund_account: "FUND",
      money_type: "0",
    }),
    f.readOrders,
  );
  const request = {
    ...input("bankTransfers"),
    scope: { ...input("bankTransfers").scope, cardId: "synthetic" },
  };
  const first = await queries.records(request, signal);
  expect(first.rows).toEqual([]);
  expect(first.nextCursor).not.toBeNull();
  expect(
    (await queries.records({ ...request, cursor: first.nextCursor }, signal)).nextCursor,
  ).toBeNull();
  expect(f.request.mock.calls[1]![1].last_month).toBe("202505");
});
