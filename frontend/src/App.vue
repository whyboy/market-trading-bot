<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

type Status = {
  phase: string;
  sessionId: string | null;
  accountMasked: string | null;
  allowWrites: boolean;
};
type Funds = {
  totalAssets: string;
  availableCash: string;
  marketValue: string | null;
};
type Position = {
  stockCode: string;
  stockName: string;
  quantity: string;
  availableQuantity: string;
  lastPrice: string | null;
  marketValue: string | null;
};
type Selection = {
  exchangeCode: string;
  buyStockAccount: string;
  sellStockAccount: string;
  stockName: string;
};
type Order = {
  entrustNo: string;
  stockCode: string;
  side: string | null;
  price: string;
  quantity: string;
  filledQuantity: string;
};
const authenticated = ref(false),
  checking = ref(true),
  busy = ref(false),
  loginError = ref(""),
  error = ref("");
const username = ref(""),
  password = ref(""),
  status = ref<Status | null>(null);
const funds = ref<Funds | null>(null),
  positions = ref<Position[]>([]),
  orders = ref<Order[]>([]),
  ordersLoaded = ref(false),
  loading = ref(false);
const side = ref<"buy" | "sell">("buy"),
  symbol = ref(""),
  quantity = ref("100"),
  price = ref("");
const submitting = ref(false),
  receipt = ref(""),
  uncertain = ref(false),
  pendingId = ref("");
const canSubmit = computed(
  () => status.value?.allowWrites && !submitting.value && !uncertain.value,
);
const money = (value?: string | null) =>
  value == null
    ? "—"
    : Number(value).toLocaleString("zh-CN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
const messages: Record<string, string> = {
  ACCOUNT_IN_USE:
    "当前实例已有活动账户，请先在原浏览器退出；一个实例仅支持一个登录会话。",
  UNAUTHORIZED: "请重新登录券商账户。",
  ORIGIN_REJECTED: "访问地址与服务配置不一致，请检查 TRADING_BROWSER_ORIGIN。",
  BROKER_REJECTED: "券商拒绝了请求，请检查账号、密码或交易参数。",
  WRITES_DISABLED: "当前服务未开启交易权限。",
  SESSION_BUSY: "账户有正在处理的操作，请稍后重试。",
  SESSION_CHANGED: "券商会话已变化，请重新登录。",
  SESSION_EXPIRED: "券商会话已失效，请重新登录。",
  LOGIN_RATE_LIMITED: "登录尝试过于频繁，请一分钟后重试。",
  REQUEST_TIMEOUT: "请求超时。",
  INVALID_REQUEST: "输入格式不正确，请检查证券代码、价格和数量。",
};
function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 15) | 64;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = Array.from(bytes, (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function navigate(path: string) {
  if (location.pathname !== path) history.replaceState(null, "", path);
}
async function request<T>(action: string, body?: unknown): Promise<T> {
  const controller = new AbortController(),
    timer = setTimeout(() => controller.abort(), 70000);
  try {
    const response = await fetch(`/browser/v1/${action}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      const code = result.error?.code as string;
      if (
        response.status === 401 ||
        code === "SESSION_CHANGED" ||
        code === "SESSION_EXPIRED"
      ) {
        authenticated.value = false;
        status.value = null;
        navigate("/login");
      }
      throw new Error(
        messages[code] || `请求失败（${code || response.status}）`,
      );
    }
    return result.data;
  } finally {
    clearTimeout(timer);
  }
}
function restorePending() {
  pendingId.value = sessionStorage.getItem("trading_pending_order") || "";
  uncertain.value = Boolean(pendingId.value);
  if (uncertain.value)
    receipt.value = "上一笔委托的结果需要核对，请查看当日委托或券商客户端。";
}
async function initialize() {
  status.value = await request<Status>("status");
  if (status.value.phase !== "ready") throw new Error("券商尚未登录");
  funds.value = null;
  positions.value = [];
  orders.value = [];
  ordersLoaded.value = false;
  receipt.value = "";
  symbol.value = "";
  price.value = "";
  authenticated.value = true;
  navigate("/");
  restorePending();
  await refresh();
}
async function login() {
  busy.value = true;
  loginError.value = "";
  try {
    await request("login", {
      credentials: { account: username.value.trim(), password: password.value },
      idleLockEnabled: false,
    });
    password.value = "";
    await initialize();
  } catch (cause) {
    loginError.value = cause instanceof Error ? cause.message : "服务连接失败";
  } finally {
    busy.value = false;
    password.value = "";
  }
}
async function logout() {
  try {
    await request("logout", { sessionId: status.value?.sessionId });
    authenticated.value = false;
    status.value = null;
    funds.value = null;
    positions.value = [];
    orders.value = [];
    navigate("/login");
  } catch (cause) {
    error.value = String(cause);
  }
}
let refreshId = 0;
async function refresh() {
  if (!status.value?.sessionId) return;
  const id = ++refreshId,
    sessionId = status.value.sessionId;
  loading.value = true;
  error.value = "";
  try {
    const [cash, holdings] = await Promise.all([
      request<Funds>("funds", { sessionId }),
      request<{ positions: Position[] }>("positions", { sessionId }),
    ]);
    if (id === refreshId && authenticated.value) {
      funds.value = cash;
      positions.value = holdings.positions;
    }
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "持仓加载失败";
  } finally {
    if (id === refreshId) loading.value = false;
  }
}
function sell(position: Position) {
  side.value = "sell";
  symbol.value = position.stockCode;
  quantity.value = position.availableQuantity;
  price.value = position.lastPrice || "";
}
async function loadOrders() {
  ordersLoaded.value = false;
  try {
    const result = await request<{ orders: Order[] }>("orders", {
      sessionId: status.value?.sessionId,
      queryId: uuid(),
    });
    orders.value = result.orders;
    ordersLoaded.value = true;
  } catch (cause) {
    error.value = String(cause);
  }
}
function acknowledge() {
  if (
    !confirm(
      "请确认已通过当日委托或券商客户端核对上一笔结果。允许新委托不会重发上一笔。",
    )
  )
    return;
  sessionStorage.removeItem("trading_pending_order");
  uncertain.value = false;
  pendingId.value = "";
  receipt.value = "";
}
async function submit() {
  if (!canSubmit.value || !status.value?.sessionId) return;
  if (
    !/^\d{6}$/.test(symbol.value) ||
    !/^\d+(\.\d+)?$/.test(price.value) ||
    !/[1-9]/.test(price.value) ||
    !/^[1-9]\d{0,11}$/.test(quantity.value)
  ) {
    error.value = "请输入六位证券代码、正数限价和整数数量。";
    return;
  }
  submitting.value = true;
  error.value = "";
  receipt.value = "";
  const sessionId = status.value.sessionId,
    stockCode = symbol.value,
    orderSide = side.value,
    orderPrice = price.value,
    orderQuantity = quantity.value;
  try {
    const result = await request<{
      selection: Selection | null;
      message: string | null;
    }>("orderAccounts", { sessionId, stockCode, queryId: uuid() });
    if (!result.selection)
      throw new Error(result.message || "未找到可用股东账户");
    const selection = result.selection,
      stockAccount =
        orderSide === "buy"
          ? selection.buyStockAccount
          : selection.sellStockAccount;
    const capacity = await request<{ maxQuantity: string }>("capacity", {
      sessionId,
      stockCode,
      exchangeCode: selection.exchangeCode,
      stockAccount,
      side: orderSide,
      price: orderPrice,
      queryId: uuid(),
    });
    if (BigInt(orderQuantity) > BigInt(capacity.maxQuantity.split(".")[0]!))
      throw new Error(
        `超过当前可${orderSide === "buy" ? "买" : "卖"}数量：${capacity.maxQuantity}`,
      );
    if (
      !confirm(
        `确认${orderSide === "buy" ? "买入" : "卖出"} ${selection.stockName}（${stockCode}）？\n限价 ${orderPrice} 元，数量 ${orderQuantity} 份。`,
      )
    )
      return;
    const clientRequestId = uuid();
    // Save before dispatch so a refresh cannot silently forget an in-flight order.
    sessionStorage.setItem("trading_pending_order", clientRequestId);
    pendingId.value = clientRequestId;
    uncertain.value = true;
    try {
      const outcome = await request<{
        outcome: string;
        entrustNo: string | null;
        message: string;
      }>("submitOrder", {
        sessionId,
        clientRequestId,
        stockCode,
        exchangeCode: selection.exchangeCode,
        stockAccount,
        side: orderSide,
        orderType: "limit",
        price: orderPrice,
        quantity: orderQuantity,
        confirmed: true,
      });
      receipt.value =
        outcome.outcome === "accepted"
          ? `券商已受理，委托号 ${outcome.entrustNo}。受理不代表成交。`
          : outcome.outcome === "rejected"
            ? `委托被拒绝：${outcome.message}`
            : "委托结果待确认，请先核对，勿重复提交。";
      if (outcome.outcome !== "unknown") {
        sessionStorage.removeItem("trading_pending_order");
        uncertain.value = false;
        pendingId.value = "";
      }
    } catch {
      receipt.value =
        "未取得确定回执，请核对当日委托或券商客户端，勿重复提交。";
    }
    await loadOrders();
    await refresh();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : "委托准备失败";
  } finally {
    submitting.value = false;
  }
}
onMounted(async () => {
  try {
    await initialize();
  } catch {
    authenticated.value = false;
    navigate("/login");
  } finally {
    checking.value = false;
  }
});
</script>

<template>
  <main v-if="!authenticated" class="login-shell">
    <div class="login-intro">
      <p class="eyebrow">MARKET / TRADING</p>
      <div class="brand-mark">↗</div>
      <h1>交易，从容一点。</h1>
      <p>查看持仓，掌握资金。<br />让每一次买卖都清晰可见。</p>
    </div>
    <section class="login-card">
      <p class="eyebrow">WELCOME BACK</p>
      <h2>登录交易台</h2>
      <p class="muted">使用国金证券账号与交易密码登录</p>
      <p v-if="checking" role="status">正在检查登录状态…</p>
      <form v-else @submit.prevent="login">
        <label for="username"
          >券商账号<input
            id="username"
            v-model="username"
            autocomplete="username"
            placeholder="请输入券商账号"
            required
            maxlength="256" /></label
        ><label for="password"
          >交易密码<input
            id="password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            placeholder="请输入密码"
            required
            maxlength="1024"
        /></label>
        <p v-if="loginError" class="error" role="alert">{{ loginError }}</p>
        <button class="primary" :disabled="busy">
          {{ busy ? "正在登录…" : "登录 →" }}
        </button>
      </form>
      <p class="login-note">券商登录会话 · 8 小时有效</p>
    </section>
  </main>
  <main v-else class="workspace">
    <header>
      <div class="brand">
        <span class="brand-icon">↗</span>
        <div>
          <p class="eyebrow">MARKET / TRADING</p>
          <h1>我的交易台</h1>
        </div>
      </div>
      <button @click="logout">退出登录</button>
    </header>
    <div class="account-bar">
      <span class="badge">国金证券 · {{ status?.accountMasked }}</span
      ><span class="muted">{{
        status?.allowWrites ? "交易已启用" : "当前仅可查询"
      }}</span>
    </div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="trading-layout">
      <div class="portfolio">
        <section class="asset-card">
          <p class="eyebrow">ACCOUNT OVERVIEW</p>
          <p class="asset-label">账户总资产（元）</p>
          <strong class="total">{{ money(funds?.totalAssets) }}</strong>
          <div class="asset-details">
            <div>
              <span>可用资金</span
              ><strong>{{ money(funds?.availableCash) }}</strong>
            </div>
            <div>
              <span>持仓市值</span
              ><strong>{{ money(funds?.marketValue) }}</strong>
            </div>
          </div>
          <p class="snapshot">券商资金与持仓快照 · 点击刷新更新</p>
        </section>
        <section class="holdings">
          <div class="section-title">
            <h2>
              我的持仓 <span class="count">{{ positions.length }}</span>
            </h2>
            <button :disabled="loading" @click="refresh">
              {{ loading ? "刷新中…" : "刷新" }}
            </button>
          </div>
          <div v-if="loading" class="empty" role="status">正在加载持仓…</div>
          <div v-else-if="!positions.length" class="empty">
            <span class="empty-icon">▤</span><strong>当前暂无持仓</strong>
            <p>持仓以券商查询结果为准</p>
          </div>
          <div v-else class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>证券代码</th>
                  <th>持有份额</th>
                  <th>可卖份额</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="position in positions"
                  :key="`${position.stockCode}-${position.stockName}`"
                >
                  <td class="security">
                    {{ position.stockName
                    }}<small class="stock-code">{{ position.stockCode }}</small>
                  </td>
                  <td>{{ position.quantity }}</td>
                  <td>{{ position.availableQuantity }}</td>
                  <td>
                    <button class="text-button" @click="sell(position)">
                      卖出
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
      <section class="order-card">
        <p class="eyebrow">NEW ORDER</p>
        <h2>买卖委托</h2>
        <div class="side-tabs" role="group" aria-label="买卖方向">
          <button
            :class="{ active: side === 'buy' }"
            :aria-pressed="side === 'buy'"
            @click="side = 'buy'"
          >
            买入</button
          ><button
            :class="{ active: side === 'sell', selling: side === 'sell' }"
            :aria-pressed="side === 'sell'"
            @click="side = 'sell'"
          >
            卖出
          </button>
        </div>
        <form @submit.prevent="submit">
          <fieldset :disabled="submitting">
            <label for="symbol"
              >证券代码<input
                id="symbol"
                v-model="symbol"
                placeholder="例如 518880"
                autocomplete="off"
                pattern="[0-9]{6}"
                maxlength="6"
                required /></label
            ><label for="price"
              >限价（元）<input
                id="price"
                v-model="price"
                inputmode="decimal"
                placeholder="请输入委托价格"
                required /></label
            ><label for="quantity"
              >委托数量（份）<input
                id="quantity"
                v-model="quantity"
                inputmode="numeric"
                pattern="[1-9][0-9]*"
                required
            /></label>
            <div class="order-info">
              <span>当前账户</span><strong>{{ status?.accountMasked }}</strong>
            </div>
            <p v-if="!status?.allowWrites" class="pending-note">
              当前服务未开启交易权限，可查询资金和持仓。
            </p>
            <p v-if="receipt" class="pending-note" role="status">
              {{ receipt }}
            </p>
            <p v-if="pendingId" class="muted">请求编号：{{ pendingId }}</p>
            <button class="primary" :disabled="!canSubmit">
              {{
                submitting
                  ? "正在处理…"
                  : side === "buy"
                    ? "买入 · 确认委托"
                    : "卖出 · 确认委托"
              }}
            </button>
          </fieldset>
        </form>
        <div class="order-actions">
          <button @click="loadOrders">查询当日委托</button
          ><button
            v-if="uncertain && ordersLoaded"
            :disabled="submitting"
            @click="acknowledge"
          >
            已核对，允许新委托
          </button>
        </div>
        <div v-if="ordersLoaded" class="table-wrap">
          <p v-if="!orders.length" class="muted">
            暂无当日委托。结果不确定时，请同时到券商客户端核对。
          </p>
          <table v-else>
            <thead>
              <tr>
                <th>委托号 / 证券</th>
                <th>方向 / 数量</th>
                <th>成交数量</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="order in orders" :key="order.entrustNo">
                <td>
                  {{ order.entrustNo
                  }}<small class="stock-code">{{ order.stockCode }}</small>
                </td>
                <td>
                  {{ order.side === "buy" ? "买" : "卖" }} {{ order.quantity }}
                </td>
                <td>{{ order.filledQuantity }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
    <footer>持仓查看 · 买入 · 卖出</footer>
  </main>
</template>
