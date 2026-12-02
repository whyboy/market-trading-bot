import type { MouseEvent } from "react";

/** 左键按下立即执行；随后的鼠标 click 不重放，键盘和辅助操作的 click 仍有效。 */
export function mouseDownAction<Element extends HTMLElement>(
  action: (event: MouseEvent<Element>) => void,
) {
  return {
    onMouseDown: (event: MouseEvent<Element>) => {
      if (event.button === 0 && !event.defaultPrevented) action(event);
    },
    onClick: (event: MouseEvent<Element>) => {
      if (event.button === 0 && event.detail === 0 && !event.defaultPrevented) action(event);
    },
  };
}
