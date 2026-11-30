// Build only the public landing. The counter is read from the deployed public HTML.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { buildWebDocument } from '../src/web-document.js';

const [destination, counter] = process.argv.slice(2);
if (!destination || !/^[1-9]\d{0,14}$/.test(counter || '')) {
  throw Error('Usage: node scripts/build-landing-release.js NEW_DIRECTORY PUBLIC_COUNTER_ID');
}
fs.mkdirSync(destination);
const out = path.join(destination, 'public');
fs.mkdirSync(out);
const document = buildWebDocument(path.resolve('public'), { metrikaCounterId: Number(counter) });
const insertion = '<div class="lp-showcase"';
const html = document.bytes.toString();
if (html.split(insertion).length !== 2) throw Error('Expected one landing hero');
const experiment = fs.readFileSync('public/landing-hero-experiment.js', 'utf8').replace(/\r\n?/g, '\n');
const published = html.replace(insertion, () => '<script>' + experiment + '</script>' + insertion);
const hashes = [...published.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, source]) =>
  "'sha256-" + createHash('sha256').update(source).digest('base64') + "'");
fs.writeFileSync(path.join(out, 'index.html'), published);
fs.writeFileSync(path.join(destination, 'script-hashes.txt'), hashes.join(' '));
fs.mkdirSync(path.join(out, 'brand'));
for (const file of ['landing-metrika.js', 'landing-metricool.js', 'landing-heatmap.js', 'brand/max-white.svg', 'brand/telegram.svg']) {
  fs.copyFileSync(path.join('public', file), path.join(out, file));
}
const artwork = 'assets/landing-20261109';
fs.mkdirSync(path.join(out, artwork), { recursive: true });
for (const entry of fs.readdirSync(path.join('public', artwork), { withFileTypes: true })) {
  if (!entry.isFile()) throw Error('Unexpected artwork entry: ' + entry.name);
  fs.copyFileSync(path.join('public', artwork, entry.name), path.join(out, artwork, entry.name));
}
