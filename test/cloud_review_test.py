"""The production SSH wrapper never executes a user-supplied query or program."""
import importlib
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
release = importlib.import_module('cloud-review')


class ReviewTest(unittest.TestCase):
    def test_only_installed_program(self):
        with tempfile.TemporaryDirectory() as name, patch.object(release, 'TOOLS', Path(name)):
            program = Path(name) / 'deploy/daily-review.mjs'
            program.parent.mkdir()
            program.write_bytes(b'installed')
            for contour, container, platform in [('production', 'recipeboibot', 'telegram'),
                                                 ('max', 'recipeboibot-max', 'max')]:
                def check(argv, **kwargs):
                    self.assertEqual(argv, ['docker', 'exec', '-i', '-w', '/app', container,
                                            'node', '--input-type=module', '-', platform])
                    self.assertEqual(kwargs['stdin'].read(), b'installed')
                    self.assertTrue(kwargs['check'])
                with patch.object(sys, 'argv', ['entry', 'review ' + contour]), \
                     patch.object(release.subprocess, 'run', side_effect=check) as run:
                    release.main()
                    run.assert_called_once()

    def test_rejects_other_arguments(self):
        for verb in ['apply production ' + '0'*40, 'check max', 'review test', 'review', 'review production extra', 'review max\n', 'review max; id']:
            with patch.object(sys, 'argv', ['entry', verb]), self.assertRaises(ValueError):
                release.main()


if __name__ == '__main__':
    unittest.main()
