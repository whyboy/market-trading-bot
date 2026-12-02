import { useRef, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { refreshBrokerData } from "./brokerRefresh";
export type BrokerQueryKeysListener = (keys: readonly QueryKey[]) => void;
export function useBrokerRefresh(sessionId: string | null, keys: readonly QueryKey[]) {
  const cache = useQueryClient();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    refresh: async () => {
      if (!sessionId || running.current) return;
      running.current = true;
      setBusy(true);
      try {
        await refreshBrokerData(cache, sessionId, "manual", null, keys);
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
  };
}
