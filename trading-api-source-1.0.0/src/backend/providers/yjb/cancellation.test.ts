import { expect, it, vi } from "vitest";
import type { BrokerCancelOrder } from "@shared/contracts/broker-trading";
import { BrokerFailure, BrokerRejection, OPERATIONS, type BrokerTransport } from "./tcp/connection";
import { cancelOrder, cancelOrders, cancelTarget, PreparedCancellations } from "./cancellation";
import { marketDate } from "@shared/domain/tradingTime";
import type { Row } from "./protocol";

const row: Row = {
  entrust_no: "123",
  exchange_type: "2",
  stock_account: "SYNTHETIC",
  stock_code: "300370",
  stock_name: "合成股票",
  entrust_bs: "1",
  entrust_price: "1.9400",
  entrust_amount: "100",
  business_amount: "0",
  withdraw_amount: "0",
  entrust_date: "20261028",
  entrust_status: "0",
  entrust_prop: "0",
};
const input: BrokerCancelOrder = {
  sessionId: "11111111-1111-4111-8111-111111111111",
  clientRequestId: "22222222-2222-4222-8222-222222222222",
  confirmed: true,
  target: cancelTarget(row)!,
};
const signal = new AbortController().signal;

it("准备结果拒绝过期、歧义、身份变化与迟到快照；跨窗口不能重撤在途委托", async () => {
  const book = new PreparedCancellations();
  const current = { ...row, entrust_date: marketDate().replaceAll("-", "") };
  const target = cancelTarget(current)!;
  const fresh = () => book.refresh(async () => ({ rows: [current] }));
  await fresh();
  expect(() => book.resolve({ ...target, price: "3" })).toThrow("已变化");
  expect(() => book.resolve({ ...target, entrustDate: "20000101" })).toThrow("日期");
  let answer!: (result: { rows: Row[] }) => void;
  const delayed = () =>
    new Promise<{ rows: Row[] }>((done) => {
      answer = done;
    });
  const older = book.refresh(delayed);
  await book.refresh(async () => ({ rows: [{ ...current, entrust_status: "8" }] }));
  answer({ rows: [current] });
  await older;
  expect(() => book.resolve(target)).toThrow();
  await fresh();
  const refresh = book.refresh(delayed);
  const finish = book.beginSend(target);
  expect(() => book.beginSend(target)).toThrow("正在提交");
  answer({ rows: [current] });
  await refresh;
  expect(() => book.resolve(target)).toThrow();
  await fresh();
  finish();
  expect(() => book.resolve(target)).toThrow();
  await fresh();
  expect(book.resolve(target).target).toEqual(target);
  const beijing = { ...current, exchange_type: "9", stock_code: "920001" };
  await book.refresh(async () => ({ rows: [beijing, { ...beijing, stock_account: "OTHER" }] }));
  expect(() => book.resolve(cancelTarget(beijing)!)).toThrow();
  await fresh();
  await expect(
    book.refresh(async () => {
      throw new Error("断线");
    }),
  ).rejects.toThrow("断线");
  expect(() => book.resolve(target)).toThrow();
});

it("页面关闭停止尚未发出的批次，已发送304继续收回执且不重复发送", async () => {
  const source = Array.from({ length: 65 }, (_, index) => ({
    ...row,
    entrust_no: String(index + 1),
  }));
  const caller = new AbortController(),
    dispatched = vi.fn();
  const acknowledge: (() => void)[] = [];
  const request = vi.fn<BrokerTransport["request"]>((_action, _fields, transport) => {
    expect(transport.aborted).toBe(false);
    return new Promise((resolve) => acknowledge.push(() => resolve([])));
  });
  const pending = cancelOrders(
    { request } as unknown as BrokerTransport,
    {},
    {
      sessionId: input.sessionId,
      clientRequestId: input.clientRequestId,
      confirmed: true,
      targets: source.map((item) => cancelTarget(item)!),
    },
    async () => ({ rows: source }),
    signal,
    dispatched,
    () => {
      caller.signal.throwIfAborted();
    },
  );
  // The first 32 dispatch synchronously, then yield to the page-close event.
  await Promise.resolve();
  expect(request).toHaveBeenCalledTimes(32);
  caller.abort();
  acknowledge.forEach((resolve) => resolve());
  const results = await pending;
  expect(results.slice(0, 32).every((item) => item.outcome === "accepted")).toBe(true);
  expect(results.slice(32).every((item) => item.outcome === "rejected")).toBe(true);
  expect(request).toHaveBeenCalledTimes(32);
  expect(dispatched).toHaveBeenCalledOnce();
});

it("单笔撤单在重查后再次核对页面取消，未发送304不报未知", async () => {
  const request = vi.fn();
  await expect(
    cancelOrder(
      { request } as unknown as BrokerTransport,
      {},
      input,
      async () => ({ rows: [row] }),
      signal,
      () => {
        throw new BrokerFailure("尚未发送");
      },
    ),
  ).rejects.toMatchObject({ outcomeUnknown: false });
  expect(request).not.toHaveBeenCalled();
});
it.each([
  ["2", "300370", "cancelOrder"],
  ["9", "920001", "cancelBeijingOrder"],
] as const)(
  "已核对的策略卖单走市场%s撤单，无额外401",
  async (exchangeCode, stockCode, operation) => {
    const request = vi.fn(async () => []);
    const beforeWrite = vi.fn();
    const target = { ...input.target, exchangeCode, stockCode, side: "sell" as const };
    const result = cancelOrder(
      { request } as unknown as BrokerTransport,
      {},
      { ...input, target },
      undefined,
      signal,
      beforeWrite,
    );
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      operation,
      exchangeCode === "9"
        ? { exchange_type: "9", entrust_no: target.entrustNo }
        : { exchange_type: "2", entrust_no: target.entrustNo, stock_account: target.stockAccount },
      signal,
    );
    await result;
    expect(beforeWrite).toHaveBeenCalledOnce();
  },
);
function fixture(items = [row]) {
  const request = vi.fn(async () => []);
  const connection = { request } as unknown as BrokerTransport;
  const read = vi.fn(async () => ({ rows: items }));
  return {
    request,
    read,
    run: (value = input, abort = signal) =>
      cancelOrder(connection, { fund_account: "SYNTHETIC" }, value, read, abort),
  };
}
it("按官方普通状态筛选，已成/待撤/特殊业务/北交及缺日期的行不提供撤单入口", () => {
  expect(cancelTarget(row)?.side).toBe("buy");
  expect(cancelTarget({ ...row, entrust_bs: "2" })?.side).toBe("sell");
  for (const status of ["0", "2", "7", "B", "W"])
    expect(cancelTarget({ ...row, entrust_status: status })).not.toBeNull();
  for (const patch of [
    { entrust_status: "8" },
    { entrust_status: "3" },
    { entrust_prop: "PFP" },
    { exchange_type: "9" },
    { entrust_date: "" },
    { business_amount: "100" },
    { business_amount: "90", withdraw_amount: "10" },
    { business_amount: "bad" },
    { entrust_bs: "9" },
    { entrust_bs: undefined },
  ])
    expect(cancelTarget({ ...row, ...patch })).toBeNull();
});
it("提交前重新读取并精确核对委托归属，304成功无需伪造新的委托号", async () => {
  const f = fixture([{ ...row, business_amount: "20", entrust_status: "7" }]);
  await f.run();
  expect(f.read).toHaveBeenCalledOnce();
  expect(f.request).toHaveBeenCalledExactlyOnceWith(
    "cancelOrder",
    {
      fund_account: "SYNTHETIC",
      exchange_type: "2",
      stock_account: "SYNTHETIC",
      entrust_no: "123",
    },
    signal,
  );
});
it("缺确认、范围变化、重复委托及已成交均不会发304", async () => {
  const invalid = fixture();
  await expect(invalid.run({ ...input, confirmed: false } as never)).rejects.toThrow("确认");
  expect(invalid.read).not.toHaveBeenCalled();
  for (const items of [
    [],
    [row, row],
    [{ ...row, stock_account: "OTHER" }],
    [{ ...row, entrust_date: "20261029" }],
    [{ ...row, entrust_status: "8" }],
    [{ ...row, entrust_price: "2" }],
    [{ ...row, entrust_bs: "2" }],
    [{ ...row, entrust_bs: "9" }],
  ]) {
    const f = fixture(items);
    await expect(f.run()).rejects.toThrow("未发送撤单");
    expect(f.request).not.toHaveBeenCalled();
  }
});
it("网络或矛盾回执按未知处理且不重发，已确认拒绝保留失败语义", async () => {
  const f = fixture();
  f.request.mockRejectedValueOnce(new Error("disconnected"));
  await expect(f.run()).rejects.toMatchObject({ outcomeUnknown: true });
  expect(f.request).toHaveBeenCalledOnce();
  const g = fixture();
  const error = new BrokerRejection("拒绝");
  g.request.mockRejectedValueOnce(error);
  await expect(g.run()).rejects.toBe(error);
  const controller = new AbortController();
  controller.abort();
  await expect(fixture().run(input, controller.signal)).rejects.not.toBeInstanceOf(BrokerFailure);
});

it.each([true, false])("批量免确认=%s，65笔分批发完后统一通知，不等待回执", async (fast) => {
  const source = Array.from({ length: 65 }, (_, index) => ({
    ...row,
    entrust_date: marketDate().replaceAll("-", ""),
    entrust_no: String(index + 1),
  }));
  const targets = source.map((item) => cancelTarget(item)!);
  const read = vi.fn(async () => ({ rows: source }));
  const book = new PreparedCancellations();
  if (fast) await book.refresh(read);
  read.mockClear();
  const resolve: (() => void)[] = [];
  const request = vi.fn(() => new Promise<[]>((done) => resolve.push(() => done([]))));
  const dispatched = vi.fn(),
    completed = vi.fn();
  const pending = cancelOrders(
    { request } as unknown as BrokerTransport,
    {},
    {
      sessionId: input.sessionId,
      clientRequestId: input.clientRequestId,
      confirmed: true,
      ...(fast && { usePreparedTargets: true }),
      targets,
    },
    read,
    signal,
    dispatched,
    undefined,
    book,
  ).then((results) => {
    completed();
    return results;
  });
  if (fast) expect(request).toHaveBeenCalledTimes(32);
  await vi.waitFor(() => expect(dispatched).toHaveBeenCalledOnce());
  expect(read).toHaveBeenCalledTimes(fast ? 0 : 1);
  expect(request).toHaveBeenCalledTimes(65);
  expect(completed).not.toHaveBeenCalled();
  resolve.reverse().forEach((done) => done());
  const results = await pending;
  expect(results.map((result) => result.target.entrustNo)).toEqual(
    targets.map((target) => target.entrustNo),
  );
  expect(results.every((result) => result.outcome === "accepted")).toBe(true);
  expect(dispatched).toHaveBeenCalledOnce();
});
it("批量失效委托不发304，保留逐笔拒绝及未知结果且不重发", async () => {
  const source = [
    { ...row, entrust_no: "1" },
    { ...row, entrust_no: "2" },
    { ...row, entrust_no: "3" },
  ];
  const targets = source.map((item) => cancelTarget(item)!);
  const request = vi
    .fn()
    .mockRejectedValueOnce(new BrokerRejection("柜台拒绝"))
    .mockRejectedValueOnce(new BrokerFailure("断线", true));
  const dispatched = vi.fn();
  const countWrite = vi.fn();
  const results = await cancelOrders(
    { request } as unknown as BrokerTransport,
    {},
    {
      sessionId: input.sessionId,
      clientRequestId: input.clientRequestId,
      confirmed: true,
      targets,
    },
    async () => ({ rows: source.slice(0, 2) }),
    signal,
    dispatched,
    countWrite,
  );
  expect(request).toHaveBeenCalledTimes(2);
  expect(countWrite).toHaveBeenCalledTimes(2);
  expect(results.map((result) => result.outcome)).toEqual(["rejected", "unknown", "rejected"]);
  expect(dispatched).toHaveBeenCalledOnce();
});

it("北交所 92 普通限价单逐笔或批量均走 103/334，特殊业务和待撤不会发单", async () => {
  const bj = { ...row, exchange_type: "9", stock_code: "920001" };
  const target = cancelTarget(bj)!;
  const f = fixture([bj]);
  expect(OPERATIONS.cancelBeijingOrder).toEqual([103, 334]);
  await f.run({ ...input, target });
  expect(f.request).toHaveBeenCalledExactlyOnceWith(
    "cancelBeijingOrder",
    { fund_account: "SYNTHETIC", exchange_type: "9", entrust_no: "123" },
    signal,
  );
  for (const patch of [
    { stock_code: "830001" },
    { entrust_prop: "DLS" },
    { entrust_prop: "PFP" },
    { entrust_status: "3" },
    { entrust_status: "4" },
    { entrust_status: "B" },
  ])
    expect(cancelTarget({ ...bj, ...patch })).toBeNull();
  const request = vi.fn(async () => []);
  const [result] = await cancelOrders(
    { request } as unknown as BrokerTransport,
    {},
    {
      sessionId: input.sessionId,
      clientRequestId: input.clientRequestId,
      confirmed: true,
      targets: [target],
    },
    async () => ({ rows: [bj] }),
    signal,
    vi.fn(),
  );
  expect(result?.outcome).toBe("accepted");
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "cancelBeijingOrder",
    { exchange_type: "9", entrust_no: "123" },
    expect.any(AbortSignal),
  );
});
