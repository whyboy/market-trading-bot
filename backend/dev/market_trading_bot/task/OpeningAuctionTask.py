"""早盘集合竞价定时任务：09:25 执行 V1/V2 双轨竞价选股，窗口内自动重试。"""


class OpeningAuctionTask:
    """将早盘集合竞价阶段与窗口内重试编排为独立任务入口，供 TaskScheduler 调度。"""

    def __init__(self, service):
        self.service = service

    def run(self, retry=False):
        """执行当日早盘集合竞价双轨筛选阶段。"""
        self.service.run_stage('opening_auction', retry=retry)

    def retry_if_not_ready(self):
        """竞价终态未就绪时在 09:25–09:30 窗口内重试。"""
        self.service.retry_opening_auction()
