import { compareMarketDecimals, parseMarketDecimal } from "@shared/domain/marketNumber";
import { referenceQuantity, type CapacityInput } from "../model/capacity";
import { validPrice } from "../model/order";
import { useOrderCapacity, type useBuySell } from "./useBuySell";

/** Local quantities are available independently of 300/301; these reads only calibrate them. */
export function useOrderQuantity(input: CapacityInput | null, desk: ReturnType<typeof useBuySell>) {
  const calibration = useOrderCapacity(input && validPrice(input.price) ? input : null);
  const metadata =
    input &&
    desk.orderAccounts.data?.sessionId === input.sessionId &&
    desk.orderAccounts.data.stockCode === input.stockCode
      ? desk.orderAccounts.data
      : undefined;
  const selection = metadata?.selection;
  const matchedSelection =
    selection &&
    input &&
    selection.exchangeCode === input.exchangeCode &&
    (input.side === "buy" ? selection.buyStockAccount : selection.sellStockAccount) ===
      input.stockAccount
      ? selection
      : undefined;
  const response = calibration.data;
  const sameScope =
    input &&
    response &&
    response.sessionId === input.sessionId &&
    response.exchangeCode === input.exchangeCode &&
    response.stockAccount === input.stockAccount &&
    response.stockCode === input.stockCode &&
    response.side === input.side;
  const securityRules = matchedSelection?.rules ?? (sameScope ? response : undefined);
  const sourceQuery = input?.side === "sell" ? desk.positions : desk.funds;
  const baseTime = Math.max(metadata?.receivedAt ?? 0, sourceQuery.data?.receivedAt ?? 0);
  // An old price or a response predating refreshed funds/holdings cannot override local data.
  const broker =
    sameScope &&
    !calibration.error &&
    validPrice(input.price) &&
    response.receivedAt >= baseTime &&
    compareMarketDecimals(parseMarketDecimal(response.price), parseMarketDecimal(input.price)) === 0
      ? response
      : undefined;
  const local = input
    ? referenceQuantity(input, securityRules, desk.funds.data, desk.positions.data)
    : { error: "正在确认证券及交易账户。" };
  const maximum = broker?.maxQuantity ?? local.maximum;
  const rules =
    securityRules && maximum !== undefined
      ? {
          ...securityRules,
          maxQuantity: maximum,
          singleOrderLimit: broker?.singleOrderLimit ?? null,
          stockName: matchedSelection?.stockName ?? response?.stockName ?? "",
        }
      : undefined;
  const source = broker
    ? "broker"
    : maximum === undefined
      ? "unavailable"
      : input?.side === "sell"
        ? "positions"
        : "funds";
  const error =
    maximum === undefined
      ? calibration.error?.message || sourceQuery.error?.message || local.error
      : null;
  const explanation =
    source === "broker"
      ? "券商返回的当前价格可委托数量。"
      : source === "positions"
        ? "持仓可用数量；未合并其他股东户，不受委托价格影响。"
        : source === "funds"
          ? "按可用资金和委托价格计算的参考可买数量，未计手续费；实际可委托数量由券商校验。"
          : error;
  return {
    maximum,
    rules,
    error,
    pending: maximum === undefined && (sourceQuery.isPending || calibration.isFetching),
    detail: [
      explanation,
      maximum !== undefined && sourceQuery.error ? "资金或持仓刷新失败，暂用上次成功数据。" : null,
      maximum !== undefined && calibration.error
        ? `券商数量校准失败：${calibration.error.message}`
        : null,
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
