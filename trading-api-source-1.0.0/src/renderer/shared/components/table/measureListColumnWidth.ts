/** 按当前已渲染单元格的自然宽度适配列，不因行情推送持续改变用户列宽。 */
export function measureListColumnWidth(
  table: HTMLTableElement,
  columnIndex: number,
  minimumWidth: number,
  scalePercent: number,
) {
  const document = table.ownerDocument;
  const sample = table.cloneNode(false) as HTMLTableElement;
  sample.removeAttribute("aria-colcount");
  sample.setAttribute("aria-hidden", "true");
  sample.inert = true;
  Object.assign(sample.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "max-content",
    minWidth: "0",
    maxWidth: "none",
    tableLayout: "auto",
    visibility: "hidden",
    pointerEvents: "none",
    margin: "0",
  });
  const body = sample.createTBody();
  for (const cell of table.querySelectorAll<HTMLTableCellElement>(
    `tbody td[aria-colindex="${columnIndex + 1}"]`,
  )) {
    const row = document.createElement("tr");
    row.append(cell.cloneNode(true));
    body.append(row);
  }
  // 在同一主题与缩放容器内测量，保留实际字体、图标、标签和单元格留白。
  table.parentElement!.append(sample);
  try {
    return Math.max(
      minimumWidth,
      Math.ceil(sample.getBoundingClientRect().width / (scalePercent / 100)),
    );
  } finally {
    sample.remove();
  }
}
