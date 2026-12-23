// Local SSH rollout only. Stop at the first failed command, preserving the
// per-platform gates and the ability to roll back a single container.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertRevision, checkReleaseInputs } from './release-bundle.js';
import { requireReleaseWindow } from './release-window.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const stages = ['scripts/deploy-test.js', 'scripts/deploy.js', 'scripts/deploy-max.js'];
const mode = process.argv[2];
if (!['--check', '--apply'].includes(mode) || process.argv.length !== 3 || process.env.NODE_TEST_CONTEXT || process.env.RECIPEBOIBOT_CLOUD_DEPLOY_HOST) {
  console.error('Local SSH only: node scripts/release-all.js --check | --apply');
  process.exit(2);
}
requireReleaseWindow(mode);
const start = Date.now();
const result = spawnSync('git', ['rev-parse', 'HEAD'], {cwd:root, encoding:'utf8'});
if (result.status !== 0) throw new Error('Cannot resolve release revision');
const revision = result.stdout.trim();
checkReleaseInputs(revision);
const env = { ...process.env, RECIPE_VERIFIED_REVISION: revision };
function run(script, action) {
  requireReleaseWindow(action);
  if (mode === '--apply') assertRevision(revision);
  const at = Date.now();
  console.log(new Date(at).toISOString(), revision, script, action);
  const r = spawnSync(process.execPath, [script, action], {cwd:root, env, stdio:'inherit'});
  console.log(JSON.stringify({script, action, revision, exit:r.status, seconds:(Date.now()-at)/1000}));
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(1);
}
for (const stage of stages) run(stage, '--check');
if (mode === '--apply') {
  for (const stage of stages) {
    if (stage !== stages[0]) run(stage, '--check');
    run(stage, '--apply');
  }
  for (const stage of stages) run(stage, '--check');
}
console.log(JSON.stringify({mode, revision, totalSeconds:(Date.now()-start)/1000}));
