# market-trading-bot

ETF 动量轮动程序，支持定时模拟调仓，以及独立的券商登录、持仓查看和买卖页面。模拟账户使用 SQLite 原子记账，并导出账户交易汇总 CSV。

交易流程使用 MarketProvider 获取行情：日线优先 BaoStock，失败时使用腾讯；盘中报价优先腾讯，失败时使用新浪。收盘估值使用不复权价格。

当前实现 `etf_rotation` 策略和 `pap` 模拟模式，支持定时调仓、估值和推送。

## 服务与部署

**监控首页和开盘集合竞价研究页通过 `/api/*` 请求 Python，券商交易页通过 `/browser/*` 请求 Node.js。三个服务都使用 Docker；对外的8080入口由宿主机Nginx提供。**

| Docker 服务 | 职责 | 默认宿主机端口 |
|---|---|---|
| `trading-web` | 前端页面及交易请求转发 | `127.0.0.1:8090` |
| `trading-gateway` | Node.js HTTP 接口：券商登录、资金持仓、买卖 | `127.0.0.1:8092` |
| `trading` | Python 模拟策略、定时任务及只读 API，独立运行 | `127.0.0.1:8091` |

```text
浏览器 → 宿主机 Nginx :8080 → 前端容器 :8090
                              ├─ 页面：直接返回
                              ├─ /api/* → Python 容器 :8091 → 监控与复盘
                              └─ /browser/* → Node.js 容器 :8092 → 券商

Python 容器 :8091：运行模拟策略、行情监控和开盘集合竞价研究调度
```

### 启动

1. 在项目根目录私密 `.env` 中配置：

   ```dotenv
   TRADING_GATEWAY_TOKEN=替换为至少32字符的随机密钥
   TRADING_BROWSER_ORIGIN=http://172.174.114.133:8080
   TRADING_GATEWAY_ALLOW_WRITES=false
   ```

   Origin 必须与浏览器访问地址一致；Token 仅供服务间调用，不进入前端。默认只允许查询，设为 `true` 并更新容器后才允许真实买卖。

2. 启动全部三个容器：

   ```bash
   docker compose --profile gateway up -d --build
   ```

   仅需券商交易页面时，在命令末尾加 `trading-gateway trading-web` 即可，无需启动 Python。

3. 宿主机 Nginx 使用 [deploy/nginx.conf](deploy/nginx.conf) 将 8080 转发到 8090，备份旧配置、通过 `nginx -t` 后 reload；服务器放行 TCP 8080，然后访问 **http://172.174.114.133:8080/login**。

登录填写**券商账号和交易密码**。HttpOnly Cookie 会话支持页面刷新，8 小时过期；退出或 Node.js 重启后需重新登录。一个网关实例只支持一个活动账户。当前使用 HTTP，密码和 Cookie 在网络中未加密。

查询运行状态与日志：`docker compose --profile gateway ps`、`docker compose --profile gateway logs --tail=100`。网关接口、会话限制与本地运行详见 [交易网关文档](trading-gateway/README.md)。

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
├── frontend/                              # 券商交易前端，开发端口8090
├── trading-gateway/                       # Node.js 券商 HTTP 网关，端口8092
├── backend/
│   ├── main.py                            # 后端启动入口，默认端口8091
│   ├── requirements.txt
│   ├── dev/                               # 后端源码和运行资源，生产环境同样使用
│   │   ├── logs/                          # 运行日志，启动后生成
│   │   └── market_trading_bot/
│   │       ├── config/                    # 全局与策略配置
│   │       ├── TaskScheduler.py           # 交易日判断与任务调度
│   │       ├── task/                      # 调度器管理的一次性任务
│   │       │   ├── TradingTask.py          # 单次策略执行及状态更新
│   │       │   ├── DailyAccountSettlementTask.py  # 按配置时间更新估值
│   │       │   ├── DailySummaryTask.py    # 按配置时间汇总并发送日报
│   │       │   └── OpeningAuctionTask.py  # 统一注册晚间复盘、早盘 V1/V2 竞价与 T+3 回填定时任务
│   │       ├── strategy/                  # 策略实现
│   │       │   ├── etf_rotation/
│   │       │   │   ├── ETFRotationStrategy.py
│   │       │   │   └── StrategyData.py      # StrategyData、RankedETF
│   │       │   └── opening_auction/
│   │       │       ├── FuyaoMcpClient.py
│   │       │       ├── EveningMarketSummary.py
│   │       │       ├── EveningScoringEngine.py
│   │       │       ├── EveningReport.py
│   │       │       ├── OpeningAuctionStrategy_v1.py
│   │       │       ├── OpeningAuctionStrategy_v2.py
│   │       │       └── prompt/
│   │       │           ├── opening-auction-prompt.md
│   │       │           └── evening-summary-prompt.md
│   │       ├── repository/                # 数据库访问
│   │       │   ├── AccountRepository.py
│   │       │   ├── DailyResultsRepository.py
│   │       │   └── OpeningAuctionRepository.py
│   │       ├── service/                  # 账户与每日结果服务
│   │       │   ├── AccountService.py
│   │       │   ├── DailyResultsService.py
│   │       │   └── OpeningAuctionService.py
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
│       ├── strategy/etf_rotation/ETFRotationStrategyTests.py
│       ├── strategy/opening_auction/       # 集合竞价规则和流程测试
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

启动后端和每日调度服务（默认端口 `8091`）：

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
- 任务状态保存在内存中，可通过 Python API 查询当日计划执行时间、最近执行结果和交易日判断状态；服务重启后任务状态重置。配置修改后重启生效。

交易执行依赖关系：

```text
TaskScheduler → TradingTask（绑定策略＋账户）
                    ├── Market → MarketData → Strategy → StrategyData
                    ├── TradeExecutor：纯内存模拟调仓
                    └── AccountService：账户事务与CSV导出，调用账户及每日结果 Repository
```

每日估值和日报通过 DailyResultsService 访问每日结果。

Repository 不依赖执行器。Task 在账户事务内读取最新快照、检查当日结果、调用执行器并保存；任一步失败整体回滚，保证并发防重复与资金一致性。
Python 状态接口支持按账户查询；未指定账户时汇总整个策略，任一运行账户超时都会返回异常状态。

## Python 模拟策略服务

FastAPI 提供模拟账户、运行状态和策略日志查询；与上方券商交易页面独立。账户接口返回最近一次调仓快照，非实时估值。

### Python 模拟策略独立运行

需要 Python 3.12+，从项目根目录执行：

```bash
backend/.venv/bin/python -m pip install -r backend/requirements.txt
backend/.venv/bin/python backend/main.py
```

Python 默认监听 `127.0.0.1:8091`，自动注册每日模拟任务。Docker 部署见上方“服务与部署”；券商交易页面不使用 Python 提供页面或转发交易请求。

- 修改策略配置后执行 `docker compose restart trading`。
- 账本和日志保存在命名卷；`docker compose down -v` 会删除数据。
- `/api/runtime` 查询调度状态，`docker compose logs --tail=100 -f trading` 查看日志。
- 只运行一个策略服务实例；停止时最多等待 2 分钟让在途任务结束。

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

日志日期格式为 `YYYY-MM-DD`；日志按策略归档。这些是 Python 模拟策略的只读接口，当前券商交易页面不调用它们。

## 验证

```bash
PYTHONPATH=backend/dev backend/.venv/bin/python -m unittest discover -s backend/test -p '*Tests.py'
npm run build --prefix frontend
```


## 国金证券交易网关

`trading-gateway/` 是独立 Node.js HTTP 服务，保留券商交易核心，移除原 Electron / React 桌面层。网页直接接入该服务；Python 也可通过 `TradingGatewayClient` 单独调用，但当前模拟策略未接入实盘。接口与开发说明见 [交易网关文档](trading-gateway/README.md)。

### 页面入口

- `/`：原有只读监控页面，无需登录，通过 `/api/*` 读取 Python 监控接口。
- `/login`：居中放大的交易登录卡片。
- `/trading`：登录后的券商交易台，通过 `/browser/*` 直连 Node.js 网关。

监控和交易页面按路径分别加载组件与样式，登录和退出均不会替换监控首页。

## 开盘集合竞价策略

策略按交易日闭环运行（均使用北京时间），当前以**晚间量化复盘 + 次日观察跟踪**为主（仅输出报告与观察池，不触发自动下单），整体分为 5 步：

1. **采集盘后行情数据（交易日 23:00）**
   - 从**同花顺金融数据 MCP**采集当日全市场数据，包括：主要指数日线、全市场涨跌与成交快照、涨停/跌停/炸板池、涨停连板统计、热股榜、龙虎榜、重点/严重异动监控、个股异动原因、同花顺概念板块归属与成分股、板块及候选股近 20–60 日历史日线，并补齐候选股换手率。
   - 按实际交易日落盘归档，作为后续评分与复盘的唯一事实来源。

2. **规则量化评分与分层筛选**
   - 基于步骤 1 存储的数据，按固定规则完成三层量化打分（不依赖主观猜测，缺失数据不补零）：
     - **市场情绪与仓位总闸门（0–100 分）**：综合涨停家数、炸板率、昨日涨停溢价、连板高度与大盘强弱，划分 5 档情绪并给出全局仓位建议（`0–20 冰点 20%`、`20–45 修复 60%`、`45–75 正常 100%`、`75–90 高潮 60%`、`90–100 过热 30%`）。
     - **概念板块结构质量（0–100 分）**：从梯队完整度、涨停与跟风强度、龙头辨识度、量能占比评估板块强度，划分 4 档（`顶级主线` / `优质支线` / `普通热点` / `偏弱观察`）。
     - **涨停池单标的打分（0–100 分）**：按封板质量、连板位置、换手量能、催化绑定（概念板块 + 异动原因，新闻事件库后续接入）、筹码股性打分，并执行硬风控（ST / 未开板新股 / 严重异动直接排除，重点监控降级），输出 **A 类优先 / B 类观察 / C 类排除**。
   - 自动组装两层**「明日跟踪观察池」**：外层按 `≥50` 分概念板块排序，内层仅保留各板块下的 A / B 类标的及次日早盘验证要点。

3. **AI 解读并生成晚间观察报告**
   - 将步骤 1–2 的事实摘要与量化评分交给 Codex 解读，固定输出 6 段结构化报告：**大盘概览、市场情绪、题材与梯队、明日跟踪观察池、风险与缺失数据、次日待验证假设**。
   - AI 仅负责归纳和解释，无权改动任何统计数字、评分或档位。

4. **前端可视化展示（`/opening-auction`）**
   - **全局情绪走势与仓位建议**：位于页面顶部，以时间为横轴、情绪分为纵轴展示历史走势，并醒目提示当前档位与建议仓位（不随下方复盘日期切换而变化）。
   - **单日复盘详情**：支持按交易日查看大盘概览、明日跟踪观察池（按板块分组）、概念板块质量榜、A/B/C 候选池明细与晚间观察报告，也可切换至“次日竞价配对”。

5. **次日早盘验证与 T+3 表现跟踪**
   - **T 至 T+3 跟踪**：对每日产出的 A / B 类标的自动建立跟踪记录，收盘后（15:15）自动补齐后续 3 个交易日的开盘价与收盘价，用于检验评分有效性。
   - **次日 09:25 早盘竞价（下一阶段）**：待新闻事件库与早盘竞价筛选规则接入后，在 09:25–09:30 窗口结合竞价强弱完成最终选股。

> 配置与接口说明：数据源密钥通过环境变量 `HITHINK_FINANCE_API_KEY` 配置，调度时间位于 `config/global.json` 的 `opening_auction` 配置项（默认 `evening_summary_time=23:00`、`opening_auction_time=09:25`、`opening_auction_deadline=09:30`）；MCP 能力详见 [MCP 使用说明](backend/dev/market_trading_bot/strategy/opening_auction/prompt/opening-auction-prompt.md)。只读查询接口包括 `/api/opening-auction/sentiment-history`（全局情绪历史与仓位建议）、`/api/opening-auction/evening-summary?day=YYYY-MM-DD` 与 `/api/opening-auction/daily-records/{kind}/{day}`。


### 资料归档与价格跟踪

资料按**实际行情发生日期**（`trade_date`）建目录归档，每个阶段独立落盘、互不覆盖：

```text
data/opening_auction/
├── opening_auction.sqlite3
├── 2026-12-04/                      # 实际行情日期（如周五）
│   ├── 2026-12-04_evening_raw.json  # 晚间完整 MCP 原始响应
│   ├── 2026-12-04_evening_facts.md  # Python 聚合的晚间事实摘要（传给 Codex）
│   └── 2026-12-04_evening_report.md # Codex 晚间复盘报告（正文 + 结构化结果）
└── 2026-12-07/                      # 实际行情日期（如周一）
    ├── 2026-12-07_auction_raw.json  # 早盘集合竞价 MCP 原始响应
    └── 2026-12-07_auction_report.md # 早盘集合竞价选股报告（选股规则接入后生成）
```

`evening_raw.json` 保留晚间完整 MCP 响应；`evening_facts.md` 保存 Python 聚合的事实摘要、工具参数和请求标识；Codex 读取已落盘的 `evening_facts.md`，Python 校验输出后将正文、结构化章节、Prompt 版本和输入 SHA-256 保存到 `evening_report.md`。

指数涨跌幅由指定交易日及上一交易日收盘计算，涨跌家数和成交额仅使用完整、同日快照中的有效成交记录。炸板率口径为炸板池家数除以涨停池和炸板池的去重并集家数；空分母不计算。过期、缺失和不完整来源显示为缺失，不补零，不由 AI 猜测。

`service/OpeningAuctionService.py` 统一负责执行和查询；`repository/OpeningAuctionRepository.py` 统一负责数据库及文件读写。SQLite 的 `daily_records` 表保存执行状态、数据日期、文件路径、前序关联和结构化观察/选股名单，不重复保存原始数据与分析正文；`stock_performance` 按入选日期、证券代码、T 至 T+3 交易日偏移保存开盘价和收盘价。

每个入选标的预建 T 至 T+3 四条跟踪记录，缺失价格保持为空；每日15:15通过 MCP 不复权日线补齐已完成交易日价格，晚启动时补做。停牌或缺数据不会填成零，也不会超出 T+3。当前晚间报告不提供选股结果，也不自动买卖，因此尚不会产生实际选股跟踪记录。

### Codex 晚间报告运行配置

Python 使用 `subprocess` 调用 `codex exec`，通过标准输入传入保存的 `evening_facts.md`，使用临时工作目录、只读沙箱、独立会话和 JSON Schema。报告限时生成，超时终止整个子进程组；不向网页或数据库暴露 CLI 诊断原文，仅在服务端日志记录脱敏后的错误类型与退出码。每份报告保留输入摘要哈希和 Prompt 版本。模型输出不能覆盖统计或决策字段。

`opening_auction.codex` 配置项：`model`（空字符串使用 CLI 默认模型）、`timeout_seconds`（默认 300）。晚间报告固定调用 PATH 中的 `codex`，整体策略开关仍使用 `opening_auction.enabled`。本机运行需先在同一运行用户下安装 Codex CLI 并完成 `codex login`，用 `codex login status` 检查登录。生成使用账号对应的 Codex 额度，并非本地离线推理。

Codex CLI 是运行环境的前置依赖。已在运行 Python 调度的同一环境、同一用户下安装并登录时，直接复用现有安装即可。启动前确认：

```bash
codex --version
codex login status
```

首次使用时，按 [Codex CLI 官方说明](https://learn.chatgpt.com/docs/non-interactive-mode)安装并执行 `codex login`。Python 固定从 PATH 查找 `codex`，无需在项目中配置安装路径。

**Docker 是独立运行环境。** 宿主机安装并登录 Codex，并不意味着容器中可用。使用 Docker 生成报告时，需要自行在容器运行环境提供 Codex CLI、配置 PATH，并为运行 Python 的用户提供可用登录（例如准备自定义基础镜像，或挂载同架构 Linux 原生程序与登录目录）。配置后检查：

```bash
docker compose exec trading codex --version
docker compose exec trading codex login status
```

默认 Docker 镜像仅提供 Python 服务和前端，Codex 由部署环境准备；CLI 尚未配置时仍会采集行情和保存统计，报告处于等待生成状态。

缺少 CLI 时记录 `awaiting_analysis`，生成超时、未登录或输出不合格时记录 `analysis_failed`，服务中途重启时标记为 `interrupted`。统计摘要与原始响应均会保留，页面继续显示统计。

服务部署或重启时会自动检查**最新一个应出晚间报告的交易日**（交易日 23:00 之后为当天，否则为上一交易日）：若尚无记录则自动补采行情并生成报告；若已有事实摘要但报告未成功（`analysis_failed`、`awaiting_analysis`、`interrupted`），则直接基于已有摘要补生成报告，不重复采集 MCP、也不覆盖已成功的报告。不再提供单独的手动命令行脚本。

### 在宿主机生成 Codex 晚间报告

容器通过内部 HTTP 服务调用宿主机已经登录的 Codex，登录凭据不挂载到容器。
宿主机和容器必须配置同一个随机 `CODEX_REPORT_TOKEN`，请通过权限为 600 的环境文件注入，勿提交到仓库。

在宿主机以已完成 `codex login` 的普通用户运行（使用安装了 backend/requirements.txt 的 Python 环境）：

```bash
export PYTHONPATH="$PWD/backend/dev"
# 先载入 CODEX_REPORT_TOKEN；宿主机进程不要设置 CODEX_REPORT_URL。
python -m uvicorn market_trading_bot.notification.CodexReportServer:create_app \
  --factory --host 172.17.0.1 --port 8093 --workers 1
```

`172.17.0.1` 是常见的 Docker 默认 bridge 地址，实际地址请用
`docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'` 查询。
只监听该内部地址，主机防火墙仅允许应用容器网络访问 8093，不添加公网反向代理。
长期运行请将上述命令交给宿主机进程管理器，配置用户 PATH 中的 Codex 路径与同一令牌。
可在宿主机设置 `CODEX_REPORT_MODEL` 和 `CODEX_REPORT_TIMEOUT`（默认 300 秒）；容器报告超时应不小于此值。

容器端使用 Compose 覆盖文件，运行前在其环境中载入相同令牌：

```bash
docker compose -f compose.yaml -f deploy/compose.codex-host.yaml up -d --build trading
```

服务仅接受固定的 `/report` 请求，包含 `day` 和 `raw_markdown`，不接受命令、路径或模型参数。
鉴权失败返回 401，输入或输出格式错误返回 422，执行失败返回 502，服务忙或缺少 CLI 返回 503，生成超时返回 504。
容器再次验证六节报告结构后保存结果。未配置 `CODEX_REPORT_URL` 时仍支持直接调用本机 CLI。

旧版 `evening-facts-v1` 的失败报告在重试时自动从原始 JSON 归档重算摘要和评分，
不重复采集行情；历史股票池按照查询日期校验，实时快照仍需同日数据。
缺失行情继续显示为空，不补零、不将实时快照当作历史数据。指数接口采集失败仍需单独检查。
