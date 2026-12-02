import { createHash, randomUUID } from "node:crypto";
import { InFlightQueries } from "../../../runtime/query-cache";
import type { BrokerDataChanged, BrokerTradeFilled } from "@shared/contracts/broker-refresh";
import {
  brokerRecordsSchema,
  brokerBankCardsSchema,
  brokerBankBalanceSchema,
  brokerBankFundsSchema,
  brokerBankTransferResultSchema,
  brokerPositionSummarySchema,
} from "@shared/contracts/broker-query";
import { brokerFundsSchema, type BrokerRequest } from "@shared/contracts/broker";
import {
  YongjinbaoClient,
  stringField,
  BrokerFailure,
  BrokerSessionExpired,
  tradeSide,
  cancellationState,
  cancelTarget,
  type Row,
  type StrategySellInstrument,
} from "../../../providers/yjb";

import { presentPositions, readHoldings } from "./holdings";
import { FillWatcher, type TradeFill, type TradeFillEvent } from "./fills";
import { poll } from "../../../runtime/streams";
import { TradingSchedule } from "../../../runtime/trading-schedule";
import type { BrokerHoldings, BrokerHoldingsEvent } from "@shared/contracts/broker-holdings";
import {
  brokerShareholdersSchema,
  brokerOrderAccountsSchema,
  brokerCapacitySchema,
  brokerOrdersSchema,
  type BrokerOrders,
  brokerWriteResultSchema,
  brokerCancelOrderResultSchema,
  brokerCancelOrdersResultSchema,
} from "@shared/contracts/broker-trading";

import { YongjinbaoAccountBackend, type YongjinbaoClientFactory } from "../account/service";
export type BackendBrokerRequest =
  | BrokerRequest
  | { action: "positions"; sessionId: string; afterOrder: string }
  | ({ action: "prepareStrategySell"; sessionId: string } & StrategySellInstrument);
const MAX_IN_FLIGHT = 64;
export class BrokerService {
  // Backend consumer boundary. Upstream identifiers/raw packets are never sent to renderer.
  private readonly reads = new InFlightQueries<unknown>();
  private readRevision = 0;
  private inFlight = 0;
  private holdingsDemands = new Map<string, string>();
  private stopHoldings?: () => void;
  private lastHoldingsAt = 0;
  private tradeDemands = new Map<string, string>();
  private fills?: FillWatcher;
  private fillListeners = new Set<(event: TradeFillEvent) => void>();
  subscribeTradeFills(listener: (event: TradeFillEvent) => void) {
    const notify = (event: TradeFillEvent) => listener(event);
    this.fillListeners.add(notify);
    this.syncFills();
    return () => {
      this.fillListeners.delete(notify);
      this.syncFills();
    };
  }
  onHoldingsChanged: (event: BrokerHoldingsEvent) => void = () => {};
  onTradeFilled: (event: BrokerTradeFilled) => void = () => {};
  setHoldingsDemand(owner: string, sessionId: string | null) {
    if (sessionId) {
      if (this.holdingsDemands.size >= 4096 && !this.holdingsDemands.has(owner)) return;
      this.holdingsDemands.set(owner, sessionId);
    } else this.holdingsDemands.delete(owner);
    this.syncHoldingsPoll();
  }
  setTradeDemand(owner: string, sessionId: string | null) {
    if (sessionId) {
      if (this.tradeDemands.size >= 4096 && !this.tradeDemands.has(owner)) return;
      this.tradeDemands.set(owner, sessionId);
    } else this.tradeDemands.delete(owner);
    this.syncFills();
  }
  private currentSession() {
    return this.account.currentState.phase === "ready" ? this.account.currentState.sessionId : null;
  }
  private syncFills() {
    const sessionId = this.currentSession();
    if (!sessionId) return;
    this.fills ??= new FillWatcher(
      (signal) =>
        this.invoke(
          { action: "orders", sessionId, queryId: randomUUID() },
          undefined,
          signal,
          true,
        ) as Promise<BrokerOrders>,
      (signal) => this.calendar.isTradingTime(signal),
      (items) => this.publishFills(sessionId, items),
    );
    this.fills.setDemand(
      this.fillListeners.size > 0 || [...this.tradeDemands.values()].includes(sessionId),
    );
  }
  private publishFills(sessionId: string, fills: TradeFill[]) {
    if (sessionId !== this.currentSession()) return;
    const codes = new Set(fills.map((fill) => fill.stockCode));
    const [code] = codes;
    this.readRevision++;
    this.onDataChanged(
      {
        sessionId,
        reason: "trade",
        stockCode: codes.size === 1 && code && /^\d{6}$/.test(code) ? code : null,
      },
      fills,
    );
    this.onTradeFilled({ sessionId, sides: [...new Set(fills.map((fill) => fill.side))] });
    for (const listener of this.fillListeners) {
      void Promise.resolve()
        .then(() => {
          if (this.fillListeners.has(listener))
            return listener({ sessionId, fills: fills.map((fill) => ({ ...fill })) });
        })
        .catch(() => process.emitWarning("国金证券成交订阅回调执行失败。"));
    }
  }
  private syncHoldingsPoll() {
    const sessionId = this.currentSession();
    if (!sessionId || ![...this.holdingsDemands.values()].includes(sessionId)) {
      this.stopHoldings?.();
      this.stopHoldings = undefined;
      return;
    }
    if (this.stopHoldings) return;
    this.stopHoldings = poll(
      async (signal) => {
        // Explicit reads reset the interval; automatic rounds never overlap.
        if (Date.now() - this.lastHoldingsAt < 3000) return;
        await this.invoke({ action: "holdings", sessionId }, undefined, signal, true);
      },
      3000,
      (error) =>
        this.onHoldingsChanged({ kind: "error", sessionId, message: error.message.slice(0, 300) }),
      (signal) => this.calendar.isTradingTime(signal),
      { initial: false },
    );
  }
  onDataChanged: (event: BrokerDataChanged, source?: "strategy" | TradeFill[]) => void = () => {};
  onTradeWrite: (account: string, count: number) => void = () => {};
  private batchRefreshTimers = new Set<ReturnType<typeof setTimeout>>();
  private writes = new Map<string, { fingerprint: string; result: Promise<unknown> }>();
  constructor(
    create: YongjinbaoClientFactory = YongjinbaoClient.create,
    private readonly calendar: {
      isTradingTime(signal: AbortSignal): Promise<boolean>;
    } = new TradingSchedule(),
  ) {
    this.account = new YongjinbaoAccountBackend(create);
    this.account.onStop = () => this.clearBusiness();
    this.account.onReady = () => {
      this.syncHoldingsPoll();
      this.syncFills();
    };
  }
  private readonly account: YongjinbaoAccountBackend;
  status() {
    return this.account.status();
  }
  tradingAccountKey() {
    return this.account.tradingAccountKey;
  }
  setIdleLock(sessionId: string, enabled: boolean) {
    return this.account.setIdleLock(sessionId, enabled);
  }
  private clearBusiness() {
    for (const timer of this.batchRefreshTimers) clearTimeout(timer);
    this.batchRefreshTimers.clear();
    this.stopHoldings?.();
    this.stopHoldings = undefined;
    this.fills?.stop();
    this.fills = undefined;
    this.lastHoldingsAt = 0;
    this.readRevision++;
    this.reads.clear();
  }
  logout() {
    this.account.logout();
    this.writes.clear();
    return this.status();
  }
  private releaseSecret(request: BackendBrokerRequest) {
    if (request.action === "bankBalance" || request.action === "bankTransfer")
      request.password = "";
  }
  // 103/519 connections correlate responses by sequence, so business requests are sent concurrently.
  private async dispatch(
    request: BackendBrokerRequest,
    deviceId: string | undefined,
    signal: AbortSignal,
    automatic: boolean,
    checkWrite?: () => void,
  ) {
    if (signal.aborted) {
      this.releaseSecret(request);
      throw new BrokerFailure("券商请求已取消，尚未发送。");
    }
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.releaseSecret(request);
      throw new BrokerFailure("券商在途请求已达上限，请稍后刷新。");
    }
    this.inFlight++;
    try {
      return await this.perform(request, deviceId, signal, automatic, checkWrite);
    } catch (error) {
      this.releaseSecret(request);
      throw error;
    } finally {
      this.inFlight--;
    }
  }
  invoke(
    request: BackendBrokerRequest,
    deviceId: string | undefined,
    signal: AbortSignal,
    automatic = false,
    checkWrite?: () => void,
  ): Promise<unknown> {
    if (["status", "logout", "cancelQuery", "login"].includes(request.action))
      return this.perform(request, deviceId, signal, false);
    if (
      request.action !== "submitOrder" &&
      request.action !== "bankTransfer" &&
      request.action !== "cancelOrder" &&
      request.action !== "cancelOrders"
    )
      return [
        "holdings",
        "funds",
        "positions",
        "positionSummary",
        "orders",
        "records",
        "orderAccounts",
        "prepareStrategySell",
        "capacity",
        "bankFunds",
      ].includes(request.action)
        ? this.reads.get(
            JSON.stringify([this.readRevision, { ...request, queryId: undefined }]),
            signal,
            (sharedSignal) => this.dispatch(request, deviceId, sharedSignal, automatic),
            "immediate",
          )
        : this.dispatch(request, deviceId, signal, false);
    if (automatic && checkWrite) {
      this.readRevision++;
      return this.dispatch(request, deviceId, signal, true, checkWrite);
    }
    const key = request.clientRequestId;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify(
          Object.entries(request).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        ),
      )
      .digest("hex");
    const existing = this.writes.get(key);
    if (existing)
      return existing.fingerprint === fingerprint
        ? existing.result
        : Promise.reject(new BrokerFailure("同一委托标识不能更换参数。"));
    if (request.sessionId !== this.account.currentState.sessionId)
      return Promise.reject(new BrokerFailure("券商会话已变化，请重新获取登录状态。"));
    if (this.writes.size >= 256)
      return Promise.reject(new BrokerFailure("本次会话委托数量已达上限，请核对委托后重新登录。"));
    this.readRevision++;
    const result = this.dispatch(request, deviceId, signal, automatic, checkWrite);
    this.writes.set(key, { fingerprint, result });
    return result;
  }
  private async perform(
    request: BackendBrokerRequest,
    deviceId: string | undefined,
    signal: AbortSignal,
    automatic: boolean,
    checkWrite?: () => void,
  ): Promise<unknown> {
    if (request.action === "status") return this.status();
    if (request.action === "logout") return this.logout();
    if (request.action === "cancelQuery") return;
    if (
      request.action !== "login" &&
      (this.status().phase !== "ready" || request.sessionId !== this.account.currentState.sessionId)
    )
      throw new BrokerFailure("券商会话已变化，请重新获取登录状态。");
    if (request.action === "login") {
      if (!deviceId) throw new BrokerFailure("缺少本机券商设备身份。");
      this.logout();
      this.account.beginLogin(request.credentials.account, request.idleLockEnabled ?? false);
    }
    const identity = this.account.currentState.sessionId!;
    const controller = this.account.begin();
    const combined = AbortSignal.any([signal, controller.signal]);
    const writing =
      request.action === "submitOrder" ||
      request.action === "bankTransfer" ||
      request.action === "cancelOrder" ||
      request.action === "cancelOrders";
    let orderStarted = false;
    // Page cancellation must not close a shared socket or discard an already sent write's receipt.
    // Preflight reads drain on the session signal; each write checks its caller just before dispatch.
    const transportSignal = request.action === "login" ? combined : controller.signal;
    const current = () => {
      (writing && orderStarted ? controller.signal : combined).throwIfAborted();
      if (identity !== this.account.currentState.sessionId)
        throw new BrokerFailure("券商会话已变化，旧结果已丢弃。");
    };
    const beforeWrite = () => {
      if (combined.aborted || identity !== this.account.currentState.sessionId)
        throw new BrokerFailure("券商请求已取消，尚未发送。");
      checkWrite?.();
      const key = this.tradingAccountKey();
      if (
        key &&
        (request.action === "submitOrder" ||
          request.action === "cancelOrder" ||
          request.action === "cancelOrders")
      )
        this.onTradeWrite(key, 1);
      orderStarted = true;
    };
    try {
      current();
      if (request.action === "login") {
        return await this.account.login(request.credentials, deviceId!, combined, current);
      }
      const optional = (row: Row, key: string) =>
        row[key] === undefined || row[key] === "" ? null : stringField(row, key);
      let result: unknown;
      let acceptedEntrustNo: string | undefined;
      let holdings: BrokerHoldings | undefined;
      if (request.action === "holdings") {
        holdings = await readHoldings(this.account.currentClient!, identity, transportSignal);
        result = holdings;
      } else if (request.action === "funds") {
        const { summary, available } = await this.account.currentClient!.funds(transportSignal);
        const parsed = brokerFundsSchema.safeParse({
          sessionId: identity,
          receivedAt: Date.now(),
          currency: "CNY",
          totalAssets: stringField(summary, "asset_balance"),
          cashBalance: stringField(summary, "fund_balance"),
          availableCash: stringField(available, "enable_balance"),
          withdrawableCash: optional(summary, "fetch_balance"),
          marketValue: optional(available, "market_value"),
          frozenCash: optional(available, "frozen_balance"),
        });
        if (!parsed.success) throw new BrokerFailure("券商资金字段不符合数据契约。");
        result = parsed.data;
      } else if (request.action === "positionSummary") {
        result = brokerPositionSummarySchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          ...(await this.account.currentClient!.positionSummary(transportSignal)),
        });
      } else if (request.action === "positions") {
        const positions = await this.account.currentClient!.positions(transportSignal);
        result = presentPositions(identity, Date.now(), positions);
      } else if (request.action === "shareholders") {
        const accounts = await this.account.currentClient!.shareholders(transportSignal);
        result = brokerShareholdersSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          accounts: accounts.map((row) => ({
            exchangeCode: stringField(row, "exchange_type"),
            stockAccount: stringField(row, "stock_account"),
            name: typeof row.exchange_name === "string" ? row.exchange_name : "",
          })),
        });
      } else if (request.action === "prepareStrategySell") {
        await this.account.currentClient!.prepareStrategySell(request, transportSignal);
      } else if (request.action === "orderAccounts") {
        const accounts = await this.account.currentClient!.orderAccounts(request, transportSignal);
        result = brokerOrderAccountsSchema.parse({
          ...request,
          receivedAt: Date.now(),
          ...accounts,
        });
      } else if (request.action === "capacity") {
        const capacity = await this.account.currentClient!.capacity(request, transportSignal);
        result = brokerCapacitySchema.parse({ ...request, receivedAt: Date.now(), ...capacity });
      } else if (request.action === "orders") {
        const orders = await this.account.currentClient!.orders(transportSignal, this.readRevision);
        result = brokerOrdersSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          complete: true,
          pages: orders.pages,
          orders: orders.rows.map((row) => ({
            entrustNo: stringField(row, "entrust_no"),
            exchangeCode: stringField(row, "exchange_type"),
            stockAccount: stringField(row, "stock_account"),
            stockCode: stringField(row, "stock_code"),
            stockName: stringField(row, "stock_name"),
            side: tradeSide(row.entrust_bs),
            price: stringField(row, "entrust_price"),
            quantity: stringField(row, "entrust_amount"),
            filledQuantity: stringField(row, "business_amount"),
            cancelledQuantity: optional(row, "withdraw_amount"),
            revocable: cancelTarget(row) !== null,
            cancellationState: cancellationState(row.entrust_status),
            executionStatus:
              row.entrust_status === "8"
                ? "filled"
                : ["5", "6", "K"].includes(String(row.entrust_status))
                  ? "cancelled"
                  : ["9", "F", "J"].includes(String(row.entrust_status))
                    ? "rejected"
                    : "open",
            entrustDate: optional(row, "entrust_date"),
            entrustTime: optional(row, "entrust_time"),
          })),
        });
      } else if (request.action === "records") {
        result = brokerRecordsSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          ...(await this.account.currentClient!.records(
            request,
            transportSignal,
            this.readRevision,
          )),
        });
      } else if (request.action === "bankCards") {
        result = brokerBankCardsSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          ...(await this.account.currentClient!.bankCards(transportSignal)),
        });
      } else if (request.action === "bankBalance") {
        result = brokerBankBalanceSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          ...(await this.account.currentClient!.bankBalance(request, transportSignal)),
        });
      } else if (request.action === "bankTransfer") {
        const completion = await this.account.currentClient!.bankTransfer(
          {
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            cardId: request.cardId,
            direction: request.direction,
            amount: request.amount,
            password: request.password,
            confirmed: request.confirmed,
          },
          transportSignal,
          beforeWrite,
        );
        result = brokerBankTransferResultSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          clientRequestId: request.clientRequestId,
          ...completion,
        });
      } else if (request.action === "bankFunds") {
        result = brokerBankFundsSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          ...(await this.account.currentClient!.bankFunds(request, transportSignal)),
        });
      } else if (request.action === "cancelOrders") {
        const results = await this.account.currentClient!.cancelOrders(
          {
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            targets: request.targets,
            usePreparedTargets: request.usePreparedTargets,
            confirmed: request.confirmed,
          },
          transportSignal,
          () => {
            if (
              identity !== this.account.currentState.sessionId ||
              this.account.currentState.phase !== "ready"
            )
              return;
            // 全部撤单调用已发出；500ms后统一通知刷新，无需等待所有304回执。
            this.readRevision++;
            const timer = setTimeout(() => {
              this.batchRefreshTimers.delete(timer);
              if (
                identity !== this.account.currentState.sessionId ||
                this.account.currentState.phase !== "ready"
              )
                return;
              this.readRevision++;
              this.onDataChanged({ sessionId: identity, reason: "trade", stockCode: null });
            }, 500);
            timer.unref();
            this.batchRefreshTimers.add(timer);
          },
          beforeWrite,
        );
        const receipt = brokerCancelOrdersResultSchema.parse({
          sessionId: identity,
          clientRequestId: request.clientRequestId,
          receivedAt: Date.now(),
          results,
        });
        if (identity === this.currentSession()) {
          this.account.activity();
          if (receipt.results.some((item) => item.outcome === "accepted"))
            this.fills?.cancelAccepted();
        }
        return receipt;
      } else if (request.action === "cancelOrder") {
        await this.account.currentClient!.cancelOrder(
          {
            sessionId: request.sessionId,
            clientRequestId: request.clientRequestId,
            target: request.target,
            confirmed: request.confirmed,
            usePreparedTargets: request.usePreparedTargets,
          },
          transportSignal,
          beforeWrite,
          automatic && !!checkWrite,
        );
        result = brokerCancelOrderResultSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          clientRequestId: request.clientRequestId,
          target: request.target,
          outcome: "accepted",
          message: "撤单请求已提交，请刷新当日委托核对最终状态。",
        });
      } else if (request.action === "submitOrder") {
        const entrustNo = await this.account.currentClient!.submitOrder(
          request,
          transportSignal,
          beforeWrite,
          automatic && !!checkWrite,
        );
        result = brokerWriteResultSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          clientRequestId: request.clientRequestId,
          outcome: "accepted",
          entrustNo,
          message: "券商已受理委托，成交情况请查看当日委托。",
        });
        acceptedEntrustNo = entrustNo;
      }
      current();
      if (request.action === "submitOrder" && acceptedEntrustNo)
        this.fills?.track(request, acceptedEntrustNo);
      if (request.action === "cancelOrder") this.fills?.cancelAccepted();
      if (holdings) {
        this.lastHoldingsAt = Date.now();
        if (!automatic) {
          this.account.activity();
          this.stopHoldings?.();
          this.stopHoldings = undefined;
          this.syncHoldingsPoll();
        }
        this.onHoldingsChanged({
          kind: "snapshot",
          sessionId: identity,
          snapshot: holdings,
        });
      } else if (!automatic) this.account.activity();
      return result;
    } catch (error) {
      const safe =
        error instanceof BrokerFailure
          ? error
          : new BrokerFailure("券商请求失败或已取消，请重新登录。");
      const expired = safe instanceof BrokerSessionExpired;
      if (expired && identity === this.account.currentState.sessionId)
        this.account.handleSessionFailure(safe);
      if (writing) {
        const unknown =
          safe.outcomeUnknown ||
          (orderStarted &&
            !expired &&
            (safe.connectionLost ||
              controller.signal.aborted ||
              identity !== this.account.currentState.sessionId ||
              !(error instanceof BrokerFailure)));
        if (
          identity === this.account.currentState.sessionId &&
          (!this.account.currentClient?.open || unknown)
        ) {
          if (safe.connectionLost) this.account.handleSessionFailure(safe);
          else this.account.invalidate(safe.message);
        }
        if (request.action === "cancelOrders")
          return brokerCancelOrdersResultSchema.parse({
            sessionId: identity,
            clientRequestId: request.clientRequestId,
            receivedAt: Date.now(),
            results: request.targets.map((target) => ({
              sessionId: identity,
              clientRequestId: request.clientRequestId,
              receivedAt: Date.now(),
              target,
              outcome: unknown ? "unknown" : "rejected",
              message: safe.message,
            })),
          });
        if (request.action === "cancelOrder")
          return brokerCancelOrderResultSchema.parse({
            sessionId: identity,
            receivedAt: Date.now(),
            clientRequestId: request.clientRequestId,
            target: request.target,
            outcome: unknown ? "unknown" : "rejected",
            message: unknown ? "撤单结果未确认，请核对当日委托，勿重复提交。" : safe.message,
          });
        if (request.action === "bankTransfer")
          return brokerBankTransferResultSchema.parse({
            sessionId: identity,
            receivedAt: Date.now(),
            clientRequestId: request.clientRequestId,
            outcome: unknown ? "unknown" : "rejected",
            serialNo: null,
            message: unknown
              ? "转账结果未确认，请在转账流水或国金证券核对，勿重复提交。"
              : safe.message,
          });
        return brokerWriteResultSchema.parse({
          sessionId: identity,
          receivedAt: Date.now(),
          clientRequestId: request.clientRequestId,
          outcome: unknown ? "unknown" : "rejected",
          entrustNo: null,
          message: unknown ? "委托结果未确认，请核对当日委托，勿重复提交。" : safe.message,
        });
      }
      if (identity === this.account.currentState.sessionId && !this.account.currentClient?.open) {
        if (safe.connectionLost) this.account.handleSessionFailure(safe);
        else this.account.invalidate(safe.message, expired);
      }
      throw safe;
    } finally {
      this.account.end(controller);
      if (writing && orderStarted && request.action !== "cancelOrders") {
        this.readRevision++;
        const event: BrokerDataChanged = {
          sessionId: identity,
          reason: request.action === "bankTransfer" ? "transfer" : "trade",
          stockCode:
            request.action === "submitOrder"
              ? request.stockCode
              : request.action === "cancelOrder"
                ? request.target.stockCode
                : null,
        };
        if (automatic && checkWrite) this.onDataChanged(event, "strategy");
        else this.onDataChanged(event);
      }
      if (request.action === "login") request.credentials.password = "";
      if (request.action === "bankBalance" || request.action === "bankTransfer")
        request.password = "";
    }
  }
}
