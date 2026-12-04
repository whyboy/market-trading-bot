"""开盘集合竞价策略：晚间复盘与次日竞价选股，具体规则待定义。"""


class OpeningAuctionStrategy:
    """为研究流水线提供复盘和竞价选股入口，尚不生成交易目标。"""

    version = 'unconfigured'

    def review(self, trade_date, market_data):
        """后续返回包含 summary 与 watch_symbols 的复盘结果；None 表示尚未配置。"""
        return None

    def select(self, trade_date, previous_review, auction_data):
        """后续返回包含 summary 与 selections 的选股结果；None 表示尚未配置。"""
        return None
