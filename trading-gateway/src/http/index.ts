import { createGateway } from "./server";

const host = process.env.TRADING_GATEWAY_HOST ?? "127.0.0.1";
const port = Number(process.env.TRADING_GATEWAY_PORT ?? "8090");
const token = process.env.TRADING_GATEWAY_TOKEN ?? "";
const writeSetting = process.env.TRADING_GATEWAY_ALLOW_WRITES ?? "false";
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid gateway port");
if (!["true", "false"].includes(writeSetting)) throw new Error("Invalid TRADING_GATEWAY_ALLOW_WRITES");
const gateway = createGateway({ token, browserOrigin: process.env.TRADING_BROWSER_ORIGIN, allowWrites: writeSetting === "true" });
gateway.server.listen(port, host, () => console.log(`Trading gateway listening on ${host}:${port}`));
gateway.server.on("error", () => { console.error("Trading gateway could not listen"); process.exitCode = 1; });
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void gateway.close().catch(() => { process.exitCode = 1; });
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
