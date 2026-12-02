import { engineCommandSchema, type EngineEvent } from "@shared/contracts/backend-operations";
import { BrokerService } from "./features/yjb/trading/service";
import { bindTradingApi } from "../core/trading-api";
import { BrokerFailure, BrokerRejection } from "./providers/yjb";

export function installEngine(emit: (event: EngineEvent) => void, broker = new BrokerService()) {
  const { api, execute } = bindTradingApi(broker);
  const pending = new Map<string, AbortController>();

  broker.onHoldingsChanged = (event) => {
    emit({ type: "engine-broker-holdings", event });
  };
  broker.onDataChanged = (event) => {
    emit({ type: "engine-broker-changed", event });
  };
  broker.onTradeFilled = (event) => {
    emit({ type: "engine-broker-filled", event });
  };

  const receive = (raw: unknown) => {
    const parsed = engineCommandSchema.safeParse(raw);
    if (!parsed.success) return;
    const command = parsed.data;
    if (command.type === "engine-cancel") {
      pending.get(command.id)?.abort();
      pending.delete(command.id);
      return;
    }
    if (command.type === "engine-broker-demand") {
      broker.setHoldingsDemand(command.owner, command.holdings ? command.sessionId : null);
      broker.setTradeDemand(command.owner, command.sessionId);
      return;
    }

    const controller = new AbortController();
    pending.set(command.id, controller);

    void (async () => {
      try {
        let value: unknown;
        if (command.request.operation === "broker-idle-lock") {
          value = api.setIdleLock(command.request.sessionId, command.request.enabled);
        } else {
          value = await execute(
            command.request.request,
            command.request.deviceId,
            controller.signal,
          );
        }
        emit({ type: "engine-response", id: command.id, success: true, value });
      } catch (error) {
        const cancelled = controller.signal.aborted;
        const message = error instanceof Error ? error.message : "券商请求失败。";
        emit({
          type: "engine-response",
          id: command.id,
          success: false,
          cancelled,
          error: message,
          outcomeUnknown: error instanceof BrokerFailure ? error.outcomeUnknown : false,
          authenticationRejected: error instanceof BrokerRejection,
        });
      } finally {
        pending.delete(command.id);
      }
    })();
  };

  return {
    receive,
    dispose: () => api.logout(),
  };
}
