// All regular container replacements share one business clock, including from
// an operator laptop in another time zone. --check and dry runs stay usable.
const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Moscow', hour: '2-digit', hourCycle: 'h23' });

export function requireReleaseWindow(action, at = new Date()) {
  if (action !== '--apply' && action !== '--setup') return;
  const hour = Number(clock.format(at));
  if (!(hour >= 3 && hour < 5)) {
    throw new Error('Плановое обновление контейнеров разрешено только с 03:00 до 05:00 мск. Для проверки используйте --check.');
  }
}
