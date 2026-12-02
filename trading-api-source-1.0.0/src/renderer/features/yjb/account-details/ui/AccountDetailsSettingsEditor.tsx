import { useEffect, useRef, useState } from "react";
import type { SettingsEditorProps } from "../../../../shared/components/types";
import { ComponentSettingsPanel } from "../../../../shared/components/settings";
import {
  parseAccountDetailsSettings,
  createDefaultAccountDetailsSettings,
} from "../model/settings";
import { accountDetailsPreview } from "./previewSettings";
export function AccountDetailsSettingsEditor({ instance, onSave, onClose }: SettingsEditorProps) {
  const [draft, setDraft] = useState(() => parseAccountDetailsSettings(instance.settings));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  useEffect(() => () => accountDetailsPreview.clear(instance.id), [instance.id]);
  const change = (next: typeof draft) => {
    if (running.current) return;
    setDraft(next);
    accountDetailsPreview.set(instance.id, next);
    setError(null);
  };
  const dismiss = () => {
    if (running.current) return;
    accountDetailsPreview.clear(instance.id);
    onClose();
  };
  return (
    <ComponentSettingsPanel
      title="账户详情设置"
      sections={[]}
      scale={{
        value: draft.scalePercent,
        onChange: (scalePercent) => change({ scalePercent: Math.max(50, scalePercent) }),
      }}
      saving={saving}
      saveError={error}
      onCancel={dismiss}
      onReset={() => change(createDefaultAccountDetailsSettings())}
      onConfirm={async () => {
        if (running.current) return;
        running.current = true;
        setSaving(true);
        setError(null);
        try {
          await onSave({ ...instance, settings: draft });
        } catch {
          setError("保存失败，请重试。");
          return;
        } finally {
          running.current = false;
          setSaving(false);
        }
        dismiss();
      }}
    />
  );
}
