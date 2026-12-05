"""核对新增 MCP 请求契约和部分来源失败时的保留行为。"""
import unittest
from datetime import date
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from unittest.mock import patch


class FuyaoEveningDataTests(unittest.TestCase):
    def test_snapshot_paginates_whole_market(self):
        offsets = []
        async def session(operation):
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
        async def session(operation, endpoint=None):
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

    def test_optional_sources_fail_without_discarding_pools(self):
        async def session(operation):
            async def call(name, arguments):
                if name.endswith('limit_down_pool') or name.endswith('limit_up_ladder'):
                    raise RuntimeError('private diagnostic')
                return {'tool': name, 'arguments': arguments, 'data': {'item': [], 'pagination': {'pages': 0, 'total': 0}}}
            return await operation(call)
        client = FuyaoMcpClient()
        with patch.object(client, '_with_session', session), \
                patch.object(client, 'collect_market_snapshot', side_effect=RuntimeError()), \
                patch.object(client, 'collect_index_history', side_effect=RuntimeError()):
            result = client.collect_evening_summary(date(2026, 12, 4))
        self.assertIn('limit_up_pool', result['sources'])
        self.assertIn('limit_break_pool', result['sources'])
        self.assertNotIn('limit_down_pool', result['sources'])
        self.assertEqual(len(result['collection_warnings']), 6)
        self.assertNotIn('private', str(result))
