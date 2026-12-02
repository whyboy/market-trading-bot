import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { YongjinbaoClient } from "../backend/providers/yjb";
import { fixtureClient } from "../../scripts/fixtures/trading-client";
import { BrokerService } from "../backend/features/yjb/trading/service";
import { bindTradingApi } from "./trading-api";
import { createTradingApi } from "./index";

it("脚本直接登录、查询、限价委托和撤单，旧会话被拒绝", async () => {
  const client = fixtureClient();
  vi.spyOn(YongjinbaoClient, "create").mockResolvedValue(client as YongjinbaoClient);
  const writes = vi.spyOn(client, "submitOrder");
  const api = createTradingApi();
  try {
    const { broker, sessionId } = await api.login(
      { account: "10000001", password: "fixture-only" },
      { deviceId: randomUUID() },
    );
    expect(broker).toBe("guojin");
    expect(sessionId).toBeTruthy();
    const query = { sessionId: sessionId!, queryId: randomUUID() };
    expect((await api.funds(query)).availableCash).toBe("12000.00");
    expect((await api.holdings(query)).positions.positions).toEqual([]);
    const { selection } = await api.orderAccounts({ ...query, stockCode: "600000" });
    const input = {
      sessionId: sessionId!,
      stockCode: "600000",
      exchangeCode: selection!.exchangeCode,
      stockAccount: selection!.buyStockAccount,
      side: "buy",
      orderType: "limit",
      price: "10.00",
      quantity: "100",
      confirmed: true,
      clientRequestId: randomUUID(),
      usePreparedSecurity: true,
    } as const;
    await expect(api.submitOrder({ ...input, price: "-1" })).rejects.toThrow();
    expect(writes).not.toHaveBeenCalled();
    const receipt = await api.submitOrder(input);
    expect(receipt.outcome).toBe("accepted");
    expect(await api.submitOrder(input)).toEqual(receipt);
    expect(writes).toHaveBeenCalledTimes(1);
    const {
      orders: [order],
    } = await api.orders(query);
    expect(order?.entrustNo).toBe(receipt.entrustNo);
    const cancel = await api.cancelOrder({
      sessionId: sessionId!,
      clientRequestId: randomUUID(),
      confirmed: true,
      target: {
        exchangeCode: input.exchangeCode,
        stockAccount: input.stockAccount,
        entrustDate: order!.entrustDate!,
        entrustNo: order!.entrustNo,
        stockCode: input.stockCode,
        stockName: "模拟证券",
        side: "buy",
        price: input.price,
        quantity: input.quantity,
        filledQuantity: "0",
      },
    });
    expect(cancel.outcome).toBe("accepted");
    expect((await api.orders(query)).orders[0]?.executionStatus).toBe("cancelled");
    expect(api.logout().phase).toBe("signedOut");
    await expect(api.funds(query)).rejects.toThrow();
  } finally {
    api.logout();
  }
});

it.each(["buy", "sell"] as const)(
  "纯 Node %s 只在回执受理后查401，多个监听者共享累计成交",
  async (side) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00+08:00"));
    const client = fixtureClient();
    const records = vi.spyOn(client, "records");
    let quantity = "0";
    const read = client.orders.bind(client);
    const orders = vi.spyOn(client, "orders").mockImplementation(async (signal) => {
      const snapshot = await read(signal);
      return {
        ...snapshot,
        rows: snapshot.rows.map((row) => ({ ...row, business_amount: quantity })),
      };
    });
    let acknowledge!: () => void;
    const receipt = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    const write = client.submitOrder.bind(client);
    vi.spyOn(client, "submitOrder").mockImplementation(async (...args) => {
      const number = await write(...args);
      await receipt;
      return number;
    });
    const { api } = bindTradingApi(
      new BrokerService(async () => client, { isTradingTime: async () => true }),
    );
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = api.onTradeFilled(first);
    const stopSecond = api.onTradeFilled(second);
    try {
      const { sessionId } = await api.login(
        { account: "10000001", password: "fixture-only" },
        { deviceId: randomUUID() },
      );
      const pending = api.submitOrder({
        sessionId: sessionId!,
        clientRequestId: randomUUID(),
        stockCode: "600000",
        exchangeCode: "1",
        stockAccount: "A100000001",
        side,
        orderType: "limit",
        price: "10.00",
        quantity: "300",
        confirmed: true,
        usePreparedSecurity: true,
      });
      quantity = "100";
      await vi.advanceTimersByTimeAsync(2000);
      expect(orders).not.toHaveBeenCalled();
      acknowledge();
      const accepted = await pending;
      expect(accepted.outcome).toBe("accepted");
      await vi.advanceTimersByTimeAsync(299);
      expect(orders).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      const fill = {
        stockCode: "600000",
        side,
        entrustNo: accepted.entrustNo,
        date: "20261201",
        quantity: 100,
      };
      expect(first).toHaveBeenCalledExactlyOnceWith({ sessionId, fills: [fill] });
      expect(second).toHaveBeenCalledExactlyOnceWith({ sessionId, fills: [fill] });
      stopFirst();
      quantity = "300";
      await vi.advanceTimersByTimeAsync(2000);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(2);
      expect(second).toHaveBeenLastCalledWith({ sessionId, fills: [{ ...fill, quantity: 300 }] });
      expect(orders).toHaveBeenCalledTimes(2);
      expect(records).not.toHaveBeenCalled();
    } finally {
      acknowledge();
      stopFirst();
      stopSecond();
      api.logout();
      vi.useRealTimers();
    }
  },
);
