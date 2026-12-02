import { useState, type FormEvent } from "react";
import { ArrowRight } from "lucide-react";
import type { BrokerAccountStatus } from "@shared/contracts/broker-account";
import {
  AccountAlert,
  AccountCard,
  PendingAccountForm,
  AccountPreferences,
  AccountHeader,
  AccountIdentity,
  AccountMetaList,
  AccountSignedInActions,
  accountStyles,
} from "../../../shared/components/account";
import filterStyles from "../../../shared/components/table/StockFilterFields.module.css";
import { useBrokerAccount } from "../data/useBrokerAccount";
import { PasswordField } from "./PasswordField";

type Account = ReturnType<typeof useBrokerAccount>;

export function BrokerAccountPanel() {
  const account = useBrokerAccount();
  if (account.status.isPending)
    return <PendingAccountForm brand="国金证券" accountLabel="资金账号" />;
  if (account.status.isError || !account.status.data)
    return (
      <AccountCard label="账户状态">
        <AccountAlert
          tone="error"
          action={
            <button
              type="button"
              className={accountStyles.textBtn}
              onClick={() => void account.status.refetch()}
            >
              重试
            </button>
          }
        >
          券商登录状态暂时无法确认。{account.status.error?.message}
        </AccountAlert>
      </AccountCard>
    );
  return <Panel account={account} status={account.status.data} />;
}

function Panel({ account, status }: { account: Account; status: BrokerAccountStatus }) {
  const [switching, setSwitching] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState("");
  const busy = account.pending || status.busy || status.phase === "authenticating";
  const signedIn = status.phase === "ready" && !switching;
  const error = account.error || account.status.error?.message || status.message;
  return (
    <AccountCard
      busyMessage={busy ? (account.pendingMessage ?? "正在同步账户状态…") : undefined}
      label={signedIn ? "国金证券账户" : switching ? "切换账户" : "普通交易登录"}
    >
      <AccountHeader
        brand="国金证券"
        compact={signedIn}
        onBack={!signedIn && switching ? () => setSwitching(false) : undefined}
        backDisabled={busy}
      />
      {signedIn ? (
        <>
          <AccountIdentity
            account={status.accountMasked}
            tone="ready"
            statusLabel="已登录 · 交易已连接"
          />
          <AccountMetaList
            items={[
              { label: "营业机构", value: status.companyName || "未提供" },
              {
                label: "60分钟未操作锁定",
                value: (
                  <button
                    type="button"
                    role="switch"
                    className={filterStyles.switch}
                    aria-label="60分钟未操作锁定"
                    aria-checked={status.idleLockEnabled}
                    disabled={account.pending || status.busy}
                    onClick={() => {
                      if (!account.pending && !status.busy)
                        void account.preferences({
                          rememberPassword: status.rememberPassword,
                          keepSignedIn: status.keepSignedIn,
                          idleLockEnabled: !status.idleLockEnabled,
                        });
                    }}
                  >
                    <span />
                  </button>
                ),
              },
            ]}
          />
          {error ? <AccountAlert tone="error">{error}</AccountAlert> : null}
          <AccountSignedInActions
            switchLabel="切换账户"
            accounts={status.knownAccounts}
            currentAccount={status.account}
            onSwitch={(candidate) => {
              setSelectedAccount(candidate);
              setSwitching(true);
            }}
            switchDisabled={busy}
            onLogout={() => void account.logout()}
            logoutDisabled={account.pending}
          />
        </>
      ) : (
        <>
          <LoginForm
            key={String(switching)}
            account={account}
            status={status}
            busy={busy}
            switching={switching}
            selectedAccount={selectedAccount}
            error={error}
            onSuccess={() => setSwitching(false)}
          />
          {status.phase === "authenticating" && (
            <button
              type="button"
              className={`${accountStyles.textBtn} ${accountStyles.fullWidthLink}`}
              onClick={() => void account.logout()}
            >
              取消登录
            </button>
          )}
        </>
      )}
    </AccountCard>
  );
}

function LoginForm({
  account,
  status,
  busy,
  switching,
  selectedAccount,
  error,
  onSuccess,
}: {
  account: Account;
  status: BrokerAccountStatus;
  busy: boolean;
  switching: boolean;
  selectedAccount: string;
  error?: string | null;
  onSuccess: () => void;
}) {
  const [number, setNumber] = useState(switching ? selectedAccount : status.account);
  const [password, setPassword] = useState("");
  const [edited, setEdited] = useState(false);
  const saved =
    status.hasSavedPassword &&
    status.rememberPassword &&
    number.trim() === status.account &&
    !edited;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const input = { account: number, password: saved ? "" : password };
    setPassword("");
    setEdited(false);
    void account
      .login(input)
      .then((success) => {
        if (success) onSuccess();
      })
      .finally(() => {
        input.password = "";
      });
  };
  return (
    <form onSubmit={submit}>
      <fieldset className={accountStyles.fields} disabled={busy}>
        <div className={accountStyles.field}>
          <label className={accountStyles.srOnly} htmlFor="broker-fund-account">
            资金账号
          </label>
          <input
            id="broker-fund-account"
            className={accountStyles.input}
            name="fund-account"
            autoComplete="username"
            inputMode="numeric"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="none"
            enterKeyHint="next"
            value={number}
            required
            pattern="\s*[0-9]{4,32}\s*"
            maxLength={32}
            placeholder="请输入资金账号"
            onChange={(event) => {
              setNumber(event.target.value);
              setPassword("");
              setEdited(false);
            }}
          />
        </div>
        <PasswordField
          key={`${number}:${status.hasSavedPassword}`}
          id="broker-password"
          label="交易密码"
          phone={number.trim()}
          saved={saved}
          savedLength={status.savedPasswordLength}
          password={password}
          reveal={account.revealPassword}
          onChange={(value) => {
            setEdited(true);
            setPassword(value);
          }}
        />
        <AccountPreferences
          rememberPassword={status.rememberPassword}
          keepSignedIn={status.keepSignedIn}
          disabled={busy}
          onRememberPasswordChange={(rememberPassword) =>
            void account.preferences({
              rememberPassword,
              keepSignedIn: status.keepSignedIn,
              idleLockEnabled: status.idleLockEnabled,
            })
          }
          onKeepSignedInChange={(keepSignedIn) =>
            void account.preferences({
              rememberPassword: status.rememberPassword,
              keepSignedIn,
              idleLockEnabled: status.idleLockEnabled,
            })
          }
        />
        {error ? <AccountAlert tone="error">{error}</AccountAlert> : null}
        <button type="submit" className={accountStyles.primaryBtn}>
          <>
            登录
            <ArrowRight size={16} aria-hidden="true" />
          </>
        </button>
      </fieldset>
    </form>
  );
}
