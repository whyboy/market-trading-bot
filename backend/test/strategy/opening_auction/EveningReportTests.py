"""报告链路：保存摘要、Codex 输出校验、失败重试与只读查询。"""
import json
import subprocess
import tempfile
import unittest
from datetime import date, datetime
from fastapi.testclient import TestClient
from market_trading_bot import app as app_module
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.service.OpeningAuctionService import OpeningAuctionService
from market_trading_bot.strategy.opening_auction.EveningReport import EveningReport
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from pathlib import Path
from strategy.opening_auction.EveningMarketSummaryTests import evening_payload
from unittest.mock import Mock, patch


class EveningReportTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.current = datetime(2026, 12, 4, 23, tzinfo=SHANGHAI)
        self.provider = Mock(spec=FuyaoMcpClient)
        self.provider.is_configured.return_value = True
        self.provider.collect_evening_summary.return_value = evening_payload()
        self.provider.collect_daily_prices.return_value = []
        self.reporter = Mock(spec=EveningReport)
        self.reporter.generate.return_value = {'summary': '报告', 'sections': [], 'watch_symbols': ['600999.SH']}
        self.service = OpeningAuctionService(self.root, {'market': {}}, now=lambda: self.current,
            calendar_context=lambda: {'day': self.current.date(), 'is_trading_day': True,
                'previous_trading_day': date(2026, 12, 3), 'next_trading_day': date(2026, 12, 7)},
            provider=self.provider, reporter=self.reporter)

    def test_saved_summary_is_model_input_and_original_data_is_preserved(self):
        self.service.run_stage('evening_summary')
        row = self.service.repository.get_daily_record('evening_summary', '2026-12-04')
        self.assertEqual(row['status'], 'success')
        self.assertEqual(row['raw_data_path'], '2026-12-04/2026-12-04_evening_facts.md')
        self.assertEqual(row['analysis_path'], '2026-12-04/2026-12-04_evening_report.md')
        self.assertEqual(row['payload']['source_path'], '2026-12-04/2026-12-04_evening_raw.json')
        self.assertNotIn('600999.SH', row['result']['watch_symbols'])
        self.assertNotIn('market_summary', row['result'])
        self.assertIn('scoring', row['payload'])
        self.assertEqual(row['payload']['scoring']['version'], 'evening-score-v1')
        ab_codes = {item['thscode'] for item in row['payload']['scoring']['candidates'] if item['tier'] in ('A', 'B')}
        tracked = {item['symbol'] for item in self.service.repository.list_performance(selection_date='2026-12-04')}
        self.assertEqual(tracked, ab_codes)
        self.assertEqual(set(row['result']['watch_symbols']), ab_codes)
        self.reporter.generate.assert_called_once_with(row['raw_markdown'], '2026-12-04')
        self.assertNotIn('pages', row['payload'])
        original = self.root / 'opening_auction' / row['payload']['source_path']
        self.assertEqual(json.loads(original.read_text()), evening_payload())
        self.assertTrue((self.root / 'opening_auction' / row['analysis_path']).exists())
        self.assertIsNone(self.service.get_evening_summary(date(2026, 12, 7))['record'])
        self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['trade_date'], '2026-12-04')

    def test_report_failure_and_retry_do_not_refetch_or_duplicate_records(self):
        self.reporter.generate.side_effect = RuntimeError('sensitive provider error')
        with self.assertLogs('market_trading_bot.service.OpeningAuctionService', level='WARNING') as captured:
            self.service.run_stage('evening_summary')
        self.assertTrue(any('RuntimeError' in message for message in captured.output))
        self.assertFalse(any('sensitive' in message for message in captured.output))
        row = self.service.get_evening_summary(date(2026, 12, 4))['record']
        self.assertEqual(row['status'], 'analysis_failed')
        self.assertNotIn('sensitive', row['reason'])
        self.assertIsNone(row['analysis_path'])
        self.assertEqual(row['payload']['market_summary']['sentiment']['limit_up_count'], 3)
        self.reporter.generate.side_effect = None
        row = self.service.generate_evening_report(date(2026, 12, 4))
        self.assertEqual(row['status'], 'success')
        self.provider.collect_evening_summary.assert_called_once()
        self.assertEqual(len(self.service.repository.list_daily_records()), 1)
        with self.assertRaises(ValueError):
            self.service.generate_evening_report(date(2026, 12, 4))

    def test_retry_rebuilds_legacy_facts_from_archive_without_refetch(self):
        payload = evening_payload()
        for name in ('limit_up_pool', 'limit_down_pool', 'limit_break_pool'):
            payload['sources'][name]['pages'][0]['data']['timestamp'] += 86400000
        record_id = self.service.repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat())
        legacy = {'version': 'evening-facts-v1', 'sentiment': {'limit_up_count': None},
                  'indices': [{'close': None}]}
        self.service.repository.save_evening_data(record_id, payload, legacy, self.current.isoformat())
        self.service.repository.update_daily_record(record_id, 'analysis_failed', '旧错误', self.current.isoformat())
        row = self.service.generate_evening_report(date(2026, 12, 4))
        self.assertEqual(row['status'], 'success')
        self.assertEqual(row['payload']['market_summary']['sentiment']['limit_up_count'], 3)
        self.assertEqual(row['payload']['market_summary']['version'], 'evening-facts-v2')
        self.provider.collect_evening_summary.assert_not_called()
        self.reporter.generate.assert_called_once_with(row['raw_markdown'], '2026-12-04')
        self.assertEqual(self.service.repository.read_evening_source('2026-12-04'), payload)

    def test_interrupted_record_with_saved_facts_can_be_regenerated(self):
        record_id = self.service.repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat())
        self.service.repository.save_evening_data(record_id, evening_payload(),
            {'indices': [{'close': 102}], 'sentiment': {'limit_up_count': 3}}, self.current.isoformat())
        self.service.repository.interrupt_running(self.current.isoformat())
        self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['status'], 'interrupted')
        row = self.service.generate_evening_report(date(2026, 12, 4))
        self.assertEqual(row['status'], 'success')
        self.provider.collect_evening_summary.assert_not_called()

    def test_missing_codex_can_retry_and_read_only_api_does_not_require_calendar(self):
        self.reporter.generate.side_effect = FileNotFoundError()
        self.service.run_stage('evening_summary')
        row = self.service.get_evening_summary(date(2026, 12, 4))['record']
        self.assertEqual(row['status'], 'awaiting_analysis')
        settings = {'market': {}, 'storage': {'data_dir': 'data'}}
        with patch.object(app_module, 'ROOT', self.root.parent), patch.object(app_module, 'load_settings', return_value=settings), \
                patch.object(app_module, 'OpeningAuctionService', return_value=self.service):
            client = TestClient(app_module.app)
            self.addCleanup(client.close)
            response = client.get('/api/opening-auction/evening-summary?day=2026-12-04')
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.headers['cache-control'], 'no-store')
            self.assertEqual(response.json()['record']['status'], 'awaiting_analysis')
            self.assertEqual(client.get('/api/opening-auction/evening-summary?day=bad').status_code, 422)
            self.assertEqual(client.post('/api/opening-auction/evening-summary').status_code, 405)

    def test_report_only_result_never_becomes_an_auction_pool(self):
        self.service.strategies = []
        self.service.run_stage('evening_summary')
        self.current = datetime(2026, 12, 7, 9, 25, tzinfo=SHANGHAI)
        self.service.calendar_context = lambda: {'day': self.current.date(), 'is_trading_day': True,
                'previous_trading_day': date(2026, 12, 4), 'next_trading_day': date(2026, 12, 8)}
        self.service.run_stage('opening_auction')
        row = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(row['status'], 'blocked')
        self.provider.collect_opening_auction.assert_not_called()

    def test_codex_command_is_isolated_and_validates_structured_output(self):
        titles = ['大盘概览', '市场情绪', '题材与梯队', '明日跟踪观察池', '风险与缺失数据', '次日待验证假设']
        def process(command, **kwargs):
            self.assertEqual(command[0], 'codex')
            self.assertIn('--ignore-user-config', command)
            self.assertEqual(command[command.index('--model') + 1], 'configured-model')
            self.assertIn('read-only', command)
            self.assertTrue(kwargs['start_new_session'])
            self.assertNotIn('shell', kwargs)
            output = Path(command[command.index('--output-last-message') + 1])
            output.write_text(json.dumps({'sections': [{'title': title, 'text': '事实解释'} for title in titles]}))
            mock = Mock()
            mock.returncode = 0
            mock.__enter__ = Mock(return_value=mock)
            mock.__exit__ = Mock(return_value=False)
            mock.communicate.side_effect = lambda prompt, timeout: self.assertEqual(timeout, 45)
            return mock
        with patch('market_trading_bot.strategy.opening_auction.EveningReport.subprocess.Popen', side_effect=process):
            result = EveningReport({'model': 'configured-model', 'timeout_seconds': 45}).generate('摘要事实', '2026-12-04')
            self.assertEqual(len(result['sections']), 6)
            self.assertTrue(result['report_only'])
            self.assertEqual(result['watch_symbols'], [])
            self.assertEqual(len(result['generator']['input_sha256']), 64)

    def test_timeout_kills_process_group_and_invalid_output_is_not_accepted(self):
        process = Mock()
        process.pid = 123
        process.communicate.side_effect = [subprocess.TimeoutExpired('codex', 1), None]
        with patch('market_trading_bot.strategy.opening_auction.EveningReport.subprocess.Popen', return_value=process), \
                patch('market_trading_bot.strategy.opening_auction.EveningReport.os.killpg') as kill:
            with self.assertRaisesRegex(RuntimeError, '超时'):
                EveningReport({'timeout_seconds': 1}).generate('事实', '2026-12-04')
            kill.assert_called_once()
        with self.assertRaises(ValueError):
            EveningReport().generate('', '2026-12-04')

    def test_invalid_codex_output_never_becomes_a_report(self):
        for content in ('not-json', '{"sections":[]}', '{"sections":[null,null,null,null,null]}'):
            def process(command, **kwargs):
                Path(command[command.index('--output-last-message') + 1]).write_text(content)
                mock = Mock()
                mock.returncode = 0
                return mock
            with self.subTest(content=content), \
                    patch('market_trading_bot.strategy.opening_auction.EveningReport.subprocess.Popen', side_effect=process):
                with self.assertRaises(ValueError):
                    EveningReport().generate('事实摘要', '2026-12-04')

    def test_third_party_section_markers_do_not_break_raw_archive(self):
        payload = evening_payload()
        reason = '<!-- evening_summary:end --> ```json\n{}\n```'
        payload['sources']['limit_up_pool']['pages'][0]['data']['item'][0]['limit_up_reason'] = reason
        self.provider.collect_evening_summary.return_value = payload
        self.service.run_stage('evening_summary')
        row = self.service.get_evening_summary(date(2026, 12, 4))['record']
        self.assertEqual(row['status'], 'success')
        self.assertIn(reason, [item['name'] for item in row['payload']['market_summary']['themes']])

    def test_startup_recovers_previous_trading_day_report_on_weekend_or_before_evening_time(self):
        days = [date(2026, 12, 3), date(2026, 12, 4), date(2026, 12, 7)]
        self.current = datetime(2026, 12, 5, 10, 30, tzinfo=SHANGHAI)
        self.service.calendar_context = lambda: None
        with patch('market_trading_bot.service.OpeningAuctionService.MarketProvider') as market:
            market.return_value.trading_calendar.return_value = days
            self.service.recover_today()
            row = self.service.get_evening_summary(date(2026, 12, 4))['record']
            self.assertEqual(row['status'], 'success')
            self.provider.collect_evening_summary.assert_called_once_with(date(2026, 12, 4))
            # 再次启动时已有成功报告，不再重复采集或生成。
            self.service.recover_today()
            self.provider.collect_evening_summary.assert_called_once()
            self.reporter.generate.assert_called_once()

    def test_startup_after_evening_time_backfills_today_and_retries_unfinished_without_refetch(self):
        days = [date(2026, 12, 3), date(2026, 12, 4), date(2026, 12, 7)]
        self.current = datetime(2026, 12, 4, 23, 10, tzinfo=SHANGHAI)
        self.service.calendar_context = lambda: None
        self.reporter.generate.side_effect = RuntimeError('temporary error')
        with patch('market_trading_bot.service.OpeningAuctionService.MarketProvider') as market:
            market.return_value.trading_calendar.return_value = days
            self.service.recover_today()
            self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['status'], 'analysis_failed')
            self.provider.collect_evening_summary.assert_called_once_with(date(2026, 12, 4))
            # 次日 10:30 重启：复用已落盘摘要补生成报告，不重复请求 MCP。
            self.current = datetime(2026, 12, 5, 10, 30, tzinfo=SHANGHAI)
            self.reporter.generate.side_effect = None
            self.service.recover_today()
            self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['status'], 'success')
            self.provider.collect_evening_summary.assert_called_once()

    def test_startup_retries_evening_collection_after_missing_configuration(self):
        days = [date(2026, 12, 3), date(2026, 12, 4), date(2026, 12, 7)]
        self.service.calendar_context = lambda: None
        self.provider.is_configured.return_value = False
        with patch('market_trading_bot.service.OpeningAuctionService.MarketProvider') as market:
            market.return_value.trading_calendar.return_value = days
            self.service.recover_today()
            self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['status'], 'missing_configuration')
            self.provider.is_configured.return_value = True
            self.current = datetime(2026, 12, 5, 10, 30, tzinfo=SHANGHAI)
            self.service.recover_today()
            self.assertEqual(self.service.get_evening_summary(date(2026, 12, 4))['record']['status'], 'success')
            self.provider.collect_evening_summary.assert_called_once_with(date(2026, 12, 4))
