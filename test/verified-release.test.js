import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {checkInventory, checkReleaseBase, requiredFiles, requireCandidate, candidateProbe} from '../scripts/release-bundle.js';

const rev = 'a'.repeat(40), sha = 'b'.repeat(64), tree = 'c'.repeat(64), id = 'sha256:' + 'd'.repeat(64);
const bash = process.platform === 'win32' ? path.join(process.env.ProgramFiles || 'C:/Program Files','Git/bin/bash.exe') : '/bin/bash';
const read = file => fs.readFileSync(file, 'utf8');

test('bundle rejects missing inputs before running checks and never promotes a different commit', () => {
  checkInventory(requiredFiles);
  for (const removed of requiredFiles) assert.throws(() => checkInventory(requiredFiles.filter(p => p !== removed)), /Missing/);
  for (const extra of ['.env.local','deploy/backup.key','../code','/unsafe']) assert.throws(() => checkInventory([...requiredFiles,extra]));
  assert.throws(() => candidateProbe('invalid'));
  assert.doesNotThrow(() => requireCandidate(false,rev,''));
  assert.doesNotThrow(() => requireCandidate(true,rev,rev));
  assert.throws(() => requireCandidate(false,rev,rev));
  assert.throws(() => requireCandidate(true,rev,'f'.repeat(40)));
});

test('common release stops on parallel changes or if the upload would consume the 6 GiB reserve', () => {
  const reserve=6*1024**3+(1024+640)*1024**2, size=156*1024**2, prior='b'.repeat(40);
  const status=(bytes=reserve+size)=>[prior,rev,rev,bytes].join('\n');
  const contains=(old,head)=>[rev,prior].includes(old) && head===rev;
  assert.doesNotThrow(()=>checkReleaseBase(status(),rev,size,contains));
  assert.throws(()=>checkReleaseBase(status(6*1024**3+size),rev,size,contains),/disk space/);
  assert.throws(()=>checkReleaseBase(status(reserve+size-1),rev,size,contains),/disk space/);
  assert.throws(()=>checkReleaseBase(status().replace(prior,'c'.repeat(40)),rev,size,contains),/deployed commit/);
  assert.throws(()=>checkReleaseBase(status().split('\n').slice(1).join('\n'),rev,size,contains),/snapshot/);
  assert.throws(()=>checkReleaseBase(status('invalid'),rev,size,contains),/snapshot/);
});

test('server accepts only the completed, fresh, live test image and checks the main predecessor for MAX', t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'verified-image-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  // Exercise the real validation functions with no access to the Docker socket.
  const source = read('deploy/verified-image.sh').replaceAll('/opt/recipeboibot-test','./staging').replaceAll('/opt/recipeboibot/','./main/');
  const mock = `set -euo pipefail
mkdir -p staging/backups staging/deploy main
touch staging/deploy/release-source-hash.js
date() { echo 1797670000; }
docker() {
  case "$1" in
    image) echo "$ACTUAL_IMAGE" ;;
    inspect) if [[ "$4" = "$BAD_CONTAINER" ]]; then echo "$ACTUAL_IMAGE starting"; else echo "$ACTUAL_IMAGE healthy"; fi ;;
    exec) echo "$ACTUAL_SOURCE";;
    *) exit 98 ;;
  esac
}
`;
  fs.writeFileSync(path.join(dir,'check.sh'), mock+source);
  const exercise = (action,opts={}) => spawnSync(bash,['check.sh',action,rev,sha,tree,id],{cwd:dir,encoding:'utf8',timeout:10000,
    env:{...process.env,ACTUAL_IMAGE:id,ACTUAL_SOURCE:tree,BAD_CONTAINER:'none',...opts}});
  const receipt=path.join(dir,'staging/backups/verified-release');
  const first=exercise('record');
  assert.equal(first.status,0,first.stderr);
  assert.equal(fs.readFileSync(receipt,'utf8').trim(),['v1',rev,sha,tree,id,1797670000].join(' '));
  fs.writeFileSync(path.join(dir,'staging/DEPLOYED_ARCHIVE_SHA256'),sha);
  fs.writeFileSync(path.join(dir,'staging/DEPLOYED_REVISION'),rev);
  assert.equal(exercise('production').stdout.trim(),id);
  assert.notEqual(exercise('max').status,0);
  fs.writeFileSync(path.join(dir,'main/DEPLOYED_REVISION'),rev);
  const ok=exercise('max');
  assert.equal(ok.status,0,ok.stderr);
  assert.equal(ok.stdout.trim(),id);
  for (const opts of [{ACTUAL_IMAGE:'sha256:'+'1'.repeat(64)},{ACTUAL_SOURCE:'wrong'},{BAD_CONTAINER:'recipeboibot-test-media'},{BAD_CONTAINER:'recipeboibot'}])
    assert.equal(exercise('max',opts).status,1);
  const proof=read(receipt);
  for(const [key,value] of [[rev,'e'.repeat(40)],[sha,'e'.repeat(64)],[tree,'e'.repeat(64)],[id,'latest'],['1797670000','1797666400'],['1797670000','1797670001']]) {
    fs.writeFileSync(receipt,proof.replace(key,value));
    assert.equal(exercise('production').status,1,key);
  }
  fs.unlinkSync(receipt);
  assert.equal(exercise('production').status,1);
});

test('test receipt follows isolated suite, runtime checks and retention, standalone MAX retains its full suite', () => {
  const first=read('deploy/apply-test-release.sh');
  const order=['node --test --test-concurrency=1','stop app','storage.py create test','verified-image.sh recipeboibot-test','retention.sh test --apply','verified-image.sh record'];
  const offsets=order.map(token=>first.lastIndexOf(token));
  assert.ok(offsets.every((v,i)=>v>=0 && (!i||v>offsets[i-1])));
  for(const [file,stage] of [['apply-release.sh','production'],['apply-max-release.sh','max']]) {
    const s=read('deploy/'+file);
    assert.ok(s.indexOf('bash "$proof" '+stage)>s.indexOf('flock -n 8'));
    assert.ok(s.indexOf('bash "$proof" '+stage)<s.indexOf('docker tag "$running_image"'));
    assert.match(s,/docker tag "\$verified_image"/);
    assert.match(s,/docker tag "\$previous"/);
  }
  const max=read('deploy/apply-max-release.sh');
  assert.match(max,/if \[\[ "\$shared" = true \]\]; then\n  docker tag [\s\S]*?\nelse\n  docker compose.*build app[\s\S]*?node --test --test-concurrency=1/);
  assert.ok(max.indexOf('MAX API TLS and bot identity verified')>max.indexOf('node --test'));
});
