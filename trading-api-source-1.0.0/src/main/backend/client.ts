import { app, utilityProcess, type UtilityProcess } from "electron";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  engineEventSchema,
  type BackendOperation,
  type EngineCommand,
  type EngineEvent,
} from "@shared/contracts/backend-operations";
import type { BrokerHoldingsEvent } from "@shared/contracts/broker-holdings";
import type { BrokerDataChanged, BrokerTradeFilled } from "@shared/contracts/broker-refresh";
import { configDirectory } from "../storage/path";

export class BackendFailure extends Error {
  constructor(
    message: string,
    readonly outcomeUnknown = false,
    readonly authenticationRejected = false,
  ) {
    super(message);
  }
}

export class BackendCancelled extends Error {
  override name = "AbortError";
}

interface Pending {
  request: BackendOperation;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
  sent: boolean;
}

const isBrokerWrite = (request: BackendOperation) =>
  request.operation === "broker" &&
  ["login", "submitOrder", "bankTransfer", "cancelOrder", "cancelOrders"].includes(
    request.request.action,
  );

export class BackendClient {
  private brokerDemands = new Map<string, { sessionId: string; holdings: boolean }>();
  onBrokerHoldings: (event: BrokerHoldingsEvent) => void = () => {};
  onBrokerDataChanged: (event: BrokerDataChanged) => void = () => {};
  onBrokerTradeFilled: (event: BrokerTradeFilled) => void = () => {};

  private child?: UtilityProcess;
  private ready = false;
  private stopped = false;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private pending = new Map<string, Pending>();
  setBrokerDemand(owner: string, sessionId: string | null, holdings: boolean) {
    if (sessionId) this.brokerDemands.set(owner, { sessionId, holdings });
    else this.brokerDemands.delete(owner);
    this.send({ type: "engine-broker-demand", owner, sessionId, holdings });
  }

  call(request: BackendOperation, signal?: AbortSignal): Promise<unknown> {
    if (this.stopped) return Promise.reject(new Error("应用正在退出。"));
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (this.pending.size >= 256) return Promise.reject(new Error("交易请求数量已达上限。"));
    const id = randomUUID();
    return new Promise((resolveCall, rejectCall) => {
      const cancel = (message: string) => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        pending.cleanup();
        if (pending.sent) this.send({ type: "engine-cancel", id });
        rejectCall(new BackendFailure(message, pending.sent && isBrokerWrite(request)));
      };
      const abort = () => cancel("交易请求已取消。");
      const timeout =
        request.operation === "broker" &&
        ["bankBalance", "bankTransfer"].includes(request.request.action)
          ? 120_000
          : request.operation === "broker" &&
              [
                "orderAccounts",
                "capacity",
                "submitOrder",
                "cancelOrder",
                "cancelOrders",
                "positionSummary",
                "holdings",
                "records",
                "bankCards",
                "bankFunds",
              ].includes(request.request.action)
            ? 60_000
            : 30_000;
      const timer = setTimeout(() => cancel("交易服务请求超时。"), timeout);
      signal?.addEventListener("abort", abort, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
      };
      this.pending.set(id, {
        request,
        resolve: resolveCall,
        reject: rejectCall,
        cleanup,
        sent: false,
      });
      this.start();
      this.flush();
    });
  }

  dispose() {
    this.brokerDemands.clear();
    this.stopped = true;
    clearTimeout(this.retry);
    this.failPending();
    this.child?.kill();
    this.child = undefined;
  }

  private send(message: EngineCommand) {
    if (this.ready) this.child?.postMessage(message);
  }

  private flush() {
    if (!this.ready) return;
    for (const [id, pending] of this.pending) {
      if (!pending.sent) {
        pending.sent = true;
        this.send({ type: "engine-request", id, request: pending.request });
      }
    }
  }

  private failPending() {
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(
        new BackendFailure(
          "交易后端进程中断，请重新操作。",
          pending.sent && isBrokerWrite(pending.request),
        ),
      );
    }
    this.pending.clear();
  }

  private scheduleRestart() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(
      () => {
        this.retry = undefined;
        this.start();
      },
      Math.min(30_000, 1000 * 2 ** this.attempts++),
    );
  }

  start() {
    if (this.child || this.stopped || this.retry) return;
    let child: UtilityProcess;
    try {
      child = utilityProcess.fork(fileURLToPath(new URL("./backend.js", import.meta.url)), [], {
        serviceName: "Trading API Broker Engine",
        stdio: "pipe",
        env: {
          ...process.env,
          TRADING_API_RESOURCE_ROOT: app.isPackaged ? process.resourcesPath : resolve("resources"),
          TRADING_API_DATA_DIR: configDirectory(),
        },
      });
    } catch {
      this.failPending();
      this.scheduleRestart();
      return;
    }
    this.child = child;
    child.stdout?.on("data", () => {});
    child.stderr?.on("data", () => {});
    const startedAt = Date.now();
    const timer = setTimeout(() => {
      if (this.child === child && !this.ready) child.kill();
    }, 10_000);

    child.on("message", (raw: unknown) => {
      if (this.child !== child) return;
      const parsed = engineEventSchema.safeParse(raw);
      if (!parsed.success) {
        child.kill();
        return;
      }
      const event: EngineEvent = parsed.data;
      if (event.type === "ready") {
        if (this.ready) {
          child.kill();
          return;
        }
        clearTimeout(timer);
        this.ready = true;
        for (const [owner, demand] of this.brokerDemands)
          this.send({ type: "engine-broker-demand", owner, ...demand });
        this.flush();
      } else if (event.type === "engine-broker-holdings") {
        this.onBrokerHoldings(event.event);
      } else if (event.type === "engine-broker-changed") {
        this.onBrokerDataChanged(event.event);
      } else if (event.type === "engine-broker-filled") {
        this.onBrokerTradeFilled(event.event);
      } else {
        const pending = this.pending.get(event.id);
        if (!pending) return;
        this.pending.delete(event.id);
        pending.cleanup();
        if (event.success) pending.resolve(event.value);
        else if (event.cancelled) pending.reject(new BackendCancelled(event.error));
        else
          pending.reject(
            new BackendFailure(
              event.error ?? "交易请求失败。",
              event.outcomeUnknown,
              event.authenticationRejected,
            ),
          );
      }
    });

    child.once("exit", () => {
      clearTimeout(timer);
      if (this.child !== child) return;
      this.child = undefined;
      this.ready = false;
      this.failPending();
      if (Date.now() - startedAt > 60_000) this.attempts = 0;
      this.scheduleRestart();
    });
  }
}
