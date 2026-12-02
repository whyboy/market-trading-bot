export function cleanupResource(
  _scope: string,
  _resourceId: string,
  close: () => void | Promise<void>,
) {
  try {
    const result = close();
    if (result && typeof (result as Promise<void>).catch === "function") {
      void (result as Promise<void>).catch(() => {});
    }
  } catch {
    // Ignore cleanup errors during teardown.
  }
}
