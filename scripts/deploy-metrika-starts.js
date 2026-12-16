// Infrastructure-only release. The protected credential never passes through the checkout.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
function run(program,args,input){
  const r=spawnSync(program,args,{cwd:root,input,maxBuffer:8*1024*1024});
  if (r.stderr?.length) process.stderr.write(r.stderr);
  if(r.error || r.status!==0) {
    if(program==='ssh' && r.stdout?.length) process.stderr.write(r.stdout);
    throw r.error || Error(program+' failed with status '+r.status);
  }
  return r.stdout;
}

export function deployMetrika(mode) {
  if (!['--check','--apply'].includes(mode) || process.argv.length!==4) throw Error('Expected --check or --apply --metrika-starts-only');
  if (run('git',['status','--porcelain']).length) throw Error('Commit the release tree before deploying');
  const revision=run('git',['rev-parse','HEAD']).toString().trim();
  if(!/^[a-f0-9]{40}$/.test(revision))throw Error('Invalid revision');
  const archive=run('git',['archive','--format=tar.gz',revision,'deploy/metrika-starts']);
  const digest=createHash('sha256').update(archive).digest('hex');
  const install=run('git',['show',revision+':deploy/metrika-starts/install.sh']).toString('base64');
  const ssh=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ServerAliveInterval=15','-o','ServerAliveCountMax=4','-i',path.join(os.homedir(),'.ssh','recipeboibot_ed25519'),'root@45.130.43.174'];
  const invoke=flag=>process.stdout.write(run('ssh',[...ssh,`bash -c "$(printf '%s' '${install}' | base64 -d)" -- ${flag} ${revision} ${digest}`],archive));
  invoke('--check');
  if(mode==='--apply')invoke('--apply');
}
