import { execFile } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { BrokerService } from "../backend/features/yjb/trading/service";
import { bindTradingApi } from "../core/trading-api";
import { fixtureClient } from "../../scripts/fixtures/trading-client";
import { createGateway } from "./server";

const token = "fixture-gateway-token-not-a-real-secret";
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function setup(allowWrites = false, requestTimeoutMs = 1000) {
  const client = fixtureClient();
  const { api } = bindTradingApi(new BrokerService(async () => client, { isTradingTime: async () => false }));
  const gateway = createGateway({ token, api, allowWrites, requestTimeoutMs });
  cleanup.push(gateway.close);
  gateway.server.listen(0, "127.0.0.1");
  await once(gateway.server, "listening");
  const address = gateway.server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const base = `http://127.0.0.1:${address.port}`;
  const request = async (action: string, body?: unknown, method = "POST", auth = token) => {
    const response = await fetch(`${base}${action}`, {
      method, headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() as { data: Record<string, unknown>; error: Record<string, unknown> } };
  };
  const login = async () => {
    const response = await request("/v1/login", { credentials: { account: "10000001", password: "fixture-only" } });
    expect(response.status).toBe(200);
    return response.body.data.sessionId as string;
  };
  return { api, client, request, login, base };
}

it("requires a token before dispatch and exposes only minimal health", async () => {
  const { request, api } = await setup();
  const login = vi.spyOn(api, "login");
  expect((await request("/v1/status", undefined, "GET", "incorrect")).status).toBe(401);
  expect((await request("/health", undefined, "GET", "")).body.data).toEqual({ status: "ok" });
  expect(login).not.toHaveBeenCalled();
});

it("logs in, queries funds/positions/orders/records and logs out", async () => {
  const { request, login } = await setup();
  const sessionId = await login();
  expect((await request("/v1/status", undefined, "GET")).body.data.phase).toBe("ready");
  expect((await request("/v1/funds", { sessionId })).body.data.availableCash).toBe("12000.00");
  expect((await request("/v1/positions", { sessionId })).body.data.positions).toEqual([]);
  expect((await request("/v1/orders", { sessionId, queryId: randomUUID() })).body.data.orders).toEqual([]);
  expect((await request("/v1/records", { sessionId, queryId: randomUUID(), cursor: null,
    scope: { kind: "todayTrades", startDate: null, endDate: null, stockCode: "", currency: "0", cardId: null },
  })).body.data.rows).toEqual([]);
  expect((await request("/v1/logout", { sessionId })).body.data.phase).toBe("signedOut");
  expect((await request("/v1/funds", { sessionId })).status).not.toBe(200);
});

it("rejects invalid inputs, unknown routes, and oversized bodies without broker calls", async () => {
  const { request, api } = await setup();
  const login = vi.spyOn(api, "login");
  expect((await request("/v1/login", { credentials: { account: "bad", password: "password-secret" } })).status).toBe(400);
  expect((await request("/v1/login", { credentials: { account: "10000001", password: "x".repeat(66000) } })).status).toBe(413);
  expect((await request("/v1/__proto__", {})).status).toBe(404);
  expect((await request("/v1/setIdleLock", {})).status).toBe(404);
  expect(login).not.toHaveBeenCalled();
});

it("rejects non-JSON and malformed JSON", async () => {
  const { base } = await setup();
  for (const [contentType, body, status] of [["text/plain", "{}", 415], ["application/json", "{", 400]] as const) {
    const response = await fetch(`${base}/v1/login`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": contentType }, body });
    expect(response.status).toBe(status);
  }
});

it("disables all money-changing methods by default", async () => {
  const { request, client } = await setup();
  const submit = vi.spyOn(client, "submitOrder");
  for (const action of ["submitOrder", "cancelOrder", "cancelOrders", "bankTransfer"])
    expect((await request(`/v1/${action}`, {})).status).toBe(403);
  expect(submit).not.toHaveBeenCalled();
});

function order(sessionId: string) {
  return { sessionId, clientRequestId: randomUUID(), exchangeCode: "1", stockCode: "600000",
    stockAccount: "A100000001", side: "buy", orderType: "limit", price: "10.00", quantity: "100", confirmed: true };
}

it("preserves request IDs and prevents duplicate orders across HTTP retries", async () => {
  const { request, login, client } = await setup(true);
  const submit = vi.spyOn(client, "submitOrder");
  const input = order(await login());
  const first = await request("/v1/submitOrder", input);
  const second = await request("/v1/submitOrder", input);
  expect(first.body.data.outcome).toBe("accepted");
  expect(second.body.data).toEqual(first.body.data);
  expect(submit).toHaveBeenCalledTimes(1);
  expect((await request("/v1/submitOrder", { ...input, quantity: "200" })).status).not.toBe(200);
});

it("blocks session replacement while a request is in flight", async () => {
  const { request, login, api } = await setup();
  const sessionId = await login();
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const original = api.funds;
  const funds = vi.spyOn(api, "funds").mockImplementation(async (...args) => { await ready; return original(...args); });
  const pending = request("/v1/funds", { sessionId });
  await vi.waitFor(() => expect(funds).toHaveBeenCalled());
  expect((await request("/v1/logout", { sessionId })).status).toBe(409);
  expect((await request("/v1/login", { credentials: { account: "10000001", password: "fixture-only" } })).status).toBe(409);
  release();
  expect((await pending).status).toBe(200);
});

it("marks a timed-out write unknown and retains its original receipt", async () => {
  const { request, login, client } = await setup(true, 80);
  const input = order(await login());
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const original = client.submitOrder.bind(client);
  const submit = vi.spyOn(client, "submitOrder").mockImplementation(async (...args) => { await ready; return original(...args); });
  const first = await request("/v1/submitOrder", input);
  expect(first.status).toBe(504);
  expect(first.body.error).toMatchObject({ outcome: "unknown", clientRequestId: input.clientRequestId });
  release();
  expect((await request("/v1/submitOrder", input)).body.data.outcome).toBe("accepted");
  expect(submit).toHaveBeenCalledTimes(1);
});

it("does not expose raw broker errors or credentials", async () => {
  const { request, api } = await setup();
  vi.spyOn(api, "login").mockRejectedValue(new Error("password=fixture-only account=10000001"));
  const result = await request("/v1/login", { credentials: { account: "10000001", password: "fixture-only" } });
  expect(result.status).toBe(502);
  expect(JSON.stringify(result.body)).not.toContain("fixture-only");
  expect(JSON.stringify(result.body)).not.toContain("10000001");
});


it("Python client calls the real HTTP gateway against the fixture broker", async () => {
  const { base } = await setup();
  const program = `
import os
from market_trading_bot.trading.TradingGatewayClient import TradingGatewayClient
client = TradingGatewayClient(os.environ["FIXTURE_URL"], os.environ["FIXTURE_TOKEN"])
session = client.login("10000001", "fixture-only")["sessionId"]
assert client.query("funds", session)["availableCash"] == "12000.00"
assert client.query("positions", session)["positions"] == []
assert client.status()["phase"] == "ready"
assert client.logout(session)["phase"] == "signedOut"
print("PASS Python to HTTP to broker fixture")
`;
  const { stdout } = await promisify(execFile)("python3", ["-c", program], {
    env: { ...process.env, FIXTURE_URL: base, FIXTURE_TOKEN: token,
      PYTHONPATH: fileURLToPath(new URL("../../../backend/dev", import.meta.url)) },
    timeout: 10000,
  });
  expect(stdout.trim()).toBe("PASS Python to HTTP to broker fixture");
});

it("retains an in-flight write when its HTTP caller disconnects", async () => {
  const { request, login, client, base } = await setup(true);
  const input = order(await login());
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  const original = client.submitOrder.bind(client);
  const submit = vi.spyOn(client, "submitOrder").mockImplementation(async (...args) => { await ready; return original(...args); });
  const abort = new AbortController();
  const disconnected = fetch(`${base}/v1/submitOrder`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(input), signal: abort.signal,
  }).catch(() => undefined);
  await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  abort.abort();
  await disconnected;
  release();
  expect((await request("/v1/submitOrder", input)).body.data.outcome).toBe("accepted");
  expect(submit).toHaveBeenCalledTimes(1);
});
