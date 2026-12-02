import { installEngine } from "../../src/backend/engine";
import { BrokerService } from "../../src/backend/features/yjb/trading/service";
import { fixtureClient } from "./trading-client";

const port = process.parentPort;
const broker = new BrokerService(async () => {
  const client = fixtureClient();
  const position = {
    exchange_type: "1",
    stock_account: "A100000001",
    stock_code: "600000",
    stock_name: "模拟证券",
    money_type: "0",
    stock_type: "0",
    current_amount: "1000",
    enable_amount: "1000",
    hold_amount: "1000",
    last_price: "10.00",
    cost_price: "9.80",
    market_value: "10000",
    income_balance: "200",
    create_date: "20261201",
    create_time: "093001",
  };
  client.positions = async () => ({ rows: [position], pages: 1 });
  client.funds = async () => ({
    summary: { asset_balance: "22000.00", fund_balance: "12000.00", fetch_balance: "12000.00" },
    available: { enable_balance: "12000.00" },
  });
  client.positionSummary = async () => ({
    currency: "CNY",
    holdingProfit: "200",
    todayProfit: "0",
    note: null,
  });
  return client;
});
const engine = installEngine((event) => port.postMessage(event), broker);
port.on("message", ({ data }) => engine.receive(data));
port.postMessage({ type: "ready", protocolVersion: 1 });
