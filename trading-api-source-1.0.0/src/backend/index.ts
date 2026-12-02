import { installEngine } from "./engine";

const port = process.parentPort;
if (!port) throw new Error("桌面交易进程需要 Electron 父进程。");

const engine = installEngine((event) => port.postMessage(event));
port.on("message", ({ data }) => engine.receive(data));
process.once("SIGTERM", engine.dispose);
process.once("SIGINT", engine.dispose);
port.postMessage({ type: "ready", protocolVersion: 1 });
