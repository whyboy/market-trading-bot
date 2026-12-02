import { dockviewScrollbarMount } from "./dockviewScrollbars";
import { allowsScroll, createScrollbar, scrollbarHost, type Scrollbar } from "./scrollbar";

const LAYER = "[data-shared-scrollbar]";
const CONTENT = `${LAYER},[data-list-table-rows]`;
const overflowStyle = /(?:^|;)\s*(?:overflow(?:-[xy]|-inline|-block)?|all|--[\w-]+)\s*:/i;
const isDockviewNode = (element: HTMLElement) =>
  [...element.classList].some((name) => name.startsWith("dv-"));

function visitElements(root: Element, visit: (element: HTMLElement) => void) {
  if (root.closest(CONTENT)) return;
  if (root instanceof HTMLElement) visit(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) => {
      const element = node as Element;
      if (element.matches(CONTENT)) return NodeFilter.FILTER_REJECT;
      return element instanceof HTMLElement ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  for (let element = walker.nextNode(); element; element = walker.nextNode()) {
    visit(element as HTMLElement);
  }
}

/** 一页一个管理器，涵盖初始内容、Portal 弹窗和后续挂载的组件。 */
export function connectGlobalScrollbars() {
  const instances = new Map<HTMLElement, Scrollbar>();
  const pending = new Set<Element>();
  const refresh = new Set<HTMLElement>();
  let frame: number | undefined;
  const release = (element: HTMLElement) => {
    instances.get(element)?.destroy();
    instances.delete(element);
    refresh.delete(element);
  };
  const resolve = (element: HTMLElement) => {
    if (element.hasAttribute("data-hide-scrollbar")) return null;
    const mount = dockviewScrollbarMount(element);
    if (!mount && isDockviewNode(element)) return null;
    const host = scrollbarHost(element, mount);
    // 只在应用拥有的节点挂载覆盖层，不改变 Dockview 维护的子节点序列。
    if (!host || isDockviewNode(host)) return null;
    const css = getComputedStyle(element);
    if (
      !allowsScroll(css.overflowX || css.overflow) &&
      !allowsScroll(css.overflowY || css.overflow)
    )
      return null;
    return { host, mount };
  };
  const flush = () => {
    frame = undefined;
    const candidates = new Set<HTMLElement>();
    for (const root of pending) {
      if (!root.isConnected) continue;
      let parent = root.parentElement;
      while (parent && !pending.has(parent)) parent = parent.parentElement;
      if (!parent) {
        visitElements(root, (element) => candidates.add(element));
      }
    }
    pending.clear();
    for (const element of candidates) {
      const accepted = resolve(element);
      const current = instances.get(element);
      if (current && accepted?.host !== current.host) release(element);
      if (!accepted) continue;
      if (!instances.has(element)) instances.set(element, createScrollbar(element, accepted.mount));
      else refresh.add(element);
    }
    for (const element of refresh) instances.get(element)?.update();
    refresh.clear();
  };
  const schedule = () => {
    frame ??= requestAnimationFrame(flush);
  };
  const observer = new MutationObserver((records) => {
    const removed = new Set<Element>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      // 行内更新由表格尺寸观察处理，避免行情刷新触发全局候选扫描。
      if (!target || target.closest(CONTENT)) continue;
      if (
        record.type === "attributes" &&
        target instanceof HTMLElement &&
        isDockviewNode(target) &&
        !instances.has(target) &&
        !dockviewScrollbarMount(target)
      )
        continue;
      if (
        record.attributeName === "style" &&
        !overflowStyle.test(record.oldValue ?? "") &&
        !overflowStyle.test(target.getAttribute("style") ?? "")
      ) {
        // 标签拖动和画布定位只更新几何，不遍历被移动节点的子树。
        if (target instanceof HTMLElement && instances.has(target)) refresh.add(target);
        continue;
      }
      for (let parent: Element | null = target; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLElement && instances.has(parent)) refresh.add(parent);
      }
      if (record.type === "attributes") {
        if (target instanceof HTMLElement) pending.add(target);
      } else {
        for (const node of record.addedNodes)
          if (node instanceof Element && !node.closest(CONTENT)) pending.add(node);
        for (const node of record.removedNodes)
          if (node instanceof Element && !node.isConnected && !node.matches(LAYER))
            removed.add(node);
      }
    }
    if (removed.size) {
      // 后台页面可能暂停绘制，不能等下一帧才放掉已移除的节点。
      for (const element of pending) if (!element.isConnected) pending.delete(element);
      for (const root of removed) visitElements(root, release);
    }
    if (pending.size || refresh.size) schedule();
  });
  pending.add(document.body);
  flush();
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: [
      "class",
      "style",
      "hidden",
      "open",
      "popover",
      "aria-orientation",
      "data-navigation-position",
      "data-hide-scrollbar",
      "data-dockview-scrollbars",
    ],
  });
  return () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    for (const instance of instances.values()) instance.destroy();
    instances.clear();
    pending.clear();
    refresh.clear();
  };
}
