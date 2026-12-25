// One approved rollout. Normal deployment tools keep their own checks,
// isolation, backup, rollback and source parity verification.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireReleaseWindow } from './release-window.js';
const cwd=fileURLToPath(new URL('../',import.meta.url));
const mode=process.argv[2];
if(!['--check','--apply'].includes(mode)||process.argv.length!==3||!process.env.LOCALAPPDATA||
   process.env.RECIPEBOIBOT_CLOUD_DEPLOY_HOST)throw Error('Use --check or --apply on the release workstation');
requireReleaseWindow(mode);
const folder=join(process.env.LOCALAPPDATA,'RecipeBot','monitor');
const proof=readFileSync(join(folder,'max-support-20261224.receipt'),'ascii').trim();
if(!/^[a-f0-9]{64}$/.test(proof))throw Error('Missing MAX recipient verification');
const env={...process.env,MAX_SUPPORT_EXPECTED:proof};
const git=(...args)=>{
  const result=spawnSync('git',args,{cwd,env,encoding:'utf8',timeout:30000});
  if(result.status!==0)throw Error('Cannot verify repository');
  return result.stdout.trim();
};
const revision=git('rev-parse','HEAD');
const base='cdae6532bc7faa5747ea8bff404b48eee3a701c3';
function gate(){
  requireReleaseWindow(mode);
  if(git('status','--porcelain')||git('rev-parse','HEAD')!==revision)throw Error('Dirty or changed tree');
  if(git('ls-remote','origin','refs/heads/main').split(/\s+/)[0]!==base||git('merge-base',base,revision)!==base)
    throw Error('Main changed since preparation. Reconcile and revalidate first.');
  if(mode==='--apply'){
    const now=Date.now();
    if(now<Date.parse('2026-12-24T03:00:00+03:00')||now>=Date.parse('2026-12-24T05:00:00+03:00'))throw Error('Date not approved');
    const ready=JSON.parse(readFileSync(join(folder,'night-release-20261224.json'),'utf8'));
    if(ready.revision!==revision||ready.eligible!==true||ready.fullTestsPassed!==true||
      !['support','fulfillment','monitoring','drafts'].every(k=>ready[k]===true))throw Error('No matching release clearance');
  }
}
function run(file,action){
  gate();
  const result=spawnSync(process.execPath,['scripts/'+file,action],{cwd,env,stdio:'inherit'});
  if(result.status!==0)throw Error(file+' '+action+' stopped');
}
run('release-all.js','--check');
run('update-route-monitors.mjs','--check');
if(mode==='--apply'){
  gate();
  writeFileSync(join(folder,'night-release-20261224.started'),JSON.stringify({revision,at:new Date().toISOString()}),{flag:'wx'});
  run('update-route-monitors.mjs','--apply');
  run('release-all.js','--apply');
}
console.log('Support release gates passed',mode,revision);
