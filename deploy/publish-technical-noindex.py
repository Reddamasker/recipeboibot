"""Add noindex to the four origin vhosts behind the seven technical hostnames."""
import argparse
import fcntl
from importlib import import_module
from pathlib import Path
import tempfile
import time

web = import_module('publish-primary-port')
SITES = {
    'dishfinder-test': ('test.dishfinder.ru', 'dishfinder-test.conf'),
    'recipeboibot-test': ('recipeboibot-test.89-223-123-75.sslip.io', 'recipeboibot-test-timeweb-https.conf'),
    'recipeboibot-stage': ('recipeboibot.89-223-123-75.sslip.io', 'timeweb-stage-local.conf'),
    'recipeboibot-max': ('recipeboibot-max.89-223-123-75.sslip.io', 'nginx-max.conf'),
}
HEADER = '    add_header X-Robots-Tag noindex always;\n'


def candidate(host, source, current):
    # Refuse unrelated changes, including a different upstream or TLS listener.
    name = f'    server_name {host};\n'
    if source.count(name + HEADER) != 2 or source.count('add_header ') != 2:
        raise ValueError(f'Unexpected header policy for {host}')
    if current not in (source.encode(), source.replace(HEADER, '').encode()):
        raise ValueError(f'Live site differs from the template for {host}')
    return source.encode()


def verify(ports):
    for host, _ in SITES.values():
        listeners = (443, 8443) if host.startswith(('test.', 'recipeboibot.')) else (443,)
        for port in listeners:
            for path in ('/', '/app', '/recipes', '/robots.txt'):
                status, headers, body = web.exchange(ports, port, path, host=host)
                expected = 404 if path == '/robots.txt' else 200
                if status != expected or not body or 'noindex' not in headers.get('X-Robots-Tag', '').lower():
                    raise RuntimeError(f'{host}:{port}{path} failed, HTTP {status}')
        status, headers, _ = web.exchange(ports, 80, '/recipes?check=1', host=host)
        if status != 301 or headers.get('Location') != f'https://{host}/recipes?check=1':
            raise RuntimeError(f'HTTP redirect changed for {host}')


def verify_live():
    verify(web.PORTS)
    for path, restricted in (('/', False), ('/recipes', False), ('/my-recipes/', True)):
        status, headers, body = web.exchange(web.PORTS, 443, path)
        blocked = 'noindex' in headers.get('X-Robots-Tag', '').lower()
        if status != 200 or not body or blocked != restricted:
            raise RuntimeError(f'Public site failed at {path}, HTTP {status}')


def run(apply):
    before, after = {}, {}
    for name, (host, template) in SITES.items():
        site = web.SITE.parent / name
        if (Path('/etc/nginx/sites-enabled') / name).resolve(strict=True) != site:
            raise RuntimeError(f'Unexpected site path for {host}')
        before[site] = site.read_bytes()
        after[site] = candidate(host, Path(__file__).with_name(template).read_text(), before[site])
    with tempfile.TemporaryDirectory(prefix='dishfinder-noindex-') as name:
        web.stage('\n'.join(data.decode() for data in after.values()), Path(name), verify)
    print('Isolated check passed for all four virtual hosts.', flush=True)
    if not apply:
        return
    if before == after:
        verify_live()
        return
    backup = Path(tempfile.mkdtemp(prefix='dishfinder-noindex-', dir='/root'))
    for site, data in before.items():
        (backup / site.name).write_bytes(data)
    print('Backup:', backup, flush=True)
    if any(site.read_bytes() != data for site, data in before.items()):
        raise RuntimeError('Site changed during validation')
    try:
        for site, data in after.items():
            web.install(data, site)
        web.reload_nginx()
        for attempt in range(20):
            try:
                verify_live()
                break
            except (RuntimeError, OSError):
                if attempt == 19:
                    raise
                time.sleep(0.25)
    except BaseException:
        for site, data in before.items():
            web.install(data, site)
        web.reload_nginx()
        raise
    print('Technical noindex and public site checks passed.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(options.apply)
