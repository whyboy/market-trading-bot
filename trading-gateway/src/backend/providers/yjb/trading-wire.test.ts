import { bindTradingApi } from "../../../core/trading-api";
import { BrokerService } from "../../features/yjb/trading/service";
import { fixtureClient } from "../../../../scripts/fixtures/trading-client";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { BrokerSubmitOrder } from "@shared/contracts/broker-trading";
import {
  encodeEnvelope,
  encodeTable,
  frame,
  FrameDecoder,
  parseEnvelope,
  parseTables,
  type Row,
} from "./protocol";

const mock = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("node:tls", () => ({ connect: mock.connect, getCACertificates: () => ["SYNTHETIC_ROOT"] }));
vi.mock("node:fs", () => ({ readFileSync: () => "SYNTHETIC_INTERMEDIATE" }));
import { BrokerConnection } from "./tcp/connection";
import { YongjinbaoTrading } from "./trading";

class BrokerSocket extends EventEmitter {
  setNoDelay = vi.fn();
  destroyed = false;
  localAddress = "127.0.0.1";
  writes: { group: string; id: string; row: Row }[] = [];
  dropOrder = false;
  responseError = false;
  exchangeCode = "2";
  stockCode = "000001";
  buyUnit = "100";
  buyable = "100";
  write(bytes: Buffer, callback: () => void) {
    const packet = parseEnvelope(new FrameDecoder().feed(bytes)[0]!);
    const id = String(packet["5"]);
    const row = parseTables(packet["8"] as Buffer)[0]?.rows[0] ?? {};
    this.writes.push({ group: String(packet["4"]), id, row });
    queueMicrotask(() => {
      callback();
      if (id === "32") {
        this.emit("data", frame(encodeEnvelope({ "5": "32" })));
        return;
      }
      if (id === "302" && this.dropOrder) {
        this.destroy();
        return;
      }
      const result: Record<string, string> =
        id === "407"
          ? { stock_account: "SYNTHETIC", exchange_type: this.exchangeCode }
          : id === "105"
            ? {
                stock_code: this.stockCode,
                exchange_type: this.exchangeCode,
                stock_type: "0",
                stock_name: "合成证券",
                buy_unit: this.buyUnit,
                price_step: "10",
              }
            : id === "301"
              ? { enable_buy_amount: this.buyable, enable_amount: "99999", high_amount: "200" }
              : id === "300"
                ? { enable_amount: "103", high_amount: "200" }
                : this.responseError
                  ? { error_no: "42" }
                  : { entrust_no: "SYNTHETIC_RECEIPT" };
      // A stale order receipt with the same function must not satisfy the current sequence.
      if (id === "302")
        this.emit(
          "data",
          frame(
            encodeEnvelope(
              { "4": "103", "5": "302", "11": "0" },
              { "8": encodeTable({ entrust_no: "STALE_RECEIPT" }) },
            ),
          ),
        );
      const reply = frame(
        encodeEnvelope(
          { "4": "103", "5": id, "11": String(packet["11"]) },
          { "8": encodeTable(result) },
        ),
      );
      this.emit("data", reply.subarray(0, 2));
      this.emit("data", reply.subarray(2, 11));
      this.emit("data", reply.subarray(11));
    });
  }
  destroy() {
    this.destroyed = true;
    this.emit("close");
  }
}
const order: BrokerSubmitOrder = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  clientRequestId: "22222222-2222-4222-8222-222222222222",
  stockAccount: "SYNTHETIC",
  exchangeCode: "2",
  stockCode: "000001",
  side: "buy",
  price: "1.23",
  quantity: "100",
  orderType: "limit",
  confirmed: true,
};
async function fixture() {
  const socket = new BrokerSocket();
  mock.connect.mockImplementation(() => {
    queueMicrotask(() => socket.emit("secureConnect"));
    return socket;
  });
  const signal = new AbortController().signal;
  const connection = await BrokerConnection.connect("127.0.0.1", 19004, signal);
  return {
    socket,
    connection,
    signal,
    trading: new YongjinbaoTrading(connection, () => ({ user_token: "SYNTHETIC_TOKEN" })),
  };
}
it("自动匹配经过封包解包，105空市场读取后按407账户归属解析，不发302", async () => {
  const f = await fixture();
  try {
    await expect(
      f.trading.orderAccounts(
        { sessionId: order.sessionId, queryId: order.clientRequestId, stockCode: order.stockCode },
        f.signal,
      ),
    ).resolves.toEqual({
      selection: {
        exchangeCode: "2",
        stockName: "合成证券",
        buyStockAccount: "SYNTHETIC",
        sellStockAccount: "SYNTHETIC",
        rules: {
          stockType: "0",
          priceTick: "0.010",
          quantityUnit: "100",
          minimumBuyQuantity: "100",
        },
      },
      message: null,
    });
    expect(f.socket.writes.slice(1)).toEqual([
      {
        group: "103",
        id: "105",
        row: {
          user_token: "SYNTHETIC_TOKEN",
          query_type: "2",
          stock_code: "000001",
          exchange_type: "",
        },
      },
      { group: "103", id: "407", row: { user_token: "SYNTHETIC_TOKEN", request_num: "1000" } },
    ]);
  } finally {
    f.connection.close();
  }
});

it.each(["buy", "sell"] as const)(
  "北交所92 %s 经完整封包传递市场9、数量101及普通限价方向",
  async (side) => {
    const f = await fixture();
    f.socket.exchangeCode = "9";
    f.socket.stockCode = "920001";
    f.socket.buyUnit = "1";
    f.socket.buyable = "101";
    try {
      await expect(
        f.trading.submitOrder(
          { ...order, side, stockCode: "920001", exchangeCode: "9", quantity: "101" },
          f.signal,
        ),
      ).resolves.toBe("SYNTHETIC_RECEIPT");
      expect(f.socket.writes.at(-1)).toMatchObject({
        group: "103",
        id: "302",
        row: {
          exchange_type: "9",
          stock_code: "920001",
          stock_account: "SYNTHETIC",
          entrust_price: "1.23",
          entrust_amount: "101",
          entrust_bs: side === "buy" ? "1" : "2",
          entrust_prop: "0",
        },
      });
    } finally {
      f.connection.close();
    }
  },
);
it.each(["buy", "sell"] as const)(
  "%s 经过真实封包解包链路，精确匹配官方功能号、方向、价格、数量及账户",
  async (side) => {
    const f = await fixture();
    try {
      const quantity = side === "buy" ? "100" : "103";
      await expect(f.trading.submitOrder({ ...order, side, quantity }, f.signal)).resolves.toBe(
        "SYNTHETIC_RECEIPT",
      );
      const auth = { user_token: "SYNTHETIC_TOKEN" };
      const scope = { exchange_type: "2", stock_code: "000001", stock_account: "SYNTHETIC" };
      const direction = side === "buy" ? "1" : "2";
      expect(f.socket.writes.slice(1)).toEqual([
        { group: "103", id: "407", row: { ...auth, request_num: "1000" } },
        {
          group: "103",
          id: "105",
          row: { ...auth, query_type: "2", exchange_type: "2", stock_code: "000001" },
        },
        {
          group: "103",
          id: side === "buy" ? "301" : "300",
          row: {
            ...auth,
            ...scope,
            entrust_price: "1.23",
            entrust_bs: direction,
            entrust_prop: "0",
            entrust_type: "0",
          },
        },
        {
          group: "103",
          id: "302",
          row: {
            ...auth,
            ...scope,
            entrust_price: "1.23",
            entrust_bs: direction,
            entrust_amount: quantity,
            entrust_prop: "0",
          },
        },
      ]);
    } finally {
      f.connection.close();
    }
  },
);
it.each(["buy", "sell"] as const)("量化 API %s 预计算后，触发时只发送一条 302", async (side) => {
  const f = await fixture();
  const client = fixtureClient();
  client.orderAccounts = f.trading.orderAccounts.bind(f.trading);
  client.capacity = f.trading.capacity.bind(f.trading);
  client.submitOrder = f.trading.submitOrder.bind(f.trading);
  const { api } = bindTradingApi(new BrokerService(async () => client));
  try {
    const status = await api.login(
      { account: "10000001", password: "fixture-only" },
      { deviceId: order.clientRequestId },
    );
    const sessionId = status.sessionId!;
    const query = { sessionId, stockCode: order.stockCode, queryId: order.clientRequestId };
    await api.orderAccounts(query);
    await api.capacity({
      ...query,
      side,
      exchangeCode: order.exchangeCode,
      stockAccount: order.stockAccount,
      price: order.price,
    });
    expect(f.socket.writes.slice(1).map(({ id }) => id)).toEqual([
      "105",
      "407",
      side === "buy" ? "301" : "300",
    ]);
    f.socket.writes.length = 0;
    const quantity = side === "buy" ? "100" : "103";
    const pending = api.submitOrder({
      ...order,
      sessionId,
      side,
      quantity,
      usePreparedSecurity: true,
    });
    expect(f.socket.writes).toEqual([
      expect.objectContaining({
        id: "302",
        row: expect.objectContaining({
          entrust_bs: side === "buy" ? "1" : "2",
          entrust_price: order.price,
          entrust_amount: quantity,
        }),
      }),
    ]);
    await expect(pending).resolves.toMatchObject({
      outcome: "accepted",
      entrustNo: "SYNTHETIC_RECEIPT",
    });
    expect(f.socket.writes).toHaveLength(1);
  } finally {
    api.logout();
    f.connection.close();
  }
});

it.each(["drop", "reject"] as const)(
  "发出302后 %s 不重发，断线与明确拒绝分别处理",
  async (mode) => {
    const f = await fixture();
    f.socket.dropOrder = mode === "drop";
    f.socket.responseError = mode === "reject";
    try {
      await expect(f.trading.submitOrder(order, f.signal)).rejects.toMatchObject({
        outcomeUnknown: mode === "drop",
      });
      expect(f.socket.writes.filter((request) => request.id === "302")).toHaveLength(1);
    } finally {
      f.connection.close();
    }
  },
);
