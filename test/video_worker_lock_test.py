import os
from pathlib import Path
import runpy
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

worker = runpy.run_path("deploy/video-worker.py")
prepare = worker["prepare_lock"]


class VideoWorkerLock(unittest.TestCase):
    def test_strict_umask_and_existing_private_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "worker"
            slot = folder / "slot"
            previous = os.umask(0o077)
            try:
                prepare(folder)
                inode = slot.stat().st_ino
                if os.name == "posix":
                    self.assertEqual(stat.S_IMODE(folder.stat().st_mode), 0o755)
                    self.assertEqual(stat.S_IMODE(slot.stat().st_mode), 0o644)
                folder.chmod(0o700)
                slot.chmod(0o600)
                with patch.object(Path, "chmod", autospec=True, side_effect=Path.chmod) as chmod:
                    prepare(folder)
                    chmod.assert_any_call(folder, 0o755)
                    chmod.assert_any_call(slot, 0o644)
                self.assertEqual(slot.stat().st_ino, inode)
            finally:
                os.umask(previous)

    @unittest.skipUnless(os.name == "posix", "Linux worker mount")
    def test_worker_probe_accepts_contention_but_rejects_open_failure(self):
        import fcntl
        import shlex
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp) / "worker"
            prepare(folder)
            slot = folder / "slot"
            command = worker["LOCK_PROBE"].replace("/var/lock/recipe-import/slot", shlex.quote(str(slot)))
            def probe():
                return subprocess.run(["sh", "-c", command], capture_output=True).returncode
            self.assertEqual(probe(), 0)
            with slot.open("rb") as handle:
                fcntl.flock(handle, fcntl.LOCK_EX)
                prepare(folder)
                self.assertEqual(probe(), 0)
                self.assertEqual(subprocess.run(["flock", "-n", "-E", "75", str(slot), "true"]).returncode, 75)
            slot.unlink()
            slot.symlink_to(folder / "missing" / "slot")
            self.assertNotEqual(probe(), 0)
            with self.assertRaises(RuntimeError):
                prepare(folder)


if __name__ == "__main__":
    unittest.main()
