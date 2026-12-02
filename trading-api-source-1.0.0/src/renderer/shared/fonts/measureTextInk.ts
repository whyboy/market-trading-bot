let context: CanvasRenderingContext2D | null | undefined;

export function measureTextInk(
  text: string,
  font: string,
  raster?: { pixelRatio: number; color: string },
) {
  context ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) return;
  context.font = font;
  context.textBaseline = "alphabetic";
  const metrics = context.measureText(text);
  const { actualBoundingBoxAscent: ascent, actualBoundingBoxDescent: descent } = metrics;
  const height = ascent + descent;
  if (!Number.isFinite(height) || height <= 0) return;
  if (raster && raster.pixelRatio > 0) {
    const { pixelRatio, color } = raster;
    // 字体轮廓可能比屏幕上的笔画多占一行。按设备像素取实际着色的首末行。
    const baseline = Math.ceil(ascent * pixelRatio) + 2;
    const width = Math.max(1, Math.ceil(metrics.width * pixelRatio) + 4);
    const rows = Math.max(1, baseline + Math.ceil(descent * pixelRatio) + 2);
    context.canvas.width = width;
    context.canvas.height = rows;
    context.font = font;
    context.fillStyle = color;
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 2, baseline);
    context.fillText(text, 0, 0);
    context.resetTransform();
    const rgba = context.getImageData(0, 0, width, rows).data;
    let top = rows;
    let bottom = 0;
    for (let i = 3; i < rgba.length; i += 4) {
      if (rgba[i] < 24) continue;
      const row = Math.floor(i / (4 * width));
      top = Math.min(top, row);
      bottom = row + 1;
    }
    if (top < bottom)
      return {
        ascent: (baseline - top) / pixelRatio,
        descent: (bottom - baseline) / pixelRatio,
        height: (bottom - top) / pixelRatio,
      };
  }
  return { ascent, descent, height };
}
