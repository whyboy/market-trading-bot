import { useRef, type ReactNode, type CSSProperties } from "react";
import styles from "./TwoPaneSplit.module.css";

export type SplitAxis = "horizontal" | "vertical";
export type SplitPlacement = "above" | "below" | "left" | "right" | "hidden";

interface Props {
  editable: boolean;
  placement: SplitPlacement;
  ratios: Record<SplitAxis, number>;
  scalePercent: number;
  minimums: readonly [CSSProperties, CSSProperties];
  onChange: (axis: SplitAxis, ratio: number) => void;
  primary: ReactNode;
  secondary: ReactNode;
}

/** Lightweight zero-dependency split pane matching Meme's TwoPaneSplit API. */
export function TwoPaneSplit({
  placement,
  ratios,
  minimums,
  onChange,
  primary,
  secondary,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  if (placement === "hidden") {
    return (
      <div className={styles.root} style={{ display: "flex", width: "100%", height: "100%" }}>
        <div style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex" }}>{secondary}</div>
      </div>
    );
  }

  const horizontal = placement === "left" || placement === "right";
  const axis: SplitAxis = horizontal ? "horizontal" : "vertical";
  const primaryFirst = placement === "left" || placement === "above";
  const ratio = Math.max(0.15, Math.min(0.85, ratios[axis] ?? 0.45));

  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const host = hostRef.current;
    if (!host) return;
    event.preventDefault();
    const rect = host.getBoundingClientRect();
    const move = (e: PointerEvent) => {
      const raw = horizontal
        ? (e.clientX - rect.left) / Math.max(1, rect.width)
        : (e.clientY - rect.top) / Math.max(1, rect.height);
      const next = primaryFirst ? raw : 1 - raw;
      onChange(axis, Math.max(0.15, Math.min(0.85, next)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const firstStyle: CSSProperties = horizontal
    ? {
        flexBasis: `${(primaryFirst ? ratio : 1 - ratio) * 100}%`,
        flexShrink: 0,
        minWidth: primaryFirst ? minimums[0].width : minimums[1].width,
        minHeight: 0,
        display: "flex",
        overflow: "hidden",
      }
    : {
        flexBasis: `${(primaryFirst ? ratio : 1 - ratio) * 100}%`,
        flexShrink: 0,
        minHeight: primaryFirst ? minimums[0].height : minimums[1].height,
        minWidth: 0,
        display: "flex",
        overflow: "hidden",
      };

  const secondStyle: CSSProperties = {
    flex: 1,
    minWidth: horizontal ? (primaryFirst ? minimums[1].width : minimums[0].width) : 0,
    minHeight: horizontal ? 0 : primaryFirst ? minimums[1].height : minimums[0].height,
    display: "flex",
    overflow: "hidden",
  };

  return (
    <div
      ref={hostRef}
      className={styles.root}
      style={{
        display: "flex",
        flexDirection: horizontal ? "row" : "column",
        width: "100%",
        height: "100%",
        minWidth: 0,
        minHeight: 0,
      }}
    >
      <div style={firstStyle}>{primaryFirst ? primary : secondary}</div>
      <div
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
        onPointerDown={startDrag}
        style={{
          flexShrink: 0,
          width: horizontal ? "4px" : "100%",
          height: horizontal ? "100%" : "4px",
          background: "var(--line)",
          cursor: horizontal ? "col-resize" : "row-resize",
        }}
      />
      <div style={secondStyle}>{primaryFirst ? secondary : primary}</div>
    </div>
  );
}
