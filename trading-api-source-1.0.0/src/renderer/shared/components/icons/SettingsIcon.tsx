import type { LucideProps } from "lucide-react";
import { settingsIconPath } from "./settingsIconPath";

export function SettingsIcon({ size = 24, strokeWidth = 1.5, ...props }: LucideProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d={settingsIconPath} />
    </svg>
  );
}
