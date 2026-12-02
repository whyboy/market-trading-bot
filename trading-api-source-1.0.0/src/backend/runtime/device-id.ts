import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export function resolveDataDir(): string {
  if (process.env.TRADING_API_DATA_DIR) return resolve(process.env.TRADING_API_DATA_DIR);
  if (process.env.XDG_CONFIG_HOME) return resolve(process.env.XDG_CONFIG_HOME, "trading-api");
  if (process.platform === "win32" && process.env.APPDATA)
    return resolve(process.env.APPDATA, "trading-api");
  return resolve(homedir(), ".trading-api");
}

/**
 * Returns a stable UUID device identity persisted on disk (Windows & Linux compatible).
 */
export function loadOrCreateDeviceId(dataDir = resolveDataDir()): string {
  const file = resolve(dataDir, "broker-device-id.json");
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as { deviceId?: unknown };
      const valid = uuidSchema.safeParse(parsed.deviceId);
      if (valid.success) return valid.data;
    } catch {
      // Fall through to regenerate if corrupted.
    }
  }
  const deviceId = randomUUID();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ deviceId }, null, 2), { encoding: "utf8", mode: 0o600 });
  return deviceId;
}
