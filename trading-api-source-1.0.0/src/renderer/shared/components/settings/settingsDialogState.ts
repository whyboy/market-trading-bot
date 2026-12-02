export type SettingsDialog =
  | { kind: "account"; section?: string }
  | { kind: "component"; id: string };
