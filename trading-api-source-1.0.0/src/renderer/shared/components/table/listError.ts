export function listError(label: string, error: unknown) {
  return error == null
    ? null
    : `${label}：${error instanceof Error ? error.message : String(error)}`;
} // 同一错误转换规则。
