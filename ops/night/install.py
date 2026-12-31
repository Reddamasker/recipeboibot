#!/usr/bin/python3
"""Root-only, two-step installation. Rehearsal has no way to arm the actual timer."""
from datetime import datetime, timedelta
from hashlib import sha256
import json
import os
import re
from pathlib import Path
import subprocess
import sys
import tempfile
from zoneinfo import ZoneInfo

D = Path(__file__).resolve().parent
UNITS = Path("/etc/systemd/system")
TZ = ZoneInfo("Europe/Moscow")


def check(ok, reason):
    if not ok:
        raise SystemExit(reason)


def calendar(day, mode):
    if mode == "rehearse":
        return "OnActiveSec=8s\nPersistent=no"
    if mode == "release":
        return f"OnCalendar={day} 03:00:00 Europe/Moscow\nPersistent=no"
    # The observer catches a missed start after reboot; the deployer never catches up.
    return (f"OnCalendar={day} 03:03/2:00 Europe/Moscow\n"
            f"OnCalendar={day} 04:01/2:00 Europe/Moscow\n"
            f"OnCalendar={day} 05:01,05,09:00 Europe/Moscow\nPersistent=yes")


def write_unit(path, body):
    if path.exists():
        if path.read_text() == body:
            return
        check(path.name.endswith("-trial.service") and not path.is_symlink() and
              not (UNITS / path.name.replace("-trial.service", ".timer")).exists(),
              "existing armed unit differs")
    with tempfile.NamedTemporaryFile(dir=UNITS, delete=False) as f:
        f.write(body.encode())
    tmp = Path(f.name)
    tmp.chmod(0o644)
    os.replace(tmp, path)


def main():
    os.umask(0o077)
    check(len(sys.argv) == 3 and sys.argv[1] in ("rehearse", "arm"), "use rehearse or arm with plan digest")
    raw = (D / "plan.json").read_bytes()
    fingerprint = sha256(raw).hexdigest()
    check(fingerprint == sys.argv[2], "wrong plan")
    plan = json.loads(raw)
    role = plan["kind"]
    check(role in ("release", "watch"), "bad role")
    day = plan["date"]
    start = datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=TZ, hour=3)
    check(datetime.now(TZ) < start - timedelta(minutes=10), "too late to arm")
    slot = plan.get("slot", day)
    if "slot" in plan:
        trial = plan["trialOnly"]
        suffix = "-auto" if day == "2026-12-28" else ""
        check(type(trial) is bool and re.fullmatch(day + (r"-trial-[a-f0-9]{12}" if trial else suffix), slot),
              "invalid automatic slot")
        check(not trial or sys.argv[1] == "rehearse", "simulation cannot arm")
        check(plan["authorization"]["pr"] > 7 and plan["authorization"]["revision"] == plan["revision"]
              and plan["authorization"]["date"] == day, "authorization mismatch")
        if not trial and suffix:
            legacy = D.parent.parent / day / role
            old = "recipeboibot-night-" + role + "-" + day.replace("-", "") + ".timer"
            check(not legacy.exists() or (legacy / "cancelled").exists(), "manual slot occupied")
            for verb in ("is-active", "is-enabled"):
                check(subprocess.run(["systemctl", verb, "--quiet", old]).returncode != 0, "manual timer exists")
    check(D == Path("/var/lib/recipeboibot-night") / slot / role, "wrong folder")
    for path in [D, D.parent, D.parent.parent]:
        check(path.stat().st_uid == 0 and not path.stat().st_mode & 0o077, "unsafe folder")
    for name in plan["files"]:
        check(sha256((D / name).read_bytes()).hexdigest() == plan["files"][name], "file differs: " + name)
    check(not (D / "started").exists() and not (D / "cancelled").exists(), "slot closed")
    mode = "rehearse" if sys.argv[1] == "rehearse" else role
    if mode != "rehearse":
        check((D / "rehearsed").read_text().strip() == fingerprint, "not rehearsed")
    stem = "recipeboibot-night-" + role + "-" + slot.replace("-", "")
    if mode == "rehearse":
        check(not (UNITS / (stem + ".timer")).exists(), "timer already armed")
        stem += "-trial"
    else:
        trial = subprocess.check_output(["systemctl", "show", stem + "-trial.service",
                                         "-p", "Result", "--value"], text=True).strip()
        check(trial == "success", "failed trial service")
    svc = stem + ".service"
    timer = stem + ".timer"
    # Keep Docker's shared lock visible on the primary. Observer has no Docker,
    # SSH keys, write access to application roots or ability to launch a release.
    settings = ""
    if role == "watch":
        settings = f"""EnvironmentFile=/etc/recipeboibot-public-routes/notify.env
ProtectHome=yes
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
InaccessiblePaths=-/run/docker.sock -/run/containerd -/root/.ssh
ReadWritePaths={D.parent.parent} /usr/local/lib/recipeboibot-monitor
"""
    service = f"""[Unit]
Description=Recipeboibot {role} {mode} for {day}
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
Restart=no
UMask=0077
WorkingDirectory={D}
TimeoutStartSec={"infinity" if mode == "release" else "18min"}
{settings}ExecStart=/usr/bin/python3 -I -B {D}/night.py {mode} {fingerprint}
"""
    timing = f"""[Unit]
Description=Recipeboibot {role} {mode} for {day}
[Timer]
Unit={svc}
AccuracySec=1s
RandomizedDelaySec=0
{calendar(day,mode)}
[Install]
WantedBy=timers.target
"""
    write_unit(UNITS / svc, service)
    write_unit(UNITS / timer, timing)
    subprocess.run(["systemd-analyze", "verify", str(UNITS / svc), str(UNITS / timer)], check=True)
    subprocess.run(["systemctl", "daemon-reload"], check=True)
    if mode == "rehearse":
        subprocess.run(["systemctl", "restart", timer], check=True)
    else:
        subprocess.run(["systemctl", "enable", "--now", timer], check=True)
    subprocess.run(["systemctl", "is-active", "--quiet", timer], check=True)
    print(timer, "active")


if __name__ == "__main__":
    main()
