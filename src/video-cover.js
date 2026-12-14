import { safeFetchBuffer } from './security.js';

// Keep the cover small enough for both SQLite and the video worker's JSON response.
export const MAX_COVER_BYTES = 2 * 1024 * 1024;

function packedImage(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > MAX_COVER_BYTES) return null;
  let mime;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) mime = 'image/jpeg';
  else if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) mime = 'image/png';
  else if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') mime = 'image/webp';
  else return null;
  return { mime, base64: bytes.toString('base64') };
}

export async function videoCover(source, fetchImage = safeFetchBuffer) {
  for (const url of new Set([source.thumbnailUrl, source.alternateThumbnailUrl].filter(Boolean))) {
    try {
      const { buffer } = await fetchImage(url, MAX_COVER_BYTES);
      const cover = packedImage(buffer);
      if (cover) return cover;
    } catch { /* An expired or blocked preview can still have a usable video. */ }
  }
  try {
    const images = source.images?.length ? source.images : await source.readFrames?.();
    // Choose a late frame within the selected recipe segment, before the outro.
    const start = Math.floor((images?.length || 0) * 0.75);
    for (let offset = 0; offset < (images?.length || 0); offset++) {
      const cover = packedImage(images[(start + offset) % images.length]?.buffer);
      if (cover) return cover;
    }
  } catch { /* The recipe remains usable when the publisher provides no media. */ }
  return null;
}

export function pageThumbnail(html) {
  const attr = (tag, name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`, 'i'))?.[2];
  const tags = html.match(/<(?:meta|video|img)\b[^>]*>/gi) || [];
  for (const tag of tags) {
    let value;
    if (/^<meta\b/i.test(tag) && /^(og:image(?::secure_url)?|twitter:image(?::src)?)$/i.test(attr(tag, 'property') || attr(tag, 'name'))) value = attr(tag, 'content');
    else if (/^<video\b/i.test(tag)) value = attr(tag, 'poster');
    else if (/^<img\b/i.test(tag) && /\bEmbeddedMediaImage\b/.test(attr(tag, 'class'))) value = attr(tag, 'src');
    if (value) return value.replace(/&amp;|&#38;/gi, '&');
  }
  return null;
}
