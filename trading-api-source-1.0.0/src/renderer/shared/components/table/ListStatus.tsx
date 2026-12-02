import styles from "./ListTable.module.css"; // 两种列表共用状态栏样式。
export function ListStatus({ errors }: { errors: (string | null | undefined)[] }) {
  return (
    <>
      {errors
        .filter((error): error is string => Boolean(error))
        .map((error) => (
          <div key={error} className={`${styles.statusStrip} ${styles.error}`} role="alert">
            {error}
          </div>
        ))}
    </>
  ); // 错误不隐藏旧行情，加载文案由表格空态显示。
}
