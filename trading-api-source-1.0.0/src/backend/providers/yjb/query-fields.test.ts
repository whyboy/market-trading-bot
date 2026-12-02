import { expect, it } from "vitest";
import { presentRecords } from "./query-fields";

const order = {
  entrust_type: "0",
  entrust_date: "20261030",
  entrust_time: "145515",
  stock_code: "000001",
  stock_name: "合成证券",
  entrust_bs: "1",
  entrust_status: "8",
  entrust_amount: "100",
  business_amount: "100",
  entrust_price: "13.8300",
  business_price: "13.8300",
  withdraw_amount: "0",
  entrust_no: "SYNTHETIC_ORDER",
  exchange_type: "2",
};

it("持仓建仓日期和时间取自 create_date 和 create_time，缺值保留为空", () => {
  const { columns, rows } = presentRecords(
    "positions",
    [
      { create_date: "20261123", create_time: "093145" },
      { create_date: 20261124, create_time: 145515 },
      { init_date: "20261125", business_time: "101233" },
    ],
    1,
  );
  expect(columns).toContainEqual({ id: "buyDate", label: "建仓日期", format: "date" });
  expect(columns).toContainEqual({ id: "buyTime", label: "建仓时间", format: "time" });
  expect(rows.map((row) => row.cells.buyDate)).toEqual(["20261123", "20261124", null]);
  expect(rows.map((row) => row.cells.buyTime)).toEqual(["093145", "145515", null]);
});

it.each(["todayTrades", "historyTrades"] as const)(
  "%s 将买卖业务方向与展示文案分开，未知值不猜测",
  (kind) => {
    const key = kind === "todayTrades" ? "entrust_bs" : "entrustBs";
    const { rows } = presentRecords(
      kind,
      ["1", "2", "9", undefined].map((value) => ({ [key]: value })),
      1,
    );
    expect(rows.map((row) => row.tradeSide)).toEqual(["buy", "sell", null, null]);
    expect(rows.slice(0, 2).map((row) => row.cells.side)).toEqual(["买入", "卖出"]);
  },
);

it("当日委托按官方桌面列顺序提取，保留数值精度和原委托号", () => {
  const result = presentRecords("todayOrders", [order], 1);
  expect(result.columns.map((column) => column.label)).toEqual([
    "委托时间",
    "证券代码",
    "证券名称",
    "类型",
    "状态",
    "委托数量",
    "成交数量",
    "委托价格",
    "成交均价",
    "撤单数量",
    "合同编号",
    "交易市场",
  ]);
  expect(result.rows[0]!.cells).toEqual({
    time: "145515",
    stockCode: "000001",
    stockName: "合成证券",
    side: "买入",
    status: "已成",
    quantity: "100",
    filled: "100",
    price: "13.8300",
    averagePrice: "13.8300",
    cancelledQuantity: "0",
    entrustNo: "SYNTHETIC_ORDER",
    market: "深市A股",
  });
});

it("按官方规则排除撤单指令和M/C类型，保留原已撤委托与废单撤单指令", () => {
  const result = presentRecords(
    "todayOrders",
    [
      order,
      { ...order, entrust_type: "2", entrust_status: "6" },
      { ...order, entrust_type: "M" },
      { ...order, entrust_type: "C" },
      { ...order, entrust_status: "6", withdraw_amount: "100", business_amount: "0" },
      { ...order, entrust_type: "2", entrust_status: "9" },
    ],
    1,
  );
  expect(result.rows.map((row) => [row.cells.side, row.cells.status])).toEqual([
    ["买入", "已成"],
    ["买入", "已撤"],
    ["撤单", "废单"],
  ]);
  expect(result.rows[1]!.cells.cancelledQuantity).toBe("100");
  expect(result.rows.every((row) => row.cancelTarget === null)).toBe(true);
});

it("不以证券、价格或时间合并真实委托，缺失可选字段保持null", () => {
  const result = presentRecords(
    "todayOrders",
    [
      { ...order, entrust_no: "FIRST", entrust_type: undefined },
      { ...order, entrust_no: "SECOND", withdraw_amount: undefined, exchange_type: undefined },
    ],
    1,
  );
  expect(result.rows.map((row) => row.cells.entrustNo)).toEqual(["FIRST", "SECOND"]);
  expect(result.rows[1]!.cells).toMatchObject({ cancelledQuantity: null, market: null });
});

it("当日过滤不改变历史记录范围，历史撤单指令不会伪装成买卖", () => {
  const result = presentRecords(
    "historyOrders",
    [{ entrustType: "2", entrustBs: "2", entrustStatus: "6" }],
    1,
  );
  expect(result.rows[0]!.cells).toMatchObject({ side: "撤单", status: "已撤" });
});

it("当日成交顺序对齐截图，成交编号保留前导零，日期仍供图表使用", () => {
  const result = presentRecords(
    "todayTrades",
    [
      {
        business_time: "145516",
        stock_code: "000001",
        stock_name: "合成证券",
        entrust_bs: "1",
        business_amount: "100",
        business_price: "13.8300",
        business_balance: "1383.00",
        entrust_no: "SYNTHETIC_ORDER",
        business_no: "010100001",
        business_date: "20261030",
      },
    ],
    1,
  );
  expect(result.columns.map((column) => column.label)).toEqual([
    "成交时间",
    "证券代码",
    "证券名称",
    "类型",
    "成交数量",
    "成交均价",
    "成交金额",
    "合同编号",
    "成交编号",
    "成交日期",
  ]);
  expect(result.rows[0]!.cells).toMatchObject({
    businessNo: "010100001",
    date: "20261030",
    price: "13.8300",
  });
});

it("历史委托列对齐真实519/1000响应与显示顺序，补提成交金额与说明并清理空白备注", () => {
  const result = presentRecords(
    "historyOrders",
    [
      {
        entrustDate: "20260101",
        entrustTime: "93001",
        stockCode: "000001",
        stockName: "合成证券A",
        entrustBs: "2",
        entrustType: "0",
        entrustStatus: "8",
        entrustAmount: "200.00",
        businessAmount: "200.00",
        entrustPrice: "10.0000",
        businessPrice: "10.5000",
        businessBalance: "2100.00",
        entrustNo: "SYNTHETIC_ORDER_1",
        exchangeType: "2",
        remark: " ",
      },
      {
        entrustDate: "20260101",
        entrustTime: "145500",
        stockCode: "000002",
        stockName: "合成证券B",
        entrustBs: "1",
        entrustType: "2",
        entrustStatus: "9",
        entrustAmount: "500.00",
        businessAmount: "0.00",
        entrustPrice: "20.0000",
        businessPrice: "0.0000",
        businessBalance: "0.00",
        entrustNo: "SYNTHETIC_ORDER_2",
        exchangeType: "2",
        remark: "当前阶段不允许申报该类委托",
      },
    ],
    1,
  );
  expect(result.columns.map((column) => column.label)).toEqual([
    "委托日期",
    "委托时间",
    "证券代码",
    "证券名称",
    "类型",
    "状态",
    "委托数量",
    "成交数量",
    "委托价格",
    "成交均价",
    "成交金额",
    "合同编号",
    "交易市场",
    "说明",
  ]);
  expect(result.rows[0]!.cells).toEqual({
    date: "20260101",
    time: "93001",
    stockCode: "000001",
    stockName: "合成证券A",
    side: "卖出",
    status: "已成",
    quantity: "200.00",
    filled: "200.00",
    price: "10.0000",
    averagePrice: "10.5000",
    amount: "2100.00",
    entrustNo: "SYNTHETIC_ORDER_1",
    market: "深市A股",
    remark: null,
  });
  expect(result.rows[1]!.cells).toMatchObject({
    side: "撤单",
    status: "废单",
    amount: "0.00",
    remark: "当前阶段不允许申报该类委托",
  });
});

it("历史成交列对齐真实519/1000响应与PC界面顺序，保留原始费用文本与组合字段映射", () => {
  const result = presentRecords(
    "historyTrades",
    [
      {
        businessDate: "20260102",
        businessTime: "93005",
        stockCode: "000002",
        stockName: "合成证券B",
        entrustBs: "2",
        businessAmount: "-200.00",
        businessPrice: "20.0000",
        businessBalance: "4000.00",
        entrustNo: "SYNTHETIC_ORDER_3",
        fare0: "5",
        fare1: ".25",
        exchangeFare2: ".05",
        occurBalance: "3994.70",
        exchangeType: "2",
      },
    ],
    1,
  );
  expect(result.columns.map((column) => column.label)).toEqual([
    "成交日期",
    "成交时间",
    "证券代码",
    "证券名称",
    "类型",
    "成交数量",
    "成交均价",
    "成交金额",
    "合同编号",
    "手续费",
    "印花税",
    "其他杂费",
    "发生金额",
    "交易市场",
  ]);
  expect(result.rows[0]!.cells).toEqual({
    date: "20260102",
    time: "93005",
    stockCode: "000002",
    stockName: "合成证券B",
    side: "卖出",
    quantity: "-200.00",
    price: "20.0000",
    amount: "4000.00",
    entrustNo: "SYNTHETIC_ORDER_3",
    commission: "5",
    stampTax: ".25",
    transferFee: ".05",
    settlement: "3994.70",
    market: "深市A股",
  });
});
