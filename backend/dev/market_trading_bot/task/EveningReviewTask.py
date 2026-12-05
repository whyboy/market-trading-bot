"""晚间复盘定时任务：23:00 执行晚间采集、量化评分与报告生成，并支持启动补跑。"""


class EveningReviewTask:
    """将晚间复盘与启动恢复编排为独立任务入口，供 TaskScheduler 调度。"""

    def __init__(self, service):
        self.service = service

    def run(self, retry=False, target_day=None):
        """执行指定或当日的晚间复盘阶段。"""
        self.service.run_stage('evening_summary', retry=retry, target_day=target_day)

    def recover(self):
        """启动或重连后检查最新应出报告的交易日并补齐缺失步骤。"""
        self.service.recover_today()
