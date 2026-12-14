"""Reusable title motion and tap synthesis. Coordinates are on a 720 x 1280 canvas."""
from pathlib import Path
import math
import re
import wave

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FONT = Path(__file__).resolve().parents[1] / "assets" / "Montserrat.ttf"
D = 3
INK = "#101113"
ACID = "#DCFF47"
DEFAULT_TITLE = ["Больше не теряю", "рецепты", "из ленты"]
SIZE = (720, 1280)
INTRO_CUES = [(0.045, "tock", .68), (.391, "sub", .88), (.929, "tap", .64)]


def label(text, size, weight, tracking, marker=False):
    if not isinstance(text, str) or not text.strip() or len(text) > 48 or "\n" in text:
        raise ValueError("Разбейте заголовок на три коротких непустых фрагмента")
    font = ImageFont.truetype(str(FONT), round(size*D))
    font.set_variation_by_axes([weight])
    stroke = 0 if marker else round(3.55*D)
    advance = [font.getlength(ch) + tracking*D for ch in text]
    canvas = Image.new("RGBA", (round(sum(advance))+30*D, 155*D))
    draw = ImageDraw.Draw(canvas)
    for outline in ([stroke, 0] if stroke else [0]):
        x = 12*D
        for ch, step in zip(text, advance):
            draw.text((round(x), 104*D), ch, font=font, anchor="ls",
                      fill=INK if marker else "white", stroke_width=outline, stroke_fill=INK)
            x += step
    p = canvas.crop(canvas.getbbox())
    if marker:
        tile = Image.new("RGBA", (p.width+28*D, p.height+22*D))
        ImageDraw.Draw(tile).rounded_rectangle((0, 0, tile.width-1, tile.height-1), radius=13*D, fill=ACID)
        tile.alpha_composite(p, (14*D, 11*D))
        p = tile
    result = Image.new("RGBA", (p.width+40*D, p.height+44*D))
    alpha = Image.new("L", result.size)
    alpha.paste(p.getchannel("A"), (20*D, 25*D))
    result.putalpha(alpha.filter(ImageFilter.GaussianBlur(5*D)).point(lambda x: round(.62*x)))
    if not marker:
        ink = Image.new("RGBA", p.size, INK)
        ink.putalpha(p.getchannel("A"))
        result.alpha_composite(ink, (20*D, 23*D))
    result.alpha_composite(p, (20*D, 20*D))
    return result


def smooth(t):
    x = max(0, min(1, t))
    return x*x*(3-2*x)


def pop(t):
    return 1-.21*math.exp(-5.3*t)*math.cos(6.6*t)


def paste(canvas, tile, x, y, scale, angle, alpha=1):
    if alpha <= 0:
        return
    q = tile.rotate(angle, Image.Resampling.BICUBIC, expand=True)
    q = q.resize((round(q.width*scale/D), round(q.height*scale/D)), Image.Resampling.LANCZOS)
    if alpha < 1:
        q.putalpha(q.getchannel("A").point(lambda k: round(k*alpha)))
    canvas.alpha_composite(q, (round(x-q.width/2), round(y-q.height/2)))


class Title:
    def __init__(self, fragments=DEFAULT_TITLE):
        if len(fragments) != 3 or isinstance(fragments, str):
            raise ValueError("title = [первая строка, выделенное слово, завершение]")
        self.first = label(fragments[0], 60, 875, -1.95)
        self.mark = label(fragments[1], 65, 895, -2.0, True)
        self.last = label(fragments[2], 56, 880, -1.85)
        w1, self.w2, self.w3 = [tile.width/D-40 for tile in (self.first, self.mark, self.last)]
        self.top = min(1., 590/w1)
        self.lower = min(1., 618/(self.w2+self.w3+10), 545/self.w2)
        if min(self.top, self.lower) < .68:
            raise ValueError("Слишком длинная фраза. Сократите текст или перераспределите слова между строками.")
        self.cached = {}

    def overlay(self, i, dy=0, dx=0):
        i = min(37, max(0, i))
        key = (i, dy, dx)
        if key in self.cached:
            return self.cached[key]
        u = smooth((i-9)/8)
        v = smooth((i-21)/8)
        p = Image.new("RGBA", (780, 400))
        paste(p, self.first, 382, 208-u*43+(1-smooth(i/5))*8,
              self.top*(1.018-.018*u)*pop((i+1.5)/8), 1.2*u)
        if i >= 10:
            paste(p, self.mark, 381-v*(self.w3+10)*.5*self.lower,
                  251+4*v+(1-smooth((i-10)/5))*15, self.lower*(1.081-v*.081)*pop((i-10)/10),
                  3.7-v*1.3, smooth((i-9)/3))
        if i >= 26:
            paste(p, self.last, 381+(self.w2+10)*.5*self.lower, 246+12*(1-smooth((i-26)/5)),
                  self.lower*pop((i-26)/9), 1.8, smooth((i-25)/4))
        x1, y1, x2, y2 = p.getbbox()
        pos = (x1-30+dx, y1+dy)
        if pos[0] < 0 or pos[1] < 0 or x2-30+dx > SIZE[0] or y2+dy > SIZE[1]:
            raise ValueError("Текст выходит за границы кадра")
        q = p.crop((x1, y1, x2, y2))
        self.cached[key] = (q, pos)
        return q, pos

    def paint(self, frame, i, dy=0, dx=0):
        tile, pos = self.overlay(i, int(dy), int(dx))
        if frame.size != SIZE:
            scale = frame.width / SIZE[0]
            key = ("scaled", min(i, 37), dy, dx, scale)
            if key not in self.cached:
                self.cached[key] = tile.resize(tuple(round(x*scale) for x in tile.size),
                                               Image.Resampling.LANCZOS)
            tile = self.cached[key]
            pos = tuple(round(x*scale) for x in pos)
        result = frame.copy()
        result.paste(tile, pos, tile.getchannel("A"))
        return result


class Caption:
    """One or two lines with one lime accent. Timing is on the edited timeline."""
    def __init__(self, spec, fps, duration, earliest, size):
        self.start = round(spec["start"]*fps)
        self.end = round(spec["end"]*fps)
        if not earliest <= self.start < self.end <= duration:
            raise ValueError("Проверьте порядок и границы подписей после вступления")
        lines = spec["text"].strip().splitlines()
        if not 1 <= len(lines) <= 2 or not all(line.strip() for line in lines):
            raise ValueError("Для подписи нужны одна или две строки")
        rows = []
        accents = 0
        for line in lines:
            parts = re.split(r"\[([^\[\]]+)\]", line)
            if any("[" in part or "]" in part for part in parts):
                raise ValueError("Проверьте скобки в подписи")
            accents += len(parts)//2
            row = []
            for i, part in enumerate(parts):
                if part.strip():
                    marked = bool(i % 2)
                    tile = label(part.strip(), 51, 890, -1.6, marked)
                    row.append((tile, tile.width/D-40, marked))
            rows.append(row)
        if accents != 1 or not any(m for row in rows for _, _, m in row):
            raise ValueError("Выделите один фрагмент подписи квадратными скобками")
        widths = [sum(w for _, w, _ in row) + 10*(len(row)-1) for row in rows]
        scale = min(1., 560/max(widths))
        if scale < .72:
            raise ValueError("Сократите подпись или разбейте её на две строки")
        center = float(spec.get("y", 220))
        if not 125 <= center <= 1020:
            raise ValueError("Центр подписи должен быть между 125 и 1020 на сетке 720×1280")
        ratio = size[0]/SIZE[0]
        canvas = Image.new("RGBA", size)
        for j, (row, width) in enumerate(zip(rows, widths)):
            x = (SIZE[0]-width*scale)/2
            y = center + (j-(len(rows)-1)/2)*77*scale
            for tile, w, marked in row:
                paste(canvas, tile, (x+w*scale/2)*ratio, y*ratio,
                      scale*ratio, 2.2 if marked else 0)
                x += (w+10)*scale
        box = canvas.getbbox()
        self.pos = box[:2]
        self.tile = canvas.crop(box)

    def paint(self, frame):
        result = frame.copy()
        result.paste(self.tile, self.pos, self.tile.getchannel("A"))
        return result


def taps(path, frames, cues):
    sr = 48000
    y = np.zeros(frames*1600, dtype=np.float64)
    rng = np.random.default_rng(411)
    for t, kind, level in cues:
        i0 = round(t*sr)
        if not (0 <= i0 < len(y) and 0 <= level <= 1.5):
            raise ValueError(f"Недопустимый звук {t}, {kind}, {level}")
        n = min(len(y)-i0, round(sr*.094))
        s = np.arange(n)/sr
        f = {"sub":940, "tock":805, "swipe":655, "tap":1110}[kind]*rng.uniform(.961, 1.055)
        phase = 2*math.pi*f*(s-.002*np.exp(-s/.004)-1.75*s*s)
        a = 1-np.exp(-s*2600)
        c = a*(.59*np.sin(phase)*np.exp(-115*s)+.27*np.sin(2*math.pi*f*.52*s)*np.exp(-93*s)
               +.22*np.sin(phase*1.72)*np.exp(-195*s))
        noise = np.convolve(rng.standard_normal(n), np.ones(6)/6, "same")[:n]
        c += a*noise*.29*np.exp(-270*s)
        y[i0:i0+n] += c/max(1e-8, np.max(np.abs(c)))*.28*level
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, sr, 0, "NONE", ""))
        w.writeframes(np.int16(np.round(np.clip(y, -.95, .95)*32767)).tobytes())
