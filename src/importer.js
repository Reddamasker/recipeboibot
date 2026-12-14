import { propagateImportOutage } from './import-attempt-context.js';
import { videoWorkerEnabled, prepareWithWorker } from './video-worker-client.js';
import crypto from 'node:crypto';
import { videoNutritionInput, recordVideoCardReady } from './video-nutrition.js';
import { config } from './config.js';
import { claimImport, createRecipe, updateJob } from './db.js';
import { retryableVideoResponse, inspectCookingFrames, normalizeRecipe, normalizeVideoRecipe } from './openai.js';
import { safeFetchText, safeFetchTextHop } from './security.js';
import { youtubePlaylist, youtubeVideo, extractYoutubePlaylist, YOUTUBE_PLAYLIST_LIMIT } from './youtube.js';
import { validateVideoRecipe } from './video-recipe-validation.js';
import { socialVideo, extractSocialVideoSource } from './social-video.js';
import { extractYoutubeRecipe } from './youtube-recipe.js';
import { pinterestPin, extractPinterestRecipe } from './pinterest.js';
import { withFirstRecipe } from './subscriptions.js';
import { recipePhotos, photoSourceKey } from './photo-sources.js';
import { db } from './db.js';
import { setPhotoImportCount } from './product-context.js';
import { captureImportFailure, resolveImportFailure } from './import-failures.js';
import { isNetworkError } from './import-error-message.js';

function rememberFailedText(userId, text, options, error) {
  // An account may have been deleted while its AI request was in flight.
  if (db.prepare('SELECT 1 FROM users WHERE id=?').get(userId)) captureImportFailure(userId, text, options, error);
}

export function importTextWithAccess(userId, text, options = {}) {
  const photos = recipePhotos(options);
  const key = options.sourceKey || (photos.length ? photoSourceKey(photos) : digest(String(text)));
  return withFirstRecipe(userId, `import:${key}`, () => importText(userId, text, options), result => ['created', 'existing'].includes(result.state));
}
export async function importUrlWithAccess(userId, input, onClaim) {
  const source = await resolveSourceUrl(input);
  return withFirstRecipe(userId, `import-url:${source.sourceKey}`, () => importResolvedUrl(userId, source, {}, onClaim), result => ['created', 'existing'].includes(result.state));
}

const decodeHtml = (text) => text.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
const playlistInFlight = new Map();

function htmlToText(html) {
  return decodeHtml(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, config.aiMaxInputChars);
}

function schemaRecipe(html) {
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const value = JSON.parse(match[1]);
      const candidates = Array.isArray(value) ? value : value['@graph'] || [value];
      const recipe = candidates.find((x) => String(x?.['@type']).toLowerCase() === 'recipe' || (Array.isArray(x?.['@type']) && x['@type'].includes('Recipe')));
      if (recipe) return JSON.stringify(recipe);
    } catch { /* malformed publisher JSON-LD */ }
  }
  return '';
}

function metaContent(html, names) {
  for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
    const key = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase();
    if (!names.includes(key)) continue;
    const value = tag.match(/content\s*=\s*["']([^"']+)["']/i)?.[1];
    if (value) return decodeHtml(value.trim());
  }
  return null;
}

const instagramHost = url => ['instagram.com', 'www.instagram.com'].includes(url.hostname)
  && !url.username && !url.password && !url.port;
const instagramSharePath = /^\/share\/(?:(?:reel|reels|p|tv)\/)?[a-zA-Z0-9_-]{1,128}\/?$/;
const instagramPostPath = /^\/(?:[a-zA-Z0-9._]{1,30}\/)?(reel|reels|p|tv)\/([a-zA-Z0-9_-]{1,128})\/?$/;

async function instagramShareLocation(url, readHop, singleAttempt) {
  for (let attempt = 0; attempt < (singleAttempt ? 1 : 2); attempt++) {
    try {
      const page = await readHop(url, 128 * 1024);
      const location = page.redirect || metaContent(page.text || '', ['og:url']);
      if (location) return location;
    } catch (error) {
      if (singleAttempt || !isNetworkError(error) && error?.name !== 'TimeoutError') throw error;
    }
    // A connection reset or an empty preview can be transient. Only repeat
    // this public GET, never the recipe extraction or a rejected redirect.
    if (!attempt && !singleAttempt) await new Promise(resolve => setTimeout(resolve, 250));
  }
  return null;
}

// A share token is not a media ID. Resolve it before the first-recipe lock,
// deduplication and the worker handoff. Never persist the token or query string.
export async function resolveSourceUrl(input, readHop = safeFetchTextHop, singleAttempt = false) {
  let url;
  try { url = new URL(String(input).trim()); } catch { return normalizeSourceUrl(input); }
  if (!instagramHost(url) || !['https:', 'http:'].includes(url.protocol) || !instagramSharePath.test(url.pathname)) {
    return normalizeSourceUrl(input);
  }
  const visited = new Set();
  try {
    for (let hop = 0; hop < 3; hop++) {
      const current = 'https://www.instagram.com' + url.pathname;
      if (visited.has(current)) break;
      visited.add(current);
      const location = await instagramShareLocation(current, readHop, singleAttempt);
      if (!location) break;
      url = new URL(location, current);
      if (url.protocol !== 'https:' || !instagramHost(url)) break;
      if (instagramSharePath.test(url.pathname)) continue;
      const post = instagramPostPath.exec(url.pathname);
      if (!post) break;
      return normalizeSourceUrl(`https://www.instagram.com/${post[1]}/${post[2]}/`);
    }
  } catch (error) {
    if (singleAttempt && (isNetworkError(error) || error?.name === 'TimeoutError' || error?.status >= 500)) throw Object.assign(new Error('Instagram временно недоступен.'), {code:'SOURCE_FETCH_TEMPORARY',status:503});
    // Transport errors can contain private share URLs. Return only product copy.
  }
  throw Object.assign(new Error('Не удалось получить публикацию Instagram по короткой ссылке.'), { code: 'INSTAGRAM_SHARE_UNAVAILABLE', status: 422 });
}

export function normalizeSourceUrl(input) {
  const pin = pinterestPin(input);
  if (pin) return pin;
  if (youtubePlaylist(input)) throw Object.assign(new Error('Плейлист нужно обрабатывать пакетным импортом.'), { status: 422, code: 'YOUTUBE_PLAYLIST_BATCH_REQUIRED' });
  const youtube = youtubeVideo(input);
  if (youtube) return { sourceKey: `youtube:${youtube.id}`, url: youtube.url, thumbnailUrl: `https://i.ytimg.com/vi/${youtube.id}/hqdefault.jpg`, label: 'YouTube' };
  const social = socialVideo(input);
  if (social) return { sourceKey: social.sourceKey, url: social.url, thumbnailUrl: null, label: social.label };
  const url = new URL(String(input).trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Object.assign(new Error('Нужна обычная публичная http/https-ссылка.'), { status: 422, code: 'INVALID_SOURCE_URL' });
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) if (/^(utm_.+|si|fbclid|gclid|yclid|mc_.+)$/i.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  if (url.pathname !== '/') url.pathname = url.pathname.replace(/\/+$/, '') || '/';
  return { sourceKey: `url:${url.toString()}`, url: url.toString(), thumbnailUrl: null, label: url.hostname.replace(/^www\./, '') };
}

export async function importYoutubePlaylist(userId, input, options = {}) {
  const playlistIdentity = youtubePlaylist(input);
  const inFlightKey = `${userId}:${playlistIdentity?.id || String(input).trim()}`;
  if (playlistInFlight.has(inFlightKey)) return playlistInFlight.get(inFlightKey);
  const task = (async () => {
    const extract = options.extractPlaylist || extractYoutubePlaylist;
    const importOne = options.importOne || importUrl;
    const playlist = await extract(input, options.fetchText, options.limit || YOUTUBE_PLAYLIST_LIMIT);
    const results = new Array(playlist.videos.length);
    let nextIndex = 0;
    const worker = async () => {
      while (nextIndex < playlist.videos.length) {
        const index = nextIndex++;
        const video = playlist.videos[index];
        try { results[index] = { video, outcome: await importOne(userId, video.url) }; }
        catch (error) { results[index] = { video, error: { code: error.code || 'IMPORT_FAILED', message: String(error.message || 'Не удалось обработать ролик').slice(0, 300) } }; }
      }
    };
    const concurrency = Math.max(1, Math.min(2, Number(options.concurrency) || 2));
    await Promise.all(Array.from({ length: Math.min(concurrency, playlist.videos.length) }, worker));
    const count = state => results.filter(result => result?.outcome?.state === state).length;
    return {
      state: 'playlist', title: playlist.title, total: results.length, discovered: playlist.discovered,
      truncated: playlist.truncated, created: count('created'), existing: count('existing'), processing: count('processing'),
      failed: results.filter(result => result?.error).map(result => ({ title: result.video.title, ...result.error }))
    };
  })();
  playlistInFlight.set(inFlightKey, task);
  try { return await task; }
  finally { if (playlistInFlight.get(inFlightKey) === task) playlistInFlight.delete(inFlightKey); }
}

export function sourceKeyForText(text, prefix = 'text') {
  const normalized = String(text).normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru');
  return `${prefix}:${digest(normalized)}`;
}

function outcomeFromClaim(claim) {
  if (claim.state === 'existing') return { state: 'existing', recipe: claim.recipe };
  if (claim.state === 'processing') return { state: 'processing', job: claim.job };
  return null;
}

export async function importText(userId, text, options = {}) {
  const photos = recipePhotos(options);
  setPhotoImportCount(photos.length);
  if (!photos.length && String(text).trim().length < 10) {
    const error = Object.assign(new Error('Добавьте сам рецепт: ингредиенты или шаги.'), { status: 400, code: 'SOURCE_TOO_SHORT' });
    rememberFailedText(userId, text, options, error); throw error;
  }
  const sourceType = options.sourceType || 'text';
  const contentKey = photos.length ? photoSourceKey(photos) : sourceKeyForText(text, sourceType);
  const sourceKey = options.sourceKey || contentKey;
  const label = options.label || options.sourceName || (sourceType === 'audio' ? 'Ваше голосовое' : sourceType === 'image' ? 'Фото' : 'Текстовый рецепт');
  const claim = options.claim || claimImport(userId, { sourceType, sourceKey, sourceUrl: options.sourceUrl || null, label, thumbnailUrl: options.thumbnailUrl || null });
  const existing = outcomeFromClaim(claim); if (existing) { if (existing.state === 'existing') resolveImportFailure(userId, text); return existing; }
  const job = claim.job;
  if (photos.length) db.prepare('UPDATE import_jobs SET image_count=? WHERE id=?').run(photos.length, job.id);
  try {
    updateJob(job.id, 'normalizing');
    if (options.onClaim) await options.onClaim();
    const normalize = options.normalize || normalizeRecipe;
    const normalized = await normalize({ userId, text, ...(photos.length > 1 ? { photos } : { image: photos[0] }), sourceName: options.sourceName || label });
    const recipe = createRecipe(userId, { ...normalized, status: options.status || 'ready', origin: 'imported', sourceType, sourceUrl: options.sourceUrl || null, sourceKey, sourceName: normalized.sourceName || options.sourceName || label, thumbnailUrl: options.thumbnailUrl || null });
    updateJob(job.id, 'ready', { recipeId: recipe.id });
    resolveImportFailure(userId, text);
    return { state: 'created', recipe, job: { ...job, status: 'ready', recipeId: recipe.id } };
  } catch (error) {
    rememberFailedText(userId, text, options, error);
    updateJob(job.id, 'failed', { errorCode: error.code || 'IMPORT_FAILED', errorMessage: error.message });
    throw error;
  }
}

export async function importUrl(userId, input, adapters = {}, onClaim) {
  const source = await resolveSourceUrl(input, adapters.readHop);
  return importResolvedUrl(userId, source, adapters, onClaim);
}

export async function importResolvedUrl(userId, normalizedSource, adapters, onClaim, claimedJob) {
  const claim = claimedJob || claimImport(userId, { sourceType: 'url', ...normalizedSource, sourceUrl: normalizedSource.url });
  const existing = outcomeFromClaim(claim); if (existing) return existing;
  const job = claim.job;
  try {
    updateJob(job.id, 'fetching');
    if (onClaim) await onClaim();
    const isVideo = /^(?:youtube|pinterest|instagram|tiktok|vk|ok):/.test(normalizedSource.sourceKey)
      || socialVideo(normalizedSource.url) || pinterestPin(normalizedSource.url) || youtubeVideo(normalizedSource.url);
    const phase = (name, data) => updateJob(job.id, name, data);
    const prepared = isVideo && !Object.keys(adapters).length && videoWorkerEnabled()
      ? await prepareWithWorker(userId, normalizedSource.url, phase, claimedJob?.job.id)
      : await prepareUrlRecipe(userId, normalizedSource, adapters, phase);
    if (isVideo) validateVideoRecipe(prepared);
    const videoNutrition = isVideo && (!pinterestPin(normalizedSource.url) || prepared.videoPin);
    const recipe = createRecipe(userId, videoNutrition ? videoNutritionInput(prepared, job) : prepared);
    if (videoNutrition) recordVideoCardReady(recipe);
    const thumbnailUrl = prepared.thumbnailUrl;
    updateJob(job.id, 'ready', { recipeId: recipe.id, thumbnailUrl });
    return { state: 'created', recipe, job: { ...job, status: 'ready', recipeId: recipe.id, thumbnailUrl } };
  } catch (error) {
    updateJob(job.id, 'failed', { errorCode: error.code || 'IMPORT_FAILED', errorMessage: error.message });
    if (/youtube|instagram|tiktok|vk\.com/i.test(normalizedSource.url) && error.code === 'SOURCE_UNAVAILABLE') error.message += ' Соцсеть может скрывать содержимое; загрузите изображение или вставьте текст.';
    throw error;
  }
}

// Only the caller owns the import job and commits the finished card.
export async function prepareUrlRecipe(userId, normalizedSource, adapters, phase) {
  const pin = pinterestPin(normalizedSource.url);
  if (pin) {
    const { source, recipe: normalized, video } = await extractPinterestRecipe(pin.url, { userId, onPhase: phase });
    validateVideoRecipe(normalized);
    return { ...normalized, videoPin: video, warnings: [...new Set([...(normalized.warnings || []), ...source.warnings])], status: 'ready', origin: 'imported', sourceType: 'url', sourceUrl: source.url, sourceKey: normalizedSource.sourceKey, sourceName: 'Pinterest', thumbnailUrl: source.thumbnailUrl };
  }
  const youtube = youtubeVideo(normalizedSource.url);
  const social = socialVideo(normalizedSource.url);
  const youtubeResult = youtube ? await extractYoutubeRecipe(normalizedSource.url, { userId, onPhase: phase }) : null;
  const source = youtubeResult?.source || (social ? await (adapters.extractSocial || extractSocialVideoSource)(normalizedSource.url, { userId, visualFallback: true }) : null);
  const page = source ? { url: source.url, text: '' } : await safeFetchText(normalizedSource.url, config.maxRemoteBytes);
  phase('extracting');
  const host = new URL(page.url).hostname.replace(/^www\./, '');
  const structured = schemaRecipe(page.text);
  const text = source?.text || (structured ? `Schema.org Recipe:\n${structured}\n\nТекст страницы:\n${htmlToText(page.text)}` : htmlToText(page.text));
  if (text.length < 80) throw Object.assign(new Error('Источник не отдал достаточно текста рецепта. Пришлите скриншот или текст.'), { status: 422, code: 'SOURCE_UNAVAILABLE' });
  let thumbnailUrl = source?.thumbnailUrl || normalizedSource.thumbnailUrl;
  if (!thumbnailUrl && page.text) {
    const rawPreview = metaContent(page.text, ['og:image', 'twitter:image', 'twitter:image:src']);
    try { if (rawPreview) { const candidate = new URL(rawPreview, page.url); if (['http:', 'https:'].includes(candidate.protocol)) thumbnailUrl = candidate.toString(); } } catch { /* honest fallback */ }
  }
  phase('normalizing', { thumbnailUrl });
  const normalize = adapters.normalize || normalizeRecipe;
  const input = { userId, deferNutrition: Boolean(social || youtube), text: text.slice(0, 24000), sourceName: source?.sourceName || host };
  let normalized;
  try {
    normalized = youtubeResult?.recipe || await normalize(input);
    if (social || youtube) validateVideoRecipe(normalized);
  } catch (error) {
    propagateImportOutage(error);
    if (!source?.readFrames || (error.code !== 'RECIPE_NOT_FOUND' && !retryableVideoResponse(error))) throw error;
    const images = await source.readFrames();
    const evidence = await (adapters.inspectFrames || inspectCookingFrames)({ ...input, images });
    normalized = await normalizeVideoRecipe({ ...input, images, text: input.text + '\nНаблюдения из кадров: ' + evidence }, normalize);
    validateVideoRecipe(normalized);
    source.warnings = ['Использованы описание и выбранные кадры видео. Проверьте количества.'];
  }
  if (source) normalized.warnings = [...new Set([...(normalized.warnings || []), ...source.warnings])];
  return { ...normalized, status: 'ready', origin: 'imported', sourceType: 'url', sourceUrl: page.url, sourceKey: normalizedSource.sourceKey, sourceName: normalized.sourceName || source?.sourceName || host, thumbnailUrl };
}
