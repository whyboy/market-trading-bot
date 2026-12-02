import type { BrokerQueryKeysListener } from "../../../../shared/query/useBrokerRefresh";
import { formatRecord } from "../../../../shared/components/broker/format";
import type { ColumnPreferences } from "../../../../shared/components/settings/CategorizedColumnSettings";
import { useCallback, useEffect, useState } from "react";
import {
  brokerBankTransferSchema,
  type BrokerBankCards,
  type BrokerBankTransfer,
} from "@shared/contracts/broker-query";
import { SettingsSelect } from "../../../../shared/components/settings";
import { useBankCards, useBankFunds } from "../data/queries";
import { useBankTransfer } from "../data/useBankTransfer";
import { useBankBalance } from "../data/useBankBalance";
import { currencies, type QueryDateCache } from "../model/records";
import type { QueryColumnLayout } from "../model/columns";
import { RecordList } from "./RecordList";
import { ScrollableTabs } from "../../../../shared/components/table/ScrollableTabs";
import { TableToolbar } from "../../../../shared/components/table/TableToolbar";
import styles from "./OrderQuery.module.css";

type BankTab = "bankToBroker" | "brokerToBank" | "records" | "cards";
export function BankPanel({
  onQueryKeysChange,
  columnLayout,
  columnPreferences,
  dateCache,
  sessionId,
  scalePercent,
  visible,
}: {
  onQueryKeysChange?: BrokerQueryKeysListener;
  columnLayout?: QueryColumnLayout;
  columnPreferences?: ColumnPreferences<string>;
  dateCache?: QueryDateCache;
  sessionId: string;
  scalePercent: number;
  visible: boolean;
}) {
  const query = useBankCards(sessionId);
  const [tab, setTab] = useState<BankTab>("bankToBroker");
  const [selected, setSelected] = useState("");
  const cards = query.data?.cards ?? [];
  const card =
    cards.find((item) => item.id === selected) ?? cards.find((item) => item.primary) ?? cards[0];
  const cardId = card?.id;
  const recordsKeys = useCallback<BrokerQueryKeysListener>(
    (keys) => {
      onQueryKeysChange?.([["broker-bank-cards", sessionId], ...keys]);
    },
    [sessionId, onQueryKeysChange],
  );
  useEffect(() => {
    if (tab === "records") return;
    onQueryKeysChange?.([
      ["broker-bank-cards", sessionId],
      ...(tab === "brokerToBank" && cardId && !query.error
        ? [["broker-bank-funds", sessionId, cardId]]
        : []),
    ]);
  }, [sessionId, tab, cardId, query.error, onQueryKeysChange]);
  const cardSelect = (
    <SettingsSelect
      label="银行卡"
      size="small"
      variant={tab === "records" ? "toolbar" : "default"}
      className={styles.bankCard}
      menuMinWidth={360}
      menuLayout="fit"
      value={card?.id ?? ""}
      disabled={!query.data || !!query.error}
      options={
        cards.length
          ? cards.map((item) => ({
              value: item.id,
              label: `${item.bankName} ${item.accountMasked}${item.primary ? "（主）" : ""} · ${currencies.find((currency) => currency.value === item.currency)?.label}`,
            }))
          : [{ value: "", label: "-" }]
      }
      onChange={setSelected}
    />
  );
  return (
    <div className={styles.bank}>
      <TableToolbar>
        <ScrollableTabs
          label="银证转账功能"
          value={tab}
          onChange={setTab}
          options={[
            { value: "bankToBroker", label: "银行转证券" },
            { value: "brokerToBank", label: "证券转银行" },
            { value: "records", label: "转账流水" },
            { value: "cards", label: "我的银行卡" },
          ]}
        />
      </TableToolbar>
      {tab !== "records" && <div className={styles.filters}>{cardSelect}</div>}
      {query.error && (
        <p role="alert" className={styles.error}>
          {query.error.message}
        </p>
      )}
      {query.data && !query.error && !cards.length && <div className="component-state">-</div>}
      {tab === "records" ? (
        <RecordList
          onQueryKeysChange={recordsKeys}
          columnLayout={columnLayout}
          columnPreferences={columnPreferences}
          dateCache={dateCache}
          sessionId={sessionId}
          kind="bankTransfers"
          cardId={query.error ? null : cardId}
          scalePercent={scalePercent}
          visible={visible}
          filterPrefix={cardSelect}
        />
      ) : tab === "cards" ? (
        <div className={styles.cardList}>
          {cards.map((item) => (
            <article key={item.id}>
              <strong>
                {item.bankName} {item.primary ? "主银行卡" : ""}
              </strong>
              <span>{item.accountMasked}</span>
              <span>{item.transferHours || "-"}</span>
            </article>
          ))}
        </div>
      ) : (
        card &&
        !query.error && (
          <TransferForm
            key={`${sessionId}:${card.id}:${tab}`}
            sessionId={sessionId}
            card={card}
            direction={tab}
          />
        )
      )}
    </div>
  );
}
function TransferForm({
  sessionId,
  card,
  direction,
}: {
  sessionId: string;
  card: BrokerBankCards["cards"][number];
  direction: "bankToBroker" | "brokerToBank";
}) {
  const [amount, setAmount] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState<BrokerBankTransfer | null>(null);
  const transfer = useBankTransfer(sessionId);
  const needsPassword = direction === "bankToBroker" ? card.depositPassword : card.withdrawPassword;
  const passwordLabel =
    direction === "bankToBroker" ? card.depositPasswordLabel : card.withdrawPasswordLabel;
  const locked = transfer.pending || transfer.result?.outcome === "unknown";
  const unavailable =
    (direction === "bankToBroker" ? card.transferUnavailableReason : null) ||
    (needsPassword === "unsupported" ? "该银行的密码规则尚未确认。" : null);
  const currency = currencies.find((item) => item.value === card.currency)?.label ?? card.currency;
  const title = direction === "bankToBroker" ? "银行转证券" : "证券转银行";
  return (
    <div className={styles.transfer}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (unavailable || locked) return;
          const parsed = brokerBankTransferSchema.safeParse({
            sessionId,
            clientRequestId: crypto.randomUUID(),
            cardId: card.id,
            direction,
            amount,
            password,
            confirmed: true,
          });
          if (!parsed.success || (needsPassword !== "none" && !password)) {
            setError("请填写有效金额及所需密码。");
            return;
          }
          setError(null);
          setIntent(parsed.data);
        }}
      >
        <label>
          {direction === "bankToBroker" ? "转入金额" : "转出金额"}
          <input
            aria-label="转账金额"
            inputMode="decimal"
            value={amount}
            disabled={locked || !!intent}
            onChange={(event) => setAmount(event.target.value)}
            placeholder="请输入金额"
          />
          <span>{currency}</span>
        </label>
        {needsPassword !== "none" && !unavailable && (
          <label>
            {passwordLabel}
            <input
              type="password"
              autoComplete="off"
              aria-label={passwordLabel}
              value={password}
              disabled={locked || !!intent}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
        )}
        {direction === "brokerToBank" && (
          <WithdrawableFunds sessionId={sessionId} cardId={card.id} />
        )}
        {direction === "bankToBroker" && (
          <BankBalance sessionId={sessionId} card={card} disabled={locked || !!intent} />
        )}
        <button
          type="submit"
          className="button-primary"
          disabled={!!unavailable || locked || !!intent}
        >
          立即转账
        </button>
        <p className={styles.hint}>转账时间：{card.transferHours}</p>
        {unavailable && (
          <p className={styles.notice} role="status">
            {unavailable}
          </p>
        )}
      </form>
      {error && (
        <p role="alert" className={styles.error}>
          {error}
        </p>
      )}
      {intent && (
        <section className={styles.confirm} aria-label="确认银证转账">
          <strong>确认{title}</strong>
          <p>
            {card.bankName} {card.accountMasked}
          </p>
          <p>
            {formatRecord(intent.amount, "money")} {currency}
          </p>
          <button
            type="button"
            className="button-secondary"
            disabled={transfer.pending}
            onClick={() => {
              intent.password = "";
              setIntent(null);
            }}
          >
            返回修改
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={!!unavailable || transfer.pending}
            onClick={async () => {
              setPassword("");
              await transfer.submit(intent);
              setAmount("");
              setIntent(null);
            }}
          >
            确认提交转账
          </button>
        </section>
      )}
      {transfer.result && (
        <section className={styles.notice} role="status">
          <strong>上次转账结果</strong>
          <p>{transfer.result.message}</p>
          {transfer.result.serialNo && <p>流水号：{transfer.result.serialNo}</p>}
          {transfer.result.outcome === "unknown" && (
            <button type="button" className="button-secondary" onClick={transfer.acknowledge}>
              已核对转账流水
            </button>
          )}
        </section>
      )}
    </div>
  );
}
function WithdrawableFunds({ sessionId, cardId }: { sessionId: string; cardId: string }) {
  const funds = useBankFunds(sessionId, cardId);
  return (
    <p>
      证券可取资金：{formatRecord(funds.data?.withdrawableCash, "money")}
      {funds.error && <span role="alert"> · {funds.error.message}</span>}
    </p>
  );
}

function BankBalance({
  sessionId,
  card,
  disabled,
}: {
  sessionId: string;
  card: BrokerBankCards["cards"][number];
  disabled: boolean;
}) {
  const balance = useBankBalance(sessionId, card.id);
  const [password, setPassword] = useState("");
  const [expanded, setExpanded] = useState(false);
  const needsPassword = card.queryPassword !== "none";
  return (
    <div>
      <p>
        银行卡余额：{formatRecord(balance.result?.balance, "money")}{" "}
        <button
          type="button"
          className={styles.link}
          disabled={disabled || balance.pending || !!card.queryUnavailableReason}
          onClick={() => {
            if (needsPassword) setExpanded(true);
            else void balance.query("");
          }}
        >
          {balance.pending ? "查询中…" : "点击查询"}
        </button>
      </p>
      {expanded && needsPassword && (
        <label>
          {card.queryPasswordLabel}
          <input
            type="password"
            autoComplete="off"
            value={password}
            aria-label={card.queryPasswordLabel}
            disabled={disabled || balance.pending}
            onChange={(event) => setPassword(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (password && !disabled && !balance.pending) {
                  void balance.query(password);
                  setPassword("");
                  setExpanded(false);
                }
              }
            }}
          />
          <button
            type="button"
            className="button-secondary"
            disabled={disabled || balance.pending || !password}
            onClick={() => {
              void balance.query(password);
              setPassword("");
              setExpanded(false);
            }}
          >
            查询余额
          </button>
        </label>
      )}
      {card.queryUnavailableReason && <p className={styles.hint}>{card.queryUnavailableReason}</p>}
      {balance.error && (
        <p role="alert" className={styles.error}>
          {balance.error}
        </p>
      )}
    </div>
  );
}
