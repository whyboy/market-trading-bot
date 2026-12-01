"""验证基准回补、账户起点及缺失数据。"""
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
    def test_backfill_and_missing_dates(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            account = AccountService(root, 'account')
            with sqlite3.connect(account.database) as connection:
                for day, execution in [('2026-11-19', True), ('2026-11-20', False), ('2026-11-23', False)]:
                    connection.execute('INSERT INTO daily_results(day, execution_payload, valuation_payload, valuation_status) VALUES (?, ?, ?, ?)',
                                       (day, json.dumps({'date': day}) if execution else None,
                                        json.dumps({'date': day, 'cumulative_return_pct': '1'}), 'success'))
            service = BenchmarkService(root, {'market': {}})
            frame = pd.DataFrame([('2026-11-18', '4'), ('2026-11-19', '4'), ('2026-11-23', '4.4')], columns=['日期', '收盘'])
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 18), date(2026, 11, 19), date(2026, 11, 20), date(2026, 11, 23)]
                provider.return_value.get_daily_closes.return_value = frame
                service.refresh(['account'])
                result = service.comparison('account')
                self.assertEqual(result['start_date'], '2026-11-18')
                self.assertEqual([p['benchmark_return_pct'] for p in result['points']], ['0', None, '10.0'])
                service.refresh(['account'])
                self.assertEqual(provider.return_value.get_daily_closes.call_count, 2)

    def test_daily_return_uses_valuation_comparison_date(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            account = AccountService(root, 'account')
            with sqlite3.connect(account.database) as connection:
                connection.execute('INSERT INTO daily_results(day, execution_payload, valuation_payload, valuation_status) VALUES (?, ?, ?, ?)',
                                   ('2026-11-23', json.dumps({'date': '2026-11-23'}),
                                    json.dumps({'date': '2026-11-23', 'comparison_date': '2026-11-20', 'cumulative_return_pct': '1'}), 'success'))
            service = BenchmarkService(root, {'market': {}})
            frame = pd.DataFrame([('2026-11-20', '4'), ('2026-11-23', '4.2')], columns=['日期', '收盘'])
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 18), date(2026, 11, 19), date(2026, 11, 20), date(2026, 11, 23)]
                provider.return_value.get_daily_closes.return_value = frame
                service.refresh(['account'])
                point = service.comparison('account')['points'][0]
                self.assertEqual(point['benchmark_daily_return_pct'], '5.00')
                self.assertEqual(point['comparison_date'], '2026-11-20')
                self.assertEqual(provider.return_value.get_daily_closes.call_args.args[1:3], ('2026-11-20', '2026-11-23'))

    def test_weekend_execution_uses_previous_trading_day(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            account = AccountService(root, 'account')
            with sqlite3.connect(account.database) as connection:
                for day in ('2026-11-22', '2026-11-23'):
                    connection.execute('INSERT INTO daily_results(day, execution_payload, valuation_payload, valuation_status) VALUES (?, ?, ?, ?)',
                                       (day, json.dumps({'date': day}) if day == '2026-11-22' else None,
                                        json.dumps({'date': day, 'cumulative_return_pct': '1'}), 'success'))
            service = BenchmarkService(root, {'market': {}})
            frame = pd.DataFrame([('2026-11-20', '4'), ('2026-11-23', '4.2')], columns=['日期', '收盘'])
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 20), date(2026, 11, 23)]
                provider.return_value.get_daily_closes.return_value = frame
                service.refresh(['account'])
                result = service.comparison('account')
                self.assertEqual(result['start_date'], '2026-11-20')
                self.assertEqual(result['points'][1]['benchmark_return_pct'], '5.00')

    def test_failure_preserves_account_returns(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            account = AccountService(root, 'account')
            with sqlite3.connect(account.database) as connection:
                connection.execute('INSERT INTO daily_results(day, execution_payload, valuation_payload, valuation_status) VALUES (?, ?, ?, ?)',
                                   ('2026-11-19', json.dumps({'date': '2026-11-19'}),
                                    json.dumps({'date': '2026-11-19', 'cumulative_return_pct': '2'}), 'success'))
            service = BenchmarkService(root, {'market': {}})
            with patch('market_trading_bot.service.BenchmarkService.MarketProvider') as provider:
                provider.return_value.trading_calendar.return_value = [date(2026, 11, 18)]
                provider.return_value.get_daily_closes.side_effect = ValueError('offline')
                service.refresh(['account'])
            point = service.comparison('account')['points'][0]
            self.assertEqual(point['account_return_pct'], '2')
            self.assertIsNone(point['benchmark_return_pct'])
