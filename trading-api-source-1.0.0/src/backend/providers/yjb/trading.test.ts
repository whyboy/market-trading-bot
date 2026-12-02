import { expect, it, vi } from "vitest";
import type { BrokerSubmitOrder } from "@shared/contracts/broker-trading";
import {
  BrokerFailure,
  BrokerRejection,
  checkedTables,
  OPERATIONS,
  type BrokerTransport,
  type Operation,
} from "./tcp/connection";
import { encodeTable, type Row, type Table } from "./protocol";
import { YongjinbaoTrading } from "./trading";

const order: BrokerSubmitOrder = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  clientRequestId: "22222222-2222-4222-8222-222222222222",
  exchangeCode: "1",
  stockAccount: "SYNTHETIC_ACCOUNT",
  stockCode: "600000",
  side: "buy",
  orderType: "limit",
  price: "10.12",
  quantity: "100",
  confirmed: true,
};

it("页面在前置查询期间关闭，完成校验后也不能发送302，取消不标记结果未知", async () => {
  const f = fixture();
  const caller = new AbortController();
  const operation = f.trading.submitOrder(order, f.signal, () => {
    if (caller.signal.aborted) throw new BrokerFailure("尚未发送");
  });
  caller.abort();
  await expect(operation).rejects.toMatchObject({ outcomeUnknown: false });
  expect(f.request.mock.calls.map(([name]) => name)).toEqual([
    "shareholders",
    "security",
    "buyable",
  ]);
  expect(f.signal.aborted).toBe(false);
});
const table = (row: Row): Table[] => [
  { name: "", columns: Object.keys(row).map((name) => ({ name, kind: "S" })), rows: [row] },
];
function fixture(
  options: {
    maximum?: string;
    capacity?: Row;
    security?: Row;
    shareholder?: Row;
    submit?: () => Promise<Table[]>;
  } = {},
) {
  const request = vi.fn<BrokerTransport["request"]>(async (action: Operation) => {
    if (action === "shareholders")
      return table(
        options.shareholder ?? { stock_account: order.stockAccount, exchange_type: "1" },
      );
    if (action === "security")
      return table({
        stock_code: order.stockCode,
        exchange_type: "1",
        stock_name: "合成证券",
        stock_type: "0",
        buy_unit: "100",
        price_step: "10",
        ...options.security,
      });
    if (action === "buyable" || action === "sellable")
      return table(
        options.capacity ?? {
          enable_amount: options.maximum ?? "1200",
          enable_buy_amount: options.maximum ?? "1000",
          high_amount: "1000000",
        },
      );
    if (action === "submitOrder")
      return options.submit ? options.submit() : table({ entrust_no: "SYNTHETIC_ORDER" });
    return table({ entrust_no: "QUERY_ONLY" });
  });
  const connection: BrokerTransport = {
    request,
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
  };
  return {
    trading: new YongjinbaoTrading(connection, () => ({ user_token: "SYNTHETIC_TOKEN" })),
    request,
    signal: new AbortController().signal,
  };
}
it("匹配证券后买卖数量各只发一条实时查询，不重复读取105和407", async () => {
  const { trading, request, signal } = fixture();
  const input = { ...order, queryId: order.clientRequestId };
  await trading.orderAccounts(input, signal);
  await trading.capacity(input, signal);
  await trading.capacity({ ...input, side: "sell" }, signal);
  await trading.capacity({ ...input, price: "10.13" }, signal);
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    "security",
    "shareholders",
    "buyable",
    "sellable",
    "buyable",
  ]);
  expect(request.mock.calls.at(-1)![1].entrust_price).toBe("10.13");
});
it.each(["buy", "sell"] as const)(
  "92北交所 %s 使用105的市场9、数量单位及普通委托字段",
  async (side) => {
    const f = fixture({
      shareholder: { stock_account: order.stockAccount, exchange_type: "9" },
      security: { stock_code: "920001", exchange_type: "9", buy_unit: "1" },
    });
    const input = {
      ...order,
      exchangeCode: "9" as const,
      stockCode: "920001",
      side,
      quantity: "101",
    };
    const capacity = await f.trading.capacity(
      { ...input, queryId: order.clientRequestId },
      f.signal,
    );
    expect(capacity).toMatchObject({ quantityUnit: "1", minimumBuyQuantity: "100" });
    await f.trading.submitOrder(input, f.signal);
    expect(f.request.mock.calls.at(-1)).toEqual([
      "submitOrder",
      expect.objectContaining({
        exchange_type: "9",
        stock_code: "920001",
        stock_account: order.stockAccount,
        entrust_bs: side === "buy" ? "1" : "2",
        entrust_amount: "101",
        entrust_prop: "0",
      }),
      f.signal,
    ]);
  },
);
it("北交所买入少于100不发送委托，市场9不扩展到新三板", async () => {
  const f = fixture({
    shareholder: { stock_account: order.stockAccount, exchange_type: "9" },
    security: { stock_code: "920001", exchange_type: "9", buy_unit: "1" },
  });
  await expect(
    f.trading.submitOrder(
      { ...order, exchangeCode: "9", stockCode: "920001", quantity: "99" },
      f.signal,
    ),
  ).rejects.toThrow("不得少于 100");
  expect(f.request.mock.calls.some(([action]) => action === "submitOrder")).toBe(false);
  const thirdBoard = fixture({
    shareholder: { stock_account: order.stockAccount, exchange_type: "9" },
    security: { stock_code: "430001", exchange_type: "9", buy_unit: "1" },
  });
  await expect(
    thirdBoard.trading.capacity(
      { ...order, exchangeCode: "9", stockCode: "430001", queryId: order.clientRequestId },
      thirdBoard.signal,
    ),
  ).rejects.toThrow("不支持新三板");
  expect(thirdBoard.request.mock.calls.map(([action]) => action)).toEqual([
    "shareholders",
    "security",
  ]);
});

it("资料缓存到期或清理后重新读取，另一个券商连接不会复用缓存", async () => {
  vi.useFakeTimers();
  try {
    const { trading, request, signal } = fixture();
    const input = { ...order, queryId: order.clientRequestId };
    await trading.capacity(input, signal);
    await trading.capacity(input, signal);
    expect(request.mock.calls.map(([action]) => action)).toEqual([
      "shareholders",
      "security",
      "buyable",
      "buyable",
    ]);
    vi.advanceTimersByTime(30_001);
    await trading.capacity(input, signal);
    expect(request.mock.calls.slice(-3).map(([action]) => action)).toEqual([
      "shareholders",
      "security",
      "buyable",
    ]);
    trading.clearMetadata();
    await trading.capacity(input, signal);
    expect(request.mock.calls.slice(-3).map(([action]) => action)).toEqual([
      "shareholders",
      "security",
      "buyable",
    ]);
    const other = fixture();
    await other.trading.capacity(input, other.signal);
    expect(other.request.mock.calls.map(([action]) => action)).toEqual([
      "shareholders",
      "security",
      "buyable",
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("即使刚查询过容量，最终提交仍重新校验股东户、证券规则和实时数量", async () => {
  const { trading, request, signal } = fixture();
  await trading.capacity({ ...order, queryId: order.clientRequestId }, signal);
  request.mockClear();
  await trading.submitOrder(order, signal);
  expect(request.mock.calls.map(([action]) => action)).toEqual([
    "shareholders",
    "security",
    "buyable",
    "submitOrder",
  ]);
});

it("免确认只接受本次会话当日已匹配的证券和股东户，并在本地检查报价单位和买入数量", async () => {
  const f = fixture();
  const input = { ...order, usePreparedSecurity: true as const };
  const submit = (changes: Partial<BrokerSubmitOrder> = {}) =>
    f.trading.submitOrder({ ...input, ...changes }, f.signal);
  vi.useFakeTimers();
  try {
    await expect(submit()).rejects.toThrow("尚未就绪");
    await f.trading.orderAccounts({ ...order, queryId: order.clientRequestId }, f.signal);
    f.request.mockClear();
    for (const change of [
      { stockAccount: "OTHER" },
      { stockCode: "600001" },
      { exchangeCode: "2" as const },
      { sessionId: order.clientRequestId },
    ])
      await expect(submit(change)).rejects.toThrow("尚未就绪");
    await expect(submit({ price: "10.123" })).rejects.toThrow("最小变动单位");
    await expect(submit({ quantity: "101" })).rejects.toThrow("整数倍");
    await expect(
      f.trading.submitOrder(input, f.signal, () => {
        throw new BrokerFailure("页面已关闭");
      }),
    ).rejects.toThrow("页面已关闭");
    vi.advanceTimersByTime(86_400_000);
    await expect(submit()).rejects.toThrow("尚未就绪");
    expect(f.request).not.toHaveBeenCalled();
    await f.trading.orderAccounts({ ...order, queryId: order.clientRequestId }, f.signal);
    f.trading.clearMetadata();
    f.request.mockClear();
    await expect(submit()).rejects.toThrow("尚未就绪");
    expect(f.request).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("最终校验发现账户变化时停止，不使用刚缓存的股东户提交", async () => {
  const { trading, request, signal } = fixture();
  await trading.capacity({ ...order, queryId: order.clientRequestId }, signal);
  request.mockClear();
  request.mockResolvedValueOnce(table({ stock_account: "CHANGED_ACCOUNT", exchange_type: "1" }));
  await expect(trading.submitOrder(order, signal)).rejects.toThrow("不属于当前账户");
  expect(request.mock.calls.map(([action]) => action)).toEqual(["shareholders"]);
});
it.each(["buy", "sell"] as const)(
  "%s 普通限价按来源协议发送，重新校验股东户及数量，不代答风控",
  async (side) => {
    const { trading, request, signal } = fixture();
    await expect(trading.submitOrder({ ...order, side }, signal)).resolves.toBe("SYNTHETIC_ORDER");
    expect(request.mock.calls.map(([action]) => action)).toEqual([
      "shareholders",
      "security",
      side === "buy" ? "buyable" : "sellable",
      "submitOrder",
    ]);
    expect(request.mock.calls[1]![1]).toEqual({
      user_token: "SYNTHETIC_TOKEN",
      query_type: "2",
      stock_code: "600000",
      exchange_type: "1",
    });
    expect(request.mock.calls[2]![1]).toMatchObject({
      entrust_bs: side === "buy" ? "1" : "2",
      entrust_prop: "0",
      entrust_type: "0",
    });
    expect(request.mock.calls[3]![1]).toEqual({
      user_token: "SYNTHETIC_TOKEN",
      exchange_type: "1",
      stock_account: order.stockAccount,
      stock_code: "600000",
      entrust_bs: side === "buy" ? "1" : "2",
      entrust_price: "10.12",
      entrust_amount: "100",
      entrust_prop: "0",
    });
    expect(OPERATIONS.submitOrder).toEqual([103, 302]);
    expect(OPERATIONS.buyable).toEqual([103, 301]);
    expect(OPERATIONS.sellable).toEqual([103, 300]);
    expect(OPERATIONS.security).toEqual([103, 105]);
  },
);
it("不属于会话的股东户或跨市场股东户在委托前拒绝", async () => {
  const { trading, request, signal } = fixture();
  await expect(trading.submitOrder({ ...order, exchangeCode: "2" }, signal)).rejects.toThrow(
    "不属于",
  );
  expect(request.mock.calls.map(([action]) => action)).toEqual(["shareholders"]);
});
it("新鲜可卖数量为零时不发送委托；大数比较不丢失精度", async () => {
  const empty = fixture({ maximum: "0" });
  await expect(empty.trading.submitOrder({ ...order, side: "sell" }, empty.signal)).rejects.toThrow(
    "超过",
  );
  expect(empty.request.mock.calls.map(([action]) => action)).toEqual([
    "shareholders",
    "security",
    "sellable",
  ]);
  const rounded = fixture({ maximum: "999999999998.999999" });
  await expect(
    rounded.trading.submitOrder({ ...order, quantity: "999999999999" }, rounded.signal),
  ).rejects.toThrow("超过");
  expect(rounded.request.mock.calls.some(([action]) => action === "submitOrder")).toBe(false);
});
it.each([
  {
    label: "断线",
    submit: async () => {
      throw new Error("SYNTHETIC_DISCONNECT");
    },
  },
  { label: "缺委托号", submit: async () => table({ error_no: "0" }) },
  { label: "空白委托号", submit: async () => table({ entrust_no: "  " }) },
  { label: "零委托号", submit: async () => table({ entrust_no: "000" }) },
  {
    label: "伪装拒绝的网络错误",
    submit: async () => {
      throw new BrokerFailure("券商拒绝请求，连接已丢失");
    },
  },
  {
    label: "受理编号与错误并存",
    submit: async () =>
      checkedTables({ "8": encodeTable({ entrust_no: "SYNTHETIC_ORDER", error_no: "42" }) }),
  },
  {
    label: "多个委托号",
    submit: async () => [
      { ...table({ entrust_no: "A" })[0]!, rows: [{ entrust_no: "A" }, { entrust_no: "B" }] },
    ],
  },
])("$label 只返回结果未知，写入不重试", async ({ submit }) => {
  const { trading, request, signal } = fixture({ submit });
  await expect(trading.submitOrder(order, signal)).rejects.toMatchObject({ outcomeUnknown: true });
  expect(request.mock.calls.filter(([action]) => action === "submitOrder")).toHaveLength(1);
});
it("已明确返回的券商错误保留拒绝语义，不自动发送确认标志", async () => {
  const { trading, request, signal } = fixture({
    submit: async () => {
      throw new BrokerRejection("券商拒绝请求（错误码 42）。");
    },
  });
  await expect(trading.submitOrder(order, signal)).rejects.toMatchObject({ outcomeUnknown: false });
  expect(request).toHaveBeenCalledTimes(4);
  expect(() =>
    checkedTables({
      "8": encodeTable({
        error_no: "0",
        error_no_src: "42",
        error_info: "SYNTHETIC_PRIVATE_MESSAGE",
      }),
    }),
  ).toThrow("错误码 42");
  expect(() =>
    checkedTables({ "8": encodeTable({ error_no_src: "NOT_NUMERIC_PRIVATE" }) }),
  ).toThrow("错误码 未知");
});
it("当日委托未证明分页游标，满页报错而不伪装完整", async () => {
  const { trading, request, signal } = fixture();
  const full = table({ entrust_no: "SYNTHETIC" });
  full[0]!.rows = Array.from({ length: 1000 }, () => ({ entrust_no: "SYNTHETIC" }));
  request.mockResolvedValueOnce(full);
  await expect(trading.orders(signal)).rejects.toThrow("查询上限");
  expect(request).toHaveBeenCalledTimes(1);
});

it("可买取 enable_buy_amount 并按券商单位向下取整；普通可卖保留零股", async () => {
  const f = fixture({
    capacity: { enable_amount: "399", enable_buy_amount: "250.99", high_amount: "200" },
  });
  const input = { ...order, queryId: order.clientRequestId };
  await expect(f.trading.capacity(input, f.signal)).resolves.toMatchObject({
    maxQuantity: "200",
    singleOrderLimit: "200",
    priceTick: "0.010",
    quantityUnit: "100",
  });
  await expect(f.trading.capacity({ ...input, side: "sell" }, f.signal)).resolves.toMatchObject({
    maxQuantity: "399",
  });
});
it.each<{ capacity?: Row; security?: Row; label: string }>([
  { capacity: { enable_amount: "999" }, label: "缺少真正可买字段" },
  { capacity: { enable_buy_amount: "bad" }, label: "损坏可买数量" },
  { capacity: { enable_buy_amount: "1000", high_amount: "-1" }, label: "损坏单笔限额" },
  { capacity: { enable_buy_amount: "1000", stock_account: "OTHER" }, label: "其他股东户" },
  { security: { exchange_type: "2" }, label: "证券市场不匹配" },
  { security: { stock_code: "000001" }, label: "证券代码不匹配" },
  { security: { buy_unit: "0" }, label: "无有效数量单位" },
  { security: { price_step: "0" }, label: "无有效价格单位" },
  { security: { stock_type: "" }, label: "未确定证券类型" },
])("$label 不发送302", async (options) => {
  const f = fixture(options);
  await expect(f.trading.submitOrder(order, f.signal)).rejects.toThrow();
  expect(f.request.mock.calls.some(([action]) => action === "submitOrder")).toBe(false);
});
it.each(["buy", "sell"] as const)("%s 超单笔上限时停止，不自动拆单；正好上限允许", async (side) => {
  const f = fixture({
    capacity: { enable_amount: "1000", enable_buy_amount: "1000", high_amount: "100" },
  });
  await expect(
    f.trading.submitOrder({ ...order, side, quantity: "200" }, f.signal),
  ).rejects.toThrow("单笔上限");
  expect(f.request.mock.calls.some(([action]) => action === "submitOrder")).toBe(false);
  await expect(f.trading.submitOrder({ ...order, side }, f.signal)).resolves.toBe(
    "SYNTHETIC_ORDER",
  );
});
it.each([undefined, "", "0", "0.000"])(
  "high_amount=%s 与 App 一样不推断正上限",
  async (high_amount) => {
    const f = fixture({
      capacity: {
        enable_buy_amount: "1000",
        ...(high_amount === undefined ? {} : { high_amount }),
      },
    });
    await expect(
      f.trading.capacity({ ...order, queryId: order.clientRequestId }, f.signal),
    ).resolves.toMatchObject({ singleOrderLimit: null });
  },
);
it("官方价格单位和买入单位必须满足；卖出零股不能按买入单位截掉", async () => {
  const f = fixture();
  await expect(f.trading.submitOrder({ ...order, price: "10.123" }, f.signal)).rejects.toThrow(
    "最小变动单位",
  );
  await expect(f.trading.submitOrder({ ...order, quantity: "101" }, f.signal)).rejects.toThrow(
    "整数倍",
  );
  await expect(
    f.trading.submitOrder({ ...order, side: "sell", quantity: "101" }, f.signal),
  ).resolves.toBe("SYNTHETIC_ORDER");
  expect(f.request.mock.calls.filter(([action]) => action === "submitOrder")).toHaveLength(1);
});
it.each(["e", "g"])("App 科创类型 %s 的最低买入200，增量依证券 buy_unit", async (stock_type) => {
  const f = fixture({ security: { stock_type, buy_unit: "1" } });
  await expect(f.trading.submitOrder(order, f.signal)).rejects.toThrow("200");
  await expect(f.trading.submitOrder({ ...order, quantity: "201" }, f.signal)).resolves.toBe(
    "SYNTHETIC_ORDER",
  );
});
it.each(["9", "X", "u", "U", "a"])(
  "需要债券风险确认的类型 %s 停止，不添加确认标志",
  async (stock_type) => {
    const f = fixture({ security: { stock_type } });
    await expect(f.trading.submitOrder(order, f.signal)).rejects.toThrow("债券风险确认");
    expect(f.request.mock.calls.map(([action]) => action)).toEqual(["shareholders", "security"]);
  },
);
it.each([
  { stockCode: "204001", exchangeCode: "1" as const },
  { stockCode: "131810", exchangeCode: "2" as const },
])("逆回购 $stockCode 不套用普通买卖方向", async (instrument) => {
  const f = fixture({
    shareholder: { stock_account: order.stockAccount, exchange_type: instrument.exchangeCode },
    security: { stock_code: instrument.stockCode, exchange_type: instrument.exchangeCode },
  });
  await expect(f.trading.submitOrder({ ...order, ...instrument }, f.signal)).rejects.toThrow(
    "逆回购",
  );
  expect(f.request.mock.calls.map(([action]) => action)).toEqual(["shareholders", "security"]);
});

it("自动卖单只使用本会话当日核验的市场、证券、股东户和报价单位，发包前没有读取", async () => {
  const f = fixture();
  const sell = { ...order, side: "sell" as const };
  const guard = vi.fn();
  const send = (input = sell) => f.trading.submitOrder(input, f.signal, guard, true);
  await expect(send()).rejects.toThrow("未经当日核验");
  await f.trading.prepareStrategySell({ ...sell, stockAccounts: [sell.stockAccount] }, f.signal);
  await f.trading.prepareStrategySell({ ...sell, stockAccounts: [sell.stockAccount] }, f.signal);
  expect(f.request.mock.calls.map(([name]) => name).sort()).toEqual(["security", "shareholders"]);
  f.request.mockClear();
  await expect(send({ ...sell, stockAccount: "OTHER" })).rejects.toThrow("未经当日核验");
  await expect(send({ ...sell, stockCode: "600001" })).rejects.toThrow("未经当日核验");
  await expect(send({ ...sell, price: "10.121" })).rejects.toThrow("最小变动单位");
  await expect(f.trading.submitOrder(order, f.signal, guard, true)).rejects.toThrow("未经当日核验");
  expect(guard).not.toHaveBeenCalled();
  const receipt = send();
  expect(f.request.mock.calls.map(([name]) => name)).toEqual(["submitOrder"]);
  await expect(receipt).resolves.toBe("SYNTHETIC_ORDER");
  expect(guard).toHaveBeenCalledOnce();
  f.trading.clearMetadata();
  await expect(send()).rejects.toThrow("未经当日核验");
});

it("交易日切换后仅重新核验当前持仓股东户，另一有效股东户不能借用卖出许可", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date("2026-11-26T09:00:00+08:00"));
    const f = fixture();
    const original = f.request.getMockImplementation()!;
    f.request.mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0] === "shareholders")
        result[0]!.rows.push({ stock_account: "SECOND", exchange_type: order.exchangeCode });
      return result;
    });
    const sell = { ...order, side: "sell" as const };
    const prepare = (account: string) =>
      f.trading.prepareStrategySell({ ...sell, stockAccounts: [account] }, f.signal);
    await prepare(sell.stockAccount);
    const send = (stockAccount: string) =>
      f.trading.submitOrder({ ...sell, stockAccount }, f.signal, () => {}, true);
    await expect(send("SECOND")).rejects.toThrow("未经当日核验");
    await prepare("SECOND");
    expect(f.request.mock.calls).toHaveLength(2);
    await expect(send("SECOND")).resolves.toBe("SYNTHETIC_ORDER");
    vi.setSystemTime(new Date("2026-11-27T09:00:00+08:00"));
    await expect(send("SECOND")).rejects.toThrow("未经当日核验");
    f.request.mockClear();
    await prepare(sell.stockAccount);
    expect(f.request.mock.calls.map(([action]) => action).sort()).toEqual([
      "security",
      "shareholders",
    ]);
    await expect(send("SECOND")).rejects.toThrow("未经当日核验");
    f.trading.clearMetadata();
  } finally {
    vi.useRealTimers();
  }
});
