import http from 'node:http';
import fs from 'node:fs';
import { config } from './config.js';
import { MAX_COVER_BYTES } from './video-cover.js';

export const workerSocket = config.databasePath + '.video.sock';
export const videoWorkerEnabled = () => fs.existsSync(config.databasePath + '.video-worker');

export function prepareWithWorker(userId, url, phase, coverOnly = false) {
  return new Promise((resolve, reject) => {
    const unavailable = () => Object.assign(new Error('Обработчик видео временно недоступен. Повторите попытку.'), { code: 'VIDEO_WORKER_UNAVAILABLE', status: 503 });
    const request = http.request({ socketPath: workerSocket, path: '/prepare', method: 'POST', signal: AbortSignal.timeout(20 * 60000) }, response => {
      let pending = '', result;
      response.setEncoding('utf8');
      response.on('data', chunk => {
        pending += chunk;
        if (pending.length > 512 * 1024 + 4 * Math.ceil(MAX_COVER_BYTES / 3)) return request.destroy(unavailable());
        let index;
        try {
          while ((index = pending.indexOf('\n')) >= 0) {
            const message = JSON.parse(pending.slice(0, index));
            pending = pending.slice(index + 1);
            if (message.error) return reject(Object.assign(new Error(message.error.message), message.error));
            if (message.phase) phase(message.phase, message.data);
            if (message.recipe) result = message.recipe;
          }
        } catch { request.destroy(unavailable()); }
      });
      response.on('error', () => reject(unavailable()));
      response.on('end', () => result ? resolve(result) : reject(unavailable()));
    });
    request.on('error', () => reject(unavailable()));
    request.end(JSON.stringify({ userId, url, coverOnly }));
  });
}
