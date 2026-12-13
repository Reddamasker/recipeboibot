import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('published landing uses the same headline for organic and campaign visits', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'landing-headline-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const release = path.join(temp, 'release');
  execFileSync(process.execPath, ['scripts/build-landing-release.js', release, '123']);
  const html = fs.readFileSync(path.join(release, 'public/index.html'), 'utf8');
  const heading = html.match(/<h1 id="lp-title"[^>]*>(.*?)<\/h1>/s)?.[1];
  assert.equal(heading?.replace(/<[^>]+>/g, ''), 'Импортируй рецепты. Планируй рацион. Экономь время.');
  assert.ok(!html.includes('dishfinder-hero-20261130-v1'));
});
