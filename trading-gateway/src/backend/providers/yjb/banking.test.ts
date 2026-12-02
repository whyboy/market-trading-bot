import { expect, it, vi } from "vitest";
import type { BrokerBankTransfer } from "@shared/contracts/broker-query";
import { YongjinbaoBanking } from "./banking";
import { YongjinbaoQueryService } from "./query-service";
import {
  BrokerFailure,
  BrokerRejection,
  BrokerSessionExpired,
  OPERATIONS,
  type BrokerTransport,
} from "./tcp/connection";
import type { Row, Table } from "./protocol";

const sessionId = "11111111-1111-4111-8111-111111111111";
const signal = new AbortController().signal;

it("转账前置检查后取消页面，不发送500且不把未发送报为未知", async () => {
  const f = await fixture();
  f.request.mockClear();
  await expect(
    f.banking.transfer(
      {
        sessionId,
        clientRequestId: sessionId,
        cardId: f.cardId,
        direction: "bankToBroker",
        amount: "1.00",
        password: "SYNTHETIC",
        confirmed: true,
      },
      signal,
      () => {
        throw new BrokerFailure("尚未发送");
      },
    ),
  ).rejects.toMatchObject({ outcomeUnknown: false });
  expect(f.request.mock.calls.some(([action]) => action === "bankTransfer")).toBe(false);
  expect(f.request.mock.calls.some(([action]) => action === "bankReceipt")).toBe(false);
});
const table = (row: Row): Table[] => [
  { name: "", columns: Object.keys(row).map((name) => ({ name, kind: "S" })), rows: [row] },
];
async function fixture(
  options: { receipts?: Row[]; restriction?: boolean; mode?: string; transferMode?: string } = {},
) {
  const receipts = [
    ...(options.receipts ?? [{ entrust_status: "2", occur_balance: "1234567890123456.78" }]),
  ];
  const request = vi.fn<BrokerTransport["request"]>(async (action, fields) => {
    if (action === "bankCards")
      return table({
        bank_no: "B01",
        fund_account: "SYNTHETIC_FUND",
        money_type: "0",
        asset_prop: "0",
        bank_name: "合成银行",
        bank_account: "6222000012345678",
      });
    if (action === "bankAccounts") return table({ fund_account: "SYNTHETIC_FUND", main_flag: "1" });
    if (action === "queryService")
      return table({
        result: JSON.stringify({
          code: 0,
          result:
            fields._serviceName === "bank.queryBankInfo"
              ? {
                  B01: {
                    bankName: "合成银行",
                    queryMode: options.mode ?? "2",
                    transferCheckType: options.transferMode ?? "1",
                    amOpen: "73000",
                    pmClose: "160000",
                  },
                }
              : { restriction_array: options.restriction ? [{ restriction_key: "B" }] : [] },
        }),
      });
    if (action === "bankFunds")
      return table({ money_type: "0", fetch_balance: "123.45", enable_balance: "456.78" });
    if (action === "bankBalance") return table({ serial_no: "456" });
    if (action === "bankTransfer") return table({ entrust_no: "789" });
    if (action === "bankReceipt") return table(receipts.shift() ?? { entrust_status: "1" });
    throw new Error("Unexpected test operation");
  });
  const transport: BrokerTransport = {
    request,
    open: true,
    localAddress: "127.0.0.1",
    close: vi.fn(),
  };
  const auth = () => ({
    fund_account: "SYNTHETIC_FUND",
    client_id: "CLIENT",
    user_token: "TOKEN",
    mobile_uuid: sessionId,
  });
  const pause = vi.fn(async () => undefined);
  const banking = new YongjinbaoBanking(
    transport,
    auth,
    new YongjinbaoQueryService(transport, auth),
    pause,
  );
  const cardId = (await banking.list(signal)).cards[0]!.id;
  const input: BrokerBankTransfer = {
    sessionId,
    clientRequestId: sessionId,
    cardId,
    amount: "10.01",
    direction: "bankToBroker",
    password: "SYNTHETIC_PASSWORD",
    confirmed: true,
  };
  return { banking, request, input, cardId, pause };
}
it("银行余额使用61502流水号再查501，证券可取资金按所选资金户读取32519", async () => {
  const f = await fixture();
  expect(
    await f.banking.balance(
      { sessionId, queryId: sessionId, cardId: f.cardId, password: "BANK_PASSWORD" },
      signal,
    ),
  ).toMatchObject({ balance: "1234567890123456.78", cardId: f.cardId, currency: "0" });
  expect(f.request).toHaveBeenCalledWith(
    "bankBalance",
    expect.objectContaining({ bank_no: "B01", bank_password: "BANK_PASSWORD", money_type: "0" }),
    signal,
  );
  expect(f.request).toHaveBeenCalledWith(
    "bankReceipt",
    expect.objectContaining({ entrust_no: "456", bank_no: "B01" }),
    signal,
  );
  expect(
    await f.banking.funds({ sessionId, queryId: sessionId, cardId: f.cardId }, signal),
  ).toMatchObject({ withdrawableCash: "123.45", availableCash: "456.78" });
  expect(OPERATIONS.bankBalance).toEqual([103, 61502]);
  expect(OPERATIONS.bankReceipt).toEqual([103, 501]);
  expect(OPERATIONS.bankTransfer).toEqual([103, 500]);
});
it("未确认、未知银行卡和缺少所需密码都不能发送转账", async () => {
  const f = await fixture();
  await expect(
    f.banking.transfer({ ...f.input, confirmed: false } as unknown as BrokerBankTransfer, signal),
  ).rejects.toThrow("确认");
  await expect(f.banking.transfer({ ...f.input, cardId: "another-card" }, signal)).rejects.toThrow(
    "不属于",
  );
  await expect(f.banking.transfer({ ...f.input, password: "" }, signal)).rejects.toThrow("密码");
  expect(f.request.mock.calls.some(([action]) => action === "bankTransfer")).toBe(false);
  const restricted = await fixture({ restriction: true });
  await expect(restricted.banking.transfer(restricted.input, signal)).rejects.toThrow("转账限制");
  expect(restricted.request.mock.calls.some(([action]) => action === "bankTransfer")).toBe(false);
});
it("转账发送后回执认证过期要传播失效，转账结果仍是未知", async () => {
  const f = await fixture();
  const original = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (...args) => {
    if (args[0] === "bankReceipt") throw new BrokerSessionExpired("330030");
    return original(...args);
  });
  await expect(f.banking.transfer(f.input, signal)).rejects.toMatchObject({
    constructor: BrokerSessionExpired,
    outcomeUnknown: true,
  });
  expect(f.request.mock.calls.filter(([action]) => action === "bankTransfer")).toHaveLength(1);
});
it("转入和转出使用不同方向；免密转入不误用用户其他密码", async () => {
  const incoming = await fixture({ transferMode: "0" });
  expect((await incoming.banking.transfer(incoming.input, signal)).outcome).toBe("accepted");
  expect(incoming.request).toHaveBeenCalledWith(
    "bankTransfer",
    expect.objectContaining({
      transfer_direction: "1",
      occur_balance: "10.01",
      bank_password: "",
      fund_password: "",
    }),
    signal,
  );
  const outgoing = await fixture();
  expect(
    (await outgoing.banking.transfer({ ...outgoing.input, direction: "brokerToBank" }, signal))
      .outcome,
  ).toBe("accepted");
  expect(outgoing.request).toHaveBeenCalledWith(
    "bankTransfer",
    expect.objectContaining({
      transfer_direction: "2",
      bank_password: "SYNTHETIC_PASSWORD",
      fund_password: "SYNTHETIC_PASSWORD",
    }),
    signal,
  );
});
it("提交只发一次，仅轮询回执；处理中直到第二次仍未确认则保留流水号并返回未知", async () => {
  const f = await fixture({ receipts: [{ entrust_status: "1" }, { entrust_status: "1" }] });
  expect(await f.banking.transfer(f.input, signal)).toMatchObject({
    outcome: "unknown",
    serialNo: "789",
  });
  expect(f.pause).toHaveBeenCalledExactlyOnceWith(5000, signal);
  expect(f.request.mock.calls.filter(([action]) => action === "bankTransfer")).toHaveLength(1);
  expect(f.request.mock.calls.filter(([action]) => action === "bankReceipt")).toHaveLength(2);
});
it("明确失败和回执不匹配分别返回失败与未知，不能把查询失败当作转账失败", async () => {
  const failed = await fixture({
    receipts: [{ entrust_status: "3", bank_error_info: "PRIVATE_SERVER_TEXT" }],
  });
  const response = await failed.banking.transfer(failed.input, signal);
  expect(response).toMatchObject({ outcome: "rejected", serialNo: "789" });
  expect(JSON.stringify(response)).not.toContain("PRIVATE_SERVER_TEXT");
  const wrong = await fixture({ receipts: [{ entrust_status: "2", entrust_no: "OTHER" }] });
  expect((await wrong.banking.transfer(wrong.input, signal)).outcome).toBe("unknown");
});
it("提交后的报文丢失不重试；提交前明确拒绝可报告拒绝", async () => {
  const f = await fixture();
  const implementation = f.request.getMockImplementation()!;
  f.request.mockImplementation(async (...args) => {
    if (args[0] === "bankTransfer") throw new Error("disconnected");
    return implementation(...args);
  });
  expect(await f.banking.transfer(f.input, signal)).toMatchObject({
    outcome: "unknown",
    serialNo: null,
  });
  expect(f.request.mock.calls.filter(([action]) => action === "bankTransfer")).toHaveLength(1);
  f.request.mockImplementation(async (...args) => {
    if (args[0] === "bankTransfer") throw new BrokerRejection("错误码 1");
    return implementation(...args);
  });
  await expect(f.banking.transfer(f.input, signal)).rejects.toThrow("错误码 1");
});
