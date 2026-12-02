import { useState, type KeyboardEvent } from "react";

export function isPointerContextMenu(event: MouseEvent) {
  return (
    event.button === 2 ||
    ("pointerType" in event && (event.pointerType === "touch" || event.pointerType === "pen"))
  );
}

const menuKeys = new Set([
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Enter",
  " ",
]);

export function useContextMenuInput(target: { openedByPointer: boolean }) {
  const [input, setInput] = useState<{ target: typeof target; pointer: boolean }>();
  const pointer = input?.target === target ? input.pointer : target.openedByPointer;
  return {
    "data-pointer-navigation": pointer || undefined,
    onPointerDownCapture: () => {
      if (!pointer) setInput({ target, pointer: true });
    },
    onKeyDownCapture: (event: KeyboardEvent) => {
      if (pointer && menuKeys.has(event.key)) setInput({ target, pointer: false });
    },
  };
}
