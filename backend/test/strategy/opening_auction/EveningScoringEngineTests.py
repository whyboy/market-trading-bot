"""验证晚间量化评分引擎：情绪5档、板块结构、单标的A/B/C分档与风控降级。"""
import unittest
from datetime import date, datetime, timedelta
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.strategy.opening_auction.EveningMarketSummary import EveningMarketSummary
from market_trading_bot.strategy.opening_auction.EveningScoringEngine import EveningScoringEngine
from strategy.opening_auction.EveningMarketSummaryTests import evening_payload


def _bars(end_day, closes, base_volume=1000.0, base_turnover=1_000_000.0):
    items = []
    start = end_day - timedelta(days=len(closes) - 1)
    for offset, close in enumerate(closes):
        day = start + timedelta(days=offset)
        stamp = int(datetime(day.year, day.month, day.day, 15, tzinfo=SHANGHAI).timestamp() * 1000)
        items.append({'date_ms': stamp, 'close_price': close, 'volume': base_volume, 'turnover': base_turnover})
    return items


class EveningScoringEngineTests(unittest.TestCase):
    def test_market_sentiment_tiers_and_yesterday_premium(self):
        engine = EveningScoringEngine()
        payload = evening_payload()
        summary = EveningMarketSummary().build('2026-12-04', payload)
        # 昨日涨停股 600001.SH (+2%) 和 600002.SH (-1%) -> 平均溢价 +0.5%
        scored = engine.score('2026-12-04', summary, payload, previous_limit_up_codes=['600001.SH', '600002.SH', '600004.SH'])
        sentiment = scored['market_sentiment']
        self.assertEqual(sentiment['yesterday_limit_up_premium_pct'], 0.5)
        self.assertIsNotNone(sentiment['score'])
        self.assertIn(sentiment['tier'], ('冰点', '修复', '正常', '高潮', '过热'))
        self.assertIn(sentiment['position_multiplier'], (0.2, 0.3, 0.6, 1.0))
        self.assertTrue(sentiment['morning_checks'])
        self.assertFalse(scored['news_integrated'])
        self.assertEqual(scored['catalyst_source'], 'sector_and_anomaly')

        # 验证 5 档边界与非单调仓位乘数
        self.assertEqual(engine._sentiment_tier(10), ('冰点', 'freezing', 0.2))
        self.assertEqual(engine._sentiment_tier(35), ('修复', 'recovery', 0.6))
        self.assertEqual(engine._sentiment_tier(60), ('正常', 'normal', 1.0))
        self.assertEqual(engine._sentiment_tier(82), ('高潮', 'climax', 0.6))
        self.assertEqual(engine._sentiment_tier(95), ('过热', 'overheated', 0.3))

    def test_sector_structure_and_candidate_tiers_with_risk_veto(self):
        payload = evening_payload()
        stamp = int(datetime(2026, 12, 4, 15, tzinfo=SHANGHAI).timestamp() * 1000)
        up_rows = [
            {'thscode': '600001.SH', 'name': '强龙甲', 'is_st': False, 'is_new': False,
             'continue_day_cnt': 3, 'limit_up_reason': '机器人', 'limit_up_time': '09:33',
             'open_times': 0, 'seal_money': 300_000_000},
            {'thscode': '600002.SH', 'name': '重点监控乙', 'is_st': False, 'is_new': False,
             'continue_day_cnt': 2, 'limit_up_reason': '机器人', 'limit_up_time': '09:40',
             'open_times': 0, 'seal_money': 200_000_000},
            {'thscode': '600003.SH', 'name': '严重异动丙', 'is_st': False, 'is_new': False,
             'continue_day_cnt': 3, 'limit_up_reason': '机器人', 'limit_up_time': '09:35',
             'open_times': 0, 'seal_money': 250_000_000},
            {'thscode': '600005.SH', 'name': 'ST排除丁', 'is_st': True, 'is_new': False,
             'continue_day_cnt': 2, 'limit_up_reason': '机器人', 'limit_up_time': '09:31',
             'open_times': 0, 'seal_money': 100_000_000},
        ]
        payload['sources']['limit_up_pool']['pages'][0]['data']['item'] = up_rows
        payload['sources']['limit_up_pool']['pages'][0]['data']['pagination']['total'] = len(up_rows)
        payload['sources']['market_snapshot']['pages'][0]['data']['item'] = [
            {'thscode': '600001.SH', 'volume': 1000, 'price_change_ratio_pct': 10.0, 'turnover': 800_000_000},
            {'thscode': '600002.SH', 'volume': 1000, 'price_change_ratio_pct': 10.0, 'turnover': 600_000_000},
            {'thscode': '600003.SH', 'volume': 1000, 'price_change_ratio_pct': 10.0, 'turnover': 700_000_000},
            {'thscode': '600005.SH', 'volume': 1000, 'price_change_ratio_pct': 5.0, 'turnover': 200_000_000},
            {'thscode': '600006.SH', 'volume': 1000, 'price_change_ratio_pct': 6.8, 'turnover': 500_000_000},
        ]
        payload['sources']['market_snapshot']['pages'][0]['data']['total'] = 5
        payload['sources']['stock_sectors'] = {'batches': [{'data': {'item': [
            {'thscode': code, 'index_list': [{'thscode': '886001.TI', 'name': '人形机器人', 'type': 'cn_concept'}]}
            for code in ('600001.SH', '600002.SH', '600003.SH', '600005.SH')
        ]}}]}
        payload['sources']['sector_constituents'] = {'886001.TI': {'data': {'item': [
            {'thscode': code} for code in ('600001.SH', '600002.SH', '600003.SH', '600005.SH', '600006.SH', '600007.SH')
        ]}}}
        sector_bars = _bars(date(2026, 12, 4), [100 + i for i in range(21)], base_turnover=200_000_000.0)
        sector_bars[-1]['turnover'] = 500_000_000.0
        payload['sources']['sector_history'] = {'batches': [{'data': {'item': [{'thscode': '886001.TI', 'item': sector_bars}]}}]}
        stock_bars = _bars(date(2026, 12, 4), [10 + i * 0.2 for i in range(25)], base_volume=1000.0)
        stock_bars[-1]['volume'] = 2000.0
        payload['sources']['stock_history'] = {'batches': [{'data': {'item': [
            {'thscode': code, 'item': stock_bars} for code in ('600001.SH', '600002.SH', '600003.SH')
        ]}}]}
        payload['sources']['hot_stocks'] = {'data': {'item': [{'thscode': '600001.SH', 'rank': 5}]}}
        payload['sources']['dragon_tiger'] = {'data': {'item': [{'thscode': '600001.SH'}]}}
        payload['sources']['stock_anomalies'] = {'batches': [{'data': {'item': [
            {'thscode': '600001.SH', 'reason': '人形机器人订单突破'},
            {'thscode': '600002.SH', 'reason': '机器人概念拉升'},
        ]}}]}
        payload['sources']['abnormal_monitors'] = {'pages': [{'data': {'item': [
            {'thscode': '600002.SH', 'monitor_type': 3, 'monitor_label': '重点监控'},
            {'thscode': '600003.SH', 'monitor_type': 1, 'monitor_label': '严重异动'},
        ]}}]}
        payload['sources']['turnover_rates'] = {
            '600001.SH': {'turnover_rate_pct': 14.5, 'float_market_cap_yi': 85.0},
            '600002.SH': {'turnover_rate_pct': 16.0, 'float_market_cap_yi': 60.0},
            '600003.SH': {'turnover_rate_pct': 12.0, 'float_market_cap_yi': 70.0},
        }
        summary = EveningMarketSummary().build('2026-12-04', payload)
        scored = EveningScoringEngine().score('2026-12-04', summary, payload)

        self.assertEqual(len(scored['sectors']), 1)
        sector = scored['sectors'][0]
        self.assertEqual(sector['name'], '人形机器人')
        self.assertEqual(sector['follower_count'], 1)
        self.assertEqual(sector['leader_code'], '600001.SH')
        self.assertGreaterEqual(sector['score'], 75)
        self.assertIn(sector['tier'], ('顶级主线', '优质支线'))

        by_code = {item['thscode']: item for item in scored['candidates']}
        self.assertEqual(by_code['600001.SH']['tier'], 'A')
        self.assertGreaterEqual(by_code['600001.SH']['score'], 75)
        self.assertEqual(by_code['600002.SH']['tier'], 'B')
        self.assertIn('触发重点监控(降级且最高B类)', by_code['600002.SH']['risk_flags'])
        self.assertEqual(by_code['600003.SH']['tier'], 'C')
        self.assertIn('触发严重异动监控(强制C类)', by_code['600003.SH']['risk_flags'])
        self.assertEqual(by_code['600005.SH']['tier'], 'C')
        self.assertIn('ST标的排除', by_code['600005.SH']['risk_flags'])
        self.assertEqual(scored['summary_counts'], {'A': 1, 'B': 1, 'C': 2, 'total': 4})

        # 验证两层明日跟踪观察池：外层板块分档，内层仅含 A/B 类个股，C 类不进入
        watchlist = scored['watchlist_by_sector']
        self.assertEqual(len(watchlist), 1)
        self.assertEqual(watchlist[0]['sector_name'], '人形机器人')
        self.assertEqual(watchlist[0]['sector_tier'], sector['tier'])
        self.assertEqual([s['thscode'] for s in watchlist[0]['stocks']], ['600001.SH', '600002.SH'])
        self.assertEqual([s['tier'] for s in watchlist[0]['stocks']], ['A', 'B'])
