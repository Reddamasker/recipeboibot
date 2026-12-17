"""Verify the standalone Nginx configs built by the two site publishers."""
import importlib
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

# These scripts import flock for their Linux CLI entry points. The config tests
# intercept nginx before it starts and also run on Windows development machines.
if sys.platform == 'win32':
    import types
    sys.modules.setdefault('fcntl', types.ModuleType('fcntl'))

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy'))
ports = importlib.import_module('publish-primary-port')
beget = importlib.import_module('publish-beget-http2')
landing = importlib.import_module('publish-landing-nginx')
technical = importlib.import_module('publish-technical-noindex')


class ProbeConfigured(Exception):
    pass


class NginxProbeTest(unittest.TestCase):
    def test_public_verify_requires_h2_for_each_tls_name_and_port(self):
        context = MagicMock()
        tls = context.wrap_socket.return_value.__enter__.return_value
        tls.selected_alpn_protocol.side_effect = ['h2', 'h2', 'h2', 'http/1.1']
        with patch.object(ports.ssl, 'create_default_context', return_value=context), \
                patch.object(ports.socket, 'create_connection') as connect, \
                patch.object(ports, 'verify') as routes:
            with self.assertRaisesRegex(RuntimeError, r'www\.dishfinder\.ru:8443'):
                ports.verify_public_site({443: 50001, 8443: 50002})
        routes.assert_not_called()
        context.set_alpn_protocols.assert_called_once_with(['h2', 'http/1.1'])
        self.assertEqual([call.args[0][1] for call in connect.call_args_list], [50001, 50001, 50002, 50002])
        self.assertEqual([call.kwargs['server_hostname'] for call in context.wrap_socket.call_args_list],
                         [ports.HOST, 'www.' + ports.HOST] * 2)

    def test_beget_rejects_an_unreviewed_proxy_before_installation(self):
        with tempfile.TemporaryDirectory() as name:
            site = Path(name) / 'dishfinder.ru'
            site.write_text('server {\n' + beget.LISTEN + '    return 307 https://other.invalid;\n}\n')
            with patch.object(ports, 'SITE', site), patch.object(Path, 'resolve', return_value=site), \
                    patch.object(ports, 'install') as install, patch.object(ports, 'stage') as stage:
                with self.assertRaisesRegex(RuntimeError, 'reviewed public proxy'):
                    beget.run(True)
                install.assert_not_called()
                stage.assert_not_called()

    def test_proxy_upgrade_preserves_https_and_rejects_unrelated_edits(self):
        import hashlib
        original = 'server {\n' + beget.OLD_HTTP + '}\nserver {\n' + beget.LISTEN + '}\n'
        with patch.object(beget, 'ORIGINAL', hashlib.sha256(original.encode()).hexdigest()):
            after = beget.build_candidate(original.encode())
            self.assertIn(beget.LANDING_HTTP, after)
            self.assertEqual(after.count('http2 on;'), 1)
            self.assertEqual(beget.build_candidate(after.encode()), after)
            self.assertEqual(beget.build_candidate(after.replace(beget.LANDING_HTTP, beget.OLD_HTTP).encode()), after)
            with self.assertRaises(RuntimeError):
                beget.build_candidate((after + '# unexpected').encode())

    def test_http2_on_both_shared_and_split_tls_servers(self):
        template = Path(ports.__file__).with_name('dishfinder-local.conf').read_text()
        old = template.replace('    http2 on;\n', '')
        self.assertEqual(ports.build_candidate(old), template)
        self.assertEqual(ports.build_candidate(template), template)
        prefix, apex = old.rsplit('server {\n', 1)
        split = ('# preserve release order\n' + prefix + 'server {\n' +
                 apex.replace('    listen 8443 ssl;\n', '') + '\nserver {\n' +
                 apex[apex.index('    listen 8443 ssl;'):].replace('    server_name dishfinder.ru;',
                      '    http2 on;\n    server_name dishfinder.ru;'))
        result = ports.build_candidate(split)
        self.assertEqual(result.count('    http2 on;'), 3)
        self.assertEqual(result.replace('    http2 on;\n', ''), split.replace('    http2 on;\n', ''))
        self.assertEqual(ports.build_candidate(result), result)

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
