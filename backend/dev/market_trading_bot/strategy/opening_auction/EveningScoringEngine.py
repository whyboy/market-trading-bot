"""确定性晚间量化评分引擎：维度1全局情绪、维度3板块结构、维度4单标的打分（不含新闻事件库）。"""
import math
from collections import Counter, defaultdict
from datetime import datetime
from market_trading_bot.market.MarketProvider import SHANGHAI


class EveningScoringEngine:
    version = 'evening-score-v1'
    catalyst_source = 'sector_and_anomaly'

    SENTIMENT_TIERS = (
        (20, '冰点', 'freezing', 0.2),
        (45, '修复', 'recovery', 0.6),
        (75, '正常', 'normal', 1.0),
        (90, '高潮', 'climax', 0.6),
        (101, '过热', 'overheated', 0.3),
    )
    SECTOR_TIERS = (
        (80, '顶级主线', 'top_main'),
        (65, '优质支线', 'strong_branch'),
        (50, '普通热点', 'normal_hotspot'),
    )

    @classmethod
    def sentiment_tier_bands(cls):
        """返回5档情绪区间与全局仓位乘数定义，供接口和前端共享。"""
        bands = []
        lower = 0
        for upper, tier, tier_key, multiplier in cls.SENTIMENT_TIERS:
            high = min(upper, 100)
            bands.append({
                'min': lower,
                'max': high,
                'tier': tier,
                'tier_key': tier_key,
                'position_multiplier': multiplier,
                'position_pct': int(round(multiplier * 100)),
            })
            lower = high
        return bands

    def score(self, day, summary, payload, previous_limit_up_codes=None):
        """基于确定性行情统计与扩展源计算情绪5档、概念板块结构分、单标的A/B/C评分及按板块分组的明日观察池。"""
        sources = payload.get('sources', {}) if isinstance(payload, dict) else {}
        snapshot_map = self._snapshot_map(sources.get('market_snapshot'), day)
        limit_up_rows = self._limit_up_rows(sources.get('limit_up_pool'), day)
        market_sentiment = self._score_market_sentiment(day, summary, sources, snapshot_map, previous_limit_up_codes)
        sectors, stock_to_sectors = self._score_sectors(day, summary, sources, limit_up_rows, snapshot_map)
        candidates = self._score_candidates(
            day, sources, limit_up_rows, snapshot_map, market_sentiment, sectors, stock_to_sectors)
        watchlist_by_sector = self._build_watchlist_by_sector(sectors, candidates)
        sector_scan_pools = self._build_sector_scan_pools(sectors, sources, snapshot_map, limit_up_rows)
        counts = Counter(item['tier'] for item in candidates)
        return {
            'version': self.version,
            'trade_date': day,
            'catalyst_source': self.catalyst_source,
            'news_integrated': False,
            'market_sentiment': market_sentiment,
            'sectors': sectors,
            'candidates': candidates,
            'watchlist_by_sector': watchlist_by_sector,
            'sector_scan_pools': sector_scan_pools,
            'summary_counts': {
                'A': counts.get('A', 0),
                'B': counts.get('B', 0),
                'C': counts.get('C', 0),
                'total': len(candidates),
            },
        }

    def _score_market_sentiment(self, day, summary, sources, snapshot_map, previous_limit_up_codes):
        sentiment = summary.get('sentiment', {})
        breadth = summary.get('breadth', {})
        premium = self._yesterday_limit_up_premium(previous_limit_up_codes, snapshot_map)
        adv_ratio = (round(breadth['advancing'] / breadth['valid_count'] * 100, 2)
                     if breadth.get('advancing') is not None and breadth.get('valid_count') else None)
        vol_20d, dd_5d = self._index_risk_metrics(sources.get('indices', {}), day)
        env_parts = []
        if adv_ratio is not None:
            env_parts.append(self._piecewise(adv_ratio, [(20, 0), (50, 60), (75, 100)]))
        if dd_5d is not None:
            env_parts.append(self._piecewise(dd_5d, [(0, 100), (2, 70), (5, 10)]))
        env_score = round(sum(env_parts) / len(env_parts), 2) if env_parts else None
        components = {
            'limit_up_count': {
                'weight': 0.25,
                'raw_value': sentiment.get('limit_up_count'),
                'score': self._piecewise(sentiment.get('limit_up_count'), [(15, 0), (50, 65), (100, 100)]),
            },
            'break_rate_pct': {
                'weight': 0.20,
                'raw_value': sentiment.get('break_rate_pct'),
                'score': self._piecewise(sentiment.get('break_rate_pct'), [(10, 100), (25, 65), (50, 0)]),
            },
            'yesterday_limit_up_premium_pct': {
                'weight': 0.25,
                'raw_value': premium,
                'score': self._piecewise(premium, [(-3.0, 0), (1.0, 60), (5.0, 100)]),
            },
            'highest_board': {
                'weight': 0.15,
                'raw_value': sentiment.get('highest_board'),
                'score': self._piecewise(sentiment.get('highest_board'), [(2, 10), (5, 70), (8, 100)]),
            },
            'index_environment': {
                'weight': 0.15,
                'raw_value': {'advancing_ratio_pct': adv_ratio, 'index_5d_drawdown_pct': dd_5d},
                'score': env_score,
            },
        }
        total = self._weighted_score(components)
        tier_label, tier_key, multiplier = self._sentiment_tier(total)
        promotion_rates = self._extract_promotion_rates(sources.get('limit_up_statistics'))
        return {
            'score': total,
            'tier': tier_label,
            'tier_key': tier_key,
            'position_multiplier': multiplier,
            'yesterday_limit_up_premium_pct': premium,
            'index_20d_volatility_pct': vol_20d,
            'index_5d_drawdown_pct': dd_5d,
            'promotion_rates': promotion_rates,
            'components': components,
            'morning_checks': self._sentiment_morning_checks(tier_key),
        }

    def _score_sectors(self, day, summary, sources, limit_up_rows, snapshot_map):
        stock_to_sectors = self._parse_stock_sectors(sources.get('stock_sectors'))
        if not stock_to_sectors or not limit_up_rows:
            return [], stock_to_sectors
        by_sector = defaultdict(list)
        sector_names = {}
        for row in limit_up_rows:
            code = row.get('thscode')
            for sector in stock_to_sectors.get(code, []):
                by_sector[sector['thscode']].append(row)
                sector_names[sector['thscode']] = sector['name']
        constituents_map = self._parse_sector_constituents(sources.get('sector_constituents'))
        history_map = self._parse_batch_history(sources.get('sector_history'), day)
        hot_ranks = self._parse_hot_ranks(sources.get('hot_stocks'))
        market_turnover = summary.get('breadth', {}).get('turnover')
        sectors = []
        for sector_code, rows in by_sector.items():
            if len(rows) < 2:
                continue
            limit_codes = {row['thscode'] for row in rows}
            boards = [row['continue_day_cnt'] for row in rows
                      if isinstance(row.get('continue_day_cnt'), int) and not isinstance(row['continue_day_cnt'], bool)
                      and row['continue_day_cnt'] >= 1]
            max_board = max(boards) if boards else 1
            has_1 = any(b == 1 for b in boards)
            has_2 = any(b == 2 for b in boards)
            has_3p = any(b >= 3 for b in boards)
            continuity_score = (40 if has_1 else 0) + (30 if has_2 else 0) + (30 if has_3p else 0)
            height_score = self._piecewise(max_board, [(1, 20), (3, 70), (5, 100)])
            ladder_score = round(0.6 * continuity_score + 0.4 * height_score, 2)

            constituents = constituents_map.get(sector_code, [])
            constituent_count = len(constituents) if constituents else None
            limit_ratio_pct = round(len(rows) / constituent_count * 100, 2) if constituent_count else None
            followers = 0
            if constituents and snapshot_map:
                for member in constituents:
                    if member in limit_codes:
                        continue
                    snap = snapshot_map.get(member)
                    if snap and self._number(snap.get('price_change_ratio_pct')) is not None and snap['price_change_ratio_pct'] >= 5.0:
                        followers += 1
            follower_count = followers if (constituents and snapshot_map) else None
            struct_parts = [self._piecewise(len(rows), [(2, 30), (5, 70), (10, 100)])]
            if limit_ratio_pct is not None:
                struct_parts.append(self._piecewise(limit_ratio_pct, [(2, 30), (8, 75), (15, 100)]))
            if follower_count is not None:
                struct_parts.append(self._piecewise(follower_count, [(0, 20), (5, 70), (12, 100)]))
            structure_score = round(sum(struct_parts) / len(struct_parts), 2)

            leader = max(rows, key=lambda r: (
                r.get('continue_day_cnt') or 0,
                -(hot_ranks.get(r['thscode'], 9999)),
                self._number(r.get('seal_money')) or 0,
            ))
            best_rank = min((hot_ranks[code] for code in limit_codes if code in hot_ranks), default=None)
            leader_score = (100.0 if best_rank is not None and best_rank <= 30
                            else 70.0 if best_rank is not None and best_rank <= 100
                            else 35.0 if max_board >= 3 else 20.0)

            bars = history_map.get(sector_code, [])
            vol_ratio, ret_20d, turnover_share = self._sector_volume_metrics(bars, day, market_turnover)
            vol_parts = []
            if turnover_share is not None:
                vol_parts.append(self._piecewise(turnover_share, [(1.0, 25), (4.0, 70), (8.0, 100)]))
            if vol_ratio is not None:
                vol_parts.append(self._piecewise(vol_ratio, [(0.8, 20), (1.5, 75), (2.5, 100)]))
            if ret_20d is not None:
                vol_parts.append(self._piecewise(ret_20d, [(-5.0, 10), (5.0, 60), (18.0, 100)]))
            volume_score = round(sum(vol_parts) / len(vol_parts), 2) if vol_parts else None

            components = {
                'ladder_completeness': {'weight': 0.30, 'raw_value': {'max_board': max_board, 'has_1_2_3': [has_1, has_2, has_3p]}, 'score': ladder_score},
                'limit_up_and_followers': {'weight': 0.30, 'raw_value': {'limit_up_count': len(rows), 'limit_ratio_pct': limit_ratio_pct, 'follower_count': follower_count}, 'score': structure_score},
                'leader_recognition': {'weight': 0.20, 'raw_value': {'best_hot_rank': best_rank, 'leader_code': leader['thscode']}, 'score': leader_score},
                'volume_and_strength': {'weight': 0.20, 'raw_value': {'turnover_share_pct': turnover_share, 'volume_ratio_5d': vol_ratio, 'return_20d_pct': ret_20d}, 'score': volume_score},
            }
            total = self._weighted_score(components)
            sector_tier, sector_tier_key = self._sector_tier(total)
            sectors.append({
                'thscode': sector_code,
                'name': sector_names[sector_code],
                'score': total,
                'tier': sector_tier,
                'tier_key': sector_tier_key,
                'limit_up_count': len(rows),
                'constituent_count': constituent_count,
                'follower_count': follower_count,
                'max_board': max_board,
                'leader_code': leader['thscode'],
                'leader_name': leader.get('name') or leader['thscode'],
                'components': components,
                'morning_checks': [
                    f'龙头 {leader.get("name") or leader["thscode"]} 竞价需保持强势，无大幅低开或核按钮',
                    f'{sector_names[sector_code]} 板块前排核心需有竞价正反馈，避免集体闷杀',
                ],
            })
        sectors.sort(key=lambda item: (-(item['score'] if item['score'] is not None else -1), -item['limit_up_count'], item['thscode']))
        return sectors[:10], stock_to_sectors

    def _score_candidates(self, day, sources, limit_up_rows, snapshot_map, market_sentiment, sectors, stock_to_sectors):
        if not limit_up_rows:
            return []
        sector_by_code = {item['thscode']: item for item in sectors}
        stock_history = self._parse_batch_history(sources.get('stock_history'), day)
        turnover_rates = sources.get('turnover_rates') if isinstance(sources.get('turnover_rates'), dict) else {}
        anomalies = self._parse_stock_anomalies(sources.get('stock_anomalies'))
        monitors = self._parse_abnormal_monitors(sources.get('abnormal_monitors'))
        lhb_codes = self._parse_dragon_tiger(sources.get('dragon_tiger'))
        tier_key = market_sentiment.get('tier_key')
        candidates = []
        for row in limit_up_rows:
            code = row.get('thscode')
            if not code:
                continue
            name = row.get('name') or code
            boards = row.get('continue_day_cnt') if isinstance(row.get('continue_day_cnt'), int) and not isinstance(row.get('continue_day_cnt'), bool) else 1
            snap = snapshot_map.get(code, {})
            turnover = self._number(snap.get('turnover'))
            seal_money = self._number(row.get('seal_money'))
            open_times = row.get('open_times') if isinstance(row.get('open_times'), int) and not isinstance(row.get('open_times'), bool) else None
            limit_up_time = row.get('limit_up_time')

            seal_score = self._seal_quality_score(limit_up_time, open_times, seal_money, turnover)
            board_score = self._board_position_score(boards, tier_key)

            bars = stock_history.get(code, [])
            vol_ratio_5d = self._stock_volume_ratio(bars, day)
            tr_info = turnover_rates.get(code, {}) if isinstance(turnover_rates.get(code), dict) else {}
            turnover_rate = self._number(tr_info.get('turnover_rate_pct'))
            tv_parts = []
            if turnover_rate is not None:
                tv_parts.append(self._turnover_rate_score(turnover_rate))
            if vol_ratio_5d is not None:
                tv_parts.append(self._piecewise(vol_ratio_5d, [(0.6, 25), (1.3, 85), (2.5, 95), (4.5, 45)]))
            turnover_score = round(sum(tv_parts) / len(tv_parts), 2) if tv_parts else None

            matched_sectors = [sector_by_code[s['thscode']] for s in stock_to_sectors.get(code, []) if s['thscode'] in sector_by_code]
            best_sector = max(matched_sectors, key=lambda s: s['score'] or 0) if matched_sectors else None
            anomaly_text = anomalies.get(code)
            catalyst_score = self._catalyst_binding_score(best_sector, anomaly_text, row.get('limit_up_reason'))

            chip_score, chip_raw = self._chip_behavior_score(bars, day, code in lhb_codes)

            components = {
                'seal_quality': {
                    'weight': 0.30,
                    'raw_value': {'limit_up_time': limit_up_time, 'open_times': open_times,
                                  'seal_to_turnover_pct': round(seal_money / turnover * 100, 2) if (seal_money is not None and turnover and turnover > 0) else None},
                    'score': seal_score,
                },
                'board_position': {
                    'weight': 0.20,
                    'raw_value': {'continue_day_cnt': boards, 'sentiment_tier': tier_key},
                    'score': board_score,
                },
                'turnover_and_volume': {
                    'weight': 0.20,
                    'raw_value': {'turnover_rate_pct': turnover_rate, 'volume_ratio_5d': vol_ratio_5d},
                    'score': turnover_score,
                },
                'catalyst_binding': {
                    'weight': 0.20,
                    'raw_value': {'sector_name': best_sector['name'] if best_sector else None,
                                  'sector_score': best_sector['score'] if best_sector else None,
                                  'has_anomaly_reason': bool(anomaly_text),
                                  'source': self.catalyst_source},
                    'score': catalyst_score,
                },
                'chip_and_behavior': {
                    'weight': 0.10,
                    'raw_value': chip_raw,
                    'score': chip_score,
                },
            }
            total = self._weighted_score(components)
            risk_flags = []
            veto = False
            cap_b = False
            if row.get('is_st'):
                veto = True
                risk_flags.append('ST标的排除')
            if row.get('is_new'):
                veto = True
                risk_flags.append('新股/未开板排除')
            monitor = monitors.get(code)
            if monitor:
                if monitor.get('monitor_type') in (1, 2):
                    veto = True
                    risk_flags.append('触发严重异动监控(强制C类)')
                else:
                    cap_b = True
                    risk_flags.append('触发重点监控(降级且最高B类)')
                    if total is not None:
                        total = round(max(0.0, total - 10.0), 2)
            if veto or total is None:
                tier = 'C'
            elif total >= 75 and not cap_b:
                tier = 'A'
            elif total >= 60:
                tier = 'B'
            else:
                tier = 'C'
            candidates.append({
                'thscode': code,
                'name': name,
                'tier': tier,
                'score': total,
                'continue_day_cnt': boards,
                'sector_code': best_sector['thscode'] if best_sector else None,
                'sector_name': best_sector['name'] if best_sector else (row.get('limit_up_reason') or '独立热点'),
                'risk_flags': risk_flags,
                'components': components,
                'morning_checks': self._candidate_morning_checks(name, boards, best_sector['name'] if best_sector else None, tier),
            })
        tier_order = {'A': 0, 'B': 1, 'C': 2}
        candidates.sort(key=lambda item: (tier_order[item['tier']], -(item['score'] if item['score'] is not None else -1), item['thscode']))
        return candidates

    @classmethod
    def _sector_tier(cls, score):
        if score is None:
            return '普通热点', 'normal_hotspot'
        for lower, label, key in cls.SECTOR_TIERS:
            if score >= lower:
                return label, key
        return '偏弱观察', 'weak'

    @staticmethod
    def _build_watchlist_by_sector(sectors, candidates):
        """按「板块分档 → 个股 A/B 档」组织明日跟踪观察池，剔除 C 类及偏弱板块。"""
        sector_map = {item['thscode']: item for item in sectors}
        groups = defaultdict(list)
        meta = {}
        for item in candidates:
            if item['tier'] not in ('A', 'B'):
                continue
            sector = sector_map.get(item.get('sector_code'))
            if sector is not None and sector.get('score') is not None and sector['score'] < 50:
                continue
            key = sector['thscode'] if sector else f'reason:{item["sector_name"]}'
            if key not in meta:
                meta[key] = {
                    'sector_code': sector['thscode'] if sector else None,
                    'sector_name': sector['name'] if sector else item['sector_name'],
                    'sector_score': sector['score'] if sector else None,
                    'sector_tier': sector['tier'] if sector else '独立热点',
                    'sector_tier_key': sector['tier_key'] if sector else 'normal_hotspot',
                }
            groups[key].append({
                'thscode': item['thscode'],
                'name': item['name'],
                'tier': item['tier'],
                'score': item['score'],
                'continue_day_cnt': item['continue_day_cnt'],
                'risk_flags': item['risk_flags'],
                'morning_checks': item['morning_checks'],
            })
        tier_order = {'A': 0, 'B': 1}
        result = []
        for key, stocks in groups.items():
            stocks.sort(key=lambda s: (tier_order[s['tier']], -(s['score'] if s['score'] is not None else -1), s['thscode']))
            entry = dict(meta[key])
            entry['stocks'] = stocks
            result.append(entry)
        result.sort(key=lambda g: (
            -(g['sector_score'] if g['sector_score'] is not None else -1),
            -sum(1 for s in g['stocks'] if s['tier'] == 'A'),
            -len(g['stocks']),
            g['sector_name'],
        ))
        return result

    def _build_sector_scan_pools(self, sectors, sources, snapshot_map, limit_up_rows):
        """为策略 V2（主线板块早盘扫竞价）预过滤高分主线板块的非涨停成分股扫描池。"""
        constituents_map = self._parse_sector_constituents(sources.get('sector_constituents'))
        monitors = self._parse_abnormal_monitors(sources.get('abnormal_monitors'))
        limit_up_codes = {row.get('thscode') for row in limit_up_rows if row.get('thscode')}
        pools = []
        for sector in sectors:
            score = sector.get('score')
            if score is None or score < 50.0:
                continue
            code = sector.get('thscode')
            raw_members = constituents_map.get(code, [])
            ranked = []
            for member in raw_members:
                if member in limit_up_codes:
                    continue
                monitor_types = monitors.get(member, set())
                if 1 in monitor_types or 2 in monitor_types:
                    continue
                snap = snapshot_map.get(member)
                if snap:
                    name = str(snap.get('name') or '')
                    if 'ST' in name.upper() or '退' in name:
                        continue
                    volume = self._number(snap.get('volume'))
                    amount = self._number(snap.get('amount'))
                    if volume is None or volume <= 0 or (amount is not None and amount < 50_000_000):
                        continue
                    change_pct = self._number(snap.get('price_change_ratio_pct')) or 0.0
                    ranked.append((change_pct, amount or 0.0, member))
                else:
                    ranked.append((0.0, 0.0, member))
            ranked.sort(key=lambda item: (-item[0], -item[1], item[2]))
            scan_symbols = [member for _, _, member in ranked[:15]]
            pools.append({
                'sector_code': code,
                'sector_name': sector.get('name'),
                'sector_score': score,
                'sector_tier': sector.get('tier'),
                'sector_tier_key': sector.get('tier_key'),
                'leader_code': sector.get('leader_code'),
                'leader_name': sector.get('leader_name'),
                'scan_symbols': scan_symbols,
                'scan_count': len(scan_symbols),
            })
            if len(pools) >= 5:
                break
        return pools

    @staticmethod
    def _number(value):
        return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None

    @staticmethod
    def _day(timestamp):
        try:
            return datetime.fromtimestamp(timestamp / 1000, SHANGHAI).date().isoformat()
        except (TypeError, ValueError, OverflowError, OSError):
            return None

    @classmethod
    def _piecewise(cls, value, points):
        value = cls._number(value)
        if value is None or not points:
            return None
        if value <= points[0][0]:
            return round(float(points[0][1]), 2)
        if value >= points[-1][0]:
            return round(float(points[-1][1]), 2)
        for (x0, y0), (x1, y1) in zip(points, points[1:]):
            if x0 <= value <= x1:
                ratio = (value - x0) / (x1 - x0) if x1 != x0 else 0.0
                return round(float(y0 + ratio * (y1 - y0)), 2)
        return round(float(points[-1][1]), 2)

    @staticmethod
    def _weighted_score(components):
        valid = [(item['weight'], item['score']) for item in components.values() if item['score'] is not None]
        if not valid:
            return None
        total_weight = sum(weight for weight, _ in valid)
        if total_weight <= 0:
            return None
        return round(sum(weight * score for weight, score in valid) / total_weight, 2)

    @classmethod
    def _sentiment_tier(cls, score):
        if score is None:
            return None, None, None
        for upper, label, key, multiplier in cls.SENTIMENT_TIERS:
            if score < upper:
                return label, key, multiplier
        return '过热', 'overheated', 0.3

    @staticmethod
    def _sentiment_morning_checks(tier_key):
        checks = {
            'freezing': ['早盘跌停家数需明显收窄，否则维持防守不做抄底', '仅观察首板/反核活口竞价强弱，若继续核按钮则放弃开仓'],
            'recovery': ['昨日高标与核心主线竞价需延续红盘正反馈，确认修复持续性', '若早盘大面积低开负反馈，则修复假设失效'],
            'normal': ['观察主线前排竞价承接，若龙头强势高开且不炸板可按计划推进', '若高位连板集体核按钮，则降档控仓'],
            'climax': ['高潮次日防一致转分歧，仅保留竞价换手充分的核心前排', '若后排大面积掉队核按钮，放弃跟风只看龙头'],
            'overheated': ['过热期严格控仓，若高位连板出现批量一字跌停则全面回避', '只关注新切换低位方向或极端分歧后的承接信号'],
        }
        return checks.get(tier_key, ['早盘核对市场整体竞价红绿比与昨日连板溢价'])

    @staticmethod
    def _candidate_morning_checks(name, boards, sector_name, tier):
        if tier == 'C':
            return ['不满足晚间打分或触发风控红线，次日仅作观察参考不参与']
        prefix = f'{sector_name}方向 ' if sector_name else ''
        if boards >= 3:
            return [f'{prefix}{name} 竞价需高开且承接充分，避免大幅低开或无量一字顶死',
                    '若板块核心集体负反馈或竞价大幅低于预期，则剔除观察']
        return [f'{prefix}{name} 竞价需小幅高开并伴随有效量能，避免深水低开',
                '若所属方向早盘无正反馈，则降级观察']

    def _snapshot_map(self, source, day):
        pages = source.get('pages', []) if isinstance(source, dict) else []
        if not pages or any(self._day(page.get('data', {}).get('timestamp')) != day for page in pages):
            return {}
        return {row['thscode']: row for page in pages for row in page.get('data', {}).get('item', []) if row.get('thscode')}

    def _limit_up_rows(self, source, day):
        pages = source.get('pages', []) if isinstance(source, dict) else []
        if not pages or any(self._day(page.get('data', {}).get('timestamp')) != day for page in pages):
            return []
        return [row for page in pages for row in page.get('data', {}).get('item', []) if row.get('thscode')]

    def _yesterday_limit_up_premium(self, previous_codes, snapshot_map):
        if not previous_codes or not snapshot_map:
            return None
        changes = []
        for code in dict.fromkeys(previous_codes):
            row = snapshot_map.get(code)
            if not row:
                continue
            volume = self._number(row.get('volume'))
            change = self._number(row.get('price_change_ratio_pct'))
            if volume is not None and volume > 0 and change is not None:
                changes.append(change)
        return round(sum(changes) / len(changes), 2) if changes else None

    def _index_risk_metrics(self, indices_source, day):
        source = indices_source.get('000001.SH', {}) if isinstance(indices_source, dict) else {}
        bars = sorted([bar for bar in (source.get('data') or {}).get('item', [])
                       if self._day(bar.get('date_ms')) and self._day(bar['date_ms']) <= day],
                      key=lambda bar: bar['date_ms'])
        closes = [self._number(bar.get('close_price')) for bar in bars]
        closes = [value for value in closes if value is not None and value > 0]
        vol_20d = None
        if len(closes) >= 21:
            recent = closes[-21:]
            returns = [math.log(b / a) for a, b in zip(recent, recent[1:])]
            mean = sum(returns) / len(returns)
            variance = sum((r - mean) ** 2 for r in returns) / max(1, len(returns) - 1)
            vol_20d = round(math.sqrt(variance * 250) * 100, 2)
        dd_5d = None
        if len(closes) >= 2:
            window = closes[-5:]
            peak = max(window)
            dd_5d = round(max(0.0, (peak - window[-1]) / peak * 100), 2) if peak > 0 else None
        return vol_20d, dd_5d

    @staticmethod
    def _extract_promotion_rates(source):
        data = (source.get('data') or {}) if isinstance(source, dict) else {}
        if not data:
            return None
        rates = {}
        for key in ('two_board_promotion_rate', 'three_board_promotion_rate', 'four_board_promotion_rate',
                    'five_plus_board_promotion_rate', 'seal_rate_pct', 'broken_count'):
            if key in data and data[key] is not None:
                rates[key] = data[key]
        return rates or None

    @staticmethod
    def _parse_stock_sectors(source):
        mapping = {}
        batches = source.get('batches', []) if isinstance(source, dict) else []
        for batch in batches:
            for item in (batch.get('data') or {}).get('item', []):
                code = item.get('thscode')
                if code:
                    mapping[code] = [s for s in item.get('index_list', []) if s.get('thscode') and s.get('name')]
        return mapping

    @staticmethod
    def _parse_sector_constituents(source):
        result = {}
        if not isinstance(source, dict):
            return result
        for sector_code, response in source.items():
            items = (response.get('data') or {}).get('item', []) if isinstance(response, dict) else []
            result[sector_code] = [row['thscode'] for row in items if row.get('thscode')]
        return result

    def _parse_batch_history(self, source, day):
        result = {}
        batches = source.get('batches', []) if isinstance(source, dict) else []
        for batch in batches:
            for group in (batch.get('data') or {}).get('item', []):
                code = group.get('thscode')
                raw_bars = group.get('item') or group.get('bars') or []
                if code and isinstance(raw_bars, list):
                    bars = sorted([bar for bar in raw_bars if self._day(bar.get('date_ms')) and self._day(bar['date_ms']) <= day],
                                  key=lambda bar: bar['date_ms'])
                    result[code] = bars
        return result

    @staticmethod
    def _parse_hot_ranks(source):
        ranks = {}
        items = ((source.get('data') or {}).get('item', []) if isinstance(source, dict) else [])
        for index, row in enumerate(items, 1):
            code = row.get('thscode')
            rank = row.get('rank') if isinstance(row.get('rank'), int) else index
            if code and code not in ranks:
                ranks[code] = rank
        return ranks

    @staticmethod
    def _parse_stock_anomalies(source):
        mapping = {}
        batches = source.get('batches', []) if isinstance(source, dict) else []
        for batch in batches:
            for row in (batch.get('data') or {}).get('item', []):
                code = row.get('thscode')
                reason = row.get('reason') or row.get('anomaly_reason') or row.get('title') or row.get('tag')
                if code and reason:
                    mapping[code] = str(reason)
        return mapping

    @staticmethod
    def _parse_abnormal_monitors(source):
        mapping = {}
        pages = source.get('pages', []) if isinstance(source, dict) else []
        for page in pages:
            for row in (page.get('data') or {}).get('item', []):
                code = row.get('thscode')
                if code:
                    mapping[code] = row
        return mapping

    @staticmethod
    def _parse_dragon_tiger(source):
        codes = set()
        items = ((source.get('data') or {}).get('item', []) if isinstance(source, dict) else [])
        for row in items:
            code = row.get('thscode')
            if code:
                codes.add(code)
        return codes

    def _sector_volume_metrics(self, bars, day, market_turnover):
        if not bars or self._day(bars[-1]['date_ms']) != day:
            return None, None, None
        today_turnover = self._number(bars[-1].get('turnover'))
        turnover_share = (round(today_turnover / market_turnover * 100, 2)
                          if today_turnover is not None and market_turnover and market_turnover > 0 else None)
        prev_turnovers = [self._number(bar.get('turnover')) for bar in bars[-6:-1]]
        prev_turnovers = [v for v in prev_turnovers if v is not None and v > 0]
        vol_ratio = (round(today_turnover / (sum(prev_turnovers) / len(prev_turnovers)), 2)
                     if today_turnover is not None and prev_turnovers else None)
        closes = [self._number(bar.get('close_price')) for bar in bars]
        closes = [v for v in closes if v is not None and v > 0]
        ret_20d = round((closes[-1] / closes[-21] - 1) * 100, 2) if len(closes) >= 21 else (
            round((closes[-1] / closes[0] - 1) * 100, 2) if len(closes) >= 2 else None)
        return vol_ratio, ret_20d, turnover_share

    def _seal_quality_score(self, limit_up_time, open_times, seal_money, turnover):
        parts = []
        if isinstance(limit_up_time, str) and len(limit_up_time) >= 5 and ':' in limit_up_time:
            try:
                hour, minute = (int(part) for part in limit_up_time[:5].split(':'))
                minutes_since_open = (hour - 9) * 60 + (minute - 30)
                if hour >= 13:
                    minutes_since_open -= 90
                parts.append(self._piecewise(minutes_since_open, [(0, 100), (30, 88), (120, 60), (240, 25)]))
            except ValueError:
                pass
        if open_times is not None:
            parts.append(self._piecewise(open_times, [(0, 100), (1, 65), (2, 35), (4, 10)]))
        if seal_money is not None and turnover and turnover > 0:
            ratio_pct = seal_money / turnover * 100
            parts.append(self._piecewise(ratio_pct, [(2, 20), (10, 70), (25, 100)]))
        return round(sum(parts) / len(parts), 2) if parts else None

    @staticmethod
    def _board_position_score(boards, tier_key):
        if tier_key in ('overheated', 'climax'):
            table = {1: 70.0, 2: 85.0, 3: 75.0, 4: 55.0}
            return table.get(boards, 35.0)
        if tier_key == 'freezing':
            table = {1: 85.0, 2: 75.0, 3: 60.0}
            return table.get(boards, 40.0)
        table = {1: 65.0, 2: 90.0, 3: 95.0, 4: 85.0, 5: 75.0}
        return table.get(boards, 60.0)

    @classmethod
    def _turnover_rate_score(cls, turnover_rate):
        return cls._piecewise(turnover_rate, [(2, 25), (8, 95), (22, 95), (35, 55), (50, 20)])

    def _stock_volume_ratio(self, bars, day):
        if len(bars) < 2 or self._day(bars[-1]['date_ms']) != day:
            return None
        today_vol = self._number(bars[-1].get('volume'))
        prev_vols = [self._number(bar.get('volume')) for bar in bars[-6:-1]]
        prev_vols = [v for v in prev_vols if v is not None and v > 0]
        if today_vol is None or not prev_vols:
            return None
        return round(today_vol / (sum(prev_vols) / len(prev_vols)), 2)

    @staticmethod
    def _catalyst_binding_score(best_sector, anomaly_text, limit_up_reason):
        base = best_sector['score'] if (best_sector and best_sector.get('score') is not None) else (
            45.0 if (limit_up_reason and limit_up_reason != '原因未披露') else 20.0)
        bonus = 15.0 if anomaly_text else 0.0
        return round(min(100.0, base * 0.85 + bonus), 2)

    def _chip_behavior_score(self, bars, day, in_dragon_tiger):
        closes = [self._number(bar.get('close_price')) for bar in bars]
        closes = [v for v in closes if v is not None and v > 0]
        if len(closes) < 5 or (bars and self._day(bars[-1]['date_ms']) != day):
            raw = {'ma_bullish': None, 'dist_to_60d_high_pct': None, 'limit_up_days_60d': None, 'in_dragon_tiger': in_dragon_tiger}
            return (70.0 if in_dragon_tiger else None), raw
        last = closes[-1]
        ma5 = sum(closes[-5:]) / 5
        ma10 = sum(closes[-10:]) / 10 if len(closes) >= 10 else ma5
        ma20 = sum(closes[-20:]) / 20 if len(closes) >= 20 else ma10
        ma_bullish = last >= ma5 >= ma10 >= ma20
        high_60 = max(closes[-60:])
        dist_high = round((high_60 - last) / high_60 * 100, 2) if high_60 > 0 else None
        recent_60 = closes[-61:]
        limit_up_days = sum(1 for a, b in zip(recent_60, recent_60[1:]) if (b / a - 1) * 100 >= 9.5)
        parts = [
            90.0 if ma_bullish else 45.0,
            self._piecewise(dist_high, [(0, 95), (10, 75), (25, 35)]),
            self._piecewise(limit_up_days, [(1, 45), (3, 85), (6, 100)]),
        ]
        score = sum(parts) / len(parts)
        if in_dragon_tiger:
            score = min(100.0, score + 8.0)
        raw = {
            'ma_bullish': ma_bullish,
            'dist_to_60d_high_pct': dist_high,
            'limit_up_days_60d': limit_up_days,
            'in_dragon_tiger': in_dragon_tiger,
        }
        return round(score, 2), raw
