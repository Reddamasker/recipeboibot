"""Run with python -B deploy/check-family-landing.py. No Nginx or SSH needed."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('family', Path(__file__).with_name('family-landing.py'))
family = importlib.util.module_from_spec(spec)
spec.loader.exec_module(family)


class Publisher(unittest.TestCase):
    def test_patch_preserves_other_locations_and_line_endings(self):
        for newline in (b'\r\n', b'\n'):
            data = newline.join([b'    location /app {}', b'    location / {',
                                 b'        proxy_pass http://127.0.0.1:3087;', b'    }', b'']) * 2
            result = family.patched(data, 3087, 2, '/tmp/example')
            self.assertEqual(family.patched(result, 3087, 2, '/tmp/example'), result)
            self.assertEqual(result.replace(b'    include /tmp/example;' + newline, b''), data)
            with self.assertRaises(RuntimeError):
                family.patched(result, 3088, 2, '/tmp/example')

    def test_only_reviewed_live_card_filter_is_preserved(self):
        filters = (b'        proxy_set_header Accept-Encoding $dishfinder_recipe_encoding;\n'
                   b'        sub_filter ".rc-card .um-ingredient:active{background:#f6eaf0}" '
                   b'".rc-card .um-ingredient:active{background:#f6eaf0}.rc-card .um-ingredient{display:none!important}'
                   b'.rc-card .rc-ingredient-list:has(.um-ingredient-line){margin-top:35px;gap:15px}'
                   b'.rc-card .um-ingredient-line{display:block;padding:0}'
                   b'.rc-card .um-ingredient-line+.um-ingredient-line{border:0}";\n')
        line = b'    include /tmp/live;\n'
        block = line + b'    location / {\n' + filters + b'        proxy_pass http://127.0.0.1:3087;\n    }\n'
        data = block * 2
        self.assertEqual(family.patched(data, 3087, 2, '/tmp/live'), data)
        for other in (data.replace(b'35px', b'36px'), data.replace(line, b'', 1),
                      data.replace(filters, b'', 1), data.replace(b'3087', b'3088', 1)):
            with self.assertRaises(RuntimeError):
                family.patched(other, 3087, 2, '/tmp/live')

    def test_contract(self):
        text = '<p>Copy</p><button id="quiz" data-start-quiz>Start</button>'
        self.assertEqual(family.Contract(text).items, family.Contract(text.replace('Copy', 'New')).items)
        self.assertNotEqual(family.Contract(text).items, family.Contract(text.replace('quiz', 'pay')).items)
        with self.assertRaises(RuntimeError):
            family.Contract('<button onclick="a()">Start</button>')

    def test_failed_checks_restore_every_changed_file(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(family, 'STATE', Path(tmp)), \
                patch.object(family, 'reload_nginx') as reload, patch.object(family.time, 'sleep'):
            old, new = Path(tmp)/'old', Path(tmp)/'new'
            old.write_bytes(b'old')

            def fail():
                self.assertEqual(old.read_bytes(), b'changed')
                raise RuntimeError('postflight')

            with self.assertRaisesRegex(RuntimeError, 'postflight'):
                family.switch('test', {old:b'changed', new:b'new'}, fail)
            self.assertFalse(new.exists())
            self.assertEqual(old.read_bytes(), b'old')
            self.assertEqual(reload.call_count, 2)

    def test_changed_or_disabled_backend_deactivates_stale_page(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(family, 'WEB', Path(tmp)), \
                patch.object(family, 'STATE', Path(tmp)), patch.object(family, 'lock'), \
                patch.object(family, 'request') as request, patch.object(family, 'switch') as switch:
            root = Path(tmp)/'test'
            folder = root/'releases'/('a'*24)
            folder.mkdir(parents=True)
            (root/'active.conf').write_text(f'include {root}/releases/{folder.name}/route.conf;\n')
            (folder/'manifest.json').write_text(family.json.dumps({'backend':family.sha(b'expected')}))
            request.return_value = (200, {}, b'expected')
            family.guard('test')
            switch.assert_not_called()
            for code in (200, 404):
                request.return_value = (code, {}, b'changed')
                family.guard('test')
                self.assertEqual(switch.call_args.args[1][root/'active.conf'], b'')
            self.assertEqual(switch.call_count, 2)


if __name__ == '__main__':
    unittest.main()
