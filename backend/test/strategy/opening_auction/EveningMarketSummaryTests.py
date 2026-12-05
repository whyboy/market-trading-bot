"""晚间事实摘要：日期、口径、缺失值与输入完整性。"""
import copy
import unittest
from datetime import datetime
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.strategy.opening_auction.EveningMarketSummary import EveningMarketSummary
from market_trading_bot.strategy.opening_auction.EveningScoringEngine import EveningScoringEngine


def evening_payload():
    stamp = int(datetime(2026, 12, 4, 15, tzinfo=SHANGHAI).timestamp() * 1000)
    previous = int(datetime(2026, 12, 3, 15, tzinfo=SHANGHAI).timestamp() * 1000)
    def pool(name, rows):
        return {'pages': [{'tool': 'get_a_share_special_data_' + name, 'arguments': {'date_ms': stamp},
                           'request_id': name, 'data': {'timestamp': stamp, 'pagination': {'total': len(rows)}, 'item': rows}}]}
    up = [{'thscode': '600001.SH', 'name': '测试甲', 'continue_day_cnt': 3, 'limit_up_reason': '机器人', 'seal_money': 1000000},
          {'thscode': '600002.SH', 'name': '测试乙', 'continue_day_cnt': 1, 'limit_up_reason': '机器人'},
          {'thscode': '600003.SH', 'name': '测试丙', 'continue_day_cnt': 1, 'limit_up_reason': '半导体'}]
    sources = {name: pool(name, rows) for name, rows in (
        ('limit_up_pool', up), ('limit_down_pool', []), ('limit_break_pool', [{'thscode': '600004.SH'}]))}
    sources['indices'] = {symbol: {'tool': 'get_a_share_index_prices_historical', 'arguments': {'thscode': symbol},
        'data': {'item': [{'date_ms': previous, 'close_price': 100},
                          {'date_ms': stamp, 'close_price': 102, 'turnover': 100000000}]}}
        for symbol in EveningMarketSummary.index_names}
    sources['market_snapshot'] = {'pages': [{'tool': 'get_a_share_prices_snapshot', 'arguments': {'offset': 0},
        'data': {'timestamp': stamp, 'total': 4, 'item': [
            {'thscode': '600001.SH', 'volume': 10, 'price_change_ratio_pct': 2, 'turnover': 100},
            {'thscode': '600002.SH', 'volume': 10, 'price_change_ratio_pct': -1, 'turnover': 200},
            {'thscode': '600003.SH', 'volume': 10, 'price_change_ratio_pct': 0, 'turnover': 300},
            {'thscode': '600004.SH', 'volume': 0, 'price_change_ratio_pct': 0, 'turnover': 0}]}}]}
    return {'trade_date': '2026-12-04', 'sources': sources}


class EveningMarketSummaryTests(unittest.TestCase):
    def test_known_facts_and_no_mutation(self):
        payload = evening_payload()
        original = copy.deepcopy(payload)
        result = EveningMarketSummary().build('2026-12-04', payload)
        self.assertEqual(result['sentiment'], {'limit_up_count': 3, 'limit_down_count': 0,
                         'limit_break_count': 1, 'break_rate_pct': 25, 'highest_board': 3})
        self.assertEqual(result['breadth'], {'advancing': 1, 'declining': 1, 'unchanged': 1, 'valid_count': 3, 'turnover': 600})
        self.assertEqual(result['indices'][0]['change_pct'], 2)
        self.assertEqual(result['themes'][0]['share_pct'], 66.67)
        self.assertEqual(len(result['warnings']), 1)
        self.assertIn('无法逐股核验', result['warnings'][0])
        self.assertEqual(payload, original)

    def test_missing_is_not_zero_and_empty_denominator_is_unknown(self):
        result = EveningMarketSummary().build('2026-12-04', {'trade_date': '2026-12-04', 'sources': {}})
        self.assertIsNone(result['sentiment']['limit_up_count'])
        self.assertIsNone(result['breadth']['turnover'])
        payload = evening_payload()
        for name in ('limit_up_pool', 'limit_break_pool'):
            page = payload['sources'][name]['pages'][0]['data']
            page.update(item=[], pagination={'total': 0})
        result = EveningMarketSummary().build('2026-12-04', payload)
        self.assertEqual(result['sentiment']['limit_up_count'], 0)
        self.assertIsNone(result['sentiment']['break_rate_pct'])

    def test_duplicate_incomplete_or_wrong_day_sources_are_rejected(self):
        for mutation in ('duplicate', 'incomplete', 'date'):
            payload = evening_payload()
            page = payload['sources']['limit_up_pool']['pages'][0]['data']
            if mutation == 'duplicate':
                page['item'][1] = page['item'][0]
            elif mutation == 'incomplete':
                page['pagination']['total'] = 4
            else:
                payload['sources']['limit_up_pool']['pages'][0]['arguments']['date_ms'] -= 86400000
            result = EveningMarketSummary().build('2026-12-04', payload)
            self.assertIsNone(result['sentiment']['limit_up_count'])
            self.assertIsNone(result['sentiment']['break_rate_pct'])

    def test_historical_pool_response_time_is_not_trade_date(self):
        payload = evening_payload()
        for name in ('limit_up_pool', 'limit_down_pool', 'limit_break_pool'):
            payload['sources'][name]['pages'][0]['data']['timestamp'] += 86400000
        result = EveningMarketSummary().build('2026-12-04', payload)
        self.assertEqual(result['sentiment']['limit_up_count'], 3)
        self.assertEqual(len(EveningScoringEngine()._limit_up_rows(payload['sources']['limit_up_pool'], '2026-12-04')), 3)

    def test_stale_indices_and_market_breadth_are_not_today(self):
        payload = evening_payload()
        for source in payload['sources']['indices'].values():
            source['data']['item'].pop()
        payload['sources']['market_snapshot']['pages'][0]['data']['timestamp'] -= 86400000
        result = EveningMarketSummary().build('2026-12-04', payload)
        self.assertTrue(all(row['close'] is None for row in result['indices']))
        self.assertIsNone(result['breadth']['advancing'])
        with self.assertRaises(ValueError):
            EveningMarketSummary().build('2026-12-07', payload)

    def test_missing_previous_trading_day_does_not_use_older_close(self):
        result = EveningMarketSummary().build('2026-12-04', evening_payload(), previous_day='2026-12-02')
        self.assertTrue(all(index['change_pct'] is None for index in result['indices']))
        self.assertTrue(all(index['close'] == 102 for index in result['indices']))
