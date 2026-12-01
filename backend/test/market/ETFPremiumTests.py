import pandas as pd
import tempfile
import threading
import unittest
from datetime import date, datetime
from decimal import Decimal
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.market.source.HttpMarket import HttpMarket
from market_trading_bot.service.ETFPremiumService import ETFPremiumService
from market_trading_bot.task.ETFPremiumTask import ETFPremiumTask
from pathlib import Path
from unittest.mock import Mock, patch


class ETFPremiumTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.directory = Path(directory.name)
        self.now = datetime(2026, 11, 27, 16, tzinfo=SHANGHAI)
        self.task = ETFPremiumTask(self.directory, {}, lambda: self.now, threading.Event())
        self.first, self.second = list(self.task.symbols)[:2]
        self.market = Mock(max_quote_age=60)
        self.market.trading_calendar.return_value = [
            date(2026, 8, 20), date(2026, 11, 25), date(2026, 11, 26), self.now.date(),
        ]
        market = patch('market_trading_bot.task.ETFPremiumTask.MarketProvider', return_value=self.market)
        market.start()
        self.addCleanup(market.stop)

    def snapshot(self):
        return ETFPremiumService(self.directory).snapshot(self.now.date())

    def test_same_day_nav_backfill_and_previous_trading_day(self):
        dates = ['2026-11-25', '2026-11-26', '2026-11-27']
        self.market.get_daily_closes.return_value = pd.DataFrame({'日期': dates, '收盘': ['2.00', '2.08', '2.20']})
        fetch = self.market.http.get_etf_unit_navs
        fetch.return_value = {date.fromisoformat(dates[0]): '2.00'}
        self.task.refresh_premiums()
        result = self.snapshot()
        self.assertEqual(len(result['stats']), 12)
        self.assertEqual(result['stats'][0]['status'], 'pending_nav')
        self.assertEqual(result['series'][self.first], [Decimal(0), None, None])
        fetch.return_value = {date.fromisoformat(day): '2.00' for day in dates[::2]}
        self.task.refresh_premiums()
        self.assertEqual(self.snapshot()['stats'][0]['premium'], Decimal(10))
        self.assertIsNone(self.snapshot()['stats'][0]['change'])
        fetch.return_value = {date.fromisoformat(day): '2.00' for day in dates}
        self.task.refresh_premiums()
        self.assertEqual(self.snapshot()['stats'][0]['change'], Decimal(6))

    def test_orderbook_retries_failed_symbols_and_keeps_first_capture(self):
        self.now = self.now.replace(hour=14, minute=30, second=1)
        first_capture = self.now
        levels = ('2.107', 225099, None, None, '2.105', 400, '2.108', 1000, None, None, None, None)
        self.market.http.get_etf_orderbooks.return_value = {self.first: (self.now, 'ready', levels)}
        self.task.capture_orderbooks()
        self.now = self.now.replace(second=20)
        self.market.http.get_etf_orderbooks.return_value = {self.second: (self.now, 'ready', levels)}
        self.task.capture_orderbooks()
        result = self.snapshot()['orderbooks']
        self.assertEqual(result[0]['quoted_at'], first_capture.isoformat())
        self.assertEqual(result[0]['bid'][0]['amount'], Decimal('474283.593'))
        self.assertIsNone(result[0]['bid'][1]['amount'])
        self.assertEqual(result[0]['bid_total'], Decimal('475125.593'))
        self.assertEqual(result[1]['status'], 'ready')
        self.assertEqual(result[2]['status'], 'failed')
        self.assertNotIn(self.first, self.market.http.get_etf_orderbooks.call_args.args[0])

    def test_missed_window_records_missing_without_querying_live_quotes(self):
        self.task.capture_orderbooks()
        self.market.http.get_etf_orderbooks.assert_not_called()
        self.assertEqual({row['status'] for row in self.snapshot()['orderbooks']}, {'missed'})

    def test_sina_orderbook_fields_preserve_units_and_empty_levels(self):
        market = HttpMarket(1)
        fields = ['0'] * 33
        fields[10:16] = ['225099', '2.107', '0', '0', '400', '2.105']
        fields[20:26] = ['1000', '2.108', '2000', '2.109', '3000', '2.110']
        fields[30:33] = ['2026-11-27', '14:30:00', '00']
        with patch.object(market, '_quote_fields', return_value=[('sh513100', fields)]):
            _, status, levels = market.get_etf_orderbooks([self.first])[self.first]
        self.assertEqual(status, 'ready')
        self.assertEqual(levels[:6], ('2.107', 225099, None, None, '2.105', 400))
        self.assertEqual(levels[6:], ('2.108', 1000, '2.109', 2000, '2.110', 3000))
