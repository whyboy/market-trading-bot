import { RefreshCw } from "lucide-react";
import styles from "./BrokerControls.module.css";
export function BrokerRefreshButton({
  label,
  busy,
  onRefresh,
}: {
  label: string;
  busy: boolean;
  onRefresh: () => Promise<unknown>;
}) {
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label={label}
      aria-disabled={busy}
      onClick={() => {
        if (!busy) void onRefresh();
      }}
    >
      <RefreshCw size={15} />
    </button>
  );
}
