import type { ReactNode } from "react";
import type { NavigationPosition } from "./layout";
import styles from "./NavigationLayout.module.css";

/** 切换方向只改变布局，导航和正文保持在原来的 React 节点位置。 */
export function NavigationLayout({
  position = "top",
  navigation,
  children,
}: {
  position?: NavigationPosition;
  navigation: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.root} data-navigation-position={position}>
      <div className={styles.navigation} hidden={!navigation}>
        {navigation}
      </div>
      <div className={styles.content}>{children}</div>
    </div>
  );
}
