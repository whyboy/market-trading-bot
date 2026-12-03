import { expect, it, vi } from "vitest";
import { YongjinbaoTrading } from "./trading";
import type { BrokerTransport } from "./tcp/connection";
import type { Row, Table } from "./protocol";

const input = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  queryId: "22222222-2222-4222-8222-222222222222",
  stockCode: "605179",
};
const sh = { exchange_type: "1", stock_account: "SH_MAIN", main_flag: "1" };
const sz = { exchange_type: "2", stock_account: "SZ_MAIN", main_flag: "1" };
const other = { ...sh, stock_account: "SH_OTHER", main_flag: "0" };
const security = {
  stock_code: input.stockCode,
  exchange_type: "1",
  stock_name: "合成证券",
  stock_type: "0",
  buy_unit: "100",
  price_step: "10",
};
function table(rows: Row[], key: string): Table[] {
  return [
    {
      name: "",
      columns: [...new Set([key, ...rows.flatMap(Object.keys)])].map((name) => ({
        name,
        kind: "S",
      })),
      rows,
    },
  ];
}
function fixture({
  securities = [security],
  holders = [sz, sh, { exchange_type: "9", stock_account: "BJ_MAIN", main_flag: "1" }],
  positions = [],
}: { securities?: Row[]; holders?: Row[]; positions?: Row[] } = {}) {
  const request = vi.fn<BrokerTransport["request"]>(async (operation) => {
    if (operation === "security") return table(securities, "stock_code");
    if (operation === "shareholders") return table(holders, "stock_account");
    if (operation === "positions") return table(positions, "stock_code");
    throw new Error(`禁止测试写入 ${operation}`);
  });
  const transport = { request, open: true, localAddress: "127.0.0.1", close: vi.fn() };
  const trading = new YongjinbaoTrading(transport, () => ({ user_token: "SYNTHETIC" }));
  return {
    request,
    read: (stockCode = input.stockCode) =>
      trading.orderAccounts({ ...input, stockCode }, new AbortController().signal),
  };
}
it.each([
  ["605179", "1", "SH_MAIN"],
  ["000001", "2", "SZ_MAIN"],
  ["920001", "9", "BJ_MAIN"],
])(
  "%s 按105返回市场自动匹配，只有一个股东户不额外查询持仓",
  async (stockCode, exchangeCode, account) => {
    const f = fixture({
      securities: [{ ...security, stock_code: stockCode, exchange_type: exchangeCode }],
    });
    expect(await f.read(stockCode)).toEqual({
      selection: {
        exchangeCode,
        stockName: "合成证券",
        buyStockAccount: account,
        sellStockAccount: account,
        rules: {
          stockType: "0",
          priceTick: "0.010",
          quantityUnit: "100",
          minimumBuyQuantity: "100",
        },
      },
      message: null,
    });
    expect(f.request.mock.calls.map(([action]) => action)).toEqual(["security", "shareholders"]);
    expect(f.request.mock.calls[0]![1]).toEqual({
      user_token: "SYNTHETIC",
      query_type: "2",
      stock_code: stockCode,
      exchange_type: "",
    });
  },
);
it("同市场多个股东户：买入主户，卖出匹配持仓户，不跨户合并", async () => {
  const f = fixture({
    holders: [other, sz, sh],
    positions: [{ stock_code: input.stockCode, exchange_type: "1", stock_account: "SH_OTHER" }],
  });
  expect(await f.read()).toMatchObject({
    selection: { buyStockAccount: "SH_MAIN", sellStockAccount: "SH_OTHER" },
  });
  expect(f.request.mock.calls[2]![1]).toEqual({
    user_token: "SYNTHETIC",
    stock_code: input.stockCode,
    en_exchange_type: "1",
    request_num: "1000",
  });
});
it("多个持仓户时沿用主户，服务端无主户标记时沿用第一个账户", async () => {
  const positions = [other, sh].map((row) => ({
    stock_code: input.stockCode,
    exchange_type: "1",
    stock_account: row.stock_account,
  }));
  expect(await fixture({ holders: [other, sh], positions }).read()).toMatchObject({
    selection: { buyStockAccount: "SH_MAIN", sellStockAccount: "SH_MAIN" },
  });
  expect(
    await fixture({ holders: [other, { ...sh, main_flag: "0" }], positions }).read(),
  ).toMatchObject({ selection: { buyStockAccount: "SH_OTHER", sellStockAccount: "SH_OTHER" } });
});
it.each([
  { securities: [], message: "未找到" },
  {
    securities: ["1", "2"].map((exchange_type) => ({
      ...security,
      exchange_type,
    })),
    message: "多个证券市场",
  },
  { holders: [sz], message: "没有该市场" },
  {
    securities: [{ ...security, exchange_type: "9" }],
    message: "仅支持沪深",
  },
])("无法唯一匹配时返回原因，不猜市场或股东户：$message", async ({ message, ...options }) => {
  expect(await fixture(options).read()).toEqual({
    selection: null,
    message: expect.stringContaining(message),
  });
});
it.each(
  [
    [{ stock_code: "000001", exchange_type: "1", stock_account: "SH_MAIN" }],
    [{ stock_code: input.stockCode, exchange_type: "2", stock_account: "SZ_MAIN" }],
    [{ stock_code: input.stockCode, exchange_type: "1", stock_account: "UNKNOWN" }],
    Array.from({ length: 1000 }, () => ({
      stock_code: input.stockCode,
      exchange_type: "1",
      stock_account: "SH_MAIN",
    })),
  ].map((positions) => ({ positions })),
)("越界或截断的持仓不能用于自动分配", async ({ positions }) => {
  await expect(fixture({ holders: [other, sh], positions }).read()).rejects.toThrow(
    /范围不匹配|可能截断/,
  );
});
