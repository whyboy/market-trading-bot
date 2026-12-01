"""共享沪深300ETF收盘价缓存及账户收益比较。"""
import json
import logging
import re
import sqlite3
from contextlib import closing
from datetime import date, timedelta
from decimal import Decimal
from market_trading_bot.market.MarketProvider import MarketProvider
from market_trading_bot.repository.DailyResultsRepository import DailyResultsRepository
from market_trading_bot.service.AccountService import AccountService


class BenchmarkService:
    symbol = '510300.XSHG'

    def __init__(self, directory, settings):
        self.directory = directory
        self.settings = settings
        self.database = directory / 'benchmark.sqlite3'

    def _connect(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database, timeout=30)
        connection.execute('CREATE TABLE IF NOT EXISTS closes (symbol TEXT NOT NULL, day TEXT NOT NULL, price TEXT NOT NULL, PRIMARY KEY(symbol, day))')
        connection.execute('CREATE TABLE IF NOT EXISTS baselines (execution_day TEXT PRIMARY KEY, trading_day TEXT NOT NULL)')
        return connection

    def comparison(self, instance_id):
        valuations = AccountService.get_valuations(self.directory, instance_id)
        ledger = self.directory / instance_id / 'ledger.sqlite3'
        start = None
        if ledger.exists():
            with closing(sqlite3.connect(f'{ledger.resolve().as_uri()}?mode=ro', uri=True)) as connection:
                row = DailyResultsRepository.first_execution(connection).fetchone()
                if row:
                    start = json.loads(row[0])['date']
        execution_day = start
        baseline_day = None
        prices = {}
        if self.database.exists():
            with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
                prices = dict(connection.execute('SELECT day, price FROM closes WHERE symbol=?', (self.symbol,)))
                if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='baselines'").fetchone():
                    row = connection.execute('SELECT trading_day FROM baselines WHERE execution_day=?', (execution_day,)).fetchone()
                    baseline_day = row[0] if row else None
        baseline = Decimal(prices[baseline_day]) if baseline_day in prices else None
        points = []
        for item in valuations:
            price = prices.get(item['date'])
            benchmark = str((Decimal(price) / baseline - 1) * 100) if baseline and price and item['date'] >= start else None
            comparison_date = item.get('comparison_date') or ''
            previous_price = prices.get(comparison_date) if re.fullmatch(r'\d{4}-\d{2}-\d{2}', comparison_date) else None
            daily = str((Decimal(price) / Decimal(previous_price) - 1) * 100) if price and previous_price else None
            points.append({'date': item['date'], 'account_return_pct': item['cumulative_return_pct'],
                           'benchmark_return_pct': benchmark, 'benchmark_daily_return_pct': daily,
                           'comparison_date': comparison_date})
        return {'symbol': self.symbol, 'start_date': baseline_day, 'execution_date': execution_day, 'points': points}

    def refresh(self, instance_ids):
        """只补账户起点及估值日期缺少的价格；分段请求并保留已取得的数据。"""
        needed = set()
        execution_days = set()
        for instance_id in instance_ids:
            try:
                comparison = self.comparison(instance_id)
                if comparison['execution_date']:
                    execution_days.add(comparison['execution_date'])
                    needed.update(point['date'] for point in comparison['points'])
                    needed.update(point['comparison_date'] for point in comparison['points']
                                  if re.fullmatch(r'\d{4}-\d{2}-\d{2}', point['comparison_date']))
            except Exception:
                logging.getLogger(__name__).exception('读取账户基准日期失败: %s', instance_id)
        if not execution_days:
            return
        market = MarketProvider(self.settings['market'])
        with closing(self._connect()) as connection:
            baselines = dict(connection.execute('SELECT execution_day, trading_day FROM baselines'))
        missing_baselines = execution_days - baselines.keys()
        if missing_baselines:
            try:
                calendar = market.trading_calendar()
                for execution_day in missing_baselines:
                    earlier = [day for day in calendar if day < date.fromisoformat(execution_day)]
                    if earlier:
                        baselines[execution_day] = max(earlier).isoformat()
                with closing(self._connect()) as connection, connection:
                    connection.executemany('INSERT OR IGNORE INTO baselines(execution_day, trading_day) VALUES (?, ?)',
                                           [(day, baselines[day]) for day in missing_baselines if day in baselines])
            except Exception:
                logging.getLogger(__name__).exception('读取基准交易日历失败')
        needed.update(baselines[day] for day in execution_days if day in baselines)
        with closing(self._connect()) as connection:
            cached = {row[0] for row in connection.execute('SELECT day FROM closes WHERE symbol=?', (self.symbol,))}
        missing = sorted(needed - cached)
        if not missing:
            return
        while missing:
            start = date.fromisoformat(missing[0])
            end = min(start + timedelta(days=299), date.fromisoformat(missing[-1]))
            requested = [day for day in missing if day <= end.isoformat()]
            try:
                daily = market.get_daily_closes(self.symbol, start.isoformat(), end.isoformat(), adjust='')
                rows = []
                for row in daily.itertuples(index=False, name=None):
                    day = str(row[0])[:10]
                    price = Decimal(str(row[1]))
                    if start.isoformat() <= day <= end.isoformat() and price.is_finite() and price > 0:
                        rows.append((self.symbol, day, str(price)))
                with closing(self._connect()) as connection, connection:
                    connection.executemany('INSERT OR IGNORE INTO closes(symbol, day, price) VALUES (?, ?, ?)', rows)
            except Exception:
                logging.getLogger(__name__).exception('基准行情补齐失败: %s 至 %s', start, end)
            missing = missing[len(requested):]
