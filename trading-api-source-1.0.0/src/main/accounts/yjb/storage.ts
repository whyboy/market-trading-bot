import { safeStorage } from "electron";
import Store from "electron-store";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import {
  brokerAccountRecordSchema,
  type BrokerAccountRecord,
} from "@shared/contracts/broker-account";
import { configDirectory } from "../../storage/path";

export const emptyBrokerAccount = (): BrokerAccountRecord => ({
  formatVersion: 1,
  account: "",
  password: null,
  rememberPassword: false,
  keepSignedIn: false,
  idleLockEnabled: false,
  resumeAllowed: false,
});

export interface BrokerAccountStorage {
  read(): Promise<BrokerAccountRecord>;
  save(record: BrokerAccountRecord): Promise<void>;
  deviceId(): string;
}

const LOCAL_PREFIX = "aes256gcm:";

function getOrCreateLocalKey(dir: string): Buffer {
  const keyPath = resolve(dir, ".broker-local-key");
  if (existsSync(keyPath)) {
    const raw = readFileSync(keyPath, "utf8").trim();
    const buf = Buffer.from(raw, "hex");
    if (buf.length === 32) return buf;
  }
  const key = randomBytes(32);
  mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
  writeFileSync(keyPath, key.toString("hex"), { encoding: "utf8", mode: 0o600 });
  return key;
}

function encryptLocal(plaintext: string, dir: string): string {
  const key = getOrCreateLocalKey(dir);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${LOCAL_PREFIX}${Buffer.concat([iv, tag, encrypted]).toString("base64")}`;
}

function decryptLocal(payload: string, dir: string): string {
  const raw = Buffer.from(payload.slice(LOCAL_PREFIX.length), "base64");
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const encrypted = raw.subarray(28);
  const key = getOrCreateLocalKey(dir);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

/**
 * Cross-platform encrypted account storage:
 * - Uses Electron safeStorage (Windows DPAPI / macOS Keychain / Linux Secret Service) when available.
 * - Gracefully falls back to AES-256-GCM with 0600 local key on Linux environments without desktop keyring.
 */
export class EncryptedBrokerAccountStorage implements BrokerAccountStorage {
  private readonly dir = configDirectory();
  private store = new Store<{ encryptedAccount?: string }>({
    name: "broker-account",
    cwd: this.dir,
  });
  private device = new Store<{ deviceId?: string }>({
    name: "broker-device",
    cwd: this.dir,
  });

  async read(): Promise<BrokerAccountRecord> {
    const encrypted = this.store.get("encryptedAccount");
    if (!encrypted) return emptyBrokerAccount();
    if (encrypted.length > 65536) throw new Error("券商账户文件超过大小限制。");
    try {
      const json = encrypted.startsWith(LOCAL_PREFIX)
        ? decryptLocal(encrypted, this.dir)
        : (await safeStorage.decryptStringAsync(Buffer.from(encrypted, "base64"))).result;
      return brokerAccountRecordSchema.parse(JSON.parse(json));
    } catch {
      return emptyBrokerAccount();
    }
  }

  async save(record: BrokerAccountRecord): Promise<void> {
    const snapshot = brokerAccountRecordSchema.parse({
      ...record,
      password: record.rememberPassword || record.keepSignedIn ? record.password : null,
      resumeAllowed: record.keepSignedIn && record.resumeAllowed,
    });
    const plaintext = JSON.stringify(snapshot);
    let encoded: string;
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      const encrypted = await safeStorage.encryptStringAsync(plaintext);
      encoded = encrypted.toString("base64");
    } else {
      encoded = encryptLocal(plaintext, this.dir);
    }
    this.store.set("encryptedAccount", encoded);
  }

  deviceId(): string {
    let id = this.device.get("deviceId");
    if (id === undefined) {
      id = randomUUID();
      this.device.set("deviceId", id);
    }
    if (!z.string().uuid().safeParse(id).success) {
      id = randomUUID();
      this.device.set("deviceId", id);
    }
    return id;
  }
}
