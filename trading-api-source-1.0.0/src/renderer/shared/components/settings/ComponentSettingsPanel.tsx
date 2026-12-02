import { Monitor, X } from "lucide-react";
import { LIST_SCALE_PERCENT } from "@shared/domain/listSettings";
import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePanelDrag } from "../window/usePanelDrag";
import { SettingsSlider } from "./SettingsSlider";
import styles from "./ComponentSettingsPanel.module.css";
import { ComponentLinkSettingsContext } from "./componentLinkContext";

export interface SettingsSection {
  id: string;
  name: string;
  icon?: ReactNode;
  content: ReactNode;
}

export interface ScaleConfig {
  value: number;
  onChange: (value: number) => void;
  content?: ReactNode; // 整体缩放页内的附加业务控件
}

export interface ComponentSettingsPanelProps {
  /** 弹窗名称，默认“设置” */
  title?: string;
  /** 与关闭按钮同栏的内容，提供时替换可见标题。 */
  headerContent?: ReactNode;
  /** 整体缩放配置（固定为左侧导航第一项） */
  scale?: ScaleConfig;
  /** 业务设置分类导航列表 */
  sections?: SettingsSection[];
  /** 受控的当前激活导航项 ID */
  activeSectionId?: string;
  /** 默认初始激活导航项 ID */
  defaultSectionId?: string;
  /** 切换导航项回调 */
  onSectionChange?: (sectionId: string) => void;
  /** 恢复默认回调（提供时左下角显示“恢复默认”按钮） */
  onReset?: () => void;
  resetDisabled?: boolean;
  /** 取消回调 */
  onCancel: () => void;
  /** 确认/保存回调 */
  onConfirm?: () => void | Promise<void>;
  /** 无需提交操作的工具弹窗可隐藏底栏。 */
  showFooter?: boolean;
  /** 自动保存面板可只保留主操作；标题关闭与 Esc 不受影响。 */
  showCancel?: boolean;
  /** 关闭按钮的无障碍名称，默认“关闭设置”。 */
  closeLabel?: string;
  restoreFocus?: boolean;
  /** 是否正在保存 */
  saving?: boolean;
  /** 保存失败错误提示文案 */
  saveError?: string | null;
  /** 自动保存等无需确认操作的状态。 */
  footerMessage?: ReactNode;
  /** 确认按钮文字，默认“确认” */
  confirmLabel?: string;
  /** 取消按钮文字，默认“取消” */
  cancelLabel?: string;
  /** 恢复默认按钮文字，默认“恢复默认” */
  resetLabel?: string;
  /** 较宽的表单使用宽版，窄窗口下将分类移到正文上方。 */
  size?: "wide";
  className?: string;
  children?: ReactNode;
}

export function ComponentSettingsPanel({
  title = "设置",
  headerContent,
  scale,
  sections: ownSections,
  activeSectionId,
  defaultSectionId,
  onSectionChange,
  onReset,
  resetDisabled,
  onCancel,
  onConfirm,
  showFooter = true,
  showCancel = true,
  closeLabel = "关闭设置",
  restoreFocus = true,
  saving = false,
  saveError,
  footerMessage,
  confirmLabel = "确认",
  cancelLabel = "取消",
  resetLabel = "恢复默认",
  size,
  className,
  children,
}: ComponentSettingsPanelProps) {
  const { panel, dragHandle, cancelDrag } = usePanelDrag(restoreFocus);
  const contentRef = useRef<HTMLElement>(null);
  const savingRef = useRef(false);
  const linkSection = useContext(ComponentLinkSettingsContext);
  const sections = linkSection
    ? [
        ...(ownSections ?? []),
        ...(children ? [{ id: "default", name: "常规", content: children }] : []),
        linkSection,
      ]
    : ownSections;

  useEffect(() => {
    savingRef.current = Boolean(saving);
  }, [saving]);

  const initialId =
    defaultSectionId ??
    (scale ? "scale" : sections && sections.length > 0 ? sections[0].id : "default");

  const [internalActiveId, setInternalActiveId] = useState<string>(initialId);
  const requestedId = activeSectionId !== undefined ? activeSectionId : internalActiveId;
  const currentActiveId =
    (requestedId === "scale" && scale) || sections?.some((section) => section.id === requestedId)
      ? requestedId
      : initialId;
  const activeSection = sections?.find((section) => section.id === currentActiveId);

  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [currentActiveId]);

  const isSorting = useCallback(
    () => Boolean(panel.current?.querySelector("[data-settings-sorting]")),
    [panel],
  );
  const handleCancel = useCallback(() => {
    if (saving || savingRef.current || isSorting()) return;
    onCancel();
  }, [onCancel, saving, isSorting]);

  const handleConfirm = useCallback(async () => {
    if (saving || savingRef.current || isSorting()) return;
    savingRef.current = true;
    try {
      await onConfirm?.();
    } finally {
      savingRef.current = false;
    }
  }, [onConfirm, saving, isSorting]);

  const handleReset = useCallback(() => {
    if (saving || savingRef.current || isSorting()) return;
    onReset?.();
  }, [onReset, saving, isSorting]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (isSorting()) return;
    event.preventDefault();
    event.stopPropagation();
    if (!cancelDrag()) handleCancel();
  };

  const handleDialogCancel = (event: React.SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    handleCancel();
  };

  const handleSelectNav = (id: string) => {
    if (activeSectionId === undefined) {
      setInternalActiveId(id);
    }
    onSectionChange?.(id);
  };

  const scaleLabel = "整体缩放";

  return (
    <dialog
      ref={panel}
      tabIndex={-1}
      className={[styles.dialog, size === "wide" && styles.wide, className]
        .filter(Boolean)
        .join(" ")}
      aria-label={title}
      aria-busy={saving}
      onKeyDown={handleKeyDown}
      onCancel={handleDialogCancel}
    >
      <header
        className={
          headerContent == null
            ? styles.header
            : `${styles.header} ${styles["header-with-content"]}`
        }
        {...dragHandle}
      >
        {headerContent ?? <h2 className={styles.title}>{title}</h2>}
        <button
          type="button"
          className={styles["close-btn"]}
          disabled={saving}
          onClick={handleCancel}
          aria-label={closeLabel}
        >
          <X size={20} />
        </button>
      </header>

      <div className={styles.body}>
        <nav className={styles.nav} aria-label="设置分类" hidden={!scale && !sections?.length}>
          <div className={styles["nav-inner"]}>
            {scale ? (
              <button
                type="button"
                className={`${styles["nav-item"]} ${currentActiveId === "scale" ? styles.active : ""}`}
                aria-pressed={currentActiveId === "scale"}
                onClick={() => handleSelectNav("scale")}
              >
                <span className={styles["nav-item-icon"]}>
                  <Monitor size={15} />
                </span>
                <span className={styles["nav-item-label"]}>{scaleLabel}</span>
              </button>
            ) : null}

            {sections?.map((sec) => (
              <button
                key={sec.id}
                type="button"
                className={`${styles["nav-item"]} ${currentActiveId === sec.id ? styles.active : ""}`}
                aria-pressed={currentActiveId === sec.id}
                onClick={() => handleSelectNav(sec.id)}
              >
                {sec.icon ? <span className={styles["nav-item-icon"]}>{sec.icon}</span> : null}
                <span className={styles["nav-item-label"]}>{sec.name}</span>
              </button>
            ))}
          </div>
        </nav>

        <main ref={contentRef} className={styles.content}>
          <div className={styles["content-inner"]}>
            {currentActiveId === "scale" && scale ? (
              <div className={styles["section-pane"]} key="scale">
                <div className={styles["scale-row"]}>
                  <span className={styles["scale-label"]}>
                    {scaleLabel}：{scale.value}%
                  </span>
                  <SettingsSlider
                    ariaLabel={scaleLabel}
                    min={LIST_SCALE_PERCENT.min}
                    max={LIST_SCALE_PERCENT.max}
                    value={scale.value}
                    onChange={scale.onChange}
                  />
                </div>
                {scale.content} {/* 同页展示业务尺寸设置 */}
              </div>
            ) : activeSection ? (
              <div className={styles["section-pane"]} key={activeSection.id}>
                {activeSection.content}
              </div>
            ) : children && !linkSection ? (
              <div className={styles["section-pane"]} key="content">
                {children}
              </div>
            ) : null}
          </div>
        </main>
      </div>

      {showFooter ? (
        <footer className={styles.footer}>
          <div className={styles["footer-left"]}>
            {onReset ? (
              <button
                type="button"
                className={styles["reset-btn"]}
                disabled={saving || resetDisabled}
                onClick={handleReset}
              >
                {resetLabel}
              </button>
            ) : null}
            {footerMessage ? <span className={styles.message}>{footerMessage}</span> : null}
          </div>
          {saveError ? (
            <span className={styles.error} role="alert">
              {saveError}
            </span>
          ) : null}
          <div className={styles["footer-right"]}>
            {showCancel ? (
              <button
                type="button"
                className={styles["cancel-btn"]}
                disabled={saving}
                onClick={handleCancel}
              >
                {cancelLabel}
              </button>
            ) : null}
            {onConfirm ? (
              <button
                type="button"
                className={styles["confirm-btn"]}
                disabled={saving}
                onClick={() => void handleConfirm()}
              >
                {saving ? "保存中…" : confirmLabel}
              </button>
            ) : null}
          </div>
        </footer>
      ) : null}
    </dialog>
  );
}
