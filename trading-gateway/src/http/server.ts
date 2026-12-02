import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { HttpFailure } from "./HttpFailure";
import { createTradingApi, type TradingApi } from "../core/index";
import { brokerLoginSchema, brokerRequestSchema } from "../shared/contracts/broker";
import { brokerResultSchemas } from "../shared/contracts/broker-results";
import { BrokerFailure, BrokerRejection, BrokerSessionExpired } from "../backend/providers/yjb";

const writeActions = new Set(["submitOrder", "cancelOrder", "cancelOrders", "bankTransfer"]);
const loginSchema = z.object({ credentials: brokerLoginSchema, idleLockEnabled: z.boolean().optional() }).strict();
const logoutSchema = z.object({ sessionId: z.uuid() }).strict();
const digest = (value: string) => createHash("sha256").update(value).digest();


async function readJson(request: IncomingMessage): Promise<unknown> {
  if (request.headers["content-type"]?.split(";")[0]?.trim() !== "application/json")
    throw new HttpFailure(415, "JSON_REQUIRED");
  const body = await new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => finish(new HttpFailure(408, "BODY_TIMEOUT")), 10000);
    const cleanup = () => {
      clearTimeout(timer);
      request.off("data", data);
      request.off("end", end);
      request.off("error", error);
      request.off("aborted", error);
    };
    const finish = (failure?: Error) => {
      cleanup();
      if (failure) { request.resume(); reject(failure); }
      else resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const data = (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) finish(new HttpFailure(413, "BODY_TOO_LARGE"));
      else chunks.push(chunk);
    };
    const end = () => finish();
    const error = () => finish(new HttpFailure(400, "BODY_INTERRUPTED"));
    request.on("data", data).once("end", end).once("error", error).once("aborted", error);
  });
  try { return JSON.parse(body); }
  catch { throw new HttpFailure(400, "INVALID_JSON"); }
}

/** One authenticated gateway owns one active broker account. */
export function createGateway(options: {
  token: string;
  api?: TradingApi;
  allowWrites?: boolean;
  requestTimeoutMs?: number;
  browserOrigin?: string;
  browserSessionMs?: number;
}) {
  if (options.token.length < 32) throw new Error("TRADING_GATEWAY_TOKEN must contain at least 32 characters");
  const tokenHash = digest(`Bearer ${options.token}`);
  const api = options.api ?? createTradingApi();
  const instanceId = randomUUID();
  const pending = new Set<Promise<unknown>>();
  let changingSession = false;
  let closing = false;
  const browserOrigin = options.browserOrigin ? new URL(options.browserOrigin).origin : undefined;
  const cookieName = "trading_browser";
  let browserSession: { hash: Buffer; sessionId: string; expires: number } | undefined;
  let loginWindow = 0, loginAttempts = 0;
  const cookie = (value: string, seconds: number) =>
    `${cookieName}=${value}; Path=/browser/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${browserOrigin?.startsWith("https:") ? "; Secure" : ""}`;
  const validBrowserToken = (request: IncomingMessage) => {
    const value = request.headers.cookie?.split(";").map(part => part.trim()).find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
    return Boolean(value && browserSession && browserSession.expires > Date.now()
      && timingSafeEqual(digest(value), browserSession.hash));
  };

  const respond = (response: ServerResponse, status: number, body: unknown) => {
    if (response.destroyed || response.writableEnded) return;
    response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(JSON.stringify(body));
  };

  const validBrowser = (request: IncomingMessage) => validBrowserToken(request)
    && api.status().phase === "ready" && api.status().sessionId === browserSession?.sessionId;

  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    let mutating = false;
    let clientRequestId: string | undefined;
    let controller: AbortController | undefined;
    let operation: Promise<unknown> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const disconnected = () => { if (!mutating && !response.writableEnded) controller?.abort(); };
    response.once("close", disconnected);
    try {
      let path = request.url ?? "";
      const browser = path.startsWith("/browser/");
      if (browser) {
        if (!browserOrigin) throw new HttpFailure(404, "NOT_FOUND");
        // Require the configured public origin on every browser POST, including login.
        if (request.method !== "GET" && request.headers.origin !== browserOrigin)
          throw new HttpFailure(403, "ORIGIN_REJECTED");
        if (request.headers["sec-fetch-site"] === "cross-site") throw new HttpFailure(403, "ORIGIN_REJECTED");
        path = path.slice("/browser".length);
        // Expire only the account owned by this browser session, never a Bearer caller's session.
        // Wait for in-flight operations to settle before disconnecting the broker.
        if (browserSession && browserSession.expires <= Date.now() && !pending.size && !changingSession) {
          api.logout();
          browserSession = undefined;
        }
        if (request.method === "POST" && path === "/v1/login") {
          // The broker core replaces its active account even on a failed login attempt.
          // An unauthenticated visitor must not be able to disconnect an existing owner.
          if (api.status().phase === "ready" && !validBrowserToken(request)) throw new HttpFailure(409, "ACCOUNT_IN_USE");
          if (Date.now() - loginWindow >= 60000) { loginWindow = Date.now(); loginAttempts = 0; }
          if (++loginAttempts > 10) throw new HttpFailure(429, "LOGIN_RATE_LIMITED");
        } else if (!validBrowser(request)) {
          if (!validBrowserToken(request)) response.setHeader("Set-Cookie", cookie("", 0));
          throw new HttpFailure(401, "UNAUTHORIZED");
        }
      }
      if (request.method === "GET" && path === "/health") {
        respond(response, 200, { ok: true, data: { status: "ok" }, instanceId });
        return;
      }
      if (!browser && !timingSafeEqual(digest(request.headers.authorization ?? ""), tokenHash))
        throw new HttpFailure(401, "UNAUTHORIZED");
      if (closing) throw new HttpFailure(503, "SHUTTING_DOWN");
      if (request.method === "GET" && path === "/v1/status") {
        respond(response, 200, { ok: true, data: { ...api.status(), allowWrites: Boolean(options.allowWrites) }, instanceId });
        return;
      }
      const browserActions = new Set(["login", "logout", "funds", "positions", "orderAccounts", "capacity", "submitOrder", "orders"]);
      const action = path.startsWith("/v1/") ? path.slice(4) : "";
      if (request.method !== "POST" || !(action === "login" || action === "logout" || Object.hasOwn(brokerResultSchemas, action)))
        throw new HttpFailure(404, "NOT_FOUND");
      if (browser && !browserActions.has(action)) throw new HttpFailure(404, "NOT_FOUND");
      mutating = writeActions.has(action);
      if (mutating && !options.allowWrites) throw new HttpFailure(403, "WRITES_DISABLED");
      const raw = await readJson(request);
      controller = new AbortController();
      if (response.destroyed) return;
      if (closing) throw new HttpFailure(503, "SHUTTING_DOWN");
      const sessionChange = action === "login" || action === "logout";
      // Validate before taking the session lock or invoking the broker.
      const input = action === "login" ? loginSchema.parse(raw)
        : action === "logout" ? logoutSchema.parse(raw)
        : brokerRequestSchema.parse({ ...(raw as object), action });
      if (changingSession || (sessionChange && pending.size)) throw new HttpFailure(409, "SESSION_BUSY");
      if (action !== "login" && "sessionId" in input) {
        const current = api.status();
        if (current.phase !== "ready" || input.sessionId !== current.sessionId)
          throw new HttpFailure(409, "SESSION_CHANGED");
      }
      if (pending.size >= 64) throw new HttpFailure(429, "TOO_MANY_REQUESTS");
      if (sessionChange) changingSession = true;
      if (action !== "login" && action !== "logout" && "clientRequestId" in input)
        clientRequestId = String(input.clientRequestId);
      // Keep the original promise alive after HTTP disconnect/timeout. Retrying a write
      // with the same clientRequestId joins the core's existing operation, never a new order.
      operation = Promise.resolve().then(async () => {
        if (action === "login") {
          const login = input as z.infer<typeof loginSchema>;
          return api.login(login.credentials, { signal: controller!.signal, idleLockEnabled: login.idleLockEnabled ?? true });
        }
        if (action === "logout") {
          const logout = input as z.infer<typeof logoutSchema>;
          if (logout.sessionId !== api.status().sessionId) throw new HttpFailure(409, "SESSION_CHANGED");
          return api.logout();
        }
        const method = action as keyof typeof brokerResultSchemas;
        const { action: ignored, ...payload } = input as z.infer<typeof brokerRequestSchema>;
        void ignored;
        // The discriminated schema above validates the selected method's complete input.
        const call = api[method] as (value: unknown, signal: AbortSignal) => Promise<unknown>;
        return call(payload, controller!.signal);
      });
      pending.add(operation);
      const cleanup = () => { pending.delete(operation!); if (sessionChange) changingSession = false; };
      void operation.then(cleanup, cleanup);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Do not cancel an already dispatched write. Its receipt remains recoverable
          // through the same request ID until this process/session ends.
          if (!mutating) controller!.abort();
          reject(new HttpFailure(504, "REQUEST_TIMEOUT"));
        }, options.requestTimeoutMs ?? 60000);
      });
      const data = await Promise.race([operation, timeout]);
      if (sessionChange) {
        browserSession = undefined;
        if (browser && action === "login") {
          const status = api.status();
          if (status.phase !== "ready" || !status.sessionId) throw new HttpFailure(502, "LOGIN_INCOMPLETE");
          const value = randomBytes(32).toString("hex");
          const lifetime = options.browserSessionMs ?? 8 * 60 * 60 * 1000;
          browserSession = { hash: digest(value), sessionId: status.sessionId, expires: Date.now() + lifetime };
          response.setHeader("Set-Cookie", cookie(value, Math.ceil(lifetime / 1000)));
        } else if (browser) response.setHeader("Set-Cookie", cookie("", 0));
      }
      respond(response, 200, { ok: true, data, instanceId });
    } catch (error) {
      let status = 502;
      let code = "BROKER_REQUEST_FAILED";
      if (error instanceof HttpFailure) { status = error.status; code = error.code; }
      else if (error instanceof z.ZodError) {
        status = operation ? 502 : 400;
        code = operation ? "INVALID_BROKER_RESPONSE" : "INVALID_REQUEST";
      } else if (error instanceof BrokerSessionExpired) { status = 409; code = "SESSION_EXPIRED"; }
      else if (error instanceof BrokerRejection) { status = 422; code = "BROKER_REJECTED"; }
      const uncertain = mutating && Boolean(operation) && (!(error instanceof BrokerFailure) || error.outcomeUnknown);
      // Never return raw errors: protocol errors may contain credentials or account details.
      respond(response, status, { ok: false, error: { code, requestId,
        ...(mutating && operation ? { outcome: uncertain ? "unknown" : "rejected", clientRequestId } : {}),
      }, instanceId });
    } finally {
      clearTimeout(timer);
      response.off("close", disconnected);
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.maxHeadersCount = 32;

  async function close() {
    closing = true;
    const stopped = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeIdleConnections();
    let grace: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...pending]),
      new Promise<void>((resolve) => { grace = setTimeout(resolve, 10000); }),
    ]);
    clearTimeout(grace);
    api.logout();
    server.closeAllConnections();
    await stopped;
  }
  return { server, close };
}
