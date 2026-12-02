/** 已挂载行按真实像素定位，保留缩放、边框和内联表头占用。 */
export function listRowScrollDelta(viewport: HTMLElement, row: HTMLTableRowElement): number | null {
  const rect = row.getBoundingClientRect();
  if (rect.height <= 0) return null;
  const header = row.closest("table")?.tHead?.getBoundingClientRect().height ?? 0;
  const viewportTop = viewport.getBoundingClientRect().top + viewport.clientTop;
  const top = viewportTop + header;
  const bottom = viewportTop + viewport.clientHeight;
  if (rect.top < top) return rect.top - top;
  if (rect.bottom > bottom) return rect.bottom - bottom;
  return 0;
}
