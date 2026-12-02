import { useLayoutEffect, useRef, useState } from "react"; // 表头结构变化时测量，拖动和行情推送复用缓存。
import { MIN_HEADER_GAP } from "../../../../shared/domain/listSettings"; // 保留标题最小 1px 边距下限。

export function useListHeaderWidths<Id extends string>(
  headerKey: string,
  scalePercent: number,
  visible: boolean,
) {
  const headerRef = useRef<HTMLTableRowElement>(null); // 只访问表头，开销与可见列数有关。
  const [minimumWidths, setMinimumWidths] = useState<Partial<Record<Id, number>>>({}); // 未缩放的最小列宽缓存。
  useLayoutEffect(() => {
    if (!visible) return; // 隐藏面板保留缓存，恢复可见后再读取布局。
    function measure() {
      const next: Partial<Record<Id, number>> = {}; // 批量读取后仅提交一次状态。
      const scale = scalePercent / 100; // 实际像素换算为配置中的逻辑宽度。
      for (const cell of headerRef.current?.cells ?? []) {
        const id = cell.dataset.columnId as Id; // 与渲染时的列标识一致。
        const inner = cell.querySelector("[data-list-header-inner]"); // 公共表头内层，包含实际左右留白。
        if (!(inner instanceof HTMLElement)) continue; // 尚未挂载的表头不参与测量。
        let contentWidth = 0; // 多行和合并标题取最宽的一组。
        for (const content of inner.querySelectorAll<HTMLElement>("[data-list-header-content]")) {
          const width = content.getBoundingClientRect().width; // 自然宽度已包含右侧静态箭头及间距，不额外计算。
          contentWidth = Math.max(contentWidth, width); // 只保留最长标题行所需宽度。
        }
        if (contentWidth === 0) continue; // 隐藏面板没有布局尺寸，不用零值覆盖有效测量。
        const padding = getComputedStyle(inner); // 读取实际样式留白，保证表头内边距与排序箭头不被裁切。
        const leftPadding = Number.parseFloat(padding.paddingLeft) || 0;
        const rightPadding = Number.parseFloat(padding.paddingRight) || 0;
        const horizontalPadding = Math.max(leftPadding + rightPadding, MIN_HEADER_GAP * 2 * scale);
        next[id] = Math.ceil((contentWidth + horizontalPadding) / scale); // 只向上取整以防像素裁剪。
      }
      setMinimumWidths((current) => {
        const merged = { ...current, ...next }; // 未显示列不破坏已有缓存。
        return Object.entries(next).some(([id, width]) => current[id as Id] !== width)
          ? merged
          : current; // 相同结果不触发额外渲染。
      });
    }
    measure(); // 标题或缩放变化时在绘制前完成宽度修正。
    document.fonts?.addEventListener("loadingdone", measure); // 字体加载结束后校准真实字宽。
    return () => document.fonts?.removeEventListener("loadingdone", measure); // 卸载时移除字体监听。
  }, [headerKey, scalePercent, visible]); // 不订阅列宽草稿、排序或行数据，拖动过程不反复读布局。
  return { headerRef, minimumWidths }; // 渲染及指针拖动共享同一最小值。
}
