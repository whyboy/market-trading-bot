import type { LucideIcon } from "lucide-react";
import type { ComponentType } from "react";
import type { ComponentInstance } from "../../../shared/domain/componentInstance";
import type { ComponentLinkCapabilities } from "../../../shared/domain/componentLink";

/** Widget 组件接收的 props（所有组件必须实现此接口）*/
export interface WidgetProps {
  instance: ComponentInstance;
  /** 仅用于交互和尺寸观察；组件的数据需求持续到关闭或业务参数停用。 */
  visible: boolean;
  editable: boolean;
  onChange: (instance: ComponentInstance) => void;
  /** 宿主提供的添加入口；只读或独立容器可不提供。 */
  onRequestAddComponent?: (instanceId: string) => void;
}

/** 设置编辑器组件接收的 props */
export interface SettingsEditorProps {
  instance: ComponentInstance;
  /** 宿主统一设置有草稿时，即使业务设置未改动也需提交。 */
  hasHostChanges?: boolean;
  onClose: () => void;
  onSave: (instance: ComponentInstance) => Promise<void> | void;
}

/** 懒加载模块解析器类型 */
type LazyComponent<P> = () => Promise<{ default: ComponentType<P> }>;

export type ComponentSource = "kph" | "dfcf" | "gjzq" | "tdx" | "ths" | "other";

export interface ComponentDefinition {
  type: string;
  name: string;
  /** 首项对应功能目录，其余项用于跨来源组件的菜单筛选。 */
  sources: readonly [ComponentSource, ...ComponentSource[]];
  category: "table" | "card" | "order-book" | "trading" | "kline" | "text" | "other";
  icon: LucideIcon;
  version: number;
  /** 布局容器或内部分区需响应编辑状态时声明；其余 Widget 保持 editable=false。 */
  consumesLayoutEditing?: boolean;
  /** 未登录时宿主不挂载此组件，停止其行情需求与重试。 */
  requiresAccount?: boolean | "tdx";
  /** 首次联动的数据来源；板块成分股优先于其他股票列表。 */
  initialSelectionSource?: "sector" | "sector-stocks" | "stock";
  createDefaultSettings: () => ComponentInstance["settings"];

  /**
   * 懒加载 Widget 组件。
   * ComponentHost 使用 React.lazy() 按需加载，不影响初始 bundle。
   */
  Widget: LazyComponent<WidgetProps>;

  /**
   * 设置编辑器随工作区加载；null 时宿主仍提供联动中心。
   */
  SettingsEditor: ComponentType<SettingsEditorProps> | null;
  /** 按实际业务能力声明发送和接收方向，宿主统一提供联动中心。 */
  linkage?: ComponentLinkCapabilities;
}
