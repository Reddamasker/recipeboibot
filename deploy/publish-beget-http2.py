"""Enable HTTP/2 on the existing temporary Beget proxy, leaving forwarding intact."""
import argparse
import fcntl
import hashlib
from importlib import import_module
from pathlib import Path
import tempfile
import time

web = import_module('publish-primary-port')
ORIGINAL = 'e3658dc9143c8c1a48bdce03b3a489c5907262fb43dfac8950745de3c897c2f4'
LISTEN = '    listen 443 ssl; listen 8443 ssl; listen [::]:443 ssl;\n'


def verify(ports):
    web.verify_h2(ports)
    for port in (443, 8443):
        for path, code, marker in [
            ('/', 200, b'id="landing"'), ('/app', 200, b'telegram-entry'),
            ('/my-recipes/', 200, b'</html>'), ('/my-recipes/menu/', 200, b'</html>'),
            ('/my-recipes/week/', 200, b'</html>'), ('/api/max/webhook', 405, b''),
            ('/api/me', 401, b''),
        ]:
            status, _, body = web.exchange(ports, port, path)
            if status != code or marker not in body:
                raise RuntimeError(f'{port} {path}: unexpected response {status}')
        status, headers, _ = web.exchange(ports, port, '/?check=1', host='www.' + web.HOST)
        base = web.STANDARD if port == 443 else web.ALTERNATE
        if status != 307 or headers['Location'] != base + '/?check=1':
            raise RuntimeError('Unexpected www redirect')


def run(apply):
    before = web.SITE.read_bytes()
    if Path('/etc/nginx/sites-enabled/dishfinder.ru').resolve(strict=True) != web.SITE:
        raise RuntimeError('Unexpected active site')
    if hashlib.sha256(before).hexdigest() != ORIGINAL:
        if hashlib.sha256(before.replace(b'    http2 on;\n', b'')).hexdigest() == ORIGINAL:
            verify(web.PORTS)
            return
        raise RuntimeError('Expected the reviewed Beget proxy to Timeweb')
    candidate = before.decode().replace(LISTEN, LISTEN + '    http2 on;\n')
    # Split the one-line listeners for the isolated publisher. Its temporary
    # port for 8443 is substituted in the map as well as in the listener.
    stage = candidate.replace('; listen ', ';\n    listen ')
    stage = ('map $server_port $origin_url {\n    default https://89.223.123.75:443;\n'
             '    8443 https://89.223.123.75:8443;\n}\n' +
             stage.replace('proxy_pass https://89.223.123.75:$server_port;', 'proxy_pass $origin_url;'))
    with tempfile.TemporaryDirectory(prefix='dishfinder-beget-probe-') as name:
        web.stage(stage, Path(name), verify)
    print('Isolated Beget HTTPS and origin checks passed.', flush=True)
    if not apply:
        return
    if before != web.SITE.read_bytes():
        raise RuntimeError('Site changed during verification')
    backup = Path(tempfile.mkdtemp(prefix='dishfinder-beget-h2-', dir='/root')) / 'previous-site.conf'
    backup.write_bytes(before)
    print('Backup:', backup, flush=True)
    try:
        web.install(candidate.encode())
        web.reload_nginx()
        for attempt in range(10):
            try:
                verify(web.PORTS)
                break
            except (OSError, RuntimeError):
                if attempt == 9:
                    raise
                time.sleep(0.3)
    except BaseException:
        web.install(before)
        web.reload_nginx()
        raise
    print('Verified active Beget site with HTTP/2 and original forwarding.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--check', action='store_true')
    mode.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with open('/run/lock/dishfinder-landing.lock', 'a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        run(args.apply)
