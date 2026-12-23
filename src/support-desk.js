// One local queue per contour. No network, credentials or message contents in metrics.
import { createHash, randomUUID } from 'node:crypto';

const minute = 60_000, day = 24 * 60 * minute;
const hash = value => createHash('sha256').update(value).digest('hex');
const problem = (message, status = 400) => Object.assign(new Error(message), { status });
const inactive = () => problem('Обращение недоступно. Проверьте исходный чат или заказ.', 404);
const changed = () => problem('Данные изменились. Требуется новая проверка.', 409);

export function initSupportDesk(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS support_cases (
      id TEXT PRIMARY KEY, number TEXT UNIQUE NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL, surface TEXT NOT NULL, recipient TEXT NOT NULL, category TEXT NOT NULL,
      priority INTEGER NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      assigned_at INTEGER, due_at INTEGER NOT NULL, turn INTEGER NOT NULL, latest_id TEXT NOT NULL,
      purchase_json TEXT, draft TEXT, drafted_at INTEGER, first_sent_at INTEGER, sent_at INTEGER, confirmed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS support_queue ON support_cases(state,priority,due_at);
    CREATE INDEX IF NOT EXISTS support_origin ON support_cases(platform,recipient,updated_at);
    CREATE TABLE IF NOT EXISTS support_incoming (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES support_cases(id) ON DELETE CASCADE,
      request_hash TEXT UNIQUE NOT NULL, message_id TEXT REFERENCES feedback_messages(id) ON DELETE CASCADE,
      site_text TEXT, created_at INTEGER NOT NULL, delivered_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS support_site_pending ON support_incoming(next_attempt_at)
      WHERE message_id IS NULL AND delivered_at IS NULL;
    CREATE INDEX IF NOT EXISTS support_thread ON support_incoming(case_id,created_at);
    CREATE TABLE IF NOT EXISTS support_replays (
      request_hash TEXT PRIMARY KEY, message_hash TEXT NOT NULL, incoming_id TEXT NOT NULL REFERENCES support_incoming(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS support_replayed ON support_replays(incoming_id);
    CREATE TABLE IF NOT EXISTS support_replies (
      id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES support_cases(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, channel TEXT NOT NULL,
      text TEXT NOT NULL, preview_json TEXT NOT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL, approved_at INTEGER,
      sent_at INTEGER, receipt TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS support_one_reply ON support_replies(case_id,turn)
      WHERE state IN ('sending','uncertain','sent');
    CREATE TABLE IF NOT EXISTS support_control (
      id INTEGER PRIMARY KEY CHECK(id=1), started_at INTEGER NOT NULL, checked_at INTEGER, ready INTEGER
    );
  `);
}

export function supportTransaction(db, action) {
  db.exec('SAVEPOINT support_update');
  try {
    const result = action();
    db.exec('RELEASE support_update');
    return result;
  } catch (error) {
    db.exec('ROLLBACK TO support_update; RELEASE support_update');
    throw error;
  }
}

export function supportOwnerReady(db, settings, env = process.env) {
  if (settings.botPlatform !== 'max') return !!settings.telegramToken && settings.telegramToken !== 'local-preview-only' &&
    /^-?[1-9]\d*$/.test(settings.feedbackChatId);
  const id = settings.maxFeedbackUserId;
  if (!settings.maxToken || !/^[1-9]\d*$/.test(id) ||
      ![env.MAX_ANALYTICS_OWNER_ID,env.MAX_TEST_RESET_USER_ID,env.WEB_LOGIN_OWNER_MAX_ID].every(value => value === id)) return false;
  return !!db.prepare('SELECT 1 FROM users WHERE telegram_id=? AND is_allowed=1').get('max:' + id);
}

export const siteRecipient = orderRef => {
  if (typeof orderRef !== 'string' || !orderRef || orderRef.length > 200) throw inactive();
  return hash('support-site:' + orderRef);
};
const caseById = (db, id) => db.prepare('SELECT * FROM support_cases WHERE id=?').get(id);
const isAccess = category => ['paid_no_access','menu_unavailable'].includes(category);
const label = { paid_no_access: 'Оплатил, доступа нет', menu_unavailable: 'Не открывается меню' };

export function parseSupportMessage(input) {
  const raw = typeof input.message === 'string' ? input.message.trim() : '';
  const quick = !raw && isAccess(input.category);
  const message = quick ? label[input.category] : raw;
  if (!message || message.length > 3000) throw problem('Напишите сообщение длиной от 1 до 3000 символов.');
  if (typeof input.requestKey !== 'string' || !/^[A-Za-z0-9:_-]{8,100}$/.test(input.requestKey))
    throw problem('Не удалось отправить сообщение. Откройте форму ещё раз.');
  const category = isAccess(input.category) ? input.category
    : /оплат|списал|деньги сня|плат[её]ж/iu.test(message) ? 'paid_no_access'
    : /не открыва|не груз|не загружа|нет доступа/iu.test(message) ? 'menu_unavailable' : 'other';
  return { message, quick, category };
}

// Only the result of an authenticated lookup may be passed here, never a form.
export function purchaseFacts(facts) {
  if (!facts || !/^[0-9a-f]{16}$/.test(facts.key)) return null;
  const { key, source, platform, paidAt, claimedAt, requestedAt, visibleAt, expiresAt, errorAt, state } = facts;
  return { key, source, platform, paidAt, claimedAt, requestedAt, visibleAt, expiresAt, errorAt, state };
}

export function draftSupportResponse({ category, platform, purchase }) {
  if (category === 'other') return 'Здравствуйте! Спасибо, что написали. Уточните, пожалуйста, на каком шаге возникла проблема и что Вы видите на экране.';
  const intro = 'Здравствуйте! Простите за неудобства. Повторно платить не нужно. ';
  if (platform === 'site') return intro + 'Мы проверяем Ваше обращение. Сохраните эту страницу заказа, здесь появится ответ.';
  if (!purchase?.paidAt || !purchase.claimedAt) return intro +
    'Чтобы мы могли проверить доступ, откройте помощь в том боте, где оформляли заказ, или на странице заказа. Данные карты и ссылку на меню присылать не нужно.';
  if (purchase.visibleAt) return intro + 'Мы видим, что меню загружалось. Подскажите, пожалуйста, с каким шагом сейчас нужна помощь?';
  return intro + 'Оплату нашли. Мы проверяем открытие меню. Если меню по-прежнему недоступно, напишите нам в этом чате.';
}

export function supportIncoming(db, id) {
  const row = db.prepare(`SELECT i.id, i.case_id, i.message_id, i.site_text, i.created_at AS received,
    i.delivered_at AS notified, i.attempts AS tried, i.next_attempt_at AS retry,
    c.number, c.draft, c.latest_id, c.category, c.platform, c.surface
    FROM support_incoming i JOIN support_cases c ON c.id=i.case_id WHERE i.id=?`).get(id);
  if (!row) return null;
  const message = row.message_id ? db.prepare('SELECT * FROM feedback_messages WHERE id=?').get(row.message_id)
    : { id: row.id, message: row.site_text, source: 'site', telegram_id: '', display_name: 'Покупатель на сайте',
      created_at: new Date(row.received).toISOString(), delivered_at: row.notified, attempts: row.tried, next_attempt_at: row.retry };
  return { ...message, caseId: row.case_id, caseNumber: row.number, category: row.category, platform: row.platform,
    surface: row.surface, draftText: row.latest_id === id ? row.draft : null };
}

export function registerSupportRequest(db, { userId, sender, input, platform, now = Date.now(), purchase, drafts = true }) {
  const site = platform === 'site';
  const surface = site ? 'site' : input.source === 'app' ? 'app' : 'chat';
  const recipient = site ? siteRecipient(input.orderRef) : String(sender.id);
  if (site ? userId != null : !db.prepare('SELECT 1 FROM users WHERE id=? AND telegram_id=?').get(userId, recipient)) throw inactive();
  let { message, quick, category } = parseSupportMessage(input);
  const request = hash(JSON.stringify([platform,recipient,input.requestKey]));
  return supportTransaction(db, () => {
    const prior = db.prepare('SELECT id FROM support_incoming WHERE request_hash=?').get(request);
    if (prior) {
      const row = supportIncoming(db, prior.id);
      if (row.message !== message || input.caseId && input.caseId !== row.caseId) throw changed();
      return { row, repeated: true };
    }
    const replay = db.prepare('SELECT * FROM support_replays WHERE request_hash=?').get(request);
    if (replay) {
      const row = supportIncoming(db,replay.incoming_id);
      if (replay.message_hash !== hash(message) || input.caseId && input.caseId !== row.caseId) throw changed();
      return { row, repeated:true };
    }
    const legacy = !site && db.prepare('SELECT * FROM feedback_messages WHERE user_id=? AND request_key=?').get(userId,input.requestKey);
    if (legacy && legacy.message !== message) throw changed();
    let current = null;
    if (input.caseId) {
      if (typeof input.caseId !== 'string') throw inactive();
      current = caseById(db, input.caseId);
      if (!current || current.platform !== platform || current.recipient !== recipient || current.user_id !== userId) throw inactive();
    } else if (quick || site) {
      current = db.prepare(`SELECT * FROM support_cases WHERE platform=? AND recipient=? AND state<>'confirmed'
        AND (? OR category IN ('paid_no_access','menu_unavailable')) ORDER BY updated_at DESC LIMIT 1`).get(platform,recipient,Number(site));
    }
    // Never reassign a complaint about a previous purchase to a new order.
    const original = JSON.parse(current?.purchase_json || 'null');
    const newerOrder = current && !site && !original?.key && Date.parse(purchase?.claimedAt) > current.created_at;
    if (newerOrder || (original?.key && original.key !== purchase?.key)) {
      if (purchase && !input.caseId) current = null;
      else purchase = original?.key ? { key:original.key, state:'unavailable' } : null;
    }
    // Preserve the key even when the second tap used a different update ID.
    // Replaying it after a reply must not reopen an already handled case.
    if (current?.state === 'open' && quick && (current.category === category || current.category === 'paid_no_access')) {
      db.prepare(`INSERT INTO support_replays(request_hash,message_hash,incoming_id)
        SELECT ?,?,? WHERE (SELECT COUNT(*) FROM support_replays WHERE incoming_id=?)<50`)
        .run(request,hash(message),current.latest_id,current.latest_id);
      return { row:supportIncoming(db,current.latest_id), repeated:true };
    }
    const recent = db.prepare(`SELECT COUNT(*) AS count FROM support_incoming i JOIN support_cases c ON c.id=i.case_id
      WHERE c.platform=? AND c.recipient=? AND i.created_at>?`).get(platform, recipient, now-10*minute).count;
    if (!legacy && recent >= 5) throw problem('Вы уже отправили несколько обращений. Попробуйте через 10 минут.',429);
    if (current && (category === 'other' || current.category === 'paid_no_access')) category = current.category;
    const id = legacy?.id || randomUUID(), caseId = current?.id || randomUUID();
    const priority = category === 'paid_no_access' ? 0 : category === 'menu_unavailable' ? 1 : 2;
    const purchaseJson = purchase ? JSON.stringify(purchase) : null;
    const draft = drafts ? draftSupportResponse({ category, platform, purchase }) : null;
    const due = now + (current?.assigned_at ? 15 : 30)*minute;
    if (!current) {
      const number = randomUUID().replaceAll('-','').slice(0,10).toUpperCase();
      db.prepare(`INSERT INTO support_cases
        (id,number,user_id,platform,surface,recipient,category,priority,state,created_at,updated_at,due_at,turn,latest_id,purchase_json,draft,drafted_at)
        VALUES(?,?,?,?,?,?,?,?,'open',?,?,?,1,?,?,?,?)`).run(caseId,number,userId,platform,surface,recipient,category,priority,now,now,due,id,purchaseJson,draft,draft ? now : null);
    } else {
      db.prepare(`UPDATE support_cases SET category=?,priority=?,state='open',updated_at=?,turn=turn+1,latest_id=?,
        purchase_json=?,draft=?,drafted_at=?,confirmed_at=NULL,due_at=? WHERE id=?`)
        .run(category,priority,now,id,purchaseJson,draft,draft ? now : null,current.state==='open' ? Math.min(current.due_at,due) : due,caseId);
      db.prepare("UPDATE support_replies SET state='superseded' WHERE case_id=? AND state='review'").run(caseId);
    }
    if (!site && !legacy) db.prepare(`INSERT INTO feedback_messages(id,user_id,request_key,telegram_id,display_name,username,message,source,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`).run(id,userId,input.requestKey,recipient,[sender.first_name,sender.last_name].filter(Boolean).join(' ').slice(0,100) || 'Пользователь',
        sender.username || null,message,surface === 'app' ? 'app' : platform,new Date(now).toISOString());
    db.prepare(`INSERT INTO support_incoming(id,case_id,request_hash,message_id,site_text,created_at)
      VALUES(?,?,?,?,?,?)`).run(id,caseId,request,site ? null : id,site ? message : null,now);
    // The verified key is internal. Do not copy it to the caller's receipt or
    // notification. Before the first scan, keep the initial complaint's time.
    return { row:supportIncoming(db,id), repeated:!!legacy, complaintKey:purchase?.key,
      complaintAt:!purchase && isAccess(current?.category) ? current.created_at : now,
      skipComplaint:!!(newerOrder && current) };
  });
}

export function siteSupportStatus(db, orderRef) {
  const row = db.prepare(`SELECT id,number,state FROM support_cases WHERE platform='site' AND recipient=?
    ORDER BY updated_at DESC LIMIT 1`).get(siteRecipient(orderRef));
  if (!row) return null;
  const reply = db.prepare(`SELECT text FROM support_replies WHERE case_id=? AND state='sent' AND channel='site'
    ORDER BY sent_at DESC LIMIT 1`).get(row.id);
  return { number: row.number, caseId: row.id, status: row.state, ...(reply && { reply: reply.text }) };
}

export function supportTick(db, { ready, drafts = true, now = Date.now() }) {
  // Process only the local backlog. Do not retry a customer send, even after a crash.
  if (drafts) for (const row of db.prepare(`SELECT id,category,platform,purchase_json FROM support_cases
      WHERE state='open' AND draft IS NULL ORDER BY priority,due_at LIMIT 20`).all()) {
    const draft = draftSupportResponse({ ...row, purchase: JSON.parse(row.purchase_json || 'null') });
    db.prepare(`UPDATE support_cases SET draft=?,drafted_at=? WHERE id=? AND draft IS NULL AND state='open'`).run(draft,now,row.id);
  }
  db.prepare(`INSERT INTO support_control(id,started_at,checked_at,ready) VALUES(1,?,?,?)
    ON CONFLICT(id) DO UPDATE SET checked_at=excluded.checked_at,ready=excluded.ready`).run(now,now,Number(ready));
}

// An incoming action may be stuck before it creates any support case.
// Query only live rows and their timestamps. Empty traffic is not an outage.
export function stalledChatUpdates(db,platform,now=Date.now()) {
  const cutoff=now-5*minute;
  try {
    if(platform==='max')return db.prepare(`SELECT count(*) n FROM max_inbox
      WHERE status IN ('pending','processing') AND created_at<=?`).get(cutoff).n;
    if(platform==='telegram')return db.prepare(`SELECT count(*) n FROM processed_updates
      WHERE body IS NOT NULL AND status IN ('queued','processing') AND created_at<=?`).get(new Date(cutoff).toISOString()).n;
  } catch { /* Missing table on an older deployment means unknown. */ }
  return null;
}

export function supportSummary(db, now = Date.now(), platform=process.env.BOT_PLATFORM||'telegram') {
  const worker = db.prepare('SELECT * FROM support_control WHERE id=1').get();
  const last = worker?.checked_at, stale = !last || now-last >= 5*minute;
  const cases = db.prepare(`SELECT COUNT(*) AS open,
    COUNT(*) FILTER(WHERE state='open' AND assigned_at IS NULL AND due_at<=?) AS unassigned,
    COUNT(*) FILTER(WHERE state='open' AND priority<2 AND draft IS NULL AND updated_at<=?) AS overdueDrafts,
    COUNT(*) FILTER(WHERE state='answered' AND due_at<=?) AS followUp
    FROM support_cases WHERE state<>'confirmed'`).get(now, now-15*minute, now);
  const notices = db.prepare(`SELECT COUNT(*) pending, COUNT(*) FILTER(WHERE received<=?) AS undelivered FROM (
    SELECT created_at AS received FROM support_incoming WHERE message_id IS NULL AND delivered_at IS NULL
    UNION ALL SELECT CAST(unixepoch(created_at,'subsec')*1000 AS INTEGER) FROM feedback_messages WHERE delivered_at IS NULL
  )`).get(now-5*minute);
  const uncertain = db.prepare(`SELECT COUNT(*) AS n FROM support_replies WHERE state='uncertain'
    OR (state='sending' AND approved_at<=?)`).get(now-5*minute).n;
  return { enabled: !!worker, stale, unavailable: !worker || stale || !worker.ready, routeReady: !!worker?.ready,
    lastSuccessAt: last ? new Date(last).toISOString() : null, ...cases, ...notices, uncertain,
    stalledUpdates:stalledChatUpdates(db,platform,now) };
}

export function supportQueue(db, { limit = 50, offset = 0 } = {}) {
  const rows = db.prepare(`SELECT id,number,category,platform,surface,priority,state,created_at,due_at,
    assigned_at,first_sent_at,turn,drafted_at FROM support_cases WHERE state<>'confirmed'
    ORDER BY priority, due_at, created_at LIMIT ? OFFSET ?`).all(Math.min(200,Math.max(1,limit)),Math.max(0,offset));
  return rows.map(({ assigned_at, ...row }) => ({ ...row, assignedTo: assigned_at ? 'owner' : null }));
}

export function assignSupportCase(db, id, now = Date.now()) {
  const result = db.prepare(`UPDATE support_cases SET assigned_at=COALESCE(assigned_at,?)
    WHERE id=? AND state<>'confirmed'`).run(now,id);
  if (!result.changes) throw inactive();
}

export function supportCard(db, id, { now = Date.now(), purchaseFor, network = null } = {}) {
  const row = caseById(db,id);
  if (!row) throw inactive();
  const original = JSON.parse(row.purchase_json || 'null');
  const current = purchaseFor ? purchaseFacts(purchaseFor(row)) : original;
  const mismatched = original ? original.key !== current?.key :
    row.platform !== 'site' && Date.parse(current?.claimedAt) > row.created_at;
  const purchase = mismatched ? null : current;
  const similar = db.prepare(`SELECT COUNT(*) AS n FROM support_cases WHERE platform=? AND category=?
    AND id<>? AND updated_at>=? AND state='open'`).get(row.platform,row.category,row.id,now-30*minute).n;
  const messages = db.prepare(`SELECT i.created_at AS received,COALESCE(f.message,i.site_text) AS message,
    COALESCE(f.delivered_at,i.delivered_at) AS ownerNotifiedAt FROM support_incoming i
    LEFT JOIN feedback_messages f ON f.id=i.message_id WHERE case_id=? ORDER BY i.created_at`).all(id);
  const replies = db.prepare(`SELECT id,turn,channel,sender,text,state,approved_at,sent_at,receipt
    FROM support_replies WHERE case_id=? AND state<>'superseded' ORDER BY created_at`).all(id);
  return { caseId:id, number:row.number, platform:row.platform, recipient:row.platform==='site' ? row.number : row.recipient,
    category:row.category, surface:row.surface, state:row.state, assignedTo:row.assigned_at ? 'owner' : null,
    dueAt:row.due_at, purchase, visibleAt:purchase?.visibleAt || null, confirmedAt:row.confirmed_at, firstSentAt:row.first_sent_at,
    similar, network, messages, replies, draft: row.draft && row.state==='open'
      ? draftSupportResponse({category:row.category, platform:row.platform, purchase}) : null };
}

export function confirmSupportResult(db, id, customerConfirmed, now = Date.now()) {
  if (customerConfirmed !== true) throw changed();
  supportTransaction(db,() => {
    // A customer can report success through “Добавить подробности”, which
    // reopens the case until the owner actually reads that message.
    const result = db.prepare(`UPDATE support_cases SET state='confirmed',confirmed_at=?
      WHERE id=? AND state<>'confirmed' AND sent_at IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM support_replies WHERE case_id=? AND state IN ('sending','uncertain'))`).run(now,id,id);
    if (!result.changes) throw changed();
    db.prepare("UPDATE support_replies SET state='superseded' WHERE case_id=? AND state='review'").run(id);
  });
}

function checkContact(db, row, { channel, sender }) {
  if (!row || row.state !== 'open' || !row.assigned_at) throw inactive();
  if (row.platform === 'site') {
    if (channel !== 'site' || sender !== 'Твои Рецепты · защищённое окно заказа') throw changed();
  } else {
    const valid = row.platform === 'max' ? /^max:[1-9]\d*$/ : /^[1-9]\d*$/;
    if (!valid.test(row.recipient) || !db.prepare('SELECT 1 FROM users WHERE id=? AND telegram_id=?').get(row.user_id,row.recipient)) throw changed();
    if (channel === 'telegram_profile') {
      if (row.platform !== 'telegram' || !/^telegram_profile:[1-9]\d*:Твои Рецепты$/.test(sender)) throw changed();
    } else if (channel !== row.platform || !/^(?:telegram|max):[1-9]\d*:@[a-z0-9_]+$/i.test(sender) ||
      !sender.startsWith(channel + ':')) throw changed();
  }
  if (db.prepare(`SELECT 1 FROM support_replies WHERE case_id=? AND state IN ('sending','uncertain')`).get(row.id))
    throw problem('Сначала проверьте историю предыдущей отправки.',409);
}

export function botSupportIdentity(settings, actual) {
  const max = settings.botPlatform === 'max';
  const expected = max ? settings.maxBotUsername : settings.testContour ? settings.testBotUsername : 'Recipeboibot';
  const id = String(max ? actual?.user_id : actual?.id);
  if (!actual?.is_bot || !/^[1-9]\d*$/.test(id) || !expected || actual.username?.toLowerCase() !== expected.toLowerCase()) throw changed();
  return { channel:settings.botPlatform, sender:settings.botPlatform + ':' + id + ':@' + actual.username };
}

export function personalSupportIdentity(verified, expectedId) {
  // The desk has no user account session. Only a human-verified handoff can use this channel.
  if (!/^[1-9]\d*$/.test(expectedId) || String(verified?.id) !== expectedId ||
      verified?.name !== 'Твои Рецепты' || !verified?.profileChecked) throw changed();
  return { channel:'telegram_profile', sender:'telegram_profile:' + expectedId + ':Твои Рецепты' };
}

export const siteSupportIdentity = Object.freeze({ channel:'site',sender:'Твои Рецепты · защищённое окно заказа' });

export function reviewSupportReply(db, { caseId, identity, text, purchaseFor, format, now = Date.now() }) {
  return supportTransaction(db, () => {
    const row = caseById(db,caseId);
    checkContact(db,row,identity);
    const card = supportCard(db,caseId,{purchaseFor,now});
    const body = text === undefined ? card.draft : text;
    if (typeof body !== 'string' || !body.trim() || body.length>3200) throw problem('Нужен проверенный текст до 3200 символов.');
    const { channel, sender } = identity;
    const rendered = channel === 'site' || channel === 'telegram_profile' ? body.trim() : format(row.number,body.trim());
    if (rendered.replace(/[&<>"']/g,'&quot;').length>3900) throw problem('Сократите текст, чтобы он поместился в одно сообщение.');
    const preview = { id:randomUUID(), caseId, number:row.number, turn:row.turn, channel, sender,
      recipient:card.recipient, text:body.trim(), rendered, purchase:card.purchase };
    db.prepare("UPDATE support_replies SET state='superseded' WHERE case_id=? AND state='review'").run(caseId);
    db.prepare(`INSERT INTO support_replies(id,case_id,turn,sender,recipient,channel,text,preview_json,created_at,state)
      VALUES(?,?,?,?,?,?,?,?,?,'review')`).run(preview.id,caseId,row.turn,sender,row.recipient,channel,preview.text,JSON.stringify(preview),now);
    return preview;
  });
}

function markSent(db, reply, receipt, now) {
  const result = db.prepare(`UPDATE support_replies SET state='sent',receipt=?,sent_at=?
    WHERE id=? AND state IN ('sending','uncertain')`).run(String(receipt),now,reply.id);
  if (!result.changes) throw changed();
  // A new complaint may have arrived while the platform accepted the previous reply.
  db.prepare(`UPDATE support_cases SET first_sent_at=COALESCE(first_sent_at,?),sent_at=?,
    state=CASE WHEN turn=? THEN 'answered' ELSE state END,
    due_at=CASE WHEN turn=? THEN ? ELSE due_at END WHERE id=?`).run(now,now,reply.turn,reply.turn,now+day,reply.case_id);
  return { status:'sent', caseId:reply.case_id, sentAt:now };
}

export async function sendApprovedSupportReply(db, { approved, identity, purchaseFor, format, send, now = Date.now() }) {
  const prepared = supportTransaction(db, () => {
    if (!approved?.id || typeof approved.id !== 'string') throw changed();
    const reply = db.prepare("SELECT * FROM support_replies WHERE id=? AND state='review'").get(approved.id);
    if (!reply) throw changed();
    const row = caseById(db,reply.case_id);
    checkContact(db,row,identity);
    const original = JSON.parse(reply.preview_json);
    // Compare every approved value against the immutable review and the current bound identities.
    if (Object.keys(original).some(key => JSON.stringify(original[key]) !== JSON.stringify(approved[key])) ||
        reply.turn !== row.turn || reply.recipient !== row.recipient || reply.sender !== identity.sender ||
        reply.channel !== identity.channel || reply.text !== original.text || row.number !== original.number) throw changed();
    const current = supportCard(db,row.id,{purchaseFor,now});
    if (JSON.stringify(current.purchase) !== JSON.stringify(original.purchase)) throw changed();
    if (['max','telegram'].includes(reply.channel) && (typeof send !== 'function' || format(row.number,reply.text) !== original.rendered)) throw changed();
    const claim = db.prepare(`UPDATE support_replies SET state='sending',approved_at=? WHERE id=? AND state='review'`).run(now,reply.id);
    if (!claim.changes) throw changed();
    if (row.platform === 'site') return markSent(db,reply,reply.id,now);
    return { reply, number:row.number };
  });
  if (prepared.status === 'sent') return prepared;
  const { reply, number } = prepared;
  if (reply.channel === 'telegram_profile') return { status:'manual_handoff', replyId:reply.id };
  try {
    const result = await send({ recipient:reply.recipient, caseId:reply.case_id, text:reply.text, number });
    const receipt = result?.message_id ?? result;
    if (!['string','number'].includes(typeof receipt) || !receipt ||
        result?.chat && String(result.chat.id) !== reply.recipient) throw changed();
    return supportTransaction(db,() => markSent(db,reply,receipt,now));
  } catch {
    // Includes timeouts after the platform might already have accepted the reply.
    db.prepare("UPDATE support_replies SET state='uncertain' WHERE id=? AND state='sending'").run(reply.id);
    return { status:'uncertain', replyId:reply.id };
  }
}

export function reconcileSupportReply(db, { replyId, historyChecked, delivered, receipt, now = Date.now() }) {
  return supportTransaction(db, () => {
    const reply = db.prepare(`SELECT * FROM support_replies WHERE id=? AND state IN ('sending','uncertain')`).get(replyId);
    if (!reply || historyChecked !== true || typeof delivered !== 'boolean') throw changed();
    if (delivered) {
      if (typeof receipt !== 'string' || !receipt.trim() || receipt.length>200) throw changed();
      return markSent(db,reply,receipt,now);
    }
    if (reply.state==='sending' && now-reply.approved_at<5*minute) throw changed();
    db.prepare("UPDATE support_replies SET state='absent' WHERE id=?").run(replyId);
    return { status:'new_review_required' };
  });
}

export function supportNetwork(state, now = Date.now()) {
  const age = now - Date.parse(state?.checkedAt);
  if (!(age>=0 && age<=5*minute)) return null;
  const targets = {};
  for (const name of ['Вход в MAX','MAX через Москву','MAX через Петербург']) {
    const routes = Object.values(state.targets?.[name]?.routes || {});
    const recent = routes.filter(r => typeof r?.down === 'boolean' &&
      now-r.lastCheckedAt>=0 && now-r.lastCheckedAt<=5*minute);
    targets[name] = { sampled:recent.length, down:recent.filter(r=>r.down).length, unknown:routes.length-recent.length };
  }
  return { checkedAt:state.checkedAt, targets };
}
