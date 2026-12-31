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


class FamilyPayment(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.executescript("""
            ATTACH DATABASE ':memory:' AS tg;
            CREATE TABLE tg.family_web_attribution(visit PRIMARY KEY, yclid, campaign_id, created_at, consent_version);
            CREATE TABLE tg.family_order_attribution(order_id PRIMARY KEY, visit);
            CREATE TABLE tg.family_web_orders(id PRIMARY KEY,inv_id,created_at,paid_at,amount_kopeks,mode,confirmation_hash,claimed_at,user_id);
            CREATE TABLE tg.family_web_max_orders(order_id PRIMARY KEY,owner_hash,internal);
            CREATE TABLE tg.users(id PRIMARY KEY,telegram_id);
            INSERT INTO tg.users VALUES(11,'internal'),(12,'private-test:1'),(13,'external');
        """)
        self.yclid = '933344455566677788899'
        self.db.execute("INSERT INTO tg.family_web_attribution VALUES('a',?,'321',?,?)",
                        (self.yclid, s.iso(NOW-1800), s.FAMILY_CONSENT))
        self.db.execute("INSERT INTO tg.family_order_attribution VALUES('local-order-id','a')")
        self.db.execute("INSERT INTO tg.family_web_orders VALUES('local-order-id',800000000003,?,?,34900,'live',?,NULL,NULL)",
                        (s.iso(NOW-1600), s.iso(NOW-900), 'a'*64))

    def select(self):
        return s.select_family(self.db, ['internal'], '321', NOW)

    def test_one_paid_order_is_uploaded_once_for_both_ids_or_client_alone(self):
        self.db.executescript("""
            DELETE FROM tg.family_order_attribution;
            CREATE TABLE tg.family_order_clicks(order_id PRIMARY KEY,yclid,campaign_id,ad_id,basis,created_at);
            CREATE TABLE tg.family_order_clients(order_id PRIMARY KEY,client_id,removal_hash,created_at);
            CREATE TABLE tg.family_funnel_grants(removal_hash PRIMARY KEY,version,created_at);
            CREATE TABLE tg.family_order_click_blocks(digest PRIMARY KEY);
        """)
        cid = '1797481287123456789'
        self.db.execute("INSERT INTO tg.family_funnel_grants VALUES('hash','family-funnel-20261221-v1',?)", (s.iso(NOW-1800),))
        self.db.execute("INSERT INTO tg.family_order_clients VALUES('local-order-id',?,'hash',?)", (cid, s.iso(NOW-1600)))
        def select():
            return s.select_family(self.db, ['internal'], '717740041', NOW)
        alone = select()
        self.assertEqual(list(alone.values()), [(None,NOW-900,cid,34900)])
        self.assertIn('ClientId,Target,DateTime,Price,Currency\r\n'+cid+',dishfinder_family_paid,',
                      s.multipart(list(alone.values()), family=True)[0].decode())
        self.assertEqual(self.select(), {})
        self.db.execute("INSERT INTO tg.family_order_click_blocks VALUES('hash')")
        self.assertEqual(select(), {})
        self.db.execute("DELETE FROM tg.family_order_click_blocks")
        self.db.execute("INSERT INTO tg.family_order_clicks VALUES('local-order-id',?,'717740041','1930174373516323420',?,?)",
                        (self.yclid, s.ORDER_SOURCE, s.iso(NOW-1600)))
        both = select()
        self.db.execute("UPDATE tg.family_funnel_grants SET version='family-direct-20261231-v1'")
        self.assertEqual(select(), both)
        self.db.execute("UPDATE tg.family_funnel_grants SET version='unknown'")
        self.assertEqual(list(select().values()), [(self.yclid,NOW-900,None,34900)])
        self.assertEqual(set(alone), set(both))
        self.assertEqual(list(both.values()), [(self.yclid,NOW-900,cid,34900)])
        text = s.multipart(list(both.values()), family=True)[0].decode()
        self.assertIn('Yclid,ClientId,Target,DateTime,Price,Currency\r\n'+self.yclid+','+cid+',dishfinder_family_paid,', text)
        self.assertNotIn('local-order-id', text)
        for candidates in (alone,both):
            out=s.ledger(':memory:')
            self.addCleanup(out.close)
            api=Fake()
            s.deliver(out,api,candidates,NOW,prefix='DFFamily')
            receipt=next(iter(api.receipts.values()))
            receipt.update(status='PROCESSED',client_id_type='CLIENT_ID')
            states=s.deliver(out,api,both,NOW+60,prefix='DFFamily')
            self.assertEqual(states, {'PROCESSED':1})
            self.assertEqual(api.posts,1)
        self.db.execute("UPDATE tg.family_web_orders SET paid_at=NULL")
        self.assertEqual(select(), {})

    def test_split_batches_preserve_receipts_and_reject_unlinked_sales(self):
        out=s.ledger(':memory:')
        self.addCleanup(out.close)
        api=Fake()
        candidates={'one':(None,NOW-500,'99',20000),'two':('12345',NOW-420,None,34900),'three':('678',NOW-412,'777',20000)}
        for i in range(4):
            s.deliver(out,api,candidates,NOW+i,prefix='DFFamily')
        self.assertEqual(api.posts,3)
        for tag,r in api.receipts.items():
            r.update(status='PROCESSED',linked_quantity=0)
        self.assertEqual(s.deliver(out,api,candidates,NOW+10,prefix='DFFamily'),{'REVIEW':3})
        self.assertEqual(api.posts,3)

    def test_checkout_source_without_visit_or_recorder(self):
        self.db.executescript("""
            CREATE TABLE tg.family_order_clicks(order_id PRIMARY KEY,yclid,campaign_id,ad_id,basis,created_at);
            DELETE FROM tg.family_order_attribution;
            DELETE FROM tg.family_web_attribution;
        """)
        self.db.execute("INSERT INTO tg.family_order_clicks VALUES('local-order-id',?,'717740041','1930174373516323420',?,?)",
                        (self.yclid, s.ORDER_SOURCE, s.iso(NOW-1600)))
        def select():
            return s.select_family(self.db, ['internal'], '717740041', NOW)
        events = select()
        self.assertEqual(list(events.values()), [(self.yclid, NOW-900, None, 34900)])
        self.assertEqual(self.select(), {})
        body = s.multipart(list(events.values()),family=True)[0].decode()
        self.assertIn(self.yclid + ',dishfinder_family_paid,'+str(NOW-900)+',349.00,RUB', body)
        self.assertNotIn('local-order-id',body)
        self.assertNotIn('717740041',body)
        out = s.ledger(':memory:')
        self.addCleanup(out.close)
        api = Fake()
        for i in range(2):
            s.deliver(out, api, select(), NOW+i, prefix='DFFamily')
        self.assertEqual(api.posts,1)
        for sql in ["UPDATE tg.family_order_clicks SET basis='old'",
                    "UPDATE tg.family_order_clicks SET ad_id='1'",
                    "UPDATE tg.family_order_clicks SET campaign_id='321'",
                    "UPDATE tg.family_order_clicks SET created_at='2020-01-01'",
                    "UPDATE tg.family_web_orders SET paid_at=NULL",
                    "UPDATE tg.family_web_orders SET confirmation_hash=NULL",
                    "UPDATE tg.family_web_orders SET user_id=11,claimed_at=paid_at",
                    "INSERT INTO tg.family_web_max_orders VALUES('local-order-id','hash',1)",
                    "DELETE FROM tg.family_order_clicks"]:
            with self.subTest(sql=sql):
                self.db.execute('SAVEPOINT check_link')
                self.db.execute(sql)
                self.assertEqual(select(), {})
                self.db.execute('ROLLBACK TO check_link')
                self.db.execute('RELEASE check_link')

    def test_paid_independent_of_bot_delivery_and_receipt_stays_local(self):
        events = self.select()
        self.assertEqual(list(events.values()), [(self.yclid, NOW-900, None, 34900)])
        self.db.execute("UPDATE tg.family_web_orders SET claimed_at=?,user_id=13", (s.iso(NOW-800),))
        self.assertEqual(events,self.select())
        text = s.multipart(list(events.values()),family=True)[0].decode()
        self.assertIn("Yclid,Target,DateTime,Price,Currency\r\n" + self.yclid +
                      ",dishfinder_family_paid,"+str(NOW-900)+",349.00,RUB\r\n",text)
        self.assertNotIn('local-order-id', text)
        self.assertNotIn('external', text)
        self.assertNotIn('dishfinder_first_bot_start',text)
        out = s.ledger(':memory:')
        self.addCleanup(out.close)
        api = Fake()
        for i in range(2):
            s.deliver(out, api, self.select(), NOW+i, prefix='DFFamily')
        self.assertEqual(api.posts,1)
        self.assertTrue(next(iter(api.receipts)).startswith('DFFamily'))
        self.assertNotIn(self.yclid, str(out.execute('SELECT * FROM delivered').fetchall()))

    def test_family_amount_is_bound_to_each_invoice(self):
        old = self.select()
        self.db.execute("UPDATE tg.family_web_orders SET amount_kopeks=20000")
        new = self.select()
        self.assertEqual(list(old), list(new))
        body = s.multipart(list(old.values())+list(new.values()),family=True)[0].decode()
        self.assertEqual(body.count(',349.00,RUB'),1)
        self.assertEqual(body.count(',200.00,RUB'),1)

    def test_only_matched_live_signed_correct_payment_with_current_permission(self):
        for field,value in [('paid_at',None),('paid_at',s.iso(NOW-299)),('paid_at',s.iso(NOW-1900)),
                 ('mode','test'),('mode','preview'),('amount_kopeks',15900),('inv_id',900000000000),
                 ('confirmation_hash',None),('confirmation_hash','z'*64)]:
            with self.subTest(field=field,value=value):
                self.db.execute("SAVEPOINT t")
                self.db.execute("UPDATE tg.family_web_orders SET "+field+"=?", (value,))
                self.assertEqual(self.select(), {})
                self.db.execute("ROLLBACK TO t")
        for field,value in [('campaign_id','unknown'),('consent_version','other'),
                 ('created_at',s.iso(NOW-s.WINDOW-1)),('yclid','=1+1'),('yclid','0')]:
            with self.subTest(field=field):
                self.db.execute("SAVEPOINT t")
                self.db.execute("UPDATE tg.family_web_attribution SET "+field+"=?",(value,))
                self.assertEqual(self.select(),{})
                self.db.execute("ROLLBACK TO t")
        self.db.execute("DELETE FROM tg.family_web_attribution")
        self.assertEqual(self.select(), {})
        for campaign in [s.CAMPAIGN, None, '', '4,5']:
            with self.assertRaises(ValueError):
                s.select_family(self.db, ['internal'], campaign, NOW)

    def test_telegram_and_max_internal_and_removed_accounts(self):
        for user in [11,12,None]:
            self.db.execute("UPDATE tg.family_web_orders SET claimed_at=?,user_id=?", (s.iso(NOW-360),user))
            self.assertEqual(self.select(),{})
        self.db.execute("INSERT INTO tg.family_web_max_orders VALUES('local-order-id','digest',1)")
        self.assertEqual(self.select(),{})
        self.db.execute('UPDATE tg.family_web_max_orders SET internal=0')
        self.assertEqual(len(self.select()),1)

    def test_goal_requires_exact_unique_and_active(self):
        client=s.FamilyMetrika(None)
        goal=dict(id=321,type='action',status='Active',conditions=[dict(type='exact',url=s.FAMILY_TARGET)])
        for goals in [[],[goal,goal],[dict(goal,status='Disabled')],[dict(goal,conditions=[dict(type='exact',url=s.TARGET)])]]:
            with mock.patch.object(client,'call',return_value={'goals':goals}):
                with self.assertRaises(ValueError): client.verify()
        with mock.patch.object(client,'call',return_value={'goals':[goal]}):
            self.assertEqual(client.goal(),321)
            client.verify()


if __name__ == '__main__':
    unittest.main()
