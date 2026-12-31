// Production-only payload, identical to the standalone path in scripts/deploy.js.
// Hash uncompressed sources from the reviewed Git archive, never the Windows checkout.
import fs from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

export async function siteBundle(revision, archive) {
  const {checkReleaseInputs,archiveSourceHash,assertRevision}=await import(pathToFileURL(resolve('scripts/release-bundle.js')));
  assertRevision(revision);
  checkReleaseInputs(revision);
  const names=['src','public','Dockerfile','package.json','deploy/video-worker.py','deploy/enable-persistent-logs.py',
    'deploy/ops-monitor.sh','deploy/enable-monitor.sh','deploy/storage.py','deploy/apply-storage.sh','deploy/retention.sh','deploy/backup.sh',
    'deploy/recipeboibot-retention.service','deploy/recipeboibot-retention.timer','deploy/recipeboibot-monitor.service','deploy/recipeboibot-monitor.timer'];
  const source=execFileSync('git',['show',revision+':scripts/deploy.js'],{encoding:'utf8'});
  const args=source.match(/'archive', '--format=tar.gz', '-o', archive, revision,([\s\S]*?)\]\);/);
  assert(args,'review standalone files before use');
  assert.deepEqual([...args[1].matchAll(/'([^']+)'/g)].map(row=>row[1]),names);
  execFileSync('git',['archive','--format=tar.gz','-o',archive,revision,...names]);
  const checksum=createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
  const expectedSource=archiveSourceHash(archive);
  assertRevision(revision);
  return {checksum,expectedSource};
}
