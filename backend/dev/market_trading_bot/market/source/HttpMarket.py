"""新浪、腾讯 HTTP 行情接口。"""
import akshare as ak
import pandas as pd
import re
import requests
from datetime import date, datetime
from decimal import Decimal
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo('Asia/Shanghai')


class HttpMarket:
    def __init__(self, timeout):
        self.timeout = timeout

    @staticmethod
    def code(symbol):
        match = re.fullmatch(r'(\d{6})\.(XSHG|XSHE)', symbol)
        if not match:
            raise ValueError(f'不支持的证券代码: {symbol}')
        return ('sh' if match.group(2) == 'XSHG' else 'sz') + match.group(1)

    def get_quotes(self, symbols, source):
        codes = {self.code(symbol): symbol for symbol in symbols}
        if len(codes) != len(symbols):
            raise ValueError('证券代码重复')
        quotes = {}
        for code, fields in self._quote_fields(codes, source):
            if code not in codes or code in quotes:
                raise ValueError(f'{source}: 报价包含错误或重复证券代码')
            if len(fields) < (32 if source == 'sina' else 31):
                raise ValueError(f'{source}: 报价缺失字段')
            if source != 'sina' and fields[2] != code[2:]:
                raise ValueError('腾讯报价证券代码不匹配')
            quotes[code] = (float(fields[3]), self._quote_time(fields, source))
        if set(quotes) != set(codes):
            raise ValueError(f'{source}: 报价缺少标的')
        return {codes[key]: value for key, value in quotes.items()}

    def _quote_fields(self, codes, source):
        url = ('https://hq.sinajs.cn/list=' if source == 'sina' else 'https://qt.gtimg.cn/q=') + ','.join(codes)
        response = requests.get(url, headers={'Referer': 'https://finance.sina.com.cn/'}, timeout=self.timeout)
        response.raise_for_status()
        response.encoding = 'gbk'
        pattern = r'\s*var hq_str_((?:sh|sz)\d{6})="([^"]*)";\s*' if source == 'sina' else r'\s*v_((?:sh|sz)\d{6})="([^"]*)";\s*'
        for line in response.text.splitlines():
            match = re.fullmatch(pattern, line)
            if not match:
                raise ValueError(f'{source}: 报价格式错误')
            code, payload = match.groups()
            yield code, payload.split(',' if source == 'sina' else '~')

    @staticmethod
    def _quote_time(fields, source):
        if source == 'sina':
            value = datetime.strptime(f'{fields[30]} {fields[31]}', '%Y-%m-%d %H:%M:%S')
        else:
            value = datetime.strptime(fields[30], '%Y%m%d%H%M%S')
        return value.replace(tzinfo=SHANGHAI)

    def get_etf_orderbooks(self, symbols):
        """批量读取新浪六档 ETF 挂单量（份）与价格（元/份）。"""
        codes = {self.code(symbol): symbol for symbol in symbols}
        books = {}
        for code, fields in self._quote_fields(codes, 'sina'):
            if code not in codes or codes[code] in books:
                raise ValueError('盘口报价包含错误或重复证券代码')
            if len(fields) < 33:
                continue
            try:
                quoted_at = self._quote_time(fields, 'sina')
                suspended = fields[32] == '02'
                if not suspended and fields[32] != '00':
                    continue
                levels = (None,) * 12 if suspended else tuple(
                    value for index in (10, 12, 14, 20, 22, 24)
                    for value in self._orderbook_level(fields[index], fields[index + 1])
                )
            except (ArithmeticError, ValueError):
                continue
            books[codes[code]] = (quoted_at, 'suspended' if suspended else 'ready', levels)
        return books

    @staticmethod
    def _orderbook_level(raw_quantity, raw_price):
        quantity, price = int(raw_quantity), Decimal(raw_price)
        if not price.is_finite() or price < 0 or quantity < 0:
            raise ValueError('盘口档位无效')
        if quantity == 0:
            return None, None
        if price == 0:
            raise ValueError('有挂量的盘口档位缺少价格')
        return format(price, 'f'), quantity

    def get_etf_unit_navs(self, symbol, start, end):
        """读取天天基金转载的历史单位净值，保留披露精度和原始净值日期。"""
        values = {}
        seen = set()
        page = 1
        while True:
            response = requests.get(
                'https://api.fund.eastmoney.com/f10/lsjz',
                headers={'Referer': 'https://fundf10.eastmoney.com/'},
                params={'fundCode': symbol[:6], 'startDate': start.isoformat(), 'endDate': end.isoformat(),
                        'pageIndex': page, 'pageSize': 20},
                timeout=self.timeout,
            )
            response.raise_for_status()
            payload = response.json()
            count = payload['TotalCount']
            if (payload['ErrCode'] != 0 or payload['PageIndex'] != page
                    or not 0 <= count <= (end - start).days + 1):
                raise ValueError('单位净值分页无效')
            data = payload['Data']
            rows = (data['LSJZList'] or []) if data else []
            if len(rows) != min(20, max(0, count - (page - 1) * 20)):
                raise ValueError('单位净值页记录数不完整')
            for row in rows:
                day = date.fromisoformat(row['FSRQ'])
                if day in seen or not start <= day <= end:
                    raise ValueError('单位净值日期重复或超出范围')
                seen.add(day)
                raw = row['DWJZ']
                if raw not in (None, '', '-'):
                    nav = Decimal(raw)
                    if nav.is_finite() and nav > 0:
                        values[day] = format(nav, 'f')
            if page * 20 >= count:
                return values
            page += 1

    def get_daily_closes(self, symbol, start, end, adjust, provider):
        code = self.code(symbol)
        if provider == 'sina':
            if adjust:
                raise ValueError('新浪日线不支持确认前复权')
            frame = ak.fund_etf_hist_sina(symbol=code)
            if frame.empty:
                return pd.DataFrame(columns=['日期', '收盘'])
            dates = pd.to_datetime(frame['date'], errors='raise')
            return frame.loc[(dates >= pd.Timestamp(start)) & (dates <= pd.Timestamp(end)), ['date', 'close']].rename(columns={'date': '日期', 'close': '收盘'})
        response = requests.get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
                                params={'param': f'{code},day,{start},{end},640,{adjust}'}, timeout=self.timeout)
        response.raise_for_status()
        data = response.json()
        if data.get('code') != 0:
            raise ValueError('腾讯日线接口返回错误')
        rows = data['data'][code]['qfqday' if adjust == 'qfq' else 'day']
        return pd.DataFrame([(row[0], row[2]) for row in rows], columns=['日期', '收盘'])

    def get_daily_candles(self, symbol, start, end):
        """获取腾讯前复权日线，返回日期、开高低收。"""
        code = self.code(symbol)
        response = requests.get('https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
                                params={'param': f'{code},day,{start},{end},640,qfq'}, timeout=self.timeout)
        response.raise_for_status()
        data = response.json()
        if data.get('code') != 0:
            raise ValueError('腾讯日线接口返回错误')
        rows = data['data'][code]['qfqday']
        return [{'date': row[0], 'open': float(row[1]), 'close': float(row[2]),
                 'high': float(row[3]), 'low': float(row[4])} for row in rows]

    def get_a_share_turnover_rates(self, symbols, day):
        """批量读取指定交易日 A 股换手率(%)与流通市值(亿元)，仅保留日期匹配的报价。"""
        mapping = {}
        for symbol in symbols:
            match = re.fullmatch(r'(\d{6})\.(SH|SZ|BJ)', symbol)
            if match:
                mapping[match.group(2).lower() + match.group(1)] = symbol
        if not mapping:
            return {}
        result = {}
        keys = list(mapping)
        for offset in range(0, len(keys), 60):
            batch = keys[offset:offset + 60]
            response = requests.get('https://qt.gtimg.cn/q=' + ','.join(batch), timeout=self.timeout)
            response.raise_for_status()
            response.encoding = 'gbk'
            for line in response.text.splitlines():
                match = re.fullmatch(r'\s*v_((?:sh|sz|bj)\d{6})="([^"]*)";\s*', line)
                if not match:
                    continue
                code, payload = match.groups()
                if code not in mapping:
                    continue
                fields = payload.split('~')
                if len(fields) <= 44 or not fields[30] or not fields[38]:
                    continue
                try:
                    quoted_at = datetime.strptime(fields[30], '%Y%m%d%H%M%S').replace(tzinfo=SHANGHAI)
                    if quoted_at.date() != day:
                        continue
                    turnover_rate = float(fields[38])
                    float_cap = float(fields[44]) if fields[44] else None
                except ValueError:
                    continue
                if turnover_rate >= 0:
                    result[mapping[code]] = {
                        'turnover_rate_pct': round(turnover_rate, 2),
                        'float_market_cap_yi': round(float_cap, 2) if float_cap is not None and float_cap > 0 else None,
                    }
        return result
