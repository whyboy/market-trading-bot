import type { BrokerSubmitOrder } from "@shared/contracts/broker-trading";
import { ConfirmationDialog } from "../../../../shared/components/confirmation/ConfirmationDialog";

export function OrderConfirmation({
  request,
  name,
  anchor,
  pending,
  onClose,
  onConfirm,
}: {
  request: BrokerSubmitOrder;
  name: string;
  anchor: HTMLButtonElement;
  pending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const side = request.side === "buy" ? "买入" : "卖出";
  return (
    <ConfirmationDialog
      label="委托确认"
      anchor={anchor}
      pending={pending}
      onClose={onClose}
      sections={[
        {
          key: request.clientRequestId,
          fields: [
            {
              label: "委托类型",
              value: `限价${side}`,
            },
            { label: "委托账号", value: request.stockAccount },
            { label: "证券代码", value: request.stockCode },
            { label: "证券名称", value: name || request.stockCode },
            { label: "委托价格", value: request.price },
            { label: "委托数量", value: request.quantity },
          ],
        },
      ]}
      prompt={`确认${side}该证券？`}
      actions={[
        { label: "取消", dismiss: true, onClick: onClose },
        {
          label: pending ? "提交中…" : side,
          tone: request.side === "buy" ? "positive" : "negative",
          onClick: onConfirm,
        },
      ]}
    />
  );
}
