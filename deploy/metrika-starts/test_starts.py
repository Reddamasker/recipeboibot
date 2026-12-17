"""Run in isolation with python -B deploy/metrika-starts/test_starts.py."""
from contextlib import closing
from pathlib import Path
import io
import json
from unittest import mock
import sqlite3
import tempfile
import unittest
import urllib.error
import starts as s


NOW = 1797498000
OPEN = s.iso(NOW - 200)
START = s.iso(NOW - 180)
TAGS = dict(campaign=s.SLUG, campaign_id=s.CAMPAIGN, utm_campaign=s.UTM, utm_source='ya', utm_medium='cpc', yclid='12345678901234567890')


class Attribution(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.paths = [Path(tmp.name)/f"{which}.sqlite" for which in ('telegram','max')]
        self.tg, self.mx = (sqlite3.connect(path) for path in self.paths)
        for db in self.tg, self.mx:
            self.addCleanup(db.close)
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE tagged_bot_starts (click_token, campaign, started_at, is_returning, user_id);
                CREATE TABLE users(id PRIMARY KEY,telegram_id,created_at);
                INSERT INTO users(id,telegram_id) VALUES (1,'external'),(2,'owner'),(3,'private-test:1');
                CREATE TABLE user_ad_attributions(user_id PRIMARY KEY,campaign,click_token,platform,bound_at,entry_kind);
                CREATE TABLE product_events(user_id,event,step,detail_json,created_at);
                CREATE TABLE acquisition_starts(user_id PRIMARY KEY,click_token,campaign,started_at);
                CREATE TABLE catalog_recipe_grants(user_id,flow_id);
            """)
        self.tg.executescript("""
            CREATE TABLE landing_visits(id,opened_at,campaign,click_token,max_click_token,tags_json);
            CREATE TABLE landing_direct_links(visit_id,platform,token);
            CREATE TABLE catalog_journey_visits(flow_id,local_origin,internal);
            CREATE TABLE catalog_journey_outcomes(flow_id,event,created_at,platform,is_returning);
            CREATE TABLE catalog_transfers(flow_id,target,click_token,campaign);
        """)

    def visit(self, n=1, **change):
        tags = dict(TAGS, **change)
        self.tg.execute("INSERT INTO landing_visits VALUES(?,?,NULL,NULL,NULL,?)", (n, OPEN, json.dumps(tags)))
        for platform in ('telegram','max'):
            self.tg.execute('INSERT INTO landing_direct_links VALUES(?,?,?)',(n,platform,platform+str(n)))

    def start(self, n=1, platform='max', at=START, returning=0, user=1, campaign='site-landing'):
        db = self.tg if platform=='telegram' else self.mx
        db.execute('INSERT INTO tagged_bot_starts VALUES(?,?,?,?,?)',(platform+str(n),campaign,at,returning,user))

    def card(self,n,platform,internal=0,returning=0,event='catalog_bot_started',local=1):
        self.tg.execute("INSERT INTO catalog_journey_visits VALUES(?,?,?)",(n,local,internal))
        self.tg.execute('INSERT INTO catalog_journey_outcomes VALUES(?,?,?,?,?)',(n,event,START,platform,returning))

    def app(self, n=1, user=1, platform='max', created=OPEN, campaign='site-landing', bound=START):
        db = self.mx if platform == 'max' else self.tg
        db.execute('UPDATE users SET created_at=? WHERE id=?',(created,user))
        db.execute('INSERT INTO user_ad_attributions VALUES(?,?,?,?,?,?)',
                   (user,campaign,platform+str(n),platform,bound,'app_entry'))

    def boot(self, user=1, platform='max', status=200, at=START, event='operation_finished'):
        db = self.mx if platform == 'max' else self.tg
        db.execute("INSERT INTO product_events VALUES(?,?,'boot',?,?)",
                   (user,event,json.dumps(dict(status=status)),at))

    def test_signed_app_entry_needs_success_and_uses_first_success_time(self):
        self.visit()
        self.app()
        self.boot(status=403)
        self.boot(event='screen_view')
        self.boot(at=s.iso(NOW-59))
        self.assertEqual(self.read(),({},0))
        self.boot(at=s.iso(NOW-175))
        self.boot(at=s.iso(NOW-160))
        self.assertEqual(list(self.read()[0].values()),[(TAGS['yclid'],NOW-175,'max','app')])
        self.start(at=s.iso(NOW-100))
        self.assertEqual(list(self.read()[0].values()),[(TAGS['yclid'],NOW-175,'max','app')])

    def test_first_boot_cannot_be_credited_again_to_later_chat_or_card_click(self):
        self.visit()
        self.app()
        self.boot(at=s.iso(NOW-181))
        self.mx.execute('UPDATE user_ad_attributions SET bound_at=?',(s.iso(NOW-182),))
        self.visit(2,yclid='222')
        self.start(2)
        self.visit(3,yclid='333')
        self.card(3,'max')
        self.tg.execute("INSERT INTO catalog_transfers VALUES(3,'x','card','site-landing')")
        self.mx.execute("INSERT INTO acquisition_starts VALUES(1,'card','site-landing',?)",(START,))
        self.assertEqual(list(self.read()[0].values()),[(TAGS['yclid'],NOW-181,'max','app')])
        self.mx.execute('DELETE FROM acquisition_starts')
        self.mx.execute('INSERT INTO catalog_recipe_grants VALUES(1,3)')
        self.assertEqual(len(self.read()[0]),1)

    def test_app_filters_and_click_ledger_survive_a_route_change(self):
        self.visit()
        for user in (1,2,3):
            self.app(user=user,created=s.iso(NOW-201) if user==1 else OPEN)
            self.boot(user=user)
        self.assertEqual(self.read(),({},0))
        self.mx.execute('UPDATE users SET created_at=? WHERE id=1',(OPEN,))
        self.mx.execute("UPDATE user_ad_attributions SET platform='telegram' WHERE user_id=1")
        self.assertEqual(self.read(),({},0))
        self.mx.execute("UPDATE user_ad_attributions SET platform='max',campaign='other' WHERE user_id=1")
        self.assertEqual(self.read(),({},0))
        self.start(platform='telegram',at=s.iso(NOW-100))
        before=self.read()[0]
        self.mx.execute("UPDATE user_ad_attributions SET campaign='site-landing' WHERE user_id=1")
        after=self.read()[0]
        self.assertEqual(list(after.values()),[(TAGS['yclid'],NOW-180,'max','app')])
        with closing(s.ledger(':memory:')) as out:
            api=Fake()
            s.deliver(out,api,before,NOW)
            s.deliver(out,api,after,NOW)
            self.assertEqual(api.posts,1)

    def test_earlier_organic_boot_or_chat_cannot_be_reassigned(self):
        self.visit()
        self.app()
        self.boot()
        self.boot(at=s.iso(NOW-190))
        self.app(platform='telegram')
        self.boot(platform='telegram')
        self.tg.execute("INSERT INTO acquisition_starts VALUES(1,NULL,NULL,?)",(OPEN,))
        self.assertEqual(self.read(),({},0))

    def read(self,since=NOW-300):
        for db in self.tg,self.mx:
            db.commit()
        with closing(s.reader(*self.paths)) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db.execute("DELETE FROM tg.users")
            return s.select_starts(db,['owner'],since,NOW)

    def test_only_confirmed_first_starts_and_missed_beacons(self):
        self.visit()
        self.assertEqual(self.read(),({},0))
        self.start()
        self.assertEqual(list(self.read()[0].values()),[(TAGS['yclid'],NOW-180,'max','link')])
        self.visit(2,yclid='777')
        self.start(2,'telegram')
        self.assertEqual(len(self.read()[0]),2)
        self.assertEqual(self.read(NOW-199),({},0))

    def test_reject_other_campaign_wrong_time_repeats_and_internal(self):
        changes=[dict(campaign_id='716018649'),dict(utm_campaign='wrong'),dict(utm_medium='social'),dict(utm_source='fake'),dict(campaign='wrong')]
        for i,change in enumerate(changes):
            self.visit(i,**change)
            self.start(i)
        for i,flags in enumerate([dict(at=s.iso(NOW-201)),dict(at=s.iso(NOW+1)),dict(returning=1),dict(user=2),dict(user=3),dict(campaign='other')],10):
            self.visit(i)
            self.start(i,**flags)
        self.assertEqual(self.read(),({},0))

    def test_card_paths_and_one_conversion_per_click(self):
        for i in range(1,8):
            self.visit(i,yclid=str(i))
        self.card(1,'max')
        self.card(2,'telegram')
        self.card(3,'max',internal=1)
        self.card(4,'max',returning=1)
        self.card(5,'telegram',event='catalog_recipe_saved')
        self.card(6,'max',local=0)
        self.card(7,'max',event='catalog_handoff_ready')
        self.visit(8,yclid='2')
        self.start(8,at=s.iso(NOW-150))
        self.start(1,'telegram',at=s.iso(NOW-100))
        self.assertEqual(sorted(self.read()[0].values()),[('1',NOW-180,'max','card'),('2',NOW-180,'telegram','card')])

    def test_never_use_untrusted_values_or_fallback(self):
        for n,bad in enumerate(['',None,'0','foo','1,2','=9+1','1\r\nhi','0'*129]):
            self.visit(n,yclid=bad,client_id='12345')
            self.start(n)
        self.assertEqual(self.read(),({},8))


class Fake:
    def __init__(self):
        self.posts = 0
        self.receipts = {}
        self.reject = None

    def send(self, tag, rows):
        self.posts += 1
        if self.reject == 'auth':
            raise urllib.error.HTTPError('not-used',403,'forbidden',{},None)
        r = dict(comment=tag,id=self.posts,status='UPLOADED',source_quantity=len(rows),
                 line_quantity=len(rows),linked_quantity=len(rows),client_id_type="YCLID")
        self.receipts[tag] = r
        if self.reject == 'timeout':
            raise TimeoutError()
        return r

    def find(self, tag, remote):
        return self.receipts.get(tag)

    def verify(self):
        if self.reject == 'wrong-goal':
            raise ValueError()


class Delivery(unittest.TestCase):
    def setUp(self):
        self.db = s.ledger(':memory:')
        self.addCleanup(self.db.close)
        self.api = Fake()
        self.events = {'digest': (TAGS['yclid'], NOW-180,'max','card')}

    def send(self):
        return s.deliver(self.db,self.api,self.events,NOW)

    def test_minimal_csv_no_sensitive_fields(self):
        raw, content = s.multipart(list(self.events.values()))
        self.assertTrue(content.startswith('multipart/form-data; boundary='))
        csv = raw.split(b'\r\n\r\n',1)[1].split(b'\r\n--')[0].decode()
        self.assertEqual(csv, f"Yclid,Target,DateTime\r\n{TAGS['yclid']},dishfinder_first_bot_start,{NOW-180}\r\n")

    def test_transport_scope_endpoint_and_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "read").write_text("reader-only")
            (directory / "upload").write_text("sender-only")
            api = s.Metrika(directory)
            api.opener = mock.Mock()
            receipt = dict(id=19,status="UPLOADED",comment="DFStartabc")
            def reply(body):
                return io.BytesIO(json.dumps(body).encode())
            api.opener.open.side_effect = [
                reply({"goals":[{"id":s.GOAL,"status":"Active","type":"action",
                                "conditions":[{"url":s.TARGET,"type":"exact"}]}]}),
                reply({"uploading":receipt}), reply({"uploading":receipt}),
                reply({"uploadings":[receipt]})]
            api.verify()
            self.assertEqual(api.send("DFStartabc",list(self.events.values())),receipt)
            self.assertEqual(api.find("DFStartabc",19),receipt)
            self.assertEqual(api.find("DFStartabc",None),receipt)
            reqs = [call.args[0] for call in api.opener.open.call_args_list]
            self.assertEqual([r.get_method() for r in reqs],["GET","POST","GET","GET"])
            self.assertEqual([r.get_header("Authorization") for r in reqs],
                ["OAuth reader-only","OAuth sender-only","OAuth reader-only","OAuth reader-only"])
            self.assertEqual(reqs[1].full_url,s.API+"/offline_conversions/upload?type=BASIC&comment=DFStartabc")
            self.assertEqual(reqs[2].full_url,s.API+"/offline_conversions/uploading/19")
            self.assertTrue(reqs[1].get_header("Content-type").startswith("multipart/form-data; boundary="))
            self.assertNotIn(TAGS['yclid'],reqs[1].full_url)

    def test_no_traffic_no_post(self):
        self.events.clear()
        self.assertEqual(self.send(),{})
        self.assertEqual(self.api.posts,0)

    def test_duplicate_after_restart_and_post_timeout(self):
        self.api.reject='timeout'
        with self.assertRaises(TimeoutError):self.send()
        self.assertEqual(self.send(),{'UPLOADED':1})
        r=next(iter(self.api.receipts.values()))
        r.update(status='PROCESSED')
        self.assertEqual(self.send(),{'PROCESSED':1})
        self.assertEqual(self.send(),{'PROCESSED':1})
        self.assertEqual(self.api.posts,1)
        self.assertNotIn(TAGS['yclid'],' '.join(self.db.iterdump()))

    def test_missing_receipt_not_reposted(self):
        self.api.reject='timeout'
        with self.assertRaises(TimeoutError):self.send()
        self.api.receipts.clear()
        self.assertEqual(self.send(),{'SENDING':1})
        self.assertEqual(self.api.posts,1)

    def test_wrong_goal_and_retry_after_explicit_refusal(self):
        self.api.reject='wrong-goal'
        with self.assertRaises(ValueError):self.send()
        self.assertEqual(self.api.posts,0)
        self.api.reject='auth'
        with self.assertRaises(urllib.error.HTTPError) as caught: self.send()
        caught.exception.close()
        self.api.reject=None
        self.assertEqual(self.send(),{'UPLOADED':1})
        self.assertEqual(self.api.posts,2)

    def test_real_basic_receipt_and_recheck_without_reposting(self):
        self.send()
        receipt = next(iter(self.api.receipts.values()))
        del receipt["client_id_type"]
        receipt.update(status="PROCESSED", type="BASIC", linked_quantity=0)
        self.assertEqual(self.send(), {"REVIEW": 1})
        receipt["linked_quantity"] = 1
        self.assertEqual(self.send(), {"PROCESSED": 1})
        self.assertEqual(self.send(), {"PROCESSED": 1})
        self.assertEqual(self.api.posts, 1)

    def test_receipt_must_confirm_all_links_and_the_expected_type(self):
        self.send()
        receipt = next(iter(self.api.receipts.values()))
        receipt.update(status="PROCESSED", type="BASIC", client_id_type="CLIENT_ID")
        self.assertEqual(self.send(), {"REVIEW": 1})
        del receipt["linked_quantity"]
        receipt["client_id_type"] = "YCLID"
        self.assertEqual(self.send(), {"REVIEW": 1})
        receipt["linked_quantity"] = 1
        receipt["type"] = "OTHER"
        self.assertEqual(self.send(), {"REVIEW": 1})
        self.assertEqual(self.api.posts, 1)

    def test_partial_and_unlinked_are_not_success(self):
        self.send()
        next(iter(self.api.receipts.values())).update(status='PROCESSED',line_quantity=0)
        self.assertEqual(self.send(),{'REVIEW':1})
        self.events={'other':('56789',NOW-180,'telegram','link')}
        self.send()
        list(self.api.receipts.values())[-1].update(status='LINKAGE_FAILURE')
        self.assertEqual(self.send(),{'REVIEW':1,'LINKAGE_FAILURE':1})


if __name__ == '__main__':
    unittest.main()
