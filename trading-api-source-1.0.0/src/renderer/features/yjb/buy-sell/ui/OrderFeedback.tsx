import {
  fitFloatingPosition,
  windowContentBounds,
} from "../../../../shared/components/window/windowContentBounds";
import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import styles from "./BuySellWidget.module.css";

export function FieldNotice({
  id,
  message,
  anchor,
  onClose,
}: {
  id: string;
  message: string;
  anchor: HTMLElement | null;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const timer = setTimeout(() => close.current(), 1000);
    return () => clearTimeout(timer);
  }, []);
  useLayoutEffect(() => {
    const element = panel.current!;
    const position = () => {
      if (!anchor?.isConnected) return;
      const rect = anchor.getBoundingClientRect();
      const { bounds } = windowContentBounds(element.ownerDocument);
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      const above = rect.top - height - 4;
      const position = fitFloatingPosition(
        bounds,
        { left: rect.left, top: above >= bounds.top + 4 ? above : rect.bottom + 4 },
        { width, height },
        4,
      );
      element.style.left = position.left + "px";
      element.style.top = position.top + "px";
    };
    position();
    const resize = new ResizeObserver(position);
    resize.observe(element);
    if (anchor) resize.observe(anchor);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", position, true);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", position);
      document.removeEventListener("scroll", position, true);
    };
  }, [anchor]);
  return createPortal(
    <div ref={panel} id={id} className={styles.fieldNotice} role="alert">
      {message}
    </div>,
    document.body,
  );
}
