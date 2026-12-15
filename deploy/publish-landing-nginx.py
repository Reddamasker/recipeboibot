"""Publish a prebuilt landing after an isolated Nginx smoke test. No container operations."""
import argparse
import base64
import hashlib
import http.client
import ipaddress
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
from pathlib import Path
from urllib.parse import urlsplit
import fcntl

SITE = Path('/etc/nginx/sites-available/dishfinder.ru')
BASE = Path('/var/www/dishfinder-landing')
HOST = 'dishfinder.ru'
PROBE = 'Dishfinder preview verification'
HTTPS_PORT = 443


def local_https_addresses(port):
    # ss reports an address per bound socket. Wildcards may serve different
    # virtual hosts on loopback and on the machine's interface addresses.
    result = subprocess.run(['ss', '-H', '-ltn', f'sport = :{port}'],
                            check=True, capture_output=True, text=True)
    addresses = []
    wildcard = set()
    for row in result.stdout.splitlines():
        host = row.split()[3].rsplit(':', 1)[0].strip('[]')
        if host in ('*', '0.0.0.0', '::'):
            if host != '::':
                wildcard.add(4)
            if host != '0.0.0.0':
                wildcard.add(6)
        else:
            addresses.append(str(ipaddress.ip_address(host)))
    if wildcard:
        interfaces = subprocess.run(['ip', '-j', 'addr', 'show'], check=True, capture_output=True, text=True)
        for interface in json.loads(interfaces.stdout):
            for entry in interface.get('addr_info', []):
                ip = ipaddress.ip_address(entry['local'])
                if ip.version in wildcard and not ip.is_link_local:
                    addresses.append(str(ip))
    return list(dict.fromkeys(addresses))


def read_origin(address, port):
    connection = http.client.HTTPSConnection(HOST, port, timeout=8)
    try:
        with socket.create_connection((address, port), timeout=5) as tcp:
            connection.sock = ssl.create_default_context().wrap_socket(tcp, server_hostname=HOST)
            connection.request('GET', '/', headers={'Host': HOST, 'User-Agent': PROBE})
            response = connection.getresponse()
            if response.status != 200:
                raise RuntimeError(f'HTTP {response.status}')
            return response.read()
    except (OSError, http.client.HTTPException) as error:
        raise RuntimeError(str(error)) from error
    finally:
        connection.close()


def select_origin(expected=None, port=HTTPS_PORT):
    failures = []
    for address in local_https_addresses(port):
        try:
            body = read_origin(address, port)
        except RuntimeError as error:
            failures.append(f'{address} ({error})')
            continue
        matches = body == expected if expected is not None else b'<div id="landing"' in body
        if matches:
            print(f'Verified {HOST}:{port} on {address}.', flush=True)
            return address
        failures.append(f'{address} (different landing document)')
    details = '; '.join(failures) or f'no listening socket on port {port}'
    raise RuntimeError(f'HTTPS origin for {HOST} unavailable: {details}')


def verify_release(address, expected, port):
    deadline = time.monotonic() + 10
    while True:
        try:
            if read_origin(address, port) == expected:
                return
            detail = 'different landing document'
        except RuntimeError as error:
            detail = str(error)
        if time.monotonic() >= deadline:
            raise RuntimeError(f'HTTPS verification on {address} failed: {detail}')
        time.sleep(0.2)


def request(port, path, method='GET'):
    conn = http.client.HTTPConnection('127.0.0.1', port, timeout=10)
    try:
        conn.request(method, path, headers={'Host': HOST, 'User-Agent': PROBE})
        response = conn.getresponse()
        return response.status, dict((k.lower(), v) for k, v in response.getheaders()), response.read()
    finally:
        conn.close()


def check_routes(get, document):
    for route in ['/', '/index.html', '/?campaign=ya-product-landing-202611&utm_source=ya&yclid=123', '/?utm_term=a%20b']:
        status, headers, body = get(route)
        assert status == 200 and body == document, route
        assert headers.get('cache-control') == 'no-store' and headers.get('content-security-policy'), route
    for route in ['/app', '/?view=collection', '/index.html?recipe=sample', '/?%76iew=collection', '/?view']:
        ref = request(3087, route)
        status, headers, body = get(route)
        assert status == ref[0] == 200 and body == ref[2] and body != document, route
        assert headers.get('content-security-policy') == ref[1]['content-security-policy'], route
    for route in ['/go/ya-dinner-202610?utm_source=ya', '/open/recipe-bot/max']:
        ref = request(3087, route, 'HEAD')
        status, headers, _ = get(route, 'HEAD')
        assert status == ref[0] and 300 <= status < 400, route
        assert urlsplit(headers['location'])[:3] == urlsplit(ref[1]['location'])[:3], route
    route = '/open/telegram?campaign=ya-dinner-outside-202610'
    status, _, body = get(route)
    assert status == 200 and b'https://t.me/' in body and body != document, route
    for route in ['/landing-metrika.js?v=6', '/brand/max-white.svg', '/brand/telegram.svg', '/assets/landing-20261109/inter.woff2']:
        assert get(route)[0] == 200, route


def atomic_site(data):
    temp = SITE.with_name('dishfinder.ru.landing-new')
    temp.write_bytes(data)
    shutil.copymode(SITE, temp)
    os.replace(temp, SITE)


def verify_staging(measurement, tail, document):
    with tempfile.TemporaryDirectory(prefix='dishfinder-landing-probe-') as name:
        directory = Path(name)
        # A standalone nginx -t also initializes temp paths. Keep all five outside the live tree.
        buffers = ''.join(f'{kind}_temp_path {directory}/{kind};\n'
                          for kind in ('client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'))
        stage = directory / 'stage.conf'
        stage.write_text(f'user www-data;\npid {directory}/stage.pid;\nerror_log stderr;\nevents {{}}\n'
                         f'http {{ include /etc/nginx/mime.types; access_log off;\n{buffers}'
                         f'{measurement}server {{ listen 127.0.0.1:18967; server_name {HOST};\n' + tail + '\n}\n')
        stage.chmod(0o600)
        directory.chmod(0o711)
        subprocess.run(['nginx', '-t', '-c', str(stage)], check=True)
        proc = subprocess.Popen(['nginx', '-c', str(stage), '-g', 'daemon off;'])
        try:
            for _ in range(40):
                if proc.poll() is not None:
                    raise RuntimeError('Staging listener failed')
                try:
                    request(18967, '/', 'HEAD')
                    break
                except ConnectionRefusedError:
                    time.sleep(0.1)
            check_routes(lambda p, m='GET': request(18967, p, m), document)
            status, headers, _ = request(18967, '/api/dashboard/hero-ab')
            assert status == 302 and '/dashboard?campaign=' in headers.get('location','')
            assert b'/api/dashboard/hero-ab' in request(18967, '/dashboard')[2]
        finally:
            proc.terminate()
            proc.wait(timeout=10)


def publish(args, origin=None):
    previous = SITE.read_bytes()
    config = previous.decode()
    block = '    location / {\n        proxy_pass http://127.0.0.1:3087;'
    if config.count(block) not in (1, 2):
        raise RuntimeError('Active application route differs from the reviewed configuration')
    pkg = args.package.resolve()
    document = (pkg / 'public/index.html').read_bytes()
    status, headers, live = request(3087, '/')
    assert status == 200 and document.count(b'data-messenger-picker aria-haspopup') == 7
    counter = re.search(br'name="yandex-metrika-counter" content="(\d+)"', live)
    assert counter and counter[0] in document, 'analytics counter mismatch'
    pattern = br'<script>(.*?)</script>'
    script_hashes = ["'sha256-" + base64.b64encode(hashlib.sha256(s).digest()).decode() + "'" for s in re.findall(pattern, document, re.S)]
    assert ' '.join(script_hashes) == (pkg / 'script-hashes.txt').read_text(), 'script hash mismatch'
    csp, replacements = re.subn(r"'sha256-[A-Za-z0-9+/=]+'(?: 'sha256-[A-Za-z0-9+/=]+')*", ' '.join(script_hashes), headers['content-security-policy'])
    assert replacements == 1
    release = BASE / args.release
    release.mkdir(parents=True, exist_ok=False)
    shutil.copyfile(pkg / 'hero-experiment-report.py', release / 'hero-experiment-report.py')
    report = release / 'hero-report.html'
    reporter = release / 'hero-experiment-report.py'
    event_log = Path('/var/log/dishfinder-hero-v1.log')
    event_log.touch(mode=0o640, exist_ok=True)
    event_log.chmod(0o640)
    subprocess.run(['python3', str(reporter), '--html', str(report)], check=True)
    shutil.copytree(pkg / 'public', release / 'public')
    # scp staging directories may be private. Nginx workers need read/traverse only.
    for node in [BASE, release, *(release / 'public').rglob('*'), release / 'public']:
        node.chmod(0o755 if node.is_dir() else 0o644)
    header_values = {key: headers[key] for key in ['x-content-type-options', 'referrer-policy', 'permissions-policy']}
    header_values['Content-Security-Policy'] = csp
    assert all(not re.search(r'["$\\\r\n]', value) for value in header_values.values())
    (release / 'headers.conf').write_text(''.join(f'add_header {key} "{value}" always;\n' for key, value in header_values.items()))
    shutil.copyfile(pkg / 'landing-nginx.entry', release / 'entry.conf')
    locations = (pkg / 'landing-nginx.locations').read_text().replace('/etc/nginx/snippets/dishfinder-landing-entry.conf', str(release / 'entry.conf')).replace('/var/www/dishfinder-landing/current', str(release))
    (release / 'locations.conf').write_text(locations)
    include = f'    include {release}/locations.conf;\n'
    config = re.sub(r'^    include /var/www/dishfinder-landing/[a-zA-Z0-9-]+/locations\.conf;\n', '', config, flags=re.M)
    measurement = '''# BEGIN dishfinder hero measurement
log_format dishfinder_hero_v1 '$msec $http_x_hero_exposure';
map "$request_method:$http_origin:$http_x_hero_exposure" $dishfinder_hero_valid {
    default 0;
    "~^POST:https://dishfinder[.]ru(?::8443)?:(?:view|telegram|max)/[AB]/[0-9a-f]{32}/[0-9a-f]{32}$" 1;
}
# END dishfinder hero measurement
'''
    config = re.sub(r'^# BEGIN dishfinder hero measurement\n.*?^# END dishfinder hero measurement\n', '', config, flags=re.M | re.S)
    candidate = measurement + config.replace(block, include + block)
    # Stage the same locations and unchanged application fallback on loopback.
    tail = candidate[candidate.index(include):].split('\n}\n', 1)[0] + '\n}\n'
    verify_staging(measurement, tail, document)
    print('Isolated Nginx routing, campaign and Mini App checks passed.', flush=True)
    if not args.apply:
        return
    # Check the same local TLS listeners before and after the switch.
    origins = {443: origin or select_origin(), 8443: select_origin(port=8443)}
    if SITE.read_bytes() != previous:
        raise RuntimeError('Active site changed during staging')
    backup = release / 'previous-site.conf'
    backup.write_bytes(previous)
    subprocess.run(['systemctl','is-active','--quiet','cron'],check=True)
    cron = Path('/etc/cron.d/dishfinder-hero-report')
    try:
        atomic_site(candidate.encode())
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        for port, address in origins.items():
            verify_release(address, document, port)
        next_cron = cron.with_name('.dishfinder-hero-report-new')
        next_cron.write_text(f'*/5 * * * * root /usr/bin/flock -n /run/lock/dishfinder-hero-report.lock /usr/bin/python3 {reporter} --html {report} >/dev/null\n')
        next_cron.chmod(0o644)
        os.replace(next_cron, cron)
    except BaseException:
        atomic_site(previous)
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        raise
    print('Published. Previous virtual host configuration:', backup)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('package', type=Path)
    parser.add_argument('release', type=lambda s: s if re.fullmatch(r'[a-z0-9-]+', s) else parser.error('invalid release'))
    parser.add_argument('--apply', action='store_true')
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        publish(parser.parse_args())
