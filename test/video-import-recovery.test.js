import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-recovery-'));
process.env.DATABASE_PATH = path.join(dir, 'test.sqlite');
const { socialVideo, extractSocialVideoSource } = await import('../src/social-video.js');
const { importUrl } = await import('../src/importer.js');
const { normalizeVideoRecipe, retryableVideoResponse } = await import('../src/openai.js');
const { db, upsertTelegramUser } = await import('../src/db.js');
const user = upsertTelegramUser({ id: 910026, first_name: 'Test' });
test.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const recipe = { title: 'Салат', ingredients: [{ name: 'рыба' }], steps: [{ text: 'Нарезать рыбу.' }] };
const frame = fs.readFileSync(new URL('../public/assets/dinner/pollock-marinade.jpg', import.meta.url));

test('OK native video keeps its own identity and reads the author description', async () => {
  const url = 'https://ok.ru/video/17068200628613';
  assert.equal(socialVideo(url).sourceKey, 'ok:video:17068200628613');
  const description = 'Картофель 500 г. Оливковое масло 2 ст. л. Соль и перец по вкусу. Очистить картофель, нарезать и обжарить.';
  let requests = 0;
  const source = await extractSocialVideoSource(url, { fetchText: async (_url, limit, options) => {
    assert.equal(options.prefixOnly, true);
    assert.ok(limit <= 100000);
    if (++requests === 1) throw new Error('Temporary interruption');
    return { text: '<meta name="description" content="' + description + '">' };
  }, download: assert.fail });
  assert.equal(requests, 2);
  assert.equal(source.text, description);
});

test('null step triggers frame reading before saving, repeated source returns the single repaired card', async () => {
  let calls = 0, frames = 0;
  const adapters = {
    inspectFrames: async () => 'Нарезают рыбу.',
    extractSocial: async url => ({ url, text: 'Описание приготовления блюда. '.repeat(5), warnings: [], readFrames: async () => { frames++; return [{ seconds: 1, buffer: frame }]; } }),
    normalize: async input => { calls++; return input.images ? recipe : { ...recipe, steps: [{ text: 'null' }] }; }
  };
  const url = 'https://vkvideo.ru/clip-21_456249482';
  assert.equal((await importUrl(user.id, url, adapters)).state, 'created');
  assert.equal((await importUrl(user.id, url, adapters)).state, 'existing');
  assert.equal(calls, 2);
  assert.equal(frames, 1);
  adapters.normalize = async () => ({ ...recipe, steps: [{ text: 'null' }] });
  await assert.rejects(importUrl(user.id, url + '1', adapters), { code: 'RECIPE_NOT_FOUND' });
  assert.equal(db.prepare('SELECT count(*) AS n FROM recipes').get().n, 1);
});

test('exhausted video output splits ingredient and step evidence without downloading again', async () => {
  const attempts = [], reads = [];
  const result = await normalizeVideoRecipe({ sourceName: 'Pinterest', text: 'Автор', images: [{}] }, async input => {
    attempts.push(input);
    if (input.images) throw Object.assign(new Error(), { errorCode: 'response_incomplete' });
    return recipe;
  }, async (_input, part) => { reads.push(part); return part; });
  assert.equal(result.title, 'Салат');
  assert.deepEqual(reads, ['ingredients', 'steps']);
  assert.ok(attempts[1].compactVideo);
  assert.equal(attempts[2].text, 'ingredients\nsteps');
});

test('long video moves from a timed-out visual request to separate evidence in the same submission', async () => {
  const images = Array.from({ length: 16 }, (_, seconds) => ({ seconds }));
  const evidence = [];
  const result = await normalizeVideoRecipe({ images }, async input => {
    if (!input.images) return recipe;
    assert.ok(input.images.length <= 6);
    assert.deepEqual([input.images[0], input.images.at(-1)], [images[0], images.at(-1)]);
    throw Object.assign(new Error(), { errorCode: 'request_timeout' });
  }, async (_input, part) => { evidence.push(part); return part; });
  assert.equal(result.title, recipe.title);
  assert.deepEqual(evidence, ['ingredients', 'steps']);
});

test('video recovery distinguishes empty or interrupted provider output from content rejection', () => {
  for (const errorCode of ['request_timeout', 'response_incomplete', 'missing_output', 'invalid_structured_output'])
    assert.equal(retryableVideoResponse({ errorCode }), true);
  assert.equal(retryableVideoResponse({ code: 'RECIPE_NOT_FOUND' }), false);
  assert.equal(retryableVideoResponse({ providerStatus: 401 }), false);
});
