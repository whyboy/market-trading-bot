"""验证按买入日归档、文件正文与数据库元数据的边界。"""
import sqlite3
import tempfile
import unittest
from market_trading_bot.repository.OpeningAuctionRepository import OpeningAuctionRepository
from pathlib import Path


class OpeningAuctionRepositoryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.repository = OpeningAuctionRepository(Path(self.temporary.name))
        self.started = '2026-12-04T23:00:00+08:00'

    def test_two_stages_share_archive_without_overwriting_raw_data(self):
        repository = self.repository
        evening = repository.create_daily_record('evening_summary', '2026-12-04', self.started)
        repository.set_archive_day(evening, '2026-12-07')
        repository.save_raw_data(evening, {'source': 'evening'}, self.started)
        result = {'summary': '市场总结\n```json\n{"unrelated": true}\n```', 'watch_symbols': ['600519.SH']}
        repository.update_daily_record(record_id=evening, status='success', reason='', finished_at=self.started, result=result)
        morning = repository.create_daily_record('opening_auction', '2026-12-07', self.started)
        repository.save_raw_data(morning, {'ready': False}, self.started)
        repository.save_raw_data(morning, {'ready': True}, self.started)
        repository.update_daily_record(record_id=morning, status='success', reason='', finished_at=self.started,
                              result={'summary': '竞价分析', 'selected_stocks': ['600519.SH']},
                              source_evening_summary_id=evening)
        folder = repository.directory / '2026-12-07'
        self.assertEqual({p.name for p in folder.iterdir()}, {
            '2026-12-07_raw_data.md', '2026-12-07_evening_summary_data.md',
            '2026-12-07_opening_auction_data.md'})
        content = (folder / '2026-12-07_raw_data.md').read_text()
        self.assertEqual(content.count('<!-- opening_auction:start -->'), 1)
        self.assertIn('2026-12-04', content)
        self.assertEqual(repository.get_daily_record('evening_summary', '2026-12-04')['result'], result)
        self.assertEqual(repository.get_daily_record('opening_auction', '2026-12-07')['payload'], {'ready': True})
        self.assertEqual(repository.get_daily_record('evening_summary', '2026-12-04')['watch_symbols'], ['600519.SH'])
        with sqlite3.connect(repository.database) as connection:
            columns = {row[1] for row in connection.execute('PRAGMA table_info(daily_records)')}
            self.assertNotIn('payload', columns)
            self.assertNotIn('result', columns)
            self.assertNotIn('attempts', columns)
            self.assertIsNone(connection.execute("SELECT name FROM sqlite_master WHERE name='runs'").fetchone())
        performance = repository.list_performance()
        self.assertEqual([row['day_offset'] for row in performance], [0, 1, 2, 3])
        self.assertTrue(all(row['close_price'] is None for row in performance))

    def test_unconfigured_analysis_preserves_raw_data_without_creating_report(self):
        repository = self.repository
        record_id = repository.create_daily_record('evening_summary', '2026-12-04', self.started)
        repository.set_archive_day(record_id, '2026-12-07')
        repository.save_raw_data(record_id, {'sources': []}, self.started)
        repository.update_daily_record(record_id=record_id, status='awaiting_rules', reason='待分析', finished_at=self.started)
        row = repository.get_daily_record('evening_summary', '2026-12-04')
        self.assertIsNone(row['analysis_path'])
        self.assertEqual(row['payload'], {'sources': []})
        self.assertEqual(len(list((repository.directory / '2026-12-07').iterdir())), 1)
