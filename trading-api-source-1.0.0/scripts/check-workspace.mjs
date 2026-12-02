import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";
import { build } from "vite";

// Only this temporary app contains the in-memory counterparty.
const root = await mkdtemp(join(tmpdir(), "trading-api-workspace-"));
let app;
async function launch() {
  app = await _electron.launch({
    args: [root, `--user-data-dir=${join(root, "profile")}`],
    env: { ...process.env, TRADING_API_DATA_DIR: join(root, "config") },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.bringToFront();
  return page;
}

try {
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "trading-api-fixture",
      version: "1.0.0",
      type: "module",
      main: "out/main/index.js",
    }),
  );
  for (const part of ["main", "renderer", "preload"]) {
    await cp(resolve("out", part), join(root, "out", part), { recursive: true });
  }
  await symlink(
    resolve("node_modules"),
    join(root, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  await build({
    configFile: false,
    logLevel: "error",
    resolve: { alias: { "@shared": resolve("src/shared") } },
    build: {
      target: "node22",
      ssr: resolve("scripts/fixtures/backend.ts"),
      emptyOutDir: false,
      outDir: join(root, "out/main"),
      rollupOptions: { output: { entryFileNames: "backend.js", format: "es" } },
    },
  });
  const page = await launch();
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(818, 746),
  );
  const preview = process.argv[2];
  if (preview) await mkdir(preview, { recursive: true });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const [name, key] of [
    ["记住密码", "rememberPassword"],
    ["保持登录", "keepSignedIn"],
  ]) {
    await page.getByRole("checkbox", { name }).click();
    await page.waitForFunction(
      async (key) => (await window.tradingApi.brokerAccount.status())[key],
      key,
    );
  }
  await page.getByPlaceholder("请输入资金账号").fill("10000001");
  await page.locator("#broker-password").fill("fixture-only");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const details = page.getByRole("region", { name: "账户详情组件" });
  await details.waitFor();
  await details.getByRole("combobox", { name: "账户操作" }).click();
  await page.getByRole("option", { name: "账户管理" }).click();
  const account = page.getByRole("dialog", { name: "国金证券账户管理" });
  await account.getByText("已登录 · 交易已连接").waitFor();
  if (preview) await account.screenshot({ path: join(preview, "account.png"), scale: "css" });
  await account.getByRole("button", { name: "关闭" }).click();
  const ticket = page.getByRole("form", { name: "买入委托" });
  await ticket.getByLabel("买入证券代码").fill("600000");
  await ticket.getByText("模拟证券", { exact: true }).waitFor();
  await ticket.getByLabel("买入价格", { exact: true }).fill("10.00");
  await ticket.getByLabel("买入数量", { exact: true }).fill("100");
  const sellTicket = page.getByRole("form", { name: "卖出委托" });
  await sellTicket.getByLabel("卖出证券代码").fill("600000");
  await sellTicket.getByText("模拟证券", { exact: true }).waitFor();
  await sellTicket.getByLabel("卖出价格", { exact: true }).fill("10.00");
  await ticket.getByText("限价", { exact: true }).click();
  await page.mouse.move(1, 1);
  await page
    .getByRole("region", { name: "订单查询", exact: true })
    .getByText("模拟证券", { exact: true })
    .first()
    .waitFor();
  if (preview) await page.screenshot({ path: join(preview, "workspace.png"), scale: "css" });
  await ticket.getByRole("button", { name: "买入", exact: true }).click();
  await page
    .getByRole("dialog", { name: "委托确认" })
    .getByRole("button", { name: "买入", exact: true })
    .click();
  await page.waitForFunction(async () => {
    const { sessionId } = await window.tradingApi.broker.status();
    const result = await window.tradingApi.broker.orders({
      sessionId,
      queryId: crypto.randomUUID(),
    });
    return result.orders.length === 1 && result.orders[0].entrustNo === "1001";
  });
  const buyBounds = await ticket.boundingBox();
  const sellBounds = await page.getByRole("form", { name: "卖出委托" }).boundingBox();
  assert.ok(
    buyBounds &&
      sellBounds &&
      sellBounds.x >= buyBounds.x + buyBounds.width &&
      Math.abs(buyBounds.y - sellBounds.y) < 2,
  );
  await page.getByRole("form", { name: "卖出委托" }).waitFor();
  const query = page.getByRole("region", { name: "订单查询", exact: true });
  await query.getByRole("tab", { name: "撤单", exact: true }).click();
  await query.locator('button[data-action="cancel"]').first().click();
  await page
    .getByRole("dialog", { name: "撤单信息" })
    .getByRole("button", { name: "确认撤单" })
    .click();
  await page.waitForFunction(async () => {
    const { sessionId } = await window.tradingApi.broker.status();
    const result = await window.tradingApi.broker.orders({
      sessionId,
      queryId: crypto.randomUUID(),
    });
    return result.orders[0]?.executionStatus === "cancelled";
  });
  for (const name of ["当日委托", "当日成交", "银证转账", "持仓"]) {
    const tab = query.getByRole("tab", { name, exact: true });
    await tab.click();
    assert.equal(await tab.getAttribute("aria-selected"), "true");
  }
  for (const index of [0, 1, 2]) {
    await page.getByRole("button", { name: "组件设置" }).nth(index).click();
    await page.getByRole("button", { name: "取消", exact: true }).click();
  }
  assert.deepEqual(errors, []);
  await app.close();
  app = undefined;
  const restored = await launch();
  await restored.getByRole("region", { name: "账户详情组件" }).waitFor();
  const status = await restored.evaluate(() => window.tradingApi.brokerAccount.status());
  assert.equal(status.phase, "ready");
  assert.equal(status.hasSavedPassword, true);
  assert.equal(status.idleLockEnabled, false);
  console.log("PASS 模拟登录、限价买入、撤单、订单查询、组件设置和重启恢复会话");
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
}
