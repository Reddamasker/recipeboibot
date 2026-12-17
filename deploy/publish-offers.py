"""Isolated supplement to publish-my-recipes.py, with the same lock, probe and rollback."""
import argparse
import fcntl
import importlib
from pathlib import Path
import re
import subprocess
import tempfile
import time

base = importlib.import_module('publish-my-recipes')
site = base.site
pages = ('video', 'collection', 'menu', 'week')
html = {name+'.html' for name in pages}
assets = set('''apple-charlotte-kefir.jpg baked-syrniki.jpg beef-peppers.jpg buckwheat-mushroom.jpg
chicken-rice.jpg cinnamon-rolls.jpg demo.mp4 display.woff2 egg-salad.jpg fonts-OFL.txt inter-OFL.txt
inter.woff2 it-lasagna-mince.jpg jp-salmon-teriyaki.jpg landing-metricool.js landing-metrika.js
lobster-OFL.txt lobster.woff2 max-white.svg metrics.js notes.woff2 page.css page.js pasta-tomato.jpg
pork-cabbage.jpg recipe-bot-avatar-v3.webp saved.png semibold.woff2 telegram.svg'''.split())
anchor = base.EXTRA
extra = r'^    include /var/www/dishfinder-landing/offers-[a-z0-9-]+/offers\.conf;\n'
shared = '/my-recipes/offer-assets/'


def locations(release, active):
    data = f'''location ^~ {shared} {{
    alias {release}/assets/;
    add_header Cache-Control "no-cache" always;
    add_header X-Content-Type-Options nosniff always;
    add_header X-Robots-Tag "noindex, nofollow" always;
}}
'''
    for name in pages:
        path = f'/my-recipes/{name}'
        data += f'''location = {path} {{
    absolute_redirect off;
    return 307 {path}/$is_args$args;
}}
location = {path}/ {{ rewrite ^ /_dishfinder_offer_{name}.html last; }}
location = /_dishfinder_offer_{name}.html {{
    internal;
    alias {release}/{name}.html;
    default_type text/html;
    charset utf-8;
    include {active}/headers.conf;
    add_header Cache-Control "no-store" always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    if_modified_since off;
    etag off;
    mirror /_dishfinder_landing/count;
    mirror_request_body off;
}}
'''
    return data


def publish(package, release, apply):
    previous = site.SITE.read_bytes()
    config = re.sub(extra, '', previous.decode(), flags=re.M)
    origins = re.findall(base.INCLUDE, config, re.M)
    parents = re.findall(anchor, config, re.M)
    if len(origins) != 2 or len(set(origins)) != 1 or len(parents) != 2 or len(set(parents)) != 1:
        raise RuntimeError('Expected identical main and collection routes on both listeners')
    active = Path(origins[0])
    parent = Path(parents[0].strip().split()[1].rstrip(';')).parent
    original = (parent / 'public/index.html').read_bytes()
    home = (active / 'public/index.html').read_bytes()
    counter = re.search(br'name="yandex-metrika-counter" content="(\d+)"', home)[0]
    if set(x.name for x in package.iterdir()) != assets | html:
        raise RuntimeError('Unexpected file set')
    files = {f:(package / f).read_bytes() for f in assets | html}
    for name in pages:
        body = files[name+'.html']
        assert counter in body and ('data-offer="'+name+'"').encode() in body
        assert b'/my-recipes/offer-assets/metrics.js' in body and b'noindex' in body
    assert b'/api/landing/view' in files['metrics.js'] and b'clickmap:true' in files['landing-metrika.js']
    release.mkdir(mode=0o755)
    (release / 'assets').mkdir(mode=0o755)
    for name, data in files.items():
        dest = (release if name in html else release / 'assets') / name
        dest.write_bytes(data)
        dest.chmod(0o644)
    conf = release / 'offers.conf'
    conf.write_text(locations(release,active))
    include = f'    include {conf};\n'
    candidate = re.sub(anchor, lambda m:include + m[0], config, flags=re.M)
    measurement = re.search(r'^# BEGIN dishfinder hero measurement\n.*?^# END dishfinder hero measurement\n',config,re.M|re.S)[0]
    tail = candidate[candidate.index(include):].split('\n}\n',1)[0]+'\n}\n'
    routes = {shared+k:files[k] for k in assets}
    routes.update({f'/my-recipes/{name}/':files[name+'.html'] for name in pages})
    routes['/my-recipes/'] = original

    def verify(port):
        for route, data in routes.items():
            status, headers, body = site.request(port,route)
            assert status == 200 and data == body, route
            if route.endswith('/'):
                assert 'no-store' in headers['cache-control'] and 'noindex' in headers['x-robots-tag']
                assert headers['content-security-policy'] and 'text/html' in headers['content-type']
            if route.endswith('.mp4'):
                assert 'video/mp4' in headers['content-type']
        for name in pages:
            path = '/my-recipes/'+name
            term = {'week':'menu-ready-search','menu':'menu-planner-search'}.get(name,'offer-'+name)
            query = '?campaign=ya-my-recipes-202612&utm_term='+term+'&campaign_id=717607138'
            status, hdr, _ = site.request(port,path+query)
            assert status == 307 and hdr['location'] == path+'/'+query
            assert site.request(port,path+'/'+query)[2] == files[name+'.html']
            assert site.request(port,'/_dishfinder_offer_'+name+'.html')[0] == 404
        assert site.request(port,shared+'previous-site.conf')[0] == 404
    site.verify_staging(measurement,tail,home,verify)
    print('Staging verified: homepage, Mini App, original page, all offers and all assets',flush=True)
    if not apply:
        return
    if site.SITE.read_bytes() != previous:
        raise RuntimeError('Active site changed during staging')
    backup = release / 'previous-site.conf'
    backup.touch(mode=0o600,exist_ok=False)
    backup.write_bytes(previous)

    def switch(data):
        site.atomic_site(data)
        subprocess.run(['nginx','-t'],check=True)
        subprocess.run(['systemctl','reload','nginx'],check=True)
    try:
        switch(candidate.encode())
        site.verify_public_documents(home)
        for port in (443,8443):
            for route, expected in routes.items():
                for _ in range(10):
                    r = subprocess.run(['curl','-fsS','--max-time','8','--noproxy','*','--resolve',
                                        f'{site.HOST}:{port}:127.0.0.1','-A',site.PROBE,
                                        f'https://{site.HOST}:{port}{route}'],stdout=subprocess.PIPE)
                    if r.returncode == 0 and r.stdout == expected:
                        break
                    time.sleep(.3)
                else:
                    raise RuntimeError(f'TLS mismatch {port} {route}')
    except BaseException:
        switch(previous)
        raise
    print('Published on 443 and 8443. Backup:', backup)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('package',type=Path)
    parser.add_argument('release',type=lambda s:s if re.fullmatch('[a-z0-9-]+',s) else parser.error('release ID'))
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check',action='store_true')
    mode.add_argument('--apply',action='store_true')
    args=parser.parse_args()
    with open('/run/lock/dishfinder-landing.lock','a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if args.apply:
            publish(args.package,site.BASE / ('offers-'+args.release),True)
        else:
            with tempfile.TemporaryDirectory(dir=site.BASE,prefix='probe-') as name:
                Path(name).chmod(0o711)
                publish(args.package,Path(name)/'candidate',False)
