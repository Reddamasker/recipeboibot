// The optional anonymous /api/me probe records an auth_error(boot). Keep it
// out of routine reachability checks. No user identity or bot messages.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { get as httpsGet } from 'node:https';

const origin = 'https://max.dishfinder.ru';
const addresses = { moscow: '195.58.34.184', spb: '89.223.123.75' };
const node = process.argv[2] ?? 'dns';
assert.ok(node === 'dns' || Object.hasOwn(addresses, node), 'Expected dns, moscow or spb');
const checkAuth = process.argv[3] === '--check-auth';
assert.ok(process.argv.length <= (checkAuth ? 4 : 3), 'Unexpected argument');

// Pin only the socket destination. Keep the actual Host, SNI and certificate checks.
async function request(path, status, base = origin) {
  const url = new URL(path, base);
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  const options = { signal: AbortSignal.timeout(15000), agent: false };
  if (node !== 'dns') {
    options.family = 4;
    options.lookup = (name, opts, done) => done(null, addresses[node], 4);
  }
  const response = await new Promise((resolve, reject) => get(url, options, resolve).on('error', reject));
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  assert.equal(response.statusCode, status, path);
  return { headers: new Headers(response.headers), bytes: Buffer.concat(chunks) };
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
const protectedPaths = checkAuth ? ['/api/me', '/api/workspace/menu-weeks', '/api/family-menu/access', '/api/library'] : [];
for (const path of protectedPaths) {
  const response = await request(path, 401);
  assert.match(response.headers.get('content-type') || '', /application\/json/);
}

console.log(JSON.stringify({ origin, node, bytes: root.bytes.length, sha256: createHash('sha256').update(root.bytes).digest('hex'),
  entryRoutes: 3, protectedEndpoints: protectedPaths.length, elapsedMs: Date.now() - start }));
