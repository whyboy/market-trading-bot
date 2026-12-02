/** Electron may wrap a safe broker message with its IPC method name. */
export function tradeErrorMessage(message: string) {
  return (
    message
      .replace(/^Error invoking remote method ['"][^'"]+['"]:\s*/i, "")
      .replace(/^(?:Error:\s*)+/i, "")
      .trim() || "交易请求失败，请稍后重试。"
  );
}
