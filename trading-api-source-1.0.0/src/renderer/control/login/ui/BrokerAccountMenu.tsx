import { useBrokerAccount } from "../data/useBrokerAccount";
import { accountHeaderLabel } from "../model/accountHeader";
import { SettingsSelect } from "../../../shared/components/settings";
import { useSettingsDialogActions } from "../../../shared/components/settings/SettingsDialogContext";
import { ListStatus } from "../../../shared/components/table/ListStatus";
import styles from "../../../shared/components/broker/BrokerControls.module.css";

export function BrokerAccountMenu() {
  const account = useBrokerAccount();
  const dialogs = useSettingsDialogActions();
  return (
    <>
      <SettingsSelect
        label="账户操作"
        size="small"
        variant="toolbar"
        className={styles.accountSelect}
        displayLabel={`${accountHeaderLabel(account.status.data)} ${account.status.data?.accountMasked || "-"}`}
        value=""
        options={[
          { value: "manage", label: "账户管理" },
          { value: "logout", label: "退出登录" },
          { value: "switch", label: "切换账户" },
        ]}
        disabled={account.pending}
        onChange={async (value) => {
          if (value === "manage") {
            dialogs.open({ kind: "account", section: "guojin" });
            return;
          }
          await account.logout();
        }}
      />
      <ListStatus errors={[account.error]} />
    </>
  );
}
