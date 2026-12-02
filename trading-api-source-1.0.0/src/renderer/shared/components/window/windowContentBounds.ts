/** 页面浮层共用正文边界。无桌面标题栏或进入全屏时，以视口为准。 */
export function windowContentBounds(document: Document) {
  const window = document.defaultView!;
  const element = document.querySelector("[data-app-content]");
  const content = !document.fullscreenElement && element?.getBoundingClientRect();
  const bounds =
    content && content.width && content.height
      ? content
      : new DOMRectReadOnly(0, 0, window.innerWidth, window.innerHeight);
  return { element, bounds };
}

export function fitFloatingPosition(
  bounds: DOMRectReadOnly,
  position: { left: number; top: number },
  size: { width: number; height: number },
  margin = 8,
) {
  return {
    left: Math.max(
      bounds.left + margin,
      Math.min(position.left, bounds.right - size.width - margin),
    ),
    top: Math.max(
      bounds.top + margin,
      Math.min(position.top, bounds.bottom - size.height - margin),
    ),
  };
}

export function centerDialogInWindowContent(dialog: HTMLDialogElement) {
  const document = dialog.ownerDocument;
  const window = document.defaultView!;
  const update = () => {
    const { bounds } = windowContentBounds(document);
    dialog.style.setProperty("--dialog-center-x", `${bounds.left + bounds.width / 2}px`);
    dialog.style.setProperty("--dialog-center-y", `${bounds.top + bounds.height / 2}px`);
    dialog.style.setProperty("--dialog-content-width", `${Math.max(0, bounds.width - 32)}px`);
    dialog.style.setProperty("--dialog-content-height", `${Math.max(0, bounds.height - 16)}px`);
  };
  update();
  window.addEventListener("resize", update);
  document.addEventListener("fullscreenchange", update);
  return () => {
    window.removeEventListener("resize", update);
    document.removeEventListener("fullscreenchange", update);
  };
}
