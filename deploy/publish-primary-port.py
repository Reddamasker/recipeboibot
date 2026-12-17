"""Serve the public site independently on both HTTPS ports, preserving releases and callbacks."""
import argparse
import contextlib
import fcntl
import http.client
import os
from pathlib import Path
import re
import shutil
import socket
import ssl
import subprocess
import tempfile
import time


SITE = Path('/etc/nginx/sites-available/dishfinder.ru')
HOST = 'dishfinder.ru'
STANDARD = 'https://' + HOST
ALTERNATE = STANDARD + ':8443'
MAPS = re.compile(r'^# BEGIN Dishfinder public site origin\n.*?^# END Dishfinder public site origin\n', re.S | re.M)
OLD_REDIRECT = '    if ($dishfinder_public_redirect) { return 308 $dishfinder_public_redirect; }\n'
HOST_REDIRECT = '    add_header Cache-Control no-store always;\n'
TARIFF_REDIRECT = ('    add_header Cache-Control $dishfinder_redirect_cache always;\n'
                   '    if ($dishfinder_tariff_url) { return 307 $dishfinder_tariff_url; }\n')
PORTS = {80: 80, 443: 443, 8443: 8443}


def build_candidate(current):
    template = Path(__file__).with_name('dishfinder-local.conf').read_text()
    maps = MAPS.search(template)[0]
    edited = MAPS.sub(lambda m: maps, current) if MAPS.search(current) else maps + '\n' + current.lstrip('\n')
    edited = edited.replace(OLD_REDIRECT, '')
    edited = edited.replace(TARIFF_REDIRECT, '').replace(HOST_REDIRECT, '')
    # Keep the application, static landing, certificate and callback configuration in place.
    server_names = re.findall(r'^    server_name (.+?);$', edited, re.M)
    if (server_names.count(HOST) not in (1, 2) or server_names.count('www.' + HOST) != 1
            or server_names.count(HOST + ' www.' + HOST) != 1 or len(server_names) not in (3, 4)
            or not re.search(r'listen 8443 ssl;\s*(?:http2 on;\s*)?server_name dishfinder[.]ru;', edited)):
        raise ValueError('Unrecognized public virtual host layout')
    www = '    server_name www.dishfinder.ru;'
    if '    listen 8443 ssl;\n' + www not in edited:
        edited = edited.replace(www, '    listen 8443 ssl;\n' + www)
    edited = re.sub(r'^    server_name (.+?);\n',
                    lambda m: m[0] + (TARIFF_REDIRECT if m[1] == HOST else HOST_REDIRECT),
                    edited, flags=re.M)
    edited = edited.replace('return 301 https://dishfinder.ru$request_uri;',
                            'return 307 $dishfinder_https_origin$request_uri;')
    # The static landing's analytics endpoint validates the complete browser Origin.
    edited = edited.replace('POST:https://dishfinder[.]ru:(?:view|telegram|max)',
                            'POST:https://dishfinder[.]ru(?::8443)?:(?:view|telegram|max)')
    # The apex may use separate TLS servers for 443 and 8443, or one for both.
    def enable_h2(match):
        block = match[0]
        if not re.search(r'^    listen (?:443|8443) ssl;$', block, re.M):
            return block
        if re.search(r'^\s*http2 on;', block, re.M):
            return block
        return block.replace('server {\n', 'server {\n    http2 on;\n', 1)
    return re.sub(r'^server \{\n.*?^\}', enable_h2, edited, flags=re.S | re.M)


def verify_h2(ports):
    context = ssl.create_default_context()
    context.set_alpn_protocols(['h2', 'http/1.1'])
    for port in (443, 8443):
        for host in (HOST, 'www.' + HOST):
            with socket.create_connection(('127.0.0.1', ports[port]), timeout=6) as sock:
                with context.wrap_socket(sock, server_hostname=host) as tls:
                    if tls.selected_alpn_protocol() != 'h2':
                        raise RuntimeError(f'{host}:{port}: HTTP/2 was not negotiated')


def exchange(ports, port, path, *, host=HOST, method='GET', authority=None, headers=None, body=None):
    # Keep the real HTTP authority / TLS SNI when exercising an isolated loopback listener.
    name = host if port in (80, 443) else f'{host}:{port}'
    conn = http.client.HTTPConnection(host, port, timeout=6)
    with contextlib.closing(conn):
        conn.sock = socket.create_connection(('127.0.0.1', ports[port]), timeout=6)
        if port != 80:
            conn.sock = ssl.create_default_context().wrap_socket(conn.sock, server_hostname=host)
        fields = {'Host': authority or name, 'User-Agent': 'Dishfinder preview verification', **(headers or {})}
        conn.request(method, path, headers=fields, body=body)
        response = conn.getresponse()
        return response.status, response.headers, response.read()


def verify(ports):
    status, _, body = exchange(ports, 8443, '/', authority=HOST)
    if status != 200 or b'id="landing"' not in body:
        raise RuntimeError('Alternate listener must serve the site even when Host omits the port')
    public = '/recipes/?utm_source=port-check&term=a%20b'
    for port, host, path, target in [
            (80, HOST, '/', STANDARD + '/'),
            (80, 'www.' + HOST, public, STANDARD + public),
            (443, 'www.' + HOST, '/privacy.html', STANDARD + '/privacy.html'),
            (8443, 'www.' + HOST, '/', ALTERNATE + '/'),
            (443, HOST, '/tariffs.html?source=old', STANDARD + '/?source=old#pricing'),
            (8443, HOST, '/tariffs.html?source=old', ALTERNATE + '/?source=old#pricing')]:
        status, headers, _ = exchange(ports, port, path, host=host, method='HEAD')
        if (status, headers['Location'], headers['Cache-Control']) != (307, target, 'no-store'):
            raise RuntimeError(f'{host}:{port}{path}: unexpected redirect or cache policy ({status})')
    for port, path, expected, marker in [
            (80, '/.well-known/acme-challenge/dishfinder-primary-port-probe', 404, b''),
            (443, '/api/max/webhook', 405, b''), (443, '/payment/fail', 200, b''),
            (443, '/api/internal/catalog-handoff/key', 200, b''),
            (443, '/api/me', 401, b''),
            (443, '/', 200, b'id="landing"'), (443, '/?campaign=sample', 200, b'id="landing"'),
            (443, public, 200, b'<title>'), (443, '/privacy.html', 200, b'<title>'),
            (443, '/app', 200, b'telegram-entry'),
            (443, '/?view=collection', 200, b'telegram-entry'),
            (443, '/index.html?other=1&%76iew=collection', 200, b'telegram-entry'),
            (443, '/recipes?favorites=1', 200, b'<title>'),
            (443, '/recipes/?utm_source=old&favorites=1&category=soup', 200, b'<title>'),
            (8443, '/', 200, b'id="landing"'), (8443, '/recipes/', 200, b'<title>')]:
        status, _, body = exchange(ports, port, path)
        if status != expected or marker not in body:
            raise RuntimeError(f'{port}{path}: expected {expected} and page marker, got {status}')


def stage(config, directory, verify_routes=verify):
    # Each public port gets a separate temporary listener, serving the same SNI and routes.
    with contextlib.ExitStack() as stack:
        ports = {}
        for port in PORTS:
            reservation = stack.enter_context(socket.socket())
            reservation.bind(('127.0.0.1', 0))
            ports[port] = reservation.getsockname()[1]
    listeners = re.compile(r'^    listen (\[::\]:)?(80|443|8443)( ssl)?;\n', re.M)
    def local(match):
        if match[1]:
            return ''
        return f'    listen 127.0.0.1:{ports[int(match[2])]}{match[3] or ""};\n'
    config = listeners.sub(local, config)
    config = re.sub(r'^    8443 (https://[^;]+;)$', rf'    {ports[8443]} \1', config, flags=re.M)
    if re.search(r'^\s*listen (?!127[.]0[.]0[.]1:)', config, re.M):
        raise ValueError('Unexpected public listener in isolated check')
    # Even nginx -t sets ownership on configured temp paths when run by root.
    # The worker must be able to traverse the temporary directory to reach its own buffers.
    buffers = ''.join(f'{kind}_temp_path {directory}/{kind};\n'
                      for kind in ('client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'))
    path = directory / 'probe.conf'
    path.write_text(f'user www-data;\npid {directory}/probe.pid;\nerror_log stderr;\nevents {{}}\n'
                    'http { include /etc/nginx/mime.types; access_log off;\n' + buffers + config + '\n}\n')
    path.chmod(0o600)
    directory.chmod(0o711)
    subprocess.run(['nginx', '-t', '-c', path], check=True)
    proc = subprocess.Popen(['nginx', '-c', path, '-g', 'daemon off;'])
    try:
        for _ in range(50):
            if proc.poll() is not None:
                raise RuntimeError('Isolated Nginx exited unexpectedly')
            try:
                with socket.create_connection(('127.0.0.1', ports[80]), timeout=1):
                    break
            except ConnectionRefusedError:
                time.sleep(0.1)
        verify_routes(ports)
    finally:
        proc.terminate()
        proc.wait(timeout=10)


def install(content, site=SITE):
    with tempfile.NamedTemporaryFile(dir=site.parent, delete=False) as handle:
        handle.write(content)
        tmp = Path(handle.name)
    try:
        shutil.copymode(site, tmp)
        os.replace(tmp, site)
    finally:
        tmp.unlink(missing_ok=True)


def reload_nginx():
    subprocess.run(['nginx', '-t'], check=True)
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)


def verify_public_site(ports):
    verify_h2(ports)
    verify(ports)


def run(apply):
    before = SITE.read_bytes()
    config = build_candidate(before.decode())
    with tempfile.TemporaryDirectory(prefix='dishfinder-port-') as name:
        stage(config, Path(name), verify_public_site)
    print('Isolated Nginx checks passed for HTTP, TLS, www, callbacks and Mini App entries.', flush=True)
    if not apply:
        return
    if before != SITE.read_bytes():
        raise RuntimeError('Public configuration changed during verification')
    if config.encode() == before:
        verify_public_site(PORTS)
        print('Public site already uses the verified configuration.')
        return
    backup_dir = Path(tempfile.mkdtemp(prefix='dishfinder-primary-8443-', dir='/root'))
    backup = backup_dir / 'previous-site.conf'
    backup.write_bytes(before)
    print('Previous site configuration:', backup, flush=True)
    try:
        install(config.encode())
        reload_nginx()
        # A reload does not wait for new workers to accept the first connection.
        for attempt in range(20):
            try:
                verify_public_site(PORTS)
                break
            except (RuntimeError, OSError):
                if attempt == 19:
                    raise
                time.sleep(0.25)
    except BaseException:
        install(before)
        reload_nginx()
        raise
    print('Verified both website origins:', STANDARD, ALTERNATE)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    options = parser.parse_args()
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(options.apply)
