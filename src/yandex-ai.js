import { config } from './config.js';

const base = 'https://ai.api.cloud.yandex.net/v1';

export function yandexHeaders(id) {
  return {
    authorization: `Api-Key ${config.aiKey}`,
    'x-folder-id': config.yandexFolder,
    'x-request-id': id,
    'x-data-logging-enabled': 'false',
    'content-type': 'application/json'
  };
}

export function yandexRequest(path, body, requestId, signal) {
  return fetch(`${base}/${path}`, {
    method: 'POST', redirect: 'error', signal,
    headers: { ...yandexHeaders(requestId), 'OpenAI-Project': config.yandexFolder },
    body: JSON.stringify(body)
  });
}

export function yandexChatBody({ instructions, input, model, text, max_output_tokens, reasoning }) {
  const hasImages = input.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'input_image'));
  const messages = input.map(({ role, content }) => ({
    role, content: typeof content === 'string' ? content : content.map(part =>
      part.type === 'input_image'
        ? { type: 'image_url', image_url: { url: part.image_url } }
        : { type: 'text', text: part.text })
  }));
  const { name, schema, strict } = text.format;
  return {
    model: hasImages ? config.visionModel : model,
    messages: [{ role: 'system', content: instructions }, ...messages],
    response_format: { type: 'json_schema', json_schema: { name, schema, strict } },
    ...(['recipe_photo_transcription', 'recipe_extraction', 'video_recipe_evidence'].includes(name) ? { temperature: 0 } : {}),
    ...(hasImages && reasoning?.effort === 'none' ? { reasoning_effort: 'none' } : {}),
    max_tokens: max_output_tokens
  };
}
