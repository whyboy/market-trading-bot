import type { ComponentPropsWithRef } from "react";
import styles from "./ListTable.module.css";

type Props = Pick<ComponentPropsWithRef<"div">, "ref" | "className" | "children">;

export function TableToolbar({ ref, className, children }: Props) {
  return (
    <div
      ref={ref}
      className={className ? `${styles.toolbar} ${className}` : styles.toolbar}
      data-navigation-toolbar
      data-hide-scrollbar
    >
      {children}
    </div>
  );
}

export function ToolbarLabel({ children, className }: Pick<Props, "children" | "className">) {
  return (
    <span className={className ? `${styles.toolbarLabel} ${className}` : styles.toolbarLabel}>
      {children}
    </span>
  );
}

export function ToolbarDate({
  value,
  placeholder = "-",
}: {
  value?: string | null;
  placeholder?: string;
}) {
  return value ? (
    <time className={styles.toolbarLabel} dateTime={value}>
      {value}
    </time>
  ) : (
    <ToolbarLabel>{placeholder}</ToolbarLabel>
  );
}
