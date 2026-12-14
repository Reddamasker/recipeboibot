import {drainImportFixture} from '../scripts/check-import-worker.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { importErrorMessage } from '../src/import-error-message.js';

const diagnostic = 'Client network socket disconnected before secure TLS connection was established';
test('import errors never echo raw network or provider diagnostics', () => {
  for (const error of [new Error(diagnostic), { cause: { code: 'ECONNRESET' } }]) {
    assert.match(importErrorMessage(error), /Не удалось открыть ссылку/);
  }
  assert.doesNotMatch(importErrorMessage({ message: 'private upstream detail', status: 422 }), /private|upstream/);
  assert.match(importErrorMessage({ errorCode: 'request_timeout' }), /не успел/);
});

test('chat reports a readable link error and retains the diagnostic on the failed job', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'import-copy-'));
  Object.assign(process.env, { DATABASE_PATH: path.join(dir, 'test.sqlite'), BOT_PLATFORM: 'telegram', TELEGRAM_POLLING: 'false' });
  const { db, upsertTelegramUser, allowUser } = await import('../src/db.js');
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { startTrial } = await import('../src/subscriptions.js');
  const { handleChatUpdate } = await import('../src/telegram.js');
  const from = { id: 912345, first_name: 'Test' };
  const user = upsertTelegramUser(from);
  allowUser(user.id);
  startTrial(user.id);
  const replies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    replies.push(JSON.parse(options.body).text);
    return Response.json({ ok: true, result: { message_id: 1 } });
  });
  t.mock.method(dns, 'lookup', async () => { throw Object.assign(new Error(diagnostic), { code: 'ECONNRESET' }); });
  await handleChatUpdate({ update_id: 100, message: { message_id: 1, chat: { id: from.id, type: 'private' }, from, text: 'https://example.com/recipe' } });
  for(let i=0;i<5;i++)await drainImportFixture({attemptAt:Date.now()+i*4000000});
  assert.match(replies.at(-1), /Не удалось открыть источник/);
  assert.doesNotMatch(replies.join(' '), /socket|TLS|ECONNRESET/);
  assert.equal(db.prepare('SELECT error_code FROM import_jobs WHERE user_id=?').get(user.id).error_code, 'ECONNRESET');
  assert.equal(db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(user.id).n, 0);
  const result = db.prepare("SELECT detail_json FROM product_events WHERE user_id=? AND event='operation_finished' AND step='import'").get(user.id);
  assert.equal(JSON.parse(result.detail_json).status, 500);
});
