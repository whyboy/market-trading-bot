import { copyFile, mkdir } from "node:fs/promises";

const out = new URL("../out/gateway/resources/yjb/", import.meta.url);
await mkdir(out, { recursive: true });
await copyFile(new URL("../resources/yjb/wotrus-intermediate.pem", import.meta.url), new URL("wotrus-intermediate.pem", out));
