import type {
  BrokerOrder,
  BrokerOrders,
  BrokerSubmitOrder,
} from "@shared/contracts/broker-trading";
import { marketClock } from "@shared/domain/marketClock";
import { nextMinuteDelay } from "@shared/domain/tradingTime";

export const FILL_POLL_MS = 1000;
export const FILL_BURST_MS = 300;
export const FILL_BURST_ROUNDS = 6;
const CANCEL_BURST_ROUNDS = 3;
const MAX_MISSING_ROUNDS = 12;

export type TradeFill = {
  side: "buy" | "sell";
  stockCode: string | null;
  entrustNo: string | null;
  date: string | null;
  quantity: number;
};

export type TradeFillEvent = { sessionId: string; fills: TradeFill[] };

type TrackedOrder = { filled: number; missing: number; date: string | null };
function orderKey(
  order: Pick<BrokerOrder, "exchangeCode" | "stockAccount" | "stockCode" | "side" | "quantity">,
  entrustNo: string,
) {
  return JSON.stringify([
    order.exchangeCode,
    order.stockAccount,
    entrustNo,
    order.stockCode,
    order.side,
    Number(order.quantity),
  ]);
}

export class FillWatcher {
  private readonly activeOrders = new Map<string, TrackedOrder>();
  private demanded = false;
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private dueAt = 0;
  private burst = 0;
  private waitingForSession = false;
  private stopClock?: () => void;

  constructor(
    private readonly read: (signal: AbortSignal) => Promise<BrokerOrders>,
    private readonly canPoll: (signal: AbortSignal) => Promise<boolean>,
    private readonly onFill: (fills: TradeFill[]) => void,
  ) {}

  setDemand(demanded: boolean) {
    if (this.demanded === demanded) return;
    this.demanded = demanded;
    if (demanded) this.accelerate(FILL_BURST_ROUNDS);
    else this.stop();
  }

  track(order: BrokerSubmitOrder, entrustNo: string) {
    this.activeOrders.set(orderKey(order, entrustNo), { filled: 0, missing: 0, date: null });
    this.accelerate(FILL_BURST_ROUNDS);
  }

  cancelAccepted() {
    this.accelerate(CANCEL_BURST_ROUNDS);
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.stopClock?.();
    this.stopClock = undefined;
    this.waitingForSession = false;
    this.controller?.abort();
    this.controller = undefined;
    this.activeOrders.clear();
    this.burst = 0;
  }

  private accelerate(rounds: number) {
    if (!this.demanded || !this.activeOrders.size) return;
    this.burst = Math.max(this.burst, rounds);
    if (!this.controller) {
      this.controller = new AbortController();
      const { signal } = this.controller;
      this.stopClock = marketClock.subscribe(() => {
        if (this.waitingForSession) this.schedule(signal, 0);
      });
      this.schedule(signal, FILL_BURST_MS);
    } else if (this.timer && this.dueAt > Date.now() + FILL_BURST_MS) {
      this.schedule(this.controller.signal, FILL_BURST_MS);
    }
  }

  private schedule(signal: AbortSignal, delay: number) {
    clearTimeout(this.timer);
    this.dueAt = Date.now() + delay;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick(signal);
    }, delay);
    this.timer.unref?.();
  }

  private async tick(signal: AbortSignal) {
    this.waitingForSession = false;
    const revision = marketClock.getRevision();
    let trading = false;
    try {
      trading = await this.canPoll(signal);
      if (!trading || signal.aborted) return;
      if (this.burst > 0) this.burst--;
      // A receipt arriving during this read belongs to the next 401 snapshot.
      const tracked = new Map(this.activeOrders);
      const snapshot = await this.read(signal);
      if (!signal.aborted) this.compare(tracked, snapshot.orders);
    } catch {
      // A failed read cannot advance a fill or count as a missing order.
    } finally {
      if (!signal.aborted) {
        if (!this.activeOrders.size) this.stop();
        else {
          this.waitingForSession = !trading;
          const delay = trading ? (this.burst ? FILL_BURST_MS : FILL_POLL_MS) : nextMinuteDelay();
          this.schedule(signal, !trading && revision !== marketClock.getRevision() ? 0 : delay);
        }
      }
    }
  }

  private compare(tracked: Map<string, TrackedOrder>, rows: BrokerOrder[]) {
    const matches = new Map<string, BrokerOrder | null>();
    for (const row of rows) {
      const key = orderKey(row, row.entrustNo);
      const order = tracked.get(key);
      const date = row.entrustDate?.replaceAll("-", "");
      if (!order || (order.date && date && order.date !== date)) continue;
      matches.set(key, matches.has(key) ? null : row);
    }

    const fills: TradeFill[] = [];
    for (const [key, order] of tracked) {
      if (this.activeOrders.get(key) !== order) continue;
      const row = matches.get(key);
      if (!row || !row.side) {
        if (++order.missing >= MAX_MISSING_ROUNDS) this.activeOrders.delete(key);
        continue;
      }
      order.missing = 0;
      order.date = row.entrustDate?.replaceAll("-", "") ?? order.date;
      const quantity = Number(row.filledQuantity);
      if (quantity > order.filled && Number.isSafeInteger(quantity)) {
        order.filled = quantity;
        fills.push({
          side: row.side,
          stockCode: row.stockCode,
          entrustNo: row.entrustNo,
          date: order.date,
          quantity,
        });
      }
      if (
        (row.executionStatus && row.executionStatus !== "open") ||
        quantity >= Number(row.quantity)
      )
        this.activeOrders.delete(key);
    }
    if (fills.length) this.onFill(fills);
  }
}
