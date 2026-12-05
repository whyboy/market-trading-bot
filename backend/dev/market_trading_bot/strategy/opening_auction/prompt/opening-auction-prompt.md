# MCP 使用说明

本文暂时只记录同花顺金融数据 MCP 的接入方式和功能范围；具体开盘集合竞价策略后续补充。

## 接入方式

使用 Streamable HTTP，通过请求头 `X-api-key` 鉴权。项目从环境变量 `HITHINK_FINANCE_API_KEY` 读取密钥，适配器为同目录下的 `FuyaoMcpClient.py`。

| 服务地址 | 用途 |
|---|---|
| `https://fuyao.aicubes.cn/mcp/a-share` | A 股行情、财务、竞价及特色数据 |
| `https://fuyao.aicubes.cn/mcp/a-share-index` | 指数行情、目录和成分股 |
| `https://fuyao.aicubes.cn/mcp/meta` | 标的检索和代码表 |

调用顺序：建立会话 → `initialize` → `tools/list` 获取工具及参数定义 → `tools/call` 查询数据。工具是否可用以当前会话清单和账号权限为准，初始化成功不代表数据调用已通过鉴权。

项目已声明 MCP SDK 依赖，可在项目根目录按以下方式采集晚间数据：

```bash
PYTHONPATH=backend/dev python - <<'PY'
from datetime import date
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient

client = FuyaoMcpClient()
if not client.is_configured():
    raise RuntimeError('请先在运行环境配置 HITHINK_FINANCE_API_KEY')

# 替换为需要查询的已完成交易日。
data = client.collect_evening_summary(date(2026, 12, 4))
print(data['trade_date'])
print({name: source.get('count') for name, source in data['sources'].items()})
PY
```

密钥由运行环境注入，不写入示例。Compose 已向 `trading` 容器传入该变量；更新变量后需重新创建容器。

## 当前功能范围

以下按[官方 MCP 文档](https://fuyao.aicubes.cn/llms-full.txt)整理，表示服务公布的能力，不代表本项目已经接入或逐项实测。

| 数据类别 | 可查询内容 |
|---|---|
| 标的与日历 | 代码/名称检索、标的列表、交易日历 |
| A 股行情 | 快照、历史 K 线及批量历史查询、估值、复权因子 |
| 财务 | 三大报表及批量查询、财务指标 |
| 集合竞价 | 竞价快照、短线竞价基准、竞价机会及可选日期 |
| 涨跌停 | 涨停池、跌停池、炸板池、连板天梯、涨停汇总 |
| 龙虎榜与异动 | 龙虎榜、机构与营业部相关数据、个股异动原因、重点监控 |
| 热度与新股 | 热股榜、历史排名与趋势、飙升榜、新股日历 |
| 指数与板块 | 指数目录、成分股、个股关联板块、指数快照和历史行情 |

官方另有期货、基金 MCP 服务，详见[工具清单](https://fuyao.aicubes.cn/docs/mcp/overview/)；本项目暂未接入。资讯和港股新股当前通过 REST 提供，不列为公开 MCP 能力。

## 本项目已接入的调用

| 适配器方法 | 实际使用的 MCP 工具 |
|---|---|
| `collect_evening_summary(day)` | `get_a_share_special_data_limit_up_pool`、`get_a_share_special_data_limit_down_pool`、`get_a_share_special_data_limit_break_pool` |
| `collect_market_snapshot()` | `get_a_share_prices_snapshot`，完整分页快照 |
| `collect_index_history(symbol, day)` | `get_a_share_index_prices_historical`，最近 40 个自然日日线 |
| `collect_opening_auction(day, symbols)` | `get_a_share_auction_snapshot` |
| `collect_daily_prices(symbol, start_day, end_day)` | `get_a_share_prices_historical`，读取不复权日线 |
| `collect_daily_prices_batch(symbols, start_day, end_day, adjust='forward')` | `get_a_share_prices_historical_batch`，按 10 只分批读取个股日线 |
| `collect_limit_up_statistics(day=None)` | `get_a_share_special_data_limit_up_statistics`，封板率与连板晋级率 |
| `collect_stock_sectors(symbols, sector_type=None)` | `get_a_share_index_constituents_ths_index_list_by_stock`，按 100 只分批查所属板块 |
| `collect_index_constituents(symbol)` | `get_a_share_index_constituents_ths_stock_list`，单个板块/指数成分股 |
| `collect_index_snapshots(symbols)` | `get_a_share_index_prices_snapshot`，按 100 只分批查指数/板块快照 |
| `collect_index_history_batch(symbols, start_day, end_day)` | `get_a_share_index_prices_historical_batch`，按 10 只分批查指数/板块日线 |
| `collect_hot_stocks(period='day', limit=30)` | `get_a_share_special_data_hot_stock_list`，同花顺热股榜 |
| `collect_hot_stock_rank_trend(symbol, start_day, end_day)` | `get_a_share_special_data_hot_stock_rank_trend`，个股热榜排名走势 |
| `collect_dragon_tiger_list(day=None, board_type='all')` | `get_a_share_special_data_dragon_tiger_list`，龙虎榜榜单 |
| `collect_dragon_tiger_institution(symbol, day=None, range_days=None)` | `get_a_share_special_data_dragon_tiger_stock_institution`，个股龙虎榜机构明细 |
| `collect_abnormal_monitors(state='current', size=30, max_pages=20)` | `get_a_share_special_data_abnormal_monitor_list`，分页查询重点异动监控 |
| `collect_stock_anomalies(symbols)` | `get_a_share_special_data_anomaly_analysis_stock`，按 50 只分批查个股异动原因 |
| `collect_auction_benchmark(day=None)` | `get_a_share_auction_short_term_benchmark`，短线风向标竞价基准 |

晚间采集校验股票池分页总数及代码唯一性；竞价采集按最多100个代码分批，请求 `stage=final`，仅在返回终态就绪且标的完整时标记 `ready=True`。`day` 用于竞价采集结果的日期标记，不作为历史竞价查询参数。

返回值同时保留工具名、请求参数和 `request_id`；业务响应须满足 `code=0`，不能只根据 HTTP 成功判断数据可用。晚间统计同时连接 A 股与指数服务，按指定日期读取指数日线，避免将当前快照误标为历史日期。全市场快照不支持历史日期，因此历史重跑时会校验上游时间，过期快照不参与统计。

## 开盘集合竞价策略

晚间资料由 `EveningMarketSummary` 与 `EveningScoringEngine` 生成确定性统计与评分，`EveningReport` 读取已落盘摘要并按 `prompt/evening-summary-prompt.md` 生成报告。AI 不改写分数或档位，早盘 `OpeningAuctionStrategy_v1`（涨停接力）与 `OpeningAuctionStrategy_v2`（主线板块扫竞价）仅生成研究观察结果，不触发实盘自动交易。

原始采集资料与分析正文按实际行情交易日目录归档，具体目录和两个数据库表的职责见 [README 资料归档说明](../../../../../../README.md#资料归档与价格跟踪)。晚间 Prompt 已实现；选股与风控 Prompt 不在本次范围。
