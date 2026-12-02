# 国金证券交易网关

无界面的 Node.js / TypeScript 服务，复用国金证券 TCP/TLS 交易核心，通过 HTTP JSON 接口供 Python 调用。
原 `trading-api-source-1.0.0/` 已重命名为 `trading-gateway/`，Electron、React、桌面 IPC、桌面打包和 UI 专用模块均已移除。
Vue 交易页面通过同源代理直连 Node.js，Python 模拟策略继续独立运行；模拟执行器不参与网页实盘委托。

## 架构

```text
Python TradingGatewayClient
    → HTTP + Bearer Token
    → Node HTTP 网关（鉴权、参数校验、会话互斥、超时、统一错误）
    → TradingApi / BrokerService（业务与会话、请求去重）
    → 国金协议适配器 → TCP/TLS → 国金证券
```

一个服务实例只有一个活动证券账户。所有调用方共用该账户；`sessionId` 是券商会话标识，不是访问凭据。
多账户请部署独立网关、Token 和设备数据目录。重连会产生新 `sessionId`，调用方通过 `GET /v1/status` 重新确认会话；旧会话请求返回错误，不自动重放交易。

## 本机运行

要求 Node.js `^22.15.0 || >=23.10.0`、pnpm 11。

```bash
cd trading-gateway
pnpm install --frozen-lockfile --ignore-scripts
pnpm typecheck
pnpm test
pnpm build
cp .env.example .env
chmod 600 .env
# 编辑 .env，为 TRADING_GATEWAY_TOKEN 填写至少 32 个字符的随机值。
node --env-file=.env out/gateway/http/index.js
```

Token 可使用 `python -c 'import secrets; print(secrets.token_hex(32))'` 在本机生成。
凭据不写进源码，网关也不把证券账号密码保存到磁盘。登录后密码由交易核心保存在内存中供会话恢复使用，退出后释放引用。

| 环境变量 | 默认值 | 用途 |
|---|---|---|
| `TRADING_GATEWAY_TOKEN` | 无，必填 | 至少 32 个字符的共享访问密钥 |
| `TRADING_GATEWAY_HOST` | `127.0.0.1` | 监听地址 |
| `TRADING_GATEWAY_PORT` | `8092` | 监听端口 |
| `TRADING_GATEWAY_ALLOW_WRITES` | `false` | `true` 时允许委托、撤单和银证转账 |
| `TRADING_API_DATA_DIR` | `~/.trading-api` 等平台配置目录 | 持久保存设备标识；不保存证券密码或交易账本 |

`pnpm start` 和 `pnpm dev` 使用已有环境变量，分别运行构建产物和源码。
`pnpm build:core` 仍可生成独立 ESM 核心包 `out/core`，运行时仅依赖 `zod`。

## Docker Compose

在仓库根目录的私密 `.env` 或进程环境中设置同一组 Token 和写操作开关，然后执行：

```bash
docker compose --profile gateway up -d --build trading-gateway
docker compose --profile gateway ps
```

网关是可选的 `gateway` profile，独立镜像和设备数据卷，默认只映射本机 `127.0.0.1:8092`。
Compose 从仓库根目录读取 `.env`，不会自动读取 `trading-gateway/.env`。
容器内其他服务可使用 `http://trading-gateway:8092`。跨主机调用时通过受控网络及 TLS 反向代理提供连接；不直接公开明文 HTTP 交易端口。

## HTTP 接口

除 `GET /health` 外，所有接口都要求 `Authorization: Bearer <TRADING_GATEWAY_TOKEN>`。
`POST` 使用 `Content-Type: application/json`，请求体上限 64 KiB。
成功返回 `{ "ok": true, "data": ..., "instanceId": "..." }`。
失败返回 `{ "ok": false, "error": { "code": "...", "requestId": "..." }, "instanceId": "..." }`。
`instanceId` 每次服务启动都会变化；业务响应、会话标识及交易状态不跨进程持久化。
原始异常及请求体不会输出到日志或错误响应。

| 路径 | 用途与请求体 |
|---|---|
| `GET /health` | 进程存活检查，不表示已登录或券商连接正常 |
| `GET /v1/status` | 当前账户会话状态、`sessionId` 和能力 |
| `POST /v1/login` | `{ "credentials": { "account": "...", "password": "..." }, "idleLockEnabled": true }` |
| `POST /v1/logout` | `{ "sessionId": "..." }`，退出并断连 |
| `POST /v1/funds` | `{ "sessionId": "..." }`，资金 |
| `POST /v1/positions` | `{ "sessionId": "..." }`，持仓 |
| `POST /v1/holdings` | `{ "sessionId": "..." }`，完整持仓快照 |
| `POST /v1/positionSummary` | `{ "sessionId": "...", "queryId": "UUID" }`，盈亏汇总 |
| `POST /v1/shareholders` | 同上，股东账户 |
| `POST /v1/orderAccounts` | 加 `stockCode`，选择证券市场及股东账户 |
| `POST /v1/capacity` | 查询可买卖数量和交易规则 |
| `POST /v1/orders` | `{ "sessionId": "...", "queryId": "UUID" }`，当日委托与成交量 |
| `POST /v1/records` | 分页流水，传 `sessionId`、`queryId`、`scope`、`cursor` |
| `POST /v1/bankCards` | `{ "sessionId": "...", "queryId": "UUID" }`，绑定银行 |
| `POST /v1/bankFunds`、`bankBalance` | 银行维度资金或余额查询，具体参数见契约 |
| `POST /v1/submitOrder` | 限价委托，需开启写操作 |
| `POST /v1/cancelOrder`、`cancelOrders` | 单笔或批量撤单，需开启写操作 |
| `POST /v1/bankTransfer` | 银证转账，需开启写操作 |

资金、价格和数量沿用核心接口的十进制字符串，Python 需要计算时使用 `Decimal`，避免转成浮点数。
交易参数完整格式以 `src/shared/contracts/broker-trading.ts`、`broker-query.ts` 中的 Zod 契约为准。
目前没有 WebSocket / SSE 成交订阅接口；Python 可查询 `orders` 或 `records` 核对委托和成交，Node 核心仍保留原有成交监听能力。

## Python 调用

仓库内客户端位于 `backend/dev/market_trading_bot/trading/TradingGatewayClient.py`，仅使用 Python 标准库。
从仓库根目录设置 `PYTHONPATH=backend/dev` 后运行：

```python
import os
import uuid

from market_trading_bot.trading.TradingGatewayClient import TradingGatewayClient

client = TradingGatewayClient(
    os.environ.get("TRADING_GATEWAY_URL", "http://127.0.0.1:8092"),
    os.environ["TRADING_GATEWAY_TOKEN"],
)
status = client.login(os.environ["GUOJIN_ACCOUNT"], os.environ["GUOJIN_PASSWORD"])
session_id = status["sessionId"]
try:
    funds = client.query("funds", session_id)
    positions = client.query("positions", session_id)
    orders = client.query("orders", session_id, queryId=str(uuid.uuid4()))
finally:
    client.logout(session_id)
```

常驻策略应启动时登录一次并复用会话，不要为每次查询重复登录或登出。
`client.execute(action, payload)` 可调用写接口，调用方必须自行生成并保存 `clientRequestId`，参数仍需 `confirmed: true`。
客户端不自动重试，不跟随 HTTP 重定向，也不使用环境 HTTP 代理，避免转发账户密码和 Token。

## 并发、超时与委托结果

- 默认请求期限 60 秒；Python 客户端默认等待 70 秒。网关最多同时保留 64 个业务请求。
- 登录和退出互斥；存在在途操作时返回 `409 SESSION_BUSY`，防止账户切换打断交易。
- `accepted` 只表示券商受理，是否成交以委托、成交查询为准。
- HTTP 超时、断连或写请求异常时，结果可能是 `unknown`，不能据此认定未下单。
- 同一进程和会话中，同一笔重试必须保留原 `clientRequestId` 及原参数。写请求不会因 HTTP 断开而取消已发出的柜台操作，核心会保留原操作及回执。
- 去重记录在内存中；服务重启、退出登录或会话变化后，必须先向券商对账，不能把重发视为安全。本次没有新增持久化委托账本或自动交易调度。
- Token 有权访问该实例的完整账户接口；当前不是多用户权限系统。

测试使用内存券商，不会登录真实账户或提交真实交易。

## 浏览器会话

设置 `TRADING_BROWSER_ORIGIN` 为页面的完整 origin，例如 `http://172.174.114.133:8080`。未配置时浏览器接口关闭。现有 `/v1/*` 接口仍只接受 Bearer Token，浏览器使用独立 `/browser/v1/*` 路径：

- `POST /browser/v1/login`：同样传 `credentials`，不需要共享 Token。券商登录成功后签发随机令牌 Cookie。
- `GET /browser/v1/status`：检查 Cookie、过期时间及其绑定的券商 sessionId，并返回 `allowWrites`。不允许借用其他调用方的现成会话。
- 查询和下单：在前述接口路径增加 `/browser` 前缀，支持 `funds`、`positions`、`orderAccounts`、`capacity`、`orders`、`submitOrder` 和 `logout`。
- 所有浏览器 POST（含登录）必须提供与配置完全一致的 Origin 和 JSON 请求体，跨站请求被拒绝。登录每实例每分钟最多 10 次尝试。
- Cookie 为 HttpOnly、SameSite=Strict、Path=/browser/，固定 8 小时有效。退出时同时清 Cookie 和券商会话；服务重启、券商 sessionId 改变后 Cookie 失效。HTTPS origin 自动启用 Secure。
- 一个实例只有一个浏览器会话。持有效 Cookie 的浏览器可重新登录并替换旧 Cookie；其他浏览器在已有活动账户时会收到 ACCOUNT_IN_USE，不能通过错误密码尝试断开当前账户。需原浏览器退出或等会话到期。原有 Bearer 调用成功登录或退出也会清除浏览器会话。会话到期后的下一次浏览器请求会在所有在途操作结束后退出其所属券商账户，不取消在途委托，也不退出其他服务间调用方的账户。

共享 Token 不进入前端。浏览器刷新使用 Cookie 恢复登录；前端只把未确定委托的请求编号保存在 sessionStorage，不保存账号密码或访问令牌。HTTP 传输不加密，公网实际使用需理解这一限制。部署见根目录 README 和 `deploy/frontend.Dockerfile`。
