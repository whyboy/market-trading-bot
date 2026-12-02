export interface ListRecordGroup<Row> {
  dataIndex: number; // 来源位置，用于切换筛选时定位同一条记录。
  rows: Row[];
}

export function groupListRows<Row>(
  rows: readonly Row[],
  isChild: (row: Row) => boolean,
  start: number,
) {
  const groups: ListRecordGroup<Row>[] = [];
  for (const row of rows) {
    const previous = groups.at(-1);
    if (previous && isChild(row)) previous.rows.push(row);
    else groups.push({ dataIndex: start + groups.length, rows: [row] });
  }
  return groups;
}

const STOCK_CODE_PREFIXES = ["00", "30", "60", "68", "92"] as const;

export type ListIdentitySort = { by: "index"; order: 0 | 1 } | { by: "code"; firstPrefix: number };

function stockPrefixIndex(code: string | undefined) {
  return STOCK_CODE_PREFIXES.findIndex((prefix) => code?.startsWith(prefix));
}

export function nextStockCodeSort<Row>(
  current: ListIdentitySort | null,
  groups: readonly ListRecordGroup<Row>[],
  codeFor: (row: Row) => string | undefined,
): ListIdentitySort | null {
  const present = new Set<number>();
  for (const group of groups) {
    const prefix = stockPrefixIndex(codeFor(group.rows[0]));
    if (prefix >= 0) present.add(prefix);
    if (present.size === STOCK_CODE_PREFIXES.length) break;
  }
  if (!present.size) return current;
  const available = [...present].sort((a, b) => a - b);
  let firstPrefix = available[0]!;
  if (current?.by === "code") {
    // 行情或筛选移除上次选择的分组时，从目前排在最前的有效分组继续轮换。
    const leading = available.find((prefix) => prefix >= current.firstPrefix) ?? firstPrefix;
    firstPrefix = available.find((prefix) => prefix > leading) ?? firstPrefix;
    if (firstPrefix === current.firstPrefix) return current;
  }
  return { by: "code", firstPrefix };
}

export function sortLoadedListRows<Row>(
  rows: readonly Row[],
  sort: ListIdentitySort,
  start: number,
  isChild: (row: Row) => boolean,
  codeFor: (row: Row) => string | undefined,
  filter?: (row: Row) => boolean,
) {
  const groups = groupListRows(rows, isChild, start);
  const matching = filter ? groups.filter(({ rows }) => filter(rows[0])) : groups;
  const numbers = new Map(
    matching.map(({ rows, dataIndex }, index) => [rows[0], 1 + (filter ? index : dataIndex)]),
  );
  if (sort.by === "index") {
    if (sort.order === 1) matching.reverse();
    return { rows: matching.flatMap((group) => group.rows), numbers };
  }
  const count = STOCK_CODE_PREFIXES.length;
  const buckets: Row[][] = Array.from({ length: count + 1 }, () => []);
  for (const group of matching) {
    const prefix = stockPrefixIndex(codeFor(group.rows[0]));
    const bucket = prefix < 0 ? count : (prefix - sort.firstPrefix + count) % count;
    for (const row of group.rows) buckets[bucket].push(row);
  }
  return { rows: buckets.flat(), numbers };
}

function firstIndex(length: number, matches: (index: number) => boolean) {
  let low = 0,
    high = length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (matches(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** 只在数据、筛选或行高变化时建立；滚动复用展示位置，不重新执行筛选。 */
export function createListDisplayWindow<Row>(
  records: readonly ListRecordGroup<Row>[],
  rowHeight: number,
  filter?: (row: Row) => boolean,
  keyFor?: (row: Row) => string,
) {
  const groups = records
    .filter((group) => !filter || filter(group.rows[0]))
    .map((group, displayIndex) => ({
      ...group,
      displayIndex,
      key: keyFor?.(group.rows[0]) ?? String(group.dataIndex),
    }));
  const heights = [0];
  const bySource = new Map<number, number>();
  groups.forEach((group, index) => {
    heights.push(heights[index] + group.rows.length * rowHeight);
    bySource.set(group.dataIndex, index);
  });
  const range = (top: number, bottom: number) => {
    const start = firstIndex(groups.length, (index) => heights[index + 1] > top);
    const end = firstIndex(groups.length, (index) => heights[index] >= bottom);
    return { start, end: Math.max(start, end) };
  };
  const sourceRange = (start: number, end: number) => ({
    start: firstIndex(groups.length, (index) => groups[index].dataIndex >= start),
    end: firstIndex(groups.length, (index) => groups[index].dataIndex >= end),
  });
  return { groups, heights, height: heights[groups.length], bySource, range, sourceRange };
}
