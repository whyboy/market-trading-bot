"""集合竞价执行状态、结构化名单及 Markdown 资料的统一存储。"""
import json
import os
import re
import sqlite3
import tempfile
import threading
from contextlib import closing
from datetime import date


class OpeningAuctionRepository:
    _file_lock = threading.RLock()

    def __init__(self, directory):
        self.directory = directory / 'opening_auction'
        self.database = self.directory / 'opening_auction.sqlite3'

    def create_daily_record(self, kind, day, started_at, retry=False):
        """原子创建阶段记录；竞价仅重试 data_not_ready，晚间重启恢复可重试未落盘的失败记录。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise ValueError('未知的执行阶段')
        date.fromisoformat(day)
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            row = connection.execute('SELECT * FROM daily_records WHERE kind=? AND trade_date=?', (kind, day)).fetchone()
            if row:
                can_retry_auction = kind == 'opening_auction' and row['status'] == 'data_not_ready'
                can_retry_evening = (kind == 'evening_summary' and not row['raw_data_path']
                                     and row['status'] in ('failed', 'missing_configuration', 'interrupted'))
                if not retry or not (can_retry_auction or can_retry_evening):
                    return None
                connection.execute("UPDATE daily_records SET status='running', reason='', started_at=?, finished_at=NULL WHERE id=?", (started_at, row['id']))
                return row['id']
            return connection.execute("INSERT INTO daily_records(kind,trade_date,status,started_at) VALUES (?,?,'running',?)", (kind, day, started_at)).lastrowid

    def save_raw_data(self, record_id, payload, captured_at):
        """分析前先落盘原始数据，失败时仍保留已采集资料。"""
        with closing(self._connect()) as connection, connection:
            record = connection.execute("SELECT * FROM daily_records WHERE id=? AND status='running'", (record_id,)).fetchone()
            if record is not None:
                path = self._save_raw_data(record, payload, captured_at)
                connection.execute('UPDATE daily_records SET raw_data_path=? WHERE id=?', (path, record_id))

    def save_evening_data(self, record_id, payload, summary, captured_at, scoring=None):
        """保留完整响应 JSON，将确定性摘要与量化评分写入 evening_facts.md，并为 A/B 候选预建跟踪。"""
        with closing(self._connect()) as connection, connection:
            record = connection.execute("SELECT * FROM daily_records WHERE id=? AND status='running'", (record_id,)).fetchone()
            if record is None:
                return
            original_path = self._path(record['trade_date'], 'evening_raw.json')
            self._write(original_path, json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2))
            compact = {'trade_date': record['trade_date'], 'market_summary': summary,
                       'source_path': str(original_path.relative_to(self.directory)),
                       'provenance': self._provenance(payload)}
            if scoring is not None:
                compact['scoring'] = scoring
            path = self._save_raw_data(record, compact, captured_at)
            connection.execute('UPDATE daily_records SET raw_data_path=? WHERE id=?', (path, record_id))
            if scoring is not None:
                for candidate in scoring.get('candidates', []):
                    if candidate.get('tier') in ('A', 'B') and candidate.get('thscode'):
                        for offset in range(4):
                            connection.execute(
                                'INSERT OR IGNORE INTO stock_performance(selection_date,strategy_id,symbol,day_offset) VALUES (?,?,?,?)',
                                (record['trade_date'], 'evening_ab', candidate['thscode'], offset))

    def read_evening_source(self, day):
        """按校验过的交易日读取原始归档，不接收外部文件路径。"""
        date.fromisoformat(day)
        try:
            payload = json.loads(self._path(day, 'evening_raw.json').read_text(encoding='utf-8'))
        except FileNotFoundError:
            raise ValueError('原始行情归档缺失，无法重算摘要') from None
        if not isinstance(payload, dict) or payload.get('trade_date') != day:
            raise ValueError('原始归档日期不匹配')
        return payload

    def restart_evening_analysis(self, day, started_at):
        """仅认领失败、等待分析或中断且已有摘要的记录，避免重新采集。"""
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            row = connection.execute("SELECT * FROM daily_records WHERE kind='evening_summary' AND trade_date=?", (day,)).fetchone()
            if row is None or not row['raw_data_path'] or row['status'] not in ('analysis_failed', 'awaiting_analysis', 'interrupted'):
                return None
            connection.execute("UPDATE daily_records SET status='running',reason='',started_at=?,finished_at=NULL WHERE id=?", (started_at, row['id']))
            return row['id']

    def update_daily_record(self, record_id, status, reason, finished_at, payload=None, result=None, source_evening_summary_id=None):
        """将正文写入 Markdown，仅在数据库保存状态、路径和结构化名单。"""
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            record = connection.execute("SELECT * FROM daily_records WHERE id=? AND status='running'", (record_id,)).fetchone()
            if record is None:
                return
            raw_path = record['raw_data_path']
            if payload is not None and raw_path is None:
                raw_path = self._save_raw_data(record, payload, finished_at)
            analysis_path = None
            if result is not None:
                filename = 'evening_report.md' if record['kind'] == 'evening_summary' else 'auction_report.md'
                title = '晚间复盘报告' if record['kind'] == 'evening_summary' else '开盘集合竞价报告'
                path = self._path(record['trade_date'], filename)
                content = (f'# {record["trade_date"]} {title}\n\n数据日期：{record["trade_date"]}\n\n'
                           f'{result.get("summary", "")}\n\n<!-- structured-result -->\n## 结构化结果\n\n```json\n'
                           f'{json.dumps(result, ensure_ascii=False, allow_nan=False, indent=2)}\n```\n')
                self._write(path, content)
                analysis_path = str(path.relative_to(self.directory))
            watch = result.get('watch_symbols', []) if result else []
            selected = result.get('selected_stocks', []) if result else []
            connection.execute('''UPDATE daily_records SET status=?,reason=?,finished_at=?,raw_data_path=?,
                analysis_path=?,watch_symbols=?,selected_stocks=?,source_evening_summary_id=? WHERE id=?''',
                (status, reason, finished_at, raw_path, analysis_path, json.dumps(watch), json.dumps(selected), source_evening_summary_id, record_id))
            if status == 'success' and record['kind'] == 'opening_auction':
                for stock in selected:
                    symbol = stock if isinstance(stock, str) else stock['symbol']
                    strategy_id = 'v1' if isinstance(stock, str) else (stock.get('strategy_id') or 'v1')
                    for offset in range(4):
                        connection.execute(
                            'INSERT OR IGNORE INTO stock_performance(selection_date,strategy_id,symbol,day_offset) VALUES (?,?,?,?)',
                            (record['trade_date'], strategy_id, symbol, offset))

    def interrupt_running(self, finished_at):
        """标记进程退出前未完成的阶段。"""
        if not self.database.exists():
            return
        with closing(self._connect()) as connection, connection:
            connection.execute("UPDATE daily_records SET status='interrupted',reason='进程退出前任务未完成，未自动重跑',finished_at=? WHERE status='running'", (finished_at,))

    def get_daily_record(self, kind, day):
        """只读查询指定阶段和数据日期的记录及文件内容。"""
        if not self.database.exists():
            return None
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            return self._decode(connection.execute('SELECT * FROM daily_records WHERE kind=? AND trade_date=?', (kind, day)).fetchone())

    def list_daily_records(self, day=None, limit=30):
        """只读查询执行记录摘要，不加载 Markdown 正文。"""
        if not self.database.exists():
            return []
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            if day:
                rows = connection.execute('SELECT * FROM daily_records WHERE trade_date=? ORDER BY id DESC LIMIT ?', (day, limit))
            else:
                rows = connection.execute('SELECT * FROM daily_records ORDER BY trade_date DESC,id DESC LIMIT ?', (limit,))
            result = [dict(row) for row in rows]
            for item in result:
                for field in ('watch_symbols', 'selected_stocks'):
                    item[field] = json.loads(item[field]) if item[field] else []
            return result

    def list_sentiment_history(self, limit=60):
        """只读提取最近已保存晚间复盘的市场情绪分数序列，按交易日升序返回。"""
        if not self.database.exists():
            return []
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            rows = connection.execute(
                "SELECT trade_date, raw_data_path FROM daily_records WHERE kind='evening_summary' "
                "AND raw_data_path IS NOT NULL ORDER BY trade_date DESC LIMIT ?",
                (limit,),
            ).fetchall()
        points = []
        for row in rows:
            path = self.directory / row['raw_data_path']
            if not path.exists():
                continue
            try:
                content = path.read_text(encoding='utf-8').strip()
                payload = json.loads(content) if path.suffix == '.json' else self._read_json(content)
            except (OSError, ValueError):
                continue
            sentiment = ((payload or {}).get('scoring') or {}).get('market_sentiment') or {}
            score = sentiment.get('score')
            if not isinstance(score, (int, float)) or isinstance(score, bool):
                continue
            multiplier = sentiment.get('position_multiplier')
            points.append({
                'trade_date': row['trade_date'],
                'score': round(float(score), 1),
                'tier': sentiment.get('tier'),
                'tier_key': sentiment.get('tier_key'),
                'position_multiplier': multiplier,
                'position_pct': int(round(float(multiplier) * 100)) if isinstance(multiplier, (int, float)) else None,
            })
        points.reverse()
        return points

    def list_performance(self, selection_date=None):
        """读取待补齐和已保存的 T 至 T+3 开收盘价格。"""
        if not self.database.exists():
            return []
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            if selection_date:
                rows = connection.execute('SELECT * FROM stock_performance WHERE selection_date=? ORDER BY strategy_id,symbol,day_offset', (selection_date,))
            else:
                rows = connection.execute('SELECT * FROM stock_performance ORDER BY selection_date,strategy_id,symbol,day_offset')
            return [dict(row) for row in rows]

    def save_prices(self, selection_date, symbol, day_offset, trade_date, open_price=None, close_price=None):
        """保存已确认交易日的价格，缺失字段保持为空或保留原值。"""
        with closing(self._connect()) as connection, connection:
            connection.execute('''UPDATE stock_performance SET trade_date=?,open_price=COALESCE(?,open_price),
                close_price=COALESCE(?,close_price) WHERE selection_date=? AND symbol=? AND day_offset=?''',
                (trade_date, open_price, close_price, selection_date, symbol, day_offset))

    @staticmethod
    def _provenance(payload):
        """摘要保留工具、参数及请求标识，不重复保存完整响应。"""
        result = []
        def visit(value):
            if isinstance(value, dict):
                if 'tool' in value:
                    result.append({key: value.get(key) for key in ('tool', 'arguments', 'request_id')})
                else:
                    for child in value.values():
                        visit(child)
            elif isinstance(value, list):
                for child in value:
                    visit(child)
        visit(payload.get('sources', {}))
        return result

    def _connect(self):
        """创建执行记录及 T 至 T+3 价格跟踪表，并兼容旧库迁移 strategy_id 列。"""
        self.directory.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database, timeout=15)
        connection.row_factory = sqlite3.Row
        connection.executescript('''CREATE TABLE IF NOT EXISTS daily_records (
            id INTEGER PRIMARY KEY, kind TEXT NOT NULL, trade_date TEXT NOT NULL,
            status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
            started_at TEXT NOT NULL, finished_at TEXT, source_evening_summary_id INTEGER,
            raw_data_path TEXT, analysis_path TEXT, watch_symbols TEXT, selected_stocks TEXT,
            UNIQUE(kind, trade_date));
            CREATE TABLE IF NOT EXISTS stock_performance (
            selection_date TEXT NOT NULL, strategy_id TEXT NOT NULL DEFAULT 'evening_ab',
            symbol TEXT NOT NULL, day_offset INTEGER NOT NULL,
            trade_date TEXT, open_price REAL, close_price REAL,
            CHECK(day_offset BETWEEN 0 AND 3),
            PRIMARY KEY(selection_date, strategy_id, symbol, day_offset));''')
        columns = {row['name'] for row in connection.execute('PRAGMA table_info(stock_performance)').fetchall()}
        if 'strategy_id' not in columns:
            with connection:
                connection.executescript('''CREATE TABLE stock_performance_v2 (
                    selection_date TEXT NOT NULL, strategy_id TEXT NOT NULL DEFAULT 'evening_ab',
                    symbol TEXT NOT NULL, day_offset INTEGER NOT NULL,
                    trade_date TEXT, open_price REAL, close_price REAL,
                    CHECK(day_offset BETWEEN 0 AND 3),
                    PRIMARY KEY(selection_date, strategy_id, symbol, day_offset));
                    INSERT INTO stock_performance_v2(selection_date, strategy_id, symbol, day_offset, trade_date, open_price, close_price)
                    SELECT selection_date, 'evening_ab', symbol, day_offset, trade_date, open_price, close_price FROM stock_performance;
                    DROP TABLE stock_performance;
                    ALTER TABLE stock_performance_v2 RENAME TO stock_performance;''')
        connection.executescript('''CREATE VIEW IF NOT EXISTS v_perf_evening_ab AS
            SELECT selection_date, symbol, day_offset, trade_date, open_price, close_price
            FROM stock_performance WHERE strategy_id = 'evening_ab';
            CREATE VIEW IF NOT EXISTS v_perf_opening_auction_v1 AS
            SELECT selection_date, symbol, day_offset, trade_date, open_price, close_price
            FROM stock_performance WHERE strategy_id = 'v1';
            CREATE VIEW IF NOT EXISTS v_perf_opening_auction_v2 AS
            SELECT selection_date, symbol, day_offset, trade_date, open_price, close_price
            FROM stock_performance WHERE strategy_id = 'v2';''')
        return connection

    def _path(self, day, filename):
        """按实际行情交易日生成包含日期前缀的资料路径。"""
        day = date.fromisoformat(day).isoformat()
        return self.directory / day / f'{day}_{filename}'

    @staticmethod
    def _write(path, content):
        """先写临时文件再替换，避免网页读取到半份报告。"""
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=path.parent, delete=False) as stream:
                temporary = stream.name
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, path)
        finally:
            if temporary and os.path.exists(temporary):
                os.unlink(temporary)

    def _save_raw_data(self, record, payload, captured_at):
        kind = record['kind']
        trade_date = record['trade_date']
        if kind == 'opening_auction':
            path = self._path(trade_date, 'auction_raw.json')
            encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2)
            with self._file_lock:
                self._write(path, encoded)
            return str(path.relative_to(self.directory))
        path = self._path(trade_date, 'evening_facts.md')
        encoded = json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2)
        note = '统计由 Python 生成，缺失值不补零；原始响应见 source_path。\n\n' if 'market_summary' in payload else ''
        content = (f'# {trade_date} 晚间复盘事实摘要\n\n'
                   f'数据日期：{trade_date}\n\n采集时间：{captured_at}\n\n'
                   f'{note}```json\n{encoded}\n```\n')
        with self._file_lock:
            self._write(path, content)
        return str(path.relative_to(self.directory))

    @staticmethod
    def _read_json(content):
        match = re.search(r'```json\n(.*?)\n```', content, flags=re.S)
        return json.loads(match.group(1)) if match else None

    def _decode(self, row):
        """读取文件正文并还原原始数据，保持网页查询所需的结构。"""
        if row is None:
            return None
        item = dict(row)
        for key in ('watch_symbols', 'selected_stocks'):
            item[key] = json.loads(item[key]) if item[key] else []
        item.update(payload=None, result=None, analysis_markdown=None, raw_markdown=None)
        if item['raw_data_path']:
            path = self.directory / item['raw_data_path']
            if path.exists():
                content = path.read_text(encoding='utf-8').strip()
                item['raw_markdown'] = content
                item['payload'] = json.loads(content) if path.suffix == '.json' else self._read_json(content)
        if item['analysis_path']:
            path = self.directory / item['analysis_path']
            if path.exists():
                item['analysis_markdown'] = path.read_text(encoding='utf-8')
                structured = item['analysis_markdown'].rsplit('<!-- structured-result -->', 1)[-1]
                item['result'] = self._read_json(structured)
        return item
