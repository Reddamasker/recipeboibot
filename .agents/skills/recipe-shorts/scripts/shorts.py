"""Local-only helper for the Dishfinder phone-demo format."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import tempfile

from PIL import Image, ImageDraw, ImageFont, ImageOps
from graphics import Caption, FONT, INTRO_CUES, SIZE, Title, smooth, taps

FPS = 30
OUTPUT = (1080, 1920)
FIT = "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,setsar=1"


def locate_ffmpeg():
    exe = os.environ.get("RECIPE_SHORTS_FFMPEG") or shutil.which("ffmpeg")
    if exe:
        return exe
    cache = Path.home()/".cache"/"recipe-shorts"/"ffmpeg.exe"
    if cache.is_file():
        return str(cache)
    try:
        from imageio_ffmpeg import get_ffmpeg_exe
        return get_ffmpeg_exe()
    except ImportError:
        raise SystemExit("Укажите в RECIPE_SHORTS_FFMPEG путь к FFmpeg с libx264.")


FF = [locate_ffmpeg(), "-nostdin", "-v", "error", "-xerror", "-y"]


def source(path):
    path = Path(path).resolve(strict=True)
    if not path.is_file():
        raise ValueError(f"Ожидался файл {path}")
    return str(path)


@contextmanager
def frames(file, start, count, size=OUTPUT, fps=FPS, inspect=False):
    if start < 0 or count < 1:
        raise ValueError("Проверьте начало и длительность фрагмента")
    w, h = size
    fit = (f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2"
           if inspect else FIT)
    cmd = FF+["-ss", str(start), "-i", source(file), "-map", "0:v:0", "-an", "-sn", "-dn",
              "-vf", f"fps={fps}:start_time=0:round=near,{fit}", "-frames:v", str(count),
              "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    p = sp.Popen(cmd, stdout=sp.PIPE)
    def stream():
        length = w*h*3
        for i in range(count):
            buf = p.stdout.read(length)
            if not buf and inspect:
                break
            if len(buf) != length:
                raise ValueError(f"Файл {file} закончился около {start+i/fps:.3f} с, проверьте границы")
            yield Image.frombytes("RGB", size, buf)
    try:
        yield stream()
        if p.wait() != 0:
            raise RuntimeError(f"Не удалось декодировать {file}")
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()
        p.stdout.close()


def sheet(file, dest, start, seconds, rate):
    if not (0 < rate <= 30 and 0 < seconds and 1 <= round(seconds*rate) <= 3600):
        raise ValueError("Выберите от 1 до 3600 кадров за один проход")
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    if any(dest.glob("sheet-*.jpg")):
        raise FileExistsError("Для раскадровки укажите отдельную пустую папку")
    font = ImageFont.truetype(str(FONT), 15)
    cols, rows, w, h = 6, 4, 162, 288
    n = 0
    with frames(file, start, round(seconds*rate), (w, h), rate, True) as stream:
        for i, frame in enumerate(stream):
            j = i % (rows*cols)
            if j == 0:
                board = Image.new("RGB", (cols*w, rows*(h+24)), "#18191a")
            x, y = j%cols*w, j//cols*(h+24)
            board.paste(frame, (x, y))
            ImageDraw.Draw(board).text((x+4, y+h+1), f"~{start+(i+.5)/rate:.3f} s", font=font, fill="white")
            n += 1
            if j == cols*rows-1:
                board.save(dest/f"sheet-{i//(rows*cols)+1:03}.jpg", quality=91)
    if not n:
        raise ValueError("В выбранном интервале нет кадров")
    if n % (rows*cols):
        board.save(dest/f"sheet-{(n-1)//(rows*cols)+1:03}.jpg", quality=91)
    print(f"{n} кадров, {dest.name}")


def framing(f, clip, p):
    if not clip.get("crop"):
        if "to" in clip:
            raise ValueError("Для движения укажите crop и to")
        return f
    a = clip["crop"]
    b = clip.get("to", a)
    if len(a) != 3 or len(b) != 3:
        raise ValueError("crop/to = [центр X, центр Y, ширина]")
    cx, cy, w = [x+(y-x)*smooth(p) for x, y in zip(a, b)]
    h = w*16/9
    box = (cx-w/2, cy-h/2, cx+w/2, cy+h/2)
    if w <= 0 or min(box) < -1e-5 or box[2] > 720.00001 or box[3] > 1280.00001:
        raise ValueError(f"Кадрирование выходит за пределы холста {box}")
    return f.resize(f.size, Image.Resampling.BICUBIC,
                    box=tuple(round(x*f.width/SIZE[0], 6) for x in box))


def guard_intervals(data, base, file, start, end):
    selected = Path(file).resolve()
    for name, intervals in data.get("exclude", {}).items():
        if (base/name).resolve() != selected:
            continue
        for lo, hi in intervals:
            if not (0 <= lo < hi) or (lo < end and hi > start):
                raise ValueError(f"{selected.name} пересекает закрытый интервал {lo}–{hi}")


def approved_title(data):
    fragments = data.get("title")
    if not (isinstance(fragments, list) and len(fragments) == 3 and
            all(isinstance(s, str) and s.strip() for s in fragments)):
        raise ValueError("Согласуйте вступление этого ролика и укажите три части фразы в title")
    if data.get("approved_intro") != " ".join(fragments):
        raise ValueError("Сверьте title с согласованным вступлением этого ролика в approved_intro")
    return Title(fragments)


def parse(plan):
    data = json.loads(plan.read_text(encoding="utf-8-sig"))
    clips = [data["intro"], *data.get("clips", [])]
    for i, clip in enumerate(clips):
        clip["src"] = source(plan.parent/clip["file"])
        start = float(clip.get("start", 0))
        end = start+3 if i == 0 else float(clip["end"])
        speed = float(clip.get("speed", 1))
        if i == 0 and ("end" in clip or speed != 1 or clip.get("hold") or clip.get("taps")):
            raise ValueError("Вступление занимает 3 с. Уберите end, speed, hold и taps из intro.")
        if not (0 <= start < end and 0 < speed <= 10 and 0 <= clip.get("hold", 0) <= 10):
            raise ValueError(f"Проверьте длительность и скорость фрагмента {i}")
        guard_intervals(data, plan.parent, clip["src"], start, end)
        clip.update(t=start, speed=speed, count=round((end-start)*FPS), pause=round(clip.get("hold", 0)*FPS))
        clip["n"] = round(clip["count"]/speed)
        if min(clip["count"], clip["n"]) < 1:
            raise ValueError("Фрагмент короче одного кадра")
    return data, clips


def make_cover(frame, title, data, dest, review):
    im = title.paint(frame, 37, data.get("cover_dy", 172), data.get("cover_dx", 8))
    im.save(dest, quality=97, subsampling=0)
    with Image.open(dest) as cover:
        board = Image.new("RGB", (3*318, 560), "#242424")
        for i, h in enumerate([544, 408, 306]):
            crop = ImageOps.fit(cover, (306, h), Image.Resampling.LANCZOS)
            board.paste(crop, (6+318*i, (560-h)//2))
        board.save(review, quality=94)


def cover_only(plan, path):
    data = json.loads(plan.read_text(encoding="utf-8-sig"))
    title = approved_title(data)
    c = data["intro"]
    idx = int(data["cover_frame"])
    if not (0 <= idx < 90):
        raise ValueError("cover_frame вне диапазона 0–89")
    start = float(c.get("start", 0))
    guard_intervals(data, plan.parent, plan.parent/c["file"], start+idx/FPS, start+(idx+1)/FPS)
    with frames(plan.parent/c["file"], start, idx+1) as stream:
        for f in stream:
            pass
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() or path.with_name(path.stem+"-check.jpg").exists() or path.suffix.lower() not in (".jpg", ".jpeg"):
        raise ValueError("Укажите новое имя файла .jpg")
    make_cover(framing(f, c, idx/89), title, data, path,
               path.with_name(path.stem+"-check.jpg"))


def soundtrack(data, base, tmp, duration, cues):
    """Keep only the supplied narration and synthetic taps. Never use camera audio."""
    clicks = tmp/"taps.wav"
    taps(clicks, duration, cues)
    if "voiceover" not in data:
        print("План без voiceover. В ролике будут только звуки касаний.")
        return clicks
    voice = source(base/data["voiceover"])
    # Decode first so MP3 encoder padding is not mistaken for extra speech.
    pcm = tmp/"voice.f32"
    rate = 48000
    count = duration*rate//FPS
    sp.run(FF+["-i", voice, "-map", "0:a:0", "-ac", "1", "-ar", str(rate),
               "-t", str(duration/FPS+.25), "-f", "f32le", str(pcm)], check=True)
    actual = pcm.stat().st_size//4
    if actual > count or count-actual > rate//FPS:
        raise ValueError(f"Длина озвучки {actual/rate:.3f} с, нужно {duration/FPS:.3f} с. "
                         "Подгоните дорожку по репликам. Запись длиннее цели проверяется до +0,25 с.")
    raw = ["-f", "f32le", "-ar", str(rate), "-ac", "1", "-i", str(pcm)]
    stats = sp.run(FF+["-v", "info"]+raw+["-af", "loudnorm=print_format=json", "-f", "null", "-"],
                   capture_output=True, text=True, errors="replace", check=True).stderr
    match = re.search(r'"input_i"\s*:\s*"([^"]+)"', stats)
    if not match:
        raise RuntimeError("FFmpeg не вернул громкость голосовой дорожки")
    level = float(match.group(1))
    if not -60 <= level <= 0:
        raise ValueError("Убедитесь, что в файле озвучки есть различимая речь")
    gain = -16.5-level
    mix = tmp/"mix.wav"
    graph = (f"[0:a]volume={gain:.2f}dB,apad=whole_len={count}[voice];"
             "[1:a]volume=-1.5dB[fx];"
             "[voice][fx]amix=inputs=2:duration=first:normalize=0,"
             f"alimiter=limit=0.82:attack=4:release=65:level=false:latency=true,atrim=end_sample={count}")
    sp.run(FF+raw+["-i", str(clicks), "-filter_complex", graph, "-ar", str(rate),
                  "-ac", "1", "-c:a", "pcm_s24le", str(mix)], check=True)
    return mix


def render(plan, dest):
    data, clips = parse(plan)
    idx = int(data["cover_frame"])
    if not (0 <= idx < 90 and len(clips) > 1):
        raise ValueError("Нужны вступление, кадр обложки 0–89 и как минимум один фрагмент демонстрации")
    duration = sum(s["n"]+s["pause"] for s in clips)
    captions = []
    for spec in data.get("captions", []):
        earliest = captions[-1].end if captions else clips[0]["n"]
        captions.append(Caption(spec, FPS, duration, earliest, OUTPUT))
    if not 25*FPS <= duration <= 30*FPS:
        print(f"Проверьте отклонение от обычных 25–30 с. Получается {duration/FPS:.2f} с.")
    if dest.exists():
        raise FileExistsError("Для новой сборки выберите новую папку. Исходники и готовые версии сохраняются.")
    dest.parent.mkdir(parents=True, exist_ok=True)
    title = approved_title(data)
    cues = list(INTRO_CUES) if data.get("title_taps", True) else []
    cuts = []
    pos = 0
    for i, clip in enumerate(clips):
        cuts.append({"number":i, "frame":pos, "seconds":round(pos/FPS, 3)})
        for item in clip.get("taps", []):
            t, kind, level = item if isinstance(item, list) else (item, "tap", 1)
            if not 0 <= t < clip["n"]/FPS:
                raise ValueError(f"Звук вне фрагмента {i}. Считайте секунды от начала смонтированного фрагмента")
            cues.append((pos/FPS+t, kind, level))
        pos += clip["n"]+clip["pause"]
    if len(cues) == (3 if data.get("title_taps", True) else 0):
        print("В демонстрации нет звуков тапов. Проверьте план монтажа.")
    with tempfile.TemporaryDirectory(prefix="edit-", dir=dest.parent) as tmp:
        tmp = Path(tmp)
        stage = tmp/"ready"
        stage.mkdir()
        qc = stage/"review"
        qc.mkdir()
        video = stage/"shorts.mp4"
        cover = stage/"cover.jpg"
        audio = soundtrack(data, plan.parent, tmp, duration, cues)
        enc = sp.Popen(FF+["-f", "rawvideo", "-s", f"{OUTPUT[0]}x{OUTPUT[1]}", "-framerate", str(FPS),
                           "-pix_fmt", "rgb24", "-i", "-", "-i", str(audio),
                           "-map", "0:v:0", "-map", "1:a:0", "-map_metadata", "-1",
                           "-vf", "scale=out_color_matrix=bt709:out_range=tv,setsar=1,format=yuv420p",
                           "-c:v", "libx264", "-preset", "fast", "-crf", "16", "-g", "60",
                           "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
                           "-color_primaries", "bt709", "-colorspace", "bt709", "-color_trc", "bt709",
                           "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(video)], stdin=sp.PIPE)
        try:
            pos = 0
            caption_idx = 0
            def write_frame(frame):
                nonlocal pos, caption_idx
                while caption_idx < len(captions) and pos >= captions[caption_idx].end:
                    caption_idx += 1
                if caption_idx < len(captions) and pos >= captions[caption_idx].start:
                    frame = captions[caption_idx].paint(frame)
                enc.stdin.write(frame.tobytes())
                pos += 1

            for i, c in enumerate(clips):
                with frames(c["src"], c["t"], c["count"]) as stream:
                    j = 0
                    for k, raw in enumerate(stream):
                        while j < c["n"] and min(c["count"]-1, int(j*c["count"]/c["n"])) == k:
                            f = framing(raw, c, j/max(1, c["n"]-1))
                            if i == 0:
                                if j == idx:
                                    make_cover(f, title, data, cover, qc/"cover-check.jpg")
                                f = title.paint(f, j, data.get("title_dy", 0), data.get("title_dx", 0))
                            write_frame(f)
                            j += 1
                    if j != c["n"]:
                        raise RuntimeError("Неполный фрагмент")
                    for _ in range(c["pause"]):
                        write_frame(f)
            enc.stdin.close()
            if enc.wait():
                raise RuntimeError("Ошибка сборки")
        finally:
            if enc.poll() is None:
                enc.kill()
                enc.wait()
        report = sp.run(FF+["-i", str(video), "-map", "0:v:0", "-map", "0:a:0",
                            "-progress", "pipe:1", "-f", "null", "-"], check=True,
                        capture_output=True, text=True).stdout
        if int(re.findall(r"(?m)^frame=(\d+)", report)[-1]) != duration:
            raise RuntimeError("Проверка количества кадров не пройдена")
        sheet(video, qc/"timeline", 0, duration/FPS, 1)
        sheet(video, qc/"intro", 0, 3, 6)
        for cut in cuts[1:]:
            sheet(video, qc/f"cut-{cut['number']:02}", max(0, cut["frame"]-9)/FPS, .6, 30)
        summary = {"seconds":round(duration/FPS, 3), "frames":duration, "cuts":cuts, "cover_frame":idx,
                   "size":OUTPUT, "voiceover":"voiceover" in data, "captions":len(captions),
                   "taps":len(cues), "sha256":{p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (video, cover)}}
        (qc/"check.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
        stage.rename(dest)
        print(json.dumps(summary, ensure_ascii=False))
        print(dest)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    modes = cli.add_subparsers(dest="action", required=True)
    scan = modes.add_parser("scan")
    scan.add_argument("file", type=Path)
    scan.add_argument("directory", type=Path)
    scan.add_argument("--start", type=float, default=0)
    scan.add_argument("--seconds", type=float, default=90)
    scan.add_argument("--fps", type=float, default=1)
    for name in ("build", "cover"):
        p = modes.add_parser(name)
        p.add_argument("plan", type=Path)
        p.add_argument("output", type=Path)
    args = cli.parse_args()
    if args.action == "scan":
        sheet(args.file, args.directory, args.start, args.seconds, args.fps)
    elif args.action == "cover":
        cover_only(args.plan.resolve(), args.output.resolve())
    else:
        render(args.plan.resolve(), args.output.resolve())
