"""重试已有行情摘要的晚间报告：python -m ...regenerate_evening_summary YYYY-MM-DD。"""
import argparse
import json
from datetime import date
from market_trading_bot.service.OpeningAuctionService import OpeningAuctionService
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('day', type=date.fromisoformat, help='实际行情交易日')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    settings = json.loads((root / 'config/global.json').read_text(encoding='utf-8'))
    service = OpeningAuctionService(root.parent / settings['storage']['data_dir'], settings)
    record = service.regenerate_evening_summary(args.day)
    print(json.dumps({'trade_date': record['trade_date'], 'status': record['status'], 'reason': record['reason']}, ensure_ascii=False))
    return 0 if record['status'] == 'success' else 1


if __name__ == '__main__':
    raise SystemExit(main())
