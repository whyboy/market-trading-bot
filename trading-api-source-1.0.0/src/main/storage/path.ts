import { app } from "electron";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export function configDirectory(): string {
  const dir = process.env.TRADING_API_DATA_DIR
    ? resolve(process.env.TRADING_API_DATA_DIR)
    : resolve(app.getPath("userData"), "config");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
