import type { BrokerFunds, BrokerPositions } from "@shared/contracts/broker";
import type { BrokerCapacityRequest, BrokerOrderRules } from "@shared/contracts/broker-trading";
import { validPrice } from "./order";

export type CapacityInput = Omit<BrokerCapacityRequest, "queryId">;
export type ReferenceQuantity = { maximum?: string; error: string | null };

/** Gross cash/price reference only; the broker determines fees and final buying capacity. */
export function referenceBuyQuantity(cash: string, price: string, rules: BrokerOrderRules) {
  const [cashWhole, cashFraction = ""] = cash.split(".");
  if (cash.startsWith("-")) return "0";
  const [priceWhole, priceFraction = ""] = price.split(".");
  const cashUnits = BigInt(cashWhole + cashFraction);
  const priceUnits = BigInt(priceWhole + priceFraction);
  const lot = BigInt(rules.quantityUnit);
  const shares =
    ((cashUnits * 10n ** BigInt(priceFraction.length)) /
      (priceUnits * 10n ** BigInt(cashFraction.length) * lot)) *
    lot;
  return shares < BigInt(rules.minimumBuyQuantity) ? "0" : String(shares);
}

export function referenceQuantity(
  input: CapacityInput,
  rules: BrokerOrderRules | undefined,
  funds: BrokerFunds | undefined,
  positions: BrokerPositions | undefined,
): ReferenceQuantity {
  if (input.side === "buy") {
    if (!validPrice(input.price)) return { error: "输入有效价格后计算可买数量。" };
    if (!rules) return { error: "尚未取得当前证券的数量单位和最低买入数量。" };
    if (!funds || funds.sessionId !== input.sessionId)
      return { error: "尚未取得当前账户的可用资金。" };
    return {
      maximum: referenceBuyQuantity(funds.availableCash, input.price, rules),
      error: null,
    };
  }
  if (!positions || positions.sessionId !== input.sessionId || !positions.complete)
    return { error: "尚未取得当前账户的完整持仓。" };
  const security = positions.positions.filter(
    (row) => row.exchangeCode === input.exchangeCode && row.stockCode === input.stockCode,
  );
  if (security.some((row) => !row.stockAccount))
    return { error: "该证券持仓缺少股东户，无法确定可卖数量。" };
  const matched = security.filter((row) => row.stockAccount === input.stockAccount);
  if (matched.length > 1) return { error: "该证券与股东户匹配到多条持仓，需由券商确认数量。" };
  if (!matched.length) return { maximum: "0", error: null };
  const available = matched[0]!.availableQuantity;
  if (!/^-?\d+(?:\.0+)?$/.test(available)) return { error: "持仓可用数量不是有效的整股数量。" };
  // Never use total holdings, subtract same-day buys again, or round away sellable odd lots.
  const quantity = BigInt(available.split(".")[0]!);
  return { maximum: String(quantity > 0n ? quantity : 0n), error: null };
}
