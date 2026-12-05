"""开盘集合竞价定时任务：统一管理晚间复盘、早盘竞价、窗口重试与收盘回填定时器。"""


class OpeningAuctionTask:
    """封装开盘集合竞价模块的全部定时调度与周期，业务执行统一委托给 OpeningAuctionService。"""

    def __init__(self, service):
        self.service = service

    def register_jobs(self, timer):
        """将 23:00 晚间复盘、09:25 早盘双轨竞价、20 秒重试与 15:15 回填注册到调度器。"""
        if not self.service.enabled:
            return
        self.service.repository.interrupt_running(self.service.now().isoformat())
        evening_time = self.service.evening_summary_time
        auction_time = self.service.opening_auction_time
        timer.add_job(
            self.run_evening_review, 'cron',
            hour=evening_time.hour, minute=evening_time.minute, second=evening_time.second,
            id='_opening_auction_evening_summary', coalesce=True, max_instances=1, misfire_grace_time=300,
        )
        timer.add_job(
            self.run_opening_auction, 'cron',
            hour=auction_time.hour, minute=auction_time.minute, second=auction_time.second,
            id='_opening_auction_opening_auction', coalesce=True, max_instances=1, misfire_grace_time=30,
        )
        # 只对竞价终态 not_ready 做窗口内补取，不重试鉴权/规则/依赖失败。
        timer.add_job(
            self.retry_opening_auction, 'interval', seconds=20,
            id='_opening_auction_retry', coalesce=True, max_instances=1, misfire_grace_time=10,
        )
        timer.add_job(
            self.backfill_performance, 'cron', hour=15, minute=15,
            id='_opening_auction_performance', coalesce=True, max_instances=1, misfire_grace_time=300,
        )

    def register_startup_recovery(self, timer):
        """在交易日历就绪后注册启动补跑任务。"""
        if not self.service.enabled:
            return
        timer.add_job(self.recover_today, id='_opening_auction_startup', misfire_grace_time=30)

    def run_evening_review(self, retry=False, target_day=None):
        """执行 23:00 晚间复盘阶段。"""
        self.service.run_stage('evening_summary', retry=retry, target_day=target_day)

    def run_opening_auction(self, retry=False):
        """执行 09:25 早盘 V1/V2 双轨集合竞价阶段。"""
        self.service.run_stage('opening_auction', retry=retry)

    def retry_opening_auction(self):
        """竞价终态未就绪时在 09:25–09:30 窗口内重试。"""
        self.service.retry_opening_auction()

    def backfill_performance(self):
        """执行 15:15 收盘 T 至 T+3 表现价格回填。"""
        self.service.refresh_performance()

    def recover_today(self):
        """启动恢复：补齐最新应出晚间报告的交易日及当日已完成阶段。"""
        self.service.recover_today()
