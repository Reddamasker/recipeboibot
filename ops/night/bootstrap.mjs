// One-time trusted installation over the two existing administrative SSH connections.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {homedir} from 'node:os';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';
const cwd=resolve(import.meta.dirname,'../..');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const options=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',
               '-o','ServerAliveInterval=20','-o','ServerAliveCountMax=5'];
const targets={
  release:['-i',join(homedir(),'.ssh','recipeboibot_ed25519'),'root@89.223.123.75'],
  watch:['72.56.97.79']
};
function call(cmd,args,input,label,timeout=60000) {
  const result=spawnSync(cmd,args,{cwd,input,timeout,maxBuffer:4*1024*1024,windowsHide:true});
  if(result.status!==0) throw Error(label+' failed. Diagnostics withheld. Check the private service log.');
  return result.stdout;
}
const git=(...args)=>call('git',args,null,'git '+args[0]);
const ssh=(role,command,data,label,timeout)=>call('ssh',[...options,...targets[role],command],data,role+' '+label,timeout).toString().trim();
const root=(role,body,label,timeout)=>ssh(role,'sudo -n /bin/sh -eu',body,label,timeout);
const show=(text,expected)=>{assert.equal(text,expected);console.log(expected)};
const files=['night.py','automatic.py','install.py','approval.py','recovery.py','build.mjs',
             'verify.Dockerfile','provision.sh','test_night.py','test_automatic.py'];
const protect=['Dockerfile','.dockerignore','.gitattributes','package.json','compose.yaml','deploy','scripts'];
function transfer(role,peer) {
  const names=files.filter(name=>role==='release'||!['build.mjs','verify.Dockerfile'].includes(name));
  const archive=git('archive','--format=tar','HEAD:ops/night',...names);
  const pin=sha(git('ls-tree','-r','-z','HEAD','--',...protect));
  const command="sudo -n sh -eu -c 'umask 077; d=$(mktemp -d /var/lib/recipeboibot-night/.setup.XXXXXXXX); "+
    'cd "$d"; cat > packet.tar; echo "'+sha(archive)+'  packet.tar" | sha256sum --status -c -; '+
    'tar -xf packet.tar; unlink packet.tar; printf "%s\\n" '+pin+' > inputs.sha256; '+
    'printf "%s\\n" '+peer+' > peer.b64; sh provision.sh '+role+"'";
  return ssh(role,command,archive,'provision',1200000);
}
function key(text) {
  assert.match(text,/^ssh-ed25519 [a-zA-Z0-9+/]{64,100}={0,2}$/);
  return Buffer.from(text).toString('base64');
}
function main() {
  const action=process.argv[2];
  assert.ok(['--check','--install'].includes(action)&&process.argv.length===3);
  let failed=false;
  for (const role of ['release','watch']) {
    try {
      show(root(role,'test "$(id -u)" = 0\n'+
        'test -d /var/lib/recipeboibot-night\ntest -f /usr/local/lib/recipeboibot-monitor/operator-route-monitor.mjs\n'+
        'systemctl is-active --quiet recipeboibot-public-routes.timer\n'+
        'python3 -I -B -c "import hashlib,zoneinfo; assert hasattr(hashlib,\'file_digest\'); zoneinfo.ZoneInfo(\'Europe/Moscow\')"\n'+
        (role==='release'?'command -v docker git ssh tar >/dev/null\ndocker info >/dev/null 2>&1\n'+
        'test -d /var/www/recipeboibot-night\ntest -f /opt/recipeboibot/.env.local\n'+
        'test "$(df -B1 --output=avail /var/lib | tail -1)" -ge 10737418240\n':
        'command -v node visudo useradd >/dev/null\ntest -f /etc/recipeboibot-public-routes/notify.env\n')+
        'echo '+role+'-admin-ok\n','check'),role+'-admin-ok');
    } catch { failed=true;console.error(role+' administrative SSH or preflight unavailable'); }
  }
  if(failed) throw Error('Preflight incomplete. Neither server modified.');
  if(action==='--check') return;
  assert.equal(git('status','--porcelain').length,0,'use a clean committed checkout');
  const host=key(root('watch',"cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub\n",'host pin'));
  const client=key(transfer('release',host));
  show(transfer('watch',client),'observer-installed');
  // A failed rehearsal must leave the polling timer disabled.
  show(root('release','systemctl start recipeboibot-auto-control8.service\n'+
    'test "$(systemctl show -p Result --value recipeboibot-auto-control8.service)" = success\n'+
    'date +%s > /var/lib/recipeboibot-night/automatic/enabled-at\n'+
    'systemctl enable --now recipeboibot-auto-prepare.timer 2>/dev/null\n'+
    'systemctl is-enabled --quiet recipeboibot-auto-prepare.timer\n'+
    'systemctl is-active --quiet recipeboibot-auto-prepare.timer\n'+
    'echo control8-verified-polling-enabled\n','control8',6500000),'control8-verified-polling-enabled');
  const evidence=root('release','journalctl -u recipeboibot-auto-control8.service -n 40 --no-pager -o cat\n','evidence');
  for(const line of evidence.split('\n')) if(/^\d{4}-\d\d-\d\dT\S+ (?:tests \d+\/\d+, archive [a-f0-9]{64}, src\/public [a-f0-9]{64}|control #8 verified, no release scheduled, six running images unchanged|observer confirmed trial|rehearsed recipeboibot-night-[a-z0-9.-]+ [a-f0-9]{12})$/.test(line)) console.log(line);
}
try {main()} catch (error) {
  console.error(error.name==='AssertionError'?'Unexpected installation evidence. Stopped.':error.message);
  process.exitCode=1;
}
