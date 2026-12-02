import { useLayoutEffect, type RefObject } from "react";

/** 首屏未填满或滚动接近底部时通知业务续页；业务负责分页状态和请求去重。 */
export function useScrollEnd(
  ref: RefObject<HTMLElement | null>,
  onEndReached: (() => void) | undefined,
  revision: string,
  threshold: number,
) {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !onEndReached) return;
    const check = () => {
      if (
        element.clientHeight > 0 &&
        element.scrollHeight - element.scrollTop - element.clientHeight <= threshold
      )
        onEndReached();
    };
    element.addEventListener("scroll", check, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    observer?.observe(element);
    check();
    return () => {
      element.removeEventListener("scroll", check);
      observer?.disconnect();
    };
  }, [ref, onEndReached, revision, threshold]);
}
