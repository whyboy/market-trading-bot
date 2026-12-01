"""共享沪深300ETF收盘价缓存及账户收益比较。"""
import logging
import re
import sqlite3
from contextlib import closing
from datetime import date, datetime, timedelta
from decimal import Decimal
from market_trading_bot.market.MarketProvider import MarketProvider, SHANGHAI
from market_trading_bot.service.AccountService import AccountService


class BenchmarkService:
    symbol = '510300.XSHG'
    start_date = date(2026, 11, 21)

    def __init__(self, directory, settings):
        self.directory = directory
        self.settings = settings
        self.database = directory / 'benchmark.sqlite3'

    def _connect(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database, timeout=30)
        connection.execute('CREATE TABLE IF NOT EXISTS closes (symbol TEXT NOT NULL, day TEXT NOT NULL, price TEXT NOT NULL, PRIMARY KEY(symbol, day))')
        connection.execute('CREATE TABLE IF NOT EXISTS calendar_days (day TEXT PRIMARY KEY, is_trading INTEGER NOT NULL)')
        connection.execute('CREATE TABLE IF NOT EXISTS baselines (execution_day TEXT PRIMARY KEY, trading_day TEXT NOT NULL)')
        return connection

    def comparison(self, instance_id):
        valuations = AccountService.get_valuations(self.directory, instance_id)
        baseline_day = None
        prices = {}
        calendar = {}
        if self.database.exists():
            with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
                prices = dict(connection.execute('SELECT day, price FROM closes WHERE symbol=?', (self.symbol,)))
                if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_days'").fetchone():
                    calendar = dict(connection.execute('SELECT day, is_trading FROM calendar_days'))
                if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='baselines'").fetchone():
                    row = connection.execute('SELECT trading_day FROM baselines WHERE execution_day=?', (self.start_date.isoformat(),)).fetchone()
                    baseline_day = row[0] if row else None
        baseline = Decimal(prices[baseline_day]) if baseline_day in prices else None
        points = []
        for item in valuations:
            price = prices.get(item['date'])
            benchmark = str((Decimal(price) / baseline - 1) * 100) if baseline and price and item['date'] >= baseline_day else None
            comparison_date = item.get('comparison_date') or ''
            previous_price = prices.get(comparison_date) if re.fullmatch(r'\d{4}-\d{2}-\d{2}', comparison_date) else None
            daily = str((Decimal(price) / Decimal(previous_price) - 1) * 100) if price and previous_price else None
            points.append({'date': item['date'], 'account_return_pct': item['cumulative_return_pct'],
                           'benchmark_return_pct': benchmark, 'benchmark_daily_return_pct': daily,
                           'comparison_date': comparison_date,
                           'benchmark_market_closed': calendar.get(item['date']) == 0 if item['date'] in calendar else None})
        return {'symbol': self.symbol, 'start_date': baseline_day, 'points': points}

    def refresh(self):
        """根据交易日历补齐固定起点后的缺失收盘价，不依赖账户。"""
        market = MarketProvider(self.settings['market'])
        try:
            calendar = market.trading_calendar()
            now = datetime.now(SHANGHAI)
            today = now.date() if now.hour >= 15 else now.date() - timedelta(days=1)
            if not calendar or min(calendar) > self.start_date:
                raise ValueError('交易日历未覆盖基准起点')
            days = sorted(day for day in calendar if self.start_date <= day <= today)
            if not days:
                return
            with closing(self._connect()) as connection, connection:
                trading_days = set(days)
                covered_until = min(today, max(calendar))
                dates = (self.start_date + timedelta(days=i) for i in range((covered_until - self.start_date).days + 1))
                connection.executemany('INSERT OR REPLACE INTO calendar_days(day, is_trading) VALUES (?, ?)',
                                       [(day.isoformat(), int(day in trading_days)) for day in dates])
                connection.execute('INSERT OR REPLACE INTO baselines(execution_day, trading_day) VALUES (?, ?)',
                                   (self.start_date.isoformat(), days[0].isoformat()))
                cached = {row[0] for row in connection.execute('SELECT day FROM closes WHERE symbol=?', (self.symbol,))}
        except Exception:
            logging.getLogger(__name__).exception('读取基准交易日历失败')
            return
        missing = sorted(day.isoformat() for day in days if day.isoformat() not in cached)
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
