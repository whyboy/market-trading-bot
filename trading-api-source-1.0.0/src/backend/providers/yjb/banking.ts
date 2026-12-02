import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  brokerBankTransferSchema,
  type BrokerBankFunds,
  type BrokerBankFundsRequest,
  type BrokerBankTransferResult,
  type BrokerBankCards,
  type BrokerBankBalanceRequest,
  type BrokerBankBalance,
  type BrokerBankTransfer,
} from "@shared/contracts/broker-query";
import {
  BrokerFailure,
  BrokerRejection,
  BrokerSessionExpired,
  type BrokerTransport,
} from "./tcp/connection";
import { rows, stringField } from "./fields";
import { array, cell, object } from "./query-fields";
import { YongjinbaoQueryService } from "./query-service";
import type { Table } from "./protocol";

type CardView = BrokerBankCards["cards"][number];
type Card = {
  id: string;
  bank_no: string;
  fund_account: string;
  money_type: "0" | "1" | "2";
  view: CardView;
};
export type BankTransferCompletion = Pick<
  BrokerBankTransferResult,
  "outcome" | "serialNo" | "message"
>;
export class YongjinbaoBanking {
  private cards = new Map<string, Card>();
  private ids = new Map<string, string>();
  private bankNames: Record<string, string> = {};
  constructor(
    private readonly transport: BrokerTransport,
    private readonly auth: () => Record<string, string>,
    private readonly services: YongjinbaoQueryService,
    private readonly pause = (milliseconds: number, signal: AbortSignal) =>
      delay(milliseconds, undefined, { signal }),
  ) {}
  async list(signal: AbortSignal): Promise<Pick<BrokerBankCards, "cards">> {
    const tables = await this.transport.request(
      "bankCards",
      { ...this.auth(), password_type: "2" },
      signal,
    );
    if (!tables.some((table) => table.columns.some((field) => field.name === "bank_no")))
      throw new BrokerFailure("银行卡响应缺少预期数据表。");
    const accounts = rows(
      await this.transport.request("bankAccounts", { ...this.auth(), fund_account: "" }, signal),
    );
    const configuration = object(await this.services.request("bankInfo", {}, signal));
    const bankNames: Record<string, string> = {};
    for (const [number, value] of Object.entries(configuration)) {
      const name = cell(object(value).bankName);
      if (name) bankNames[number] = name;
    }
    const cards: BrokerBankCards["cards"] = [];
    const membership = new Map<string, Card>();
    for (const row of rows(tables).filter((row) => "bank_no" in row)) {
      if (row.asset_prop !== "0") continue;
      const bank_no = stringField(row, "bank_no"),
        fund_account = stringField(row, "fund_account"),
        money_type = stringField(row, "money_type");
      if (!["0", "1", "2"].includes(money_type)) throw new BrokerFailure("银行卡币种不支持。");
      const bankAccount = stringField(row, "bank_account");
      const key = JSON.stringify([bank_no, fund_account, money_type, bankAccount]);
      const id = this.ids.get(key) ?? randomUUID();
      this.ids.set(key, id);
      if (membership.has(id)) throw new BrokerFailure("银行卡列表存在重复账户。");
      const info = configuration[bank_no] === undefined ? {} : object(configuration[bank_no]);
      const mode = cell(info.queryMode),
        transfer = cell(info.transferCheckType);
      const hour = (value: unknown) => {
        const raw = cell(value);
        return raw && /^\d{1,6}$/.test(raw)
          ? `${raw.padStart(6, "0").slice(0, 2)}:${raw.padStart(6, "0").slice(2, 4)}`
          : null;
      };
      const open = hour(info.amOpen),
        close = hour(info.pmClose);
      const view: CardView = {
        id,
        bankName: cell(info.bankName) ?? stringField(row, "bank_name"),
        accountMasked: bankAccount ? `****${bankAccount.slice(-4)}` : "未返回卡号",
        currency: money_type as "0" | "1" | "2",
        primary: accounts.some(
          (account) => account.fund_account === fund_account && account.main_flag === "1",
        ),
        queryPassword:
          mode === "1" ? "none" : ["2", "3", "4"].includes(mode ?? "") ? "bank" : "unsupported",
        depositPassword:
          transfer === "0"
            ? "none"
            : ["1", "2", "3"].includes(transfer ?? "")
              ? "bank"
              : "unsupported",
        withdrawPassword: "fund",
        queryPasswordLabel:
          (
            { "2": "银行卡取款密码", "3": "银行卡查询密码", "4": "银行卡电话银行密码" } as Record<
              string,
              string
            >
          )[mode ?? ""] ?? "银行卡密码",
        depositPasswordLabel:
          (
            { "1": "银行卡取款密码", "2": "银行卡查询密码", "3": "银行卡电话银行密码" } as Record<
              string,
              string
            >
          )[transfer ?? ""] ?? "银行卡密码",
        withdrawPasswordLabel: "资金密码",
        transferHours: open && close ? `交易日 ${open}–${close}` : "银行未返回转账时间",
        queryUnavailableReason:
          mode === "0"
            ? "该银行不支持余额查询。"
            : ["1", "2", "3", "4"].includes(mode ?? "")
              ? null
              : "银行未返回可用的余额查询规则。",
        transferUnavailableReason: ["0", "1", "2", "3"].includes(transfer ?? "")
          ? null
          : "银行未返回可用的转入密码规则。",
      };
      cards.push(view);
      membership.set(id, { id, bank_no, fund_account, money_type: view.currency, view });
    }
    this.cards = membership;
    this.bankNames = bankNames;
    return { cards };
  }
  private async currentCard(id: string, signal: AbortSignal) {
    await this.list(signal);
    const card = this.cards.get(id);
    if (!card) throw new BrokerFailure("银行卡不属于当前券商会话，请刷新银行卡列表。");
    return card;
  }
  async scope(id: string, signal: AbortSignal) {
    const card = await this.currentCard(id, signal);
    return {
      fund_account: card.fund_account,
      money_type: card.money_type,
      bankNames: this.bankNames,
    };
  }
  async funds(
    input: BrokerBankFundsRequest,
    signal: AbortSignal,
  ): Promise<Omit<BrokerBankFunds, "sessionId" | "receivedAt">> {
    const card = await this.currentCard(input.cardId, signal);
    const row = unique(
      await this.transport.request(
        "bankFunds",
        {
          ...this.auth(),
          fund_account: card.fund_account,
          money_type: card.money_type,
        },
        signal,
      ),
      "fetch_balance",
    );
    if (row.money_type && row.money_type !== card.money_type)
      throw new BrokerFailure("银行资金响应的币种与所选账户不符。");
    if (row.fund_account && row.fund_account !== card.fund_account)
      throw new BrokerFailure("银行资金响应不属于所选账户。");
    return {
      cardId: card.id,
      currency: card.money_type,
      withdrawableCash: decimal(row.fetch_balance),
      availableCash:
        row.enable_balance === undefined || row.enable_balance === ""
          ? null
          : decimal(row.enable_balance),
    };
  }
  async balance(
    input: BrokerBankBalanceRequest,
    signal: AbortSignal,
  ): Promise<Omit<BrokerBankBalance, "sessionId" | "receivedAt">> {
    const card = await this.currentCard(input.cardId, signal);
    if (card.view.queryUnavailableReason) throw new BrokerFailure(card.view.queryUnavailableReason);
    const password = this.password(card.view.queryPassword, input.password);
    const receipt = serial(
      await this.transport.request(
        "bankBalance",
        {
          ...this.auth(),
          fund_account: card.fund_account,
          bank_no: card.bank_no,
          money_type: card.money_type,
          bank_password: password,
        },
        signal,
      ),
      "serial_no",
    );
    const row = await this.receipt(card, receipt, 3, 3000, signal);
    if (row.entrust_status === "3")
      throw new BrokerRejection("银行拒绝余额查询，请在国金证券查看原因。");
    if (row.entrust_status !== "2") throw new BrokerFailure("银行尚未返回余额，请稍后重新查询。");
    return { cardId: card.id, currency: card.money_type, balance: decimal(row.occur_balance) };
  }
  async transfer(
    input: BrokerBankTransfer,
    signal: AbortSignal,
    beforeWrite?: () => void,
  ): Promise<BankTransferCompletion> {
    if (!brokerBankTransferSchema.safeParse(input).success)
      throw new BrokerFailure("请先确认有效的转账信息。");
    const card = await this.currentCard(input.cardId, signal);
    const deposit = input.direction === "bankToBroker";
    if (deposit && card.view.transferUnavailableReason)
      throw new BrokerFailure(card.view.transferUnavailableReason);
    const password = this.password(
      deposit ? card.view.depositPassword : card.view.withdrawPassword,
      input.password,
    );
    const restriction = object(await this.services.request("bankRestrictions", {}, signal));
    if (
      restriction.restriction_array !== undefined &&
      array(restriction.restriction_array).some((row) =>
        ["A", "B", "I", "K"].includes(String(row.restriction_key)),
      )
    )
      throw new BrokerFailure("账户存在转账限制，请在国金证券查看原因；未发送转账。");
    signal.throwIfAborted();
    let serialNo: string | null = null;
    beforeWrite?.();
    try {
      const response = await this.transport.request(
        "bankTransfer",
        {
          ...this.auth(),
          fund_account: card.fund_account,
          bank_no: card.bank_no,
          money_type: card.money_type,
          transfer_direction: deposit ? "1" : "2",
          occur_balance: input.amount,
          bank_password: password,
          fund_password: password,
        },
        signal,
      );
      serialNo = serial(response, "entrust_no");
    } catch (error) {
      if (error instanceof BrokerRejection) throw error;
      return unknownTransfer(serialNo);
    }
    try {
      // The App polls twice, immediately and after five seconds. Only the receipt is repeated.
      const row = await this.receipt(card, serialNo, 2, 5000, signal);
      if (row.entrust_status === "2")
        return {
          outcome: "accepted",
          serialNo,
          message: "银行回执显示转账成功，请通过转账流水核对。",
        };
      if (row.entrust_status === "3")
        return {
          outcome: "rejected",
          serialNo,
          message: "银行回执显示转账失败，请在国金证券查看原因。",
        };
    } catch (error) {
      // Authentication can expire while waiting for an already submitted transfer's receipt.
      if (error instanceof BrokerSessionExpired)
        throw new BrokerSessionExpired(error.message, true);
      /* A receipt failure cannot establish that the transfer failed. */
    }
    return unknownTransfer(serialNo);
  }
  private password(kind: CardView["queryPassword"], value: string) {
    if (kind === "unsupported") throw new BrokerFailure("银行密码规则未确认，未发送请求。");
    if (kind !== "none" && !value) throw new BrokerFailure("请输入该银行要求的密码。");
    return kind === "none" ? "" : value;
  }
  private async receipt(
    card: Card,
    serialNo: string,
    attempts: number,
    interval: number,
    signal: AbortSignal,
  ) {
    let last: ReturnType<typeof unique> | undefined;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt) await this.pause(interval, signal);
      signal.throwIfAborted();
      last = unique(
        await this.transport.request(
          "bankReceipt",
          {
            ...this.auth(),
            fund_account: card.fund_account,
            bank_no: card.bank_no,
            entrust_no: serialNo,
          },
          signal,
        ),
        "entrust_status",
      );
      for (const [key, expected] of Object.entries({
        fund_account: card.fund_account,
        bank_no: card.bank_no,
        entrust_no: serialNo,
        money_type: card.money_type,
      }))
        if (last[key] !== undefined && last[key] !== "" && last[key] !== expected)
          throw new BrokerFailure("银行回执与当前请求不匹配。");
      if (last.entrust_status === "2" || last.entrust_status === "3") return last;
    }
    return last!;
  }
}
function unique(tables: Table[], field: string) {
  const data = rows(tables).filter((row) => field in row);
  if (data.length !== 1) throw new BrokerFailure("银行响应缺少唯一有效结果。");
  return data[0]!;
}
function serial(tables: Table[], field: string) {
  const value = stringField(unique(tables, field), field);
  if (!/^\d{1,32}$/.test(value) || !/[1-9]/.test(value))
    throw new BrokerFailure("银行响应缺少有效流水号。");
  return value;
}
function decimal(value: unknown) {
  if (typeof value !== "string" || !/^-?\d{1,24}(?:\.\d{1,6})?$/.test(value))
    throw new BrokerFailure("银行金额字段无效。");
  return value;
}
function unknownTransfer(serialNo: string | null): BankTransferCompletion {
  return {
    outcome: "unknown",
    serialNo,
    message: "转账结果未确认，请查询转账流水或在国金证券核对，勿重复提交。",
  };
}
