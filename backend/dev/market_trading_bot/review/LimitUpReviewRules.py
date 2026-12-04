"""可替换的复盘与选股规则；没有定义规则时不伪造结果。"""


class LimitUpReviewRules:
    version = 'unconfigured'

    def review(self, trade_date, market_data):
        """后续返回包含 summary 与 watch_symbols 的复盘结果；None 表示尚未配置。"""
        return None

    def select(self, trade_date, previous_review, auction_data):
        """后续返回包含 summary 与 selections 的选股结果；None 表示尚未配置。"""
        return None
