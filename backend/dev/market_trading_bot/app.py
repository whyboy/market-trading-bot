"""只读监控 API 与构建后的前端页面。"""
import json
import os
import re
from asyncio import to_thread
from contextlib import asynccontextmanager
from datetime import date, datetime
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from market_trading_bot.Authentication import Authentication
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.service.AccountService import AccountService
from market_trading_bot.service.BenchmarkService import BenchmarkService
from market_trading_bot.service.DailyResultsService import DailyResultsService
from market_trading_bot.service.ETFPremiumService import ETFPremiumService
from market_trading_bot.TaskScheduler import TaskScheduler
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


@asynccontextmanager
async def lifespan(application: FastAPI):
    """随应用启动调度器，退出时等待任务结束并释放资源。"""
    scheduler = TaskScheduler(ROOT)
    scheduler.start()
    application.state.scheduler = scheduler
    try:
        yield
    finally:
        await to_thread(scheduler.stop)
        application.state.scheduler = None


app = FastAPI(title='交易程序监控', docs_url=None, redoc_url=None, lifespan=lifespan)


authentication = Authentication()


@app.middleware('http')
async def authenticate(request: Request, call_next):
    path = request.url.path
    if path.startswith('/api/') and path not in {'/api/auth/login', '/api/auth/session', '/api/health'}:
        if not authentication.valid(request.cookies.get(authentication.cookie_name)):
            return JSONResponse({'detail': '请先登录'}, status_code=401, headers={'Cache-Control': 'no-store'})
    response = await call_next(request)
    if path.startswith('/api/'):
        response.headers['Cache-Control'] = 'no-store'
    return response


@app.get('/api/health')
def health():
    return {'status': 'ok'}


@app.get('/api/auth/session')
def session(request: Request):
    return {'authenticated': authentication.valid(request.cookies.get(authentication.cookie_name)),
            'configured': authentication.configured()}


@app.post('/api/auth/login')
async def login(request: Request, response: Response):
    if not authentication.configured():
        raise HTTPException(503, '请先配置管理员环境变量 TRADING_ADMIN_USER 和 TRADING_ADMIN_PASSWORD')
    try:
        payload = await request.json()
    except ValueError:
        raise HTTPException(400, '登录信息格式错误')
    if not isinstance(payload, dict) or not all(isinstance(payload.get(key), str) for key in ('username', 'password')):
        raise HTTPException(400, '请输入用户名和密码')
    if not authentication.login(payload['username'], payload['password']):
        raise HTTPException(401, '用户名或密码错误')
    response.set_cookie(authentication.cookie_name, authentication.issue(), max_age=authentication.lifetime,
                        httponly=True, samesite='strict', secure=request.url.scheme == 'https')
    return {'authenticated': True}


@app.post('/api/auth/logout')
def logout(response: Response):
    response.delete_cookie(authentication.cookie_name)
    return {'authenticated': False}


@app.get('/api/runtime')
def runtime(strategy_id: str | None = None, instance_id: str | None = None):
    """查询策略或账户状态；未指定策略时使用第一个策略。"""
    configs = load_strategies()
    if not configs:
        return {'state': 'unknown', 'online': False}
    config = get_strategy(strategy_id, configs) if strategy_id else configs[0]
    strategy_id = config['strategy']
    if not config.get('enable', True):
        return {'strategy': strategy_id, 'state': 'disabled', 'online': False}
    if instance_id and not any(item['id'] == instance_id for item in config.get('instances', [])):
        raise HTTPException(404, '账户不属于所选策略')
    scheduler = getattr(app.state, 'scheduler', None) or TaskScheduler(ROOT)
    return scheduler.get_status(strategy_id, instance_id)


@app.get('/api/strategies')
def list_strategies():
    return [{'id': item['strategy'], 'enable': item.get('enable', True), 'instances': [
        {'id': instance['id'], 'mode': instance['mode'], 'enabled': instance['enabled']}
        for instance in item.get('instances', [])]} for item in load_strategies()]


@app.get('/api/accounts/{instance_id}')
def account(instance_id: str):
    """只读查询账户最近交易资产；未开户返回 initialized=False。"""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', instance_id):
        raise HTTPException(404, '账户不存在')
    if not any(instance['id'] == instance_id for item in load_strategies() for instance in item.get('instances', [])):
        raise HTTPException(404, '账户不存在')
    return AccountService.get_latest_account(ROOT / load_settings()['storage']['data_dir'], instance_id)


@app.get('/api/accounts/{instance_id}/fills')
def account_fills(instance_id: str, offset: int = Query(0, ge=0)):
    """只读查询账户最近的模拟成交记录。"""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', instance_id):
        raise HTTPException(404, '账户不存在')
    if not any(instance['id'] == instance_id for item in load_strategies() for instance in item.get('instances', [])):
        raise HTTPException(404, '账户不存在')
    return AccountService.get_recent_fills(ROOT / load_settings()['storage']['data_dir'], instance_id, offset=offset)


@app.get('/api/accounts/{instance_id}/valuations')
def account_valuations(instance_id: str):
    """只读查询已保存的每日收盘估值。"""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', instance_id):
        raise HTTPException(404, '账户不存在')
    if not any(instance['id'] == instance_id for item in load_strategies() for instance in item.get('instances', [])):
        raise HTTPException(404, '账户不存在')
    return AccountService.get_valuations(ROOT / load_settings()['storage']['data_dir'], instance_id)


@app.get('/api/accounts/{instance_id}/return-comparison')
def account_return_comparison(instance_id: str):
    """读取账户收益及共享基准缓存。"""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', instance_id):
        raise HTTPException(404, '账户不存在')
    if not any(instance['id'] == instance_id for item in load_strategies() for instance in item.get('instances', [])):
        raise HTTPException(404, '账户不存在')
    settings = load_settings()
    return BenchmarkService(ROOT / settings['storage']['data_dir'], settings).comparison(instance_id)


@app.get('/api/accounts/{instance_id}/daily-results')
def account_daily_results(instance_id: str):
    """只读查询账户每日交易和估值记录。"""
    if not re.fullmatch(r'[A-Za-z0-9_-]+', instance_id):
        raise HTTPException(404, '账户不存在')
    if not any(instance['id'] == instance_id for item in load_strategies() for instance in item.get('instances', [])):
        raise HTTPException(404, '账户不存在')
    return DailyResultsService.get_all_daily_results(ROOT / load_settings()['storage']['data_dir'], instance_id)


@app.get('/api/strategies/{strategy_id}/candles')
def strategy_candles(strategy_id: str):
    """返回策略标的已缓存的前复权日 K 线。"""
    config = get_strategy(strategy_id, load_strategies())
    symbols = config.get('parameters', {}).get('etf_pool', [])
    scheduler = getattr(app.state, 'scheduler', None)
    task = getattr(scheduler, 'candle_task', None)
    data = task.snapshot(symbols) if task else {symbol: {'candles': [], 'updated_at': None, 'error': None} for symbol in symbols}
    return {'symbols': symbols, 'adjustment': 'qfq', 'series': data}


@app.get('/api/market/nasdaq-etfs')
def nasdaq_etfs():
    """返回已保存的纳指 ETF 折溢价与盘口快照。"""
    directory = ROOT / load_settings()['storage']['data_dir']
    return ETFPremiumService(directory).snapshot(datetime.now(SHANGHAI).date())


@app.get('/api/strategies/{strategy_id}/logs')
def log_dates(strategy_id: str):
    return sorted([path.stem for path in log_dir(strategy_id).glob('*.log')
                   if re.fullmatch(r'\d{4}-\d{2}-\d{2}', path.stem)], reverse=True)


@app.get('/api/strategies/{strategy_id}/logs/{day}')
def log_content(strategy_id: str, day: date, offset: int = Query(0, ge=0)):
    path = log_dir(strategy_id) / f'{day.isoformat()}.log'
    if not path.is_file():
        raise HTTPException(404, '日志不存在')
    with path.open('rb') as stream:
        stream.seek(offset)
        content = stream.read(65536)
        # 包含完整的最后一行，避免分页切断 UTF-8 字符。
        if content and not content.endswith(b'\n'):
            content += stream.readline(4096)
        next_offset = stream.tell()
        has_more = bool(stream.read(1))
    return {'content': content.decode('utf-8', errors='replace'), 'next_offset': next_offset, 'has_more': has_more}


DIST = ROOT.parents[1] / 'frontend/dist'
if (DIST / 'assets').exists():
    app.mount('/assets', StaticFiles(directory=DIST / 'assets'), name='assets')


@app.get('/')
@app.get('/login')
def index():
    if not (DIST / 'index.html').exists():
        raise HTTPException(503, '请在项目根目录构建前端：npm ci --prefix frontend && npm run build --prefix frontend')
    return FileResponse(DIST / 'index.html')


def log_dir(strategy_id):
    get_strategy(strategy_id, load_strategies())
    if not re.fullmatch(r'[A-Za-z0-9_-]+', strategy_id):
        raise HTTPException(404, '策略不存在')
    return ROOT / load_settings()['logging']['directory'] / strategy_id


def get_strategy(strategy_id, configs):
    for item in configs:
        if item['strategy'] == strategy_id:
            return item
    raise HTTPException(404, '策略不存在')


def load_strategies():
    return [json.loads(path.read_text()) for path in sorted((ROOT / 'market_trading_bot/config').glob('*_strategy.json'))]


def load_settings():
    return json.loads((ROOT / 'market_trading_bot/config/global.json').read_text())
