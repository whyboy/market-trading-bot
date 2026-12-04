"""集合竞价执行记录的只读查询与返回数据整理。"""
from market_trading_bot.repository.OpeningAuctionRepository import OpeningAuctionRepository


class OpeningAuctionQueryService:
    def __init__(self, directory):
        self.repository = OpeningAuctionRepository(directory)

    def list_runs(self, day=None, limit=30):
        """按交易日查询记录摘要，列表不包含原始采集数据。"""
        if not 1 <= limit <= 100:
            raise ValueError('查询数量必须在1至100之间')
        rows = self.repository.list_runs(day=day.isoformat() if day else None, limit=limit)
        return [{key: value for key, value in row.items() if key != 'payload'} for row in rows]

    def get_run(self, kind, day):
        """校验阶段并读取详情；阶段无效或记录缺失时抛出 LookupError。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise LookupError('未知任务阶段')
        row = self.repository.get_run(kind, day.isoformat())
        if row is None:
            raise LookupError('执行记录不存在')
        return row

    def get_day(self, day, trading_day):
        """配对所选日期的竞价记录与上一交易日复盘，避免跨日错配。"""
        context = trading_day(day)
        previous = context['previous_trading_day'].isoformat()
        opening_auction = self.repository.get_run('opening_auction', day.isoformat())
        evening_summary = self.repository.get_run('evening_summary', previous)
        return {'day': day.isoformat(), 'evening_summary_day': previous,
                'is_trading_day': context['is_trading_day'], 'opening_auction': opening_auction, 'evening_summary': evening_summary}
