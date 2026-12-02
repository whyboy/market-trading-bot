import { fitFloatingPosition, windowContentBounds } from "../window/windowContentBounds";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Plus, Minus, ListFilter } from "lucide-react";
import { useContextMenuInput } from "../menu/useContextMenuInput";
import styles from "./StockTableMenu.module.css";
import type { StockMembershipStatus } from "../../../../shared/domain/watchlist";

export interface StockTableActions {
  useMembership: (code: string) => StockMembershipStatus;
  add?: (code: string, accountScope: string) => Promise<unknown>;
  remove: (code: string, accountScope: string) => Promise<unknown>;
  manualFilter?: (code: string) => void;
}
export interface StockTableTarget {
  id: number;
  code: string;
  x: number;
  y: number;
  row: HTMLTableRowElement;
  scope: string;
  openedByPointer: boolean;
}
type MenuAction = { label: string; onSelect: (target: StockTableTarget) => void; tone?: "danger" };
export type StockTableMenuItem = { icon: ReactNode } & (
  MenuAction | { label: string; items: MenuAction[] }
);
const noMembership = (): StockMembershipStatus => ({ included: undefined });
const submenuWidth = 160;

/** 由右键所在的股票或板块表格行打开，目标与列表选择独立。 */
export function StockTableMenu({
  target,
  actions,
  items = [],
  onClose,
}: {
  target: StockTableTarget;
  actions?: StockTableActions;
  items?: StockTableMenuItem[];
  onClose: () => void;
}) {
  const menuInput = useContextMenuInput(target);
  const panel = useRef<HTMLDivElement>(null);
  const active = useRef(true);
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [position, setPosition] = useState({ left: target.x, top: target.y });
  const [submenu, setSubmenu] = useState<{ label: string; anchor: HTMLButtonElement } | null>(null);
  const submenuPanel = useRef<HTMLDivElement>(null);
  const focusSubmenu = useRef(false);
  const useMembership = actions?.useMembership ?? noMembership;
  const membership = useMembership(target.code);
  const account = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!membership.accountScope) return;
    if (account.current && account.current !== membership.accountScope) onClose();
    account.current = membership.accountScope;
  }, [membership.accountScope, onClose]);
  useLayoutEffect(() => {
    const element = panel.current;
    (element?.querySelector<HTMLButtonElement>("button") ?? element)?.focus({
      preventScroll: true,
    });
  }, [target, membership.included]);
  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    const measure = () => {
      const { bounds } = windowContentBounds(element.ownerDocument);
      element.style.maxWidth = Math.max(0, bounds.width - 16) + "px";
      element.style.maxHeight = Math.max(0, bounds.height - 16) + "px";
      const { left, top } = fitFloatingPosition(
        bounds,
        { left: target.x, top: target.y },
        element.getBoundingClientRect(),
      );
      setPosition((current) =>
        current.left === left && current.top === top ? current : { left, top },
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [target, pending, membership.included]);
  useLayoutEffect(() => {
    const element = submenuPanel.current;
    if (!submenu || !element) return;
    const rect = submenu.anchor.getBoundingClientRect();
    const menu = panel.current!.getBoundingClientRect();
    const { bounds } = windowContentBounds(element.ownerDocument);
    element.style.maxWidth = Math.max(0, bounds.width - 16) + "px";
    element.style.maxHeight = Math.max(0, bounds.height - 16) + "px";
    const width = element.offsetWidth || submenuWidth;
    const left =
      menu.right + 4 + width <= bounds.right - 8 ? menu.right + 4 : menu.left - width - 4;
    const position = fitFloatingPosition(
      bounds,
      { left, top: rect.top },
      { width, height: element.offsetHeight },
    );
    element.style.left = position.left + "px";
    element.style.top = position.top + "px";
    if (focusSubmenu.current) element.querySelector("button")?.focus();
    focusSubmenu.current = false;
  }, [submenu, position]);
  useEffect(() => {
    active.current = true;
    const outside = (event: Event) => {
      if (
        !(event.target instanceof Node) ||
        (!panel.current?.contains(event.target) && !submenuPanel.current?.contains(event.target))
      )
        onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (submenu) {
        setSubmenu(null);
        submenu.anchor.focus();
        return;
      }
      onClose();
      target.row.focus({ preventScroll: true });
    };
    const hide = () => {
      if (document.visibilityState === "hidden") onClose();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    document.addEventListener("scroll", outside, true);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      active.current = false;
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("scroll", outside, true);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose, target, submenu]);
  async function run(action: "add" | "remove") {
    const handler = actions?.[action];
    if (!target.row.isConnected || target.row.dataset.stockContext !== target.code) {
      onClose();
      return;
    }
    if (
      !handler ||
      submitting.current ||
      !membership.accountScope ||
      membership.accountScope !== account.current ||
      membership.included === undefined ||
      membership.pending ||
      membership.error ||
      membership.included !== (action === "remove")
    )
      return;
    submitting.current = true;
    setPending(true);
    try {
      await handler(target.code, membership.accountScope);
      if (!active.current) return;
      onClose();
      target.row.focus({ preventScroll: true });
    } catch {
      if (!active.current) return;
      submitting.current = false;
      setPending(false);
    }
  }
  const select = (item: MenuAction) => {
    if (target.row.isConnected && target.row.dataset.stockContext === target.code)
      item.onSelect(target);
    onClose();
  };
  if (membership.included === undefined && !actions?.manualFilter && !items.length) return null;
  const handleMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Tab") {
      onClose();
      return;
    }
    const inSubmenu = submenuPanel.current?.contains(document.activeElement);
    if (event.key === "ArrowLeft" && inSubmenu && submenu) {
      event.preventDefault();
      setSubmenu(null);
      submenu.anchor.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(
      (inSubmenu ? submenuPanel.current : panel.current)!.querySelectorAll<HTMLButtonElement>(
        ":scope > button:not(:disabled)",
      ),
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };
  return createPortal(
    <>
      <div
        ref={panel}
        className={styles.menu}
        style={position}
        role="menu"
        tabIndex={-1}
        aria-label={`${target.code}${actions?.manualFilter || items.length ? "股票操作" : "自选股操作"}`}
        aria-busy={pending || !!membership.pending}
        {...menuInput}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onKeyDown={handleMenuKeyDown}
      >
        {actions?.manualFilter && (
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            disabled={pending}
            onPointerEnter={() => setSubmenu(null)}
            onClick={() => {
              if (target.row.isConnected && target.row.dataset.stockContext === target.code)
                actions.manualFilter?.(target.code);
              onClose();
            }}
          >
            <ListFilter size={16} strokeWidth={1.5} aria-hidden="true" />
            手动过滤
          </button>
        )}
        {membership.included === false && actions?.add && (
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            disabled={pending || !!membership.pending}
            onPointerEnter={() => setSubmenu(null)}
            onClick={() => void run("add")}
          >
            <Plus size={16} strokeWidth={1.5} aria-hidden="true" />
            添加自选
          </button>
        )}
        {membership.included === true && actions && (
          <button
            type="button"
            role="menuitem"
            className={styles.item}
            disabled={pending || !!membership.pending}
            onPointerEnter={() => setSubmenu(null)}
            onClick={() => void run("remove")}
          >
            <Minus size={16} strokeWidth={1.5} aria-hidden="true" />
            删除自选
          </button>
        )}
        {items.map((item) =>
          "items" in item ? (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={styles.item}
              aria-haspopup="menu"
              aria-expanded={submenu?.label === item.label}
              disabled={pending}
              onPointerEnter={(event) =>
                setSubmenu({ label: item.label, anchor: event.currentTarget })
              }
              onClick={(event) => {
                focusSubmenu.current = true;
                setSubmenu({ label: item.label, anchor: event.currentTarget });
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight") return;
                event.preventDefault();
                focusSubmenu.current = true;
                setSubmenu({ label: item.label, anchor: event.currentTarget });
              }}
            >
              {item.icon}
              {item.label}
              <ChevronRight className={styles.chevron} size={14} aria-hidden="true" />
            </button>
          ) : (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={styles.item}
              data-tone={item.tone}
              disabled={pending}
              onPointerEnter={() => setSubmenu(null)}
              onClick={() => select(item)}
            >
              {item.icon}
              {item.label}
            </button>
          ),
        )}
      </div>
      {items.map(
        (item) =>
          "items" in item &&
          submenu?.label === item.label && (
            <div
              key={item.label}
              ref={submenuPanel}
              className={styles.submenu}
              role="menu"
              aria-label={item.label}
              {...menuInput}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
              }}
              onKeyDown={handleMenuKeyDown}
            >
              {item.items.map((child) => (
                <button
                  key={child.label}
                  type="button"
                  role="menuitem"
                  className={styles.item}
                  data-tone={child.tone}
                  onClick={() => select(child)}
                >
                  {child.label}
                </button>
              ))}
            </div>
          ),
      )}
    </>,
    document.body,
  );
}
