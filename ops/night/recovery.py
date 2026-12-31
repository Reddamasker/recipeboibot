"""Compensate completed stages in reverse. The failed switch retains its own rollback trap."""
import datetime as dt
import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import tarfile
import time
from zoneinfo import ZoneInfo

TARGETS = (
    ("recipeboibot-test", "parity", "recipeboibot-test-app", "compose.test.yaml", "app", "test"),
    ("recipeboibot", "git", "recipeboibot-recipeboibot", "compose.yaml", "recipeboibot", "live"),
    ("recipeboibot-max", "max", "recipeboibot-max-app", "compose.max.yaml", "app", None),
)
METADATA = ("DEPLOYED_ARCHIVE_SHA256", "DEPLOYED_SOURCE_SHA256", "DEPLOYED_REVISION")


def check(ok):
    if not ok:
        raise RuntimeError("unverified rollback state")


def run(root, *args, env=None, timeout=100):
    p = subprocess.run(args, cwd=root, env={"PATH":"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        "HOME":"/root", "LANG":"C.UTF-8"} | (env or {}), capture_output=True, timeout=timeout, check=True)
    return p.stdout.decode().strip()


def checkpoint(home, plan, index):
    name, kind, _, _, _, _ = TARGETS[index]
    root = Path("/opt")/name
    before = {key:(root/key).read_text().strip() for key in METADATA if (root/key).is_file()}
    check(before["DEPLOYED_REVISION"] == (plan["testLive"] if index == 0 else plan["live"]))
    before["existing"] = [p.name for p in (root/"backups").glob(f"source-before-{kind}-*.tgz")]
    with (home/f"before-{index}.json").open("x") as out:
        json.dump(before, out)


def remaining(plan):
    start = dt.datetime.fromisoformat(plan["date"]+"T03:00:00").replace(tzinfo=ZoneInfo("Europe/Moscow"))
    elapsed = time.time() - start.timestamp()
    check(0 <= elapsed < 6900)  # never initiate a new rollback after 04:55


def restore_page(home, plan, mode):
    # Rebuild the old presentation against the recovered backend using the original publisher.
    script = """import json,os,runpy,sys
from pathlib import Path
os.umask(0o022)
mode,expected,old,new=sys.argv[1:]
data=json.loads(Path(mode+'.json').read_bytes())
src=Path('family-landing.py').read_bytes()
api=runpy.run_path('family-landing.py',init_globals={'SOURCE':src})
root=api['WEB']/mode
active=api['current'](root)
if active and active != expected:
    manifest=json.loads((root/'releases'/active/'manifest.json').read_bytes())
    if manifest['revision']!=new: raise ValueError('unrelated landing')
data['revision']=old
data['apply']=True
api['publish'](data)
"""
    answer = run(home, "python3", "-I", "-B", "-c", script, mode, plan["landing"][mode],
                 plan["testLive"] if mode == "test" else plan["live"], plan["revision"], timeout=130)
    check(json.loads(answer)["release"] == plan["landing"][mode])


def restore_one(home, plan, index):
    name, kind, image, compose, service, mode = TARGETS[index]
    root = Path("/opt")/name
    metadata = json.loads((home/f"before-{index}.json").read_bytes())
    old = metadata["DEPLOYED_REVISION"]
    old_image = plan["testImage"] if index == 0 else plan["image"]
    with open("/tmp/recipeboibot-docker-deploy.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        current = (root/"DEPLOYED_REVISION").read_text().strip()
        check(current in (old, plan["revision"]))
        if current == plan["revision"]:
            paths = [p for p in (root/"backups").glob(f"source-before-{kind}-*.tgz")
                     if p.name not in metadata["existing"]]
            check(len(paths) == 1)
            archive = paths[0]
            match = re.fullmatch(f"source-before-{kind}-" + r"(\d{8}T\d{6}Z)\.tgz", archive.name)
            check(match and not archive.is_symlink() and archive.stat().st_uid == 0)
            tag = f"{image}:before-{kind}-{match[1]}"
            check(run(root, "docker", "image", "inspect", "-f", "{{.Id}}", tag) == old_image)
            dirs = ["src", "public", "deploy"] + (["scripts", "test"] if index != 1 else [])
            valid = set(dirs + [compose, "Dockerfile", "package.json", *METADATA])
            with tarfile.open(archive, "r:gz") as source:
                for m in source:
                    check(m.name.split("/")[0] in valid and ".." not in m.name.split("/")
                          and (m.isfile() or m.isdir()))
            remaining(plan)
            # Preserve the failed candidate until restoration is confirmed. Never move volumes or env.
            aside = root/"backups"/("failed-"+plan["revision"])
            aside.mkdir(mode=0o700)
            for key in dirs:
                if (root/key).exists():
                    check(not (root/key).is_symlink())
                    os.rename(root/key, aside/key)
            run(root, "tar", "-xzf", str(archive))
            run(root, "docker", "tag", old_image, image+":latest")
            run(root, "docker", "compose", "-f", compose, "up", "-d", "--no-deps", "--no-build",
                service, env={"RELEASE_REVISION": old}, timeout=180)
            run(root, "python3", "-B", "deploy/video-worker.py", name)
            if index == 0:
                (root/"backups/verified-release").unlink(missing_ok=True)
            for key in METADATA:
                if key in metadata:
                    (root/key).write_text(metadata[key]+"\n")
                else:
                    (root/key).unlink(missing_ok=True)
        for _ in range(45):
            status = run(root, "docker", "inspect", "-f", "{{.Image}} {{.State.Health.Status}}", name, name+"-media")
            if status.splitlines() == [old_image+" healthy"]*2:
                break
            time.sleep(2)
        else:
            raise RuntimeError("recovery health check failed")
    if mode:
        restore_page(home, plan, mode)


def restore(home, plan):
    failed = []
    for index in (2, 1, 0):
        if (home/f"before-{index}.json").exists():
            try:
                remaining(plan)
                restore_one(home, plan, index)
            except Exception:
                failed.append(index)
    check(not failed)
