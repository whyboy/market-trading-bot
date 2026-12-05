"""策略 V1：纯涨停接力早盘竞价选股策略。"""
import math


class OpeningAuctionStrategy_v1:
    """
    策略 V1：纯涨停接力策略
    - 晚间输入：当日涨停池量化打分产出的 A/B 类观察标的 + 全局市场情绪仓位乘数
    - 早盘 09:25：基于这批涨停观察标的的集合竞价终态，校验开盘涨幅区间、竞价成交额、
      竞价量比/昨日成交占比与未匹配买盘承接，排除一字板买不到、核按钮深低开与高开过度标的
    - 适用场景：连板接力、首板进二、弱转强承接观察（仅生成研究选股清单，不直接下单）
    """

    strategy_id = 'v1'
    strategy_name = '涨停接力'
    version = 'v1-relay-1.0'

    def watch_symbols(self, previous_evening_payload):
        """从上一交易日晚间评分提取 A/B 类涨停观察标的。"""
        scoring = (previous_evening_payload or {}).get('scoring') or {}
        candidates = scoring.get('candidates') or []
        result = []
        seen = set()
        for item in candidates:
            if item.get('tier') not in ('A', 'B'):
                continue
            code = item.get('thscode')
            if code and code not in seen:
                seen.add(code)
                result.append(code)
        return result

    def select_stocks(self, trade_date, previous_evening_payload, auction_data):
        """结合上一交易日涨停池 A/B 评分与早盘 09:25 集合竞价终态筛选接力标的。"""
        scoring = (previous_evening_payload or {}).get('scoring') or {}
        candidates = [item for item in (scoring.get('candidates') or []) if item.get('tier') in ('A', 'B')]
        sentiment = scoring.get('market_sentiment') or {}
        multiplier = self._number(sentiment.get('position_multiplier'))
        multiplier = multiplier if multiplier is not None else 1.0
        sentiment_tier = sentiment.get('tier') or '未知'
        auction_map = self._auction_map(auction_data)

        selected = []
        rejected = []
        for item in candidates:
            code = item.get('thscode')
            row = auction_map.get(code)
            if not row:
                rejected.append({'symbol': code, 'reason': '缺少早盘竞价终态数据'})
                continue
            price = self._number(row.get('auction_price'))
            pct = self._number(row.get('auction_pct'))
            amount = self._number(row.get('auction_amount'))
            vol_ratio = self._number(row.get('auction_volume_ratio'))
            yday_ratio = self._number(row.get('auction_yesterday_ratio_pct'))
            unmatched = self._number(row.get('auction_unmatched'))
            if price is None or price <= 0 or pct is None or amount is None or amount <= 0:
                rejected.append({'symbol': code, 'reason': '停牌或竞价无有效成交'})
                continue

            limit_cap = 19.7 if code.startswith(('300', '301', '688', '689')) else 9.7
            if pct >= limit_cap:
                rejected.append({'symbol': code, 'reason': f'竞价一字涨停({pct:+.2f}%)无法买入'})
                continue
            if pct < -3.0:
                rejected.append({'symbol': code, 'reason': f'竞价低开过深({pct:+.2f}%)，承接偏弱'})
                continue
            if pct > 7.5:
                rejected.append({'symbol': code, 'reason': f'竞价高开过高({pct:+.2f}%)，盈亏比不足'})
                continue
            if amount < 15_000_000:
                rejected.append({'symbol': code, 'reason': f'竞价成交额不足({amount / 1e4:.0f}万 < 1500万)'})
                continue

            gap_score = self._gap_score(pct)
            vol_score = self._volume_score(yday_ratio, vol_ratio, unmatched)
            evening_score = self._number(item.get('score')) or 65.0
            total = round(0.35 * gap_score + 0.35 * vol_score + 0.30 * evening_score, 1)
            if total < 65.0:
                rejected.append({'symbol': code, 'reason': f'竞价综合分偏低({total:.1f} < 65.0)'})
                continue

            reasons = [
                f'晚间 {item.get("tier")} 类({evening_score:.1f}分 · {item.get("continue_day_cnt", 1)}板)',
                f'竞价 {pct:+.2f}% / 成交额 {amount / 1e4:.0f}万',
            ]
            if yday_ratio is not None:
                reasons.append(f'占昨量 {yday_ratio:.1f}%')
            if vol_ratio is not None:
                reasons.append(f'量比 {vol_ratio:.2f}')
            if unmatched is not None and unmatched > 0:
                reasons.append('买盘未匹配为正')

            selected.append({
                'symbol': code,
                'name': item.get('name') or row.get('name') or code,
                'strategy_id': self.strategy_id,
                'strategy_name': self.strategy_name,
                'evening_tier': item.get('tier'),
                'evening_score': round(evening_score, 1),
                'sector_name': item.get('sector_name') or '未分类',
                'continue_day_cnt': item.get('continue_day_cnt') or 1,
                'auction_price': round(price, 2),
                'auction_pct': round(pct, 2),
                'auction_amount': round(amount, 2),
                'auction_volume_ratio': round(vol_ratio, 2) if vol_ratio is not None else None,
                'auction_yesterday_ratio_pct': round(yday_ratio, 2) if yday_ratio is not None else None,
                'auction_score': total,
                'position_multiplier': multiplier,
                'reasons': reasons,
            })

        max_picks = 2 if multiplier <= 0.3 else (3 if multiplier <= 0.6 else 5)
        selected.sort(key=lambda row: (-row['auction_score'], -row['evening_score'], row['symbol']))
        selected = selected[:max_picks]
        summary = (
            f'【V1 涨停接力】{trade_date} 情绪「{sentiment_tier}」(仓位上限 {int(round(multiplier * 100))}%)：'
            f'复核 {len(candidates)} 只晚间 A/B 涨停股，命中 {len(selected)} 只，排除 {len(rejected)} 只。'
        )
        return {
            'strategy_id': self.strategy_id,
            'strategy_name': self.strategy_name,
            'version': self.version,
            'checked_count': len(candidates),
            'rejected_count': len(rejected),
            'selected_stocks': selected,
            'rejected_samples': rejected[:10],
            'summary': summary,
        }

    @staticmethod
    def _gap_score(pct):
        if 1.5 <= pct <= 5.0:
            return 95.0
        if 0.0 <= pct < 1.5:
            return 78.0 + (pct / 1.5) * 14.0
        if -2.0 <= pct < 0.0:
            return 60.0 + ((pct + 2.0) / 2.0) * 16.0
        if -3.0 <= pct < -2.0:
            return 45.0 + (pct + 3.0) * 15.0
        return max(55.0, 90.0 - (pct - 5.0) * 12.0)

    @staticmethod
    def _volume_score(yday_ratio, vol_ratio, unmatched):
        parts = []
        if yday_ratio is not None:
            if 3.0 <= yday_ratio <= 15.0:
                parts.append(92.0)
            elif 1.5 <= yday_ratio < 3.0:
                parts.append(65.0 + ((yday_ratio - 1.5) / 1.5) * 25.0)
            elif yday_ratio > 15.0:
                parts.append(max(60.0, 92.0 - (yday_ratio - 15.0) * 1.5))
            else:
                parts.append(max(30.0, yday_ratio * 40.0))
        if vol_ratio is not None:
            if vol_ratio >= 2.0:
                parts.append(min(100.0, 82.0 + (vol_ratio - 2.0) * 6.0))
            elif vol_ratio >= 1.2:
                parts.append(62.0 + ((vol_ratio - 1.2) / 0.8) * 20.0)
            else:
                parts.append(max(35.0, vol_ratio * 50.0))
        base = sum(parts) / len(parts) if parts else 65.0
        if unmatched is not None and unmatched > 0:
            base = min(100.0, base + 6.0)
        return base

    @staticmethod
    def _auction_map(auction_data):
        mapping = {}
        for batch in (auction_data or {}).get('batches') or []:
            rows = (batch.get('data') or {}).get('item') or []
            for row in rows:
                code = row.get('thscode')
                if code:
                    mapping[code] = row
        return mapping

    @staticmethod
    def _number(value):
        return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None
