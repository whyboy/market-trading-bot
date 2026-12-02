import { setImmediate } from "node:timers/promises";
import { setMaxListeners } from "node:events";
import { marketDate } from "@shared/domain/tradingTime";
import {
  brokerCancelOrderSchema,
  brokerCancelOrdersSchema,
  type BrokerCancelOrders,
  type BrokerCancelOrderResult,
  brokerCancelTargetSchema,
  type BrokerCancelOrder,
  type BrokerCancelTarget,
} from "@shared/contracts/broker-trading";
import {
  BrokerFailure,
  BrokerRejection,
  BrokerSessionExpired,
  type BrokerTransport,
} from "./tcp/connection";
import { tradeSide } from "./fields";
import type { Row } from "./protocol";

// xn.f.c0 and RevocablePresenterImpl route ordinary Beijing limit orders separately.
const statuses = new Set(["0", "2", "7", "B", "W"]);
const properties = new Set(["0", "d", "Q", "R", "S", "T", "U", "V"]);
export function cancelTarget(row: Record<string, unknown>): BrokerCancelTarget | null {
  if (["2", "M", "C"].includes(String(row.entrust_type))) return null;
  const state = String(row.entrust_status);
  const property = String(row.entrust_prop);
  const eligible =
    row.exchange_type === "9"
      ? property === "0" && ["0", "2", "7"].includes(state)
      : statuses.has(state) && properties.has(property);
  if (!eligible) return null;
  const parsed = brokerCancelTargetSchema.safeParse({
    entrustNo: row.entrust_no,
    exchangeCode: row.exchange_type,
    stockAccount: row.stock_account,
    stockCode: row.stock_code,
    stockName: row.stock_name,
    side: tradeSide(row.entrust_bs),
    price: row.entrust_price,
    quantity: row.entrust_amount,
    filledQuantity: row.business_amount,
    entrustDate: row.entrust_date,
  });
  if (
    !parsed.success ||
    !remaining(parsed.data.quantity, parsed.data.filledQuantity, row.withdraw_amount)
  )
    return null;
  return parsed.data;
}
function remaining(quantity: string, filled: string, cancelled: unknown) {
  const values = [quantity, filled, cancelled === undefined || cancelled === "" ? "0" : cancelled];
  if (!values.every((value) => typeof value === "string" && /^\d{1,12}(?:\.0+)?$/.test(value)))
    return false;
  const [total, done, withdrawn] = values.map((value) => BigInt(String(value).split(".")[0]!));
  return total! > done! + withdrawn!;
}

// Index by the fields actually sent to the broker. 334 has no shareholder field.
function wireKey(market: unknown, account: unknown, number: unknown) {
  return JSON.stringify([market, market === "9" ? null : account, number]);
}
function prepareCancellation(target: BrokerCancelTarget) {
  const fields: Record<string, string> = {
    exchange_type: target.exchangeCode,
    entrust_no: target.entrustNo,
  };
  if (target.exchangeCode !== "9") fields.stock_account = target.stockAccount;
  return {
    target,
    fields,
    operation:
      target.exchangeCode === "9" ? ("cancelBeijingOrder" as const) : ("cancelOrder" as const),
  };
}
type Cancellation = ReturnType<typeof prepareCancellation>;
function indexOrders(rows: Row[]) {
  const orders = new Map<string, Cancellation | null>();
  for (const row of rows) {
    const key = wireKey(row.exchange_type, row.stock_account, row.entrust_no);
    const target = orders.has(key) ? null : cancelTarget(row);
    orders.set(key, target ? prepareCancellation(target) : null);
  }
  return orders;
}
function checkedCancellation(target: BrokerCancelTarget, orders: ReturnType<typeof indexOrders>) {
  const order = orders.get(wireKey(target.exchangeCode, target.stockAccount, target.entrustNo));
  const fresh = order?.target;
  if (
    !order ||
    !fresh ||
    fresh.stockAccount !== target.stockAccount ||
    fresh.stockCode !== target.stockCode ||
    fresh.entrustDate !== target.entrustDate ||
    fresh.side !== target.side ||
    fresh.price !== target.price ||
    fresh.quantity !== target.quantity
  )
    throw new BrokerFailure("委托状态或信息已变化，请刷新当日委托；未发送撤单。");
  return order;
}

/** Owned by one authenticated client. Only complete 401 snapshots can prepare manual cancellations. */
export class PreparedCancellations {
  private orders: ReturnType<typeof indexOrders> = new Map();
  private reading?: Set<string>;
  private pending = new Set<string>();

  async refresh<T extends { rows: Row[] }>(read: () => Promise<T>) {
    const excluded = (this.reading = new Set(this.pending));
    try {
      const result = await read();
      if (this.reading === excluded) {
        const orders = indexOrders(result.rows);
        for (const key of excluded) orders.delete(key);
        this.orders = orders;
      }
      return result;
    } catch (error) {
      if (this.reading === excluded) this.orders.clear();
      throw error;
    } finally {
      if (this.reading === excluded) this.reading = undefined;
    }
  }
  resolve(target: BrokerCancelTarget) {
    if (target.entrustDate !== marketDate().replaceAll("-", ""))
      throw new BrokerFailure("委托日期已变化，请刷新当日委托；未发送撤单。");
    return checkedCancellation(target, this.orders);
  }
  beginSend(target: BrokerCancelTarget, beforeWrite?: () => void) {
    const key = wireKey(target.exchangeCode, target.stockAccount, target.entrustNo);
    if (this.pending.has(key)) throw new BrokerRejection("该笔撤单正在提交。");
    beforeWrite?.();
    this.pending.add(key);
    this.orders.delete(key);
    this.reading?.add(key);
    return () => this.pending.delete(key);
  }
}

export async function cancelOrder(
  connection: BrokerTransport,
  auth: Record<string, string>,
  input: BrokerCancelOrder,
  readOrders: (() => Promise<{ rows: Row[] }>) | undefined,
  signal: AbortSignal,
  beforeWrite?: () => void,
  prepared = new PreparedCancellations(),
) {
  if (!brokerCancelOrderSchema.safeParse(input).success)
    throw new BrokerFailure("请先确认有效撤单信息。");
  if (!readOrders && input.target.side !== "sell")
    throw new BrokerFailure("策略仅能撤销卖出委托。");
  const order = input.usePreparedTargets
    ? prepared.resolve(input.target)
    : readOrders
      ? checkedCancellation(input.target, indexOrders((await readOrders()).rows))
      : prepareCancellation(input.target);
  signal.throwIfAborted();
  const finish = prepared.beginSend(order.target, beforeWrite);
  try {
    await sendCancellation(connection, auth, order, signal);
  } catch (error) {
    if (error instanceof BrokerRejection) throw error;
    throw new BrokerFailure(
      "撤单结果未确认，请查询当日委托，勿重复提交。",
      true,
      error instanceof BrokerFailure && error.connectionLost,
    );
  } finally {
    finish();
  }
}

// q1.j (103/304) and n1.h (103/334) both acknowledge acceptance without a new order number.
async function sendCancellation(
  connection: BrokerTransport,
  auth: Record<string, string>,
  order: Cancellation,
  signal: AbortSignal,
) {
  return connection.request(order.operation, { ...auth, ...order.fields }, signal);
}

/** 每批32笔只让出事件循环，不等逐笔回执；所有回执独立关联，禁止自动重发。 */
export async function cancelOrders(
  connection: BrokerTransport,
  auth: Record<string, string>,
  input: BrokerCancelOrders,
  readOrders: () => Promise<{ rows: Row[] }>,
  signal: AbortSignal,
  onDispatched: () => void,
  beforeWrite?: () => void,
  prepared = new PreparedCancellations(),
) {
  if (!brokerCancelOrdersSchema.safeParse(input).success)
    throw new BrokerFailure("请先确认有效批量撤单信息。");
  const source = input.usePreparedTargets ? prepared : indexOrders((await readOrders()).rows);
  const requestSignal = AbortSignal.any([signal]);
  setMaxListeners(0, requestSignal);
  const pending: Promise<BrokerCancelOrderResult>[] = [];
  let sent = 0;
  for (let index = 0; index < input.targets.length; index++) {
    const target = input.targets[index]!;
    const result = (
      outcome: BrokerCancelOrderResult["outcome"],
      message: string,
    ): BrokerCancelOrderResult => ({
      sessionId: input.sessionId,
      clientRequestId: input.clientRequestId,
      receivedAt: Date.now(),
      target,
      outcome,
      message,
    });
    try {
      signal.throwIfAborted();
      const order =
        source instanceof PreparedCancellations
          ? source.resolve(target)
          : checkedCancellation(target, source);
      const finish = prepared.beginSend(order.target, beforeWrite);
      const response = sendCancellation(connection, auth, order, requestSignal).finally(finish);
      sent++;
      pending.push(
        response.then(
          () => result("accepted", "撤单请求已提交，请核对最终状态。"),
          (error) => {
            if (error instanceof BrokerSessionExpired) connection.close();
            return result(
              error instanceof BrokerRejection && !error.outcomeUnknown ? "rejected" : "unknown",
              error instanceof BrokerRejection
                ? error.message
                : "撤单结果未确认，请核对当日委托，勿重复提交。",
            );
          },
        ),
      );
    } catch (error) {
      pending.push(
        Promise.resolve(
          result("rejected", error instanceof BrokerFailure ? error.message : "本笔撤单尚未发送。"),
        ),
      );
    }
    if ((index + 1) % 32 === 0 && index + 1 < input.targets.length) await setImmediate();
  }
  if (sent) onDispatched();
  return Promise.all(pending);
}
