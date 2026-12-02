import type { TradingClient } from "../../src/backend/providers/yjb";
import { presentRecords } from "../../src/backend/providers/yjb/query-fields";

/** In-memory counterparty for desktop and public API checks. */
export function fixtureClient(): TradingClient {
  const orders: Record<string, string>[] = [];
  const rules = {
    stockType: "0",
    priceTick: "0.01",
    quantityUnit: "100",
    minimumBuyQuantity: "100",
  };
  const unsupported = async (): Promise<never> => {
    throw new Error("Unsupported fixture operation");
  };
  return {
    open: true,
    accountProfile: { clientName: "模拟账户", companyName: "测试券商" },
    async login(account, password) {
      if (account !== "10000001" || password !== "fixture-only") throw new Error("模拟登录失败");
    },
    close() {},
    async keepAlive() {},
    async funds() {
      return {
        summary: { asset_balance: "12000.00", fund_balance: "12000.00" },
        available: { enable_balance: "12000.00" },
      };
    },
    async positions() {
      return { rows: [], pages: 1 };
    },
    async positionSummary() {
      return { currency: "CNY", holdingProfit: "0", todayProfit: "0", note: null };
    },
    async shareholders() {
      return [{ exchange_type: "1", stock_account: "A100000001" }];
    },
    async orderAccounts() {
      return {
        selection: {
          exchangeCode: "1",
          buyStockAccount: "A100000001",
          sellStockAccount: "A100000001",
          stockName: "模拟证券",
          rules,
        },
        message: null,
      };
    },
    async capacity() {
      return { ...rules, maxQuantity: "1000", stockName: "模拟证券", singleOrderLimit: "1000000" };
    },
    async submitOrder(input, _signal, beforeWrite) {
      beforeWrite?.();
      const id = String(1001 + orders.length);
      orders.push({
        entrust_no: id,
        exchange_type: input.exchangeCode,
        stock_account: input.stockAccount,
        stock_code: input.stockCode,
        stock_name: "模拟证券",
        entrust_bs: input.side === "buy" ? "1" : "2",
        entrust_price: input.price,
        entrust_amount: input.quantity,
        business_amount: "0",
        withdraw_amount: "0",
        entrust_status: "2",
        entrust_type: "0",
        entrust_prop: "0",
        entrust_date: new Date().toISOString().slice(0, 10).replaceAll("-", ""),
        entrust_time: "093001",
      });
      return id;
    },
    async orders() {
      return { rows: orders, pages: 1 };
    },
    async cancelOrder(input, _signal, beforeWrite) {
      const order = orders.find((row) => row.entrust_no === input.target.entrustNo);
      if (!order) throw new Error("模拟委托不存在");
      beforeWrite?.();
      order.entrust_status = "6";
      order.withdraw_amount = input.target.quantity;
    },
    async records({ scope }) {
      return {
        scope,
        ...presentRecords(scope.kind, scope.kind === "todayOrders" ? orders : [], 1),
        nextCursor: null,
        note: null,
      };
    },
    async bankCards() {
      return { cards: [] };
    },
    cancelOrders: unsupported,
    bankFunds: unsupported,
    bankBalance: unsupported,
    bankTransfer: unsupported,
    prepareStrategySell: unsupported,
  };
}
