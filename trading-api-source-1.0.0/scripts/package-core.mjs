import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const out = new URL("out/core/", root);
const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const manifest = {
  name: "trading-api-core",
  version: pkg.version,
  private: true,
  type: "module",
  exports: { ".": { types: "./core/index.d.ts", import: "./core/index.js" } },
  engines: pkg.engines,
  dependencies: { zod: pkg.dependencies.zod },
};
await mkdir(new URL("resources/yjb/", out), { recursive: true });
await copyFile(
  new URL("resources/yjb/wotrus-intermediate.pem", root),
  new URL("resources/yjb/wotrus-intermediate.pem", out),
);
await writeFile(new URL("package.json", out), JSON.stringify(manifest, null, 2) + "\n");
