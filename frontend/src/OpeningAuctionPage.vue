<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type Index = { symbol: string; name: string; close: number | null; change_pct: number | null; turnover: number | null }
type ScoreComponent = { weight: number; raw_value: unknown; score: number | null }
type MarketSentiment = {
  score: number | null; tier: string | null; tier_key: string | null; position_multiplier: number | null
  yesterday_limit_up_premium_pct: number | null; index_20d_volatility_pct: number | null; index_5d_drawdown_pct: number | null
  morning_checks: string[]; components: Record<string, ScoreComponent>
}
type SectorScore = {
  thscode: string; name: string; score: number | null; tier?: string; tier_key?: string; limit_up_count: number
  constituent_count: number | null; follower_count: number | null; max_board: number
  leader_code: string; leader_name: string; morning_checks: string[]
}
type WatchlistStock = {
  thscode: string; name: string; tier: 'A' | 'B'; score: number | null
  continue_day_cnt: number; risk_flags: string[]; morning_checks: string[]
}
type WatchlistGroup = {
  sector_code: string | null; sector_name: string; sector_score: number | null
  sector_tier: string; sector_tier_key: string; stocks: WatchlistStock[]
}
type SectorScanPool = {
  sector_code: string | null; sector_name: string; sector_score: number | null
  sector_tier: string; sector_tier_key: string; leader_code: string | null; leader_name: string | null
  scan_symbols: string[]; scan_count: number
}
type CandidateScore = {
  thscode: string; name: string; tier: 'A' | 'B' | 'C'; score: number | null
  continue_day_cnt: number; sector_code?: string | null; sector_name: string; risk_flags: string[]
  components: Record<string, ScoreComponent>; morning_checks: string[]
}
type Scoring = {
  version: string; catalyst_source: string; news_integrated: boolean
  market_sentiment: MarketSentiment; sectors: SectorScore[]; candidates: CandidateScore[]
  watchlist_by_sector?: WatchlistGroup[]; sector_scan_pools?: SectorScanPool[]
  summary_counts: { A: number; B: number; C: number; total: number }
}
type Facts = {
  trade_date: string; indices: Index[]
  breadth: { advancing: number | null; declining: number | null; unchanged: number | null; turnover: number | null }
  sentiment: { limit_up_count: number | null; limit_down_count: number | null; limit_break_count: number | null; break_rate_pct: number | null; highest_board: number | null }
  themes: { name: string; limit_up_count: number; share_pct: number }[]
  ladder: { boards: number; count: number }[]; warnings: string[]; unavailable: string[]
}
type AuctionPick = {
  symbol: string; name?: string; strategy_id?: string; strategy_name?: string; sector_name?: string
  auction_pct?: number | null; auction_amount?: number | null; auction_score?: number | null
  reasons?: string[]
}
type StrategyOutput = {
  strategy_id: string; strategy_name: string; version: string; summary: string
  selected_stocks: AuctionPick[]
  sector_checks?: { sector_name: string; sector_tier?: string; leader_name?: string; leader_auction_pct?: number | null; passed: boolean; reason?: string; hit_count?: number }[]
}
type DailyRecord = {
  status: string; reason: string; trade_date: string; finished_at: string | null
  payload?: { market_summary?: Facts; scoring?: Scoring } | null
  result: { summary?: string; sections?: { title: string; text: string }[]; strategies?: Record<string, StrategyOutput>; selected_stocks?: AuctionPick[] } | null
  raw_markdown?: string | null; analysis_markdown?: string | null
}
type PerformanceRow = { selection_date: string; strategy_id: string; symbol: string; day_offset: number; trade_date: string | null; open_price: number | null; close_price: number | null }
type StrategyCurvePoint = { trade_date: string; daily_return_pct: number; cum_return_pct: number; trade_count: number }
type StrategyCurve = {
  strategy_id: string; strategy_name: string; version: string; settlement_rule: string
  trade_count: number; win_rate_pct: number | null; avg_return_pct: number | null; cum_return_pct: number | null
  points: StrategyCurvePoint[]
}
type Pair = { evening_summary_day: string; opening_auction: DailyRecord | null; evening_summary: DailyRecord | null; stock_performance?: PerformanceRow[] }
type SentimentHistoryPoint = { trade_date: string; score: number; tier: string | null; tier_key: string | null; position_multiplier: number | null; position_pct: number | null }
type SentimentTierBand = { min: number; max: number; tier: string; tier_key: string; position_multiplier: number; position_pct: number }
const DEFAULT_SENTIMENT_TIERS: SentimentTierBand[] = [
  { min: 0, max: 20, tier: '冰点', tier_key: 'freezing', position_multiplier: 0.2, position_pct: 20 },
  { min: 20, max: 45, tier: '修复', tier_key: 'recovery', position_multiplier: 0.6, position_pct: 60 },
  { min: 45, max: 75, tier: '正常', tier_key: 'normal', position_multiplier: 1.0, position_pct: 100 },
  { min: 75, max: 90, tier: '高潮', tier_key: 'climax', position_multiplier: 0.6, position_pct: 60 },
  { min: 90, max: 100, tier: '过热', tier_key: 'overheated', position_multiplier: 0.3, position_pct: 30 },
]
const DEFAULT_STRATEGY_CURVES: StrategyCurve[] = [
  { strategy_id: 'v1', strategy_name: '涨停接力', version: 'v1.0', settlement_rule: 'T日开盘买入 → T+1日收盘卖出（等权复利）', trade_count: 0, win_rate_pct: null, avg_return_pct: null, cum_return_pct: null, points: [] },
  { strategy_id: 'v2', strategy_name: '主线板块扫竞价', version: 'v2.0', settlement_rule: 'T日开盘买入 → T+1日收盘卖出（等权复利）', trade_count: 0, win_rate_pct: null, avg_return_pct: null, cum_return_pct: null, points: [] },
]
const TIER_BAND_FILLS: Record<string, string> = {
  freezing: '#e8eef6',
  recovery: '#edf5ea',
  normal: '#e3f1e7',
  climax: '#f8eedb',
  overheated: '#fbece8',
}
const TIER_DOT_COLORS: Record<string, string> = {
  freezing: '#3d6488',
  recovery: '#3d6b4d',
  normal: '#226644',
  climax: '#9a6b2f',
  overheated: '#b35042',
}
const beijingDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const today = ref(beijingDay()), day = ref(today.value), mode = ref<'evening' | 'auction'>('evening')
const tierFilter = ref<'ALL' | 'A' | 'B' | 'C'>('ALL')
const record = ref<DailyRecord | null>(null), pair = ref<Pair | null>(null), loading = ref(false), error = ref('')
const sentimentPoints = ref<SentimentHistoryPoint[]>([]), sentimentLatest = ref<SentimentHistoryPoint | null>(null)
const sentimentTiers = ref<SentimentTierBand[]>(DEFAULT_SENTIMENT_TIERS), hoveredSentimentIndex = ref<number | null>(null)
const strategyCurves = ref<StrategyCurve[]>(DEFAULT_STRATEGY_CURVES)
const dateList = ref<HTMLElement | null>(null)
const dates = computed(() => Array.from({ length: 60 }, (_, index) => {
  const value = new Date(`${today.value}T12:00:00+08:00`)
  value.setUTCDate(value.getUTCDate() - index)
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value)
}))
const facts = computed(() => record.value?.payload?.market_summary)
const scoring = computed(() => record.value?.payload?.scoring)
const filteredCandidates = computed(() => {
  const list = scoring.value?.candidates ?? []
  return tierFilter.value === 'ALL' ? list : list.filter((item) => item.tier === tierFilter.value)
})
const CHART = { width: 860, height: 224, left: 42, right: 108, top: 14, bottom: 28 }
const chartPlotW = CHART.width - CHART.left - CHART.right
const chartPlotH = CHART.height - CHART.top - CHART.bottom
const scoreToY = (score: number) => CHART.top + ((100 - Math.max(0, Math.min(100, score))) / 100) * chartPlotH
const chartBands = computed(() => sentimentTiers.value.map((band) => {
  const yTop = scoreToY(band.max)
  const yBottom = scoreToY(band.min)
  return { ...band, y: yTop, height: Math.max(0, yBottom - yTop), midY: (yTop + yBottom) / 2, fill: TIER_BAND_FILLS[band.tier_key] ?? '#f2f4ef' }
}))
const chartPoints = computed(() => {
  const list = sentimentPoints.value
  const count = list.length
  return list.map((item, idx) => {
    const x = count <= 1 ? CHART.left + chartPlotW / 2 : CHART.left + (idx / (count - 1)) * chartPlotW
    const y = scoreToY(item.score)
    return { ...item, idx, x, y, color: TIER_DOT_COLORS[item.tier_key ?? ''] ?? '#244e39' }
  })
})
const chartPolyline = computed(() => chartPoints.value.map((point) => `${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' '))
const chartXLabels = computed(() => {
  const pts = chartPoints.value
  if (!pts.length) return []
  if (pts.length <= 7) return pts.map((p) => ({ x: p.x, label: p.trade_date.slice(5) }))
  const step = Math.ceil((pts.length - 1) / 6)
  const picked = pts.filter((_, idx) => idx === 0 || idx === pts.length - 1 || idx % step === 0)
  return picked.map((p) => ({ x: p.x, label: p.trade_date.slice(5) }))
})
const activeSentimentPoint = computed(() => {
  if (hoveredSentimentIndex.value != null && chartPoints.value[hoveredSentimentIndex.value]) {
    return chartPoints.value[hoveredSentimentIndex.value]
  }
  return chartPoints.value.length ? chartPoints.value[chartPoints.value.length - 1] : null
})
function buildCurveChart(points: StrategyCurvePoint[]) {
  const width = 460, height = 136, left = 46, right = 14, top = 12, bottom = 24
  const plotW = width - left - right, plotH = height - top - bottom
  const values = [0, ...points.map((p) => p.cum_return_pct)]
  const rawMin = Math.min(...values), rawMax = Math.max(...values)
  const pad = Math.max(1, (rawMax - rawMin) * 0.15)
  const minVal = rawMin - pad, maxVal = rawMax + pad
  const toY = (v: number) => top + ((maxVal - v) / (maxVal - minVal || 1)) * plotH
  const zeroY = toY(0)
  const dots = points.map((p, idx) => ({
    ...p,
    x: points.length <= 1 ? left + plotW / 2 : left + (idx / (points.length - 1)) * plotW,
    y: toY(p.cum_return_pct),
  }))
  const polyline = dots.map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)}`).join(' ')
  const latestVal = points.length ? points[points.length - 1].cum_return_pct : 0
  const stroke = latestVal >= 0 ? '#c66b57' : '#528772'
  const xLabels = dots.length <= 4
    ? dots.map((d) => ({ x: d.x, label: d.trade_date.slice(5) }))
    : [dots[0], dots[Math.floor(dots.length / 2)], dots[dots.length - 1]].map((d) => ({ x: d.x, label: d.trade_date.slice(5) }))
  return { width, height, left, right, top, bottom, plotW, plotH, zeroY, dots, polyline, stroke, minVal, maxVal, xLabels }
}
const strategyPanels = computed(() => {
  const dayStrategies = pair.value?.opening_auction?.result?.strategies ?? {}
  const curves = strategyCurves.value.length ? strategyCurves.value : DEFAULT_STRATEGY_CURVES
  const ids = Array.from(new Set([...curves.map((c) => c.strategy_id), ...Object.keys(dayStrategies)]))
  return ids.map((id) => {
    const curve = curves.find((c) => c.strategy_id === id) ?? {
      strategy_id: id, strategy_name: dayStrategies[id]?.strategy_name ?? id.toUpperCase(), version: dayStrategies[id]?.version ?? '',
      settlement_rule: 'T日开盘买入 → T+1日收盘卖出（等权复利）', trade_count: 0, win_rate_pct: null, avg_return_pct: null, cum_return_pct: null, points: [],
    }
    return {
      strategy_id: id,
      strategy_name: dayStrategies[id]?.strategy_name ?? curve.strategy_name,
      version: dayStrategies[id]?.version ?? curve.version,
      curve,
      chart: buildCurveChart(curve.points),
      dayResult: dayStrategies[id] ?? null,
    }
  })
})
function pickReturnT1(strategyId: string, symbol: string) {
  const rows = (pair.value?.stock_performance ?? []).filter((r) => r.strategy_id === strategyId && r.symbol === symbol)
  const t0 = rows.find((r) => r.day_offset === 0)
  const t1 = rows.find((r) => r.day_offset === 1)
  if (!t0?.open_price || !t1?.close_price || t0.open_price <= 0) return null
  return ((t1.close_price - t0.open_price) / t0.open_price) * 100
}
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
let sentimentController: AbortController | undefined, curvesController: AbortController | undefined
async function refreshSentimentHistory() {
  sentimentController?.abort()
  const current = new AbortController()
  sentimentController = current
  const timeout = setTimeout(() => current.abort(), 15000)
  try {
    const response = await fetch('/api/opening-auction/sentiment-history?limit=60', { signal: current.signal, cache: 'no-store' })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return
    const data = await response.json()
    if (Array.isArray(data.points)) sentimentPoints.value = data.points
    sentimentLatest.value = data.latest ?? null
    if (Array.isArray(data.tiers) && data.tiers.length) sentimentTiers.value = data.tiers
  } catch {
    // 全局情绪走势独立加载，失败不阻塞下方单日复盘
  } finally { clearTimeout(timeout) }
}
async function refreshStrategyCurves() {
  curvesController?.abort()
  const current = new AbortController()
  curvesController = current
  const timeout = setTimeout(() => current.abort(), 15000)
  try {
    const response = await fetch('/api/opening-auction/strategy-curves', { signal: current.signal, cache: 'no-store' })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) return
    const data = await response.json()
    if (Array.isArray(data.strategies) && data.strategies.length) strategyCurves.value = data.strategies
  } catch {
    // 模拟收益曲线独立加载，失败不阻塞竞价配对展示
  } finally { clearTimeout(timeout) }
}
const logLines = ref<string[]>([]), logFilter = ref<'ALL' | 'COMMON' | 'v1' | 'v2'>('ALL'), loadingLogs = ref(false)
const filteredLogLines = computed(() => {
  const lines = logLines.value
  if (logFilter.value === 'ALL') return lines
  if (logFilter.value === 'COMMON') return lines.filter((line) => !/\bstrategy=/.test(line))
  const token = `strategy=${logFilter.value}`
  return lines.filter((line) => line.includes(token))
})
let logsController: AbortController | undefined
async function refreshLogs() {
  logsController?.abort()
  const current = new AbortController()
  logsController = current
  const timeout = setTimeout(() => current.abort(), 15000)
  loadingLogs.value = true
  try {
    const response = await fetch(`/api/opening-auction/logs/${day.value}`, { signal: current.signal, cache: 'no-store' })
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) { logLines.value = []; return }
    const data = await response.json()
    logLines.value = Array.isArray(data.lines) ? data.lines : []
  } catch {
    logLines.value = []
  } finally { clearTimeout(timeout); loadingLogs.value = false }
}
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
function selectDay(value: string) { if (!value || value > today.value) return; day.value = value; record.value = null; pair.value = null; void refresh(); void refreshLogs() }
function selectMode(value: 'evening' | 'auction') { mode.value = value; record.value = null; pair.value = null; void refresh() }
function scrollDates(direction: number) { dateList.value?.scrollBy({ left: direction * dateList.value.clientWidth, behavior: 'smooth' }) }
onMounted(() => {
  void refreshSentimentHistory()
  void refreshStrategyCurves()
  void refresh()
  void refreshLogs()
  timer = setInterval(() => {
    const next = beijingDay()
    if (day.value === today.value) day.value = next
    today.value = next
    void refreshSentimentHistory()
    void refreshStrategyCurves()
    void refresh()
    void refreshLogs()
  }, 30000)
})
onUnmounted(() => { requestId++; clearInterval(timer); controller?.abort(); sentimentController?.abort(); curvesController?.abort(); logsController?.abort() })
</script>

<template>
  <main class="review-page">
    <header class="review-header"><div><span class="eyebrow">MARKET JOURNAL / 23:00</span><h1>晚间复盘</h1><p class="muted">先记录事实与量化评分，再提出明早需要验证的假设。</p></div><nav><a href="/">行情监控 ↗</a><a href="/login">交易台 ↗</a></nav></header>
    <section class="panel global-sentiment-panel" aria-label="全局市场情绪与仓位建议">
      <div class="global-sentiment-head">
        <div>
          <span class="eyebrow">GLOBAL SENTIMENT &amp; POSITION GATE</span>
          <h3>全局市场情绪走势与仓位建议</h3>
          <p class="muted">横坐标为交易日时间，纵坐标为情绪分（0–100）；切换下方复盘日期不影响本全局行情视图。</p>
        </div>
        <div v-if="sentimentLatest" class="position-callout" :class="sentimentLatest.tier_key ?? 'normal'">
          <span class="position-callout-label">当前仓位建议 · {{ sentimentLatest.trade_date }}</span>
          <div class="position-callout-main">
            <span class="position-callout-tier">{{ sentimentLatest.tier ?? '—' }}</span>
            <strong class="position-callout-pct">{{ sentimentLatest.position_pct != null ? `${sentimentLatest.position_pct}%` : '—' }}</strong>
          </div>
          <span class="position-callout-sub">最新情绪分 {{ number(sentimentLatest.score, 1) }} / 100 · 乘数 {{ number(sentimentLatest.position_multiplier, 1) }}x</span>
        </div>
        <div v-else class="position-callout empty-callout">
          <span class="position-callout-label">当前仓位建议</span>
          <div class="position-callout-main"><strong>暂无数据</strong></div>
          <span class="position-callout-sub">等待交易日 23:00 晚间评分生成</span>
        </div>
      </div>

      <div class="sentiment-chart-box">
        <div class="sentiment-chart-meta">
          <span class="muted">近 {{ sentimentPoints.length }} 个已评分交易日</span>
          <span v-if="activeSentimentPoint" class="sentiment-hover-readout">
            <strong>{{ activeSentimentPoint.trade_date }}</strong>
            <span>情绪分 <b>{{ number(activeSentimentPoint.score, 1) }}</b></span>
            <span class="tier-badge" :class="activeSentimentPoint.tier_key ?? 'normal'">{{ activeSentimentPoint.tier ?? '—' }} · 建议仓位 {{ activeSentimentPoint.position_pct != null ? `${activeSentimentPoint.position_pct}%` : '—' }}</span>
          </span>
        </div>
        <svg class="sentiment-svg" :viewBox="`0 0 ${CHART.width} ${CHART.height}`" role="img" aria-label="全局市场情绪分数走势图" @mouseleave="hoveredSentimentIndex = null">
          <g v-for="band in chartBands" :key="band.tier_key">
            <rect :x="CHART.left" :y="band.y" :width="chartPlotW" :height="band.height" :fill="band.fill" />
            <line v-if="band.min > 0" :x1="CHART.left" :x2="CHART.left + chartPlotW" :y1="band.y + band.height" :y2="band.y + band.height" stroke="#d5ddd2" stroke-dasharray="4 4" stroke-width="1" />
            <text :x="CHART.left + chartPlotW + 8" :y="band.midY + 4" class="svg-band-label">{{ band.tier }} {{ band.position_pct }}%</text>
          </g>
          <g v-for="tick in [0, 20, 45, 75, 90, 100]" :key="tick">
            <text :x="CHART.left - 8" :y="scoreToY(tick) + 4" text-anchor="end" class="svg-axis-label">{{ tick }}</text>
          </g>
          <line :x1="CHART.left" :x2="CHART.left" :y1="CHART.top" :y2="CHART.top + chartPlotH" stroke="#cbd5c7" stroke-width="1" />
          <line :x1="CHART.left" :x2="CHART.left + chartPlotW" :y1="CHART.top + chartPlotH" :y2="CHART.top + chartPlotH" stroke="#cbd5c7" stroke-width="1" />
          <line v-if="activeSentimentPoint" :x1="activeSentimentPoint.x" :x2="activeSentimentPoint.x" :y1="CHART.top" :y2="CHART.top + chartPlotH" stroke="#467762" stroke-opacity="0.35" stroke-dasharray="3 3" stroke-width="1.2" />
          <polyline v-if="chartPoints.length > 1" :points="chartPolyline" fill="none" stroke="#244e39" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
          <g v-for="point in chartPoints" :key="point.trade_date">
            <circle v-if="point.idx === chartPoints.length - 1" :cx="point.x" :cy="point.y" r="8" :fill="point.color" fill-opacity="0.18" />
            <circle
              :cx="point.x"
              :cy="point.y"
              :r="activeSentimentPoint?.idx === point.idx ? 5.5 : 3.8"
              :fill="point.color"
              stroke="#fffefa"
              stroke-width="1.8"
              class="svg-point"
              @mouseenter="hoveredSentimentIndex = point.idx"
            />
          </g>
          <text v-if="!chartPoints.length" :x="CHART.left + chartPlotW / 2" :y="CHART.top + chartPlotH / 2 + 4" text-anchor="middle" class="svg-empty-label">暂无历史情绪分曲线，完成晚间复盘后将按交易日自动累积绘制</text>
          <g v-for="item in chartXLabels" :key="`${item.label}-${item.x}`">
            <text :x="item.x" :y="CHART.height - 8" text-anchor="middle" class="svg-axis-label">{{ item.label }}</text>
          </g>
        </svg>
      </div>

      <div class="sentiment-tier-strip" aria-label="5档情绪与仓位乘数规则">
        <div v-for="band in sentimentTiers" :key="band.tier_key" class="sentiment-tier-item" :class="[band.tier_key, { active: sentimentLatest?.tier_key === band.tier_key }]">
          <span class="sentiment-tier-range">{{ band.min }}–{{ band.max }} 分</span>
          <strong>{{ band.tier }}</strong>
          <span class="sentiment-tier-pos">仓位 {{ band.position_pct }}% <small>({{ number(band.position_multiplier, 1) }}x)</small></span>
        </div>
      </div>
    </section>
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
        <section class="panel market-overview">
          <div class="section-title">
            <h3>市场情绪与总闸门</h3>
            <div v-if="scoring?.market_sentiment?.tier" class="sentiment-badges">
              <span class="tier-badge" :class="scoring.market_sentiment.tier_key">{{ scoring.market_sentiment.tier }} · {{ number(scoring.market_sentiment.score, 1) }} 分</span>
              <span class="multiplier-badge">仓位乘数 {{ number(scoring.market_sentiment.position_multiplier, 1) }}x</span>
            </div>
            <span v-else class="muted">统计事实</span>
          </div>
          <div class="metrics"><div v-for="metric in metrics" :key="metric.label"><span>{{ metric.label }}</span><strong>{{ metric.value }} <small>{{ metric.unit }}</small></strong></div></div>
          <div class="breadth">
            <span>上涨 <b class="positive">{{ number(facts.breadth.advancing) }}</b></span>
            <span>下跌 <b class="negative">{{ number(facts.breadth.declining) }}</b></span>
            <span>平盘 <b>{{ number(facts.breadth.unchanged) }}</b></span>
            <span>A 股成交额 <b>{{ amount(facts.breadth.turnover) }}</b></span>
            <span v-if="scoring?.market_sentiment">昨日涨停溢价 <b :class="{ positive: (scoring.market_sentiment.yesterday_limit_up_premium_pct ?? 0) > 0, negative: (scoring.market_sentiment.yesterday_limit_up_premium_pct ?? 0) < 0 }">{{ percent(scoring.market_sentiment.yesterday_limit_up_premium_pct) }}</b></span>
            <span v-if="scoring?.market_sentiment">大盘 5 日回撤 <b>{{ scoring.market_sentiment.index_5d_drawdown_pct == null ? '—' : `${number(scoring.market_sentiment.index_5d_drawdown_pct, 2)}%` }}</b></span>
            <span v-if="scoring?.market_sentiment">20 日波动率 <b>{{ scoring.market_sentiment.index_20d_volatility_pct == null ? '—' : `${number(scoring.market_sentiment.index_20d_volatility_pct, 2)}%` }}</b></span>
          </div>
          <ul v-if="scoring?.market_sentiment?.morning_checks?.length" class="check-list"><li v-for="item in scoring.market_sentiment.morning_checks" :key="item">{{ item }}</li></ul>
        </section>
        <section v-if="scoring" class="panel watchlist-panel">
          <div class="section-title">
            <div>
              <h3>明日跟踪观察池（按板块分组）</h3>
              <p class="muted">外层按概念板块结构质量定档，内层仅保留该板块下的 A / B 类标的（自动排除 C 类与偏弱板块）</p>
            </div>
            <span class="muted">{{ scoring.watchlist_by_sector?.length ? `${scoring.watchlist_by_sector.length} 个主线板块` : '暂无入选' }}</span>
          </div>
          <div v-if="scoring.watchlist_by_sector?.length" class="watchlist-groups">
            <article v-for="group in scoring.watchlist_by_sector" :key="group.sector_code || group.sector_name" class="watchlist-group">
              <div class="watchlist-group-head">
                <div class="watchlist-group-title">
                  <span class="sector-tier-pill" :class="group.sector_tier_key">{{ group.sector_tier }}</span>
                  <strong>{{ group.sector_name }}</strong>
                  <span v-if="group.sector_code" class="muted">{{ group.sector_code }}</span>
                </div>
                <span class="score-num">{{ number(group.sector_score, 1) }} 分</span>
              </div>
              <ul class="watchlist-stocks">
                <li v-for="stock in group.stocks" :key="stock.thscode" class="watchlist-stock">
                  <div class="watchlist-stock-main">
                    <span class="tier-pill" :class="`tier-${stock.tier.toLowerCase()}`">{{ stock.tier }}</span>
                    <strong>{{ stock.name }}</strong>
                    <span class="muted">{{ stock.thscode }}</span>
                    <span class="watchlist-meta">{{ stock.continue_day_cnt }} 板 · {{ number(stock.score, 1) }} 分</span>
                  </div>
                  <div class="watchlist-stock-note">
                    <span v-for="flag in stock.risk_flags" :key="flag" class="risk-tag">{{ flag }}</span>
                    <span v-if="stock.morning_checks?.length" class="muted">{{ stock.morning_checks[0] }}</span>
                  </div>
                </li>
              </ul>
            </article>
          </div>
          <p v-else class="muted empty-small">暂无满足条件的 A/B 类跟踪标的，次日以观望为主。</p>
          <div v-if="scoring.sector_scan_pools?.length" class="v2-scan-strip">
            <span class="muted">V2 早盘板块扫竞价预备池（09:25 先校验龙头竞价，再扫描板块成分股前排）：</span>
            <div class="v2-scan-tags">
              <span v-for="pool in scoring.sector_scan_pools" :key="pool.sector_code || pool.sector_name" class="v2-scan-pill">
                <span class="sector-tier-pill" :class="pool.sector_tier_key">{{ pool.sector_tier }}</span>
                <strong>{{ pool.sector_name }}</strong>
                <span class="muted">龙头 {{ pool.leader_name || '—' }} · 待扫 {{ pool.scan_count }} 只成分股</span>
              </span>
            </div>
          </div>
        </section>
        <section v-if="scoring?.sectors?.length" class="panel sectors-panel">
          <div class="section-title"><h3>概念板块结构质量</h3><span class="muted">同花顺标准概念 · 梯队/跟风/龙头/量能量化</span></div>
          <div class="table-wrap">
            <table class="score-table">
              <thead><tr><th>板块档位</th><th>概念板块</th><th>结构分</th><th>涨停 / 成分</th><th>跟风(&gt;5%)</th><th>最高板</th><th>龙头</th></tr></thead>
              <tbody>
                <tr v-for="sector in scoring.sectors" :key="sector.thscode">
                  <td><span v-if="sector.tier" class="sector-tier-pill" :class="sector.tier_key">{{ sector.tier }}</span><span v-else class="muted">—</span></td>
                  <td><strong>{{ sector.name }}</strong> <span class="muted">{{ sector.thscode }}</span></td>
                  <td><strong class="score-num">{{ number(sector.score, 1) }}</strong></td>
                  <td>{{ sector.limit_up_count }} / {{ sector.constituent_count ?? '—' }}</td>
                  <td>{{ sector.follower_count ?? '—' }}</td>
                  <td>{{ sector.max_board }} 板</td>
                  <td>{{ sector.leader_name }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <section v-if="scoring?.candidates?.length" class="panel candidates-panel">
          <div class="section-title">
            <div>
              <h3>单标的量化评分候选池</h3>
              <p class="muted">封板30% · 连板20% · 换手量能20% · 催化绑定20%(板块+异动，暂未接新闻) · 筹码股性10%；仅展示与 T..T+3 跟踪</p>
            </div>
            <div class="tier-filters">
              <button :class="{ active: tierFilter === 'ALL' }" @click="tierFilter = 'ALL'">全部 {{ scoring.summary_counts.total }}</button>
              <button :class="{ active: tierFilter === 'A' }" @click="tierFilter = 'A'">A 优先 {{ scoring.summary_counts.A }}</button>
              <button :class="{ active: tierFilter === 'B' }" @click="tierFilter = 'B'">B 观察 {{ scoring.summary_counts.B }}</button>
              <button :class="{ active: tierFilter === 'C' }" @click="tierFilter = 'C'">C 排除 {{ scoring.summary_counts.C }}</button>
            </div>
          </div>
          <div class="table-wrap">
            <table class="score-table">
              <thead><tr><th>档位</th><th>标的</th><th>板数</th><th>总分</th><th>主线板块</th><th>封板 / 连板 / 量能 / 催化 / 筹码</th><th>风控与早盘验证</th></tr></thead>
              <tbody>
                <tr v-for="item in filteredCandidates" :key="item.thscode" :class="`tier-row-${item.tier.toLowerCase()}`">
                  <td><span class="tier-pill" :class="`tier-${item.tier.toLowerCase()}`">{{ item.tier }}</span></td>
                  <td><strong>{{ item.name }}</strong> <span class="muted">{{ item.thscode }}</span></td>
                  <td>{{ item.continue_day_cnt }} 板</td>
                  <td><strong class="score-num">{{ number(item.score, 1) }}</strong></td>
                  <td>{{ item.sector_name }}</td>
                  <td class="sub-scores">{{ number(item.components.seal_quality?.score, 0) }} / {{ number(item.components.board_position?.score, 0) }} / {{ number(item.components.turnover_and_volume?.score, 0) }} / {{ number(item.components.catalyst_binding?.score, 0) }} / {{ number(item.components.chip_and_behavior?.score, 0) }}</td>
                  <td class="risk-cell">
                    <span v-for="flag in item.risk_flags" :key="flag" class="risk-tag">{{ flag }}</span>
                    <span v-if="!item.risk_flags.length" class="muted">{{ item.morning_checks[0] }}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
        <div class="structure-grid"><section class="panel"><div class="section-title"><h3>涨停原因分布</h3><span class="muted">按原因原文聚合</span></div><div v-if="facts.themes.length" class="themes"><div v-for="theme in facts.themes.slice(0, 8)" :key="theme.name" class="theme-row"><span>{{ theme.name }}</span><div class="bar-track"><div :style="{ width: `${theme.share_pct}%` }"></div></div><strong>{{ theme.limit_up_count }} 家</strong></div></div><p v-else class="muted empty-small">暂无可用分布</p><p class="footnote">分组不等同于已确认主线；占比以涨停池为分母。</p></section><section class="panel"><div class="section-title"><h3>连板梯队</h3><span class="muted">目标交易日涨停池</span></div><div v-if="facts.ladder.length" class="ladder"><div v-for="level in facts.ladder" :key="level.boards"><span>{{ level.boards === 1 ? '首板' : `${level.boards} 连板` }}</span><strong>{{ level.count }} <small>家</small></strong></div></div><p v-else class="muted empty-small">暂无可用梯队</p></section></div>
        <section class="panel report"><div class="section-title"><h3>晚间观察报告</h3><span class="muted">Codex 根据已保存摘要与评分生成</span></div><template v-if="record?.result?.sections?.length"><article v-for="section in record.result.sections" :key="section.title" class="report-section"><h4>{{ section.title }}</h4><p>{{ section.text }}</p></article></template><p v-else class="muted empty-small">统计资料已保存，报告{{ record?.status === 'running' ? '正在生成' : '尚未生成成功' }}。上方事实统计与评分可独立查看。</p></section>
        <details class="panel source-details"><summary>数据来源、缺失项与摘要</summary><ul><li v-for="warning in facts.warnings" :key="warning">{{ warning }}</li></ul><p class="muted">尚未接入：{{ facts.unavailable.join('、') }}</p><p class="muted">资料目录：{{ record?.trade_date || day }} · 按实际行情日期归档</p><pre>{{ record?.raw_markdown }}</pre></details>
      </template>
      <section v-else-if="!error" class="panel empty"><span class="empty-icon">◷</span><h3>{{ loading ? '正在读取复盘资料' : record?.status === 'skipped' ? '今天休市' : '这一天还没有统计资料' }}</h3><p class="muted">{{ record?.status === 'skipped' ? '休市日不重复生成上一交易日数据。' : '交易日 23:00 采集行情后，这里会展示大盘、情绪评分、候选池与晚间报告。' }}</p></section>
    </template>
    <template v-else>
      <div class="review-heading">
        <div>
          <h2>{{ day }} · 次日竞价配对（按策略分面板）</h2>
          <p class="muted">当天 09:25 各策略独立展示模拟收益曲线与当日命中标的；配对上一交易日（{{ pair?.evening_summary_day ?? '—' }}）晚间复盘。</p>
        </div>
        <span class="status" :class="pair?.opening_auction?.status">{{ loading ? '读取中' : error ? '读取失败' : pair?.opening_auction ? labels[pair.opening_auction.status] ?? pair.opening_auction.status : '暂无竞价记录' }}</span>
      </div>
      <p v-if="pair?.opening_auction?.reason" class="notice">{{ pair.opening_auction.reason }}</p>
      <section class="dual-track-grid">
        <article v-for="panel in strategyPanels" :key="panel.strategy_id" class="panel track-card">
          <div class="section-title">
            <div>
              <span class="eyebrow">STRATEGY {{ panel.strategy_id.toUpperCase() }} · {{ panel.version }}</span>
              <h3>策略 {{ panel.strategy_id.toUpperCase() }} · {{ panel.strategy_name }}</h3>
            </div>
            <span class="status" :class="panel.dayResult ? 'success' : ''">{{ panel.dayResult ? `当日命中 ${panel.dayResult.selected_stocks.length} 只` : '当日暂无结果' }}</span>
          </div>

          <div class="curve-card">
            <div class="curve-head">
              <div>
                <span class="muted">模拟累计收益（{{ panel.curve.settlement_rule }}）</span>
                <div class="curve-stats">
                  <strong class="curve-cum" :class="{ positive: (panel.curve.cum_return_pct ?? 0) > 0, negative: (panel.curve.cum_return_pct ?? 0) < 0 }">{{ percent(panel.curve.cum_return_pct) }}</strong>
                  <span class="muted">T+1 胜率 <b>{{ panel.curve.win_rate_pct == null ? '—' : `${number(panel.curve.win_rate_pct, 1)}%` }}</b></span>
                  <span class="muted">单笔均收益 <b>{{ percent(panel.curve.avg_return_pct) }}</b></span>
                  <span class="muted">已结算 <b>{{ panel.curve.trade_count }}</b> 笔</span>
                </div>
              </div>
            </div>
            <svg class="curve-svg" :viewBox="`0 0 ${panel.chart.width} ${panel.chart.height}`" role="img" :aria-label="`策略 ${panel.strategy_id} 模拟收益曲线`">
              <line :x1="panel.chart.left" :x2="panel.chart.left + panel.chart.plotW" :y1="panel.chart.zeroY" :y2="panel.chart.zeroY" stroke="#cbd5c7" stroke-dasharray="4 4" stroke-width="1" />
              <text :x="panel.chart.left - 6" :y="panel.chart.zeroY + 3" text-anchor="end" class="svg-axis-label">0%</text>
              <text :x="panel.chart.left - 6" :y="panel.chart.top + 8" text-anchor="end" class="svg-axis-label">{{ percent(panel.chart.maxVal) }}</text>
              <text :x="panel.chart.left - 6" :y="panel.chart.top + panel.chart.plotH" text-anchor="end" class="svg-axis-label">{{ percent(panel.chart.minVal) }}</text>
              <polyline v-if="panel.chart.dots.length > 1" :points="panel.chart.polyline" fill="none" :stroke="panel.chart.stroke" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
              <g v-for="dot in panel.chart.dots" :key="dot.trade_date">
                <circle :cx="dot.x" :cy="dot.y" r="3.6" :fill="panel.chart.stroke" stroke="#fffefa" stroke-width="1.5">
                  <title>{{ dot.trade_date }} · 当日 {{ percent(dot.daily_return_pct) }} · 累计 {{ percent(dot.cum_return_pct) }}（{{ dot.trade_count }}笔）</title>
                </circle>
              </g>
              <text v-if="!panel.chart.dots.length" :x="panel.chart.left + panel.chart.plotW / 2" :y="panel.chart.top + panel.chart.plotH / 2 + 4" text-anchor="middle" class="svg-empty-label">暂无已结算 T+1 收益曲线，收盘补齐次日价格后自动绘制</text>
              <g v-for="item in panel.chart.xLabels" :key="`${item.label}-${item.x}`">
                <text :x="item.x" :y="panel.chart.height - 6" text-anchor="middle" class="svg-axis-label">{{ item.label }}</text>
              </g>
            </svg>
          </div>

          <template v-if="panel.dayResult">
            <p class="muted track-summary">{{ panel.dayResult.summary }}</p>
            <div v-if="panel.dayResult.sector_checks?.length" class="sector-check-tags">
              <span v-for="check in panel.dayResult.sector_checks" :key="check.sector_name" class="sector-check-pill" :class="check.passed ? 'passed' : 'blocked'">
                {{ check.sector_name }} · 龙头 {{ check.leader_name }} {{ check.leader_auction_pct != null ? percent(check.leader_auction_pct) : '—' }}
              </span>
            </div>
            <ul v-if="panel.dayResult.selected_stocks.length" class="watchlist-stocks">
              <li v-for="pick in panel.dayResult.selected_stocks" :key="`${panel.strategy_id}-${pick.symbol}`" class="watchlist-stock">
                <div class="watchlist-stock-main">
                  <strong>{{ pick.name || pick.symbol }}</strong>
                  <span class="muted">{{ pick.symbol }}</span>
                  <span v-if="pick.sector_name" class="muted">{{ pick.sector_name }}</span>
                  <span class="watchlist-meta">
                    竞价 {{ percent(pick.auction_pct) }} · {{ number(pick.auction_score, 1) }} 分
                    <template v-if="pickReturnT1(panel.strategy_id, pick.symbol) != null">
                      · <b :class="{ positive: (pickReturnT1(panel.strategy_id, pick.symbol) ?? 0) > 0, negative: (pickReturnT1(panel.strategy_id, pick.symbol) ?? 0) < 0 }">T+1 {{ percent(pickReturnT1(panel.strategy_id, pick.symbol)) }}</b>
                    </template>
                  </span>
                </div>
                <div v-if="pick.reasons?.length" class="watchlist-stock-note"><span class="muted">{{ pick.reasons.join(' · ') }}</span></div>
              </li>
            </ul>
            <p v-else class="muted empty-small">当日早盘无满足条件标的。</p>
          </template>
          <p v-else class="muted empty-small">{{ day }} 暂无该策略的早盘竞价执行结果。</p>
        </article>
      </section>

      <section class="panel pair-evening-ref">
        <div class="section-title">
          <div>
            <h3>上一交易日晚间复盘（配对基准）</h3>
            <p class="muted">行情日期：{{ pair?.evening_summary_day ?? '等待交易日历' }}</p>
          </div>
          <span class="status" :class="pair?.evening_summary?.status">{{ loading ? '读取中' : error ? '读取失败' : pair?.evening_summary ? labels[pair.evening_summary.status] ?? pair.evening_summary.status : '暂无记录' }}</span>
        </div>
        <p v-if="pair?.evening_summary?.reason" class="muted">{{ pair.evening_summary.reason }}</p>
        <p v-if="pair?.evening_summary?.result?.summary" class="pair-summary">{{ pair.evening_summary.result.summary }}</p>
        <p v-else class="muted empty-small">暂无配对晚间复盘摘要。</p>
        <details v-if="pair?.evening_summary?.raw_markdown"><summary>查看晚间事实摘要</summary><pre>{{ pair.evening_summary.raw_markdown }}</pre></details>
      </section>
    </template>
    <details class="panel log-panel">
      <summary>
        <span>运行日志（{{ day }} · 共 {{ logLines.length }} 行）</span>
      </summary>
      <div class="log-toolbar">
        <div class="tier-filters" role="group" aria-label="按策略过滤日志">
          <button :class="{ active: logFilter === 'ALL' }" @click="logFilter = 'ALL'">全部</button>
          <button :class="{ active: logFilter === 'COMMON' }" @click="logFilter = 'COMMON'">晚间与采集</button>
          <button :class="{ active: logFilter === 'v1' }" @click="logFilter = 'v1'">策略 V1</button>
          <button :class="{ active: logFilter === 'v2' }" @click="logFilter = 'v2'">策略 V2</button>
        </div>
        <button class="refresh-btn" :disabled="loadingLogs" @click="refreshLogs">{{ loadingLogs ? '读取中…' : '刷新日志' }}</button>
      </div>
      <pre v-if="filteredLogLines.length">{{ filteredLogLines.join('\n') }}</pre>
      <p v-else class="muted empty-small">{{ loadingLogs ? '正在读取日志…' : '当前筛选条件下暂无日志。' }}</p>
    </details>
    <footer>同花顺金融数据 MCP · 每 30 秒更新 · 评分规则写死在代码中，假设有待早盘竞价验证</footer>
  </main>
</template>

<style>
body:has(.review-page) { margin:0; background:#f5f6f2; }
.review-page { max-width:1120px; margin:auto; padding:48px 32px; color:#263b33; font:14px/1.65 Inter,"PingFang SC","Microsoft YaHei",sans-serif; }
.review-page * { box-sizing:border-box; }.review-page h1,.review-page h2,.review-page h3,.review-page p { margin:0; }.review-page h1 { font-size:32px; letter-spacing:-1px; margin:5px 0 6px; }.review-page h2 { font-size:22px; }.review-page h3 { font-size:15px; font-weight:600; }.review-page h4 { margin:0 0 10px; font-size:14px; }.muted { color:#7c8780; font-size:12px; }.eyebrow { font-size:10px; letter-spacing:2px; color:#668472; font-weight:600; }.review-header,.review-heading,.section-title,.index-label { display:flex; justify-content:space-between; gap:16px; align-items:center; }.review-header { margin-bottom:20px; }.review-header nav { display:flex; gap:20px; }.review-header a { color:#547361; font-size:12px; text-decoration:none; }.global-sentiment-panel { margin-bottom:16px; }.global-sentiment-head { display:flex; justify-content:space-between; align-items:center; gap:16px; flex-wrap:wrap; }.global-sentiment-head h3 { margin:2px 0 4px; font-size:17px; }.position-callout { min-width:236px; border-radius:12px; padding:14px 18px; border:2px solid #cfe0d2; background:#e7f3ea; color:#1f5b3c; display:grid; gap:2px; box-shadow:0 4px 14px #263b330d; }.position-callout.freezing { background:#e6eef8; border-color:#9db8d6; color:#274c70; }.position-callout.recovery { background:#e6f2e4; border-color:#9dc4a2; color:#29593b; }.position-callout.normal { background:#dff2e5; border-color:#68a782; color:#185536; }.position-callout.climax { background:#fbf0db; border-color:#dbb372; color:#86571c; }.position-callout.overheated { background:#fceae5; border-color:#df9384; color:#9e3c2e; }.position-callout.empty-callout { background:#f2f4ef; border-color:#dce2d8; color:#647367; }.position-callout-label { font-size:11px; font-weight:600; opacity:.85; }.position-callout-main { display:flex; align-items:baseline; gap:10px; margin:2px 0; }.position-callout-tier { font-size:20px; font-weight:700; letter-spacing:.5px; }.position-callout-pct { font-size:34px; font-weight:800; line-height:1.05; letter-spacing:-1px; }.position-callout-sub { font-size:11px; opacity:.85; }.sentiment-chart-box { margin-top:16px; border:1px solid #e6ebe2; border-radius:10px; padding:12px 14px 8px; background:#fffefb; }.sentiment-chart-meta { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:8px; min-height:24px; }.sentiment-hover-readout { display:flex; align-items:center; gap:10px; flex-wrap:wrap; font-size:12px; color:#384d41; }.sentiment-svg { width:100%; height:auto; display:block; overflow:visible; }.svg-axis-label { font-size:10px; fill:#849080; }.svg-band-label { font-size:11px; fill:#5f7064; font-weight:600; }.svg-empty-label { font-size:12px; fill:#8c978a; }.svg-point { cursor:pointer; transition:r .15s ease; }.sentiment-tier-strip { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:8px; margin-top:12px; }.sentiment-tier-item { border:1px solid #e6ebe2; border-radius:8px; padding:8px 10px; display:grid; gap:2px; font-size:12px; background:#fafbf8; color:#506256; }.sentiment-tier-item.freezing.active { background:#e6eef8; border-color:#7ea3cc; color:#274c70; box-shadow:0 0 0 1px #7ea3cc inset; }.sentiment-tier-item.recovery.active { background:#e6f2e4; border-color:#84b58b; color:#29593b; box-shadow:0 0 0 1px #84b58b inset; }.sentiment-tier-item.normal.active { background:#dff2e5; border-color:#5b9d77; color:#185536; box-shadow:0 0 0 1px #5b9d77 inset; }.sentiment-tier-item.climax.active { background:#fbf0db; border-color:#d4a357; color:#86571c; box-shadow:0 0 0 1px #d4a357 inset; }.sentiment-tier-item.overheated.active { background:#fceae5; border-color:#d98372; color:#9e3c2e; box-shadow:0 0 0 1px #d98372 inset; }.sentiment-tier-range { font-size:10px; color:#828e81; }.sentiment-tier-item strong { font-size:13px; }.sentiment-tier-pos { font-size:11px; font-weight:600; }.sentiment-tier-pos small { font-weight:400; opacity:.8; }.date-bar { padding:18px 22px; }.review-tabs { display:flex; gap:4px; padding:4px; background:#e9ede5; border-radius:10px; }.review-page button { cursor:pointer; font:inherit; font-size:12px; color:#6c7b71; background:transparent; border:1px solid transparent; border-radius:7px; padding:8px 14px; }.review-tabs button.active { color:#244e39; background:white; box-shadow:0 1px 4px #263b3310; }.review-page button:disabled { opacity:.45; cursor:default; }.review-page :focus-visible { outline:2px solid #709b7c; outline-offset:3px; }.date-controls { display:flex; align-items:center; gap:10px; }.date-picker { display:flex; align-items:center; gap:8px; font-size:12px; color:#7c8780; }.date-picker input { border:1px solid #dce5d8; border-radius:8px; background:white; color:#3f5548; font:inherit; padding:6px 10px; }.refresh-btn { border:1px solid #dce5d8!important; background:white!important; color:#456451!important; }.date-navigation { display:flex; gap:8px; margin-top:16px; min-width:0; }.date-navigation nav { display:flex; flex:1; min-width:0; gap:8px; overflow-x:auto; scrollbar-width:none; }.date-navigation nav::-webkit-scrollbar { display:none; }.date-navigation button { border:1px solid #dfe5dc; background:white; color:#52725e; white-space:nowrap; flex-shrink:0; padding:6px 12px; }.date-navigation button:hover { background:#f2f6ef; }.date-navigation button.active { color:white; background:#467762; border-color:#467762; }.review-heading { margin:24px 0 20px; }.review-heading h2 span { font-size:10px; font-weight:400; padding:3px 8px; border:1px solid #dce5d8; border-radius:5px; margin-left:5px; vertical-align:middle; }.status { font-size:11px; padding:5px 10px; border-radius:6px; background:#e9eee7; color:#6b7a6e; display:inline-block; }.status.success { color:#477052; background:#e4eee1; }.status.analysis_failed,.status.awaiting_analysis { background:#f6ecda; color:#947644; }.panel { border:1px solid #e0e5dc; border-radius:12px; padding:24px; background:#fffefa; }.indices { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:14px; margin-bottom:16px; }.index-label span { font-size:10px; color:#9aa298; }.index-value { font-size:28px; font-weight:500; letter-spacing:-.6px; margin:14px 0 8px; }.index-value span { font-size:13px; letter-spacing:0; margin-left:10px; }.positive { color:#c66b57; }.negative { color:#528772; }.market-overview,.watchlist-panel,.sectors-panel,.candidates-panel { margin-bottom:16px; }.watchlist-groups { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:14px; margin-top:16px; }.watchlist-group { border:1px solid #e6ebe2; border-radius:10px; padding:14px 16px; background:#fbfcf8; }.watchlist-group-head { display:flex; justify-content:space-between; align-items:center; gap:10px; padding-bottom:10px; border-bottom:1px solid #edf0e9; }.watchlist-group-title { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }.sector-tier-pill { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; white-space:nowrap; }.sector-tier-pill.top_main { background:#e2f2e7; color:#1f6140; }.sector-tier-pill.strong_branch { background:#e7f0f7; color:#2d5d82; }.sector-tier-pill.normal_hotspot { background:#f6ecd9; color:#8f682b; }.sector-tier-pill.weak { background:#f1f2ef; color:#7c857d; }.watchlist-stocks { list-style:none; margin:10px 0 0; padding:0; display:grid; gap:10px; }.watchlist-stock { display:grid; gap:4px; padding-bottom:8px; border-bottom:1px dashed #edf0e9; }.watchlist-stock:last-child { padding-bottom:0; border-bottom:0; }.watchlist-stock-main { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:13px; }.watchlist-meta { margin-left:auto; font-size:12px; color:#52725e; font-weight:500; }.watchlist-stock-note { display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding-left:32px; }.dual-track-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; margin-bottom:16px; }.curve-card { margin:14px 0 12px; border:1px solid #e6ebe2; border-radius:10px; padding:12px 14px 8px; background:#fbfcf8; }.curve-stats { display:flex; align-items:baseline; gap:12px; flex-wrap:wrap; margin:4px 0 8px; }.curve-cum { font-size:22px; font-weight:700; letter-spacing:-.4px; }.curve-svg { width:100%; height:auto; display:block; overflow:visible; }.pair-evening-ref { margin-bottom:16px; }.log-panel { margin-top:16px; font-size:12px; color:#62705e; }.log-toolbar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin:14px 0 10px; }.track-summary { margin:10px 0 12px!important; }.sector-check-tags { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }.sector-check-pill { font-size:11px; padding:3px 8px; border-radius:999px; }.sector-check-pill.passed { background:#e4eee1; color:#2b5d40; }.sector-check-pill.blocked { background:#fbece8; color:#b35042; }.v2-scan-strip { margin-top:16px; padding-top:14px; border-top:1px solid #edf0e9; }.v2-scan-tags { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }.v2-scan-pill { display:inline-flex; align-items:center; gap:6px; padding:5px 10px; border-radius:8px; background:#f4f7f1; border:1px solid #e2e9dc; font-size:12px; }.sentiment-badges { display:flex; gap:8px; flex-wrap:wrap; }.tier-badge,.multiplier-badge { font-size:12px; padding:4px 10px; border-radius:999px; font-weight:600; }.tier-badge.freezing { background:#e8eef6; color:#3d6488; }.tier-badge.recovery { background:#e4eee1; color:#3d6b4d; }.tier-badge.normal { background:#e3f1e7; color:#256445; }.tier-badge.climax { background:#f7ecd8; color:#9a6b2f; }.tier-badge.overheated { background:#fbece8; color:#b35042; }.multiplier-badge { background:#eef1ea; color:#455b4e; }.check-list { margin:14px 0 0; padding-left:18px; color:#667568; font-size:12px; }.check-list li { margin:4px 0; }.metrics { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); margin-top:24px; gap:12px; }.metrics>div { border-right:1px solid #edf0e9; padding-left:12px; }.metrics>div:first-child { padding-left:0; }.metrics>div:last-child { border:0; }.metrics span { display:block; color:#849080; font-size:12px; }.metrics strong { display:block; font-size:26px; font-weight:500; margin-top:6px; }.metrics small,.ladder small { font-size:11px; color:#8b9587; font-weight:400; }.breadth { display:flex; flex-wrap:wrap; gap:18px 28px; border-top:1px solid #edf0e9; padding-top:16px; margin-top:22px; color:#899181; font-size:12px; }.breadth b { font-weight:500; margin-left:6px; }.table-wrap { overflow-x:auto; margin-top:16px; }.score-table { width:100%; border-collapse:collapse; font-size:12px; text-align:left; min-width:680px; }.score-table th { color:#849080; font-weight:500; padding:10px 8px; border-bottom:1px solid #e6ebe2; white-space:nowrap; }.score-table td { padding:11px 8px; border-bottom:1px solid #f0f3ec; vertical-align:middle; }.score-num { font-size:14px; color:#244e39; }.sub-scores { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:#627366; white-space:nowrap; }.tier-filters { display:flex; gap:6px; flex-wrap:wrap; }.tier-filters button { border:1px solid #dfe5dc; background:white; padding:5px 10px; font-size:11px; }.tier-filters button.active { background:#467762; color:white; border-color:#467762; }.tier-pill { display:inline-block; min-width:24px; text-align:center; padding:2px 8px; border-radius:6px; font-weight:700; font-size:11px; }.tier-a { background:#e2f2e7; color:#226644; }.tier-b { background:#f6ecd9; color:#8f682b; }.tier-c { background:#f1f2ef; color:#7c857d; }.risk-cell { max-width:260px; }.risk-tag { display:inline-block; background:#fbece8; color:#b35042; padding:2px 7px; border-radius:5px; font-size:11px; margin:2px 4px 2px 0; }.structure-grid { display:grid; grid-template-columns:1.3fr 1fr; gap:16px; margin-bottom:16px; }.themes { margin-top:20px; }.theme-row { display:grid; grid-template-columns:minmax(70px,1fr) 1fr 40px; align-items:center; gap:12px; font-size:12px; margin:13px 0; }.theme-row>span { overflow-wrap:anywhere; }.theme-row strong { text-align:right; font-weight:400; color:#7e8d77; }.bar-track { height:5px; background:#eff2e9; border-radius:4px; overflow:hidden; }.bar-track div { height:100%; background:#8eaa82; border-radius:4px; }.footnote { font-size:10px; color:#a0a796; margin-top:20px!important; }.ladder { margin-top:18px; display:grid; gap:10px; }.ladder>div { display:flex; justify-content:space-between; border-bottom:1px solid #f0f2eb; padding:7px 0; font-size:12px; }.ladder strong { font-size:17px; font-weight:500; }.report { margin-bottom:16px; }.report-section { display:grid; grid-template-columns:130px minmax(0,1fr); gap:18px; padding:24px 0; border-bottom:1px solid #edf0e9; }.report-section:last-child { border-bottom:0; padding-bottom:0; }.report-section h4 { color:#607953; }.report-section p { font-size:13px; line-height:1.95; white-space:pre-wrap; overflow-wrap:anywhere; color:#62705e; }.source-details { font-size:12px; color:#7d8974; }.source-details summary,.review-page details summary { cursor:pointer; }.review-page pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:360px; overflow:auto; padding:16px; background:#f4f6ef; border-radius:8px; font-size:11px; }.source-details .muted { margin:12px 0; }.notice { background:#f5eddb; color:#9a7e46; border-radius:8px; padding:12px 16px; font-size:12px; margin-bottom:16px!important; }.error { padding:12px 16px; background:#faeee8; color:#ad6352; border-radius:8px; margin-top:16px!important; }.empty { text-align:center; padding:80px 24px; }.empty .muted { margin-top:12px; }.empty-icon { font-size:34px; display:block; color:#97a38a; margin-bottom:12px; }.empty-small { padding:24px 0; }.pair-grid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:16px; }.pair-grid .status { margin:16px 0; }.pair-summary { white-space:pre-wrap; margin-top:18px!important; font-size:13px; max-height:600px; overflow:auto; }.review-page footer { text-align:center; margin-top:30px; color:#a0a895; font-size:10px; }
@media(max-width:700px) { .review-page { padding:26px 16px; }.review-header { align-items:flex-start; }.review-header nav { flex-direction:column; gap:8px; }.position-callout { width:100%; }.sentiment-tier-strip { grid-template-columns:repeat(2,minmax(0,1fr)); }.indices { grid-template-columns:1fr; }.index-card { padding:18px 20px; }.index-value { margin:8px 0; }.watchlist-groups,.dual-track-grid,.structure-grid,.pair-grid { grid-template-columns:1fr; }.watchlist-stock-note { padding-left:0; }.metrics { grid-template-columns:repeat(3,minmax(0,1fr)); row-gap:20px; }.metrics>div { padding-left:0; border:0; }.metrics strong { font-size:24px; }.breadth { gap:12px 20px; }.report-section { grid-template-columns:1fr; gap:0; }.section-title { align-items:flex-start; flex-wrap:wrap; gap:10px; }.review-heading { align-items:flex-start; }.date-controls { width:100%; justify-content:space-between; }.date-picker input { min-width:135px; }.panel { padding:20px; }.date-bar { padding:16px; } }
</style>
