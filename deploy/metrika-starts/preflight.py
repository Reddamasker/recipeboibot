"""Read-only preflight. Secrets are only staged on the production server."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import time

from starts import CAMPAIGN, Metrika, FamilyMetrika, reader, select_starts, select_family
from contextlib import closing


def capture(*args):
    return subprocess.check_output(args, timeout=20)


def inspect(which):
    meta = json.loads(capture("docker", "inspect", which))[0]
    env = dict(item.split("=", 1) for item in meta["Config"]["Env"] if "=" in item)
    if meta["State"].get("Health", {}).get("Status") != "healthy" or env.get("TEST_CONTOUR") == "true":
        raise RuntimeError("unhealthy or test contour")
    if env.get("BOT_PLATFORM", "telegram") != ("max" if which.endswith("-max") else "telegram"):
        raise RuntimeError("wrong platform")
    expected = Path("/var/lib/docker/volumes") / (which + "_" + which + "-data") / "_data"
    if not any(m["Destination"] == "/app/data" and m["Source"] == str(expected) for m in meta["Mounts"]):
        raise RuntimeError("unexpected data volume")
    db_path = (expected / "recipes.sqlite")
    code = """import {analyticsExcludedIds} from './src/analytics-exclusions.js';
    import {config} from './src/config.js';
    if(config.databasePath!=='/app/data/recipes.sqlite'||config.testContour)process.exit(2);
    console.log(JSON.stringify(analyticsExcludedIds))"""
    excluded = json.loads(capture("docker", "exec", which, "node", "--input-type=module", "-e", code))
    if not isinstance(excluded, list) or not excluded:
        raise RuntimeError("missing exclusions")
    return env, db_path, excluded


def stage():
    os.umask(0o077)
    directory = Path("/etc/recipeboibot-metrika")
    staging = Path(sys.argv[1])
    env, tg, tg_excl = inspect("recipeboibot")
    _, mx, mx_excl = inspect("recipeboibot-max")
    if env.get("YANDEX_METRIKA_COUNTER_ID") != "114158743":
        raise RuntimeError("unexpected counter")
    settings = directory / "settings.json"
    old = json.loads(settings.read_text()) if settings.exists() else {}
    if old and old["campaign"] != CAMPAIGN:
        raise RuntimeError("wrong campaign")
    now = int(time.time())
    config = dict(since=old.get("since", now), campaign=CAMPAIGN, excluded=sorted(set(tg_excl + mx_excl)))
    # Only an explicitly configured real Direct campaign may receive conversions.
    family = directory / "family-campaign"
    if family.exists():
        if family.is_symlink() or family.stat().st_uid != 0 or stat.S_IMODE(family.stat().st_mode) != 0o600:
            raise RuntimeError("invalid family campaign configuration")
        config["family_campaign"] = family.read_text().strip()
    (staging / "settings").write_text(json.dumps(config))
    (staging / "read").write_text(env["YANDEX_METRIKA_TOKEN"])
    api = Metrika(staging)
    api.verify()
    api.call("/offline_conversions/uploadings?limit=1")["uploadings"]
    with closing(reader(tg, mx)) as db:
        events, missing = select_starts(db, config["excluded"], config["since"], now)
        if config.get("family_campaign"):
            candidates = select_family(db, config["excluded"], config["family_campaign"], now)
            goal = FamilyMetrika(staging).goal()
            print(json.dumps(dict(family_goal=goal, family_events=len(candidates))), flush=True)
            if not goal:
                raise RuntimeError("missing family payment goal")
    upload = directory / "upload.token"
    ready = upload.exists() and not upload.is_symlink() and upload.stat().st_uid == 0 and stat.S_IMODE(upload.stat().st_mode) == 0o600 and upload.stat().st_size >= 25
    if ready:
        # The offline-only token can list this counter's imports. Validate it
        # without sending a file or creating a test conversion.
        probe = staging / "probe"
        probe.mkdir()
        (probe / "read").symlink_to(upload)
        Metrika(probe).call("/offline_conversions/uploadings?limit=1")["uploadings"]
    print(json.dumps(dict(both_bot_databases="read-only", goal="active", ready=ready, eligible=len(events), missing=missing)),flush=True)
    if not ready and sys.argv[2] == "--apply":
        raise RuntimeError("missing upload credential")


if __name__ == "__main__":
    stage()
