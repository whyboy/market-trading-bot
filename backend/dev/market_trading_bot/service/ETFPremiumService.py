"""读取纳指 ETF 监控快照，并基于原始价量计算展示指标。"""
from datetime import timedelta
from decimal import Decimal
from market_trading_bot.repository.ETFPremiumRepository import ETFPremiumRepository
from market_trading_bot.task.ETFPremiumTask import ETFPremiumTask


class ETFPremiumService:
    def __init__(self, directory):
        self.repository = ETFPremiumRepository(directory)

    @staticmethod
    def _premium(row):
        if row is None or row['status'] != 'ready':
            return None
        return (Decimal(row['close_price']) / Decimal(row['official_unit_nav']) - 1) * 100

    @staticmethod
    def _book(symbol, saved):
        row = {'symbol': symbol, 'status': saved['status'] if saved else 'missing_data',
               'quoted_at': saved['quoted_at'] if saved else None}
        for side in ('bid', 'ask'):
            levels = []
            for rank in range(1, 4):
                price = saved[f'{side}_{rank}_price'] if saved else None
                quantity = saved[f'{side}_{rank}_quantity'] if saved else None
                amount = Decimal(price) * quantity if price is not None else None
                levels.append({'price': price, 'quantity': quantity, 'amount': amount})
            row[side] = levels
            row[f'{side}_total'] = (sum(level['amount'] or Decimal(0) for level in levels)
                                    if row['status'] == 'ready' else None)
        return row

    def snapshot(self, today):
        """汇总最新折溢价和盘口快照，以及近 90 天的价格与溢价趋势。"""
        start = (today - timedelta(days=ETFPremiumTask.window_days - 1)).isoformat()
        records = self.repository.premiums(start)
        dates = sorted({row['trade_date'] for row in records})
        as_of = dates[-1] if dates and dates[-1] >= start else None
        previous_day = dates[-2] if len(dates) > 1 else None
        saved = {(row['trade_date'], row['symbol']): row for row in records}
        orderbooks = self.repository.orderbooks()
        stats = []
        trend_dates = [day for day in dates if day >= start]
        series = {}
        price_series = {}
        for symbol in ETFPremiumTask.symbols:
            row = saved.get((as_of, symbol))
            previous_row = saved.get((previous_day, symbol))
            current = self._premium(row)
            previous = self._premium(previous_row)
            change = current - previous if current is not None and previous is not None else None
            stats.append({'symbol': symbol, 'premium': current, 'change': change,
                          'close_price': row['close_price'] if row else None,
                          'official_unit_nav': row['official_unit_nav'] if row else None,
                          'previous_close_price': previous_row['close_price'] if previous_row else None,
                          'previous_official_unit_nav': previous_row['official_unit_nav'] if previous_row else None,
                          'previous_status': previous_row['status'] if previous_row else None,
                          'status': row['status'] if row else 'missing_data'})
            history = [saved.get((day, symbol)) for day in trend_dates]
            series[symbol] = [self._premium(item) for item in history]
            price_series[symbol] = [
                Decimal(item['close_price']) if item and item['close_price'] is not None else None
                for item in history
            ]
        stats.sort(key=lambda row: (row['premium'] is None, -(row['premium'] or Decimal(0))))
        return {
            'symbols': ETFPremiumTask.symbols, 'trade_date': as_of,
            'updated_at': max((row['updated_at'] for row in records if row['trade_date'] == as_of), default=None),
            'stats': stats, 'trend_dates': trend_dates, 'series': series, 'price_series': price_series,
            'orderbook_date': next((row['trade_date'] for row in orderbooks.values()), None),
            'orderbooks': [self._book(symbol, orderbooks.get(symbol)) for symbol in ETFPremiumTask.symbols],
        }
