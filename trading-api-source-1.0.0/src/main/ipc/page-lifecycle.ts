import type { WebContents } from "electron";

export function onPageReleased(contents: WebContents, release: () => void): () => void {
  if (contents.isDestroyed()) {
    release();
    return () => {};
  }
  let released = false;
  const once = () => {
    if (released) return;
    released = true;
    cleanup();
    release();
  };
  const cleanup = () => {
    contents.off("destroyed", once);
    contents.off("render-process-gone", once);
    contents.off("did-start-navigation", onNavigate);
  };
  const onNavigate = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean) => {
    if (isMainFrame && !isInPlace) once();
  };
  contents.once("destroyed", once);
  contents.once("render-process-gone", once);
  contents.on("did-start-navigation", onNavigate);
  return cleanup;
}
