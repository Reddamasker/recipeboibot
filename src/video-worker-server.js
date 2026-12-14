import { importAttemptContext } from './import-attempt-context.js';
import http from 'node:http';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { workerSocket } from './video-worker-client.js';

const marker = 'VIDEO_IMPORT ';
const frame = value => JSON.stringify(value) + '\n';
const failure = (message, code = 'VIDEO_WORKER_UNAVAILABLE', status = 503) => ({ error: { message, code, status } });

async function processOne() {
  const { prepareUrlRecipe, normalizeSourceUrl } = await import('./importer.js');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const { userId, url, jobId } = JSON.parse(Buffer.concat(chunks).toString());
  const emit = value => process.stdout.write(marker + frame(value));
  try {
    const recipe = await importAttemptContext.run(jobId, () => prepareUrlRecipe(userId, normalizeSourceUrl(url), {}, (phase, data) => emit({ phase, data })));
    emit({ recipe });
  } catch (e) {
    emit({ error: { message: e.message, code: e.code, status: e.status || 500, providerStatus:e.providerStatus, retryAfter:e.retryAfter, errorCode: e.errorCode, incompleteReason: e.incompleteReason } });
  }
}

function execute(payload, response) {
  return new Promise(resolve => {
    // All platform workers share this advisory lock, but each has its own database and credentials.
    const child = spawn('flock', ['-w', '480', '/var/lock/recipe-import/slot', process.execPath, 'src/video-worker-server.js', '--job'],
      { detached: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const cancel = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
    const timer = setTimeout(cancel, 15 * 60000);
    response.once('close', cancel);
    let finished = false;
    const lines = createInterface({ input: child.stdout });
    lines.on('line', line => {
      if (!line.startsWith(marker) || response.destroyed) return;
      const message = line.slice(marker.length);
      let event;
      try { event = JSON.parse(message); } catch { cancel(); return; }
      if (event.recipe || event.error) finished = true;
      response.write(message + '\n');
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(payload));
    child.on('error', () => {});
    child.once('close', () => {
      clearTimeout(timer);
      response.removeListener('close', cancel);
      if (!response.destroyed) response.end(finished ? '' : frame(failure('Обработка видео прервалась. Повторите попытку.')));
      resolve();
    });
  });
}

async function serve() {
  fs.rmSync(workerSocket, { force: true });
  let tail = Promise.resolve(), pending = 0;
  const server = http.createServer(async (req, res) => {
    if (req.url === '/healthz' && req.method === 'GET') return res.end('ok');
    if (req.method !== 'POST' || req.url !== '/prepare') { res.writeHead(404); return res.end(); }
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) { res.writeHead(413); return res.end(); }
      }
      const payload = JSON.parse(body);
      if (typeof payload.userId !== 'string' || typeof payload.url !== 'string') { res.writeHead(400); return res.end(); }
      if (pending >= 8) return res.end(frame(failure('Очередь обработки видео заполнена. Повторите позже.', 'VIDEO_QUEUE_FULL', 429)));
      pending++;
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.flushHeaders();
      const run = () => res.destroyed ? undefined : execute(payload, res);
      tail = tail.then(run, run).finally(() => { pending--; });
    } catch { if (!res.destroyed) res.end(frame(failure('Не удалось принять задание.'))); }
  });
  server.listen(workerSocket, () => fs.chmodSync(workerSocket, 0o600));
}

if (process.argv.includes('--job')) await processOne();
else await serve();
