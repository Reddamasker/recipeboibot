import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dns from 'node:dns/promises';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'instagram-share-'));
process.env.DATABASE_PATH = path.join(dir, 'test.sqlite');
process.env.TELEGRAM_POLLING = 'false';
const { db, upsertTelegramUser } = await import('../src/db.js');
const { importUrl, resolveSourceUrl, normalizeSourceUrl } = await import('../src/importer.js');
const { importErrorMessage } = await import('../src/import-error-message.js');
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const short = 'https://www.instagram.com/share/_short-token';
const direct = 'https://www.instagram.com/reel/Media_id1/';
const unavailable = { status: 422, code: 'INSTAGRAM_SHARE_UNAVAILABLE' };

test('share links are resolved to a post ID without forwarding tracking or trusting the share token', async () => {
  for (const prefix of ['', 'reel/', 'reels/', 'p/', 'tv/']) {
    const url = 'https://instagram.com/share/' + prefix + '_short-token/';
    const result = await resolveSourceUrl(url + '?igsh=private#more', async (input, limit) => {
      assert.equal(input, url.replace('://instagram.', '://www.instagram.'));
      assert.equal(limit, 128 * 1024);
      return { redirect: '/reels/Media_id1/?igsh=private' };
    });
    assert.deepEqual(result, normalizeSourceUrl(direct));
  }
  const hops = [];
  const source = await resolveSourceUrl(short, async url => {
    hops.push(url);
    if (hops.length === 1) return { redirect: '/share/p/next/?igsh=private' };
    return { text: '<meta property="og:url" content="https://www.instagram.com/cook.name/p/MyPost_2/?tracking=private">' };
  });
  assert.deepEqual(hops, [short, 'https://www.instagram.com/share/p/next/']);
  assert.deepEqual(source, normalizeSourceUrl('https://www.instagram.com/p/MyPost_2/'));
  assert.deepEqual(await resolveSourceUrl(direct, assert.fail), normalizeSourceUrl(direct));
  await assert.rejects(resolveSourceUrl('https://www.instagram.com/user/', assert.fail), { code: 'INVALID_SOCIAL_VIDEO_URL' });
});

test('do not follow foreign, local, credentialed, login or ambiguous targets; stop loops and hide private URLs', async () => {
  for (const redirect of ['https://example.org/reel/123/', '//127.0.0.1/share/abc', 'https://www.instagram.com.evil.test/reel/123/',
    'https://x@www.instagram.com/reel/123/', 'http://www.instagram.com/p/123/', 'https://instagram.com:8443/share/x',
    '/accounts/login/?next=/reel/123/', '/explore/', '/reel/123/extra', '/p/123%2Fmore', short]) {
    let calls = 0;
    await assert.rejects(resolveSourceUrl(short, async () => { calls++; return { redirect }; }), unavailable);
    assert.equal(calls, 1, redirect);
  }
  let calls = 0;
  await assert.rejects(resolveSourceUrl(short, async () => ({ redirect: '/share/token' + (++calls) })), unavailable);
  assert.equal(calls, 3);
  await assert.rejects(resolveSourceUrl(short, async () => { throw Error('fetch failed ' + short); }), e => {
    assert.doesNotMatch(e.message + importErrorMessage(e), /_short-token|fetch failed/);
    assert.match(importErrorMessage(e), /короткой ссылке Instagram/);
    return e.code === unavailable.code;
  });
});

test('one transient lookup failure retries the same share URL before starting the import', async () => {
  for (const empty of [true, false]) {
    const calls = [];
    const source = await resolveSourceUrl(short, async url => {
      calls.push(url);
      if (calls.length > 1) return { redirect: direct };
      if (empty) return { text: '' };
      throw Object.assign(new Error('reset'), { code: 'ECONNRESET' });
    });
    assert.deepEqual(calls, [short, short]);
    assert.deepEqual(source, normalizeSourceUrl(direct));
  }
});

test('DNS pinning also protects the share request; an external redirect is never looked up', async t => {
  let calls = 0;
  const names = [];
  t.mock.method(dns, 'lookup', async host => {
    names.push(host);
    return [{ address: names.length === 2 ? '127.0.0.1' : '8.8.8.8', family: 4 }];
  });
  t.mock.method(https, 'request', (url, opts, done) => {
    calls++;
    const req = new EventEmitter();
    req.end = () => done(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'https://other.invalid/reel/unsafe' } }));
    return req;
  });
  await assert.rejects(resolveSourceUrl(short), unavailable);
  assert.equal(calls, 0);
  await assert.rejects(resolveSourceUrl(short), unavailable);
  assert.equal(calls, 1);
  assert.ok(names.every(host => host === 'www.instagram.com'));
});

test('short, direct and simultaneous imports share one job and one ready recipe; resolution failure is retryable', async () => {
  const user = upsertTelegramUser({ id: 9123488, first_name: 'Проверка' });
  const count = table => db.prepare('select count(*) n from ' + table + ' where user_id=?').get(user.id).n;
  await assert.rejects(importUrl(user.id, short, { readHop: async () => ({ text: 'login' }) }), unavailable);
  assert.equal(count('import_jobs'), 0);
  const { promise: processing, resolve: started } = Promise.withResolvers();
  const { promise: pause, resolve: resume } = Promise.withResolvers();
  let extracted = 0, claimed = 0;
  const adapters = {
    readHop: async () => ({ redirect: direct }),
    extractSocial: async url => {
      extracted++;
      started(url);
      await pause;
      const buffer = fs.readFileSync(new URL('../public/assets/dinner/pollock-marinade.jpg', import.meta.url));
      return { url, images: [{ buffer }], text: 'Описание приготовления блюда. '.repeat(5), warnings: [] };
    },
    normalize: async () => ({ title: 'Паста', ingredients: [{ name: 'Паста' }], steps: [{ text: 'Отварить пасту.' }] })
  };
  const onClaim = () => { claimed++; };
  const first = importUrl(user.id, short, adapters, onClaim);
  assert.equal(await processing, direct);
  try { assert.equal((await importUrl(user.id, direct, adapters, onClaim)).state, 'processing'); }
  finally { resume(); }
  const saved = await first;
  assert.equal(saved.state, 'created');
  assert.equal(saved.recipe.sourceUrl, direct);
  for (const url of [direct, short, short + '2']) {
    const duplicate = await importUrl(user.id, url, adapters, onClaim);
    assert.equal(duplicate.state, 'existing');
    assert.equal(duplicate.recipe.id, saved.recipe.id);
  }
  assert.equal(extracted, 1);
  assert.equal(claimed, 1);
  assert.ok(saved.recipe.thumbnailUrl.endsWith('/recipe-images/' + saved.recipe.id));
  assert.equal(count('recipes'), 1);
  assert.equal(count('import_jobs'), 1);
  const job = db.prepare('select * from import_jobs where user_id=?').get(user.id);
  assert.equal(job.source_key, 'instagram:Media_id1');
  assert.equal(job.source_url, direct);
  assert.equal(job.status, 'ready');
  assert.doesNotMatch(JSON.stringify(job), /_short-token/);
});
