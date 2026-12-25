"""Install a static receipt path outside the replaceable family landing.
No upstream, application, cookies, credentials, query logging or writable handler.
"""
import fcntl
import os
from pathlib import Path
import subprocess
import tempfile
import time
import urllib.request
import secrets

site = Path("/etc/nginx/sites-available/dishfinder-test")
media = Path("/var/www/recipeboibot-night")
location = """    location ^~ /.well-known/recipeboibot-night/ {
        if ($request_method !~ ^(GET|HEAD)$) { return 405; }
        if ($uri !~ "^/\\.well-known/recipeboibot-night/[a-f0-9]{48}\\.txt$") { return 404; }
        alias /var/www/recipeboibot-night/;
        disable_symlinks on;
        autoindex off;
        access_log off;
        log_not_found off;
        etag off;
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options nosniff always;
        add_header X-Robots-Tag noindex always;
    }
"""
anchor = "    include /var/www/dishfinder-family/test/active.conf;"


def replace(data):
    with tempfile.NamedTemporaryFile(dir=site.parent, delete=False) as out:
        out.write(data)
    p = Path(out.name)
    p.chmod(0o644)
    os.replace(p, site)


def reload():
    subprocess.run(["nginx", "-t"], check=True, capture_output=True)
    subprocess.run(["systemctl", "reload", "nginx"], check=True, capture_output=True)


def main():
    with open("/run/lock/dishfinder-landing.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        original = site.read_bytes()
        if (site.is_symlink() or site.stat().st_uid or original.count(anchor.encode()) != 1
                or Path("/etc/nginx/sites-enabled/dishfinder-test").resolve() != site):
            raise SystemExit("test host changed")
        media.mkdir(mode=0o755, exist_ok=True)
        if media.is_symlink() or media.stat().st_uid or media.stat().st_mode & 0o022:
            raise SystemExit("receipt directory not private to root for writing")
        media.chmod(0o711)  # Traverse to a random receipt, no directory browsing.
        probe = media / (secrets.token_hex(24) + ".txt")
        probe.write_bytes(secrets.token_hex(32).encode())
        probe.chmod(0o644)
        changed = location.encode() not in original
        try:
            if changed:
                if b"recipeboibot-night" in original:
                    raise SystemExit("different location already present")
                backup = Path("/var/lib/recipeboibot-night/dishfinder-test.before")
                if not backup.exists():
                    with backup.open("xb") as f:
                        f.write(original)
                if backup.read_bytes() != original:
                    raise SystemExit("test configuration changed")
                replace(original.replace(anchor.encode(), (location+anchor).encode()))
                reload()
            for attempt in range(10):
                try:
                    with urllib.request.urlopen("https://test.dishfinder.ru/.well-known/recipeboibot-night/"+probe.name, timeout=5) as r:
                        if r.read(100) == probe.read_bytes() and r.headers.get("Cache-Control") == "no-store":
                            break
                except OSError:
                    pass
                time.sleep(.4)
            else:
                raise RuntimeError("no test receipt")
            with urllib.request.urlopen("https://test.dishfinder.ru/family-menu/", timeout=8) as r:
                if r.status != 200 or not r.headers.get("X-Family-Release"):
                    raise RuntimeError("test landing check failed")
            print("receipt and existing test landing verified")
        except Exception as exc:
            print("receipt test stage:", type(exc).__name__)
            if changed:
                replace(original)
                reload()
            raise SystemExit("receipt setup failed; previous test configuration restored")
        finally:
            probe.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
