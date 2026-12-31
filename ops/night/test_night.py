"""Local and server-side isolated tests. No network, timer or Docker calls."""
import contextlib
import datetime as dt
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch, call
import night as n
import install


class Night(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        self.stack = stack
        self.home = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.object(n, "HOME", self.home))
        stack.enter_context(contextlib.redirect_stdout(io.StringIO()))
        self.start = dt.datetime(2026, 12, 25, 0, tzinfo=dt.timezone.utc).timestamp()
        n.PLAN = {"date":"2026-12-25", "kind":"release", "revision":"a"*40, "base":"b"*40, "live":"c"*40,
                  "image":"old", "testAt":self.start-3600, "passed":1578, "expectedSource":"d"*64}
        (self.home/"release.tgz").write_bytes(b"fixture")
        n.PLAN["checksum"] = n.digest(self.home/"release.tgz")
        n.PLAN["checks"] = dict.fromkeys(["approved","support","monitoring","drafts","fulfillment",
                                          "recipient","browserProfiles","preflight"],True)
        n.PLAN["checks"].update(revision=n.PLAN["revision"], base=n.PLAN["base"], date=n.PLAN["date"],
                                expectedTests=1578, archiveSHA256=n.PLAN["checksum"],sourceSHA256="d"*64)
        self.cmd = self.mock("command")
        self.alert = self.mock("alert")

    def mock(self, name, **kwargs):
        return self.stack.enter_context(patch.object(n,name,**kwargs))

    def test_budget_and_split_predecessor(self):
        mib = 1024**2
        self.assertEqual(n.space_budget(0,156*mib), (6144 + 1024 + 640)*mib)
        self.assertEqual(n.space_budget(1,156*mib), (6144 + 640)*mib)
        self.assertEqual(n.space_budget(2,156*mib), (6144 + 320)*mib)
        self.assertGreater(n.space_budget(0,256*mib), n.space_budget(0,156*mib))
        with patch.object(n.shutil,"disk_usage") as capacity:
            capacity.return_value.free = (6144 + 1024 + 640)*mib
            with self.assertRaises(RuntimeError): n.check_space(0,self.home/"release.tgz",True)
            n.check_space(0,self.home/"release.tgz")
        n.PLAN.update(testLive="e"*40,testImage="test")
        snap=self.mock("snapshot",return_value=["e"*40,"c"*40,"c"*40])
        images=self.mock("images",return_value=["test"]*2+["old"]*4)
        n.verify_base(0)
        images.return_value[1]="wrong"
        with self.assertRaises(RuntimeError): n.verify_base(0)
        snap.return_value[0]="a"*40
        images.return_value[:2]=["new"]*2
        n.verify_base(1)

    def test_calendar(self):
        s = install.calendar(n.PLAN["date"], "release")
        self.assertIn("2026-12-25 03:00:00 Europe/Moscow", s)
        self.assertIn("Persistent=no", s)
        self.assertNotIn("OnCalendar",install.calendar(n.PLAN["date"], "rehearse"))
        self.assertIn("03:03/2:00",install.calendar(n.PLAN["date"], "watch"))

    def test_timing(self):
        for delta in [-86400,-1,180,3600,7200,86400]:
            self.assertFalse(n.in_window("begin",self.start+delta))
        self.assertTrue(n.in_window("begin",self.start))
        for mode,limit in zip(("test","production","max","switch"),(900,3000,4200,4800)):
            self.assertTrue(n.in_window(mode,self.start+limit-1))
            self.assertFalse(n.in_window(mode,self.start+limit))

    def test_gate(self):
        n.qualified(self.start)
        with self.assertRaises(RuntimeError):
            n.qualified(self.start+86400)
        n.PLAN["checks"]["support"] = False
        with self.assertRaises(RuntimeError):
            n.qualified(self.start)
        n.PLAN["checks"]["support"] = True
        n.PLAN["checks"]["revision"] = "0"*40
        with self.assertRaises(RuntimeError):
            n.qualified(self.start)

    def test_damaged_artifact(self):
        (self.home/"release.tgz").write_bytes(b"different")
        with self.assertRaises(RuntimeError):
            n.qualified(self.start)

    def test_previous_or_duplicate(self):
        self.mock("snapshot",return_value=[n.PLAN["live"]]*3)
        self.mock("images",return_value=["old"]*6)
        n.verify_base(0)
        with self.assertRaises(RuntimeError): n.verify_base(1)
        self.mock("in_window",return_value=True)
        (self.home/"rehearsed").touch()
        (self.home/"started").touch()
        with self.assertRaises(FileExistsError): n.deploy()
        self.cmd.assert_not_called()

    def test_daytime_no_write(self):
        self.mock("in_window",return_value=False)
        with self.assertRaises(RuntimeError): n.deploy()
        self.assertFalse((self.home/"started").exists())
        self.cmd.assert_not_called()

    def test_marker_preflight_failure_stops_everything(self):
        self.mock("in_window",return_value=True)
        self.mock("preflight",side_effect=RuntimeError("fail"))
        self.mock("snapshot",return_value=[n.PLAN["live"]]*3)
        self.mock("images",return_value=["old"]*6)
        marker = self.mock("mark")
        switch = self.mock("switch")
        (self.home/"rehearsed").touch()
        with self.assertRaises(RuntimeError): n.deploy()
        self.assertEqual(marker.call_args_list,[call("started"),call("failed")])
        switch.assert_not_called()
        with self.assertRaises(FileExistsError): n.deploy()

    def simulate(self, fail_at=None):
        self.mock("in_window",return_value=True)
        self.mock("preflight")
        self.mock("UPLOAD",new=self.home)
        self.mock("at_rest")
        self.mock("qualified")
        self.mock("upgrade_monitor")
        self.mock("verify_base")
        self.mock("check_space")
        self.mock("guard_script",side_effect=lambda label: label+".sh")
        self.mock("verify_origin")
        self.mock("max_check")
        self.mock("landing")
        self.mock("images",return_value=["old"]*6)
        self.mock("snapshot",return_value=[n.PLAN["live"]]*3)
        self.mock("audit")
        self.mock("routes_twice",return_value=True)
        n.PLAN["receipt"]="fixture"
        marker=self.mock("mark")
        (self.home/"rehearsed").touch()
        apps=[]
        def execute(*args, **kwargs):
            if args[0] in ("bash","sh"):
                apps.append(args[1])
                if args[1]==fail_at:
                    raise RuntimeError("stage failed")
        self.cmd.side_effect=execute
        if fail_at:
            with self.assertRaises(RuntimeError): n.deploy()
        else:
            self.assertTrue(n.deploy())
        with self.assertRaises(FileExistsError): n.deploy()
        return apps,marker.call_args_list

    def test_full_path_and_repeat(self):
        apps,events=self.simulate()
        self.assertEqual(apps,["test.sh","production.sh","max.sh"])
        self.assertEqual(events,[call("started"),call("monitor"),call("complete")])

    def test_family_scope_switches_production_once(self):
        n.PLAN["scope"]="family-live"
        apps,events=self.simulate()
        self.assertEqual(apps,["production.sh"])
        callargs=next(c.args for c in self.cmd.call_args_list if c.args[0]=="sh")
        self.assertEqual(callargs[3],self.home/("recipeboibot-release-"+n.PLAN["revision"]+".tgz"))
        self.assertEqual(len(callargs),6)
        self.assertEqual(events,[call("started"),call("monitor"),call("complete")])

    def test_family_failure_never_changes_other_targets(self):
        n.PLAN["scope"]="family-live"
        apps,events=self.simulate("production.sh")
        self.assertEqual(apps,["production.sh"])
        self.assertEqual(events[-1],call("failed"))

    def test_family_scope_rejects_bad_target_and_image_drift(self):
        n.PLAN["scope"]="unknown"
        with self.assertRaises(RuntimeError): n.website_only()
        n.PLAN["scope"]="family-live"
        for i in [0,2]:
            with self.assertRaises(RuntimeError): n.switch(i,self.home/"release.tgz")
        self.cmd.assert_not_called()
        snap=self.mock("snapshot",return_value=[n.PLAN["live"]]*3)
        images=self.mock("images",return_value=[n.PLAN["image"]]*6)
        n.verify_base(0)
        n.verify_base(1)
        with self.assertRaises(RuntimeError): n.verify_base(2)
        snap.return_value[1]=n.PLAN["revision"]
        images.return_value[2:4]=["new"]*2
        n.verify_base(2)
        n.verify_base(3)
        for index in [0,1,2,3,4,5]:
            saved=images.return_value[index]
            images.return_value[index]="unexpected"
            with self.assertRaises(RuntimeError): n.verify_base(3)
            images.return_value[index]=saved

    def test_family_preflight_uses_old_shell_and_new_shell_after_switch(self):
        n.PLAN.update(scope="family-live",landing={"live":"a"*24})
        self.mock("in_window",return_value=True)
        self.cmd.return_value=b'{"release":"aaaaaaaaaaaaaaaaaaaaaaaa"}'
        with patch.object(Path,"read_text",return_value="include /var/www/dishfinder-family/live/releases/"+"a"*24+"/route.conf;"):
            n.landing("live")
            self.assertEqual(self.cmd.call_args.args[-2:],("live-before","check"))
            n.landing("live",True)
            self.assertEqual([x.args[-2:] for x in self.cmd.call_args_list[-2:]],[("live","check"),("live","apply")])

    def test_production_failure_blocks_max(self):
        apps,events=self.simulate("production.sh")
        self.assertEqual(apps,["test.sh","production.sh"])
        self.assertEqual(events,[call("started"),call("monitor"),call("failed")])

    def test_failed_test_blocks_both(self):
        apps,events=self.simulate("test.sh")
        self.assertEqual(apps,["test.sh"])
        self.assertEqual(events[-1],call("failed"))

    def test_observer_status(self):
        n.PLAN["kind"]="watch"
        self.mock("age",return_value=183)
        for events,expected in [({"trial"},"missing"), ({"started"},"running"),
                                ({"started","failed"},"failed"), ({"started","attention"},"routes"),
                                ({"started","complete"},"complete")]:
            with patch.object(n,"observed",side_effect=events.__contains__):
                self.assertEqual(n.check_status(),expected)
        self.cmd.assert_not_called()

    def test_dry_receipt_is_not_start(self):
        n.PLAN["kind"]="watch"
        self.mock("age",return_value=181)
        self.mock("observed",side_effect=lambda key:key=="trial")
        with patch.object(n.time,"sleep"): n.watch()
        self.alert.assert_called_once_with("missing")
        self.assertFalse((self.home/"seen").exists())

    def test_unavailable_is_not_missed_start(self):
        n.PLAN["kind"]="watch"
        self.mock("age",return_value=181)
        self.mock("observed",side_effect=OSError())
        with patch.object(n.time,"sleep"): n.watch()
        self.alert.assert_called_once_with("transport")

    def test_positive_then_replay(self):
        n.PLAN["kind"]="watch"
        self.mock("age",return_value=600)
        self.mock("observed",side_effect={"trial","started","complete","monitor"}.__contains__)
        self.mock("upgrade_monitor")
        n.PLAN["files"]={n.MON.name:"ok"}
        self.mock("digest",return_value="ok")
        post=self.mock("routes_twice",return_value=True)
        n.watch()
        n.watch()
        post.assert_called_once_with(True)
        self.alert.assert_not_called()

    def test_routing_requires_seven_fresh_successes(self):
        stamp = n.time.time()
        names = ["Вход в MAX","MAX через Москву","MAX через Петербург","Страница семейного меню",
                 "Сайт dishfinder.ru","Сайт dishfinder.ru на 8443","Меню Telegram на 8443"]
        entry = {"successes":1,"lastCheckedAt":stamp*1000,"lastSuccessAt":stamp*1000}
        data = {"targets":{k:{"routes":{"full-page":entry}} for k in names}}
        self.cmd.return_value=n.json.dumps(data)
        self.assertAlmostEqual(n.recent_routes(False,stamp-1),stamp)
        with self.assertRaises(RuntimeError): n.recent_routes(False,stamp+1)
        entry["successes"]=0
        self.cmd.return_value=n.json.dumps(data)
        with self.assertRaises(RuntimeError): n.recent_routes(False,stamp-1)
        del data["targets"][names[0]]
        self.cmd.return_value=n.json.dumps(data)
        with self.assertRaises(KeyError): n.recent_routes(False,stamp-1)


if __name__ == "__main__":
    unittest.main()
