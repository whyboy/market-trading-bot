import { afterEach, expect, it, vi } from "vitest";
import { BrokerSessionExpired, type BrokerTransport } from "./tcp/connection";
import { PositionReferences, dailyPositionProfit, positionSummary } from "./position-summary";
import { YongjinbaoQueryService } from "./query-service";
import type { Row, Table } from "./protocol";

const position: Row = {
  money_type: "0",
  exchange_type: "2",
  stock_code: "300370",
  position_str: "P1",
  income_balance: "440.02",
  asset_price: "10",
  current_amount: "80",
  hold_amount: "100",
  real_buy_balance: "30",
  real_sell_balance: "250",
};
const signal = new AbortController().signal;
function table(data: Row[]): Table[] {
  return [
    {
      name: "",
      columns: Object.keys(data[0] ?? {}).map((name) => ({ name, kind: "S" })),
      rows: data,
    },
  ];
}
function fixture({
  offline = false,
  available = "0",
  data = [position],
  reference = [{ exchangeType: "2", stockCode: "300370", drPrice: "9" }],
}: {
  offline?: boolean;
  available?: string;
  data?: Row[];
  reference?: Record<string, string>[];
} = {}) {
  const request = vi.fn(async (action: string, parameters: Record<string, string>) => {
    if (action === "systemTime")
      return table([{ curr_date: "20261028", init_date: offline ? "20261029" : "20261028" }]);
    const result =
      parameters._serviceName === "trade.stock.query.holdProfitLoss"
        ? { available_flag: available, bill_rate: "1", data: [{ ...position, dr_price: "8" }] }
        : reference;
    return table([{ result: JSON.stringify({ code: 0, result }) }]);
  });
  const connection = { request } as unknown as BrokerTransport;
  return {
    request,
    run: (references?: PositionReferences) =>
      positionSummary(
        connection,
        {},
        new YongjinbaoQueryService(connection, () => ({})),
        data,
        signal,
        references,
      ),
  };
}
it("正常账务日期按官方除权参考价计算，包含当日买入和卖出金额，汇总只取人民币", async () => {
  const f = fixture({ data: [position, { ...position, money_type: "1", income_balance: "9999" }] });
  await expect(f.run()).resolves.toEqual({
    currency: "CNY",
    holdingProfit: "440.02",
    todayProfit: "120.00",
    note: null,
  });
  expect(f.request.mock.calls[1]![1]).toMatchObject({
    _serviceName: "trade.stock.query.hisPrice",
    exch_stock: "2|300370",
    trd_date: "",
  });
});
it("补充盈亏资料遇到认证过期不得吞成缺值说明", async () => {
  const f = fixture();
  f.request.mockRejectedValueOnce(new BrokerSessionExpired("330030"));
  await expect(f.run()).rejects.toBeInstanceOf(BrokerSessionExpired);
});
it("账务日切换后按position_str匹配兼容数据，标志不可用时回到参考价路径", async () => {
  await expect(fixture({ offline: true }).run()).resolves.toMatchObject({
    todayProfit: "220.00",
    note: null,
  });
  await expect(fixture({ offline: true, available: "1" }).run()).resolves.toMatchObject({
    todayProfit: "120.00",
    note: null,
  });
});
it("逐只证券保留两位再汇总，负数对称四舍五入且不混用last_price", () => {
  const p = {
    ...position,
    current_amount: "1",
    hold_amount: "1",
    asset_price: "1.005",
    last_price: "999",
    real_buy_balance: "0",
    real_sell_balance: "0",
  };
  expect(dailyPositionProfit(p, { drPrice: "1" }, false)).toBe("0.01");
  expect(dailyPositionProfit({ ...p, asset_price: "1" }, { drPrice: "1.005" }, false)).toBe(
    "-0.01",
  );
  expect(
    dailyPositionProfit(
      {
        ...position,
        current_amount: "0",
        hold_amount: "50",
        asset_price: "0",
        real_sell_balance: "600",
        real_buy_balance: "0",
      },
      { drPrice: "10" },
      false,
    ),
  ).toBe("100.00");
});
it("缺参考价或字段时保留有效持仓盈亏并明确今日盈亏不可用，真实空持仓返回0", async () => {
  await expect(fixture({ reference: [] }).run()).resolves.toMatchObject({
    holdingProfit: "440.02",
    todayProfit: null,
    note: expect.stringContaining("完整持仓"),
  });
  await expect(
    fixture({ data: [{ ...position, real_buy_balance: "" }] }).run(),
  ).resolves.toMatchObject({ todayProfit: null, note: expect.any(String) });
  const f = fixture({ data: [] });
  await expect(f.run()).resolves.toMatchObject({
    holdingProfit: "0.00",
    todayProfit: "0.00",
    note: null,
  });
  expect(f.request).not.toHaveBeenCalled();
});

afterEach(() => vi.useRealTimers());
it("同日重复计算只重用日期和参考价，新增证券仅补取缺少的参考价，跨日失效", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-28T10:00:00+08:00"));
  const data = [{ ...position }];
  const reference = [{ exchangeType: "2", stockCode: "300370", drPrice: "9" }];
  const f = fixture({ data, reference }),
    cache = new PositionReferences();
  expect((await f.run(cache)).todayProfit).toBe("120.00");
  data[0]!.asset_price = "11";
  expect((await f.run(cache)).todayProfit).toBe("200.00");
  expect(f.request).toHaveBeenCalledTimes(2);
  data.push({ ...position, stock_code: "300371", position_str: "P2" });
  reference.push({ exchangeType: "2", stockCode: "300371", drPrice: "9" });
  await f.run(cache);
  expect(f.request).toHaveBeenCalledTimes(3);
  expect(f.request.mock.calls.at(-1)![1].exch_stock).toBe("2|300371");
  vi.setSystemTime(new Date("2026-10-29T10:00:00+08:00"));
  await f.run(cache);
  expect(f.request).toHaveBeenCalledTimes(5);
});
it("账务日期不一致时每轮重新读取动态兼容盈亏，不缓存整份holdProfitLoss", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-28T10:00:00+08:00"));
  const f = fixture({ offline: true }),
    cache = new PositionReferences();
  await f.run(cache);
  await f.run(cache);
  expect(
    f.request.mock.calls.filter(
      ([, args]) => args._serviceName === "trade.stock.query.holdProfitLoss",
    ),
  ).toHaveLength(2);
});
