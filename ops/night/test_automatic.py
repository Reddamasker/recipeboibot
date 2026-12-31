"""No GitHub credentials, sockets, timers or deployed containers used."""
import contextlib
import datetime as dt
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import types
import unittest
from unittest.mock import patch, call, Mock

if sys.platform == "win32":
    # The POSIX lock itself is a Linux installation check. Never fake it in the runtime.
    sys.modules.setdefault("fcntl", types.ModuleType("fcntl"))
import approval as a
import automatic as p
import install
import night as n
import recovery as r


class Automatic(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.temp = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.day = "2026-12-28"
        self.time = a.start(self.day)-dt.timedelta(hours=10)
        self.rev = "a"*40
        self.row = dict(user=dict(id=a.OWNER, login="Reddamasker", type="User"), author_association="OWNER",
                        id=1234, created_at="2026-12-27T13:00:00Z", updated_at="2026-12-27T13:00:00Z",
                        issue_url=a.API+"/issues/8", body=f"/dishfinder {self.day} {self.rev} qa-ok")
        self.auth = a.parse(self.row, self.time)
        repo = dict(id=a.REPO_ID, full_name=a.REPO, owner=dict(id=a.OWNER))
        self.pr = dict(number=8, state="closed", merged=True, merge_commit_sha=self.rev, draft=False,
                       merged_at="2026-12-27T12:45:00Z", head=dict(repo=repo, sha=p.PR8),
                       base=dict(repo=repo, ref="main", sha="b"*40))
        self.mock(p, "STATE", new=self.temp)
        self.mock(p, "now", return_value=self.time)
        self.mock(n, "HOME", new=self.temp)
        self.mock(n, "PLAN", new={})
        self.mock(n, "MON", new=self.temp/"operator-route-monitor.mjs")
        n.MON.write_bytes(b"fixture")
        (self.temp/"enabled-at").write_text("1")
        self.get = self.mock(a, "get", side_effect=lambda url: self.row if "comments" in url else self.pr)
        self.run = self.mock(p, "run", side_effect=AssertionError("unexpected external action"))

    def mock(self, module, name, **kwargs):
        return self.stack.enter_context(patch.object(module, name, **kwargs))

    def test_owner_identity_and_exact_comment(self):
        self.assertEqual(self.auth["pr"], 8)
        self.assertEqual(a.validate(self.auth, self.time), self.rev)
        for override in [dict(user={"id":123}), dict(author_association="MEMBER"), dict(performed_via_github_app={"id":1}),
                         dict(updated_at="2026-12-27T14:00:00Z"), dict(issue_url=a.API+"/issues/7"),
                         dict(issue_url="https://invalid/issues/8"), dict(body=self.row["body"].replace(self.rev,a.BLOCKED)),
                         dict(body=self.row["body"].replace(self.rev,"main")), dict(body=self.row["body"]+" now"),
                         dict(body=self.row["body"].replace(" qa-ok",""))]:
            self.assertIsNone(a.parse(self.row | override, self.time))
        self.assertIsNone(a.parse(self.row, a.start(self.day)+dt.timedelta(hours=2)))

    def test_wrong_merge_fork_and_revocation(self):
        for key, value in [("merged",False), ("draft",True), ("merge_commit_sha","c"*40),
                           ("head",{"repo":{"id":1}}), ("merged_at","2026-12-27T15:00:00Z")]:
            with patch.dict(self.pr, {key:value}), self.assertRaises(RuntimeError):
                a.validate(self.auth, self.time)
        self.row["body"] = "withdrawn"
        with self.assertRaises(RuntimeError):
            a.validate(self.auth, self.time)

    def test_control8_can_only_use_pinned_open_head(self):
        self.pr.update(merged=False, state="open")
        trial = dict(pr=8, revision=p.PR8, date=self.day)
        self.assertEqual(a.validate(trial, self.time, True), "b"*40)
        with self.assertRaises(RuntimeError):
            a.validate(self.auth, self.time)
        with self.assertRaises(RuntimeError):
            a.validate(trial | {"revision":"f"*40}, self.time, True)

    def test_readonly_scan_and_duplicate_approvals(self):
        self.get.side_effect=None
        self.get.return_value=[]
        self.assertIsNone(p.select(self.time))
        self.get.return_value=[self.row]*2
        with self.assertRaises(RuntimeError):
            p.select(self.time)
        self.get.return_value=[self.row]
        self.assertEqual(p.select(self.time), self.auth)
        (self.temp/"enabled-at").write_text(str(int(self.time.timestamp())))
        self.assertIsNone(p.select(self.time))
        self.assertIsNone(p.select(a.start(self.day)))

    def test_replay_does_not_retry_failed_or_successful_job(self):
        self.mock(p, "deliver")
        self.mock(p, "select", return_value=self.auth)
        prepare = self.mock(p, "prepare", side_effect=RuntimeError("test"))
        with self.assertRaises(RuntimeError):
            p.poll()
        p.poll()
        prepare.assert_called_once_with(self.auth,False)
        self.assertTrue((self.temp/"pending-error-1234").exists())
        self.assertFalse((self.temp/"pending-ready-1234").exists())

    def test_full_report_no_skips_or_spoofed_prefix(self):
        report = b"# tests 1610\n# pass 1610\n# skipped 0\n# todo 0\n# cancelled 0\n# fail 0\n"
        self.assertEqual(p.passed(report),1610)
        for content in [report.replace(b"fail 0",b"fail 1"),report.replace(b"skipped 0",b"skipped 1"),
                        report.replace(b"pass 1610",b"pass 1609"),report[:-10], report+report]:
            with self.assertRaises(RuntimeError):
                p.passed(content)

    def test_rehearsal_never_arms_or_deploys(self):
        plan = {"trialOnly":True, "kind":"release", "date":self.day}
        with self.assertRaises(RuntimeError):
            p.arm(self.temp, plan, "0"*64)
        n.PLAN = plan
        self.mock(n, "in_window", return_value=True)
        with self.assertRaises(RuntimeError):
            n.deploy()
        self.assertFalse((n.HOME/"started").exists())
        self.run.assert_not_called()

    def test_control_rehearsal_on_both_hosts_and_stop_before_arm(self):
        trial = dict(pr=8, revision=p.PR8, date=self.day)
        self.pr.update(merged=False, state="open")
        self.mock(p,"ROOT",new=self.temp)
        self.mock(n,"snapshot",return_value=[a.BLOCKED]*3)
        self.mock(n,"images",return_value=["old"]*6)
        self.mock(p.shutil,"disk_usage",return_value=types.SimpleNamespace(free=20*1024**3))
        self.mock(p,"checkout")
        self.mock(p,"prepare_build",return_value=dict(passed=1610, checksum="c"*64,expectedSource="d"*64,
                                                      testAt=p.time.time()-120))
        self.mock(p,"release_plan",side_effect=lambda d,repo,t,*rest: t | {"kind":"release"})
        order = []
        self.mock(p,"rehearse",side_effect=lambda dest,plan:order.append("trial"))
        self.mock(p,"observer",side_effect=lambda info:(p.verify_ticket(info),order.append("observer")))
        arm = self.mock(p,"arm")
        p.prepare(trial, True)
        self.assertEqual(order,["trial","observer"])
        arm.assert_not_called()
        self.assertFalse((self.temp/"2026-12-28").exists())

    def test_only_ticket_and_no_application_files_on_observer(self):
        info = p.ticket(self.auth, dict(passed=1610,testAt=p.time.time()-1), False)
        p.verify_ticket(info)
        watch = self.temp/"watch"
        watch.mkdir()
        plan = p.common(watch,info,"watch")
        self.assertEqual(set(plan["files"]),{"operator-route-monitor.mjs","night.py","install.py"})
        self.assertNotIn("receipt",plan)
        for override in [{"slot":self.day}, {"slot":"../escape"}, {"command":"arm"},
                         {"files":{}}, {"previousMonitor":"0"*64}, {"testAt":1}, {"beacon":{}}]:
            with self.assertRaises(RuntimeError):
                p.verify_ticket(info | override)

    def test_observer_must_confirm_exact_ticket(self):
        self.run.side_effect = None
        self.run.return_value = b"observer-confirmed wrong"
        with self.assertRaises(RuntimeError):
            p.observer({"pr":8})
        self.assertIn("-oStrictHostKeyChecking=yes",self.run.call_args.args)

    def test_watch_real_start_and_complete_notifications(self):
        n.PLAN = dict(kind="watch",authorization=self.auth, files={n.MON.name:n.digest(n.MON)})
        self.mock(n,"age",return_value=182)
        self.mock(n,"observed",side_effect={"trial","started","complete","monitor"}.__contains__)
        self.mock(n,"upgrade_monitor")
        self.mock(n,"routes_twice",return_value=True)
        notify = self.mock(n,"alert")
        n.watch()
        n.watch()
        self.assertEqual(notify.call_args_list,[call("started"),call("complete")])

    def test_previous_stages_recovered_even_when_one_recovery_fails(self):
        for i in range(3):
            (self.temp/f"before-{i}.json").touch()
        self.mock(r,"remaining")
        restore = self.mock(r,"restore_one",side_effect=[None,RuntimeError("health"),None])
        with self.assertRaises(RuntimeError):
            r.restore(self.temp,{})
        self.assertEqual([x.args[2] for x in restore.call_args_list],[2,1,0])

    def test_changed_main_stops_at_guard(self):
        n.PLAN = dict(base=self.rev, authorization=self.auth)
        check = self.mock(n,"command",side_effect=[b"",b"old refs/heads/main"])
        with self.assertRaises(RuntimeError):
            n.verify_origin()
        self.assertEqual(check.call_args_list[0].args[3], "approval.py")

    def test_timer_verification_checks_date_and_state(self):
        plan = dict(kind="watch",slot=self.day+"-auto",date=self.day,trialOnly=False)
        self.run.side_effect = [b"",b"enabled",b"active",b"waiting",b"next",b"0",b""]
        with self.assertRaises(RuntimeError):
            p.arm(self.temp,plan,"a"*64)
        self.assertTrue((self.temp/"cancelled").exists())
        self.run.assert_called_with("systemctl","disable","--now","recipeboibot-night-watch-20261228auto.timer")
        epoch = int(a.start(self.day).timestamp())+180
        self.run.side_effect = [b"",b"enabled",b"active",b"waiting",b"next",str(epoch).encode()]
        p.arm(self.temp/"separate",plan,"a"*64)


if __name__=="__main__":
    unittest.main()
