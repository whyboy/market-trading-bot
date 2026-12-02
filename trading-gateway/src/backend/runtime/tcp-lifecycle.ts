import type { Socket } from "node:net";

/** Lightweight socket lifecycle hook (no-op by default, overridable for diagnostics). */
export function observeTcpSocket(
  _socket: Socket,
  _provider: string,
  _connectEvent: "connect" | "secureConnect" = "connect",
) {
  // Keep API compatible with YJB transport layer without adding overhead.
}
