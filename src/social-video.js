import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';
import { transcribeMedia } from './openai.js';
import { safeFetchText } from './security.js';
import { pageThumbnail } from './video-cover.js';

const MAX_MEDIA_BYTES = 24 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 90000;
const hosts = new Map([
  ['instagram.com', 'instagram'], ['www.instagram.com', 'instagram'],
  ['tiktok.com', 'tiktok'], ['www.tiktok.com', 'tiktok'], ['m.tiktok.com', 'tiktok'], ['vm.tiktok.com', 'tiktok'], ['vt.tiktok.com', 'tiktok'],
  ['vk.com', 'vk'], ['www.vk.com', 'vk'], ['m.vk.com', 'vk'], ['vk.ru', 'vk'], ['www.vk.ru', 'vk'],
  ['vkvideo.ru', 'vk'], ['www.vkvideo.ru', 'vk'],
  ['ok.ru', 'ok'], ['www.ok.ru', 'ok'], ['m.ok.ru', 'ok']
]);

const labels = { instagram: 'Instagram', tiktok: 'TikTok', vk: 'VK Video', ok: 'Одноклассники' };
const sourceError = (message, code = 'SOCIAL_VIDEO_UNAVAILABLE', status = 422) => Object.assign(new Error(message), { status, code });

function cleanUrl(url) {
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_.+|igsh|igshid|stkn|share_.+|_r|_t|is_from_webapp|sender_device|sender_web_id)$/i.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return url;
}

export function socialVideo(input) {
  let url;
  try { url = new URL(String(input).trim()); } catch { return null; }
  const platform = hosts.get(url.hostname.toLowerCase());
  if (!platform) return null;
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) {
    throw sourceError('Нужна обычная публичная ссылка на ролик без логина и нестандартного порта.', 'INVALID_SOCIAL_VIDEO_URL');
  }
  url.protocol = 'https:';
  if (platform === 'ok') {
    const native = url.pathname.match(/^\/video\/([1-9]\d{0,19})\/?$/);
    if (native) return { platform, id: native[1], url: 'https://ok.ru/video/' + native[1], sourceKey: 'ok:video:' + native[1], label: labels.ok, nativeVideo: true };
    // OK clips use the VK owner/clip identity. Resolve it without downloading
    // OK's multi-megabyte feed or confusing the clip ID with an OK video ID.
    const match = url.pathname.match(/^\/clip\/(-?[1-9]\d{0,19})\/([1-9]\d{0,19})\/?$/);
    const query = /^\/clip\/?$/.test(url.pathname);
    const owner = match?.[1] || (query && url.searchParams.getAll('owner_id').length === 1 ? url.searchParams.get('owner_id') : null);
    const clip = match?.[2] || (query && url.searchParams.getAll('clip_id').length === 1 ? url.searchParams.get('clip_id') : null);
    if (!/^-?[1-9]\d{0,19}$/.test(owner || '') || !/^[1-9]\d{0,19}$/.test(clip || '')) {
      throw sourceError('Скопируйте полную ссылку через «Поделиться» у нужного клипа в Одноклассниках.', 'INVALID_SOCIAL_VIDEO_URL');
    }
    const id = `${owner}_${clip}`;
    return {
      platform, id, url: `https://ok.ru/clip?owner_id=${owner}&clip_id=${clip}`,
      downloadUrl: `https://vk.com/clip${id}`, sourceKey: `vk:${id}`, label: labels.ok
    };
  }
  cleanUrl(url);
  let id = null;
  const instagramMatch = platform === 'instagram' ? url.pathname.match(/^\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i) : null;
  if (instagramMatch) id = instagramMatch[2];
  if (platform === 'tiktok') id = url.pathname.match(/^\/@[^/]+\/video\/(\d+)/i)?.[1] || null;
  if (platform === 'vk') id = (url.pathname.match(/^\/(?:video|clip)(-?\d+_\d+)/i)?.[1] || url.searchParams.get('z')?.match(/(?:video|clip)(-?\d+_\d+)/i)?.[1]) ?? null;
  if (platform === 'instagram' && !id) throw sourceError('Пришлите ссылку на отдельный пост или Reel Instagram.', 'INVALID_SOCIAL_VIDEO_URL');
  const tiktokShort = ['vm.tiktok.com', 'vt.tiktok.com'].includes(url.hostname.toLowerCase()) || /^\/t\/[A-Za-z0-9_-]+/i.test(url.pathname);
  if (platform === 'tiktok' && !id && !tiktokShort) throw sourceError('Пришлите ссылку на отдельный ролик TikTok.', 'INVALID_SOCIAL_VIDEO_URL');
  if (platform === 'vk' && !id) throw sourceError('Пришлите ссылку на отдельный ролик VK Video.', 'INVALID_SOCIAL_VIDEO_URL');
  const instagramKind = instagramMatch?.[1]?.toLowerCase() === 'reels' ? 'reel' : instagramMatch?.[1]?.toLowerCase();
  const canonicalUrl = platform === 'instagram' ? `https://www.instagram.com/${instagramKind}/${id}/` : url.toString();
  return { platform, id, url: canonicalUrl, sourceKey: id ? `${platform}:${id}` : `url:${url}`, label: labels[platform] };
}

function extensionMime(extension) {
  return ({ mp4: 'video/mp4', m4a: 'audio/mp4', mp3: 'audio/mpeg', webm: 'video/webm', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac', mpeg: 'video/mpeg', mpga: 'audio/mpeg' })[extension.toLowerCase()] || 'application/octet-stream';
}

async function directoryBytes(directory) {
  let total = 0;
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    if (entry.isFile()) total += (await fs.stat(path.join(directory, entry.name))).size;
  }
  return total;
}

async function runDownloader(url, directory) {
  const args = [
    '--no-playlist', '--max-filesize', String(MAX_MEDIA_BYTES),
    // Some social extractors mark progressive MP4 codecs as "unknown" even
    // though the file contains both video and audio. Prefer their smallest MP4.
    '--format', 'worst[ext=mp4]/worst[ext=webm]/worst',
    '--output', path.join(directory, 'media.%(ext)s'),
    '--print-json', '--no-progress', '--no-warnings', '--no-cache-dir', '--no-part',
    '--socket-timeout', '15', '--retries', '1', '--fragment-retries', '1', '--extractor-retries', '1', url
  ];
  return new Promise((resolve, reject) => {
    const child = spawn(config.ytDlpPath, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', settled = false, tooLarge = false, timeout, sizeGuard;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timeout); clearInterval(sizeGuard);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-1024 * 1024); });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', error => finish(error.code === 'ENOENT'
      ? sourceError('Загрузчик видео не установлен на сервере.', 'VIDEO_DOWNLOADER_MISSING', 503)
      : sourceError('Не удалось запустить загрузчик видео.', 'VIDEO_DOWNLOADER_FAILED', 502)));
    const started = Date.now();
    let lastSize = 0, lastProgress = started;
    timeout = setTimeout(() => { child.kill('SIGKILL'); finish(sourceError('Загрузка ролика заняла слишком много времени.', 'SOCIAL_VIDEO_TIMEOUT', 504)); }, 3 * DOWNLOAD_TIMEOUT_MS);
    sizeGuard = setInterval(async () => {
      try {
        const size = await directoryBytes(directory);
        if (size > lastSize) lastProgress = Date.now();
        lastSize = size;
        if (Date.now() - lastProgress >= DOWNLOAD_TIMEOUT_MS) {
          child.kill('SIGKILL'); finish(sourceError('Загрузка остановилась.', 'SOCIAL_VIDEO_TIMEOUT', 504)); return;
        }
        if (size > MAX_MEDIA_BYTES) {
          tooLarge = true; child.kill('SIGKILL');
        }
      } catch { /* The temporary directory may be removed after process exit. */ }
    }, 250);
    child.on('close', code => {
      if (tooLarge || /larger than max-filesize|File is larger/i.test(stderr)) return finish(sourceError('Ролик слишком большой для обработки: максимум 24 МБ.', 'SOCIAL_VIDEO_TOO_LARGE', 413));
      if (code !== 0) return finish(sourceError(/login|private|cookies|members-only|authentication/i.test(stderr)
        ? 'Ролик недоступен без входа в соцсеть. Поддерживаются только публичные видео.'
        : 'Соцсеть не отдала публичный файл ролика. Попробуйте ещё раз позже.', 'SOCIAL_VIDEO_UNAVAILABLE'));
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).at(-1);
      try { finish(null, JSON.parse(line)); }
      catch { finish(sourceError('Загрузчик не вернул данные ролика.', 'SOCIAL_VIDEO_METADATA_INVALID', 502)); }
    });
  });
}

export async function downloadPublicVideo(input, adapters = {}) {
  const video = socialVideo(input);
  if (!video) throw sourceError('Это не ссылка Instagram, TikTok, VK Video или клипа Одноклассников.', 'UNSUPPORTED_SOCIAL_VIDEO');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'recipe-video-'));
  try {
    const info = await (adapters.runDownloader || runDownloader)(video.downloadUrl || video.url, directory);
    const entries = await fs.readdir(directory);
    const mediaName = entries.find(name => name.startsWith('media.') && !name.endsWith('.json') && !name.endsWith('.part'));
    if (!mediaName) throw sourceError('Соцсеть не отдала файл ролика.', 'SOCIAL_VIDEO_MEDIA_MISSING');
    const mediaPath = path.join(directory, mediaName);
    const stat = await fs.stat(mediaPath);
    if (!stat.size || stat.size > MAX_MEDIA_BYTES) throw sourceError('Ролик слишком большой для обработки: максимум 24 МБ.', 'SOCIAL_VIDEO_TOO_LARGE', 413);
    const extension = path.extname(mediaName).slice(1).toLowerCase();
    let webpageUrl = video.url;
    try { if (video.platform !== 'ok' && info.webpage_url && socialVideo(info.webpage_url)) webpageUrl = info.webpage_url; } catch { /* Keep the validated input URL. */ }
    return {
      buffer: await fs.readFile(mediaPath), mime: extensionMime(extension), filename: mediaName,
      info: {
        title: String(info.title || '').slice(0, 500), description: String(info.description || '').slice(0, 12000),
        uploader: String(info.uploader || info.channel || '').slice(0, 200), thumbnailUrl: /^https?:\/\//.test(info.thumbnail || '') ? info.thumbnail : null,
        webpageUrl,
        duration: Number.isFinite(info.duration) ? info.duration : null
      }
    };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function framesFromMedia(media) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'recipe-frames-'));
  const run = promisify(execFile);
  try {
    const file = path.join(dir, 'input');
    await fs.writeFile(file, media.buffer);
    const probe = await run(config.ffprobePath, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 15000 });
    const seconds = Number(probe.stdout.trim());
    if (!(seconds > 0 && seconds <= 600)) throw sourceError('Поддерживается видео до 10 минут.', 'SOCIAL_VIDEO_DURATION');
    const interval = seconds / 8;
    await run(config.ffmpegPath, ['-nostdin', '-v', 'error', '-threads', '1', '-i', file, '-an', '-filter_threads', '1', '-vf', 'fps=1/' + interval + ',scale=640:640:force_original_aspect_ratio=decrease', '-frames:v', '8', '-threads', '1', path.join(dir, 'frame-%02d.jpg')], { timeout: 60000 });
    const files = (await fs.readdir(dir)).filter(n => n.startsWith('frame-')).sort();
    if (!files.length) throw sourceError('Не удалось прочитать кадры.', 'SOCIAL_VIDEO_NO_FRAMES');
    return Promise.all(files.map(async (n, i) => ({ mime: 'image/jpeg', buffer: await fs.readFile(path.join(dir, n)), seconds: interval * (i + 0.5) })));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}

export async function extractSocialVideoSource(input, adapters = {}) {
  const video = socialVideo(input);
  if (!video) throw sourceError('Это не ссылка Instagram, TikTok, VK Video или клипа Одноклассников.', 'UNSUPPORTED_SOCIAL_VIDEO');
  const download = adapters.download || downloadPublicVideo;
  if (video.nativeVideo) {
    let caption, thumbnailUrl;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const page = await (adapters.fetchText || safeFetchText)(video.url, 96 * 1024, { allowUrl: url => url.href === video.url, prefixOnly: true });
        thumbnailUrl = pageThumbnail(page.text);
        caption = page.text.match(/<meta\s+(?:property="og:description"|name="description")\s+content="([^"]*)"/i)?.[1]
          ?.replace(/&lt;br\s*\/?&gt;|<br\s*\/?>/gi, '\n').replace(/&quot;/g, '"').replace(/&amp;/g, '&').slice(0, 12000);
        if (caption?.trim().length >= 80) break;
      } catch (error) {
        if (error.status === 400) throw error;
      }
    }
    if (caption?.trim().length >= 80 || adapters.coverOnly) return {
      url: video.url, sourceName: video.label, thumbnailUrl, warnings: ['Использовано описание автора видео.'], text: caption,
      readFrames: async () => framesFromMedia(await download(video.url))
    };
  }
  const transcribe = adapters.transcribe || transcribeMedia;
  let media;
  try {
    media = await download(video.url);
  } catch (error) {
    if (video.platform !== 'instagram' || !['SOCIAL_VIDEO_UNAVAILABLE', 'SOCIAL_VIDEO_TIMEOUT'].includes(error.code)) throw error;
    const embed = video.url + 'embed/captioned/';
    const page = await (adapters.fetchText || safeFetchText)(embed, 2 * 1024 * 1024, { allowUrl: url => url.href === embed });
    const block = page.text.match(/<div\b[^>]*\bclass=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
    const thumbnailUrl = pageThumbnail(page.text);
    const alternateThumbnailUrl = `https://www.instagram.com/p/${video.id}/media/?size=l`;
    if (adapters.coverOnly) return { url: video.url, thumbnailUrl, alternateThumbnailUrl };
    if (!block) throw error;
    const author = block.match(/<a\b[^>]*>\s*([\w.]{1,30})\s*<\/a>/i)?.[1];
    const caption = block.replace(/<br\s*\/?\s*>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim().slice(0, 12000);
    if (caption.length < 80) throw error;
    return {
      url: video.url, sourceName: author ? `Instagram · ${author}` : 'Instagram', thumbnailUrl, alternateThumbnailUrl,
      warnings: ['Рецепт извлечён из подписи автора к ролику Instagram.'],
      text: `Подпись автора:\n${caption}\n\nИспользуй только указанные ингредиенты и действия. Если в подписи несколько отдельных блюд, извлеки первый полный рецепт. Не объединяй ингредиенты и шаги разных блюд.`
    };
  }
  if (adapters.coverOnly) return { thumbnailUrl: media.info?.thumbnailUrl, readFrames: () => framesFromMedia(media) };
  let transcript = '';
  try { transcript = String(await transcribe({ userId: adapters.userId || null, buffer: media.buffer, mime: media.mime, filename: media.filename })).trim(); }
  catch (error) { if (!adapters.visualFallback) throw error; }
  const description = String(media.info?.description || '').trim();
  if (!adapters.visualFallback && transcript.length < 20 && description.length < 40) throw sourceError('В ролике не удалось получить речь или текст рецепта.', 'SOCIAL_VIDEO_TEXT_UNAVAILABLE');
  const author = media.info?.uploader ? ` · ${media.info.uploader}` : '';
  return {
    ...(adapters.visualFallback ? { readFrames: () => framesFromMedia(media) } : {}),
    url: media.info?.webpageUrl || video.url,
    sourceName: `${video.label}${author}`.slice(0, 250),
    thumbnailUrl: media.info?.thumbnailUrl || null,
    warnings: [transcript ? 'Использованы описание и автоматическая расшифровка звука ролика. Видеокадры не анализировались; проверьте количества и последовательность.' : 'Доступно только описание автора.'],
    text: `Название ролика: ${media.info?.title || '[не указано]'}\nОписание автора:\n${description || '[отсутствует]'}\n\nРасшифровка звука:\n${transcript || '[речь не распознана]'}\n\nИзвлекай только явно указанный рецепт. Не додумывай ингредиенты, количества и шаги. Если описание и речь расходятся, укажи неоднозначность в предупреждении.`
  };
}
