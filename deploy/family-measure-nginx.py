"""Allow only the static measurement frame on the www redirect host.
Run on the application origin via SSH. No visitor cookies or credentials go upstream.
"""
import os, shutil, sys, tempfile, time, subprocess, ssl, http.client, socket, hashlib, fcntl
from pathlib import Path
assert sys.argv[1:] in (['--check'],['--apply'])
lock=open('/tmp/dishfinder-family-measure.lock','a')
fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
config=Path('/etc/nginx/sites-enabled/dishfinder.ru').resolve(strict=True)
assert config.parent in [Path('/etc/nginx/sites-available'),Path('/etc/nginx/sites-enabled')]
orig=config.read_text()
needle='    server_name www.dishfinder.ru;'
assert orig.count(needle)==1
p=orig.index(needle)
end=orig.index('\n}',p)
old='    return 307 $dishfinder_https_origin$request_uri;'
route='''    # Public family measurement runs on its own origin. All other paths redirect.
    location = /family-menu/measure-v1 {
        if ($http_host != www.dishfinder.ru) { return 404; }
        if ($request_method !~ ^(GET|HEAD)$) { return 405; }
        if ($args != "") { return 404; }
        access_log off;
        proxy_pass_request_headers off;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Host www.dishfinder.ru;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
        proxy_pass http://127.0.0.1:3087/family-menu/measure-v1;
    }
    location / { return 307 $dishfinder_https_origin$request_uri; }'''
block=orig[p:end]
if route in block:
    changed=orig
else:
    assert block.count(old)==1 and 'location ' not in block
    changed=orig[:p]+block.replace(old,route)+orig[end:]
def test_nginx():
    subprocess.run(['nginx','-t','-q'],check=True)
def write(text):
    fd,tmp=tempfile.mkstemp(dir=config.parent.parent,prefix='df-host-')
    with os.fdopen(fd,'w') as f: f.write(text)
    shutil.copymode(config,tmp)
    os.replace(tmp,config)
def check():
    for path in ['/family-menu/measure-v1','/family-menu/measure-v1?return=private','/family-menu/','/']:
        c=http.client.HTTPSConnection('www.dishfinder.ru',443,timeout=5)
        c._create_connection=lambda *a,**kw:socket.create_connection(('127.0.0.1',443),5)
        c.request('GET',path)
        resp=c.getresponse()
        data=resp.read()
        if path.endswith('v1'):
            assert resp.status==200 and b'getClientID' in data
            assert 'frame-ancestors https://dishfinder.ru; sandbox allow-scripts allow-same-origin;' in resp.getheader('Content-Security-Policy','')
            assert not resp.getheader('Set-Cookie')
        elif '?' in path: assert resp.status==404
        else: assert resp.status==307 and resp.getheader('Location')=='https://dishfinder.ru'+path
        c.close()
test_nginx()
if sys.argv[1]=='--check':
    print('Host OK, change required:',changed!=orig)
    if changed==orig: check()
    sys.exit(0)
if changed!=orig:
    backup=Path('/root/df-family-measure-backups')
    backup.mkdir(mode=0o700,exist_ok=True)
    backup=backup/('www-'+time.strftime('%Y%m%dT%H%M%SZ', time.gmtime())+'.conf')
    assert not backup.exists()
    shutil.copy2(config,backup)
    assert backup.read_text()==orig and config.read_text()==orig
    print('Rollback config',backup)
    write(changed)
    try:
        test_nginx()
        subprocess.run(['nginx','-s','reload'],check=True)
        time.sleep(2)
        check()
    except Exception:
        write(orig)
        test_nginx()
        subprocess.run(['nginx','-s','reload'],check=True)
        raise
else:
    check()
print('www frame, query denial, and redirects OK',hashlib.sha256(changed.encode()).hexdigest()[:16])
