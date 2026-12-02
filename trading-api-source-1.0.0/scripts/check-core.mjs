import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = await mkdtemp(join(tmpdir(), "trading-api-consumer-"));
try {
  await cp(resolve("out/core"), join(root, "core"), { recursive: true });
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "consumer-check",
      private: true,
      type: "module",
      dependencies: { "trading-api-core": "file:./core" },
    }),
  );
  const pnpm = process.env.npm_execpath;
  if (!pnpm) throw new Error("Run via pnpm check:core");
  const args = ["install", "--offline", "--ignore-scripts"];
  const jsEntry = /\.[cm]?js$/i.test(pnpm);
  execFileSync(jsEntry ? process.execPath : pnpm, jsEntry ? [pnpm, ...args] : args, {
    cwd: root,
    stdio: "pipe",
  });
  await writeFile(
    join(root, "check.ts"),
    `
    import { createTradingApi, type TradingApi } from "trading-api-core";
    const api: TradingApi = createTradingApi();
    if (api.status().phase !== "signedOut") throw new Error("Unexpected initial state");
    const { sessionId } = api.status();
    if (sessionId) {
      const cash: string = (await api.funds({ sessionId })).availableCash;
      console.log(cash);
    }
    api.logout();
  `,
  );
  // Compile each public README example against the separately installed package.
  const readme = await readFile(resolve("README.md"), "utf8");
  const examples = [...readme.matchAll(/^```ts\r?\n([\s\S]*?)^```/gm)];
  if (!examples.length) throw new Error("README contains no TypeScript examples");
  await writeFile(
    join(root, "env.d.ts"),
    "declare const process: { env: Record<string, string | undefined> };",
  );
  const exampleFiles = await Promise.all(
    examples.map(async ([, code], i) => {
      const file = `example-${i}.ts`;
      await writeFile(join(root, file), code);
      return file;
    }),
  );
  execFileSync(
    process.execPath,
    [
      resolve("node_modules/typescript/bin/tsc"),
      "--strict",
      "--target",
      "ES2023",
      "--module",
      "NodeNext",
      "check.ts",
      "env.d.ts",
      ...exampleFiles,
    ],
    { cwd: root, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["check.js"], { cwd: root, stdio: "inherit" });
  console.log("PASS 独立核心包安装、TypeScript 类型检查及纯 Node 启动");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
