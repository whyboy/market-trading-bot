<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type Index = { symbol: string; name: string; close: number | null; change_pct: number | null; turnover: number | null }
type Facts = {
  trade_date: string; indices: Index[]
  breadth: { advancing: number | null; declining: number | null; unchanged: number | null; turnover: number | null }
  sentiment: { limit_up_count: number | null; limit_down_count: number | null; limit_break_count: number | null; break_rate_pct: number | null; highest_board: number | null }
  themes: { name: string; limit_up_count: number; share_pct: number }[]
  ladder: { boards: number; count: number }[]; warnings: string[]; unavailable: string[]
}
type DailyRecord = { status: string; reason: string; trade_date: string; finished_at: string | null; payload?: { market_summary?: Facts } | null; result: { summary?: string; sections?: { title: string; text: string }[] } | null; raw_markdown?: string | null; analysis_markdown?: string | null }
type Pair = { evening_summary_day: string; opening_auction: DailyRecord | null; evening_summary: DailyRecord | null }
const beijingDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const today = ref(beijingDay()), day = ref(today.value), mode = ref<'evening' | 'auction'>('evening')
const record = ref<DailyRecord | null>(null), pair = ref<Pair | null>(null), loading = ref(false), error = ref('')
const dateList = ref<HTMLElement | null>(null)
const dates = computed(() => Array.from({ length: 60 }, (_, index) => {
  const value = new Date(`${today.value}T12:00:00+08:00`)
  value.setUTCDate(value.getUTCDate() - index)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value)
}))
const facts = computed(() => record.value?.payload?.market_summary)
const labels: Record<string, string> = { running: '执行中', success: '报告已生成', awaiting_rules: '统计已保存 · 等待规则', awaiting_analysis: '统计已保存 · 等待 Codex', analysis_failed: '统计已保存 · 报告生成失败', blocked: '等待前序规则', missing_configuration: '待配置数据源', skipped: '休市跳过', failed: '采集或处理失败', interrupted: '执行中断', missed: '错过执行窗口', data_not_ready: '等待竞价终态' }
const number = (value: number | null | undefined, digits = 0) => value == null ? '—' : value.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })
const percent = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${number(value, 2)}%`
const amount = (value: number | null | undefined) => value == null ? '—' : value >= 1e8 ? `${number(value / 1e8, 2)} 亿` : value >= 1e4 ? `${number(value / 1e4, 2)} 万` : `${number(value, 0)} 元`
const metrics = computed(() => [
  { label: '涨停', value: number(facts.value?.sentiment.limit_up_count), unit: '家' },
  { label: '跌停', value: number(facts.value?.sentiment.limit_down_count), unit: '家' },
  { label: '炸板', value: number(facts.value?.sentiment.limit_break_count), unit: '家' },
  { label: '炸板率', value: facts.value?.sentiment.break_rate_pct == null ? '—' : `${number(facts.value.sentiment.break_rate_pct, 2)}%`, unit: '' },
  { label: '最高连板', value: number(facts.value?.sentiment.highest_board), unit: '板' },
])
let timer: ReturnType<typeof setInterval> | undefined, controller: AbortController | undefined, requestId = 0
async function refresh() {
  const id = ++requestId
  controller?.abort()
  const current = new AbortController()
  controller = current
  const timeout = setTimeout(() => current.abort(), 15000)
  loading.value = true; error.value = ''
  try {
    const endpoint = mode.value === 'evening' ? 'evening-summary' : 'day'
    const response = await fetch(`/api/opening-auction/${endpoint}?day=${day.value}`, { signal: current.signal, cache: 'no-store' })
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('数据接口暂不可用，请稍后重试。')
    const data = await response.json()
    if (!response.ok) throw new Error(data.detail || '读取失败，请稍后重试。')
    if (id === requestId) {
      if (mode.value === 'evening') record.value = data.record
      else pair.value = data
    }
  } catch (cause) {
    if (id === requestId) { record.value = null; pair.value = null; error.value = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : '请求超时，请重试。' }
  } finally { clearTimeout(timeout); if (id === requestId) loading.value = false }
}
function selectDay(value: string) { if (!value || value > today.value) return; day.value = value; record.value = null; pair.value = null; void refresh() }
function selectMode(value: 'evening' | 'auction') { mode.value = value; record.value = null; pair.value = null; void refresh() }
function scrollDates(direction: number) { dateList.value?.scrollBy({ left: direction * dateList.value.clientWidth, behavior: 'smooth' }) }
onMounted(() => {
  void refresh()
  timer = setInterval(() => { const next = beijingDay(); if (day.value === today.value) day.value = next; today.value = next; void refresh() }, 30000)
})
onUnmounted(() => { requestId++; clearInterval(timer); controller?.abort() })
</script>

<template>
  <main class="review-page">
    <header class="review-header"><div><span class="eyebrow">MARKET JOURNAL / 23:00</span><h1>晚间复盘</h1><p class="muted">先记录事实，再提出明早需要验证的假设。</p></div><nav><a href="/">行情监控 ↗</a><a href="/login">交易台 ↗</a></nav></header>
    <section class="panel date-bar" aria-label="按日期查看">
      <div class="section-title">
        <nav class="review-tabs" aria-label="查看内容"><button :aria-pressed="mode === 'evening'" :class="{ active: mode === 'evening' }" @click="selectMode('evening')">当天复盘</button><button :aria-pressed="mode === 'auction'" :class="{ active: mode === 'auction' }" @click="selectMode('auction')">次日竞价配对</button></nav>
        <div class="date-controls"><label class="date-picker">选择日期 <input type="date" :value="day" :max="today" @change="selectDay(($event.target as HTMLInputElement).value)" /></label><button class="refresh-btn" :disabled="loading" @click="refresh">{{ loading ? '读取中…' : '刷新' }}</button></div>
      </div>
      <div class="date-navigation"><button aria-label="向左翻看日期" @click="scrollDates(-1)">‹</button><nav ref="dateList" aria-label="日期"><button v-for="value in dates" :key="value" :class="{ active: day === value }" :aria-pressed="day === value" @click="selectDay(value)">{{ value === today ? '今天 · ' : '' }}{{ value }}</button></nav><button aria-label="向右翻看日期" @click="scrollDates(1)">›</button></div>
    </section>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="mode === 'evening'">
      <div class="review-heading"><div><h2>{{ day }} <span v-if="day === today">今天</span></h2><p class="muted">按实际行情日期查看 · 北京时间 23:00 生成</p></div><span class="status" :class="record?.status">{{ loading && !record ? '读取中' : error ? '读取失败' : record ? labels[record.status] ?? record.status : '暂无记录' }}</span></div>
      <p v-if="record?.reason" class="notice">{{ record.reason }}</p>
      <template v-if="facts">
        <section class="indices" aria-label="大盘概览"><article v-for="index in facts.indices" :key="index.symbol" class="panel index-card"><div class="index-label"><h3>{{ index.name }}</h3><span>{{ index.symbol }}</span></div><div class="index-value">{{ number(index.close, 2) }} <span :class="{ positive: index.change_pct != null && index.change_pct > 0, negative: index.change_pct != null && index.change_pct < 0 }">{{ percent(index.change_pct) }}</span></div><p class="muted">成交额 {{ amount(index.turnover) }}</p></article></section>
        <section class="panel market-overview"><div class="section-title"><h3>市场情绪指标</h3><span class="muted">统计事实 · 暂不分档评分</span></div><div class="metrics"><div v-for="metric in metrics" :key="metric.label"><span>{{ metric.label }}</span><strong>{{ metric.value }} <small>{{ metric.unit }}</small></strong></div></div><div class="breadth"><span>上涨 <b class="positive">{{ number(facts.breadth.advancing) }}</b></span><span>下跌 <b class="negative">{{ number(facts.breadth.declining) }}</b></span><span>平盘 <b>{{ number(facts.breadth.unchanged) }}</b></span><span>A 股成交额 <b>{{ amount(facts.breadth.turnover) }}</b></span></div></section>
        <div class="structure-grid"><section class="panel"><div class="section-title"><h3>涨停原因分布</h3><span class="muted">按原因原文聚合</span></div><div v-if="facts.themes.length" class="themes"><div v-for="theme in facts.themes.slice(0, 8)" :key="theme.name" class="theme-row"><span>{{ theme.name }}</span><div class="bar-track"><div :style="{ width: `${theme.share_pct}%` }"></div></div><strong>{{ theme.limit_up_count }} 家</strong></div></div><p v-else class="muted empty-small">暂无可用分布</p><p class="footnote">分组不等同于已确认主线；占比以涨停池为分母。</p></section><section class="panel"><div class="section-title"><h3>连板梯队</h3><span class="muted">目标交易日涨停池</span></div><div v-if="facts.ladder.length" class="ladder"><div v-for="level in facts.ladder" :key="level.boards"><span>{{ level.boards === 1 ? '首板' : `${level.boards} 连板` }}</span><strong>{{ level.count }} <small>家</small></strong></div></div><p v-else class="muted empty-small">暂无可用梯队</p></section></div>
        <section class="panel report"><div class="section-title"><h3>晚间观察报告</h3><span class="muted">Codex 根据已保存摘要生成</span></div><template v-if="record?.result?.sections?.length"><article v-for="section in record.result.sections" :key="section.title" class="report-section"><h4>{{ section.title }}</h4><p>{{ section.text }}</p></article></template><p v-else class="muted empty-small">统计资料已保存，报告{{ record?.status === 'running' ? '正在生成' : '尚未生成成功' }}。上方事实统计可独立查看。</p></section>
        <details class="panel source-details"><summary>数据来源、缺失项与摘要</summary><ul><li v-for="warning in facts.warnings" :key="warning">{{ warning }}</li></ul><p class="muted">尚未接入：{{ facts.unavailable.join('、') }}</p><p class="muted">资料目录：{{ record?.trade_date || day }} · 按实际行情日期归档</p><pre>{{ record?.raw_markdown }}</pre></details>
      </template>
      <section v-else-if="!error" class="panel empty"><span class="empty-icon">◷</span><h3>{{ loading ? '正在读取复盘资料' : record?.status === 'skipped' ? '今天休市' : '这一天还没有统计资料' }}</h3><p class="muted">{{ record?.status === 'skipped' ? '休市日不重复生成上一交易日数据。' : '交易日 23:00 采集行情后，这里会展示大盘、情绪指标与晚间报告。' }}</p></section>
    </template>
    <template v-else><div class="review-heading"><div><h2>{{ day }} · 竞价配对</h2><p class="muted">当天竞价与上一交易日复盘配对，周末和节假日按交易日历衔接。</p></div></div><section class="pair-grid"><article v-for="card in [{ title: '当天集合竞价', date: day, item: pair?.opening_auction }, { title: '上一交易日晚间复盘', date: pair?.evening_summary_day, item: pair?.evening_summary }]" :key="card.title" class="panel"><h3>{{ card.title }}</h3><p class="muted">{{ card.date ?? '等待交易日历' }}</p><p class="status">{{ loading ? '读取中' : error ? '读取失败' : card.item ? labels[card.item.status] ?? card.item.status : '暂无记录' }}</p><p class="muted">{{ card.item?.reason }}</p><p v-if="card.item?.result?.summary" class="pair-summary">{{ card.item.result.summary }}</p><p v-else class="muted empty-small">暂无分析结果</p><details v-if="card.item?.raw_markdown"><summary>查看事实摘要</summary><pre>{{ card.item.raw_markdown }}</pre></details></article></section></template>
    <footer>同花顺金融数据 MCP · 每 30 秒更新 · 假设有待真实行情验证</footer>
  </main>
</template>

<style>
body:has(.review-page) { margin:0; background:#f5f6f2; }
.review-page { max-width:1120px; margin:auto; padding:48px 32px; color:#263b33; font:14px/1.65 Inter,"PingFang SC","Microsoft YaHei",sans-serif; }
.review-page * { box-sizing:border-box; }.review-page h1,.review-page h2,.review-page h3,.review-page p { margin:0; }.review-page h1 { font-size:32px; letter-spacing:-1px; margin:5px 0 6px; }.review-page h2 { font-size:22px; }.review-page h3 { font-size:15px; font-weight:600; }.review-page h4 { margin:0 0 10px; font-size:14px; }.muted { color:#7c8780; font-size:12px; }.eyebrow { font-size:10px; letter-spacing:2px; color:#668472; font-weight:600; }.review-header,.review-heading,.section-title,.index-label { display:flex; justify-content:space-between; gap:16px; align-items:center; }.review-header { margin-bottom:24px; }.review-header nav { display:flex; gap:20px; }.review-header a { color:#547361; font-size:12px; text-decoration:none; }.date-bar { padding:18px 22px; }.review-tabs { display:flex; gap:4px; padding:4px; background:#e9ede5; border-radius:10px; }.review-page button { cursor:pointer; font:inherit; font-size:12px; color:#6c7b71; background:transparent; border:1px solid transparent; border-radius:7px; padding:8px 14px; }.review-tabs button.active { color:#244e39; background:white; box-shadow:0 1px 4px #263b3310; }.review-page button:disabled { opacity:.45; cursor:default; }.review-page :focus-visible { outline:2px solid #709b7c; outline-offset:3px; }.date-controls { display:flex; align-items:center; gap:10px; }.date-picker { display:flex; align-items:center; gap:8px; font-size:12px; color:#7c8780; }.date-picker input { border:1px solid #dce5d8; border-radius:8px; background:white; color:#3f5548; font:inherit; padding:6px 10px; }.refresh-btn { border:1px solid #dce5d8!important; background:white!important; color:#456451!important; }.date-navigation { display:flex; gap:8px; margin-top:16px; min-width:0; }.date-navigation nav { display:flex; flex:1; min-width:0; gap:8px; overflow-x:auto; scrollbar-width:none; }.date-navigation nav::-webkit-scrollbar { display:none; }.date-navigation button { border:1px solid #dfe5dc; background:white; color:#52725e; white-space:nowrap; flex-shrink:0; padding:6px 12px; }.date-navigation button:hover { background:#f2f6ef; }.date-navigation button.active { color:white; background:#467762; border-color:#467762; }.review-heading { margin:24px 0 20px; }.review-heading h2 span { font-size:10px; font-weight:400; padding:3px 8px; border:1px solid #dce5d8; border-radius:5px; margin-left:5px; vertical-align:middle; }.status { font-size:11px; padding:5px 10px; border-radius:6px; background:#e9eee7; color:#6b7a6e; display:inline-block; }.status.success { color:#477052; background:#e4eee1; }.status.analysis_failed,.status.awaiting_analysis { background:#f6ecda; color:#947644; }.panel { border:1px solid #e0e5dc; border-radius:12px; padding:24px; background:#fffefa; }.indices { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; margin-bottom:16px; }.index-label span { font-size:10px; color:#9aa298; }.index-value { font-size:28px; font-weight:500; letter-spacing:-.6px; margin:14px 0 8px; }.index-value span { font-size:13px; letter-spacing:0; margin-left:10px; }.positive { color:#c66b57; }.negative { color:#528772; }.market-overview { margin-bottom:16px; }.metrics { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); margin-top:24px; gap:12px; }.metrics>div { border-right:1px solid #edf0e9; padding-left:12px; }.metrics>div:first-child { padding-left:0; }.metrics>div:last-child { border:0; }.metrics span { display:block; color:#849080; font-size:12px; }.metrics strong { display:block; font-size:26px; font-weight:500; margin-top:6px; }.metrics small,.ladder small { font-size:11px; color:#8b9587; font-weight:400; }.breadth { display:flex; flex-wrap:wrap; gap:28px; border-top:1px solid #edf0e9; padding-top:16px; margin-top:22px; color:#899181; font-size:12px; }.breadth b { font-weight:500; margin-left:8px; }.structure-grid { display:grid; grid-template-columns:1.3fr 1fr; gap:16px; margin-bottom:16px; }.themes { margin-top:20px; }.theme-row { display:grid; grid-template-columns:minmax(70px,1fr) 1fr 40px; align-items:center; gap:12px; font-size:12px; margin:13px 0; }.theme-row>span { overflow-wrap:anywhere; }.theme-row strong { text-align:right; font-weight:400; color:#7e8d77; }.bar-track { height:5px; background:#eff2e9; border-radius:4px; overflow:hidden; }.bar-track div { height:100%; background:#8eaa82; border-radius:4px; }.footnote { font-size:10px; color:#a0a796; margin-top:20px!important; }.ladder { margin-top:18px; display:grid; gap:10px; }.ladder>div { display:flex; justify-content:space-between; border-bottom:1px solid #f0f2eb; padding:7px 0; font-size:12px; }.ladder strong { font-size:17px; font-weight:500; }.report { margin-bottom:16px; }.report-section { display:grid; grid-template-columns:130px minmax(0,1fr); gap:18px; padding:24px 0; border-bottom:1px solid #edf0e9; }.report-section:last-child { border-bottom:0; padding-bottom:0; }.report-section h4 { color:#607953; }.report-section p { font-size:13px; line-height:1.95; white-space:pre-wrap; overflow-wrap:anywhere; color:#62705e; }.source-details { font-size:12px; color:#7d8974; }.source-details summary,.review-page details summary { cursor:pointer; }.review-page pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:360px; overflow:auto; padding:16px; background:#f4f6ef; border-radius:8px; font-size:11px; }.source-details .muted { margin:12px 0; }.notice { background:#f5eddb; color:#9a7e46; border-radius:8px; padding:12px 16px; font-size:12px; margin-bottom:16px!important; }.error { padding:12px 16px; background:#faeee8; color:#ad6352; border-radius:8px; margin-top:16px!important; }.empty { text-align:center; padding:80px 24px; }.empty .muted { margin-top:12px; }.empty-icon { font-size:34px; display:block; color:#97a38a; margin-bottom:12px; }.empty-small { padding:24px 0; }.pair-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; }.pair-grid .status { margin:16px 0; }.pair-summary { white-space:pre-wrap; margin-top:18px!important; font-size:13px; max-height:600px; overflow:auto; }.review-page footer { text-align:center; margin-top:30px; color:#a0a895; font-size:10px; }
@media(max-width:700px) { .review-page { padding:26px 16px; }.review-header { align-items:flex-start; }.review-header nav { flex-direction:column; gap:8px; }.indices { grid-template-columns:1fr; }.index-card { padding:18px 20px; }.index-value { margin:8px 0; }.structure-grid,.pair-grid { grid-template-columns:1fr; }.metrics { grid-template-columns:repeat(3,minmax(0,1fr)); row-gap:20px; }.metrics>div { padding-left:0; border:0; }.metrics strong { font-size:24px; }.breadth { gap:12px 20px; }.report-section { grid-template-columns:1fr; gap:0; }.section-title { align-items:flex-start; flex-wrap:wrap; gap:10px; }.review-heading { align-items:flex-start; }.date-controls { width:100%; justify-content:space-between; }.date-picker input { min-width:135px; }.panel { padding:20px; }.date-bar { padding:16px; } }
</style>
