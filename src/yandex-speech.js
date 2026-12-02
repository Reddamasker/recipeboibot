import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from './config.js';
import { yandexHeaders } from './yandex-ai.js';

const endpoint = 'https://stt.api.cloud.yandex.net/stt/v3';
export const speechTimeoutMs = 180000;

function encodeOpus(inputArgs, buffer, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(config.ffmpegPath, ['-nostdin', '-loglevel', 'error', ...inputArgs,
      '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libopus',
      '-b:a', '32k', '-f', 'ogg', 'pipe:1'], { windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks = [];
    let length = 0;
    child.stdout.on('data', chunk => {
      length += chunk.length;
      if (length > 24 * 1024 * 1024) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0 || !length) reject(new Error('Не удалось выделить звук из файла'));
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.end(buffer);
  });
}

async function toOpus(buffer, mime, signal) {
  const isMp4 = /^(?:audio|video)\/(?:mp4|quicktime|x-m4a)(?:;|$)/i.test(mime) || buffer.toString('ascii', 4, 8) === 'ftyp';
  if (!isMp4) return encodeOpus(['-protocol_whitelist', 'pipe', '-i', 'pipe:0'], buffer, signal);
  // MP4 may put the index after the media. The demuxer must be able to seek back.
  const directory = await mkdtemp(path.join(tmpdir(), 'dishfinder-stt-'));
  try {
    const file = path.join(directory, 'audio.mp4');
    await writeFile(file, buffer, { flag: 'wx', mode: 0o600, signal });
    return await encodeOpus(['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0',
      '-use_absolute_path', '0', '-i', file], undefined, signal);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function speechTranscript(body) {
  const segments = new Map();
  for (const line of body.trim().split(/\r?\n/).filter(Boolean)) {
    const entry = JSON.parse(line);
    if (entry.error) throw new Error('SpeechKit вернул ошибку расшифровки');
    const event = entry.result || entry;
    const final = event.finalRefinement?.normalizedText || event.final;
    if (!final) continue;
    const index = event.finalRefinement?.finalIndex ?? event.audioCursors?.finalIndex;
    const key = `${event.channelTag || '0'}:${index ?? segments.size}`;
    const text = final.alternatives?.[0]?.text;
    if (text) segments.set(key, text.trim());
  }
  return [...segments.values()].join(' ');
}

export async function recognizeSpeech(buffer, mime, language, requestId) {
  const signal = AbortSignal.timeout(speechTimeoutMs);
  let containerAudioType = 'OGG_OPUS';
  if (/^audio\/mpe?g(?:;|$)/i.test(mime)) containerAudioType = 'MP3';
  else if (!/^audio\/ogg(?:;|$)/i.test(mime) || !buffer.subarray(0, 100).includes('OpusHead')) {
    buffer = await toOpus(buffer, mime, signal);
  }
  const headers = yandexHeaders(requestId);
  async function send(url, init) {
    const response = await fetch(url, { signal, redirect: 'error', headers, ...init });
    if (!response.ok) throw Object.assign(new Error(`SpeechKit HTTP ${response.status}`), {
      providerStatus: response.status, providerCode: 'speechkit_request_failed'
    });
    return response;
  }
  const recognitionModel = { model: 'general', audioFormat: { containerAudio: { containerAudioType } },
    textNormalization: { textNormalization: 'TEXT_NORMALIZATION_ENABLED' } };
  if (language === 'ru') recognitionModel.languageRestriction = { restrictionType: 'WHITELIST', languageCode: ['ru-RU'] };
  const submit = await send(`${endpoint}/recognizeFileAsync`, {
    method: 'POST', body: JSON.stringify({ content: buffer.toString('base64'), recognitionModel })
  });
  let operation = await submit.json();
  if (!operation.id) throw new Error('SpeechKit не вернул идентификатор операции');
  const id = encodeURIComponent(operation.id);
  while (!operation.done) {
    await delay(1200, undefined, { signal });
    operation = await (await send(`https://operation.api.cloud.yandex.net/operations/${id}`)).json();
  }
  if (operation.error) throw Object.assign(new Error('SpeechKit отклонил распознавание'), {
    providerCode: String(operation.error.code || 'recognition_failed')
  });
  const result = await send(`${endpoint}/getRecognition?operation_id=${id}`);
  return { text: speechTranscript(await result.text()), requestId: submit.headers.get('x-request-id') || id };
}
