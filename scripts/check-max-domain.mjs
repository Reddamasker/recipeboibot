// Read-only live check. No identity data, synthetic user events or bot messages.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const origin = 'https://max.dishfinder.ru';
async function request(path, status, base = origin) {
  const response = await fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
  assert.equal(response.status, status, path);
  const bytes = Buffer.from(await response.arrayBuffer());
  return { headers: response.headers, bytes };
}

const start = Date.now();
const root = await request('/', 200);
const html = root.bytes.toString('utf8');
assert.match(html, /window\.__recipePlatform=\{"name":"max"/);
assert.match(html, /"botUsername":"id500912857935_bot"/);
assert.ok(html.includes('https://st.max.ru/js/max-web-app.js'));
assert.match(root.headers.get('cache-control') || '', /no-store/);
const policy = root.headers.get('content-security-policy') || '';
assert.match(policy, /frame-ancestors [^;]*https:\/\/web\.max\.ru/);
assert.match(policy, /script-src [^;]*https:\/\/st\.max\.ru/);
assert.match(root.headers.get('x-robots-tag') || '', /noindex/);
for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/gi)) {
  const hash = createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64');
  assert.ok(policy.includes("'sha256-" + hash + "'"), 'Unexpected inline script');
}

const route = '/?view=family-menu&entry=family';
const redirect = await request(route, 307, 'http://max.dishfinder.ru');
assert.equal(redirect.headers.get('location'), origin + route);
for (const path of [route, '/app']) {
  const entry = await request(path, 200);
  assert.ok(entry.bytes.equals(root.bytes), 'Entry document changed at ' + path);
}
await request('/healthz', 200);
for (const path of ['/api/me', '/api/workspace/menu-weeks', '/api/family-menu/access', '/api/library']) {
  const response = await request(path, 401);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
}

console.log(JSON.stringify({ origin, bytes: root.bytes.length, sha256: createHash('sha256').update(root.bytes).digest('hex'),
  entryRoutes: 3, protectedEndpoints: 4, elapsedMs: Date.now() - start }));
