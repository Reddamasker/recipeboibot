// MAX has a separate container, environment and database; release sources are shared.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployFromCloud } from './cloud-deploy.js';
import { assertRevision, checkReleaseInputs, createBundle, candidateProbe, requireCandidate } from './release-bundle.js';
import { runReleaseTests } from './release-validation.js';

if (['--storage-only', '--monitor-only', '--retention-only', '--video-worker-only'].includes(process.argv[3]) && !process.env.NODE_TEST_CONTEXT) {
  const {deployStorage} = await import('./deploy-storage.js');
  deployStorage('max', process.argv[2]);
  process.exit(0);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MAX_HOST = 'recipeboibot-max.89-223-123-75.sslip.io';
export const LOCAL_ENV_KEYS = Object.freeze(['MAX_BOT_TOKEN', 'MAX_WEBHOOK_SECRET']);

export function parseDeployMaxArgs(args) {
  const [mode, flag, ...extra] = args;
  if (!['--check', '--apply', '--setup-check', '--setup'].includes(mode) || extra.length || (flag !== undefined && (flag !== '--enable-payments' || mode !== '--apply'))) throw new Error('Usage: node scripts/deploy-max.js --setup-check | --setup | --check | --apply [--enable-payments]');
  return { mode, enablePayments: flag === '--enable-payments' };
}

export function validateMaxEnvironment(source) {
  const result = {};
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (!match || !LOCAL_ENV_KEYS.includes(match[1])) throw new Error('MAX local environment contains an unsupported setting');
    if (Object.hasOwn(result, match[1])) throw new Error('Duplicate MAX local environment setting');
    const value = match[2];
    if (!/^[A-Za-z0-9._:-]+$/.test(value)) throw new Error('MAX local environment values must be unquoted plain tokens');
    result[match[1]] = value;
  }
  if (!result.MAX_BOT_TOKEN) throw new Error('MAX_BOT_TOKEN is required in .env.max.local');
  if (result.MAX_WEBHOOK_SECRET && !/^[A-Za-z0-9_-]{32,256}$/.test(result.MAX_WEBHOOK_SECRET)) throw new Error('MAX_WEBHOOK_SECRET must contain 32–256 safe characters');
  return result;
}

export { sourceHash, archiveSourceHash } from './release-bundle.js';
import { requireReleaseWindow } from './release-window.js';

function main() {
  const { mode, enablePayments } = parseDeployMaxArgs(process.argv.slice(2));
  requireReleaseWindow(mode);
  const verifiedOwner = process.env.MAX_SUPPORT_EXPECTED || '';
  if (verifiedOwner && (!/^[a-f0-9]{64}$/.test(verifiedOwner) || enablePayments || mode.startsWith('--setup'))) {
    throw new Error('Invalid support destination verification');
  }
  if (process.env.RECIPEBOIBOT_CLOUD_DEPLOY_HOST) {
    if (enablePayments) throw new Error('MAX payment configuration requires server administration');
    deployFromCloud('max', mode);
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 24) throw new Error('Node.js 24+ required');
  const target = 'root@89.223.123.75';
  const options = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4'];
  const identity = process.env.DEPLOY_IDENTITY || path.join(homedir(), '.ssh', 'recipeboibot_ed25519');
  if (existsSync(identity)) options.push('-i', identity);
  function run(command, args, { capture = false, input } = {}) {
    const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', input, stdio: input ? ['pipe', 'inherit', 'inherit'] : capture ? 'pipe' : 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
    return capture ? result.stdout.trim() : '';
  }
  const revision = run('git', ['rev-parse', 'HEAD'], { capture: true });
  checkReleaseInputs(revision);
  const script = readFileSync(path.join(root, 'deploy/apply-max-release.sh'));
  const checkMode = mode.startsWith('--setup') ? '--setup-check' : '--check';
  if (checkMode === '--setup-check') validateMaxEnvironment(readFileSync(path.join(root, '.env.max.local'), 'utf8'));
  run('ssh', [...options, target, `bash -s -- ${checkMode}`], { input: script });
  if (checkMode === '--check') run('ssh', [...options, target, 'if test -f /opt/recipeboibot-max/deploy/storage.py; then python3 /opt/recipeboibot-max/deploy/storage.py preflight max; fi']);
  if (verifiedOwner) run('ssh',[...options,target,`MAX_SUPPORT_EXPECTED=${verifiedOwner} python3 - --check`],
    {input:readFileSync(path.join(root,'deploy/max-support-recipient.py'))});
  if (mode.endsWith('check')) return;
  if (run('git', ['status', '--porcelain'], { capture: true })) throw new Error('Commit project changes before deploying. Only committed files are published.');
  const temporary = mkdtempSync(path.join(tmpdir(), 'recipeboibot-max-release-'));
  try {
    const archive = path.join(temporary, 'release.tgz');
    const { checksum, expectedSource } = createBundle(revision, archive);
    runReleaseTests(root);
    assertRevision(revision);
    const shared = mode === '--apply' && !enablePayments &&
      run('ssh', [...options, target, candidateProbe(revision)], {capture:true}) === 'shared';
    requireCandidate(shared, revision);
    const remote = `/root/recipeboibot-max-release-${checksum}`;
    if (!shared) run('scp', [...options, archive, `${target}:${remote}.tgz`]);
    run('scp', [...options, path.join(root, 'deploy/apply-max-release.sh'), `${target}:${remote}.sh`]);
    if (mode === '--setup') {
      // The secret file travels through SSH/SCP, never argv or terminal output.
      run('ssh', [...options, target, `umask 077; cat > '${remote}.env'`], { input: readFileSync(path.join(root, '.env.max.local')) });
    }
    const recipient = verifiedOwner ? 'MAX_SUPPORT_EXPECTED='+verifiedOwner+' ' : '';
    run('ssh', [...options, target, `${recipient}bash '${remote}.sh' '${mode}' '${revision}' '${checksum}' '${expectedSource}'${enablePayments ? " '--enable-payments'" : shared ? " '--shared'" : ''}`]);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && !process.env.NODE_TEST_CONTEXT) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
