"""核对新增 MCP 请求契约和部分来源失败时的保留行为。"""
import asyncio
import time
import unittest
from datetime import date
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from mcp import types
from unittest.mock import AsyncMock, patch


class FuyaoEveningDataTests(unittest.TestCase):
    def test_snapshot_paginates_whole_market(self):
        offsets = []
        async def session(operation, endpoint=None, timeout_seconds=120):
            self.assertIsNone(endpoint)
            self.assertEqual(timeout_seconds, 300)
            async def call(name, arguments):
                self.assertEqual(name, 'get_a_share_prices_snapshot')
                offsets.append(arguments['offset'])
                return {'data': {'total': 201, 'item': []}}
            return await operation(call)
        client = FuyaoMcpClient()
        with patch.object(client, '_with_session', session):
            self.assertEqual(len(client.collect_market_snapshot()['pages']), 3)
        self.assertEqual(offsets, [0, 100, 200])

    def test_indices_use_dated_history_and_separate_endpoint(self):
        async def session(operation, endpoint=None, timeout_seconds=120):
            self.assertEqual(endpoint, 'https://fuyao.aicubes.cn/mcp/a-share-index')
            async def call(name, arguments):
                self.assertEqual(name, 'get_a_share_index_prices_historical')
                self.assertEqual(arguments['thscode'], '000001.SH')
                self.assertEqual(arguments['interval'], '1d')
                self.assertNotIn('adjust', arguments)
                self.assertLess(arguments['start'], arguments['end'])
                return {'data': {'item': []}}
            return await operation(call)
        client = FuyaoMcpClient()
        with patch.object(client, '_with_session', session):
            self.assertEqual(client.collect_index_history('000001.SH', date(2026, 12, 4)), {'data': {'item': []}})

    def test_optional_sources_fail_without_discarding_pools_and_merge_sessions(self):
        sessions = []
        async def session(operation, endpoint=None, timeout_seconds=120):
            sessions.append((endpoint, timeout_seconds))
            if endpoint == FuyaoMcpClient.index_endpoint:
                raise RuntimeError('private index error')
            async def call(name, arguments):
                if name.endswith('limit_down_pool') or name == 'get_a_share_prices_snapshot':
                    raise RuntimeError('private diagnostic')
                if name == 'get_a_share_special_data_abnormal_monitor_list':
                    return {'tool': name, 'arguments': arguments, 'data': {'item': [], 'pagination': {'page': 1, 'has_next': False}}}
                return {'tool': name, 'arguments': arguments, 'data': {'item': [], 'pagination': {'pages': 0, 'total': 0}}}
            return await operation(call)
        client = FuyaoMcpClient()
        with patch.object(client, '_with_session', session):
            result = client.collect_evening_summary(date(2026, 12, 4))
        self.assertEqual(sessions, [(None, 360), (FuyaoMcpClient.index_endpoint, 180)])
        self.assertIn('limit_up_pool', result['sources'])
        self.assertIn('limit_break_pool', result['sources'])
        self.assertNotIn('limit_down_pool', result['sources'])
        self.assertEqual(len(result['collection_warnings']), 5)
        self.assertNotIn('private', str(result))

    def test_index_and_sector_adapters_use_index_endpoint_and_batch_limits(self):
        calls = []
        async def session(operation, endpoint=None, timeout_seconds=120):
            self.assertEqual(endpoint, FuyaoMcpClient.index_endpoint)
            async def call(name, arguments):
                calls.append((name, arguments))
                return {'tool': name, 'arguments': arguments, 'data': {'item': []}}
            return await operation(call)
        client = FuyaoMcpClient()
        symbols_12 = [f'8860{i:02d}.TI' for i in range(12)]
        with patch.object(client, '_with_session', session):
            self.assertEqual(client.collect_stock_sectors([]), {'batches': []})
            self.assertEqual(client.collect_index_snapshots([]), {'batches': []})
            self.assertEqual(client.collect_index_history_batch([], date(2026, 12, 1), date(2026, 12, 4)), {'batches': []})
            client.collect_stock_sectors(['600519.SH', '000001.SZ'], sector_type='cn_concept')
            client.collect_index_constituents('886042.TI')
            client.collect_index_snapshots(['000001.SH', '886042.TI'])
            history = client.collect_index_history_batch(symbols_12, date(2026, 12, 1), date(2026, 12, 4))
        self.assertEqual(len(history['batches']), 2)
        self.assertEqual(calls[0], ('get_a_share_index_constituents_ths_index_list_by_stock',
                                    {'thscode': '600519.SH,000001.SZ', 'type': 'cn_concept'}))
        self.assertEqual(calls[1], ('get_a_share_index_constituents_ths_stock_list', {'thscode': '886042.TI'}))
        self.assertEqual(calls[2], ('get_a_share_index_prices_snapshot', {'thscodes': '000001.SH,886042.TI'}))
        self.assertEqual(calls[3][0], 'get_a_share_index_prices_historical_batch')
        self.assertEqual(len(calls[3][1]['thscodes'].split(',')), 10)
        self.assertEqual(len(calls[4][1]['thscodes'].split(',')), 2)
        self.assertEqual(calls[3][1]['interval'], '1d')
        self.assertLess(calls[3][1]['start'], calls[3][1]['end'])

    def test_a_share_extended_adapters_follow_mcp_contracts_and_pagination(self):
        calls = []
        async def session(operation, endpoint=None, timeout_seconds=120):
            self.assertIsNone(endpoint)
            async def call(name, arguments):
                calls.append((name, arguments))
                if name == 'get_a_share_special_data_abnormal_monitor_list':
                    return {'tool': name, 'arguments': arguments, 'data': {
                        'item': [], 'pagination': {'page': arguments['page'], 'has_next': arguments['page'] < 2}}}
                return {'tool': name, 'arguments': arguments, 'data': {'item': []}}
            return await operation(call)
        client = FuyaoMcpClient()
        symbols_11 = [f'6000{i:02d}.SH' for i in range(11)]
        symbols_51 = [f'0000{i:02d}.SZ' for i in range(51)]
        with patch.object(client, '_with_session', session):
            self.assertEqual(client.collect_daily_prices_batch([], date(2026, 12, 1), date(2026, 12, 4)), {'batches': []})
            self.assertEqual(client.collect_stock_anomalies([]), {'batches': []})
            client.collect_limit_up_statistics(date(2026, 12, 4))
            prices = client.collect_daily_prices_batch(symbols_11, date(2026, 12, 1), date(2026, 12, 4), adjust='none')
            client.collect_hot_stocks(period='hour', limit=50)
            client.collect_hot_stock_rank_trend('300033.SZ', date(2026, 11, 20), date(2026, 12, 4))
            client.collect_dragon_tiger_list(date(2026, 12, 4), board_type='hot_money')
            client.collect_dragon_tiger_institution('301052.SZ', date(2026, 12, 4), range_days=3)
            monitors = client.collect_abnormal_monitors(state='current', size=30)
            anomalies = client.collect_stock_anomalies(symbols_51)
            client.collect_auction_benchmark(date(2026, 12, 4))
        self.assertEqual(len(prices['batches']), 2)
        self.assertEqual(len(monitors['pages']), 2)
        self.assertEqual(len(anomalies['batches']), 2)
        self.assertEqual(calls[0], ('get_a_share_special_data_limit_up_statistics', {'date': '2026-12-04'}))
        self.assertEqual(calls[1][0], 'get_a_share_prices_historical_batch')
        self.assertEqual(calls[1][1]['adjust'], 'none')
        self.assertEqual(len(calls[1][1]['thscodes'].split(',')), 10)
        self.assertEqual(len(calls[2][1]['thscodes'].split(',')), 1)
        self.assertEqual(calls[3], ('get_a_share_special_data_hot_stock_list', {'period': 'hour', 'limit': 50}))
        self.assertEqual(calls[4], ('get_a_share_special_data_hot_stock_rank_trend',
                                    {'thscode': '300033.SZ', 'start_date': '2026-11-20', 'end_date': '2026-12-04'}))
        self.assertEqual(calls[5], ('get_a_share_special_data_dragon_tiger_list',
                                    {'board_type': 'hot_money', 'date': '2026-12-04'}))
        self.assertEqual(calls[6], ('get_a_share_special_data_dragon_tiger_stock_institution',
                                    {'thscode': '301052.SZ', 'date': '2026-12-04', 'range_days': 3}))
        self.assertEqual(calls[7], ('get_a_share_special_data_abnormal_monitor_list',
                                    {'state': 'current', 'page': 1, 'size': 30}))
        self.assertEqual(calls[8], ('get_a_share_special_data_abnormal_monitor_list',
                                    {'state': 'current', 'page': 2, 'size': 30}))
        self.assertEqual(calls[9][0], 'get_a_share_special_data_anomaly_analysis_stock')
        self.assertEqual(len(calls[9][1]['thscodes'].split(',')), 50)
        self.assertEqual(len(calls[10][1]['thscodes'].split(',')), 1)
        self.assertEqual(calls[11], ('get_a_share_auction_short_term_benchmark', {'date': '2026-12-04'}))

    def test_snapshot_fetches_pages_with_bounded_concurrency_and_preserves_order(self):
        active = 0
        peak = 0

        async def session(operation, endpoint=None, timeout_seconds=120):
            async def call(name, arguments):
                nonlocal active, peak
                self.assertEqual(name, 'get_a_share_prices_snapshot')
                active += 1
                peak = max(peak, active)
                try:
                    await asyncio.sleep(0.015)
                    return {'data': {'total': 5400, 'offset': arguments['offset'], 'item': []}}
                finally:
                    active -= 1
            return await operation(call)

        client = FuyaoMcpClient()
        started = time.monotonic()
        with patch.object(client, '_with_session', side_effect=session):
            snapshot = client.collect_market_snapshot()
        elapsed = time.monotonic() - started

        pages = snapshot['pages']
        self.assertEqual(len(pages), 54)
        self.assertEqual([page['data']['offset'] for page in pages], list(range(0, 5400, 100)))
        self.assertEqual(peak, client.snapshot_concurrency)
        # 54 页每页 15ms：串行约 0.81s，5 并发应显著低于 0.45s
        self.assertLess(elapsed, 0.45)

    def test_index_nullable_adjust_preserves_payload_and_checks_price_fields(self):
        schema = {'type': 'object', 'properties': {'data': {'type': 'object', 'properties': {
            'adjust': {'type': 'string'}, 'item': {'type': 'array', 'items': {'type': 'object',
                'properties': {'close_price': {'type': 'number'}, 'date_ms': {'type': 'integer'}}}}}}}}
        envelope = {'code': 0, 'data': {'adjust': None, 'item': [{'close_price': 3800, 'date_ms': 1796313600000}]}}
        session = AsyncMock()
        session.send_request.return_value = types.CallToolResult(content=[], structuredContent=envelope)
        result = asyncio.run(FuyaoMcpClient._call_index_history(session, 'get_a_share_index_prices_historical', {}, schema))
        self.assertIsNone(result.structuredContent['data']['adjust'])
        self.assertEqual(schema['properties']['data']['properties']['adjust']['type'], 'string')
        envelope['data']['item'][0]['close_price'] = 'invalid-price'
        session.send_request.return_value = types.CallToolResult(content=[], structuredContent=envelope)
        with self.assertRaisesRegex(RuntimeError, '字段格式错误'):
            asyncio.run(FuyaoMcpClient._call_index_history(session, 'get_a_share_index_prices_historical', {}, schema))
