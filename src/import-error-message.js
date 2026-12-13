// Only product copy crosses the boundary into chat and Mini App responses.
const networkCodes = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ABORT_ERR', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT']);
const sourceUnavailable = 'Не удалось открыть ссылку. Отправьте её чуть позже или пришлите текст рецепта либо скриншот.';
const messages = {
  VOICE_TOO_LONG: 'Пришлите голосовое длительностью до двух минут.',
  VOICE_UNCLEAR: 'Не удалось разобрать речь. Запишите голосовое ещё раз или пришлите рецепт текстом.',
  SOURCE_TOO_SHORT: 'Пришлите ингредиенты и шаги приготовления.',
  INSTAGRAM_SHARE_UNAVAILABLE: 'Не удалось открыть публикацию по короткой ссылке Instagram. Попробуйте ещё раз чуть позже или пришлите скриншот рецепта.',
  YOUTUBE_ACCESS_REQUIRED: 'YouTube не дал доступ к ролику. Пришлите текст рецепта или скриншот.',
  SOCIAL_VIDEO_UNAVAILABLE: 'Не удалось загрузить ролик. Попробуйте позже или пришлите скриншот с рецептом.',
  SOCIAL_VIDEO_TIMEOUT: 'Ролик не успел загрузиться. Отправьте ссылку чуть позже или пришлите скриншот с рецептом.',
  YOUTUBE_MEDIA_TIMEOUT: 'Ролик не успел обработаться. Попробуйте позже или пришлите текст рецепта.',
  provider_refusal: 'Не удалось разобрать рецепт в этом материале. Пришлите текст или фото с ингредиентами и шагами.',
  RECIPE_NOT_FOUND: 'Не удалось найти в источнике рецепт. Пришлите текст или фото с ингредиентами и шагами приготовления.',
  PINTEREST_MULTIPAGE_UNSUPPORTED: 'В пине несколько страниц. Пришлите их скриншоты по порядку.',
  RECIPE_EXTRACTION_INCOMPLETE: 'Не удалось прочитать рецепт целиком. Пришлите чёткое фото ингредиентов и шагов.',
  SOURCE_UNAVAILABLE: sourceUnavailable,
  PROCESS_INTERRUPTED: 'Сохранение прервалось. Отправьте рецепт ещё раз.'
};

export function isNetworkError(error) {
  return networkCodes.has(error?.code || error?.errorCode) || networkCodes.has(error?.cause?.code)
    || /socket disconnected|fetch failed|socket hang up/i.test(error?.message || '');
}

export function importErrorMessage(error, kind = 'url') {
  const code = error?.code || error?.errorCode;
  if (error?.status === 402 && error.offerPath) return error.message;
  if (code === 'INVALID_SOCIAL_VIDEO_URL' && error.message === 'Скопируйте полную ссылку через «Поделиться» у нужного клипа в Одноклассниках.') return 'Для Одноклассников нужна ссылка на клип. Откройте клип и скопируйте ссылку через «Поделиться». Можно также прислать скриншот рецепта.';
  if (messages[code]) return messages[code];
  if (error?.errorCode === 'request_timeout' || code === 'request_timeout') return 'Рецепт не успел обработаться. Попробуйте ещё раз чуть позже.';
  if (isNetworkError(error)) {
    return kind === 'url' ? sourceUnavailable : 'Связь с сервисом прервалась. Попробуйте сохранить рецепт чуть позже.';
  }
  if (/^(?:SOCIAL_VIDEO|YOUTUBE_MEDIA)_(?:TOO_LARGE|TOO_LONG|UNSUPPORTED)$/.test(code || '')) {
    return code.endsWith('TOO_LARGE') ? 'Ролик больше 24 МБ. Пришлите текст рецепта или скриншот.' : 'Для разбора видео подходит запись до 10 минут. Можно прислать рецепт текстом или на фото.';
  }
  if (/^(?:YOUTUBE_|SOCIAL_VIDEO_|PINTEREST_)/.test(code || '')) return 'Не удалось извлечь рецепт из ролика или публикации. Пришлите скриншот с ингредиентами и шагами.';
  if (/^INVALID_.*URL$/.test(code || '') || code === 'ERR_INVALID_URL') return 'Пришлите полную ссылку на отдельную публикацию с рецептом.';
  if (error?.status === 429) return 'Слишком много попыток подряд. Попробуйте сохранить рецепт чуть позже.';
  if (error?.status === 402) return 'Для сохранения рецепта нужен доступ по тарифу. Откройте раздел подписки.';
  if (error?.status === 409) return 'Рецепт уже обрабатывается. Дождитесь результата.';
  if (error?.status === 413) return 'Материал слишком большой. Пришлите только часть с ингредиентами и приготовлением.';
  if (error?.status === 415) return 'Пришлите фото в формате JPEG, PNG или WebP.';
  if (kind === 'audio') return 'Не удалось обработать голосовое. Отправьте его ещё раз или пришлите рецепт текстом.';
  return 'Не удалось завершить сохранение рецепта. Попробуйте ещё раз чуть позже.';
}
