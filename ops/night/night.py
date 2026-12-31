#!/usr/bin/python3
"""One pinned release and a separate, read-only remote observer. No workstation at run time."""
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

MSK = ZoneInfo("Europe/Moscow")
HOME = Path(__file__).resolve().parent
MEDIA = Path("/var/www/recipeboibot-night")
REMOTE = "https://test.dishfinder.ru/.well-known/recipeboibot-night/"
MON = Path("/usr/local/lib/recipeboibot-monitor/operator-route-monitor.mjs")
ROOTS = ("recipeboibot-test", "recipeboibot", "recipeboibot-max")
LABELS = ("test", "production", "max")
DLOCK = "/tmp/recipeboibot-docker-deploy.lock"
UPLOAD = Path("/root")
BASE = {"HOME": "/root", "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "LANG": "C.UTF-8", "GIT_TERMINAL_PROMPT": "0"}
GITHUB = "https://github.com/Reddamasker/recipeboibot.git"
PLAN = {}


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def stamp():
    return dt.datetime.now(MSK).isoformat(timespec="seconds")


def log(message):
    print(stamp(), message, flush=True)


def age(now=None):
    start = dt.datetime.fromisoformat(PLAN["date"] + "T03:00:00").replace(tzinfo=MSK)
    return (time.time() if now is None else now) - start.timestamp()


def in_window(stage, now=None):
    # Later stages still require time for verification and local rollback.
    return 0 <= age(now) < {"begin": 180, "test": 900, "production": 3000, "max": 4200,
                            "monitor": 4200, "switch": 4800}[stage]


def save(path, data, mode=0o600):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    p = Path(f.name)
    try:
        p.chmod(mode)
        os.replace(p, path)
    finally:
        p.unlink(missing_ok=True)


def claim(path):
    with path.open("x") as f:
        f.write(stamp() + "\n")
        f.flush()
        os.fsync(f.fileno())


def command(*args, data=None, limit=45, extra=None, label=None, output=None):
    # Never put raw subprocess output in the journal. Underlying switch scripts
    # own their rollback traps, so never kill an active switch on a wall timeout.
    proc = subprocess.run(args, cwd=HOME, input=data, timeout=limit, env=BASE | (extra or {}),
                          stdout=output or subprocess.PIPE, stderr=output or subprocess.PIPE)
    require(proc.returncode == 0, label or str(args[0]) + " failed")
    return (proc.stdout or b"").strip()


def at_rest():
    require(HOME == Path("/var/lib/recipeboibot-night") / PLAN.get("slot", PLAN["date"]) / PLAN["kind"], "wrong slot")
    require(HOME.stat().st_uid == 0 and not HOME.stat().st_mode & 0o077, "unsafe slot")
    require(re.fullmatch(r"[a-f0-9]{40}", PLAN["revision"]), "bad revision")
    require(PLAN["kind"] in ("watch", "release"), "bad role")
    for name, value in PLAN["files"].items():
        path = HOME / name
        require(path.is_file() and not path.is_symlink() and digest(path) == value, "file mismatch " + name)
    for name, token in PLAN["beacon"].values():
        require(re.fullmatch("[a-f0-9]{48}", name) and re.fullmatch("[a-f0-9]{64}", token), "bad marker")
    require(not (HOME / "cancelled").exists(), "slot cancelled")


def qualified(now=None):
    current = time.time() if now is None else now
    require(0 <= current - PLAN["testAt"] < 86400, "expired validation")
    c = PLAN["checks"]
    keys = ("support", "monitoring", "drafts", "fulfillment", "recipient", "preflight")
    if not PLAN.get("trialOnly"):
        keys += ("approved", "browserProfiles")
    require(all(c.get(k) is True for k in keys), "incomplete clearance")
    if "authorization" in PLAN:
        require(digest(HOME / "full.log") == PLAN["report"], "test report changed")
    require(c["revision"] == PLAN["revision"] and c["base"] == PLAN["base"] and
            c["date"] == PLAN["date"] and c["expectedTests"] == PLAN["passed"] and
            c["archiveSHA256"] == PLAN["checksum"] and c["sourceSHA256"] == PLAN["expectedSource"],
            "clearance mismatch")
    require(digest(HOME / "release.tgz") == PLAN["checksum"], "damaged bundle")


def mark(event):
    # A unique, immutable opaque receipt. No IDs, log dumps, dates, status names
    # or deployment privileges are sent to the public static host.
    name, token = PLAN["beacon"][event]
    path = MEDIA / (name + ".txt")
    if path.exists():
        require(path.read_bytes() == token.encode(), "receipt collision")
        return
    save(path, token.encode(), 0o644)


def observed(event):
    name, token = PLAN["beacon"][event]
    request = urllib.request.Request(REMOTE + name + ".txt?check=" + str(time.time_ns()),
                                     headers={"Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(request, timeout=8) as r:
            require(r.status == 200 and r.url == request.full_url and r.read(100) == token.encode(),
                    "wrong receipt")
            return True
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return False
        raise


def monitor_ready():
    require(not MON.is_symlink() and digest(MON) in (PLAN["previousMonitor"], PLAN["files"][MON.name]),
            "monitor changed")
    command("systemctl", "is-active", "--quiet", "recipeboibot-public-routes.timer")


def upgrade_monitor():
    monitor_ready()
    expected = PLAN["files"][MON.name]
    if digest(MON) == expected:
        return
    require(in_window("monitor"), "monitor outside slot")
    backup = HOME / "operator.before"
    if not backup.exists():
        save(backup, MON.read_bytes())
    require(digest(backup) == digest(MON) == PLAN["previousMonitor"], "monitor backup mismatch")
    save(MON, (HOME / MON.name).read_bytes(), 0o644)
    require(digest(MON) == expected, "monitor update mismatch")
    log("monitor installed")


def revert_monitor():
    backup = HOME / "operator.before"
    if (backup.exists() and digest(backup) == PLAN["previousMonitor"]
            and digest(MON) == PLAN["files"][MON.name]):
        save(MON, backup.read_bytes(), 0o644)
        log("previous monitor restored")


def snapshot():
    return [(Path("/opt") / name / "DEPLOYED_REVISION").read_text().strip() for name in ROOTS]


def images():
    names = [name + suffix for name in ROOTS for suffix in ("", "-media")]
    rows = command("docker", "inspect", "-f", "{{.Image}} {{.State.Health.Status}}", *names).decode().splitlines()
    require(len(rows) == 6 and all(row.endswith(" healthy") for row in rows), "unhealthy app or worker")
    return [row.split()[0] for row in rows]


def verify_base(done):
    previous = [PLAN.get("testLive", PLAN["live"]), PLAN["live"], PLAN["live"]]
    expected = [PLAN["revision"]] * done + previous[done:]
    require(snapshot() == expected, "running release changed")
    ids = images()
    previous_images = [PLAN.get("testImage", PLAN["image"])] * 2 + [PLAN["image"]] * 4
    require(ids[done*2:] == previous_images[done*2:], "running image changed")
    if done:
        require(len(set(ids[:done*2])) == 1, "image mismatch")
        if "candidate" in PLAN:
            require(ids[0] == PLAN["candidate"], "promoted unexpected image")
    return ids


def verify_origin():
    if "authorization" in PLAN:
        command("python3", "-I", "-B", "approval.py", data=json.dumps(PLAN).encode(),
                label="authorization revoked or unavailable", limit=55)
    result = command("git", "ls-remote", GITHUB, "refs/heads/main", limit=20)
    require(result.split() == [PLAN["base"].encode(), b"refs/heads/main"], "origin/main changed")


def max_check():
    command("bash", "apply-max-release.sh", "--check", limit=100, label="MAX precheck")
    command("python3", "-B", "max-support-recipient.py", "--check",
            extra={"MAX_SUPPORT_EXPECTED": PLAN["receipt"]}, label="MAX recipient")


def guard_script(label):
    # The reviewed switch and rollback code stays intact. A stricter deadline
    # runs in every existing gate including the one immediately before stop.
    f = ("apply-test-release.sh", "apply-release.sh", "apply-max-release.sh")[LABELS.index(label)]
    body = (HOME / f).read_text()
    hook = "require_release_window() {\n"
    require(body.count(hook) == 1 and body.count("require_release_window") >= 3, "missing switch gate")
    day = PLAN["date"].replace("-", "")
    require(re.fullmatch("[0-9]{8}", day), "invalid day")
    extra = '  case "$(TZ=Europe/Moscow date +%Y%m%d%H%M)" in\n'
    extra += "    " + day + "03[0-5][0-9]|" + day + "04[0-1][0-9]) ;; *) return 1 ;; esac\n"
    if label == "test" and "candidate" in PLAN:
        image = PLAN["candidate"]
        build = "docker compose -f compose.test.yaml build app\n"
        require(re.fullmatch("sha256:[a-f0-9]{64}", image) and body.count(build) == 1, "invalid image hook")
        # Previous image already backed up. The standard isolated suite still executes before stop.
        body = body.replace(build, "docker tag " + image + " recipeboibot-test-app:latest\n")
    path = HOME / ("guarded-" + f)
    save(path, body.replace(hook, hook + extra).encode())
    command("sh" if label == "production" else "bash", "-n", path)
    return path


def verify_clock():
    require(command("timedatectl", "show", "-p", "NTPSynchronized", "--value") == b"yes", "clock not synced")


def landing(mode, publish=False):
    # The standard deploy guard detaches an obsolete standalone page when
    # checkout JS changes. Reattach the same design with the NEW runtime.
    active = Path("/var/www/dishfinder-family") / mode / "active.conf"
    before = PLAN["landing"][mode]
    config = active.read_text().strip()
    if not publish or config:
        require(config == f"include /var/www/dishfinder-family/{mode}/releases/{before}/route.conf;",
                "independent landing changed")
    call = """import json,runpy,sys,os
from pathlib import Path
# Match the official publisher. Its temporary, public HTML staging worker runs as www-data.
os.umask(0o022)
src=Path('family-landing.py').read_bytes()
publish=runpy.run_path('family-landing.py', init_globals={'SOURCE':src})['publish']
data=json.loads(Path(sys.argv[1]+'.json').read_bytes())
data['apply']=sys.argv[2]=='apply'
publish(data)
"""
    def invoke(action):
        raw = command("python3", "-I", "-B", "-c", call, mode, action, limit=120, label="landing " + mode + " " + action)
        return json.loads(raw)["release"]
    # Another timer can take a nonblocking lock while the staging worker starts.
    # Retry only a read-only check, never an apply.
    try:
        planned = invoke("check")
    except RuntimeError:
        command("flock", "-w", "60", DLOCK, "true", limit=70)
        time.sleep(2)
        planned = invoke("check")
    if publish:
        require(in_window("switch"), "not enough time for independent landing")
        require(invoke("apply") == planned, "landing verification failed")
        log("family page " + mode + " verified " + planned)
    else:
        require(planned == before, "landing presentation drift")


def space_budget(stage, archive_bytes=0):
    # Keep the existing 6 GiB floor after *all* stages. Test needs a new build
    # layer, fixtures and backup. Each promotion also retains the old sources
    # and a fresh encrypted DB. Do not assume retention will free any space.
    mib = 1024**2
    unit = max(320*mib, archive_bytes * 2)
    build = max(1024*mib, archive_bytes * 6)
    return 6*1024**3 + (build + 2*unit, 2*unit, unit)[stage]


def check_space(stage, archive, uploading=False):
    size = archive.stat().st_size
    required = space_budget(stage, size) + (size if uploading else 0)
    free = shutil.disk_usage("/opt").free
    require(free >= required, "not enough disk reserve including test, promotions and rollback")
    log(f"space {LABELS[stage]} available {free} required {required}")


def preflight():
    qualified()
    verify_clock()
    verify_origin()
    verify_base(0)
    if "candidate" in PLAN:
        require(command("docker", "image", "inspect", "-f", "{{.Id}}", PLAN["candidate"]).decode()
                == PLAN["candidate"], "candidate no longer available")
    require(PLAN["live"] != PLAN["revision"], "already deployed")
    check_space(0, HOME / "release.tgz", uploading=True)
    command("flock", "-w", "90", DLOCK, "true", limit=100)
    for name, label in zip(ROOTS, LABELS):
        command("python3", "-B", "/opt/" + name + "/deploy/storage.py", "preflight", label,
                limit=100, label="backup " + label)
        guard_script(label)
    for port in (3087, 3088, 3089):
        body = command("curl", "-fsS", "--max-time", "10", f"http://127.0.0.1:{port}/readyz")
        require(json.loads(body)["ok"] is True, "readiness")
    max_check()
    for mode in ("test", "live"):
        landing(mode)
    monitor_ready()
    command("systemctl", "is-active", "--quiet", "recipeboibot-monitor.timer")
    command("docker", "exec", "-i", ROOTS[1], "node", "--check", "--input-type=module",
            data=(HOME / MON.name).read_bytes(), label="monitor syntax")
    for route in ("dns", "moscow", "spb"):
        command("docker", "exec", "-i", ROOTS[1], "node", "--input-type=module", "-", route,
                data=(HOME / "check-max-domain.mjs").read_bytes(), limit=95, label="MAX path " + route)
    log("preflight OK: pinned source, six containers, clock, backups, MAX, monitor")


def audit():
    ids = verify_base(3)
    for name in ROOTS:
        command("bash", "verified-image.sh", name, PLAN["revision"], PLAN["checksum"],
                PLAN["expectedSource"], ids[0], limit=120, label="runtime parity " + name)
    max_check()
    command("docker", "exec", ROOTS[2], "node", "-e",
            "if(!process.env.MAX_FEEDBACK_USER_ID)process.exit(1)", label="recipient not active")
    for route in ("dns", "moscow", "spb"):
        command("docker", "exec", "-i", ROOTS[1], "node", "--input-type=module", "-", route,
                data=(HOME / "check-max-domain.mjs").read_bytes(), limit=95, label="MAX path " + route)
    log("verified three applications, three media workers, MAX destination and routes")


def switch(index, archive):
    label = LABELS[index]
    log("checking " + label)
    at_rest()
    qualified()
    command("flock", "-w", "90", DLOCK, "true", limit=100)
    verify_base(index)
    check_space(index, archive)
    if index == 2:
        max_check()
    verify_origin()
    require(digest(archive) == PLAN["checksum"], "uploaded archive mismatch")
    script = guard_script(label)
    rev, sha, src = PLAN["revision"], PLAN["checksum"], PLAN["expectedSource"]
    calls = [("bash", script, sha, src, rev),
             ("sh", script, rev, archive, "https://dishfinder.ru", src, sha),
             ("bash", script, "--apply", rev, sha, src, "--shared")]
    env = {"MAX_SUPPORT_EXPECTED": PLAN["receipt"]} if index == 2 else {}
    require(in_window(label), "insufficient rollback time " + label)
    log("starting " + label)
    if "authorization" in PLAN:
        runpy.run_path(str(HOME / "recovery.py"))["checkpoint"](HOME, PLAN, index)
    with (HOME / (label + ".log")).open("xb") as private:
        command(*calls[index], extra=env, limit=None, label="switch " + label, output=private)
    verify_base(index + 1)
    if index < 2:
        landing(("test", "live")[index], publish=True)
    log("finished " + label)


def recent_routes(remote, since):
    if remote:
        raw = Path("/var/lib/recipeboibot-public-routes/operator-route-state.json").read_bytes()
    else:
        raw = command("docker", "exec", ROOTS[1], "cat", "/app/data/operator-route-state.json")
    state = json.loads(raw)
    names = ["Вход в MAX", "MAX через Москву", "MAX через Петербург", "Страница семейного меню",
             "Сайт dishfinder.ru", "Сайт dishfinder.ru на 8443",
             "Кнопка «Меню» в Telegram" if remote else "Меню Telegram на 8443"]
    latest = []
    for name in names:
        entry = state["targets"][name]["routes"]["full-page"]
        t = entry["lastCheckedAt"] / 1000
        require(since < t <= time.time()+30 and t > time.time()-300 and entry.get("successes", 0) >= 1 and not entry.get("down")
                and entry["lastSuccessAt"] == entry["lastCheckedAt"], "routes not yet confirmed")
        latest.append(t)
    return max(latest)


def summaries():
    rows = []
    for name, file in [(ROOTS[1], "support-summary"), (ROOTS[2], "support-summary"),
                       (ROOTS[1], "family-fulfillment-summary")]:
        options = ["--private-alerts"] if file == "family-fulfillment-summary" else []
        rows.append(command("docker", "exec", name, "node", "src/" + file + ".js", *options))
    rows.append(command("curl", "-fsS", "--max-time", "10", "http://127.0.0.1:3089/readyz"))
    issues = command("docker", "exec", "-i", ROOTS[1], "node", "src/service-watch.js",
                     data=b"\n".join(rows)+b"\n")
    if not issues:
        return True
    # Existing unclaimed sales must trigger an actual owner alert, without
    # conflating the alarm with a broken watcher. Never acknowledge other issues.
    allowed = {"Контроль обслуживания — " + s for s in (
        "Прошло 10 минут после оплаты, ссылка на меню не сформирована. Проверьте заказ и статус возврата",
        "Проверьте заказы без подтверждения открытия меню в отчёте после оплаты")}
    current = set(issues.decode().splitlines())
    labels = {re.sub(r" [|]case=[a-f0-9]{16}$", "", row) for row in current}
    if not current or not labels <= allowed:
        return False
    delivered = Path("/var/lib/recipeboibot-monitor/current-status").read_text().splitlines()
    if current.issubset(delivered):
        log("existing order warning acknowledged by messaging API, still open for operator")
        return True
    return False


def routes_twice(remote):
    since = time.time()
    end = time.monotonic() + 465
    count = 0
    while time.monotonic() < end:
        try:
            latest = recent_routes(remote, since)
            if remote or summaries():
                count += 1
                log("seven routes confirmed, cycle " + str(count))
                since = latest
                if count == 2:
                    return True
        except (OSError, KeyError, ValueError, RuntimeError, subprocess.SubprocessError):
            pass
        time.sleep(20)
    return False


def deploy():
    require(not PLAN.get("trialOnly"), "rehearsal has no deploy path")
    require(PLAN["kind"] == "release" and in_window("begin"), "not the approved start time")
    require((HOME / "rehearsed").is_file(), "missing rehearsal")
    claim(HOME / "started")
    try:
        mark("started")
        log("start receipt issued")
        preflight()
        archive = UPLOAD / ("recipeboibot-test-release-" + PLAN["checksum"] + ".tgz")
        require(not archive.exists() and not archive.is_symlink(), "upload already exists")
        with archive.open("xb") as dest, (HOME / "release.tgz").open("rb") as source:
            shutil.copyfileobj(source, dest)
        require(in_window("test"), "late preflight")
        upgrade_monitor()
        mark("monitor")
        for i in range(3):
            switch(i, archive)
        audit()
        log("all switches done, waiting for two distinct healthy monitoring cycles")
        status = "complete" if routes_twice(False) else "attention"
        audit()
        if "authorization" in PLAN:
            require(status == "complete", "post-release monitoring failed")
        save(HOME / "result", (status + "\n").encode())
        mark(status)
        log(status)
        return status == "complete"
    except Exception:
        try:
            if "authorization" in PLAN:
                try:
                    require(digest(HOME / "recovery.py") == PLAN["files"]["recovery.py"], "recovery tool changed")
                    runpy.run_path(str(HOME / "recovery.py"))["restore"](HOME, PLAN)
                    verify_base(0)
                    log("previous versions verified")
                except Exception:
                    log("rollback could not be confirmed; operator required")
            if "authorization" in PLAN:
                save(HOME / "result", b"failed\n")
            mark("failed")
        finally:
            try:
                current = snapshot()
                log("stopped; running revisions: " + ",".join(x[:10] if re.fullmatch("[a-f0-9]{40}", x) else "unknown" for x in current))
                images()
                log("all six containers healthy")
                if current == [PLAN["live"]]*3:
                    revert_monitor()
            except Exception:
                log("could not confirm service recovery; operator required")
        raise
# The second server only receives opaque event receipts and the route checker.
# No SSH key, application credentials, archive or deployment action on that host.
ALERTS = {
    "started": "Второй сервер подтвердил старт ночного выпуска.",
    "complete": "Выпуск завершён. Оба сервера подтвердили два цикла проверок.",
    "missing": "К 03:03 мск второй сервер не увидел подтверждения запуска. Проверьте ночной выпуск.",
    "transport": "Второй сервер не смог прочитать подтверждение запуска. Состояние выпуска неизвестно.",
    "failed": "Ночной выпуск остановлен. Нужна проверка версий и состояния сервисов.",
    "late": "Нет подтверждения завершения ночного выпуска. Проверьте журнал и состояние приложений.",
    "routes": "Приложения обновлены, но два цикла проверки обслуживания не подтверждены.",
    "observer": "Не завершилась независимая проверка ночного выпуска. Проверьте второй сервер.",
    "recovered": "Второй сервер подтвердил завершение выпуска и два цикла проверок после предупреждения."
}


def alert(kind):
    done = HOME / ("notified-" + kind)
    if done.exists():
        return
    chat = os.environ.get("OPS_ALERT_CHAT_ID", "")
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "")
    require(re.fullmatch(r"[1-9]\d+", chat) and token, "missing existing operator channel")
    msg = "Твои рецепты · " + PLAN["date"] + "\n" + ALERTS[kind]
    if "authorization" in PLAN:
        msg += " PR #" + str(PLAN["authorization"]["pr"]) + " · " + PLAN["revision"][:12]
    req = urllib.request.Request("https://api.telegram.org/bot" + token + "/sendMessage",
                                 data=json.dumps({"chat_id":chat, "text":msg}).encode(),
                                 headers={"Content-Type":"application/json"})
    with urllib.request.urlopen(req, timeout=14) as r:
        result = json.load(r)
    require(result.get("ok") and str(result["result"]["chat"]["id"]) == chat and
            result["result"]["message_id"] > 0, "missing alert receipt")
    claim(done)
    log("operator receipt confirmed " + kind)


def check_status():
    if not observed("started"):
        return "missing"
    if observed("failed"):
        return "failed"
    if observed("attention"):
        return "routes"
    if observed("complete"):
        return "complete"
    return "late" if age() > 5750 else "running"


def watch():
    require(PLAN["kind"] == "watch" and age() >= 180, "watcher outside slot")
    if (HOME / "result").exists():
        return
    try:
        # Distinguish an unavailable channel from a valid 404 on an unstarted job.
        for attempt in range(3):
            try:
                require(observed("trial"), "receipt host unavailable")
                state = check_status()
                if state != "missing" or attempt == 2:
                    break
            except (OSError, ValueError, RuntimeError):
                if attempt == 2:
                    state = "transport"
                    break
            time.sleep(6)
        log("independent state " + state)
        if "authorization" in PLAN and state not in ("missing", "transport"):
            alert("started")
        if state in ("missing", "transport", "failed", "late"):
            alert(state)
            if state == "failed":
                save(HOME / "result", b"failed\n")
            return
        if not (HOME / "seen").exists():
            claim(HOME / "seen")
        if observed("monitor"):
            upgrade_monitor()
        if state in ("complete", "routes"):
            if state == "routes":
                alert("routes")
            require(digest(MON) == PLAN["files"][MON.name], "monitor is not active")
            if not routes_twice(True):
                alert("routes")
                return
            if state == "routes":
                save(HOME / "result", b"attention\n")
                return
            if any(p.name != "notified-started" for p in HOME.glob("notified-*")):
                alert("recovered")
            elif "authorization" in PLAN:
                alert("complete")
            save(HOME / "result", b"complete\n")
            log("independently verified")
    except Exception:
        alert("observer")
        raise


def rehearsal():
    verify_clock()
    monitor_ready()
    if PLAN["kind"] == "release":
        preflight()
        mark("trial")
    else:
        command("node", "--check", HOME / MON.name)
        require(re.fullmatch("[1-9][0-9]+", os.environ.get("OPS_ALERT_CHAT_ID",""))
                and os.environ.get("TELEGRAM_BOT_TOKEN"), "operator channel missing")
        require(observed("trial"), "rehearsal receipt missing")
        require(check_status() == "missing", "rehearsal must not count as real start")
        log("rehearsal marker received; missing real launch detected; no messages sent")
    save(HOME / "rehearsed", (digest(HOME / "plan.json") + "\n").encode())
    log("rehearsal OK")


def main():
    global PLAN
    os.umask(0o077)
    require(len(sys.argv) == 3 and sys.argv[1] in ("rehearse", "release", "watch", "audit"), "mode")
    require(digest(HOME / "plan.json") == sys.argv[2], "plan changed")
    PLAN = json.loads((HOME / "plan.json").read_bytes())
    at_rest()
    mode = sys.argv[1]
    require(not PLAN.get("trialOnly") or mode == "rehearse", "simulation cannot run")
    require(mode in ("rehearse", PLAN["kind"]) or mode == "audit" and PLAN["kind"] == "release", "wrong role")
    with (HOME.parent.parent / ("lock-" + PLAN["kind"])).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if mode == "rehearse":
            require(not (HOME / "started").exists(), "slot already used")
            (HOME / "rehearsed").unlink(missing_ok=True)
            rehearsal()
        elif mode == "audit":
            audit()
        else:
            require((HOME / "rehearsed").read_text().strip() == sys.argv[2], "rehearsal not confirmed")
            if mode == "watch":
                watch()
            elif not deploy():
                raise RuntimeError("post-release monitoring needs review")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Only exceptions generated by require() have reviewed messages.
        log("stopped: " + (str(exc) if type(exc) is RuntimeError else type(exc).__name__))
        sys.exit(1)
