"""将 MCP 事实聚合为可复算的晚间摘要，不做选股或情绪分档。"""
import math
from collections import Counter
from datetime import datetime
from market_trading_bot.market.MarketProvider import SHANGHAI


class EveningMarketSummary:
    version = 'evening-facts-v1'
    index_names = {'000001.SH': '上证指数', '399001.SZ': '深证成指', '399006.SZ': '创业板指'}

    def build(self, day, payload, previous_day=None):
        """缺失来源返回空值；所有统计均使用目标交易日数据。"""
        if payload.get('trade_date') != day:
            raise ValueError('晚间数据日期不匹配')
        sources = payload.get('sources', {})
        pools = {name: self._pool(sources.get(name), day) for name in
                 ('limit_up_pool', 'limit_down_pool', 'limit_break_pool')}
        up, down, broken = (pools[name] for name in ('limit_up_pool', 'limit_down_pool', 'limit_break_pool'))
        warnings = [f'{name} 缺失、日期不符或分页不完整' for name, rows in pools.items() if rows is None]
        total = len({row['thscode'] for row in (up or []) + (broken or [])})
        rate = round(len(broken) / total * 100, 2) if up is not None and broken is not None and total else None
        heights = Counter(row['continue_day_cnt'] for row in up or [] if
                          isinstance(row.get('continue_day_cnt'), int) and not isinstance(row['continue_day_cnt'], bool)
                          and row['continue_day_cnt'] >= 1)
        if up and sum(heights.values()) != len(up):
            warnings.append('部分涨停标的缺少有效连板数，最高连板与梯队可能不完整')
        reasons = Counter(row.get('limit_up_reason') or '原因未披露' for row in up or [])
        themes = [{'name': name, 'limit_up_count': count, 'share_pct': round(count / len(up) * 100, 2)}
                  for name, count in sorted(reasons.items(), key=lambda pair: (-pair[1], pair[0]))]
        indices = self._indices(sources.get('indices', {}), day, warnings, previous_day)
        breadth = self._breadth(sources.get('market_snapshot'), day, warnings)
        warnings.extend(payload.get('collection_warnings', []))
        return {'version': self.version, 'trade_date': day, 'indices': indices, 'breadth': breadth,
                'sentiment': {'limit_up_count': len(up) if up is not None else None,
                              'limit_down_count': len(down) if down is not None else None,
                              'limit_break_count': len(broken) if broken is not None else None,
                              'break_rate_pct': rate, 'highest_board': max(heights) if heights else None},
                'ladder': [{'boards': height, 'count': count} for height, count in sorted(heights.items(), reverse=True)],
                'themes': themes, 'stocks': [{key: row.get(key) for key in
                    ('thscode', 'name', 'continue_day_cnt', 'limit_up_reason', 'limit_up_time', 'open_times', 'seal_money')}
                    for row in sorted(up or [], key=lambda row: row['thscode'])],
                'warnings': list(dict.fromkeys(warnings)),
                'unavailable': ['昨日涨停溢价', '情绪五档与仓位乘数', '题材生命周期与催化强度',
                                '单标的评分', '新闻与事件历史'],
                'definitions': {'break_rate_pct': '炸板池家数 / 涨停池与炸板池去重并集家数 × 100%；空分母不计算',
                                'themes': '按涨停原因原文分组，占比以涨停池为分母；并非已确认的题材主线或资金流',
                                'breadth': '同日完整 A 股快照中有效成交且涨跌幅有效的标的；成交额为这些标的之和（元）',
                                'indices': '指定交易日日线相对前一条日线收盘计算涨跌幅，成交额单位元'}}

    @staticmethod
    def _number(value):
        return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None

    @staticmethod
    def _day(timestamp):
        try:
            return datetime.fromtimestamp(timestamp / 1000, SHANGHAI).date().isoformat()
        except (TypeError, ValueError, OverflowError, OSError):
            return None

    def _pool(self, source, day):
        if not isinstance(source, dict) or not isinstance(source.get('pages'), list) or not source['pages']:
            return None
        pages = source['pages']
        if any(self._day(page.get('data', {}).get('timestamp')) != day or
               self._day(page.get('arguments', {}).get('date_ms')) != day for page in pages):
            return None
        rows = [row for page in pages for row in page['data'].get('item', [])]
        total = pages[0]['data'].get('pagination', {}).get('total')
        if len(rows) != total or len({row.get('thscode') for row in rows}) != total or any(not row.get('thscode') for row in rows):
            return None
        return rows

    def _indices(self, sources, day, warnings, previous_day):
        result = []
        for symbol, name in self.index_names.items():
            response = sources.get(symbol, {})
            bars = sorted([bar for bar in response.get('data', {}).get('item', [])
                           if self._day(bar.get('date_ms')) and self._day(bar['date_ms']) <= day], key=lambda bar: bar['date_ms'])
            current = bars[-1] if bars and self._day(bars[-1]['date_ms']) == day else {}
            close = self._number(current.get('close_price'))
            earlier = [bar for bar in bars if self._day(bar['date_ms']) < day]
            previous = self._number(earlier[-1].get('close_price')) if earlier else None
            if previous_day and (not earlier or self._day(earlier[-1]['date_ms']) != previous_day):
                previous = None
            if close is None or close <= 0:
                close = None
                warnings.append(f'{name}缺少目标交易日收盘价')
            change = round((close / previous - 1) * 100, 2) if close is not None and previous and previous > 0 else None
            if change is None:
                warnings.append(f'{name}涨跌幅不可计算')
            result.append({'symbol': symbol, 'name': name, 'close': close, 'change_pct': change,
                           'turnover': self._number(current.get('turnover')), 'trade_date': day})
        return result

    def _breadth(self, source, day, warnings):
        empty = {'advancing': None, 'declining': None, 'unchanged': None, 'valid_count': None, 'turnover': None}
        pages = source.get('pages', []) if isinstance(source, dict) else []
        if not pages or any(self._day(page.get('data', {}).get('timestamp')) != day for page in pages):
            warnings.append('全市场快照缺失或日期不符，涨跌家数与成交额不可计算')
            return empty
        rows = [row for page in pages for row in page['data'].get('item', [])]
        total = pages[0]['data'].get('total')
        if len(rows) != total or len({row.get('thscode') for row in rows}) != total:
            warnings.append('全市场快照分页不完整，涨跌家数与成交额不可计算')
            return empty
        warnings.append('全市场快照仅提供来源汇总时间，无法逐股核验行情日期；涨跌分布可能受停牌残留影响')
        valid = [row for row in rows if self._number(row.get('volume')) is not None and row['volume'] > 0
                 and self._number(row.get('price_change_ratio_pct')) is not None]
        amounts = [self._number(row.get('turnover')) for row in valid]
        if not valid:
            warnings.append('全市场快照没有有效成交数据')
            return empty
        return {'advancing': sum(row['price_change_ratio_pct'] > 0 for row in valid),
                'declining': sum(row['price_change_ratio_pct'] < 0 for row in valid),
                'unchanged': sum(row['price_change_ratio_pct'] == 0 for row in valid), 'valid_count': len(valid),
                'turnover': round(sum(amounts), 2) if all(value is not None and value >= 0 for value in amounts) else None}
