import { useEffect, useRef, useState } from "react";
import type { BrokerBankBalance } from "@shared/contracts/broker-query";
import { brokerService } from "../../../../shared/services/broker";
import { cancellableBrokerRead, sequenceBroker } from "../../../../shared/query/broker";

export function useBankBalance(sessionId: string, cardId: string) {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<BrokerBankBalance | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const life = useRef(new AbortController());
  useEffect(() => {
    life.current = new AbortController();
    return () => life.current.abort();
  }, []);
  return {
    pending,
    result,
    error,
    query: async (password: string) => {
      if (running.current) return;
      running.current = true;
      setPending(true);
      setResult(null);
      setError(null);
      const signal = life.current.signal;
      const input = { sessionId, cardId, password };
      try {
        const value = await sequenceBroker(signal, () =>
          cancellableBrokerRead(signal, (queryId) =>
            brokerService.bankBalance({ ...input, queryId }),
          ),
        );
        if (!signal.aborted) setResult(value);
      } catch (error) {
        if (!signal.aborted)
          setError(error instanceof Error ? error.message : "银行余额查询失败。");
      } finally {
        input.password = "";
        running.current = false;
        if (!signal.aborted) setPending(false);
      }
    },
  };
}
