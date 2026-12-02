import { toListDataWindow, type ListDataWindow } from "./listDataWindow";
import { planListPreloadRange } from "./listPreload";
export type { RecordWindow, ListDataWindow } from "./listDataWindow";
export function planListDataWindow(
  first: number,
  last: number,
  capacity: number,
  current: ListDataWindow,
  total: number | null,
  direction: number,
  maximum?: number,
  loaded?: ListDataWindow,
): ListDataWindow | null {
  const range = planListPreloadRange(
    { first, last, capacity },
    { offset: current.start, limit: current.count },
    total,
    direction,
    maximum,
    loaded && { offset: loaded.start, limit: loaded.count },
  );
  if (!range) return null;
  if (range.offset === current.start && range.limit === current.count) return current;
  return toListDataWindow(range, total);
}
