import {drainImportFixture} from '../scripts/check-import-worker.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Each transport reads its configuration once, at module load.
const platform = process.env.IMPORT_CONFIRMATION_PLATFORM;
if (!platform) {
  for (const name of ['telegram', 'max']) test('saved link survives notification failures: ' + name, () => {
    const env = { ...process.env, IMPORT_CONFIRMATION_PLATFORM: name };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['--import', './scripts/fixtures/max-virtual-time.mjs', fileURLToPath(import.meta.url)], { encoding: 'utf8', env });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /confirmation checks passed/);
  });
} else {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-confirmation-'));
  const database = path.join(dir, 'recipes.sqlite');
  Object.assign(process.env, {
    DATABASE_PATH: database, BOT_PLATFORM: platform, APP_URL: 'https://recipes.example.test',
    TEST_CONTOUR: 'false', TELEGRAM_POLLING: 'false', TELEGRAM_BOT_TOKEN: 'fixture',
    MAX_BOT_TOKEN: 'fixture', MAX_WEBHOOK_SECRET: 's'.repeat(64), MAX_BOT_USERNAME: 'fixture_bot'
  });
  const { db, upsertTelegramUser, allowUser, setPendingIntent, getPendingIntent } = await import('../src/db.js');
  const { startTrial } = await import('../src/subscriptions.js');
  const { handleChatUpdate } = await import('../src/telegram.js');
  const { maxStore } = await import('../src/max-store.js');
  const { productReport } = await import('../src/product-analytics.js');
  const id = 876543;
  const from = { id: platform === 'max' ? 'max:' + id : id, first_name: 'Проверка' };
  const user = upsertTelegramUser(from);
  allowUser(user.id);
  startTrial(user.id);
  if (platform === 'max') maxStore.bind('987654', String(id));
  const message = { from, chat: { id: from.id, type: 'private' }, text: 'https://youtu.be/abcd1234XYZ' };
  const saved = () => db.prepare("SELECT r.id FROM recipes r JOIN import_jobs j ON j.recipe_id=r.id WHERE j.status='ready' AND r.status='ready'").all();
  const attempts = [], delivered = [];
  let extractions = 0, resets = 1, missingReply=false;
  // Emulate the isolated video worker, keeping the real claim, write and response path.
  fs.writeFileSync(database + '.video-worker', '');
  http.request = (options, done) => {
    assert.equal(options.socketPath, database + '.video.sock');
    const req = new EventEmitter();
    req.end = payload => {
      extractions++;
      const { url } = JSON.parse(payload);
      const instagram = url.includes('instagram.com');
      if (instagram) assert.equal(url, 'https://www.instagram.com/reel/Media_id1/');
      const recipe = { title: 'Паста', ingredients: [{name:'Спагетти',quantity:100,unit:'г'}], steps: [{text:'Сварить спагетти.'}], status: 'ready', sourceType: 'url', sourceKey: instagram ? 'instagram:Media_id1' : 'youtube:abcd1234XYZ', sourceUrl: url };
      done(Readable.from([JSON.stringify({ recipe }) + '\n']));
    };
    return req;
  };
  globalThis.fetch = async (url, options) => {
    assert.equal(new URL(url).hostname, platform === 'max' ? 'platform-api2.max.ru' : 'api.telegram.org');
    const body = JSON.parse(options.body);
    attempts.push(body);
    if (/^(Сохранено|Этот рецепт уже есть)/.test(body.text) && resets > 0) {
      assert.equal(saved().length, 1);
      resets--;
      throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
    }
    if(missingReply && body.link && /^Этот рецепт уже есть/.test(body.text)) {
      missingReply=false;return Response.json({code:'message.not.found'},{status:404});
    }
    delivered.push(body.text);
    return Response.json(platform === 'max'
      ? { message: { body: { mid: 'm' + attempts.length, text: body.text }, recipient: { chat_id: 987654, chat_type: 'dialog' } } }
      : { ok: true, result: { message_id: attempts.length } });
  };
  try {
    setPendingIntent(user.id, { kind: 'recipe-save' });
    const drain=async()=>{await drainImportFixture();await drainImportFixture({deliverAt:Date.now()+60_000});};
    await handleChatUpdate({ message:{...message,message_id:1}, update_id: 1 });await drain();
    assert.equal(saved().length, 1);
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts[1], attempts[2]);
    if(platform==='max')assert.deepEqual(attempts[1].link,{type:'reply',mid:'1'});
    else assert.equal(attempts[1].reply_parameters.message_id,1);
    assert.match(delivered.at(-1), /Сохранено.*Паста/);
    assert.match(JSON.stringify(attempts[2]), /Открыть рецепт/);
    assert.ok(!getPendingIntent(user.id));
    resets = 1;
    await handleChatUpdate({ message:{...message,message_id:2}, update_id: 2 });await drain();
    // A duplicate never claims a job. Only the two delivery attempts follow.
    assert.equal(attempts.length, 5);
    assert.equal(attempts.filter(m => /^Получено/.test(m.text)).length, 1);
    assert.match(attempts[3].text, /уже есть/);
    assert.deepEqual(attempts[3], attempts[4]);
    assert.doesNotMatch(JSON.stringify(attempts), /Не удалось|позже|ECONNRESET/);
    assert.equal(extractions, 1);
    assert.equal(saved().length, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM import_jobs').get().n, 1);
    const events = db.prepare("SELECT * FROM product_events WHERE step='import'").all();
    assert.equal(events.filter(e => e.event === 'step_submit').length, 2);
    const results = events.filter(e => e.event === 'operation_finished');
    assert.equal(results.length, 2);
    assert.ok(results.every(e => JSON.parse(e.detail_json).status === 200 && e.duration_ms >= 0));
    const imports = cohort => productReport(cohort).steps.find(s => s.step === 'import');
    assert.equal(imports([user]).errors, 0);
    assert.equal(imports([user]).operations, 2);
    assert.equal(imports([]).operations, 0);
    assert.equal(imports([user]).viewed, 0);

    // Both transports must resolve the link before claiming the video job.
    const lookups = [];
    dns.lookup = async host => {
      lookups.push(host);
      return [{ address: '8.8.8.8', family: 4 }];
    };
    https.request = (url, options, done) => {
      const req = new EventEmitter();
      const location = url.pathname.endsWith('broken') ? '/accounts/login/' : '/reel/Media_id1/?igsh=private';
      req.end = () => done(Object.assign(Readable.from([]), { statusCode: 302, headers: { location } }));
      return req;
    };
    const sendLink = async(text, update_id) => {await handleChatUpdate({ message: { ...message, text, message_id:update_id }, update_id });await drain();};
    const direct = 'https://www.instagram.com/reel/Media_id1/';
    await sendLink('https://www.instagram.com/share/_short-token?igsh=private', 3);
    assert.match(delivered.at(-1), /Сохранено.*Паста/);
    await sendLink(direct, 4);
    assert.match(delivered.at(-1), /уже есть/);
    await sendLink('https://instagram.com/share/reel/another/', 5);
    assert.match(delivered.at(-1), /уже есть/);
    await sendLink('https://www.instagram.com/share/broken', 6);
    assert.match(delivered.at(-1), /короткой ссылке Instagram/);
    assert.equal(extractions, 2);
    assert.equal(saved().length, 2);
    assert.equal(attempts.filter(m => /^Получено/.test(m.text)).length, 4);
    assert.ok(lookups.length > 0 && lookups.every(h => h === 'www.instagram.com'));
    const jobs = db.prepare("SELECT source_url FROM import_jobs WHERE source_key='instagram:Media_id1'").all();
    assert.deepEqual(jobs.map(j => j.source_url), [direct]);
    assert.equal(imports([user]).operations, 6);
    assert.equal(imports([user]).errors, 1);
    assert.equal(imports([user]).viewed, 0);
    assert.doesNotMatch(JSON.stringify(db.prepare('SELECT detail_json FROM product_events').all()), /instagram\.com|short-token|Media_id1/);

    // A failed lookup must leave the first free recipe available. Both URL
    // forms then refer to the same entitlement and the same saved result.
    const { importUrlWithAccess } = await import('../src/importer.js');
    const fresh = upsertTelegramUser({ ...from, id: platform === 'max' ? 'max:876544' : 876544 });
    const first = () => db.prepare('SELECT request_key FROM first_recipe_results WHERE user_id=?').get(fresh.id);
    await assert.rejects(importUrlWithAccess(fresh.id, 'https://instagram.com/share/broken'), { code: 'INSTAGRAM_SHARE_UNAVAILABLE' });
    assert.equal(first(), undefined);
    const created = await importUrlWithAccess(fresh.id, 'https://instagram.com/share/short');
    assert.equal(created.firstFreeRecipe, true);
    assert.equal(first().request_key, 'import-url:instagram:Media_id1');
    const again = await importUrlWithAccess(fresh.id, direct);
    assert.equal(again.recipe.id, created.recipe.id);
    assert.equal(extractions, 3);
    if(platform==='max') {
      missingReply=true;
      await sendLink(direct,9);
      assert.deepEqual(attempts.at(-2).link,{type:'reply',mid:'9'});
      assert.equal(attempts.at(-1).link,undefined);
      assert.match(attempts.at(-1).text,/Instagram · [a-f0-9]{8}/);
      assert.equal(extractions,3);
    }
    console.log('confirmation checks passed', platform);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
