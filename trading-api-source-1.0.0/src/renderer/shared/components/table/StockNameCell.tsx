import styles from "./ListTable.module.css";

export function StockNameCell({
  name,
  tags,
}: {
  name: string;
  tags: readonly (string | null | undefined)[];
}) {
  const labels = [...new Set(tags.filter((tag): tag is string => !!tag?.trim() && tag !== "--"))];
  return (
    <div className={styles.sector}>
      <strong className={labels.length > 0 ? styles.nameWithTags : undefined}>
        <span className={styles.nameLabel}>{name}</span>
        {labels.map((tag) => (
          <span className={styles.nameTag} key={tag}>
            {tag}
          </span>
        ))}
      </strong>
    </div>
  );
}
