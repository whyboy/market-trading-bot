"""宿主机桥接鉴权、输入限制、并发与客户端输出校验。"""
import os
import unittest
from fastapi.testclient import TestClient
from market_trading_bot.notification.CodexReportServer import CodexReportServer
from market_trading_bot.strategy.opening_auction.EveningReport import EveningReport
from unittest.mock import Mock, patch


class CodexReportServerTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {'CODEX_REPORT_TOKEN': 'test-token', 'CODEX_REPORT_URL': ''})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.reporter = Mock()
        self.reporter.generate.return_value = {'sections': [
            {'title': title, 'text': '测试正文'} for title in
            ['大盘概览', '市场情绪', '题材与梯队', '明日跟踪观察池', '风险与缺失数据', '次日待验证假设']]}
        self.server = CodexReportServer(self.reporter)
        self.client = TestClient(self.server.app)
        self.addCleanup(self.client.close)
        self.headers = {'Authorization': 'Bearer test-token'}
        self.payload = {'day': '2026-12-04', 'raw_markdown': '已保存的行情事实'}

    def test_authentication_and_fixed_input(self):
        self.assertEqual(self.client.post('/report', json=self.payload).status_code, 401)
        for payload in ({**self.payload, 'command': 'whoami'}, {**self.payload, 'day': 'bad'},
                        {**self.payload, 'raw_markdown': ' '}, {**self.payload, 'raw_markdown': '中' * 100001}):
            self.assertEqual(self.client.post('/report', json=payload, headers=self.headers).status_code, 422)
        self.reporter.generate.assert_not_called()

    def test_authenticated_generation_and_busy_rejection(self):
        response = self.client.post('/report', json=self.payload, headers=self.headers)
        self.assertEqual(response.status_code, 200)
        self.reporter.generate.assert_called_once_with(self.payload['raw_markdown'], self.payload['day'])
        self.server.lock.acquire()
        try:
            self.assertEqual(self.client.post('/report', json=self.payload, headers=self.headers).status_code, 503)
        finally:
            self.server.lock.release()

    def test_errors_are_sanitized_and_lock_is_released(self):
        for error, status in ((FileNotFoundError('secret'), 503), (ValueError('secret'), 422),
                              (RuntimeError('secret'), 502)):
            self.reporter.generate.side_effect = error
            response = self.client.post('/report', json=self.payload, headers=self.headers)
            self.assertEqual(response.status_code, status)
            self.assertNotIn('secret', response.text)
            self.assertFalse(self.server.lock.locked())

    def test_remote_client_validates_and_rebuilds_result(self):
        def post(url, **kwargs):
            return self.client.post('/report', json=kwargs['json'], headers=kwargs['headers'])
        with patch.dict(os.environ, {'CODEX_REPORT_URL': 'http://host.docker.internal:8093/report'}), \
                patch('market_trading_bot.strategy.opening_auction.EveningReport.requests.post', side_effect=post):
            result = EveningReport().generate(self.payload['raw_markdown'], self.payload['day'])
            self.assertEqual(len(result['sections']), 6)
            self.assertEqual(result['watch_symbols'], [])
            self.reporter.generate.return_value = {'sections': []}
            with self.assertRaises(ValueError):
                EveningReport().generate(self.payload['raw_markdown'], self.payload['day'])
