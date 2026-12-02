import { bindTradingApi } from "../../../core/trading-api";
import { BrokerService } from "../../features/yjb/trading/service";
import { expect, it, vi } from "vitest";
import { YongjinbaoClient } from "./client";
import {
  BrokerFailure,
  BrokerRejection,
  type BrokerTransport,
  type Operation,
} from "./tcp/connection";
import type { Row, Table } from "./protocol";
import { marketDate } from "@shared/domain/tradingTime";

const table = (row: Row): Table[] => [
  { name: "", columns: Object.keys(row).map((name) => ({ name, kind: "S" })), rows: [row] },
];
function fixture(profile: Row = {}) {
  const calls: Operation[] = [];
  const responses = (action: Operation): Table[] => {
    calls.push(action);
    if (action === "configuration")
      return table({
        result: JSON.stringify({
          code: 0,
          result: {
            iarTrade: [{ ip: "127.0.0.1", port: "19044" }],
            iarBiz: [{ ip: "192.0.2.20", port: "17022" }],
          },
        }),
      });
    if (action === "login")
      return table({
        fund_account: "SYNTHETIC",
        client_id: "CLIENT",
        user_token: "SECRET",
        ...profile,
      });
    if (action === "funds")
      return table({ money_type: "0", asset_balance: "123.45", fund_balance: "1" });
    if (action === "available") return table({ money_type: "0", enable_balance: "1" });
    return [
      {
        name: "",
        columns: [
          { name: "stock_code", kind: "S" },
          { name: "current_amount", kind: "S" },
        ],
        rows: [],
      },
    ];
  };
  const request = vi.fn<BrokerTransport["request"]>(async (action) => responses(action));
  const close = vi.fn();
  const transport: BrokerTransport = { open: true, localAddress: "127.0.0.1", request, close };
  const connect = vi.fn(async () => transport);
  return { calls, request, connect, close, transport };
}
it.each(["single", "reenter", "buy", "sell", "all"] as const)(
  "量化 API %s 从当日委托准备目标，触发后第一条请求就是撤单",
  async (mode) => {
    const f = fixture();
    const signal = new AbortController().signal;
    const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
    const { api } = bindTradingApi(new BrokerService(async () => client));
    const { sessionId: id } = await api.login(
      { account: "10001", password: "PASSWORD" },
      { deviceId: "11111111-1111-4111-8111-111111111111" },
    );
    const sessionId = id!;
    try {
      const order = {
        entrust_no: "1",
        exchange_type: "2",
        stock_account: "ACC",
        stock_code: "000001",
        stock_name: "合成证券",
        entrust_bs: "1",
        entrust_price: "10.00",
        entrust_amount: "100",
        business_amount: "0",
        withdraw_amount: "0",
        entrust_status: "2",
        entrust_prop: "0",
        entrust_date: marketDate().replaceAll("-", ""),
      };
      const available = table(order);
      available[0]!.rows.push({
        ...order,
        entrust_no: "2",
        exchange_type: "9",
        stock_account: "BJ",
        stock_code: "920001",
        entrust_bs: "2",
      });
      f.request.mockImplementation(async (action) => (action === "orders" ? available : []));
      const page = await api.records(
        {
          sessionId,
          queryId: sessionId,
          scope: {
            kind: "todayOrders",
            stockCode: "",
            currency: "0",
            cardId: null,
            startDate: null,
            endDate: null,
          },
          cursor: null,
        },
        signal,
      );
      const targets = page.rows.map((row) => row.cancelTarget!);
      f.request.mockClear();
      const common = {
        sessionId,
        clientRequestId: sessionId,
        confirmed: true as const,
        usePreparedTargets: true as const,
      };
      const pending =
        mode === "single" || mode === "reenter"
          ? api.cancelOrder({ ...common, target: targets[0]! }, signal)
          : api.cancelOrders(
              {
                ...common,
                targets: targets.filter((target) => mode === "all" || target.side === mode),
              },
              signal,
            );
      const expected =
        mode === "all"
          ? ["cancelOrder", "cancelBeijingOrder"]
          : [mode === "sell" ? "cancelBeijingOrder" : "cancelOrder"];
      expect(f.request.mock.calls.map(([action]) => action)).toEqual(expected);
      for (const [action, fields] of f.request.mock.calls) {
        if (action === "cancelBeijingOrder") {
          expect(fields).toMatchObject({ entrust_no: "2", exchange_type: "9" });
          expect(fields).not.toHaveProperty("stock_account");
        } else
          expect(fields).toMatchObject({
            entrust_no: "1",
            exchange_type: "2",
            stock_account: "ACC",
          });
      }
      await pending;
      expect(f.request).toHaveBeenCalledTimes(expected.length);
      if (mode === "reenter") {
        f.request.mockClear();
        const earlier = client.orders(signal, 1);
        const terminal = table({ ...order, withdraw_amount: "100", entrust_status: "6" });
        f.request.mockResolvedValueOnce(terminal);
        const refresh = client.records(
          { sessionId, queryId: sessionId, scope: page.scope, cursor: null },
          signal,
          2,
        );
        const confirmed = client.orders(signal, 2);
        await earlier;
        expect((await refresh).rows[0]?.cancelTarget).toBeNull();
        expect((await confirmed).rows[0]).toMatchObject({
          withdraw_amount: "100",
          entrust_status: "6",
        });
        expect(f.request.mock.calls.map(([action]) => action)).toEqual(["orders", "orders"]);
      }
    } finally {
      api.logout();
    }
  },
);

it("公开路由、单次登录、两次资金查询与空持仓都有明确协议接口", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  expect(f.connect).toHaveBeenNthCalledWith(2, "127.0.0.1", 19044, signal);
  await client.login("10001", "PASSWORD", signal);
  expect(client.accountProfile).toEqual({ clientName: null, companyName: null });
  expect((await client.funds(signal)).available.enable_balance).toBe("1");
  expect(await client.positions(signal)).toEqual({ rows: [], pages: 1 });
  expect(f.calls).toEqual(["configuration", "login", "funds", "available", "positions"]);
  client.close();
  await expect(client.funds(signal)).rejects.toThrow("先登录");
});
it("登录姓名与券商名称仅作会话展示，不混入认证字段，关闭连接时清除", async () => {
  const f = fixture({ client_name: " 测试客户 ", company_name: "国金证券" });
  const signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  expect(client.accountProfile).toEqual({ clientName: "测试客户", companyName: "国金证券" });
  await client.funds(signal);
  for (const [, parameters] of f.request.mock.calls.filter(([action]) =>
    ["funds", "available"].includes(action),
  )) {
    expect(parameters).not.toHaveProperty("client_name");
    expect(parameters).not.toHaveProperty("company_name");
  }
  client.close();
  expect(client.accountProfile).toEqual({ clientName: null, companyName: null });
});
it("已发送的登录失败不换站或自动重试", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  f.request.mockRejectedValueOnce(new BrokerRejection("券商拒绝请求（错误码 9）。"));
  await expect(client.login("10001", "PASSWORD", signal)).rejects.toThrow("错误码 9");
  expect(f.connect).toHaveBeenCalledTimes(2);
  expect(f.request).toHaveBeenCalledTimes(2);
});
it("持仓满页但游标重复时拒绝不完整数据", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const page = table({ stock_code: "SYNTHETIC", current_amount: "0", position_str: "same" });
  page[0]!.rows = Array.from({ length: 1000 }, () => page[0]!.rows[0]!);
  f.request.mockResolvedValue(page);
  await expect(client.positions(signal)).rejects.toThrow("游标");
});
it("519业务服务使用iarBiz发布的地址端口，共用认证字段并随交易连接释放", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const business: BrokerTransport = {
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
    request: vi.fn(async () =>
      table({ result: JSON.stringify({ code: 0, result: { result: [], pageNo: "" } }) }),
    ),
  };
  f.connect.mockResolvedValueOnce(business);
  const id = "11111111-1111-4111-8111-111111111111";
  await client.records(
    {
      sessionId: id,
      queryId: id,
      cursor: null,
      scope: {
        kind: "historyOrders",
        startDate: "2026-10-01",
        endDate: "2026-10-28",
        currency: "0",
        stockCode: "",
        cardId: null,
      },
    },
    signal,
  );
  expect(f.connect).toHaveBeenLastCalledWith("192.0.2.20", 17022, expect.any(AbortSignal));
  expect(business.request).toHaveBeenCalledWith(
    "queryService",
    expect.objectContaining({
      user_token: "SECRET",
      _serviceName: "trade.capital.query.hisSecuEntrustList",
    }),
    signal,
  );
  expect(f.calls).not.toContain("queryService");
  f.transport.onClose!(new BrokerFailure("disconnected"));
  expect(business.close).toHaveBeenCalledOnce();
});

const historyRequest = () => ({
  sessionId: "11111111-1111-4111-8111-111111111111",
  queryId: "11111111-1111-4111-8111-111111111111",
  cursor: null,
  scope: {
    kind: "historyOrders" as const,
    startDate: "2026-10-01",
    endDate: "2026-10-28",
    currency: "0" as const,
    stockCode: "",
    cardId: null,
  },
});
function businessTransport(): BrokerTransport {
  return {
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
    request: vi.fn(async () =>
      table({ result: JSON.stringify({ code: 0, result: { result: [], pageNo: "" } }) }),
    ),
  };
}

it("查询连接断开后重新取iarBiz，后续查询切换新节点但不重新发登录", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const first = businessTransport(),
    second = businessTransport();
  f.connect.mockResolvedValueOnce(first);
  await client.records(historyRequest(), signal);
  Object.defineProperty(first, "open", { value: false });
  f.request.mockResolvedValueOnce(
    table({
      result: JSON.stringify({
        code: 0,
        result: { iarTrade: [], iarBiz: [{ ip: "192.0.2.30", port: 17033 }] },
      }),
    }),
  );
  f.connect.mockResolvedValueOnce(f.transport).mockResolvedValueOnce(second);
  await client.records(historyRequest(), signal);
  expect(f.connect).toHaveBeenLastCalledWith("192.0.2.30", 17033, expect.any(AbortSignal));
  expect(f.calls.filter((action) => action === "login")).toHaveLength(1);
  expect(first.request).toHaveBeenCalledOnce();
  expect(second.request).toHaveBeenCalledOnce();
  client.close();
});

it("查询尚未发送时可以切换不可达节点，发送后的错误不重放查询", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const business = businessTransport();
  vi.mocked(business.request).mockRejectedValueOnce(new Error("connection dropped after send"));
  f.connect.mockRejectedValueOnce(new Error("unreachable")).mockResolvedValueOnce(business);
  await expect(client.records(historyRequest(), signal)).rejects.toThrow("connection dropped");
  expect(f.connect).toHaveBeenCalledTimes(4);
  expect(business.request).toHaveBeenCalledOnce();
  client.close();
});

const invalidProfiles: Row[] = [
  { fund_account: Buffer.from("12345") },
  { client_id: "   " },
  { user_token: Buffer.from("12345") },
];
it.each(invalidProfiles)("登录不把非字符串或空白身份字段当有效会话", async (profile) => {
  const f = fixture(profile),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await expect(client.login("10001", "PASSWORD", signal)).rejects.toThrow("唯一有效会话");
  expect(client.open).toBe(false);
});

it("多个有效认证行不能任取第一行进入已登录状态", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  f.request.mockResolvedValueOnce(
    table({
      fund_account: "SYNTHETIC_A",
      client_id: "CLIENT",
      user_token: "TOKEN",
    }).concat(table({ fund_account: "SYNTHETIC_B", client_id: "CLIENT_B", user_token: "TOKEN_B" })),
  );
  await expect(client.login("10001", "PASSWORD", signal)).rejects.toThrow("唯一有效会话");
  expect(client.accountIdentity).toBeUndefined();
});

it("首次业务查询前刷新超过15分钟的配置，之后保留健康业务连接", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  now.mockReturnValue(1000 + 16 * 60_000);
  const business = businessTransport();
  f.request.mockResolvedValueOnce(
    table({
      result: JSON.stringify({
        code: 0,
        result: { iarTrade: [], iarBiz: [{ ip: "192.0.2.40", port: 17044 }] },
      }),
    }),
  );
  f.connect.mockResolvedValueOnce(f.transport).mockResolvedValueOnce(business);
  await client.records(historyRequest(), signal);
  expect(f.connect).toHaveBeenLastCalledWith("192.0.2.40", 17044, expect.any(AbortSignal));
  const connections = f.connect.mock.calls.length;
  now.mockReturnValue(1000 + 40 * 60_000);
  await client.records(historyRequest(), signal);
  expect(f.connect).toHaveBeenCalledTimes(connections);
  client.close();
});

it("退出期间迟到的业务连接必须释放，旧凭证不得继续发送", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const business = businessTransport();
  f.connect.mockImplementationOnce(async () => {
    client.close();
    return business;
  });
  await expect(client.records(historyRequest(), signal)).rejects.toThrow("会话已关闭");
  expect(business.close).toHaveBeenCalledOnce();
  expect(business.request).not.toHaveBeenCalled();
});

it("身份查询与面板查询共用业务建连，单个取消不终止另一消费者", async () => {
  const f = fixture(),
    signal = new AbortController().signal;
  const client = await YongjinbaoClient.create("DEVICE", signal, f.connect);
  await client.login("10001", "PASSWORD", signal);
  const business = businessTransport();
  let resolve!: (transport: BrokerTransport) => void;
  f.connect.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const cancelled = new AbortController();
  const first = client.records(historyRequest(), cancelled.signal).catch((error: unknown) => error);
  const second = client.records(historyRequest(), signal);
  cancelled.abort();
  expect(await first).toBeInstanceOf(BrokerFailure);
  resolve(business);
  await second;
  expect(f.connect).toHaveBeenCalledTimes(3);
  expect(business.request).toHaveBeenCalledOnce();
  client.close();
});

it("登录、下单与撤单遇到连接中断时保留 connectionLost；无效登录回执保持 connectionLost=false", async () => {
  const signal = new AbortController().signal;
  const loginDrop = fixture();
  const client1 = await YongjinbaoClient.create("DEVICE", signal, loginDrop.connect);
  loginDrop.request.mockRejectedValueOnce(new BrokerFailure("网络断开", false, true));
  await expect(client1.login("10001", "PASSWORD", signal)).rejects.toMatchObject({
    outcomeUnknown: true,
    connectionLost: true,
  });

  const invalidLogin = fixture({ fund_account: "" });
  const client2 = await YongjinbaoClient.create("DEVICE", signal, invalidLogin.connect);
  await expect(client2.login("10001", "PASSWORD", signal)).rejects.toMatchObject({
    outcomeUnknown: true,
    connectionLost: false,
  });

  const orderDrop = fixture();
  const client3 = await YongjinbaoClient.create("DEVICE", signal, orderDrop.connect);
  await client3.login("10001", "PASSWORD", signal);
  orderDrop.request.mockImplementation(async (action) => {
    if (action === "shareholders")
      return table({ stock_account: "A123", exchange_type: "1", main_flag: "1" });
    if (action === "security")
      return table({
        stock_code: "600000",
        stock_name: "浦发银行",
        exchange_type: "1",
        stock_type: "0",
        buy_unit: "100",
        price_step: "10",
      });
    if (action === "buyable") return table({ enable_buy_amount: "1000" });
    if (action === "sellable") return table({ enable_amount: "1000" });
    if (action === "orders")
      return table({
        entrust_no: "1",
        exchange_type: "1",
        stock_account: "A123",
        stock_code: "600000",
        stock_name: "浦发银行",
        entrust_bs: "2",
        entrust_price: "10.00",
        entrust_amount: "100",
        business_amount: "0",
        withdraw_amount: "0",
        entrust_status: "2",
        entrust_prop: "0",
        entrust_date: "20261127",
      });
    if (action === "submitOrder" || action === "cancelOrder")
      throw new BrokerFailure("连接断开", false, true);
    return [];
  });
  await expect(
    client3.submitOrder(
      {
        sessionId: "11111111-1111-4111-8111-111111111111",
        clientRequestId: "22222222-2222-4222-8222-222222222222",
        exchangeCode: "1",
        stockCode: "600000",
        stockAccount: "A123",
        side: "sell",
        orderType: "limit",
        price: "10.00",
        quantity: "100",
        confirmed: true,
      },
      signal,
    ),
  ).rejects.toMatchObject({ outcomeUnknown: true, connectionLost: true });
  await expect(
    client3.cancelOrder(
      {
        sessionId: "11111111-1111-4111-8111-111111111111",
        clientRequestId: "33333333-3333-4333-8333-333333333333",
        target: {
          entrustNo: "1",
          exchangeCode: "1",
          stockAccount: "A123",
          stockCode: "600000",
          stockName: "浦发银行",
          side: "sell",
          price: "10.00",
          quantity: "100",
          filledQuantity: "0",
          entrustDate: "20261127",
        },
        confirmed: true,
      },
      signal,
    ),
  ).rejects.toMatchObject({ outcomeUnknown: true, connectionLost: true });
  client3.close();
});
