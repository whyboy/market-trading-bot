import {
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react"; // 共享现有列宽、排序和选择交互。
import { mouseDownAction } from "./mouseDownAction";
import { isPointerContextMenu } from "../menu/useContextMenuInput";
import { useTableViewport } from "./useTableViewport"; // 公共动态视窗。
import { sortLoadedListRows, nextStockCodeSort, type ListIdentitySort } from "./listDisplayWindow";
import { ListSortLabel } from "./ListSortLabel"; // 统一选中标题和单方向箭头。
import { useListHeaderWidths } from "./useListHeaderWidths"; // 缓存完整标题所需的最小宽度。
import { measureListColumnWidth } from "./measureListColumnWidth";
import { useListColumnRange } from "./useListColumnRange";
import { useListRowFocus } from "./useListRowFocus";
import { useListRowNavigation } from "./useListRowNavigation";
import type { ListSelection, ListSorting } from "./useListInteraction";
import { LIST_HEADER_HEIGHT, LIST_ROW_HEIGHT } from "./layout";
import { useHorizontalDragScroll } from "./useHorizontalDragScroll";
import { useScrollEnd } from "./useScrollEnd";
import {
  StockTableMenu,
  type StockTableActions,
  type StockTableMenuItem,
  type StockTableTarget,
} from "./StockTableMenu";
import {
  LIST_WINDOW_COUNT,
  MAX_LIST_WINDOW_COUNT,
  type ListDataWindow,
} from "../../../../shared/domain/listDataWindow"; // 公共窗口契约。
import {
  indexListColumns,
  listRowNumberColumn,
  type ListColumn,
  type ListColumnAlign,
} from "../../../../shared/domain/listTable"; // 纯展示契约。
import {
  DEFAULT_HEADER_GAP,
  MIN_COLUMN_WIDTH,
  MIN_HEADER_GAP,
} from "../../../../shared/domain/listSettings"; // 同一尺寸约束。
const includeAllRows = () => true;
const defaultRowKey = (row: { code: string }) => row.code;

type ListColumnRole = "index" | "name" | "code" | "numeric" | "text";

function resolveColumnRole<Id extends string>(
  column: ListColumn<Id>,
  nameColumnId: Id,
  rowNumberColumnId?: Id,
): ListColumnRole {
  if (column.id === rowNumberColumnId) return "index";
  if (column.id === nameColumnId) return "name";
  if (column.id === "code" || column.id === "stockCode") return "code";
  if (column.numeric) return "numeric";
  return "text";
}

function resolveColumnAlign<Id extends string>(
  column: ListColumn<Id>,
  role: ListColumnRole,
  index: number,
): ListColumnAlign {
  if (role === "index") return "center";
  if (role === "code" || role === "name") return "left";
  if (column.align) return column.align;
  if (role === "numeric" && index > 0) return "right";
  return "left";
}

export interface ListTableProps<Id extends string, Row extends { code: string }> {
  // 表格组件属性接口 (Props)
  styles: Record<string, string>; // 复用调用方当前列表主题样式。
  defaultColumnWidth: (id: Id, gap: number) => number; // 业务默认列宽。
  resolveColumnLabel: (column: ListColumn<Id>, titles: readonly string[]) => string; // 业务动态标题。
  resolveHeaderLines: (column: ListColumn<Id>, label: string) => readonly string[]; // 业务标题换行。
  formatCell: (column: ListColumn<Id>, row: Row, index: number) => ReactNode; // 业务单元格。
  headerAction?: ReactNode; // 横向滚动表格右上角固定的设置入口。
  headerDivider?: boolean; // 表头兼作工具栏时，在整个视口宽度内绘制底线。
  isChildRow: (row: Row) => boolean; // 单层与父子表共用视窗。
  nameColumnId: Id; // 名称列左对齐。
  stockCodeColumnId?: Id; // 股票或证券代码按市场前缀轮换，板块代码仅展示。
  rowNumberColumnId?: Id; // 筛选结果和完整列表连续编号，分页显示来源位置，子行留空。
  columns: readonly ListColumn<Id>[]; // 全部可用列配置定义
  columnOrder: Id[]; // 用户配置的列排列顺序
  visibleColumns: Id[]; // 用户勾选显示的可见列
  stockActions?: StockTableActions; // 股票、板块表格显式接入右键所在行的自选操作。
  stockMenuItems?: (code: string) => StockTableMenuItem[];
  resolveStockCode?: (row: Row) => string | undefined; // 交易记录的证券代码与行标识独立。
  rowFilter?: (row: Row) => boolean; // 筛选当前候选，并暂停滚动和键盘翻页。
  getRowKey?: (row: Row) => string; // 稳定的记录身份；重复代码的父子表提供复合键。
  rows: Row[]; // 当前渲染的板块数据行数组
  completeRows?: boolean; // rows 包含全部候选，表格自行计算总数并启用虚拟滚动。
  windowed?: boolean; // TCP 窗口外估算父行，窗口内展示实际父子行。
  windowStart?: number; // 成功窗口的父板块起点。
  total?: number | null; // 首次响应前未知，成功后为父板块总数。
  totalKnown?: boolean;
  scrollResetKey?: string; // 业务范围变化重置滚动位置。
  dataScope?: string; // 当前展示快照的业务范围，交接旧行不参与新范围测量。
  rowInteractionsEnabled?: boolean;
  requestedWindow?: ListDataWindow; // 当前已提交的分页需求。
  windowError?: boolean; // 当前窗口失败，结束键盘等待；仍允许在已加载行之间导航。
  pendingWindow?: boolean; // 新范围响应前暂不根据旧行继续切页。
  maximumWindowCount?: number;
  prefetchWindow?: ListDataWindow; // 预取以此窗口为界，其外已提前读到的行也能显示。
  onWindowChange?: (window: ListDataWindow) => void; // 公共视窗报告按需 start/count。
  viewportEnabled?: boolean; // 隐藏组件停止尺寸驱动请求。
  titles: string[]; // 后端返回的动态覆盖表头标题
  sorting?: ListSorting; // 由 useListSort 提供列标题排序。
  selection: ListSelection<Row>; // 选行时把实际展示的行交给业务。
  headerGap?: number; // 统一表头间距基准 (默认 6px)
  columnWidths?: Partial<Record<Id, number>>; // 各列自定义宽度字典
  onColumnWidthChange?: (columnId: Id, width: number) => void; // 拖动调整列宽过程中的实时回调
  onColumnWidthCommit?: (columnId: Id, width: number) => void; // 释放拖动手柄提交最终列宽的回调
  scalePercent?: number; // 整体缩放百分比 (默认 100)
  fitColumns?: boolean; // 按列宽比例铺满容器，完整展示紧凑表格；不提供横向裁剪和拖动列宽。
  separateHeader?: boolean; // 比例铺满模式可将表头独立放在正文滚动区上方，避免悬浮遮挡。
  rowHeight?: number; // 未缩放行高，须与调用方表格CSS一致。
  fixedRowHeight?: boolean; // 每条记录只有一行时直接计算坐标，不缓存全天几何。
  preserveScrollOnPrepend?: boolean; // 实时倒序列表在头部新增记录时保留屏内锚点，顶部仍跟随最新。
  onScrollOffsetChange?: (offset: number) => void;
  onEndReached?: () => void; // 接近底部或首屏未填满时按需续页。
  emptyText?: string; // 无数据时的占位空状态文案
}

export function ListTable<Id extends string, Row extends { code: string }>({
  // 板块列表核心数据表格组件
  styles,
  defaultColumnWidth,
  resolveColumnLabel,
  resolveHeaderLines,
  formatCell,
  headerAction,
  headerDivider,
  isChildRow,
  nameColumnId,
  rowNumberColumnId = listRowNumberColumn.id as Id,
  stockCodeColumnId = "stockCode" as Id,
  columns,
  columnOrder,
  visibleColumns,
  rows: sourceRows,
  getRowKey = defaultRowKey,
  rowFilter: sourceFilter,
  stockActions,
  stockMenuItems,
  resolveStockCode = defaultRowKey,
  completeRows = false,
  windowed: useWindow = false,
  windowStart: sourceStart = 0,
  total: sourceTotal = null,
  totalKnown: sourceTotalKnown = true,
  scrollResetKey,
  dataScope,
  rowInteractionsEnabled = true,
  requestedWindow = { start: sourceStart, count: LIST_WINDOW_COUNT },
  pendingWindow = false,
  windowError = false,
  maximumWindowCount = MAX_LIST_WINDOW_COUNT,
  prefetchWindow,
  onWindowChange: requestWindow,
  viewportEnabled = true,
  titles,
  sorting,
  selection,
  headerGap = DEFAULT_HEADER_GAP,
  columnWidths,
  onColumnWidthChange,
  onColumnWidthCommit,
  scalePercent = 100,
  fitColumns = false,
  separateHeader = false,
  rowHeight: baseRowHeight = LIST_ROW_HEIGHT,
  preserveScrollOnPrepend = false,
  fixedRowHeight = false,
  onScrollOffsetChange,
  onEndReached: requestMore,
  emptyText,
}: ListTableProps<Id, Row>) {
  const [identitySort, setIdentitySort] = useState<ListIdentitySort | null>(null);
  const { typeId: sourceTypeId, order: sourceOrder = 0, onSort } = sorting ?? {};
  const activeTypeId = identitySort ? undefined : sourceTypeId;
  const windowStart = completeRows ? 0 : sourceStart;
  const ordered = useMemo(
    () =>
      identitySort &&
      sortLoadedListRows(
        sourceRows,
        identitySort,
        windowStart,
        isChildRow,
        resolveStockCode,
        sourceFilter,
      ),
    [sourceRows, identitySort, windowStart, isChildRow, resolveStockCode, sourceFilter],
  );
  const rows = ordered?.rows ?? sourceRows;
  const rowFilter = ordered && sourceFilter ? includeAllRows : sourceFilter;
  const { code: selectedRowCode, select: onRowSelect, navigate: onRowNavigate } = selection;
  const windowed = useWindow || completeRows || !!rowFilter;
  const onEndReached = rowFilter || completeRows ? undefined : requestMore;
  const rowIndices = useMemo(() => {
    let parentIndex = -1;
    let child = 0;
    const indices: { index: number; child: number }[] = [];
    for (const row of rows) {
      if (!isChildRow(row)) {
        parentIndex += 1;
        child = 0;
      } else child += 1;
      indices.push({ index: Math.max(0, parentIndex), child });
    }
    return indices;
  }, [rows, isChildRow]);
  const loadedCount = rows.length ? rowIndices.at(-1)!.index + 1 : 0;
  const total = completeRows ? loadedCount : sourceTotal;
  const totalKnown = completeRows || sourceTotalKnown;
  const onWindowChange = completeRows ? undefined : requestWindow;
  const rowHeight = (baseRowHeight * scalePercent) / 100;
  const headerHeight = headerDivider
    ? LIST_HEADER_HEIGHT
    : (LIST_HEADER_HEIGHT * scalePercent) / 100;
  const detachedHeader = fitColumns && separateHeader;
  const headerActionRef = useRef<HTMLDivElement>(null);
  const focusScope = scrollResetKey ?? "";
  const currentRows =
    rowInteractionsEnabled && (dataScope === undefined || dataScope === focusScope);
  const [stockMenu, setStockMenu] = useState<StockTableTarget | null>(null);
  const menuSerial = useRef(0);
  const closeStockMenu = useCallback(() => setStockMenu(null), []);
  const hasStockMenu = !!(stockActions || stockMenuItems);
  const menuValid =
    hasStockMenu &&
    currentRows &&
    viewportEnabled &&
    stockMenu?.scope === focusScope &&
    rows.some((row) => resolveStockCode(row) === stockMenu?.code);
  if (stockMenu && !menuValid) setStockMenu(null);
  const {
    scrollRef,
    topHeight,
    bottomHeight,
    loadingHeight,
    dragging,
    entries,
    matchingGroups,
    local,
    revealMatchingRow,
    viewportHeight,
    restoringPosition,
  } = useTableViewport({
    scope: scrollResetKey ?? "", // 业务范围变化重置滚动位置。
    dataScope,
    enabled: windowed && viewportEnabled,
    total, // 已确认空列表的零总数不会被当成未知。
    totalKnown,
    start: windowStart,
    rows,
    rowFilter,
    getRowKey,
    isChild: isChildRow,
    rowHeight,
    headerHeight: detachedHeader ? 0 : headerHeight,
    requested: requestedWindow,
    pending: pendingWindow,
    error: windowError,
    maximumWindowCount,
    prefetchWindow,
    onWindowChange,
    preserveScrollOnPrepend,
    fixedRowHeight,
  }); // 表格只展示业务单元格，不自行实现分页或滚动坐标。
  useHorizontalDragScroll(scrollRef, viewportEnabled, focusScope);
  useScrollEnd(
    scrollRef,
    viewportEnabled ? onEndReached : undefined,
    `${focusScope}:${rows.length}`,
    Math.max(80, rowHeight * 3),
  );
  useLayoutEffect(() => {
    if (
      stockMenu &&
      (!stockMenu.row.isConnected ||
        !scrollRef.current?.contains(stockMenu.row) ||
        stockMenu.row.dataset.stockContext !== stockMenu.code)
    )
      closeStockMenu();
  }); // 筛选或虚拟裁剪移除目标时关闭，复用行不能改变捕获目标。
  const empty = rows.length === 0 || (local && matchingGroups.length === 0);
  const navigationRows = useMemo(
    () =>
      windowed
        ? matchingGroups.flatMap((group) =>
            group.rows.map((row, child) => ({
              index: group.dataIndex,
              child,
              row,
              key: getRowKey(row),
            })),
          )
        : rows.map((row, index) => ({ ...rowIndices[index], row, key: getRowKey(row) })),
    [windowed, matchingGroups, rows, rowIndices, getRowKey],
  );
  const navigation = useListRowNavigation({
    scrollRef,
    items: navigationRows,
    selectedCode: selectedRowCode,
    scope: focusScope,
    filter: rowFilter,
    enabled: viewportEnabled && currentRows,
    ready: !restoringPosition,
    loading: pendingWindow,
    failed: windowError,
    loaded: { start: windowStart, count: loadedCount },
    windowed,
    total,
    totalKnown,
    requested: requestedWindow,
    maximumWindowCount,
    rowHeight,
    viewportHeight,
    reveal: revealMatchingRow,
    onWindowChange: local ? undefined : onWindowChange,
    onEndReached,
    onSelect: onRowNavigate ?? onRowSelect,
  });
  const { onRowActivate } = navigation;
  const callbacks = useRef({
    matchingGroups,
    resolveStockCode,
    currentRows,
    onRowActivate,
    onRowSelect,
    onSort,
    onColumnWidthChange,
    onColumnWidthCommit,
  });
  useLayoutEffect(() => {
    callbacks.current = {
      matchingGroups,
      resolveStockCode,
      currentRows,
      onRowActivate,
      onRowSelect,
      onSort,
      onColumnWidthChange,
      onColumnWidthCommit,
    };
  }, [
    matchingGroups,
    resolveStockCode,
    currentRows,
    onRowActivate,
    onRowSelect,
    onSort,
    onColumnWidthChange,
    onColumnWidthCommit,
  ]); // 已缓存的表头和行始终调用最新处理。
  const selectRow = useCallback((row: Row, rowKey: string) => {
    if (!callbacks.current.currentRows) return;
    callbacks.current.onRowActivate(rowKey);
    callbacks.current.onRowSelect(row);
  }, []);
  const sortColumn = useCallback(
    (typeId: string, localSort: ListIdentitySort["by"] | undefined) => {
      if (localSort === "index") {
        setIdentitySort((current) => ({
          by: "index",
          order: current?.by === "index" && current.order === 0 ? 1 : 0,
        }));
      } else if (localSort === "code") {
        const { matchingGroups, resolveStockCode } = callbacks.current;
        setIdentitySort((current) => nextStockCodeSort(current, matchingGroups, resolveStockCode));
      } else {
        setIdentitySort(null);
        if (!identitySort || sourceTypeId !== typeId) callbacks.current.onSort?.(typeId);
      }
    },
    [identitySort, sourceTypeId],
  );
  const onRowDetach = useListRowFocus({
    scrollRef,
    restoreFocus: navigation.restoreFocus,
    scope: focusScope,
    enabled: windowed && viewportEnabled && currentRows,
    ready: !restoringPosition,
    topHeight,
    rowHeight,
    viewportHeight,
  });
  const columnsById = useMemo(() => indexListColumns(columns), [columns]);
  const visibleColumnIds = useMemo(() => new Set(visibleColumns), [visibleColumns]);
  const visible = useMemo(
    () =>
      columnOrder
        .map((id) => columnsById.get(id))
        .filter((column): column is ListColumn<Id> => column !== undefined)
        .filter((column) => visibleColumnIds.has(column.id)),
    [columnOrder, columnsById, visibleColumnIds],
  );
  const titleKey = JSON.stringify(titles);
  const stableTitles = useMemo<string[]>(() => JSON.parse(titleKey), [titleKey]); // 推送中相同内容的新标题数组复用原值。
  const headers = useMemo(
    () =>
      visible.map((column) => {
        const label = resolveColumnLabel(column, stableTitles);
        return { column, label, lines: resolveHeaderLines(column, label) };
      }),
    [visible, stableTitles, resolveColumnLabel, resolveHeaderLines],
  );
  const rowNumberDigits =
    rowNumberColumnId !== undefined && visibleColumnIds.has(rowNumberColumnId)
      ? String(local ? matchingGroups.length : Math.max(total ?? 0, windowStart + loadedCount))
          .length
      : 0;
  const headerKey = useMemo(
    () =>
      JSON.stringify([
        nameColumnId,
        rowNumberColumnId,
        rowNumberDigits,
        headers.map(({ column, lines }) => [column.id, column.typeId, lines]),
      ]),
    [nameColumnId, rowNumberColumnId, rowNumberDigits, headers],
  );
  const { headerRef, minimumWidths } = useListHeaderWidths<Id>(
    headerKey,
    scalePercent,
    viewportEnabled,
  );
  const effectiveColumnWidth = useCallback(
    (id: Id) => {
      const minWidth = minimumWidths[id] ?? MIN_COLUMN_WIDTH;
      if (columnWidths?.[id] !== undefined) return Math.max(columnWidths[id], minWidth);
      if (headerGap >= DEFAULT_HEADER_GAP) {
        return Math.max(defaultColumnWidth(id, headerGap), minWidth);
      }
      const baseWidth = Math.max(defaultColumnWidth(id, DEFAULT_HEADER_GAP), minWidth);
      const ratio = Math.max(
        0,
        (headerGap - MIN_HEADER_GAP) / (DEFAULT_HEADER_GAP - MIN_HEADER_GAP),
      );
      return Math.round(minWidth + (baseWidth - minWidth) * ratio);
    },
    [columnWidths, defaultColumnWidth, headerGap, minimumWidths],
  );
  const dragStateRef = useRef<{
    // 拖拽调整列宽状态引用 (避免触发重新渲染)
    columnId: Id; // 当前拖拽的列 ID
    startX: number; // 按下时的鼠标屏幕 X 坐标
    startWidth: number; // 按下时的初始基准列宽
    latestWidth: number; // 拖动过程中的最新计算列宽
    minimumWidth: number; // 本次手势只读取一次缓存下限。
    changed: boolean; // 实际列宽发生变化才提交，点击和触底不产生多余保存。
  } | null>(null);

  const handleResizePointerDown = useCallback(
    (
      // 调整列宽手柄按下事件处理函数
      columnId: Id, // 目标列标识
      event: React.PointerEvent<HTMLSpanElement>, // 指针事件
    ) => {
      if (event.button !== 0) return; // 仅响应鼠标左键按下
      event.stopPropagation(); // 阻止事件冒泡 (防止触发整列排序)
      event.preventDefault(); // 阻止浏览器默认文本选中行为
      event.currentTarget.setPointerCapture(event.pointerId); // 捕获指针事件

      const startWidth = effectiveColumnWidth(columnId); // 获取已经满足标题下限的显示列宽。
      dragStateRef.current = {
        // 记录拖拽初始状态
        columnId,
        startX: event.clientX,
        startWidth,
        latestWidth: startWidth,
        minimumWidth: minimumWidths[columnId] ?? MIN_COLUMN_WIDTH, // 拖动不重复测量标题。
        changed: false,
      };
    },
    [effectiveColumnWidth, minimumWidths],
  );

  const handleResizePointerMove = useCallback(
    (event: React.PointerEvent<HTMLSpanElement>) => {
      // 调整列宽移动事件处理函数
      if (!event.currentTarget.hasPointerCapture(event.pointerId) || !dragStateRef.current) return;
      event.stopPropagation(); // 阻止事件冒泡
      event.preventDefault();
      const scale = (scalePercent ?? 100) / 100; // 获取当前视图整体缩放系数
      const delta = (event.clientX - dragStateRef.current.startX) / scale; // 将屏幕物理像素位移折算为未缩放逻辑宽度差
      const nextWidth = Math.max(
        // 限制不得压住完整标题及下次选中时的箭头。
        dragStateRef.current.minimumWidth,
        Math.round(dragStateRef.current.startWidth + delta),
      );
      const previousWidth = dragStateRef.current.latestWidth; // 相同逻辑像素宽度无需再次通知。
      dragStateRef.current.latestWidth = nextWidth; // 记录最新宽度
      if (nextWidth !== previousWidth) {
        dragStateRef.current.changed = true;
        callbacks.current.onColumnWidthChange?.(dragStateRef.current.columnId, nextWidth); // 已到下限时不重复更新。
      }
    },
    [scalePercent],
  );

  const handleResizePointerUp = useCallback((event: React.PointerEvent<HTMLSpanElement>) => {
    // 调整列宽释放事件处理函数
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    event.stopPropagation(); // 阻止事件冒泡到表头排序
    event.preventDefault();
    const drag = dragStateRef.current;
    dragStateRef.current = null; // 释放捕获前清理，避免丢失捕获事件再次提交。
    try {
      event.currentTarget.releasePointerCapture(event.pointerId); // 释放指针捕获
    } catch {
      // 捕获可能已由浏览器提前释放，静默忽略
    }
    if (drag?.changed) {
      // 提交最终拖拽宽度并清理状态
      const { columnId, latestWidth } = drag;
      callbacks.current.onColumnWidthCommit?.(columnId, latestWidth); // 提交持久化存储
    }
  }, []);

  const handleResizePointerCancel = useCallback(() => {
    // 调整列宽取消或丢失事件处理函数
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    if (drag?.changed) {
      const { columnId, latestWidth } = drag;
      callbacks.current.onColumnWidthCommit?.(columnId, latestWidth); // 提交当前已展示宽度保持一致
    }
  }, []);

  const autoSizedColumnRef = useRef<{ id: Id; width: number } | null>(null);
  const handleResizeDoubleClick = useCallback(
    (columnId: Id, event: React.MouseEvent<HTMLSpanElement>) => {
      event.stopPropagation(); // 阻止冒泡触发排序
      event.preventDefault();
      const table = event.currentTarget.closest("table");
      const index = visible.findIndex((column) => column.id === columnId);
      if (!table || index < 0) return;
      const width = measureListColumnWidth(
        table,
        index,
        Math.max(minimumWidths[columnId] ?? 0, MIN_COLUMN_WIDTH),
        scalePercent,
      );
      autoSizedColumnRef.current = { id: columnId, width };
      callbacks.current.onColumnWidthChange?.(columnId, width);
      callbacks.current.onColumnWidthCommit?.(columnId, width);
    },
    [visible, minimumWidths, scalePercent],
  );
  const resolvedWidths = useMemo(
    () => visible.map((column) => effectiveColumnWidth(column.id)),
    [visible, effectiveColumnWidth],
  );
  const tableWidth = useMemo(
    () => resolvedWidths.reduce((total, width) => total + width, 0),
    [resolvedWidths],
  );
  const measuredColumnRange = useListColumnRange(
    scrollRef,
    resolvedWidths,
    scalePercent,
    viewportEnabled && !fitColumns,
  );
  const columnRange = fitColumns ? { start: 0, end: visible.length } : measuredColumnRange;
  const tableStyle = {
    width: fitColumns
      ? "calc(100% - var(--sector-header-action-width, 0px))"
      : `calc(${tableWidth}px * var(--sector-scale))`,
  };
  const bodyColumns = useMemo(
    () =>
      columnRange.start === 0 && columnRange.end === visible.length
        ? visible
        : visible.slice(columnRange.start, columnRange.end),
    [visible, columnRange.start, columnRange.end],
  ); // 完整表头和列宽负责布局，表体只格式化当前横向范围。
  const tableColumns = useMemo(
    () => (
      <colgroup>
        {visible.map((column) => {
          const width = effectiveColumnWidth(column.id); // 全表宽度与单列使用同一下限。
          return (
            <col
              key={column.id}
              style={{
                width: fitColumns
                  ? `${(width / tableWidth) * 100}%`
                  : `calc(${width}px * var(--sector-scale))`,
              }} // 动态绑定列宽样式
            />
          );
        })}
      </colgroup>
    ),
    [visible, effectiveColumnWidth, fitColumns, tableWidth],
  ); // 独立表头和正文共用同一列宽定义。
  const tableHeader = useMemo(
    () => (
      <thead>
        <tr ref={headerRef}>
          {headers.map(({ column, label: resolvedLabel, lines: headerLines }, index) => {
            const width = effectiveColumnWidth(column.id); // 拖动内也保证标题完整。
            const sortTypeIds = column.sortTypeIds;
            const sortIndex = sortTypeIds?.findIndex((id) => id === activeTypeId) ?? -1;
            const role = resolveColumnRole(column, nameColumnId, rowNumberColumnId);
            const identityColumn =
              role === "index" ? "index" : column.id === stockCodeColumnId ? "code" : undefined;
            const activeSort = identityColumn
              ? identitySort?.by === identityColumn
              : (activeTypeId !== undefined && column.typeId === activeTypeId) || sortIndex >= 0;
            const order = identitySort?.by === "index" ? identitySort.order : sourceOrder;
            const nextSortTypeId = identityColumn
              ? column.id
              : sourceTypeId !== undefined &&
                (sortTypeIds?.length
                  ? sortTypeIds[(sortIndex + 1) % sortTypeIds.length]
                  : column.typeId);
            const align = resolveColumnAlign(column, role, index);
            return (
              <th
                key={column.id}
                aria-colindex={index + 1}
                data-column-id={column.id} // 测量缓存使用稳定列标识。
                data-column-role={role}
                data-align={align}
                data-sortable={nextSortTypeId ? "true" : undefined}
                scope="col"
                className={styles.headerCell}
                style={{
                  width: fitColumns
                    ? `${(width / tableWidth) * 100}%`
                    : `calc(${width}px * var(--sector-scale))`,
                }} // 列宽样式
                {...mouseDownAction<HTMLTableCellElement>((event) => {
                  if ((event.target as HTMLElement).closest('[role="separator"]')) return;
                  if (nextSortTypeId) sortColumn(nextSortTypeId, identityColumn);
                })}
                aria-sort={
                  // 仅当前排序列声明 aria-sort，其余列不设 aria-sort="none"
                  activeSort
                    ? identitySort?.by === "code"
                      ? "other"
                      : order === 1
                        ? "descending"
                        : "ascending"
                    : undefined
                }
              >
                <span className={styles.headerDividerLeft} aria-hidden="true" />
                <div className={styles.headerCellInner} data-list-header-inner>
                  {nextSortTypeId ? (
                    <button
                      type="button"
                      aria-label={
                        sortTypeIds?.length ? `切换${headerLines.join("与")}排序` : undefined
                      }
                    >
                      {column.id === stockCodeColumnId ? (
                        <span data-list-header-content className={styles.headerLabel}>
                          {resolvedLabel}
                        </span>
                      ) : (
                        <ListSortLabel
                          lines={headerLines}
                          active={!!activeSort}
                          order={order}
                          highlightedLine={sortTypeIds?.length ? sortIndex : undefined}
                        />
                      )}
                    </button>
                  ) : (
                    <span className={styles.headerLabel} data-list-header-content>
                      {resolvedLabel}
                    </span>
                  )}
                  {role === "index" && (
                    <span
                      className={styles.rowNumberMeasure}
                      aria-hidden="true"
                      data-list-header-content
                      style={{ inlineSize: `${rowNumberDigits}ch` }}
                    />
                  )}
                </div>
                {!fitColumns ? ( // 固定列宽模式每列均可调宽，包括末列和仅显示一列时。
                  <span
                    className={styles.columnResizeHandle} // 列宽拖动手柄样式
                    role="separator" // 无障碍分隔条角色
                    aria-orientation="vertical" // 垂直方向
                    aria-label={`调整${column.label}列宽`} // 无障碍提示
                    onPointerDown={(event) => handleResizePointerDown(column.id, event)} // 按下手柄
                    onPointerMove={handleResizePointerMove} // 拖动手柄
                    onPointerUp={handleResizePointerUp} // 释放手柄
                    onPointerCancel={handleResizePointerCancel} // 取消拖动
                    onLostPointerCapture={handleResizePointerCancel} // 丢失捕获
                    onClick={(event) => {
                      // 阻止点击手柄冒泡触发排序列点击
                      event.stopPropagation();
                      event.preventDefault();
                    }}
                    onDoubleClick={(event) => handleResizeDoubleClick(column.id, event)} // 双击适配标题及当前已加载内容。
                  >
                    <span className={styles.columnResizeLine} />
                  </span>
                ) : (
                  <span className={styles.headerDividerRight} aria-hidden="true" />
                )}
              </th>
            );
          })}
        </tr>
      </thead>
    ),
    [
      effectiveColumnWidth,
      fitColumns,
      tableWidth,
      headerRef,
      headers,
      styles,
      nameColumnId,
      rowNumberColumnId,
      rowNumberDigits,
      activeTypeId,
      stockCodeColumnId,
      sourceTypeId,
      sourceOrder,
      identitySort,
      sortColumn,
      handleResizePointerDown,
      handleResizePointerMove,
      handleResizePointerUp,
      handleResizePointerCancel,
      handleResizeDoubleClick,
    ],
  ); // 滚动和行情只更新表体；标题、排序、列宽变化更新表头。

  useLayoutEffect(() => {
    const pending = autoSizedColumnRef.current;
    const viewport = scrollRef.current;
    if (!pending || !viewport || effectiveColumnWidth(pending.id) !== pending.width) return;
    autoSizedColumnRef.current = null;
    const cell = Array.from(headerRef.current?.cells ?? []).find(
      (candidate) => candidate.dataset.columnId === pending.id,
    );
    if (!cell) return;
    const right =
      headerActionRef.current?.getBoundingClientRect().left ??
      viewport.getBoundingClientRect().left + viewport.clientLeft + viewport.clientWidth;
    const overflow = cell.getBoundingClientRect().right - right;
    if (overflow > 0) viewport.scrollLeft += overflow;
  }); // 适配宽度提交后保证该列右边界可见，不移动纵向位置。

  const content = (
    <div
      className={styles.tableScroll}
      data-row-navigation-pending={navigation.pending || undefined}
      onScroll={(event) => onScrollOffsetChange?.(event.currentTarget.scrollTop)}
      style={{
        overflowAnchor: windowed ? "none" : undefined,
        overflowY: windowed && local && empty ? "hidden" : undefined,
        maxHeight:
          windowed && !local && onWindowChange
            ? Math.floor((maximumWindowCount * 2) / 3) * rowHeight +
              (detachedHeader ? 0 : headerHeight)
            : undefined,
      }}
      ref={scrollRef}
      tabIndex={0}
      onKeyDown={navigation.onKeyDown}
      onKeyUp={navigation.onKeyUp}
      onFocusCapture={navigation.onFocusCapture}
      onBlurCapture={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          navigation.onBlur();
      }}
      onContextMenu={(event) => {
        if (event.defaultPrevented || !currentRows) return;
        const row =
          event.target instanceof Element
            ? event.target.closest<HTMLTableRowElement>("tr[data-stock-context]")
            : null;
        const code = row?.dataset.stockContext;
        if (
          !hasStockMenu ||
          !viewportEnabled ||
          !row ||
          !code ||
          !event.currentTarget.contains(row)
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        setStockMenu({
          id: ++menuSerial.current,
          code,
          x: event.clientX,
          y: event.clientY,
          row,
          scope: focusScope,
          openedByPointer: isPointerContextMenu(event.nativeEvent),
        });
      }}
    >
      <table
        data-list-table
        className={`${styles.table} ${!fitColumns ? styles.resizableTable : ""}`}
        aria-colcount={visible.length || undefined}
        style={tableStyle}
      >
        {tableColumns}
        {!detachedHeader && tableHeader}
        <tbody data-list-table-rows>
          {
            windowed && topHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  className={styles.windowSpacer}
                  colSpan={visible.length}
                  style={{ height: topHeight }}
                />
              </tr>
            ) /* 顶部占位保持滚动位置。 */
          }
          {windowed
            ? entries.flatMap((entry) =>
                entry.rows.map((row, childIndex) => (
                  <MemoListTableRow
                    key={`${entry.index}:${childIndex}`} // 原始记录位置不随筛选结果数量改变。
                    row={row}
                    rowKey={getRowKey(row)}
                    stockCode={hasStockMenu && viewportEnabled ? resolveStockCode(row) : undefined}
                    rowIndex={entry.rowIndex}
                    rowNumber={
                      ordered?.numbers.get(row) ??
                      (local ? entry.displayIndex + 1 : entry.rowIndex + 1)
                    }
                    childIndex={childIndex}
                    focusScope={focusScope}
                    onDetach={onRowDetach}
                    columns={bodyColumns}
                    columnOffset={columnRange.start}
                    fullColumnCount={visible.length}
                    selected={row.code === selectedRowCode}
                    onSelect={selectRow}
                    styles={styles}
                    nameColumnId={nameColumnId}
                    rowNumberColumnId={rowNumberColumnId}
                    formatCell={formatCell}
                  />
                )),
              ) // 新快照一次性替换窗口，旧缓存交集在等待期间继续显示。
            : rows.map((row, rowIndex) => (
                <MemoListTableRow
                  key={rowIndex} // 表格行按固定位置更新，重复板块代码不造成旧行残留
                  row={row}
                  rowKey={getRowKey(row)}
                  stockCode={hasStockMenu && viewportEnabled ? resolveStockCode(row) : undefined}
                  rowIndex={rowIndices[rowIndex].index}
                  rowNumber={ordered?.numbers.get(row) ?? rowIndices[rowIndex].index + 1}
                  childIndex={rowIndices[rowIndex].child}
                  focusScope={focusScope}
                  onDetach={onRowDetach}
                  columns={bodyColumns}
                  columnOffset={columnRange.start}
                  fullColumnCount={visible.length}
                  selected={row.code === selectedRowCode}
                  onSelect={selectRow}
                  styles={styles}
                  nameColumnId={nameColumnId}
                  rowNumberColumnId={rowNumberColumnId}
                  formatCell={formatCell}
                />
              ))}
          {windowed && loadingHeight > 0 && (
            <tr>
              <td
                colSpan={visible.length}
                className={
                  prefetchWindow && !windowError ? styles.windowSpacer : styles.filteredEmpty
                }
                style={{
                  height: loadingHeight,
                  backgroundPositionY: prefetchWindow ? `-${topHeight % rowHeight}px` : undefined,
                }}
                role="status"
              >
                {!dragging && windowError ? "目标区域加载失败" : null}
              </td>
            </tr>
          )}
          {
            windowed && bottomHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  className={styles.windowSpacer}
                  colSpan={visible.length}
                  style={{ height: bottomHeight }}
                />
              </tr>
            ) /* 底部占位由 total 决定。 */
          }
        </tbody>
      </table>
      {stockMenu && menuValid && (
        <StockTableMenu
          key={stockMenu.id}
          target={stockMenu}
          actions={stockActions}
          items={stockMenuItems?.(stockMenu.code)}
          onClose={closeStockMenu}
        />
      )}
      {empty && emptyText && (
        <div className={styles.emptyState} role="status">
          {emptyText}
        </div>
      )}
    </div>
  );
  return detachedHeader || headerAction || headerDivider ? (
    <div
      className={`${styles.tableViewport} ${headerAction ? styles.withHeaderAction : ""}`}
      data-list-header-divider={headerDivider || undefined}
    >
      {detachedHeader && (
        <div className={styles.tableHeaderViewport}>
          <table className={styles.table} style={tableStyle} data-list-table>
            {tableColumns}
            {tableHeader}
          </table>
        </div>
      )}
      {content}
      {headerAction && (
        <div
          ref={headerActionRef}
          className={styles.headerAction}
          role="group"
          aria-label="表头操作"
        >
          {headerAction}
        </div>
      )}
    </div>
  ) : (
    content
  );
}

function ListTableRow<Id extends string, Row extends { code: string }>({
  row,
  rowKey,
  stockCode,
  rowIndex,
  rowNumber,
  childIndex = 0,
  focusScope,
  onDetach,
  columns,
  columnOffset,
  fullColumnCount,
  selected,
  onSelect,
  styles,
  nameColumnId,
  rowNumberColumnId,
  formatCell,
}: {
  row: Row;
  rowKey: string;
  stockCode: string | undefined;
  rowIndex: number;
  rowNumber: number;
  childIndex?: number;
  focusScope: string;
  onDetach: (
    element: HTMLTableRowElement,
    position: { scope: string; rowIndex: number; childIndex: number },
  ) => void;
  columns: ListColumn<Id>[];
  columnOffset: number;
  fullColumnCount: number;
  selected: boolean;
  onSelect: (row: Row, rowKey: string) => void;
  styles: Record<string, string>;
  nameColumnId: Id;
  rowNumberColumnId?: Id;
  formatCell: ListTableProps<Id, Row>["formatCell"];
}) {
  const rowRef = useCallback(
    (element: HTMLTableRowElement | null) => {
      if (element) return () => onDetach(element, { scope: focusScope, rowIndex, childIndex });
    },
    [onDetach, focusScope, rowIndex, childIndex],
  );
  const cells = useMemo(
    () =>
      columns.map((column, columnIndex) => {
        const role = resolveColumnRole(column, nameColumnId, rowNumberColumnId);
        const align = resolveColumnAlign(column, role, columnOffset + columnIndex);
        return (
          <td
            key={column.id}
            aria-colindex={columnOffset + columnIndex + 1}
            data-column-role={role}
            data-align={align}
          >
            {column.id === rowNumberColumnId
              ? childIndex === 0
                ? rowNumber
                : null
              : formatCell(column, row, rowIndex)}
          </td>
        );
      }),
    [
      columns,
      columnOffset,
      nameColumnId,
      rowNumberColumnId,
      childIndex,
      rowNumber,
      formatCell,
      row,
      rowIndex,
    ],
  ); // 选中变化只更新行状态，行情、列配置或格式化规则变化才重建单元格。
  const activateRow = (event: MouseEvent<HTMLTableRowElement>) => {
    const { target, currentTarget } = event;
    if (
      !(target instanceof Element) ||
      !currentTarget.contains(target) ||
      target.closest(
        "button, input, select, textarea, a, label, [role='button'], [contenteditable]:not([contenteditable='false'])",
      )
    )
      return;
    currentTarget.focus({ preventScroll: true });
    onSelect(row, rowKey);
  };
  return (
    <tr
      ref={rowRef}
      data-stock-context={stockCode && /^\d{6}$/.test(stockCode) ? stockCode : undefined}
      data-list-row-key={rowKey}
      data-list-row-index={rowIndex}
      data-list-child-index={childIndex}
      className={selected ? styles.selectedRow : undefined}
      aria-selected={selected}
      tabIndex={0}
      {...mouseDownAction(activateRow)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onSelect(row, rowKey);
        }
      }}
    >
      {columnOffset > 0 && (
        <td className={styles.columnSpacer} aria-hidden="true" colSpan={columnOffset} />
      )}
      {cells}
      {columnOffset + columns.length < fullColumnCount && (
        <td
          className={styles.columnSpacer}
          aria-hidden="true"
          colSpan={fullColumnCount - columnOffset - columns.length}
        />
      )}
    </tr>
  ); // 增量保留未变行引用，因此这些行不重新执行单元格格式化。
}
const MemoListTableRow = memo(ListTableRow) as typeof ListTableRow; // 未变行保留引用时跳过重复格式化。
