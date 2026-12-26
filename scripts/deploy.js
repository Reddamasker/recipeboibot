// Публикация коммита на существующий сервер. Секреты остаются на сервере.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, copyFileSync, existsSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployFromCloud } from './cloud-deploy.js';
import { assertRevision, checkReleaseInputs, createBundle, candidateProbe, requireCandidate } from './release-bundle.js';
import { runReleaseTests } from './release-validation.js';
import { requireReleaseWindow } from './release-window.js';

if (process.argv[3] === '--metrika-starts-only' && !process.env.NODE_TEST_CONTEXT) {
  const {deployMetrika} = await import('./deploy-metrika-starts.js');
  deployMetrika(process.argv[2]);
  process.exit(0);
}

if (['--storage-only', '--monitor-only', '--retention-only', '--video-worker-only'].includes(process.argv[3]) && !process.env.NODE_TEST_CONTEXT) {
  const {deployStorage} = await import('./deploy-storage.js');
  deployStorage('production', process.argv[2]);
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = process.env.DEPLOY_TARGET || 'root@89.223.123.75';
const healthUrl = process.env.DEPLOY_URL || 'https://dishfinder.ru';
const mode = process.argv[2];
if (!['--check', '--apply'].includes(mode) || process.argv.length !== 3) {
  console.error('Usage: node scripts/deploy.js --check | --apply'); process.exit(2);
}
requireReleaseWindow(mode);
function run(command, args, capture = false) {
  const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${command} failed (${r.status})${capture ? ': ' + r.stderr.trim() : ''}`);
  return capture ? r.stdout.trim() : '';
}
const sshOptions = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4'];
const identity = process.env.DEPLOY_IDENTITY || path.join(homedir(), '.ssh', 'recipeboibot_ed25519');
if (existsSync(identity)) sshOptions.push('-i', identity);
try {
  if (process.env.RECIPEBOIBOT_CLOUD_DEPLOY_HOST && !process.env.NODE_TEST_CONTEXT) {
    deployFromCloud('production', mode);
    process.exit(0);
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24+ required');
  if (target !== 'root@89.223.123.75') throw new Error('Unknown deployment target');
  if (!['https://dishfinder.ru', 'https://recipeboibot.89-223-123-75.sslip.io'].includes(healthUrl)) throw new Error('Unknown health URL');
  const revision = run('git', ['rev-parse', 'HEAD'], true);
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Invalid Git revision');
  checkReleaseInputs(revision);
  run('ssh', [...sshOptions, target, 'cd /opt/recipeboibot && test -f .env.local && sudo -n docker compose ps && curl -fsS http://127.0.0.1:3087/healthz']);
  run('ssh', [...sshOptions, target, 'if test -f /opt/recipeboibot/deploy/storage.py; then sudo -n python3 /opt/recipeboibot/deploy/storage.py preflight production; fi']);
  if (mode === '--check') { console.log(`\nSSH and server ready. Local revision: ${revision}`); process.exit(0); }
  if (run('git', ['status', '--porcelain'], true)) throw new Error('Commit project changes before deploying. Only committed files are published.');
  const temp = mkdtempSync(path.join(tmpdir(), 'recipeboibot-release-'));
  try {
    const archive = path.join(temp, 'release.tgz'), script = path.join(temp, 'apply.sh');
    const remoteBase = `/root/recipeboibot-release-${revision}`;
    const shared = run('ssh', [...sshOptions, target, candidateProbe(revision)], true) === 'shared';
    requireCandidate(shared, revision);
    let bundle;
    if (shared) bundle = createBundle(revision, archive);
    else {
      run('git', ['archive', '--format=tar.gz', '-o', archive, revision,
        'src', 'public', 'Dockerfile', 'package.json',
        'deploy/video-worker.py', 'deploy/enable-persistent-logs.py', 'deploy/ops-monitor.sh', 'deploy/enable-monitor.sh',
        'deploy/storage.py', 'deploy/apply-storage.sh', 'deploy/retention.sh', 'deploy/backup.sh',
        'deploy/recipeboibot-retention.service', 'deploy/recipeboibot-retention.timer',
        'deploy/recipeboibot-monitor.service', 'deploy/recipeboibot-monitor.timer']);
    }
    runReleaseTests(root);
    assertRevision(revision);
    copyFileSync(path.join(root, 'deploy', 'apply-release.sh'), script);
    if (!shared) run('scp', [...sshOptions, archive, target + ':' + remoteBase + '.tgz']);
    run('scp', [...sshOptions, script, target + ':' + remoteBase + '.sh']);
    const remoteArchive = shared ? '/root/recipeboibot-test-release-' + bundle.checksum + '.tgz' : remoteBase + '.tgz';
    const args = ['sh', remoteBase + '.sh', revision, remoteArchive, healthUrl];
    if (shared) args.push(bundle.expectedSource, bundle.checksum);
    run('ssh', [...sshOptions, target, args.join(' ')]);
  } finally { rmSync(temp, {recursive:true, force:true}); }
} catch (error) { console.error(error.message); process.exitCode = 1; }
