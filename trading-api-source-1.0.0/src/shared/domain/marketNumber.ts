export function formatMarketAmount(value: string | number): string;
export function formatMarketAmount(
  value: string | number,
  options: { precision: 0 | 1 | 2 },
): string;
export function formatMarketAmount(
  value: string | number,
  options?: { precision: 0 | 1 | 2 },
): string {
  // 选项使用对象，兼容图表 formatter 额外传入的数字索引。
  const precision = options?.precision;
  const { digits, denominator, negative } = parseDecimal(value, "金额格式无效。");
  const yuan = digits / denominator;
  const unit = yuan >= 100_000_000n ? "亿" : yuan >= 10_000n ? "万" : "元";
  const divisor = unit === "亿" ? 100_000_000n : unit === "万" ? 10_000n : 1n;
  const whole = yuan / divisor;
  const places = precision ?? (whole >= 1_000n ? 0 : whole >= 100n ? 1 : 2); // 默认沿用板块大金额精度规则。
  const factor = 10n ** BigInt(places);
  const divisorScaled = denominator * divisor;
  const rounded = (digits * factor + divisorScaled / 2n) / divisorScaled; // 绝对值四舍五入，负数对称。
  if (rounded === 0n && precision === undefined) return `0${unit}`;
  const fixed = rounded.toString().padStart(places + 1, "0");
  const amount = places ? `${fixed.slice(0, -places)}.${fixed.slice(-places)}` : fixed;
  return `${negative && rounded !== 0n ? "-" : ""}${amount}${unit}`;
}

export function formatMarketFixed(value: string | number, places: 0 | 2 | 3): string {
  if (typeof value === "number" && Math.abs(value) >= 1e21) return value.toFixed(places); // 保持数字输入的科学计数显示。
  const { digits, denominator, negative } = parseDecimal(value, "数值格式无效。");
  const factor = 10n ** BigInt(places);
  const rounded = (digits * factor + denominator / 2n) / denominator;
  const fixed = rounded.toString().padStart(places + 1, "0");
  const number = places ? `${fixed.slice(0, -places)}.${fixed.slice(-places)}` : fixed;
  return `${negative && rounded !== 0n ? "-" : ""}${number}`;
} // 十进制四舍五入，正负数对称，不显示负零。
export interface MarketDecimal {
  digits: string;
  exponent: bigint;
  negative: boolean;
}

export function parseMarketDecimal(value: string | number, shift = 0): MarketDecimal {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(
    String(value).trim(),
  );
  if (!match) throw new Error("数值格式无效。");
  const fraction = match[4] ?? match[3] ?? "";
  const digits = ((match[2] ?? "0") + fraction).replace(/^0+/, "");
  if (!digits) return { digits: "0", exponent: 0n, negative: false };
  const zeros = /0+$/.exec(digits)?.[0].length ?? 0;
  return {
    digits: zeros ? digits.slice(0, -zeros) : digits,
    exponent: BigInt(match[5] ?? "0") - BigInt(fraction.length) + BigInt(zeros + shift),
    negative: match[1] === "-",
  }; // 单位换算只移动十进制位置，不先转浮点数，也不扩展极端指数为巨大整数。
}

export function compareMarketDecimals(left: MarketDecimal, right: MarketDecimal): number {
  if (left.negative !== right.negative) return left.negative ? -1 : 1;
  const leftZero = left.digits === "0",
    rightZero = right.digits === "0";
  if (leftZero || rightZero) {
    if (leftZero && rightZero) return 0;
    return (leftZero ? -1 : 1) * (left.negative ? -1 : 1);
  }
  const leftOrder = left.exponent + BigInt(left.digits.length);
  const rightOrder = right.exponent + BigInt(right.digits.length);
  let result: number;
  if (leftOrder !== rightOrder) result = leftOrder < rightOrder ? -1 : 1;
  else {
    const size = Math.max(left.digits.length, right.digits.length);
    const leftDigits = left.digits.padEnd(size, "0"),
      rightDigits = right.digits.padEnd(size, "0");
    result = leftDigits < rightDigits ? -1 : leftDigits > rightDigits ? 1 : 0;
  }
  return result === 0 ? 0 : result * (left.negative ? -1 : 1);
}

function parseDecimal(value: string | number, message: string) {
  let decimal: MarketDecimal;
  try {
    decimal = parseMarketDecimal(value);
  } catch {
    throw new Error(message);
  }
  const { exponent, negative } = decimal;
  const digits = BigInt(decimal.digits) * (exponent > 0n ? 10n ** exponent : 1n);
  const denominator = exponent < 0n ? 10n ** -exponent : 1n;
  return { digits, denominator, negative };
}
