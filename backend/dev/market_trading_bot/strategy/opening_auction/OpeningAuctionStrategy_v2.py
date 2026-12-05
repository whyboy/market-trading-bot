"""策略 V2：晚间定主线板块 + 早盘扫板块成分股竞价选股策略。"""
import math


class OpeningAuctionStrategy_v2:
    """
    策略 V2：晚间定主线板块 + 早盘扫板块竞价策略
    - 晚间输入：高分主线概念板块（≥50 分：顶级主线 / 优质支线 / 普通热点）的龙头锚
      与预过滤成分股扫描池（已排除 ST、严重异动与流动性过低标的）
    - 早盘 09:25：先校验板块龙头竞价强度（龙头竞价深低开则整板块放弃），
      再扫描该板块成分股的集合竞价高开幅度、竞价量比与买盘抢筹强度，抓取前排补涨与趋势中军
    - 适用场景：主线板块非涨停核心股、趋势中军与日内前排补涨观察（仅生成研究选股清单，不直接下单）
    """

    strategy_id = 'v2'
    strategy_name = '主线板块扫竞价'
    version = 'v2-sector-scan-1.0'

    def watch_symbols(self, previous_evening_payload):
        """从上一交易日晚间评分提取高分主线板块的龙头代码与预过滤成分股代码。"""
        scoring = (previous_evening_payload or {}).get('scoring') or {}
        pools = scoring.get('sector_scan_pools') or []
        result = []
        seen = set()
        for pool in pools:
            for code in [pool.get('leader_code'), *(pool.get('scan_symbols') or [])]:
                if code and code not in seen:
                    seen.add(code)
                    result.append(code)
        return result

    def select_stocks(self, trade_date, previous_evening_payload, auction_data):
        """先确认高分板块龙头竞价强度，再从成分股中按竞价高开与放量强度筛出前排标的。"""
        scoring = (previous_evening_payload or {}).get('scoring') or {}
        pools = scoring.get('sector_scan_pools') or []
        sentiment = scoring.get('market_sentiment') or {}
        multiplier = self._number(sentiment.get('position_multiplier'))
        multiplier = multiplier if multiplier is not None else 1.0
        sentiment_tier = sentiment.get('tier') or '未知'
        auction_map = self._auction_map(auction_data)

        selected = []
        sector_checks = []
        seen_symbols = set()

        for pool in pools:
            sector_name = pool.get('sector_name') or '未分类'
            sector_score = self._number(pool.get('sector_score')) or 50.0
            sector_tier = pool.get('sector_tier') or '普通热点'
            leader_code = pool.get('leader_code')
            leader_name = pool.get('leader_name') or leader_code or '—'
            leader_row = auction_map.get(leader_code) if leader_code else None
            leader_pct = self._number(leader_row.get('auction_pct')) if leader_row else None

            if leader_pct is not None and leader_pct < -2.0:
                sector_checks.append({
                    'sector_name': sector_name,
                    'sector_tier': sector_tier,
                    'leader_name': leader_name,
                    'leader_auction_pct': round(leader_pct, 2),
                    'passed': False,
                    'reason': f'龙头 {leader_name} 竞价走弱({leader_pct:+.2f}%)，放弃扫描该板块',
                })
                continue

            leader_bonus = 5.0 if leader_pct is not None and leader_pct >= 2.0 else 0.0
            sector_hits = []
            for code in pool.get('scan_symbols') or []:
                if code in seen_symbols:
                    continue
                row = auction_map.get(code)
                if not row:
                    continue
                price = self._number(row.get('auction_price'))
                pct = self._number(row.get('auction_pct'))
                amount = self._number(row.get('auction_amount'))
                vol_ratio = self._number(row.get('auction_volume_ratio'))
                yday_ratio = self._number(row.get('auction_yesterday_ratio_pct'))
                unmatched = self._number(row.get('auction_unmatched'))
                if price is None or price <= 0 or pct is None or amount is None or amount <= 0:
                    continue

                limit_cap = 19.7 if code.startswith(('300', '301', '688', '689')) else 9.7
                if pct >= limit_cap or pct < 1.0 or pct > 7.0 or amount < 10_000_000:
                    continue

                gap_score = self._gap_score(pct)
                vol_score = self._volume_score(yday_ratio, vol_ratio, unmatched)
                total = min(100.0, round(0.35 * gap_score + 0.40 * vol_score + 0.25 * sector_score + leader_bonus, 1))
                if total < 65.0:
                    continue

                reasons = [
                    f'【{sector_tier}】{sector_name}({sector_score:.1f}分)',
                    f'竞价 {pct:+.2f}% / 成交额 {amount / 1e4:.0f}万',
                ]
                if leader_pct is not None:
                    reasons.append(f'龙头 {leader_name} 竞价 {leader_pct:+.2f}%')
                if vol_ratio is not None:
                    reasons.append(f'量比 {vol_ratio:.2f}')
                if unmatched is not None and unmatched > 0:
                    reasons.append('买盘未匹配为正')

                sector_hits.append({
                    'symbol': code,
                    'name': row.get('name') or code,
                    'strategy_id': self.strategy_id,
                    'strategy_name': self.strategy_name,
                    'sector_name': sector_name,
                    'sector_tier': sector_tier,
                    'sector_score': round(sector_score, 1),
                    'leader_name': leader_name,
                    'leader_auction_pct': round(leader_pct, 2) if leader_pct is not None else None,
                    'auction_price': round(price, 2),
                    'auction_pct': round(pct, 2),
                    'auction_amount': round(amount, 2),
                    'auction_volume_ratio': round(vol_ratio, 2) if vol_ratio is not None else None,
                    'auction_yesterday_ratio_pct': round(yday_ratio, 2) if yday_ratio is not None else None,
                    'auction_score': total,
                    'position_multiplier': multiplier,
                    'reasons': reasons,
                })

            sector_hits.sort(key=lambda item: (-item['auction_score'], -item['auction_amount'], item['symbol']))
            kept = sector_hits[:2]
            for item in kept:
                seen_symbols.add(item['symbol'])
                selected.append(item)
            sector_checks.append({
                'sector_name': sector_name,
                'sector_tier': sector_tier,
                'leader_name': leader_name,
                'leader_auction_pct': round(leader_pct, 2) if leader_pct is not None else None,
                'passed': True,
                'scanned_count': len(pool.get('scan_symbols') or []),
                'hit_count': len(kept),
            })

        max_picks = 2 if multiplier <= 0.3 else (3 if multiplier <= 0.6 else 5)
        selected.sort(key=lambda row: (-row['auction_score'], -row['sector_score'], row['symbol']))
        selected = selected[:max_picks]
        summary = (
            f'【V2 主线板块扫竞价】{trade_date} 情绪「{sentiment_tier}」(仓位上限 {int(round(multiplier * 100))}%)：'
            f'校验 {len(pools)} 个主线板块，命中 {len(selected)} 只前排成分股。'
        )
        return {
            'strategy_id': self.strategy_id,
            'strategy_name': self.strategy_name,
            'version': self.version,
            'sector_checks': sector_checks,
            'selected_stocks': selected,
            'summary': summary,
        }

    @staticmethod
    def _gap_score(pct):
        if 2.0 <= pct <= 5.5:
            return 95.0
        if 1.0 <= pct < 2.0:
            return 72.0 + (pct - 1.0) * 20.0
        return max(60.0, 92.0 - (pct - 5.5) * 14.0)

    @staticmethod
    def _volume_score(yday_ratio, vol_ratio, unmatched):
        parts = []
        if vol_ratio is not None:
            if vol_ratio >= 2.2:
                parts.append(min(100.0, 84.0 + (vol_ratio - 2.2) * 6.0))
            elif vol_ratio >= 1.4:
                parts.append(64.0 + ((vol_ratio - 1.4) / 0.8) * 20.0)
            else:
                parts.append(max(35.0, vol_ratio * 45.0))
        if yday_ratio is not None:
            if 3.0 <= yday_ratio <= 18.0:
                parts.append(90.0)
            elif 1.5 <= yday_ratio < 3.0:
                parts.append(65.0 + ((yday_ratio - 1.5) / 1.5) * 22.0)
            elif yday_ratio > 18.0:
                parts.append(max(65.0, 90.0 - (yday_ratio - 18.0) * 1.2))
            else:
                parts.append(max(35.0, yday_ratio * 40.0))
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
