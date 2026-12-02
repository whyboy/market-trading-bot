import { useBrokerRefresh } from "../../../../shared/query/useBrokerRefresh";
import { BrokerRefreshButton } from "../../../../shared/components/broker/BrokerRefreshButton";
import controls from "../../../../shared/components/broker/BrokerControls.module.css";
import { marketDate } from "@shared/domain/tradingTime";
import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { ListStatus } from "../../../../shared/components/table/ListStatus";
import { TableToolbar } from "../../../../shared/components/table/TableToolbar";
import { BrokerAccountMenu } from "../../../../control/login";
import { useQueryFunds, usePositionSummary } from "../data/queries";
import { formatRecord, profitPercentage } from "../../../../shared/components/broker/format";
import { ProfitValue } from "../../../../shared/components/broker/ProfitValue";
import scrollbarStyles from "../../../../shared/components/scrollbar/Scrollbar.module.css";
import styles from "./AccountDetails.module.css";

export function AccountDetails({ sessionId }: { sessionId: string }) {
  const funds = useQueryFunds(sessionId, true);
  const summary = usePositionSummary(sessionId, true);
  const refresh = useBrokerRefresh(sessionId, [
    ["broker-query-funds", sessionId],
    ["broker-holdings", sessionId],
  ]);
  const [hidden, setHidden] = useState(false);
  const [basis, setBasis] = useState<{
    sessionId: string;
    fundsAt: number;
    assets: string;
    profit: string;
    date: string;
  } | null>(null);
  if (
    funds.data &&
    !funds.isFetching &&
    !summary.isFetching &&
    summary.data?.todayProfit != null &&
    (!basis || basis.sessionId !== sessionId || basis.fundsAt !== funds.data.receivedAt)
  )
    setBasis({
      sessionId,
      fundsAt: funds.data.receivedAt,
      assets: funds.data.totalAssets,
      profit: summary.data.todayProfit,
      date: marketDate(funds.data.receivedAt),
    });
  const currentBasis =
    basis?.sessionId === sessionId && basis.date === marketDate(summary.data?.receivedAt)
      ? basis
      : null;
  const rows = [
    { label: "可用资金", value: funds.data?.availableCash },
    { label: "可取资金", value: funds.data?.withdrawableCash },
    { label: "总资产", value: funds.data?.totalAssets },
    { label: "持仓市值", value: summary.data?.marketValue },
    {
      label: "今日盈亏",
      value: summary.data?.todayProfit,
      rate: profitPercentage(summary.data?.todayProfit, currentBasis?.assets, currentBasis?.profit),
      hint: "参考收益率：今日盈亏 ÷ 最近资金更新时确定的基数，未调整当日出入金",
    },
    {
      label: "持仓盈亏",
      value: summary.data?.holdingProfit,
      rate: profitPercentage(summary.data?.holdingProfit, summary.data?.marketValue),
      hint: "持仓盈亏 ÷（持仓市值 − 持仓盈亏）",
    },
  ];
  return (
    <aside
      className={styles.accountDetails}
      aria-label="账户详情"
      aria-busy={funds.isFetching || summary.isFetching}
    >
      <TableToolbar>
        <BrokerAccountMenu />
        <button
          type="button"
          className={controls.iconButton}
          aria-label={hidden ? "显示账户详情" : "隐藏账户详情"}
          aria-pressed={hidden}
          onClick={() => setHidden(!hidden)}
        >
          {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        <BrokerRefreshButton label="刷新账户详情" busy={refresh.busy} onRefresh={refresh.refresh} />
      </TableToolbar>
      <ListStatus errors={[funds.error?.message, summary.error?.message]} />
      <dl className={scrollbarStyles.viewport}>
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd data-tooltip={hidden ? undefined : row.hint}>
              {hidden ? (
                "****"
              ) : "rate" in row ? (
                <ProfitValue value={row.value} rate={row.rate} />
              ) : (
                formatRecord(row.value, "money")
              )}
            </dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
