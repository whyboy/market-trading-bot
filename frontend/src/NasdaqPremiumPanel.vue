<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'

type Stat = {
  symbol: string; status: string; premium: number | null; change: number | null
  close_price: string | null; previous_close_price: string | null
  official_unit_nav: string | null; previous_official_unit_nav: string | null; previous_status: string | null
}
type Level = { price: string | null; quantity: number | null; amount: number | null }
type Book = {
  symbol: string; status: string; quoted_at: string | null
  bid: Level[]; ask: Level[]; bid_total: number | null; ask_total: number | null
}
type TrendSeries = Record<string, (number | null)[]>
type Snapshot = {
  symbols: Record<string, string>; trade_date: string | null; updated_at: string | null
  stats: Stat[]; trend_dates: string[]; series: TrendSeries; price_series: TrendSeries
  orderbook_date: string | null; orderbooks: Book[]
}

const data = ref<Snapshot | null>(null)
const selected = ref<string[]>([])
const error = ref('')
const validCount = computed(() => data.value?.stats.filter(row => row.premium !== null).length ?? 0)
const symbols = computed(() => Object.keys(data.value?.symbols ?? {}))
const allSelected = computed(() => symbols.value.length > 0 && selected.value.length === symbols.value.length)
const sides = ['bid', 'ask'] as const
const colors = ['#145dbf', '#9c2d34', '#00744e', '#764db6', '#a04900', '#007782',
  '#c23f86', '#515f1d', '#655444', '#3959a1', '#975804', '#637285']
const trendLegend = computed(() => {
  const snapshot = data.value
  const entries = symbols.value.map((symbol, index) => ({ symbol, color: colors[index] }))
  if (snapshot) {
    for (let index = snapshot.trend_dates.length - 1; index >= 0; index--) {
      const ranked = entries.map(entry => ({
        ...entry, premium: snapshot.series[entry.symbol]?.[index] ?? null,
      }))
      if (!ranked.some(entry => entry.premium !== null)) continue
      ranked.sort((left, right) => left.premium === right.premium
        ? left.symbol.localeCompare(right.symbol)
        : (right.premium ?? -Infinity) - (left.premium ?? -Infinity))
      return { date: snapshot.trend_dates[index], entries: ranked }
    }
  }
  return { date: null, entries }
})
const statuses: Record<string, string> = {
  ready: '已采集', pending_nav: '净值待披露', suspended: '停牌',
  failed: '采集失败', missed: '错过采集窗口', missing_data: '缺数据',
}
const number = new Intl.NumberFormat('zh-CN')
const money = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 3 })
const time = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const dateTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
let timer: ReturnType<typeof setInterval> | undefined
let request: AbortController | undefined

async function refresh() {
  if (request) return
  const controller = new AbortController()
  request = controller
  try {
    const response = await fetch('/api/market/nasdaq-etfs', { signal: controller.signal, cache: 'no-store' })
    if (!response.ok) throw new Error(String(response.status))
    const snapshot: Snapshot = await response.json()
    if (!data.value) selected.value = Object.keys(snapshot.symbols)
    data.value = snapshot
    error.value = ''
  } catch {
    if (!controller.signal.aborted) error.value = '纳指 ETF 数据加载失败，稍后自动重试。'
  } finally {
    request = undefined
  }
}

onMounted(() => {
  void refresh()
  timer = setInterval(refresh, 30_000)
})
onUnmounted(() => {
  clearInterval(timer)
  request?.abort()
})

function label(symbol: string) {
  return `${symbol.split('.')[0]} ${data.value?.symbols[symbol] ?? ''}`
}

function signed(value: number) {
  const magnitude = Math.abs(value).toFixed(2)
  return `${magnitude === '0.00' ? '' : value > 0 ? '+' : '−'}${magnitude}`
}

const visibleSymbols = computed(() => symbols.value.filter(symbol => selected.value.includes(symbol)))

function buildTrendChart(series: TrendSeries, dates: string[], showZero: boolean) {
  const values = visibleSymbols.value.flatMap(symbol => series[symbol] ?? [])
    .filter((value): value is number => value !== null)
  if (!values.length) return null
  const min = Math.min(...values)
  const max = Math.max(...values)
  const padding = Math.max(0.003, (max - min) * 0.05)
  const lower = showZero ? Math.min(-1, Math.floor(min)) : Math.max(0, min - padding)
  const upper = showZero ? Math.max(1, Math.ceil(max)) : max + padding
  const y = (value: number) => 20 + 220 * (upper - value) / (upper - lower)
  const ticks = [0, 1, 2, 3, 4].map(index => lower + index * (upper - lower) / 4)
  const axisValues = showZero
    ? [...new Set([lower, 0, upper, ...ticks.slice(1, -1).map(Math.round)
      .filter(value => Math.abs(y(value) - y(0)) >= 16)])]
    : ticks
  const axis = axisValues.map(value => ({ value, y: y(value) }))
  const lines = visibleSymbols.value.map(symbol => {
    const segments: string[][] = []
    let segment: string[] | undefined
    const points = (series[symbol] ?? []).flatMap((value, index) => {
      if (value === null) {
        segment = undefined
        return []
      }
      const x = dates.length === 1 ? 396 : 52 + 688 * index / (dates.length - 1)
      const point = { x, y: y(value), value, date: dates[index] }
      if (!segment) {
        segment = []
        segments.push(segment)
      }
      segment.push(`${x},${point.y}`)
      return [point]
    })
    return { symbol, color: colors[symbols.value.indexOf(symbol)], points, segments }
  })
  return { axis, lines, first: dates[0], last: dates[dates.length - 1] }
}

const trendPanels = computed(() => {
  const dates = data.value?.trend_dates ?? []
  return [
    { title: '价格趋势', description: 'ETF 不复权收盘价（元/份）', showZero: false,
      formatTick: (value: number) => value.toFixed(3),
      formatPoint: (value: number) => `${value.toFixed(3)} 元/份`,
      chart: buildTrendChart(data.value?.price_series ?? {}, dates, false) },
    { title: '溢价趋势', description: 'ETF 每日折溢价率，0% 上方为溢价，下方为折价', showZero: true,
      formatTick: (value: number) => `${value}%`,
      formatPoint: (value: number) => `${signed(value)}%`,
      chart: buildTrendChart(data.value?.series ?? {}, dates, true) },
  ]
})
</script>

<template>
  <section class="nasdaq-panel" aria-labelledby="nasdaq-title">
    <h2 id="nasdaq-title">纳指场内溢价</h2>
    <p v-if="error" class="error" role="status">{{ error }}</p>
    <p v-if="!data && !error" class="muted">正在加载纳指 ETF 数据…</p>
    <template v-if="data">
      <p class="muted">
        数据更新时间 {{ data.updated_at ? dateTime.format(new Date(data.updated_at)) : '—' }}
        · 有效标的 {{ validCount }}/{{ symbols.length }}
      </p>

      <h3>溢价统计 <small v-if="data.trade_date">{{ data.trade_date }}</small></h3>
      <div class="table-scroll">
        <table class="premium-stats" aria-label="纳指 ETF 最新一期折溢价">
          <thead>
            <tr>
              <th scope="col">ETF</th>
              <th scope="col">当日收盘价</th>
              <th scope="col">当日单位净值</th>
              <th scope="col">当日溢价</th>
              <th scope="col">上一交易日收盘价</th>
              <th scope="col">上一交易日单位净值</th>
              <th scope="col">溢价较上一交易日变化</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in data.stats" :key="row.symbol">
              <th scope="row">{{ label(row.symbol) }}</th>
              <td>{{ row.close_price == null ? '—' : Number(row.close_price).toFixed(3) }}</td>
              <td>{{ row.official_unit_nav ?? (row.status === 'pending_nav' ? '待披露' : '—') }}</td>
              <td :class="{ high: row.premium !== null && row.premium >= 8, discount: row.premium !== null && row.premium < 0 }"
                  :aria-label="row.premium !== null && row.premium >= 8 ? `高溢价 ${signed(row.premium)}%` : undefined">
                {{ row.premium === null ? statuses[row.status] : signed(row.premium) + '%' }}
              </td>
              <td>{{ row.previous_close_price == null ? '—' : Number(row.previous_close_price).toFixed(3) }}</td>
              <td>{{ row.previous_official_unit_nav ?? (row.previous_status === 'pending_nav' ? '待披露' : '—') }}</td>
              <td>{{ row.change === null ? '—' : signed(row.change) + ' 个百分点' }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3>盘口统计</h3>
      <p class="muted"><small>交易日北京时间 14:30 采集 · 最新统计日期 {{ data.orderbook_date ?? '—' }}</small></p>
      <p v-if="!data.orderbook_date" class="muted">暂无盘口快照。</p>
      <template v-else>
        <p class="muted">北京时间 · 价格（元/份） · 挂量（份） · 挂单金额（元）</p>
        <div class="table-scroll">
          <table class="orderbook" aria-label="14:30 ETF 三档盘口">
            <thead>
              <tr><th scope="col" rowspan="2">ETF</th><th scope="col" rowspan="2">报价时间／状态</th>
                <th scope="colgroup" colspan="4">买盘</th><th scope="colgroup" colspan="4">卖盘</th></tr>
              <tr><th v-for="name in ['买一', '买二', '买三', '买盘合计', '卖一', '卖二', '卖三', '卖盘合计']" :key="name" scope="col">{{ name }}</th></tr>
            </thead>
            <tbody>
              <tr v-for="row in data.orderbooks" :key="row.symbol">
                <th scope="row">{{ label(row.symbol) }}</th>
                <td>{{ row.status === 'ready' && row.quoted_at ? time.format(new Date(row.quoted_at)) : statuses[row.status] }}</td>
                <template v-for="side in sides" :key="side">
                  <td v-for="(level, index) in row[side]" :key="index">
                    <template v-if="level.price !== null && level.quantity !== null && level.amount !== null">
                      <div>{{ level.price }}</div><div>{{ number.format(level.quantity) }}</div>
                      <strong>{{ money.format(level.amount) }}</strong>
                    </template>
                    <span v-else>{{ row.status === 'ready' ? '空档' : '—' }}</span>
                  </td>
                  <td><strong>{{ row[`${side}_total`] === null ? '—' : `${(row[`${side}_total`]! / 10000).toFixed(1)}w` }}</strong></td>
                </template>
              </tr>
            </tbody>
          </table>
        </div>
      </template>

      <h3>价格/溢价趋势 <small>最近 90 个自然日</small></h3>
      <div class="trend-layout">
        <div class="trend-filters" role="group" aria-label="选择趋势图标的">
          <div class="legend-heading">
            <button type="button" class="legend-toggle" @click="selected = allSelected ? [] : [...symbols]">
              {{ allSelected ? '清空' : '全选' }}
            </button>
            <small v-if="trendLegend.date" class="muted">排序日期 {{ trendLegend.date }}</small>
          </div>
          <div class="legend">
            <label v-for="entry in trendLegend.entries" :key="entry.symbol">
              <input v-model="selected" type="checkbox" :value="entry.symbol">
              <i :style="{ backgroundColor: entry.color }" aria-hidden="true"></i>{{ label(entry.symbol) }}
            </label>
          </div>
        </div>
        <div class="trend-plots">
          <div v-for="panel in trendPanels" :key="panel.title" class="trend-panel">
            <h4>{{ panel.title }} <small v-if="!panel.showZero">不复权收盘价 · 元/份</small></h4>
            <div v-if="panel.chart" class="table-scroll">
              <svg class="trend" viewBox="0 0 760 270" role="img" :aria-label="panel.description">
                <g v-for="tick in panel.chart.axis" :key="tick.value">
                  <line x1="52" x2="740" :y1="tick.y" :y2="tick.y" :class="{ zero: panel.showZero && tick.value === 0 }" />
                  <text x="45" :y="tick.y + 4" text-anchor="end">{{ panel.formatTick(tick.value) }}</text>
                </g>
                <g v-for="line in panel.chart.lines" :key="line.symbol">
                  <polyline v-for="(segment, index) in line.segments" :key="index"
                    :points="segment.join(' ')" :stroke="line.color" fill="none" stroke-width="1.6" />
                  <g v-for="point in line.points" :key="point.date">
                    <circle :cx="point.x" :cy="point.y" r="1.5" :fill="line.color" pointer-events="none" />
                    <circle :cx="point.x" :cy="point.y" r="5" fill="transparent">
                      <title>{{ point.date }} · {{ label(line.symbol) }} · {{ panel.formatPoint(point.value) }}</title>
                    </circle>
                  </g>
                </g>
                <text x="52" y="260">{{ panel.chart.first }}</text>
                <text v-if="panel.chart.first !== panel.chart.last" x="740" y="260" text-anchor="end">{{ panel.chart.last }}</text>
              </svg>
            </div>
            <p v-else class="muted">{{ selected.length ? '所选 ETF 暂无趋势数据。' : '请选择要查看的 ETF。' }}</p>
          </div>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.nasdaq-panel h3 { margin: 1.5rem 0 .55rem; }
.nasdaq-panel h3 small { font-weight: 400; color: #596579; margin-inline-start: .45rem; }
.table-scroll { overflow-x: auto; }
.nasdaq-panel table { font-variant-numeric: tabular-nums; white-space: nowrap; }
.nasdaq-panel tbody th { font-weight: 500; }
.nasdaq-panel td { text-align: right; }
.premium-stats thead th:not(:first-child) { text-align: right; }
.nasdaq-panel .orderbook td { vertical-align: top; }
.orderbook thead th[colspan] { text-align: center; }
.high { color: #a41e29; font-weight: 700; }
.discount { color: #08714d; }
.trend-layout {
  display: grid;
  grid-template: "plot filters" auto / minmax(0, 1fr) max-content;
  align-items: start;
  gap: 1rem;
}
.trend-plots { grid-area: plot; display: grid; gap: .75rem; min-width: 0; }
.trend-panel { border: 1px solid #edf2ef; border-radius: 8px; padding: .65rem .75rem; min-width: 0; }
.trend-panel h4 { margin: 0; font-size: .875rem; }
.trend-panel h4 small { margin-inline-start: .35rem; color: #596579; font-weight: 400; }
.trend-filters {
  grid-area: filters;
  padding: .65rem .75rem;
  border: 1px solid #edf2ef;
  border-radius: 8px;
}
.legend-heading { display: grid; justify-items: end; gap: .25rem; margin-bottom: .45rem; }
.legend-heading small { font-size: 11px; }
.legend-toggle { padding: 4px 9px; }
.legend { display: grid; gap: .35rem; }
.legend label { flex-direction: row; align-items: center; gap: .35rem; white-space: nowrap; cursor: pointer; }
.legend input { margin: 0; accent-color: #176c4c; }
.legend i { width: .55rem; height: .55rem; border-radius: 50%; }
@media (max-width: 900px) {
  .trend-layout { grid-template: "filters" auto "plot" auto / minmax(0, 1fr); }
  .trend-filters { justify-self: end; }
}
.trend { display: block; min-width: 520px; width: 100%; }
.trend text { fill: #596579; font-size: 11px; }
.trend line { stroke: #d8dee7; }
.trend line.zero { stroke: #596579; stroke-dasharray: 4 3; }
</style>
