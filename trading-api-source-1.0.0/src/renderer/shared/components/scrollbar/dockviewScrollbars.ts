import type { ScrollbarMount } from "./scrollbar";

export const dockviewScrollbarScope = { "data-dockview-scrollbars": "" } as const;

export function dockviewScrollbarMount(viewport: HTMLElement): ScrollbarMount | undefined {
  const popup = viewport.classList.contains("dv-tabs-overflow-container");
  if (!popup && !viewport.classList.contains("dv-tabs-container")) return;
  const host = viewport.closest<HTMLElement>("[data-dockview-scrollbars]");
  if (host) return { host, popup };
}
