// Optional workstation probe. Executed only after both servers report complete.
// No service control, no container changes, no credentials or user messages.
import { readFileSync, writeFileSync, renameSync, copyFileSync, existsSync, constants } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const [action,date]=process.argv.slice(2);
assert(['--check','--sync'].includes(action) && process.argv.length===4 && process.env.LOCALAPPDATA);
assert.match(date,/^20\d\d-\d\d-\d\d$/);
const cwd=resolve(import.meta.dirname,'../..');
const base=join(process.env.LOCALAPPDATA,'RecipeBot','monitor');
const dir=join(base,'prep-'+date.replaceAll('-',''));
const load=role=>JSON.parse(readFileSync(join(dir,role,'plan.json'),'utf8'));
const plan=load('release');
const sha=b=>createHash('sha256').update(b).digest('hex');
assert.equal(date,plan.date);
assert.equal(plan.revision,load('watch').revision);
assert.match(plan.revision,/^[a-f0-9]{40}$/);
const files=['operator-route-monitor.mjs','monitor-public-route.mjs'];
const previous=['4c0b347bc865e083dbdc920aee3448f4b066836161551778aafb0b385779e403',
                '0c2cf54d2d893b257ada4849b0a6324947bd3febd66612d3557ffa96175f4f93'];
const prepared=files.map((file,i)=>{
  const body=execFileSync('git',['show',plan.revision+':scripts/'+file],{cwd});
  execFileSync(process.execPath,['--input-type=module','--check'],{input:body,cwd});
  const dest=join(base,file), current=sha(readFileSync(dest));
  assert([previous[i],sha(body)].includes(current),'probe changed; reconcile first');
  if(i===0)assert.equal(sha(body),plan.files[file]);
  return {dest,body,current};
});
if(action==='--sync'){
  const source=readFileSync(join(cwd,'scripts','update-route-monitors.mjs'),'utf8');
  const first=source.match(/'root@([\d.]+)'/)[1],second=source.match(/\],\['([\d.]+)'\]\];/)[1];
  for(const [role,args] of [['release',['-i',join(homedir(),'.ssh','recipeboibot_ed25519'),'root@'+first]],['watch',[second]]]){
    const path='/var/lib/recipeboibot-night/'+date+'/'+role;
    const hash=sha(readFileSync(join(dir,role,'plan.json')));
    const result=execFileSync('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8',...args,
      'sudo -n sha256sum '+path+'/plan.json && sudo -n cat '+path+'/result'],{encoding:'utf8',timeout:20000}).trim();
    assert.equal(result,hash+'  '+path+'/plan.json\ncomplete','server has not confirmed completion');
  }
  for(const {dest,body,current} of prepared){
    if(sha(body)===current)continue;
    const backup=dest+'.before-'+date;
    if(!existsSync(backup))copyFileSync(dest,backup,constants.COPYFILE_EXCL);
    assert.equal(sha(readFileSync(backup)),current);
    const tmp=dest+'.new.'+process.pid;
    writeFileSync(tmp,body,{flag:'wx'});
    assert.equal(sha(readFileSync(tmp)),sha(body));
    assert.equal(sha(readFileSync(dest)),current);
    renameSync(tmp,dest);
    assert.equal(sha(readFileSync(dest)),sha(body));
  }
}
console.log('Desktop check',action,'OK',date);
