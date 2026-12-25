import { drainTelegramInbox, recordTelegramBatch, recoverTelegramInbox, telegramWorkflowCall } from './telegram-inbox.js';
import { productOperation, identifyProductUser, identifyProductStep, recordProduct } from './product-analytics.js';
import { productError } from './product-analytics.js';
import { importErrorMessage } from './import-error-message.js';
import { addPhotoDraft, getPhotoDraft, changePhotoDraft, finishPhotoDraft } from './photo-drafts.js';
import { acceptChatImports, enqueueImport, bindResolvedSource, changeImport, retainMaterial, sourceLost } from './import-queue.js';
import { productContext } from './product-context.js';
import { withFirstRecipe } from './subscriptions.js';
import { db } from './db.js';
import {recordFamilyChat} from './family-fulfillment.js';
import { claimFamilyCheckout, getFamilyAccess, familyCheckoutMode } from './family-checkout.js';
import { familyMaxClient } from './family-max-bridge.js';
import { resolveMaxFamily } from './max-family-access.js';
import { recipePhotos } from './photo-sources.js';
import { assertMaxDeliveryAvailable } from './max-api-error.js';
import { config } from './config.js';
import { handleWebLoginUpdate } from './web-login-prototype.js';
import { handleOwnerSurvey, inviteOwnerSurvey } from './owner-survey.js';
import { handlePilot } from './survey-pilot.js';
import { handleInterview, startResearch } from './interviews.js';
import { registerResearchStart, since as researchSince } from './interview-store.js';
import { transcribeInterview } from './openai.js';
import { activateTelegramGroup, aiUsageSummary, allowUser, archiveRecipe, clearPendingIntent, createSearchOffer, deactivateTelegramGroup, deleteUserData, getActiveTelegramGroup, getPendingIntent, getRecipeSuggestion, getSearchOffer, getUserById, GROUP_LIMIT, listRecipes, saveRecipeSuggestion, searchRecipes, setPendingIntent, resolvePrivateTelegramUser, upsertTelegramUser } from './db.js';
import { importTextWithAccess as importText, importResolvedUrl, resolveSourceUrl } from './importer.js';
import { extractDinnerIntake, transcribeAudio, interpretRecipeDialogue } from './openai.js';
import { getRecipe, saveDinnerRecipe } from './db.js';
import { getDinnerHistory, getDinnerOption } from './dinner-store.js';
import { normalizeMealRequest, parseMealRequest } from './meal-request.js';
import { getRecipeDialogue, getSuggestionDialogue, createRecipeDialogue, updateRecipeDialogue, clearRecipeDialogue, localDialogueAction, refineDialogueRequest, rejectDialogueRecipe } from './recipe-dialogue.js';
import { resolveRecipeRequest, suggestForEmptySearch, assertSuggestionCurrent } from './suggestions.js';
import { log } from './log.js';
import { ensureRecipeImage } from './recipe-images.js';
import { combineDinnerIntakeExtraction, mergeDinnerIntake, normalizeDinnerIntake, parseDinnerIntakeFallback } from './dinner-intake.js';
import { confirmDinnerIntake, prefetchDinner, recommendDinner, startDinner, updateDinnerProfile } from './dinner-service.js';
import { addDinnerEvent, clearDinnerContext, getDinnerContext, getDinnerRequestCategories, getFoodProfile, setDinnerContext } from './dinner-store.js';
import { recordEngagement, recipeKey } from './recipe-engagement.js';
import { DINNER_CATEGORIES } from './dinner.js';
import { getDinnerMealRequest } from './dinner-store.js';
import { canResetTestUser, canUseTestImport, claimMockOffer, mockPaymentStatus, resetTestUser } from './contour-sandbox.js';
import { billingAvailable, canUseAutomaticImport, getBillingOffer, recordBillingExposure } from './billing.js';
import { getSubscriptionAccess, requireRecipeEntry, canReceiveFirstRecipe, getFirstRecipeResult, startTrial, getTrialStatus, canChooseFirstDinner, getPendingFirstRecipe, isFirstRecipeAwaitingTrial, unlockFirstRecipe, assertFirstRecipeReadable } from './subscriptions.js';
import { extractYoutubePlaylist, youtubePlaylist } from './youtube.js';
import { submitFeedback, feedbackRouteReady } from './feedback.js';
import { backupContact, handleSupport, helpRow, privateSupportChat, replyOptions } from './support-chat.js';
import { recordBotStart } from './funnel.js';
import { parseMaxLandingPayload } from './max-landing-acquisition.js';
import { landingStartIntent } from './landing-funnel.js';
import { collectionWelcome, chatWelcomeGoals, collectionSaved, collectionButtonText } from './collection-onboarding.js';
import { maxApiCall, maxChatCall } from './max-client.js';
import { safeFetchBuffer } from './security.js';
import { inspectMaxAudio } from './max-media.js';
import { createHash } from 'node:crypto';
import { clearDishContext, handleDishText, handleDishCallback, cancelDishChoice, forwardedRecipe, dishInput, sendDishResults } from './chat-catalog.js';
import { queueTrialWelcome, markTrialWelcomeReady, deliverTrialWelcome } from './trial-welcome.js';
import { trialReminderAction } from './trial-reminders.js';
import { digestMember, stopTrialDigest } from './trial-digest-store.js';
import { sendDigestWelcome, sendDigestBatch } from './trial-digest.js';
import { hasCatalogFirstRecipe, isPublicCatalogRecipe, latestPublicCatalogRecipe, saveCatalogRecipeForUser } from './catalog-handoff.js';
import { resolveCatalogHandoff, recordCatalogBotStart, queueCatalogHandoffOutcome } from './catalog-handoff-transport.js';
import { recordCatalogJourneyServer } from './catalog-journey-analytics.js';

const chatPlatformLabel = config.botPlatform === 'max' ? 'MAX' : 'Telegram';

const apiOrigin = (process.env.TELEGRAM_API_ORIGIN || 'https://api.telegram.org').replace(/\/+$/, '');
const apiBase = () => `${apiOrigin}/bot${config.telegramToken}`;
const fileBase = () => `${apiOrigin}/file/bot${config.telegramToken}`;

async function telegram(method, body = {}) {
  if (config.botPlatform === 'max') return maxChatCall(method, body);
  return telegramWorkflowCall(method, () => callTelegramApi(method, body));
}

async function callTelegramApi(method, body) {
  const response = await fetch(`${apiBase()}/${method}`, { method: 'POST', signal: AbortSignal.timeout(method === 'getUpdates' ? 40000 : 15000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const payload = await response.json();
  if (typeof payload?.ok !== 'boolean') throw new Error('Invalid Telegram API response');
  if (!payload.ok) {
    const status = Number(payload.error_code || response.status);
    if (!Number.isInteger(status) || status < 400 || status > 599) throw new Error('Invalid Telegram API error');
    throw Object.assign(new Error(`Telegram ${method}: ${payload.description || status}`), {
      telegramStatus: status, retryAfter: Number(payload.parameters?.retry_after) || null
    });
  }
  return payload.result;
}

const send = (chatId, text, extra = {}) => telegram('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', ...(Number(chatId) > 0 ? { reply_markup: { remove_keyboard: true } } : {}), ...extra });

async function sendChatGenerationDisabled(chatId, userId, { refused = true, groupMode = false } = {}) {
  identifyProductUser(userId);
  if (refused) { identifyProductStep('request'); productError(403); }
  const url = groupMode ? null : webAppUrl({ view: 'collection' });
  await send(chatId, config.legacyRecipeFlowsEnabled ? 'ИИ-генерация рецептов по запросу в чате отключена. Можно открыть коллекцию или прислать ссылку, фото либо готовый текст рецепта для сохранения.' : 'Этот сценарий отключён. Откройте коллекцию: в ней можно сохранить рецепт, составить меню и список покупок. Готовые рецепты доступны на вкладке «Подобрать».', url
    ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть коллекцию', web_app: { url } }]] } } : {});
}

const dishTransport = { send, webAppUrl,
  async update(chatId, messageId, text, markup) {
    if (!messageId) return send(chatId,text,{reply_markup:markup});
    try { return await telegram('editMessageText',{chat_id:chatId,message_id:messageId,text,parse_mode:'HTML',reply_markup:markup}); }
    catch (error) {
      if (!(error.telegramStatus===400 && /message is not modified/i.test(error.message))) throw error;
    }
  },
  answer:(id,text) => telegram('answerCallbackQuery', { callback_query_id:id, ...(text?{text}:{}) }) };

async function sendCollectionEntry(chatId, userId, importEntry = false) {
  const previous = getPendingIntent(userId);
  cancelDishChoice(userId,previous);
  setPendingIntent(userId, { kind: 'recipe-save', collectionOnboarding: true, explicitSave:importEntry, resumeIntent: previous?.kind === 'recipe-save' ? previous.resumeIntent : previous });
  const url = webAppUrl({ view: 'collection' });
  const buttons = importEntry
    ? [[{ text: collectionButtonText, web_app: { url } }]]
    : chatWelcomeGoals.map(({ text, view, entry }) => [{ text, web_app: { url: webAppUrl({ view, entry }) } }]);
  identifyProductStep(importEntry ? 'import' : 'home');
  await sendWithHelp(chatId, importEntry ? '<b>Добавить рецепт</b>\n\nПришли ссылку, фото или текст рецепта. Можно переслать сообщение или продиктовать рецепт голосом.\n\nЯ обработаю его и добавлю в твою коллекцию.\n\nДля отмены — /cancel.' : collectionWelcome, url ? buttons : []);
  recordProduct(userId, 'chat_prompt_delivered', { step: importEntry ? 'import' : 'home' });
}

const awaitingFirstRecipe = (userId) => Boolean(userId && isFirstRecipeAwaitingTrial(userId) && !getSubscriptionAccess(userId).active);
function firstRecipeBenefitsMarkup() {
  const url = webAppUrl({ view: 'benefits' });
  return { inline_keyboard: [[url ? { text: 'Открыть рецепт · 7 дней бесплатно', web_app: { url } } : { text: 'Попробовать 7 дней бесплатно', callback_data: 'trial:start' }]] };
}
async function sendFirstRecipeBenefits(chatId, userId, options = {}) {
  const pending = getPendingFirstRecipe(userId);
  const title = pending?.title || 'Ваш первый рецепт';
  const caption = `<b>${escapeHtml(title)}</b>\n\nРецепт готов и ждёт вас.\n\nПопробуйте 7 дней бесплатно: коллекция любимых блюд, меню и список покупок.\n\nБез карты и списаний. После запуска откроется именно этот рецепт.`;
  const reply_markup = firstRecipeBenefitsMarkup();
  const photo = pending?.imageUrl && (pending.imageUrl.startsWith('/') && config.appUrl ? new URL(pending.imageUrl, config.appUrl).toString() : pending.imageUrl);
  if (photo) {
    try { const sent = await telegram('sendPhoto', { chat_id: chatId, photo, caption, parse_mode: 'HTML', reply_markup }); rememberDialogueCard(options, sent); return; }
    catch (error) { log('warn', 'first_recipe_benefits_photo_failed', { userId, error }); }
  }
  rememberDialogueCard(options, await send(chatId, caption, { reply_markup }));
}
function selectedFirstRecipe(userId, pending) {
  if (!pending) return null;
  const saved = pending.recipeId && getRecipe(userId, pending.recipeId);
  if (saved) return saved;
  if (String(pending.recipeId || '').startsWith('suggestion:')) {
    const suggestion = getRecipeSuggestion(userId, pending.recipeId.slice('suggestion:'.length));
    if (suggestion?.recipe) return suggestion.recipe;
  }
  if (pending.selectedId) {
    const option = getDinnerOption(userId, pending.selectedId);
    if (option?.recipe) return option.recipe;
  }
  const first = getFirstRecipeResult(userId);
  const candidate = first?.recipe || first?.recommendation?.recipe || first?.suggestion?.recipe;
  if (candidate && (candidate.id === pending.recipeId || pending.recipeId === `suggestion:${first?.suggestion?.id}`)) return candidate;
  return null;
}
async function sendUnlockedFirstRecipe(chatId, userId) {
  const pending = getPendingFirstRecipe(userId);
  if (!pending || !getSubscriptionAccess(userId).active) return false;
  unlockFirstRecipe(userId);
  if (pending.recipeId?.startsWith('search:')) {
    const url = webAppUrl({view:'discover',chatRef:pending.recipeId.slice(7),generated:'1'});
    await send(chatId,'Твой рецепт готов. Открой карточку, чтобы посмотреть шаги и сохранить её.',{reply_markup:{inline_keyboard:[[{text:'Открыть рецепт',web_app:{url}}]]}});
    return true;
  }
  const recipe = selectedFirstRecipe(userId, pending);
  if (!recipe) {
    const url = webAppUrl({ view: 'dinner' });
    await send(chatId, 'Пробный период активен. Не удалось открыть выбранный рецепт в чате. Откройте приложение и повторите.', url ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть приложение', web_app: { url } }]] } } : {});
    return false;
  }
  await sendFirstFreeRecipe(chatId, recipe, { userId });
  return true;
}

export async function sendTrialWelcomeMessage(userId, chatId, trial) {
  if (!config.legacyRecipeFlowsEnabled) return false;
  if (!trial?.active) throw new Error('Пробный период уже не активен');
  if (config.legacyDinnerNotificationsEnabled && digestMember(userId)) return sendDigestWelcome(userId,chatId,trial,{send:telegram,url:webAppUrl});
  const url = webAppUrl({ view: 'trial-guide' });
  const text = '<b>Спасибо, что запустил пробный период!</b>\n\nПознакомься с возможностями «Рецептов» — они помогут проще решать, что приготовить.\n\n<b>Вкусы и предпочтения</b>\nУкажи любимые блюда и то, что тебе не по вкусу — подбор станет точнее.\n\n<b>Коллекция</b>\nСохраняй понравившиеся блюда и возвращайся к ним, когда захочется повторить.\n\nЗнакомство можно пройти сейчас или открыть позже.';
  return send(chatId, text, url ? { reply_markup: { inline_keyboard: [[{ text: 'Познакомиться с возможностями', web_app: { url } }]] } } : {});
}

export async function sendTrialRecipeReminder(delivery) {
  return send(delivery.chatId, '<b>Сохрани свой любимый рецепт</b>\n\nПришли ссылку, фото, текст или голосовое с рецептом — соберу ингредиенты и шаги в карточку. Она останется в «Моих рецептах», чтобы не искать её снова.', {
    reply_markup: { inline_keyboard: [
      [{ text: 'Добавить свой рецепт', callback_data: `trial-reminder:add:${delivery.id}` }],
      [{ text: 'Не напоминать об этом', callback_data: `trial-reminder:stop:${delivery.id}` }]
    ] }
  });
}

export async function handleTrialReminderCallback(callback) {
  if (callback.data==='digest:stop' && callback.message?.chat?.type==='private' && callback.from && String(callback.from.id)===String(callback.message.chat.id)) {
    const user=resolvePrivateTelegramUser(callback.from);
    identifyProductUser(user.id); identifyProductStep('notifications');
    const stopped=stopTrialDigest(user.id);
    await telegram('answerCallbackQuery',{callback_query_id:callback.id,text:stopped?'Подборки отключены':'Рассылка недоступна'});
    return true;
  }
  const match = String(callback.data || '').match(/^trial-reminder:(add|stop):([a-f0-9-]{36})$/);
  if (!match || callback.message?.chat?.type !== 'private' || !callback.from || String(callback.from.id) !== String(callback.message.chat.id)) return false;
  const user = resolvePrivateTelegramUser(callback.from);
  const accepted = trialReminderAction(user.id,match[2],match[1]);
  await telegram('answerCallbackQuery', { callback_query_id: callback.id, ...(!accepted ? { text:'Это напоминание больше недоступно' } : {}) });
  if (!accepted) return true;
  if (match[1] === 'stop') await send(callback.message.chat.id,'Больше не буду напоминать о добавлении своего рецепта.');
  else await handleMessage({ from:callback.from, chat:callback.message.chat, text:'/save' });
  return true;
}

export async function handleMainMenuCallback(callback) {
  const match = String(callback.data || '').match(/^menu:(dinner|find|collection|feedback)$/);
  if (!match || callback.message?.chat?.type !== 'private' || !callback.from || String(callback.from.id) !== String(callback.message.chat.id)) return false;
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  await handleMessage({ from: callback.from, chat: callback.message.chat, text: `/${match[1]}` });
  return true;
}
async function sendTestOffer(chatId, userId, force = false) {
  if (awaitingFirstRecipe(userId)) { await sendFirstRecipeBenefits(chatId, userId); return; }
  const mock = config.testContour && !billingAvailable();
  const status = mock ? mockPaymentStatus(userId) : getBillingOffer(userId);
  if (status.accessSource==='family') {
    if(force) await send(chatId, 'Семейный доступ уже активен. Импорт рецептов, подбор блюд и личная книга рецептов входят в стоимость.');
    return;
  }
  if (status.trial?.eligible && (force || status.hasFirstRecipe)) {
    if (!force && !(mock ? claimMockOffer(userId) : recordBillingExposure(userId))) return;
    await send(chatId, '<b>Попробуйте 7 дней бесплатно</b>\n\nСохраняйте свои рецепты, составляйте меню и список покупок.\n\nКнопка сразу откроет семь суток полного доступа. Без карты и списаний. Подписка оформляется отдельно.', { reply_markup: { inline_keyboard: [[{ text: 'Попробовать 7 дней бесплатно', callback_data: 'trial:start' }]] } });
    return;
  }
  if (status.trial?.used && !status.active) {
    await send(chatId, 'Пробный период закончился. Сохранённые рецепты остаются в коллекции. ' + (status.available ? 'Оформите подписку, чтобы продолжить.' : 'Оплата пока подключается.'), { reply_markup: { inline_keyboard: [[{ text: 'Подписка и доступ', web_app: { url: webAppUrl({ view: 'offer' }) } }]] } });
    return;
  }
  if (!status.available) return;
  if (!status.hasFirstRecipe) {
    if (force) await send(chatId, `Сначала сохраните первый рецепт. После этого откроется ${mock ? 'тестовое ' : ''}предложение.`);
    return;
  }
  if (status.active) {
    if (force) await send(chatId, `${mock ? 'Тестовый д' : 'Д'}оступ уже активен. Следующий рецепт можно сохранить без оплаты.`);
    return;
  }
  if (!force && !(mock ? claimMockOffer(userId) : recordBillingExposure(userId))) return;
  if (force) mock ? claimMockOffer(userId) : recordBillingExposure(userId);
  const lead = status.firstValue === 'cooked' ? 'Первый ужин приготовлен — теперь можно пополнить свою коллекцию.' : 'Первый рецепт готов — он останется в вашей коллекции.';
  const details = mock ? 'Это тестовый сценарий: деньги не списываются.' : `Оплата проходит на защищённой странице Robokassa.${status.recurringSupported ? ' Автопродление подключается только с отдельного согласия.' : ''}`;
  await send(chatId, `<b>${lead}</b>\n\nЧтобы сохранять следующие рецепты автоматически, составлять меню и список покупок, оформите доступ за <b>${status.offer.priceRub} ₽ в месяц</b>. ${details}`, { reply_markup: { inline_keyboard: [[{ text: `Посмотреть предложение · ${status.offer.priceRub} ₽`, web_app: { url: webAppUrl({ view: 'offer' }) } }]] } });
}
function canUsePaidImport(userId) {
  if (config.testContour && !billingAvailable()) return canUseTestImport(userId);
  return canUseAutomaticImport(userId);
}
export async function handleTrialCallback(callback) {
  if (callback.data !== 'trial:start' || callback.message?.chat?.type !== 'private' || !callback.from || String(callback.from.id) !== String(callback.message.chat.id)) return false;
  const user = resolvePrivateTelegramUser(callback.from), chatId = callback.message.chat.id;
  identifyProductUser(user.id);
  recordEngagement(user.id, 'trial_clicked', { eventId: `trial-click-${callback.id}` });
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  const access = getSubscriptionAccess(user.id);
  if (access.active && access.source !== 'trial') {
    if (getPendingFirstRecipe(user.id)) { await sendUnlockedFirstRecipe(chatId, user.id); return true; }
    await send(chatId, 'Полный доступ уже активен. Можно сохранять рецепты, составлять меню и список покупок.', { reply_markup: dinnerWebAppMarkup() });
    return true;
  }
  const used = getTrialStatus(user.id).used;
  const selected = getPendingFirstRecipe(user.id);
  const trial = startTrial(user.id);
  if (!trial.active || !getSubscriptionAccess(user.id).active) { await sendTestOffer(chatId, user.id, true); return true; }
  if (!used) {
    recordEngagement(user.id, 'trial_activated');
    await queueTrialWelcome(user.id, chatId, { ready: false });
    addDinnerEvent(user.id, 'trial_started', { detail: { source: config.botPlatform } });
  }
  const text = '<b>Пробный период начался</b>\n\nПолный доступ до ' + escapeHtml(new Date(trial.expiresAt).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })) + ' МСК. Можно сохранять рецепты, составлять меню и список покупок. Карта не нужна, списаний нет.';
  const reply_markup = dinnerWebAppMarkup();
  try {
    await telegram('editMessageText', { chat_id: chatId, message_id: callback.message.message_id, text, parse_mode: 'HTML', reply_markup });
  } catch {
    await send(chatId, text, { reply_markup });
  }
  const recipeSent = await sendUnlockedFirstRecipe(chatId, user.id);
  if (!selected || recipeSent) {
    markTrialWelcomeReady(user.id);
    await deliverTrialWelcome(user.id, sendTrialWelcomeMessage);
  }
  return true;
}
export function canUsePlaylistImport(userId) { return getSubscriptionAccess(userId).active; }
function currentDinnerIntake(userId) {
  const profile = getFoodProfile(userId);
  return normalizeDinnerIntake({ ...profile, maxMinutes: profile.preferredMaxCookingTime, availableIngredients: getDinnerContext(userId), requestedCategories: getDinnerRequestCategories(userId), mealRequest: getDinnerMealRequest(userId) });
}
function prepareDinner(userId) {
  if (!config.chatRecipeGenerationEnabled) return null;
  try {
    const session = startDinner(userId, { prefetchOnly: true });
    if (!session.needsOnboarding && getSubscriptionAccess(userId).active) prefetchDinner(userId, session.sessionId);
    return session;
  } catch (error) {
    log('warn', 'telegram_dinner_prefetch_failed', { error: error.message });
    return null;
  }
}
async function sendDinnerEntry(chatId, userId, { skipOnboarding = false, firstStart = false } = {}) {
  if (hasCatalogFirstRecipe(userId)) { await sendCatalogContinuation(chatId, userId, latestPublicCatalogRecipe(userId)); return true; }
  if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, userId, { refused: false }); return true; }
  if (awaitingFirstRecipe(userId)) { await sendFirstRecipeBenefits(chatId, userId); return true; }
  if (userId && !skipOnboarding && !getFoodProfile(userId).onboardingCompleted) {
    const pending = getPendingIntent(userId);
    if (['dinner-intake', 'dinner-confirm'].includes(pending?.kind)) await resumeDinnerIntake(chatId, userId, pending);
    else await sendDinnerIntakePrompt(chatId, userId, { profileOnly: true, firstStart });
    return;
  }
  if (userId && canChooseFirstDinner(userId)) {
    const session = prepareDinner(userId);
    const sent = await send(chatId, 'Продолжим выбор ужина. Подберу три блюда с учётом ваших ответов. Выберите одно — рецепт сохранится в коллекции.', { reply_markup: dinnerWebAppMarkup() });
    const task = revealDinnerButton(chatId, sent?.message_id, userId, session?.sessionId);
    if (config.dinnerLlmEnabled) void task;
    else await task;
    return true;
  }
  if (userId) prepareDinner(userId);
}
let dinnerLaunchId = 0;
function dinnerWebAppMarkup() {
  const url = webAppUrl({ view: config.legacyRecipeFlowsEnabled ? 'dinner' : 'collection', launch: `${Date.now().toString(36)}-${++dinnerLaunchId}` });
  return url ? { inline_keyboard: [[{ text: config.legacyRecipeFlowsEnabled ? 'Открыть варианты ужина' : 'Открыть коллекцию', web_app: { url } }]] } : { inline_keyboard: [] };
}
function dinnerPreparingMarkup() {
  return { inline_keyboard: [[{ text: 'Готовим рецепты', callback_data: 'dinner:preparing' }]] };
}
function dinnerUnavailableMarkup() {
  return { inline_keyboard: [[{ text: 'Рецепты пока не готовы', callback_data: 'dinner:unavailable' }]] };
}
export async function revealDinnerButton(chatId, messageId, userId, sessionId) {
  if (!config.chatRecipeGenerationEnabled) return;
  if (!messageId || !sessionId) return;
  const finishAwaiting = async () => {
    await sendFirstRecipeBenefits(chatId, userId);
    try { await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } }); }
    catch (error) { log('warn', 'telegram_obsolete_dinner_keyboard_clear_failed', { userId, error }); }
  };
  try {
    const dinner = await recommendDinner(userId, sessionId);
    if (awaitingFirstRecipe(userId)) { await finishAwaiting(); return; }
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: dinner.recommendations.length ? dinnerWebAppMarkup() : dinnerUnavailableMarkup() });
    if (dinner.firstFreeRecipe && dinner.recommendation) {
      await sendFirstFreeRecipe(chatId, dinner.recommendation.recipe, { userId });
      if (!awaitingFirstRecipe(userId)) await sendTestOffer(chatId, userId);
    }
  } catch (error) {
    log('warn', 'telegram_dinner_open_button_reveal_failed', { error: error.message, userId });
    if (error.status === 402) {
      if (awaitingFirstRecipe(userId)) { await finishAwaiting(); return; }
      const first = getFirstRecipeResult(userId);
      const recipe = first?.recommendation?.recipe || first?.recipe;
      if (recipe) {
        await send(chatId, 'Первый бесплатный рецепт уже подготовлен. Показываю его ещё раз. Для нового подбора активируйте пробный период или подписку.');
        await sendFirstFreeRecipe(chatId, recipe, { userId });
      }
      await sendTestOffer(chatId, userId, true);
      await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
      return;
    }
    try { await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: dinnerUnavailableMarkup() }); }
    catch {}
  }
}
export async function sendDinnerProfilePrompt(chatId, userId) {
  await sendDinnerIntakePrompt(chatId, userId, { profileOnly: true });
}
async function sendDinnerIntakePrompt(chatId, userId, { profileOnly = false, firstStart = false } = {}) {
  if (!config.chatRecipeGenerationEnabled && !profileOnly) { await sendChatGenerationDisabled(chatId, userId); return; }
  const pending = getPendingIntent(userId);
  const intake = pending?.intake || currentDinnerIntake(userId);
  setPendingIntent(userId, { kind: 'dinner-intake', intake, profileOnly, ingredientsFirst: firstStart || Boolean(pending?.ingredientsFirst) });
  addDinnerEvent(userId, 'onboarding_started');
  if (firstStart) {
    await send(chatId, 'Уже ищу варианты для вашего ужина! 🍽\nНапишите или надиктуйте 2-3 главных продукта, которые у вас есть прямо сейчас, и на скольких человек готовим (например: фарш, макароны, сыр; на двоих).');
    recordProduct(userId, 'chat_prompt_delivered', { step: 'intake' });
    return;
  }
  if (profileOnly) {
    await send(chatId, '<b>Давай подберём ужин специально для тебя.</b>\n\n<b>Запишите голосовое сообщение</b>\nНажмите микрофон справа от поля ввода и за 30–60 секунд расскажите, на сколько человек готовим, есть ли дети, аллергия, сколько времени есть, какие блюда вы обычно любите и что хотите именно сегодня. Продукты дома можно назвать, если хотите.\n\nНапример: «На троих, с ребёнком, аллергия на орехи, до 30 минут. Любим пасту, не любим рыбу. Сегодня хотим азиатское с рисом».\n\nМожно ответить и текстом.');
    recordProduct(userId, 'chat_prompt_delivered', { step: 'intake' });
    return;
  }
  await send(chatId, '<b>Подберём ужин из того, что есть дома.</b>\n\n<b>Запишите голосовое сообщение</b>\nНажмите микрофон справа от поля ввода и за 30–60 секунд назовите продукты. Добавьте, на сколько человек готовите, есть ли дети, аллергия, сколько времени есть, какие блюда обычно любите и что хотите именно сегодня.\n\nНапример: «Есть курица, рис, лук и морковь. На троих, с ребёнком, аллергия на орехи, до 30 минут. Сегодня хотим азиатское с рисом».\n\nМожно дополнять по частям — я запомню сказанное раньше.');
    recordProduct(userId, 'chat_prompt_delivered', { step: 'intake' });
}

// Telegram may deliver both an unblock event and /start for the same tap.
const ENTRY_DEDUP_MS = 5000;
const recentDinnerEntries = new Map();
async function sendFirstDinnerEntry(chatId, userId, source) {
  const recent = recentDinnerEntries.get(userId);
  if (recent && recent.source !== source && Date.now() - recent.at < ENTRY_DEDUP_MS) return;
  await sendDinnerEntry(chatId, userId, { firstStart: true });
  const entry = { source, at: Date.now() };
  recentDinnerEntries.set(userId, entry);
  const pending = getPendingIntent(userId);
  if (['dinner-intake', 'dinner-confirm'].includes(pending?.kind)) setPendingIntent(userId, { ...pending, entrySentAt: entry.at, ...(source === 'unblocked' ? { unblockedAt: entry.at } : {}) });
  setTimeout(() => { if (recentDinnerEntries.get(userId) === entry) recentDinnerEntries.delete(userId); }, ENTRY_DEDUP_MS).unref();
}
async function resumeDinnerIntake(chatId, userId, pending, { unblocked = false } = {}) {
  if (!unblocked && pending?.unblockedAt && Date.now() - pending.unblockedAt < ENTRY_DEDUP_MS) return;
  if (unblocked && pending?.entrySentAt && Date.now() - pending.entrySentAt < ENTRY_DEDUP_MS) return;
  if (pending?.kind === 'dinner-confirm') await sendDinnerIntakeSummary(chatId, userId, pending.intake, pending);
  else await sendDinnerIntakePrompt(chatId, userId, { profileOnly: pending?.profileOnly || pending?.kind === 'dinner-onboarding-restart' });
  setPendingIntent(userId, { ...getPendingIntent(userId), entrySentAt: Date.now(), ...(unblocked ? { unblockedAt: Date.now() } : {}) });
}

async function sendDinnerIntakeSummary(chatId, userId, intake, { profileOnly = false } = {}) {
  if (!profileOnly && !intake.availableIngredients.length && !intake.mealRequest) { await send(chatId, 'Остальные ответы сохранил. Какие продукты есть дома? Можно написать или сказать голосом.');
    recordProduct(userId, 'chat_prompt_delivered', { step: 'confirmation' }); return; }
  if (!intake.householdSize) {
    await send(chatId, `${intake.availableIngredients.length ? `Записал продукты: <b>${escapeHtml(intake.availableIngredients.join(', '))}</b>.\n` : ''}На сколько человек готовим?`, { reply_markup: { inline_keyboard: [[1, 2, 3, 4, 5].map((size) => ({ text: String(size), callback_data: `dinner:size:${size}` }))] } });
    recordProduct(userId, 'chat_prompt_delivered', { step: 'confirmation' });
    return;
  }
  const categoryNames = Object.fromEntries(DINNER_CATEGORIES.map(([key, label]) => [key, label.toLocaleLowerCase('ru')]));
  const liked = Object.entries(intake.preferredCategories || {}).filter(([, value]) => value > 0).map(([key]) => categoryNames[key]).filter(Boolean);
  const disliked = Object.entries(intake.preferredCategories || {}).filter(([, value]) => value < 0).map(([key]) => categoryNames[key]).filter(Boolean);
  const requested = (intake.requestedCategories || []).map((key) => categoryNames[key]).filter(Boolean);
  for (const [dish, weight] of Object.entries(intake.dishPreferences || {})) (weight > 0 ? liked : disliked).push(dish);
  const lines = [
    '<b>Проверьте, правильно ли я понял</b>',
    ...(intake.availableIngredients.length ? [`Есть дома: ${escapeHtml(intake.availableIngredients.join(', '))}`] : []),
    `Готовим на: ${intake.householdSize}`,
    `Дети: ${intake.hasChildren === null ? 'не указано' : intake.hasChildren ? 'да' : 'нет'}`,
    `Аллергия и исключения: ${intake.excludedIngredients.length ? escapeHtml(intake.excludedIngredients.join(', ')) : 'не указаны'}`,
    `Время: ${intake.maxMinutes ? `до ${intake.maxMinutes} минут` : 'не указано'}`,
    `Сегодня обязательно: ${intake.mealRequest?.text ? escapeHtml(intake.mealRequest.text) : requested.length ? escapeHtml(requested.join(', ')) : 'не указано'}`,
    `Любим: ${liked.length ? escapeHtml(liked.join(', ')) : 'не указано'}`,
    `Не любим: ${disliked.length ? escapeHtml(disliked.join(', ')) : 'не указано'}`
  ];
  await send(chatId, lines.join('\n'), { reply_markup: { inline_keyboard: [[{ text: 'Верно · подобрать ужин', callback_data: 'dinner:confirm' }], [{ text: 'Дополнить или исправить', callback_data: 'dinner:redo' }]] } });
    recordProduct(userId, 'chat_prompt_delivered', { step: 'confirmation' });
}

async function handleDinnerIntakeMessage(message, user, pending) {
  identifyProductStep('intake');
  const text = message.text?.trim() || '';
  if (message.photo?.length || extractSharedUrl(text) || /^\/(?:save|find|search|help)(?:\s|$)/i.test(text)) { clearPendingIntent(user.id); return false; }
  if (text === '/skip') { await skipDinnerIntake(message.chat.id, user.id, pending); return true; }
  let transcript = text;
  if (message.voice || message.audio) {
    try { requireRecipeEntry(user.id); }
    catch (error) { if (error.status === 402) await sendTestOffer(message.chat.id, user.id, true); else await send(message.chat.id, escapeHtml(error.message)); return true; }
    try { await telegram('sendChatAction', { chat_id: message.chat.id, action: 'typing' }); transcript = (await interpretVoice(message, user)).text; }
    catch (error) { await send(message.chat.id, `Не расслышал голосовое: ${escapeHtml(error.message)} Можно сказать ещё раз или написать текстом.`); return true; }
  }
  if (!transcript) return true;
  let extracted = null;
  try { if (canReceiveFirstRecipe(user.id)) extracted = await extractDinnerIntake({ userId: user.id, transcript, profileOnly: Boolean(pending.profileOnly) && !pending.ingredientsFirst }); }
  catch (error) { log('warn', 'dinner_intake_fallback', { error: error.message, userId: user.id }); }
  const fallback = parseDinnerIntakeFallback(transcript, { bareCategoriesAsLikes: Boolean(pending.profileOnly) && !pending.ingredientsFirst });
  const patch = combineDinnerIntakeExtraction(extracted, fallback);
  // In the profile conversation unknown words are not a list of food at home.
  if (pending.profileOnly && !pending.ingredientsFirst && !extracted && !/(?:есть|дома|холодильник|продукт|остал)[^.!?\n]*\s/iu.test(transcript)) patch.availableIngredients = [];
  const intake = mergeDinnerIntake(pending.intake, patch);
  setPendingIntent(user.id, { kind: 'dinner-confirm', intake, profileOnly: Boolean(pending.profileOnly), ingredientsFirst: false });
  await sendDinnerIntakeSummary(message.chat.id, user.id, intake, pending);
  return true;
}

async function skipDinnerIntake(chatId, userId, pending) {
  if (pending.profileOnly) updateDinnerProfile(userId, { onboardingCompleted: true, tastePreferencesStatus: 'skipped' });
  else clearDinnerContext(userId);
  clearPendingIntent(userId);
  prepareDinner(userId);
  if (!config.chatRecipeGenerationEnabled) await sendChatGenerationDisabled(chatId, userId);
}

export async function handleDinnerIntakeCallback(callback) {
  const data = String(callback.data || '');
  if (!/^dinner:(?:skip|redo|confirm|preparing|unavailable|size:[1-9])$/.test(data) || callback.message?.chat?.type !== 'private' || !callback.from || String(callback.from.id) !== String(callback.message.chat.id)) return false;
  const user = resolvePrivateTelegramUser(callback.from), chatId = callback.message.chat.id;
  identifyProductUser(user.id);
  if (!config.legacyRecipeFlowsEnabled) { await telegram('answerCallbackQuery', { callback_query_id: callback.id }); await sendChatGenerationDisabled(chatId, user.id); return true; }
  if (awaitingFirstRecipe(user.id)) { await telegram('answerCallbackQuery', { callback_query_id: callback.id }); await sendFirstRecipeBenefits(chatId, user.id); return true; }
  if (['dinner:preparing', 'dinner:unavailable'].includes(data)) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: data === 'dinner:preparing' ? 'Рецепты ещё готовятся' : 'Не удалось подготовить рецепты. Попробуйте ещё раз позже.' });
    return true;
  }
  const pending = getPendingIntent(user.id);
  if (!pending || !['dinner-intake', 'dinner-confirm'].includes(pending.kind)) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Этот список уже неактуален', show_alert: true });
    return true;
  }
  if (data === 'dinner:skip') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    await skipDinnerIntake(chatId, user.id, pending);
    return true;
  }
  if (data === 'dinner:redo') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    if (pending?.intake) await send(chatId, `Что добавить или исправить? Напишите или скажите голосом только изменения. ${pending.profileOnly ? 'Семью' : 'Продукты, семью'}, аллергию, время и вкусы, о которых вы уже сказали, сохраню.`);
    else await sendDinnerIntakePrompt(chatId, user.id);
    return true;
  }
  if (!pending || pending.kind !== 'dinner-confirm') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Этот список уже неактуален', show_alert: true });
    return true;
  }
  if (data.startsWith('dinner:size:')) {
    const intake = normalizeDinnerIntake({ ...pending.intake, householdSize: Number(data.at(-1)) });
    setPendingIntent(user.id, { ...pending, kind: 'dinner-confirm', intake });
    await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    await sendDinnerIntakeSummary(chatId, user.id, intake, pending);
    return true;
  }
  if (!pending.profileOnly && !pending.intake.availableIngredients.length && !pending.intake.mealRequest) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Сначала назовите продукты или пожелание', show_alert: true }); return true; }
  if (!pending.intake.householdSize) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Сначала укажите число едоков', show_alert: true }); return true; }
  if (pending.profileOnly && !pending.intake.availableIngredients.length) {
    const intake = pending.intake;
    const current = getFoodProfile(user.id), hasTasteAnswers = Object.keys(intake.preferredCategories || {}).length > 0 || Object.keys(intake.dishPreferences || {}).length > 0;
    updateDinnerProfile(user.id, { householdType: intake.householdType, householdSize: intake.householdSize, hasChildren: intake.hasChildren, preferredMaxCookingTime: intake.maxMinutes, excludedIngredients: intake.excludedIngredients, preferredCategories: { ...current.preferredCategories, ...(intake.preferredCategories || {}) }, tastePreferencesStatus: current.tastePreferencesStatus === 'pending' ? hasTasteAnswers ? 'completed' : 'skipped' : current.tastePreferencesStatus, onboardingCompleted: true });
    updateDinnerProfile(user.id, { dishPreferences: { ...current.dishPreferences, ...intake.dishPreferences } });
    setDinnerContext(user.id, [], intake.requestedCategories || [], intake.mealRequest);
  } else confirmDinnerIntake(user.id, pending.intake);
  const dinnerSession = prepareDinner(user.id);
  clearPendingIntent(user.id);
  await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Ответы сохранены' });
  if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id); return true; }
  const replyMarkup = dinnerPreparingMarkup();
  let messageId = callback.message.message_id;
  try {
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: callback.message.message_id, reply_markup: replyMarkup });
  } catch (error) {
    log('warn', 'telegram_dinner_open_button_edit_failed', { error: error.message, userId: user.id });
    const message = await send(chatId, 'Ответы сохранены. Готовим рецепты.', { reply_markup: replyMarkup });
    messageId = message?.message_id;
  }
  const revealTask = revealDinnerButton(chatId, messageId, user.id, dinnerSession?.sessionId);
  if (config.dinnerLlmEnabled) void revealTask;
  else await revealTask;
  return true;
}
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x]);
const number = (value) => new Intl.NumberFormat('ru-RU').format(Number(value) || 0);

function usageMessage(userId) {
  const usage = aiUsageSummary(userId);
  const { reservations, totals, recent } = usage;
  const lines = [
    '<b>Использование сервиса</b>',
    `Запросы сегодня: <b>${number(reservations.today)}</b>`,
    `Запросы всего: <b>${number(reservations.total)}</b>`,
    '',
    '<b>Точные токены с момента включения мониторинга</b>',
    `Вход: ${number(totals.input_units)}`,
    `Выход: ${number(totals.output_units)} · reasoning: ${number(totals.reasoning_units)}`,
    `Всего: <b>${number(totals.total_units)}</b> · кэшировано на входе: ${number(totals.cached_input_units)}`,
    `Успешно: ${number(totals.successful)} · ошибок: ${number(totals.failed)}`
  ];
  if (recent.length) {
    lines.push('', '<b>Последние запросы</b>');
    for (const row of recent) lines.push(`• ${escapeHtml(row.operation)} · ${escapeHtml(row.status)} · ${number(row.input_units)} + ${number(row.output_units)} = ${number(row.total_units)}${row.error_code ? ` · ${escapeHtml(row.error_code)}` : ''}`);
  }
  return lines.join('\n');
}

export function webAppUrl(params = {}) {
  const origin = (config.botPlatform === 'telegram' && process.env.TELEGRAM_MINI_APP_ORIGIN) || config.appUrl;
  if (!origin?.startsWith('https://')) return null;
  const url = new URL(origin);
  url.pathname = '/app';
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  return url.toString();
}

export async function configureTelegramMenuButton() {
  if (config.botPlatform === 'max') return;
  const url = webAppUrl({ view: 'meal-plan', v: 'week-1' });
  if (!url) throw new Error('APP_URL is not configured for the Telegram menu button');
  await telegram('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Меню', web_app: { url } } });
  await telegram('setMyCommands', { commands: [
    { command: 'collection', description: 'Мои рецепты, меню и покупки' },
    { command: 'save', description: 'Сохранить рецепт' },
    { command: 'feedback', description: 'Обратная связь: вопрос, предложение или жалоба' },
    ...(!config.testContour ? [{command:'interview',description:'Добровольное интервью об ужине'}] : []),
    { command: 'cancel', description: 'Отменить текущее действие' }, { command: 'help', description: 'Как пользоваться ботом' }
  ], scope: { type: 'all_private_chats' } });
}

const supportTransport = {send,notify:sendFeedbackNotification,escape:escapeHtml};
function sendWithHelp(chatId,text,buttons=[]) {
  return send(chatId,text+backupContact,{reply_markup:{inline_keyboard:[...buttons,helpRow]}});
}

export async function sendSupportReply({recipient,text,caseId,number}) {
  if(!privateSupportChat({type:'private',id:recipient},{id:recipient}) ||
      typeof text!=='string' || !text.trim() || text.length>3200 || !/^[0-9a-f]{10}$/i.test(number))throw Error('Invalid support reply');
  const url=webAppUrl({view:'family-menu',entry:'family'});
  const body='Обращение №'+number+'\n\n'+escapeHtml(text.trim())+backupContact;
  if(body.length>3900)throw Error('Support reply too long');
  const result=await send(recipient,body,
    {...replyOptions(url,caseId),link_preview_options:{is_disabled:true}});
  if(result?.chat && String(result.chat.id)!==String(recipient))throw Error('Unexpected support recipient');
  return result?.message_id ?? result;
}

export async function sendFeedbackNotification(row) {
  const ref = row.caseNumber ? '№'+escapeHtml(row.caseNumber) : escapeHtml(row.id);
  const draft = row.draftText && row.message.length+row.draftText.length<3450
    ? '\n\nЧерновик ответа\n'+escapeHtml(row.draftText) : '';
  const details = 'Обращение: '+ref+'\n\n'+escapeHtml(row.message)+draft;
  if (config.botPlatform === 'max') {
    if (!feedbackRouteReady()) throw new Error('MAX feedback recipient is not configured');
    await send(`max:${config.maxFeedbackUserId}`, `<b>Обратная связь · MAX</b>\n\nОт: ${escapeHtml(row.display_name)}${row.username ? ` (@${escapeHtml(row.username)})` : ''}\nMAX ID: ${escapeHtml(row.telegram_id.replace(/^max:/, ''))}\n${details}`);
    return;
  }
  if (!config.telegramToken || config.telegramToken === 'local-preview-only') throw new Error('Feedback delivery unavailable');
  const name = escapeHtml(row.display_name);
  const sender = `<a href="tg://user?id=${row.telegram_id}">${name}</a>${row.username ? ` (@${escapeHtml(row.username)})` : ''}`;
  const author=row.source==='site'?'Источник: сайт':`От: ${sender}\nTelegram ID: ${row.telegram_id}\nИсточник: ${['chat','telegram'].includes(row.source) ? 'чат бота' : 'приложение'}`;
  await send(config.feedbackChatId, `<b>Обратная связь${config.testContour ? ' · тестовый бот' : ''}</b>\n\n${author}\n${details}`, { link_preview_options: { is_disabled: true } });
}

export async function sendNotificationReminder(delivery) {
  if (!config.legacyDinnerNotificationsEnabled) throw Object.assign(new Error('Подборки по расписанию отключены'), { status: 410 });
  if (digestMember(delivery.userId)) return sendDigestBatch(delivery,{send:telegram,url:webAppUrl});
  const url = webAppUrl({ view: 'dinner', notification: delivery.id });
  if (!url) throw new Error('APP_URL is not configured for notifications');
  await send(delivery.telegramId, '<b>Пора выбрать, что приготовить</b>\n\nЯ подготовил три варианта с учётом твоих вкусов и ограничений.', {
    reply_markup: { inline_keyboard: [[{ text: 'Посмотреть подборку', web_app: { url } }]] }
  });
}

export async function sendNotificationRecipeLink(delivery, recipe) {
  const url = webAppUrl({ recipe: recipe.id });
  if (!url) throw new Error('APP_URL is not configured for notifications');
  const dialogue = delivery.userId ? captureDinnerDialogue(delivery.userId, recipe) : null;
  await send(delivery.telegramId, `<b>Выбрано: ${escapeHtml(recipe.title)}</b>\n\nСсылка на рецепт — в кнопке ниже.`, {
    reply_markup: dialogue ? dialogueButtons(delivery.userId, dialogue) : { inline_keyboard: [[{ text: 'Открыть рецепт', web_app: { url } }]] }
  });
}

export function detectIntent(text, { hasPhoto = false, hasUrl = false } = {}) {
  const value = String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru');
  if (hasPhoto || hasUrl) return 'save';
  const save = /(?:^|\s)(?:\/?save|сохрани|сохранить|добавь|добавить|запиши|записать)(?:\s|$)/iu.test(value);
  const search = /(?:^|\s)(?:\/?(?:find|search)|найди|найти|покажи|подбери|подобрать|посоветуй|что\s+(?:мне\s+)?приготовить|что\s+сделать|хочу\s+приготовить)(?:\s|$|[?.!,])/iu.test(value);
  if (save && !search) return 'save';
  if (search && !save) return 'search';
  if (save && search) return 'ambiguous';
  if (value.length >= 80 && /(?:ингредиент|приготовлен|нареж|добав|смеш|ложк|\b\d+\s*(?:г|гр|мл|мин))/iu.test(value)) return 'save';
  return value.length < 80 ? 'search' : 'ambiguous';
}

export function extractSharedUrl(text) {
  const match = String(text || '').match(/https?:\/\/[^\s<>]+/i);
  return match ? match[0].replace(/[),.;!?]+$/, '') : null;
}

async function downloadTelegramFile(fileId, maxBytes) {
  if (config.botPlatform === 'max') return safeFetchBuffer(fileId, maxBytes);
  const info = await telegram('getFile', { file_id: fileId });
  if (info.file_size && info.file_size > maxBytes) throw Object.assign(new Error('Файл слишком большой'), { status: 413 });
  const response = await fetch(`${fileBase()}/${info.file_path}`, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Object.assign(new Error('Не удалось скачать Telegram-файл'),{status:response.status});
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw Object.assign(new Error('Файл слишком большой'), { status: 413 });
  return { buffer, path: info.file_path };
}

function maxPhotoMime(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw new Error('Пришлите фото рецепта в формате JPEG, PNG или WebP.');
}

export async function interpretVoice(message, user, adapters = {}) {
  requireRecipeEntry(user.id);
  const media = message.voice || message.audio;
  if (!media || (config.botPlatform !== 'max' && !Number.isFinite(media.duration)) || (Number.isFinite(media.duration) && media.duration > 120)) throw Object.assign(new Error('Пришлите голосовое длительностью до 2 минут.'), { code: 'VOICE_TOO_LONG' });
  const download = adapters.download || downloadTelegramFile;
  const transcribe = adapters.transcribe || transcribeAudio;
  const { buffer, path = 'voice.ogg' } = await download(media.file_id, config.maxUploadBytes);
  const inspection = config.botPlatform === 'max' ? await (adapters.inspectAudio || inspectMaxAudio)(buffer) : null;
  const mime = inspection?.mime || media.mime_type || 'audio/ogg';
  const extension = inspection?.extension || (mime.includes('ogg') ? 'ogg' : mime.includes('mpeg') ? 'mp3' : mime.includes('mp4') ? 'm4a' : mime.includes('wav') ? 'wav' : 'ogg');
  const originalName = path.split('/').at(-1) || `voice.${extension}`;
  const filename = originalName.replace(/\.[^.]+$/, '') + `.${extension}`;
  const text = String(await transcribe({ userId: user.id, buffer, mime, filename })).trim();
  if (text.length < 3) throw Object.assign(new Error('Не удалось уверенно расслышать запрос. Скажите ещё раз или напишите текстом.'), { code: 'VOICE_UNCLEAR' });
  return { text, sourceKey: `${config.botPlatform}-voice:${media.file_unique_id || media.file_id}` };
}

function recipeButton(recipe, { groupMode = false, userId = recipe.user_id } = {}) {
  if (groupMode) return undefined;
  if (awaitingFirstRecipe(userId) && !isPublicCatalogRecipe(userId, recipe.id)) return firstRecipeBenefitsMarkup();
  const url = webAppUrl({ recipe: recipe.id });
  return url ? { inline_keyboard: [[{ text: 'Открыть рецепт', web_app: { url } }]] } : undefined;
}

function dialogueButtons(userId, dialogue) {
  const rows = [];
  // Keep explicit save/skip semantics for generated proposals.
  if (dialogue.suggestionId && !dialogue.savedRecipeId && !dialogue.notSaved) rows.push([{ text: 'Сохранить', callback_data: `suggest:save:${dialogue.suggestionId}` }, { text: 'Не сохранять', callback_data: `suggest:skip:${dialogue.suggestionId}` }]);
  else if (!dialogue.suggestionId && !getRecipe(userId, dialogue.recipe.id)) rows.push([{ text: 'Сохранить', callback_data: `dialog:save:${dialogue.id}` }]);
  if (!dialogue.retired && config.chatRecipeGenerationEnabled) {
    rows.push([{ text: 'Не хочу', callback_data: `dialog:refuse:${dialogue.id}` }, { text: 'Другой вариант', callback_data: `dialog:other:${dialogue.id}` }]);
    rows.push([{ text: 'Изменить пожелания', callback_data: `dialog:edit:${dialogue.id}` }]);
  }
  if (dialogue.suggestionId && !dialogue.savedRecipeId) rows.push([{ text: 'Открыть рецепт', callback_data: `dialog:open:${dialogue.id}` }]);
  else {
    const url = webAppUrl({ recipe: dialogue.savedRecipeId || dialogue.recipe.id });
    rows.push([url ? { text: 'Открыть рецепт', web_app: { url } } : { text: 'Открыть рецепт', callback_data: `dialog:open:${dialogue.id}` }]);
  }
  return { inline_keyboard: rows };
}

function rejectionButtons(dialogue) {
  return { inline_keyboard: [
    [{ text: 'Не хочу', callback_data: `dialog:other:${dialogue.id}` }],
    [{ text: 'Долго готовить', callback_data: `dialog:slow:${dialogue.id}` }, { text: 'Нет продуктов', callback_data: `dialog:missing:${dialogue.id}` }],
    [{ text: 'Недавно ели', callback_data: `dialog:recent:${dialogue.id}` }, { text: 'Не нравится', callback_data: `dialog:dislike:${dialogue.id}` }],
    [{ text: 'Отмена', callback_data: `dialog:cancel:${dialogue.id}` }]
  ] };
}

async function retireDialoguePrompt(chatId, userId, dialogue, text = 'Уточнение завершено.') {
  if (!dialogue) return;
  updateRecipeDialogue(userId, dialogue.id, { awaitingEdit: false, promptKind: null, promptMessageId: null });
  if (!dialogue.promptMessageId) return;
  try {
    await telegram('editMessageText', { chat_id: chatId, message_id: dialogue.promptMessageId, text, reply_markup: { inline_keyboard: [] } });
  } catch (error) { log('warn', 'telegram_dialogue_prompt_retire_failed', { userId, error }); }
}

async function retireDialogueCard(chatId, userId, dialogue) {
  if (!dialogue) return;
  const updated = updateRecipeDialogue(userId, dialogue.id, { retired: true });
  if (!dialogue.messageId) return;
  try {
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: dialogue.messageId, reply_markup: dialogueButtons(userId, updated) });
  } catch (error) { log('warn', 'telegram_dialogue_card_retire_failed', { userId, error }); }
}

async function sendDialoguePrompt(chatId, userId, dialogue, kind, text, reply_markup) {
  await retireDialoguePrompt(chatId, userId, getRecipeDialogue(userId, dialogue.id), 'Предыдущее уточнение отменено.');
  const sent = await send(chatId, text, { reply_markup });
  updateRecipeDialogue(userId, dialogue.id, { promptKind: kind, promptMessageId: sent?.message_id || null,
    awaitingEdit: kind === 'missing' ? 'missing' : kind === 'edit' });
}

function rememberDialogueCard(options, sent) {
  if (options.dialogue) updateRecipeDialogue(options.userId, options.dialogue.id, { messageId: sent?.message_id || null });
}

async function sendRecipeCard(chatId, recipe, options = {}) {
  const userId = options.userId || recipe.user_id;
  if (awaitingFirstRecipe(userId)) { await sendFirstRecipeBenefits(chatId, userId, options); return; }
  const caption = `<b>${escapeHtml(recipe.title)}</b>${recipe.sourceName ? `\n${escapeHtml(recipe.sourceName)}` : ''}`;
  const reply_markup = options.dialogue ? dialogueButtons(options.userId, options.dialogue) : recipeButton(recipe, options);
  const photo = recipe.thumbnailUrl?.startsWith('/assets/dinner/') && config.appUrl ? new URL(recipe.thumbnailUrl, config.appUrl).toString() : recipe.thumbnailUrl;
  if (photo) {
    try { const sent = await telegram('sendPhoto', { chat_id: chatId, photo, caption, parse_mode: 'HTML', reply_markup }); rememberDialogueCard(options, sent); return; }
    catch (error) { log('warn', 'telegram_preview_failed', { error, recipeId: recipe.id }); }
  }
  const sent = await send(chatId, `${caption}\n<i>У источника нет доступного превью.</i>`, { reply_markup });
  rememberDialogueCard(options, sent);
}

export async function sendFirstFreeRecipe(chatId, recipe, options = {}) {
  const userId = options.userId || recipe.user_id;
  if (awaitingFirstRecipe(userId)) { await sendFirstRecipeBenefits(chatId, userId, options); return; }
  if (userId) assertFirstRecipeReadable(userId, recipe.id);
  if (config.legacyRecipeFlowsEnabled && options.userId && !options.dialogue) options = { ...options, dialogue: captureDinnerDialogue(options.userId, recipe) };
  const ingredients = (recipe.ingredients || []).map(item => [item.quantity, item.unit, item.name || item.raw].filter(value => value !== null && value !== undefined && value !== '').join(' ')).join('\n');
  const steps = (recipe.steps || []).map((step, index) => `${index + 1}. ${step.text || step}`).join('\n');
  const n = recipe.nutrition;
  const nutrition = n ? `\n${n.calories} ккал · Б ${n.protein} г · Ж ${n.fat} г · У ${n.carbs} г${n.source === 'calculated' ? '\nПримерный расчёт' : ''}` : '';
  const detail = `${recipe.title}${nutrition}${recipe.description ? `\n${recipe.description}` : ''}\n\nИнгредиенты\n${ingredients}\n\nПриготовление\n${steps}`;
  const chunks = []; let current = '';
  for (const character of detail) { const escaped = escapeHtml(character); if (current.length + escaped.length > 3500) { chunks.push(current); current = ''; } current += escaped; }
  if (current) chunks.push(current);
  for (const part of chunks.slice(0, -1)) await send(chatId, part);
  const sent = await send(chatId, chunks.at(-1) || '', { reply_markup: options.dialogue ? dialogueButtons(options.userId, options.dialogue) : recipeButton(recipe, { userId }) });
  if (userId && !options.groupMode && recipe.ingredients?.length && recipe.steps?.length) recordEngagement(userId, 'recipe_delivered', { key: recipeKey(recipe) });
  rememberDialogueCard(options, sent);
}

function captureDinnerDialogue(userId, recipe) {
  const mealRequest = getDinnerMealRequest(userId) || normalizeMealRequest({ text: 'Подбери ужин', kind: 'open' });
  return createRecipeDialogue(userId, { query: mealRequest.text, mealRequest, recipe, rejectedRecipes: [], messages: [{ role: 'assistant', text: recipe.title }] });
}

async function sendSearchResults(chatId, user, query, { groupMode = false, sourceType = 'text', dialogue: previous = null, mealRequest = null, rejectedRecipes = [], feedbackText = null } = {}) {
  if (!groupMode && !config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id); return []; }
  const normalizedQuery = String(query).replace(/^\/?(?:find|search|найди|найти|покажи|подбери|подобрать|посоветуй)(?:\s+|$)/iu, '').trim();
  if (!normalizedQuery) { await send(chatId, 'Напишите, что хотите приготовить. Например: «Найди ужин с курицей».'); return []; }
  if (!groupMode) {
    const active = getRecipeDialogue(user.id);
    await retireDialoguePrompt(chatId, user.id, active, 'Уточнение отменено: начат новый подбор.');
    await send(chatId, feedbackText || (sourceType === 'audio' ? 'Подбираю рецепт по голосовому пожеланию…' : `Подбираю рецепт по запросу «<b>${escapeHtml(normalizedQuery)}</b>»…`));
    try {
      const result = await resolveRecipeRequest(user.id, normalizedQuery, { mealRequest, rejectedRecipes });
      await retireDialogueCard(chatId, user.id, active);
      const dialogue = createRecipeDialogue(user.id, { query: result.query || normalizedQuery,
        mealRequest: result.mealRequest || parseMealRequest(normalizedQuery), rejectedRecipes,
        recipe: result.recipe || result.suggestion.recipe, suggestionId: result.suggestion?.id || null,
        taskId: previous?.taskId || previous?.id || null,
        messages: [...(previous?.messages || []), { role: 'user', text: normalizedQuery }, { role: 'assistant', text: (result.recipe || result.suggestion.recipe).title }].slice(-8) });
      if (result.kind === 'existing') {
        await send(chatId, 'Нашёл подходящий готовый рецепт.');
        if (result.firstFreeRecipe) await sendFirstFreeRecipe(chatId, result.recipe, { dialogue, userId: user.id });
        else await sendRecipeCard(chatId, result.recipe, { dialogue, userId: user.id });
        if (!awaitingFirstRecipe(user.id)) await sendTestOffer(chatId, user.id);
        return [result.recipe];
      }
      await sendSuggestion(chatId, result.suggestion, { userId: user.id, dialogue });
      if (!awaitingFirstRecipe(user.id)) await sendTestOffer(chatId, user.id);
    } catch (error) {
      log('error', 'telegram_requested_recipe_failed', { error, userId: user.id });
      if (error.status === 402) { await sendTestOffer(chatId, user.id, true); return []; }
      productError(error.status || 500);
      await send(chatId, error.code==='RECIPE_SAFETY_REFUSAL' || error.errorCode==='provider_refusal' ? escapeHtml(error.message) : `Не получилось составить рецепт: ${escapeHtml(error.message)}`);
    }
    return [];
  }
  const results = searchRecipes(user.id, normalizedQuery).filter((recipe) => recipe.status === 'ready').slice(0, 8);
  if (!results.length) {
    if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id, { groupMode }); return []; }
    const offerId = createSearchOffer(user.id, normalizedQuery);
    await send(chatId, `В ${groupMode ? 'коллекции владельца группы' : 'вашей коллекции'} ничего подходящего для «<b>${escapeHtml(normalizedQuery)}</b>» нет. Создать новый рецепт по этому запросу или поискать ещё?${groupMode ? '\nВыбрать может только владелец коллекции.' : ''}`, { reply_markup: { inline_keyboard: [[{ text: 'Создать новый рецепт', callback_data: `offer:create:${offerId}` }], [{ text: 'Поищу ещё', callback_data: `offer:skip:${offerId}` }]] } });
    return [];
  }
  const allUrl = groupMode ? null : webAppUrl({ view: 'results', q: normalizedQuery });
  await send(chatId, `Как понял: ищу ${groupMode ? 'в коллекции владельца группы' : 'в вашей коллекции'} «<b>${escapeHtml(normalizedQuery)}</b>».\nНашёл: ${results.length}.`, allUrl ? { reply_markup: { inline_keyboard: [[{ text: 'Все результаты', web_app: { url: allUrl } }]] } } : {});
  for (const recipe of results.slice(0, 3)) await sendRecipeCard(chatId, recipe, { groupMode, userId: user.id });
  return results;
}

export async function sendSuggestion(chatId, suggestion, { groupMode = false, userId = null, dialogue = null } = {}) {
  if (awaitingFirstRecipe(userId)) { await sendFirstRecipeBenefits(chatId, userId, { userId, dialogue }); return; }
  if (userId) assertFirstRecipeReadable(userId, `suggestion:${suggestion.id}`);
  const recipe = suggestion.recipe;
  const ingredients = recipe.ingredients.map((item) => `• ${[item.quantity, item.unit, item.name || item.raw].filter((x) => x !== null && x !== '' && x !== undefined).join(' ')}`).join('\n');
  const steps = recipe.steps.map((item, index) => `${index + 1}. ${item.text}`).join('\n');
  const detail = `${recipe.title}\nСоздано в «Рецептах»${recipe.description ? `\n${recipe.description}` : ''}\n\nИнгредиенты\n${ingredients}\n\nПриготовление\n${steps}${recipe.warnings?.length ? `\n\nОбратите внимание\n${recipe.warnings.join('\n')}` : ''}`;
  const buttons = dialogue ? dialogueButtons(userId, dialogue) : { inline_keyboard: [[{ text: 'Добавить в мои рецепты', callback_data: `suggest:save:${suggestion.id}` }], [{ text: 'Не добавлять', callback_data: `suggest:skip:${suggestion.id}` }]] };
  const sent = await send(chatId, `${escapeHtml(detail.slice(0, 3300))}\n\nДобавить этот рецепт в коллекцию?${groupMode ? ' Подтвердить может только владелец коллекции.' : ''}`, { reply_markup: buttons });
  if (!groupMode && userId && detail.length <= 3300 && recipe.ingredients?.length && recipe.steps?.length) recordEngagement(userId, 'recipe_delivered', { key: recipeKey(recipe) });
  if (dialogue) updateRecipeDialogue(userId, dialogue.id, { messageId: sent?.message_id || null });
  if (!groupMode && userId) setPendingIntent(userId, { kind: 'recipe-suggestion', suggestionId: suggestion.id, messageId: sent?.message_id || null });
}

function clearMatchingSuggestionIntent(userId, suggestionId) {
  const pending = getPendingIntent(userId);
  if (pending?.kind === 'recipe-suggestion' && pending.suggestionId === suggestionId) clearPendingIntent(userId);
}

async function removeSuggestionButtons(chatId, messageId, userId) {
  if (!messageId) return;
  try {
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
  } catch (error) {
    log('warn', 'telegram_suggestion_buttons_remove_failed', { error: error.message, userId, chatId, messageId });
  }
}

async function saveDialogueRecipe(chatId, user, dialogue) {
  let recipe;
  if (dialogue.suggestionId) {
    const suggestion = getRecipeSuggestion(user.id, dialogue.suggestionId);
    if (!suggestion) { await send(chatId, 'Предложение больше недоступно. Попросите подобрать рецепт ещё раз.'); return; }
    assertSuggestionCurrent(user.id, suggestion);
    recipe = saveRecipeSuggestion(user.id, dialogue.suggestionId);
    clearMatchingSuggestionIntent(user.id, dialogue.suggestionId);
  } else {
    assertSuggestionCurrent(user.id, { query: dialogue.query, mealRequest: dialogue.mealRequest, recipe: dialogue.recipe });
    recipe = saveDinnerRecipe(user.id, dialogue.recipe.id, dialogue.recipe);
  }
  if (!recipe) { await send(chatId, 'Не удалось сохранить рецепт. Попробуйте ещё раз.'); return; }
  const updated = updateRecipeDialogue(user.id, dialogue.id, { savedRecipeId: recipe.id });
  if (dialogue.messageId) {
    try { await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: dialogue.messageId, reply_markup: dialogueButtons(user.id, updated) }); }
    catch (error) { log('warn', 'telegram_dialogue_buttons_update_failed', { userId: user.id, error }); }
  }
  void ensureRecipeImage(user.id, recipe);
  await send(chatId, `Сохранено: <b>${escapeHtml(recipe.title)}</b>.`, { reply_markup: recipeButton(recipe) });
}

async function applyDialogueAction(chatId, user, dialogue, decision, text) {
  await retireDialoguePrompt(chatId, user.id, getRecipeDialogue(user.id, dialogue.id),
    ['replace', 'refine', 'new', 'reset'].includes(decision.action) ? 'Уточнение закрыто: продолжаем подбор.' : 'Уточнение закрыто.');
  if (decision.action === 'save') { await saveDialogueRecipe(chatId, user, dialogue); return; }
  if (decision.action === 'skip-save') {
    if (dialogue.suggestionId) clearMatchingSuggestionIntent(user.id, dialogue.suggestionId);
    await send(chatId, 'Рецепт не добавлен. Можно выбрать другой вариант или изменить пожелания.');
    return;
  }
  if (decision.action === 'reset') {
    clearRecipeDialogue(user.id); clearPendingIntent(user.id);
    if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id); return; }
    await send(chatId, 'Начнём новый подбор. Что хотите приготовить?'); return;
  }
  if (decision.action === 'new') {
    clearPendingIntent(user.id);
    await sendSearchResults(chatId, user, decision.query || text); return;
  }
  if (decision.action === 'preference') {
    await handleDinnerIntakeMessage({ chat: { id: chatId }, text }, user,
      { kind: 'dinner-intake', intake: currentDinnerIntake(user.id), profileOnly: true });
    return;
  }
  if (decision.action === 'replace' || decision.action === 'refine') {
    const mealRequest = decision.patch ? refineDialogueRequest(dialogue, decision.patch)
      : normalizeMealRequest(decision.mealRequest) || dialogue.mealRequest;
    const query = decision.action === 'refine' ? mealRequest?.text || decision.query || dialogue.query : dialogue.query;
    const rejectedRecipes = rejectDialogueRecipe(dialogue, { mealRequest, action: decision.action });
    // Repeated taps on this card must not bring back its rejected recipe.
    updateRecipeDialogue(user.id, dialogue.id, { rejectedRecipes, awaitingEdit: false });
    clearPendingIntent(user.id);
    await sendSearchResults(chatId, user, query, { dialogue, mealRequest, rejectedRecipes,
      feedbackText: decision.action === 'replace'
        ? `Подбираю другой рецепт с прежними условиями: <b>${escapeHtml(dialogue.query)}</b>.`
        : `Учитываю изменения. Подбираю рецепт: <b>${escapeHtml(query)}</b>.` });
    return;
  }
  const answer = decision.answer?.trim() || 'Хотите другой вариант, изменить условия или задать вопрос об этом рецепте?';
  updateRecipeDialogue(user.id, dialogue.id, { awaitingEdit: false,
    messages: [...(dialogue.messages || []), { role: 'user', text }, { role: 'assistant', text: answer }].slice(-8) });
  await send(chatId, escapeHtml(answer.slice(0, 3500)));
}

async function handleRecipeDialogueText(chatId, user, text, dialogue) {
  let decision = localDialogueAction(text);
  if (!config.chatRecipeGenerationEnabled && !['save', 'skip-save', 'reset', 'preference'].includes(decision?.action)) {
    await sendChatGenerationDisabled(chatId, user.id); return;
  }
  if (dialogue.awaitingEdit === 'missing' && !decision) decision = localDialogueAction(`без ${text}`);
  try {
    if (!decision) {
      requireRecipeEntry(user.id);
      decision = await interpretRecipeDialogue({ userId: user.id, text, dialogue, profile: getFoodProfile(user.id), history: getDinnerHistory(user.id) });
    }
    if (decision.action === 'replace' && /долго готовить|быстрее/iu.test(text)) {
      const minutes = dialogue.recipe.totalMinutes ?? ((dialogue.recipe.prepMinutes || 0) + (dialogue.recipe.cookMinutes || 0));
      decision = { action: 'refine', patch: normalizeMealRequest({ text: `до ${Math.max(5, Math.min(30, minutes - 5))} минут`, kind: 'open', maxMinutes: Math.max(5, Math.min(30, minutes - 5)) }) };
    }
    await applyDialogueAction(chatId, user, dialogue, decision, text);
  } catch (error) {
    log('error', 'telegram_dialogue_failed', { error, userId: user.id });
    if (error.status === 402) await sendTestOffer(chatId, user.id, true);
    else await send(chatId, 'Не получилось обработать ответ. Контекст сохранён. Повторите сообщение или воспользуйтесь кнопками под рецептом.');
  }
}

export async function handleRecipeDialogueCallback(callback) {
  const match = String(callback.data || '').match(/^dialog:(refuse|other|edit|open|save|slow|missing|recent|dislike|cancel):([0-9a-f-]{36})$/iu);
  if (!match) return false;
  if (callback.message?.chat?.type !== 'private' || String(callback.message.chat.id) !== String(callback.from?.id)) return true;
  const user = resolvePrivateTelegramUser(callback.from), chatId = callback.message.chat.id;
  identifyProductUser(user.id);
  if (awaitingFirstRecipe(user.id)) { await telegram('answerCallbackQuery', { callback_query_id: callback.id }); await sendFirstRecipeBenefits(chatId, user.id); return true; }
  let dialogue = getRecipeDialogue(user.id, match[2]);
  if (!dialogue) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Рецепт больше недоступен', show_alert: true }); return true;
  }
  const active = getRecipeDialogue(user.id);
  const action = match[1], readOrSave = ['open', 'save'].includes(action);
  if (!config.chatRecipeGenerationEnabled && !readOrSave && action !== 'cancel') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    await sendChatGenerationDisabled(chatId, user.id); return true;
  }
  const reason = ['slow', 'missing', 'recent', 'dislike'].includes(action);
  const fromPrompt = dialogue.promptMessageId && callback.message.message_id === dialogue.promptMessageId;
  const staleCard = dialogue.messageId && callback.message.message_id !== dialogue.messageId && !fromPrompt;
  if (!readOrSave && (!active || active.id !== dialogue.id || dialogue.retired || staleCard
    || (reason && (dialogue.promptKind !== 'rejection' || !fromPrompt)) || (action === 'cancel' && !fromPrompt))) {
    // Clean up legacy keyboards too; their message IDs were not stored by the
    // earlier release, but the clicked callback gives us the exact message.
    try {
      if (reason || action === 'cancel') await telegram('editMessageText', { chat_id: chatId, message_id: callback.message.message_id,
        text: 'Это уточнение закрыто. Продолжайте с последним рецептом.', reply_markup: { inline_keyboard: [] } });
      else await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: callback.message.message_id,
        reply_markup: dialogueButtons(user.id, { ...dialogue, retired: true }) });
    } catch (error) { log('warn', 'telegram_stale_dialogue_buttons_cleanup_failed', { userId: user.id, error }); }
    await telegram('answerCallbackQuery', { callback_query_id: callback.id,
      text: 'Это действие уже устарело. Используйте кнопки под последним рецептом.', show_alert: true });
    return true;
  }
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  if (action === 'refuse') {
    clearPendingIntent(user.id);
    await sendDialoguePrompt(chatId, user.id, dialogue, 'rejection',
      `Не хотите «${escapeHtml(dialogue.recipe.title)}»? Можно выбрать причину или нажать «Не хочу» — подберу другой вариант с прежними условиями.`, rejectionButtons(dialogue));
  } else if (action === 'cancel') {
    await retireDialoguePrompt(chatId, user.id, dialogue, 'Уточнение отменено. Текущий рецепт и пожелания сохранены.');
  } else if (action === 'edit' || action === 'missing') {
    clearPendingIntent(user.id);
    await sendDialoguePrompt(chatId, user.id, dialogue, action, action === 'missing'
      ? `Каких продуктов нет для «${escapeHtml(dialogue.recipe.title)}»? Напишите или скажите голосом — исключу их из текущего подбора.`
      : `Текущие пожелания: <b>${escapeHtml(dialogue.query)}</b>.\nЧто изменить? Напишите или скажите голосом только изменения. Остальные условия сохраню.`,
      { inline_keyboard: [[{ text: 'Отмена', callback_data: `dialog:cancel:${dialogue.id}` }]] });
  } else if (action === 'open') {
    // Opening an old recipe is read-only: it must not steal the active task.
    await sendFirstFreeRecipe(chatId, dialogue.recipe, active?.id === dialogue.id ? { dialogue, userId: user.id } : {});
  } else await handleRecipeDialogueText(chatId, user, ({ save: 'сохрани', slow: 'долго готовить', recent: 'недавно ели', dislike: 'не нравится' })[action] || 'другой вариант', dialogue);
  return true;
}

export async function handleSuggestionCallback(callback) {
  const match = String(callback.data || '').match(/^(suggest|offer):(save|skip|create):([0-9a-f-]{36})$/i);
  if (!match || !callback.message?.chat || !callback.from) return;
  const chat = callback.message.chat;
  const groupMode = ['group', 'supergroup'].includes(chat.type);
  const owner = groupMode ? getActiveTelegramGroup(chat.id) : resolvePrivateTelegramUser(callback.from);
  if (!owner || (groupMode && String(owner.telegram_id) !== String(callback.from.id))) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Выбрать может только владелец коллекции', show_alert: true });
    return;
  }
  const userId = groupMode ? owner.owner_user_id : owner.id;
  if (!config.chatRecipeGenerationEnabled && match[1] === 'offer' && match[2] === 'create') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    await sendChatGenerationDisabled(chat.id, userId, { groupMode }); return;
  }
  if (awaitingFirstRecipe(userId)) { await telegram('answerCallbackQuery', { callback_query_id: callback.id }); await sendFirstRecipeBenefits(chat.id, userId); return; }
  const proposal = match[1] === 'offer' ? getSearchOffer(userId, match[3]) : getRecipeSuggestion(userId, match[3]);
  if (!proposal) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Предложение больше недоступно', show_alert: true });
    return;
  }
  if (match[2] === 'skip') {
    clearMatchingSuggestionIntent(userId, match[3]);
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Рецепт не добавлен' });
    const dialogue = !groupMode && match[1] === 'suggest' ? getSuggestionDialogue(userId, match[3]) : null;
    const updated = dialogue ? updateRecipeDialogue(userId, dialogue.id, { notSaved: true }) : null;
    await telegram('editMessageReplyMarkup', { chat_id: chat.id, message_id: callback.message.message_id, reply_markup: updated ? dialogueButtons(userId, updated) : { inline_keyboard: [] } });
    if (match[1] === 'offer') await send(chat.id, 'Напишите другой запрос — поищу ещё в коллекции.');
    return;
  }
  if (match[1] === 'offer' && match[2] === 'create') {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Составляю рецепт' });
    await telegram('editMessageReplyMarkup', { chat_id: chat.id, message_id: callback.message.message_id, reply_markup: { inline_keyboard: [] } });
    await send(chat.id, 'Составляю рецепт по вашему запросу…');
    try {
      const suggestion = await suggestForEmptySearch(userId, proposal.query);
      await sendSuggestion(chat.id, suggestion, { groupMode, userId });
    } catch (error) {
      log('error', 'telegram_suggestion_failed', { error, userId });
      productError(error.status || 500);
      await send(chat.id, error.code==='RECIPE_SAFETY_REFUSAL' || error.errorCode==='provider_refusal' ? escapeHtml(error.message) : `Не получилось составить рецепт: ${escapeHtml(error.message)}`);
    }
    return;
  }
  try { assertSuggestionCurrent(userId, getRecipeSuggestion(userId, match[3])); }
  catch (error) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: error.message, show_alert: true }); return; }
  const savedRecipe = saveRecipeSuggestion(userId, match[3]);
  if (!savedRecipe) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Предложение больше недоступно', show_alert: true }); return; }
  clearMatchingSuggestionIntent(userId, match[3]);
  await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Рецепт добавлен' });
  void ensureRecipeImage(userId, savedRecipe);
  const recipe = savedRecipe;
  const dialogue = !groupMode ? getSuggestionDialogue(userId, match[3]) : null;
  const updated = dialogue ? updateRecipeDialogue(userId, dialogue.id, { savedRecipeId: recipe.id }) : null;
  await telegram('editMessageReplyMarkup', { chat_id: chat.id, message_id: callback.message.message_id, reply_markup: updated ? dialogueButtons(userId, updated) : { inline_keyboard: [] } });
  await send(chat.id, `Сохранено: <b>${escapeHtml(recipe.title)}</b>. Рецепт теперь в ${groupMode ? 'коллекции владельца группы' : 'вашей коллекции'}.`, { reply_markup: recipeButton(recipe, { groupMode }) });
  if (!groupMode) await sendTestOffer(chat.id, userId);
}

function deferImportMetrics() {
  const context=productContext.getStore();
  if(context)context.queuedImport=true;
}

function missingMedia(error) {
  return [400,403,404,410].includes(error.providerStatus || error.telegramStatus || error.status);
}
async function maxAttachment(part,type) {
  const page=await maxApiCall('/messages',{query:{message_ids:part.mid}});
  const message=page.messages?.find(m=>String(m.body?.mid)===String(part.mid));
  const forwarded=message?.link?.type==='forward'?message.link.message?.attachments:[];
  const items=[...(message?.body?.attachments || []),...(forwarded || [])].filter(a=>a.type===type);
  const matching=items.find(a=>String(a.payload?.token || a.payload?.photo_id)===part.key);
  const candidate=matching || items[part.index || 0];
  if(!candidate?.payload?.url || !matching && part.stableKey)throw sourceLost();
  return candidate.payload.url;
}
async function queuedMedia(job,source,part,type,remaining) {
  if(part.bytes)return {buffer:Buffer.from(part.bytes,'base64')};
  try {
    const file=config.botPlatform==='max'?await maxAttachment(part,type):part.fileId;
    return await downloadTelegramFile(file,remaining);
  } catch(error) {
    if(!missingMedia(error))throw error;
    if(!part.initialUrl)throw sourceLost();
    // Some original MAX messages cannot be read back. Preserve the material
    // once while its initial link is usable, before attempting extraction.
    let result;
    try { result=await downloadTelegramFile(part.initialUrl,remaining); }
    catch(failure) { if(missingMedia(failure))throw sourceLost();throw failure; }
    part.bytes=result.buffer.toString('base64');delete part.initialUrl;
    retainMaterial(job,source);return result;
  }
}
export async function processQueuedImport(job,source) {
  const claim={state:'claimed',job:{id:job.id}};
  if(source.url) {
    if(youtubePlaylist(source.url)) {
      if(!canUsePlaylistImport(job.user_id))throw Object.assign(new Error('Для плейлиста нужна подписка.'),{status:402});
      const playlist=await extractYoutubePlaylist(source.url);
      const origins=db.prepare('SELECT * FROM import_origins WHERE job_id=? AND chat IS NOT NULL').all(job.id);
      for(const video of playlist.videos) {
        const child={kind:'url',url:video.url};
        if(!origins.length)enqueueImport(job.user_id,child);
        for(const o of origins)enqueueImport(job.user_id,child,{chat:o.chat,mid:o.mid,event:o.id,groupMode:o.group_mode,silent:true});
      }
      return {playlist:true};
    }
    const resolved=await resolveSourceUrl(source.url,undefined,true);
    if(!bindResolvedSource(job,resolved))return {merged:true};
    return withFirstRecipe(job.user_id,'import-url:'+resolved.sourceKey,()=>{
      const saved=db.prepare('SELECT id FROM recipes WHERE user_id=? AND source_key=?').get(job.user_id,resolved.sourceKey);
      if(saved)return {state:'existing',recipe:getRecipe(job.user_id,saved.id)};
      return importResolvedUrl(job.user_id,resolved,{},null,claim);
    },result=>Boolean(result.recipe));
  }
  let text=source.text || '', photos=[];
  if(source.voice) {
    const media=source.voice;
    const result=await interpretVoice({audio:media},{id:job.user_id},{
      download:()=>queuedMedia(job,source,media,'audio',config.maxUploadBytes)
    });
    text=result.text;
    retainMaterial(job,{kind:'audio',text,sourceKey:job.source_key,groupMode:source.groupMode});
  }
  if(source.parts) {
    let remaining=config.maxUploadBytes;
    for(const part of source.parts) {
      const {buffer}=await queuedMedia(job,source,part,'image',remaining);
      const photo={buffer,mime:maxPhotoMime(buffer)};
      remaining-=photo.buffer.length;photos.push(photo);
    }
    text=[...new Set(source.parts.map(p=>p.caption).filter(Boolean))].join('\n');
  } else if(source.photos)photos=source.photos.map(p=>({buffer:Buffer.from(p.value,'base64'),mime:p.mime}));
  const sourceName=source.sourceName || (source.kind==='image'?'Фото из '+chatPlatformLabel:source.kind==='audio'?'Ваше голосовое':'Сообщение в '+chatPlatformLabel);
  return importText(job.user_id,text,{claim,sourceType:source.kind,sourceKey:job.source_key,sourceName,photos:recipePhotos({photos}),diagnosticsDisabled:Boolean(source.groupMode)});
}

function importSourceLabel(item) { return escapeHtml(item.label)+' · '+item.id.slice(0,8); }
export async function deliverQueuedImport(item) {
  const label=importSourceLabel(item);
  let text,markup;
  if(item.stage==='ack') text='Получено. '+label+'. Результат пришлю сюда.';
  else if(item.status==='ready') {
    const recipe=item.recipe_id && getRecipe(item.user_id,item.recipe_id);
    if(recipe) {
      text=(item.existing_recipe?'Этот рецепт уже есть':'Сохранено')+': <b>'+escapeHtml(recipe.title)+'</b>.\n'+label;
      if(item.onboarding && !item.existing_recipe)text+='\n'+collectionSaved;
      const gated=awaitingFirstRecipe(item.user_id) && !isPublicCatalogRecipe(item.user_id,recipe.id);
      const url=webAppUrl(gated?{view:'benefits'}:{recipe:recipe.id});
      if(url && !item.group_mode)markup={inline_keyboard:[[{text:'Открыть рецепт',web_app:{url}}]]};
      else if(item.group_mode)markup={inline_keyboard:[[{text:'Открыть рецепт',url:'https://t.me/'+(config.testContour?'recipeboi_test_bot':'Recipeboibot')+'?startapp=recipe_'+recipe.id}]]};
    } else text='Плейлист разобран. Статусы отдельных роликов доступны в коллекции. '+label;
  } else {
    text=label+'\n'+importFailureCopy(item.error_code);
    if(item.retryable && (!item.expires || item.expires>Date.now()) && !item.group_mode)markup={inline_keyboard:[[{text:'Повторить',callback_data:'import:'+item.id+':'+item.cycle}]]};
  }
  const extra=markup?{reply_markup:markup}:{};
  const reply=item.mid && !item.mid.startsWith('event:') && (config.botPlatform==='max' || Number(item.mid)>0);
  if(!reply) return send(item.chat,text,extra);
  try { return await send(item.chat,text,{...extra,reply_parameters:{message_id:config.botPlatform==='max'?item.mid:Number(item.mid),allow_sending_without_reply:true}}); }
  catch(error) {
    if(!(config.botPlatform==='max' && [400,404].includes(error.status)) && !(error.telegramStatus===400 && /reply|message to be replied/i.test(error.message)))throw error;
    return send(item.chat,text,extra);
  }
}
function importFailureCopy(code) {
  if(code==='IMPORT_SOURCE_GONE')return 'Исходный материал больше недоступен.';
  if(['RECIPE_NOT_FOUND','RECIPE_EXTRACTION_INCOMPLETE','SOURCE_TOO_SHORT'].includes(code))return 'В исходном материале не удалось прочитать полный рецепт.';
  if(['ECONNRESET','EAI_AGAIN','ETIMEDOUT','SOURCE_FETCH_TEMPORARY'].includes(code))return 'Не удалось открыть источник после повторных попыток.';
  if(code==='INSTAGRAM_SHARE_UNAVAILABLE')return 'Публикация по короткой ссылке Instagram недоступна.';
  return 'Не удалось сохранить рецепт. Статус задания доступен в коллекции.';
}
async function handleImportRetry(callback) {
  const match=/^import:([a-f0-9-]{36}):(\d+)$/.exec(callback.data || '');
  if(!match)return false;
  const chat=callback.message?.chat;
  if(chat?.type!=='private'||String(chat.id)!==String(callback.from?.id))return true;
  const user=resolvePrivateTelegramUser(callback.from);
  identifyProductUser(user.id);identifyProductStep('import');deferImportMetrics();
  const accepted=changeImport(user.id,match[1],'retry',Number(match[2]));
  await telegram('answerCallbackQuery',{callback_query_id:callback.id,text:accepted?'Повторная попытка в очереди.':'Актуальный статус доступен в коллекции.'});
  return true;
}

async function saveContent(message, user, content, options = {}) {
  identifyProductStep('import');
  const chatId = message.chat.id;
  const playlist = content.url ? youtubePlaylist(content.url) : null;
  if (playlist && !canUsePlaylistImport(user.id)) {
    await send(chatId, 'Импорт плейлистов доступен только с активной подпиской или премиум-доступом к боту.');
    await sendTestOffer(chatId, user.id, true);
    return;
  }
  if (!canUsePaidImport(user.id)) { productError(402); await sendTestOffer(chatId, user.id, true); return; }
  if (message.photo?.length) {
    let draft;
    try { draft = addPhotoDraft(user.id, message); }
    catch (error) {
      productError(error.status || 500);
      await send(chatId, escapeHtml(importErrorMessage(error, 'image')));
      return false;
    }
    await sendPhotoDraft(chatId, draft);
    return false;
  }
  const links = content.url ? [...new Set((content.text?.match(/https?:\/\/[^\s<>]+/gi) || [content.url]).map(extractSharedUrl))] : [];
  if (links.some(link=>youtubePlaylist(link)) && !canUsePlaylistImport(user.id)) {
    await send(chatId,'Импорт плейлистов доступен с активной подпиской.'); return false;
  }
  if(!content.voice && !links.length && String(content.text || '').trim().length<10) {
    productError(400);await send(chatId,escapeHtml(importErrorMessage({code:'SOURCE_TOO_SHORT'})));return false;
  }
  const pending=options.groupMode?null:getPendingIntent(user.id);
  const mid=content.originalMid || message.message_id;
  const origin={chat:chatId,onboarding:pending?.collectionOnboarding,mid,event:mid || message.importEvent,groupMode:options.groupMode};
  const sources=links.length?links.map(url=>({kind:'url',url})):
    [content.voice?content:{kind:content.sourceType || 'text',text:content.text,sourceKey:content.sourceKey,groupMode:options.groupMode}];
  acceptChatImports(user.id,sources,origin,()=>{
    if(pending?.kind==='recipe-save')finishSaveIntent(user.id,pending);
    else if(options.confirmChoice)clearPendingIntent(user.id);
  });
  deferImportMetrics();
  return true;
}

async function sendPhotoDraft(chatId, draft) {
  const action = value => `photos:${value}:${draft.id}:${draft.revision}`;
  await send(chatId, `<b>Один рецепт из фото</b>\n\nДобавлено фото: ${draft.parts.length} из 10. Отправьте остальные части в порядке чтения, затем нажмите «Собрать рецепт». Общий размер — до 6 МБ.\n\nФото сохраняются в черновике на 24 часа. Для другого рецепта отмените этот набор.`, {
    reply_markup: { inline_keyboard: [[{ text: 'Собрать рецепт', callback_data: action('build') }], [{ text: 'Убрать последнее фото', callback_data: action('remove') }, { text: 'Отменить набор', callback_data: action('cancel') }]] }
  });
}
export async function handlePhotoDraftCallback(callback) {
  const match = /^photos:(build|remove|cancel):([a-f0-9]{20}):(\d+)$/.exec(String(callback.data || ''));
  if (!match) return false;
  if (!callback.from || callback.from.is_bot || !callback.message?.chat) return true;
  const chat = callback.message.chat;
  let user, groupMode = false;
  if (chat.type === 'private' && String(chat.id) === String(callback.from.id)) user = resolvePrivateTelegramUser(callback.from);
  else if (['group', 'supergroup'].includes(chat.type)) {
    const binding = getActiveTelegramGroup(chat.id);
    if (binding?.group_access) { user = getUserById(binding.owner_user_id); groupMode = true; }
  }
  if (!user) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Этот набор недоступен.' }); return true; }
  identifyProductUser(user.id); identifyProductStep('import');
  const draft = getPhotoDraft(user.id, chat.id, callback.from.id);
  if (!draft || draft.id !== match[2]) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Набор уже закрыт. Статус принятого рецепта доступен в коллекции.' }); return true; }
  if (draft.busy) { await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Рецепт уже обрабатывается.' }); return true; }
  if (draft.revision !== Number(match[3])) {
    await telegram('answerCallbackQuery', { callback_query_id: callback.id, text: 'Набор изменился. Используйте новую кнопку ниже.' });
    await sendPhotoDraft(chat.id, draft); return true;
  }
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  if (match[1] !== 'build') {
    changePhotoDraft(draft, match[1]);
    const next = getPhotoDraft(user.id, chat.id, callback.from.id);
    if (next) await sendPhotoDraft(chat.id, next);
    else {
      if (!groupMode) { const pending = getPendingIntent(user.id); if (pending?.kind === 'recipe-save') restoreAfterRecipeSave(user.id, pending); }
      await send(chat.id, 'Набор фото отменён. Можно прислать новый рецепт.');
    }
    return true;
  }
  if (!canUsePaidImport(user.id)) { productError(402); await sendTestOffer(chat.id, user.id, true); return true; }
  const parts=[];
  let size=0;
  for (const part of draft.parts) {
    if(config.botPlatform==='max' && (!part.mid || String(part.mid).startsWith('event:'))) {
      // Old drafts and forwards without an addressable mid need a bounded copy.
      try {
        const {buffer}=await downloadTelegramFile(part.fileId,Math.max(1,config.maxUploadBytes-size));
        size+=buffer.length;
        parts.push({key:part.key,bytes:buffer.toString('base64'),caption:part.caption});
      } catch(error) {
        const problem=missingMedia(error)?'Исходное фото больше недоступно в MAX.':error.status===413?'Общий размер фото превышает 6 МБ.':'Сейчас не удалось прочитать фото из MAX. Набор сохранён.';
        productError(error.status || 503);await send(chat.id,problem);return true;
      }
    } else {
      parts.push({key:part.key,mid:part.mid,index:part.index,caption:part.caption,...(config.botPlatform==='max'?{initialUrl:part.fileId,stableKey:part.stableKey}:{fileId:part.fileId})});
    }
  }
  const current=getPhotoDraft(user.id,chat.id,callback.from.id);
  if(current?.id!==draft.id || current.revision!==draft.revision)return true;
  acceptChatImports(user.id,[{kind:'image',parts,groupMode}],{chat:chat.id,mid:draft.parts[0].mid,event:draft.id,groupMode},()=>{
    finishPhotoDraft(draft,true);
    const pending=!groupMode && getPendingIntent(user.id);
    if(pending?.kind==='recipe-save')finishSaveIntent(user.id,pending);
  });
  deferImportMetrics();
  return true;
}

function finishSaveIntent(userId,pending){
  if (!pending.collectionOnboarding) restoreAfterRecipeSave(userId,pending);
  else if (pending.explicitSave) setPendingIntent(userId,{kind:'recipe-save',collectionOnboarding:true,resumeIntent:pending.resumeIntent});
}

function restoreAfterRecipeSave(userId, pending) {
  if (pending.resumeIntent) setPendingIntent(userId, pending.resumeIntent);
  else clearPendingIntent(userId);
}

function suggestionTextDecision(text) {
  const answer = String(text || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('ru').replace(/[.!?]+$/, '');
  if (/^(?:да|ага|угу|давай|добавь|добавить|сохрани|сохранить|да,? (?:добавь|добавить|сохрани|сохранить))$/iu.test(answer)) return 'save';
  if (/^(?:нет|не надо|не нужно|не хочу|не добавляй|не добавлять|не сохраняй|не сохранять|нет,? (?:не надо|не добавляй|не добавлять|не сохраняй|не сохранять)|отмена|отменить|пропусти)$/iu.test(answer)) return 'skip';
  return null;
}

async function handleSuggestionTextChoice(message, user, pending) {
  const decision = suggestionTextDecision(message.text);
  if (!decision) return false;
  const suggestion = getRecipeSuggestion(user.id, pending.suggestionId);
  clearPendingIntent(user.id);
  await removeSuggestionButtons(message.chat.id, pending.messageId, user.id);
  if (!suggestion) {
    await send(message.chat.id, 'Предложение больше недоступно. Напишите, какой рецепт хотите найти.');
    return true;
  }
  if (decision === 'skip') {
    await send(message.chat.id, 'Рецепт не добавлен.');
    return true;
  }
  try { assertSuggestionCurrent(user.id, getRecipeSuggestion(user.id, pending.suggestionId)); }
  catch (error) { await send(message.chat.id, error.message); return true; }
  const savedRecipe = saveRecipeSuggestion(user.id, pending.suggestionId);
  if (!savedRecipe) {
    await send(message.chat.id, 'Предложение больше недоступно. Напишите, какой рецепт хотите найти.');
    return true;
  }
  void ensureRecipeImage(user.id, savedRecipe);
  await send(message.chat.id, `Сохранено: <b>${escapeHtml(savedRecipe.title)}</b>. Рецепт теперь в вашей коллекции.`, { reply_markup: recipeButton(savedRecipe) });
  await sendTestOffer(message.chat.id, user.id);
  return true;
}

async function handlePendingChoice(message, user, pending) {
  if (pending.kind === 'recipe-suggestion') return handleSuggestionTextChoice(message, user, pending);
  const answer = String(message.text || '').trim();
  if (/^(?:найти|ищи|поиск|в коллекции)[.!]?$/iu.test(answer)) {
    clearPendingIntent(user.id); await sendSearchResults(message.chat.id, user, pending.text); return true;
  }
  if (/^(?:сохранить|сохрани|добавить|добавь)[.!]?$/iu.test(answer)) {
    await saveContent(message,user,pending,{confirmChoice:true}); return true;
  }
  return false;
}

async function sendCatalogContinuation(chatId, userId, recipe, { saved = false, duplicate = false } = {}) {
  const rows = [];
  const recipeUrl = webAppUrl(recipe ? { view: 'collection', recipe: recipe.id } : { view: 'collection' });
  if (recipeUrl) rows.push([{ text: recipe ? 'Открыть рецепт' : 'Мои рецепты', web_app: { url: recipeUrl } }]);
  const tastesUrl = config.legacyRecipeFlowsEnabled && webAppUrl({ view: 'tastes' });
  if (tastesUrl) rows.push([{ text: 'Настроить мои вкусы', web_app: { url: tastesUrl } }]);
  const access = getSubscriptionAccess(userId), trial = getTrialStatus(userId);
  if (!access.active) {
    if (!trial.used) rows.push([{ text: 'Попробовать 7 дней бесплатно', callback_data: 'trial:start' }]);
    else {
      const offerUrl = webAppUrl({ view: 'offer' });
      if (offerUrl) rows.push([{ text: 'Возможности и подписка', web_app: { url: offerUrl } }]);
    }
  }
  const title = recipe ? `<b>${escapeHtml(recipe.title)}</b>\n\n` : '';
  const result = saved ? (duplicate ? 'Рецепт уже есть в вашей коллекции.' : 'Рецепт сохранён в вашей коллекции.') : 'Ваши сохранённые рецепты под рукой.';
  const text = `${title}${result}\n\nСохранённый рецепт доступен в вашей коллекции. Составляйте меню и список покупок.${!access.active && !trial.used ? '\n\nДля сохранения своих рецептов и других возможностей можно отдельно начать 7 дней бесплатно. Карта не нужна.' : ''}`;
  await send(chatId, text, { reply_markup: { inline_keyboard: rows } });
}

async function handleCatalogHandoff(message, user, payload) {
  const started = Date.now();
  let context, result;
  const outcome = (type, extra = {}) => {
    if (!context) return;
    const options = { userId: user.id, flowId: context.flowId, sessionId: context.sessionId, campaign: context.campaign,
      platform: config.botPlatform, isReturning: Boolean(user.is_allowed), isInternal: context.origin === 't' && config.botPlatform === 'max',
      occurredAt: new Date().toISOString(), durationMs: Math.max(0, Date.now() - started), ...extra };
    // Neither telemetry nor its cross-contour relay may prevent recipe saving.
    try { recordCatalogJourneyServer(type, options); } catch {}
    try { queueCatalogHandoffOutcome(context, { type, ...options }); } catch {}
  };
  try {
    context = await resolveCatalogHandoff(payload,{userId:user.id});
    if (context.searchQuery) {
      try { recordCatalogBotStart(user, context); } catch {}
      if (!user.is_allowed) allowUser(user.id);
      await sendDishResults(user.id,message.chat.id,context.searchQuery,dishTransport);
      return;
    }
    try { recordCatalogBotStart(user, context); } catch {}
    outcome('catalog_bot_started');
    if (!getSubscriptionAccess(user.id).active) {
      if (!user.is_allowed) allowUser(user.id);
      const url = webAppUrl({ view: 'discover', entry: 'catalog', dish: context.catalogId });
      const copy = getTrialStatus(user.id).used
        ? 'Для просмотра ингредиентов и шагов нужна подписка.'
        : 'Откройте рецепт и попробуйте 7 дней полного доступа бесплатно. Без карты и списаний.';
      await send(message.chat.id, copy, url ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть рецепт', web_app: { url } }]] } } : {});
      return;
    }
    result = saveCatalogRecipeForUser(user.id, context.catalogId, { flowId: context.flowId });
    if (!user.is_allowed) allowUser(user.id);
    const pending = getPendingIntent(user.id);
    if (['dinner-onboarding-restart', 'dinner-intake', 'dinner-confirm'].includes(pending?.kind)) clearPendingIntent(user.id);
    outcome('catalog_recipe_saved');
  } catch (error) {
    const code = error.status === 410 ? 'expired' : error.status === 404 ? 'not_found' : error.status >= 500 ? 'network' : error.status === 400 || error.status === 403 ? 'invalid' : 'failed';
    outcome('catalog_save_failed', { code });
    const url = config.appUrl?.startsWith('https://') ? new URL('/recipes', config.appUrl).toString() : null;
    await send(message.chat.id, code === 'network' ? 'Не получилось получить рецепт с сайта. Попробуйте открыть ту же ссылку ещё раз.' : 'Эта ссылка на рецепт недоступна. Вернитесь в каталог и выберите «Сохранить в боте» ещё раз.', url ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть каталог', url }]] } } : {});
    return;
  }
  // A delivery failure is not a failed save. A repeated start safely reuses the
  // persisted recipe and may retry this acknowledgement without a second grant.
  await sendCatalogContinuation(message.chat.id, user.id, result.recipe, { saved: true, duplicate: !result.created });
}

export async function handleMessage(message, updateId = null) {
  message = { ...message, importEvent:updateId };
  if (!message.from || message.from.is_bot) return;
  if (['group', 'supergroup'].includes(message.chat?.type)) { await handleGroupMessage(message); return; }
  if (message.chat?.type !== 'private') return;
  const chatId = message.chat.id;
  if (/^\/import_errors(?:@[A-Za-z0-9_]+)?\s*$/.test(message.text || '')) {
    if (String(message.from.id) !== String(config.analyticsOwnerId)) return;
    const url = webAppUrl({ view:'import-errors' });
    await send(chatId,'Неудачные импорты: тексты хранятся до 7 дней. Просмотр доступен только вашему аккаунту.',url ? {reply_markup:{inline_keyboard:[[{text:'Посмотреть ошибки импорта',web_app:{url}}]]}} : {});
    return;
  }
  if (message.maxUnsupportedMedia?.length && !message.text && !message.photo?.length && !message.audio) {
    await send(chatId, 'Этот формат вложения пока не поддерживается. Пришлите текст, фото, голосовое сообщение или ссылку на рецепт.');
    return;
  }
  const user = resolvePrivateTelegramUser(message.from);
  identifyProductUser(user.id);
  const maxFamily=familyMaxClient() && message.platform==='max';
  const tgFamily=config.botPlatform==='telegram' && (config.testContour || familyCheckoutMode()==='live');
  const familyCommand=message.text?.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?\s+(family_menu|f[ml]_.*)$/i)?.[1];
  const reopen=familyCommand==='family_menu';
  if(familyCommand && !maxFamily && !tgFamily){
    if(String(chatId)===String(message.from.id))
      await sendWithHelp(chatId,'Сейчас не удалось проверить доступ к меню. Если вы уже оплатили заказ, повторно платить не нужно.');
    return;
  }
  if ((maxFamily || tgFamily) && familyCommand) {
    if(String(chatId)!==String(message.from.id))return;
    const live=familyCommand.startsWith('fl_');
    const token=familyCommand.match(/^f[ml]_([A-Za-z0-9_-]{43})$/)?.[1];
    let access;
    try {
      if (maxFamily) {
        const digest=message.familyMaxClaim || (token && createHash('sha256').update(token).digest('hex'));
        if (!reopen && !digest) throw Object.assign(Error('Ссылка недоступна'),{status:410});
        const result=await resolveMaxFamily(user,reopen?'':digest,fetch,live);
        access=reopen?result.access:result;
      } else {
        if (!reopen && live!==(familyCheckoutMode()==='live')) throw Object.assign(Error('Ссылка недоступна'),{status:404});
        access=reopen?getFamilyAccess(user.id):claimFamilyCheckout(user.id,token);
        if (!access) throw Object.assign(Error('Ссылка недоступна'),{status:404});
      }
    }
    catch(error) {
      if (![404,409,410].includes(error.status)) {
        productError(503);
        await sendWithHelp(chatId,'Не удалось получить меню. Откройте ссылку со страницы оплаты ещё раз. Повторно платить не нужно.');
        return;
      }
      await sendWithHelp(chatId,error.existingLive?'В этом аккаунте уже есть оплаченное меню. Его можно открыть в разделе «Меню».':
        error.status===409?'Это меню уже привязано к другому аккаунту.':
        reopen?'В этом аккаунте нет активного семейного меню. Войдите под тем же аккаунтом, что и при первом переходе.':
        'Ссылка недоступна. Вернитесь на страницу оплаты и обновите ссылку на меню.');
      return;
    }
    if(!user.is_allowed)allowUser(user.id);
    const url=webAppUrl({view:'family-menu',entry:'family'});
    const end=new Date(access.expiresAt).toLocaleDateString('ru-RU',{timeZone:'Europe/Moscow'});
    const included = access.ownerGrant ? ' Доступ владельца без оплаты.' : getSubscriptionAccess(user.id).source==='family'
      ? ' В стоимость входят импорт рецептов из соцсетей, подбор блюд по продуктам и личная книга рецептов.'
      : '';
    try {
      await sendWithHelp(chatId,'Ваше семейное меню готово. Доступ до '+end+'. Откройте неделю, чтобы посмотреть рецепты и список покупок.'+included,
        url ? [[{text:'Открыть моё меню',web_app:{url}}]] : []);
      recordFamilyChat(db,access,true,Date.now(),maxFamily&&live);
    } catch (error) {
      recordFamilyChat(db,access,false,Date.now(),maxFamily&&live);
      throw error;
    }
    return;
  }
  try { registerResearchStart(user, message); }
  catch { log('warn','interview_start_registration_failed',{}); }
  let text = message.text?.trim() || message.caption?.trim() || '';
  const menuCommands = { 'Что на сегодня': '/dinner', 'Хочу конкретное блюдо': '/find', 'Что приготовить': '/dinner', 'Мои рецепты': '/collection', 'Сохранить рецепт': '/save', 'Мои предпочтения': '/preferences' };
  text = Object.hasOwn(menuCommands,text) ? menuCommands[text] : text;
  if(text.startsWith('/') || message.photo || message.document || message.audio || message.voice ||
    forwardedRecipe(message) || /https?:\/\//i.test(text))clearDishContext(user.id);
  const analyticsCommand = text.split(/\s/)[0];
  if (['/start','/menu'].includes(analyticsCommand)) identifyProductStep('home');
  else if (analyticsCommand === '/save') identifyProductStep('import');
  else if (analyticsCommand === '/collection') identifyProductStep('collection');
  else if (analyticsCommand === '/preferences') identifyProductStep('intake');
  const catalogPayload = text.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+(ch_[\s\S]*)$/i)?.[1].trim();
  if (catalogPayload) { identifyProductStep('catalog'); await handleCatalogHandoff(message, user, catalogPayload); return; }
  const browse = config.botPlatform === 'telegram' && text.match(/^\/start(?:@[A-Za-z0-9_]+)?\s+catalog(?:_(lp_[A-Za-z0-9_-]{24}))?$/);
  const maxLandingEntry = config.botPlatform === 'max' && parseMaxLandingPayload(text);
  const startDeliveryId = updateId ?? (message.message_id == null ? null : `${chatId}:${message.message_id}`);
  try { recordBotStart(user, browse?.[1] ? '/start ' + browse[1] : text, new Date(), startDeliveryId); }
  catch { log('warn', 'tagged_bot_start_failed'); }
  if (browse) {
    if (!user.is_allowed) allowUser(user.id);
    const url = webAppUrl({ view: 'discover', entry: 'catalog' });
    await send(chatId, 'Выбери рецепт из каталога или найди блюдо по названию и продуктам.', {
      reply_markup: { inline_keyboard: [[{ text: 'Открыть каталог', web_app: { url } }]] }
    });
    recordProduct(user.id, 'chat_prompt_delivered', { step: 'home' });
    return;
  }
  if (config.legacyRecipeFlowsEnabled && /^\/start(?:@[A-Za-z0-9_]+)?\s+dinner$/i.test(text) && hasCatalogFirstRecipe(user.id)) {
    if (!user.is_allowed) allowUser(user.id);
    const previous=getPendingIntent(user.id);
    if(previous?.kind==='recipe-save' && previous.explicitSave){
      cancelDishChoice(user.id,previous);
      restoreAfterRecipeSave(user.id,previous);
    }
    await sendCatalogContinuation(chatId, user.id, latestPublicCatalogRecipe(user.id));
    return;
  }
  if ((!config.legacyRecipeFlowsEnabled && /^\/start(?:@[A-Za-z0-9_]+)?(?:\s|$)/i.test(text) && !/^\/start(?:@[A-Za-z0-9_]+)?\s+(?:feedback|group_access)(?:\s|$)/i.test(text)) || /^\/start(?:@[A-Za-z0-9_]+)?\s+collection(?:_save)?\s*$/i.test(text) || landingStartIntent(text) === 'collection' || maxLandingEntry) {
    if (!user.is_allowed) allowUser(user.id);
    const importEntry = /\s(?:collection_save|save)\s*$/i.test(text) || landingStartIntent(text) === 'save';
    await sendCollectionEntry(chatId, user.id, importEntry);
    return;
  }
  const feedbackEntry = getPendingIntent(user.id);
  if(text==='Нужна помощь'||text==='/support')return handleSupport(user,message,supportTransport);
  const feedbackStart = text === '/feedback' || text === 'Обратная связь' || /^\/start(?:@[A-Za-z0-9_]+)?\s+feedback\s*$/i.test(text);
  const restoreFeedbackIntent = () => { clearPendingIntent(user.id); if (feedbackEntry?.resumeIntent) setPendingIntent(user.id, feedbackEntry.resumeIntent); };
  if (feedbackStart) {
    if (text.startsWith('/start')) allowUser(user.id);
    if (feedbackEntry?.kind !== 'feedback') setPendingIntent(user.id, { kind: 'feedback', resumeIntent: feedbackEntry });
    const url = webAppUrl({ view: 'feedback' });
    await send(chatId, `<b>Обратная связь</b>\n\nНапишите вопрос, предложение или жалобу одним текстовым сообщением — до 3000 символов. Владелец получит текст и ваш профиль ${chatPlatformLabel}.\n\n/cancel — отменить.`, url ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть форму', web_app: { url } }]] } } : {});
    return;
  }
  if (feedbackEntry?.kind === 'feedback') {
    if (text === '/cancel') { restoreFeedbackIntent(); await send(chatId, 'Обратная связь отменена. Предыдущее действие сохранено.'); return; }
    if (text.startsWith('/')) restoreFeedbackIntent();
    else {
      if(feedbackEntry.support)return handleSupport(user,message,supportTransport,'details');
      if (!message.text?.trim()) { await send(chatId, 'Напишите обращение текстом. Для отмены — /cancel.'); return; }
      try {
        const requestKey = config.botPlatform === 'max' ? `max:${createHash('sha256').update(`${chatId}:${message.message_id}`).digest('hex')}` : `telegram:${chatId}:${message.message_id}`;
        const result = await submitFeedback(user.id, message.from, { message: message.text, requestKey, source: 'telegram' }, sendFeedbackNotification);
        restoreFeedbackIntent();
        await send(chatId, result.delivered ? 'Спасибо. Сообщение отправлено владельцу.' : 'Спасибо. Сообщение сохранено и будет доставлено владельцу, когда связь восстановится.');
      } catch (error) { await send(chatId, escapeHtml(error.status ? error.message : 'Не получилось сохранить обращение. Попробуйте ещё раз.')); }
      return;
    }
  }
  if (text === '/test_reset' && (config.botPlatform === 'max' || config.testContour)) {
    if (!canResetTestUser(message.from.id)) { await send(chatId, 'Эта команда доступна только владельцу бота.'); return; }
    const explanation = config.botPlatform === 'max'
      ? 'Удалятся ваши рецепты, анкета, предпочтения, история ужинов, пробный и оплаченный доступ в MAX. После сброса можно заново пройти онбординг. Учёт AI-запросов сохранится.'
      : 'Удалятся рецепты, анкета, история ужинов и результат имитации оплаты в этом тестовом боте. Учёт AI-запросов сохранится.';
    await send(chatId, `<b>Сбросить тестового пользователя?</b>\n\n${explanation}`, { reply_markup: { inline_keyboard: [[{ text: 'Да, сбросить', callback_data: 'test:reset:confirm' }], [{ text: 'Отмена', callback_data: 'test:reset:cancel' }]] } });
    return;
  }
  if (text==='/menu' && researchSince() && !config.testContour) {
    const url=webAppUrl({view:'collection'});
    await send(chatId,'Меню',{reply_markup:{inline_keyboard:[
      ...(url?[[{text:'Открыть коллекцию',web_app:{url}}]]:[]),
      [{text:'Интервью об ужине',callback_data:'interview'}]
    ]}});
    return;
  }
  if (!config.legacyRecipeFlowsEnabled && /^\/(?:dinner|find|search|ingredients|preferences|menu)(?:\s|$)/i.test(text)) {
    await sendChatGenerationDisabled(chatId, user.id); return;
  }
  if (!config.legacyRecipeFlowsEnabled && text === '/help') {
    await send(chatId, '/collection — коллекция, меню и покупки; /save — сохранить рецепт из ссылки, фото, текста или голосового сообщения; /feedback — обратная связь. Для поиска напиши название блюда, например «Оливье», или открой вкладку «Подобрать».'); return;
  }
  if (text === '/offer') { await sendTestOffer(chatId, user.id, true); return; }
  if (text === '/privacy' || text === '/terms') { await send(chatId, `${text === '/privacy' ? 'Как обрабатываются ваши данные' : 'Условия закрытого теста'}: ${config.appUrl}/${text.slice(1)}.html`); return; }
  if (!config.legacyRecipeFlowsEnabled && /^сохранить$/iu.test(text)) text='/save';
  if (await handleDishText(message,user,text,getPendingIntent(user.id),dishTransport)) return;
  if (awaitingFirstRecipe(user.id) && !(text === '/cancel' && getPendingIntent(user.id)?.kind === 'recipe-save') && !['/help', '/delete_data', '/delete_data CONFIRM'].includes(text) && !(text === '/collection' && hasCatalogFirstRecipe(user.id))) {
    if (getPendingIntent(user.id)?.collectionOnboarding && !text.startsWith('/')) { identifyProductStep('import'); productError(402); }
    if (text.startsWith('/start') && !user.is_allowed) allowUser(user.id);
    await sendFirstRecipeBenefits(chatId, user.id);
    return;
  }
  if (text.startsWith('/start')) {
    const isFirstStart = !user.is_allowed;
    let pending = getPendingIntent(user.id);
    if (/^\/start(?:@[A-Za-z0-9_]+)?\s+save(?:\s|$)/i.test(text) || landingStartIntent(text) === 'save') {
      if (isFirstStart) allowUser(user.id);
      if (pending?.kind !== 'recipe-save') setPendingIntent(user.id, { kind: 'recipe-save', resumeIntent: pending });
      await send(chatId, '<b>Сохранить рецепт</b>\n\nПришлите ссылку, фото, текст рецепта или продиктуйте его голосом. Я добавлю его в вашу коллекцию.\n\n/cancel — отменить и вернуться к предыдущему действию.');
      return;
    }
    if (pending?.kind === 'recipe-save') {
      restoreAfterRecipeSave(user.id, pending);
      pending = getPendingIntent(user.id);
    }
    const resumeOnboarding = ['dinner-onboarding-restart', 'dinner-intake', 'dinner-confirm'].includes(pending?.kind);
    if (isFirstStart) allowUser(user.id);
    if (/^\/start(?:@[A-Za-z0-9_]+)?\s+group_access(?:\s|$)/i.test(text)) {
      await send(chatId, '<b>Групповой доступ</b>\n\nДобавьте «Твои рецепты» максимум в три группы, чтобы вместе искать блюда, сохранять рецепты из ссылок, фото и сообщений и быстрее решать, что приготовить.\n\nСейчас доступ подключается вручную. Если вы участвуете в тесте, попросите владельца сервиса включить его для вашего Telegram-аккаунта.');
      return;
    }
    if (/^\/start(?:@[A-Za-z0-9_]+)?\s+dish(?:\s|$)/i.test(text)) { await handleMessage({ ...message, text: '/find' }); return; }
    if (/^\/start(?:@[A-Za-z0-9_]+)?\s+ingredients(?:\s|$)/i.test(text)) { await sendDinnerIntakePrompt(chatId, user.id); return; }
    if (resumeOnboarding) {
      await resumeDinnerIntake(chatId, user.id, pending);
      return;
    }
    if (isFirstStart) { await sendFirstDinnerEntry(chatId, user.id, 'start'); return; }
    const recentEntry = recentDinnerEntries.get(user.id);
    if (recentEntry?.source === 'unblocked' && Date.now() - recentEntry.at < ENTRY_DEDUP_MS) return;
    await retireDialoguePrompt(chatId, user.id, getRecipeDialogue(user.id), 'Уточнение отменено: открыто главное меню.');
    if (await sendDinnerEntry(chatId, user.id)) return;
    if (getFoodProfile(user.id).onboardingCompleted) {
      await send(chatId, config.botPlatform === 'max' ? 'Откройте приложение кнопкой ниже или напишите, что хотите приготовить.' : 'Откройте «Меню» рядом с полем ввода или напишите, что хотите приготовить.', config.botPlatform === 'max' ? { reply_markup: dinnerWebAppMarkup() } : {});
    }
    await sendTestOffer(chatId, user.id);
    return;
  }
  if (!user.is_allowed) { await send(chatId, 'Нажмите Start — код или пароль не нужен.'); return; }
  if (text === '/cancel') {
    const draft = getPhotoDraft(user.id, chatId, message.from.id);
    if (draft) {
      if (draft.busy) { await send(chatId, 'Рецепт уже обрабатывается. Дождитесь результата.'); return; }
      changePhotoDraft(draft, 'cancel');
      const pending = getPendingIntent(user.id);
      if (pending?.kind === 'recipe-save') restoreAfterRecipeSave(user.id, pending);
      await send(chatId, 'Набор фото отменён. Можно прислать новый рецепт.');
      return;
    }
  }
  if (['/collection', '/preferences', '/save', '/dinner', '/find', '/ingredients'].includes(text)) {
    await retireDialoguePrompt(chatId, user.id, getRecipeDialogue(user.id), 'Уточнение отменено: выбрано другое действие.');
  }
  if (text === '/collection') {
    const url = webAppUrl({ view: 'collection' });
    await send(chatId, 'Ваши сохранённые рецепты.', url ? { reply_markup: { inline_keyboard: [[{ text: 'Открыть мои рецепты', web_app: { url } }]] } } : {}); return;
  }
  if (text === '/preferences') { clearPendingIntent(user.id); await sendDinnerProfilePrompt(chatId, user.id); return; }
  if (text === '/save') {
    const previous = getPendingIntent(user.id);
    cancelDishChoice(user.id,previous);
    setPendingIntent(user.id, { kind:'recipe-save', explicitSave:true, resumeIntent:previous?.kind==='recipe-save'?previous.resumeIntent:previous });
    await send(chatId, 'Пришлите ссылку, фото, текст рецепта или продиктуйте его голосом. Для отмены — /cancel.'); return;
  }
  const saveEntry = getPendingIntent(user.id);
  if (saveEntry?.kind === 'recipe-save' && text === '/cancel') {
    cancelDishChoice(user.id,saveEntry);
    restoreAfterRecipeSave(user.id, saveEntry);
    await send(chatId, 'Сохранение отменено. Предыдущие ответы сохранены.');
    return;
  }
  if (saveEntry?.kind === 'recipe-save' && (text === '/dinner' || text === '/ingredients')) restoreAfterRecipeSave(user.id, saveEntry);
  if (text === '/ingredients') { await sendDinnerIntakePrompt(chatId, user.id); return; }
  if (text === '/dinner') {
    if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id); return; }
    clearRecipeDialogue(user.id); clearPendingIntent(user.id);
    await send(chatId, 'Подборка из трёх рецептов с учётом ваших вкусов и ограничений.', { reply_markup: dinnerWebAppMarkup() });
    return;
  }
  if (text === '/find') {
    if (!config.chatRecipeGenerationEnabled) { await sendChatGenerationDisabled(chatId, user.id); return; }
    clearRecipeDialogue(user.id); clearPendingIntent(user.id);
    await send(chatId, 'Надиктуйте голосовым сообщением, какое блюдо хотите приготовить. Можно написать название текстом.');
    return;
  }
  if (text === '/cancel' && getRecipeDialogue(user.id)) {
    const active = getRecipeDialogue(user.id);
    if (active.promptKind) {
      await retireDialoguePrompt(chatId, user.id, active, 'Уточнение отменено. Текущий рецепт и пожелания сохранены.');
      return;
    }
    clearPendingIntent(user.id); clearRecipeDialogue(user.id);
    await send(chatId, 'Подбор отменён. Можно начать новый через «Хочу конкретное блюдо».'); return;
  }
  if (text === '/help' && !config.chatRecipeGenerationEnabled) {
    await send(chatId, 'ИИ-генерация по запросу в чате отключена. /collection — открыть коллекцию; /save — сохранить готовый рецепт из ссылки, фото, текста или голосового сообщения; /preferences — изменить предпочтения.'); return;
  }
  if (text === '/help') { await send(chatId, 'Выберите действие в меню: «Что на сегодня» — подборка из трёх рецептов, «Хочу конкретное блюдо» — назовите блюдо голосом или текстом, «Мои рецепты» — сохранённая коллекция. После предложения можно написать «другой вариант», «без риса», «быстрее», «на троих» или задать вопрос о рецепте. Условия подбора сохраняются. Ссылку, фото или подробный текст с ингредиентами и шагами сохраняю как рецепт. Можно явно написать «Сохрани рецепт: …» или «Найди …».'); return; }
  if (text === '/usage') { await send(chatId, usageMessage(user.id)); return; }
  if (text === '/delete_data CONFIRM') { deleteUserData(user.id); await send(chatId, 'Ваши рецепты и профиль удалены.', config.botPlatform === 'max' ? { max_ephemeral: true } : {}); return; }
  if (text.startsWith('/delete_recipe ')) { archiveRecipe(user.id, text.slice(15)); await send(chatId, 'Рецепт убран из библиотеки.'); return; }

  const pending = getPendingIntent(user.id);
  const savingRecipe = pending?.kind === 'recipe-save' || !config.legacyRecipeFlowsEnabled &&
    Boolean(message.voice || message.audio || forwardedRecipe(message) || !text.startsWith('/') && dishInput(text).kind==='recipe');
  if (pending && ['dinner-intake', 'dinner-confirm'].includes(pending.kind) && await handleDinnerIntakeMessage(message, user, pending)) return;
  const dialogue = config.legacyRecipeFlowsEnabled ? getRecipeDialogue(user.id) : null;
  if (pending && !savingRecipe && (!dialogue || pending.kind !== 'recipe-suggestion') && await handlePendingChoice(message, user, pending)) return;
  if (pending && !savingRecipe && !dialogue) clearPendingIntent(user.id);

  let content = { text, sourceType: 'text', sourceKey: undefined, url: extractSharedUrl(text) };
  if(savingRecipe && (message.voice || message.audio)) {
    const media=message.voice || message.audio;
    const voice={duration:media.duration,mime_type:media.mime_type,mid:message.message_id};
    if(config.botPlatform!=='max')voice.fileId=media.file_id;
    else if(!voice.mid || String(voice.mid).startsWith('event:'))voice.bytes=(await downloadTelegramFile(media.file_id,config.maxUploadBytes)).buffer.toString('base64');
    else voice.initialUrl=media.file_id;
    const sourceKey=config.botPlatform+'-voice:'+(media.file_unique_id || message.message_id || createHash('sha256').update(media.file_id).digest('hex'));
    await saveContent(message,user,{kind:'audio',voice,sourceKey});
    return;
  }
  if (message.voice || message.audio) {
    if (!config.chatRecipeGenerationEnabled && !savingRecipe) { await sendChatGenerationDisabled(chatId, user.id); return; }
    try {
      await telegram('sendChatAction', { chat_id: chatId, action: 'typing' });
      content = { ...(await interpretVoice(message, user)), sourceType: 'audio', url: null };
    } catch (error) {
      log('error', 'telegram_voice_failed', { error, userId: user.id });
      if (error.status === 402) { await sendTestOffer(chatId, user.id, true); return; }
      await send(chatId, escapeHtml(importErrorMessage(error, 'audio')));
      return;
    }
  }
  if (!savingRecipe && !message.photo?.length && !content.url && dialogue && (detectIntent(content.text) !== 'save' || localDialogueAction(content.text)) && !/^\/(?:find|search)\s/iu.test(content.text)) {
    await handleRecipeDialogueText(chatId, user, content.text, dialogue); return;
  }
  if (config.legacyRecipeFlowsEnabled && !savingRecipe && !dialogue && !message.photo?.length && !content.url && ['replace', 'refine', 'skip-save'].includes(localDialogueAction(content.text)?.action)) {
    await send(chatId, 'Не вижу, к какому рецепту относится ответ. Напишите, что хотите приготовить, или нажмите кнопку под нужным рецептом.'); return;
  }
  const isDinnerFollowup = /^(?:кстати(?=\s|[,.!]|$)|забыл(?:а)?\s+(?:сказать|упомянуть)|ещ[её]\s+есть|у\s+нас\s+(?:есть\s+)?(?:дети|реб[её]нок)|есть\s+реб[её]нок|детей\s+нет|аллерги[яи]\s|на\s+(?:двоих|троих|четверых|\d+)\s*(?:человек)?[,.! ]*$|(?:сегодня|на\s+сегодня|на\s+ужин)(?=\s|[,.!]|$)|хоч(?:у|ем|ется)(?=\s|[,.!]|$)|давай(?:те)?\s+приготов)/iu.test(content.text.trim());
  const isDirectMealRequest = /^(?:сегодня|на\s+сегодня|на\s+ужин|хоч(?:у|ем|ется)|давай(?:те)?\s+приготов)(?=\s|[,.!]|$)/iu.test(content.text.trim());
  if (config.legacyRecipeFlowsEnabled && !savingRecipe && !message.photo?.length && !content.url && isDinnerFollowup && !isDirectMealRequest && (getDinnerContext(user.id).length || getFoodProfile(user.id).onboardingCompleted)) {
    await handleDinnerIntakeMessage({ chat: message.chat, from: message.from, text: content.text }, user, { kind: 'dinner-intake', intake: currentDinnerIntake(user.id), profileOnly: !getDinnerContext(user.id).length });
    return;
  }
  if (savingRecipe && !content.text && !message.photo?.length) { await send(chatId, 'Пришлите ссылку, фото, текст или голосовое с рецептом. Для отмены — /cancel.'); return; }
  const intent = savingRecipe ? 'save' : detectIntent(content.text, { hasPhoto: Boolean(message.photo?.length), hasUrl: Boolean(content.url) });
  if (intent === 'search') { await sendSearchResults(chatId, user, content.text, { sourceType: content.sourceType }); return; }
  if (intent === 'save') {
    if(pending?.dishChoice){
      cancelDishChoice(user.id,pending);
      setPendingIntent(user.id,{...pending,dishChoice:undefined});
    }
    await saveContent(message,user,content);
    return;
  }
  if (!config.legacyRecipeFlowsEnabled) { await sendChatGenerationDisabled(chatId, user.id); return; }
  setPendingIntent(user.id,{...content,originalMid:message.message_id});
  await send(chatId, 'Найти в вашей коллекции или сохранить ваш рецепт? Ответьте «найти» или «сохранить».');
}

function normalizeGroupCommand(text) {
  return String(text || '').replace(/^\/(start|help|find|search|save)(?:@[A-Za-z0-9_]+)?(?=\s|$)/i, '/$1').trim();
}

async function leaveRejectedGroup(chatId, text, extra = {}) {
  try { await send(chatId, text, extra); }
  catch (error) { log('warn', 'telegram_group_rejection_message_failed', { error, chatId }); }
  try { await telegram('leaveChat', { chat_id: chatId }); }
  catch (error) { log('error', 'telegram_group_leave_failed', { error, chatId }); }
}

export async function handleMyChatMember(change) {
  const chat = change?.chat;
  if (chat?.type === 'private') {
    // Opening a chat is not a Bot API event. Unblocking is, and can resume intake.
    if (change.old_chat_member?.status !== 'kicked' || change.new_chat_member?.status !== 'member' || !change.from || change.from.is_bot || String(change.from.id) !== String(chat.id)) return;
    const user = resolvePrivateTelegramUser(change.from);
  identifyProductUser(user.id);
    if (!user.is_allowed) allowUser(user.id);
    if (!config.legacyRecipeFlowsEnabled) { await sendCollectionEntry(chat.id, user.id); return; }
    const pending = getPendingIntent(user.id);
    if (['dinner-onboarding-restart', 'dinner-intake', 'dinner-confirm'].includes(pending?.kind)) {
      await resumeDinnerIntake(chat.id, user.id, pending, { unblocked: true });
    } else await sendFirstDinnerEntry(chat.id, user.id, 'unblocked');
    return;
  }
  if (!chat || !['group', 'supergroup'].includes(chat.type)) return;
  const oldStatus = change.old_chat_member?.status;
  const newStatus = change.new_chat_member?.status;
  const wasActive = ['member', 'administrator'].includes(oldStatus);
  const isActive = ['member', 'administrator'].includes(newStatus);
  if (wasActive && !isActive) { deactivateTelegramGroup(chat.id); return; }
  if (!isActive || wasActive || !change.from) return;

  const inviter = upsertTelegramUser(change.from);
  const activation = activateTelegramGroup(inviter.id, chat);
  if (activation.state === 'forbidden') {
    await leaveRejectedGroup(chat.id, '<b>Групповой доступ пока не подключён</b>\n\nС ним можно добавить «Твои рецепты» в три группы и вместе:\n• искать блюда в коллекции;\n• сохранять рецепты из ссылок, фото и сообщений;\n• быстро решать, что приготовить.\n\n<a href="https://dishfinder.ru/groups.html">Посмотрите, как работает групповой доступ</a>. А из этой группы я пока выйду.', {
      reply_markup: { inline_keyboard: [[{ text: 'Посмотреть возможности', url: 'https://dishfinder.ru/groups.html' }]] }
    });
    return;
  }
  if (activation.state === 'limit') {
    await leaveRejectedGroup(chat.id, `<b>Все ${GROUP_LIMIT} места уже заняты</b>\n\nЧтобы подключить эту группу, удалите бота из одной из действующих групп — место освободится автоматически. А отсюда я пока выйду.`);
    return;
  }
  await send(chat.id, `Готово! Группа подключена (${activation.count || GROUP_LIMIT - 2}/${GROUP_LIMIT}). Я работаю с коллекцией <b>${escapeHtml(inviter.display_name)}</b>.\n\nИскать: <code>/find курица</code>\nСохранить: <code>/save текст рецепта</code>\nТакже можно ответить на моё сообщение обычной фразой.`);
}

async function handleGroupMessage(message) {
  const chatId = message.chat.id;
  const binding = getActiveTelegramGroup(chatId);
  if (!binding) return;
  if (!binding.group_access) {
    deactivateTelegramGroup(chatId);
    await leaveRejectedGroup(chatId, 'Право владельца на использование бота в группах отключено. Бот сейчас выйдет из группы.');
    return;
  }
  const owner = getUserById(binding.owner_user_id);
  if (!owner) { deactivateTelegramGroup(chatId); await leaveRejectedGroup(chatId, 'Подключение группы больше не действует. Бот сейчас выйдет из группы.'); return; }
  const rawText = message.text?.trim() || message.caption?.trim() || '';
  if (!rawText && !message.photo?.length && !message.voice && !message.audio) return;
  const text = normalizeGroupCommand(rawText);
  if (text === '/start' || text === '/help') {
    await send(chatId, 'Я ищу рецепты в коллекции владельца группы и сохраняю туда новые. Используйте <code>/find запрос</code> или <code>/save рецепт</code>. Можно также ответить на моё сообщение обычной фразой.');
    return;
  }
  if (/^\/(?:usage|delete)/i.test(text)) { await send(chatId, 'Эта команда доступна только в личном чате с ботом.'); return; }

  let content = { text, sourceType: 'text', sourceKey: undefined, url: extractSharedUrl(text) };
  if (message.voice || message.audio) {
    try {
      await telegram('sendChatAction', { chat_id: chatId, action: 'typing' });
      content = { ...(await interpretVoice(message, owner)), sourceType: 'audio', url: null };
    } catch (error) {
      log('error', 'telegram_group_voice_failed', { error, userId: owner.id, chatId });
      await send(chatId, escapeHtml(importErrorMessage(error, 'audio')));
      return;
    }
  }
  const intent = detectIntent(content.text, { hasPhoto: Boolean(message.photo?.length), hasUrl: Boolean(content.url) });
  if (intent === 'search') { await sendSearchResults(chatId, owner, content.text, { groupMode: true, sourceType: content.sourceType }); return; }
  if (intent === 'save') {
    await saveContent(message, owner, content, { groupMode: true });
    return;
  }
  await send(chatId, 'Не понял цель. Для поиска напишите <code>/find запрос</code>, для сохранения — <code>/save рецепт</code>.');
}

let running = false, pollingReady = false, draining, inboxTimer, inboxRecoveryNeeded = false;
function wakeTelegramInbox() {
  if (!running || draining) return;
  if (inboxRecoveryNeeded) {
    try { recoverTelegramInbox(); inboxRecoveryNeeded = false; }
    catch { return; }
  }
  draining = drainTelegramInbox(async update => {
    if (update.my_chat_member) await handleMyChatMember(update.my_chat_member);
    else await handleChatUpdate(update);
  }, { running: () => running }).catch(() => {
    log('error', 'telegram_inbox_storage_error');
    // No handler remains active. Retry recovery once storage becomes writable.
    inboxRecoveryNeeded = true;
  })
    .finally(() => { draining = null; });
}
export const telegramPollingReady = () => pollingReady;
export async function startTelegramPolling() {
  if (config.botPlatform !== 'telegram' || running || !config.telegramToken) return;
  running = true;
  let initialized = false, offset = 0;
  while (running) {
    try {
      if (!initialized) {
        if (config.testContour) {
          const bot = await telegram('getMe');
          if (bot.username?.toLowerCase() !== config.testBotUsername.toLowerCase()) throw new Error('Unexpected bot token for test contour');
        }
        await configureTelegramMenuButton();
        recoverTelegramInbox();
        wakeTelegramInbox();
        inboxTimer = setInterval(wakeTelegramInbox, 1000);
        inboxTimer.unref();
        initialized = true;
      }
      if (!running) break;
      const updates = await telegram('getUpdates', { offset, timeout: pollingReady ? 25 : 0, allowed_updates: ['message', 'my_chat_member', 'callback_query'] });
      if (!running) break;
      if (!pollingReady) log('info', 'telegram_polling_started');
      pollingReady = true;
      offset = recordTelegramBatch(updates);
      wakeTelegramInbox();
    } catch (error) { pollingReady = false; log('error', 'telegram_polling_error', { error }); await new Promise((resolve) => setTimeout(resolve, 3000)); }
  }
  await draining;
}
export function stopTelegramPolling() {
  clearInterval(inboxTimer);
  pollingReady = false;
  running = false;
  return draining;
}

// Both transports execute the same recipe workflow. MAX normalizes events only
// after verifying the private chat binding; external IDs remain namespaced.
export function sendOwnerSurveyPreview() {
  return inviteOwnerSurvey(telegram, webAppUrl({ view: 'collection' }));
}

async function identifySurveyBot() {
  if (config.botPlatform === 'max') return (await import('./max-client.js')).maxApiCall('/me');
  return telegram('getMe');
}
export {identifySurveyBot as identifySupportBot};

export function startNewUserInterviews() {
  startResearch(telegram, identifySurveyBot);
}

async function interviewVoice(message) {
  const media=message.voice || message.audio;
  const {buffer}=await downloadTelegramFile(media.file_id,2*1024*1024);
  const inspection=config.botPlatform==='max'?await inspectMaxAudio(buffer):null;
  if (inspection?.duration>90) throw Error('Interview voice too long');
  return transcribeInterview({buffer,mime:inspection?.mime || media.mime_type || 'audio/ogg'});
}

export async function handleChatUpdate(update) {
  // Keep requests for help and their follow-up text out of surveys and AI,
  // including when a previous conversation is still waiting for an answer.
  const helpCallback=update.callback_query;
  if(String(helpCallback?.data||'').startsWith('support:')){
    const {from,message,id,data}=helpCallback;
    if(!privateSupportChat(message?.chat,from))return;
    const user=resolvePrivateTelegramUser(from);
    await telegram('answerCallbackQuery',{callback_query_id:id}).catch(()=>{});
    return handleSupport(user,{from,chat:message.chat,message_id:id},supportTransport,data.slice(8));
  }
  const incoming=update.message;
  if(privateSupportChat(incoming?.chat,incoming?.from)){
    const text=incoming.text?.trim();
    if(text==='Нужна помощь'||text==='/support'||text==='/feedback'||
        ((!text?.startsWith('/')||text==='/cancel') && db.prepare(`SELECT 1 FROM pending_intents p
          JOIN users u ON u.id=p.user_id WHERE u.telegram_id=? AND p.payload_json LIKE '%"support":true%'`).get(String(incoming.from.id))))
      return handleMessage(incoming,update.update_id);
  }
  if (await handleInterview(update,telegram,{voice:interviewVoice})) return;
  if (config.testContour && config.botPlatform === 'telegram'
      && await handleOwnerSurvey(update, telegram, webAppUrl({ view: 'collection' }))) return;
  if (!config.testContour && await handlePilot(update, telegram, webAppUrl({ view:'collection' }))) return;
  if (await handleWebLoginUpdate(update, telegram)) return;
  const callback = update.callback_query;
  const category = String(callback?.data || '');
  const step = category.startsWith('trial:') ? 'trial' : /^dinner:(confirm|size|skip|edit)/.test(category) ? 'confirmation' : category.startsWith('profile:') ? 'onboarding' : 'request';
  return productOperation(step, async context => {
    const result = await handleChatWorkflow(update);
    assertMaxDeliveryAvailable();
    if (context.userId && !context.queuedImport) recordProduct(context.userId, 'step_submit', { step:context.step, flowId: context.id });
    return result;
  });
}
async function handleChatWorkflow(update) {
  if (update.callback_query) {
    if (!await handleImportRetry(update.callback_query) && !await handleDishCallback(update.callback_query,dishTransport) && !await handlePhotoDraftCallback(update.callback_query) && !await handleTrialReminderCallback(update.callback_query) && !await handleTrialCallback(update.callback_query) && !await handleMainMenuCallback(update.callback_query) && !await handleTestResetCallback(update.callback_query) && !await handleDinnerIntakeCallback(update.callback_query) && !await handleRecipeDialogueCallback(update.callback_query)) await handleSuggestionCallback(update.callback_query);
  } else if (update.message) await handleMessage(update.message, update.update_id);
}

export async function handleTestResetCallback(callback) {
  if (!canResetTestUser(callback.from?.id) || !callback.data?.startsWith('test:reset:')) return false;
  if (callback.message?.chat?.type !== 'private' || String(callback.message.chat.id) !== String(callback.from.id)) return false;
  await telegram('answerCallbackQuery', { callback_query_id: callback.id });
  if (callback.data === 'test:reset:confirm') {
    resetTestUser(callback.from.id);
    await send(callback.message.chat.id, 'Тестовый профиль сброшен. Нажмите /start, чтобы пройти путь нового пользователя.', config.botPlatform === 'max' ? { max_ephemeral: true } : {});
  } else if (callback.data === 'test:reset:cancel') await send(callback.message.chat.id, 'Сброс отменён.');
  return true;
}
