import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Info,
  Loader2,
  LogOut,
  RefreshCw,
  UserRound,
} from "lucide-react";
import { SettingsSelect } from "../settings/SettingsSelect";
import { SettingsCheckbox } from "../settings/SettingsCheckbox";
import styles from "./AccountView.module.css";

export type AccountStatusTone = "ready" | "warning" | "danger" | "neutral";

export interface AccountMetaItem {
  label: string;
  value: ReactNode;
}

export interface AccountModeOption<Value extends string> {
  value: Value;
  label: string;
}

/** 居中对齐的账户页面主容器，自动置于视图视觉重心。 */
export function AccountCard({
  label,
  className,
  footer,
  busyMessage,
  children,
}: {
  label: string;
  className?: string;
  footer?: ReactNode;
  busyMessage?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`${styles.card} ${className ?? ""}`}
      aria-label={label}
      aria-busy={Boolean(busyMessage)}
    >
      <div className={styles.main}>{children}</div>
      <AccountOperationStatus message={busyMessage} />
      {footer}
    </section>
  );
}

/** 固定留位，短请求不闪出提示；结束后立即清理，不延长操作锁。 */
function useDelayedOperationMessage(message?: string) {
  const [shown, setShown] = useState<string>();
  useEffect(() => {
    setShown(undefined);
    if (!message) return;
    const timer = setTimeout(() => setShown(message), 200);
    return () => clearTimeout(timer);
  }, [message]);
  return message && shown === message ? message : undefined;
}

export function AccountOperationStatus({ message }: { message?: string }) {
  const shown = useDelayedOperationMessage(message);
  return (
    <div className={styles.operationStatus} role="status" aria-live="polite">
      {shown ? (
        <>
          <Loader2 size={13} className={styles.spin} aria-hidden="true" />
          <span>{message}</span>
        </>
      ) : null}
    </div>
  );
}

/** 账户状态未返回时先显示账户控件，提交必须等到状态确认。 */
export function PendingAccountForm({
  brand,
  accountLabel = "手机号",
  credentialLabel = "密码",
}: {
  brand: string;
  accountLabel?: string;
  credentialLabel?: string;
}) {
  return (
    <AccountCard label="账户状态">
      <AccountHeader brand={brand} />
      <fieldset className={styles.fields} disabled aria-busy="true" aria-label={brand + "登录"}>
        <input
          className={styles.input}
          aria-label={accountLabel}
          placeholder={accountLabel}
          disabled
        />
        <input
          className={styles.input}
          aria-label={credentialLabel}
          placeholder={credentialLabel}
          disabled
        />
        <button type="button" className={styles.primaryBtn} disabled>
          登录
        </button>
      </fieldset>
    </AccountCard>
  );
}

/** 顶部居中的软件标识与软件名；切换账号时左侧提供返回动作，软件名保持居中。 */
export function AccountHeader({
  icon,
  brand,
  compact = false,
  onBack,
  backDisabled = false,
  backLabel = "返回",
}: {
  icon?: ReactNode;
  brand: string;
  compact?: boolean;
  onBack?: () => void;
  backDisabled?: boolean;
  backLabel?: string;
}) {
  return (
    <header className={styles.header} data-compact={compact}>
      {onBack ? (
        <button
          type="button"
          className={`${styles.textBtn} ${styles.headerBack}`}
          disabled={backDisabled}
          onClick={onBack}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {backLabel}
        </button>
      ) : null}
      <div className={styles.brandCluster}>
        <span className={styles.iconBox} aria-hidden="true">
          {icon ?? <UserRound size={18} strokeWidth={1.6} />}
        </span>
        {compact ? (
          <span className={styles.brandName}>{brand}</span>
        ) : (
          <h2 className={styles.brandName}>{brand}</h2>
        )}
      </div>
    </header>
  );
}

/** 已登录账号与连接状态主视觉焦点区。 */
export function AccountIdentity({
  account,
  tone,
  statusLabel,
  busy = false,
}: {
  account: ReactNode;
  tone: AccountStatusTone;
  statusLabel: string;
  busy?: boolean;
}) {
  return (
    <div className={styles.identityHero}>
      <h2 className={styles.accountId}>{account}</h2>
      <AccountStatusBadge tone={tone} label={statusLabel} busy={busy} compact />
    </div>
  );
}

/** 带统一外框、内部无分割边框的二分登录方式切换控件，复用公共悬浮、选中与按压反馈色。 */
export function AccountModeTabs<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: Value;
  options: readonly AccountModeOption<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <div className={styles.modeTabs} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={styles.modeTab}
          aria-pressed={option.value === value}
          disabled={disabled}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 无外框的语义化连接与认证状态行。 */
export function AccountStatusBadge({
  tone,
  label,
  busy = false,
  compact = false,
}: {
  tone: AccountStatusTone;
  label: string;
  busy?: boolean;
  compact?: boolean;
}) {
  const line = (
    <p className={styles.statusLine} role="status" data-tone={tone}>
      {busy ? (
        <Loader2 size={13} className={styles.spin} aria-hidden="true" />
      ) : tone === "ready" ? (
        <Check size={13} strokeWidth={2.2} aria-hidden="true" />
      ) : tone === "danger" ? (
        <AlertCircle size={13} aria-hidden="true" />
      ) : (
        <span className={styles.statusDot} aria-hidden="true" />
      )}
      <span>{label}</span>
    </p>
  );
  if (compact) return line;
  return <div className={styles.identityHero}>{line}</div>;
}

/** 细分隔线组织的账户摘要键值列表。 */
export function AccountMetaList({ items }: { items: readonly AccountMetaItem[] }) {
  if (!items.length) return null;
  return (
    <dl className={styles.metaList}>
      {items.map((item) => (
        <div key={item.label} className={styles.metaRow}>
          <dt className={styles.metaLabel}>{item.label}</dt>
          <dd className={styles.metaValue}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AccountMarketSummary({
  connection,
  node = "未提供",
}: {
  connection: string;
  node?: string;
}) {
  return (
    <AccountMetaList
      items={[
        { label: "沪深行情", value: connection },
        { label: "连接节点", value: node },
      ]}
    />
  );
}

/** 各来源只提供实际支持的偏好，位置与尺寸由公共表单统一。 */
export function AccountPreferences({
  rememberPassword,
  keepSignedIn,
  disabled = false,
  onRememberPasswordChange,
  onKeepSignedInChange,
}: {
  rememberPassword?: boolean;
  keepSignedIn: boolean;
  disabled?: boolean;
  onRememberPasswordChange?: (checked: boolean) => void;
  onKeepSignedInChange: (checked: boolean) => void;
}) {
  return (
    <div className={styles.preferences}>
      {rememberPassword !== undefined && onRememberPasswordChange ? (
        <SettingsCheckbox
          className={styles.preferenceCheckbox}
          label="记住密码"
          checked={rememberPassword}
          disabled={disabled}
          onChange={onRememberPasswordChange}
        />
      ) : null}
      <SettingsCheckbox
        className={styles.preferenceCheckbox}
        label="保持登录"
        checked={keepSignedIn}
        disabled={disabled}
        onChange={onKeepSignedInChange}
      />
    </div>
  );
}

/** 支持密码显隐切换与已保存密码按需揭示的统一密码输入框。 */
export function AccountPasswordInput({
  id = "account-password",
  name = "password",
  label = "密码",
  password,
  saved = false,
  savedLength,
  placeholder,
  autoComplete,
  enterKeyHint = "done",
  onChange,
  onReveal,
}: {
  id?: string;
  name?: string;
  label?: string;
  password: string;
  saved?: boolean;
  savedLength?: number;
  placeholder?: string;
  autoComplete?: string;
  enterKeyHint?: "done" | "next" | "go";
  onChange: (value: string) => void;
  onReveal?: () => Promise<string>;
}) {
  const [visible, setVisible] = useState(false);
  const [remembered, setRemembered] = useState("");
  const [pending, setPending] = useState(false);
  const revealMessage = useDelayedOperationMessage(pending ? "正在读取已保存密码…" : undefined);
  const [error, setError] = useState<string>();
  const generation = useRef(0);

  useEffect(
    () => () => {
      generation.current += 1;
    },
    [],
  );

  useLayoutEffect(() => {
    generation.current += 1;
    setVisible(false);
    setRemembered("");
    setPending(false);
    setError(undefined);
  }, [saved]);

  const hide = () => {
    generation.current += 1;
    setVisible(false);
    setRemembered("");
    setPending(false);
  };

  const toggle = async () => {
    if (pending) return;
    if (visible) {
      hide();
      return;
    }
    if (!saved || !onReveal) {
      setVisible(true);
      return;
    }
    const current = ++generation.current;
    setPending(true);
    setError(undefined);
    try {
      const value = await onReveal();
      if (generation.current === current) {
        setRemembered(value);
        setVisible(true);
      }
    } catch (cause) {
      if (generation.current === current)
        setError(cause instanceof Error ? cause.message : "无法读取已保存密码。");
    } finally {
      if (generation.current === current) setPending(false);
    }
  };

  const maskLength = savedLength && savedLength > 0 ? savedLength : 8;

  return (
    <div className={styles.field}>
      <label className={styles.srOnly} htmlFor={id}>
        {label}
      </label>
      <div
        className={styles.passwordWrap}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) hide();
        }}
      >
        <input
          id={id}
          name={name}
          className={styles.input}
          type={visible ? "text" : "password"}
          data-saved={saved && !visible ? "true" : undefined}
          autoComplete={autoComplete ?? (saved ? "off" : "current-password")}
          enterKeyHint={enterKeyHint}
          value={saved ? remembered : password}
          placeholder={saved ? "•".repeat(maskLength) : (placeholder ?? "请输入密码")}
          required={!saved}
          onChange={(event) => {
            generation.current += 1;
            setPending(false);
            setRemembered("");
            setError(undefined);
            onChange(event.target.value);
          }}
        />
        <button
          type="button"
          className={styles.passwordToggle}
          aria-label={visible ? "隐藏密码" : "显示密码"}
          aria-pressed={visible}
          aria-busy={pending}
          onClick={() => void toggle()}
        >
          {revealMessage ? (
            <Loader2 size={16} className={styles.spin} aria-hidden="true" />
          ) : visible ? (
            <EyeOff size={16} aria-hidden="true" />
          ) : (
            <Eye size={16} aria-hidden="true" />
          )}
        </button>
      </div>
      {error ? <AccountAlert tone="error">{error}</AccountAlert> : null}
    </div>
  );
}

/** 已登录状态的操作区：可选行情重连按钮与切换账号、退出登录操作。 */
export function AccountSignedInActions({
  reconnect,
  onSwitch,
  accounts = [],
  currentAccount = "",
  switchLabel = "切换账号",
  switchDisabled = false,
  onLogout,
  logoutLabel = "退出登录",
  logoutDisabled = false,
}: {
  reconnect?: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    busy?: boolean;
  };
  onSwitch?: (account: string) => void;
  accounts?: readonly string[];
  currentAccount?: string;
  switchLabel?: string;
  switchDisabled?: boolean;
  onLogout: () => void;
  logoutLabel?: string;
  logoutDisabled?: boolean;
}) {
  return (
    <>
      {reconnect ? (
        <button
          type="button"
          className={styles.reconnectBtn}
          disabled={reconnect.disabled}
          onClick={reconnect.onClick}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {reconnect.label}
        </button>
      ) : null}
      <div className={styles.actionsGrid}>
        {onSwitch ? (
          <SettingsSelect
            label={switchLabel}
            displayLabel={switchLabel}
            value={currentAccount}
            className={styles.secondaryBtn}
            menuMinWidth={260}
            disabled={switchDisabled}
            options={[
              ...[...new Set([currentAccount, ...accounts])].filter(Boolean).map((account) => ({
                value: account,
                label: `${account}${account === currentAccount ? "（当前账号）" : ""}`,
              })),
              { value: "", label: "＋ 添加账号" },
            ]}
            onChange={(account) => {
              if (account !== currentAccount) onSwitch(account);
            }}
          />
        ) : null}
        <button
          type="button"
          className={`${styles.secondaryBtn} ${styles.dangerHover}`}
          disabled={logoutDisabled}
          onClick={onLogout}
        >
          <LogOut size={15} aria-hidden="true" />
          {logoutLabel}
        </button>
      </div>
    </>
  );
}

/** 无外框的轻量化内联错误或状态提示条。 */
export function AccountAlert({
  tone = "error",
  action,
  children,
}: {
  tone?: "error" | "info";
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.alert} data-tone={tone} role={tone === "error" ? "alert" : "status"}>
      {tone === "error" ? (
        <AlertCircle size={14} className={styles.alertIcon} aria-hidden="true" />
      ) : (
        <Info size={14} className={styles.alertIcon} aria-hidden="true" />
      )}
      <div className={styles.alertBody}>
        <span>{children}</span>
        {action}
      </div>
    </div>
  );
}
