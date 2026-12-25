// Upgrade the two standalone monitors and Windows task without restarting an
// application. Refuse drift from the versions checked for this release.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, renameSync, writeFileSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requireReleaseWindow } from './release-window.js';
const action=process.argv[2];
if(!['--check','--apply'].includes(action)||process.argv.length!==3||!process.env.LOCALAPPDATA)throw Error('Use --check or --apply on the release computer');
requireReleaseWindow(action);
const digest=data=>createHash('sha256').update(data).digest('hex');
const root=fileURLToPath(new URL('../',import.meta.url));
const folder=join(process.env.LOCALAPPDATA,'RecipeBot','monitor');
const operator='operator-route-monitor.mjs';
const local='monitor-public-route.mjs';
const current={
  [operator]:'4c0b347bc865e083dbdc920aee3448f4b066836161551778aafb0b385779e403',
  [local]:'0c2cf54d2d893b257ada4849b0a6324947bd3febd66612d3557ffa96175f4f93',
};
const serverVersion='3a229b959bdace2a8458998a1dbfa31010424bef067d84d50a15c40caa4aa554';
const file='/usr/local/lib/recipeboibot-monitor/'+operator;
const invoke=(bin,args,input)=>{
  const result=spawnSync(bin,args,{cwd:root,input,windowsHide:true,timeout:30000,encoding:'utf8'});
  if(result.status!==0) throw Error(bin+' failed: '+(result.stderr||result.error||'no response').toString().slice(-300));
  return result.stdout.trim();
};
const hosts=[['-i',join(homedir(),'.ssh','recipeboibot_ed25519'),'root@89.223.123.75'],['72.56.97.79']];
const remote=(host,script,input)=>invoke('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=6',...host,script],input);
const inputs=Object.keys(current).map(name=>{
  const source=join(root,'scripts',name), dest=join(folder,name);
  invoke(process.execPath,['--check',source]);
  const body=readFileSync(source), hash=digest(body), before=digest(readFileSync(dest));
  if(before!==current[name]&&before!==hash)throw Error('Unexpected workstation version '+name);
  return {name,dest,body,hash,before};
});
const source=inputs[0];
for(const host of hosts){
  const before=remote(host,'systemctl is-active --quiet recipeboibot-public-routes.timer && sudo -n sha256sum '+file).split(/\s+/)[0];
  if(![serverVersion,source.hash].includes(before))throw Error('Unexpected monitor version on '+host.at(-1));
  console.log(host.at(-1),before===source.hash?'installed':'ready');
}
if(action==='--apply'){
  if(invoke('git',['status','--porcelain','--','scripts']))throw Error('Monitor sources are not committed');
  for(const host of hosts){
    requireReleaseWindow(action);
    // Both names are fixed and root-owned. The candidate is verified before
    // the same-filesystem rename. A retry preserves the original backup.
    const script=`set -eu
case "$(TZ=Europe/Moscow date +%H)" in 03|04) ;; *) exit 2 ;; esac
file=${file}
before=$(sha256sum "$file" | cut -d" " -f1)
if [ "$before" = "${source.hash}" ]; then cat >/dev/null; exit 0; fi
test "$before" = "${serverVersion}"
stage=$(mktemp "$file.new.XXXXXXXX")
trap 'rm -f -- "$stage"' EXIT
cat > "$stage"
test "$(sha256sum "$stage" | cut -d" " -f1)" = "${source.hash}"
chmod 644 "$stage"
cp -p -n "$file" "$file.before-20261224"
test "$(sha256sum "$file.before-20261224" | cut -d" " -f1)" = "$before"
mv -f "$stage" "$file"
test "$(sha256sum "$file" | cut -d" " -f1)" = "${source.hash}"`;
    remote(host,'sudo -n sh -c '+ "'"+script.replaceAll("'","'\\''")+"'",source.body);
  }
  for(const {dest,body,hash,before} of inputs){
    if(hash===before)continue;
    requireReleaseWindow(action);
    if(digest(readFileSync(dest))!==before)throw Error('Workstation monitor changed');
    const backup=dest+'.before-20261224';
    try {copyFileSync(dest,backup,constants.COPYFILE_EXCL);}catch(e){if(e.code!=='EEXIST')throw e;}
    if(digest(readFileSync(backup))!==before)throw Error('Backup does not match');
    const stage=dest+'.new.'+process.pid;
    writeFileSync(stage,body,{flag:'wx'});
    if(digest(readFileSync(stage))!==hash)throw Error('Staging mismatch');
    renameSync(stage,dest);
    if(digest(readFileSync(dest))!==hash)throw Error('Installed monitor differs from source');
  }
}
console.log('Route monitors',action,'OK',source.hash);
