import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { requireReleaseWindow } from '../scripts/release-window.js';

test('planning a container update respects midnight UTC as 03:00 Moscow and excludes 05:00', () => {
  for (const [iso, ok] of [
    ['2026-12-23T23:59:59Z', false], ['2026-12-24T00:00:00Z', true],
    ['2026-12-24T01:59:59Z', true], ['2026-12-24T02:00:00Z', false],
    ['2026-07-14T11:00:00Z', false],
  ]) {
    for (const action of ['--apply','--setup','--check','--setup-check']) {
      const call = () => requireReleaseWindow(action, new Date(iso));
      if (ok || action.endsWith('check')) assert.doesNotThrow(call);
      else assert.throws(call, /03:00.*05:00/);
    }
  }
});

test('general and direct CLI releases check the clock, including video worker replacement', () => {
  for (const script of ['release-all','deploy-test','deploy','deploy-max','deploy-storage']) {
    const source = readFileSync('scripts/' + script + '.js', 'utf8');
    assert.match(source, /requireReleaseWindow\(mode\)/, script);
  }
});

test('the remote clock is checked before work and just before each stop, while rollback is unrestricted', () => {
  const shell = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : '/bin/bash';
  for (const script of ['apply-release','apply-test-release','apply-max-release']) {
    const source = readFileSync('deploy/' + script + '.sh', 'utf8').replaceAll('\r','');
    const gate = source.match(/require_release_window\(\) \{[\s\S]*?\n\}/)?.[0];
    assert.ok(gate);
    assert.ok(source.indexOf('require_release_window',source.indexOf(gate) + gate.length) < source.indexOf('rollback()'));
    assert.match(source, /\nrequire_release_window(?: \|\| rollback)?\n[^\n]*docker compose [^\n]*stop /);
    assert.doesNotMatch(source.match(/rollback\(\) \{[\s\S]*?\n\}/)[0],/require_release_window/);
    for (const hour of ['02','03','04','05','bad']) {
      const r = spawnSync(shell, ['-c', gate + '\ndate() { test "$TZ" = Europe/Moscow && echo "$HOUR"; }\nrequire_release_window'],
        { env: { ...process.env, HOUR:hour }, encoding: 'utf8' });
      assert.equal(r.status, ['03','04'].includes(hour) ? 0 : 1, r.stderr);
    }
  }
});
