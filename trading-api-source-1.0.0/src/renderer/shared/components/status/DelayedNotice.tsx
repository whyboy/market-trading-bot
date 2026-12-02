import { useEffect, useState, type ReactNode } from "react";

/** 短暂交接不闪现文案；容器负责保持内容区尺寸稳定。 */
export function DelayedNotice({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 250);
    return () => clearTimeout(timer);
  }, []);
  return shown ? (
    <div className={className} role="status">
      {children}
    </div>
  ) : null;
}
