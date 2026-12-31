"""Atomic, site-only publication. Executed over SSH or as a local post-deploy guard."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from html.parser import HTMLParser

WEB = Path('/var/www/dishfinder-family')
STATE = Path('/var/lib/dishfinder-family')
SITES = Path('/etc/nginx/sites-available')
TARGETS = {
    'test': (3088, {'recipeboibot-test': 1, 'dishfinder-test': 1},
             [('recipeboibot-test.89-223-123-75.sslip.io', 443), ('test.dishfinder.ru', 443), ('test.dishfinder.ru', 8443)]),
    'live': (3087, {'dishfinder.ru': 2}, [('dishfinder.ru', 443), ('dishfinder.ru', 8443)])
}
PATHS = ('/family-menu/', '/family-menu')
MEDIA = '/family-menu/media/'
SLOT = '<script>{{runtime}}</script>'
LIMIT = 'limit_req_zone $binary_remote_addr zone=df_family_{0}:1m rate=90r/m;\n'


def require(value, message):
    if not value:
        raise RuntimeError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def lock(path):
    import fcntl
    handle = open(path, 'a')
    fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    return handle


def request(host, port, path, tls=False, method='GET'):
    cls = http.client.HTTPSConnection if tls else http.client.HTTPConnection
    conn = cls(host, port, timeout=6)
    conn._create_connection = lambda *a, **k: socket.create_connection(('127.0.0.1', port), 6)
    try:
        conn.request(method, path, headers={'Host': host, 'Accept-Encoding': 'identity'})
        res = conn.getresponse()
        headers = {k.lower(): v for k, v in res.getheaders()}
        # The test vhost also appends its own noindex to upstream responses.
        headers['x-robots-tag'] = ', '.join(res.headers.get_all('X-Robots-Tag', []))
        return res.status, headers, res.read()
    finally:
        conn.close()


class Contract(HTMLParser):
    """Keep selectors, actions, links and checkout controls used by the installed JS."""
    def __init__(self, source):
        super().__init__()
        self.items = []
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        keys = {'id', 'href', 'action', 'name', 'type', 'value', 'hidden', 'disabled', 'required', 'checked'}
        if tag == 'link':
            keys.remove('href')  # embedded favicon
        require(tag not in ('base', 'object', 'iframe', 'embed') and not any(
            key.startswith('on') or key == 'srcdoc' for key, _ in attrs), 'Unsafe markup')
        fields = sorted((k, v) for k, v in attrs if k in keys or k.startswith('data-'))
        if fields or tag in ('form', 'button', 'input', 'textarea', 'select', 'script'):
            self.items.append((tag, fields))


def widget_policy(csp, origin):
    csp = csp.replace('; style-src', ' ' + origin + '/api/family-menu/widget.js; style-src')
    csp = csp.replace("form-action 'self'", "form-action 'self' https://auth.robokassa.ru")
    if '; frame-src ' in csp:
        return re.sub(r'; frame-src [^;]+', lambda m: m[0] + ' https://auth.robokassa.ru', csp)
    return csp + '; frame-src https://auth.robokassa.ru'


def assemble(mode, template, backend, headers):
    original = backend.decode()
    match = re.search(r'<script>(.*?)</script>', original, re.S)
    require(match and original.count('<script') == 1 and template.count(SLOT) == 1
            and len(re.findall(r'<script\b', template, re.I)) == 1, 'Unexpected script layout')
    script = match[1]
    require('const familyPageMode="' + mode + '",' in script, 'Wrong checkout mode')
    digest = base64.b64encode(hashlib.sha256(script.replace('\r\n', '\n').encode()).digest()).decode()
    csp = ("default-src 'none'; script-src 'sha256-" + digest + "'; style-src 'unsafe-inline'; "
           "img-src data: 'self'; font-src data: 'self'; connect-src 'self'; base-uri 'none'; "
           "form-action 'self'; frame-ancestors 'none'" + ("; frame-src 'self'" if mode == 'live' else ''))
    if mode == 'test' and ('startTestCashbox' in script or 'startFamilyCashbox' in script):
        csp = widget_policy(csp, 'https://recipeboibot-test.89-223-123-75.sslip.io')
    if mode == 'live':
        csp = "default-src 'none'; script-src 'sha256-" + digest + "' https://mc.yandex.ru https://yastatic.net; style-src 'unsafe-inline'; img-src data: 'self' https://mc.yandex.ru https://mc.yandex.com https://mc.webvisor.org https://mc.webvisor.com; font-src data: 'self'; connect-src 'self' https://mc.yandex.ru https://mc.yandex.com https://mc.webvisor.org https://mc.webvisor.com wss://mc.yandex.ru wss://mc.webvisor.org wss://mc.webvisor.com; base-uri 'none'; form-action 'self'; frame-ancestors https://metrika.yandex.ru https://metrica.yandex.com https://webvisor.com https://*.webvisor.com; frame-src 'self' blob: https://mc.yandex.ru https://www.dishfinder.ru; child-src 'self' blob: https://mc.yandex.ru https://www.dishfinder.ru"
        if 'startFamilyCashbox' in script:
            csp = widget_policy(csp, 'https://dishfinder.ru')
    require(headers['content-security-policy'] == csp, 'Unexpected script, CSP or advertising configuration')
    shell = original[:match.start()] + SLOT + original[match.end():]
    require(Contract(template).items == Contract(shell).items, 'Interactive markup changed. Use the full release.')
    comparison = ('shops', 'result', 'compare', 'berry-pot', 'berry-stock', 'berry-count', 'berry-days',
                  'berry-meals', 'berry-ingredients', 'week', 'pantry') if 'id="berry-pot"' in shell else ('ex-both',)
    require(all(f'id="{key}"' in template for key in comparison), 'Missing comparison controls')
    require('<h1>' in template and 'id="payment"' in template and 'id="resume-order"' in template
            and 'data-start-quiz' in template, 'Missing quiz or checkout')
    return template.replace(SLOT, match[0]).encode(), csp


def locations(root, mode, release, csp):
    guard = 'if ($http_host != dishfinder.ru) { return 404; }' if mode == 'live' else ''
    common = f'''
    {guard}
    if ($request_method !~ ^(GET|HEAD)$) {{ return 405; }}
    access_log off;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header X-Robots-Tag "noindex, nofollow" always;'''
    policy = f'add_header Content-Security-Policy "{csp}" always;'
    if mode == 'live':
        digest = re.search(r"'sha256-[^']+'", csp).group()
        restricted = (f"default-src 'none'; script-src {digest}; style-src 'unsafe-inline'; "
                      "img-src data: 'self'; font-src data: 'self'; connect-src 'self'; base-uri 'none'; "
                      "form-action 'self'; frame-ancestors 'none'; frame-src 'self'")
        if '/api/family-menu/widget.js' in csp:
            restricted = widget_policy(restricted, 'https://dishfinder.ru')
        policy = f'''set $family_policy "{csp}";
    # A conditional location does not inherit try_files. Select the same file explicitly.
    if ($args ~* "(^|&)(return|failed)(=|&|$)") {{
        set $family_policy "{restricted}";
        rewrite ^ /index.html break;
    }}
    add_header Content-Security-Policy $family_policy always;'''
    page = f'''{common}
    limit_req zone=df_family_{mode} burst=89 nodelay;
    limit_req_status 429;
    root {root}/releases/{release};
    try_files /index.html =503;
    charset utf-8;
    default_type text/html;
    gzip on;
    gzip_proxied any;
    gzip_vary on;
    etag off;
    if_modified_since off;
    max_ranges 0;
    add_header Cache-Control no-store always;
    {policy}
    add_header X-Family-Release "{release}" always;'''
    return ''.join(f'location = {path} {{{page}\n}}\n' for path in PATHS) + f'''location ^~ {MEDIA} {{{common}
    alias {root}/media/;
    autoindex off;
    add_header Cache-Control "public, max-age=31536000, immutable";
}}
'''


def patched(data, port, count, include):
    newline = b'\r\n' if b'\r\n' in data else b'\n'
    anchor = b'    location / {' + newline + f'        proxy_pass http://127.0.0.1:{port};'.encode()
    line = f'    include {include};'.encode() + newline
    # The reviewed production rollback on 25 Dec adds two exact directives
    # before proxy_pass. Keep both includes and all existing bytes untouched.
    if port == 3087 and count == 2 and data.count(anchor) == 0:
        prefix, proxy = anchor.split(newline, 1)
        parts = data.split(prefix + newline)
        require(len(parts) == count + 1, 'Review changed Nginx server blocks')
        directives, found, _ = parts[1].partition(proxy)
        require(found and sha(directives) == '74de0046b956e79df2bd8eae6aca7bcf9ccecc438adfbf070aeebd84d6542aab',
                'Review changed recipe-card filter')
        anchor = prefix + newline + directives + proxy
        require(data.count(line + anchor) == count, 'Unexpected Nginx include')
    require(data.count(anchor) == count, 'Review changed Nginx server blocks')
    result = data if line in data else data.replace(anchor, line + anchor)
    require(result.count(line) == result.count(line + anchor) == count, 'Unexpected Nginx include')
    return result


def atomic(path, data, perm=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        os.chmod(tmp.name, perm)
    os.replace(tmp.name, path)


def verify(host, port, tls, expected, release, csp):
    for path, digest in expected.items():
        status, headers, body = request(host, port, path, tls)
        require(status == 200 and sha(body) == digest, f'{host}:{port}{path} returned {status} or wrong bytes')
        if path in PATHS:
            require(headers.get('x-family-release', '') == release and headers.get('content-security-policy') == csp
                    and headers.get('cache-control') == 'no-store' and {'noindex', 'nofollow'} <= {s.strip() for s in headers.get('x-robots-tag', '').split(',')}
                    and headers.get('referrer-policy') == 'no-referrer' and headers.get('x-content-type-options') == 'nosniff'
                    and headers.get('content-type', '').startswith('text/html'), 'Page header mismatch')
        else:
            require(headers.get('content-type', '').startswith('image/'), 'Bad picture type')
    status, headers, body = request(host, port, PATHS[0]+'?return=1', tls, 'HEAD')
    require(status == 200 and not body and headers.get('x-family-release', '') == release, 'HEAD failed')
    require('yandex' not in headers.get('content-security-policy', 'yandex'), 'Unexpected tag permission on return')
    for path in PATHS:
        status, headers, body = request(host, port, path+'?a=1&failed=1', tls)
        require(status == 200 and sha(body) == expected[path]
                and headers.get('cache-control') == 'no-store'
                and headers.get('referrer-policy') == 'no-referrer'
                and 'yandex' not in headers.get('content-security-policy', 'yandex'),
                'Incorrect failed-payment page or headers')


def stage(mode, release, html, assets, csp, expected):
    # An unprivileged worker on a loopback-only random port. No changes to running Nginx.
    import pwd
    with tempfile.TemporaryDirectory(prefix='df-family-') as name:
        root = Path(name)
        root.chmod(0o755)
        atomic(root/'releases'/release/'index.html', html)
        for key, data in assets.items():
            atomic(root/'media'/key, data)
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        worker = pwd.getpwnam('www-data')
        scratch = root/'scratch'
        scratch.mkdir(mode=0o700)
        os.chown(scratch, worker.pw_uid, worker.pw_gid)
        conf = root/'nginx.conf'
        conf.write_text(f'''pid {scratch}/nginx.pid;
error_log stderr warn;
events {{}}
http {{
    access_log off;
    # Never let a staging worker open or change the system's temp directories.
    client_body_temp_path {scratch}/body;
    proxy_temp_path {scratch}/proxy;
    fastcgi_temp_path {scratch}/fastcgi;
    scgi_temp_path {scratch}/scgi;
    uwsgi_temp_path {scratch}/uwsgi;
    include /etc/nginx/mime.types;
    {LIMIT.format(mode)}
    server {{
        listen 127.0.0.1:{port};
        {locations(root, mode, release, csp)}
        location / {{ return 418; }}
    }}
}}
''')
        p = subprocess.Popen(['nginx', '-e', 'stderr', '-p', name, '-c', str(conf), '-g', 'daemon off;'],
                             user=worker.pw_uid, group=worker.pw_gid, extra_groups=[])
        try:
            host = TARGETS[mode][2][0][0]
            for _ in range(50):
                require(p.poll() is None, 'Staging Nginx failed to start')
                try:
                    verify(host, port, False, expected, release, csp)
                    break
                except ConnectionRefusedError:
                    time.sleep(.04)
            else:
                raise RuntimeError('Staging timeout')
            for path in ('/', '/api/family-menu/catalog', '/family-menu/terms', '/family-menu/metrics-frame', '/app'):
                require(request(host, port, path)[0] == 418, 'Route overlap')
            require(request(host, port, PATHS[0], method='POST')[0] == 405, 'Unexpected method allowed')
            if mode == 'live':
                require(request('www.dishfinder.ru', port, PATHS[0])[0] == 404, 'Host gate lost')
        finally:
            p.terminate()
            p.wait(timeout=5)


def reload_nginx():
    subprocess.run(['nginx', '-t'], check=True)
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)


def switch(mode, changes, check):
    """Save only touched files. Restore all of them if reload or any TLS check fails."""
    changes = {p: data for p, data in changes.items() if not p.exists() or p.read_bytes() != data}
    previous = {p: p.read_bytes() if p.exists() else None for p in changes}
    if not changes:
        check()
        return False
    backup = STATE/mode/'backups'/str(time.time_ns())
    backup.mkdir(parents=True, mode=0o700)
    for path, data in previous.items():
        if data is not None:
            atomic(backup/path.name, data, 0o600)
    atomic(backup/'manifest.json', json.dumps({str(p): data is not None for p, data in previous.items()}).encode(), 0o600)
    try:
        for path, data in changes.items():
            atomic(path, data)
        reload_nginx()
        for attempt in range(25):
            try:
                check()
                break
            except (OSError, RuntimeError, http.client.HTTPException):
                if attempt == 24:
                    raise
                time.sleep(.15)
    except BaseException:
        for path, data in reversed(list(previous.items())):
            if data is None:
                path.unlink(missing_ok=True)
            else:
                atomic(path, data)
        reload_nginx()
        raise
    return True


def current(root):
    active = root/'active.conf'
    if not active.exists() or not active.read_bytes():
        return ''
    match = re.fullmatch(r'include ' + re.escape(str(root)) + r'/releases/([0-9a-f]{24})/route.conf;\n', active.read_text())
    require(match, 'Unrecognized active configuration')
    return match[1]


def install_files(mode, root):
    port, sites, _ = TARGETS[mode]
    result = {}
    limit = Path('/etc/nginx/conf.d/dishfinder-family-' + mode + '.conf')
    require(not limit.exists() or limit.read_text() == LIMIT.format(mode), 'Unexpected rate limit config')
    result[limit] = LIMIT.format(mode).encode()
    for name, count in sites.items():
        path = SITES/name
        require(Path('/etc/nginx/sites-enabled', name).resolve() == path, 'Unexpected site link')
        result[path] = patched(path.read_bytes(), port, count, root/'active.conf')
    return result


def version(mode, html, backend, csp):
    # A config-only change must also get a fresh immutable directory.
    route = locations(WEB/mode, mode, 'VERSION', csp)
    return sha(html + sha(backend).encode() + route.encode())[:24]


def publish(data):
    mode = data['mode']
    port, _, hosts = TARGETS[mode]
    root, state = WEB/mode, STATE/mode
    locks = [lock('/tmp/recipeboibot-docker-deploy.lock'), lock('/run/lock/dishfinder-landing.lock')]
    require(shutil.disk_usage('/var').free > 512*1024**2, 'Low disk space')
    subprocess.run(['nginx', '-t'], check=True)
    status, headers, backend = request(hosts[0][0], port, PATHS[0])
    require(status == 200 and headers.get('cache-control') == 'no-store', 'Backend unavailable')
    before = current(root)
    previous = state/'previous'
    changes = install_files(mode, root)
    rollback = data['rollback']
    if rollback:
        require(previous.is_file(), 'No previous release')
        release = previous.read_text()
        require(not release or re.fullmatch('[a-f0-9]{24}', release), 'Invalid previous release')
        if release:
            manifest = json.loads((root/'releases'/release/'manifest.json').read_text())
            require(manifest['backend'] == sha(backend), 'Previous version belongs to a different application')
            html = (root/'releases'/release/'index.html').read_bytes()
            assets = {k: (root/'media'/k).read_bytes() for k in manifest['assets']}
        else:
            html, assets = backend, {}
        csp = headers['content-security-policy']
    else:
        html, csp = assemble(mode, data['template'], backend, headers)
        assets = {k: base64.b64decode(v, validate=True) for k, v in data['assets'].items()}
        release = version(mode, html, backend, csp)
    expected = {path: sha(html) for path in PATHS}
    for key, raw in assets.items():
        require(re.fullmatch(r'[0-9a-f]{64}\.(jpg|webp|png)', key) and sha(raw) == key[:64]
                and (MEDIA+key).encode() in html, 'Bad image digest or URL')
        expected[MEDIA+key] = sha(raw)
    if release:
        require(release == version(mode, html, backend, csp), 'Content has changed')
        stage(mode, release, html, assets, csp, expected)
        directory = root/'releases'/release
        changes[root/'active.conf'] = f'include {directory}/route.conf;\n'.encode()
    else:
        changes[root/'active.conf'] = b''  # original app handles the request
    if release != before:
        changes[previous] = before.encode()
    changes[state/'guard.py'] = SOURCE

    def check():
        for host, tls_port in hosts:
            verify(host, tls_port, True, expected, release, csp)

    action = 'rollback' if rollback else 'publish'
    if data['apply']:
        STATE.mkdir(mode=0o700, exist_ok=True)
        if release:
            for key, raw in assets.items():
                target = root/'media'/key
                if not target.exists():
                    atomic(target, raw)
                require(target.read_bytes() == raw, 'Corrupt asset on server')
            manifest = {'revision': data['revision'], 'backend': sha(backend), 'assets': list(assets)}
            for filename, raw in [('index.html', html), ('route.conf', locations(root, mode, release, csp).encode())]:
                target = directory/filename
                if not target.exists():
                    atomic(target, raw)
                require(target.read_bytes() == raw, 'Unexpected immutable release file')
            if not (directory/'manifest.json').exists():
                atomic(directory/'manifest.json', json.dumps(manifest).encode())
        if not switch(mode, changes, check):
            action = 'unchanged'
    print(json.dumps({'release':release or 'application', 'expected':expected, 'action':action}))


def guard(mode):
    # The full bot deploy already owns the Docker lock. Never keep obsolete checkout JS
    # or bypass a disabled route after the backend's own document changes.
    handle = lock('/run/lock/dishfinder-landing.lock')
    root = WEB/mode
    release = current(root)
    if not release:
        return
    port, _, hosts = TARGETS[mode]
    status, headers, body = request(hosts[0][0], port, PATHS[0])
    require(status in (200, 404), 'Cannot verify new family endpoint')
    manifest = json.loads((root/'releases'/release/'manifest.json').read_text())
    if status == 200 and sha(body) == manifest['backend']:
        return

    def check():
        for host, tls_port in hosts:
            code, hdr, raw = request(host, tls_port, PATHS[0], True)
            require(code == status and 'x-family-release' not in hdr and raw == body, 'Fallback mismatch')

    switch(mode, {root/'active.conf': b'', STATE/mode/'previous': release.encode()}, check)
    print('Family landing now served by the updated app. Republish presentation for independent delivery.')


if __name__ == '__main__' and 'SOURCE' not in globals():
    require(len(sys.argv) == 3 and sys.argv[1] == '--guard', 'Expected --guard test|live')
    guard(sys.argv[2])
