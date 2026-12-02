import {
  compareMarketDecimals,
  formatMarketAmount,
  parseMarketDecimal,
} from "@shared/domain/marketNumber";

export function validPrice(value: string) {
  return normalizeOrderPrice(value) !== null;
}
/** Keep the typed draft (e.g. "2.") in the input; calculations and IPC use this numeric form. */
export function normalizeOrderPrice(value: string): string | null {
  if (!/^(?:\d{1,12}(?:\.\d{0,3})?|\.\d{1,3})$/.test(value) || !/[1-9]/.test(value)) return null;
  const [whole = "", fraction = ""] = value.split(".");
  const integer = whole.replace(/^0+(?=\d)/, "") || "0";
  const decimal = fraction.replace(/0+$/, "");
  return decimal ? `${integer}.${decimal}` : integer;
}
export function stepDecimal(value: string, step: string, direction: 1 | -1) {
  if (value && !/^(?:\d{1,12}(?:\.\d{0,3})?|\.\d{1,3})$/.test(value)) return value;
  const places = Math.max(value.split(".")[1]?.length ?? 0, step.split(".")[1]?.length ?? 0);
  const scale = 10n ** BigInt(places);
  const units = (input: string) => {
    const [whole = "0", fraction = ""] = (input || "0").split(".");
    return BigInt(whole || "0") * scale + BigInt(fraction.padEnd(places, "0") || "0");
  };
  const next = units(value) + units(step) * BigInt(direction);
  const nonnegative = next < 0n ? 0n : next;
  return places
    ? `${nonnegative / scale}.${String(nonnegative % scale).padStart(places, "0")}`
    : String(nonnegative);
}
export function fractionQuantity(
  maximum: string,
  denominator: number,
  step: string,
  percent = 100,
) {
  if (!/^\d+(?:\.\d+)?$/.test(maximum)) return "";
  const limit = BigInt(maximum.split(".")[0]!);
  const lot = BigInt(step);
  return String(((limit * BigInt(percent)) / (BigInt(denominator) * 100n * lot)) * lot);
}
export function orderAmount(price: string, quantity: string) {
  const normalized = normalizeOrderPrice(price);
  if (!normalized || quantity.length > 32 || !/^\d+(?:\.\d+)?$/.test(quantity)) return "—";
  const [whole, fraction = ""] = normalized.split(".");
  const [quantityWhole, quantityFraction = ""] = quantity.split(".");
  const priceScale = 10n ** BigInt(fraction.length);
  const quantityScale = 10n ** BigInt(quantityFraction.length);
  const scale = priceScale * quantityScale;
  const amount =
    (BigInt(whole!) * priceScale + BigInt(fraction || "0")) *
    (BigInt(quantityWhole!) * quantityScale + BigInt(quantityFraction || "0"));
  const cents = (amount * 100n + scale / 2n) / scale;
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}
export function referenceAmount(price: string, quantity: string) {
  const amount = orderAmount(price, quantity);
  return amount === "—" ? "—" : formatMarketAmount(amount, { precision: 2 });
}
export function displayQuantity(value: string) {
  return value.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}
export function orderInputError(price: string, quantity: string) {
  if (!validPrice(price))
    return { field: "price" as const, message: "请输入大于零的委托价格，最多三位小数。" };
  if (!/^[1-9]\d{0,11}$/.test(quantity))
    return { field: "quantity" as const, message: "请输入正整数委托数量。" };
  return null;
}
export function orderError(price: string, quantity: string, maximum: string | undefined) {
  const inputError = orderInputError(price, quantity);
  if (inputError) return inputError.message;
  if (maximum === undefined) return "请先查询当前价格的可委托数量。";
  if (compareMarketDecimals(parseMarketDecimal(quantity), parseMarketDecimal(maximum)) > 0)
    return "委托数量超过当前可委托数量。";
  return null;
}
