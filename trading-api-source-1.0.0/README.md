# Trading API · 国金证券

> [1. 软件作用](#1-软件作用) · [2. 技术栈与依赖环境](#2-技术栈与依赖环境) · [3. 部署与启动](#3-部署与启动) · [4. 常用开发指令](#4-常用开发指令) · [5. 接口速查](#5-接口速查) · [6. 量化实操建议](#6-量化实操建议)

---

## 1. 软件作用

国金证券普通交易（沪深 A 股、ETF、北交所 92 证券）TypeScript 交易核心与 Electron 桌面调试终端。

| 形态 | 适用场景 | 运行要求 |
| --- | --- | --- |
| **桌面调试终端（Electron + React）** | 人工联调、资金持仓查看、限价买卖、撤单、流水核对、银证转账 | Windows / 带图形环境的 Linux 桌面 |
| **量化核心包（`trading-api-core`）** | 量化策略、自动化脚本、后端服务 | Windows / Linux（含无桌面服务器），Node.js `^22.15.0` 或 `>= 23.10.0`，运行时仅依赖 `zod` |

---

## 2. 技术栈与依赖环境

### 技术栈

| 类别 | 库与版本 | 用途 |
| --- | --- | --- |
| 运行时与语言 | Node.js `^22.15.0 \|\| >= 23.10.0`、TypeScript `5.8.3`（纯 ESM） | 核心层使用 `tls.getCACertificates` 加载系统及内置券商中间证书 |
| 桌面与构建 | Electron `45.0.0`、electron-vite `5.0.0`、Vite `7.0.4`、electron-builder `26.18.0` | 主进程、独立后端子进程、预加载沙箱、热重载与跨平台打包 |
| 前端 UI 与状态 | React `19.1.0`、`@tanstack/react-query` `5.102.8`、`@tanstack/react-virtual` `3.14.15` | 界面渲染、查询缓存与轮询、大列表虚拟滚动 |
| 交互与存储 | `@dnd-kit/*`、`lucide-react` `1.39.0`、`electron-store` `12.0.0` | 设置列表拖拽排序、图标、本地加密存储（Linux 无钥匙串自动降级 `AES-256-GCM`） |
| 校验与测试 | `zod` `4.6.7`、Vitest `4.1.11`、`happy-dom`、`playwright-core`、`tsx` | 协议校验（核心包唯一运行依赖）、单测与窗口验收 |

### 依赖环境

- **Node.js**：`^22.15.0` 或 `>= 23.10.0`（Ubuntu/Debian **勿用** `sudo apt install nodejs`，系统源版本过旧且无 `npm`/`corepack`）。
- **包管理器**：`pnpm` `11.x`（匹配 `pnpm-lock.yaml` 与 `pnpm-workspace.yaml` 的 `allowBuilds`）。
- **Linux 桌面共享库**：仅桌面端需要（`libnss3`、`libgbm1`、`libgtk-3`、`libasound2/libasound2t64` 等）；无桌面服务器仅构建核心包可跳过。

---

## 3. 部署与启动

解压源码 ZIP 后，在项目根目录复制执行对应平台命令即可完成环境部署、依赖安装并拉起页面。

### 3.1 Linux（Ubuntu / Debian）

```bash
# 1. 安装基础工具与 Electron 共享库（兼容 Ubuntu 22.04 / 24.04+）
sudo apt-get update && sudo apt-get install -y curl ca-certificates tar \
  libnss3 libnspr4 libdrm2 libgbm1 libxkbcommon0 libxcomposite1 \
  libxdamage1 libxfixes3 libxrandr2 libpango-1.0-0 libcairo2 \
  $(apt-cache show libasound2t64 >/dev/null 2>&1 \
    && echo "libasound2t64 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libgtk-3-0t64" \
    || echo "libasound2 libatk1.0-0 libatk-bridge2.0-0 libcups2 libgtk-3-0")

# 2. 安装 Node.js 22 LTS（国内镜像；海外改用 https://nodejs.org/dist/latest-v22.x）
NODE_BASE="https://npmmirror.com/mirrors/node/latest-v22.x"
NODE_ARCH=$([ "$(uname -m)" = "aarch64" ] && echo arm64 || echo x64)
NODE_TGZ=$(curl -fsSL "$NODE_BASE/SHASUMS256.txt" | awk -v a="$NODE_ARCH" '$2 ~ ("linux-" a "\\.tar\\.gz$") {print $2; exit}')
sudo rm -rf /usr/local/node && sudo mkdir -p /usr/local/node
curl -fSL "$NODE_BASE/$NODE_TGZ" | sudo tar -xz --strip-components=1 -C /usr/local/node
sudo ln -sf /usr/local/node/bin/node /usr/local/node/bin/npm /usr/local/node/bin/npx /usr/local/bin/
hash -r && node -v

# 3. 安装 pnpm 11
sudo npm install -g pnpm@11.26.0 --registry=https://registry.npmmirror.com
sudo ln -sf /usr/local/node/bin/pnpm /usr/local/bin/pnpm
hash -r && pnpm -v

# 4. 安装依赖并启动（Ubuntu 24.04+ 未配 AppArmor 沙箱时附带 --no-sandbox）
npm_config_registry=https://registry.npmmirror.com \
ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ \
pnpm install --frozen-lockfile
pnpm dev -- --no-sandbox
```

- **无桌面服务器仅部署量化核心包**：步骤 1 仅装 `curl ca-certificates tar`，步骤 4 改为：

  ```bash
  npm_config_registry=https://registry.npmmirror.com pnpm install --frozen-lockfile --ignore-scripts
  pnpm build:core
  ```

- **Ubuntu 24.04+ 启用完整沙箱（可选）**：将以下规则写入 `/etc/apparmor.d/trading-api`（开发模式路径替换为 `realpath node_modules/electron/dist/electron`），执行 `sudo apparmor_parser -r /etc/apparmor.d/trading-api` 后即可直接运行 `pnpm dev`：

  ```text
  abi <abi/4.0>,
  include <tunables/global>
  profile trading-api "/opt/TradingAPI-1.0.0-linux-x64/trading-api" flags=(unconfined) {
    userns,
  }
  ```

### 3.2 Windows（PowerShell）

```powershell
# 1. 安装 Node.js LTS（已满足 ^22.15.0 或 >= 23.10.0 可跳过）
winget install -e --id OpenJS.NodeJS.LTS
$env:Path = [System.Environment]::GetEnvironmentVariable("Path","Machine") + ";" + [System.Environment]::GetEnvironmentVariable("Path","User")
node -v

# 2. 安装 pnpm 11
npm install -g pnpm@11.26.0 --registry=https://registry.npmmirror.com
pnpm -v

# 3. 安装依赖并启动
$env:npm_config_registry = "https://registry.npmmirror.com"
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
pnpm install --frozen-lockfile
pnpm dev
```

---

## 4. 常用开发指令

Windows 与 Linux 命令一致（窗口内按 `F12` 开开发者工具；Ubuntu 24.04 未配 AppArmor 沙箱时在 `dev`/`start` 后追加 `-- --no-sandbox`）：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev` | 开发模式启动桌面终端（热重载） |
| `pnpm build` | 类型检查 + 构建核心包 `out/core` + 构建桌面产物 |
| `pnpm build:core` | 仅构建独立 ESM 核心包 `out/core`（含证书与 `.d.ts`） |
| `pnpm start` | 生产模式启动桌面终端（需先 `pnpm build`） |
| `pnpm typecheck` | TypeScript 静态类型检查 |
| `pnpm test` | 运行协议、会话与核心单元测试 |
| `pnpm check:core` | 独立目录安装 `out/core`，编译本文档 TS 示例并验证纯 Node 启动 |
| `pnpm check:startup` | 验收开发/生产桌面窗口、登录、委托、撤单及重启恢复（需先 `pnpm build`；Linux 无显示器前加 `xvfb-run -a`） |
| `pnpm check:packaged` | 验收 `release/*-unpacked` 界面、IPC、证书与 F12（Linux 无显示器前加 `xvfb-run -a`） |
| `pnpm package:win` | Windows 打包便携版 `release/TradingAPI-1.0.0-win-x64.exe` |
| `pnpm package:linux` | Linux/WSL2 打包 `AppImage` 与 `.tar.gz` 至 `release/` |

Linux 打包产物运行方式：

```bash
chmod +x release/TradingAPI-1.0.0-linux-x86_64.AppImage && ./release/TradingAPI-1.0.0-linux-x86_64.AppImage
# 或：tar -xzf release/TradingAPI-1.0.0-linux-x64.tar.gz && ./TradingAPI-1.0.0-linux-x64/trading-api
```

### 环境变量

| 变量名 | 用途 | 默认值 |
| --- | --- | --- |
| `TRADING_API_DATA_DIR` | 设备标识与配置持久化目录 | 核心包：`$XDG_CONFIG_HOME/trading-api`、`%APPDATA%\trading-api` 或 `~/.trading-api`；桌面端：`<userData>/config` |
| `TRADING_API_RESOURCE_ROOT` | 券商 TLS 中间证书根目录 | 自动查找内置 `resources/` |
| `GUOJIN_ACCOUNT` / `GUOJIN_PASSWORD` | 量化示例脚本资金账号与交易密码 | 无 |

---

## 5. 接口速查

入口 `trading-api-core`（仓内 `src/core/index.ts`）；`login` 通过 `options.signal` 取消，其余异步方法第二参数均支持 `AbortSignal`。

### 会话生命周期

| 方法 | 说明 |
| --- | --- |
| `createTradingApi()` | 创建独立交易实例（`login` 后建连并开启保活） |
| `api.login({ account, password }, options?)` | 登录国金证券，返回 `{ broker: "guojin", phase, sessionId, ... }`；`options` 支持 `deviceId`、`signal`、`idleLockEnabled` |
| `api.status()` | 同步读取状态，仅在 `phase === "ready"` 且有 `sessionId` 时发起业务请求 |
| `api.setIdleLock(sessionId, enabled)` | 同步开关 60 分钟无操作锁定（默认关闭，心跳不续期） |
| `api.logout()` | 同步断连并停止保活与重连 |

### 资金、持仓与证券规则

| 方法 | 说明 |
| --- | --- |
| `api.funds({ sessionId })` | 总资产、余额、可用/可取资金、市值、冻结资金 |
| `api.holdings({ sessionId })` | 持仓明细、盈亏汇总与表格快照 |
| `api.positions({ sessionId })` | 持仓明细（持仓量、可用量、成本价、市值等） |
| `api.positionSummary({ sessionId, queryId })` | 持仓盈亏与当日盈亏汇总（缺值 `null`，见 `note`） |
| `api.shareholders({ sessionId, queryId })` | 各市场股东代码 |
| `api.orderAccounts({ sessionId, queryId, stockCode })` | 6 位代码匹配市场、买卖股东户及交易规则 |
| `api.capacity(request)` | 可买/可卖上限、单笔上限、价格步长、数量单位与最小买入量 |
| `brokerOrderRuleError(price, quantity, side, capacity)` | 下单前本地规则校验，通过返回 `null`，失败返回原因 |

### 委托、撤单与成交订阅

| 方法 | 说明 |
| --- | --- |
| `api.submitOrder(request)` | 限价委托（`orderType: "limit"`, `confirmed: true`）；已准备证券传 `usePreparedSecurity: true` |
| `api.orders({ sessionId, queryId })` | 当日委托（编号、成交/撤单量、状态与可撤标志） |
| `api.cancelOrder(request)` | 单笔撤单（`confirmed: true`）；已准备目标传 `usePreparedTargets: true` |
| `api.cancelOrders(request)` | 批量撤单（同批不可重复，逐笔核对 `results`） |
| `api.onTradeFilled(listener)` | 订阅本会话已受理委托的成交变化，返回取消订阅函数 |

### 历史流水与银证转账

| 方法 | 说明 |
| --- | --- |
| `api.records({ sessionId, queryId, scope, cursor })` | 分页查询，`scope.kind` 支持 `positions`、`todayOrders`、`todayTrades`、`historyOrders`、`historyTrades`、`closedPositions`、`cashFlows`、`taxPending`、`taxOverdue`、`taxPaid`、`bankTransfers`；首屏 `cursor: null`，翻页传 `nextCursor` |
| `api.bankCards({ sessionId, queryId })` | 绑定银行卡及所需密码类型 |
| `api.bankFunds({ sessionId, queryId, cardId })` | 银行卡维度证券可用/可取资金 |
| `api.bankBalance({ sessionId, queryId, cardId, password })` | 银行卡余额 |
| `api.bankTransfer(request)` | 银证转账（`direction`: `"bankToBroker"` / `"brokerToBank"`，`confirmed: true`）；`unknown` 时先查 `bankTransfers` |

---

## 6. 量化实操建议

### 6.1 引入核心包与最小验证

- **外部项目**：执行 `pnpm build:core` 生成自包含 ESM 包 `out/core`（含 `resources/` 证书，可 `npm pack ./out/core` 打 `.tgz`），在 `"type": "module"` 项目安装：

  ```bash
  pnpm add ./vendor/trading-api-core        # 或 pnpm add ./trading-api-core-1.0.0.tgz
  ```

- **本仓库内**：直接从 `./core/index` 导入，用 `pnpm exec tsx src/strategy.ts` 运行。

最小查询脚本 `demo.ts`：

```ts
import { createTradingApi } from "trading-api-core";

const account = process.env.GUOJIN_ACCOUNT;
const password = process.env.GUOJIN_PASSWORD;
if (!account || !password) {
  throw new Error("请先设置环境变量 GUOJIN_ACCOUNT（资金账号）和 GUOJIN_PASSWORD（交易密码）");
}

const api = createTradingApi();

try {
  const status = await api.login({ account, password });
  if (status.phase !== "ready" || !status.sessionId) {
    throw new Error(status.message ?? "国金证券登录未完成");
  }

  const { sessionId } = status;
  const funds = await api.funds({ sessionId });
  const { orders } = await api.orders({ sessionId, queryId: crypto.randomUUID() });

  console.log({
    broker: status.broker,
    account: status.accountMasked,
    totalAssets: funds.totalAssets,
    availableCash: funds.availableCash,
    orderCount: orders.length,
  });
} finally {
  api.logout();
}
```

设置环境变量并运行：

```powershell
# Windows PowerShell
$env:GUOJIN_ACCOUNT="你的资金账号"
$env:GUOJIN_PASSWORD="你的交易密码"
npx tsx demo.ts
```

```bash
# Linux / macOS
export GUOJIN_ACCOUNT="你的资金账号"
export GUOJIN_PASSWORD="你的交易密码"
npx tsx demo.ts
```

### 6.2 核心运行规则

- **一实例一会话**：每次调用 `createTradingApi()` 都会新建一条独立 TCP/TLS 连接。单账号程序启动时只创建并 `login` 一次、全程复用同一实例（切勿每次查询或下单重复创建）；多账号各自创建一个实例互不干扰。
- **保活与重连**：自动心跳；断线重连后签发**新 `sessionId`**，旧委托不重发，需用新 `sessionId` 重新准备计划；认证被拒即停止重连。
- **字符串精度**：价格/金额用十进制字符串（`"12.34"`），数量用正整数字符串（`"100"`）。
- **职责边界**：仅负责交易与查询，行情与限价由策略提供。

### 6.3 触发前准备，触发时直发单

准备阶段完成查规则、选股东户、查额度与本地校验；触发时直接调用 `api.submitOrder(plan)`（`usePreparedSecurity: true` 跳过重复额度查询，单会话上限 128 只已准备证券、256 个幂等 ID；重连、跨日或资金/持仓/目标价变化须重算）：

```ts
import {
  brokerOrderRuleError,
  type BrokerSubmitOrder,
  type TradingApi,
} from "trading-api-core";

export async function prepareLimitOrder(
  api: TradingApi,
  sessionId: string,
  stockCode: string,
  side: "buy" | "sell",
  price: string,
  quantity: string,
): Promise<BrokerSubmitOrder> {
  if (
    !/^\d+(?:\.\d+)?$/.test(price) ||
    !/[1-9]/.test(price) ||
    !/^[1-9]\d{0,11}$/.test(quantity)
  ) {
    throw new Error("限价或数量格式错误");
  }

  const { selection, message } = await api.orderAccounts({
    sessionId,
    queryId: crypto.randomUUID(),
    stockCode,
  });
  if (!selection?.rules) throw new Error(message ?? "证券规则未就绪");

  const stockAccount =
    side === "buy" ? selection.buyStockAccount : selection.sellStockAccount;
  const instrument = {
    sessionId,
    stockCode,
    exchangeCode: selection.exchangeCode,
    stockAccount,
  };

  const limits = await api.capacity({
    ...instrument,
    side,
    price,
    queryId: crypto.randomUUID(),
  });
  const problem = brokerOrderRuleError(price, quantity, side, limits);
  if (problem) throw new Error(problem);

  return {
    ...instrument,
    side,
    price,
    quantity,
    orderType: "limit",
    confirmed: true,
    usePreparedSecurity: true,
    clientRequestId: crypto.randomUUID(),
  };
}
```

### 6.4 预算换算整手数量（`BigInt` 本地计算）

策略自行预留手续费，结果与 `capacity` 的 `maxQuantity`、`singleOrderLimit` 取较小值：

```ts
export function buyQuantityFromBudget(
  budget: string,
  limitPrice: string,
  unit: string,
): string {
  if (
    ![budget, limitPrice].every((v) => /^\d+(?:\.\d+)?$/.test(v)) ||
    !/[1-9]/.test(limitPrice) ||
    !/^[1-9]\d*$/.test(unit)
  ) {
    throw new Error("预算、价格或买入单位无效");
  }
  const decimals = Math.max(
    ...[budget, limitPrice].map((v) => v.split(".")[1]?.length ?? 0),
  );
  const scaled = (v: string) => {
    const [whole, fraction = ""] = v.split(".");
    return BigInt(whole + fraction.padEnd(decimals, "0"));
  };
  const lot = BigInt(unit);
  return String((scaled(budget) / scaled(limitPrice) / lot) * lot);
}
```

### 6.5 准备与执行撤单

委托返回 `outcome === "accepted"` 拿到 `entrustNo` 后提取 `cancelTarget`，支持 `api.cancelOrder`（单笔）与 `api.cancelOrders`（批量，同批不可重复），受理后以 `api.orders` 核对最终已成/已撤量：

```ts
import type { BrokerSubmitOrder, TradingApi } from "trading-api-core";

export async function prepareCancelOrder(
  api: TradingApi,
  plan: BrokerSubmitOrder,
  entrustNo: string,
) {
  const { rows } = await api.records({
    sessionId: plan.sessionId,
    queryId: crypto.randomUUID(),
    cursor: null,
    scope: {
      kind: "todayOrders",
      startDate: null,
      endDate: null,
      stockCode: "",
      currency: "0",
      cardId: null,
    },
  });

  const target = rows
    .map((row) => row.cancelTarget)
    .find(
      (t) =>
        t &&
        t.entrustNo === entrustNo &&
        t.exchangeCode === plan.exchangeCode &&
        t.stockAccount === plan.stockAccount &&
        t.stockCode === plan.stockCode &&
        t.side === plan.side,
    );

  if (!target) throw new Error("该委托当前没有可撤目标（可能已成交或已撤）");

  return {
    sessionId: plan.sessionId,
    target,
    confirmed: true,
    usePreparedTargets: true,
    clientRequestId: crypto.randomUUID(),
  } as const;
}
```

### 6.6 实时成交监听与断线对账

有监听需求且本会话有已受理委托时，交易时段内共用一次 `orders`（103/401）查询。新单受理后每 300 ms 查一次，最多 6 轮，仍有在途委托时改为每秒一次。撤单受理后可加速 3 轮。`event.fills[].quantity` 是该笔委托的累计成交量，首查已有成交也会通知。

全部委托终结即停查。连续 12 次成功查询都未找到对应委托时结束该笔跟踪。最后一个监听需求释放或会话结束时清空跟踪，重启或重连后可主动查 `api.orders` 和 `todayTrades` 对账。

```ts
import type { TradingApi, TradeFillEvent } from "trading-api-core";

export function watchTradeFills(
  api: TradingApi,
  onFill: (event: TradeFillEvent) => void,
) {
  return api.onTradeFilled((event) => {
    if (event.sessionId === api.status().sessionId) {
      onFill(event);
    }
  });
}
```

### 6.7 幂等与风控红线

- **同笔重试**必须复用原 `clientRequestId` 与原参数；**新意图**换新 `crypto.randomUUID()`。
- `outcome === "accepted"` 仅代表柜台受理，成交以查询为准。
- `outcome === "unknown"` **严禁换新 ID 重发**，必须先查 `api.orders` 或 `api.records` 核对柜台状态。
