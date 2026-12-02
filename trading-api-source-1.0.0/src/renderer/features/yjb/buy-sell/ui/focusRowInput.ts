import type { PointerEvent } from "react";

/** 点击行内说明或空白时激活输入，保留输入和按钮自身的原生交互。 */
export function focusRowInput(event: PointerEvent<HTMLDivElement>) {
  if (event.button !== 0 || !(event.target instanceof Element)) return;
  if (event.target.closest("input, button")) return;
  const input = event.currentTarget.querySelector<HTMLInputElement>("input");
  if (!input || input.disabled || input.closest("fieldset[disabled]")) return;
  event.preventDefault();
  input.focus({ preventScroll: true });
}
