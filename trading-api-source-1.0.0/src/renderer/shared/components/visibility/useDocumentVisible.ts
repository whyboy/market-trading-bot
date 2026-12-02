import { useSyncExternalStore } from "react";

const listeners = new Set<() => void>();
let pageHidden = false;
let hostedPageVisible =
  typeof location === "undefined" ||
  new URLSearchParams(location.search).get("surface") !== "layout";
export function setHostedPageVisible(visible: boolean) {
  hostedPageVisible = visible;
  notify();
}

function notify() {
  for (const listener of listeners) listener();
}

function hidePage() {
  pageHidden = true;
  notify();
}

function showPage() {
  pageHidden = false;
  notify();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) {
    pageHidden = false;
    document.addEventListener("visibilitychange", notify);
    window.addEventListener("pagehide", hidePage);
    window.addEventListener("pageshow", showPage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      document.removeEventListener("visibilitychange", notify);
      window.removeEventListener("pagehide", hidePage);
      window.removeEventListener("pageshow", showPage);
    }
  };
}

function getSnapshot() {
  return hostedPageVisible && !pageHidden && !document.hidden;
}

const getServerSnapshot = () => true;

/** All panels share one document visibility subscription. */
export function useDocumentVisible() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
