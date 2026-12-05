"""通过已登录的本机 Codex CLI 解释已落盘的事实摘要。"""
import hashlib
import json
import logging
import os
import requests
import signal
import subprocess
import tempfile
from pathlib import Path

LOGGER = logging.getLogger(__name__)


class EveningReport:
    class Error(RuntimeError):
        """仅包含程序定义的可安全展示错误，不包含第三方诊断正文。"""

    version = 'codex-evening-v2'

    def __init__(self, config=None):
        self.config = config or {}

    def generate(self, raw_markdown, day):
        """只接收摘要文本；在临时目录运行，输出由 Python 校验和落盘。"""
        if not raw_markdown.strip() or len(raw_markdown.encode('utf-8')) > 300_000:
            raise ValueError('摘要为空或超过报告输入上限')
        if os.environ.get('CODEX_REPORT_URL'):
            return self._generate_remote(raw_markdown, day)
        prompt = ((Path(__file__).with_name('prompt') / 'evening-summary-prompt.md').read_text(encoding='utf-8')
                  + f'\n数据日期：{day}\n<market_facts>\n{raw_markdown}\n</market_facts>')
        schema = {'type': 'object', 'additionalProperties': False, 'required': ['sections'], 'properties': {
            'sections': {'type': 'array', 'minItems': 6, 'maxItems': 6, 'items': {
                'type': 'object', 'additionalProperties': False, 'required': ['title', 'text'],
                'properties': {'title': {'type': 'string'}, 'text': {'type': 'string'}}}}}}
        timeout = int(self.config.get('timeout_seconds', 300))
        with tempfile.TemporaryDirectory(prefix='evening-report-') as directory:
            schema_path = Path(directory) / 'schema.json'
            schema_path.write_text(json.dumps(schema), encoding='utf-8')
            output_path = Path(directory) / 'result.json'
            command = ['codex', 'exec', '--sandbox', 'read-only',
                       '--ephemeral', '--skip-git-repo-check', '--ignore-user-config',
                       '--output-schema', str(schema_path), '--output-last-message', str(output_path)]
            model = self.config.get('model')
            if model:
                command.extend(['--model', model])
            command.append('-')
            # 无 shell 插值；诊断不写入数据库，以免第三方输出包含凭据。
            with tempfile.TemporaryFile() as diagnostics:
                process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=diagnostics, stderr=diagnostics,
                                           text=True, encoding='utf-8', cwd=directory, start_new_session=True)
                try:
                    process.communicate(prompt, timeout=timeout)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    process.communicate()
                    LOGGER.warning('Codex 晚间报告生成超时: day=%s timeout_seconds=%s', day, timeout)
                    raise self.Error('Codex 报告生成超时') from None
                if process.returncode != 0 or not output_path.exists():
                    LOGGER.warning('Codex 晚间报告执行失败: day=%s returncode=%s output_exists=%s',
                                   day, process.returncode, output_path.exists())
                    raise self.Error('Codex 报告生成失败，请检查运行用户的 CLI 登录和额度')
            if output_path.stat().st_size > 100_000:
                LOGGER.warning('Codex 晚间报告输出超限: day=%s size=%s', day, output_path.stat().st_size)
                raise ValueError('Codex 报告超过输出上限')
            result = json.loads(output_path.read_text(encoding='utf-8'))
        return self._format_result(result, raw_markdown, model)

    def _generate_remote(self, raw_markdown, day):
        token = os.environ.get('CODEX_REPORT_TOKEN', '').strip()
        if not token:
            raise self.Error('宿主机报告服务未配置鉴权令牌')
        try:
            response = requests.post(os.environ['CODEX_REPORT_URL'],
                headers={'Authorization': f'Bearer {token}'},
                json={'day': day, 'raw_markdown': raw_markdown},
                timeout=(5, int(self.config.get('timeout_seconds', 300)) + 15))
        except requests.Timeout:
            raise self.Error('宿主机报告服务请求超时') from None
        except requests.RequestException:
            raise self.Error('宿主机报告服务无法连接') from None
        if response.status_code != 200:
            message = {401: '宿主机报告服务鉴权失败，请核对两端令牌',
                       422: '宿主机报告输入或输出格式错误',
                       502: '宿主机 Codex 执行失败，请检查服务日志、登录和额度',
                       503: '宿主机报告服务繁忙或缺少 Codex CLI',
                       504: '宿主机 Codex 生成超时'}.get(response.status_code, '宿主机报告服务请求失败')
            raise self.Error(f'{message}（HTTP {response.status_code}）')
        if len(response.content) > 500_000:
            raise ValueError('宿主机报告服务输出超过上限')
        try:
            result = response.json()
        except ValueError:
            raise ValueError('宿主机报告服务返回格式错误') from None
        return self._format_result(result, raw_markdown, '宿主机 CLI 配置模型')

    def _format_result(self, result, raw_markdown, model):
        if not isinstance(result, dict):
            raise ValueError('Codex 报告结构不合格')
        expected = ['大盘概览', '市场情绪', '题材与梯队', '明日跟踪观察池', '风险与缺失数据', '次日待验证假设']
        sections = result.get('sections')
        if (not isinstance(sections, list) or len(sections) != len(expected) or
                [section.get('title') for section in sections if isinstance(section, dict)] != expected or
                any(not isinstance(section.get('text'), str) or not section['text'].strip() for section in sections)):
            LOGGER.warning('Codex 晚间报告输出结构不合格')
            raise ValueError('Codex 报告结构不合格')
        return {'summary': '\n\n'.join(f'## {section["title"]}\n\n{section["text"].strip()}' for section in sections),
                'sections': sections, 'watch_symbols': [], 'report_only': True,
                'generator': {'provider': 'codex-cli', 'model': model or 'CLI 默认模型', 'prompt_version': self.version,
                              'input_sha256': hashlib.sha256(raw_markdown.encode('utf-8')).hexdigest()}}
