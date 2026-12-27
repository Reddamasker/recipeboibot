#!/usr/bin/python3
"""Installed code only. Fetch and prepare one approved public commit, or an unarmable trial."""
import datetime as dt
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import approval as a
import night as n
from approval import require

ROOT = Path("/var/lib/recipeboibot-night")
STATE = ROOT / "automatic"
CONFIG = Path("/etc/recipeboibot-night")
EXPORT = "src public Dockerfile package.json test scripts landing/offers landing/my-recipes deploy".split()
PROTECTED = "Dockerfile .dockerignore .gitattributes package.json compose.yaml deploy scripts".split()
EVENTS = ("trial", "started", "monitor", "failed", "complete", "attention")
ROLLOUT = ("apply-test-release.sh", "apply-release.sh", "apply-max-release.sh",
           "max-support-recipient.py", "verified-image.sh", "release-source-hash.js", "family-landing.py")
PR8 = "5a88faa9e8b15ad9a7cedc9ad667299528f2f6c9"
ENV = n.BASE | {"HOME": "/nonexistent", "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null",
                "GIT_ALLOW_PROTOCOL": "https", "GIT_OPTIONAL_LOCKS": "0", "TZ":"UTC"}


def now():
    return dt.datetime.now(a.MSK)


def run(*args, cwd=HERE, limit=90, data=None, output=subprocess.PIPE):
    p = subprocess.run(args, cwd=cwd, env=ENV, timeout=limit, input=data, stderr=subprocess.PIPE, stdout=output)
    require(p.returncode == 0, "failed " + Path(args[0]).name)
    return (p.stdout or b"").strip()


def git(repo, *args):
    return run("git", *args, cwd=repo, limit=480).decode()


def pinned_inputs(repo, revision):
    return hashlib.sha256(run("git", "ls-tree", "--full-tree", "-r", "-z", revision, "--", *PROTECTED, cwd=repo)).hexdigest()


def checkout(repo, auth, base, trial, live):
    rev = auth["revision"]
    require(re.fullmatch(a.SHA, base) and re.fullmatch(a.SHA, rev), "invalid reference")
    refs = ["refs/heads/main:refs/remotes/origin/main"]
    if trial:
        refs.append("refs/pull/%d/head:refs/remotes/origin/control" % auth["pr"])
    # All exported inputs are public. The parent of repo is root-only.
    old = os.umask(0o022)
    try:
        git(repo, "init", "-q")
        git(repo, "remote", "add", "origin", n.GITHUB)
        git(repo, "fetch", "--no-tags", "--no-recurse-submodules", "origin", *refs)
        require(git(repo, "rev-parse", "origin/main") == base, "main has advanced")
        require(git(repo, "rev-parse", "origin/control" if trial else "origin/main") == rev, "wrong target")
        verify_history(repo, rev, base, trial, live, (HERE / "inputs.sha256").read_text().strip())
        git(repo, "checkout", "--detach", rev)
    finally:
        os.umask(old)
    require(not git(repo, "status", "--porcelain"), "unclean checkout")


def verify_history(repo, rev, base, trial, live, pin):
    require(rev != a.BLOCKED and rev not in live[1:] and live[1] == live[2], "invalid predecessor")
    require(pinned_inputs(repo, rev) == pin, "administrative files changed")
    require(all(line.startswith(("100644 blob ", "100755 blob "))
                for line in git(repo, "ls-tree", "-r", rev).splitlines()), "special Git entry")
    previous = base if trial else git(repo, "rev-parse", rev + "^1")
    require(git(repo, "merge-base", previous, rev) == previous, "not based on main")
    for old in set(live):
        require(re.fullmatch(a.SHA, old) and git(repo, "merge-base", old, rev) == old, "would lose deployed code")
    # A previous, unapproved application PR in main cannot silently ride this one.
    require(git(repo, "merge-base", live[1], previous) == live[1], "unexpected first parent")
    require(not git(repo, "diff", "--name-only", live[1], previous, "--", *EXPORT), "unreleased base changes")
    require(git(repo, "diff", "--name-only", previous, rev, "--", *EXPORT), "empty application release")


def passed(log):
    # Only the final Node summary counts, never strings printed earlier by a fixture.
    lines = log.decode("utf8", "replace").splitlines()[-12:]
    totals = {}
    for line in lines:
        match = re.fullmatch(r"(?:#|ℹ) (tests|pass|fail|skipped|todo|cancelled) (\d+)", line.strip())
        if match:
            require(match[1] not in totals, "duplicate test counter")
            totals[match[1]] = int(match[2])
    require(len(totals) == 6 and totals["pass"] == totals["tests"] >= 1500 and
            not any(totals[k] for k in ("fail", "skipped", "todo", "cancelled")), "full suite incomplete")
    return totals["pass"]


def build_candidate(repo, dest, trial, expected):
    # The Dockerfile and .dockerignore are in the administrative pin. No production tags or volumes.
    iid = dest/"candidate.id"
    run("docker", "build", "--iidfile", str(iid), ".", cwd=repo, limit=900)
    image = iid.read_text().strip()
    require(re.fullmatch("sha256:[0-9a-f]{64}", image), "candidate not identified")
    actual = run("docker", "run", "--rm", "-i", "--network=none", "--read-only",
                 "--cap-drop=ALL", "--security-opt=no-new-privileges", image, "node", "--input-type=module",
                 data=(repo/"deploy/release-source-hash.js").read_bytes(), limit=120)
    require(actual.decode() == expected, "candidate source mismatch")
    if not trial:
        run("docker", "tag", image, "recipeboibot-night-candidate:pending")
    return image


def prepare_build(repo, dest, rev, trial):
    archive = dest / "release.tgz"
    git(repo, "archive", "--format=tar.gz", "-o", str(archive), rev, *EXPORT)
    archive.chmod(0o644)
    n.check_space(0, archive, uploading=True)
    image = (CONFIG / "image").read_text().strip()
    require(re.fullmatch(r"sha256:[0-9a-f]{64}", image), "test image missing")
    container = ["docker", "run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                 "--security-opt=no-new-privileges", "--user=1000:1000", "--pids-limit=384",
                 "--cpus=1", "--memory=1536m", "--tmpfs=/tmp:rw,exec,nosuid,nodev,size=768m,mode=1777",
                 "-e", "GIT_CONFIG_COUNT=1", "-e", "GIT_CONFIG_KEY_0=safe.directory",
                 "-e", "GIT_CONFIG_VALUE_0=/repo", "-e", "GIT_OPTIONAL_LOCKS=0", "-v", str(repo)+":/repo:ro"]
    result = json.loads(run(*container, "-v", str(archive)+":/bundle.tgz:ro",
        "-v", str(HERE/"build.mjs")+":/build.mjs:ro", image, "node", "/build.mjs", rev, "/bundle.tgz", limit=240))
    archive.chmod(0o600)
    require(result["checksum"] == n.digest(archive) and re.fullmatch("[a-f0-9]{64}", result["expectedSource"]),
            "archive mismatch")
    for key in ("test/support-desk.test.js", "test/family-fulfillment.test.js", "test/ops-monitor.test.js"):
        require((repo/key).is_file(), "missing required suite")
    # Several suites open data/*.sqlite relative to cwd. Give them only ephemeral in-memory
    # storage. The checkout and every source remain read-only, even for the test user.
    (repo/"data").mkdir()
    container += ["--tmpfs=/repo/data:rw,noexec,nosuid,nodev,size=256m,mode=1777"]
    run(*container, image, "node", "-e",
        "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('data/probe.sqlite');"
        "db.exec('CREATE TABLE probe(id INTEGER)');db.close()")
    started = time.time()
    with (dest / "full.log").open("xb") as log:
        run(*container, image, "timeout", "-k", "15s", "45m", "node", "--test",
            "--test-concurrency=1", limit=2760, output=log)
    require(git(repo, "rev-parse", "HEAD") == rev and not git(repo, "status", "--porcelain"), "tree changed")
    n.check_space(0, archive, uploading=True)
    result["candidate"] = build_candidate(repo, dest, trial, result["expectedSource"])
    result["testAt"] = started
    result["report"] = n.digest(dest / "full.log")
    result["passed"] = passed((dest / "full.log").read_bytes())
    proof = dict(revision=rev, clean=True, start=dt.datetime.fromtimestamp(started, a.MSK).isoformat(),
                 end=now().isoformat(), exitCode=0, report=result["report"], passed=result["passed"])
    n.save(dest / "full.json", json.dumps(proof).encode())
    return result


def page_id(mode):
    base = Path("/var/www/dishfinder-family") / mode
    text = (base / "active.conf").read_text().strip()
    match = re.fullmatch("include " + re.escape(str(base)) + "/releases/([a-f0-9]{24})/route.conf;", text)
    require(match, "independent page missing")
    return match[1]


def suffix(day):
    # The cancelled PR7 directory and its unit names are permanently reserved.
    # Other dates use the original layout for storage monitoring and retention.
    return "-auto" if day == "2026-12-28" else ""


def ticket(auth, result, trial):
    return dict(authorization=auth, trialOnly=trial, slot=auth["date"] +
                ("-trial-" + secrets.token_hex(6) if trial else suffix(auth["date"])),
                date=auth["date"], revision=auth["revision"], passed=result["passed"], testAt=result["testAt"],
                previousMonitor=n.digest(n.MON),
                beacon={e:[secrets.token_hex(24), secrets.token_hex(32)] for e in EVENTS})


def common(dest, info, role):
    files = {}
    for src in (HERE/"night.py", HERE/"install.py", n.MON):
        require(not src.is_symlink(), "symlink in runner")
        n.save(dest/src.name, src.read_bytes())
        files[src.name] = n.digest(dest/src.name)
    require(files[n.MON.name] == info["previousMonitor"], "monitor mismatch")
    return dict(info, kind=role, files=files)


def release_plan(dest, repo, info, result, base, versions, images):
    plan = common(dest, info, "release")
    require(n.digest(repo/"scripts"/n.MON.name) == info["previousMonitor"], "monitor needs separate review")
    for src in [HERE/"approval.py", HERE/"recovery.py", repo/"scripts/check-max-domain.mjs",
                *(repo/"deploy"/name for name in ROLLOUT)]:
        n.save(dest/src.name, src.read_bytes())
        plan["files"][src.name] = n.digest(dest/src.name)
    for mode in ("test", "live"):
        page = result["pages"][mode]
        require(page["mode"] == mode and page["revision"] == info["revision"] and page["apply"] is False
                and page["rollback"] is False, "wrong page")
        file = dest/(mode+".json")
        n.save(file, json.dumps(page).encode())
        plan["files"][file.name] = n.digest(file)
    receipt = (CONFIG / "recipient.receipt").read_text().strip()
    require(re.fullmatch(r"[a-f0-9]{64}", receipt), "recipient not pinned")
    require(len(set(images[:2])) == 1 and len(set(images[2:])) == 1, "image split")
    require(n.summaries(), "service watch not ready")
    plan.update(candidate=result["candidate"], live=versions[1], testLive=versions[0], image=images[2], testImage=images[0],
                base=base, landing={key:page_id(key) for key in ("test", "live")}, receipt=receipt,
                checksum=result["checksum"], expectedSource=result["expectedSource"], report=result["report"])
    # The approval explicitly attests the PR's UI review. Trials never claim approval.
    n.PLAN, n.HOME = plan, dest
    n.max_check()
    n.verify_base(0)
    n.monitor_ready()
    n.verify_clock()
    n.check_space(0, dest/"release.tgz", uploading=True)
    plan["checks"] = dict(date=info["date"], revision=info["revision"], base=base,
        expectedTests=result["passed"], archiveSHA256=result["checksum"], sourceSHA256=result["expectedSource"],
        approved=not info["trialOnly"], browserProfiles=not info["trialOnly"],
        support=True, fulfillment=True, monitoring=True, drafts=True, recipient=True, preflight=True)
    return plan


def save_plan(dest, plan):
    file = dest/"plan.json"
    with file.open("xb") as out:
        out.write(json.dumps(plan, sort_keys=True).encode()+b"\n")
    return n.digest(file)


def unit(plan):
    return "recipeboibot-night-" + plan["kind"] + "-" + plan["slot"].replace("-", "")


def rehearse(dest, plan):
    fingerprint = save_plan(dest, plan)
    run("python3", "-I", "-B", "install.py", "rehearse", fingerprint, cwd=dest)
    service = unit(plan) + "-trial.service"
    deadline = time.monotonic() + 1100
    while time.monotonic() < deadline:
        time.sleep(3)
        state = run("systemctl", "show", service, "-p", "ActiveState", "--value")
        require(state != b"failed", "trial service failed")
        if state == b"inactive" and (dest/"rehearsed").is_file():
            require(run("systemctl", "show", service, "-p", "Result", "--value") == b"success"
                    and (dest/"rehearsed").read_text().strip() == fingerprint, "missing trial proof")
            n.log("rehearsed " + service + " " + fingerprint[:12])
            return fingerprint
    raise RuntimeError("no trial result")


def arm(dest, plan, fingerprint):
    require(plan["trialOnly"] is False, "cannot arm rehearsal")
    try:
        verify_install(dest, plan, fingerprint)
    except Exception:
        # Even if the enable command succeeded but the readback failed, close this slot.
        if not (dest/"started").exists() and now() < a.start(plan["date"]):
            n.save(dest/"cancelled", b"unverified timer\n")
            run("systemctl", "disable", "--now", unit(plan)+".timer")
        raise


def verify_install(dest, plan, fingerprint):
    run("python3", "-I", "-B", "install.py", "arm", fingerprint, cwd=dest)
    timer = unit(plan) + ".timer"
    for field, value in (("UnitFileState", "enabled"), ("ActiveState", "active"), ("SubState", "waiting")):
        require(run("systemctl", "show", timer, "-p", field, "--value") == value.encode(), "timer not waiting")
    value = run("systemctl", "show", timer, "-p", "NextElapseUSecRealtime", "--value").decode()
    expected = a.start(plan["date"]).timestamp() + (180 if plan["kind"] == "watch" else 0)
    require(int(run("date", "-d", value, "+%s")) == expected, "timer start differs")
    n.log("timer verified " + timer)


def verify_ticket(info):
    require(set(info) == {"authorization", "date", "revision", "beacon", "slot", "testAt", "passed",
                          "previousMonitor", "trialOnly"}, "unsupported observer fields")
    auth, trial = info["authorization"], info["trialOnly"]
    require(type(trial) is bool and type(info["passed"]) is int and info["passed"] >= 1500
            and 0 <= time.time()-info["testAt"] < 86400, "stale observer plan")
    day = info["date"]
    require(a.start(day) > now() and auth["date"] == day and auth["revision"] == info["revision"]
            and re.fullmatch(day + (r"-trial-[a-f0-9]{12}" if trial else suffix(day)), info["slot"]),
            "invalid observer slot")
    require(info["previousMonitor"] == n.digest(n.MON) and set(info["beacon"]) == set(EVENTS),
            "observer monitor or events changed")
    for pair in info["beacon"].values():
        require(isinstance(pair, list) and len(pair) == 2 and re.fullmatch("[a-f0-9]{48}", pair[0])
                and re.fullmatch("[a-f0-9]{64}", pair[1]), "invalid receipt")
    if trial:
        require(auth == dict(date=day, pr=8, revision=PR8), "unknown trial")
    else:
        require(type(auth.get("comment")) is int and auth["comment"] > 0, "missing owner comment")
    a.validate(auth, now(), trial)


def receive():
    # The restricted link cannot supply executables, filenames, service names or commands.
    raw = sys.stdin.buffer.read(8193)
    require(0 < len(raw) <= 8192, "oversize ticket")
    info = json.loads(raw)
    verify_ticket(info)
    dest = ROOT / info["slot"] / "watch"
    dest.mkdir(parents=True, mode=0o700)
    plan = common(dest, info, "watch")
    proof = rehearse(dest, plan)
    if not info["trialOnly"]:
        verify_ticket(info)
        arm(dest, plan, proof)
    print("observer-confirmed", hashlib.sha256(raw).hexdigest())


def observer(info):
    raw = json.dumps(info, sort_keys=True).encode()
    reply = run("ssh", "-F", "/dev/null", "-oBatchMode=yes", "-oIdentitiesOnly=yes", "-oConnectTimeout=12",
        "-oStrictHostKeyChecking=yes", "-oUserKnownHostsFile=" + str(CONFIG/"known_hosts"),
        "-i", CONFIG/"observer", "recipe-night@72.56.97.79", "observe", data=raw, limit=1200)
    require(reply.splitlines()[-1] == b"observer-confirmed " + hashlib.sha256(raw).hexdigest().encode(),
            "observer did not confirm")
    n.log("observer confirmed trial" if info["trialOnly"] else "observer trial and timer confirmed")


def prepare(auth, trial):
    base = a.validate(auth, now(), trial)
    require(0 < (a.start(auth["date"])-now()).total_seconds() < 86400, "not an upcoming slot")
    versions, images = n.snapshot(), n.images()
    for path in (ROOT, Path("/opt"), Path("/var/lib/docker")):
        require(shutil.disk_usage(path).free >= n.space_budget(0)+1024**3, "low disk before checkout")
    with tempfile.TemporaryDirectory(dir=STATE) as temp:
        repo, dest = Path(temp)/"repo", Path(temp)/"release"
        repo.mkdir()
        repo.chmod(0o755)  # container uid may traverse this bind mount, never its private parent
        dest.mkdir(mode=0o700)
        checkout(repo, auth, base, trial, versions)
        result = prepare_build(repo, dest, auth["revision"], trial)
        n.log("tests %d/%d, archive %s, src/public %s" % (
            result["passed"], result["passed"], result["checksum"], result["expectedSource"]))
        info = ticket(auth, result, trial)
        plan = release_plan(dest, repo, info, result, base, versions, images)
        slot = ROOT / info["slot"]
        slot.mkdir(mode=0o700)
        dest.rename(slot / "release")
    dest = slot / "release"
    n.HOME = dest
    proof = rehearse(dest, plan)
    observer(info)
    require(n.snapshot() == versions and n.images() == images, "live state changed during preparation")
    if trial:
        require(not (dest/"started").exists() and not (dest/"result").exists(), "unexpected trial state")
        n.log("control #8 verified, no release scheduled, six running images unchanged")
        return
    require(a.validate(auth, now()) == base, "authorization changed")
    n.verify_origin()
    require([r for r in a.candidates(now()) if r["date"] == auth["date"]] == [auth], "conflicting approvals")
    arm(dest, plan, proof)
    n.log("both timers confirmed for " + auth["date"])


def queue_notice(key, message):
    path = STATE / ("pending-" + key)
    if not path.exists() and not (STATE/("sent-" + key)).exists():
        n.save(path, message.encode())


def deliver():
    # Only the existing technical recipient. Never source an application env as shell.
    allowed = {"TELEGRAM_BOT_TOKEN", "OPS_ALERT_CHAT_ID"}
    for path in STATE.glob("pending-*"):
        try:
            values = {}
            for line in Path("/opt/recipeboibot/.env.local").read_text().splitlines():
                key, _, value = line.partition("=")
                if key in allowed:
                    values[key] = value.strip().strip("\"'")
            require(set(values) == allowed, "no channel")
            os.environ.update(values)
            n.HOME = STATE
            n.PLAN = {"date":now().date().isoformat()}
            code = path.name.removeprefix("pending-")
            n.ALERTS[code] = path.read_text()
            n.alert(code)
            path.rename(STATE/("sent-" + code))
        except Exception:
            n.log("notification pending, retry on next poll")
        finally:
            for key in allowed:
                os.environ.pop(key, None)


def select(now_msk):
    # No rollover to a different day. Wait until old deployments and their audits have ended.
    if dt.time(1, 45) <= now_msk.time() < dt.time(5, 15):
        return None
    enabled = int((STATE/"enabled-at").read_text())
    rows = [r for r in a.candidates(now_msk) if now_msk < a.start(r["date"]) and
            dt.datetime.fromisoformat(r["created"].replace("Z", "+00:00")).timestamp() > enabled]
    require(len(rows) <= 1, "conflicting owner approvals")
    return rows[0] if rows else None


def poll():
    deliver()
    try:
        auth = select(now())
    except Exception:
        queue_notice("github-" + now().date().isoformat(),
                     "Не удалось однозначно проверить согласование GitHub. Проверьте доступ и комментарии.")
        deliver()
        raise
    if not auth:
        return
    key = str(auth["comment"])
    flag = STATE / ("claimed-" + key)
    if flag.exists():
        return
    n.claim(flag)
    name = "PR #%d · %s · %s 03:00 МСК. " % (auth["pr"], auth["revision"][:12], auth["date"])
    try:
        prepare(auth, False)
    except Exception:
        queue_notice("error-" + key, name + "Ошибка подготовки. Необходима проверка служб и таймеров.")
        raise
    else:
        queue_notice("ready-" + key, name + "Обе репетиции успешны. Таймеры включены. "
                     "Сайт и основной Telegram перезапустятся вместе после тестового контура, затем MAX.")
    finally:
        deliver()


def main():
    os.umask(0o077)
    require(os.geteuid() == 0 and len(sys.argv) == 2, "wrong account or arguments")
    action = sys.argv[1]
    require(action in ("poll", "receive", "control8"), "invalid operation")
    require((CONFIG/"role").read_text().strip() == ("watch" if action=="receive" else "release"),
            "incorrect server")
    with (STATE/"lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action == "receive":
            receive()
        elif action == "control8":
            tomorrow = now().date() + dt.timedelta(days=1)
            day = now().date() if now().time() < dt.time(3) else tomorrow
            prepare(dict(date=day.isoformat(), pr=8, revision=PR8), True)
        else:
            poll()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Never log subprocess stderr, plans, credentials, URLs or response bodies.
        n.log("automatic stopped: " + (str(exc) if type(exc) is RuntimeError else type(exc).__name__))
        sys.exit(1)
