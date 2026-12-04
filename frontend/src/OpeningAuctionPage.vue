<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type DailyRecord = { id: number; status: string; reason: string; result: Record<string, unknown> | null; payload?: Record<string, unknown> | null; analysis_markdown?: string | null }
type Daily = { day: string; evening_summary_day: string; is_trading_day: boolean; opening_auction: DailyRecord | null; evening_summary: DailyRecord | null }
const beijingDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const today = ref(beijingDay()), day = ref(today.value), daily = ref<Daily | null>(null)
const loading = ref(false), error = ref(''), dateList = ref<HTMLElement | null>(null)
const labels: Record<string, string> = { running: '执行中', success: '已完成', awaiting_rules: '等待规则', blocked: '等待前序复盘', missing_configuration: '待配置数据源', skipped: '休市跳过', failed: '执行失败', interrupted: '执行中断', missed: '错过执行窗口', data_not_ready: '等待竞价终态' }
const dates = computed(() => Array.from({ length: 60 }, (_, index) => {
  const value = new Date(`${today.value}T12:00:00+08:00`)
  value.setUTCDate(value.getUTCDate() - index)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value)
}))
const cards = computed(() => [
  { key: 'opening_auction', title: '集合竞价结果', time: '09:25', date: day.value, run: daily.value?.opening_auction },
  { key: 'evening_summary', title: '前一交易日复盘', time: '23:00', date: daily.value?.evening_summary_day, run: daily.value?.evening_summary },
])
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
let timer: ReturnType<typeof setInterval> | undefined, controller: AbortController | undefined, requestId = 0
// 每次切换日期取消旧请求，确保两份结果始终属于同一组交易日。
async function refresh() {
  const id = ++requestId
  controller?.abort()
  const current = new AbortController()
  controller = current
  const timeout = setTimeout(() => current.abort(), 15000)
  loading.value = true; error.value = ''
  try {
    const response = await fetch(`/api/opening-auction/day?day=${day.value}`, { signal: current.signal, cache: 'no-store' })
    if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('数据接口暂不可用，请稍后重试。')
    const result = await response.json()
    if (!response.ok) throw new Error(result.detail || '结果读取失败，请稍后重试。')
    if (id === requestId) daily.value = result
  } catch (cause) {
    if (id === requestId) { daily.value = null; error.value = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : '请求超时，请重试。' }
  } finally { clearTimeout(timeout); if (id === requestId) loading.value = false }
}
function selectDay(value: string) { if (!value || value > today.value) return; day.value = value; daily.value = null; void refresh() }
function scrollDates(direction: number) { dateList.value?.scrollBy({ left: direction * dateList.value.clientWidth, behavior: 'smooth' }) }
onMounted(() => {
  void refresh()
  timer = setInterval(() => {
    const next = beijingDay()
    if (day.value === today.value) day.value = next
    today.value = next
    void refresh()
  }, 15000)
})
onUnmounted(() => { requestId++; clearInterval(timer); controller?.abort() })
</script>

<template>
  <main class="auction-page">
    <header class="auction-header"><div><p class="auction-eyebrow">OPENING AUCTION</p><h1>开盘集合竞价</h1><p class="auction-muted">早晨看竞价，回看前一交易日的晚间复盘。</p></div><nav><a href="/">行情监控</a><a href="/login">交易台</a></nav></header>
    <section class="auction-dates" aria-label="结果日期">
      <div class="auction-section-title"><h2>按日期查看</h2><label class="auction-picker">选择日期 <input type="date" :value="day" :max="today" @change="selectDay(($event.target as HTMLInputElement).value)" /></label></div>
      <div class="auction-date-navigation"><button aria-label="向左翻看日期" @click="scrollDates(-1)">‹</button><nav ref="dateList" aria-label="日期"><button v-for="value in dates" :key="value" :class="{ active: day === value }" :aria-pressed="day === value" @click="selectDay(value)">{{ value === today ? '今天 · ' : '' }}{{ value }}</button></nav><button aria-label="向右翻看日期" @click="scrollDates(1)">›</button></div>
    </section>
    <div class="auction-section-title auction-day-heading"><div><h2>{{ day }}{{ day === today ? ' · 今天' : '' }}</h2><p class="auction-muted">{{ daily && !daily.is_trading_day ? '所选日期为休市日，竞价任务跳过。' : '竞价结果与前一交易日复盘配对展示，周末及节假日按交易日历衔接。' }}</p></div><button :disabled="loading" @click="refresh">{{ loading ? '读取中…' : '刷新' }}</button></div>
    <p v-if="error" class="auction-error" role="alert">{{ error }}</p>
    <section class="auction-schedules" :aria-busy="loading" aria-label="当日结果">
      <article v-for="card in cards" :key="card.key" class="auction-card">
        <div class="auction-card-top"><h2>{{ card.title }}</h2><span class="auction-badge" :class="card.run?.status">{{ loading ? '读取中' : error ? '读取失败' : card.run ? labels[card.run.status] ?? card.run.status : '暂无记录' }}</span></div>
        <p class="auction-time">{{ card.time }}</p><p class="auction-muted">{{ card.date ?? '等待交易日历' }} · 北京时间</p>
        <div v-if="!loading && !error" class="auction-result">
          <p v-if="card.run?.reason" class="auction-muted">{{ card.run.reason }}</p>
          <template v-if="card.run?.result"><p v-if="card.run.result.summary" class="auction-summary">{{ card.run.result.summary }}</p><details><summary>查看完整结果</summary><pre>{{ pretty(card.run.result) }}</pre></details></template>
          <p v-else class="auction-muted">{{ card.run ? '暂无分析结果，具体复盘与选股规则待补充。' : card.key === 'opening_auction' ? '当天暂无竞价结果，任务执行后将在这里显示。' : '前一交易日暂无复盘记录。' }}</p>
          <details v-if="card.run?.analysis_markdown"><summary>查看分析文档</summary><pre>{{ card.run.analysis_markdown }}</pre></details>
          <details v-if="card.run?.payload"><summary>查看已采集数据</summary><pre>{{ pretty(card.run.payload) }}</pre></details>
        </div>
        <p v-else class="auction-muted">{{ loading ? '正在读取结果…' : '请刷新重试。' }}</p>
      </article>
    </section>
    <footer>同花顺金融数据 MCP · 每15秒自动刷新 · 复盘与选股规则待补充</footer>
  </main>
</template>

<style>
body:has(.auction-page) { margin: 0; background: #f3f6f4; }
.auction-page { box-sizing: border-box; max-width: 1200px; margin: auto; padding: 48px 28px; color: #233b34; font: 14px/1.6 Inter,"PingFang SC","Microsoft YaHei",sans-serif; }
.auction-page *, .auction-page *::before, .auction-page *::after { box-sizing: border-box; }
.auction-page h1,.auction-page h2,.auction-page p { margin: 0; }.auction-page h1 { font-size: 34px; letter-spacing: -1px; }.auction-page h2 { font-size: 20px; }.auction-header,.auction-card-top,.auction-section-title { display:flex; justify-content:space-between; align-items:center; gap:20px; }.auction-header { margin-bottom:32px; }.auction-header nav { display:flex; gap:18px; }.auction-header a { color:#467762; text-decoration:none; }.auction-eyebrow { font-size:10px; letter-spacing:2px; color:#6f8e7f; font-weight:700; }.auction-muted { color:#7a8a82; font-size:13px; }.auction-header .auction-muted { margin-top:8px; }.auction-notice { display:flex; gap:14px; padding:20px 24px; border:1px solid #dce7df; background:#eaf2ed; border-radius:14px; margin-bottom:24px; }.auction-notice p { color:#668172; font-size:12px; margin-top:4px; }.auction-dot { width:8px; height:8px; background:#4d9471; border-radius:50%; margin-top:8px; flex-shrink:0; }.auction-schedules { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:22px; }.auction-card,.auction-records,.auction-detail { background:white; border:1px solid #e0e8e3; border-radius:16px; padding:28px; }.auction-step { color:#a5b9ae; font-size:12px; font-weight:700; }.auction-badge { display:inline-block; border-radius:20px; padding:4px 10px; font-size:11px; color:#76867d; background:#f0f3f1; white-space:nowrap; }.auction-badge.success { color:#277454; background:#e8f5ec; }.auction-badge.running { color:#387ba4; background:#eaf3fa; }.auction-badge.awaiting_rules,.auction-badge.blocked,.auction-badge.missing_configuration,.auction-badge.data_not_ready { color:#97712f; background:#faf3e5; }.auction-badge.failed,.auction-badge.interrupted,.auction-badge.missed { color:#b65b52; background:#fbefec; }.auction-page .auction-time { font-size:44px; font-weight:600; letter-spacing:-2px; margin:20px 0 4px; }.auction-time span { font-size:12px; color:#96a49b; font-weight:400; letter-spacing:0; }.auction-card .auction-muted { margin-top:8px; }.auction-card dl { border-top:1px solid #edf1ee; margin:24px 0 0; padding-top:16px; }.auction-card dl div { display:flex; justify-content:space-between; gap:12px; margin-top:6px; font-size:12px; }.auction-page dt { color:#8a9990; }.auction-page dd { margin:0; }.auction-system { display:flex; gap:24px; flex-wrap:wrap; padding:20px 4px; color:#8a9990; font-size:12px; }.auction-system strong { font-weight:500; color:#547260; margin-left:8px; }.auction-section-title p { margin-top:6px; }.auction-page button { font:inherit; cursor:pointer; border:1px solid #dce6df; background:white; border-radius:8px; padding:7px 14px; color:#52725e; font-size:12px; }.auction-page button:hover { background:#f2f7f3; }.auction-page button:disabled { opacity:.5; cursor:wait; }.auction-page :focus-visible { outline:3px solid #a5cdb6; outline-offset:3px; }.auction-filters { display:flex; gap:16px; align-items:end; flex-wrap:wrap; margin:22px 0; }.auction-filters label { display:grid; gap:6px; color:#809187; font-size:12px; }.auction-page input,.auction-page select { border:1px solid #dce6df; border-radius:8px; padding:9px 12px; color:#456451; background:#fafcfb; font:inherit; min-width:150px; }.auction-filters>span { margin-left:auto; padding-bottom:10px; }.auction-empty { padding:65px 16px; text-align:center; color:#92a398; }.auction-empty strong { font-size:15px; font-weight:500; color:#718779; }.auction-empty p { font-size:12px; margin-top:8px; }.auction-table-wrap { overflow:auto; }.auction-page table { border-collapse:collapse; width:100%; min-width:820px; text-align:left; font-size:12px; }.auction-page th { color:#8c9b92; font-weight:400; }.auction-page th,.auction-page td { padding:14px 10px; border-bottom:1px solid #edf2ee; }.auction-page td { white-space:nowrap; }.auction-page .auction-reason { white-space:normal; min-width:190px; }.auction-page tr.chosen { background:#f3f8f4; }.auction-detail { margin-top:22px; }.auction-detail-meta { display:flex; flex-wrap:wrap; gap:24px; font-size:12px; }.auction-detail pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:420px; overflow:auto; background:#f6f8f6; border-radius:10px; padding:18px; font-size:12px; }.auction-detail summary { cursor:pointer; color:#537e65; font-size:12px; }.auction-error { color:#b5584b; background:#fff1ee; padding:12px 16px; border-radius:10px; margin:12px 0!important; }.auction-page footer { text-align:center; margin-top:30px; color:#99a79e; font-size:11px; }
@media(max-width:700px) { .auction-page { padding:26px 16px; }.auction-header { align-items:flex-start; }.auction-header nav { flex-direction:column; gap:8px; font-size:12px; }.auction-page h1 { font-size:28px; }.auction-schedules { grid-template-columns:1fr; }.auction-card,.auction-records,.auction-detail { padding:22px; }.auction-system { gap:12px 20px; }.auction-filters>span { margin-left:0; }.auction-notice { padding:16px; }.auction-section-title { align-items:flex-start; }.auction-detail-meta { gap:16px; } }
</style>

<style>
.auction-dates { padding:20px 24px; background:white; border:1px solid #e0e8e3; border-radius:16px; }
.auction-date-navigation { display:flex; gap:8px; margin-top:18px; min-width:0; }
.auction-date-navigation nav { display:flex; flex:1; min-width:0; gap:8px; overflow-x:auto; scrollbar-width:none; }
.auction-date-navigation nav::-webkit-scrollbar { display:none; }
.auction-date-navigation nav button { white-space:nowrap; flex-shrink:0; }
.auction-date-navigation button.active { color:white; background:#467762; border-color:#467762; }
.auction-picker { display:flex; align-items:center; gap:8px; font-size:12px; color:#7a8a82; }
.auction-picker input { border:1px solid #dce6df; border-radius:8px; padding:8px; font:inherit; background:white; color:#233b34; }
.auction-day-heading { margin:28px 0 18px; }
.auction-day-heading > button { flex-shrink:0; white-space:nowrap; }
.auction-result { margin-top:24px; border-top:1px solid #edf1ee; padding-top:20px; }
.auction-result pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:360px; overflow:auto; background:#f6f8f6; padding:14px; border-radius:8px; font-size:12px; }
.auction-result summary { cursor:pointer; color:#467762; margin-top:14px; }
.auction-summary { white-space:pre-wrap; margin-top:14px!important; }
@media(max-width:700px) { .auction-dates { padding:16px; }.auction-dates .auction-section-title { flex-wrap:wrap; gap:12px; }.auction-picker { width:100%; justify-content:space-between; } }
</style>
