export interface SupportedRangeIndex {
  // 受支持的区间对比指数结构定义
  code: string; // 指数代码 (例如 "sh000001")
  name: string; // 指数全称 (例如 "上证指数")
  shortName: string; // 指数简写 (例如 "沪")
}

export const SUPPORTED_RANGE_INDICES: readonly SupportedRangeIndex[] = [
  // 系统支持的所有分时浮层指数列表
  { code: "sh000001", name: "上证指数", shortName: "沪" }, // 上证指数
  { code: "sz399001", name: "深圳成指", shortName: "深" }, // 深圳成指
  { code: "sz399006", name: "创业板指", shortName: "创" }, // 创业板指
  { code: "bj899050", name: "北证50", shortName: "北" }, // 北证50
  { code: "sh000688", name: "科创50", shortName: "科" }, // 科创50
  { code: "sh000905", name: "中证500", shortName: "500" }, // 中证500
  { code: "sh000300", name: "沪深300", shortName: "300" }, // 沪深300
  { code: "sh000016", name: "上证50", shortName: "50" }, // 上证50
];

export const DEFAULT_RANGE_INDICES: string[] = ["sh000001"]; // 默认选中的区间指数代码数组 (默认仅勾选上证指数)

export function isSupportedRangeIndex(code: unknown): code is string {
  // 类型守卫：校验是否为支持的指数代码
  return (
    typeof code === "string" && // 必须为字符串类型
    SUPPORTED_RANGE_INDICES.some((idx) => idx.code === code.toLowerCase()) // 必须在支持的指数列表中存在
  );
}
