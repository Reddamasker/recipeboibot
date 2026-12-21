import { config } from './config.js';

const TEST_ORIGIN = 'https://recipeboibot-test.89-223-123-75.sslip.io';
export const TEST_BOT = 'recipeboi_test_bot';
export const live = process.env.FAMILY_LIVE_ENABLED === '1' && config.production &&
  config.botPlatform === 'telegram' && !config.testContour && !config.testBotUsername &&
  !!config.telegramToken && config.telegramToken !== 'local-preview-only' &&
  config.robokassaConfigured && !config.robokassaTest && process.env.FAMILY_CHECKOUT_PREVIEW !== '1' &&
  config.appUrl === 'https://recipeboibot.89-223-123-75.sslip.io';
export const enabled = live || (config.testContour && config.botPlatform === 'telegram');

export function familyCheckoutMode() {
  if (!enabled) return null;
  if (live) return 'live';
  if (config.robokassaConfigured && config.robokassaTest && config.appUrl === TEST_ORIGIN &&
      config.testBotUsername === TEST_BOT && process.env.FAMILY_CHECKOUT_PREVIEW !== '1') return 'test';
  if (!config.production && process.env.FAMILY_CHECKOUT_PREVIEW === '1' &&
      config.telegramToken === 'local-preview-only' && !config.telegramPolling &&
      !config.robokassaMerchantLogin && !config.robokassaPassword1 && !config.robokassaPassword2 &&
      /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(config.appUrl)) return 'preview';
  return null;
}
