"""验证早盘 V1（涨停接力）与 V2（主线板块扫竞价）双轨选股规则。"""
import unittest
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy_v1 import OpeningAuctionStrategy_v1
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy_v2 import OpeningAuctionStrategy_v2


def _auction_payload(items):
    return {'trade_date': '2026-12-07', 'ready': True, 'batches': [{'data': {'item': items}}]}


class OpeningAuctionStrategyTests(unittest.TestCase):
    def test_v1_relay_selects_healthy_gap_and_excludes_extremes(self):
        evening = {
            'scoring': {
                'market_sentiment': {'score': 62.0, 'tier': '正常', 'position_multiplier': 1.0},
                'candidates': [
                    {'thscode': '600101.SH', 'name': '接力核心', 'tier': 'A', 'score': 82.0, 'continue_day_cnt': 3, 'sector_name': '算力'},
                    {'thscode': '600102.SH', 'name': '一字顶死', 'tier': 'A', 'score': 88.0, 'continue_day_cnt': 4, 'sector_name': '算力'},
                    {'thscode': '600103.SH', 'name': '核按钮', 'tier': 'B', 'score': 68.0, 'continue_day_cnt': 2, 'sector_name': '算力'},
                    {'thscode': '600104.SH', 'name': '无量观察', 'tier': 'B', 'score': 66.0, 'continue_day_cnt': 1, 'sector_name': '算力'},
                    {'thscode': '600105.SH', 'name': '排除股', 'tier': 'C', 'score': 45.0, 'continue_day_cnt': 1, 'sector_name': '算力'},
                ],
            }
        }
        strategy = OpeningAuctionStrategy_v1()
        self.assertEqual(strategy.watch_symbols(evening), ['600101.SH', '600102.SH', '600103.SH', '600104.SH'])
        auction = _auction_payload([
            {'thscode': '600101.SH', 'name': '接力核心', 'auction_price': 15.5, 'auction_pct': 3.2,
             'auction_amount': 42_000_000, 'auction_volume_ratio': 2.6, 'auction_yesterday_ratio_pct': 8.5, 'auction_unmatched': 1200},
            {'thscode': '600102.SH', 'name': '一字顶死', 'auction_price': 22.0, 'auction_pct': 10.0,
             'auction_amount': 50_000_000, 'auction_volume_ratio': 1.8, 'auction_yesterday_ratio_pct': 5.0, 'auction_unmatched': 50000},
            {'thscode': '600103.SH', 'name': '核按钮', 'auction_price': 9.2, 'auction_pct': -5.5,
             'auction_amount': 35_000_000, 'auction_volume_ratio': 2.0, 'auction_yesterday_ratio_pct': 6.0, 'auction_unmatched': -8000},
            {'thscode': '600104.SH', 'name': '无量观察', 'auction_price': 10.2, 'auction_pct': 2.0,
             'auction_amount': 5_000_000, 'auction_volume_ratio': 1.5, 'auction_yesterday_ratio_pct': 2.0, 'auction_unmatched': 0},
        ])
        result = strategy.select_stocks('2026-12-07', evening, auction)
        self.assertEqual(result['strategy_id'], 'v1')
        self.assertEqual([item['symbol'] for item in result['selected_stocks']], ['600101.SH'])
        self.assertEqual(result['rejected_count'], 3)
        self.assertGreaterEqual(result['selected_stocks'][0]['auction_score'], 80.0)

    def test_v2_sector_scan_checks_leader_veto_and_ranks_constituents(self):
        evening = {
            'scoring': {
                'market_sentiment': {'score': 65.0, 'tier': '正常', 'position_multiplier': 1.0},
                'sector_scan_pools': [
                    {
                        'sector_code': '885100.TI', 'sector_name': '顶级算力', 'sector_score': 84.0,
                        'sector_tier': '顶级主线', 'leader_code': '600200.SH', 'leader_name': '算力龙头',
                        'scan_symbols': ['600201.SH', '600202.SH'],
                    },
                    {
                        'sector_code': '885200.TI', 'sector_name': '弱龙头支线', 'sector_score': 70.0,
                        'sector_tier': '优质支线', 'leader_code': '600300.SH', 'leader_name': '核按钮龙头',
                        'scan_symbols': ['600301.SH'],
                    },
                ],
            }
        }
        strategy = OpeningAuctionStrategy_v2()
        self.assertEqual(strategy.watch_symbols(evening), ['600200.SH', '600201.SH', '600202.SH', '600300.SH', '600301.SH'])
        auction = _auction_payload([
            {'thscode': '600200.SH', 'name': '算力龙头', 'auction_price': 30.0, 'auction_pct': 4.1,
             'auction_amount': 80_000_000, 'auction_volume_ratio': 3.0, 'auction_yesterday_ratio_pct': 9.0, 'auction_unmatched': 5000},
            {'thscode': '600201.SH', 'name': '算力中军', 'auction_price': 25.0, 'auction_pct': 3.5,
             'auction_amount': 60_000_000, 'auction_volume_ratio': 2.8, 'auction_yesterday_ratio_pct': 7.5, 'auction_unmatched': 2000},
            {'thscode': '600202.SH', 'name': '弱跟风', 'auction_price': 12.0, 'auction_pct': 0.2,
             'auction_amount': 20_000_000, 'auction_volume_ratio': 1.0, 'auction_yesterday_ratio_pct': 1.0, 'auction_unmatched': 0},
            {'thscode': '600300.SH', 'name': '核按钮龙头', 'auction_price': 18.0, 'auction_pct': -4.5,
             'auction_amount': 50_000_000, 'auction_volume_ratio': 2.5, 'auction_yesterday_ratio_pct': 8.0, 'auction_unmatched': -9000},
            {'thscode': '600301.SH', 'name': '被连累成分股', 'auction_price': 14.0, 'auction_pct': 3.2,
             'auction_amount': 30_000_000, 'auction_volume_ratio': 2.4, 'auction_yesterday_ratio_pct': 6.0, 'auction_unmatched': 1000},
        ])
        result = strategy.select_stocks('2026-12-07', evening, auction)
        self.assertEqual(result['strategy_id'], 'v2')
        self.assertEqual([item['symbol'] for item in result['selected_stocks']], ['600201.SH'])
        checks = {item['sector_name']: item for item in result['sector_checks']}
        self.assertTrue(checks['顶级算力']['passed'])
        self.assertFalse(checks['弱龙头支线']['passed'])
