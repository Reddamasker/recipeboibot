"""Verify the attested MAX inbox without printing account IDs or secrets."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

KEYS = ('MAX_ANALYTICS_OWNER_ID', 'MAX_TEST_RESET_USER_ID', 'WEB_LOGIN_OWNER_MAX_ID')
DEST = 'MAX_FEEDBACK_USER_ID'


def verify(source, receipt):
    observed = {}
    for line in source.splitlines():
        match = re.fullmatch(r'\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*', line)
        if not match or match[1] not in (*KEYS, DEST):
            continue
        key, value = match.groups()
        if key in observed:
            raise ValueError('Duplicate MAX setting')
        if len(value) >= 2 and value[0] in ('"', "'") and value[-1] == value[0]:
            value = value[1:-1]
        observed[key] = value
    owner = observed.get(KEYS[0], '')
    if not re.fullmatch(r'[1-9][0-9]{0,19}', owner) or any(observed.get(key) != owner for key in KEYS):
        raise ValueError('Owner assignments do not match')
    expected = hashlib.sha256(('verified-support-v1/' + owner).encode()).hexdigest()
    if expected != receipt or observed.get(DEST, owner) != owner:
        raise ValueError('MAX recipient mismatch')
    return '' if DEST in observed else DEST + '=' + owner + '\n'


def main():
    if sys.argv[1:] not in (['--check'], ['--apply']):
        raise SystemExit('Expected --check or --apply')
    root = Path('/opt/recipeboibot-max')
    target = root / '.env.local'
    if target.is_symlink() or not target.is_file():
        raise SystemExit('Environment file unavailable')
    original = target.read_bytes()
    receipt = os.environ.get('MAX_SUPPORT_EXPECTED', '')
    addition = verify(original.decode(), receipt)
    # Recheck the live owner and the single allowed account during the rollout.
    probe = """
      const {DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
      const e=process.env,id=e.MAX_ANALYTICS_OWNER_ID;
      if(!id||id!==e.MAX_TEST_RESET_USER_ID||id!==e.WEB_LOGIN_OWNER_MAX_ID||e.BOT_PLATFORM!=='max'||
        e.MAX_BOT_USERNAME!=='id500912857935_bot'||(e.MAX_FEEDBACK_USER_ID&&e.MAX_FEEDBACK_USER_ID!==id))process.exit(1);
      const db=new DatabaseSync(e.DATABASE_PATH,{readOnly:true});
      if(db.prepare('SELECT COUNT(*) AS n FROM users WHERE telegram_id=? AND is_allowed=1').get('max:'+id).n!==1)process.exit(1);
      process.stdout.write(createHash('sha256').update('verified-support-v1/'+id).digest('hex'));
    """
    current = subprocess.check_output(['docker','exec','recipeboibot-max','node','--no-warnings','-e',probe],
                                      text=True, timeout=15, stderr=subprocess.DEVNULL)
    if receipt != current:
        raise SystemExit('Receipt does not match the live recipient')
    if sys.argv[1] == '--check' or not addition:
        print('MAX support destination verified')
        return
    if subprocess.check_output(['date','+%H'], env={**os.environ,'TZ':'Europe/Moscow'}, text=True).strip() not in ('03','04'):
        raise SystemExit('Outside release window')
    with tempfile.NamedTemporaryFile(dir=root, delete=False) as candidate:
        try:
            candidate.write(original + (b'' if original.endswith(b'\n') else b'\n') + addition.encode())
            candidate.flush()
            os.fsync(candidate.fileno())
            if target.read_bytes() != original:
                raise SystemExit('Environment changed during release')
            os.replace(candidate.name, target)
        finally:
            Path(candidate.name).unlink(missing_ok=True)
    print('MAX support destination configured')


if __name__ == '__main__':
    main()
