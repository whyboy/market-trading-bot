import { useQuery } from "@tanstack/react-query";
import {
  brokerFundsOptions,
  brokerHoldingsOptions,
} from "../../../../shared/query/brokerResources";
export function useQueryFunds(sessionId: string, enabled: boolean) {
  return useQuery({ ...brokerFundsOptions(sessionId), enabled });
}
export function usePositionSummary(sessionId: string, enabled: boolean) {
  return useQuery({
    ...brokerHoldingsOptions(sessionId),
    enabled,
    select: (snapshot) => snapshot.summary,
  });
}
