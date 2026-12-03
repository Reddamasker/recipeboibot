import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const shell = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : '/bin/sh';
// Cloud app archives reuse the server's installed deployment tools. Keep these
// checks beside the helper so they always exercise the version being shipped.
const source = readFileSync(new URL('./apply-release.sh', import.meta.url), 'utf8');
const publish = source.slice(source.indexOf('i=0\nwhile '));
const rollbackStart = source.indexOf('rollback() {');
const rollback = source.slice(rollbackStart, source.indexOf('\n}', rollbackStart) + 2);

const mocks = `set -eu
sudo() { if [ "$1" = -n ]; then shift; fi; "$@"; }
next() { n=0; [ ! -f "$1" ] || n=$(cat "$1"); n=$((n+1)); printf '%s' "$n" > "$1"; }
sleep() { :; }
tar() { :; }
python3() { :; }
sh() { :; }
tee() { cat >/dev/null; }
bash() { printf '%s\\n' "$*" >> cleanup; }
docker() {
  if [ "$1" = inspect ] && [ "$3" = '{{.State.Health.Status}}' ]; then
    next health-count
    if [ "$SCENARIO" = restore-never ] || { [ "$SCENARIO" = restore-delayed ] && [ "$n" -eq 1 ]; }; then
      printf '%s\\n' starting
    else printf '%s\\n' healthy; fi
  fi
}
curl() {
  case "$*" in
    */readyz*)
      next ready-count
      if [ "$SCENARIO" = never ] || { [ "$SCENARIO" = delayed ] && [ "$n" -eq 1 ]; }; then
        printf '%s\\n' '{"ok":false,"telegramPolling":{"ready":false}}'; return 22
      fi
      if [ "$SCENARIO" = false-ok ]; then printf '%s\\n' '{"ok":false}'; return 0; fi
      printf '%s\\n' '{"ok":true}';;
    */healthz*) printf '%s\\n' '{"ok":true}';;
  esac
}
health_url=https://fixture.invalid
expected_source=
revision=fixture
backup=fixture
previous=fixture
`;

function run(scenario, code, verify) {
  const directory = mkdtempSync(path.join(tmpdir(), 'deploy-ready-'));
  try {
    const result = spawnSync(shell, ['-c', mocks + code], {
      cwd: directory, env: {...process.env, SCENARIO: scenario}, encoding: 'utf8', timeout: 10000
    });
    assert.equal(result.error, undefined);
    const count = name => Number(readFileSync(path.join(directory, name + '-count'), 'utf8'));
    verify(result, count, directory);
  } finally { rmSync(directory, {recursive: true, force: true}); }
}

for (const [scenario, attempts, success] of [['ready', 1, true], ['delayed', 2, true], ['never', 30, false], ['false-ok', 30, false]]) {
  test(`production publication ${scenario}: readiness is required and waiting is bounded`, () => {
    run(scenario, 'rollback() { exit 17; }\n' + publish, (result, count) => {
      assert.equal(result.status, success ? 0 : 17, result.stderr);
      assert.equal(count('ready'), attempts);
      if (scenario !== 'ready') assert.match(result.stderr, /Waiting for application readiness/);
      if (scenario === 'delayed') assert.match(result.stderr, /telegramPolling/);
    });
  });
}

for (const [scenario, attempts, cleaned] of [['restore-delayed', 2, true], ['restore-never', 30, false]]) {
  test(`production rollback ${scenario}: retention waits for a healthy restored container`, () => {
    run(scenario, rollback + '\nrollback\n', (result, count, directory) => {
      assert.equal(result.status, 1, result.stderr);
      assert.equal(count('health'), attempts);
      assert.equal(existsSync(path.join(directory, 'cleanup')), cleaned);
      if (cleaned) assert.match(readFileSync(path.join(directory, 'cleanup'), 'utf8'), /production --apply/);
    });
  });
}
