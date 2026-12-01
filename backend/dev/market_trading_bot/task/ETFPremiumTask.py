"""定时采集纳指 ETF 的日终数据与盘中三档盘口。"""
import logging
import pandas as pd
from datetime import time, timedelta
from decimal import Decimal
from market_trading_bot.market.MarketProvider import MarketProvider
from market_trading_bot.repository.ETFPremiumRepository import ETFPremiumRepository


class ETFPremiumTask:
    symbols = {
        '513100.XSHG': '国泰', '513110.XSHG': '华泰柏瑞', '513300.XSHG': '华夏',
        '513390.XSHG': '博时', '513870.XSHG': '富国', '159501.XSHE': '嘉实',
        '159513.XSHE': '大成', '159632.XSHE': '华安', '159659.XSHE': '招商',
        '159660.XSHE': '汇添富', '159696.XSHE': '易方达', '159941.XSHE': '广发',
    }
    window_days = 90
    capture_start = time(14, 30)
    capture_end = time(14, 31)

    def __init__(self, directory, settings, now, stop_event):
        self.repository = ETFPremiumRepository(directory)
        self.settings = settings
        self.now = now
        self.stop_event = stop_event
        self.logger = logging.getLogger(__name__)
        self.repository.initialize()

    @staticmethod
    def _values(frame, date_column, value_column, start, end):
        values = {}
        for day, value in zip(pd.to_datetime(frame[date_column], errors='raise').dt.date, frame[value_column]):
            if not start <= day <= end:
                continue
            if day in values:
                raise ValueError(f'日线或净值日期重复: {day}')
            number = Decimal(str(value))
            if number.is_finite() and number > 0:
                values[day] = format(number, 'f')
        return values

    def refresh_premiums(self):
        """更新近 90 天的收盘价，补齐已披露的同日净值。"""
        now = self.now()
        start = now.date() - timedelta(days=self.window_days - 1)
        market = MarketProvider(self.settings)
        calendar = market.trading_calendar()
        if not calendar or not calendar[0] < start <= now.date() <= calendar[-1]:
            raise ValueError('交易日历未覆盖纳指 ETF 折溢价查询区间')
        start = max(day for day in calendar if day < start)
        days = [day for day in calendar if start <= day < now.date()]
        if now.date() in calendar and now.time() >= time(15):
            days.append(now.date())
        if not days:
            return
        previous = {(row['trade_date'], row['symbol']): row for row in self.repository.premiums(start.isoformat())}
        end = days[-1]
        for symbol in self.symbols:
            if self.stop_event.is_set():
                return
            try:
                frame = market.get_daily_closes(symbol, start.isoformat(), end.isoformat(), adjust='')
                closes = self._values(frame, '日期', '收盘', start, end)
            except Exception:
                self.logger.warning('纳指 ETF 收盘价请求失败 symbol=%s', symbol, exc_info=True)
                closes = {}
            try:
                navs = market.http.get_etf_unit_navs(symbol, start, end)
            except Exception:
                self.logger.warning('纳指 ETF 单位净值请求失败 symbol=%s', symbol, exc_info=True)
                navs = {}
            latest_nav = max(navs, default=None)
            updated_at = self.now().isoformat()
            rows = []
            for day in days:
                key = day.isoformat(), symbol
                saved = previous.get(key)
                close = closes.get(day) or (saved['close_price'] if saved else None)
                nav = navs.get(day) or (saved['official_unit_nav'] if saved else None)
                status = 'missing_data'
                if close and nav:
                    status = 'ready'
                elif close and latest_nav and day > latest_nav:
                    status = 'pending_nav'
                elif not nav and saved and saved['status'] == 'pending_nav' and not navs:
                    status = 'pending_nav'
                rows.append((*key, close, nav, status, updated_at))
            self.repository.save_premiums(rows)

    def capture_orderbooks(self, calendar_context=None):
        """在交易日 14:30 采集三档盘口，错过窗口则记录漏采。"""
        now = self.now()
        if self.stop_event.is_set() or now.time() < self.capture_start:
            return
        day = now.date()
        key = day.isoformat()
        existing = self.repository.orderbooks(key)
        unresolved = [symbol for symbol in self.symbols if symbol not in existing
                      or existing[symbol]['status'] == 'failed' and now.time() < self.capture_end]
        if not unresolved:
            return
        market = MarketProvider(self.settings)
        if calendar_context and calendar_context['day'] == day:
            if not calendar_context['is_trading_day']:
                return
        else:
            calendar = market.trading_calendar()
            if not calendar or not calendar[0] <= day <= calendar[-1]:
                raise ValueError('交易日历未覆盖盘口采集日期')
            if day not in calendar:
                return
        now = self.now()
        if now.date() != day:
            return
        if now.time() >= self.capture_end:
            self.repository.save_orderbooks(
                (key, symbol, None, None, 'missed', now.isoformat(), *((None,) * 12))
                for symbol in unresolved if symbol not in existing
            )
            return
        try:
            books = market.http.get_etf_orderbooks(unresolved)
        except Exception:
            self.logger.warning('纳指 ETF 盘口请求失败', exc_info=True)
            books = {}
        now = self.now()
        rows = []
        for symbol in unresolved:
            quote = books.get(symbol)
            if quote:
                quoted_at, status, levels = quote
                age = (now - quoted_at).total_seconds()
                if (quoted_at.date() == day and quoted_at.time() < self.capture_end
                        and age >= 0 and (status == 'suspended' or age <= market.max_quote_age)):
                    rows.append((key, symbol, quoted_at.isoformat(), now.isoformat(),
                                 status, now.isoformat(), *levels))
                    continue
            rows.append((key, symbol, None, None, 'failed', now.isoformat(), *((None,) * 12)))
        self.repository.save_orderbooks(rows)
