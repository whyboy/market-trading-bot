import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import type { WidgetProps } from "../../../../shared/components/types";
import { brokerAccountStatusOptions } from "../../../../shared/query/brokerAccount";
import { LoginPrompt } from "../../../../shared/components/status/LoginPrompt";
import { useSettingsDialogActions } from "../../../../shared/components/settings/SettingsDialogContext";
import tableStyles from "../../../../shared/components/table/ListTable.module.css";
import { LIST_HEADER_HEIGHT } from "../../../../shared/components/table/layout";
import { parseAccountDetailsSettings } from "../model/settings";
import { accountDetailsPreview } from "./previewSettings";
import { AccountDetails } from "./AccountDetails";
import styles from "./AccountDetails.module.css";
export function AccountDetailsWidget({ instance }: WidgetProps) {
  const settings =
    accountDetailsPreview.usePreview(instance.id) ?? parseAccountDetailsSettings(instance.settings);
  const account = useQuery(brokerAccountStatusOptions);
  const dialogs = useSettingsDialogActions();
  const sessionId =
    !account.error && account.data?.phase === "ready" ? account.data.sessionId : null;
  return (
    <section
      aria-label="账户详情组件"
      className={`${styles.root} ${tableStyles.widget}`}
      style={
        {
          "--query-scale": settings.scalePercent / 100,
          "--sector-list-scale": settings.scalePercent / 100,
          "--table-header-size": `${LIST_HEADER_HEIGHT}px`,
        } as CSSProperties
      }
    >
      {sessionId ? (
        <AccountDetails key={sessionId} sessionId={sessionId} />
      ) : (
        <LoginPrompt onLogin={() => dialogs.open({ kind: "account", section: "guojin" })} />
      )}
    </section>
  );
}
