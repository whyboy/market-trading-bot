import type { CSSProperties, ReactNode } from "react"; // 共享表格布局外壳。
import { ListStatus } from "./ListStatus";
import styles from "./ListTable.module.css";
import { LIST_HEADER_HEIGHT, type NavigationPosition } from "./layout";
import { NavigationLayout } from "./NavigationLayout";
export function ListFrame({
  label,
  scalePercent,
  busy,
  errors,
  toolbar,
  footer,
  children,
  className,
  navigationPosition,
}: {
  label: string;
  scalePercent: number;
  busy: boolean;
  errors: (string | null | undefined)[];
  toolbar: ReactNode; // 不显示工具栏时传 null，条件判断放在调用方。
  footer: ReactNode;
  children: ReactNode;
  className?: string;
  navigationPosition?: NavigationPosition;
}) {
  const content = (
    <>
      <div className={styles.tableViewport} aria-busy={busy}>
        <ListStatus errors={errors} />
        {children}
      </div>
      {footer}
    </>
  );
  return (
    <section
      className={`${styles.widget} ${className ?? ""}`}
      aria-label={label}
      style={
        {
          "--sector-list-scale": scalePercent / 100,
          "--table-header-size": `${LIST_HEADER_HEIGHT}px`,
        } as CSSProperties
      }
    >
      {navigationPosition ? (
        <NavigationLayout position={navigationPosition} navigation={toolbar}>
          {content}
        </NavigationLayout>
      ) : (
        <>
          {toolbar}
          {content}
        </>
      )}
    </section>
  ); // 加载使用表格空态，错误保留数据区。
}
