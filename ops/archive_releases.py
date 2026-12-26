"""Copy release files over the existing workstation SSH connection.

Only a verified local copy can earn a receipt. The host still owns all cleanup
decisions under its deploy lock, even if staging fails or the PC goes offline.
"""
import json
import os
from pathlib import Path
import re
import sys
from archive_vault import dpapi_key, remote, transfer, verify_all, sealed_name, restore

INVENTORY = r"""
from pathlib import Path
import hashlib,json,os,re,stat
files=[]
for app,kind in [('recipeboibot','git'),('recipeboibot-test','parity'),('recipeboibot-max','max')]:
    folder=Path('/opt')/app/'backups'
    if folder.resolve()!=folder or not folder.is_dir():raise ValueError('bad root')
    for p in sorted(folder.glob('source-before-'+kind+'-*.tgz')):
        if re.fullmatch('source-before-'+kind+r'-\d{8}T\d{6}Z\.tgz',p.name):files.append(p)
night=Path('/var/lib/recipeboibot-night')
for p in sorted(night.glob('20??-??-??/release/release.tgz')):
    result=p.with_name('result')
    if not re.fullmatch(r'20\d\d-\d\d-\d\d',p.parent.parent.name):continue
    if result.is_file() and result.resolve()==result and result.read_bytes().strip()==b'complete':
        files.append(p)
def identify(p):
    st=p.lstat()
    if p.resolve()!=p or not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or not st.st_size:
        raise ValueError('unsafe payload')
    with p.open('rb') as src:sha=hashlib.file_digest(src,'sha256').hexdigest()
    return dict(path=str(p),size=st.st_size,sha256=sha,mode=stat.S_IMODE(st.st_mode),
                uid=st.st_uid,gid=st.st_gid,mtime=st.st_mtime_ns)
"""

ACK = r"""
import fcntl,tempfile
lock=open('/tmp/recipeboibot-docker-deploy.lock','a')
fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
allow=set(files)
for item in confirmed:
    p=Path(item['path'])
    if p not in allow or identify(p)!=item:raise ValueError('changed release')
    marker=Path(str(p)+'.vault-sha256')
    if marker.is_symlink():raise ValueError('invalid receipt')
    if marker.exists():
        if marker.read_text().strip()!=item['sha256']:raise ValueError('receipt mismatch')
        continue
    with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as out:
        out.write((item['sha256']+'\n').encode());out.flush();os.fsync(out.fileno())
    os.replace(out.name,marker)
print(len(confirmed))
"""


def archive(ssh, folder=None):
    if folder is None:
        folder=Path(os.environ['LOCALAPPDATA'])/'RecipeBot/release-archives/verified-releases'
    if not folder.is_dir() or folder.is_symlink() or not (folder/'key.dpapi').is_file():
        raise ValueError('private Windows recovery folder unavailable')
    key=dpapi_key(folder)
    items=json.loads(remote(ssh,INVENTORY+'\nprint(json.dumps([identify(p) for p in files]))'))
    # Split into small batches so the Windows command line stays bounded.
    for offset in range(0,len(items),12):
        batch=items[offset:offset+12]
        transfer(folder,ssh,batch,key)
        for item in batch:
            sidecar=folder/(sealed_name(item)+'.json')
            if not sidecar.exists():
                with sidecar.open('x') as out:
                    json.dump(item,out);out.flush();os.fsync(out.fileno())
            if json.loads(sidecar.read_bytes())!=item:
                raise ValueError('archive metadata mismatch')
        verify_all(folder,batch,dpapi_key(folder))
        if int(remote(ssh,INVENTORY+'\nconfirmed='+repr(batch)+'\n'+ACK))!=len(batch):
            raise ValueError('receipt not confirmed')
    print('Restored and verified release payloads:',len(items))


def recover(folder, dest, key):
    dest=dest.resolve()
    dest.mkdir(exist_ok=False)
    for meta in sorted(folder.glob('*.gcm.json')):
        item=json.loads(meta.read_bytes())
        out=(dest/item['path'].lstrip('/')).resolve()
        if not out.is_relative_to(dest) or not re.fullmatch(r'[a-zA-Z0-9/._-]+',item['path']):
            raise ValueError('invalid destination')
        out.parent.mkdir(parents=True,exist_ok=True)
        restore(key,item,folder/sealed_name(item),out)
        os.utime(out,ns=(item['mtime'],item['mtime']))
        if os.name=='posix':
            os.chmod(out,item['mode'])
            if os.getuid()==0:os.chown(out,item['uid'],item['gid'])


if __name__=='__main__':
    if len(sys.argv) not in (4,5) or sys.argv[1]!='restore':
        raise SystemExit('restore PRIVATE_VAULT NEW_FOLDER [EMERGENCY_KEY_FILE]')
    directory=Path(sys.argv[2])
    recover(directory,Path(sys.argv[3]),Path(sys.argv[4]).read_bytes() if len(sys.argv)==5 else dpapi_key(directory))
