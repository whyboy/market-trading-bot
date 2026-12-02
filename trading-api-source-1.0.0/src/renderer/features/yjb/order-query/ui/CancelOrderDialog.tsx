import type { BrokerCancelTarget } from "@shared/contracts/broker-trading";
import { ConfirmationDialog } from "../../../../shared/components/confirmation/ConfirmationDialog";

export function CancelOrderDialog({
  title,
  batch,
  targets,
  pending,
  onClose,
  onConfirm,
  onReenter,
  anchor,
}: {
  title: string;
  batch?: "buy" | "sell" | "all";
  targets: BrokerCancelTarget[];
  pending: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
  onReenter?: () => Promise<void>;
  anchor?: DOMRectReadOnly;
}) {
  if (batch)
    return (
      <ConfirmationDialog
        label={title}
        anchor={anchor}
        pending={pending}
        onClose={onClose}
        sections={[]}
        prompt={`共撤销${targets.length}笔委托单，批量撤单存在部分委托单已成交情况，请以实际撤单结果为准`}
        description="*仅支持买卖撤单，非交易业务不支持批量操作"
        actions={[
          { label: "取消", dismiss: true, onClick: onClose },
          {
            label: batch === "buy" ? "确定撤买" : batch === "sell" ? "确定撤卖" : "确定全撤",
            tone: "positive",
            onClick: onConfirm,
          },
        ]}
      />
    );
  const target = targets[0];
  return (
    <ConfirmationDialog
      label="撤单信息"
      title="撤单信息"
      stacked
      anchor={anchor}
      pending={pending}
      onClose={onClose}
      sections={targets.map((item) => ({
        key: `${item.exchangeCode}:${item.stockAccount}:${item.entrustDate}:${item.entrustNo}`,
        fields: [
          { label: "操作", value: item.side === "buy" ? "撤买入单" : "撤卖出单" },
          { label: "代码", value: item.stockCode },
          { label: "名称", value: item.stockName || item.stockCode },
          { label: "价格", value: item.price },
          { label: "数量", value: item.quantity },
        ],
      }))}
      prompt={targets.length > 1 ? `${title}，共 ${targets.length} 笔` : undefined}
      actions={[
        { label: "确认撤单", tone: "cancel", onClick: onConfirm },
        ...(target && targets.length === 1 && onReenter
          ? [
              {
                label: `撤单后继续${target.side === "buy" ? "买入" : "卖出"}`,
                tone: "cancel" as const,
                onClick: onReenter,
              },
            ]
          : []),
        { label: "取消", dismiss: true, onClick: onClose },
      ]}
    />
  );
}
