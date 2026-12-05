"""宿主机报告服务：固定调用本机 Codex，不接收命令、路径或模型参数。"""
import hmac
import logging
import os
import threading
from datetime import date
from fastapi import FastAPI, HTTPException, Request
from market_trading_bot.strategy.opening_auction.EveningReport import EveningReport
from pydantic import BaseModel, ConfigDict, Field
from starlette.concurrency import run_in_threadpool


class CodexReportServer:
    class Input(BaseModel):
        model_config = ConfigDict(extra='forbid')
        day: date
        raw_markdown: str = Field(min_length=1, max_length=300_000)

    def __init__(self, reporter=None):
        self.token = os.environ.get('CODEX_REPORT_TOKEN', '').strip()
        if not self.token:
            raise RuntimeError('必须配置 CODEX_REPORT_TOKEN')
        if os.environ.get('CODEX_REPORT_URL'):
            raise RuntimeError('宿主机报告服务不能设置 CODEX_REPORT_URL，避免循环调用')
        self.reporter = reporter or EveningReport({
            'timeout_seconds': int(os.environ.get('CODEX_REPORT_TIMEOUT', '300')),
            'model': os.environ.get('CODEX_REPORT_MODEL')})
        self.lock = threading.Lock()
        self.app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
        self.app.add_api_route('/report', self.generate, methods=['POST'])

    async def generate(self, request: Request):
        authorization = request.headers.get('authorization', '')
        if not hmac.compare_digest(authorization.encode(), f'Bearer {self.token}'.encode()):
            raise HTTPException(401, '报告服务鉴权失败')
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > 2_000_000:
                raise HTTPException(413, '报告输入超过上限')
        try:
            data = self.Input.model_validate_json(body)
            if not data.raw_markdown.strip() or len(data.raw_markdown.encode('utf-8')) > 300_000:
                raise ValueError()
        except ValueError:
            raise HTTPException(422, '报告日期或摘要格式错误') from None
        if not self.lock.acquire(blocking=False):
            raise HTTPException(503, '报告服务忙，请稍后重试')
        try:
            return await run_in_threadpool(self.reporter.generate, data.raw_markdown, data.day.isoformat())
        except FileNotFoundError:
            raise HTTPException(503, '宿主机未安装 Codex 或报告模板缺失') from None
        except ValueError:
            raise HTTPException(422, 'Codex 报告格式不合格') from None
        except EveningReport.Error as exc:
            logging.getLogger(__name__).warning('宿主机报告执行失败: reason=%s', exc)
            status = 504 if '超时' in str(exc) else 502
            raise HTTPException(status, str(exc)) from None
        except Exception as exc:
            logging.getLogger(__name__).warning('宿主机报告执行失败: error_type=%s', type(exc).__name__)
            raise HTTPException(502, '宿主机 Codex 执行失败，请检查登录、额度或超时') from None
        finally:
            self.lock.release()


def create_app():
    return CodexReportServer().app
