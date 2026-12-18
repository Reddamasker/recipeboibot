// Serving and consent evidence must use the same document a user actually reads.
export function platformLegalDocument(content, settings) {
  if (settings.botPlatform !== 'max') return content;
  // The shared offer and policy deliberately name and link both messengers.
  // Only legacy single-platform documents need their Telegram references mapped.
  if (content.includes('data-legal-scope="both-messengers"')) {
    if (settings.robokassaConfigured || !content.includes('id="auto-renew"')) return content;
    return content.replace('</header>', '</header><p class="legal-hint">Оплата личной подписки в боте MAX пока не подключена. Пробный период запускается отдельно, без карты и списаний.</p>');
  }
  let document = content.replaceAll('Telegram', 'MAX').replaceAll('нажать Start', 'нажать «Начать»')
    .replaceAll('https://t.me/Recipeboibot', `https://max.ru/${settings.maxBotUsername}`)
    .replaceAll('@Recipeboibot', `@${settings.maxBotUsername}`);
  document = document.replace('Исходные изображения и аудио обрабатываются в памяти и не сохраняются приложением.', 'Исходные изображения и аудио не сохраняются в коллекции. Для проверки аудио создаётся временный файл, который удаляется после обработки.');
  if (!settings.robokassaConfigured) document = document.replace('</header>', '</header><p>Оплата в MAX пока не подключена. Пробный период запускается отдельно по кнопке, без карты и списаний.</p>');
  return document;
}
