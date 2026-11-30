"""Aggregate-only report on the Nginx host. SQLite connections are read-only."""
import gzip
import re
import sqlite3
import time
import argparse
import os
import tempfile
from collections import defaultdict
from datetime import datetime, timezone, timedelta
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


def main(html_path=None):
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
    layout_since = datetime.fromisoformat('2026-11-30T20:19:21+03:00').timestamp()
    counts = {a:defaultdict(int) for a in 'AB'}
    for (arm,_), visits in cohorts.items():
        exposures = [ts for events in visits.values() for ts,k in events if k == 'view']
        if not exposures:
            continue
        first = min(exposures)
        if html_path and first < layout_since:
            continue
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
    if html_path:
        def rate(c, key, denominator):
            return f'{100*c[key]/c[denominator]:.1f}%'.replace('.', ',') if c[denominator] else '—'
        metrics = [('Увидели первый экран','shown',None),('Перешли в MAX или Telegram','clicked_so_far',None),
                   ('Текущая доля переходов','clicked_so_far','shown'),('Прошло 7 суток с показа','mature',None),
                   ('Перешли за 7 суток','clicked',None),('Конверсия за 7 суток','clicked','mature'),
                   ('Запустили бота за 7 суток','started',None),('Впервые сохранили рецепт за 7 суток','first_save',None),
                   ('Без связанного посещения','missing_visit',None)]
        rows = []
        for label,key,denominator in metrics:
            cells = []
            for arm in 'AB':
                c = counts[arm]
                if key in ('started','first_save') and not max_db:
                    value = 'Нет данных'
                else:
                    value = rate(c,key,denominator) if denominator else str(c[key])
                cells.append(f'<td>{value}</td>')
            rows.append(f'<tr><th scope="row">{label}</th>{"".join(cells)}</tr>')
        stamp = datetime.fromtimestamp(now, timezone(timedelta(hours=3))).strftime('%d.%m.%Y %H:%M')
        page = f'''<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>A/B первого экрана · Твои рецепты</title><style>
*{{box-sizing:border-box}}body{{max-width:800px;margin:32px auto;padding:0 16px;color:#302537;background:#faf8fb;font:16px/1.5 system-ui}}a{{color:#923750}}h1{{line-height:1.15}}table{{width:100%;border-collapse:collapse;background:white}}th,td{{padding:10px;border-bottom:1px solid #ddd;text-align:right}}th:first-child{{text-align:left}}tr:nth-child(6){{background:#f5e7ec}}small{{color:#685e70}}
</style><a href="/dashboard?campaign={CAMPAIGN}">К дашборду кампании</a><h1>A/B первого экрана</h1>
<p>Кампания Директа 716018649 · 50/50 · Обновлено {stamp} МСК</p>
<p><b>A</b> — «Все рецепты. В одном месте».<br><b>B</b> — «Тот самый рецепт — под рукой, когда пора готовить».</p>
<table><thead><tr><th>Показатель</th><th>A</th><th>B</th></tr></thead><tbody>{''.join(rows)}</tbody></table>
<p>Основное сравнение — конверсия за 7 суток. В знаменателе только браузеры с полным сроком наблюдения. Один браузер считается один раз, даже при переходах в оба мессенджера.</p>
<small>Включены первые показы с 30 ноября 2026, 20:19:21 МСК, после обновления вёрстки B. Прочерк означает, что знаменатель пока пуст. Отчёт пересчитывается каждые пять минут.</small></html>'''
        with tempfile.NamedTemporaryFile(dir=html_path.parent,delete=False,mode='w',encoding='utf-8') as f:
            f.write(page)
        os.chmod(f.name,0o644)
        os.replace(f.name,html_path)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html',type=Path)
    main(parser.parse_args().html)
