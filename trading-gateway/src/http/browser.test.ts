import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { fixtureClient } from "../../scripts/fixtures/trading-client";
import { BrokerService } from "../backend/features/yjb/trading/service";
import { bindTradingApi } from "../core/trading-api";
import { createGateway } from "./server";

const token = "browser-test-backend-token-never-sent-to-browser";
const origin = "http://localhost:8080";
const json = async (response: Response) => await response.json() as { data: {
  sessionId: string; allowWrites: boolean; selection: { exchangeCode: string; buyStockAccount: string };
  outcome: string; orders: unknown[];
} };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close(); });
async function setup(allowWrites = false, browserSessionMs = 28800000) {
  const client = fixtureClient();
  const { api } = bindTradingApi(new BrokerService(async () => client, { isTradingTime: async () => false }));
  const gateway = createGateway({ token, api, allowWrites, browserOrigin: origin, browserSessionMs });
  cleanup.push(gateway.close);
  gateway.server.listen(0, "127.0.0.1");
  await once(gateway.server, "listening");
  const address = gateway.server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const base = `http://127.0.0.1:${address.port}`;
  let cookie = "";
  const request = (action: string, body?: unknown, extra: Record<string, string> = {}) => fetch(`${base}/browser/v1/${action}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json", ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async () => {
    const response = await request("login", { credentials: { account: "10000001", password: "fixture-only" }, idleLockEnabled: false });
    expect(response.status).toBe(200);
    cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const body = await json(response);
    return { response, sessionId: body.data.sessionId as string, cookie };
  };
  return { request, login, base, api, client };
}

it("issues an opaque HttpOnly cookie only after broker login and supports refresh", async () => {
  const { request, login, base } = await setup();
  expect((await request("status")).status).toBe(401);
  const bad = await request("login", { credentials: { account: "10000001", password: "wrong" } });
  expect(bad.status).not.toBe(200);
  expect(bad.headers.get("set-cookie")).toBeNull();
  const signed = await login();
  expect(signed.response.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict; Max-Age=28800");
  expect(signed.response.headers.get("set-cookie")).not.toContain("; Secure");
  expect(signed.cookie).not.toContain(signed.sessionId);
  // A fresh HTTP request carrying the browser cookie restores the session.
  const refreshed = await fetch(`${base}/browser/v1/status`, { headers: { Cookie: signed.cookie } });
  expect(refreshed.status).toBe(200);
  expect((await json(refreshed)).data.allowWrites).toBe(false);
  expect((await request("funds", { sessionId: signed.sessionId })).status).toBe(200);
  expect((await request("positions", { sessionId: signed.sessionId })).status).toBe(200);
  expect((await request("status", undefined, { Cookie: "trading_browser=tampered" })).status).toBe(401);
});

it("rejects cross-origin, missing-origin and non-JSON login without contacting broker", async () => {
  const { request, api } = await setup();
  const spy = vi.spyOn(api, "login");
  const credentials = { credentials: { account: "10000001", password: "fixture-only" } };
  for (const headers of ([{ Origin: "http://evil.example" }, { Origin: "null" }, { Origin: "" }, { "Sec-Fetch-Site": "cross-site" }] as Record<string, string>[]))
    expect((await request("login", credentials, headers)).status).toBe(403);
  expect((await request("login", credentials, { "Content-Type": "text/plain" })).status).toBe(415);
  expect(spy).not.toHaveBeenCalled();
});

it("invalidates cookies on logout, expiry and broker session changes", async () => {
  const { request, login, api } = await setup();
  const first = await login();
  expect((await request("logout", { sessionId: first.sessionId })).headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await request("status", undefined, { Cookie: first.cookie })).status).toBe(401);
  await login();
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 28800001);
  expect((await request("status")).status).toBe(401);
  clock.mockRestore();
  await api.logout();
  expect((await request("status")).status).toBe(401);
});

it("keeps Bearer authentication separate and limits browser actions and writes", async () => {
  const { request, login, base } = await setup();
  const { sessionId, cookie } = await login();
  expect((await fetch(`${base}/v1/status`, { headers: { Cookie: cookie } })).status).toBe(401);
  expect((await fetch(`${base}/v1/status`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  expect((await request("submitOrder", { sessionId })).status).toBe(403);
  expect((await request("bankTransfer", { sessionId })).status).toBe(404);
  expect((await request("logout", { sessionId }, { Origin: "http://evil.example" })).status).toBe(403);
  expect((await request("status")).status).toBe(200);
});

it("submits an explicitly confirmed limit order and preserves duplicate request IDs", async () => {
  const { request, login, client } = await setup(true);
  const { sessionId } = await login();
  const spy = vi.spyOn(client, "submitOrder");
  const query = { sessionId, queryId: randomUUID(), stockCode: "600000" };
  const selection = (await json(await request("orderAccounts", query))).data.selection;
  expect(selection).toBeTruthy();
  const input = { sessionId, stockCode: "600000", exchangeCode: selection.exchangeCode, stockAccount: selection.buyStockAccount,
    clientRequestId: randomUUID(), side: "buy", orderType: "limit", price: "10.00", quantity: "100", confirmed: true };
  expect((await request("capacity", { ...query, exchangeCode: selection.exchangeCode, stockAccount: selection.buyStockAccount, side: "buy", price: "10.00" })).status).toBe(200);
  const first = await request("submitOrder", input);
  expect(first.status).toBe(200);
  expect((await json(first)).data.outcome).toBe("accepted");
  expect((await request("submitOrder", input)).status).toBe(200);
  expect(spy).toHaveBeenCalledTimes(1);
  expect((await json(await request("orders", { sessionId, queryId: randomUUID() }))).data.orders).toHaveLength(1);
});

it("bounds unauthenticated login attempts", async () => {
  const { request, api } = await setup();
  const spy = vi.spyOn(api, "login");
  for (let i = 0; i < 10; i++) expect((await request("login", {})).status).toBe(400);
  expect((await request("login", {})).status).toBe(429);
  expect(spy).not.toHaveBeenCalled();
});

it("prevents anonymous login attempts from disconnecting an existing account", async () => {
  const { login, request, api } = await setup();
  await login();
  const spy = vi.spyOn(api, "login");
  expect((await request("login", { credentials: { account: "10000001", password: "wrong" } }, { Cookie: "" })).status).toBe(409);
  expect(spy).not.toHaveBeenCalled();
  expect((await request("status")).status).toBe(200);
});

it("rotates browser cookies on re-login and marks HTTPS cookies Secure", async () => {
  const { request, login } = await setup();
  const first = await login();
  const second = await login();
  expect(second.cookie).not.toBe(first.cookie);
  expect((await request("status", undefined, { Cookie: first.cookie })).status).toBe(401);
  expect((await request("status", undefined, { Cookie: second.cookie })).status).toBe(200);
  const { api } = bindTradingApi(new BrokerService(async () => fixtureClient(), { isTradingTime: async () => false }));
  const gateway = createGateway({ token, api, browserOrigin: "https://trading.example" });
  cleanup.push(gateway.close);
  gateway.server.listen(0, "127.0.0.1"); await once(gateway.server, "listening");
  const address = gateway.server.address();
  if (!address || typeof address === "string") throw new Error("No address");
  const response = await fetch(`http://127.0.0.1:${address.port}/browser/v1/login`, { method: "POST",
    headers: { Origin: "https://trading.example", "Content-Type": "application/json" },
    body: JSON.stringify({ credentials: { account: "10000001", password: "fixture-only" } }) });
  expect(response.status).toBe(200);
  expect(response.headers.get("set-cookie")).toContain("; Secure");
});

it("requires reauthentication after broker session rotation without locking out the original browser", async () => {
  const { request, login, api } = await setup();
  const first = await login();
  const current = api.status();
  const status = vi.spyOn(api, "status").mockReturnValue({ ...current, sessionId: randomUUID() });
  const changed = await request("status");
  expect(changed.status).toBe(401);
  expect(changed.headers.get("set-cookie")).toBeNull();
  status.mockRestore();
  const second = await login();
  expect(second.cookie).not.toBe(first.cookie);
});
