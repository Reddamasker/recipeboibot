"""Stage or install the apex/www proxy on the existing Russian Timeweb host."""
import argparse
import fcntl
import hashlib
from importlib import import_module
import json
from pathlib import Path
import re
import subprocess
import tempfile
import time

# The origin publisher already exercises the landing, catalog, legacy Mini App, callback,
# tariff, HTTP, www and both TLS listeners with the real TLS SNI and HTTP authority.
web = import_module('publish-primary-port')
EDGE = '89.223.123.75'


def check_ingress(ports, challenge):
    web.verify(ports)
    for port in (443, 8443):
        origin = web.STANDARD if port == 443 else web.ALTERNATE
        checks = [
            ('/api/landing/heatmap', 'POST', b'{', {'X-Landing-Request': '1', 'Origin': origin}, 400),
            ('/api/landing/heatmap', 'POST', b'{', {'X-Landing-Request': '1', 'Origin': 'https://example.invalid'}, 403),
            ('/api/max/webhook', 'POST', b'{}', {}, 401),
            ('/api/payments/robokassa/result', 'GET', None, {}, 400),
        ]
        for path, method, body, headers, expected in checks:
            headers = {'Content-Type': 'application/json', **headers}
            status, _, _ = web.exchange(ports, port, path, method=method, headers=headers, body=body)
            if status != expected:
                raise RuntimeError(f'{port}{path}: expected {expected}, got {status}')
    if challenge:
        for host in (web.HOST, 'www.' + web.HOST):
            for source in ('timeweb', 'beget'):
                marker = 'dishfinder-routing-' + challenge + '-' + source
                status, _, body = web.exchange(ports, 80, '/.well-known/acme-challenge/' + marker, host=host)
                if status != 200 or body != marker.encode():
                    raise RuntimeError(f'{host}: HTTP-01 from {source} did not match')


def publish(args):
    if Path('/etc/nginx/sites-enabled/dishfinder-test').exists():
        raise RuntimeError('Timeweb now hosts the applications. Do not route the local site back to Beget.')
    addresses = json.loads(subprocess.check_output(['ip', '-j', '-4', 'addr', 'show']))
    if not any(a.get('local') == EDGE for i in addresses for a in i['addr_info']):
        raise RuntimeError('This deployment is only for the existing Timeweb ingress')
    if Path('/etc/nginx/sites-enabled/dishfinder.ru').resolve(strict=True) != web.SITE:
        raise RuntimeError('Unexpected public virtual host path')
    before = web.SITE.read_bytes()
    candidate = Path(__file__).with_name('dishfinder-timeweb-ingress.conf').read_bytes()
    current_hash = hashlib.sha256(before).hexdigest()
    if args.expected and args.expected != current_hash:
        raise RuntimeError('The active configuration differs from the reviewed version')
    def verify(ports):
        check_ingress(ports, args.challenge)
    with tempfile.TemporaryDirectory(prefix='dishfinder-edge-') as name:
        web.stage(candidate.decode(), Path(name), verify)
    print('Isolated Timeweb ingress passed. Current SHA-256:', current_hash, flush=True)
    if not args.apply:
        return
    if web.SITE.read_bytes() != before:
        raise RuntimeError('The active ingress changed during the isolated check')
    if before == candidate:
        verify(web.PORTS)
        return
    backup = Path(tempfile.mkdtemp(prefix='dishfinder-ingress-', dir='/root')) / 'previous-site.conf'
    backup.write_bytes(before)
    print('Timeweb backup:', backup, flush=True)
    try:
        web.install(candidate)
        web.reload_nginx()
        for attempt in range(10):
            try:
                verify(web.PORTS)
                break
            except (RuntimeError, OSError):
                if attempt == 9:
                    raise
                time.sleep(0.3)
    except BaseException:
        web.install(before)
        web.reload_nginx()
        if web.SITE.read_bytes() != before:
            raise RuntimeError('Ingress backup restoration failed')
        raise
    print('Verified both HTTPS listeners and HTTP-01 on the installed Timeweb virtual host.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    parser.add_argument('--expected', help='SHA-256 of the reviewed active site configuration')
    parser.add_argument('--challenge', help='32 hex digits identifying disposable HTTP-01 test files on both hosts')
    args = parser.parse_args()
    if args.challenge and not re.fullmatch('[a-f0-9]{32}', args.challenge):
        parser.error('Invalid HTTP-01 test identifier')
    if args.apply and (not args.expected or not args.challenge):
        parser.error('--apply requires the reviewed --expected hash and both --challenge probes')
    with open('/run/lock/dishfinder-timeweb-ingress.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        publish(args)
