import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright-core";

const root = await mkdtemp(join(tmpdir(), "trading-api-startup-"));
const windows = process.platform === "win32";

async function check(script) {
  const args = ["run", script];
  args.push("--", "--remote-debugging-port=0", `--user-data-dir=${join(root, "profile")}`);
  const pnpm = process.env.npm_execpath;
  assert.ok(pnpm, "Run via pnpm check:startup");
  const jsEntry = /\.[cm]?js$/i.test(pnpm);
  const child = spawn(jsEntry ? process.execPath : pnpm, jsEntry ? [pnpm, ...args] : args, {
    detached: !windows,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      TRADING_API_DATA_DIR: join(root, "config"),
    },
  });
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk.toString()).slice(-32000);
  };
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  let launchError;
  child.on("error", (error) => {
    launchError = error;
  });
  let browser;
  try {
    const pattern = /DevTools listening on (ws:\/\/[^\s]+)/;
    const deadline = Date.now() + 60000;
    let endpoint;
    while (!(endpoint = output.match(pattern)?.[1])) {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode || Date.now() > deadline)
        throw new Error(`${script} did not start\n${output}`);
      await pause(100);
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 15000, noDefaults: true });
    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 15000 }));
    await page.bringToFront();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(15000);
    await page.locator("fieldset:not([disabled]) #broker-fund-account").waitFor();
    assert.match(await page.title(), /国金证券交易接口终端/);
    assert.equal(new URL(page.url()).protocol, script === "dev" ? "http:" : "file:");
    const { account, status } = await page.evaluate(async () => ({
      account: await window.tradingApi.brokerAccount.status(),
      status: await window.tradingApi.broker.status(),
    }));
    assert.equal(status.phase, "signedOut");
    assert.equal(account.phase, status.phase);
    assert.equal(account.idleLockEnabled, false);
    assert.equal(
      account.rememberPassword,
      script === "start",
      "rememberPassword in stored account",
    );
    assert.equal(account.keepSignedIn, script === "start", "keepSignedIn in stored account");
    assert.equal(await page.locator("#broker-fund-account").count(), 1);
    for (const name of ["记住密码", "保持登录"]) {
      const box = page.getByRole("checkbox", { name });
      const expected = script === "dev";
      assert.equal(await box.isChecked(), !expected, `${name} persisted across restart`);
      await box.click();
      await page.waitForFunction(
        async ({ name, expected }) => {
          const account = await window.tradingApi.brokerAccount.status();
          return (
            (name === "记住密码" ? account.rememberPassword : account.keepSignedIn) === expected
          );
        },
        { name, expected },
      );
    }
    assert.deepEqual(errors, []);
    await page.close();
    if (child.exitCode === null)
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 3000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    console.log(`PASS pnpm ${script}`);
  } finally {
    if (child.pid && child.exitCode === null && !child.signalCode) {
      if (windows)
        execFileSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          stdio: "ignore",
          windowsHide: true,
        });
      else process.kill(-child.pid, "SIGKILL");
    }
    await browser?.close().catch(() => {});
  }
}

try {
  for (const script of ["dev", "start"]) await check(script);
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
