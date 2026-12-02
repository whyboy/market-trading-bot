import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { fitFloatingPosition, windowContentBounds } from "../window/windowContentBounds";
import styles from "./ConfirmationDialog.module.css";

export function ConfirmationDialog({
  label,
  title,
  sections,
  children,
  prompt,
  description,
  actions,
  stacked = false,
  pending,
  onClose,
  anchor,
}: {
  label: string;
  title?: string;
  sections: { key: string; fields: { label: string; value: ReactNode }[] }[];
  children?: ReactNode;
  prompt?: string;
  description?: string;
  actions: {
    label: string;
    onClick: () => void | Promise<void>;
    tone?: "positive" | "negative" | "cancel";
    dismiss?: boolean;
  }[];
  stacked?: boolean;
  pending: boolean;
  onClose: () => void;
  anchor?: HTMLElement | DOMRectReadOnly | null;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = panel.current!;
    element.showModal();
    const position = () => {
      const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
      const { bounds } = windowContentBounds(element.ownerDocument);
      element.style.maxWidth = `${Math.max(0, bounds.width - 16)}px`;
      element.style.maxHeight = `${Math.max(0, bounds.height - 16)}px`;
      const { width, height } = element.getBoundingClientRect();
      const below = rect ? bounds.bottom - rect.bottom - 8 : 0;
      const top =
        rect && (rect.width || rect.height)
          ? below >= height || below >= rect.top - bounds.top - 8
            ? rect.bottom + 6
            : rect.top - height - 6
          : bounds.top + (bounds.height - height) / 2;
      const left = rect?.left ?? bounds.left + (bounds.width - width) / 2;
      const position = fitFloatingPosition(bounds, { left, top }, { width, height });
      element.style.left = position.left + "px";
      element.style.top = position.top + "px";
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(element);
    window.addEventListener("resize", position);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      element.close();
    };
  }, [anchor]);
  return createPortal(
    <dialog
      ref={panel}
      className={styles.dialog}
      aria-label={label}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
    >
      {title && <h2>{title}</h2>}
      <div className={styles.body}>
        {sections.map((section) => (
          <dl key={section.key}>
            {section.fields.map((field) => (
              <div key={field.label}>
                <dt>{field.label}：</dt>
                <dd>{field.value}</dd>
              </div>
            ))}
          </dl>
        ))}
        {children && <div className={styles.extra}>{children}</div>}
        {prompt && <p>{prompt}</p>}
        {description && <p className={styles.description}>{description}</p>}
      </div>
      <div className={styles.actions} data-stacked={stacked || undefined}>
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            data-tone={action.tone}
            autoFocus={action.dismiss}
            disabled={pending}
            onClick={() => void action.onClick()}
          >
            {action.label}
          </button>
        ))}
      </div>
    </dialog>,
    document.body,
  );
}
