import { brokerService } from "../services/broker";

// 103/519 links multiplex requests by sequence; operations dispatch concurrently.
export async function sequenceBroker<T>(
  signal: AbortSignal,
  operation: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  return operation();
}

export async function cancellableBrokerRead<T>(
  signal: AbortSignal,
  operation: (queryId: string) => Promise<T>,
) {
  signal.throwIfAborted();
  const queryId = crypto.randomUUID();
  const abort = () => {
    void brokerService.cancelQuery({ queryId }).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const value = await operation(queryId);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
