import { accountOperationLabels, type AccountOperation } from "./accountOperation";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  BrokerAccountLogin,
  BrokerAccountStatus,
  BrokerPreferences,
} from "@shared/contracts/broker-account";
import { brokerAccountService } from "../../../shared/services/broker-account";
import { brokerAccountStatusOptions } from "../../../shared/query/brokerAccount";

const { queryKey } = brokerAccountStatusOptions;
export function useBrokerAccount() {
  const client = useQueryClient();
  const status = useQuery(brokerAccountStatusOptions);
  const [pendingAction, setPendingAction] = useState<AccountOperation>();
  const pending = pendingAction !== undefined;
  const pendingMessage = pendingAction ? accountOperationLabels[pendingAction] : undefined;
  const [error, setError] = useState<string>();
  const running = useRef(false),
    mounted = useRef(true);
  const operationRevision = useRef(0);
  const identity = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const next = status.data?.sessionId;
    if (identity.current !== undefined && next !== identity.current)
      client.removeQueries({
        predicate: (query) =>
          ["broker-funds", "broker-positions"].includes(String(query.queryKey[0])) &&
          query.queryKey[1] !== next,
      });
    identity.current = next;
  }, [client, status.data?.sessionId]);
  const run = async (
    operation: () => Promise<BrokerAccountStatus>,
    interrupt = false,
    action: AccountOperation = "login",
  ) => {
    if (running.current && !interrupt) return;
    const revision = ++operationRevision.current;
    running.current = true;
    setPendingAction(action);
    setError(undefined);
    try {
      const value = await operation();
      if (revision !== operationRevision.current) return false;
      await client.cancelQueries({ queryKey, exact: true });
      if (revision !== operationRevision.current) return false;
      if (client.getQueryCache().find({ queryKey, exact: true })?.getObserversCount())
        client.setQueryData(queryKey, value);
      return true;
    } catch (cause) {
      if (mounted.current && revision === operationRevision.current)
        setError(cause instanceof Error ? cause.message : "券商账户操作未完成。");
      return false;
    } finally {
      if (revision === operationRevision.current) {
        running.current = false;
        if (mounted.current) {
          setPendingAction(undefined);
        }
        void client.invalidateQueries({ queryKey });
      }
    }
  };
  return {
    status,
    pending,
    pendingMessage,
    error,
    login: (input: BrokerAccountLogin) => run(() => brokerAccountService.login(input)),
    logout: () => run(brokerAccountService.logout, true, "logout"),
    preferences: (value: BrokerPreferences) =>
      run(() => brokerAccountService.preferences(value), false, "preferences"),
    revealPassword: brokerAccountService.revealPassword,
  };
}
