"""只读同花顺 MCP 数据适配器，凭据仅来自环境变量。"""
import asyncio
import json
import os
from datetime import datetime, time, timedelta
from market_trading_bot.market.MarketProvider import SHANGHAI


class FuyaoMcpClient:
    endpoint = 'https://fuyao.aicubes.cn/mcp/a-share'

    @staticmethod
    def is_configured():
        """检查环境变量中是否已配置同花顺 API Key。"""
        return bool(os.environ.get('HITHINK_FINANCE_API_KEY', '').strip())

    def collect_evening_summary(self, day):
        """采集指定交易日的涨停、跌停、炸板全量分页及连板天梯。"""
        async def collect(call):
            date_ms = int(datetime.combine(day, time(), SHANGHAI).timestamp() * 1000)
            result = {'trade_date': day.isoformat(), 'sources': {}, 'scope': '同花顺原始股票池口径'}
            for pool in ('limit_up_pool', 'limit_down_pool', 'limit_break_pool'):
                name = 'get_a_share_special_data_' + pool
                first = await call(name, {'date_ms': date_ms, 'page': 1, 'size': 200})
                pages = [first]
                count = first['data']['pagination']['pages']
                if not isinstance(count, int) or count < 0 or count > 50:
                    raise RuntimeError('股票池页数超出预期')
                for page in range(2, count + 1):
                    pages.append(await call(name, {'date_ms': date_ms, 'page': page, 'size': 200}))
                rows = self._validate_pool(pages)
                result['sources'][pool] = {'pages': pages, 'count': len(rows)}
            result['sources']['ladder'] = await call('get_a_share_special_data_limit_up_ladder', {})
            return result
        return asyncio.run(self._with_session(collect))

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
            start = int(datetime.combine(start_day, time(), SHANGHAI).timestamp() * 1000)
            end = int(datetime.combine(end_day + timedelta(days=1), time(), SHANGHAI).timestamp() * 1000) - 1
            response = await call('get_a_share_prices_historical', {
                'thscode': symbol, 'interval': '1d', 'start': start, 'end': end, 'adjust': 'none'})
            return response['data']['item']
        return asyncio.run(self._with_session(collect))

    async def _with_session(self, operation):
        """建立限时 MCP 会话，校验工具响应后执行采集操作。"""
        # 延迟导入：未启用复盘时不要求加载 MCP 依赖。
        import httpx

        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client

        key = os.environ.get('HITHINK_FINANCE_API_KEY', '').strip()
        if not key:
            raise RuntimeError('同花顺 API Key 未配置')
        async with asyncio.timeout(120):
            async with httpx.AsyncClient(headers={'X-api-key': key}, timeout=20) as http:
                async with streamable_http_client(self.endpoint, http_client=http) as (read, write, _):
                    async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=20)) as session:
                        await session.initialize()
                        tools = {tool.name for tool in (await session.list_tools()).tools}

                        async def call(name, arguments):
                            if name not in tools:
                                raise RuntimeError('所需 MCP 工具尚未上线')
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
    def _validate_pool(pages):
        """校验股票池分页数量和代码唯一性，返回合并后的记录。"""
        first = pages[0]['data']
        total = first['pagination']['total']
        rows = [row for page in pages for row in page['data']['item']]
        codes = [row['thscode'] for row in rows]
        if len(rows) != total or len(set(codes)) != total:
            raise RuntimeError('股票池分页不完整或代码重复')
        return rows
