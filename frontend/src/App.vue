<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

type Strategy = { id: string; instances: { id: string; mode: string; enabled: boolean }[] }
type Account = { initialized: boolean; date?: string; cash?: string; equity?: string; positions?: Record<string, { quantity: number; sellable?: number }> }
const authenticated = ref(false), checking = ref(true), busy = ref(false), loginError = ref(''), error = ref('')
const username = ref(''), password = ref(''), strategies = ref<Strategy[]>([]), accountId = ref('')
const account = ref<Account | null>(null), loading = ref(false)
const side = ref<'buy' | 'sell'>('buy'), symbol = ref(''), quantity = ref(100)
const accounts = computed(() => strategies.value.flatMap(strategy => strategy.instances))
const selectedAccount = computed(() => accounts.value.find(item => item.id === accountId.value))
const positions = computed(() => Object.entries(account.value?.positions ?? {}))
const money = (value?: string) => value == null ? '—' : Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function navigate(path: string) { if (location.pathname !== path) history.replaceState(null, '', path) }
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, init)
  const data = await response.json()
  if (response.status === 401) { authenticated.value = false; navigate('/login') }
  if (!response.ok) throw new Error(data.detail || '请求失败，请稍后重试')
  return data
}
async function initialize() {
  strategies.value = await request<Strategy[]>('/api/strategies')
  accountId.value = accounts.value[0]?.id ?? ''
  navigate('/')
}
async function login() {
  busy.value = true; loginError.value = ''
  try {
    await request('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: username.value, password: password.value }) })
    authenticated.value = true; password.value = ''; await initialize()
  } catch (cause) { loginError.value = cause instanceof Error ? cause.message : '服务连接失败' }
  finally { busy.value = false }
}
async function logout() {
  try {
    await request('/api/auth/logout', { method: 'POST' })
    authenticated.value = false; accountId.value = ''; account.value = null; navigate('/login')
  } catch (cause) { error.value = String(cause) }
}
let accountRequest = 0
async function refresh() {
  const id = ++accountRequest, selected = accountId.value
  account.value = null; error.value = ''
  if (!selected) { loading.value = false; return }
  loading.value = true
  try {
    const result = await request<Account>(`/api/accounts/${encodeURIComponent(selected)}`)
    if (id === accountRequest) account.value = result
  } catch (cause) { if (id === accountRequest) error.value = cause instanceof Error ? cause.message : '持仓加载失败' }
  finally { if (id === accountRequest) loading.value = false }
}
watch(accountId, () => { symbol.value = ''; void refresh() })
function sell(code: string) { side.value = 'sell'; symbol.value = code; quantity.value = 100 }
onMounted(async () => {
  try {
    const session = await request<{ authenticated: boolean; configured: boolean }>('/api/auth/session')
    authenticated.value = session.authenticated
    if (!session.configured) loginError.value = '请先在后端配置管理员用户名和密码。'
    if (session.authenticated) await initialize()
    else navigate('/login')
  } catch { loginError.value = '无法连接服务，请刷新重试。' }
  finally { checking.value = false }
})
</script>

<template>
  <main v-if="!authenticated" class="login-shell">
    <div class="login-intro"><p class="eyebrow">MARKET / TRADING</p><div class="brand-mark">↗</div><h1>交易，从容一点。</h1><p>查看持仓，掌握资金。<br>让每一次买卖都清晰可见。</p></div>
    <section class="login-card"><p class="eyebrow">WELCOME BACK</p><h2>登录交易台</h2><p class="muted">使用管理员账户登录</p><p v-if="checking" role="status">正在检查登录状态…</p><form v-else @submit.prevent="login"><label for="username">用户名<input id="username" v-model="username" autocomplete="username" placeholder="请输入用户名" required maxlength="256" /></label><label for="password">密码<input id="password" v-model="password" type="password" autocomplete="current-password" placeholder="请输入密码" required maxlength="1024" /></label><p v-if="loginError" class="error" role="alert">{{ loginError }}</p><button class="primary" :disabled="busy">{{ busy ? '正在登录…' : '登录 →' }}</button></form><p class="login-note">安全会话 · 8 小时有效</p></section>
  </main>
  <main v-else class="workspace">
    <header><div class="brand"><span class="brand-icon">↗</span><div><p class="eyebrow">MARKET / TRADING</p><h1>我的交易台</h1></div></div><button @click="logout">退出登录</button></header>
    <div class="account-bar"><label for="account">交易账户<select id="account" v-model="accountId"><option v-if="!accounts.length" value="">暂无账户</option><option v-for="item in accounts" :key="item.id" :value="item.id">{{ item.id }}</option></select></label><span v-if="selectedAccount" class="badge">{{ selectedAccount.mode === 'pap' ? '模拟账户' : selectedAccount.mode }} · {{ selectedAccount.enabled ? '已启用' : '已停用' }}</span></div>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <div class="trading-layout"><div class="portfolio">
      <section class="asset-card"><p class="eyebrow">ACCOUNT OVERVIEW</p><p class="asset-label">账户总资产（元）</p><strong class="total">{{ money(account?.equity) }}</strong><div class="asset-details"><div><span>可用资金</span><strong>{{ money(account?.cash) }}</strong></div><div><span>持仓市值 · 账面</span><strong>{{ account?.equity != null && account?.cash != null ? money(String(Number(account.equity) - Number(account.cash))) : '—' }}</strong></div></div><p class="snapshot">{{ account?.date ? `最近交易快照 · ${account.date}` : '账户数据以最近一次记账为准' }}</p></section>
      <section class="holdings"><div class="section-title"><h2>我的持仓 <span class="count">{{ positions.length }}</span></h2><button :disabled="loading || !accountId" @click="refresh">{{ loading ? '刷新中…' : '刷新' }}</button></div><div v-if="loading" class="empty" role="status">正在加载持仓…</div><div v-else-if="!positions.length" class="empty"><span class="empty-icon">▤</span><strong>{{ account?.initialized ? '当前暂无持仓' : '暂无账户持仓记录' }}</strong><p>持仓将在账户完成交易记账后显示</p></div><div v-else class="table-wrap"><table><thead><tr><th>证券代码</th><th>持有份额</th><th>账面可卖</th><th></th></tr></thead><tbody><tr v-for="[code, position] in positions" :key="code"><td class="security">{{ code }}</td><td>{{ position.quantity.toLocaleString('zh-CN') }}</td><td>{{ position.sellable?.toLocaleString('zh-CN') ?? '—' }}</td><td><button class="text-button" @click="sell(code)">卖出</button></td></tr></tbody></table></div></section>
    </div><section class="order-card"><p class="eyebrow">NEW ORDER</p><h2>买卖委托</h2><div class="side-tabs" role="group" aria-label="买卖方向"><button :class="{ active: side === 'buy' }" :aria-pressed="side === 'buy'" @click="side = 'buy'">买入</button><button :class="{ active: side === 'sell', selling: side === 'sell' }" :aria-pressed="side === 'sell'" @click="side = 'sell'">卖出</button></div><form @submit.prevent><label for="symbol">证券代码<input id="symbol" v-model="symbol" placeholder="例如 518880.XSHG" autocomplete="off" /></label><label for="quantity">委托数量（份）<input id="quantity" v-model.number="quantity" type="number" min="1" step="1" /></label><div class="order-info"><span>当前账户</span><strong>{{ accountId || '未选择' }}</strong></div><p class="pending-note" role="status">手动下单服务尚未接入，买卖暂不可提交。交易方式确认后启用。</p><button class="primary" disabled>{{ side === 'buy' ? '买入' : '卖出' }} · 待接入</button></form></section></div><footer>持仓查看 · 买入 · 卖出</footer>
  </main>
</template>
