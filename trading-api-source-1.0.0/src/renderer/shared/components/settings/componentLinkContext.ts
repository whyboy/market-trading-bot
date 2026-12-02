import { createContext } from "react";
import type { SettingsSection } from "./ComponentSettingsPanel";

/** 宿主为业务设置面板补充统一联动分类，工具弹窗不提供此上下文。 */
export const ComponentLinkSettingsContext = createContext<SettingsSection | null>(null);
