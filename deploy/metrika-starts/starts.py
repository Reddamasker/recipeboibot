"""First product entries from December search. Keep the existing goal and click ledger."""
import csv
import datetime as dt
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from contextlib import closing

COUNTER = 114158743
GOAL = 734344454
TARGET = "dishfinder_first_bot_start"
FAMILY_TARGET = "dishfinder_family_paid"
FAMILY_CONSENT = "family-ads-20261218-v1"
ORDER_SOURCE = "family-order-interest-20261220-v1"
CAMPAIGN = "717607138"
SLUG = "ya-my-recipes-202612"
UTM = "my_recipes_search_202612"
API = f"https://api-metrika.yandex.net/management/v1/counter/{COUNTER}"
DAY = 86400
WINDOW = 21 * DAY
BATCH = 250
STATUSES = ("PREPARED", "UPLOADED", "PROCESSED", "LINKAGE_FAILURE")


def iso(epoch):
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def reader(telegram, max_db):
    conn = sqlite3.connect(":memory:", uri=True, timeout=3)
    for schema, filepath in (("tg", telegram), ("mx", max_db)):
        conn.execute(f"ATTACH DATABASE ? AS {schema}", (filepath.absolute().as_uri() + "?mode=ro",))
    conn.execute("PRAGMA query_only=ON")
    return conn


def select_starts(db, excluded, since, now):
    """Match the server-issued reservation even if the click beacon never arrived."""
    if not excluded or not all(isinstance(item, str) and item for item in excluded):
        raise ValueError("missing internal exclusions")
    placeholders = ",".join("?" for _ in excluded)
    paths = []
    args = [iso(max(since, now - WINDOW)), iso(now - 60), CAMPAIGN, UTM, SLUG]
    for schema, platform, field in (("tg", "telegram", "click_token"), ("mx", "max", "max_click_token")):
        # A signed app attribution can precede a failed request. Only the server
        # outcome of /api/me proves entry. Never look for the first boot just
        # within the ad window: an organic user could otherwise become "new".
        boot = f"""SELECT MIN(e.created_at) FROM {schema}.product_events e
                   WHERE e.user_id=u.id AND e.event='operation_finished' AND e.step='boot'
                     AND json_extract(e.detail_json,'$.status') BETWEEN 200 AND 299"""
        paths.append(f"""
            SELECT v.id, v.yclid, ({boot}) AS started_at, '{platform}' AS platform, 'app' AS route
            FROM visits v
            LEFT JOIN tg.landing_direct_links d ON d.visit_id=v.id AND d.platform='{platform}'
            JOIN {schema}.user_ad_attributions a ON a.click_token=COALESCE(v.{field}, d.token)
                AND a.campaign=COALESCE(v.campaign,'site-landing')
                AND a.platform='{platform}' AND a.entry_kind='app_entry'
            JOIN {schema}.users u ON u.id=a.user_id
            WHERE u.created_at BETWEEN v.opened_at AND a.bound_at AND a.bound_at<=({boot})
              AND NOT EXISTS (SELECT 1 FROM {schema}.acquisition_starts s
                              WHERE s.user_id=u.id AND s.started_at<=({boot}))
              AND u.telegram_id NOT IN ({placeholders}) AND u.telegram_id NOT LIKE 'private-test:%'
        """)
        args.extend(excluded)
        paths.append(f"""
            SELECT v.id, v.yclid, s.started_at, '{platform}' AS platform, 'link' AS route
            FROM visits v
            LEFT JOIN tg.landing_direct_links d ON d.visit_id=v.id AND d.platform='{platform}'
            JOIN {schema}.tagged_bot_starts s ON s.click_token=COALESCE(v.{field}, d.token)
                AND s.campaign=COALESCE(v.campaign,'site-landing')
            JOIN {schema}.users u ON u.id=s.user_id
            WHERE s.is_returning=0 AND s.started_at>=v.opened_at
              AND COALESCE(({boot}),s.started_at)>=s.started_at
              AND u.telegram_id NOT IN ({placeholders}) AND u.telegram_id NOT LIKE 'private-test:%'
        """)
        args.extend(excluded)
        # A first chat start via a recipe card may follow an app entry on a
        # different click. Resolve its local account without exporting identity.
        target = 'm' if platform == 'telegram' else 'x'
        paths.append(f"""
            SELECT v.id, v.yclid, o.created_at, o.platform, 'card'
            FROM visits v
            JOIN tg.catalog_journey_visits j ON j.flow_id=v.id AND j.local_origin=1 AND j.internal=0
            JOIN tg.catalog_journey_outcomes o ON o.flow_id=j.flow_id
            WHERE o.event='catalog_bot_started' AND o.is_returning=0
              AND o.platform='{platform}' AND o.created_at>=v.opened_at
              AND NOT EXISTS (
                SELECT 1 FROM {schema}.users u WHERE u.id IN (
                  SELECT s.user_id FROM tg.catalog_transfers t
                  JOIN {schema}.acquisition_starts s ON s.click_token=t.click_token AND s.campaign=t.campaign
                  WHERE t.flow_id=v.id AND t.target='{target}' AND s.started_at<=o.created_at
                  UNION SELECT g.user_id FROM {schema}.catalog_recipe_grants g WHERE g.flow_id=v.id
                ) AND ({boot})<o.created_at
              )
        """)
    # The current public landing preserves raw approved tags even before the
    # internal acquisition registry has a dedicated slug for this campaign.
    query = """
        WITH visits AS MATERIALIZED (
            SELECT id,opened_at,campaign,click_token,max_click_token,json_extract(tags_json,'$.yclid') AS yclid
            FROM tg.landing_visits
            WHERE opened_at>=? AND opened_at<? AND json_valid(tags_json)
              AND json_extract(tags_json,'$.campaign_id')=?
              AND json_extract(tags_json,'$.utm_campaign')=?
              AND json_extract(tags_json,'$.campaign')=?
              AND json_extract(tags_json,'$.utm_medium')='cpc'
              AND json_extract(tags_json,'$.utm_source')='ya'
        ), launches AS (""" + " UNION ALL ".join(paths) + """)
        SELECT yclid, started_at, platform, route FROM launches
        WHERE started_at<=? ORDER BY started_at,id,platform,route
    """
    args.append(iso(now - 60))
    unique, losses = {}, 0
    for yclid, started, platform, route in db.execute(query, args):
        if not isinstance(yclid, str) or not re.fullmatch(r"[1-9][0-9]{0,127}", yclid):
            losses += 1
            continue
        stamp = int(dt.datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp())
        if not max(since, now - WINDOW) <= stamp <= now - 60:
            continue
        digest = hashlib.sha256(f"{COUNTER}:{TARGET}:{yclid}".encode()).hexdigest()
        unique.setdefault(digest, (yclid, stamp, platform, route))
    return unique, losses


def select_family(db, excluded, campaign, now):
    """Only live signed receipts with a validated order source or a legacy opt-in.
    No user, receipt, menu, bot or order identifier leaves the local machine.
    The order hash is local so two genuine separate purchases are distinguishable.
    """
    if not isinstance(campaign, str) or not re.fullmatch(r"[1-9][0-9]{0,19}", campaign) or campaign == CAMPAIGN:
        raise ValueError("invalid family campaign")
    if not excluded or not all(isinstance(item, str) and item for item in excluded):
        raise ValueError("missing internal exclusions")
    markers = ",".join("?" for _ in excluded)
    # The uploader also works during a rolling release or rollback against the
    # previous database. Never infer a new source from historical order data.
    has_orders = db.execute("SELECT 1 FROM tg.sqlite_master WHERE type='table' AND name='family_order_clicks'").fetchone()
    extra = ""
    args = [FAMILY_CONSENT]
    if has_orders:
        extra = """
          UNION ALL
          SELECT c.order_id,c.yclid,c.campaign_id,c.created_at FROM tg.family_order_clicks c
          WHERE c.basis=? AND c.campaign_id='717740041'
            AND (c.ad_id IS NULL OR c.ad_id IN ('1930174373516323420','1930174373516323421'))
            AND NOT EXISTS (SELECT 1 FROM tg.family_order_attribution old WHERE old.order_id=c.order_id)
        """
        args.append(ORDER_SOURCE)
    # Allow only the legacy choice and campaign-only starts. Opt-out covers both.
    # Older databases and links continue using the original click-only path.
    has_clients = campaign == "717740041" and has_orders and db.execute(
        "SELECT COUNT(*) FROM tg.sqlite_master WHERE type='table' AND name IN "
        "('family_order_clients','family_funnel_grants','family_order_click_blocks')").fetchone()[0] == 3
    client_links = "SELECT NULL AS order_id,NULL AS client_id,NULL AS created_at WHERE 0"
    if has_clients:
        client_links = """
          SELECT f.order_id,f.client_id,f.created_at
          FROM tg.family_order_clients f JOIN tg.family_funnel_grants g ON g.removal_hash=f.removal_hash
          WHERE g.version IN ('family-funnel-20261221-v1','family-direct-20261231-v1') AND f.created_at>=g.created_at
            AND NOT EXISTS (SELECT 1 FROM tg.family_order_click_blocks b WHERE b.digest=f.removal_hash)
        """
        extra += """
          UNION ALL
          SELECT f.order_id,NULL,'717740041',f.created_at FROM clients f
          WHERE NOT EXISTS (SELECT 1 FROM tg.family_order_clicks c WHERE c.order_id=f.order_id)
            AND NOT EXISTS (SELECT 1 FROM tg.family_order_attribution j WHERE j.order_id=f.order_id)
        """
    query = f"""
        WITH clients AS ({client_links}), links AS (
          SELECT j.order_id,a.yclid,a.campaign_id,a.created_at
          FROM tg.family_web_attribution a JOIN tg.family_order_attribution j ON j.visit=a.visit
          WHERE a.consent_version=?
          {extra}
        )
        SELECT o.id, a.yclid, o.paid_at, f.client_id, o.amount_kopeks
        FROM links a JOIN tg.family_web_orders o ON o.id=a.order_id
        LEFT JOIN clients f ON f.order_id=o.id AND f.created_at=o.created_at
        LEFT JOIN tg.family_web_max_orders m ON m.order_id=o.id
        LEFT JOIN tg.users u ON u.id=o.user_id
        WHERE a.campaign_id=? AND a.created_at>=?
          AND o.created_at>=a.created_at AND o.mode='live'
          AND o.inv_id>=800000000000 AND o.inv_id<900000000000
          AND o.paid_at BETWEEN o.created_at AND ? AND o.amount_kopeks IN (34900,20000)
          AND length(o.confirmation_hash)=64 AND o.confirmation_hash NOT GLOB '*[^0-9a-f]*'
          AND COALESCE(m.internal,0)=0
          AND ((o.claimed_at IS NULL AND o.user_id IS NULL AND m.owner_hash IS NULL)
            OR (o.claimed_at IS NOT NULL AND (
                 (m.order_id IS NULL AND u.telegram_id NOT IN ({markers}) AND u.telegram_id NOT LIKE 'private-test:%')
                 OR (m.owner_hash IS NOT NULL AND o.user_id IS NULL))))
        ORDER BY o.paid_at, o.id
    """
    # Allow five minutes for binding an internal account. A paid customer who
    # never opens the bot is still a buyer. Receiving the menu is a separate step.
    rows = db.execute(query, [*args, campaign, iso(now-WINDOW), iso(now-300), *excluded])
    found = {}
    for order, yclid, paid, client_id, amount in rows:
        if client_id is not None and (not isinstance(client_id, str) or not re.fullmatch(r"[1-9][0-9]{0,31}", client_id)):
            client_id = None
        if not (yclid is None and client_id) and (not isinstance(yclid, str) or not re.fullmatch(r"[1-9][0-9]{0,127}", yclid)):
            continue
        stamp = int(dt.datetime.fromisoformat(paid.replace("Z", "+00:00")).timestamp())
        if now-WINDOW <= stamp <= now-300:
            digest = hashlib.sha256(f"{COUNTER}:{FAMILY_TARGET}:{order}".encode()).hexdigest()
            found[digest] = (yclid, stamp, client_id, amount)
    return found


def family_columns(row):
    return bool(row[0]), bool(row[2])


def multipart(rows, *, family=False):
    text = io.StringIO(newline="")
    writer = csv.writer(text)
    if family:
        has_click, has_client = family_columns(rows[0])
        columns = (["Yclid"] if has_click else []) + (["ClientId"] if has_client else [])
        writer.writerow(columns + ["Target", "DateTime", "Price", "Currency"])
        for row in rows:
            if family_columns(row) != (has_click, has_client):
                raise ValueError("mixed identifier columns")
            ids = ([row[0]] if has_click else []) + ([row[2]] if has_client else [])
            if row[3] not in (20000, 34900):
                raise ValueError("invalid family amount")
            writer.writerow(ids + [FAMILY_TARGET, row[1], f"{row[3] // 100}.{row[3] % 100:02d}", "RUB"])
    else:
        writer.writerow(["Yclid", "Target", "DateTime"])
        for yclid, stamp, _, _ in rows:
            writer.writerow([yclid, TARGET, stamp])
    boundary = secrets.token_hex(18)
    name = "family.csv" if family else "starts.csv"
    body = (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
            'Content-Type: text/csv; charset=utf-8\r\n\r\n' + text.getvalue() + f'\r\n--{boundary}--\r\n')
    return body.encode(), "multipart/form-data; boundary=" + boundary


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Metrika:
    family = False

    def __init__(self, credentials):
        self.creds = credentials
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def call(self, endpoint, data=None, content_type=None):
        token = (self.creds / ("upload" if data is not None else "read")).read_text().strip()
        headers = {"Authorization": "OAuth " + token, "Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = content_type
        req = urllib.request.Request(API + endpoint, data=data, headers=headers)
        with self.opener.open(req, timeout=20) as response:
            return json.loads(response.read(4_000_000))

    def verify(self):
        goals = self.call("/goals")["goals"]
        if not any(g["id"] == GOAL and g["type"] == "action" and g.get("status") == "Active"
                   and g.get("conditions") == [{"type": "exact", "url": TARGET}] for g in goals):
            raise ValueError("goal unavailable")

    def send(self, comment, rows):
        body, content_type = multipart(rows, family=self.family)
        return self.call("/offline_conversions/upload?type=BASIC&comment=" + comment, body, content_type)["uploading"]

    def find(self, comment, upload_id):
        if upload_id:
            return self.call("/offline_conversions/uploading/" + str(int(upload_id)))["uploading"]
        rows = self.call("/offline_conversions/uploadings?limit=1000")["uploadings"]
        found = [r for r in rows if r.get("comment") == comment]
        if len(found) > 1:
            raise ValueError("ambiguous response")
        return found[0] if found else None


class FamilyMetrika(Metrika):
    family = True

    def goal(self):
        matching = [g for g in self.call("/goals")["goals"]
                    if g.get("type") == "action" and g.get("status") == "Active"
                    and g.get("conditions") == [{"type": "exact", "url": FAMILY_TARGET}]]
        return int(matching[0]["id"]) if len(matching) == 1 else None

    def verify(self):
        if not self.goal():
            raise ValueError("missing family payment goal")


def ledger(path):
    out = sqlite3.connect(path)
    out.executescript("""
        PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS batches (
            tag TEXT PRIMARY KEY, created INTEGER NOT NULL, state TEXT NOT NULL,
            expected INTEGER NOT NULL, remote_id INTEGER UNIQUE);
        CREATE TABLE IF NOT EXISTS delivered (
            digest TEXT PRIMARY KEY, tag TEXT NOT NULL REFERENCES batches(tag));
    """)
    return out


def record(out, tag, status):
    if not isinstance(status, dict) or status.get("status") not in STATUSES:
        raise ValueError("unknown upload status")
    count, previous = out.execute("SELECT expected,remote_id FROM batches WHERE tag=?", (tag,)).fetchone()
    remote = int(status["id"])
    if remote <= 0 or (previous and previous != remote) or status.get("comment") != tag:
        raise ValueError("wrong receipt")
    state = status["status"]
    # The per-upload BASIC receipt may omit client_id_type. Verify the
    # actual link count, not just parsing. Never resubmit the same click.
    if state == "PROCESSED":
        complete = all(type(status.get(key)) is int and status[key] == count
                       for key in ("source_quantity", "line_quantity", "linked_quantity"))
        allowed = ("YCLID",)
        if tag.startswith("DFFamilyClient"):
            allowed = ("CLIENT_ID",)
        elif tag.startswith("DFFamilyBoth"):
            allowed = ("CLIENT_ID", "YCLID")
        identifier = status.get("client_id_type", allowed[0] if status.get("type") == "BASIC" else None)
        if not complete or identifier not in allowed or status.get("type", "BASIC") != "BASIC":
            state = "REVIEW"
    with out:
        out.execute("UPDATE batches SET state=?,remote_id=? WHERE tag=?", (state, remote, tag))


def deliver(out, client, candidates, now, prefix="DFStart"):
    # Commit a receipt key BEFORE POST. On timeout/crash reconcile by unique
    # comment. Never blindly repeat a POST that could already have succeeded.
    pending = out.execute("""SELECT tag,remote_id FROM batches
        WHERE state IN ('SENDING','PREPARED','UPLOADED')
           OR (state='REVIEW' AND remote_id IS NOT NULL AND created>=?)
        ORDER BY state='REVIEW',created DESC LIMIT 10""", (now - 3*DAY,)).fetchall()
    for tag, remote in pending:
        status = client.find(tag, remote)
        if status:
            record(out, tag, status)
    with out:
        out.execute("""DELETE FROM delivered WHERE tag IN
                    (SELECT tag FROM batches WHERE state='PROCESSED' AND created<?)""", (now - 45*DAY,))
        out.execute("DELETE FROM batches WHERE state='PROCESSED' AND created<?", (now - 45*DAY,))
    known = {row[0] for row in out.execute("SELECT digest FROM delivered")}
    keys = [key for key in candidates if key not in known][:BATCH]
    if keys:
        client.verify()
        if prefix == "DFFamily":
            shape = family_columns(candidates[keys[0]])
            keys = [k for k in keys if family_columns(candidates[k]) == shape]
            prefix += {(True, False): "", (True, True): "Both", (False, True): "Client"}[shape]
        tag = prefix + secrets.token_hex(12)
        with out:
            out.execute("INSERT INTO batches VALUES(?,?,'SENDING',?,NULL)", (tag, now, len(keys)))
            out.executemany("INSERT INTO delivered VALUES(?,?)", [(key, tag) for key in keys])
        try:
            status = client.send(tag, [candidates[k] for k in keys])
        except urllib.error.HTTPError as error:
            if error.code in (401, 403, 429):
                # Explicit refusal; no upload was accepted. Retry on next tick.
                with out:
                    out.execute("DELETE FROM delivered WHERE tag=?", (tag,))
                    out.execute("DELETE FROM batches WHERE tag=?", (tag,))
            raise
        record(out, tag, status)
    return dict(out.execute("SELECT state,SUM(expected) FROM batches GROUP BY state"))


def family_run(directory, credentials, config, now, check):
    # Keep the new campaign separate. The original delivery queue, schedule and
    # pending receipts are never repurposed or blocked by a missing family goal.
    campaign = config.get("family_campaign")
    client = FamilyMetrika(credentials)
    result = {"campaign": campaign}
    if check:
        result["goal"] = client.goal()
    if not campaign:
        return {**result, "state": "no_campaign"}
    with closing(reader(Path("/run/df-metrika-tg/recipes.sqlite"), Path("/run/df-metrika-max/recipes.sqlite"))) as db:
        events = select_family(db, config["excluded"], campaign, now)
    result["eligible"] = len(events)
    if check:
        return {**result, "state": "ready" if result["goal"] else "no_goal"}
    with closing(ledger(directory / "family-paid.sqlite")) as out:
        result["rows"] = deliver(out, client, events, now, prefix="DFFamily")
        result["needs_review"] = out.execute("""SELECT count(*) FROM batches WHERE
            state IN ('LINKAGE_FAILURE','REVIEW') OR (state='SENDING' AND created<?)
            OR (state IN ('UPLOADED','PREPARED') AND created<?)""", (now-1800, now-DAY)).fetchone()[0]
    return result


def run():
    if sys.argv[1:] not in (["--check"], ["--send"]):
        raise ValueError("mode")
    credentials = Path(os.environ["CREDENTIALS_DIRECTORY"])
    directory = Path(os.environ["STATE_DIRECTORY"])
    config = json.loads((credentials / "settings").read_text())
    now = int(time.time())
    if not (config.get("campaign") == CAMPAIGN and config["since"] >= 1797379200 and config["since"] <= now):
        raise ValueError("scope")
    client = Metrika(credentials)
    with closing(reader(Path("/run/df-metrika-tg/recipes.sqlite"), Path("/run/df-metrika-max/recipes.sqlite"))) as db:
        events, missing = select_starts(db, config["excluded"], config["since"], now)
    summary = {"eligible": len(events), "app_entries": sum(row[3] == 'app' for row in events.values()),
               "no_yclid": missing, "campaign": CAMPAIGN,
               "goal": GOAL, "mode": sys.argv[1], "since": iso(config["since"])}
    if sys.argv[1] == "--check":
        client.verify()
        client.call("/offline_conversions/uploadings?limit=1")["uploadings"]
        summary["counter_read"] = True
    else:
        with closing(ledger(directory / "sent.sqlite")) as out:
            summary["rows"] = deliver(out, client, events, now)
            summary["needs_review"] = out.execute("""SELECT count(*) FROM batches WHERE
                state IN ('LINKAGE_FAILURE','REVIEW') OR (state='SENDING' AND created<?)
                OR (state IN ('UPLOADED','PREPARED') AND created<?)""", (now - 1800, now - DAY)).fetchone()[0]
    summary["family"] = family_run(directory, credentials, config, now, sys.argv[1] == "--check")
    print(json.dumps(summary, sort_keys=True), flush=True)
    return 2 if summary.get("needs_review") or summary["family"].get("needs_review") else 0


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception as error:
        # Never log HTTP bodies, headers, raw click IDs or bot data.
        print(json.dumps({"error": type(error).__name__, "status": getattr(error, "code", None)}), flush=True)
        sys.exit(1)
