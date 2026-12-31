// Run from the application worktree, using the separate ops checkout's script.
// Never export a working directory, private credentials, customer files or a Git checkout.
import fs from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';

const [date,outarg] = process.argv.slice(2);
assert.match(date,/^20\d\d-\d\d-\d\d$/);
const start=Date.parse(date+'T03:00:00+03:00');
assert(start>Date.now() && start-Date.now()<86400000);
const tools=dirname(fileURLToPath(import.meta.url)), out=resolve(outarg);
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const {createBundle,assertRevision}=await import(pathToFileURL(resolve('scripts/release-bundle.js')));
const rev=git('rev-parse','HEAD');
const main=git('ls-remote','origin','refs/heads/main').split(/\s+/)[0];
assert.match(main,/^[0-9a-f]{40}$/);
assert.equal(git('merge-base',main,rev),main);
assertRevision(rev);
const sha=b=>createHash('sha256').update(b).digest('hex');
const test=JSON.parse(fs.readFileSync(join(out,'full.json'),'utf8').replace(/^\uFEFF/,''));
const log=fs.readFileSync(join(out,'full.log'));
assert(test.clean && test.revision===rev && test.exitCode===0 && sha(log)===test.report);
assert(Date.parse(test.start)>start-86400000 && Date.parse(test.end)<=Date.now() && Date.parse(test.end)>Date.parse(test.start));
const n=name=>Number(log.toString().match(new RegExp('(?:ℹ|#) '+name+' (\\d+)\\s*$','m'))?.[1]);
assert(n('pass')>=1500 && n('pass')===n('tests') && ['fail','cancelled','skipped','todo'].every(k=>n(k)===0));
const gate=JSON.parse(fs.readFileSync(join(out,'review.json'),'utf8').replace(/^\uFEFF/,''));
assert(gate.date===date && gate.revision===rev && gate.base===main && gate.expectedTests===n('pass'));
for(const k of ['support','fulfillment','monitoring','drafts','recipient','preflight','browserProfiles','approved'])assert.equal(gate[k],true,k);
assert.match(gate.live,/^[a-f0-9]{40}$/);
assert.equal(git('merge-base',gate.live,rev),gate.live);
assert.match(gate.image,/^sha256:[a-f0-9]{64}$/);
if(gate.testLive||gate.testImage){
  assert.match(gate.testLive,/^[a-f0-9]{40}$/);
  assert.match(gate.testImage,/^sha256:[a-f0-9]{64}$/);
  assert.equal(git('merge-base',gate.testLive,rev),gate.testLive);
}
assert.match(gate.monitorBefore,/^[a-f0-9]{64}$/);
const receipt=fs.readFileSync(join(out,'recipient.receipt'),'ascii').trim();
assert.match(receipt,/^[a-f0-9]{64}$/);
const primary=join(out,'release'), watch=join(out,'watch');
for(const folder of [primary,watch]) fs.mkdirSync(folder,{mode:0o700});
const {presentation}=await import(pathToFileURL(resolve('scripts/deploy-family-landing.mjs')));
const archive=join(primary,'release.tgz');
assert([undefined,'family-live'].includes(gate.scope),'unknown scope');
const website=gate.scope==='family-live';
let before;
if(website){
  assert.equal(gate.metrika,true);
  const prior=resolve(process.argv[4]);
  assert.equal(git('-C',prior,'status','--porcelain'),'');
  assert.equal(git('-C',prior,'diff','--name-only',main,'HEAD','--','scripts','src','public','deploy'),'');
  const changes=git('diff','--name-only',gate.live,rev,'--','src','public','Dockerfile','package.json').split('\n');
  for(const name of changes)assert(/^(src\/family-web\/|src\/family-(site|link-stats)\.js$|public\/(privacy\.html|dashboard\.js|assets\/family-berry\/))/.test(name),'non-site change: '+name);
  const old=await import(pathToFileURL(join(prior,'scripts/deploy-family-landing.mjs')));
  before=old.presentation('live');
}
const {checksum,expectedSource}=website?await (await import('./site-bundle.mjs')).siteBundle(rev,archive):createBundle(rev,archive);
assert.equal(checksum,gate.archiveSHA256);
assert.equal(expectedSource,gate.sourceSHA256);
const beacon=Object.fromEntries(['trial','started','monitor','failed','complete','attention'].map(k=>[k,[randomBytes(24).toString('hex'),randomBytes(32).toString('hex')]]));
const common={date,revision:rev,beacon,previousMonitor:gate.monitorBefore,testAt:Date.parse(test.start)/1000,passed:n('pass')};
for(const [folder,kind] of [[primary,'release'],[watch,'watch']]){
  const fields={...common,kind,files:{}};
  if(kind==='release')Object.assign(fields,{base:main,live:gate.live,image:gate.image,testLive:gate.testLive,testImage:gate.testImage,receipt,checksum,expectedSource,report:test.report,checks:gate});
  const put=(name,data)=>{fs.writeFileSync(join(folder,name),data,{flag:'wx',mode:0o600});fields.files[name]=sha(data)};
  put('night.py',fs.readFileSync(join(tools,'night.py')));
  put('install.py',fs.readFileSync(join(tools,'install.py')));
  const committed=name=>execFileSync('git',['show',rev+':'+name],{maxBuffer:2**22});
  put('operator-route-monitor.mjs',committed('scripts/operator-route-monitor.mjs'));
  if(kind==='release'){
    for(const f of ['apply-test-release.sh','apply-release.sh','apply-max-release.sh','max-support-recipient.py',
      'verified-image.sh','release-source-hash.js'])put(f,committed('deploy/'+f));
    put('check-max-domain.mjs',committed('scripts/check-max-domain.mjs'));
    put('family-landing.py',committed('deploy/family-landing.py'));
    fields.landing=gate.landing;
    if(website){
      fields.scope='family-live';
      // Compare the installed export, including the archive's platform line endings.
      const sender=execFileSync('git',['archive','--format=tar.gz',rev,'deploy/metrika-starts']);
      const tar=process.platform==='win32'?join(process.env.SystemRoot,'System32','tar.exe'):'tar';
      fields.senderSHA256=sha(execFileSync(tar,['-xOzf','-','deploy/metrika-starts/starts.py'],{input:sender}));
      put('live-before.json',Buffer.from(JSON.stringify({mode:'live',apply:false,rollback:false,revision:main,...before})));
    }
    for(const mode of ['test','live']){
      assert.match(gate.landing[mode],/^[a-f0-9]{24}$/);
      put(mode+'.json',Buffer.from(JSON.stringify({mode,apply:false,rollback:false,revision:rev,...presentation(mode)})));
    }
  }
  fs.writeFileSync(join(folder,'plan.json'),JSON.stringify(fields)+'\n',{mode:0o600,flag:'wx'});
}
assertRevision(rev);
console.log(date,rev,n('pass'),'checks, artifact verified');
