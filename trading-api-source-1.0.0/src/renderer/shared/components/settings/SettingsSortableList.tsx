import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"; // 沿用板块列表设置页的拖拽交互
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"; // 纵向排序与键盘移动能力
import { CSS } from "@dnd-kit/utilities"; // 转换原生拖拽位移
import { GripVertical } from "lucide-react";
import { useState, type ReactNode } from "react"; // 只在公共列表内管理当前拖拽项
import styles from "./SettingsSortableList.module.css"; // 统一行、占位和浮层样式

export interface SettingsSortableListProps<Id extends string> {
  items: Id[]; // 按显示顺序传入稳定且唯一的行 ID
  renderItem: (id: Id) => ReactNode; // 业务方提供行内容，浮层使用同一内容
  onReorder: (items: Id[]) => void; // 仅在有效放置且顺序变化时返回完整新顺序
  ariaLabel: string; // 无障碍列表名称
  getItemClassName?: (id: Id) => string; // 业务行内容布局与显隐状态样式
  onItemClick?: (id: Id) => void; // 可选整行点击交互，复选框等控件自行隔离事件
}

interface SettingsSortableRowProps {
  id: string; // 连接排序上下文的稳定标识
  children: ReactNode; // 行内容由调用方提供
  className?: string; // 业务样式叠加在公共拖动行上
  onClick?: () => void; // 行点击由业务方处理
}

function SettingsSortableRow({ id, children, className, onClick }: SettingsSortableRowProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id, // 每行注册独立排序节点
  });
  const transitionStyle = isDragging
    ? undefined
    : transition
      ? `${transition}, background-color 120ms ease-out`
      : undefined; // 沿用板块列表动画，拖拽中关闭过渡

  return (
    <div
      ref={setNodeRef}
      className={`${styles.row} ${isDragging ? styles.isDragging : ""} ${className ?? ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition: transitionStyle }}
      {...attributes}
      {...listeners}
      onClick={() => {
        if (isDragging) return; // 拖动中不触发行点击
        onClick?.(); // 保留业务组件原有整行勾选交互
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return; // 复选框等子控件的键盘交互不触发整行拖拽
        listeners?.onKeyDown?.(event); // 聚焦整行时保留键盘排序
      }}
    >
      {children}
      <GripVertical className={styles.grip} size={16} aria-hidden="true" />
    </div>
  );
}

/** 公共设置列表：整行空白区域拖动，业务控件独立交互，排序由调用方持有。 */
export function SettingsSortableList<Id extends string>({
  items,
  renderItem,
  onReorder,
  ariaLabel,
  getItemClassName,
  onItemClick,
}: SettingsSortableListProps<Id>) {
  const [activeId, setActiveId] = useState<Id | null>(null); // 仅保存浮层所需的临时拖拽 ID
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), // 移动 5px 后激活，点击不误拖
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }), // 空格抓取、方向键移动、空格放下
  );

  function startDrag({ active }: DragStartEvent) {
    const id = items.find((candidate) => candidate === active.id); // 仅识别当前列表的项
    if (id === undefined) return; // 未注册项不启动业务拖动状态
    setActiveId(id); // 记录当前浮层内容
  }

  function clearDrag() {
    setActiveId(null); // 清理临时浮层
  }

  function endDrag({ active, over }: DragEndEvent) {
    clearDrag(); // 放置或落到列表外都清理浮层
    if (!over || active.id === over.id) return; // 无目标或顺序未变时不调用业务回调
    const from = items.findIndex((id) => id === active.id); // 当前被拖行位置
    const to = items.findIndex((id) => id === over.id); // 放置目标位置
    if (from < 0 || to < 0) return; // 不消费未知或跨列表 ID
    onReorder(arrayMove(items, from, to)); // 返回完整新顺序，不修改输入数组
  }

  function renderRow(id: Id) {
    return (
      <SettingsSortableRow
        key={id}
        id={id}
        className={getItemClassName?.(id)}
        onClick={onItemClick ? () => onItemClick(id) : undefined}
      >
        {renderItem(id)}
      </SettingsSortableRow>
    );
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={startDrag}
      onDragCancel={clearDrag}
      onDragEnd={endDrag}
    >
      <SortableContext items={items} strategy={verticalListSortingStrategy}>
        <div
          className={styles.list}
          role="group"
          aria-label={ariaLabel}
          data-settings-sorting={activeId !== null ? "" : undefined}
        >
          {items.map(renderRow)}
        </div>
      </SortableContext>
      <DragOverlay zIndex={1000}>
        {activeId !== null ? (
          <div
            className={`${styles.row} ${styles.isOverlay} ${getItemClassName?.(activeId) ?? ""}`}
            aria-hidden="true"
            inert
          >
            {renderItem(activeId)}
            <GripVertical className={styles.grip} size={16} aria-hidden="true" />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}
