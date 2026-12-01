"""验证共享基准的固定起点、历史回补和缺失行情。"""
import json
import pandas as pd
import sqlite3
import tempfile
import unittest
from datetime import date
from market_trading_bot.service.AccountService import AccountService
from market_trading_bot.service.BenchmarkService import BenchmarkService
from pathlib import Path
from unittest.mock import patch


class BenchmarkServiceTests(unittest.TestCase):
    def test_shared_backfill_and_baseline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for account_id, days in [('one', ['2026-11-22', '2026-11-23', '2026-11-24']),
                                     ('two', ['2026-11-24'])]:
                account = AccountService(root, account_id)
                with sqlite3.connect(account.database) as connection:
                    for day in days:
                        payload = json.dumps({'date': day, 'comparison_date': '2026-11-23', 'cumulative_return_pct': '1'})
                        connection.execute("INSERT INTO daily_results(day, valuation_payload, valuation_status) VALUES (?, ?, 'success')", (day, payload))
            service = BenchmarkService(root, {'market': {}})
            frame = pd.DataFrame([('2026-11-23', '4'), ('2026-11-24', '4.4')], columns=['日期', '收盘'])
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 20), date(2026, 11, 23), date(2026, 11, 24)]
                provider.return_value.get_daily_closes.return_value = frame
                service.refresh()
                one = service.comparison('one')
                two = service.comparison('two')
                self.assertEqual(one['start_date'], '2026-11-23')
                self.assertTrue(one['points'][0]['benchmark_market_closed'])
                self.assertFalse(one['points'][1]['benchmark_market_closed'])
                self.assertEqual([p['benchmark_return_pct'] for p in one['points']], [None, '0', '10.0'])
                self.assertEqual(two['points'][0]['benchmark_return_pct'], '10.0')
                self.assertEqual(two['points'][0]['benchmark_daily_return_pct'], '10.0')
                service.refresh()
                self.assertEqual(provider.return_value.get_daily_closes.call_count, 1)

    def test_missing_baseline_never_uses_later_price(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            account = AccountService(root, 'one')
            with sqlite3.connect(account.database) as connection:
                payload = json.dumps({'date': '2026-11-24', 'cumulative_return_pct': '2'})
                connection.execute("INSERT INTO daily_results(day, valuation_payload, valuation_status) VALUES (?, ?, 'success')", ('2026-11-24', payload))
            service = BenchmarkService(root, {'market': {}})
            frame = pd.DataFrame([('2026-11-24', '4.4')], columns=['日期', '收盘'])
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 20), date(2026, 11, 23), date(2026, 11, 24)]
                provider.return_value.get_daily_closes.return_value = frame
                service.refresh()
                result = service.comparison('one')
                self.assertEqual(result['start_date'], '2026-11-23')
                self.assertIsNone(result['points'][0]['benchmark_return_pct'])
                self.assertFalse(result['points'][0]['benchmark_market_closed'])
                service.refresh()
                self.assertEqual(provider.return_value.get_daily_closes.call_count, 2)
