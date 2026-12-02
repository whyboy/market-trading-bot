# market-trading-bot

ETF 动量轮动程序，启动后按配置的时间定时模拟调仓，并提供网页运行监控。模拟账户使用 SQLite 原子记账，可恢复、可防止同日重复成交，并导出账户交易汇总 CSV。

交易流程使用 MarketProvider 获取行情：日线优先 BaoStock，失败时使用腾讯；盘中报价优先腾讯，失败时使用新浪。收盘估值使用不复权价格。

当前实现 `etf_rotation` 策略和 `pap` 模拟模式，支持定时调仓、估值和推送。

## 策略简介

每日任务按北京时间依次执行：

- **07:50** 更新交易日历
- **08:00** 发送早安通知
- **14:30** 交易日执行模拟调仓
- **15:05** 计算账户资产和收益
- **15:10** 交易日推送每日收益报告

以上时间均可配置。休市日不执行调仓；交易日的非交易时段使用最近已完成交易日的收盘价模拟交易。

策略每天对 ETF 池计算动量和波动率：用最近 24 个交易日收盘价加当前价做回归，以“年化收益 × 拟合优度”作为动量得分，选择得分最高的 ETF；再按“15% 目标年化波动率 ÷ 标的波动率”确定仓位，最高 100%。执行时按调仓前净资产计算目标数量，先卖后买，并应用交易单位、T+1、佣金、滑点和现金约束。

行情无效、过期或数据不足时停止运行，不生成模拟成交。

## 代码结构

```text
market-trading-bot/
├── frontend/                              # 前端，开发端口8080
├── backend/
│   ├── main.py                            # 后端启动入口，默认端口8081
│   ├── requirements.txt
│   ├── dev/                               # 后端源码和运行资源，生产环境同样使用
│   │   ├── logs/                          # 运行日志，启动后生成
│   │   └── market_trading_bot/
│   │       ├── config/                    # 全局与策略配置
│   │       ├── TaskScheduler.py           # 交易日判断与任务调度
│   │       ├── task/                      # 调度器管理的一次性任务
│   │       │   ├── TradingTask.py          # 单次策略执行及状态更新
│   │       │   ├── DailyAccountSettlementTask.py  # 按配置时间更新估值
│   │       │   └── DailySummaryTask.py    # 按配置时间汇总并发送日报
│   │       ├── strategy/                  # 策略实现
│   │       │   ├── ETFRotationStrategyImpl.py
│   │       │   └── StrategyData.py          # StrategyData、RankedETF
│   │       ├── repository/                # 数据库访问
│   │       │   ├── AccountRepository.py
│   │       │   └── DailyResultsRepository.py
│   │       ├── service/                  # 账户与每日结果服务
│   │       │   ├── AccountService.py
│   │       │   └── DailyResultsService.py
│   │       ├── log/StrategyLogger.py      # 日志处理代码
│   │       ├── market/                    # 行情适配及数据
│   │       │   ├── MarketData.py            # MarketData、DailyClose
│   │       │   ├── MarketProvider.py
│   │       │   └── source/                  # 各行情数据源
│   │       │       ├── BaoStockDaily.py
│   │       │       └── HttpMarket.py
│   │       ├── trading/TradeExecutor.py
│   │       └── app.py
│   └── test/                              # 核心测试，不与源码包同名
│       ├── TaskSchedulerTests.py
│       ├── strategy/ETFRotationStrategyImplTests.py
│       ├── market/MarketSnapshotTests.py
│       ├── repository/AccountRepositoryTests.py
│       ├── trading/TradeExecutorTests.py
│       └── AppTests.py
├── AGENTS.md
└── README.md
```

## 快速开始

要求 Python 3.12+。以下命令均从项目根目录执行。

```bash
python -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
```

启动后端和每日调度服务（默认端口 `8081`）：

```bash
backend/.venv/bin/python backend/main.py
```

可通过 `--host`、`--port` 调整监听地址与端口。策略配置从 `backend/dev/market_trading_bot/config/*_strategy.json` 加载，修改后重启生效。

从旧版目录升级时，先停止服务，将原 `backend/data/`、`backend/logs/` 内容迁入 `backend/dev/data/`、`backend/dev/logs/`，保留账本与历史日志。配置位于 `backend/dev/market_trading_bot/config/`；这些路径不依赖启动时的工作目录。

## 配置

全局配置位于 `backend/dev/market_trading_bot/config/global.json`：

| 配置 | 用途 |
|---|---|
| `market` | 行情源、请求超时与间隔、报价最大延迟、历史回溯天数 |
| `storage.data_dir` | SQLite 账本、共享行情库与 CSV 的根目录 |
| `logging` | 日志目录、级别、保留日期数和统一输出格式 |
| `schedule.calendar_time` / `schedule.morning_notification_time` / `schedule.valuation_time` | 必填；每日准备交易日历、发送早安通知和估值的北京时间，配置示例为 `07:50` / `08:00` / `15:05` |
| `runtime.trade_timeout_seconds` | 交易执行超时阈值，默认 300 秒，仅标记异常 |
| `pushplus.token` | PushPlus 消息 Token，报告生成后直接发送 |

策略配置位于 `backend/dev/market_trading_bot/config/etf_rotation_strategy.json`：

| 配置 | 默认值 | 用途 |
|---|---|---|
| `enable` | `true`（省略时默认启用） | 是否为此策略创建 TradingTask 线程 |
| `strategy` | `etf_rotation` | 策略类型 |
| `instances` | `etf_rotation_pap`；开户资金 100,000 元；佣金率 0.02%；最低佣金 5 元；滑点 0 | 模拟账户与交易费用 |
| `parameters.etf_pool` | `518880.XSHG`、`513100.XSHG`、`159915.XSHE`、`510180.XSHG` | ETF 池 |
| `parameters.momentum_price_points` | `25` | 动量价格点数量 |
| `parameters.volatility_price_points` | `20` | 波动率价格点数量 |
| `parameters.target_annual_volatility` | `0.15` | 目标年化波动率 15% |
| `parameters.annualization_days` | `250` | 年化交易日数量 |
| `parameters.select_num` | `1` | 选择排名第一的 ETF |
| `instruments` | 每手 100 份；黄金 ETF、纳指 ETF 为 T+0，创业板 ETF、上证 180 ETF 为 T+1 | 交易单位和卖出规则 |

每日调度按北京时间执行，配置项按执行顺序如下：

| 时间 | 配置文件 | 配置项 | 用途 |
|---|---|---|---|
| `07:50` | `global.json` | `schedule.calendar_time` | 准备交易日历 |
| `08:00` | `global.json` | `schedule.morning_notification_time` | 发送早安通知；未配置时默认为 `08:00` |
| `14:30` | `etf_rotation_strategy.json` | `schedule.trade_time` | 执行模拟调仓 |
| `15:05` | `global.json` | `schedule.valuation_time` | 计算账户资产和收益 |
| `15:10` | `etf_rotation_strategy.json` | `schedule.report_time` | 发送每日收益报告 |

`initial_cash` 仅在首次开户时使用并保存到账本；后续修改配置不会改变账户基准。PushPlus Token 配置在 `global.json` 的 `pushplus.token` 中。

## 账户数据

`data/` 不作为预置目录提交，运行时按配置自动创建。每个实例的数据保存在 `backend/dev/data/<instance_id>/`：

- `ledger.sqlite3`：权威账本，保存全部运行结果、账户状态、信号、订单和成交。
- `account_trades.csv`：可重建的查看副本，仅记录发生实际成交的日期。

账户更新和当日运行结果在同一 SQLite 事务中提交。同一实例同一北京时间日期只提交一次；并发或重复运行会返回首次结果。CSV 导出失败不会回滚已提交账本，再次运行可补齐导出。

请备份整个实例目录，不要通过修改 CSV 调整账户。更换 ETF 池前必须先处理已有持仓，否则缺少持仓行情时运行会停止。

### SQLite 表和字段

每个实例的 `data/<instance_id>/ledger.sqlite3` 包含以下两张表。

`account`：账户基本信息，固定只有一条记录。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `id` | INTEGER，主键，固定为 1 | 账户记录标识 |
| `initial_cash` | TEXT，非空 | 开户资金 |
| `instance_id` | TEXT，非空，默认为空字符串 | 实例标识 |
| `strategy_id` | TEXT，非空，默认为空字符串 | 策略标识 |
| `created_at` | TEXT，非空，默认为空字符串 | 创建时间 |

`daily_results`：每个日期一行，交易结果和收盘估值以 JSON 文本保存。

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `day` | TEXT，主键 | 日期 |
| `execution_payload` | TEXT，可为空 | 当日交易结果 |
| `valuation_payload` | TEXT，可为空 | 收盘估值及账户收益 |
| `valuation_status` | TEXT，非空，默认为 `pending` | 估值状态 |
| `valuation_error` | TEXT，非空，默认为空字符串 | 估值错误信息 |
| `updated_at` | TEXT，非空，默认为空字符串 | 估值状态更新时间 |

数据目录下共享的 `benchmark.sqlite3` 包含 `closes` 表，缓存基准行情：

| 字段 | 类型与约束 | 含义 |
|---|---|---|
| `symbol` | TEXT，非空，联合主键 | 标的代码 |
| `day` | TEXT，非空，联合主键 | 行情日期 |
| `price` | TEXT，非空 | 不复权收盘价 |

`calendar_days` 表记录基准日期范围内的交易日历：`day`（TEXT，主键）为日期，`is_trading`（INTEGER，非空）为是否交易日（1 或 0）。

`baselines` 表记录基准日期：`execution_day`（TEXT，主键）为固定起始日期，`trading_day`（TEXT，非空）为该日期及之后的首个交易日。旧版按账户记录的行保留但不再使用。

基准累计收益率和每日收益率在查询时根据缓存的收盘价计算，不单独保存在表中。

### CSV 字段

| 字段 | 含义 |
|---|---|
| `date` | 交易日期 |
| `buy_etf` / `buy_quantity` / `buy_price` | 买入标的、实际数量和成交价 |
| `sell_etf` / `sell_quantity` / `sell_price` | 卖出标的、实际数量和成交价 |
| `commission` | 当次佣金合计 |
| `holding_etf` / `holding_quantity` / `holding_price` | 交易后持仓、数量和估值价 |
| `market_value` / `cash` / `total_assets` | 持仓市值、现金和总资产 |
| `initial_cash` | 实际开户资金 |
| `cumulative_pnl` | 总资产减开户资金 |
| `cumulative_return_pct` | 累计收益率，单位为百分比 |
| `net_value` | 总资产除以开户资金 |

多笔成交或持仓使用分号按顺序对齐。CSV 的资产值采用调仓时估值，且不记录无成交日期，因此不是每日净值曲线。完整明细以 SQLite 为准。

## 数据库

项目使用 SQLite。以下路径相对于 `backend/dev/`，其中 `data/` 可通过 `storage.data_dir` 配置。

### 账户账本 `data/<instance_id>/ledger.sqlite3`

每个账户实例有一个独立账本，包含以下两张表。

#### `account`

保存该账户实例的开户信息和所属策略。

| 字段 | 类型 | 含义 |
|---|---|---|
| `id` | INTEGER | 主键，固定为 `1`，每个账本只有一条账户记录 |
| `initial_cash` | TEXT | 实际开户资金，单位为元，以十进制字符串保存 |
| `instance_id` | TEXT | 账户实例标识 |
| `strategy_id` | TEXT | 所属策略标识 |
| `created_at` | TEXT | 开户时间 |

#### `daily_results`

按北京时间日期保存账户的策略执行结果和收盘估值。

| 字段 | 类型 | 含义 |
|---|---|---|
| `day` | TEXT | 主键，格式为 `YYYY-MM-DD` |
| `execution_payload` | TEXT | 策略执行结果的 JSON 文本，包括信号、订单、成交和账户状态，可空 |
| `valuation_payload` | TEXT | 收盘估值的 JSON 文本，包括持仓、资产和收益，可空 |
| `valuation_status` | TEXT | 估值状态，`pending` 待估值、`running` 估值中、`success` 成功、`failed` 失败 |
| `valuation_error` | TEXT | 估值错误信息，无错误时为空字符串 |
| `updated_at` | TEXT | 估值结果或状态最近更新时间，采用 UTC；尚未更新时为空字符串 |

### 共享行情库 `data/market.sqlite3`

所有账户共用一个行情库，其中两张表都以 `(trade_date, symbol)` 为主键。

#### `etf_daily_premiums`

按交易日和 ETF 保存用于计算日终折溢价的收盘价与官方单位净值。

| 字段 | 类型 | 含义 |
|---|---|---|
| `trade_date` | TEXT | 沪深交易日，格式为 `YYYY-MM-DD` |
| `symbol` | TEXT | ETF 代码，如 `513100.XSHG` |
| `close_price` | TEXT | 当日场内不复权收盘价，单位为元/份，以十进制字符串保存，可空 |
| `official_unit_nav` | TEXT | 同日官方人民币单位净值，单位为元/份，以十进制字符串保存，可空 |
| `status` | TEXT | 数据状态，`ready` 可计算、`pending_nav` 净值待披露、`missing_data` 数据缺失 |
| `updated_at` | TEXT | 记录最近更新时间，带时区 |

#### `etf_daily_orderbook_snapshots`

按交易日和 ETF 保存北京时间 14:30 采集的买卖各三档盘口。

| 字段 | 类型 | 含义 |
|---|---|---|
| `trade_date` | TEXT | 沪深交易日，格式为 `YYYY-MM-DD` |
| `symbol` | TEXT | ETF 代码，如 `513100.XSHG` |
| `quoted_at` | TEXT | 行情源返回的报价时间，带时区，可空 |
| `captured_at` | TEXT | 系统采集盘口的时间，带时区，可空 |
| `status` | TEXT | 采集状态，`ready` 已采集、`suspended` 停牌、`failed` 采集失败、`missed` 错过采集窗口 |
| `updated_at` | TEXT | 记录最近更新时间，带时区 |
| `bid_1_price` | TEXT | 买一价，单位为元/份，可空 |
| `bid_1_quantity` | INTEGER | 买一挂量，单位为份，可空 |
| `bid_2_price` | TEXT | 买二价，单位为元/份，可空 |
| `bid_2_quantity` | INTEGER | 买二挂量，单位为份，可空 |
| `bid_3_price` | TEXT | 买三价，单位为元/份，可空 |
| `bid_3_quantity` | INTEGER | 买三挂量，单位为份，可空 |
| `ask_1_price` | TEXT | 卖一价，单位为元/份，可空 |
| `ask_1_quantity` | INTEGER | 卖一挂量，单位为份，可空 |
| `ask_2_price` | TEXT | 卖二价，单位为元/份，可空 |
| `ask_2_quantity` | INTEGER | 卖二挂量，单位为份，可空 |
| `ask_3_price` | TEXT | 卖三价，单位为元/份，可空 |
| `ask_3_quantity` | INTEGER | 卖三挂量，单位为份，可空 |

盘口价格以十进制字符串保存。接口根据价格和挂量计算每档挂单金额及买卖两侧的三档合计。

## 日志

策略日志写入 `backend/dev/logs/<strategy>/YYYY-MM-DD.log`，默认保留最近 30 个有日志的日期；应用日志输出到控制台。两者共用 `logging` 配置中的级别、`format` 和 `date_format`，日志时间使用北京时间（Asia/Shanghai）。策略日志包含运行状态、行情区间、报价、策略排名、目标权重和模拟成交摘要，不记录 Token。

## 定时执行规则

- `TaskScheduler` 启动时立即加载当天交易日历，并按 `schedule.calendar_time` 定时确认；获取失败时重试；任务触发时若当天日历尚未准备，会先尝试准备，仍未成功则跳过。
- 交易日按策略的 `schedule.trade_time` 调仓；连续交易时段使用当日报价，其他时段使用最近已完成交易日的收盘价。休市日跳过调仓及交易执行报告。模拟成交并不代表实际可成交。
- 按 `schedule.valuation_time` 估值，交易日按各策略的 `schedule.report_time` 发送日报，休市日不发送。相同报告时间的策略合并发送；安排测试时间时应留出交易和估值的完成时间。
- 任务每天周期运行；不补执行错过的交易。重启后会补做已到时间的估值和日报。
- `enable` 默认为 `true`，设为 `false` 不安排该策略。到点为每个启用的策略账户创建独立 `TradingTask` 线程，完成后退出。
- 一个策略＋一个账户对应一个 Task；账户间独立执行，同一账户不重叠。调度器为每个 Task 构建独立策略、行情、模拟执行器及 Repository 对象，Task 不读取配置、不构建业务依赖。
- 任务状态保存在内存中，页面显示当日计划执行时间、最近执行结果和交易日判断状态；服务重启后任务状态重置。配置修改后重启生效。

交易执行依赖关系：

```text
TaskScheduler → TradingTask（绑定策略＋账户）
                    ├── Market → MarketData → Strategy → StrategyData
                    ├── TradeExecutor：纯内存模拟调仓
                    └── AccountService：账户事务与CSV导出，调用账户及每日结果 Repository
```

每日估值和日报通过 DailyResultsService 访问每日结果。

Repository 不依赖执行器。Task 在账户事务内读取最新快照、检查当日结果、调用执行器并保存；任一步失败整体回滚，保证并发防重复与资金一致性。
网页选择账户后读取对应任务状态；未指定账户查询时汇总整个策略，任一运行账户超时都会显示异常。

## 网页运行监控

Vue 3 前端 + FastAPI 后端，支持运行状态、策略与账户概览、按日期查看和刷新日志。
账户展示最近调仓估值，非实时估值；收盘日报暂未实现。

### 端口与启动

以下命令从项目根目录执行，需要 Python 3.12+、Node.js 20.19+ 或 22.12+。

首次安装：

```bash
backend/.venv/bin/python -m pip install -r backend/requirements.txt
npm ci --prefix frontend
```

开发时分别在两个终端启动：

```bash
# 后端：8081，自动注册每日任务
backend/.venv/bin/python backend/main.py

# 前端：8080，浏览器打开 http://127.0.0.1:8080
npm run dev --prefix frontend -- --port 8080 --strictPort
```

前端将 `/api` 请求代理到后端 `8081`。调度服务每 5 秒更新自身心跳；执行期间页面显示任务线程的心跳，任务结束后显示等待下次执行。任务线程在策略执行前后更新心跳，不另外创建心跳线程。
待命超过 20 秒未更新心跳判定失联；交易执行超时由 `runtime.trade_timeout_seconds` 配置，默认 300 秒。
超时只标记异常，不会强制中断或重试交易。
后端仅启动一个实例；启动后按上述定时规则自动调仓。服务正常关闭时等待正在执行的交易结束，不再启动新任务。

部署时执行 `npm run build --prefix frontend`，只需启动一个后端服务，
通过 `http://127.0.0.1:8081` 同时访问页面与 API，无需启动前端开发服务。

### Docker 部署（Azure VM）

在项目根目录执行，首次部署和更新使用同一命令：

```bash
docker compose up -d --build
docker compose ps
curl -f http://127.0.0.1:8081/api/strategies
```

镜像自动构建前端，由单个 Python 服务提供页面、API 和定时模拟交易，默认监听本机 `127.0.0.1:8081`。
使用 `deploy/nginx.conf` 配置 Nginx 转发 `8080 → 8081`；安装前备份现有站点，执行 `nginx -t` 通过后 reload。
Azure 网络安全组放行 TCP `8080` 后，访问 `http://<服务器公网IP>:8080`。

- 配置：修改 `backend/dev/market_trading_bot/config` 后，执行 `docker compose restart trading` 生效。
- 数据：账本和日志保存在命名卷，重建或停止容器均保留；`docker compose down -v` 会删除数据。已有本地账本需停服后手动迁移。
- 运维：容器以非 root 用户运行，自动重启并轮转容器日志；只运行一个实例。
- 排查：`docker compose logs --tail=100 -f trading` 查看日志，`/api/runtime` 查看调度与交易状态；容器健康检查仅验证 API 响应。
- 停止：执行 `docker compose down`。停止或更新时最多等待 2 分钟，超时会强制结束进程，宜在无交易任务运行时操作。

### 微信报告（PushPlus）

| 报告 | 北京时间 | 内容 |
|---|---|---|
| 交易执行报告 | 策略执行结束后 | 成交、持仓、执行时资产和累计收益；无成交也发送 |
| 每日收益总结 | 交易日每个策略配置的报告时间 | 汇总同一报告时间的策略账户 |

定时任务统一由外层 `TaskScheduler` 注册并管理，任务类集中在 `task/`：
`TradingTask` 执行交易，`DailyAccountSettlementTask` 按配置时间更新估值，`DailySummaryTask` 按策略配置时间只读汇总并发送。
调度器统一获取并缓存当天日历，将是否交易日、上一交易日传给日报任务；任务不重复获取日历。
报告为纯文本，由 `notification/report/` 中的 `TradeExecutionReport`、`DailyAccountReport` 生成。
累计收益曲线同时显示沪深300ETF（510300.XSHG）基准：以 2026-11-21 及之后首个交易日的 ETF 不复权收盘价为所有账户的共同起点，不包含分红；账户可能在不同时点开户或在盘中成交，比较时应注意起点不同。基准日线缓存于数据目录的 `benchmark.sqlite3`，启动后及运行期间自动回补；行情缺失时曲线断开并重试，不影响账户估值和交易。

累计收益以账本实际开户资金为基准，包含交易费用。当日收益比较上一交易日收盘资产；首次开户以开户资金为基准。
收盘快照缺失时按对应日期的历史持仓重建，不将跨日收益当作当日收益。估值使用不复权收盘价和现有模拟账本，不新增分红或份额调整处理。

估值只更新收盘字段，不覆盖交易结果。
行情未更新或交易任务仍在执行时，估值间隔 30 秒最多尝试 3 次；日报按保存的状态标注未执行、执行中或失败。非交易时段估值使用最近已完成交易日的收盘价，并在报告中显示行情时间。
未开户发送“暂无收益数据”；当天策略未完成记账时，按现有持仓估值并注明。

启动时先准备日历；已过估值时间时补估值，已过报告时间时补发当天日报，不补发历史日期；同一进程内每天执行一次，重启后可能再次发送。
配置位于 `global.json` 的 `pushplus`。消息直接发送、不保存；网络或服务端临时故障最多尝试 3 次，间隔 1、2 秒，配置错误不重试。
最终发送失败仅记录日志，不影响交易结果；超时重试可能重复送达。

### API

以下均为只读 `GET` 接口：

| 路径 | 功能 |
|---|---|
| `/api/runtime?strategy_id=etf_rotation&instance_id=etf_rotation_pap` | 后台交易线程状态、心跳、各账户当日计划执行时间与最近结果 |
| `/api/strategies` | 策略与账户实例列表 |
| `/api/accounts/{instance_id}` | 最近账户资产与持仓 |
| `/api/strategies/{strategy_id}/logs` | 日志日期列表，按日期倒序 |
| `/api/strategies/{strategy_id}/logs/{date}?offset=0` | 指定日期日志，返回内容及下一页偏移量 |

日志日期格式为 `YYYY-MM-DD`；日志按策略归档。页面为只读，交易结果通过账户与日志查看。

## 验证

```bash
PYTHONPATH=backend/dev backend/.venv/bin/python -m unittest discover -s backend/test -p '*Tests.py'
npm run build --prefix frontend
```


## 国金证券交易网关

`trading-gateway/` 提供无界面的 Node.js 交易服务，替代原导入的 Electron / React 桌面源码。
Python 可通过 `TradingGatewayClient` 调用登录、资金持仓、委托和成交查询，以及显式启用后的交易接口。
网关使用独立的 Docker Compose `gateway` profile，现有模拟策略尚未自动接入实盘交易。
部署、接口和 Python 示例见 [交易网关文档](trading-gateway/README.md)。

### 券商交易页面（8080）

`/login` 输入国金证券账号和交易密码，登录后查看券商资金、持仓并提交限价买卖委托。页面不再显示 Python 模拟账本。请求链路为：

```text
浏览器 → 8080 Nginx → trading-web 静态站点 / Node.js 网关 → 券商
```

页面和交易请求都不经过 Python。Python 模拟策略和原有 API 保持独立，本次没有更改其认证逻辑。

在根目录私密 `.env` 中设置：

```dotenv
TRADING_GATEWAY_TOKEN=至少32字符的随机密钥仅供服务间调用
TRADING_BROWSER_ORIGIN=http://172.174.114.133:8080
TRADING_GATEWAY_ALLOW_WRITES=false
```

`TRADING_BROWSER_ORIGIN` 必须与浏览器地址栏的协议、主机和端口一致。Token 不进入前端，浏览器只使用券商登录后签发的 HttpOnly、SameSite=Strict Cookie，8 小时过期；刷新页面保留登录，退出或网关重启后需要重新登录。会话仅存在 Node.js 内存，不引入数据库、Redis 或 JWT。当前一个网关实例支持一个活动券商账户；原浏览器可重新登录并更换会话。其他浏览器需先在原浏览器退出或等待会话到期，避免匿名登录尝试断开当前账户。

```bash
docker compose --profile gateway up -d --build trading-gateway trading-web
```

`trading-web` 默认绑定本机 `127.0.0.1:8082`，网关绑定本机 `127.0.0.1:8090`；宿主机 Nginx 使用 `deploy/nginx.conf` 在 8080 转发至 8082。备份现有配置，执行 `nginx -t` 通过后 reload，再访问 `http://172.174.114.133:8080/login`。不再把公网 8080 转发至 Python 8081。仅启动 `trading` 服务不会提供完整的券商页面请求链路。

本地开发：设置 `TRADING_BROWSER_ORIGIN=http://127.0.0.1:8080` 启动 Node.js 网关，再执行 `npm run dev --prefix frontend`；Vite 将 `/browser/` 代理到 8090，无需启动 Python。

交易默认禁用，需将 `TRADING_GATEWAY_ALLOW_WRITES=true` 并重建服务才可提交真实委托。页面先查询证券股东账户和可买卖数量，再要求用户确认证券、方向、限价与数量。受理不代表成交；页面提供当日委托查询。请求超时或断连时不自动重试，并在当前标签页保存未确认请求编号，刷新后仍阻止新委托，须先核对结果。

按当前需求使用 HTTP，账号密码和 Cookie 在网络中未加密；改用 HTTPS 后，配置对应的 HTTPS origin，网关会自动为 Cookie 添加 Secure 属性。
