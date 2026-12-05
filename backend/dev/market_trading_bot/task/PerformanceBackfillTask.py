"""收盘表现回填定时任务：15:15 补齐 V1/V2 及晚间 A/B 标的的 T 至 T+3 开收盘价。"""


class PerformanceBackfillTask:
    """将 T 至 T+3 价格跟踪补齐编排为独立任务入口，供 TaskScheduler 调度。"""

    def __init__(self, service):
        self.service = service

    def run(self):
        """按交易日历补齐已完成交易日的开收盘价格。"""
        self.service.refresh_performance()
