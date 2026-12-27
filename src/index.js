import { startImportWorker } from './import-queue.js';
import { scheduleMenuOffers } from './menu-market.js';
import { scheduleFamilyPrices } from './family-prices.js';
import { familyCheckoutMode } from './family-checkout.js';
import {startFulfillment} from './family-fulfillment.js';
import {startFamilyMail} from './family-mail.js';
import {exchangeFulfillment} from './family-fulfillment-max.js';
import { processQueuedImport, deliverQueuedImport } from './telegram.js';
import { assertConfig, config } from './config.js';
import { createServer } from './server.js';
import { startVideoNutritionWorker } from './video-nutrition.js';
import { recoverPhotoDrafts } from './photo-drafts.js';
import { sendTrialWelcomeMessage, sendNotificationRecipeLink, sendNotificationReminder, sendFeedbackNotification, startTelegramPolling, stopTelegramPolling, handleChatUpdate } from './telegram.js';
import { maxApiCall } from './max-client.js';
import { startMaxWorker } from './max-events.js';
import { startFeedbackScheduler, stopFeedbackScheduler } from './feedback.js';
import { log } from './log.js';
import { db, getRecipe, interruptActiveJobs, listGeneratedRecipesWithoutImages } from './db.js';
import { ensureRecipeImage } from './recipe-images.js';
import { startNotificationScheduler, stopNotificationScheduler } from './notifications.js';
import { startBillingScheduler, stopBillingScheduler } from './billing.js';
import { startTrialWelcomeScheduler, stopTrialWelcomeScheduler } from './trial-welcome.js';
import { startDirectScheduler, stopDirectScheduler } from './yandex-direct.js';
import { startJourneyEnrichmentScheduler, stopJourneyEnrichmentScheduler } from './yandex-journey-enrichment.js';
import { startTrialReminderScheduler, stopTrialReminderScheduler } from './trial-reminders.js';
import { sendTrialRecipeReminder, startNewUserInterviews } from './telegram.js';
import { stopResearch } from './interviews.js';
import { initializeTrialDigest } from './trial-digest-store.js';
import { startCatalogHandoffScheduler, stopCatalogHandoffScheduler } from './catalog-handoff-transport.js';
import { startImportFailureCleanup, stopImportFailureCleanup } from './import-failures.js';

assertConfig();
if (config.telegramPolling && config.legacyDinnerNotificationsEnabled) initializeTrialDigest();
let maxBotId;
if (config.botPlatform === 'max') {
  const bot = await maxApiCall('/me');
  if (!bot.is_bot || bot.username?.toLowerCase() !== config.maxBotUsername.toLowerCase()) throw new Error('Unexpected bot token for MAX contour');
  maxBotId = bot.user_id;
}
const interruptedJobs = interruptActiveJobs();
recoverPhotoDrafts();
if (interruptedJobs) log('warn', 'import_jobs_recovered', { count: interruptedJobs });
const importWorker=startImportWorker(processQueuedImport,deliverQueuedImport);
const stopVideoNutrition = startVideoNutritionWorker();
const server = createServer();
const stopFulfillment=familyCheckoutMode()==='live'?startFulfillment(db,exchangeFulfillment,log):null;
const stopMail=familyCheckoutMode()==='live'?startFamilyMail(db,log):null;
startNewUserInterviews();
const maxWorker = config.botPlatform === 'max' ? startMaxWorker(handleChatUpdate, { botId: maxBotId, onError: detail => log('warn', 'max_update_failed', detail) }) : null;
server.listen(config.port, '0.0.0.0', () => {
  log('info', 'server_started', { port: config.port, appUrlConfigured: Boolean(config.appUrl) });
  startBillingScheduler();
  if ((config.testContour || familyCheckoutMode()==='live') && config.botPlatform === 'telegram' && config.telegramPolling) {
    scheduleFamilyPrices(config.databasePath, log);
    scheduleMenuOffers(config.databasePath,log);
  }
  startImportFailureCleanup();
  startDirectScheduler();
  startJourneyEnrichmentScheduler();
  startCatalogHandoffScheduler();
  if (config.imageModel) void (async () => {
    for (const item of listGeneratedRecipesWithoutImages()) await ensureRecipeImage(item.userId, getRecipe(item.userId, item.id));
  })().catch((error) => log('warn', 'recipe_image_backfill_failed', { error }));
  if (config.telegramPolling || config.botPlatform === 'max') {
    if (config.legacyRecipeFlowsEnabled) startTrialWelcomeScheduler(sendTrialWelcomeMessage);
    startTrialReminderScheduler(sendTrialRecipeReminder);
    startFeedbackScheduler(sendFeedbackNotification);
    if (config.legacyDinnerNotificationsEnabled) startNotificationScheduler({ sendReminder: sendNotificationReminder, sendChoice: sendNotificationRecipeLink });
    if (config.telegramPolling) startTelegramPolling().catch((error) => log('error', 'telegram_fatal', { error }));
  }
});
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopVideoNutrition();
  stopCatalogHandoffScheduler();
  stopJourneyEnrichmentScheduler();
  stopTrialReminderScheduler();
  stopTrialWelcomeScheduler(); stopDirectScheduler(); stopFeedbackScheduler(); stopBillingScheduler(); stopNotificationScheduler();
  const deadline = setTimeout(() => process.exit(1), 80000); deadline.unref();
  await Promise.all([stopMail?.(),stopFulfillment?.(),stopResearch(), stopTelegramPolling(), importWorker.stop(), maxWorker?.stop(), new Promise(resolve => server.close(resolve))]);
  stopImportFailureCleanup();
  clearTimeout(deadline); process.exit(0);
});
