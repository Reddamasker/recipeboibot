import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { PassThrough, Readable } from 'node:stream';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-cover-'));
process.env.DATABASE_PATH = path.join(dir, 'test.sqlite');
process.env.APP_URL = 'https://recipes.example.test';
const { upsertTelegramUser, db, getRecipeImage } = await import('../src/db.js');
const { importUrl } = await import('../src/importer.js');
const { pageThumbnail, videoCover } = await import('../src/video-cover.js');
const { createServer } = await import('../src/server.js');
const owner = upsertTelegramUser({ id: 32001, first_name: 'Тест' });
const bytes = fs.readFileSync(new URL('../public/assets/dinner/pollock-marinade.jpg', import.meta.url));
const text = 'Филе минтая запечь с морковью и луком. '.repeat(4);
const normalized = { title: 'Минтай', ingredients: [{ name: 'минтай' }], steps: [{ text: 'Запечь.' }] };
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('a blocked video preview is replaced by a frame served by the recipe image endpoint', async () => {
  const url = 'https://vkvideo.ru/clip-12_34';
  let frameReads = 0;
  const adapters = {
    extractSocial: async () => ({ url, text, warnings: [], thumbnailUrl: 'https://example.test/expired',
      readFrames: async () => { frameReads++; return [{ buffer: bytes }]; } }),
    normalize: async () => normalized, fetchCover: async () => ({ buffer: Buffer.from('<html>unavailable</html>') })
  };
  const created = await importUrl(owner.id, url, adapters);
  const saved = created.recipe;
  assert.equal(created.job.thumbnailUrl, saved.thumbnailUrl);
  assert.equal(saved.thumbnailUrl, 'https://recipes.example.test/recipe-images/' + saved.id);
  assert.equal((await importUrl(owner.id, url, { extractSocial: assert.fail })).state, 'existing');
  assert.equal(frameReads, 1);
  const server = createServer().listen(0, '127.0.0.1');
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/recipe-images/' + saved.id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('a repeated link repairs a saved card without another recipe, job or AI request', async () => {
  const url = 'https://ok.ru/video/123456789';
  const first = await importUrl(owner.id, url, {
    extractSocial: async () => ({ url, text, warnings: [], readFrames: async () => { throw Error('video unavailable'); } }),
    normalize: async () => normalized
  });
  assert.equal(first.recipe.thumbnailUrl, null);
  const again = await importUrl(owner.id, url, {
    extractSocial: async (_url, options) => {
      assert.equal(options.coverOnly, true);
      return { thumbnailUrl: 'https://example.test/poster.jpg', readFrames: assert.fail };
    },
    fetchCover: async () => ({ buffer: bytes }), normalize: assert.fail
  });
  assert.equal(again.state, 'existing');
  assert.equal(again.recipe.id, first.recipe.id);
  assert.deepEqual(Buffer.from(getRecipeImage(again.recipe.id).bytes), bytes);
  const jobs = db.prepare('SELECT thumbnail_url FROM import_jobs WHERE recipe_id=?').all(again.recipe.id);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].thumbnail_url, again.recipe.thumbnailUrl);
});

test('the Instagram embedded post image and OK preview metadata are read without choosing avatars', () => {
  assert.equal(pageThumbnail('<img src="avatar"><img class="EmbeddedMediaImage" src="https://cdn.test/post?a=1&amp;b=2">'), 'https://cdn.test/post?a=1&b=2');
  assert.equal(pageThumbnail("<meta content='https://cdn.test/ok' property='og:image'>"), 'https://cdn.test/ok');
});

test('only frames of the supplied scene are used and an oversized preview falls back to one frame', async () => {
  const frame = { buffer: bytes };
  const result = await videoCover({ thumbnailUrl: 'https://cdn.test/large', images: [frame], readFrames: assert.fail },
    async () => ({ buffer: Buffer.alloc(3 * 1024 * 1024) }));
  assert.deepEqual(Buffer.from(result.base64, 'base64'), bytes);
});

test('the isolated worker can return a cover larger than the former recipe response limit', async t => {
  const { prepareWithWorker } = await import('../src/video-worker-client.js');
  const cover = { mime: 'image/jpeg', base64: Buffer.alloc(800 * 1024).toString('base64') };
  const line = JSON.stringify({ recipe: { cover } }) + '\n';
  t.mock.method(http, 'request', (_options, onResponse) => {
    const request = new PassThrough();
    request.on('data', data => assert.equal(JSON.parse(data).coverOnly, true));
    queueMicrotask(() => onResponse(Readable.from([line.slice(0, 400000), line.slice(400000)])));
    return request;
  });
  const result = await prepareWithWorker(owner.id, 'https://ok.ru/video/123456789', assert.fail, true);
  assert.equal(result.cover.base64, cover.base64);
});
