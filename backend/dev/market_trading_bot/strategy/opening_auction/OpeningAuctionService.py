"""23点复盘与下一交易日9:25选股的独立研究流水线。"""
import re
from datetime import datetime, time
from market_trading_bot.market.MarketProvider import MarketProvider, SHANGHAI
from market_trading_bot.repository.OpeningAuctionRepository import OpeningAuctionRepository
from market_trading_bot.strategy.opening_auction.FuyaoMcpClient import FuyaoMcpClient
from market_trading_bot.strategy.opening_auction.OpeningAuctionStrategy import OpeningAuctionStrategy


class OpeningAuctionService:
    def __init__(self, directory, settings, now=None, calendar_context=None, provider=None, rules=None, stop_event=None):
        self.repository = OpeningAuctionRepository(directory)
        self.settings = settings
        self.config = settings.get('opening_auction', {})
        self.now = now or (lambda: datetime.now(SHANGHAI))
        self.calendar_context = calendar_context or (lambda: None)
        self.provider = provider or FuyaoMcpClient()
        self.rules = rules or OpeningAuctionStrategy()
        self.stop_event = stop_event
        self.evening_summary_time = time.fromisoformat(self.config.get('evening_summary_time', '23:00'))
        self.opening_auction_time = time.fromisoformat(self.config.get('opening_auction_time', '09:25'))
        self.opening_auction_deadline = time.fromisoformat(self.config.get('opening_auction_deadline', '09:30'))
        if not self.opening_auction_time < self.opening_auction_deadline < self.evening_summary_time:
            raise ValueError('复盘时间须晚于选股截止时间，选股截止时间须晚于开始时间')

    @property
    def enabled(self):
        return self.config.get('enabled', True)

    def register_jobs(self, timer):
        """注册复盘、竞价选股和数据补取任务，并标记上次中断记录。"""
        if not self.enabled:
            return
        self.repository.interrupt_running(self.now().isoformat())
        for kind, due, grace in (('evening_summary', self.evening_summary_time, 300), ('opening_auction', self.opening_auction_time, 30)):
            timer.add_job(self.run_stage, 'cron', hour=due.hour, minute=due.minute, second=due.second,
                          args=[kind], id=f'_opening_auction_{kind}', coalesce=True, max_instances=1, misfire_grace_time=grace)
        # 只对竞价终态 not_ready 做窗口内补取，不重试鉴权/规则/依赖失败。
        timer.add_job(self.retry_opening_auction, 'interval', seconds=20, id='_opening_auction_retry',
                      coalesce=True, max_instances=1, misfire_grace_time=10)

    def recover_today(self):
        """重启只补当天尚有意义的阶段，绝不在开盘后补采竞价。"""
        if not self.enabled:
            return
        current = self.now()
        if current.time() >= self.evening_summary_time:
            self.run_stage('evening_summary')
        if current.time() >= self.opening_auction_time:
            self.run_stage('opening_auction')

    def retry_opening_auction(self):
        """仅重试当天因竞价数据未就绪而暂停的选股任务。"""
        current = self.now()
        record = self.repository.get_run('opening_auction', current.date().isoformat())
        if record and record['status'] == 'data_not_ready':
            self.run_stage('opening_auction', retry=True)

    def get_trading_day(self, day):
        """读取指定日期的交易日状态及上一交易日，优先复用日历缓存。"""
        cached = self.calendar_context()
        if cached and cached.get('day') == day:
            return cached
        days = sorted(set(MarketProvider(self.settings['market']).trading_calendar()))
        if not days or not days[0] < day <= days[-1]:
            raise RuntimeError('交易日历未覆盖当前日期及上一交易日')
        return {'day': day, 'is_trading_day': day in days, 'previous_trading_day': max(item for item in days if item < day)}

    def _finish(self, run_id, status, reason='', payload=None, result=None, source=None):
        """记录阶段结束时间并保存结果及前序复盘关联。"""
        self.repository.finish_run(
            run_id=run_id, status=status, reason=reason, finished_at=self.now().isoformat(),
            payload=payload, result=result, source_evening_summary_id=source)

    @staticmethod
    def _validate_symbols(value):
        """校验证券代码格式和数量，并按原顺序去重。"""
        if not isinstance(value, list) or len(value) > 1000 or any(
                not isinstance(item, str) or not re.fullmatch(r'\d{6}\.(SH|SZ|BJ)', item) for item in value):
            raise ValueError('复盘观察范围无效')
        return list(dict.fromkeys(value))

    def run_stage(self, kind, retry=False):
        """按交易日和时间窗口执行复盘或竞价选股，并保存阶段结果。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise ValueError('未知的复盘阶段')
        if not self.enabled or (self.stop_event and self.stop_event.is_set()):
            return
        current = self.now()
        day = current.date()
        due = self.evening_summary_time if kind == 'evening_summary' else self.opening_auction_time
        if current.time() < due:
            return
        run_id = self.repository.start_run(kind, day.isoformat(), current.isoformat(), retry)
        if run_id is None:
            return
        source_id = None
        payload = None
        try:
            context = self.get_trading_day(day)
            if not context['is_trading_day']:
                self._finish(run_id, 'skipped', '休市日，不重复使用上一交易日行情')
                return
            if kind == 'opening_auction' and current.time() >= self.opening_auction_deadline:
                self._finish(run_id, 'missed', '已过竞价分析窗口，不补采开盘后的数据')
                return
            if kind == 'evening_summary':
                if not self.provider.is_configured():
                    self._finish(run_id, 'missing_configuration', '未配置同花顺 API Key')
                    return
                payload = self.provider.collect_evening_summary(day)
                result = self.rules.evening_summary(day.isoformat(), payload)
                if result is None:
                    self._finish(run_id, 'awaiting_rules', '行情已保存，复盘规则待定义', payload)
                    return
                if not isinstance(result, dict) or not isinstance(result.get('summary'), str):
                    raise ValueError('复盘规则输出格式无效')
                result['watch_symbols'] = self._validate_symbols(result.get('watch_symbols'))
            else:
                previous = context['previous_trading_day'].isoformat()
                source = self.repository.get_run('evening_summary', previous)
                source_id = source['id'] if source else None
                if source is None or source['status'] != 'success':
                    reason = '上一交易日复盘尚未就绪，等待复盘规则或数据' if source else '缺少上一交易日复盘，不使用更早的结果代替'
                    self._finish(run_id, 'blocked', reason, source=source_id)
                    return
                symbols = self._validate_symbols(source['result'].get('watch_symbols'))
                if not self.provider.is_configured():
                    self._finish(run_id, 'missing_configuration', '未配置同花顺 API Key', source=source_id)
                    return
                payload = self.provider.collect_opening_auction(day, symbols) if symbols else {
                    'trade_date': day.isoformat(), 'ready': True, 'batches': [], 'reason': '复盘观察范围为空'}
                if self.now().date() != day or self.now().time() >= self.opening_auction_deadline:
                    self._finish(run_id, 'missed', '竞价采集完成时已超过分析窗口，不生成选股结果', payload, source=source_id)
                    return
                if payload.get('ready') is not True:
                    self._finish(run_id, 'data_not_ready', '竞价终态尚未就绪或标的不完整，窗口内等待重试', payload, source=source_id)
                    return
                result = self.rules.select_stocks(day.isoformat(), source['result'], payload)
                if result is None:
                    self._finish(run_id, 'awaiting_rules', '竞价数据已保存，选股规则待定义', payload, source=source_id)
                    return
                if not isinstance(result, dict) or not isinstance(result.get('summary'), str) or not isinstance(result.get('selected_stocks'), list):
                    raise ValueError('选股规则输出格式无效')
            result['rules_version'] = self.rules.version
            self._finish(run_id, 'success', payload=payload, result=result, source=source_id)
        except Exception:
            # 不保存第三方异常原文：HTTP异常/响应中可能带鉴权或账户信息。
            self._finish(run_id, 'failed', '日历、数据采集或规则执行失败；未产生有效结果', payload, source=source_id)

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
                'mcp_configured': self.provider.is_configured(), 'rules_version': self.rules.version,
                'next_runs': jobs, 'server_time': self.now().isoformat()}
