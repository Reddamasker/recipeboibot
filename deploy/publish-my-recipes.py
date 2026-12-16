"""Add an isolated /my-recipes/ page to both existing HTTPS listeners."""
import argparse
import fcntl
import importlib
import re
import subprocess
import tempfile
import time
from pathlib import Path

site = importlib.import_module('publish-landing-nginx')
PREFIX = '/my-recipes/'
FILES = {'index.html', 'page.css', 'page.js', 'metrics.js', 'landing-metrika.js',
         'landing-heatmap.js', 'heatmap-preview.html',
         'landing-metricool.js', 'collection.webp', 'list.webp', 'menu.webp',
         'display.woff2', 'semibold.woff2', 'notes.woff2', 'fonts-OFL.txt'}
INCLUDE = r'^    include (/var/www/dishfinder-landing/[a-zA-Z0-9-]+)/locations\.conf;\n'
EXTRA = r'^    include /var/www/dishfinder-landing/my-recipes-[a-z0-9-]+/my-recipes\.conf;\n'


def locations(release, active):
    return f'''location = /my-recipes {{
    absolute_redirect off;
    return 307 /my-recipes/$is_args$args;
}}
location = /my-recipes/ {{ rewrite ^ /_dishfinder_my_recipes/index.html last; }}
location = /_dishfinder_my_recipes/index.html {{
    internal;
    alias {release}/public/index.html;
    default_type text/html;
    charset utf-8;
    include {active}/headers.conf;
    add_header Cache-Control "no-store" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    etag off;
    if_modified_since off;
    mirror /_dishfinder_landing/count;
    mirror_request_body off;
}}
location ^~ /my-recipes/ {{
    alias {release}/public/;
    add_header Cache-Control "no-cache" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Robots-Tag "noindex, nofollow" always;
}}
location = /my-recipes/index.html {{
    absolute_redirect off;
    return 307 /my-recipes/$is_args$args;
}}
'''


def verify_variant(port, files):
    for query in ['', '?utm_source=ya&campaign=ya-my-recipes-202612&campaign_id=717607138&yclid=123']:
        status, headers, body = site.request(port, PREFIX + query)
        assert status == 200 and body == files['index.html']
        assert 'noindex' in headers['x-robots-tag'] and headers['cache-control'] == 'no-store'
        assert 'text/html' in headers['content-type'] and headers['content-security-policy']
    for name in FILES - {'index.html'}:
        status, headers, body = site.request(port, PREFIX + name)
        assert status == 200 and body == files[name], name
        mime = {'js': 'javascript', 'css': 'text/css', 'webp': 'image/webp', 'html': 'text/html',
                'woff2': 'font/woff2', 'txt': 'text/plain'}[name.split('.')[-1]]
        assert mime in headers['content-type'], name
    for route in [PREFIX[:-1], PREFIX + 'index.html']:
        status, headers, _ = site.request(port, route + '?utm_content=check')
        assert status == 307 and headers['location'] == PREFIX + '?utm_content=check'
    assert site.request(port, PREFIX + 'previous-site.conf')[0] == 404


def verify_tls(document, files):
    site.verify_public_documents(document)
    for port in (443, 8443):
        for name, expected in files.items():
            url = f'https://{site.HOST}:{port}{PREFIX}' + ('' if name == 'index.html' else name)
            for _ in range(10):
                answer = subprocess.run(['curl', '-fsS', '--max-time', '4', '--noproxy', '*',
                                         '--resolve', f'{site.HOST}:{port}:127.0.0.1',
                                         '-A', site.PROBE, url], stdout=subprocess.PIPE)
                if answer.returncode == 0 and answer.stdout == expected:
                    break
                time.sleep(0.3)
            else:
                raise RuntimeError(f'HTTPS mismatch on {url}')


def publish(package, release, apply):
    previous = site.SITE.read_bytes()
    config = previous.decode()
    matches = re.findall(INCLUDE, config, re.M)
    if len(matches) != 2 or len(set(matches)) != 1:
        raise RuntimeError('Expected the same active landing on two HTTPS listeners')
    active = Path(matches[0])
    document = (active / 'public/index.html').read_bytes()
    counter = re.search(br'name="yandex-metrika-counter" content="(\d+)"', document)
    if set(p.name for p in package.iterdir()) != FILES:
        raise RuntimeError('Unexpected file set')
    files = {name: (package / name).read_bytes() for name in FILES}
    assert counter and counter[0] in files['index.html']
    assert files['index.html'] != document and b'noindex' in files['index.html']
    assert b'/my-recipes/page.js' in files['index.html']
    assert b'/my-recipes/landing-heatmap.js' in files['metrics.js']
    assert b'<script' not in files['heatmap-preview.html'] and b"script-src 'none'" in files['heatmap-preview.html']
    config = re.sub(EXTRA, '', config, flags=re.M)
    if PREFIX in config or PREFIX in (active / 'locations.conf').read_text():
        raise RuntimeError('Route ownership changed')
    release.mkdir(exist_ok=False)
    release.chmod(0o755)
    public = release / 'public'
    public.mkdir()
    public.chmod(0o755)
    for name, data in files.items():
        (public / name).write_bytes(data)
        (public / name).chmod(0o644)
    (release / 'my-recipes.conf').write_text(locations(release, active))
    include = f'    include {release}/my-recipes.conf;\n'
    candidate = re.sub(INCLUDE, lambda match: include + match[0], config, flags=re.M)
    measurement = re.search(r'^# BEGIN dishfinder hero measurement\n.*?^# END dishfinder hero measurement\n',
                            config, re.M | re.S)[0]
    tail = candidate[candidate.index(include):].split('\n}\n', 1)[0] + '\n}\n'
    site.verify_staging(measurement, tail, document, lambda port: verify_variant(port, files))
    print('Isolated Nginx checks passed for the new URL, homepage, campaigns and Mini App.', flush=True)
    if not apply:
        return
    if site.SITE.read_bytes() != previous:
        raise RuntimeError('Active site changed during staging')
    backup = release / 'previous-site.conf'
    backup.touch(mode=0o600, exist_ok=False)
    backup.write_bytes(previous)
    try:
        site.atomic_site(candidate.encode())
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        verify_tls(document, files)
    except BaseException:
        site.atomic_site(previous)
        subprocess.run(['nginx', '-t'], check=True)
        subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
        raise
    print('Published on 443 and 8443. Previous config:', backup)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('package', type=Path)
    parser.add_argument('release', type=lambda s: s if re.fullmatch(r'[a-z0-9-]+', s) else parser.error('release ID'))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.apply:
            publish(args.package, site.BASE / ('my-recipes-' + args.release), True)
        else:
            with tempfile.TemporaryDirectory(dir=site.BASE, prefix='probe-') as name:
                Path(name).chmod(0o711)
                publish(args.package, Path(name) / 'candidate', False)
