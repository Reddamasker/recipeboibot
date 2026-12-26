// Publish the same shared src/public tree to the separate test bot.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, copyFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployFromCloud } from './cloud-deploy.js';
import { assertRevision, checkReleaseBase, checkReleaseInputs, createBundle } from './release-bundle.js';
import { runReleaseTests } from './release-validation.js';
import { requireReleaseWindow } from './release-window.js';

if (['--storage-only', '--monitor-only', '--retention-only', '--video-worker-only'].includes(process.argv[3]) && !process.env.NODE_TEST_CONTEXT) {
  const {deployStorage} = await import('./deploy-storage.js');
  deployStorage('test', process.argv[2]);
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2];
if (!['--check', '--apply'].includes(mode) || process.argv.length !== 3) {
  // Node's default test discovery treats deploy-test.js as a test file.
  // In that context this command-line utility must be an inert, successful file.
  if (process.env.NODE_TEST_CONTEXT) process.exit(0);
  console.error('Usage: node scripts/deploy-test.js --check | --apply'); process.exit(2);
}
requireReleaseWindow(mode);
const target = 'root@89.223.123.75';
const options = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4'];
const identity = process.env.DEPLOY_IDENTITY || path.join(homedir(), '.ssh', 'recipeboibot_ed25519');
if (existsSync(identity)) options.push('-i', identity);
function run(command, args, capture = false) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})` + (capture ? `: ${result.stderr.trim()}` : ''));
  return capture ? result.stdout.trim() : '';
}
function checkCommonBase(revision, archive) {
  if (!process.env.RECIPE_VERIFIED_REVISION) return;
  const snapshot = run('ssh', [...options, target, [
    'set -e',
    'exec 8>>/tmp/recipeboibot-docker-deploy.lock',
    'flock -sn 8 || { echo "Another deployment is running" >&2; exit 1; }',
    'cat /opt/recipeboibot-test/DEPLOYED_REVISION /opt/recipeboibot/DEPLOYED_REVISION /opt/recipeboibot-max/DEPLOYED_REVISION',
    'df -B1 --output=avail /opt/recipeboibot-test | tail -1'
  ].join('; ')], true);
  checkReleaseBase(snapshot, revision, archive ? statSync(archive).size : 0);
}
try {
  if (process.env.RECIPEBOIBOT_CLOUD_DEPLOY_HOST && !process.env.NODE_TEST_CONTEXT) {
    deployFromCloud('test', mode);
    process.exit(0);
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24+ required');
  const revision = run('git', ['rev-parse', 'HEAD'], true);
  if (process.env.RECIPE_VERIFIED_REVISION && process.env.RECIPE_VERIFIED_REVISION !== revision)
    throw new Error('Revision changed before test release');
  checkReleaseInputs(revision);
  if (mode === '--check') checkCommonBase(revision);
  run('ssh', [...options, target, 'cd /opt/recipeboibot-test && docker compose -f compose.test.yaml ps && curl -fsS http://127.0.0.1:3088/healthz']);
  run('ssh', [...options, target, 'if test -f /opt/recipeboibot-test/deploy/storage.py; then python3 /opt/recipeboibot-test/deploy/storage.py preflight test; fi']);
  if (mode === '--apply') {
    if (run('git', ['status', '--porcelain'], true)) throw new Error('Commit project changes before deploying. Only committed files are published.');
    const temp = mkdtempSync(path.join(tmpdir(), 'recipeboibot-test-release-'));
    try {
      const archive = path.join(temp, 'release.tgz'), script = path.join(temp, 'apply.sh');
      const { checksum, expectedSource } = createBundle(revision, archive);
      checkCommonBase(revision, archive);
      runReleaseTests(root);
      assertRevision(revision);
      checkCommonBase(revision, archive);
      copyFileSync(path.join(root, 'deploy', 'apply-test-release.sh'), script);
      const remote = '/root/recipeboibot-test-release-' + checksum;
      run('scp', [...options, archive, target + ':' + remote + '.tgz']);
      run('scp', [...options, script, target + ':' + remote + '.sh']);
      run('ssh', [...options, target, ['bash', remote + '.sh', checksum, expectedSource, revision].join(' ')]);
    } finally { rmSync(temp, {recursive:true, force:true}); }
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
