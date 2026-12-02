import { TradingSchedule } from "../../../runtime/trading-schedule";
import { afterEach, expect, it, vi } from "vitest";
import type { BrokerStatus } from "@shared/contracts/broker";
import { YongjinbaoClient, type TradingClient } from "../../../providers/yjb";
import type { BrokerTransport, Operation } from "../../../providers/yjb/tcp/connection";
import type { Row, Table } from "../../../providers/yjb/protocol";
import { BrokerService } from "./service";
import {
  BrokerFailure,
  BrokerRejection,
  BrokerSessionExpired,
} from "../../../providers/yjb/tcp/connection";
import {
  brokerCancelOrderSchema,
  type BrokerCancelOrderResult,
} from "@shared/contracts/broker-trading";
import { brokerBankTransferSchema } from "@shared/contracts/broker-query";

const device = "11111111-1111-4111-8111-111111111111";
const signal = () => new AbortController().signal;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
function fixture(
  calendar: { isTradingTime(signal: AbortSignal): Promise<boolean> } = new TradingSchedule(),
) {
  const client: TradingClient = {
    open: true,
    accountProfile: { clientName: "测试客户", companyName: "国金证券" },
    login: vi.fn(async () => {}),
    keepAlive: vi.fn(async () => {}),
    close: vi.fn(),
    funds: vi.fn(async () => ({
      summary: { asset_balance: "12345678901234567.89", fund_balance: "0" },
      available: { enable_balance: "0" },
    })),
    positions: vi.fn(async () => ({ rows: [], pages: 1 })),
    shareholders: vi.fn(async () => []),
    prepareStrategySell: vi.fn(async () => {}),
    orderAccounts: vi.fn(async () => ({
      selection: null,
      message: "未找到该证券，请核对证券代码。",
    })),
    capacity: vi.fn(async () => ({
      maxQuantity: "1000",
      singleOrderLimit: "1000000",
      stockName: "合成证券",
      stockType: "0",
      priceTick: "0.010",
      quantityUnit: "100",
      minimumBuyQuantity: "100",
    })),
    orders: vi.fn(async () => ({ rows: [], pages: 1 })),
    submitOrder: vi.fn<TradingClient["submitOrder"]>(async (_input, _signal, beforeWrite) => {
      beforeWrite?.();
      return "SYNTHETIC_ORDER";
    }),
    cancelOrder: vi.fn<TradingClient["cancelOrder"]>(async (_input, _signal, beforeWrite) => {
      beforeWrite?.();
    }),
    cancelOrders: vi.fn(async () => []),
    positionSummary: vi.fn(async () => ({
      currency: "CNY" as const,
      holdingProfit: "0.00",
      todayProfit: "0.00",
      note: null,
    })),
    records: vi.fn(async () => {
      throw new BrokerFailure("未配置查询夹具。");
    }),
    bankCards: vi.fn(async () => ({ cards: [] })),
    bankFunds: vi.fn(async () => {
      throw new BrokerFailure("未配置银行卡资金夹具。");
    }),
    bankBalance: vi.fn(async () => {
      throw new BrokerFailure("未配置余额夹具。");
    }),
    bankTransfer: vi.fn(async () => {
      throw new BrokerFailure("转账未发送。");
    }),
  };
  return { client, service: new BrokerService(async () => client, calendar) };
}
const login = (service: BrokerService, idleLockEnabled = false) =>
  service.invoke(
    {
      action: "login",
      credentials: { account: "1234567890", password: "SYNTHETIC_SECRET" },
      idleLockEnabled,
    },
    device,
    signal(),
  ) as Promise<BrokerStatus>;
it("撤成后的持仓读取独立于此前仍在途的403", async () => {
  const { service, client } = fixture();
  const sessionId = (await login(service)).sessionId!;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(client.positions).mockImplementationOnce(async () => {
    await gate;
    return { rows: [], pages: 1 };
  });
  const earlier = service.invoke({ action: "positions", sessionId }, undefined, signal(), true);
  try {
    const fresh = service.invoke(
      { action: "positions", sessionId, afterOrder: device },
      undefined,
      signal(),
      true,
    );
    expect(client.positions).toHaveBeenCalledTimes(2);
    await expect(fresh).resolves.toMatchObject({ complete: true });
  } finally {
    release();
    await earlier;
    service.logout();
  }
});
it("跨页面同范围在途资金共享，单个读取者取消不影响另一方，交易后的读取不复用旧请求", async () => {
  const { service, client } = fixture();
  const status = await login(service);
  const sessionId = status.sessionId!;
  let finish!: () => void;
  vi.mocked(client.funds).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      summary: { asset_balance: "10", fund_balance: "10" },
      available: { enable_balance: "10" },
    };
  });
  const first = new AbortController();
  const a = service.invoke(
    { action: "funds", sessionId, queryId: device },
    undefined,
    first.signal,
  );
  const b = service.invoke(
    { action: "funds", sessionId, queryId: "22222222-2222-4222-8222-222222222222" },
    undefined,
    signal(),
  );
  const cancelled = expect(a).rejects.toThrow();
  first.abort();
  await cancelled;
  expect(client.funds).toHaveBeenCalledOnce();
  const write = service.invoke(
    {
      action: "submitOrder",
      sessionId,
      clientRequestId: device,
      confirmed: true,
      stockCode: "600000",
      exchangeCode: "1",
      stockAccount: "SYNTHETIC",
      side: "buy",
      price: "10",
      quantity: "100",
      orderType: "limit",
    },
    undefined,
    signal(),
  );
  const c = service.invoke({ action: "funds", sessionId }, undefined, signal());
  finish();
  await expect(b).resolves.toMatchObject({ availableCash: "10" });
  await expect(write).resolves.toMatchObject({ outcome: "accepted" });
  await expect(c).resolves.toMatchObject({ availableCash: "0" });
  expect(client.funds).toHaveBeenCalledTimes(2);
  service.logout();
});
it("自动卖单回执通知窗口时标明来源，成交与手动通知仍触发策略同步", async () => {
  const { service, client } = fixture();
  const sessionId = (await login(service)).sessionId!;
  const changed = vi.fn();
  service.onDataChanged = changed;
  const guard = vi.fn();
  await service.invoke(
    {
      action: "submitOrder",
      sessionId,
      clientRequestId: device,
      confirmed: true,
      stockCode: "600000",
      exchangeCode: "1",
      stockAccount: "SYNTHETIC",
      side: "sell",
      price: "10",
      quantity: "100",
      orderType: "limit",
    },
    undefined,
    signal(),
    true,
    guard,
  );
  expect(vi.mocked(client.submitOrder).mock.calls[0]?.[3]).toBe(true);
  expect(guard).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    { sessionId, reason: "trade", stockCode: "600000" },
    "strategy",
  );
  service.logout();
});
it.each(["submitOrder", "cancelOrder"] as const)(
  "%s 响应触发后端刷新，发起者退出仍通知其他窗口需求",
  async (action) => {
    vi.useFakeTimers();
    const { service, client } = fixture();
    const status = await login(service);
    const sessionId = status.sessionId!;
    const changed = vi.fn();
    service.onDataChanged = changed;
    const controller = new AbortController();
    const common = { sessionId, clientRequestId: device, confirmed: true as const };
    const order = {
      stockCode: "600000",
      exchangeCode: "1" as const,
      stockAccount: "SYNTHETIC",
      side: "buy" as const,
      price: "10",
      quantity: "100",
    };
    if (action === "submitOrder")
      vi.mocked(client.submitOrder).mockImplementationOnce(
        async (_input, transport, beforeWrite) => {
          beforeWrite?.();
          controller.abort();
          expect(transport.aborted).toBe(false);
          return "order";
        },
      );
    else
      vi.mocked(client.cancelOrder).mockImplementationOnce(
        async (_input, transport, beforeWrite) => {
          beforeWrite?.();
          controller.abort();
          expect(transport.aborted).toBe(false);
        },
      );
    const request =
      action === "submitOrder"
        ? { action, ...common, ...order, orderType: "limit" as const }
        : {
            action,
            ...common,
            target: {
              ...order,
              entrustNo: "1",
              stockName: "合成",
              filledQuantity: "0",
              entrustDate: "20261104",
            },
          };
    await expect(service.invoke(request, undefined, controller.signal)).resolves.toMatchObject({
      outcome: "accepted",
    });
    expect(changed).toHaveBeenCalledExactlyOnceWith({
      sessionId,
      reason: "trade",
      stockCode: "600000",
    });
    expect(client[action]).toHaveBeenCalledOnce();
    service.logout();
  },
);
it("写入受理只通知一次，时间推进不会补查或重复写入", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const status = await login(service);
  const sessionId = status.sessionId!;
  const changed = vi.fn();
  service.onDataChanged = changed;
  await service.invoke(
    {
      action: "submitOrder",
      sessionId,
      clientRequestId: device,
      confirmed: true,
      stockCode: "600000",
      exchangeCode: "1",
      stockAccount: "SYNTHETIC",
      side: "buy",
      price: "10",
      quantity: "100",
      orderType: "limit",
    },
    undefined,
    signal(),
  );
  expect(changed).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(changed.mock.calls.map(([event]) => event.reason)).toEqual(["trade"]);
  expect(client.submitOrder).toHaveBeenCalledOnce();
  service.logout();
});
it("当日委托只交付买卖和撤销语义，未知或缺失来源状态保持null", async () => {
  const { service, client } = fixture();
  const status = await login(service);
  const row = {
    entrust_no: "123",
    exchange_type: "2",
    stock_account: "SYNTHETIC",
    stock_code: "300370",
    stock_name: "合成股票",
    entrust_price: "1.9400",
    entrust_amount: "100",
    business_amount: "0",
    withdraw_amount: "100",
    entrust_date: "20261028",
  };
  vi.mocked(client.orders).mockResolvedValueOnce({
    pages: 1,
    rows: [
      { ...row, entrust_bs: "1", entrust_status: "5" },
      { ...row, entrust_bs: "2", entrust_status: "6" },
      { ...row, entrust_bs: "9", entrust_status: "8" },
      row,
    ],
  });
  const result = await service.invoke(
    { action: "orders", sessionId: status.sessionId!, queryId: device },
    undefined,
    signal(),
  );
  expect(result).toMatchObject({
    orders: [
      { side: "buy", cancellationState: "partial", price: "1.9400" },
      { side: "sell", cancellationState: "full", price: "1.9400" },
      { side: null, cancellationState: null },
      { side: null, cancellationState: null },
    ],
  });
  expect(JSON.stringify(result)).not.toMatch(/sideCode|statusCode|entrust_bs|entrust_status/);
  service.logout();
});
it("调度action不会混入严格撤单和转账业务参数，实际校验器可通过", async () => {
  const { service, client } = fixture();
  const status = await login(service);
  vi.mocked(client.cancelOrder).mockImplementationOnce(async (input) => {
    brokerCancelOrderSchema.parse(input);
  });
  const request = {
    action: "cancelOrder" as const,
    sessionId: status.sessionId!,
    clientRequestId: device,
    confirmed: true as const,
    target: {
      entrustNo: "123",
      exchangeCode: "1" as const,
      stockAccount: "SYNTHETIC",
      stockCode: "603030",
      stockName: "合成股票",
      side: "buy" as const,
      price: "1.94",
      quantity: "100",
      filledQuantity: "0",
      entrustDate: "20261028",
    },
  };
  expect(await service.invoke(request, undefined, signal())).toMatchObject({ outcome: "accepted" });
  expect(vi.mocked(client.cancelOrder).mock.calls[0]![0]).not.toHaveProperty("action");
  vi.mocked(client.bankTransfer).mockImplementationOnce(async (input) => {
    brokerBankTransferSchema.parse(input);
    return { outcome: "accepted", serialNo: "123", message: "合成回执" };
  });
  expect(
    await service.invoke(
      {
        action: "bankTransfer",
        sessionId: status.sessionId!,
        clientRequestId: "22222222-2222-4222-8222-222222222222",
        cardId: "SYNTHETIC",
        direction: "bankToBroker",
        amount: "1.00",
        password: "",
        confirmed: true,
      },
      undefined,
      signal(),
    ),
  ).toMatchObject({ outcome: "accepted" });
  expect(vi.mocked(client.bankTransfer).mock.calls[0]![0]).not.toHaveProperty("action");
  service.logout();
});
it("撤单同请求去重，已提交仅为受理，未知结果不会重发且保留委托身份", async () => {
  const { service, client } = fixture();
  const status = await login(service);
  const request = {
    action: "cancelOrder" as const,
    sessionId: status.sessionId!,
    clientRequestId: device,
    confirmed: true as const,
    target: {
      entrustNo: "123",
      exchangeCode: "2" as const,
      stockAccount: "SYNTHETIC",
      stockCode: "300370",
      stockName: "合成股票",
      side: "buy" as const,
      price: "1.94",
      quantity: "100",
      filledQuantity: "0",
      entrustDate: "20261028",
    },
  };
  vi.mocked(client.cancelOrder).mockRejectedValueOnce(new BrokerFailure("UNKNOWN", true));
  const result = await service.invoke(request, undefined, signal());
  expect(result).toMatchObject({ outcome: "unknown", target: request.target });
  expect(await service.invoke(request, undefined, signal())).toEqual(result);
  expect(client.cancelOrder).toHaveBeenCalledOnce();
  service.logout();
});
it("不同页面业务在共享连接上并发各自发送，互不阻塞", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  let release!: () => void;
  vi.mocked(client.funds).mockImplementationOnce(async () => {
    await new Promise<void>((done) => {
      release = done;
    });
    return {
      summary: { asset_balance: "10", fund_balance: "10" },
      available: { enable_balance: "10" },
    };
  });
  const first = service.invoke(
    { action: "funds", sessionId: status.sessionId! },
    undefined,
    signal(),
  );
  const second = service.invoke(
    { action: "shareholders", sessionId: status.sessionId!, queryId: device },
    undefined,
    signal(),
  );
  const third = service.invoke(
    { action: "positions", sessionId: status.sessionId! },
    undefined,
    signal(),
  );
  expect(client.shareholders).toHaveBeenCalledOnce();
  expect(client.positions).toHaveBeenCalledOnce();
  await expect(Promise.all([second, third])).resolves.toHaveLength(2);
  release();
  await expect(first).resolves.toHaveProperty("availableCash", "10");
  service.logout();
});
it("在途查询可独立取消，退出中止未完成操作且不在新账户重放", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  let release!: () => void;
  let releaseOrder!: (value: string) => void;
  vi.mocked(client.shareholders).mockImplementationOnce(async () => {
    await new Promise<void>((done) => {
      release = done;
    });
    return [];
  });
  vi.mocked(client.submitOrder).mockImplementationOnce(
    () =>
      new Promise<string>((done) => {
        releaseOrder = done;
      }),
  );
  const first = service.invoke(
    { action: "shareholders", sessionId: status.sessionId!, queryId: device },
    undefined,
    signal(),
  );
  const controller = new AbortController();
  controller.abort();
  const cancelled = service.invoke(
    { action: "positions", sessionId: status.sessionId! },
    undefined,
    controller.signal,
  );
  const writing = service.invoke(submitRequest(status.sessionId!), undefined, signal());
  const settled = Promise.allSettled([first, cancelled, writing]);
  service.logout();
  await login(service);
  release();
  releaseOrder("LATE_ORDER");
  expect((await settled).map((result) => result.status)).toEqual([
    "rejected",
    "rejected",
    "fulfilled",
  ]);
  await expect(writing).resolves.toMatchObject({ outcome: "rejected" });
  expect(client.positions).not.toHaveBeenCalled();
  expect(client.submitOrder).toHaveBeenCalledOnce();
  service.logout();
});
it("账户保活与业务读取在共享连接上并发执行，互不阻塞", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture(),
    status = await login(service);
  let release!: () => void;
  vi.mocked(client.keepAlive).mockReturnValueOnce(
    new Promise((done) => {
      release = done;
    }),
  );
  await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
  const reading = service.invoke(
    { action: "funds", sessionId: status.sessionId! },
    undefined,
    signal(),
  );
  expect(client.funds).toHaveBeenCalledOnce();
  await expect(reading).resolves.toHaveProperty("availableCash");
  release();
  service.logout();
});
it("转账未知回执保留流水号，同一请求不重发且密码用后释放", async () => {
  const { client, service } = fixture();
  try {
    const status = await login(service);
    vi.mocked(client.bankTransfer).mockResolvedValue({
      outcome: "unknown",
      serialNo: "123",
      message: "请核对流水",
    });
    const input = {
      action: "bankTransfer" as const,
      sessionId: status.sessionId!,
      clientRequestId: device,
      cardId: "synthetic",
      direction: "bankToBroker" as const,
      amount: "1.00",
      password: "BANK_SECRET",
      confirmed: true as const,
    };
    const request = { ...input };
    const first = await service.invoke(request, device, signal());
    expect(first).toMatchObject({ outcome: "unknown", serialNo: "123" });
    expect(request.password).toBe("");
    expect(await service.invoke({ ...input }, device, signal())).toEqual(first);
    expect(client.bankTransfer).toHaveBeenCalledOnce();
    await expect(service.invoke({ ...input, amount: "2.00" }, device, signal())).rejects.toThrow(
      "更换参数",
    );
  } finally {
    service.logout();
  }
});
it("银行只读错误保留有效券商会话，密码不留在请求对象", async () => {
  const { service } = fixture();
  try {
    const status = await login(service);
    const request = {
      action: "bankBalance" as const,
      sessionId: status.sessionId!,
      queryId: device,
      cardId: "synthetic",
      password: "BANK_SECRET",
    };
    await expect(service.invoke(request, device, signal())).rejects.toThrow("余额夹具");
    expect(request.password).toBe("");
    expect(service.status().phase).toBe("ready");
  } finally {
    service.logout();
  }
});
it("自动匹配的空结果不退出有效会话，随后仍可查询资金", async () => {
  const { service } = fixture();
  try {
    const status = await login(service);
    expect(
      await service.invoke(
        {
          action: "orderAccounts",
          sessionId: status.sessionId!,
          queryId: device,
          stockCode: "999999",
        },
        undefined,
        signal(),
      ),
    ).toMatchObject({
      sessionId: status.sessionId,
      stockCode: "999999",
      selection: null,
      message: expect.any(String),
    });
    expect(service.status().phase).toBe("ready");
    await expect(
      service.invoke({ action: "funds", sessionId: status.sessionId! }, undefined, signal()),
    ).resolves.toMatchObject({ availableCash: "0" });
  } finally {
    service.logout();
  }
});
const submitRequest = (sessionId: string) => ({
  action: "submitOrder" as const,
  sessionId,
  clientRequestId: "22222222-2222-4222-8222-222222222222",
  stockAccount: "SYNTHETIC_ACCOUNT",
  exchangeCode: "1" as const,
  stockCode: "600000",
  side: "buy" as const,
  orderType: "limit" as const,
  price: "10.01",
  quantity: "100",
  confirmed: true as const,
});

it.each([false, true])(
  "发送边界区分关闭页面与完成交易，保留会话及去重结果：发送后=%s",
  async (sent) => {
    const { service, client } = fixture();
    const status = await login(service),
      caller = new AbortController();
    let finish!: () => void;
    let transport!: AbortSignal;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    vi.mocked(client.submitOrder).mockImplementationOnce(async (_request, signal, beforeWrite) => {
      transport = signal;
      if (sent) beforeWrite!();
      await gate;
      if (!sent) beforeWrite!();
      return "SYNTHETIC_RECEIPT";
    });
    const changed = vi.fn();
    service.onDataChanged = changed;
    const request = submitRequest(status.sessionId!);
    const pending = service.invoke(request, undefined, caller.signal);
    caller.abort();
    expect(transport.aborted).toBe(false);
    finish();
    const result = await pending;
    expect(result).toMatchObject({ outcome: sent ? "accepted" : "rejected" });
    expect(service.status().phase).toBe("ready");
    expect(client.close).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalledTimes(sent ? 1 : 0);
    expect(await service.invoke(request, undefined, signal())).toEqual(result);
    expect(client.submitOrder).toHaveBeenCalledOnce();
    service.logout();
  },
);

it("关闭页面后银行回执继续由后端接收，原结果可去重复用且通知其他页面", async () => {
  const { service, client } = fixture(),
    caller = new AbortController();
  const status = await login(service);
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(client.bankTransfer).mockImplementationOnce(
    async (_request, transport, beforeWrite) => {
      beforeWrite!();
      await gate;
      expect(transport.aborted).toBe(false);
      return { outcome: "accepted", serialNo: "123", message: "合成回执" };
    },
  );
  const request = {
    action: "bankTransfer" as const,
    sessionId: status.sessionId!,
    clientRequestId: device,
    cardId: "SYNTHETIC",
    direction: "bankToBroker" as const,
    amount: "1.00",
    password: "",
    confirmed: true as const,
  };
  const changed = vi.fn();
  service.onDataChanged = changed;
  const pending = service.invoke({ ...request }, undefined, caller.signal);
  caller.abort();
  finish();
  const result = await pending;
  expect(result).toMatchObject({ outcome: "accepted", serialNo: "123" });
  expect(await service.invoke({ ...request }, undefined, signal())).toEqual(result);
  expect(client.bankTransfer).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledExactlyOnceWith({
    sessionId: status.sessionId,
    reason: "transfer",
    stockCode: null,
  });
  expect(service.status().phase).toBe("ready");
  service.logout();
});

it("账户退出仍中止已发送写入的等待，结果未知且不在新会话重放", async () => {
  const { service, client } = fixture();
  const status = await login(service);
  vi.mocked(client.submitOrder).mockImplementationOnce(async (_request, transport, beforeWrite) => {
    beforeWrite!();
    await new Promise<void>((_resolve, reject) => {
      transport.addEventListener("abort", () => reject(new BrokerFailure("会话结束", true)), {
        once: true,
      });
    });
    return "unreachable";
  });
  const pending = service.invoke(submitRequest(status.sessionId!), undefined, signal());
  service.logout();
  await expect(pending).resolves.toMatchObject({ outcome: "unknown" });
  expect(service.status().phase).toBe("signedOut");
  expect(client.submitOrder).toHaveBeenCalledOnce();
});

it("并发重复点击与完成后重复请求使用同一结果，不重复委托", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  let resolve!: (value: string) => void;
  vi.mocked(client.submitOrder).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const request = submitRequest(status.sessionId!);
  const first = service.invoke(request, undefined, signal());
  const second = service.invoke({ ...request }, undefined, signal());
  await expect(service.invoke({ ...request, price: "10.02" }, undefined, signal())).rejects.toThrow(
    "更换参数",
  );
  resolve("SYNTHETIC_ENTRUST");
  const result = await first;
  expect(await second).toEqual(result);
  expect(await service.invoke(request, undefined, signal())).toEqual(result);
  const reordered = Object.fromEntries(Object.entries(request).reverse()) as typeof request;
  expect(await service.invoke(reordered, undefined, signal())).toEqual(result);
  expect(result).toMatchObject({ outcome: "accepted", entrustNo: "SYNTHETIC_ENTRUST" });
  expect(client.submitOrder).toHaveBeenCalledTimes(1);
  service.logout();
});
it("未知结果断开会话但保留本次请求结果，重复请求不重发", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  const request = submitRequest(status.sessionId!);
  vi.mocked(client.submitOrder).mockRejectedValueOnce(new BrokerFailure("SYNTHETIC_UNKNOWN", true));
  const first = await service.invoke(request, undefined, signal());
  expect(first).toMatchObject({ outcome: "unknown", entrustNo: null });
  expect(service.status().phase).toBe("disconnected");
  expect(service.status().resumeBlocked).toBe(true);
  expect(await service.invoke(request, undefined, signal())).toEqual(first);
  expect(client.submitOrder).toHaveBeenCalledTimes(1);
  service.logout();
});
it("明确拒绝保留当前登录状态；取消读取不关闭仍可用的共享连接", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  vi.mocked(client.submitOrder).mockRejectedValueOnce(
    new BrokerFailure("券商拒绝请求（错误码 42）。"),
  );
  expect(await service.invoke(submitRequest(status.sessionId!), undefined, signal())).toMatchObject(
    { outcome: "rejected" },
  );
  let resolve!: (rows: []) => void;
  vi.mocked(client.shareholders).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const controller = new AbortController();
  const pending = service.invoke(
    { action: "shareholders", sessionId: status.sessionId!, queryId: device },
    undefined,
    controller.signal,
  );
  const transportSignal = vi.mocked(client.shareholders).mock.calls[0]![0];
  controller.abort();
  expect(transportSignal.aborted).toBe(false);
  resolve([]);
  await expect(pending).rejects.toThrow();
  expect(service.status().sessionId).toBe(status.sessionId);
  service.logout();
});
it("保活按20分钟触发，失败使会话失效且不自动认证，退出后停止计时", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  await login(service);
  await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
  expect(client.keepAlive).toHaveBeenCalledTimes(1);
  vi.mocked(client.keepAlive).mockRejectedValueOnce(new Error("SYNTHETIC_FAILURE"));
  await vi.advanceTimersByTimeAsync(20 * 60 * 1000);
  expect(service.status()).toMatchObject({ phase: "disconnected", sessionId: null });
  expect(service.status().resumeBlocked).toBe(false);
  expect(client.login).toHaveBeenCalledTimes(1);
  service.logout();
  await vi.advanceTimersByTimeAsync(40 * 60 * 1000);
  expect(client.keepAlive).toHaveBeenCalledTimes(2);
});
it("状态不包含口令或令牌，资金保留精度和缺值；退出拒绝旧会话", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  expect(status.accountMasked).toBe("****7890");
  expect(status).toMatchObject({ clientName: "测试客户", companyName: "国金证券" });
  expect(JSON.stringify(status)).not.toContain("SYNTHETIC_SECRET");
  const request = { action: "funds" as const, sessionId: status.sessionId! };
  expect(await service.invoke(request, undefined, signal())).toMatchObject({
    totalAssets: "12345678901234567.89",
    availableCash: "0",
    marketValue: null,
  });
  service.logout();
  expect(service.status()).toMatchObject({ clientName: null, companyName: null });
  await expect(service.invoke(request, undefined, signal())).rejects.toThrow("会话已变化");
  expect(client.close).toHaveBeenCalled();
});
it("退出后重登，旧账户的迟到查询不得返回或破坏新会话", async () => {
  const { service, client } = fixture(),
    before = await login(service);
  let resolve!: (value: {
    summary: { asset_balance: string; fund_balance: string };
    available: { enable_balance: string };
  }) => void;
  vi.mocked(client.funds).mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const pending = service.invoke(
    { action: "funds", sessionId: before.sessionId! },
    undefined,
    signal(),
  );
  service.logout();
  const after = await login(service);
  resolve({
    summary: { asset_balance: "1", fund_balance: "0" },
    available: { enable_balance: "0" },
  });
  await expect(pending).rejects.toThrow();
  expect(service.status().sessionId).toBe(after.sessionId);
});
it("取消登录期间创建的连接会关闭，不发送密码", async () => {
  const { client } = fixture();
  let resolve!: (value: TradingClient) => void;
  const service = new BrokerService(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const pending = login(service);
  service.logout();
  resolve(client);
  await expect(pending).rejects.toThrow();
  expect(client.login).not.toHaveBeenCalled();
  expect(client.close).toHaveBeenCalled();
  expect(service.status().phase).toBe("signedOut");
});

it("持仓保留来源币种与证券类别，不向界面交付账户身份字段", async () => {
  const { service, client } = fixture(),
    status = await login(service);
  vi.mocked(client.positions).mockResolvedValueOnce({
    pages: 1,
    rows: [
      {
        exchange_type: "1",
        money_type: "0",
        stock_type: "0",
        stock_code: "600000",
        stock_name: "合成股票",
        current_amount: "100",
        hold_amount: "300",
        enable_amount: "0",
        last_price: "10.23",
        fund_account: "SYNTHETIC_PRIVATE_ACCOUNT",
      },
    ],
  });
  const result = await service.invoke(
    { action: "positions", sessionId: status.sessionId! },
    undefined,
    signal(),
  );
  expect(result).toMatchObject({
    complete: true,
    positions: [
      {
        currencyCode: "0",
        stockType: "0",
        quantity: "100",
        dayStartQuantity: "300",
        availableQuantity: "0",
        lastPrice: "10.23",
        costPrice: null,
      },
    ],
  });
  expect(JSON.stringify(result)).not.toContain("SYNTHETIC_PRIVATE_ACCOUNT");
});

it("已成功会话断线后按3秒重新建连认证并更换会话身份，退出取消后续恢复", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const create = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  const before = await login(service);
  first.onClose!(new BrokerFailure("连接断开", false, true));
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(2999);
  expect(create).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(second.login).toHaveBeenCalledWith(
    "1234567890",
    "SYNTHETIC_SECRET",
    expect.any(AbortSignal),
  );
  expect(service.status().phase).toBe("ready");
  expect(service.status().sessionId).not.toBe(before.sessionId);
  await expect(
    service.invoke({ action: "funds", sessionId: before.sessionId! }, undefined, signal()),
  ).rejects.toThrow("会话已变化");
  second.onClose!(new BrokerFailure("连接断开", false, true));
  service.logout();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(create).toHaveBeenCalledTimes(2);
  expect(service.status().phase).toBe("signedOut");
});

it("建连失败持续按3秒重试；重新认证被明确拒绝立即停止", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const create = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  await login(service);
  vi.mocked(second.login).mockRejectedValueOnce(new BrokerRejection("券商拒绝请求（错误码 9）。"));
  first.onClose!(new BrokerFailure("断线", false, true));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(create).toHaveBeenCalledTimes(3);
  expect(second.login).toHaveBeenCalledTimes(1);
  expect(service.status()).toMatchObject({
    phase: "disconnected",
    message: expect.stringContaining("错误码 9"),
    resumeBlocked: true,
  });
  service.logout();
});

it("退出中断尚未完成的重连，迟到连接不得发送密码", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  let finish!: (value: TradingClient) => void;
  const create = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockImplementationOnce(
      () =>
        new Promise<TradingClient>((resolve) => {
          finish = resolve;
        }),
    );
  const service = new BrokerService(create);
  await login(service);
  first.onClose!(new BrokerFailure("断线", false, true));
  await vi.advanceTimersByTimeAsync(3000);
  service.logout();
  finish(second);
  await vi.advanceTimersByTimeAsync(0);
  expect(second.login).not.toHaveBeenCalled();
  expect(second.close).toHaveBeenCalled();
  expect(service.status().phase).toBe("signedOut");
});

it("开启锁定后保活不会延长60分钟本地有效期，普通业务会延长", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const state = await login(service, true);
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  expect(service.status().phase).toBe("ready");
  await service.invoke({ action: "funds", sessionId: state.sessionId! }, undefined, signal());
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  expect(service.status().phase).toBe("ready");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.status()).toMatchObject({
    phase: "disconnected",
    message: expect.stringContaining("60分钟"),
    resumeBlocked: true,
  });
  expect(client.login).toHaveBeenCalledTimes(1);
  service.logout();
});

it("重连返回不同资金账户时拒绝恢复，不混用账户数据", async () => {
  vi.useFakeTimers();
  const first = { ...fixture().client, accountIdentity: "SYNTHETIC_A" };
  const second = { ...fixture().client, accountIdentity: "SYNTHETIC_B" };
  const create = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  await login(service);
  first.onClose!(new BrokerFailure("断线", false, true));
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.status()).toMatchObject({
    phase: "disconnected",
    message: expect.stringContaining("不同资金账户"),
    resumeBlocked: true,
  });
  expect(second.funds).not.toHaveBeenCalled();
  service.logout();
});

it("委托在连接中断后保持结果未知，恢复登录不会重发委托（即便异常先于onClose到达）", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const service = new BrokerService(
    vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
  );
  const before = await login(service);
  let reject!: (reason: Error) => void;
  vi.mocked(first.submitOrder).mockImplementationOnce((_input, _signal, beforeWrite) => {
    beforeWrite?.();
    return new Promise((_resolve, fail) => {
      reject = fail;
    });
  });
  const request = submitRequest(before.sessionId!);
  const pending = service.invoke(request, undefined, signal());
  const lost = new BrokerFailure("网络断开", false, true);
  reject(lost);
  const result = await pending;
  expect(result).toMatchObject({ outcome: "unknown" });
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.status().phase).toBe("ready");
  expect(await service.invoke(request, undefined, signal())).toEqual(result);
  expect(first.submitOrder).toHaveBeenCalledTimes(1);
  expect(second.submitOrder).not.toHaveBeenCalled();
  service.logout();
});

it("建连失败无次数上限每3秒持续重试，登录超时15秒冷却恢复，保活断网自动重连，协议错误不重连", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    timeoutClient = fixture().client,
    recovered = fixture().client,
    afterKeepAlive = fixture().client;
  vi.mocked(timeoutClient.login).mockRejectedValueOnce(
    new BrokerFailure("券商登录结果未确认，请核对后手动重试。", true, true),
  );
  const create = vi.fn().mockResolvedValueOnce(first);
  for (let i = 0; i < 6; i++) create.mockRejectedValueOnce(new Error("offline"));
  create
    .mockResolvedValueOnce(timeoutClient)
    .mockResolvedValueOnce(recovered)
    .mockResolvedValueOnce(afterKeepAlive);
  const service = new BrokerService(create);
  await login(service);
  first.onClose!(new BrokerFailure("断线", false, true));
  // 连续 6 轮建连失败（18 秒）仍保持 authenticating，第 7 轮连上后登录超时进入 15 秒冷却
  await vi.advanceTimersByTimeAsync(7 * 3000);
  expect(create).toHaveBeenCalledTimes(8);
  expect(timeoutClient.login).toHaveBeenCalledTimes(1);
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(14_999);
  expect(create).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(1);
  expect(create).toHaveBeenCalledTimes(9);
  expect(service.status().phase).toBe("ready");

  // 保活遇到断网也走 3 秒自动重连
  vi.mocked(recovered.keepAlive).mockRejectedValueOnce(
    new BrokerFailure("券商业务响应超时。", false, true),
  );
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.status().phase).toBe("ready");
  expect(afterKeepAlive.login).toHaveBeenCalledTimes(1);
  service.logout();

  // 协议解析失败仍不触发自动恢复
  const next = fixture();
  await login(next.service);
  next.client.onClose!(new BrokerFailure("协议解析失败"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(next.service.status().phase).toBe("disconnected");
  expect(next.service.status().resumeBlocked).toBe(false);
  expect(next.client.login).toHaveBeenCalledTimes(1);
  next.service.logout();
});

it("休眠跨过本地期限后即使计时器尚未执行，状态读取也终止会话", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  await login(service, true);
  vi.setSystemTime(Date.now() + 61 * 60_000);
  expect(service.status().phase).toBe("disconnected");
  expect(client.close).toHaveBeenCalled();
  expect(client.keepAlive).not.toHaveBeenCalled();
  service.logout();
});

it("成交查询认证过期时立即离开ready，中止并发在途读取并恢复新会话", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const create = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  const before = await login(service);
  vi.mocked(first.funds).mockImplementationOnce(
    (_signal) =>
      new Promise((_, reject) => {
        _signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
  );
  vi.mocked(first.records).mockRejectedValueOnce(
    new BrokerSessionExpired("命令103/402：330030 登录已过期"),
  );
  const inFlight = service.invoke(
    { action: "funds", sessionId: before.sessionId! },
    undefined,
    signal(),
  );
  const reading = service.invoke(
    {
      action: "records",
      sessionId: before.sessionId!,
      queryId: device,
      cursor: null,
      scope: {
        kind: "todayTrades",
        stockCode: "",
        currency: "0",
        cardId: null,
        startDate: null,
        endDate: null,
      },
    },
    undefined,
    signal(),
  );
  const dropped = expect(inFlight).rejects.toThrow("券商请求失败或已取消");
  await expect(reading).rejects.toBeInstanceOf(BrokerSessionExpired);
  await dropped;
  expect(service.status()).toMatchObject({
    phase: "authenticating",
    clientName: null,
    message: expect.stringContaining("登录已失效"),
  });
  expect(service.status().sessionId).not.toBe(before.sessionId);
  expect(first.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5000);
  expect(service.status().phase).toBe("ready");
  expect(second.login).toHaveBeenCalledOnce();
  expect(first.records).toHaveBeenCalledOnce();
  expect(second.records).not.toHaveBeenCalled();
  expect(second.funds).not.toHaveBeenCalled();
  service.logout();
});

it("普通业务拒绝不注销；保活认证失效则恢复，重新认证失败停止", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const create = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  const status = await login(service);
  vi.mocked(first.funds).mockRejectedValueOnce(new BrokerRejection("普通业务拒绝"));
  await expect(
    service.invoke({ action: "funds", sessionId: status.sessionId! }, undefined, signal()),
  ).rejects.toThrow("普通业务拒绝");
  expect(service.status().phase).toBe("ready");
  vi.mocked(first.keepAlive).mockRejectedValueOnce(new BrokerSessionExpired("330030"));
  vi.mocked(second.login).mockRejectedValueOnce(new BrokerRejection("认证被拒绝"));
  await vi.advanceTimersByTimeAsync(20 * 60_000);
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.status().phase).toBe("disconnected");
  expect(create).toHaveBeenCalledTimes(2);
  expect(second.login).toHaveBeenCalledOnce();
  service.logout();
});

it("新认证后首笔业务仍过期时停止恢复，不循环提交密码", async () => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const create = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const service = new BrokerService(create);
  for (const client of [first, second])
    vi.mocked(client.funds).mockRejectedValue(new BrokerSessionExpired("330030"));
  await login(service);
  await expect(
    service.invoke(
      { action: "funds", sessionId: service.status().sessionId! },
      undefined,
      signal(),
    ),
  ).rejects.toThrow("330030");
  await vi.advanceTimersByTimeAsync(5000);
  await expect(
    service.invoke(
      { action: "funds", sessionId: service.status().sessionId! },
      undefined,
      signal(),
    ),
  ).rejects.toThrow("330030");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.status().phase).toBe("disconnected");
  expect(create).toHaveBeenCalledTimes(2);
  service.logout();
});

it.each([false, true])("写入遇到认证失效不重放，矛盾回执保持未知：%s", async (outcomeUnknown) => {
  vi.useFakeTimers();
  const first = fixture().client,
    second = fixture().client;
  const service = new BrokerService(
    vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second),
  );
  const status = await login(service);
  const request = submitRequest(status.sessionId!);
  vi.mocked(first.submitOrder).mockRejectedValueOnce(
    new BrokerSessionExpired("330030", outcomeUnknown),
  );
  const result = await service.invoke(request, undefined, signal());
  expect(result).toMatchObject({ outcome: outcomeUnknown ? "unknown" : "rejected" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(service.status().phase).toBe("ready");
  expect(await service.invoke(request, undefined, signal())).toEqual(result);
  expect(first.submitOrder).toHaveBeenCalledOnce();
  expect(second.submitOrder).not.toHaveBeenCalled();
  service.logout();
});

it("多窗口共用3秒持仓快照，单次查询只读一次403，最后消费者释放停轮询", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-04T10:00:00+08:00"));
  const calendar = new TradingSchedule();
  vi.spyOn(calendar, "get").mockResolvedValue(["2026-11-04"]);
  const { service, client } = fixture(calendar);
  const sessionId = (await login(service)).sessionId!;
  const publish = vi.fn();
  service.onHoldingsChanged = publish;
  service.setHoldingsDemand("one", sessionId);
  service.setHoldingsDemand("two", sessionId);
  const snapshots = await Promise.all(
    [1, 2].map(() => service.invoke({ action: "holdings", sessionId }, undefined, signal())),
  );
  expect(snapshots[0]).toEqual(snapshots[1]);
  expect(client.positions).toHaveBeenCalledOnce();
  expect(client.positionSummary).toHaveBeenCalledWith(expect.any(AbortSignal), []);
  await vi.advanceTimersByTimeAsync(6000);
  expect(client.positions).toHaveBeenCalledTimes(3);
  expect(publish).toHaveBeenCalledTimes(3);
  expect(client.records).not.toHaveBeenCalled();
  expect(client.funds).not.toHaveBeenCalled();
  service.setHoldingsDemand("one", null);
  await vi.advanceTimersByTimeAsync(3000);
  expect(client.positions).toHaveBeenCalledTimes(4);
  service.setHoldingsDemand("two", null);
  await vi.advanceTimersByTimeAsync(6000);
  expect(client.positions).toHaveBeenCalledTimes(4);
  service.logout();
  calendar.dispose();
});
it.each([
  ["盘前", "2026-11-04T09:00:00+08:00", "2026-11-04"],
  ["午休", "2026-11-04T12:00:00+08:00", "2026-11-04"],
  ["收盘", "2026-11-04T15:05:00+08:00", "2026-11-04"],
  ["周末", "2026-11-07T10:00:00+08:00", "2026-11-06"],
  ["节假日", "2026-10-01T10:00:00+08:00", "2026-09-30"],
])("%s不自动查询，但显式刷新仍可单次读取", async (_, time, lastDay) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(time!));
  const calendar = new TradingSchedule();
  vi.spyOn(calendar, "get").mockResolvedValue([lastDay!]);
  const { service, client } = fixture(calendar);
  const sessionId = (await login(service)).sessionId!;
  service.setHoldingsDemand("one", sessionId);
  await vi.advanceTimersByTimeAsync(65000);
  expect(client.positions).not.toHaveBeenCalled();
  await service.invoke({ action: "holdings", sessionId }, undefined, signal());
  expect(client.positions).toHaveBeenCalledOnce();
  service.logout();
  calendar.dispose();
});
it("午休结束自动恢复，日历失败报告错误且不猜测交易日", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-04T12:59:00+08:00"));
  const calendar = new TradingSchedule();
  const get = vi.spyOn(calendar, "get").mockRejectedValue(new Error("日历不可用"));
  const { service, client } = fixture(calendar);
  const sessionId = (await login(service)).sessionId!;
  const publish = vi.fn();
  service.onHoldingsChanged = publish;
  service.setHoldingsDemand("one", sessionId);
  await vi.advanceTimersByTimeAsync(59000);
  expect(client.positions).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1000);
  expect(publish).toHaveBeenCalledWith({ kind: "error", sessionId, message: "日历不可用" });
  expect(client.positions).not.toHaveBeenCalled();
  get.mockResolvedValue(["2026-11-04"]);
  await vi.advanceTimersByTimeAsync(60000);
  expect(client.positions).toHaveBeenCalledOnce();
  expect(publish.mock.calls.at(-1)![0].kind).toBe("snapshot");
  service.logout();
  calendar.dispose();
});
it("慢持仓查询不积压周期，最后消费者释放后迟到结果不发布", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-04T10:00:00+08:00"));
  const calendar = new TradingSchedule();
  vi.spyOn(calendar, "get").mockResolvedValue(["2026-11-04"]);
  const { service, client } = fixture(calendar);
  const sessionId = (await login(service)).sessionId!;
  let finish!: () => void;
  vi.mocked(client.positions).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return { rows: [], pages: 1 };
  });
  const publish = vi.fn();
  service.onHoldingsChanged = publish;
  service.setHoldingsDemand("one", sessionId);
  await vi.advanceTimersByTimeAsync(12000);
  expect(client.positions).toHaveBeenCalledOnce();
  service.setHoldingsDemand("one", null);
  finish();
  await vi.advanceTimersByTimeAsync(3000);
  expect(client.positions).toHaveBeenCalledOnce();
  expect(publish).not.toHaveBeenCalled();
  service.logout();
  calendar.dispose();
});

it("批量发完后500ms仅刷新一次，迟到回执不阻塞关联读取，也不补刷新", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const { sessionId } = await login(service);
  const target = {
    entrustNo: "123",
    exchangeCode: "2" as const,
    stockAccount: "SYNTHETIC",
    stockCode: "300370",
    stockName: "合成股票",
    side: "buy" as const,
    price: "1.94",
    quantity: "100",
    filledQuantity: "0",
    entrustDate: "20261105",
  };
  let sent!: () => void, finish!: (results: BrokerCancelOrderResult[]) => void;
  vi.mocked(client.cancelOrders).mockImplementation((_request, _signal, onDispatched) => {
    sent = onDispatched;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const changed = vi.fn();
  service.onDataChanged = changed;
  const input = {
    action: "cancelOrders" as const,
    sessionId: sessionId!,
    clientRequestId: device,
    targets: [target],
    confirmed: true as const,
  };
  const pending = service.invoke(input, undefined, signal());
  const duplicate = service.invoke(input, undefined, signal());
  await vi.advanceTimersByTimeAsync(1000);
  expect(changed).not.toHaveBeenCalled();
  sent();
  await vi.advanceTimersByTimeAsync(499);
  expect(changed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(changed).toHaveBeenCalledExactlyOnceWith({ sessionId, reason: "trade", stockCode: null });
  await service.invoke({ action: "funds", sessionId: sessionId! }, undefined, signal());
  expect(client.funds).toHaveBeenCalledOnce();
  vi.mocked(client.cancelOrders).mockResolvedValueOnce([
    {
      sessionId: sessionId!,
      clientRequestId: "22222222-2222-4222-8222-222222222222",
      target,
      receivedAt: Date.now(),
      outcome: "rejected",
      message: "委托已撤，本轮未发送304",
    },
  ]);
  const nextWrite = service.invoke(
    { ...input, clientRequestId: "22222222-2222-4222-8222-222222222222" },
    undefined,
    signal(),
  );
  expect(client.cancelOrders).toHaveBeenCalledTimes(2);
  finish([
    {
      sessionId: sessionId!,
      clientRequestId: device,
      target,
      receivedAt: Date.now(),
      outcome: "accepted",
      message: "已提交",
    },
  ]);
  expect(await duplicate).toEqual(await pending);
  await nextWrite;
  expect(client.cancelOrders).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(changed).toHaveBeenCalledOnce();
  service.logout();
});
it("批量回执未齐时退出会话，取消500ms刷新且中止回执不会触发恢复", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const { sessionId } = await login(service);
  const target = {
    entrustNo: "123",
    exchangeCode: "2" as const,
    stockAccount: "SYNTHETIC",
    stockCode: "300370",
    stockName: "合成股票",
    side: "buy" as const,
    price: "1.94",
    quantity: "100",
    filledQuantity: "0",
    entrustDate: "20261105",
  };
  vi.mocked(client.cancelOrders).mockImplementation((input, transportSignal, dispatched) => {
    const completion = new Promise<BrokerCancelOrderResult[]>((resolve) => {
      transportSignal.addEventListener(
        "abort",
        () => {
          expect(client.onClose).toBeUndefined();
          resolve([
            {
              sessionId: input.sessionId,
              clientRequestId: input.clientRequestId,
              receivedAt: Date.now(),
              target,
              outcome: "unknown",
              message: "退出会话，结果未确认",
            },
          ]);
        },
        { once: true },
      );
    });
    dispatched();
    return completion;
  });
  const changed = vi.fn();
  service.onDataChanged = changed;
  const pending = service.invoke(
    {
      action: "cancelOrders",
      sessionId: sessionId!,
      clientRequestId: device,
      targets: [target],
      confirmed: true,
    },
    undefined,
    signal(),
  );
  service.logout();
  await pending;
  await vi.advanceTimersByTimeAsync(1000);
  expect(changed).not.toHaveBeenCalled();
});

async function fillFixture(side: "buy" | "sell" = "buy") {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-04T10:00:00+08:00"));
  const calendar = new TradingSchedule();
  const trading = vi.spyOn(calendar, "isTradingTime").mockResolvedValue(true);
  const { service, client } = fixture(calendar);
  const sessionId = (await login(service)).sessionId!;
  const request = { ...submitRequest(sessionId), side };
  let number = 0;
  vi.mocked(client.submitOrder).mockImplementation(async (_input, _signal, beforeWrite) => {
    beforeWrite?.();
    return String(++number);
  });
  const rows: Row[] = [];
  const orders = vi.mocked(client.orders).mockResolvedValue({ rows, pages: 1 });
  const changed = vi.fn();
  const filled = vi.fn();
  service.onDataChanged = changed;
  service.onTradeFilled = filled;
  service.setTradeDemand("auto-trading", sessionId);
  const submit = (automatic = false) =>
    service.invoke(
      { ...request, clientRequestId: crypto.randomUUID() },
      undefined,
      signal(),
      automatic,
      automatic ? () => {} : undefined,
    );
  const row = (entrustNo: string, quantity = 0, status = "2"): Row => ({
    exchange_type: request.exchangeCode,
    stock_account: request.stockAccount,
    stock_code: request.stockCode,
    stock_name: "模拟证券",
    entrust_bs: side === "buy" ? "1" : "2",
    entrust_no: entrustNo,
    entrust_price: request.price,
    entrust_amount: request.quantity,
    entrust_date: "2026-11-04",
    entrust_status: status,
    business_amount: String(quantity),
  });
  return {
    service,
    client,
    trading,
    sessionId,
    request,
    orders,
    rows,
    changed,
    filled,
    submit,
    row,
  };
}

it.each(["rejected", "unknown"] as const)("空闲和发单结果 %s 都不启动成交查询", async (outcome) => {
  const f = await fillFixture();
  f.rows.push(f.row("external", 100, "8"));
  await vi.advanceTimersByTimeAsync(5000);
  vi.mocked(f.client.submitOrder).mockRejectedValueOnce(
    outcome === "rejected" ? new BrokerRejection("废单") : new BrokerFailure("回执未确认", true),
  );
  await expect(f.submit()).resolves.toMatchObject({ outcome, entrustNo: null });
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.trading).not.toHaveBeenCalled();
  expect(f.orders).not.toHaveBeenCalled();
  expect(f.client.records).not.toHaveBeenCalled();
  expect(f.filled).not.toHaveBeenCalled();
  f.service.logout();
});

it("策略委托首轮缺失，部成只发布递增累计量，第四轮成足即停", async () => {
  const f = await fillFixture("sell");
  await expect(f.submit(true)).resolves.toMatchObject({ outcome: "accepted", entrustNo: "1" });
  f.changed.mockClear();
  await vi.advanceTimersByTimeAsync(300);
  f.rows.push(f.row("1", 40, "7"));
  await vi.advanceTimersByTimeAsync(300);
  f.rows[0] = f.row("1", 20, "7");
  await vi.advanceTimersByTimeAsync(300);
  expect(f.filled).toHaveBeenCalledTimes(1);
  f.rows[0] = f.row("1", 100, "7");
  await vi.advanceTimersByTimeAsync(300);
  const fill = { side: "sell", stockCode: f.request.stockCode, entrustNo: "1", date: "20261104" };
  const change = { sessionId: f.sessionId, reason: "trade", stockCode: f.request.stockCode };
  expect(f.changed.mock.calls).toEqual([
    [change, [{ ...fill, quantity: 40 }]],
    [change, [{ ...fill, quantity: 100 }]],
  ]);
  expect(f.filled).toHaveBeenLastCalledWith({ sessionId: f.sessionId, sides: ["sell"] });
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.orders).toHaveBeenCalledTimes(4);
  expect(f.client.records).not.toHaveBeenCalled();
  f.service.logout();
});

it("六轮均为300ms，仍在途则每秒读一次，终态后停止", async () => {
  const f = await fillFixture();
  f.rows.push(f.row("1"));
  await f.submit();
  for (let round = 0; round < 6; round++) {
    await vi.advanceTimersByTimeAsync(299);
    expect(f.orders).toHaveBeenCalledTimes(round);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.orders).toHaveBeenCalledTimes(round + 1);
  }
  await vi.advanceTimersByTimeAsync(999);
  expect(f.orders).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.orders).toHaveBeenCalledTimes(7);
  f.rows[0] = f.row("1", 100, "8");
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.orders).toHaveBeenCalledTimes(8);
  expect(f.filled).toHaveBeenCalledOnce();
  f.service.logout();
});

it.each(["6", "9"])("并发委托共享401，撤单或废单(%s)仅结束对应委托", async (status) => {
  const f = await fillFixture();
  await Promise.all([f.submit(), f.submit()]);
  f.rows.push(f.row("1", 0, status), f.row("2", 20, "7"), f.row("external", 100, "8"), {
    ...f.row("2", 100, "8"),
    stock_account: "OTHER_HOLDER",
  });
  f.changed.mockClear();
  await vi.advanceTimersByTimeAsync(300);
  expect(f.orders).toHaveBeenCalledTimes(1);
  expect(f.changed.mock.calls[0]?.[1]).toEqual([
    { side: "buy", stockCode: f.request.stockCode, entrustNo: "2", date: "20261104", quantity: 20 },
  ]);
  f.rows[0] = f.row("1", 100, "8");
  f.rows[1] = f.row("2", 60, "5");
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.orders).toHaveBeenCalledTimes(2);
  expect(f.changed).toHaveBeenCalledTimes(2);
  expect(f.changed.mock.calls[1]?.[1]).toMatchObject([{ entrustNo: "2", quantity: 60 }]);
  f.service.logout();
});

it.each(["cancelOrder", "cancelOrders"] as const)(
  "%s 受理后从慢查提速三轮，确认已撤即停",
  async (action) => {
    const f = await fillFixture();
    f.rows.push(f.row("1"));
    await f.submit();
    await vi.advanceTimersByTimeAsync(1800);
    const { exchangeCode, stockAccount, stockCode, side, price, quantity } = f.request;
    const target = {
      exchangeCode,
      stockAccount,
      stockCode,
      side,
      price,
      quantity,
      entrustNo: "1",
      entrustDate: "20261104",
      stockName: "模拟证券",
      filledQuantity: "0",
    };
    const common = {
      sessionId: f.sessionId,
      clientRequestId: crypto.randomUUID(),
      confirmed: true as const,
    };
    vi.mocked(f.client.cancelOrders).mockResolvedValueOnce([
      { ...common, receivedAt: Date.now(), outcome: "accepted", target, message: "已受理" },
    ]);
    await f.service.invoke(
      action === "cancelOrder"
        ? { ...common, action, target }
        : { ...common, action, targets: [target] },
      undefined,
      signal(),
    );
    await vi.advanceTimersByTimeAsync(900);
    expect(f.orders).toHaveBeenCalledTimes(9);
    f.rows[0] = f.row("1", 0, "6");
    await vi.advanceTimersByTimeAsync(999);
    expect(f.orders).toHaveBeenCalledTimes(9);
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.orders).toHaveBeenCalledTimes(10);
    expect(f.filled).not.toHaveBeenCalled();
    f.service.logout();
  },
);

it("慢查在途时加入新单，等旧401返回后再为新单完整加速六轮", async () => {
  const f = await fillFixture();
  f.rows.push(f.row("1"));
  await f.submit();
  await vi.advanceTimersByTimeAsync(1800);
  let finish!: (value: { rows: Row[]; pages: number }) => void;
  f.orders.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(1000);
  await f.submit();
  await vi.advanceTimersByTimeAsync(900);
  expect(f.orders).toHaveBeenCalledTimes(7);
  f.rows.splice(0, 1, f.row("2"));
  f.changed.mockClear();
  finish({ pages: 1, rows: [f.row("1", 100, "8"), f.row("2", 100, "8")] });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.changed.mock.calls[0]?.[1]).toMatchObject([{ entrustNo: "1", quantity: 100 }]);
  await vi.advanceTimersByTimeAsync(1800);
  expect(f.orders).toHaveBeenCalledTimes(13);
  f.rows[0] = f.row("2", 100, "8");
  await vi.advanceTimersByTimeAsync(999);
  expect(f.orders).toHaveBeenCalledTimes(13);
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.orders).toHaveBeenCalledTimes(14);
  expect(f.changed.mock.calls[1]?.[1]).toMatchObject([{ entrustNo: "2", quantity: 100 }]);
  f.service.logout();
});

it("连续12次完整委托快照缺席才释放，查询失败不计入宽限", async () => {
  const f = await fillFixture();
  f.orders.mockRejectedValueOnce(new BrokerFailure("无法确认完整委托"));
  await f.submit();
  await vi.advanceTimersByTimeAsync(7800);
  expect(f.orders).toHaveBeenCalledTimes(12);
  f.rows.push(f.row("1", 100, "8"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.filled).toHaveBeenCalledOnce();
  await f.submit();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(f.orders).toHaveBeenCalledTimes(25);
  expect(f.filled).toHaveBeenCalledTimes(1);
  f.service.logout();
});

it("没有需求时可先取得回执，订阅后等到交易时段才读首笔成交", async () => {
  const f = await fillFixture();
  f.service.setTradeDemand("auto-trading", null);
  f.trading.mockResolvedValue(false);
  await f.submit();
  f.rows.push(f.row("1", 100, "8"));
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.trading).not.toHaveBeenCalled();
  f.service.setTradeDemand("page", f.sessionId);
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.trading).toHaveBeenCalledOnce();
  expect(f.orders).not.toHaveBeenCalled();
  f.trading.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.orders).toHaveBeenCalledOnce();
  expect(f.filled).toHaveBeenCalledOnce();
  f.service.logout();
});

it.each(["退订", "登出", "断线"] as const)(
  "%s 释放在途请求，旧401不能向新监听发布或恢复跟踪",
  async (close) => {
    const f = await fillFixture();
    let finish!: (value: { rows: Row[]; pages: number }) => void;
    f.orders.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await f.submit();
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.orders).toHaveBeenCalledOnce();
    if (close === "退订") f.service.setTradeDemand("auto-trading", null);
    if (close === "登出") {
      f.service.logout();
      await login(f.service);
    }
    if (close === "断线") {
      f.client.onClose!(new BrokerFailure("断线", false, true));
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(f.service.status().phase).toBe("ready");
    f.service.setTradeDemand("page", f.service.status().sessionId);
    finish({ pages: 1, rows: [f.row("1", 100, "8")] });
    await vi.advanceTimersByTimeAsync(3000);
    expect(f.orders).toHaveBeenCalledOnce();
    expect(f.filled).not.toHaveBeenCalled();
    f.service.logout();
  },
);

it("默认不锁定，跨过两小时仍保活且断线后能恢复认证", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const state = await login(service);
  await vi.advanceTimersByTimeAsync(121 * 60_000);
  expect(service.status()).toMatchObject({ phase: "ready", sessionId: state.sessionId });
  expect(client.keepAlive).toHaveBeenCalledTimes(6);
  client.onClose!(new BrokerFailure("断线", false, true));
  await vi.advanceTimersByTimeAsync(5000);
  expect(service.status().phase).toBe("ready");
  expect(client.login).toHaveBeenCalledTimes(2);
  service.logout();
  expect(vi.getTimerCount()).toBe(0);
});
it("已登录开启从现在计时，后台成功查询和重复设置不续期，到期停止会话", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  const state = await login(service);
  await vi.advanceTimersByTimeAsync(120 * 60_000);
  service.setIdleLock(state.sessionId!, true);
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  await service.invoke({ action: "funds", sessionId: state.sessionId! }, undefined, signal(), true);
  service.setIdleLock(state.sessionId!, true);
  expect(service.status().phase).toBe("ready");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.status()).toMatchObject({ phase: "disconnected", sessionId: null });
  expect(client.close).toHaveBeenCalled();
  expect(() => service.setIdleLock(state.sessionId!, false)).toThrow("会话已变化");
  expect(vi.getTimerCount()).toBe(0);
});
it("关闭锁定取消原计时，重新开启获得完整60分钟；旧会话设置不影响新登录", async () => {
  vi.useFakeTimers();
  const { service } = fixture();
  const state = await login(service, true);
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  service.setIdleLock(state.sessionId!, false);
  await vi.advanceTimersByTimeAsync(120 * 60_000);
  expect(service.status().phase).toBe("ready");
  service.setIdleLock(state.sessionId!, true);
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  expect(service.status().phase).toBe("ready");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(service.status().phase).toBe("disconnected");
  const next = await login(service);
  expect(() => service.setIdleLock(state.sessionId!, true)).toThrow("会话已变化");
  await vi.advanceTimersByTimeAsync(61 * 60_000);
  expect(service.status()).toMatchObject({ phase: "ready", sessionId: next.sessionId });
  service.logout();
});
it("开启锁定的自动重连保留原到期时间，不因恢复认证重新计时", async () => {
  vi.useFakeTimers();
  const { service, client } = fixture();
  await login(service, true);
  await vi.advanceTimersByTimeAsync(59 * 60_000);
  client.onClose!(new BrokerFailure("断线", false, true));
  await vi.advanceTimersByTimeAsync(5000);
  expect(service.status().phase).toBe("ready");
  await vi.advanceTimersByTimeAsync(55_000);
  expect(service.status().phase).toBe("disconnected");
});

it("真实 YongjinbaoClient 包装链路：下单断网先抛错仍自动重连，无效登录回执立刻停止不重试", async () => {
  vi.useFakeTimers();
  const makeTable = (row: Row): Table[] => [
    { name: "", columns: Object.keys(row).map((name) => ({ name, kind: "S" })), rows: [row] },
  ];
  let loginMode: "ok" | "invalid" = "ok";
  let loginAttempts = 0;
  let tradeTransports = 0;
  const createRealClient = (deviceId: string, abortSignal: AbortSignal) => {
    let connectCount = 0;
    let firstOrderDrop = true;
    const connect = vi.fn(async (): Promise<BrokerTransport> => {
      connectCount++;
      if (connectCount === 2) tradeTransports++;
      const request = vi.fn<BrokerTransport["request"]>(async (action: Operation) => {
        if (action === "configuration")
          return makeTable({
            result: JSON.stringify({
              code: 0,
              result: {
                iarTrade: [{ ip: "127.0.0.1", port: "19044" }],
                iarBiz: [{ ip: "192.0.2.20", port: "17022" }],
              },
            }),
          });
        if (action === "login") {
          loginAttempts++;
          return loginMode === "ok"
            ? makeTable({
                fund_account: "SYNTHETIC_REAL",
                client_id: "CLIENT",
                user_token: "TOKEN",
              })
            : makeTable({ fund_account: "", client_id: "CLIENT", user_token: "" });
        }
        if (action === "shareholders")
          return makeTable({ stock_account: "A123", exchange_type: "1", main_flag: "1" });
        if (action === "security")
          return makeTable({
            stock_code: "600000",
            stock_name: "浦发银行",
            exchange_type: "1",
            stock_type: "0",
            buy_unit: "100",
            price_step: "10",
          });
        if (action === "buyable") return makeTable({ enable_buy_amount: "1000" });
        if (action === "sellable") return makeTable({ enable_amount: "1000" });
        if (action === "submitOrder" && firstOrderDrop) {
          firstOrderDrop = false;
          throw new BrokerFailure("券商连接已断开。", false, true);
        }
        return [];
      });
      return { open: true, localAddress: "127.0.0.1", request, close: vi.fn() };
    });
    return YongjinbaoClient.create(deviceId, abortSignal, connect);
  };

  const service = new BrokerService(createRealClient);
  const before = await login(service);
  // 下单异常先于 onClose 到达，真实 YongjinbaoTrading 必须保留 connectionLost 并触发 3 秒自动重连
  const outcome = await service.invoke(
    {
      action: "submitOrder",
      sessionId: before.sessionId!,
      clientRequestId: "44444444-4444-4444-8444-444444444444",
      exchangeCode: "1",
      stockCode: "600000",
      stockAccount: "A123",
      side: "buy",
      orderType: "limit",
      price: "10.00",
      quantity: "100",
      confirmed: true,
    },
    undefined,
    signal(),
  );
  expect(outcome).toMatchObject({ outcome: "unknown", entrustNo: null });
  expect(service.status().phase).toBe("authenticating");
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.status().phase).toBe("ready");
  expect(tradeTransports).toBe(2);

  // 再次断线时服务端返回无效登录回执（缺少有效资金账户），必须立刻停止，15秒/60秒后不再重发登录
  loginMode = "invalid";
  const currentSession = service.status().sessionId!;
  await service.invoke(
    {
      action: "submitOrder",
      sessionId: currentSession,
      clientRequestId: "55555555-5555-4555-8555-555555555555",
      exchangeCode: "1",
      stockCode: "600000",
      stockAccount: "A123",
      side: "buy",
      orderType: "limit",
      price: "10.00",
      quantity: "100",
      confirmed: true,
    },
    undefined,
    signal(),
  );
  await vi.advanceTimersByTimeAsync(3000);
  expect(service.status()).toMatchObject({
    phase: "disconnected",
    message: expect.stringContaining("唯一有效会话"),
    resumeBlocked: true,
  });
  const attemptsAfterInvalid = loginAttempts;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(loginAttempts).toBe(attemptsAfterInvalid);
  service.logout();
});
