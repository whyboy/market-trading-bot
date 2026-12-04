"""复盘任务的持久化状态、幂等与前后阶段关联。"""
import json
import sqlite3
from contextlib import closing


class OpeningAuctionRepository:
    def __init__(self, directory):
        legacy = directory / 'limit_up_review' / 'review.sqlite3'
        self.database = legacy if legacy.exists() else directory / 'opening_auction' / 'review.sqlite3'

    def _connect(self):
        self.database.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.database, timeout=15)
        connection.row_factory = sqlite3.Row
        connection.execute('''CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY, kind TEXT NOT NULL, trade_date TEXT NOT NULL,
            status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '', started_at TEXT NOT NULL,
            finished_at TEXT, source_review_id INTEGER, payload TEXT, result TEXT,
            attempts INTEGER NOT NULL DEFAULT 1, UNIQUE(kind, trade_date))''')
        return connection

    @staticmethod
    def _decode(row):
        if row is None:
            return None
        item = dict(row)
        for key in ('payload', 'result'):
            item[key] = json.loads(item[key]) if item[key] else None
        return item

    def claim(self, kind, day, started_at, retry=False):
        with closing(self._connect()) as connection, connection:
            connection.execute('BEGIN IMMEDIATE')
            row = connection.execute('SELECT * FROM runs WHERE kind=? AND trade_date=?', (kind, day)).fetchone()
            if row:
                if not retry or row['status'] != 'data_not_ready':
                    return None
                connection.execute("UPDATE runs SET status='running', reason='', started_at=?, finished_at=NULL, attempts=attempts+1 WHERE id=?",
                                   (started_at, row['id']))
                return row['id']
            return connection.execute("INSERT INTO runs(kind,trade_date,status,started_at) VALUES (?,?,'running',?)",
                                      (kind, day, started_at)).lastrowid

    def finish(self, run_id, status, reason, finished_at, payload=None, result=None, source_review_id=None):
        with closing(self._connect()) as connection, connection:
            connection.execute('''UPDATE runs SET status=?, reason=?, finished_at=?, payload=?, result=?, source_review_id=?
                WHERE id=? AND status='running' ''',
                               (status, reason, finished_at, json.dumps(payload, ensure_ascii=False) if payload is not None else None,
                                json.dumps(result, ensure_ascii=False) if result is not None else None, source_review_id, run_id))

    def interrupt_running(self, finished_at):
        if not self.database.exists():
            return
        with closing(self._connect()) as connection, connection:
            connection.execute("UPDATE runs SET status='interrupted', reason='进程退出前任务未完成，未自动重跑', finished_at=? WHERE status='running'",
                               (finished_at,))

    def get(self, kind, day):
        if not self.database.exists():
            return None
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            return self._decode(connection.execute('SELECT * FROM runs WHERE kind=? AND trade_date=?', (kind, day)).fetchone())

    def list(self, limit=30, day=None):
        if not self.database.exists():
            return []
        with closing(sqlite3.connect(f'{self.database.resolve().as_uri()}?mode=ro', uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            if day:
                rows = connection.execute('SELECT * FROM runs WHERE trade_date=? ORDER BY id DESC LIMIT ?', (day, limit))
            else:
                rows = connection.execute('SELECT * FROM runs ORDER BY trade_date DESC,id DESC LIMIT ?', (limit,))
            return [self._decode(row) for row in rows]
