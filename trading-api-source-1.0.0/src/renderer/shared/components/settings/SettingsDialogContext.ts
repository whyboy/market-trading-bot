import { createContext, useContext } from "react";
import type { SettingsDialog } from "./settingsDialogState";

type SettingsDialogActions = {
  open: (dialog: SettingsDialog) => void;
  close: (dialog?: SettingsDialog) => void;
};
export const SettingsDialogActionsContext = createContext<SettingsDialogActions | null>(null);
export const SettingsDialogContext = createContext<{
  active: SettingsDialog | null;
  open: (dialog: SettingsDialog) => void;
  close: (dialog?: SettingsDialog) => void;
} | null>(null);

/** 行情组件只订阅稳定的打开动作，弹窗切换不让全部登录门禁重渲染。 */
export function useSettingsDialogActions() {
  const context = useContext(SettingsDialogActionsContext);
  if (!context) throw new Error("缺少页面设置弹窗宿主。");
  return context;
}

export function useSettingsDialog() {
  const context = useContext(SettingsDialogContext);
  if (!context) throw new Error("缺少页面设置弹窗宿主。");
  return context;
}
