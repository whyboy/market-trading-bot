"""未定义集合竞价规则时保持明确的待配置状态。"""
import unittest
from datetime import date
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy import OpeningAuctionStrategy


class OpeningAuctionStrategyTests(unittest.TestCase):
    def test_unconfigured_rules_do_not_generate_results(self):
        strategy = OpeningAuctionStrategy()
        self.assertEqual(strategy.version, 'unconfigured')
        self.assertIsNone(strategy.evening_summary(date(2026, 12, 4), {}))
        self.assertIsNone(strategy.select_stocks(date(2026, 12, 7), {}, {}))
