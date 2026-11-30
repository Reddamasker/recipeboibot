"""Aggregate-only report on the Nginx host. SQLite connections are read-only."""
import gzip
import re
import sqlite3
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

CAMPAIGN = 'ya-product-landing-202611'
WINDOW = 7 * 86400


def database(volume):
    path = Path('/var/lib/docker/volumes') / volume / '_data/recipes.sqlite'
    return sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def outcomes(db, token, begin, end):
    sql = """SELECT s.started_at, u.telegram_id, (
               SELECT MIN(r.created_at) FROM recipes r WHERE r.user_id=s.user_id AND r.status IN ('ready','archived')
             ) FROM (
              SELECT user_id,started_at FROM tagged_bot_starts WHERE click_token=? AND campaign=?
              UNION SELECT user_id,started_at FROM acquisition_starts WHERE click_token=? AND campaign=?
             ) s JOIN users u ON u.id=s.user_id WHERE s.started_at BETWEEN ? AND ?"""
    rows = list(db.execute(sql, (token, CAMPAIGN, token, CAMPAIGN, begin, end)))
    public = [(start, saved) for start, uid, saved in rows
              if not str(uid).startswith('private-test:') and str(uid) not in
              {'6971956699','193553580','max:6971956699','max:464796559','max:115437425'}]
    return bool(rows and not public), bool(public), any(saved and start <= saved <= end for start, saved in public)


def main():
    cohorts = defaultdict(lambda: defaultdict(list))
    for path in Path('/var/log').glob('dishfinder-hero-v1.log*'):
        if not re.fullmatch(r'dishfinder-hero-v1\.log(?:\.\d+)?(?:\.gz)?', path.name):
            continue
        with (gzip.open(path, 'rt') if path.suffix == '.gz' else path.open()) as lines:
            for line in lines:
                match = re.fullmatch(r'(\d+\.\d+) (view|telegram|max)/([AB])/([0-9a-f]{32})/([0-9a-f]{32})\n?', line)
                if match:
                    ts, kind, arm, browser, visit = match.groups()
                    if browser in {'1' * 32, 'c' * 32}:  # Reserved for live browser verification.
                        continue
                    if arm == ('A' if int(browser[0], 16) < 8 else 'B'):
                        cohorts[(arm,browser)][visit].append((float(ts),kind))
    main_db = database('recipeboibot_recipeboibot-data')
    try:
        max_db = database('recipeboibot-max_recipeboibot-max-data')
    except sqlite3.Error:
        max_db = None
    now = time.time()
    counts = {a:defaultdict(int) for a in 'AB'}
    for (arm,_), visits in cohorts.items():
        exposures = [ts for events in visits.values() for ts,k in events if k == 'view']
        if not exposures:
            continue
        first = min(exposures)
        end = min(now, first + WINDOW)
        clicks, starts, saves = set(), set(), set()
        internal = False
        missing = False
        for visit, events in visits.items():
            if not any(k == 'view' and ts <= end for ts,k in events):
                continue
            clicks.update(k for ts,k in events if k != 'view' and ts <= end)
            row = main_db.execute('SELECT click_token,telegram_clicked_at,max_click_token,max_clicked_at FROM landing_visits WHERE id=? AND campaign=?', (visit,CAMPAIGN)).fetchone()
            if not row:
                missing = True
                continue
            for platform,db,token,at in [('telegram',main_db,*row[:2]),('max',max_db,*row[2:])]:
                if at and at <= iso(end):
                    clicks.add(platform)
                    if token and db:
                        excluded,started,saved = outcomes(db,token,at,iso(end))
                        internal |= excluded
                        if started:
                            starts.add(platform)
                        if saved:
                            saves.add(platform)
        if internal:
            continue
        c = counts[arm]
        c['shown'] += 1
        c['clicked_so_far'] += bool(clicks)
        c['missing_visit'] += missing
        if first + WINDOW <= now:
            c['mature'] += 1
            c['clicked'] += bool(clicks)
            c['started'] += bool(starts)
            c['first_save'] += bool(saves)
    for arm,c in counts.items():
        print(arm, {key:('unavailable' if not max_db and key in ('started','first_save') else c[key])
                    for key in ('shown','clicked_so_far','mature','clicked','started','first_save','missing_visit')})


if __name__ == '__main__':
    main()
