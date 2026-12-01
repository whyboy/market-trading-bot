<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import NasdaqPremiumPanel from './NasdaqPremiumPanel.vue'
type AccountConfig = { id: string; mode: string; enabled: boolean }
type Strategy = { id: string; enable: boolean; instances: AccountConfig[] }
type ScheduledTask = { instance_id: string; next_execution_at?: string; last_execution?: { state: string; error?: string; scheduled_at: string } }
type Runtime = { online: boolean; state: string; health?: string; heartbeat_scope?: string; is_trading_day?: boolean | null; scheduler_enabled?: boolean; scheduler_error?: string; scheduled_tasks?: ScheduledTask[]; started_at?: string; heartbeat_at?: string; uptime_seconds?: number; last_execution?: { success: boolean; error?: string; finished_at: string } }
type Account = { initialized: boolean; as_of?: string; date?: string; cash?: string; equity?: string; initial_cash?: string; positions?: Record<string, { quantity: number }> }
type Valuation = { date: string; as_of?: string; cash: string; equity: string; positions: Record<string, { quantity: number }>; comparison_date?: string; daily_pnl?: string; daily_return_pct?: string; cumulative_return_pct: string }
type Comparison = { symbol: string; start_date: string | null; points: { date: string; account_return_pct: string; benchmark_return_pct: string | null; benchmark_daily_return_pct: string | null; comparison_date: string; benchmark_market_closed?: boolean | null }[] }
type DailyResult = { day: string; execution_payload: string | null; valuation_payload: string | null; valuation_status: string; valuation_error: string; updated_at: string }
type Fill = { fill_id: string; date: string; executed_at?: string; symbol: string; side: 'buy' | 'sell'; quantity: number; price: string; amount: string; commission: string }
type Candle = { date: string; open: number; high: number; low: number; close: number }
type CandleResponse = { symbols: string[]; series: Record<string, { candles: Candle[]; updated_at: string | null; error: string | null }> }
const runtime = ref<Runtime | null>(null), runtimeError = ref(''), error = ref('')
const strategies = ref<Strategy[]>([]), strategyId = ref(''), accountId = ref('')
const account = ref<Account | null>(null), logDates = ref<string[]>([]), selectedDay = ref('')
const valuations = ref<Valuation[]>([]), comparison = ref<Comparison | null>(null)
const dailyDialog = ref<HTMLDialogElement | null>(null), dailyResults = ref<DailyResult[]>([])
const dailyLoading = ref(false), dailyError = ref(''), dailyAccount = ref('')
let dailyRequestId = 0
async function openDailyResults() {
  const id = accountId.value, requestId = ++dailyRequestId
  dailyAccount.value = id; dailyResults.value = []; dailyError.value = ''; dailyLoading.value = true
  if (!dailyDialog.value?.open) dailyDialog.value?.showModal()
  try {
    const result = await fetchJson<DailyResult[]>(`/api/accounts/${encodeURIComponent(id)}/daily-results`)
    if (requestId === dailyRequestId) dailyResults.value = result
  } catch { if (requestId === dailyRequestId) dailyError.value = '每日结果加载失败，请重试。' }
  finally { if (requestId === dailyRequestId) dailyLoading.value = false }
}
function prettyPayload(value: string | null) {
  if (!value) return '—'
  try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
}
const fills = ref<Fill[]>([]), fillsError = ref(''), loadingFills = ref(false), hasMoreFills = ref(false)
const beijingDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
const today = ref(beijingDate.format())
const latestValuation = computed(() => valuations.value[valuations.value.length - 1])
const overview = computed(() => latestValuation.value ?? account.value)
const todayValuation = computed(() => valuations.value.find(item => item.date === today.value && item.daily_pnl != null))
const todayBenchmark = computed(() => comparison.value?.points.find(point => point.date === todayValuation.value?.date && point.comparison_date === todayValuation.value?.comparison_date)?.benchmark_daily_return_pct ?? null)
const chartValues = computed(() => valuations.value.filter(item => item.cumulative_return_pct != null && Number.isFinite(Number(item.cumulative_return_pct))))
const returnChart = computed(() => {
  const points = comparison.value?.points ?? chartValues.value.map(item => ({ date: item.date, account_return_pct: item.cumulative_return_pct, benchmark_return_pct: null }))
  if (!points.length) return null
  const values = points.flatMap(item => [item.account_return_pct, item.benchmark_return_pct].filter((value): value is string => value != null && Number.isFinite(Number(value))).map(Number))
  if (!values.length) return null
  const min = Math.min(...values), max = Math.max(...values)
  const bottom = max === min ? min - .5 : min, top = max === min ? max + .5 : max
  const range = top - bottom
  const precision = Math.min(8, Math.max(2, Math.ceil(-Math.log10(range / 2)) + 1))
  const ticks = [top, (top + bottom) / 2, bottom].map(value => `${value.toFixed(precision)}%`)
  const first = Date.parse(points[0]!.date), last = Date.parse(points[points.length - 1]!.date)
  const x = (day: string) => first === last ? 50 : 4 + (Date.parse(day) - first) * 92 / (last - first)
  const y = (value: string) => 90 - (Number(value) - bottom) * 80 / range
  const segments = (key: 'account_return_pct' | 'benchmark_return_pct') => {
    const result: string[][] = []; let current: string[] = []
    for (const point of points) {
      const value = point[key]
      if (value == null || !Number.isFinite(Number(value))) {
        if (key === 'benchmark_return_pct' && 'benchmark_market_closed' in point && point.benchmark_market_closed) continue
        if (current.length) result.push(current); current = []; continue
      }
      current.push(`${x(point.date)},${y(value)}`)
    }
    if (current.length) result.push(current)
    return result.map(segment => segment.join(' '))
  }
  const count = Math.min(points.length, 4)
  const dateTicks = Array.from({ length: count }, (_, i) => {
    const index = count === 1 ? 0 : Math.round(i * (points.length - 1) / (count - 1))
    const point = points[index]!
    return { date: point.date, x: x(point.date) }
  })
  return { points, ticks, dateTicks, x, account: segments('account_return_pct'), benchmark: segments('benchmark_return_pct') }
})
const hoveredReturnIndex = ref<number | null>(null)
const hoveredReturn = computed(() => hoveredReturnIndex.value == null ? null : returnChart.value?.points[hoveredReturnIndex.value] ?? null)
const hoveredValuation = computed(() => valuations.value.find(item => item.date === hoveredReturn.value?.date))
function hoverReturn(event: PointerEvent) {
  const chart = returnChart.value
  if (!chart) return
  const bounds = (event.currentTarget as SVGElement).getBoundingClientRect()
  if (!bounds.width) return
  const position = (event.clientX - bounds.left) * 100 / bounds.width
  let closest = 0
  chart.points.forEach((point, index) => {
    if (Math.abs(chart.x(point.date) - position) < Math.abs(chart.x(chart.points[closest]!.date) - position)) closest = index
  })
  hoveredReturnIndex.value = closest
}
function returnChartKey(event: KeyboardEvent) {
  if (!returnChart.value || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
  event.preventDefault()
  const delta = event.key === 'ArrowRight' ? 1 : -1
  hoveredReturnIndex.value = Math.max(0, Math.min(returnChart.value.points.length - 1, (hoveredReturnIndex.value ?? (delta > 0 ? -1 : returnChart.value.points.length)) + delta))
}
const logText = ref(''), offset = ref(0), hasMore = ref(false), loadingLog = ref(false)
const dateList = ref<HTMLElement | null>(null)
const candleData = ref<CandleResponse | null>(null), hiddenSymbols = ref<string[]>([]), candleError = ref('')
const candleColors = ['#287bba', '#dd9143', '#8a68be', '#319b86', '#cd6b80', '#78844e']
const visibleCandles = computed(() => (candleData.value?.symbols ?? []).filter(symbol => !hiddenSymbols.value.includes(symbol)))
const candleChart = computed(() => {
  const series = candleData.value?.series ?? {}
  const dates = [...new Set(visibleCandles.value.flatMap(symbol => (series[symbol]?.candles ?? []).map(item => item.date)))].sort()
  if (!dates.length) return null
  const lines = visibleCandles.value.flatMap(symbol => {
    const candles = (series[symbol]?.candles ?? []).filter(item => Number.isFinite(item.close) && item.close > 0)
    if (!candles.length) return []
    const baseline = candles[0]!.close
    return [{ symbol, color: candleColors[(candleData.value?.symbols.indexOf(symbol) ?? 0) % candleColors.length],
      values: candles.map(item => ({ date: item.date, close: item.close, change: (item.close / baseline - 1) * 100 })) }]
  })
  if (!lines.length) return null
  const values = lines.flatMap(line => line.values.map(item => item.change))
  const min = Math.min(...values), max = Math.max(...values)
  const padding = Math.max((max - min) * .08, .5), bottom = min - padding, top = max + padding
  const y = (value: number) => 20 + (top - value) / (top - bottom) * 260
  const x = (day: string) => dates.length === 1 ? 480 : 60 + dates.indexOf(day) * 840 / (dates.length - 1)
  return { dates, ticks: [top, (top + bottom) / 2, bottom], y,
    lines: lines.map(line => ({ ...line, points: line.values.map(item => ({ ...item, x: x(item.date), y: y(item.change) })) })) }
})
let candleRequestId = 0
async function refreshCandles() {
  const requestId = ++candleRequestId
  if (!strategyId.value) return
  try {
    const result = await fetchJson<CandleResponse>(`/api/strategies/${encodeURIComponent(strategyId.value)}/candles`)
    if (requestId === candleRequestId) { candleData.value = result; candleError.value = '' }
  } catch { if (requestId === candleRequestId) candleError.value = 'K线数据加载失败，请稍后重试。' }
}
function toggleSymbol(symbol: string) {
  hiddenSymbols.value = hiddenSymbols.value.includes(symbol) ? hiddenSymbols.value.filter(item => item !== symbol) : [...hiddenSymbols.value, symbol]
}
const scheduledTask = computed(() => runtime.value?.scheduled_tasks?.find(task => task.instance_id === accountId.value))
const taskLabel = (state: string) => ({ success: '成功', failed: '失败', running: '执行中' }[state] ?? state)
const accounts = computed(() => strategies.value.find(config => config.id === strategyId.value)?.instances ?? [])
const statusLabel = computed(() => {
  const status = runtime.value
  if (!status) return '状态未知'
  if (status.state === 'disabled') return '策略已停用'
  if (status.scheduler_error) return '调度异常'
  if (status.health === 'trade_timeout') return '交易执行超时'
  if (status.online) return status.state === 'running' ? '执行中' : '正常待命'
  return { unknown: '尚无心跳', stopped: '已停止' }[status.state] ?? '心跳中断'
})
const formatMoney = (value: unknown) => value == null ? '—' : Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
function formatDailyReturn(value: string) {
  const rate = Number(value)
  if (!Number.isFinite(rate)) return '—'
  const magnitude = Math.abs(rate)
  if (magnitude > 0 && magnitude < 0.0001) {
    return `${rate.toLocaleString('zh-CN', { maximumSignificantDigits: 2 })}%`
  }
  return `${(rate || 0).toFixed(magnitude > 0 && magnitude < 0.01 ? 4 : 2)}%`
}
const formatTime = (value?: string) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const formatFillTime = (value?: string) => value ? new Date(value).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const uptime = computed(() => runtime.value?.uptime_seconds == null ? '—' : `${Math.floor(runtime.value.uptime_seconds / 3600)} 小时 ${Math.floor(runtime.value.uptime_seconds / 60) % 60} 分钟 ${Math.floor(runtime.value.uptime_seconds) % 60} 秒`)
let runtimeRequestId = 0
async function refreshRuntime() {
  today.value = beijingDate.format()
  const requestId = ++runtimeRequestId
  if (!strategyId.value) return
  try {
    const result = await fetchJson<Runtime>(`/api/runtime?strategy_id=${encodeURIComponent(strategyId.value)}${accountId.value ? `&instance_id=${encodeURIComponent(accountId.value)}` : ''}`)
    if (requestId === runtimeRequestId) { runtime.value = result; runtimeError.value = '' }
  } catch {
    if (requestId === runtimeRequestId) { runtime.value = null; runtimeError.value = '监控接口无法连接，请检查 Web 服务。' }
  }
}
let accountRequestId = 0, datesRequestId = 0, logRequestId = 0
let pendingValuationRequest: number | undefined

async function refreshValuations(reportError = false) {
  const id = accountId.value
  const requestId = accountRequestId
  if (!id || pendingValuationRequest === requestId) return
  pendingValuationRequest = requestId
  void fetchJson<Comparison>(`/api/accounts/${encodeURIComponent(id)}/return-comparison`)
    .then(result => { if (requestId === accountRequestId) comparison.value = result })
    .catch(() => { if (requestId === accountRequestId) comparison.value = null })
  try {
    const result = await fetchJson<Valuation[]>(`/api/accounts/${encodeURIComponent(id)}/valuations`)
    if (requestId === accountRequestId) valuations.value = result
  } catch (cause) {
    if (reportError && requestId === accountRequestId) error.value = String(cause)
  } finally {
    if (pendingValuationRequest === requestId) pendingValuationRequest = undefined
  }
}

async function refreshAccount() {
  const requestId = ++accountRequestId
  account.value = null; valuations.value = []; comparison.value = null; fills.value = []; fillsError.value = ''; loadingFills.value = false; hasMoreFills.value = false
  if (!accountId.value) return
  void loadFills(requestId)
  void refreshValuations(true)
  try { const result = await fetchJson<Account>(`/api/accounts/${encodeURIComponent(accountId.value)}`); if (requestId === accountRequestId) account.value = result }
  catch (cause) { if (requestId === accountRequestId) error.value = String(cause) }
}
async function loadFills(requestId = accountRequestId) {
  if (!accountId.value || loadingFills.value) return
  loadingFills.value = true; fillsError.value = ''
  try {
    const result = await fetchJson<{ items: Fill[]; has_more: boolean }>(`/api/accounts/${encodeURIComponent(accountId.value)}/fills?offset=${fills.value.length}`)
    if (requestId === accountRequestId) { fills.value = [...fills.value, ...result.items]; hasMoreFills.value = result.has_more }
  } catch { if (requestId === accountRequestId) fillsError.value = '操作记录加载失败，请重试。' }
  finally { if (requestId === accountRequestId) loadingFills.value = false }
}
async function refreshDates() {
  const requestId = ++datesRequestId
  if (!strategyId.value) return
  try {
    const result = await fetchJson<string[]>(`/api/strategies/${encodeURIComponent(strategyId.value)}/logs`)
    if (requestId !== datesRequestId) return
    logDates.value = result
    if (!result.length) {
      ++logRequestId; selectedDay.value = ''; logText.value = ''; offset.value = 0; hasMore.value = false; loadingLog.value = false
    } else if (!result.includes(selectedDay.value)) {
      void loadLog(result[0]!)
    }
  }
  catch (cause) { if (requestId === datesRequestId) error.value = String(cause) }
}
function scrollDates(direction: number) {
  dateList.value?.scrollBy({ left: direction * dateList.value.clientWidth, behavior: 'smooth' })
}
async function loadLog(day: string, append = false) {
  const requestId = ++logRequestId
  selectedDay.value = day; loadingLog.value = true; error.value = ''
  if (!append) { logText.value = ''; offset.value = 0; hasMore.value = false }
  try {
    const result = await fetchJson<{ content: string; next_offset: number; has_more: boolean }>(`/api/strategies/${encodeURIComponent(strategyId.value)}/logs/${day}?offset=${append ? offset.value : 0}`)
    if (requestId !== logRequestId) return
    logText.value = append ? logText.value + result.content : result.content
    offset.value = result.next_offset; hasMore.value = result.has_more
  } catch (cause) { if (requestId === logRequestId) error.value = String(cause) }
  finally { if (requestId === logRequestId) loadingLog.value = false }
}
watch(strategyId, () => {
  runtime.value = null; runtimeError.value = ''; void refreshRuntime()
  ++logRequestId; selectedDay.value = ''; logText.value = ''; hasMore.value = false; loadingLog.value = false; logDates.value = []; error.value = ''
  accountId.value = accounts.value[0]?.id ?? ''
  void refreshDates()
  candleData.value = null; hiddenSymbols.value = []; candleError.value = ''; void refreshCandles()
})
watch(accountId, () => { ++dailyRequestId; dailyDialog.value?.close(); runtime.value = null; void refreshRuntime(); void refreshAccount() })
let timer: ReturnType<typeof setInterval> | undefined, dataTimer: ReturnType<typeof setInterval> | undefined
onMounted(async () => {
  timer = setInterval(refreshRuntime, 5000)
  dataTimer = setInterval(() => { void refreshCandles(); void refreshValuations() }, 30000)
  try { strategies.value = await fetchJson<Strategy[]>('/api/strategies'); strategyId.value = strategies.value[0]?.id ?? '' }
  catch (cause) { error.value = String(cause) }
})
onUnmounted(() => { clearInterval(timer); clearInterval(dataTimer); ++runtimeRequestId; ++logRequestId; ++accountRequestId; ++datesRequestId; ++candleRequestId })
async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(path)
  if (!response.ok) throw new Error(`请求失败（${response.status}）`)
  return response.json()
}
</script>

<template>
  <main>
    <header><div><p class="eyebrow">MARKET TRADING BOT</p><h1>HY的量化交易监控室</h1></div><span class="badge" :class="{ online: runtime?.online }">{{ statusLabel }}</span></header>
    <p v-if="runtimeError" class="error" role="alert">{{ runtimeError }}</p>
    <section><h2>运行状况</h2><div class="metrics"><div><span>程序启动时间</span><strong>{{ formatTime(runtime?.started_at) }}</strong></div><div><span>本次运行时长</span><strong>{{ uptime }}</strong></div><div><span>最近心跳 · {{ runtime?.heartbeat_scope === 'task' ? '当前任务' : '调度服务' }}</span><strong>{{ formatTime(runtime?.heartbeat_at) }}</strong></div></div><p class="muted">时间均为北京时间。定时任务按交易日执行，待命表示调度服务运行，策略任务到点创建线程，执行完退出。</p><p v-if="runtime?.is_trading_day === false" class="muted">今日休市，不创建策略任务。</p><p v-else-if="runtime?.scheduler_enabled && runtime?.is_trading_day == null" class="muted">等待交易日确认，调度服务会按配置检查。</p><p v-if="runtime?.scheduler_error" class="error">日历加载异常：{{ runtime.scheduler_error }}</p><p v-if="runtime?.last_execution">最近任务：<span :class="{ error: !runtime.last_execution.success }">{{ runtime.last_execution.success ? '成功' : '失败' }}</span> · {{ formatTime(runtime.last_execution.finished_at) }} {{ runtime.last_execution.error }}</p></section>
    <section><div class="section-title"><h2>策略与账户</h2><button @click="refreshAccount">刷新账户</button></div><div class="selectors"><label>策略<select v-model="strategyId"><option v-for="config in strategies" :key="config.id" :value="config.id">{{ config.id }}{{ config.enable ? '' : ' · 已停用' }}</option></select></label><label>账户<select v-model="accountId"><option v-for="item in accounts" :key="item.id" :value="item.id">{{ item.id }} · {{ item.mode }} · {{ item.enabled ? '已启用' : '已停用' }}</option></select></label></div>
    <div v-if="scheduledTask"><p>下次计划执行：{{ scheduledTask.next_execution_at ? formatTime(scheduledTask.next_execution_at) : '暂无计划' }}</p><p v-if="scheduledTask.last_execution">最近调度：{{ formatTime(scheduledTask.last_execution.scheduled_at) }} · {{ taskLabel(scheduledTask.last_execution.state) }} {{ scheduledTask.last_execution.error }}</p></div>
    <p v-if="!accountId" class="muted">暂无账户实例</p><p v-else-if="account && !account.initialized" class="muted">暂无账户记录，首次模拟调仓后显示。</p><template v-else-if="account?.initialized"><div class="metrics"><div><span>总资产</span><strong>¥ {{ formatMoney(overview?.equity) }}</strong></div><div><span>可用现金</span><strong>¥ {{ formatMoney(overview?.cash) }}</strong></div><div><span>持仓市值</span><strong>¥ {{ formatMoney(Number(overview?.equity) - Number(overview?.cash)) }}</strong></div><div><span>累计收益</span><strong>{{ account.initial_cash ? `${formatMoney((Number(overview?.equity) / Number(account.initial_cash) - 1) * 100)}%` : '—' }}</strong></div>
      <div>
        <span>今日收益 · 收盘估值</span>
        <template v-if="todayValuation">
          <strong :class="{ gain: Number(todayValuation.daily_pnl) > 0, loss: Number(todayValuation.daily_pnl) < 0 }">
            <span v-if="Number(todayValuation.daily_pnl) !== 0" class="pnl-arrow" aria-hidden="true">{{ Number(todayValuation.daily_pnl) > 0 ? '▲' : '▼' }}</span>¥ {{ formatMoney(todayValuation.daily_pnl) }}
            <small v-if="todayValuation.daily_return_pct != null">({{ formatDailyReturn(todayValuation.daily_return_pct) }})</small>
          </strong>
          <p class="daily-benchmark">基准今日收益 <span :class="{ gain: todayBenchmark != null && Number(todayBenchmark) > 0, loss: todayBenchmark != null && Number(todayBenchmark) < 0 }">{{ todayBenchmark == null ? '—' : formatDailyReturn(todayBenchmark) }}</span></p>
          <p class="daily-pnl-dates">估值日 {{ todayValuation.date }}<br>比较基准 {{ todayValuation.comparison_date || '—' }}</p>
        </template>
        <strong v-else>—</strong>
      </div>
    </div><p class="muted">今日收益基于当日收盘估值，估值完成后显示。</p><div class="return-chart"><div class="chart-heading"><h3>累计收益曲线</h3><span>基于每日收盘估值</span></div><template v-if="returnChart"><div class="chart-summary"><strong>{{ formatMoney(chartValues[chartValues.length - 1]?.cumulative_return_pct) }}%</strong><span>账户累计收益</span><span class="benchmark-label">沪深300ETF（510300）：{{ returnChart.points[returnChart.points.length - 1]?.benchmark_return_pct != null ? `${formatMoney(returnChart.points[returnChart.points.length - 1]?.benchmark_return_pct)}%` : '—' }}</span></div><div class="return-chart-plot"><div class="return-chart-axis" aria-label="收益率刻度"><span v-for="(tick, index) in returnChart.ticks" :key="index" :style="{ top: `${10 + index * 40}%` }">{{ tick }}</span></div><div class="return-chart-interaction"><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" tabindex="0" aria-label="账户与沪深300ETF累计收益率曲线，使用方向键查看各日期" @pointermove="hoverReturn" @pointerleave="hoveredReturnIndex = null" @keydown="returnChartKey" @blur="hoveredReturnIndex = null"><line x1="4" y1="90" x2="96" y2="90" /><line x1="4" y1="50" x2="96" y2="50" /><line x1="4" y1="10" x2="96" y2="10" /><template v-for="(segment, index) in returnChart.account" :key="`a${index}`"><polyline v-if="segment.includes(' ')" :points="segment" /><circle v-else :cx="segment.split(',')[0]" :cy="segment.split(',')[1]" r="1.2" /></template><template v-for="(segment, index) in returnChart.benchmark" :key="`b${index}`"><polyline v-if="segment.includes(' ')" class="benchmark-line" :points="segment" /><circle v-else class="benchmark-point" :cx="segment.split(',')[0]" :cy="segment.split(',')[1]" r="1.2" /></template><line v-if="hoveredReturn" class="hover-line" :x1="returnChart.x(hoveredReturn.date)" :x2="returnChart.x(hoveredReturn.date)" y1="10" y2="90" /></svg><div v-if="hoveredReturn" class="return-tooltip" :class="{ left: returnChart.x(hoveredReturn.date) > 60 }" :style="{ left: `${returnChart.x(hoveredReturn.date)}%` }" role="status"><strong>{{ hoveredReturn.date }}</strong><span>账户累计收益 {{ formatDailyReturn(hoveredReturn.account_return_pct) }}</span><span>账户当日收益 {{ hoveredValuation?.daily_return_pct == null ? '—' : formatDailyReturn(hoveredValuation.daily_return_pct) }}</span><span>沪深300ETF累计收益 {{ hoveredReturn.benchmark_return_pct == null ? ('benchmark_market_closed' in hoveredReturn && hoveredReturn.benchmark_market_closed ? '休市' : '—') : formatDailyReturn(hoveredReturn.benchmark_return_pct) }}</span><span>沪深300ETF当日收益 {{ 'benchmark_daily_return_pct' in hoveredReturn && hoveredReturn.benchmark_daily_return_pct != null ? formatDailyReturn(hoveredReturn.benchmark_daily_return_pct) : '—' }}</span></div><div class="return-date-axis"><span v-for="(tick, index) in returnChart.dateTicks" :key="tick.date" :class="{ first: index === 0, last: index === returnChart.dateTicks.length - 1 }" :style="{ left: `${tick.x}%` }">{{ tick.date }}</span></div></div></div><p class="muted">基准以 2026-11-21 后首个交易日（{{ comparison?.start_date ?? '等待回补' }}）收盘价为起点，使用不复权价格，不含分红；账户首日可能在盘中成交。<span v-if="!comparison || returnChart.points.some(point => point.benchmark_return_pct == null && (!('benchmark_market_closed' in point) || point.benchmark_market_closed !== true) && (!comparison?.start_date || point.date >= comparison.start_date))">部分基准数据暂不可用，后台将自动补齐。</span></p></template><p v-else class="muted">暂无收盘估值数据</p></div><p class="muted">{{ latestValuation ? '最近收盘估值' : '最近调仓估值' }}：{{ overview?.as_of ? formatTime(overview.as_of) : overview?.date }}。资产并非实时行情估值。</p><table><thead><tr><th>持仓标的</th><th>数量</th></tr></thead><tbody><tr v-for="(position, symbol) in overview?.positions" :key="symbol"><td>{{ symbol }}</td><td>{{ position.quantity }}</td></tr></tbody></table><p v-if="!Object.keys(overview?.positions ?? {}).length" class="muted">当前空仓</p><div class="trade-history"><div class="trade-heading"><h3>操作记录</h3><span>模拟成交 · 按日期倒序</span></div><p v-if="fillsError" class="error">{{ fillsError }}</p><p v-if="loadingFills && !fills.length" class="muted">正在加载操作记录…</p><p v-else-if="!fills.length && !fillsError" class="muted">暂无成交记录</p><div v-if="fills.length" class="trade-table"><table><thead><tr><th>日期</th><th>时间</th><th>方向</th><th>标的</th><th>数量</th><th>成交价</th><th>成交金额</th><th>佣金</th></tr></thead><tbody><tr v-for="fill in fills" :key="fill.date + fill.fill_id"><td>{{ fill.date }}</td><td>{{ formatFillTime(fill.executed_at) }}</td><td><span class="trade-side" :class="fill.side">{{ fill.side === 'buy' ? '买入' : '卖出' }}</span></td><td>{{ fill.symbol }}</td><td>{{ fill.quantity.toLocaleString() }}</td><td>¥ {{ fill.price }}</td><td>¥ {{ formatMoney(fill.amount) }}</td><td>¥ {{ formatMoney(fill.commission) }}</td></tr></tbody></table></div><button v-if="hasMoreFills || (fillsError && !fills.length)" class="load-fills" :disabled="loadingFills" @click="loadFills()">{{ loadingFills ? '加载中…' : fillsError ? '重试' : '加载更多' }}</button><div class="daily-results-action"><button @click="openDailyResults">查看每日交易结果表</button></div></div></template></section>
    <dialog ref="dailyDialog" class="daily-dialog" aria-labelledby="daily-title"><div class="section-title"><h2 id="daily-title">每日交易结果 · {{ dailyAccount }}</h2><button @click="dailyDialog?.close()">关闭</button></div><p class="muted">按日期倒序显示账户的交易结果与估值记录。</p><p v-if="dailyLoading" class="muted">正在加载…</p><p v-else-if="dailyError" class="error">{{ dailyError }} <button @click="openDailyResults">重试</button></p><p v-else-if="!dailyResults.length" class="muted">暂无每日结果记录</p><div v-else class="daily-table"><table><thead><tr><th>日期</th><th>交易结果</th><th>估值结果</th><th>估值状态</th><th>估值错误</th><th>更新时间</th></tr></thead><tbody><tr v-for="row in dailyResults" :key="row.day"><td>{{ row.day }}</td><td><details v-if="row.execution_payload"><summary>查看交易结果</summary><pre>{{ prettyPayload(row.execution_payload) }}</pre></details><span v-else>—</span></td><td><details v-if="row.valuation_payload"><summary>查看估值结果</summary><pre>{{ prettyPayload(row.valuation_payload) }}</pre></details><span v-else>—</span></td><td>{{ row.valuation_status }}</td><td>{{ row.valuation_error || '—' }}</td><td>{{ row.updated_at ? formatTime(row.updated_at) : '—' }}</td></tr></tbody></table></div></dialog>
    <section class="candles-section">
      <div class="candle-heading"><div><h2>策略标的</h2><p class="muted">最近 90 个自然日 · 前复权收盘价 · 相对首个收盘价涨跌幅</p></div><div class="candle-legend" aria-label="选择显示的标的"><button v-for="(symbol, index) in candleData?.symbols ?? []" :key="symbol" :class="{ mutedSymbol: hiddenSymbols.includes(symbol) }" :aria-pressed="!hiddenSymbols.includes(symbol)" @click="toggleSymbol(symbol)"><i :style="{ background: candleColors[index % candleColors.length] }"></i>{{ symbol }}</button></div></div>
      <p v-if="candleError" class="error">{{ candleError }}</p>
      <p v-for="symbol in candleData?.symbols ?? []" :key="symbol" v-show="candleData?.series[symbol]?.error" class="muted">{{ symbol }} 更新失败，{{ candleData?.series[symbol]?.updated_at ? `显示上次成功数据（${formatTime(candleData.series[symbol]?.updated_at ?? undefined)}）` : '暂无数据' }}。</p>
      <div v-if="candleChart" class="candle-plot"><svg viewBox="0 0 920 320" role="img" aria-label="策略标的收盘价相对涨跌幅走势"><g v-for="(tick, index) in candleChart.ticks" :key="index"><line x1="60" x2="900" :y1="20 + index * 130" :y2="20 + index * 130" class="candle-grid" /><text x="52" :y="24 + index * 130" text-anchor="end" class="candle-axis">{{ tick.toFixed(2) }}%</text></g><g v-for="line in candleChart.lines" :key="line.symbol"><polyline :points="line.points.map(point => `${point.x},${point.y}`).join(' ')" fill="none" :stroke="line.color" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" /><circle v-for="point in line.points" :key="point.date" :cx="point.x" :cy="point.y" r="5" fill="transparent"><title>{{ line.symbol }} · {{ point.date }} 收盘价 {{ point.close }} · 涨跌幅 {{ point.change.toFixed(2) }}%</title></circle></g><text x="60" y="307" class="candle-axis">{{ candleChart.dates[0] }}</text><text x="900" y="307" text-anchor="end" class="candle-axis">{{ candleChart.dates[candleChart.dates.length - 1] }}</text></svg></div>
      <p v-else class="muted">{{ candleData ? (visibleCandles.length ? 'K线数据准备中或暂无数据。' : '请选择要显示的标的。') : '正在加载K线数据…' }}</p>
      <p class="muted">各标的以窗口内首个有效收盘价为基准；点击名称切换显示，鼠标悬停曲线查看实际收盘价。</p>
    </section>
    <NasdaqPremiumPanel />
    <section><div class="section-title"><h2>策略日志</h2><button :disabled="!strategyId" @click="refreshDates">刷新日期</button></div><p class="muted">按日期倒序排列，点击加载。日志按策略归档，可能包含多个账户。</p><div class="logs"><div class="date-navigation" v-if="logDates.length"><button aria-label="向左翻看日期" @click="scrollDates(-1)">‹</button><nav ref="dateList" aria-label="日志日期"><button v-for="day in logDates" :key="day" :class="{ active: day === selectedDay }" :aria-pressed="day === selectedDay" @click="loadLog(day)">{{ day }}</button></nav><button aria-label="向右翻看日期" @click="scrollDates(1)">›</button></div><p v-else class="muted">暂无日志</p><div class="log-body"><div v-if="selectedDay" class="section-title"><button class="refresh-log" :disabled="loadingLog" @click="loadLog(selectedDay)">刷新日志</button></div><pre>{{ logText || (loadingLog ? '加载中…' : selectedDay ? '当天日志为空' : '暂无日志可查看') }}</pre><button v-if="hasMore" :disabled="loadingLog" @click="loadLog(selectedDay, true)">{{ loadingLog ? '加载中…' : '加载更多' }}</button></div></div></section>
    <p v-if="error" class="error" role="alert">{{ error }}</p><footer>只读监控 · 不提供交易操作</footer>
  </main>
</template>
