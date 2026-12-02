import {
  brokerEntrustNoSchema,
  type BrokerCapacity,
  type BrokerCapacityRequest,
  type BrokerOrderAccounts,
  type BrokerOrderAccountsRequest,
  type BrokerSubmitOrder,
} from "@shared/contracts/broker-trading";
import { marketDate } from "@shared/domain/tradingTime";
import { QueryCache } from "../../runtime/query-cache";
import {
  brokerPriceRuleError,
  brokerOrderRuleError,
  brokerSecurityRuleError,
} from "@shared/domain/brokerOrder";
import { BrokerFailure, BrokerRejection, type BrokerTransport } from "./tcp/connection";
import { rows, stringField } from "./fields";
import type { Row, Table } from "./protocol";

export type StrategySellInstrument = Pick<BrokerSubmitOrder, "stockCode" | "exchangeCode"> & {
  stockAccounts: string[];
};

export type TradingOrderAccounts = Pick<BrokerOrderAccounts, "selection" | "message">;

type PreparedSecurity = Pick<BrokerOrderAccounts, "sessionId" | "selection"> & { date: string };

export type TradingCapacity = Pick<
  BrokerCapacity,
  | "maxQuantity"
  | "singleOrderLimit"
  | "stockName"
  | "stockType"
  | "priceTick"
  | "quantityUnit"
  | "minimumBuyQuantity"
>;

function decimalField(row: Row, field: string) {
  const value = stringField(row, field);
  if (!/^\d{1,12}(?:\.\d{1,12})?$/.test(value)) throw new BrokerFailure("可委托数量或限额无效。");
  return value;
}

function dataRows(tables: Table[], field: string) {
  const data = tables.filter((table) => table.columns.some((column) => column.name === field));
  if (!data.length) throw new BrokerFailure("券商响应缺少预期业务表。");
  return rows(data);
}
function metadataText(row: Row, field: string) {
  const value = row[field];
  return typeof value === "string" ? value : "";
}

/** 105 rules are independent of 300/301 availability, and are also re-read before submission. */
function orderRules(stockCode: string, exchangeCode: string, security: Row) {
  if (exchangeCode === "9" && !stockCode.startsWith("92"))
    throw new BrokerFailure("当前市场9仅接入北交所92证券，不支持新三板委托。");
  if (
    (exchangeCode === "1" && stockCode.startsWith("204")) ||
    (exchangeCode === "2" && stockCode.startsWith("1318"))
  )
    throw new BrokerFailure("逆回购使用专门的交易方向，当前买卖组件暂不支持。");
  const stockType = stringField(security, "stock_type");
  if (!stockType.trim() || !stringField(security, "stock_name").trim())
    throw new BrokerFailure("券商证券类型或名称缺失。");
  if (exchangeCode === "1" && ["9", "X", "u", "U", "a"].includes(stockType))
    throw new BrokerFailure("该证券需债券风险确认，当前组件尚未接入，请在国金证券操作。");
  const quantityUnit = stringField(security, "buy_unit");
  const priceStep = stringField(security, "price_step");
  if (!/^[1-9]\d{0,11}$/.test(quantityUnit) || !/^[1-9]\d{0,11}$/.test(priceStep))
    throw new BrokerFailure("券商证券数量单位或价格单位无效。");
  const tick = BigInt(priceStep);
  return {
    stockType,
    priceTick: `${tick / 1000n}.${String(tick % 1000n).padStart(3, "0")}`,
    quantityUnit,
    minimumBuyQuantity:
      exchangeCode === "1" && ["e", "g"].includes(stockType)
        ? "200"
        : exchangeCode === "9"
          ? "100"
          : quantityUnit,
  };
}

/** Ordinary cash limit orders only. No market-order or risk-confirmation fallback. */
export class YongjinbaoTrading {
  private holders?: { rows: Row[]; expiresAt: number };
  private securities = new Map<string, { rows: Row[]; expiresAt: number }>();
  private selected = new Map<string, PreparedSecurity>();
  private strategyDate = "";
  private strategyRules = new Map<string, { accounts: Set<string>; priceTick: string }>();
  private strategyHolders = new QueryCache<Row[]>(1, 0);
  constructor(
    private readonly connection: BrokerTransport,
    private readonly auth: () => Record<string, string>,
  ) {}
  clearMetadata() {
    this.holders = undefined;
    this.securities.clear();
    this.selected.clear();
    this.strategyRules = new Map();
    this.strategyHolders.clear();
  }
  async shareholders(signal: AbortSignal) {
    this.holders = undefined;
    const result = dataRows(
      await this.connection.request(
        "shareholders",
        {
          ...this.auth(),
          request_num: "1000",
        },
        signal,
      ),
      "stock_account",
    );
    if (result.length >= 1000) throw new BrokerFailure("股东账户响应可能截断。");
    if (
      result.length &&
      result.every(
        (row) =>
          metadataText(row, "stock_account").trim() && metadataText(row, "exchange_type").trim(),
      )
    )
      this.holders = { rows: result, expiresAt: Date.now() + 30_000 };
    return result;
  }
  private readShareholders(signal: AbortSignal, fresh = false) {
    this.auth();
    signal.throwIfAborted();
    return !fresh && this.holders && this.holders.expiresAt > Date.now()
      ? Promise.resolve(this.holders.rows)
      : this.shareholders(signal);
  }
  private async readSecurity(
    stockCode: string,
    exchangeCode: string,
    signal: AbortSignal,
    fresh = false,
  ) {
    const auth = this.auth();
    signal.throwIfAborted();
    const key = `${stockCode}:${exchangeCode}`;
    const cached = this.securities.get(key);
    if (!fresh && cached && cached.expiresAt > Date.now()) return cached.rows;
    if (fresh) {
      for (const market of ["", "1", "2", "9"]) this.securities.delete(`${stockCode}:${market}`);
    }
    this.securities.delete(key);
    const result = dataRows(
      await this.connection.request(
        "security",
        {
          ...auth,
          query_type: "2",
          stock_code: stockCode,
          exchange_type: exchangeCode,
        },
        signal,
      ),
      "stock_code",
    ).filter(
      (row) =>
        row.stock_code === stockCode && (!exchangeCode || row.exchange_type === exchangeCode),
    );
    const row = result.length === 1 ? result[0] : undefined;
    // 只短暂复用完整、唯一匹配的资料。资金、持仓、数量、错误和歧义结果均不缓存。
    if (
      row &&
      (["1", "2"].includes(metadataText(row, "exchange_type")) ||
        (row.exchange_type === "9" && stockCode.startsWith("92"))) &&
      metadataText(row, "stock_name").trim() &&
      metadataText(row, "stock_type").trim() &&
      /^[1-9]\d{0,11}$/.test(metadataText(row, "buy_unit")) &&
      /^[1-9]\d{0,11}$/.test(metadataText(row, "price_step"))
    ) {
      const value = { rows: result, expiresAt: Date.now() + 30_000 };
      this.securities.set(key, value);
      this.securities.set(`${stockCode}:${row.exchange_type}`, value);
      while (this.securities.size > 128)
        this.securities.delete(this.securities.keys().next().value!);
    }
    return result;
  }
  async orderAccounts(
    input: BrokerOrderAccountsRequest,
    signal: AbortSignal,
  ): Promise<TradingOrderAccounts> {
    const entry: PreparedSecurity = {
      sessionId: input.sessionId,
      date: marketDate(),
      selection: null,
    };
    this.selected.delete(input.stockCode);
    this.selected.set(input.stockCode, entry);
    if (this.selected.size > 128) this.selected.delete(this.selected.keys().next().value!);
    const unavailable = (message: string): TradingOrderAccounts => ({ selection: null, message });
    // CodeQueryModelImpl requests 105 with an empty market before the security is identified.
    const securities = await this.readSecurity(input.stockCode, "", signal);
    if (!securities.length) return unavailable("未找到该证券，请核对证券代码。");
    if (securities.length !== 1)
      return unavailable("该代码对应多个证券市场，请在国金证券核对后操作。");
    const security = securities[0]!;
    const exchangeCode = stringField(security, "exchange_type");
    if (
      exchangeCode !== "1" &&
      exchangeCode !== "2" &&
      !(exchangeCode === "9" && input.stockCode.startsWith("92"))
    )
      return unavailable("当前买卖组件仅支持沪深及北交所92证券普通交易。");
    const stockName = stringField(security, "stock_name");
    const rules = orderRules(input.stockCode, exchangeCode, security);
    const accounts = (await this.readShareholders(signal)).filter(
      (row) => row.exchange_type === exchangeCode,
    );
    if (!accounts.length) return unavailable("当前账户没有该市场的股东户。");
    // StockHolderUtils.j inserts main_flag=1 at the front; c2/S1 use the first entry.
    const preferred = accounts.findLast((row) => row.main_flag === "1") ?? accounts[0]!;
    const buyStockAccount = stringField(preferred, "stock_account");
    let sellStockAccount = buyStockAccount;
    if (accounts.length > 1) {
      // PositionModelImpl.b: only this security, across its holders. Never combine quantities.
      const positions = dataRows(
        await this.connection.request(
          "positions",
          {
            ...this.auth(),
            request_num: "1000",
            stock_code: input.stockCode,
            en_exchange_type: exchangeCode,
          },
          signal,
        ),
        "stock_code",
      );
      if (positions.length >= 1000) throw new BrokerFailure("证券持仓响应可能截断。");
      if (
        positions.some(
          (row) =>
            row.stock_code !== input.stockCode ||
            row.exchange_type !== exchangeCode ||
            !accounts.some((account) => account.stock_account === row.stock_account),
        )
      )
        throw new BrokerFailure("证券持仓与股东户范围不匹配。");
      // StockTradeAreaBiz.O1: keep the preferred holder if present; otherwise first position.
      if (positions.length && !positions.some((row) => row.stock_account === buyStockAccount))
        sellStockAccount = stringField(positions[0]!, "stock_account");
    }
    // A superseded lookup can finish only its own entry.
    entry.selection = { exchangeCode, stockName, buyStockAccount, sellStockAccount, rules };
    return { selection: entry.selection, message: null };
  }
  private async checkAccount(
    input: { stockAccount: string; exchangeCode: string },
    signal: AbortSignal,
    fresh = false,
  ) {
    const accounts = await this.readShareholders(signal, fresh);
    if (
      !accounts.some(
        (row) =>
          row.stock_account === input.stockAccount && row.exchange_type === input.exchangeCode,
      )
    )
      throw new BrokerFailure("所选股东账户不属于当前账户或市场。");
  }
  private async readOrderRules(
    input: Pick<BrokerSubmitOrder, "stockCode" | "exchangeCode">,
    signal: AbortSignal,
    fresh: boolean,
  ) {
    const securities = await this.readSecurity(input.stockCode, input.exchangeCode, signal, fresh);
    if (securities.length !== 1) throw new BrokerFailure("券商未返回唯一匹配的证券及市场信息。");
    const security = securities[0]!;
    const stockName = stringField(security, "stock_name");
    return { stockName, ...orderRules(input.stockCode, input.exchangeCode, security) };
  }

  private async readAvailable(input: BrokerCapacityRequest, signal: AbortSignal) {
    const field = input.side === "buy" ? "enable_buy_amount" : "enable_amount";
    const result = dataRows(
      await this.connection.request(
        input.side === "buy" ? "buyable" : "sellable",
        {
          ...this.auth(),
          exchange_type: input.exchangeCode,
          stock_account: input.stockAccount,
          stock_code: input.stockCode,
          entrust_price: input.price,
          entrust_bs: input.side === "buy" ? "1" : "2",
          entrust_prop: "0",
          entrust_type: "0",
        },
        signal,
      ),
      field,
    );
    if (result.length !== 1) throw new BrokerFailure("可委托数量响应不唯一。");
    const row = result[0]!;
    for (const [key, expected] of Object.entries({
      stock_code: input.stockCode,
      exchange_type: input.exchangeCode,
      stock_account: input.stockAccount,
    })) {
      if (row[key] !== undefined && row[key] !== "" && row[key] !== expected)
        throw new BrokerFailure("可委托数量响应不属于当前证券或股东户。");
    }
    const amount = decimalField(row, field);
    const rawLimit =
      row.high_amount === undefined || row.high_amount === ""
        ? "0"
        : decimalField(row, "high_amount");
    const singleOrderLimit = /[1-9]/.test(rawLimit) ? rawLimit : null;
    return { amount, singleOrderLimit };
  }

  async prepareStrategySell(input: StrategySellInstrument, signal: AbortSignal) {
    const date = marketDate();
    if (date !== this.strategyDate) {
      this.strategyRules = new Map();
      this.strategyHolders.clear();
      this.strategyDate = date;
    }
    const key = `${input.exchangeCode}:${input.stockCode}`;
    if (!input.stockAccounts.length) throw new BrokerFailure("策略持仓缺少股东户。");
    const prepared = this.strategyRules;
    const cached = prepared.get(key);
    if (cached && input.stockAccounts.every((account) => cached.accounts.has(account))) return;
    const [holders, rules] = await Promise.all([
      this.strategyHolders.get(date, 86_400_000, signal, async (shared) => {
        const rows = await this.shareholders(shared);
        if (
          !rows.length ||
          rows.some(
            (row) =>
              !metadataText(row, "exchange_type").trim() ||
              !metadataText(row, "stock_account").trim(),
          )
        )
          throw new BrokerFailure("券商股东户资料不完整。");
        return rows;
      }),
      cached ?? this.readOrderRules(input, signal, true),
    ]);
    signal.throwIfAborted();
    if (prepared !== this.strategyRules || date !== marketDate())
      throw new BrokerFailure("策略准备期间交易日或会话已变化。");
    const accounts = prepared.get(key)?.accounts ?? new Set<string>();
    for (const account of input.stockAccounts)
      if (
        !holders.some(
          (row) => row.exchange_type === input.exchangeCode && row.stock_account === account,
        )
      )
        throw new BrokerFailure("策略持仓股东户与券商市场不匹配。");
    for (const account of input.stockAccounts) accounts.add(account);
    prepared.set(key, { accounts, priceTick: rules.priceTick });
  }

  async capacity(input: BrokerCapacityRequest, signal: AbortSignal, fresh = false) {
    await this.checkAccount(input, signal, fresh);
    const rules = await this.readOrderRules(input, signal, fresh);
    const available = await this.readAvailable(input, signal);
    const { amount, singleOrderLimit } = available;
    // StockTradeAreaBiz.U1 floors buys to buy_unit; a2 preserves ordinary sell odd lots.
    const maxQuantity =
      input.side === "buy"
        ? String(
            (BigInt(amount.split(".")[0]!) / BigInt(rules.quantityUnit)) *
              BigInt(rules.quantityUnit),
          )
        : amount;
    return {
      maxQuantity,
      singleOrderLimit,
      ...rules,
    };
  }
  async orders(signal: AbortSignal, stockCode = ""): Promise<{ rows: Row[]; pages: number }> {
    const result = dataRows(
      await this.connection.request(
        "orders",
        {
          ...this.auth(),
          exchange_type: "",
          request_num: "1000",
          sort_direction: "1",
          query_type: "0",
          query_direction: "0",
          ...(stockCode && { stock_code: stockCode }),
        },
        signal,
      ),
      "entrust_no",
    );
    // App uses locate_entrust_no for a specific order. It is not verified as a page cursor.
    if (result.length >= 1000)
      throw new BrokerFailure("当日委托达到1000条查询上限，请在国金证券查看完整记录。");
    return { rows: result, pages: 1 };
  }
  async submitOrder(
    input: BrokerSubmitOrder,
    signal: AbortSignal,
    beforeWrite?: () => void,
    automatic = false,
  ) {
    let problem: string | null;
    if (automatic) {
      const rules = this.strategyRules.get(`${input.exchangeCode}:${input.stockCode}`);
      if (
        input.side !== "sell" ||
        this.strategyDate !== marketDate() ||
        !rules?.accounts.has(input.stockAccount)
      )
        throw new BrokerFailure("自动卖单的证券或股东户未经当日核验。");
      problem = brokerPriceRuleError(input.price, rules.priceTick);
    } else if (input.usePreparedSecurity) {
      const entry = this.selected.get(input.stockCode);
      const selection = entry?.selection;
      if (
        !selection?.rules ||
        entry?.sessionId !== input.sessionId ||
        entry.date !== marketDate() ||
        selection.exchangeCode !== input.exchangeCode ||
        (input.side === "buy" ? selection.buyStockAccount : selection.sellStockAccount) !==
          input.stockAccount
      )
        throw new BrokerFailure("当前委托的证券或股东户尚未就绪，请重新选择证券。");
      problem = brokerSecurityRuleError(input.price, input.quantity, input.side, selection.rules);
    } else {
      const limits = await this.capacity(
        { ...input, queryId: input.clientRequestId },
        signal,
        true,
      );
      problem = brokerOrderRuleError(input.price, input.quantity, input.side, limits);
    }
    if (problem) throw new BrokerFailure(problem);
    signal.throwIfAborted();
    beforeWrite?.();
    let result: Row[];
    try {
      result = rows(
        await this.connection.request(
          "submitOrder",
          {
            ...this.auth(),
            exchange_type: input.exchangeCode,
            stock_account: input.stockAccount,
            stock_code: input.stockCode,
            entrust_bs: input.side === "buy" ? "1" : "2",
            entrust_price: input.price,
            entrust_amount: input.quantity,
            entrust_prop: "0",
          },
          signal,
        ),
      );
    } catch (error) {
      if (error instanceof BrokerRejection) throw error;
      throw new BrokerFailure(
        "委托结果未确认，请核对当日委托，勿重复提交。",
        true,
        error instanceof BrokerFailure && error.connectionLost,
      );
    }
    const numbers = result.flatMap((row) => {
      const parsed = brokerEntrustNoSchema.safeParse(row.entrust_no);
      return parsed.success ? [parsed.data] : [];
    });
    if (numbers.length !== 1)
      throw new BrokerFailure("响应未提供有效委托编号，请核对当日委托，勿重复提交。", true);
    return numbers[0]!;
  }
}
