/** 默认断网重连间隔（3 秒，纯网络错误持续重连、无次数上限）。 */
export const RECONNECT_INTERVAL_MS = 3_000;

/** 服务端主动断开连接时的保护性重连间隔（6 秒）。 */
export const SERVER_CLOSE_RECONNECT_MS = 6_000;

/** 券商已发出登录认证后遇网络超时/未知失败时的冷却间隔（15 秒，防风控限流）。 */
export const BROKER_AUTH_COOLDOWN_MS = 15_000;

export type ReconnectDelayKind = "network" | "server-close" | "auth-cooldown";

export function reconnectDelay(
  kind: ReconnectDelayKind = "network",
  jitterMs = 0,
  random: () => number = Math.random,
) {
  const base =
    kind === "server-close"
      ? SERVER_CLOSE_RECONNECT_MS
      : kind === "auth-cooldown"
        ? BROKER_AUTH_COOLDOWN_MS
        : RECONNECT_INTERVAL_MS;
  return jitterMs > 0 ? base + Math.floor(random() * (jitterMs + 1)) : base;
}

/** 使用标准 setTimeout 等待重连间隔，支持 AbortSignal 立即取消。 */
export function waitReconnectDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("The operation was aborted", "AbortError"),
    );
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException("The operation was aborted", "AbortError"),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (typeof timer === "object" && timer !== null && "unref" in timer) {
      (timer as { unref: () => void }).unref();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
