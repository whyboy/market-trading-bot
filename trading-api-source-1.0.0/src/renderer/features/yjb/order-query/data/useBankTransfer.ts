import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { BrokerBankTransfer, BrokerBankTransferResult } from "@shared/contracts/broker-query";
import { brokerService } from "../../../../shared/services/broker";
import { sequenceBroker } from "../../../../shared/query/broker";
type TransferState = { pending: boolean; result: BrokerBankTransferResult | null };
const key = ["broker-bank-transfer"] as const;
export function useBankTransferState() {
  return useQuery<TransferState>({
    queryKey: key,
    enabled: false,
    initialData: { pending: false, result: null },
    staleTime: Infinity,
    gcTime: Infinity,
  }).data;
}
export function useBankTransfer(sessionId: string) {
  const cache = useQueryClient();
  const state = useBankTransferState();
  const life = useRef(new AbortController());
  useEffect(() => {
    life.current = new AbortController();
    return () => life.current.abort();
  }, []);
  return {
    pending: state.pending,
    result: state.result,
    acknowledge: () =>
      cache.setQueryData<TransferState>(key, (current) =>
        current?.pending ? current : { pending: false, result: null },
      ),
    submit: async (input: BrokerBankTransfer) => {
      const current = cache.getQueryData<TransferState>(key);
      if (
        current?.pending ||
        current?.result?.outcome === "unknown" ||
        input.sessionId !== sessionId
      )
        return;
      cache.setQueryData<TransferState>(key, { pending: true, result: null });
      const signal = life.current.signal;
      let dispatched = false;
      try {
        const response = await sequenceBroker(signal, () => {
          dispatched = true;
          return brokerService.bankTransfer(input);
        });
        cache.setQueryData<TransferState>(key, { pending: false, result: response });
      } catch {
        cache.setQueryData<TransferState>(key, {
          pending: false,
          result: {
            sessionId,
            clientRequestId: input.clientRequestId,
            receivedAt: Date.now(),
            serialNo: null,
            outcome: dispatched ? "unknown" : "rejected",
            message: dispatched
              ? "转账结果未确认，请查询转账流水或在国金证券核对，勿重复提交。"
              : "组件已关闭，转账未发送。",
          },
        });
      } finally {
        input.password = "";
      }
    },
  };
}
