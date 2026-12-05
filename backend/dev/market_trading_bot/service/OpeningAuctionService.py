"""23点复盘与下一交易日9:25选股的独立研究流水线。"""
import logging
import math
import re
import time as time_module
from contextlib import contextmanager
from datetime import date, datetime, time
from market_trading_bot.log.LoggingConfig import create_formatter
from market_trading_bot.log.StrategyLogger import StrategyLogger
from market_trading_bot.market.MarketProvider import MarketProvider, SHANGHAI
from market_trading_bot.repository.OpeningAuctionRepository import OpeningAuctionRepository
from market_trading_bot.strategy.opening_auction.EveningMarketSummary import EveningMarketSummary
from market_trading_bot.strategy.opening_auction.EveningReport import EveningReport
from market_trading_bot.strategy.opening_auction.EveningScoringEngine import EveningScoringEngine
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy_v1 import OpeningAuctionStrategy_v1
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy_v2 import OpeningAuctionStrategy_v2
from pathlib import Path

LOGGER = logging.getLogger(__name__)


class OpeningAuctionService:
    def __init__(self, directory, settings, now=None, calendar_context=None, provider=None, strategies=None, stop_event=None, reporter=None):
        self.data_directory = Path(directory)
        self.repository = OpeningAuctionRepository(directory)
        self.settings = settings
        self.config = settings.get('opening_auction', {})
        report_config = self.config.get('codex', {})
        self.reporter = reporter if reporter is not None else EveningReport(report_config)
        self.now = now or (lambda: datetime.now(SHANGHAI))
        self.calendar_context = calendar_context or (lambda: None)
        self.provider = provider or FuyaoMcpClient()
        self.strategies = list(strategies) if strategies is not None else [
            OpeningAuctionStrategy_v1(),
            OpeningAuctionStrategy_v2(),
        ]
        self.stop_event = stop_event
        self.evening_summary_time = time.fromisoformat(self.config.get('evening_summary_time', '23:00'))
        self.opening_auction_time = time.fromisoformat(self.config.get('opening_auction_time', '09:25'))
        self.opening_auction_deadline = time.fromisoformat(self.config.get('opening_auction_deadline', '09:30'))
        if not self.opening_auction_time < self.opening_auction_deadline < self.evening_summary_time:
            raise ValueError('复盘时间须晚于选股截止时间，选股截止时间须晚于开始时间')

    @property
    def enabled(self):
        return self.config.get('enabled', True)

    @property
    def rules_version(self):
        return '+'.join(strategy.version for strategy in self.strategies) if self.strategies else 'unconfigured'

    def recover_today(self):
        """启动时自动补齐最新应出晚间报告的交易日；绝不在开盘后补采竞价。"""
        if not self.enabled:
            return
        current = self.now()
        self._recover_latest_evening_report(current)
        if current.time() >= self.opening_auction_time:
            self.run_stage('opening_auction')
        if current.time() >= time(15, 15):
            self.refresh_performance()

    def _recover_latest_evening_report(self, current):
        """检查最新应出晚间报告的交易日：无记录则补采生成，已有摘要未成功则补生成。"""
        try:
            context = self.get_trading_day(current.date())
        except Exception as exc:
            LOGGER.warning('启动检查晚间报告跳过(交易日历不可用): day=%s error_type=%s',
                           current.date().isoformat(), type(exc).__name__)
            return
        target_day = (current.date() if context['is_trading_day'] and current.time() >= self.evening_summary_time
                      else context['previous_trading_day'])
        record = self.repository.get_daily_record('evening_summary', target_day.isoformat())
        if record and record['status'] == 'success':
            return
        if record and record['raw_data_path'] and record['status'] in ('analysis_failed', 'awaiting_analysis', 'interrupted'):
            self.generate_evening_report(target_day)
            return
        if record is None or (not record['raw_data_path'] and record['status'] in ('failed', 'missing_configuration', 'interrupted')):
            self.run_stage('evening_summary', retry=record is not None, target_day=target_day)

    def retry_opening_auction(self):
        """仅重试当天因竞价数据未就绪而暂停的选股任务。"""
        current = self.now()
        record = self.repository.get_daily_record('opening_auction', current.date().isoformat())
        if record and record['status'] == 'data_not_ready':
            self.run_stage('opening_auction', retry=True)

    def run_stage(self, kind, retry=False, target_day=None):
        """按交易日和时间窗口执行复盘或竞价选股，并保存阶段结果。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise ValueError('未知的复盘阶段')
        if not self.enabled or (self.stop_event and self.stop_event.is_set()):
            return
        current = self.now()
        day = target_day if (kind == 'evening_summary' and target_day is not None) else current.date()
        due = self.evening_summary_time if kind == 'evening_summary' else self.opening_auction_time
        if target_day is None and current.time() < due:
            return
        record_id = self.repository.create_daily_record(kind, day.isoformat(), current.isoformat(), retry)
        if record_id is None:
            return
        source_id = None
        payload = None
        with self._stage_logging():
            try:
                context = self.get_trading_day(day)
                if not context['is_trading_day']:
                    self._finish(record_id, 'skipped', '休市日，不重复使用上一交易日行情')
                    return
                if kind == 'opening_auction' and current.time() >= self.opening_auction_deadline:
                    self._finish(record_id, 'missed', '已过竞价分析窗口，不补采开盘后的数据')
                    return
                if kind == 'evening_summary':
                    if not self.provider.is_configured():
                        self._finish(record_id, 'missing_configuration', '未配置同花顺 API Key')
                        return
                    previous_day = context['previous_trading_day'].isoformat()
                    previous_record = self.repository.get_daily_record('evening_summary', previous_day)
                    previous_limit_up_codes = self._extract_limit_up_codes(previous_record)
                    LOGGER.info('晚间复盘采集开始 day=%s', day.isoformat())
                    started = time_module.monotonic()
                    payload = self.provider.collect_evening_summary(day)
                    LOGGER.info('晚间复盘采集完成 day=%s elapsed=%.2fs', day.isoformat(), time_module.monotonic() - started)
                    summary = EveningMarketSummary().build(day.isoformat(), payload, previous_day=previous_day)
                    scoring = EveningScoringEngine().score(
                        day.isoformat(), summary, payload, previous_limit_up_codes=previous_limit_up_codes)
                    sentiment = scoring.get('market_sentiment') or {}
                    LOGGER.info(
                        '晚间量化评分完成 day=%s sentiment=%s tier=%s A=%s B=%s C=%s v2_sectors=%s',
                        day.isoformat(), sentiment.get('score'), sentiment.get('tier'),
                        scoring['summary_counts']['A'], scoring['summary_counts']['B'],
                        scoring['summary_counts']['C'], len(scoring.get('sector_scan_pools') or []),
                    )
                    self.repository.save_evening_data(record_id, payload, summary, self.now().isoformat(), scoring=scoring)
                    self._generate_evening_report(record_id, day.isoformat())
                    return
                else:
                    previous = context['previous_trading_day'].isoformat()
                    source = self.repository.get_daily_record('evening_summary', previous)
                    source_id = source['id'] if source else None
                    if source is None or source['status'] != 'success':
                        reason = '上一交易日复盘尚未就绪，等待复盘规则或数据' if source else '缺少上一交易日复盘，不使用更早的结果代替'
                        self._finish(record_id, 'blocked', reason, source=source_id)
                        return
                    if source['result'] and source['result'].get('report_only'):
                        self._finish(record_id, 'blocked', '晚间报告仅作事实解释，未生成早盘观察池', source=source_id)
                        return
                    symbols = self._validate_symbols(source['watch_symbols'])
                    if not self.provider.is_configured():
                        self._finish(record_id, 'missing_configuration', '未配置同花顺 API Key', source=source_id)
                        return
                    LOGGER.info('早盘集合竞价采集开始 day=%s symbols=%s', day.isoformat(), len(symbols))
                    started = time_module.monotonic()
                    payload = self.provider.collect_opening_auction(day, symbols) if symbols else {
                        'trade_date': day.isoformat(), 'ready': True, 'batches': [], 'reason': '复盘观察范围为空'}
                    LOGGER.info(
                        '早盘集合竞价采集完成 day=%s ready=%s elapsed=%.2fs',
                        day.isoformat(), payload.get('ready'), time_module.monotonic() - started,
                    )
                    self.repository.save_raw_data(record_id, payload, self.now().isoformat())
                    if self.now().date() != day or self.now().time() >= self.opening_auction_deadline:
                        self._finish(record_id, 'missed', '竞价采集完成时已超过分析窗口，不生成选股结果', payload, source=source_id)
                        return
                    if payload.get('ready') is not True:
                        self._finish(record_id, 'data_not_ready', '竞价终态尚未就绪或标的不完整，窗口内等待重试', payload, source=source_id)
                        return
                    result = self._run_auction_strategies(day.isoformat(), source, payload)
                    if result is None:
                        self._finish(record_id, 'awaiting_rules', '竞价数据已保存，选股规则待定义', payload, source=source_id)
                        return
                if kind == 'opening_auction':
                    self._validate_symbols([stock if isinstance(stock, str) else stock['symbol']
                                            for stock in result['selected_stocks']])
                result['rules_version'] = self.rules_version
                self._finish(record_id, 'success', payload=payload, result=result, source=source_id)
            except Exception as exc:
                # 不保存或打印第三方异常原文：HTTP异常/响应中可能带鉴权或账户信息。
                LOGGER.warning('集合竞价阶段执行失败: kind=%s day=%s error_type=%s', kind, day.isoformat(), type(exc).__name__)
                self._finish(record_id, 'failed', '日历、数据采集或规则执行失败；未产生有效结果', payload, source=source_id)

    def generate_evening_report(self, day):
        """基于已落盘事实摘要生成晚间报告；不重新请求 MCP 或覆盖成功报告。"""
        record_id = self.repository.restart_evening_analysis(day.isoformat(), self.now().isoformat())
        if record_id is None:
            raise ValueError('记录不存在、正在执行、已成功或没有可重试摘要')
        self._generate_evening_report(record_id, day.isoformat())
        return self.repository.get_daily_record('evening_summary', day.isoformat())

    def refresh_performance(self):
        """收盘后补齐入选标的 T 至 T+3 日线，休市和缺失价格保持为空。"""
        rows = self.repository.list_performance()
        if not self.enabled or not rows or not self.provider.is_configured():
            return
        current = self.now()
        if current.time() < time(15, 15):
            return
        days = sorted(set(MarketProvider(self.settings['market']).trading_calendar()))
        groups = {(row['selection_date'], row['symbol']) for row in rows
                  if row['open_price'] is None or row['close_price'] is None}
        for selection_day, symbol in groups:
            if self.stop_event and self.stop_event.is_set():
                return
            day = date.fromisoformat(selection_day)
            horizon = [value for value in days if value >= day][:4]
            if not horizon or horizon[0] != day:
                continue
            completed = [value for value in horizon if value <= current.date()]
            if not completed:
                continue
            bars = self.provider.collect_daily_prices(symbol, day, completed[-1])
            prices = {datetime.fromtimestamp(bar['date_ms'] / 1000, SHANGHAI).date(): bar for bar in bars}
            for offset, trade_day in enumerate(horizon):
                bar = prices.get(trade_day, {}) if trade_day in completed else {}
                values = {}
                for field in ('open_price', 'close_price'):
                    value = bar.get(field)
                    values[field] = value if isinstance(value, (int, float)) and math.isfinite(value) and value > 0 else None
                self.repository.save_prices(selection_date=selection_day, symbol=symbol, day_offset=offset,
                                            trade_date=trade_day.isoformat(), **values)

    def get_trading_day(self, day):
        """读取指定日期的交易日状态及上一交易日，优先复用日历缓存。"""
        cached = self.calendar_context()
        if cached and cached.get('day') == day:
            return cached
        days = sorted(set(MarketProvider(self.settings['market']).trading_calendar()))
        if not days or not days[0] < day <= days[-1]:
            raise RuntimeError('交易日历未覆盖当前日期及上一交易日')
        return {'day': day, 'is_trading_day': day in days,
                'previous_trading_day': max(item for item in days if item < day),
                'next_trading_day': next((item for item in days if item > day), None)}

    def status(self, timer=None):
        """返回策略配置、数据源状态及各阶段下次执行时间。"""
        jobs = {}
        if timer:
            for kind in ('evening_summary', 'opening_auction'):
                job = timer.get_job(f'_opening_auction_{kind}')
                next_time = getattr(job, 'next_run_time', None) if job else None
                jobs[kind] = next_time.isoformat() if next_time else None
        return {'enabled': self.enabled, 'timezone': 'Asia/Shanghai', 'evening_summary_time': self.evening_summary_time.isoformat(),
                'opening_auction_time': self.opening_auction_time.isoformat(), 'opening_auction_deadline': self.opening_auction_deadline.isoformat(),
                'mcp_configured': self.provider.is_configured(), 'rules_version': self.rules_version,
                'strategies': [{'strategy_id': s.strategy_id, 'strategy_name': s.strategy_name, 'version': s.version} for s in self.strategies],
                'next_runs': jobs, 'server_time': self.now().isoformat()}

    def list_daily_records(self, day=None, limit=30):
        """按交易日查询记录摘要，列表不包含原始采集数据。"""
        if not 1 <= limit <= 100:
            raise ValueError('查询数量必须在1至100之间')
        return self.repository.list_daily_records(day=day.isoformat() if day else None, limit=limit)

    def get_daily_record(self, kind, day):
        """校验阶段并读取详情；阶段无效或记录缺失时抛出 LookupError。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise LookupError('未知任务阶段')
        row = self.repository.get_daily_record(kind, day.isoformat())
        if row is None:
            raise LookupError('执行记录不存在')
        return row

    def get_evening_summary(self, day):
        """按实际行情日期读取晚间资料；无记录也不依赖远端日历。"""
        return {'day': day.isoformat(), 'record': self.repository.get_daily_record('evening_summary', day.isoformat())}

    def list_sentiment_history(self, limit=60):
        """返回全局市场情绪历史分数、最新仓位建议及5档区间定义。"""
        if not 1 <= limit <= 180:
            raise ValueError('查询数量必须在1至180之间')
        points = self.repository.list_sentiment_history(limit=limit)
        return {
            'latest': points[-1] if points else None,
            'points': points,
            'tiers': EveningScoringEngine.sentiment_tier_bands(),
        }

    def list_strategy_curves(self):
        """基于 stock_performance（T日开盘买 -> T+1日收盘卖）计算各早盘策略模拟累计收益曲线。"""
        rows = self.repository.list_performance()
        grouped = {}
        for row in rows:
            sid = row.get('strategy_id') or 'v1'
            grouped.setdefault(sid, {}).setdefault(row['selection_date'], {}).setdefault(row['symbol'], {})[row['day_offset']] = row

        result = []
        for strategy in self.strategies:
            sid = strategy.strategy_id
            dates_map = grouped.get(sid, {})
            nav = 1.0
            points = []
            all_returns = []
            for selection_day in sorted(dates_map):
                day_returns = []
                for offsets in dates_map[selection_day].values():
                    t0 = offsets.get(0) or {}
                    t1 = offsets.get(1) or {}
                    buy = t0.get('open_price')
                    sell = t1.get('close_price')
                    if (isinstance(buy, (int, float)) and isinstance(sell, (int, float))
                            and math.isfinite(buy) and math.isfinite(sell) and buy > 0 and sell > 0):
                        day_returns.append((sell - buy) / buy)
                if not day_returns:
                    continue
                daily_ret = sum(day_returns) / len(day_returns)
                nav *= (1.0 + daily_ret)
                all_returns.extend(day_returns)
                points.append({
                    'trade_date': selection_day,
                    'daily_return_pct': round(daily_ret * 100, 2),
                    'cum_return_pct': round((nav - 1.0) * 100, 2),
                    'trade_count': len(day_returns),
                })
            win_count = sum(1 for r in all_returns if r > 0)
            result.append({
                'strategy_id': sid,
                'strategy_name': strategy.strategy_name,
                'version': strategy.version,
                'settlement_rule': 'T日开盘买入 → T+1日收盘卖出（等权复利）',
                'trade_count': len(all_returns),
                'win_rate_pct': round(win_count / len(all_returns) * 100, 1) if all_returns else None,
                'avg_return_pct': round(sum(all_returns) / len(all_returns) * 100, 2) if all_returns else None,
                'cum_return_pct': round((nav - 1.0) * 100, 2) if points else None,
                'points': points,
            })
        return {'strategies': result}

    def get_day(self, day):
        """配对所选日期的竞价记录与上一交易日复盘，避免跨日错配。"""
        context = self.get_trading_day(day)
        previous = context['previous_trading_day'].isoformat()
        opening_auction = self.repository.get_daily_record('opening_auction', day.isoformat())
        evening_summary = self.repository.get_daily_record('evening_summary', previous)
        return {'day': day.isoformat(), 'evening_summary_day': previous,
                'is_trading_day': context['is_trading_day'], 'opening_auction': opening_auction,
                'evening_summary': evening_summary,
                'stock_performance': self.repository.list_performance(selection_date=day.isoformat())}

    def _run_auction_strategies(self, trade_date, source_record, auction_payload):
        """并行运行所有已启用的早盘竞价策略（V1 涨停接力 + V2 板块扫竞价）并汇总结果。"""
        if not self.strategies:
            return None
        previous_payload = source_record.get('payload') or {}
        strategies_output = {}
        selected_stocks = []
        summaries = []
        for strategy in self.strategies:
            output = strategy.select_stocks(trade_date, previous_payload, auction_payload)
            if output is None:
                continue
            if not isinstance(output, dict) or not isinstance(output.get('summary'), str) or not isinstance(output.get('selected_stocks'), list):
                raise ValueError('选股规则输出格式无效')
            sid = output.get('strategy_id') or getattr(strategy, 'strategy_id', 'v1')
            strategies_output[sid] = output
            summaries.append(output['summary'])
            LOGGER.info(
                '早盘策略筛选完成 day=%s strategy=%s hits=%s',
                trade_date, sid, len(output['selected_stocks']),
            )
            for stock in output['selected_stocks']:
                if isinstance(stock, str):
                    selected_stocks.append({'symbol': stock, 'strategy_id': sid})
                else:
                    entry = dict(stock)
                    entry.setdefault('strategy_id', sid)
                    selected_stocks.append(entry)
        if not strategies_output:
            return None
        return {
            'summary': '\n'.join(summaries),
            'selected_stocks': selected_stocks,
            'strategies': strategies_output,
            'report_only': False,
        }

    def read_logs(self, day):
        """只读读取指定日期的集合竞价运行日志，不创建目录或文件。"""
        log_cfg = self.settings.get('logging') or {}
        log_dir = log_cfg.get('directory', 'logs')
        path = self.data_directory.parent / log_dir / 'opening_auction' / f'{day.isoformat()}.log'
        if not path.is_file():
            return {'day': day.isoformat(), 'exists': False, 'lines': []}
        text = path.read_text(encoding='utf-8', errors='replace')
        return {'day': day.isoformat(), 'exists': True, 'lines': text.splitlines()}

    @contextmanager
    def _stage_logging(self):
        """在执行阶段期间临时挂载 StrategyLogger，将日志落盘至 logs/opening_auction/YYYY-MM-DD.log。"""
        log_cfg = self.settings.get('logging') or {}
        if not log_cfg.get('directory') or not log_cfg.get('retention_dates'):
            yield
            return
        log_dir = self.data_directory.parent / log_cfg['directory'] / 'opening_auction'
        handler = StrategyLogger(log_dir, log_cfg['retention_dates'])
        handler.setFormatter(create_formatter(log_cfg))
        targets = (
            logging.getLogger('market_trading_bot.service.OpeningAuctionService'),
            logging.getLogger('market_trading_bot.strategy.opening_auction'),
        )
        level = getattr(logging, str(log_cfg.get('level', 'INFO')).upper(), logging.INFO)
        previous_levels = {}
        for logger in targets:
            previous_levels[logger] = logger.level
            if logger.level == logging.NOTSET or logger.level > level:
                logger.setLevel(level)
            logger.addHandler(handler)
        try:
            yield
        finally:
            for logger in targets:
                logger.removeHandler(handler)
                logger.setLevel(previous_levels[logger])
            handler.close()

    def _collect_watch_symbols(self, payload):
        """由 Python 确定性汇总 V1/V2 次日早盘需要拉取竞价的代码并去重，绝不采信模型输出。"""
        symbols = []
        seen = set()
        for strategy in self.strategies:
            getter = getattr(strategy, 'watch_symbols', None)
            if callable(getter):
                for code in getter(payload) or []:
                    if code not in seen:
                        seen.add(code)
                        symbols.append(code)
        return self._validate_symbols(symbols)

    def _generate_evening_report(self, record_id, day):
        """重新读取已保存的阶段摘要；报告失败不影响统计资料。"""
        try:
            record = self.repository.get_daily_record('evening_summary', day)
            if record is None or not record.get('raw_markdown'):
                raise ValueError('缺少已落盘摘要')
            summary = record['payload']['market_summary']
            if summary.get('version') == 'evening-facts-v1':
                # 升级旧失败记录：只重算本地归档，不重复请求行情接口。
                original = self.repository.read_evening_source(day)
                previous_day = summary.get('previous_trading_day')
                summary = EveningMarketSummary().build(day, original, previous_day=previous_day)
                previous = self.repository.get_daily_record('evening_summary', previous_day) if previous_day else None
                scoring = EveningScoringEngine().score(day, summary, original,
                    previous_limit_up_codes=self._extract_limit_up_codes(previous))
                self.repository.save_evening_data(record_id, original, summary, self.now().isoformat(), scoring=scoring)
                record = self.repository.get_daily_record('evening_summary', day)
            if (summary['sentiment']['limit_up_count'] is None and
                    not any(item['close'] is not None for item in summary['indices'])):
                LOGGER.warning('晚间报告缺少有效行情: day=%s', day)
                self._finish(record_id, 'analysis_failed', '目标交易日行情不足：涨停统计和指数收盘价均缺失，请重新采集行情后生成报告')
                return
            result = self.reporter.generate(record['raw_markdown'], day)
            # 决策字段始终由程序根据确定性评分设置，模型不能生成观察池或修改统计。
            watch_symbols = self._collect_watch_symbols(record['payload'])
            result.update(
                watch_symbols=watch_symbols,
                selected_stocks=[],
                report_only=not bool(watch_symbols),
                rules_version=self.rules_version,
            )
            self._finish(record_id, 'success', result=result)
        except FileNotFoundError as exc:
            LOGGER.warning('晚间报告跳过(缺少执行环境或文件): day=%s filename=%s', day, exc.filename)
            self._finish(record_id, 'awaiting_analysis', '行情摘要已保存，运行环境未安装 Codex CLI')
        except EveningReport.Error as exc:
            LOGGER.warning('晚间报告服务失败: day=%s reason=%s', day, exc)
            self._finish(record_id, 'analysis_failed', str(exc))
        except ValueError:
            LOGGER.warning('晚间报告输入或输出格式错误: day=%s', day)
            self._finish(record_id, 'analysis_failed', '报告输入或输出格式不合格，请检查摘要及报告服务日志')
        except Exception as exc:
            LOGGER.warning('晚间报告生成失败: day=%s error_type=%s', day, type(exc).__name__)
            self._finish(record_id, 'analysis_failed', '行情摘要已保存；报告服务执行失败，请检查宿主机服务连接、Codex 登录、额度或超时日志后重试')

    def _finish(self, record_id, status, reason='', payload=None, result=None, source=None):
        """记录阶段结束时间并保存结果及前序复盘关联。"""
        self.repository.update_daily_record(
            record_id=record_id, status=status, reason=reason, finished_at=self.now().isoformat(),
            payload=payload, result=result, source_evening_summary_id=source)

    @staticmethod
    def _extract_limit_up_codes(record):
        """从上一交易日晚间摘要提取涨停股票代码，用于计算昨日涨停溢价。"""
        if not isinstance(record, dict):
            return None
        stocks = ((record.get('payload') or {}).get('market_summary') or {}).get('stocks') or []
        codes = [row['thscode'] for row in stocks if isinstance(row, dict) and row.get('thscode')]
        return codes or None

    @staticmethod
    def _validate_symbols(value):
        """校验证券代码格式和数量，并按原顺序去重。"""
        if not isinstance(value, list) or len(value) > 1000 or any(
                not isinstance(item, str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', item) for item in value):
            raise ValueError('复盘观察范围无效')
        return list(dict.fromkeys(value))
