import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const shell = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/bin/bash.exe') : '/bin/sh';
assert.ok(existsSync(shell), 'A POSIX shell is required to test the deployed monitor');
const script = path.resolve('deploy/ops-monitor.sh');
const shellQuote = value => {
  const posixPath = value.replaceAll('\\', '/').replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);
  return `'${posixPath.replaceAll("'", "'\\''")}'`;
};
const paymentFailure = 'Готовность платёжного контура не подтверждена';

// Every external command is isolated. No real Telegram, Docker, app or database is used.
const mockSource = `
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const scenario = JSON.parse(fs.readFileSync(process.env.MONITOR_SCENARIO, 'utf8'));
const [command, ...args] = process.argv.slice(2);
if (command === 'curl') {
  if (args.some(arg => arg.endsWith('/sendMessage'))) {
    if (scenario.alertFailure) process.exit(1);
    if (scenario.alertRejected) { console.log('{"ok":false}'); process.exit(0); }
    fs.appendFileSync(process.env.MONITOR_ALERTS, JSON.stringify(args.find(arg => arg.startsWith('text='))) + '\\n');
    console.log('{"ok":true,"result":{"message_id":1}}');
  } else if (args.some(arg => arg.endsWith('/readyz'))) {
    if (scenario.readinessFailure) process.exit(22);
    process.stdout.write(scenario.body);
  } else if (scenario.healthFailure) process.exit(7);
} else if (command === 'docker') {
  if (args[0] === 'inspect') console.log(scenario.container);
  else if (args.includes('src/service-watch.js')) {
    fs.readFileSync(0);
    console.log(scenario.cases.map(key=>'Контроль обслуживания — проверка заказа |case='+key).join('\\n'));
  } else if (args.some(arg=>arg.endsWith('-summary.js'))) console.log('{}');
  else if (args.some(arg => arg.includes('readMaxFunnelSnapshot'))) process.exit(scenario.bridgeFailure ? 1 : 0);
  else {
    const result = spawnSync(process.execPath, args.slice(args.indexOf('node') + 1), {input: fs.readFileSync(0), encoding:'utf8'});
    process.stdout.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
    process.exit(result.status ?? 1);
  }
} else if (command === 'date') {
  if (args[0] === '+%s') console.log(scenario.start + (scenario.elapsed || 0));
  else process.exit(2);
} else if (command === 'df') {
  if(scenario.diskMissing) process.exit(1);
  const free = scenario.freeMiB ?? ((scenario.disk || 20) >= 75 ? 7000 : 15000);
  console.log('Filesystem 1024-blocks Used Available Capacity Mounted on\\nmock 30000000 20 '+(free*1024)+' ' + (scenario.disk || 20) + '% /');
} else if (command === 'find') {
  console.log(Date.now() / 1000);
} else if (command === 'stat') {
  if(args.includes('%s')) { console.log(scenario.packageBytes);process.exit(0); }
  console.log(Math.floor(Date.now() / 1000) - (scenario.offsiteAge || 0));
} else if (command === 'flock') {
  process.exit(scenario.retentionBusy ? 75 : scenario.retentionFailure ? 1 : 0);
} else process.exit(2);
`;

function fixture(options = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), 'recipeboibot-monitor-'));
  const base = path.join(directory, 'base'), state = path.join(directory, 'state'), bin = path.join(directory, 'bin');
  for (const folder of [base, state, bin, path.join(base, 'backups'), path.join(base, 'deploy')]) mkdirSync(folder, { recursive: true });
  if (options.cases) {
    mkdirSync(path.join(base,'src'));
    writeFileSync(path.join(base,'src/service-watch.js'),'// fixture');
  }
  if (!options.missingRetention) writeFileSync(path.join(base, 'deploy/retention.sh'), '# fixture policy\n');
  writeFileSync(path.join(base, '.env.local'), `OPS_ALERT_CHAT_ID=123\nTELEGRAM_BOT_TOKEN=fake\nBILLING_REQUIRED=${options.required ?? false}\n`);
  if (!options.missingOffsite) writeFileSync(path.join(base, 'backups/offsite-last-success'), 'fixture');
  if (options.previous) writeFileSync(path.join(state, 'current-status'), options.previous);
  const helper = path.join(directory, 'mock.cjs');
  if (options.packageBytes) {
    const release = path.join(directory,'night','2026-12-26','release');
    mkdirSync(release,{recursive:true}); writeFileSync(path.join(release,'release.tgz'),'fixture');
  }
  writeFileSync(helper, mockSource);
  for (const command of ['curl', 'docker', 'df', 'find', 'stat', 'flock']) {
    writeFileSync(path.join(bin, command), `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(helper)} ${command} "$@"\n`, { mode: 0o755 });
  }
  writeFileSync(path.join(bin, 'date'), `#!/bin/sh\nif [ "$1" = "+%s" ]; then exec ${shellQuote(process.execPath)} ${shellQuote(helper)} date "$@"; fi\nexec /bin/date "$@"\n`, { mode: 0o755 });
  const scenarioFile = path.join(directory, 'scenario.json'), alertsFile = path.join(directory, 'alerts.jsonl');
  const env = {
    ...process.env,
    RECIPEBOIBOT_BASE_DIR: base.replaceAll('\\', '/'),
    RECIPEBOIBOT_MONITOR_STATE_DIR: state.replaceAll('\\', '/'),
    RECIPEBOIBOT_NIGHT_DIR: path.join(directory,'night').replaceAll('\\','/'),
    MONITOR_SCENARIO: scenarioFile,
    MONITOR_ALERTS: alertsFile
  };
  const scenario = {
    start: Math.floor(Date.now() / 1000),
    body: JSON.stringify({ ok: true, service: 'recipeboibot', billing: { required: options.required ?? false, configured: true } }),
    container: `running healthy 0 false ${new Date().toISOString()}`,
    ...options
  };
  return {
    run(changes = {}) {
      Object.assign(scenario, changes);
      writeFileSync(scenarioFile, JSON.stringify(scenario));
      // Set PATH inside the shell so Git Bash does not replace the fixture directory.
      const result = spawnSync(shell, ['-c', `PATH=${shellQuote(bin)}:$PATH; export PATH; sh ${shellQuote(script)}`], { env, encoding: 'utf8' });
      const alerts = existsSync(alertsFile) ? readFileSync(alertsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
      const status = existsSync(path.join(state, 'current-status')) ? readFileSync(path.join(state, 'current-status'), 'utf8').trimEnd() : '';
      return { ...result, alerts, statusText: status };
    },
    cleanup() { rmSync(directory, { recursive: true, force: true }); }
  };
}

function runOnce(options) {
  const context = fixture(options);
  try {
    context.run();
    const result = context.run({elapsed: 600});
    assert.equal(result.status, 0, result.stderr);
    return result;
  } finally { context.cleanup(); }
}

test('configured billing is healthy with either value of BILLING_REQUIRED', () => {
  for (const required of [false, true]) {
    const result = runOnce({ required });
    assert.equal(result.statusText, '');
    assert.deepEqual(result.alerts, []);
  }
});

test('repeated iPhone launches with no render notify on the next check', () => {
  const context = fixture({body: JSON.stringify({ok:true, service:'recipeboibot', billing:{configured:true}, iphoneLaunchesStalled:true})});
  try {
    assert.match(context.run().alerts[0], /Mini App на iPhone/);
    assert.equal(context.run({elapsed:120}).alerts.length, 1);
  } finally { context.cleanup(); }
});

test('retention waits for repeated failures across an hour and recovers silently', () => {
  const context = fixture({retentionFailure: true});
  try {
    for (const elapsed of [0, 600, 1200, 1800]) assert.equal(context.run({elapsed}).alerts.length, 0);
    assert.equal(context.run({elapsed: 1920, retentionFailure: false}).alerts.length, 0);
    for (const elapsed of [2040, 2640, 3240, 3840, 4440, 5040]) {
      assert.equal(context.run({elapsed, retentionFailure: true}).alerts.length, 0);
    }
    const first = context.run({elapsed: 5640});
    assert.equal(first.alerts.length, 1);
    assert.match(first.statusText, /Нарушена ротация/);
    assert.equal(context.run({retentionBusy: true}).statusText, first.statusText);
    const recovery = context.run({retentionFailure: false, retentionBusy: false});
    assert.equal(recovery.statusText, '');
    assert.equal(recovery.alerts.length, 1);
  } finally {context.cleanup();}
  assert.match(runOnce({missingRetention: true}).statusText, /Отсутствует общий механизм ротации/);
});

test('monitor parses live JSON independent of whitespace and field order', () => {
  const result = runOnce({ body: JSON.stringify({ billing: { configured: true, required: false }, service: 'recipeboibot', ok: true }, null, 2) });
  assert.equal(result.statusText, '');
});

test('unconfigured, malformed and unsuccessful readiness cannot appear healthy', () => {
  for (const body of [
    JSON.stringify({ ok: true, service: 'recipeboibot', billing: { required: false, configured: false } }),
    JSON.stringify({ ok: true, service: 'recipeboibot', billing: { required: true, configured: false } }),
    JSON.stringify({ ok: false, service: 'recipeboibot', billing: { configured: true } }),
    JSON.stringify({ ok: true, service: 'other', billing: { configured: true } }),
    JSON.stringify({ ok: true, service: 'recipeboibot', billing: { configured: 'true' } }),
    '{"ok":true,"billing":{"configured":true}', '{}'
  ]) {
    const result = runOnce({ body });
    assert.equal(result.statusText, paymentFailure);
    assert.equal(result.alerts.length, 1);
  }
  assert.equal(runOnce({ readinessFailure: true }).statusText, 'Проверка готовности платёжного контура недоступна');
});

test('short normal startup is tolerated but prolonged startup, OOM and restarts alert', () => {
  const recent = new Date(Date.now() - 20000).toISOString();
  const old = new Date(Date.now() - 120000).toISOString();
  assert.equal(runOnce({ container: `running starting 0 false ${recent}` }).statusText, '');
  for (const container of [`running starting 0 false ${old}`, `running unhealthy 0 false ${recent}`, `running starting 1 false ${recent}`, `running starting 0 true ${recent}`, '']) {
    assert.ok(runOnce({ container }).statusText, container);
  }
  assert.match(runOnce({ container: `running starting 0 false ${recent}`, healthFailure: true }).statusText, /healthcheck недоступен/);
});

test('real offsite warning remains and repeated state does not send duplicates', () => {
  const context = fixture({ missingOffsite: true });
  try {
    assert.equal(context.run().alerts.length, 0);
    const first = context.run({elapsed: 600});
    assert.equal(first.status, 0, first.stderr);
    assert.equal(first.statusText, 'Ещё не подтверждена внешняя резервная копия');
    assert.equal(first.alerts.length, 1);
    assert.equal(context.run().alerts.length, 1);
  } finally { context.cleanup(); }
  assert.equal(runOnce({ offsiteAge: 140000 }).statusText, 'Внешняя резервная копия старше 36 часов');
});

test('a previously delivered backup warning stays silent across the upgrade', () => {
  const result = runOnce({ missingOffsite: true, previous: 'Ещё не подтверждена внешняя резервная копия\nПродажи выключены: BILLING_REQUIRED не равен true' });
  assert.equal(result.alerts.length, 0);
  assert.equal(result.statusText, 'Ещё не подтверждена внешняя резервная копия');
});

test('failed alert delivery preserves state for retry, recovery is silent', () => {
  const context = fixture({ previous: 'previous failure', readinessFailure: true, alertFailure: true });
  try {
    context.run();
    const failed = context.run({elapsed: 600});
    assert.notEqual(failed.status, 0);
    assert.equal(failed.statusText, '');
    const delivered = context.run({ alertFailure: false });
    assert.equal(delivered.status, 0, delivered.stderr);
    assert.equal(delivered.alerts.length, 1);
    const recovered = context.run({ readinessFailure: false });
    assert.equal(recovered.statusText, '');
    assert.equal(recovered.alerts.length, 1);

    assert.equal(context.run().alerts.length, 1);
  } finally { context.cleanup(); }
});

test('MAX aggregate failure alerts once and its recovery is silent with a persistent backup warning', () => {
  const context = fixture({ missingOffsite: true, previous: 'Ещё не подтверждена внешняя резервная копия', bridgeFailure: true });
  try {
    context.run();
    const failed = context.run({elapsed: 600});
    assert.equal(failed.status, 0, failed.stderr);
    assert.match(failed.statusText, /Данные MAX недоступны/);
    assert.equal(failed.alerts.length, 1);
    assert.equal(context.run().alerts.length, 1);
    const recovered = context.run({ bridgeFailure: false });
    assert.equal(recovered.statusText, 'Ещё не подтверждена внешняя резервная копия');
    assert.equal(recovered.alerts.length, 1);
    assert.doesNotMatch(failed.alerts[0], /резервная копия/);
    assert.equal(context.run().alerts.length, 1);
  } finally { context.cleanup(); }
});

test('Telegram application rejection preserves the incident for another delivery attempt', () => {
  const context = fixture({ bridgeFailure: true, alertRejected: true });
  try {
    assert.equal(context.run().alerts.length, 0);
    assert.notEqual(context.run({elapsed: 600}).status, 0);
    assert.equal(context.run().statusText, '');
    const retried = context.run({ alertRejected: false });
    assert.equal(retried.status, 0, retried.stderr);
    assert.match(retried.statusText, /Данные MAX недоступны/);
    assert.equal(retried.alerts.length, 1);
  } finally { context.cleanup(); }
});

test('missing checks reset confirmation and changing percentages keep one disk incident', () => {
  const context = fixture({ disk: 76 });
  try {
    assert.equal(context.run().alerts.length, 0);
    assert.equal(context.run({ elapsed: 1200, disk: 77 }).alerts.length, 0);
    assert.equal(context.run({ elapsed: 1799, disk: 78 }).alerts.length, 0);
    const confirmed = context.run({ elapsed: 1800, disk: 79 });
    assert.equal(confirmed.alerts.length, 1);
    assert.match(confirmed.alerts[0], /79%/);
    assert.equal(context.run({ elapsed: 1920, disk: 80 }).alerts.length, 1);
  } finally { context.cleanup(); }
});

test('disk budget warns below 75%, escalates once per level and re-arms only on sustained recovery',()=>{
  const c=fixture({disk:74,freeMiB:7566});
  try {
    assert.equal(c.run().alerts.length,0);
    const warned=c.run({elapsed:600});
    assert.equal(warned.status,0,warned.stderr);
    assert.deepEqual(warned.alerts,['text=Твои рецепты: требуется внимание.\nДиск заполнен на 74%']);
    assert.equal(c.run({elapsed:720,freeMiB:8200}).alerts.length,1);
    assert.equal(c.run({elapsed:840,freeMiB:7550}).alerts.length,1);
    assert.equal(c.run({elapsed:960,freeMiB:6000,disk:80}).alerts.length,2);
    assert.equal(c.run({elapsed:1080,freeMiB:3980,disk:87}).alerts.at(-1),'text=Твои рецепты: требуется внимание.\nКритически заполнен диск: 87%');
    assert.equal(c.run({elapsed:1200,freeMiB:5600,disk:81}).alerts.length,3);
    assert.equal(c.run({elapsed:1320,diskMissing:true}).alerts.length,3);
    assert.equal(c.run({elapsed:1440,diskMissing:false,freeMiB:3900}).alerts.length,3);
    for (const elapsed of [1560,1800,2040,2160]) assert.equal(c.run({elapsed,disk:60,freeMiB:12000}).alerts.length,3);
    assert.equal(c.run({elapsed:2280,freeMiB:6000,disk:80}).alerts.length,4);
  } finally {c.cleanup();}
});

test('disk detection sizes a larger bundle and never commits an undelivered escalation',()=>{
  const c=fixture({packageBytes:256*1024**2,disk:70,freeMiB:9000});
  try {
    assert.match(c.run().stdout,/required=9663676416 /);
    assert.equal(c.run({elapsed:600}).alerts.length,1);
    assert.notEqual(c.run({elapsed:720,disk:91,alertRejected:true}).status,0);
    assert.equal(c.run({elapsed:840,alertRejected:false}).alerts.length,2);
    assert.equal(c.run({elapsed:960}).alerts.length,2);
  } finally {c.cleanup();}
});

test('one open order never silences another, repeats stay silent and receipts never leave the host',()=>{
  const a='a'.repeat(16),b='b'.repeat(16),c='c'.repeat(16);
  const context=fixture({cases:[a]});
  try {
    assert.equal(context.run().alerts.length,1);
    const second=context.run({cases:[a,b,c],elapsed:120});
    assert.equal(second.status,0,second.stderr);
    assert.equal(second.alerts.length,2);
    assert.equal(second.alerts[1].split('проверка заказа').length,2);
    assert.doesNotMatch(second.alerts.join(' '),/case=|[abc]{16}/);
    assert.match(second.statusText,/case=bbbbbbbbbbbbbbbb/);
    assert.equal(context.run({cases:[b,c],elapsed:240}).alerts.length,2);
  } finally { context.cleanup(); }
});
