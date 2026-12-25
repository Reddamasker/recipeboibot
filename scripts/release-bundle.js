import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'tar.exe') : 'tar';
export const bundlePaths = ['src', 'public', 'Dockerfile', 'package.json', 'test', 'scripts', 'landing/offers', 'landing/my-recipes', 'deploy'];
export const requiredFiles = [
  'Dockerfile', 'package.json', 'src/index.js', 'src/video-worker-server.js', 'public/index.html',
  'test/max-transport.test.js', 'test/deploy-retention.test.js', 'scripts/fixtures/max-virtual-time.mjs',
  'landing/offers/preview.mjs', 'landing/my-recipes/metrika-frame.js',
  'deploy/apply-release.sh', 'deploy/apply-test-release.sh', 'deploy/apply-max-release.sh',
  'deploy/readiness.test.js', 'deploy/release-source-hash.js', 'deploy/verified-image.sh',
  'deploy/video-worker.py', 'deploy/enable-persistent-logs.py', 'deploy/enable-monitor.sh',
  'deploy/ops-monitor.sh', 'deploy/storage.py', 'deploy/apply-storage.sh', 'deploy/retention.sh',
  'deploy/backup.sh', 'deploy/recipeboibot-retention.service', 'deploy/recipeboibot-retention.timer',
  'deploy/recipeboibot-monitor.service', 'deploy/recipeboibot-monitor.timer',
  'deploy/family-extra.mjs', 'deploy/max-ca-bundle.pem', 'deploy/compose.max.yaml'
];

function output(command, args) {
  const r = spawnSync(command, args, {cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(command + ' failed: ' + r.stderr.trim());
  return r.stdout.trimEnd();
}

export function checkInventory(files) {
  const names = new Set(files);
  for (const name of requiredFiles) {
    if (!names.has(name)) throw new Error('Missing release input: ' + name);
  }
  for (const name of names) {
    if (name.startsWith('/') || name.split('/').includes('..') || /(^|\/)\.env(?:$|\.)|\.(?:key|sqlite|pem\.private)$/i.test(name))
      throw new Error('Unexpected release input: ' + name);
  }
}

// Both the committed source and the actual Git export must include the complete
// isolated suite. Check both before starting a long validation.
export function checkReleaseInputs(revision) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Invalid revision');
  const files = output('git', ['ls-tree', '-r', '-z', revision, '--', ...bundlePaths]).split('\0').filter(Boolean).map(line => {
    if (!/^100(?:644|755) blob /.test(line)) throw new Error('Non-regular release input');
    return line.slice(line.indexOf('\t')+1);
  });
  checkInventory(files);
  return files;
}

export function createBundle(revision, archive) {
  const files = checkReleaseInputs(revision);
  output('git', ['archive', '--format=tar.gz', '-o', archive, revision, ...bundlePaths]);
  const entries = output(tar, ['-tzf', archive]).split(/\r?\n/);
  checkInventory(entries);
  const shipped = new Set(entries);
  for (const file of files) {
    if (/\.(?:test\.[cm]?js|sh|py)$/.test(file) && !shipped.has(file)) throw new Error('Missing exported file: ' + file);
  }
  const checksum = createHash('sha256').update(readFileSync(archive)).digest('hex');
  return {checksum, expectedSource: archiveSourceHash(archive)};
}

// A second operator can start an independent release during the local suite.
// Check only common rollouts. Existing single-contour maintenance is unaffected.
export function checkReleaseBase(snapshot, revision, archiveBytes = 0, contains = (old, next) =>
  spawnSync('git', ['merge-base', '--is-ancestor', old, next], {cwd:root}).status === 0) {
  const values = snapshot.trim().split(/\s+/);
  const free = Number(values.pop());
  if (values.length !== 3 || !values.every(v => /^[a-f0-9]{40}$/.test(v)) ||
      !Number.isSafeInteger(free) || free < 0 || !Number.isSafeInteger(archiveBytes) || archiveBytes < 0)
    throw new Error('Incomplete deployment snapshot');
  for (const previous of new Set(values)) {
    if (!contains(previous, revision))
      throw new Error('Release misses a deployed commit: ' + previous + '. Fetch and reconcile before retrying.');
  }
  const stageBudget = Math.max(1024**3, 6*archiveBytes) + 2*Math.max(320*1024**2, 2*archiveBytes);
  if (archiveBytes && free - archiveBytes < 6 * 1024 ** 3 + stageBudget)
    throw new Error('Insufficient disk space after upload: ' + free + ' free, archive ' + archiveBytes + ', test and promotions ' + stageBudget + ', reserve 6 GiB');
}

export function assertRevision(revision) {
  if (output('git', ['rev-parse', 'HEAD']) !== revision || output('git', ['status', '--porcelain']))
    throw new Error('Project changed after validation');
}

// The probe only selects the path. The server independently checks the exact
// archive, live predecessor(s) and immutable image under the Docker lock.
export function requireCandidate(shared, revision, pinned = process.env.RECIPE_VERIFIED_REVISION) {
  if (pinned && (!shared || pinned !== revision)) throw new Error('Verified test deployment is missing or changed');
}

export function candidateProbe(revision) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('Invalid revision');
  return "if grep -qs '^v1 " + revision + " ' /opt/recipeboibot-test/backups/verified-release; then echo shared; else echo standalone; fi";
}

export function sourceHash(directory = root) {
  const hash = createHash('sha256');
  function visit(relative) {
    for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true }).sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))) {
      const name = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(name);
      else if (entry.isFile()) hash.update(name).update('\0').update(readFileSync(path.join(directory, name)));
      else throw new Error('Release sources must not contain symlinks');
    }
  }
  visit('src'); visit('public');
  return hash.digest('hex');
}

export function archiveSourceHash(archive) {
  const extracted = mkdtempSync(path.join(tmpdir(), 'recipeboibot-max-hash-'));
  try {
    const result = spawnSync(tar, ['-xzf', path.resolve(archive), '-C', extracted, 'src', 'public'], { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Cannot inspect MAX release archive');
    return sourceHash(extracted);
  } finally { rmSync(extracted, { recursive: true, force: true }); }
}
