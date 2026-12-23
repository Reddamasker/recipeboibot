"""Install only the isolated MAX DNS entry. Run as root on the chosen host."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

NAME = 'max.dishfinder.ru'
ROOT = Path('/etc/nginx')
AVAILABLE = ROOT / 'sites-available' / NAME
ENABLED = ROOT / 'sites-enabled' / NAME
SOURCES = Path(__file__).resolve().parent


def nginx_check(config):
    result = subprocess.run(['nginx', '-t', '-c', str(config)], capture_output=True, text=True)
    if result.returncode or 'conflicting server name' in result.stderr:
        raise RuntimeError(result.stderr)


def snapshot():
    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in (ROOT / 'sites-enabled').iterdir() if p.is_file()}


def install(data):
    with tempfile.NamedTemporaryFile(dir=AVAILABLE.parent, delete=False) as out:
        out.write(data)
        os.fchmod(out.fileno(), 0o644)
    os.replace(out.name, AVAILABLE)
    if not ENABLED.is_symlink():
        ENABLED.symlink_to(AVAILABLE)


def site_configs(edge):
    moscow = (SOURCES / 'max-domain-moscow.conf').read_bytes()
    initial, marker, tls = moscow.partition(b'# TLS\n')
    if not marker or not tls:
        raise RuntimeError('Missing TLS configuration')
    origin = (SOURCES / 'max-domain-spb.conf').read_bytes()
    proof = (SOURCES / 'max-domain-challenge.conf').read_bytes()
    if proof.count(b'PEER_ADDRESS') != 1:
        raise RuntimeError('Unexpected HTTP-01 template')
    proof = proof.replace(b'PEER_ADDRESS', b'89.223.123.75' if edge else b'195.58.34.184')
    return {
        'http': (initial, None),
        'https': (moscow, initial),
        'origin': (origin, None),
        'moscow-pair': (proof + marker + tls, moscow),
        'spb-proof': (proof + origin, origin),
        'spb-pair': (proof + (SOURCES / 'max-domain-direct.conf').read_bytes(), proof + origin),
    }


def publish(phase, apply):
    edge = phase in ('http', 'https', 'moscow-pair')
    address = '195.58.34.184' if edge else '89.223.123.75'
    local = json.loads(subprocess.check_output(['ip', '-j', '-4', 'addr', 'show']))
    if not any(a.get('local') == address for i in local for a in i['addr_info']):
        raise RuntimeError('Unexpected host')
    if not edge and 'set_real_ip_from 195.58.34.184;' not in (
            ROOT / 'conf.d/dishfinder-migration-client.conf').read_text():
        raise RuntimeError('Missing Moscow proxy trust')
    data, expected = site_configs(edge)[phase]
    if AVAILABLE.is_symlink() or (ENABLED.is_symlink() and ENABLED.resolve() != AVAILABLE):
        raise RuntimeError('Unexpected symlink')
    if ENABLED.exists() != AVAILABLE.exists() or (ENABLED.exists() and not ENABLED.is_symlink()):
        raise RuntimeError('Unexpected site state')
    nginx_check(ROOT / 'nginx.conf')
    before = snapshot()
    previous = AVAILABLE.read_bytes() if AVAILABLE.exists() else None
    if previous == data:
        print(phase, 'already installed')
        return
    if previous != expected:
        raise RuntimeError('Unexpected previous config. Inspect before replacing.')
    # Test the entire real configuration with only this virtual host substituted.
    include = 'include /etc/nginx/sites-enabled/*;'
    master = (ROOT / 'nginx.conf').read_text()
    if master.count(include) != 1:
        raise RuntimeError('Unexpected site include')
    lines = [f'include {ROOT}/sites-enabled/{n};' for n in sorted(before) if n != NAME]
    with tempfile.NamedTemporaryFile(dir=ROOT, mode='w') as staged:
        staged.write(master.replace(include, '\n'.join(lines + [data.decode()])))
        staged.flush()
        nginx_check(staged.name)
    print(phase, 'checked', hashlib.sha256(data).hexdigest())
    if not apply:
        return
    if before != snapshot():
        raise RuntimeError('Concurrent nginx configuration change')
    backup = Path('/root') / f'max-domain-{phase}-{time.time_ns()}'
    backup.mkdir(mode=0o700)
    (backup / 'sites.json').write_text(json.dumps(before, sort_keys=True))
    if previous is not None:
        (backup / 'previous.conf').write_bytes(previous)
    (backup / 'installed.conf').write_bytes(data)
    print('backup', backup, flush=True)
    try:
        install(data)
        nginx_check(ROOT / 'nginx.conf')
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        subprocess.run(['systemctl', 'is-active', '--quiet', 'nginx'], check=True)
        if snapshot() != {**before, NAME: hashlib.sha256(data).hexdigest()}:
            raise RuntimeError('Site hash mismatch')
    except Exception:
        if previous is None:
            ENABLED.unlink(missing_ok=True)
            AVAILABLE.unlink(missing_ok=True)
        else:
            install(previous)
        nginx_check(ROOT / 'nginx.conf')
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        raise
    print(phase, 'installed')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['http', 'origin', 'https', 'spb-proof', 'moscow-pair', 'spb-pair'])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with open('/run/lock/max-dishfinder-domain.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        publish(args.phase, args.apply)
