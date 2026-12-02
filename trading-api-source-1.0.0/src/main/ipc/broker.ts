import { brokerResultSchemas } from "@shared/contracts/broker-results";
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { brokerRefreshDemandSchema } from "@shared/contracts/broker-refresh";
import { IPC } from "@shared/contracts/desktop";
import {
  brokerRequestSchema,
  brokerStatusSchema,
  type BrokerInvokeResult,
} from "@shared/contracts/broker";
import { brokerAccountRequestSchema } from "@shared/contracts/broker-account";
import {
  brokerWriteResultSchema,
  brokerCancelOrderResultSchema,
  brokerCancelOrdersResultSchema,
} from "@shared/contracts/broker-trading";
import { brokerBankTransferResultSchema } from "@shared/contracts/broker-query";
import { BackendCancelled, BackendFailure, type BackendClient } from "../backend/client";
import { BrokerAccountService } from "../accounts/yjb/service";
import { EncryptedBrokerAccountStorage } from "../accounts/yjb/storage";
import { onPageReleased } from "./page-lifecycle";

function trusted(event: IpcMainInvokeEvent) {
  const url = event.senderFrame?.url ?? "";
  if (
    !url.startsWith("file://") &&
    !url.startsWith("http://127.0.0.1:") &&
    !url.startsWith("http://localhost:")
  ) {
    throw new Error("未受信任的页面来源。");
  }
}

async function withPage<T>(
  event: IpcMainInvokeEvent,
  operation: (signal: AbortSignal) => Promise<T>,
) {
  const contents = event.sender;
  const controller = new AbortController();
  const unwatch = onPageReleased(contents, () => controller.abort());
  try {
    controller.signal.throwIfAborted();
    const result = await operation(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw new BackendCancelled("券商查询已取消。");
    throw error;
  } finally {
    unwatch();
  }
}

export function registerBrokerIpc(
  backend: BackendClient,
  account = new BrokerAccountService(backend, new EncryptedBrokerAccountStorage()),
) {
  const subscribers = new Map<
    WebContents,
    { sessionId: string; holdings: boolean; release: () => void }
  >();

  backend.onBrokerDataChanged = (change) => {
    for (const [contents, subscription] of subscribers)
      if (subscription.sessionId === change.sessionId && !contents.isDestroyed())
        contents.send(IPC.brokerDataChanged, change);
  };
  backend.onBrokerTradeFilled = (filled) => {
    for (const [contents, subscription] of subscribers)
      if (subscription.sessionId === filled.sessionId && !contents.isDestroyed()) {
        contents.send(IPC.brokerTradeFilled, filled);
        break;
      }
  };
  backend.onBrokerHoldings = (change) => {
    for (const [contents, subscription] of subscribers)
      if (
        subscription.holdings &&
        subscription.sessionId === change.sessionId &&
        !contents.isDestroyed()
      )
        contents.send(IPC.brokerHoldingsChanged, change);
  };

  ipcMain.handle(IPC.brokerRefreshDemand, (event, raw: unknown) => {
    trusted(event);
    const { sessionId, holdings } = brokerRefreshDemandSchema.parse(raw);
    const contents = event.sender;
    subscribers.get(contents)?.release();
    if (!sessionId) return;
    let unwatch = () => {};
    const release = () => {
      unwatch();
      subscribers.delete(contents);
      backend.setBrokerDemand(String(contents.id), null, false);
    };
    subscribers.set(contents, { sessionId, holdings, release });
    backend.setBrokerDemand(String(contents.id), sessionId, holdings);
    unwatch = onPageReleased(contents, release);
  });

  const queries = new Map<object, Map<string, AbortController>>();
  void account.initialize();

  ipcMain.handle(IPC.brokerAccountInvoke, async (event, raw: unknown) => {
    trusted(event);
    const parsed = brokerAccountRequestSchema.safeParse(raw);
    if (!parsed.success) throw new Error("券商账户参数无效。");
    const request = parsed.data;
    return withPage(event, async (signal) => {
      switch (request.action) {
        case "status":
          return account.status();
        case "login":
          return account.login(request.credentials, signal);
        case "logout":
          return account.logout();
        case "preferences":
          return account.preferences(request.preferences);
        case "revealPassword":
          return account.revealPassword(request.account);
      }
    });
  });

  const invoke = async (event: IpcMainInvokeEvent, raw: unknown) => {
    trusted(event);
    const parsed = brokerRequestSchema.safeParse(raw);
    if (!parsed.success) throw new Error("券商请求参数无效。");
    const request = parsed.data;
    if (request.action === "cancelQuery") {
      queries.get(event.sender)?.get(request.queryId)?.abort();
      return;
    }
    return withPage(event, async (signal) => {
      if (request.action === "login")
        return brokerStatusSchema.parse(await account.login(request.credentials, signal));
      if (request.action === "logout") return brokerStatusSchema.parse(await account.logout());
      if (request.action === "status") return brokerStatusSchema.parse(await account.status());

      const controller = new AbortController();
      const queryId = "queryId" in request ? request.queryId : undefined;
      const owner = queries.get(event.sender) ?? new Map<string, AbortController>();
      if (queryId) {
        if (owner.has(queryId) || owner.size >= 32) throw new Error("券商查询标识重复或数量超限。");
        owner.set(queryId, controller);
        queries.set(event.sender, owner);
      }
      try {
        const result = await backend.call(
          { operation: "broker", request },
          AbortSignal.any([signal, controller.signal]),
        );
        signal.throwIfAborted();
        controller.signal.throwIfAborted();
        const schema = brokerResultSchemas[request.action];
        const response = schema.safeParse(result);
        if (!response.success) throw new Error("券商返回数据不符合契约。");
        const data = response.data;
        if (data.sessionId !== request.sessionId) throw new Error("券商返回了其他会话的数据。");
        return response.data;
      } catch (error) {
        if (request.action === "cancelOrders")
          return brokerCancelOrdersResultSchema.parse({
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            receivedAt: Date.now(),
            results: request.targets.map((target) => ({
              sessionId: request.sessionId,
              clientRequestId: request.clientRequestId,
              receivedAt: Date.now(),
              target,
              outcome: "unknown",
              message: "撤单结果未确认，请核对当日委托，勿重复提交。",
            })),
          });
        if (request.action === "cancelOrder")
          return brokerCancelOrderResultSchema.parse({
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            target: request.target,
            receivedAt: Date.now(),
            outcome: "unknown",
            message: "撤单结果未确认，请核对当日委托，勿重复提交。",
          });
        if (request.action === "bankTransfer")
          return brokerBankTransferResultSchema.parse({
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            receivedAt: Date.now(),
            outcome: "unknown",
            serialNo: null,
            message: "转账结果未确认，请查询转账流水或在国金证券核对，勿重复提交。",
          });
        if (request.action === "submitOrder")
          return brokerWriteResultSchema.parse({
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            receivedAt: Date.now(),
            outcome: "unknown",
            entrustNo: null,
            message: "委托结果未确认，请查询当日委托或在国金证券核对，勿重复提交。",
          });
        if (controller.signal.aborted) throw new BackendCancelled("券商查询已取消。");
        throw error;
      } finally {
        if (queryId) owner.delete(queryId);
        if (queryId && !owner.size && queries.get(event.sender) === owner)
          queries.delete(event.sender);
      }
    });
  };

  ipcMain.handle(IPC.brokerInvoke, async (event, raw: unknown): Promise<BrokerInvokeResult> => {
    try {
      return { status: "success", value: await invoke(event, raw) };
    } catch (error) {
      if (error instanceof BackendCancelled) return { status: "cancelled" };
      if (error instanceof BackendFailure) return { status: "error", message: error.message };
      throw error;
    }
  });

  return account;
}
