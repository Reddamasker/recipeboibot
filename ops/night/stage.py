"""Send one reviewed package over the existing workstation SSH connection.

Usage: python stage.py FOLDER [ssh connection flags...] target
Never upload ssh keys, working copies or customer data. Initial staging fails
closed on existing directory. Refreshing a runner requires a new rehearsal.
"""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import tempfile


def main():
    folder = Path(sys.argv[1])
    plan = json.loads((folder / "plan.json").read_bytes())
    role = plan["kind"]
    date = plan["date"]
    if not re.fullmatch(r"20\d\d-\d\d-\d\d", date) or role not in ("release", "watch") or folder.name != role:
        raise ValueError("wrong slot")
    dest = f"/var/lib/recipeboibot-night/{date}/{role}"
    names = list(plan["files"]) + ["plan.json"]
    if role == "release":
        names.append("release.tgz")
    if role == "watch" and set(names) != {"night.py", "install.py", "operator-route-monitor.mjs", "plan.json"}:
        raise ValueError("unexpected observer package")
    for name in names:
        if not re.fullmatch("[a-z.-]+", name) or (folder / name).is_symlink():
            raise ValueError("unexpected member " + name)
    cmd = ["ssh", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=10", *sys.argv[2:]]
    if subprocess.check_output(cmd+["sudo -n id -u"]).strip() != b"0":
        raise RuntimeError("no access")
    if role == "release":
        # Prepare independent copies before the upload. A missing vault must
        # neither discard server originals nor prevent the normal preflight.
        try:
            sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
            from archive_releases import archive
            archive(cmd)
        except Exception as error:
            print("Release archiving incomplete. Unverified payloads stay on the host.",
                  type(error).__name__, file=sys.stderr)
    with tempfile.TemporaryFile(dir=folder.parent) as tmp:
        with tarfile.open(fileobj=tmp, mode="w") as tar:
            for name in names:
                tar.add(folder/name, arcname=name, recursive=False)
        tmp.seek(0)
        fingerprint = hashlib.file_digest(tmp, "sha256").hexdigest()
        tmp.seek(0)
        # Verify the full stream before extraction, including the runner.
        script = f"""set -eu
umask 077
mkdir -p /var/lib/recipeboibot-night/{date}
mkdir {dest}
cd {dest}
cat > inputs.tar
echo "{fingerprint}  inputs.tar" | sha256sum --check --status
tar --no-same-owner --no-same-permissions -xf inputs.tar
unlink inputs.tar
echo verified-{role}
"""
        subprocess.run(cmd+["sudo -n sh -c '" + script + "'"], check=True, stdin=tmp, timeout=360)


if __name__ == "__main__":
    main()
