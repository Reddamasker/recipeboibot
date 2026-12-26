"""One static page on the Moscow proxy, independent of the application servers."""
from pathlib import Path
import fcntl, hashlib, os, shutil, socket, subprocess, sys, tempfile, time

site = Path('/etc/nginx/sites-available/dishfinder.ru')
original = '79500faf4ae19bcf56593871a418e2d67d0ed4d812c911e0403d7544b458c264'
root = Path('/var/www/dishfinder-help')
bundle = Path(__file__).resolve().parent
backup = bundle / 'site.before'
snapshot = bundle / 'site.after'
def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)
def command(*args):
    return subprocess.check_output(args, timeout=15, stderr=subprocess.PIPE)
def replace(source):
    tmp = site.with_name('dishfinder.ru.help-next')
    with tmp.open('xb') as f:
        f.write(source)
        os.fchmod(f.fileno(), 0o644)
    os.replace(tmp, site)
    command('nginx', '-t')
    command('systemctl', 'reload', 'nginx')
def fetch(url, *args):
    return command('curl', '-fsS', '--max-time', '8', '--noproxy', '*', *args, url)
def live(port,path):
    return fetch('https://dishfinder.ru:'+str(port)+path, '--resolve', 'dishfinder.ru:'+str(port)+':127.0.0.1')
def check():
    command('nginx', '-t')
    require(not root.exists() and not root.is_symlink(), 'existing static help')
    require(hashlib.sha256(site.read_bytes()).hexdigest()==original, 'unexpected proxy version')
    require(site==Path('/etc/nginx/sites-enabled/dishfinder.ru').resolve(), 'unexpected proxy file')
    require('Написать в поддержку'.encode() in page and b'mailto:support@dishfinder.ru' in page, 'contact missing')
    require(all(tag not in page.lower() for tag in [b'<script',b'<iframe',b'<form',b'<img',b'url(']), 'not standalone')
    require('proxy_pass' not in location and location.count('location = /help')==2,'unsafe location')
    # Staging: the proxy has no route to a backing service. Only a local
    # loopback listener in this process is used, never a second bot.
    with tempfile.TemporaryDirectory(prefix='help-check-') as name:
        d=Path(name)
        d.chmod(0o755)
        (d/'index.html').write_bytes(page)
        (d/'index.html').chmod(0o644)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        cfg='daemon off; master_process off; pid '+name+'/nginx.pid; error_log stderr; events {} http { access_log off; server { listen 127.0.0.1:'+str(port)+'; location / { return 503; } '+location.replace(str(root),name)+' } }'
        (d/'check.conf').write_text(cfg)
        proc=subprocess.Popen(['nginx','-p',name,'-c',str(d/'check.conf')],stderr=subprocess.DEVNULL)
        try:
            url='http://127.0.0.1:'+str(port)
            for _ in range(35):
                time.sleep(.05)
                require(proc.poll() is None,'sandbox failed')
                try:
                    if fetch(url+'/help')==page: break
                except subprocess.CalledProcessError:
                    pass
            else:
                raise RuntimeError('sandbox page not reachable')
            require(command('curl','-s','--noproxy','*','--max-time','3','-o','/dev/null','-w','%{http_code}',url+'/')==b'503','no simulated outage')
            require(fetch(url+'/help?probe=1')==page,'server dependency')
        finally:
            proc.terminate()
            proc.wait(timeout=5)
    print('Isolated proxy: home 503, help 200, local file verified')
def apply():
    before=site.read_bytes()
    marker=b'    location / {\n'
    index=before.rfind(marker)
    require(hashlib.sha256(before).hexdigest()==original and index>before.find(b'listen 443 ssl;')>0
        and b'proxy_pass https://89.223.123.75:$server_port;' in before[index:],'changed routing')
    after=before[:index]+b'    include /var/www/dishfinder-help/location.conf;\n'+before[index:]
    require(not backup.exists() and not snapshot.exists(),'already started')
    baseline={p:hashlib.sha256(live(p,'/')).digest() for p in (443,8443)}
    backup.write_bytes(before)
    snapshot.write_bytes(after)
    root.mkdir()
    root.chmod(0o755)
    for filename in ['index.html','location.conf']:
        shutil.copyfile(bundle/filename,root/filename)
        (root/filename).chmod(0o644)
    require(site.read_bytes()==before,'concurrent change')
    try:
        replace(after)
        for _ in range(12):
            time.sleep(.3)
            if live(443,'/help')==page: break
        for port,digest in baseline.items():
            require(live(port,'/help')==page,'wrong help page')
            require(hashlib.sha256(live(port,'/')).digest()==digest,'home changed')
        print('Help verified on both HTTPS ports; homepage unchanged')
    except BaseException:
        if site.read_bytes()==after: replace(before)
        raise
require(os.geteuid()==0 and '195.58.34.184' in command('hostname','-I').decode().split(),'wrong host')
require(sys.argv[1:] in [['--check'],['--apply'],['--rollback']],'use --check, --apply or --rollback')
page=(bundle/'index.html').read_bytes()
location=(bundle/'location.conf').read_text()
with open('/run/lock/dishfinder-static-help.lock','a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX|fcntl.LOCK_NB)
    if sys.argv[1]=='--rollback':
        require(site.read_bytes()==snapshot.read_bytes() and hashlib.sha256(backup.read_bytes()).hexdigest()==original,'backup mismatch')
        replace(backup.read_bytes())
    else:
        check()
        if sys.argv[1]=='--apply': apply()
