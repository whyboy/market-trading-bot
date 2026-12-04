<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type Phase = 'review' | 'selection'
type Run = { id: number; kind: Phase; trade_date: string; status: string; reason: string; started_at: string; finished_at: string | null; source_review_id: number | null; attempts: number; result: Record<string, unknown> | null; payload?: Record<string, unknown> | null }
type Status = { enabled: boolean; timezone: string; review_time: string; selection_time: string; selection_deadline: string; mcp_configured: boolean; rules_version: string; next_runs: Partial<Record<Phase, string | null>>; scheduler_running: boolean; server_time: string }
const status = ref<Status | null>(null), runs = ref<Run[]>([]), selected = ref<Run | null>(null)
const day = ref(''), phase = ref(''), busy = ref(false), error = ref(''), detailError = ref(''), detailLoading = ref(false)
const labels: Record<string, string> = { running: '执行中', success: '已完成', awaiting_rules: '等待规则', blocked: '等待前序复盘', missing_configuration: '待配置数据源', skipped: '休市跳过', failed: '执行失败', interrupted: '执行中断', missed: '错过执行窗口', data_not_ready: '等待竞价终态' }
const visible = computed(() => runs.value.filter(item => !phase.value || item.kind === phase.value))
const phases: { kind: Phase; title: string; description: string }[] = [
  { kind: 'review', title: '晚间复盘', description: '采集当日行情，生成下一交易日的研究依据。' },
  { kind: 'selection', title: '竞价分析与选股', description: '关联上一交易日复盘，结合当日集合竞价。' },
]
const latest = (kind: Phase) => runs.value.find(item => item.kind === kind)
const clock = (value?: string) => value?.slice(0, 5) ?? '—'
const timestamp = (value?: string | null) => value ? new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false }) : '—'
const pretty = (value: unknown) => JSON.stringify(value, null, 2)
let timer: ReturnType<typeof setInterval> | undefined, controller: AbortController | undefined, detailController: AbortController | undefined
let stopped = false, detailRequest = 0
async function request<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal, cache: 'no-store' })
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('数据接口暂不可用，请稍后重试。')
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result.detail === 'string' ? result.detail : '请求失败，请稍后重试。')
  return result
}
// 同时刷新计划和记录，避免重复请求覆盖页面状态。
async function refresh() {
  if (busy.value || stopped) return
  busy.value = true; error.value = ''
  controller = new AbortController()
  const current = controller, timeout = setTimeout(() => current.abort(), 15000)
  try {
    const query = day.value ? `?day=${encodeURIComponent(day.value)}` : ''
    const [nextStatus, nextRuns] = await Promise.all([
      request<Status>('/api/opening-auction/status', current.signal), request<Run[]>(`/api/opening-auction/runs${query}`, current.signal),
    ])
    if (stopped) return
    status.value = nextStatus; runs.value = nextRuns
    if (selected.value && !nextRuns.some(item => item.id === selected.value?.id)) { detailRequest++; detailController?.abort(); selected.value = null; detailLoading.value = false }
    else if (selected.value) void openRun(selected.value)
  } catch (cause) {
    if (!stopped) error.value = cause instanceof Error && cause.name !== 'AbortError' ? cause.message : '请求超时，请重试。'
  } finally { clearTimeout(timeout); busy.value = false }
}
// 取消旧详情请求，确保快速切换记录时只显示最新选择。
async function openRun(run: Run) {
  const id = ++detailRequest
  detailController?.abort(); detailController = new AbortController()
  const current = detailController, timeout = setTimeout(() => current.abort(), 15000)
  detailError.value = ''; detailLoading.value = true; selected.value = run
  try {
    const detail = await request<Run>(`/api/opening-auction/runs/${run.kind}/${run.trade_date}`, current.signal)
    if (id === detailRequest && !stopped) selected.value = detail
  } catch { if (id === detailRequest && !stopped) detailError.value = '记录详情加载失败，请重新选择该记录。' }
  finally { clearTimeout(timeout); if (id === detailRequest) detailLoading.value = false }
}
function changeDay() { detailRequest++; detailController?.abort(); selected.value = null; detailLoading.value = false; controller?.abort(); void refreshAfterFilter() }
async function refreshAfterFilter() { if (busy.value) { await new Promise(resolve => setTimeout(resolve, 25)); if (!stopped) return refreshAfterFilter() } else await refresh() }
onMounted(() => { void refresh(); timer = setInterval(() => void refresh(), 15000) })
onUnmounted(() => { stopped = true; clearInterval(timer); controller?.abort(); detailController?.abort() })
</script>

<template>
  <main class="review-page">
    <header class="review-header"><div><p class="review-eyebrow">DAILY MARKET RESEARCH</p><h1>开盘集合竞价研究</h1><p class="review-muted">从晚间复盘，到下一交易日的集合竞价。</p></div><nav><a href="/">行情监控</a><a href="/login">交易台</a></nav></header>
    <div class="review-notice"><span class="review-dot"></span><div><strong>研究框架已建立，复盘与选股规则待定义</strong><p>规则接入前只记录数据和执行状态，不生成选股结论。所有时间均为北京时间。</p></div></div>
    <p v-if="error" class="review-error" role="alert">{{ error }}</p>
    <section class="review-schedules" aria-label="每日任务">
      <article v-for="(item, index) in phases" :key="item.kind" class="review-card">
        <div class="review-card-top"><span class="review-step">0{{ index + 1 }}</span><span class="review-badge" :class="latest(item.kind)?.status">{{ latest(item.kind) ? labels[latest(item.kind)!.status] ?? latest(item.kind)!.status : '尚无执行记录' }}</span></div>
        <p class="review-time">{{ clock(item.kind === 'review' ? status?.review_time ?? '23:00' : status?.selection_time ?? '09:25') }}<span> / 交易日</span></p><h2>{{ item.title }}</h2><p class="review-muted">{{ item.description }}</p>
        <dl><div><dt>下一次计划</dt><dd>{{ status?.enabled ? timestamp(status?.next_runs[item.kind]) : '任务未启用' }}</dd></div><div><dt>最近记录</dt><dd>{{ latest(item.kind)?.trade_date ?? '—' }}</dd></div></dl>
      </article>
    </section>
    <section class="review-system" aria-label="运行状态"><span>调度服务 <strong>{{ status ? (status.scheduler_running ? '运行中' : '未运行') : '检查中' }}</strong></span><span>同花顺数据源 <strong>{{ status ? (status.mcp_configured ? '已配置' : '待配置') : '检查中' }}</strong></span><span>规则 <strong>待定义</strong></span><span>竞价截止 <strong>{{ clock(status?.selection_deadline ?? '09:30') }}</strong></span></section>
    <section class="review-records"><div class="review-section-title"><div><h2>执行记录</h2><p class="review-muted">周末和节假日按交易日历跳过，晨间关联上一交易日的复盘。</p></div><button :disabled="busy" @click="refresh">{{ busy ? '刷新中…' : '刷新' }}</button></div>
      <div class="review-filters"><label>交易日期<input v-model="day" type="date" @change="changeDay" /></label><label>任务阶段<select v-model="phase"><option value="">全部阶段</option><option value="review">晚间复盘</option><option value="selection">竞价分析与选股</option></select></label><span class="review-muted">最近 {{ runs.length }} 条 · 每15秒刷新</span></div>
      <div v-if="!visible.length" class="review-empty" role="status"><strong>{{ busy ? '正在读取记录…' : error ? '暂时无法读取记录' : '暂无执行记录' }}</strong><p>{{ day || phase ? '当前筛选条件下没有记录。' : '任务执行后，复盘与竞价分析的进度将在这里显示。' }}</p></div>
      <div v-else class="review-table-wrap"><table><thead><tr><th>交易日</th><th>阶段</th><th>状态</th><th>说明</th><th>开始时间</th><th></th></tr></thead><tbody><tr v-for="run in visible" :key="run.id" :class="{ chosen: selected?.id === run.id }"><td>{{ run.trade_date }}</td><td>{{ run.kind === 'review' ? '晚间复盘' : '竞价分析' }}</td><td><span class="review-badge" :class="run.status">{{ labels[run.status] ?? run.status }}</span></td><td class="review-reason">{{ run.reason || '—' }}</td><td>{{ timestamp(run.started_at) }}</td><td><button @click="openRun(run)">查看</button></td></tr></tbody></table></div>
    </section>
    <section v-if="selected" class="review-detail" aria-label="执行详情"><div class="review-section-title"><h2>{{ selected.trade_date }} · {{ selected.kind === 'review' ? '晚间复盘' : '竞价分析' }}</h2><button @click="detailRequest++; detailController?.abort(); selected = null">收起</button></div><p v-if="detailLoading" role="status">正在读取详情…</p><p v-if="detailError" class="review-error" role="alert">{{ detailError }}</p><p class="review-muted">{{ selected.reason || '任务已完成。' }}</p><dl class="review-detail-meta"><div><dt>记录编号</dt><dd>#{{ selected.id }}</dd></div><div><dt>前序复盘</dt><dd>{{ selected.source_review_id ? `#${selected.source_review_id}` : '—' }}</dd></div><div><dt>结束时间</dt><dd>{{ timestamp(selected.finished_at) }}</dd></div><div><dt>尝试次数</dt><dd>{{ selected.attempts }}</dd></div></dl><pre v-if="selected.result">{{ pretty(selected.result) }}</pre><p v-else class="review-muted">暂无规则分析结果。</p><details v-if="selected.payload"><summary>查看已采集数据</summary><pre>{{ pretty(selected.payload) }}</pre></details></section>
    <footer>23:00 复盘 → 下一交易日 09:25 竞价分析 · 当前阶段仅供研究</footer>
  </main>
</template>

<style>
body:has(.review-page) { margin: 0; background: #f3f6f4; }
.review-page { box-sizing: border-box; max-width: 1200px; margin: auto; padding: 48px 28px; color: #233b34; font: 14px/1.6 Inter,"PingFang SC","Microsoft YaHei",sans-serif; }
.review-page *, .review-page *::before, .review-page *::after { box-sizing: border-box; }
.review-page h1,.review-page h2,.review-page p { margin: 0; }.review-page h1 { font-size: 34px; letter-spacing: -1px; }.review-page h2 { font-size: 20px; }.review-header,.review-card-top,.review-section-title { display:flex; justify-content:space-between; align-items:center; gap:20px; }.review-header { margin-bottom:32px; }.review-header nav { display:flex; gap:18px; }.review-header a { color:#467762; text-decoration:none; }.review-eyebrow { font-size:10px; letter-spacing:2px; color:#6f8e7f; font-weight:700; }.review-muted { color:#7a8a82; font-size:13px; }.review-header .review-muted { margin-top:8px; }.review-notice { display:flex; gap:14px; padding:20px 24px; border:1px solid #dce7df; background:#eaf2ed; border-radius:14px; margin-bottom:24px; }.review-notice p { color:#668172; font-size:12px; margin-top:4px; }.review-dot { width:8px; height:8px; background:#4d9471; border-radius:50%; margin-top:8px; flex-shrink:0; }.review-schedules { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:22px; }.review-card,.review-records,.review-detail { background:white; border:1px solid #e0e8e3; border-radius:16px; padding:28px; }.review-step { color:#a5b9ae; font-size:12px; font-weight:700; }.review-badge { display:inline-block; border-radius:20px; padding:4px 10px; font-size:11px; color:#76867d; background:#f0f3f1; white-space:nowrap; }.review-badge.success { color:#277454; background:#e8f5ec; }.review-badge.running { color:#387ba4; background:#eaf3fa; }.review-badge.awaiting_rules,.review-badge.blocked,.review-badge.missing_configuration,.review-badge.data_not_ready { color:#97712f; background:#faf3e5; }.review-badge.failed,.review-badge.interrupted,.review-badge.missed { color:#b65b52; background:#fbefec; }.review-page .review-time { font-size:44px; font-weight:600; letter-spacing:-2px; margin:20px 0 4px; }.review-time span { font-size:12px; color:#96a49b; font-weight:400; letter-spacing:0; }.review-card .review-muted { margin-top:8px; }.review-card dl { border-top:1px solid #edf1ee; margin:24px 0 0; padding-top:16px; }.review-card dl div { display:flex; justify-content:space-between; gap:12px; margin-top:6px; font-size:12px; }.review-page dt { color:#8a9990; }.review-page dd { margin:0; }.review-system { display:flex; gap:24px; flex-wrap:wrap; padding:20px 4px; color:#8a9990; font-size:12px; }.review-system strong { font-weight:500; color:#547260; margin-left:8px; }.review-section-title p { margin-top:6px; }.review-page button { font:inherit; cursor:pointer; border:1px solid #dce6df; background:white; border-radius:8px; padding:7px 14px; color:#52725e; font-size:12px; }.review-page button:hover { background:#f2f7f3; }.review-page button:disabled { opacity:.5; cursor:wait; }.review-page :focus-visible { outline:3px solid #a5cdb6; outline-offset:3px; }.review-filters { display:flex; gap:16px; align-items:end; flex-wrap:wrap; margin:22px 0; }.review-filters label { display:grid; gap:6px; color:#809187; font-size:12px; }.review-page input,.review-page select { border:1px solid #dce6df; border-radius:8px; padding:9px 12px; color:#456451; background:#fafcfb; font:inherit; min-width:150px; }.review-filters>span { margin-left:auto; padding-bottom:10px; }.review-empty { padding:65px 16px; text-align:center; color:#92a398; }.review-empty strong { font-size:15px; font-weight:500; color:#718779; }.review-empty p { font-size:12px; margin-top:8px; }.review-table-wrap { overflow:auto; }.review-page table { border-collapse:collapse; width:100%; min-width:820px; text-align:left; font-size:12px; }.review-page th { color:#8c9b92; font-weight:400; }.review-page th,.review-page td { padding:14px 10px; border-bottom:1px solid #edf2ee; }.review-page td { white-space:nowrap; }.review-page .review-reason { white-space:normal; min-width:190px; }.review-page tr.chosen { background:#f3f8f4; }.review-detail { margin-top:22px; }.review-detail-meta { display:flex; flex-wrap:wrap; gap:24px; font-size:12px; }.review-detail pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:420px; overflow:auto; background:#f6f8f6; border-radius:10px; padding:18px; font-size:12px; }.review-detail summary { cursor:pointer; color:#537e65; font-size:12px; }.review-error { color:#b5584b; background:#fff1ee; padding:12px 16px; border-radius:10px; margin:12px 0!important; }.review-page footer { text-align:center; margin-top:30px; color:#99a79e; font-size:11px; }
@media(max-width:700px) { .review-page { padding:26px 16px; }.review-header { align-items:flex-start; }.review-header nav { flex-direction:column; gap:8px; font-size:12px; }.review-page h1 { font-size:28px; }.review-schedules { grid-template-columns:1fr; }.review-card,.review-records,.review-detail { padding:22px; }.review-system { gap:12px 20px; }.review-filters>span { margin-left:0; }.review-notice { padding:16px; }.review-section-title { align-items:flex-start; }.review-detail-meta { gap:16px; } }
</style>
