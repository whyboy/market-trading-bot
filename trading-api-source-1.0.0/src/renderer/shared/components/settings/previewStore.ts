import { useSyncExternalStore } from "react";

export interface PreviewStore<T> {
  set: (instanceId: string | undefined, value: T) => void;
  clear: (instanceId: string | undefined) => void;
  get: (instanceId: string | undefined) => T | undefined;
  usePreview: (instanceId: string | undefined) => T | undefined;
}

/**
 * 轻量级实时预览状态存储（基于 useSyncExternalStore）。
 * 按 instanceId 隔离，不污染全局 window / document。
 */
export function createPreviewStore<T>(): PreviewStore<T> {
  const listeners = new Set<() => void>();
  const state = new Map<string, T>();
  let rafId: number | null = null;

  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }

  function scheduleNotify() {
    if (typeof window === "undefined") {
      notify();
      return;
    }
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      notify();
    });
  }

  function set(instanceId: string | undefined, value: T) {
    const key = instanceId || "__active__";
    state.set(key, value);
    scheduleNotify();
  }

  function clear(instanceId: string | undefined) {
    const key = instanceId || "__active__";
    let changed = false;
    if (state.delete(key)) changed = true;
    if (state.delete("__active__")) changed = true;
    if (rafId !== null && typeof window !== "undefined") {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (changed) {
      notify();
    }
  }

  function get(instanceId: string | undefined): T | undefined {
    if (instanceId && state.has(instanceId)) {
      return state.get(instanceId);
    }
    return state.get("__active__");
  }

  function usePreview(instanceId: string | undefined): T | undefined {
    return useSyncExternalStore(
      (onStoreChange) => {
        listeners.add(onStoreChange);
        return () => {
          listeners.delete(onStoreChange);
        };
      },
      () => get(instanceId),
      () => undefined,
    );
  }

  return { set, clear, get, usePreview };
}
