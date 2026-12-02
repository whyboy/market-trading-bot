import type { BrokerCapacity } from "../contracts/broker-trading";
import { compareMarketDecimals, parseMarketDecimal } from "./marketNumber";

export type BrokerOrderLimits = Pick<
  BrokerCapacity,
  "maxQuantity" | "singleOrderLimit" | "priceTick" | "quantityUnit" | "minimumBuyQuantity"
>;

export function brokerPriceRuleError(price: string, priceTick: string) {
  const places = Math.max(price.split(".")[1]?.length ?? 0, priceTick.split(".")[1]?.length ?? 0);
  const units = (value: string) => {
    const [whole, fraction = ""] = value.split(".");
    return BigInt(whole!) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, "0") || "0");
  };
  return units(price) % units(priceTick) !== 0n
    ? `委托价格须符合最小变动单位 ${priceTick} 元。`
    : null;
}

/** Parameters and limits have already passed their decimal-string schemas. */
export function brokerOrderRuleError(
  price: string,
  quantity: string,
  side: "buy" | "sell",
  limits: BrokerOrderLimits,
) {
  const exceeds = (limit: string) =>
    compareMarketDecimals(parseMarketDecimal(quantity), parseMarketDecimal(limit)) > 0;
  if (exceeds(limits.maxQuantity)) return "委托数量超过券商当前可委托数量。";
  if (limits.singleOrderLimit !== null && exceeds(limits.singleOrderLimit))
    return `委托数量超过单笔上限 ${limits.singleOrderLimit}；请修改数量，本组件不自动拆单。`;
  return brokerSecurityRuleError(price, quantity, side, limits);
}

export function brokerSecurityRuleError(
  price: string,
  quantity: string,
  side: "buy" | "sell",
  limits: Pick<BrokerOrderLimits, "priceTick" | "minimumBuyQuantity" | "quantityUnit">,
) {
  const priceError = brokerPriceRuleError(price, limits.priceTick);
  if (priceError) return priceError;
  if (side === "buy") {
    if (BigInt(quantity) < BigInt(limits.minimumBuyQuantity))
      return `买入数量不得少于 ${limits.minimumBuyQuantity}。`;
    if (BigInt(quantity) % BigInt(limits.quantityUnit) !== 0n)
      return `买入数量须为 ${limits.quantityUnit} 的整数倍。`;
  }
  return null;
}
