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
        """原子创建阶段记录，仅允许数据未就绪的任务重试。"""
        if kind not in ('evening_summary', 'opening_auction'):
            raise ValueError('未知的执行阶段')
        date.fromisoformat(day)
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            row = connection.execute('SELECT * FROM daily_records WHERE kind=? AND trade_date=?', (kind, day)).fetchone()
            if row:
                if not retry or row['status'] != 'data_not_ready':
                    return None
                connection.execute("UPDATE daily_records SET status='running', reason='', started_at=?, finished_at=NULL WHERE id=?", (started_at, row['id']))
                return row['id']
            return connection.execute("INSERT INTO daily_records(kind,trade_date,archive_day,status,started_at) VALUES (?,?,?,'running',?)", (kind, day, day, started_at)).lastrowid

    def set_archive_day(self, record_id, day):
        """将晚间资料归入下一买入交易日目录。"""
        date.fromisoformat(day)
        with closing(self._connect()) as connection, connection:
            connection.execute("UPDATE daily_records SET archive_day=? WHERE id=? AND status='running'", (day, record_id))

    def save_raw_data(self, record_id, payload, captured_at):
        """分析前先落盘原始数据，失败时仍保留已采集资料。"""
        with closing(self._connect()) as connection, connection:
            record = connection.execute("SELECT * FROM daily_records WHERE id=? AND status='running'", (record_id,)).fetchone()
            if record is not None:
                path = self._save_raw_data(record, payload, captured_at)
                connection.execute('UPDATE daily_records SET raw_data_path=? WHERE id=?', (path, record_id))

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
                path = self._path(record['archive_day'], record['kind'] + '_data')
                content = (f'# {record["archive_day"]} 分析结果\n\n数据日期：{record["trade_date"]}\n\n'
                           f'{result.get("summary", "")}\n\n<!-- structured-result -->\n## 结构化结果\n\n```json\n'
                           f'{json.dumps(result, ensure_ascii=False, indent=2)}\n```\n')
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
                    for offset in range(4):
                        connection.execute('INSERT OR IGNORE INTO stock_performance(selection_date,symbol,day_offset) VALUES (?,?,?)', (record['trade_date'], symbol, offset))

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

    def list_performance(self, selection_date=None):
        """读取待补齐和已保存的 T 至 T+3 开收盘价格。"""
        if not self.database.exists():
            return []
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            if selection_date:
                rows = connection.execute('SELECT * FROM stock_performance WHERE selection_date=? ORDER BY symbol,day_offset', (selection_date,))
            else:
                rows = connection.execute('SELECT * FROM stock_performance ORDER BY selection_date,symbol,day_offset')
            return [dict(row) for row in rows]

    def save_prices(self, selection_date, symbol, day_offset, trade_date, open_price=None, close_price=None):
        """保存已确认交易日的价格，缺失字段保持为空或保留原值。"""
        with closing(self._connect()) as connection, connection:
            connection.execute('''UPDATE stock_performance SET trade_date=?,open_price=COALESCE(?,open_price),
                close_price=COALESCE(?,close_price) WHERE selection_date=? AND symbol=? AND day_offset=?''',
                (trade_date, open_price, close_price, selection_date, symbol, day_offset))

    def _connect(self):
        """创建执行记录及 T 至 T+3 价格跟踪表。"""
        self.directory.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database, timeout=15)
        connection.row_factory = sqlite3.Row
        connection.executescript('''CREATE TABLE IF NOT EXISTS daily_records (
            id INTEGER PRIMARY KEY, kind TEXT NOT NULL, trade_date TEXT NOT NULL,
            archive_day TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
            started_at TEXT NOT NULL, finished_at TEXT, source_evening_summary_id INTEGER,
            raw_data_path TEXT, analysis_path TEXT, watch_symbols TEXT, selected_stocks TEXT,
            UNIQUE(kind, trade_date));
            CREATE TABLE IF NOT EXISTS stock_performance (
            selection_date TEXT NOT NULL, symbol TEXT NOT NULL, day_offset INTEGER NOT NULL,
            trade_date TEXT, open_price REAL, close_price REAL,
            CHECK(day_offset BETWEEN 0 AND 3),
            PRIMARY KEY(selection_date, symbol, day_offset));''')
        return connection

    def _path(self, day, name):
        """以计划买入交易日生成包含日期的资料路径。"""
        day = date.fromisoformat(day).isoformat()
        return self.directory / day / f'{day}_{name}.md'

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

    @staticmethod
    def _section(kind, data, trade_date, captured_at):
        title = '晚间复盘' if kind == 'evening_summary' else '开盘集合竞价'
        return (f'<!-- {kind}:start -->\n## {title}\n\n'
                f'数据日期：{trade_date}\n\n采集时间：{captured_at}\n\n'
                f'```json\n{json.dumps(data, ensure_ascii=False, indent=2)}\n```\n'
                f'<!-- {kind}:end -->')

    def _save_raw_data(self, record, payload, captured_at):
        path = self._path(record['archive_day'], 'raw_data')
        kind = record['kind']
        section = self._section(kind, payload, record['trade_date'], captured_at)
        with self._file_lock:
            content = path.read_text(encoding='utf-8') if path.exists() else f'# {record["archive_day"]} MCP 原始数据\n'
            pattern = rf'<!-- {kind}:start -->.*?<!-- {kind}:end -->'
            if re.search(pattern, content, flags=re.S):
                content = re.sub(pattern, lambda _: section, content, flags=re.S)
            else:
                content = content.rstrip() + '\n\n' + section + '\n'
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
        item.update(payload=None, result=None, analysis_markdown=None)
        if item['raw_data_path']:
            path = self.directory / item['raw_data_path']
            if path.exists():
                content = path.read_text(encoding='utf-8')
                section = re.search(rf'<!-- {item["kind"]}:start -->(.*?)<!-- {item["kind"]}:end -->', content, re.S)
                item['payload'] = self._read_json(section.group(1)) if section else None
        if item['analysis_path']:
            path = self.directory / item['analysis_path']
            if path.exists():
                item['analysis_markdown'] = path.read_text(encoding='utf-8')
                structured = item['analysis_markdown'].split('<!-- structured-result -->', 1)[-1]
                item['result'] = self._read_json(structured)
        return item
