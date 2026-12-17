import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';

test('video worker repairs the existing slot under a private deployment umask', t => {
  const python = [process.env.REVIEW_TEST_PYTHON, 'python3', 'python'].filter(Boolean)
    .find(cmd => spawnSync(cmd, ['--version']).status === 0);
  if (!python) return t.skip('Run video_worker_lock_test.py on the deployment host');
  const result = spawnSync(python, ['-B', 'test/video_worker_lock_test.py'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('each contour supports an isolated video release with idle check and rollback', () => {
  for (const script of ['deploy-test', 'deploy', 'deploy-max']) {
    assert.match(fs.readFileSync('scripts/' + script + '.js','utf8'), /'--video-worker-only'/);
  }
  const apply = fs.readFileSync('deploy/apply-storage.sh','utf8');
  assert.match(apply, /SELECT 1 FROM import_queue WHERE running=1/);
  assert.match(apply, /trap rollback_video ERR/);
  assert.ok(apply.indexOf('python3 "$tmp" "$name"') < apply.indexOf('mv -f -- "$tmp" "$file"'));
  assert.match(fs.readFileSync('deploy/video-worker.py','utf8'), /health = LOCK_PROBE/);
});
