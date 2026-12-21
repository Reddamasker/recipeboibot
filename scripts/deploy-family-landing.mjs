// Publish the family page only. The checkout/quiz script comes from the target app.
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, realpathSync} from 'node:fs';
import {resolve, sep} from 'node:path';
import {gzipSync} from 'node:zlib';
import {build} from '../src/family-web/build.mjs';

const root = resolve(import.meta.dirname, '..');
const origins = {test:'https://recipeboibot-test.89-223-123-75.sslip.io',live:'https://dishfinder.ru'};
const hash = data => createHash('sha256').update(data).digest('hex');
const zip = data => gzipSync(data).toString('base64');

export function presentation(mode) {
  if (!Object.hasOwn(origins, mode)) throw Error('Invalid target');
  const html = build({online:true,mode,ads:mode==='live'}).replaceAll('\r\n','\n');
  if (html.match(/<script\b/gi)?.length !== 1 || !html.includes('<script>')) throw Error('Expected one inline script');
  const shell = html.replace(/<script>[\s\S]+?<\/script>/,'<script>{{runtime}}</script>');
  const assets = {};
  const dir = realpathSync(resolve(root,'public/assets'));
  const template = shell.replace(/(<img\b[^>]*?\bsrc=")\/assets\/([^"]+)"/g, (_, tag, name) => {
    if (!/^[\w./-]+\.(jpg|webp|png)$/.test(name)) throw Error('Unsupported picture');
    const file = realpathSync(resolve(dir,name));
    if (!file.startsWith(dir+sep)) throw Error('Picture outside public/assets');
    const bytes = readFileSync(file);
    if (!bytes.length || bytes.length > 3000000) throw Error('Invalid image size');
    const key = hash(bytes)+'.'+name.split('.').at(-1);
    assets[key] = bytes.toString('base64');
    return tag+'/family-menu/media/'+key+'"';
  });
  if (!Object.keys(assets).length || !template.includes('<script>{{runtime}}</script>')) throw Error('Incomplete page');
  return {template,assets};
}

export function options(args) {
  const valid = ['--check','--apply','--rollback','--test','--live'];
  if (args.some(arg=>!valid.includes(arg)) || new Set(args).size !== args.length ||
      args.includes('--check')===args.includes('--apply') || (args.includes('--test')&&args.includes('--live')) ||
      (args.includes('--rollback')&&!args.includes('--live')&&!args.includes('--test'))) {
    throw Error('Usage: node scripts/deploy-family-landing.mjs --check|--apply [--test|--live] [--rollback]');
  }
  return {apply:args.includes('--apply'),rollback:args.includes('--rollback'),
    modes:Object.keys(origins).filter(mode=>!args.includes(mode==='test'?'--live':'--test'))};
}

function run(cmd,args,input) {
  const r = spawnSync(cmd,args,{cwd:root,input,encoding:'utf8',timeout:90000,maxBuffer:12*1024*1024});
  if (r.error || r.status !== 0) throw r.error || Error(r.stderr || cmd+' failed');
  return r.stdout.trim();
}

async function verify(mode, expected) {
  for (const [path,digest] of Object.entries(expected)) {
    const res = await fetch(origins[mode]+path,{redirect:'error',signal:AbortSignal.timeout(15000)});
    if (res.status!==200 || hash(Buffer.from(await res.arrayBuffer()))!==digest)
      throw Error('Unexpected public response: '+mode+' '+path);
  }
}

async function publish() {
  const {modes, apply, rollback} = options(process.argv.slice(2));
  if (apply && run('git',['status','--porcelain','--untracked-files=normal'])) throw Error('Commit the reviewed files in a clean worktree before publication.');
  const revision = run('git',['rev-parse','HEAD']);
  const source = readFileSync(resolve(root,'deploy/family-landing.py'),'utf8').replaceAll('\r\n','\n');
  for (const mode of modes) {
    const start = Date.now();
    const data = {mode,apply,rollback,revision,...(rollback?{}:presentation(mode))};
    const input = [
      'import base64,gzip,json',
      'SOURCE=gzip.decompress(base64.b64decode("'+zip(source)+'"))',
      'exec(compile(SOURCE, "family-landing.py", "exec"), globals())',
      'publish(json.loads(gzip.decompress(base64.b64decode("'+zip(JSON.stringify(data))+'"))))',''
    ].join('\n');
    const output = run('ssh',['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=10',
      'root@89.223.123.75','python3','-'],input);
    const {release,action,expected} = JSON.parse(output);
    if (apply) await verify(mode,expected);
    console.log(mode,action,release,apply?'public verified':'preflight OK',((Date.now()-start)/1000).toFixed(1)+'s');
  }
}
if (import.meta.main) await publish();
