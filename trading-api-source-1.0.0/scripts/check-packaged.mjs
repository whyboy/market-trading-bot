import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { _electron } from "playwright-core";

const executable = process.argv[2] ?? (process.platform === "win32"
  ? "release/win-unpacked/TradingAPI.exe"
  : "release/linux-unpacked/trading-api");
const profile = await mkdtemp(join(tmpdir(), "trading-api-packaged-"));
let app;
try {
  app = await _electron.launch({
    executablePath: resolve(executable),
    timeout: 30000,
    args: [`--user-data-dir=${profile}`],
    chromiumSandbox: true,
    env: {
      ...process.env,
      TRADING_API_DATA_DIR: join(profile, "config"),
      ELECTRON_RENDERER_URL: "http://127.0.0.1:1",
    },
  });
  const page = await app.firstWindow();
  await page.locator("fieldset:not([disabled]) #broker-fund-account").waitFor();
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(new URL(page.url()).protocol, "file:");
  assert.equal((await page.evaluate(() => window.tradingApi.broker.status())).phase, "signedOut");
  const resources = await app.evaluate(() => process.resourcesPath);
  new X509Certificate(await readFile(join(resources, "yjb", "wotrus-intermediate.pem")));
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.focus();
    win.webContents.focus();
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "F12" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "F12" });
  });
  const deadline = Date.now() + 10000;
  const toolsOpened = () => app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.isDevToolsOpened(),
  );
  while (!(await toolsOpened())) {
    assert.ok(Date.now() < deadline, "F12 did not open DevTools");
    await pause(100);
  }
  console.log("PASS 安装包本地界面、券商后端 IPC、TLS 证书和 F12 开发者工具");
} finally {
  try {
    await app?.close();
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
  }
}
