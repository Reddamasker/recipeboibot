@echo off
setlocal EnableExtensions DisableDelayedExpansion
"%SystemRoot%\System32\chcp.com" 65001 >nul
title Dishfinder - мобильная шапка
set "DishfinderMenuSelf=%~f0"
echo Публикация мобильной шапки на dishfinder.ru
echo Проверяю действующий HTTPS-вход и текущую версию. Результат появится здесь и в Dishfinder-Remove-Menu.log.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $lf=[string][char]10; $data=[IO.File]::ReadAllText($env:DishfinderMenuSelf).Replace(([string][char]13+$lf),$lf); $marker=$lf+':MENU_PYTHON'+$lf; $at=$data.LastIndexOf($marker,[StringComparison]::Ordinal); if($at -lt 0){throw 'Incomplete launcher'}; $raw=[Text.Encoding]::UTF8.GetBytes($data.Substring($at+$marker.Length)); $identity=Join-Path $env:USERPROFILE '.ssh/recipeboibot_ed25519'; $p=New-Object Diagnostics.Process; $p.StartInfo.FileName=Join-Path $env:SystemRoot 'System32/OpenSSH/ssh.exe'; $p.StartInfo.Arguments='-T -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -i '+[char]34+$identity+[char]34+' root@89.223.123.75 python3 -'; $p.StartInfo.UseShellExecute=$false; $p.StartInfo.RedirectStandardInput=$true; [void]$p.Start(); try{$p.StandardInput.BaseStream.Write($raw,0,$raw.Length)}finally{$p.StandardInput.Close()}; $p.WaitForExit(); exit $p.ExitCode" > "%~dp0Dishfinder-Remove-Menu.log" 2>&1
set "MenuPublishCode=%ERRORLEVEL%"
type "%~dp0Dishfinder-Remove-Menu.log"
if not "%MenuPublishCode%"=="0" goto failed
echo.
echo Готово. Сервер подтвердил, что на dishfinder.ru кнопки «Меню» в шапке нет.
pause
exit /b 0

:failed
echo.
echo Публикация не подтверждена. Диагностика сохранена рядом с этим файлом в Dishfinder-Remove-Menu.log.
pause
exit /b 1

:MENU_PYTHON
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
import time
from pathlib import Path
from urllib.parse import urlsplit
import fcntl

SITE = Path('/etc/nginx/sites-available/dishfinder.ru')
BASE = Path('/var/www/dishfinder-landing')
HOST = 'dishfinder.ru'
PROBE = 'Dishfinder preview verification'
HTTPS_PORT = 443


def local_https_addresses():
    # ss reports an address per bound socket. Wildcards may serve different
    # virtual hosts on loopback and on the machine's interface addresses.
    result = subprocess.run(['ss', '-H', '-ltn', f'sport = :{HTTPS_PORT}'],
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


def read_origin(address):
    connection = http.client.HTTPSConnection(HOST, HTTPS_PORT, timeout=8)
    try:
        with socket.create_connection((address, HTTPS_PORT), timeout=5) as tcp:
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


def select_origin(expected=None):
    failures = []
    for address in local_https_addresses():
        try:
            body = read_origin(address)
        except RuntimeError as error:
            failures.append(f'{address} ({error})')
            continue
        matches = body == expected if expected is not None else b'<div id="landing"' in body
        if matches:
            print(f'Verified {HOST}:{HTTPS_PORT} on {address}.', flush=True)
            return address
        failures.append(f'{address} (different landing document)')
    details = '; '.join(failures) or f'no listening socket on port {HTTPS_PORT}'
    raise RuntimeError(f'HTTPS origin for {HOST} unavailable: {details}')


def verify_release(address, expected):
    deadline = time.monotonic() + 10
    while True:
        try:
            if read_origin(address) == expected:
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


def publish(args, origin=None):
    previous = SITE.read_bytes()
    config = previous.decode()
    block = '    location / {\n        proxy_pass http://127.0.0.1:3087;'
    if config.count(block) != 1:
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
    "~^POST:https://dishfinder[.]ru:(?:view|telegram|max)/[AB]/[0-9a-f]{32}/[0-9a-f]{32}$" 1;
}
# END dishfinder hero measurement
'''
    config = re.sub(r'^# BEGIN dishfinder hero measurement\n.*?^# END dishfinder hero measurement\n', '', config, flags=re.M | re.S)
    candidate = measurement + config.replace(block, include + block)
    # Stage the same locations and unchanged application fallback on loopback.
    tail = candidate[candidate.index(include):]
    stage = release / 'stage.conf'
    stage.write_text(f'pid {release}/stage.pid;\nerror_log stderr;\nevents {{}}\nhttp {{ include /etc/nginx/mime.types; access_log off;\n{measurement}server {{ listen 127.0.0.1:18967; server_name {HOST};\n' + tail + '\n}\n')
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
    print('Isolated Nginx routing, campaign and Mini App checks passed.', flush=True)
    if not args.apply:
        return
    if origin is None:
        origin = select_origin()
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
        verify_release(origin, document)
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



DOCUMENT_EDITS = [('    <button class="lp-menu-toggle" id="lp-menu-toggle" type="button" aria-expanded="false" aria-controls="lp-navigation">Меню</button>\n', ''), ('.lp-menu-toggle{display:none}\n', ''), ('@media(max-width:719px){.lp-header{min-height:70px}.landing .lp-brand{font-size:26px;line-height:32px}.lp-header{gap:8px}.landing .lp-header-cta{min-width:0;min-height:44px;padding:10px 12px;font-size:12px}.landing .lp-menu-toggle{order:1;padding-inline:4px}.lp-menu-toggle{display:block;border:0;background:transparent;min-height:44px;padding:12px 0 12px 16px;font-size:12px!important;font-weight:600!important}.lp-nav{display:none;position:absolute;top:64px;left:0;right:0;padding:16px;background:var(--paper);border:1px solid var(--line);box-shadow:0 12px 24px #30253712;flex-direction:column;align-items:stretch;gap:0;font-size:14px}.lp-nav.is-open{display:flex}.lp-nav a{padding:12px}}\n', '@media(max-width:719px){\n  .lp-header{min-height:70px;gap:8px}\n  .landing .lp-brand{font-size:26px;line-height:32px}\n  .landing .lp-header-cta{min-width:0;min-height:44px;padding:10px 12px;font-size:12px}\n  .lp-nav{display:none}\n}\n'), ("  }\n  const menu = el('lp-menu-toggle');\n  const navigation = el('lp-navigation');\n  if (menu && navigation) {\n    const closeMenu = () => { menu.setAttribute('aria-expanded', 'false'); navigation.classList.remove('is-open'); };\n    menu.addEventListener('click', () => {\n      const open = menu.getAttribute('aria-expanded') !== 'true';\n      menu.setAttribute('aria-expanded', String(open));\n      navigation.classList.toggle('is-open', open);\n    });\n    navigation.addEventListener('click', (event) => { if (event.target.closest('a')) closeMenu(); });\n    document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && menu.getAttribute('aria-expanded') === 'true') { closeMenu(); menu.focus(); } });\n", '')]
HEATMAP_EDITS = [("    if(node.closest('#lp-flow-replay'))return'replay';if(node.closest('#lp-menu-toggle'))return'menu';return'area';\n", "    if(node.closest('#lp-flow-replay'))return'replay';\n    return'area';\n")]

from datetime import datetime, timezone
from pathlib import Path
import subprocess
import tempfile
import uuid

ACTIVE_INCLUDE = re.compile(r'^\s*include (/var/www/dishfinder-landing/[a-z0-9-]+)/locations\.conf;\s*$', re.M)


def nginx_diagnostics():
    print('--- Current server diagnostics (read-only) ---', flush=True)
    for command in (['systemctl', 'show', '-p', 'ActiveState', '-p', 'SubState', '-p', 'Result', 'nginx'],
                    ['ss', '-H', '-ltn', '( sport = :443 or sport = :8443 )'], ['nginx', '-t']):
        print(' '.join(command), flush=True)
        try:
            result = subprocess.run(command, capture_output=True, text=True, timeout=8)
            print((result.stdout + result.stderr).strip() or '(no output)', flush=True)
        except (OSError, subprocess.TimeoutExpired) as error:
            print(str(error), flush=True)


def check_header(document, expect_button):
    header = re.search(rb'<header\b[^>]*\bclass="lp-header lp-wrap"[^>]*>(.*?)</header>', document, re.S)
    if not header:
        raise RuntimeError('Cannot identify the public landing header.')
    markup = header[1]
    if (b'id="lp-menu-toggle"' in markup) != expect_button:
        raise RuntimeError('Unexpected mobile menu state.')
    for required in (b'data-messenger-picker', b'id="lp-navigation"', b'href="#features"',
                     b'href="#pricing"', b'href="#questions"', b'href="/recipes"'):
        if required not in markup:
            raise RuntimeError('Required header navigation or messenger action is missing.')


def apply_edits(data, edits):
    for before, after in edits:
        old = before.encode('utf-8')
        if not old or data.count(old) != 1:
            raise RuntimeError('Live source differs at a menu edit. No release was applied.')
        data = data.replace(old, after.encode('utf-8'), 1)
    return data


def prepare_package(current, package, live):
    if (current / 'public/index.html').read_bytes() != live:
        raise RuntimeError('Active release and public HTTPS response differ.')
    updated = apply_edits(live, DOCUMENT_EDITS)
    check_header(updated, False)
    shutil.copytree(current / 'public', package / 'public')
    (package / 'public/index.html').write_bytes(updated)
    heatmap = package / 'public/landing-heatmap.js'
    # Some earlier releases copied the external JS with Windows line endings.
    original = heatmap.read_bytes()
    line_end = b'\r\n' if b'\r\n' in original else b'\n'
    heatmap.write_bytes(apply_edits(original.replace(b'\r\n', b'\n'), HEATMAP_EDITS).replace(b'\n', line_end))
    script_hashes = ["'sha256-" + base64.b64encode(hashlib.sha256(script).digest()).decode() + "'"
                     for script in re.findall(br'<script>(.*?)</script>', updated, re.S)]
    (package / 'script-hashes.txt').write_text(' '.join(script_hashes))
    shutil.copyfile(current / 'entry.conf', package / 'landing-nginx.entry')
    locations = (current / 'locations.conf').read_text()
    if str(current / 'public/index.html') not in locations or str(current / 'entry.conf') not in locations:
        raise RuntimeError('Unexpected active Nginx locations.')
    locations = locations.replace(str(current / 'entry.conf'), '/etc/nginx/snippets/dishfinder-landing-entry.conf')
    locations = locations.replace(str(current) + '/', '/var/www/dishfinder-landing/current/')
    (package / 'landing-nginx.locations').write_text(locations)
    shutil.copyfile(current / 'hero-experiment-report.py', package / 'hero-experiment-report.py')
    return updated


def remove_mobile_menu():
    from types import SimpleNamespace
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        config = SITE.read_bytes()
        directories = ACTIVE_INCLUDE.findall(config.decode())
        if len(directories) != 1:
            raise RuntimeError('Cannot identify a unique active landing release.')
        current = Path(directories[0])
        live = (current / 'public/index.html').read_bytes()
        origin = select_origin(live)
        if b'id="lp-menu-toggle"' not in live:
            check_header(live, False)
            print('DONE: mobile menu already absent from https://dishfinder.ru/', flush=True)
            return
        check_header(live, True)
        name = 'mobile-menu-' + datetime.now(timezone.utc).strftime('%Y%m%d-%H%M%S') + '-' + uuid.uuid4().hex[:8]
        with tempfile.TemporaryDirectory(prefix='dishfinder-menu-') as tmp:
            package = Path(tmp)
            updated = prepare_package(current, package, live)
            print('Checking release in isolated Nginx...', flush=True)
            publish(SimpleNamespace(package=package, release=name+'-check', apply=False), origin=origin)
            if SITE.read_bytes() != config or read_origin(origin) != live:
                raise RuntimeError('Another release was published during checks. Please run again.')
            print('Publishing the checked release...', flush=True)
            publish(SimpleNamespace(package=package, release=name, apply=True), origin=origin)
            print('DONE: verified https://dishfinder.ru/ without the mobile menu.', flush=True)
            print('Release: ' + name, flush=True)


if __name__ == '__main__':
    try:
        remove_mobile_menu()
    except (RuntimeError, OSError, subprocess.SubprocessError, AssertionError, ValueError) as error:
        print(f'Publication could not be confirmed: {error}', flush=True)
        nginx_diagnostics()
        raise SystemExit(1)
