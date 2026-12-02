export interface ListColumnRange {
  start: number;
  end: number; // 右侧开区间。
}

export function planListColumnRange(
  offsets: readonly number[],
  scrollLeft: number,
  viewportWidth: number,
): ListColumnRange {
  const count = Math.max(0, offsets.length - 1);
  if (count === 0 || viewportWidth <= 0) return { start: 0, end: count };
  const left = Math.min(Math.max(0, scrollLeft), Math.max(0, offsets[count]! - viewportWidth)); // 列减少、缩放或列宽变化时，浏览器裁剪前也能算出有效范围。
  let low = 0;
  let high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! <= left) low = middle + 1;
    else high = middle;
  }
  const first = low;
  high = count;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle]! < left + viewportWidth) low = middle + 1;
    else high = middle;
  }
  return { start: Math.max(0, first - 2), end: Math.min(count, low + 2) };
} // 表体保留左右各两列缓冲，完整表头与列宽不裁剪。
