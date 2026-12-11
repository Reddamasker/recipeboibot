import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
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
    const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { encoding: 'utf8', env });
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
  let extractions = 0, resets = 1;
  // Emulate the isolated video worker, keeping the real claim, write and response path.
  fs.writeFileSync(database + '.video-worker', '');
  http.request = (options, done) => {
    assert.equal(options.socketPath, database + '.video.sock');
    const req = new EventEmitter();
    req.end = () => {
      extractions++;
      const recipe = { title: 'Паста', status: 'ready', sourceType: 'url', sourceKey: 'youtube:abcd1234XYZ', sourceUrl: message.text };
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
    delivered.push(body.text);
    return Response.json(platform === 'max'
      ? { message: { body: { mid: 'm' + attempts.length, text: body.text }, recipient: { chat_id: 987654, chat_type: 'dialog' } } }
      : { ok: true, result: { message_id: attempts.length } });
  };
  try {
    setPendingIntent(user.id, { kind: 'recipe-save' });
    await handleChatUpdate({ message, update_id: 1 });
    assert.equal(saved().length, 1);
    assert.equal(attempts.length, 3);
    assert.deepEqual(attempts[1], attempts[2]);
    assert.match(delivered.at(-1), /Сохранено.*Паста/);
    assert.match(JSON.stringify(attempts[2]), /Открыть рецепт/);
    assert.ok(!getPendingIntent(user.id));
    resets = 2;
    await handleChatUpdate({ message, update_id: 2 });
    // A duplicate never claims a job. Only the two delivery attempts follow.
    assert.equal(attempts.length, 5);
    assert.equal(attempts.filter(m => /Извлекаю/.test(m.text)).length, 1);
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
    console.log('confirmation checks passed', platform);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
