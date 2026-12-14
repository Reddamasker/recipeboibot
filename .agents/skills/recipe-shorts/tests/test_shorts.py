"""Offline checks for the portable skill. No media or external accounts needed."""
import json
from pathlib import Path
import re
import subprocess as sp
import sys
import tempfile
import unittest
import wave

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import shorts
from graphics import Caption


class RecipeShorts(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)

    def test_reference_plan(self):
        doc = (ROOT / "references/editing.md").read_text(encoding="utf-8")
        data = json.loads(re.search(r"```json\n(.*?)\n```", doc, re.S)[1])
        for item in [data["intro"], *data["clips"]]:
            (self.base / item["file"]).touch()
        path = self.base / "plan.json"
        path.write_text(json.dumps(data), encoding="utf-8")
        _, clips = shorts.parse(path)
        duration = sum(c["n"] + c["pause"] for c in clips)
        self.assertEqual(duration, 858)
        self.assertEqual(data["voiceover"], "voice.mp3")
        self.assertIsNone(data["title"])
        self.assertIsNone(data["approved_intro"])
        with self.assertRaisesRegex(ValueError, "вступлени"):
            shorts.render(path, self.base / "release")
        with self.assertRaisesRegex(ValueError, "вступлени"):
            shorts.cover_only(path, self.base / "new.jpg")
        end = 90
        for spec in data["captions"]:
            caption = Caption(spec, 30, duration, end, shorts.OUTPUT)
            end = caption.end
        self.assertEqual(end, duration)
        self.assertIn("@Recipeboibot", data["captions"][-1]["text"])

    def test_intro_must_match_owner_selection(self):
        data = {"title": ["Где же тот", "рецепт", "из ленты?"]}
        with self.assertRaisesRegex(ValueError, "approved_intro"):
            shorts.approved_title(data)
        data["approved_intro"] = "Где же тот рецепт из ленты?"
        shorts.approved_title(data)
        data["title"][0] = "Как найти"
        with self.assertRaisesRegex(ValueError, "approved_intro"):
            shorts.approved_title(data)

    def test_caption_validation(self):
        for start, end, text in [(2, 4, "[Тест]"), (3, 5, "без выделения"),
                                 (3, 6, "[Тест]"), (5, 5, "[Тест]"), (3, 4, "[]")]:
            with self.subTest(text=text, start=start, end=end), self.assertRaises(ValueError):
                Caption(dict(start=start, end=end, text=text), 30, 150, 90, shorts.OUTPUT)

    def voice(self, seconds, level):
        t = np.arange(round(seconds * 48000)) / 48000
        with wave.open(str(self.base / "voice.wav"), "wb") as track:
            track.setparams((1, 2, 48000, len(t), "NONE", ""))
            track.writeframes((level * np.sin(2 * np.pi * 440 * t)).astype("<i2").tobytes())

    def test_voice_length_and_silence(self):
        for seconds, level in [(3.9, 5000), (4.1, 5000), (4, 0)]:
            self.voice(seconds, level)
            with self.subTest(seconds=seconds, level=level), self.assertRaises(ValueError):
                shorts.soundtrack({"voiceover": "voice.wav"}, self.base, self.base, 120, [])

    def test_silent_and_voiced_output(self):
        # Distinct tone on camera input must never reach the released audio.
        sp.run(shorts.FF + ["-f", "lavfi", "-i", "color=c=gray:s=180x320:r=30:d=4",
                            "-f", "lavfi", "-i", "sine=f=3900:duration=4", "-c:v", "libx264",
                            "-c:a", "aac", str(self.base / "input.mp4")], check=True)
        self.voice(4, 5000)
        data = {"intro": {"file": "input.mp4"}, "cover_frame": 38,
                "title": ["Сохраняю", "ужин", "на потом"],
                "approved_intro": "Сохраняю ужин на потом",
                "clips": [{"file": "input.mp4", "start": 3, "end": 3.5,
                           "hold": .5, "taps": [.1]}]}
        plan = self.base / "plan.json"
        for voiced in (False, True):
            if voiced:
                data.update(voiceover="voice.wav",
                            captions=[dict(start=3.5, end=4, text="Бот [в Telegram]")])
            plan.write_text(json.dumps(data), encoding="utf-8")
            dest = self.base / str(voiced)
            shorts.render(plan, dest)
            report = json.loads((dest / "review/check.json").read_text(encoding="utf-8"))
            self.assertEqual(report["frames"], 120)
            self.assertEqual(report["voiceover"], voiced)
            with Image.open(dest / "cover.jpg") as cover:
                self.assertEqual(cover.size, (1080, 1920))
            src = shorts.FF + ["-i", str(dest / "shorts.mp4")]
            samples = sp.check_output(src + ["-vn", "-ar", "48000", "-f", "f32le", "-"])
            signal = np.frombuffer(samples, dtype="<f4")[48000:96000]
            spectrum = abs(np.fft.rfft(signal)) / 48000
            self.assertLess(spectrum[3900], .001)
            self.assertEqual(bool(spectrum[440] > .01), voiced)
            pixels = sp.check_output(src + ["-ss", "3.7", "-frames:v", "1", "-f", "rawvideo",
                                            "-pix_fmt", "rgb24", "-"])
            self.assertEqual(len(pixels), 1080*1920*3)
            self.assertEqual(bool(np.std(np.frombuffer(pixels, dtype="u1")) > 2), voiced)


if __name__ == "__main__":
    unittest.main()
