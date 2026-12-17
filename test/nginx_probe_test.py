"""Verify the standalone Nginx configs built by the two site publishers."""
import importlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

# These scripts import flock for their Linux CLI entry points. The config tests
# intercept nginx before it starts and also run on Windows development machines.
if sys.platform == 'win32':
    import types
    sys.modules.setdefault('fcntl', types.ModuleType('fcntl'))

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
ports = importlib.import_module('publish-primary-port')
landing = importlib.import_module('publish-landing-nginx')
technical = importlib.import_module('publish-technical-noindex')


class ProbeConfigured(Exception):
    pass


class NginxProbeTest(unittest.TestCase):
    def test_technical_vhosts_only_add_noindex_and_reject_unrelated_changes(self):
        self.assertEqual(len(technical.SITES), 4)
        for host, filename in technical.SITES.values():
            with self.subTest(host=host):
                self.assertNotIn(host, ('dishfinder.ru', 'www.dishfinder.ru'))
                template = Path(technical.__file__).with_name(filename).read_text()
                before = template.replace(technical.HEADER, '').encode()
                after = technical.candidate(host, template, before)
                self.assertEqual(after.count(b'add_header X-Robots-Tag noindex always;'), 2)
                self.assertEqual(technical.candidate(host, template, after), after)
                with self.assertRaises(ValueError):
                    technical.candidate(host, template, before.replace(b'127.0.0.1:', b'127.0.0.2:'))
                with self.assertRaises(ValueError):
                    technical.candidate('dishfinder.ru', template, before)

    def test_noindex_verification_distinguishes_public_and_campaign_pages(self):
        def exchange(ports, port, path):
            return 200, {'X-Robots-Tag': 'noindex, nofollow'} if path == '/my-recipes/' else {}, b'html'

        with patch.object(technical, 'verify'), patch.object(ports, 'exchange', side_effect=exchange):
            technical.verify_live()
        for headers in ({}, {'X-Robots-Tag': 'noindex'}):
            with patch.object(technical, 'verify'), patch.object(ports, 'exchange', return_value=(200, headers, b'html')):
                with self.assertRaises(RuntimeError):
                    technical.verify_live()

    def check_config(self, invoke):
        def capture(argv, *, check):
            self.assertEqual(list(argv[:3]), ['nginx', '-t', '-c'])
            self.assertTrue(check)
            path = Path(argv[3])
            content = path.read_text()
            self.assertIn('user www-data;', content)
            pid = Path(re.search(r'^pid ([^;]+);', content, re.M)[1])
            self.assertEqual(pid.parent, path.parent)
            buffers = re.findall(r'^(\w+)_temp_path ([^;]+);', content, re.M)
            self.assertCountEqual([kind for kind, _ in buffers],
                                  ['client_body', 'proxy', 'fastcgi', 'uwsgi', 'scgi'])
            for kind, directory in buffers:
                self.assertEqual(Path(directory), path.parent / kind)
            if sys.platform != 'win32':
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(path.parent.stat().st_mode & 0o777, 0o711)
            raise ProbeConfigured()

        with patch.object(subprocess, 'run', side_effect=capture):
            with self.assertRaises(ProbeConfigured):
                invoke()

    def test_primary_and_timeweb_ingress(self):
        with tempfile.TemporaryDirectory() as name:
            self.check_config(lambda: ports.stage('server {\n    listen 80;\n}', Path(name)))

    def test_landing(self):
        self.check_config(lambda: landing.verify_staging('', '}\n', b'document'))


if __name__ == '__main__':
    unittest.main()
