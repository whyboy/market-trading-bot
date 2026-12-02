import { useState } from "react";
import type { ComponentInstance } from "@shared/domain/componentInstance";

export function useTradingWidget(
  componentType: string,
  defaults: () => unknown,
  parse: (settings: unknown) => unknown,
) {
  const id = `trading-${componentType}`;
  const [instance, setInstance] = useState<ComponentInstance>(() => {
    let settings = defaults();
    const saved = localStorage.getItem(id);
    if (saved) {
      try {
        settings = parse(JSON.parse(saved));
      } catch {
        // An older layout can contain settings this widget no longer supports.
      }
    }
    return { id, componentType, settingsVersion: 1, settings, children: [] };
  });
  const save = (next: ComponentInstance) => {
    const settings = parse(next.settings);
    localStorage.setItem(id, JSON.stringify(settings));
    setInstance({ ...next, settings });
  };
  return [instance, save] as const;
}
