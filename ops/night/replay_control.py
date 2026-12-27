"""Offline PR #8 replay on a verified tree, local Node report and archive. No SSH or Docker."""
from pathlib import Path
import datetime as dt
import json
import os
import shutil
import subprocess
import sys
import tempfile
from unittest.mock import patch

from test_automatic import p, n, a

TREE = "b496a870b0a306e41c8f210737f725c12a7d07c4"
BASE = "19e0782d9ca2c8f9e18cb7cef1507e9ae71c2b46"


def main():
    if len(sys.argv) != 4:
        sys.exit("Pass a clean PR8 checkout, its full log and a git archive")
    repo, report, archive = map(lambda value: Path(value).resolve(), sys.argv[1:])
    for name in ("PATH","SYSTEMROOT","TEMP","TMP"):
        if name in os.environ:
            p.ENV[name] = os.environ[name]
    rev = p.git(repo, "rev-parse","HEAD")
    a.require(p.git(repo,"rev-parse","HEAD^{tree}") == TREE and not p.git(repo,"status","--porcelain"),
              "wrong control checkout")
    p.verify_history(repo,rev,BASE,True,[a.BLOCKED]*3,p.pinned_inputs(repo, BASE))
    data = json.loads(p.run("node", str(p.HERE/"build.mjs"), rev, str(archive), cwd=repo, limit=240))
    a.require(n.digest(archive) == data["checksum"], "damaged archive")
    data.update(candidate="sha256:"+"a"*64,passed=p.passed(report.read_bytes()),
                report=n.digest(report),testAt=report.stat().st_mtime)
    a.require(data["passed"]==1610, "PR8 report incomplete")
    print("PR #8, matching tree", TREE, "local revision", rev, "pass",data["passed"])
    print("archive",data["checksum"],"source",data["expectedSource"])
    with tempfile.TemporaryDirectory() as tmp:
        base=Path(tmp)
        app, watch, media = (base/key for key in ("release","watch","media"))
        for folder in (app,watch,media):
            folder.mkdir()
        shutil.copyfile(archive, app/"release.tgz")
        shutil.copyfile(report, app/"full.log")
        (base/"recipient.receipt").write_text("1"*64)
        n.MON=repo/"scripts/operator-route-monitor.mjs"
        n.MEDIA=media
        auth=dict(date=(p.now().date()+dt.timedelta(days=1)).isoformat(),pr=8,revision=p.PR8)
        info=p.ticket(auth,data,True)
        # Keep the actual local commit in the replay plan; never impersonate a GitHub commit.
        info["authorization"]["revision"]=info["revision"]=rev
        def local_command(*args, **kwargs):
            if args[0] in ("bash","sh") and args[1]=="-n":
                subprocess.run(["bash","-n",args[2].name],cwd=app,check=True)
            elif args[:2]==("node","--check"):
                subprocess.run(args,cwd=watch,check=True)
            else:
                raise AssertionError("unexpected external action")
        def local_receipt(event):
            name,value=info["beacon"][event]
            file=media/(name+".txt")
            return file.is_file() and file.read_text()==value
        with patch.object(p,"CONFIG",base), patch.object(n,"summaries",return_value=True), \
             patch.object(n,"verify_clock"), patch.object(n,"monitor_ready"), patch.object(n,"max_check"), \
             patch.object(n,"verify_base"), patch.object(n,"check_space"), patch.object(p,"page_id",return_value="f"*24), \
             patch.object(n,"command",side_effect=local_command), patch.object(n,"observed",side_effect=local_receipt):
            plan=p.release_plan(app,repo,info,data,BASE,[a.BLOCKED]*3,["old"]*6)
            release_proof=p.save_plan(app,plan)
            n.qualified()
            for label in n.LABELS:
                guarded=n.guard_script(label)
                if label=="test":
                    a.require(data["candidate"] in guarded.read_text(),"image not pinned")
            with patch.object(n,"preflight",side_effect=n.qualified):
                n.rehearsal()
            a.require((app/"rehearsed").read_text().strip()==release_proof,"release proof")
            n.HOME=watch
            n.PLAN=p.common(watch,info,"watch")
            observer_proof=p.save_plan(watch,n.PLAN)
            with patch.dict(os.environ,OPS_ALERT_CHAT_ID="123",TELEGRAM_BOT_TOKEN="fixture"):
                n.rehearsal()
            a.require((watch/"rehearsed").read_text().strip()==observer_proof,"observer proof")
            a.require(n.check_status()=="missing" and not (app/"started").exists(),"unexpected start")
            print("OFFLINE ONLY. External preflight, Docker, provider, systemd and both hosts simulated.")
            print("Two trial receipts, zero actual starts, zero timers.")


if __name__=="__main__":
    main()
