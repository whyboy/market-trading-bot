"""只读同花顺 MCP 数据适配器，凭据仅来自环境变量。"""
import asyncio
import copy
import json
import logging
import os
from collections import Counter
from datetime import datetime, time, timedelta
from market_trading_bot.market.MarketProvider import SHANGHAI
from market_trading_bot.market.source.HttpMarket import HttpMarket

LOGGER = logging.getLogger(__name__)


class FuyaoMcpClient:
    endpoint = 'https://fuyao.aicubes.cn/mcp/a-share'
    index_endpoint = 'https://fuyao.aicubes.cn/mcp/a-share-index'
    index_symbols = ('000001.SH', '399001.SZ', '399006.SZ')

    @staticmethod
    def is_configured():
        """检查环境变量中是否已配置同花顺 API Key。"""
        return bool(os.environ.get('HITHINK_FINANCE_API_KEY', '').strip())

    def collect_evening_summary(self, day):
        """采集指定交易日的涨跌停/炸板池、全市场快照、指数日线及量化评分扩展数据。"""
        limit_up_rows = []

        async def collect_a_share(call):
            date_ms = int(datetime.combine(day, time(), SHANGHAI).timestamp() * 1000)
            result = {'trade_date': day.isoformat(), 'sources': {}, 'scope': '同花顺原始股票池口径', 'collection_warnings': []}
            for pool in ('limit_up_pool', 'limit_down_pool', 'limit_break_pool'):
                try:
                    name = 'get_a_share_special_data_' + pool
                    first = await call(name, {'date_ms': date_ms, 'page': 1, 'size': 200})
                    pages = [first]
                    result['sources'][pool] = {'pages': pages}
                    count = first['data']['pagination']['pages']
                    if not isinstance(count, int) or count < 0 or count > 50:
                        raise RuntimeError('股票池页数超出预期')
                    for page in range(2, count + 1):
                        pages.append(await call(name, {'date_ms': date_ms, 'page': page, 'size': 200}))
                    rows = self._validate_pool(pages)
                    result['sources'][pool] = {'pages': pages, 'count': len(rows)}
                    if pool == 'limit_up_pool':
                        limit_up_rows.extend(rows)
                except Exception as exc:
                    LOGGER.warning('晚间股票池采集失败: day=%s pool=%s error_type=%s', day.isoformat(), pool, type(exc).__name__)
                    result['collection_warnings'].append(f'{pool} 采集失败或分页不完整')
            try:
                result['sources']['market_snapshot'] = await self._collect_market_snapshot(call)
            except Exception as exc:
                LOGGER.warning('晚间全市场快照采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                result['collection_warnings'].append('全市场快照采集失败')
            for key, label, tool_name, arguments in (
                ('limit_up_statistics', '涨停市场统计', 'get_a_share_special_data_limit_up_statistics', {'date': day.isoformat()}),
                ('hot_stocks', '同花顺热股榜', 'get_a_share_special_data_hot_stock_list', {'period': 'day', 'limit': 100}),
                ('dragon_tiger', '龙虎榜榜单', 'get_a_share_special_data_dragon_tiger_list', {'board_type': 'all', 'date': day.isoformat()}),
            ):
                try:
                    result['sources'][key] = await call(tool_name, arguments)
                except Exception as exc:
                    LOGGER.warning('晚间%s采集失败: day=%s error_type=%s', label, day.isoformat(), type(exc).__name__)
                    result['collection_warnings'].append(f'{label}采集失败')
            try:
                pages = []
                for page in range(1, 21):
                    response = await call('get_a_share_special_data_abnormal_monitor_list', {
                        'state': 'current', 'page': page, 'size': 30})
                    pages.append(response)
                    if not response['data'].get('pagination', {}).get('has_next'):
                        break
                result['sources']['abnormal_monitors'] = {'pages': pages}
            except Exception as exc:
                LOGGER.warning('晚间重点异动监控采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                result['collection_warnings'].append('重点异动监控采集失败')

            codes = list(dict.fromkeys(row['thscode'] for row in limit_up_rows if row.get('thscode')))[:100]
            if codes:
                try:
                    batches = []
                    for offset in range(0, len(codes), 50):
                        batches.append(await call('get_a_share_special_data_anomaly_analysis_stock', {
                            'thscodes': ','.join(codes[offset:offset + 50])}))
                    result['sources']['stock_anomalies'] = {'batches': batches}
                except Exception as exc:
                    LOGGER.warning('晚间个股异动原因采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                    result['collection_warnings'].append('个股异动原因采集失败')
                ranked = sorted(
                    [row for row in limit_up_rows if row.get('thscode') and not row.get('is_st')],
                    key=lambda row: (-(row.get('continue_day_cnt') or 0), -(row.get('seal_money') or 0), row['thscode']),
                )
                history_codes = list(dict.fromkeys(row['thscode'] for row in ranked))[:50]
                if history_codes:
                    try:
                        start, end = self._day_range_ms(day - timedelta(days=120), day)
                        batches = []
                        for offset in range(0, len(history_codes), 10):
                            batches.append(await call('get_a_share_prices_historical_batch', {
                                'thscodes': ','.join(history_codes[offset:offset + 10]), 'interval': '1d',
                                'start': start, 'end': end, 'adjust': 'forward'}))
                        result['sources']['stock_history'] = {'batches': batches}
                    except Exception as exc:
                        LOGGER.warning('晚间候选股历史日线采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                        result['collection_warnings'].append('候选股历史日线采集失败')
            return result

        limit_up_codes = []

        async def collect_indices(call):
            indices = {}
            warnings = []
            extra = {}
            for symbol in self.index_symbols:
                try:
                    indices[symbol] = await self._collect_index_history(call, symbol, day)
                except Exception as exc:
                    LOGGER.warning('晚间指数日线采集失败: day=%s symbol=%s error_type=%s', day.isoformat(), symbol, type(exc).__name__)
                    warnings.append(f'{symbol} 指数日线采集失败')
            if limit_up_codes:
                try:
                    batches = []
                    for offset in range(0, len(limit_up_codes), 100):
                        batches.append(await call('get_a_share_index_constituents_ths_index_list_by_stock', {
                            'thscode': ','.join(limit_up_codes[offset:offset + 100]), 'type': 'cn_concept'}))
                    extra['stock_sectors'] = {'batches': batches}
                    sector_counts = Counter()
                    for batch in batches:
                        for item in (batch.get('data') or {}).get('item', []):
                            for sector in item.get('index_list', []):
                                if sector.get('thscode'):
                                    sector_counts[sector['thscode']] += 1
                    top_sectors = [code for code, count in sector_counts.most_common(8) if count >= 2]
                    if top_sectors:
                        constituents = {}
                        for sector_code in top_sectors:
                            try:
                                constituents[sector_code] = await call(
                                    'get_a_share_index_constituents_ths_stock_list', {'thscode': sector_code})
                            except Exception as exc:
                                LOGGER.warning('晚间板块成分股采集失败: day=%s sector=%s error_type=%s',
                                               day.isoformat(), sector_code, type(exc).__name__)
                        extra['sector_constituents'] = constituents
                        try:
                            start, end = self._day_range_ms(day - timedelta(days=40), day)
                            extra['sector_history'] = {'batches': [await call('get_a_share_index_prices_historical_batch', {
                                'thscodes': ','.join(top_sectors), 'interval': '1d', 'start': start, 'end': end})]}
                        except Exception as exc:
                            LOGGER.warning('晚间板块历史日线采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                            warnings.append('板块历史日线采集失败')
                except Exception as exc:
                    LOGGER.warning('晚间个股所属板块采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                    warnings.append('个股所属概念板块采集失败')
            return indices, extra, warnings

        result = asyncio.run(self._with_session(collect_a_share, timeout_seconds=360))
        limit_up_codes = list(dict.fromkeys(row['thscode'] for row in limit_up_rows if row.get('thscode')))[:100]
        # 指数端点独立建立单次会话；权限或网络失败不丢弃已取得的 A 股资料。
        try:
            indices, extra, index_warnings = asyncio.run(
                self._with_session(collect_indices, endpoint=self.index_endpoint, timeout_seconds=180))
            result['sources']['indices'] = indices
            result['sources'].update(extra)
            result['collection_warnings'].extend(index_warnings)
        except Exception as exc:
            LOGGER.warning('晚间指数会话采集失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
            result['sources']['indices'] = {}
            for symbol in self.index_symbols:
                result['collection_warnings'].append(f'{symbol} 指数日线采集失败')
        if limit_up_codes:
            try:
                result['sources']['turnover_rates'] = HttpMarket(timeout=10).get_a_share_turnover_rates(limit_up_codes, day)
            except Exception as exc:
                LOGGER.warning('晚间候选股换手率补充失败: day=%s error_type=%s', day.isoformat(), type(exc).__name__)
                result['collection_warnings'].append('候选股换手率补充失败')
        return result

    snapshot_concurrency = 5

    async def _collect_market_snapshot(self, call):
        first = await call('get_a_share_prices_snapshot', {'limit': 100, 'offset': 0})
        total = first['data'].get('total')
        if not isinstance(total, int) or not 0 <= total <= 20000:
            raise RuntimeError('全市场快照总数无效')
        offsets = list(range(100, total, 100))
        if not offsets:
            return {'pages': [first]}
        semaphore = asyncio.Semaphore(self.snapshot_concurrency)

        async def fetch_page(offset):
            async with semaphore:
                return await call('get_a_share_prices_snapshot', {'limit': 100, 'offset': offset})

        rest = await asyncio.gather(*(fetch_page(offset) for offset in offsets))
        return {'pages': [first, *rest]}

    async def _collect_index_history(self, call, symbol, day):
        return await call('get_a_share_index_prices_historical', {
            'thscode': symbol, 'interval': '1d',
            'start': int(datetime.combine(day - timedelta(days=40), time(), SHANGHAI).timestamp() * 1000),
            'end': int(datetime.combine(day + timedelta(days=1), time(), SHANGHAI).timestamp() * 1000) - 1})

    def collect_market_snapshot(self):
        """完整分页采集 A 股快照；日期有效性由摘要层检查。"""
        return asyncio.run(self._with_session(self._collect_market_snapshot, timeout_seconds=300))

    def collect_index_history(self, symbol, day):
        """按日期读取指数日线，包含前收盘用于计算涨跌幅。"""
        return asyncio.run(self._with_session(
            lambda call: self._collect_index_history(call, symbol, day), endpoint=self.index_endpoint))

    def collect_opening_auction(self, day, symbols):
        """按百只分批采集竞价终态，仅在全部标的齐全时返回就绪。"""
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 100):
                requested = symbols[offset:offset + 100]
                response = await call('get_a_share_auction_snapshot', {'thscodes': ','.join(requested), 'stage': 'final'})
                data = response['data']
                # timestamp 是响应组装时间，不作为竞价最终数据日期的充分证明。
                ready = data.get('data_status') == 'ready' and data.get('auction_phase') == 'final'
                rows = data.get('item', [])
                if not ready or len(rows) != len(requested) or {row.get('thscode') for row in rows} != set(requested):
                    return {'trade_date': day.isoformat(), 'ready': False, 'batches': batches + [response]}
                batches.append(response)
            return {'trade_date': day.isoformat(), 'ready': True, 'batches': batches}
        return asyncio.run(self._with_session(collect))

    def collect_daily_prices(self, symbol, start_day, end_day):
        """采集入选标的不复权日线，用于 T 至 T+3 开收盘价格跟踪。"""
        async def collect(call):
            start, end = self._day_range_ms(start_day, end_day)
            response = await call('get_a_share_prices_historical', {
                'thscode': symbol, 'interval': '1d', 'start': start, 'end': end, 'adjust': 'none'})
            return response['data']['item']
        return asyncio.run(self._with_session(collect))

    def collect_limit_up_statistics(self, day=None):
        """采集涨停市场统计（封板率、打开家数、连板晋级率）。"""
        arguments = {'date': day.isoformat()} if day else {}
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_special_data_limit_up_statistics', arguments)))

    def collect_stock_sectors(self, symbols, sector_type=None):
        """按百只分批查询个股所属同花顺概念/行业板块。"""
        if not symbols:
            return {'batches': []}
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 100):
                arguments = {'thscode': ','.join(symbols[offset:offset + 100])}
                if sector_type:
                    arguments['type'] = sector_type
                batches.append(await call('get_a_share_index_constituents_ths_index_list_by_stock', arguments))
            return {'batches': batches}
        return asyncio.run(self._with_session(collect, endpoint=self.index_endpoint))

    def collect_index_constituents(self, symbol):
        """查询单个同花顺板块或标准指数的全部成分股清单。"""
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_index_constituents_ths_stock_list', {'thscode': symbol}),
            endpoint=self.index_endpoint))

    def collect_index_snapshots(self, symbols):
        """按百只分批查询指数或概念板块最新快照。"""
        if not symbols:
            return {'batches': []}
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 100):
                batches.append(await call('get_a_share_index_prices_snapshot', {
                    'thscodes': ','.join(symbols[offset:offset + 100])}))
            return {'batches': batches}
        return asyncio.run(self._with_session(collect, endpoint=self.index_endpoint))

    def collect_index_history_batch(self, symbols, start_day, end_day):
        """按十只分批查询指数或概念板块历史日线。"""
        if not symbols:
            return {'batches': []}
        start, end = self._day_range_ms(start_day, end_day)
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 10):
                batches.append(await call('get_a_share_index_prices_historical_batch', {
                    'thscodes': ','.join(symbols[offset:offset + 10]), 'interval': '1d',
                    'start': start, 'end': end}))
            return {'batches': batches}
        return asyncio.run(self._with_session(collect, endpoint=self.index_endpoint))

    def collect_daily_prices_batch(self, symbols, start_day, end_day, adjust='forward'):
        """按十只分批查询 A 股历史日线。"""
        if not symbols:
            return {'batches': []}
        start, end = self._day_range_ms(start_day, end_day)
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 10):
                batches.append(await call('get_a_share_prices_historical_batch', {
                    'thscodes': ','.join(symbols[offset:offset + 10]), 'interval': '1d',
                    'start': start, 'end': end, 'adjust': adjust}))
            return {'batches': batches}
        return asyncio.run(self._with_session(collect))

    def collect_hot_stocks(self, period='day', limit=30):
        """查询同花顺 A 股热股榜。"""
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_special_data_hot_stock_list', {'period': period, 'limit': limit})))

    def collect_hot_stock_rank_trend(self, symbol, start_day, end_day):
        """查询单只 A 股在指定日期区间的热股榜排名走势。"""
        return asyncio.run(self._with_session(lambda call: call('get_a_share_special_data_hot_stock_rank_trend', {
            'thscode': symbol, 'start_date': start_day.isoformat(), 'end_date': end_day.isoformat()})))

    def collect_dragon_tiger_list(self, day=None, board_type='all'):
        """查询龙虎榜榜单（全部、机构榜或游资榜）。"""
        arguments = {'board_type': board_type}
        if day:
            arguments['date'] = day.isoformat()
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_special_data_dragon_tiger_list', arguments)))

    def collect_dragon_tiger_institution(self, symbol, day=None, range_days=None):
        """查询个股龙虎榜机构交易详情。"""
        arguments = {'thscode': symbol}
        if day:
            arguments['date'] = day.isoformat()
        if range_days is not None:
            arguments['range_days'] = range_days
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_special_data_dragon_tiger_stock_institution', arguments)))

    def collect_abnormal_monitors(self, state='current', size=30, max_pages=20):
        """分页查询当前或历史重点异动监控名单。"""
        async def collect(call):
            pages = []
            for page in range(1, max_pages + 1):
                response = await call('get_a_share_special_data_abnormal_monitor_list', {
                    'state': state, 'page': page, 'size': size})
                pages.append(response)
                if not response['data'].get('pagination', {}).get('has_next'):
                    break
            return {'pages': pages}
        return asyncio.run(self._with_session(collect))

    def collect_stock_anomalies(self, symbols):
        """按五十只分批查询当日个股异动原因。"""
        if not symbols:
            return {'batches': []}
        async def collect(call):
            batches = []
            for offset in range(0, len(symbols), 50):
                batches.append(await call('get_a_share_special_data_anomaly_analysis_stock', {
                    'thscodes': ','.join(symbols[offset:offset + 50])}))
            return {'batches': batches}
        return asyncio.run(self._with_session(collect))

    def collect_auction_benchmark(self, day=None):
        """查询短线风向标集合竞价基准数据。"""
        arguments = {'date': day.isoformat()} if day else {}
        return asyncio.run(self._with_session(
            lambda call: call('get_a_share_auction_short_term_benchmark', arguments)))

    @staticmethod
    def _day_range_ms(start_day, end_day):
        start = int(datetime.combine(start_day, time(), SHANGHAI).timestamp() * 1000)
        end = int(datetime.combine(end_day + timedelta(days=1), time(), SHANGHAI).timestamp() * 1000) - 1
        return start, end

    async def _with_session(self, operation, endpoint=None, timeout_seconds=120):
        """建立限时 MCP 会话，校验工具响应后执行采集操作。"""
        # 延迟导入：未启用复盘时不要求加载 MCP 依赖。
        import httpx

        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        key = os.environ.get('HITHINK_FINANCE_API_KEY', '').strip()
        if not key:
            raise RuntimeError('同花顺 API Key 未配置')
        async with asyncio.timeout(timeout_seconds):
            async with httpx.AsyncClient(headers={'X-api-key': key}, timeout=20) as http:
                async with streamable_http_client(endpoint or self.endpoint, http_client=http) as (read, write, _):
                    async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=20)) as session:
                        await session.initialize()
                        tools = {tool.name: tool for tool in (await session.list_tools()).tools}

                        async def call(name, arguments):
                            if name not in tools:
                                raise RuntimeError('所需 MCP 工具尚未上线')
                            if name == 'get_a_share_index_prices_historical':
                                response = await self._call_index_history(session, name, arguments, tools[name].outputSchema)
                            else:
                                response = await session.call_tool(name, arguments)
                            envelope = response.structuredContent
                            if envelope is None:
                                for part in response.content:
                                    if part.type == 'text':
                                        envelope = json.loads(part.text)
                                        break
                            if not isinstance(envelope, dict) or envelope.get('code') != 0 or response.isError:
                                raise RuntimeError('MCP 业务调用失败')
                            data = envelope.get('data')
                            if not isinstance(data, dict):
                                raise RuntimeError('MCP 未返回有效数据')
                            await asyncio.sleep(0.3)
                            return {'tool': name, 'arguments': arguments, 'request_id': envelope.get('request_id'), 'data': data}

                        return await operation(call)

    @staticmethod
    async def _call_index_history(session, name, arguments, output_schema):
        """兼容指数接口 adjust=null；其余输出字段仍按服务端契约校验。"""
        import jsonschema
        from mcp import types
        from referencing import Registry

        response = await session.send_request(types.ClientRequest(types.CallToolRequest(
            params=types.CallToolRequestParams(name=name, arguments=arguments))), types.CallToolResult)
        if response.isError:
            return response
        if not isinstance(response.structuredContent, dict) or not isinstance(output_schema, dict):
            raise RuntimeError('指数日线缺少结构化响应或输出契约')
        schema = copy.deepcopy(output_schema)
        adjust = schema.get('properties', {}).get('data', {}).get('properties', {}).get('adjust')
        if isinstance(adjust, dict) and adjust.get('type') == 'string':
            adjust['type'] = ['string', 'null']
        try:
            jsonschema.Draft202012Validator(schema, registry=Registry()).validate(
                response.structuredContent)
        except jsonschema.ValidationError as exc:
            LOGGER.warning('指数日线响应契约校验失败: field=%s', '.'.join(map(str, exc.absolute_path)))
            raise RuntimeError('指数日线响应字段格式错误') from None
        return response

    @staticmethod
    def _validate_pool(pages):
        """校验股票池分页数量和代码唯一性，返回合并后的记录。"""
        first = pages[0]['data']
        total = first['pagination']['total']
        rows = [row for page in pages for row in page['data']['item']]
        codes = [row['thscode'] for row in rows]
        if len(rows) != total or len(set(codes)) != total:
            raise RuntimeError('股票池分页不完整或代码重复')
        return rows
