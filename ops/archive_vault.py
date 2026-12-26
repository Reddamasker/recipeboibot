"""Encrypted workstation copies. All archive access is local to the Windows owner."""
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes

CHUNK = 1024 * 1024


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def dpapi_key(folder):
    script = """$ErrorActionPreference='Stop'
$p=Join-Path $env:RECIPE_VAULT 'key.dpapi'
$k=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($p),$null,'CurrentUser')
[Console]::OpenStandardOutput().Write($k,0,$k.Length)"""
    key = subprocess.check_output(['pwsh','-NoProfile','-NonInteractive','-Command',script],
                                  env={**os.environ,'RECIPE_VAULT':str(folder)})
    if len(key) != 32:
        raise ValueError('Windows key unavailable')
    return key


def remote(ssh, program, binary=False):
    code = base64.b64encode(program.encode()).decode()
    command = 'ionice -c3 nice -n 19 python3 -IB -c "import base64;exec(base64.b64decode(\'' + code + '\'))"'
    if binary:
        return subprocess.Popen(ssh+[command], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    result = subprocess.run(ssh+[command], capture_output=True)
    if result.returncode:
        import re
        line = re.findall(rb'File "<string>", line (\d+)',result.stderr)
        raise RuntimeError('Remote verification failed, status %s, step %s' %
                           (result.returncode, line[-1].decode() if line else 'connection'))
    return result.stdout


def seal(key, item, stream, target):
    nonce = os.urandom(12)
    writer = Cipher(algorithms.AES(key), modes.GCM(nonce)).encryptor()
    writer.authenticate_additional_data(json.dumps(item, sort_keys=True).encode())
    check = hashlib.sha256()
    remaining = item['size']
    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as out:
        tmp = Path(out.name)
        try:
            out.write(nonce)
            while remaining:
                block = stream.read(min(CHUNK,remaining))
                if not block:
                    raise IOError('short SSH transfer')
                remaining -= len(block)
                check.update(block)
                out.write(writer.update(block))
            out.write(writer.finalize())
            out.write(writer.tag)
            out.flush()
            os.fsync(out.fileno())
            if check.hexdigest() != item['sha256']:
                raise ValueError('source changed')
        except BaseException:
            out.close()
            tmp.unlink(missing_ok=True)
            raise
    if target.exists():
        tmp.unlink()
        raise FileExistsError('copy exists')
    tmp.rename(target)


def restore(key, item, sealed, target):
    if target.exists() or target.is_symlink():
        raise FileExistsError('restore requires a new file')
    # Never publish partial plaintext, even on authentication or I/O failure.
    with tempfile.TemporaryDirectory(dir=target.parent) as temp:
        candidate = Path(temp)/'verified'
        _decrypt(key, item, sealed, candidate)
        os.link(candidate, target)


def _decrypt(key, item, sealed, target):
    with sealed.open('rb') as inp:
        nonce = inp.read(12)
        inp.seek(-16,2)
        tag = inp.read(16)
        inp.seek(12)
        reader = Cipher(algorithms.AES(key), modes.GCM(nonce,tag)).decryptor()
        reader.authenticate_additional_data(json.dumps(item,sort_keys=True).encode())
        remaining = item['size']
        if not isinstance(remaining,int) or remaining < 0 or sealed.stat().st_size != remaining + 28:
            raise ValueError('invalid sealed length')
        with target.open('xb') as out:
            while remaining:
                chunk = inp.read(min(remaining, CHUNK))
                if not chunk:
                    raise IOError('short encrypted file')
                out.write(reader.update(chunk))
                remaining -= len(chunk)
            out.write(reader.finalize())
            if inp.read() != tag:
                raise ValueError('unexpected encrypted file length')
    if digest(target) != item['sha256']:
        raise ValueError('restored bytes differ')


def sealed_name(item):
    return hashlib.sha256(json.dumps(item,sort_keys=True).encode()).hexdigest()+'.gcm'


def transfer(folder, ssh, items, key):
    # A truncated file is never accepted. Retry only missing objects.
    missing = [i for i in items if not (folder/sealed_name(i)).exists()]
    if not missing:
        return
    paths = [(i['path'],i['size']) for i in missing]
    program = """import os,stat,sys,shutil
for path,size in %r:
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW),'rb') as f:
        st=os.fstat(f.fileno())
        assert stat.S_ISREG(st.st_mode) and st.st_size==size
        shutil.copyfileobj(f,sys.stdout.buffer,1024*1024)
""" % paths
    with remote(ssh,program,binary=True) as proc:
        try:
            for i in missing:
                seal(key,i,proc.stdout,folder/sealed_name(i))
                if i['size']>32*CHUNK:
                    print('Verified incoming object, MiB',round(i['size']/CHUNK),flush=True)
            if proc.stdout.read(1) or proc.wait()!=0:
                raise IOError('transfer failed')
        except BaseException:
            proc.kill()
            raise


def verify_all(folder, items, key):
    with tempfile.TemporaryDirectory(dir=folder) as temp:
        for i in items:
            target = Path(temp)/'restore'
            restore(key,i,folder/sealed_name(i),target)
            target.unlink()
