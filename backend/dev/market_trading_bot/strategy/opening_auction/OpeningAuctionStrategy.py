"""开盘集合竞价策略：晚间复盘与次日竞价选股，具体规则待定义。"""


class OpeningAuctionStrategy:
    """为研究流水线提供复盘和竞价选股入口，尚不生成交易目标。"""

    version = 'unconfigured'

    def review(self, trade_date, market_data):
        """根据晚间行情生成复盘摘要和观察名单，规则未配置时返回 None。"""
        return None

    def select(self, trade_date, previous_review, auction_data):
        """结合上一交易日复盘和竞价数据生成选股结果，规则未配置时返回 None。"""
        return None
