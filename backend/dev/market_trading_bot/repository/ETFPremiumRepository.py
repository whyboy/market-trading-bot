"""纳指 ETF 监控所用的共享 SQLite 行情。"""
import sqlite3
from contextlib import closing, contextmanager


class ETFPremiumRepository:
    levels = tuple(f'{side}_{rank}' for side in ('bid', 'ask') for rank in range(1, 4))
    level_columns = tuple(f'{level}_{field}' for level in levels for field in ('price', 'quantity'))

    def __init__(self, directory):
        self.path = directory / 'market.sqlite3'

    @contextmanager
    def connect(self, read_only=False):
        target = self.path.resolve().as_uri() + '?mode=ro' if read_only else self.path
        with closing(sqlite3.connect(target, uri=read_only, timeout=15)) as connection, connection:
            connection.row_factory = sqlite3.Row
            yield connection

    def initialize(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as connection:
            connection.execute('''CREATE TABLE IF NOT EXISTS etf_daily_premiums (
                trade_date TEXT NOT NULL, symbol TEXT NOT NULL, close_price TEXT,
                official_unit_nav TEXT, status TEXT NOT NULL, updated_at TEXT NOT NULL,
                PRIMARY KEY (trade_date, symbol)
            )''')
            level_schema = ', '.join(
                f'{level}_price TEXT, {level}_quantity INTEGER' for level in self.levels
            )
            connection.execute(f'''CREATE TABLE IF NOT EXISTS etf_daily_orderbook_snapshots (
                trade_date TEXT NOT NULL, symbol TEXT NOT NULL, quoted_at TEXT, captured_at TEXT,
                status TEXT NOT NULL, updated_at TEXT NOT NULL, {level_schema},
                PRIMARY KEY (trade_date, symbol)
            )''')

    def save_premiums(self, rows):
        with self.connect() as connection:
            connection.executemany('''
                INSERT INTO etf_daily_premiums VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(trade_date, symbol) DO UPDATE SET
                    close_price=excluded.close_price, official_unit_nav=excluded.official_unit_nav,
                    status=excluded.status, updated_at=excluded.updated_at
                WHERE excluded.close_price IS NOT etf_daily_premiums.close_price
                   OR excluded.official_unit_nav IS NOT etf_daily_premiums.official_unit_nav
                   OR excluded.status IS NOT etf_daily_premiums.status
            ''', rows)

    def save_orderbooks(self, rows):
        columns = ('trade_date', 'symbol', 'quoted_at', 'captured_at', 'status', 'updated_at', *self.level_columns)
        assignments = ', '.join(f'{column}=excluded.{column}' for column in columns[2:])
        placeholders = ', '.join('?' for _ in columns)
        with self.connect() as connection:
            connection.executemany(f'''
                INSERT INTO etf_daily_orderbook_snapshots ({', '.join(columns)}) VALUES ({placeholders})
                ON CONFLICT(trade_date, symbol) DO UPDATE SET {assignments}
                WHERE excluded.status IN ('ready', 'suspended')
                  AND etf_daily_orderbook_snapshots.status = 'failed'
            ''', rows)

    def orderbooks(self, day=None):
        if not self.path.is_file():
            return {}
        with self.connect(read_only=True) as connection:
            return {row['symbol']: row for row in connection.execute('''
                SELECT * FROM etf_daily_orderbook_snapshots WHERE trade_date=COALESCE(
                    ?, (SELECT MAX(trade_date) FROM etf_daily_orderbook_snapshots))
            ''', (day,))}

    def premiums(self, earliest):
        if not self.path.is_file():
            return []
        with self.connect(read_only=True) as connection:
            return connection.execute('''
                SELECT * FROM etf_daily_premiums
                WHERE trade_date >= ? OR trade_date = (
                    SELECT MAX(trade_date) FROM etf_daily_premiums WHERE trade_date < ?
                )
                ORDER BY trade_date
            ''', (earliest, earliest)).fetchall()
