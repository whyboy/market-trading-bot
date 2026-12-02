import { useRef } from "react";

export function useStableRequest<T>(value: T, key = JSON.stringify(value)): T {
  const ref = useRef<{ key: string; value: T } | null>(null);
  if (!ref.current || ref.current.key !== key) {
    ref.current = { key, value };
  }
  return ref.current.value;
}
