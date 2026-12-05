"""验证两阶段任务的时间窗口、交易日依赖、幂等与占位规则。"""
import shutil
import tempfile
import threading
import unittest
from apscheduler.schedulers.background import BackgroundScheduler
from datetime import date, datetime, timedelta
from fastapi.testclient import TestClient
from market_trading_bot import app as app_module
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.repository.OpeningAuctionRepository import OpeningAuctionRepository
from market_trading_bot.service.OpeningAuctionService import OpeningAuctionService
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy_v1 import OpeningAuctionStrategy_v1
from market_trading_bot.task.OpeningAuctionTask import OpeningAuctionTask
from market_trading_bot.TaskScheduler import TaskScheduler
from pathlib import Path
from strategy.opening_auction.EveningMarketSummaryTests import evening_payload
from unittest.mock import Mock, patch


class OpeningAuctionTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.current = datetime(2026, 12, 4, 23, tzinfo=SHANGHAI)
        self.provider = Mock(spec=FuyaoMcpClient)
        self.provider.is_configured.return_value = True
        self.provider.collect_evening_summary.return_value = {'trade_date': '2026-12-04', 'sources': {}}
        self.provider.collect_opening_auction.return_value = {'trade_date': '2026-12-07', 'ready': True, 'batches': []}
        self.settings = {'market': {}, 'storage': {'data_dir': 'data'}}
        self.service = OpeningAuctionService(self.root, self.settings, lambda: self.current,
                                           self.context, provider=self.provider)

    def context(self):
        day = self.current.date()
        previous = date(2026, 12, 4) if day == date(2026, 12, 7) else day - timedelta(days=1)
        next_day = day + timedelta(days=1)
        while next_day.weekday() >= 5:
            next_day += timedelta(days=1)
        return {'day': day, 'previous_trading_day': previous, 'next_trading_day': next_day,
                'is_trading_day': day.weekday() < 5}

    def monday(self, minute=25):
        self.current = datetime(2026, 12, 7, 9, minute, tzinfo=SHANGHAI)

    def enable_rules(self):
        rules = Mock(spec=OpeningAuctionStrategy_v1)
        rules.strategy_id = 'v1'
        rules.strategy_name = '涨停接力'
        rules.version = 'test-v1'
        rules.watch_symbols.return_value = ['600519.SH']
        rules.select_stocks.return_value = {'strategy_id': 'v1', 'summary': '测试选股', 'selected_stocks': []}
        self.service.strategies = [rules]
        record_id = self.service.repository.create_daily_record('evening_summary', self.current.date().isoformat(), self.current.isoformat())
        self.service.repository.update_daily_record(record_id=record_id, status='success', reason='',
            finished_at=self.current.isoformat(), payload={'trade_date': self.current.date().isoformat()},
            result={'summary': '测试复盘', 'watch_symbols': ['600519.SH']})
        return rules

    def test_read_only_views_do_not_create_database(self):
        self.assertIsNone(self.service.repository.get_daily_record('evening_summary', '2026-12-04'))
        self.assertEqual(self.service.repository.list_daily_records(), [])
        self.assertFalse(self.service.repository.database.exists())

    def test_default_evening_summary_preserves_data_without_faking_analysis(self):
        self.service.run_stage('evening_summary')
        record = self.service.repository.get_daily_record('evening_summary', '2026-12-04')
        self.assertEqual(record['status'], 'analysis_failed')
        self.assertIsNone(record['result'])
        self.assertEqual(record['payload']['trade_date'], '2026-12-04')
        self.service.run_stage('evening_summary')
        self.provider.collect_evening_summary.assert_called_once()

    def test_missing_key_is_visible_without_network(self):
        self.provider.is_configured.return_value = False
        self.service.run_stage('evening_summary')
        self.assertEqual(self.service.repository.list_daily_records()[0]['status'], 'missing_configuration')
        self.provider.collect_evening_summary.assert_not_called()

    def test_friday_evening_summary_is_monday_dependency(self):
        rules = self.enable_rules()
        self.service.run_stage('evening_summary')
        source = self.service.repository.get_daily_record('evening_summary', '2026-12-04')
        self.monday()
        self.service.run_stage('opening_auction')
        record = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(record['status'], 'success')
        self.assertEqual(record['source_evening_summary_id'], source['id'])
        self.provider.collect_opening_auction.assert_called_once_with(date(2026, 12, 7), ['600519.SH'])
        self.assertEqual(rules.select_stocks.call_args.args[1]['trade_date'], '2026-12-04')
        self.service.run_stage('opening_auction')
        rules.select_stocks.assert_called_once()

    def test_unconfigured_evening_summary_blocks_opening_auction(self):
        self.service.run_stage('evening_summary')
        self.monday()
        self.service.run_stage('opening_auction')
        record = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(record['status'], 'blocked')
        self.assertIsNotNone(record['source_evening_summary_id'])
        self.provider.collect_opening_auction.assert_not_called()

    def test_missing_previous_day_never_uses_older_evening_summary(self):
        self.current = datetime(2026, 12, 3, 23, tzinfo=SHANGHAI)
        self.enable_rules()
        self.service.run_stage('evening_summary')
        self.monday()
        self.service.run_stage('opening_auction')
        record = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(record['status'], 'blocked')
        self.assertIsNone(record['source_evening_summary_id'])
        self.provider.collect_opening_auction.assert_not_called()

    def test_nontrading_days_skip_both_stages(self):
        self.current = datetime(2026, 12, 5, 23, tzinfo=SHANGHAI)
        self.service.run_stage('evening_summary')
        self.service.run_stage('opening_auction')
        self.assertEqual({r['status'] for r in self.service.repository.list_daily_records()}, {'skipped'})
        self.provider.collect_evening_summary.assert_not_called()
        self.provider.collect_opening_auction.assert_not_called()

    def test_early_execution_does_not_claim_or_fetch(self):
        self.current = self.current.replace(hour=22)
        self.service.run_stage('evening_summary')
        self.current = self.current.replace(hour=9, minute=24)
        self.service.run_stage('opening_auction')
        self.assertEqual(self.service.repository.list_daily_records(), [])

    def test_startup_after_open_marks_opening_auction_missed(self):
        self.enable_rules()
        self.service.run_stage('evening_summary')
        self.monday(30)
        self.service.recover_today()
        record = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(record['status'], 'missed')
        self.provider.collect_opening_auction.assert_not_called()
        self.assertIsNone(self.service.repository.get_daily_record('evening_summary', '2026-12-07'))

    def test_auction_not_ready_retries_only_within_window(self):
        rules = self.enable_rules()
        self.service.run_stage('evening_summary')
        self.monday()
        self.provider.collect_opening_auction.return_value = {'ready': False, 'batches': []}
        self.service.run_stage('opening_auction')
        self.assertEqual(self.service.repository.list_daily_records()[0]['status'], 'data_not_ready')
        rules.select_stocks.assert_not_called()
        self.provider.collect_opening_auction.return_value = {'ready': True, 'batches': []}
        self.current += timedelta(seconds=20)
        self.service.retry_opening_auction()
        record = self.service.repository.list_daily_records()[0]
        self.assertEqual(record['status'], 'success')
        self.service.retry_opening_auction()
        self.assertEqual(self.provider.collect_opening_auction.call_count, 2)

    def test_auction_wait_expires_without_post_open_fetch(self):
        self.enable_rules()
        self.service.run_stage('evening_summary')
        self.monday()
        self.provider.collect_opening_auction.return_value = {'ready': False}
        self.service.run_stage('opening_auction')
        self.monday(30)
        self.service.retry_opening_auction()
        self.assertEqual(self.service.repository.list_daily_records()[0]['status'], 'missed')
        self.provider.collect_opening_auction.assert_called_once()

    def test_fetch_finishing_after_deadline_cannot_select(self):
        rules = self.enable_rules()
        self.service.run_stage('evening_summary')
        self.monday(29)
        def fetch(*args):
            self.monday(30)
            return {'ready': True}
        self.provider.collect_opening_auction.side_effect = fetch
        self.service.run_stage('opening_auction')
        self.assertEqual(self.service.repository.list_daily_records()[0]['status'], 'missed')
        rules.select_stocks.assert_not_called()

    def test_restart_keeps_completed_data_and_marks_interrupted(self):
        self.service.run_stage('evening_summary')
        self.service.repository.create_daily_record('opening_auction', '2026-12-07', self.current.isoformat())
        self.service.repository.interrupt_running(self.current.isoformat())
        self.assertEqual(self.service.repository.get_daily_record('opening_auction', '2026-12-07')['status'], 'interrupted')
        self.assertEqual(self.service.repository.get_daily_record('evening_summary', '2026-12-04')['status'], 'analysis_failed')
        self.assertIsNone(self.service.repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat()))

    def test_concurrent_triggers_only_collect_once(self):
        entered, release = threading.Event(), threading.Event()
        def fetch(day):
            entered.set()
            release.wait(3)
            return {'trade_date': day.isoformat()}
        self.provider.collect_evening_summary.side_effect = fetch
        thread = threading.Thread(target=self.service.run_stage, args=('evening_summary',))
        thread.start()
        try:
            self.assertTrue(entered.wait(3))
            self.service.run_stage('evening_summary')
        finally:
            release.set()
            thread.join(5)
        self.assertFalse(thread.is_alive())
        self.provider.collect_evening_summary.assert_called_once()
        self.assertEqual(len(self.service.repository.list_daily_records()), 1)

    def test_provider_errors_do_not_persist_secrets(self):
        self.provider.collect_evening_summary.side_effect = RuntimeError('Authorization: test-sensitive-value')
        self.service.run_stage('evening_summary')
        record = self.service.repository.list_daily_records()[0]
        self.assertEqual(record['status'], 'failed')
        self.assertNotIn('test-sensitive-value', str(record))

    def test_configurable_china_time_cron_and_disabled_mode(self):
        timer = BackgroundScheduler(timezone=SHANGHAI)
        OpeningAuctionTask(self.service).register_jobs(timer)
        for kind, hour, minute in [('evening_summary', 23, 0), ('opening_auction', 9, 25)]:
            job = timer.get_job('_opening_auction_' + kind)
            first = job.trigger.get_next_fire_time(None, self.current.replace(hour=0))
            self.assertEqual((first.hour, first.minute, first.utcoffset()), (hour, minute, timedelta(hours=8)))
        disabled = OpeningAuctionService(self.root, {'opening_auction': {'enabled': False}})
        empty = BackgroundScheduler(timezone=SHANGHAI)
        OpeningAuctionTask(disabled).register_jobs(empty)
        disabled.run_stage('evening_summary')
        self.assertEqual(empty.get_jobs(), [])
        self.assertEqual(self.service.repository.list_daily_records(), [])

    def test_auction_requires_final_complete_data(self):
        client = FuyaoMcpClient()
        async def fake_session(operation):
            async def call(name, arguments):
                return {'data': {'data_status': 'not_ready', 'auction_phase': 'final', 'item': []}}
            return await operation(call)
        with patch.object(client, '_with_session', side_effect=fake_session):
            self.assertFalse(client.collect_opening_auction(date(2026, 12, 7), ['600519.SH'])['ready'])
        async def incomplete_session(operation):
            async def call(name, arguments):
                return {'data': {'data_status': 'ready', 'auction_phase': 'final', 'item': [{'thscode': '000001.SZ'}]}}
            return await operation(call)
        with patch.object(client, '_with_session', side_effect=incomplete_session):
            self.assertFalse(client.collect_opening_auction(date(2026, 12, 7), ['600519.SH'])['ready'])

    def test_pool_completeness_rejects_duplicates(self):
        with self.assertRaises(RuntimeError):
            FuyaoMcpClient._validate_pool([{'data': {'pagination': {'total': 2}, 'item': [{'thscode': '600519.SH'}]}}])
        with self.assertRaises(RuntimeError):
            FuyaoMcpClient._validate_pool([{'data': {'pagination': {'total': 2}, 'item': [{'thscode': '600519.SH'}, {'thscode': '600519.SH'}]}}])

    def test_api_is_read_only_validates_dates_and_exposes_dependencies(self):
        settings = {'storage': {'data_dir': 'data'}, 'market': {}}
        with patch.object(app_module, 'ROOT', self.root), patch.object(app_module, 'load_settings', return_value=settings):
            client = TestClient(app_module.app)
            try:
                self.assertEqual(client.get('/api/opening-auction/daily-records').json(), [])
                self.assertFalse((self.root / 'data').exists())
                status = client.get('/api/opening-auction/status').json()
                self.assertEqual(status['timezone'], 'Asia/Shanghai')
                self.assertFalse((self.root / 'data').exists())
                repository = OpeningAuctionRepository(self.root / 'data')
                record_id = repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat())
                repository.update_daily_record(record_id=record_id, status='awaiting_rules', reason='等待规则',
                                      finished_at=self.current.isoformat(), payload={'sources': {}})
                rows = client.get('/api/opening-auction/daily-records?day=2026-12-04').json()
                self.assertEqual(len(rows), 1)
                self.assertNotIn('payload', rows[0])
                detail = client.get('/api/opening-auction/daily-records/evening_summary/2026-12-04').json()
                self.assertEqual(detail['payload'], {'sources': {}})
                self.assertEqual(client.get('/api/opening-auction/daily-records?day=invalid').status_code, 422)
                self.assertEqual(client.get('/api/opening-auction/daily-records?limit=101').status_code, 422)
                self.assertEqual(client.get('/api/opening-auction/daily-records/invalid/2026-12-04').status_code, 404)
                self.assertEqual(client.get('/api/opening-auction/daily-records/opening_auction/2026-12-04').status_code, 404)
                self.assertEqual(client.post('/api/opening-auction/daily-records').status_code, 405)
            finally:
                client.close()

    def test_daily_results_pair_monday_with_friday_evening_summary(self):
        repository = self.service.repository
        started = self.current.isoformat()
        for kind, day in [('evening_summary', '2026-12-04'), ('evening_summary', '2026-12-07'), ('opening_auction', '2026-12-07')]:
            record_id = repository.create_daily_record(kind, day, started)
            repository.update_daily_record(record_id=record_id, status='success', reason='',
                                  finished_at=started, result={'summary': day})
        calendar = lambda day: {'previous_trading_day': date(2026, 12, 4), 'is_trading_day': True}
        result = OpeningAuctionService(self.root, self.settings, calendar_context=lambda: {
            'day': date(2026, 12, 7), **calendar(date(2026, 12, 7))}).get_day(date(2026, 12, 7))
        self.assertEqual(result['evening_summary']['trade_date'], '2026-12-04')
        self.assertEqual(result['opening_auction']['trade_date'], '2026-12-07')
        missing = OpeningAuctionService(self.root, self.settings, calendar_context=lambda: {
            'day': date(2026, 12, 8), 'previous_trading_day': date(2026, 12, 7),
            'is_trading_day': True}).get_day(date(2026, 12, 8))
        self.assertIsNone(missing['opening_auction'])
        self.assertEqual(missing['evening_summary_day'], '2026-12-07')

    def test_analysis_error_keeps_raw_markdown_without_analysis_report(self):
        self.provider.collect_evening_summary.return_value = evening_payload()
        self.service.reporter = Mock()
        self.service.reporter.generate.side_effect = RuntimeError('analysis unavailable')
        self.service.run_stage('evening_summary')
        row = self.service.repository.get_daily_record('evening_summary', '2026-12-04')
        self.assertEqual(row['status'], 'analysis_failed')
        self.assertIsNotNone(row['payload'])
        self.assertIsNone(row['analysis_path'])
        self.assertTrue((self.root / 'opening_auction/2026-12-04/2026-12-04_evening_facts.md').exists())
        self.assertTrue((self.root / 'opening_auction/2026-12-04/2026-12-04_evening_raw.json').exists())

    def test_price_adapter_requests_unadjusted_daily_history(self):
        async def session(operation):
            async def call(name, arguments):
                self.assertEqual(name, 'get_a_share_prices_historical')
                self.assertEqual(arguments['thscode'], '600519.SH')
                self.assertEqual(arguments['interval'], '1d')
                self.assertEqual(arguments['adjust'], 'none')
                self.assertLess(arguments['start'], arguments['end'])
                return {'data': {'item': []}}
            return await operation(call)
        client = FuyaoMcpClient()
        with patch.object(client, '_with_session', session):
            self.assertEqual(client.collect_daily_prices('600519.SH', date(2026, 12, 4), date(2026, 12, 9)), [])

    def test_performance_uses_trading_days_and_stops_at_t_plus_three(self):
        self.current = datetime(2026, 12, 14, 16, tzinfo=SHANGHAI)
        repository = self.service.repository
        record_id = repository.create_daily_record('opening_auction', '2026-12-04', self.current.isoformat())
        repository.update_daily_record(record_id=record_id, status='success', reason='', finished_at=self.current.isoformat(),
                              result={'summary': '候选', 'selected_stocks': ['600519.SH']})
        days = [date(2026, 12, value) for value in (4, 7, 8, 9, 10, 11, 14)]
        self.provider.collect_daily_prices.return_value = [
            {'date_ms': int(datetime(2026, 12, value, tzinfo=SHANGHAI).timestamp() * 1000),
             'open_price': 100 + value, 'close_price': 101 + value} for value in (4, 7, 9)]
        with patch('market_trading_bot.service.OpeningAuctionService.MarketProvider') as market:
            market.return_value.trading_calendar.return_value = days
            self.service.refresh_performance()
        self.provider.collect_daily_prices.assert_called_once_with('600519.SH', days[0], days[3])
        records = repository.list_performance()
        self.assertEqual([row['trade_date'] for row in records], ['2026-12-04', '2026-12-07', '2026-12-08', '2026-12-09'])
        self.assertIsNone(records[2]['close_price'])
        self.assertEqual(records[3]['close_price'], 110)

    def test_startup_recovery_is_enqueued_after_calendar_preparation(self):
        events = []
        root = Path(__file__).resolve().parents[3] / 'dev'
        evening_summary = Mock()
        evening_summary.enabled = True
        evening_summary.evening_summary_time = datetime(2026, 12, 4, 23, 0, tzinfo=SHANGHAI).time()
        evening_summary.opening_auction_time = datetime(2026, 12, 4, 9, 25, tzinfo=SHANGHAI).time()
        def add_job(function, *args, **kwargs):
            if kwargs.get('id') == '_opening_auction_startup':
                events.append('evening_summary_recovery')
        # 独立临时配置和锁，不触及部署数据；不启动真实调度线程。
        config = self.root / 'market_trading_bot/config'
        config.mkdir(parents=True)
        shutil.copytree(root / 'market_trading_bot/config', config, dirs_exist_ok=True)
        scheduler = TaskScheduler(self.root)
        with patch('market_trading_bot.TaskScheduler.OpeningAuctionService', return_value=evening_summary), \
                patch.object(scheduler.timer, 'start'), \
                patch.object(scheduler.timer, 'add_job', side_effect=add_job), \
                patch.object(scheduler, 'prepare_calendar_context', side_effect=lambda: events.append('calendar')):
            try:
                scheduler.start()
            finally:
                scheduler.stop()
        self.assertLess(events.index('calendar'), events.index('evening_summary_recovery'))

    def test_sentiment_history_api_returns_chronological_points_and_tier_bands(self):
        settings = {'storage': {'data_dir': 'data'}, 'market': {}}
        with patch.object(app_module, 'ROOT', self.root), patch.object(app_module, 'load_settings', return_value=settings):
            client = TestClient(app_module.app)
            try:
                empty = client.get('/api/opening-auction/sentiment-history').json()
                self.assertIsNone(empty['latest'])
                self.assertEqual(empty['points'], [])
                self.assertEqual([item['tier'] for item in empty['tiers']], ['冰点', '修复', '正常', '高潮', '过热'])
                self.assertEqual([item['position_pct'] for item in empty['tiers']], [20, 60, 100, 60, 30])
                self.assertFalse((self.root / 'data').exists())

                repository = OpeningAuctionRepository(self.root / 'data')
                samples = [
                    ('2026-12-02', {'scoring': {'market_sentiment': {'score': 16.4, 'tier': '冰点', 'tier_key': 'freezing', 'position_multiplier': 0.2}}}),
                    ('2026-12-03', {'sources': {}}),
                    ('2026-12-04', {'scoring': {'market_sentiment': {'score': 62.5, 'tier': '正常', 'tier_key': 'normal', 'position_multiplier': 1.0}}}),
                ]
                for day_str, payload in samples:
                    record_id = repository.create_daily_record('evening_summary', day_str, self.current.isoformat())
                    repository.update_daily_record(
                        record_id=record_id, status='success', reason='',
                        finished_at=self.current.isoformat(), payload=payload,
                    )

                history = client.get('/api/opening-auction/sentiment-history?limit=30').json()
                self.assertEqual([p['trade_date'] for p in history['points']], ['2026-12-02', '2026-12-04'])
                self.assertEqual(history['points'][0]['position_pct'], 20)
                self.assertEqual(history['latest']['trade_date'], '2026-12-04')
                self.assertEqual(history['latest']['tier'], '正常')
                self.assertEqual(history['latest']['position_pct'], 100)
                self.assertEqual(client.get('/api/opening-auction/sentiment-history?limit=181').status_code, 422)
            finally:
                client.close()

    def test_dual_track_v1_v2_morning_auction_and_strategy_performance(self):
        evening_data = {
            'trade_date': '2026-12-04',
            'scoring': {
                'market_sentiment': {'score': 64.0, 'tier': '正常', 'position_multiplier': 1.0},
                'candidates': [
                    {'thscode': '600101.SH', 'name': '接力核心', 'tier': 'A', 'score': 82.0, 'continue_day_cnt': 2, 'sector_name': '顶级算力'},
                ],
                'sector_scan_pools': [
                    {
                        'sector_code': '885100.TI', 'sector_name': '顶级算力', 'sector_score': 84.0,
                        'sector_tier': '顶级主线', 'leader_code': '600101.SH', 'leader_name': '接力核心',
                        'scan_symbols': ['600201.SH'], 'scan_count': 1,
                    }
                ],
            },
        }
        record_id = self.service.repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat())
        self.service.repository.update_daily_record(
            record_id=record_id, status='success', reason='', finished_at=self.current.isoformat(),
            payload=evening_data, result={'summary': '晚间复盘', 'watch_symbols': ['600101.SH', '600201.SH'], 'report_only': False},
        )
        self.provider.collect_opening_auction.return_value = {
            'trade_date': '2026-12-07', 'ready': True,
            'batches': [{'data': {'item': [
                {'thscode': '600101.SH', 'name': '接力核心', 'auction_price': 15.5, 'auction_pct': 3.2,
                 'auction_amount': 42_000_000, 'auction_volume_ratio': 2.5, 'auction_yesterday_ratio_pct': 8.0, 'auction_unmatched': 1200},
                {'thscode': '600201.SH', 'name': '算力中军', 'auction_price': 25.0, 'auction_pct': 3.6,
                 'auction_amount': 60_000_000, 'auction_volume_ratio': 2.8, 'auction_yesterday_ratio_pct': 7.5, 'auction_unmatched': 2500},
            ]}}],
        }
        self.monday()
        OpeningAuctionTask(self.service).run_opening_auction()
        row = self.service.repository.get_daily_record('opening_auction', '2026-12-07')
        self.assertEqual(row['status'], 'success')
        self.assertEqual(set(row['result']['strategies'].keys()), {'v1', 'v2'})
        self.assertEqual([item['symbol'] for item in row['result']['strategies']['v1']['selected_stocks']], ['600101.SH'])
        self.assertEqual([item['symbol'] for item in row['result']['strategies']['v2']['selected_stocks']], ['600201.SH'])
        perf = self.service.repository.list_performance(selection_date='2026-12-07')
        self.assertEqual({(item['strategy_id'], item['symbol']) for item in perf}, {('v1', '600101.SH'), ('v2', '600201.SH')})
        with self.service.repository._connect() as connection:
            v1_rows = {row['symbol'] for row in connection.execute('SELECT symbol FROM v_perf_opening_auction_v1').fetchall()}
            v2_rows = {row['symbol'] for row in connection.execute('SELECT symbol FROM v_perf_opening_auction_v2').fetchall()}
        self.assertEqual(v1_rows, {'600101.SH'})
        self.assertEqual(v2_rows, {'600201.SH'})

    def test_strategy_curves_api_computes_t1_compounded_returns(self):
        settings = {'storage': {'data_dir': 'data'}, 'market': {}}
        with patch.object(app_module, 'ROOT', self.root), patch.object(app_module, 'load_settings', return_value=settings):
            client = TestClient(app_module.app)
            try:
                empty = client.get('/api/opening-auction/strategy-curves').json()
                self.assertEqual([item['strategy_id'] for item in empty['strategies']], ['v1', 'v2'])
                self.assertEqual(empty['strategies'][0]['points'], [])
                self.assertFalse((self.root / 'data').exists())

                repository = OpeningAuctionRepository(self.root / 'data')
                for day_str, picks in [
                    ('2026-12-07', [{'symbol': '600101.SH', 'strategy_id': 'v1'}, {'symbol': '600201.SH', 'strategy_id': 'v2'}]),
                    ('2026-12-08', [{'symbol': '600102.SH', 'strategy_id': 'v1'}]),
                ]:
                    rec_id = repository.create_daily_record('opening_auction', day_str, self.current.isoformat())
                    repository.update_daily_record(
                        record_id=rec_id, status='success', reason='',
                        finished_at=self.current.isoformat(), result={'summary': day_str, 'selected_stocks': picks},
                    )
                repository.save_prices('2026-12-07', '600101.SH', 0, '2026-12-07', open_price=10.0, close_price=10.5)
                repository.save_prices('2026-12-07', '600101.SH', 1, '2026-12-08', open_price=10.6, close_price=11.0)
                repository.save_prices('2026-12-08', '600102.SH', 0, '2026-12-08', open_price=20.0, close_price=19.8)
                repository.save_prices('2026-12-08', '600102.SH', 1, '2026-12-09', open_price=19.5, close_price=19.0)
                repository.save_prices('2026-12-07', '600201.SH', 0, '2026-12-07', open_price=20.0, close_price=20.4)
                repository.save_prices('2026-12-07', '600201.SH', 1, '2026-12-08', open_price=20.5, close_price=21.0)

                data = client.get('/api/opening-auction/strategy-curves').json()
                curves = {item['strategy_id']: item for item in data['strategies']}
                # v1: day1 +10.0%, day2 -5.0% -> 1.10 * 0.95 = 1.045 (+4.5%)
                self.assertEqual(curves['v1']['trade_count'], 2)
                self.assertEqual(curves['v1']['win_rate_pct'], 50.0)
                self.assertEqual(curves['v1']['cum_return_pct'], 4.5)
                self.assertEqual([p['cum_return_pct'] for p in curves['v1']['points']], [10.0, 4.5])
                # v2: day1 +5.0%
                self.assertEqual(curves['v2']['trade_count'], 1)
                self.assertEqual(curves['v2']['win_rate_pct'], 100.0)
                self.assertEqual(curves['v2']['cum_return_pct'], 5.0)
            finally:
                client.close()

    def test_opening_auction_logs_persist_and_support_strategy_filtering(self):
        settings = {
            'storage': {'data_dir': 'data'},
            'market': {},
            'logging': {'directory': 'logs', 'retention_dates': 30, 'level': 'INFO'},
        }
        with patch.object(app_module, 'ROOT', self.root), patch.object(app_module, 'load_settings', return_value=settings):
            client = TestClient(app_module.app)
            try:
                empty = client.get('/api/opening-auction/logs/2026-12-07').json()
                self.assertFalse(empty['exists'])
                self.assertEqual(empty['lines'], [])
                self.assertFalse((self.root / 'logs').exists())

                service = OpeningAuctionService(
                    self.root / 'data', settings, lambda: self.current, self.context, provider=self.provider)
                rec_id = service.repository.create_daily_record('evening_summary', '2026-12-04', self.current.isoformat())
                service.repository.update_daily_record(
                    record_id=rec_id, status='success', reason='', finished_at=self.current.isoformat(),
                    payload={'trade_date': '2026-12-04', 'scoring': {
                        'market_sentiment': {'score': 64.0, 'tier': '正常', 'position_multiplier': 1.0},
                        'candidates': [{'thscode': '600101.SH', 'name': '接力核心', 'tier': 'A', 'score': 82.0, 'continue_day_cnt': 2, 'sector_name': '算力'}],
                        'sector_scan_pools': [],
                    }},
                    result={'summary': '晚间复盘', 'watch_symbols': ['600101.SH'], 'report_only': False},
                )
                self.monday()
                with patch('market_trading_bot.log.StrategyLogger.datetime') as mock_dt:
                    mock_dt.fromtimestamp.return_value = self.current
                    service.run_stage('opening_auction')
                res = client.get('/api/opening-auction/logs/2026-12-07').json()
                self.assertTrue(res['exists'])
                self.assertTrue(any('早盘集合竞价采集开始' in line for line in res['lines']))
                self.assertTrue(any('strategy=v1' in line for line in res['lines']))
                self.assertTrue(any('strategy=v2' in line for line in res['lines']))
            finally:
                client.close()
