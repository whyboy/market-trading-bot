import styles from "./DirectionArrow.module.css"; // 列表共用实心圆角方向箭头。

export function DirectionArrow({
  down = false,
  className = "",
}: {
  down?: boolean; // 负向或降序时朝下。
  className?: string; // 使用处只补充布局和显隐。
}) {
  return (
    <svg
      className={`${styles.arrow} ${down ? styles.down : ""} ${className}`}
      viewBox="0 0 10 12"
      fill="currentColor"
      aria-hidden="true"
      data-direction={down ? "down" : "up"} // 测量和方向验证共用标记。
    >
      <path d="M4.5 .25Q5-.25 5.5 .25L9.75 4.5Q10.25 5 9.5 5H7.25Q6.75 5 6.75 5.5V11.25Q6.75 12 6 12H4Q3.25 12 3.25 11.25V5.5Q3.25 5 2.75 5H.5Q-.25 5 .25 4.5Z" />
    </svg>
  ); // 图形和尺寸统一复用，颜色继承当前文字。
}
