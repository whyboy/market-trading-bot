import { PanelTop, PanelLeft } from "lucide-react";
import type { NavigationPosition } from "../table/layout";
import { SettingsCategoryTabs } from "./SettingsCategoryTabs";

export function NavigationPositionSetting({
  value,
  onChange,
  disabled,
}: {
  value: NavigationPosition;
  onChange: (value: NavigationPosition) => void;
  disabled?: boolean;
}) {
  return (
    <SettingsCategoryTabs
      label="导航位置"
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={[
        { value: "top", label: "顶部导航" },
        { value: "left", label: "左侧导航" },
      ]}
      renderLabel={(option) => (
        <>
          {option.value === "top" ? <PanelTop size={16} /> : <PanelLeft size={16} />}
          {option.label}
        </>
      )}
    />
  );
}
