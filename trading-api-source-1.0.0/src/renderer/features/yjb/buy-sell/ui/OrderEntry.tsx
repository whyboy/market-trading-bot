import { useId, useRef, useState, type ReactNode } from "react";
import type { BrokerSubmitOrder } from "@shared/contracts/broker-trading";
import { brokerOrderRuleError, brokerPriceRuleError } from "@shared/domain/brokerOrder";
import { useBuySell } from "../data/useBuySell";
import { useOrderQuantity } from "../data/useOrderQuantity";
import type { BuySellSettings } from "../model/settings";
import {
  displayQuantity,
  fractionQuantity,
  referenceAmount,
  orderError,
  orderInputError,
  normalizeOrderPrice,
  stepDecimal,
  validPrice,
} from "../model/order";
import styles from "./BuySellWidget.module.css";
import { focusRowInput } from "./focusRowInput";
import { FieldNotice } from "./OrderFeedback";

export interface SecurityDisplay {
  code: string;
  name: string;
}

export function OrderEntry({
  side,
  desk,
  code,
  name,
  renderSecurity,
  shareholder,
  canSubmit,
  settings,
  disabled,
  submissionError,
  onPreview,
  onFailure,
}: {
  side: "buy" | "sell";
  desk: ReturnType<typeof useBuySell>;
  code: string;
  name: string;
  renderSecurity: (display: SecurityDisplay) => ReactNode;
  shareholder?: { stockAccount: string; exchangeCode: BrokerSubmitOrder["exchangeCode"] };
  canSubmit: boolean;
  settings: BuySellSettings;
  disabled: boolean;
  submissionError?: string | null;
  onPreview: (request: BrokerSubmitOrder, stockName: string, anchor: HTMLButtonElement) => void;
  onFailure: (message: string, anchor: HTMLButtonElement) => void;
}) {
  const buy = side === "buy";
  const label = buy ? "买入" : "卖出";
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const priceInput = useRef<HTMLInputElement>(null);
  const quantityInput = useRef<HTMLInputElement>(null);
  const [price, setPrice] = useState("");
  const orderPrice = normalizeOrderPrice(price);
  const [manualQuantity, setQuantity] = useState("");
  const [fractionChoice, setFractionChoice] = useState<number | null>(null);
  const [notice, setNotice] = useState<{
    id: string;
    field: "price" | "quantity";
    message: string;
  } | null>(null);
  const clearNotice = () => setNotice(null);
  const warn = (field: "price" | "quantity", message: string) =>
    setNotice({ id: crypto.randomUUID(), field, message });
  const identity = shareholder ? `${shareholder.exchangeCode}:${shareholder.stockAccount}` : null;
  const [resolvedAccount, setResolvedAccount] = useState(identity);
  const scope = `${desk.sessionId}:${code}`;
  const [entryScope, setEntryScope] = useState(scope);
  const [editingScope, setEditingScope] = useState("");
  const startEditing = () => setEditingScope(scope);
  if (entryScope !== scope) {
    // 保持输入框和表单 DOM 不变，只在绘制前重置新证券草稿。
    setEntryScope(scope);
    setResolvedAccount(identity);
    setPrice("");
    setQuantity("");
    setNotice(null);
    setEditingScope("");
  }
  if (identity && identity !== resolvedAccount) {
    setResolvedAccount(identity);
    // 初次解析不重置已回填的价格。真正换股东户才清除用户草稿。
    if (resolvedAccount !== null) {
      setPrice("");
      setQuantity("");
      setFractionChoice(null);
      setNotice(null);
    }
  }
  const capacity = useOrderQuantity(
    entryScope === scope && desk.sessionId && shareholder && /^\d{6}$/.test(code)
      ? {
          sessionId: desk.sessionId,
          ...shareholder,
          stockCode: code,
          side,
          price: orderPrice ?? "",
        }
      : null,
    desk,
  );
  const shownMaximum = capacity.maximum;
  const maximum = !canSubmit ? undefined : shownMaximum;
  const rules = capacity.rules;
  const quantity =
    fractionChoice === null
      ? manualQuantity
      : maximum === undefined || !rules
        ? ""
        : !buy && fractionChoice === 1
          ? maximum.split(".")[0]!
          : fractionQuantity(maximum, fractionChoice, rules.quantityUnit);
  const ready = !!desk.sessionId && !!shareholder && /^\d{6}$/.test(code);
  const waiting = capacity.pending && maximum === undefined;
  const candidate = {
    sessionId: desk.sessionId,
    code,
    name: name || rules?.stockName || "",
    price,
    quantity,
    fraction: fractionChoice,
    maximum: shownMaximum ?? "0",
  };
  const [display, setDisplay] = useState(candidate);
  const lookupSettled =
    !!submissionError ||
    (!desk.orderAccounts.isPending &&
      !desk.orderAccounts.isFetching &&
      (!ready || (buy && !validPrice(price)) || !capacity.pending));
  // Keep the settled group while reads are pending, including a return to its original security.
  // The held display is never used for orders. Focusing an input explicitly enters the new draft.
  const holding =
    display.sessionId === desk.sessionId &&
    /^\d{6}$/.test(display.code) &&
    /^\d{6}$/.test(code) &&
    editingScope !== scope &&
    !lookupSettled;
  const view = holding ? display : candidate;
  if (
    !holding &&
    (Object.keys(candidate) as (keyof typeof candidate)[]).some(
      (key) => display[key] !== candidate[key],
    )
  )
    setDisplay(candidate);
  const capacityError = submissionError || capacity.error;
  const capacityAmount = referenceAmount(view.price, view.maximum);
  const enteredAmount = referenceAmount(view.price, view.quantity || "0");
  const fraction = (denominator: number) => {
    if (holding || maximum === undefined || !rules) return;
    startEditing();
    setFractionChoice(denominator);
    clearNotice();
  };
  return (
    <form
      className={styles.entry}
      data-side={side}
      aria-label={`${label}委托`}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled || !submitButton.current) return;
        if (holding) {
          onFailure("正在切换证券并读取价格、可委托数量，请稍后再试。", submitButton.current);
          return;
        }
        const inputError = orderInputError(price, quantity);
        if (inputError) {
          warn(inputError.field, inputError.message);
          return;
        }
        if (!orderPrice) return;
        clearNotice();
        const fail = (message: string) => onFailure(message, submitButton.current!);
        if (!/^\d{6}$/.test(code)) {
          fail("请填写有效的证券代码。");
          return;
        }
        if (submissionError) {
          fail(submissionError);
          return;
        }
        if (!ready || !canSubmit || !shareholder || !desk.sessionId) {
          fail("正在确认证券及交易账户，请稍后再试。");
          return;
        }
        if (capacity.error) {
          fail(capacity.error);
          return;
        }
        if (!rules || maximum === undefined) {
          fail(`正在查询${buy ? "可买" : "可卖"}数量，请稍后再试。`);
          return;
        }
        const priceError = brokerPriceRuleError(orderPrice, rules.priceTick);
        if (priceError) {
          warn("price", priceError);
          return;
        }
        const problem =
          orderError(orderPrice, quantity, waiting ? undefined : maximum) ||
          brokerOrderRuleError(orderPrice, quantity, side, rules);
        if (problem) {
          warn("quantity", problem);
          return;
        }
        onPreview(
          {
            sessionId: desk.sessionId,
            clientRequestId: crypto.randomUUID(),
            ...shareholder,
            stockCode: code,
            side,
            orderType: "limit",
            price: orderPrice,
            quantity,
            confirmed: true,
          },
          rules.stockName,
          submitButton.current,
        );
      }}
    >
      {renderSecurity(view)}
      <fieldset disabled={disabled || !desk.sessionId} className={styles.fields}>
        <div className={styles.formRow}>
          <div className={styles.stepper}>
            <input
              id={`${fieldId}-price`}
              ref={priceInput}
              aria-label={`${label}价格`}
              placeholder="输入价格"
              aria-invalid={notice?.field === "price" || undefined}
              aria-describedby={notice?.field === "price" ? notice.id : undefined}
              inputMode="decimal"
              autoComplete="off"
              maxLength={16}
              value={view.price}
              onFocus={startEditing}
              onChange={(event) => {
                startEditing();
                setPrice(event.target.value.trim());
                clearNotice();
              }}
            />
            <span className={styles.priceType}>限价</span>
            <div className={styles.stepButtons}>
              <button
                type="button"
                aria-label={`增加${label}价格`}
                onClick={() => {
                  startEditing();
                  setPrice(stepDecimal(price, settings.priceStep, 1));
                  clearNotice();
                }}
              >
                <span className={styles.triangleUp} aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`减少${label}价格`}
                onClick={() => {
                  startEditing();
                  setPrice(stepDecimal(price, settings.priceStep, -1));
                  clearNotice();
                }}
              >
                <span className={styles.triangleDown} aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
        <fieldset className={styles.fields} aria-label={`${label}委托数量`}>
          <div className={`${styles.formRow} ${styles.valueRow}`}>
            <button
              type="button"
              className={styles.capacity}
              disabled={holding || (!capacityError && (maximum === undefined || waiting))}
              aria-label={`${label}${buy ? "可买" : "可卖"}数量`}
              onClick={(event) => {
                if (capacityError) onFailure(capacityError, event.currentTarget);
                else fraction(1);
              }}
            >
              <span className={styles.capacityQuantity}>{displayQuantity(view.maximum)}</span>{" "}
              <span className={styles.amount} aria-label={`${label}可委托金额`}>
                {capacityAmount === "—" ? "0.00元" : capacityAmount}
              </span>
            </button>
          </div>
          <div className={styles.formRow}>
            <div className={styles.fractions}>
              {[2, 3, 4, 5].map((n) => (
                <button
                  type="button"
                  key={n}
                  aria-pressed={view.fraction === n}
                  disabled={holding || maximum === undefined || waiting}
                  onClick={() => fraction(n)}
                >
                  1/{n}
                </button>
              ))}
            </div>
          </div>
          <div className={`${styles.formRow} ${styles.valueRow}`}>
            <div
              className={`${styles.stepper} ${styles.quantityStepper}`}
              onPointerDown={focusRowInput}
            >
              <div className={styles.quantityValue}>
                <input
                  id={`${fieldId}-quantity`}
                  ref={quantityInput}
                  aria-label={`${label}数量`}
                  aria-invalid={notice?.field === "quantity" || undefined}
                  aria-describedby={notice?.field === "quantity" ? notice.id : undefined}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={12}
                  placeholder="0"
                  value={view.quantity}
                  onFocus={startEditing}
                  onChange={(event) => {
                    startEditing();
                    setQuantity(event.target.value.trim());
                    setFractionChoice(null);
                    clearNotice();
                  }}
                />
                <span className={styles.amount} aria-label={`${label}委托金额`}>
                  {enteredAmount === "—" ? "0.00元" : enteredAmount}
                </span>
              </div>
              <div className={styles.stepButtons}>
                <button
                  type="button"
                  aria-label={`增加${label}数量`}
                  onClick={() => {
                    startEditing();
                    setQuantity(stepDecimal(quantity, settings.quantityStep, 1));
                    setFractionChoice(null);
                    clearNotice();
                  }}
                >
                  <span className={styles.triangleUp} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label={`减少${label}数量`}
                  onClick={() => {
                    startEditing();
                    setQuantity(stepDecimal(quantity, settings.quantityStep, -1));
                    setFractionChoice(null);
                    clearNotice();
                  }}
                >
                  <span className={styles.triangleDown} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
          <div>
            <button type="submit" ref={submitButton} className={styles.submit}>
              {desk.pending ? "提交中…" : label}
            </button>
          </div>
        </fieldset>
      </fieldset>
      {notice && (
        <FieldNotice
          key={notice.id}
          id={notice.id}
          message={notice.message}
          anchor={notice.field === "price" ? priceInput.current : quantityInput.current}
          onClose={() => setNotice((current) => (current === notice ? null : current))}
        />
      )}
    </form>
  );
}
