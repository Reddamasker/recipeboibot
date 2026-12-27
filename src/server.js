import { enqueueImport, changeImport } from './import-queue.js';
import { productContext } from './product-context.js';
import { readFamilyPrices } from './family-prices.js';
import { familyPriceRub } from './family-order-pricing.js';
import { getFamilyAccess, familyMaxAvailable, claimMaxFamilyOrder, getMaxFamilyOrder, familyCheckoutMode } from './family-checkout.js';
import { familyBridgePath, maxMenuPrices, receiveFamilyBridge } from './family-max-bridge.js';
import { hasMaxFamilyAccess, resolveMaxFamily, startMaxPurchase, pendingMaxPurchase } from './max-family-access.js';
import { familySiteRoute, createMenuPurchase, menuPaymentFrame, validateMenuSettings } from './family-site.js';
import {verifiedMailOrigin,deliveryEvent,mailSettings} from './family-mail-provider.js';
import {markMailEvent} from './family-mail.js';
import { samokatMetadata, samokatPath } from './samokat-client.js';
import { generatedCatalog, getSearchOffer } from './db.js';
import { ownerSurveyReport } from './owner-survey.js';
import { pilotReport, pilotDashboard } from './survey-report.js';
import { interviewReport, researchDashboard } from './interview-report.js';
import { receiveSlot } from './interview-quota.js';
import { isRetiredRecipeRoute } from './retired-flows.js';
import { importErrorMessage } from './import-error-message.js';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { buildWebDocument, buildMiniAppDocument, acceptsGzip } from './web-document.js';
import { config } from './config.js';
import { webLoginRoute, webLoginStore, webLoginPreviewDocument } from './web-login-prototype.js';
import { platformLegalDocument } from './platform-legal.js';
import { db, archiveRecipe, createDinnerRecipeShare, createRecipeShare, deleteUserData, getRecipe, getRecipeImage, getRecipeSuggestion, getSharedRecipe, getSharedRecipeImage, getSuggestionImage, listImportJobs, listRecipes, saveRecipeSuggestion, searchRecipes, updateRecipe, resolvePrivateTelegramUser } from './db.js';
import { importTextWithAccess as importText, importUrlWithAccess as importUrl, importYoutubePlaylist } from './importer.js';
import { resolveRecipeRequest, suggestForEmptySearch, assertSuggestionCurrent } from './suggestions.js';
import { validateTelegramInitData } from './security.js';
import { validateMaxInitData, verifyMaxWebhookSecret } from './max-auth.js';
import { bindAppAdvertising } from './user-ad-attribution.js';
import { callbackDestination, jwsRoutingParameters } from './payment-routing.js';
import { enqueueMaxUpdate } from './max-events.js';
import { log } from './log.js';
import { ensureRecipeImage, ensureSuggestionImage } from './recipe-images.js';
import { transcribeAudio, answerRecipeQuestion } from './openai.js';
import { getDinnerContext, getFoodProfile, getDinnerOptionImage, getDislikedDinnerTitles, addDinnerEvent } from './dinner-store.js';
import { pantryCoverage, SEED_RECIPES } from './dinner.js';
import { getTasteCatalog, namedDishRatings, withoutCatalogDishes } from './taste-profile.js';
import { normalizedRecipeTitle } from './recipe-rejection.js';
import { changeDinnerRequest, decideDinner, finishDinner, getDinnerRecipe, nextDinner, prefetchDinner, recommendDinner, rejectDinnerBatch, replaceDinner, setDinnerRejectionReason, startDinner, startDinnerOnboarding, updateDinnerProfile } from './dinner-service.js';
import { cancelMockAutoRenew, claimMockOffer, createMockOrder, finishMockOrder, mockPaymentStatus, resetTestUser } from './contour-sandbox.js';
import { getNotificationSchedule, markChoiceFailed, markChoiceSent, saveNotificationSchedule } from './notification-store.js';
import { openNotificationDinner, selectNotificationDinner } from './notifications.js';
import { sendNotificationRecipeLink, sendFeedbackNotification, telegramPollingReady } from './telegram.js';
import { submitFeedback, restoreFeedbackConversation } from './feedback.js';
import { billingAvailable, cancelAutoRenew, createPaymentOrder, getBillingOffer, getPaymentOrder, paymentRedirectDocument, paymentReturnDocument, processRobokassaResult, processRobokassaResultJws, recordBillingExposure } from './billing.js';
import { promoQuote, redeemFreePromo } from './promos.js';
import { getSubscriptionAccess, getPendingFirstRecipe, startTrial, getTrialStatus, requireRecipeEntry, protectFirstRecipeResponse, assertFirstRecipeReadable, firstRecipePreviewLocked } from './subscriptions.js';
import { queueTrialWelcome, deliverTrialWelcome, markFirstRecipeReadForWelcome } from './trial-welcome.js';
import { digestMember } from './trial-digest-store.js';
import { youtubePlaylist } from './youtube.js';
import { retryVideoNutrition } from './video-nutrition.js';
import { ensureNutrition } from './nutrition-service.js';
import { advertisingRedirect, campaignLink, createCampaign, setCampaignStats, isAdvertisingProbe } from './funnel.js';
import { recordCampaignPriceExposure } from './campaign-prices.js';
import { mergeMaxFunnelReport, maxFunnelSnapshot, maxFunnelAuthorized } from './max-funnel.js';
import { catalogDetailFilters, catalogDetailReport, dashboardCatalogDetails } from './catalog-detail-analytics.js';
import { userAdJourneyFilters, userAdJourneyReport, dashboardUserAdJourneys } from './user-ad-journey.js';
import { enrichUserAdJourneyReport } from './yandex-journey-enrichment.js';
import { MAX_AD_PLACEMENT } from './max-acquisition.js';
import { openDashboardSession, closeDashboardSession, dashboardSessionValid } from './funnel-auth.js';
import { directImportStatus, syncDirectCampaigns, dashboardFunnelReport } from './yandex-direct.js';
import { recordLandingHtmlLoad, recordLandingView, recordLandingIdentity, landingRedirect, landingReport } from './landing-funnel.js';
import { recordDirectLandingClick } from './landing-direct-links.js';
import { taggedStartSnapshot } from './tagged-bot-starts.js';
import { landingStartOutcomes } from './landing-start-outcomes.js';
import { collectionAd, collectionStats } from './my-recipes-campaign.js';
import { familyAd, familySpend } from './family-dashboard.js';
import { familyDetailsReport, inspectFamilyPayment } from './family-detail-report.js';
import { familyFormSent } from './family-details.js';
import { familyLinkReport, familyPeriod } from './family-link-stats.js';
import { menuSnapshot, menuReport } from './menu-intents.js';
import { offerReport } from './offer-comparison.js';
import { campaignJourneySnapshot, campaignJourneyReport, campaignJourneyFilters } from './campaign-journey.js';
import { recordLandingHeatmap, landingHeatmapReport, landingHeatmapPreview } from './landing-heatmap.js';
import { landingMetrikaCounter, metrikaSources, metrikaConnections, metrikaFrames } from './landing-metrika.js';
import { telegramOpenDocument } from './telegram-open.js';
import { picksEnabled, lookupPicks, pickDetail } from './recipe-picks.js';
import { catalogSearch, catalogRecipe, catalogDaily, catalogPreview } from './web-catalog.js';
import { isPublicCatalogRecipe, publicCatalogRecipeIds, saveCatalogRecipeForUser, saveWeekDish } from './catalog-handoff.js';
import { publicCatalogRecipes } from './public-catalog.js';
import { createCatalogHandoff, catalogHandoffPublicKey, verifyCatalogEnvelope, catalogHandoffResolveForTarget, acceptCatalogHandoffOutcome, registerCatalogAcquisitionVisit } from './catalog-handoff-transport.js';
import { withEngagementReceipts, acknowledgeEngagement, recordEngagement } from './recipe-engagement.js';
import { acceptProductEvents, apiStep, identifyProductUser, productOperation, recordProduct } from './product-analytics.js';
import { lookupMarket, withMenuOffers } from './menu-market.js';
import { familyUsage, maxUsage } from './family-usage.js';
import { dashboardSupport, internalSupport } from './support-report.js';
import {setupFulfillment,issueFulfillment,markFulfillmentIssue} from './family-fulfillment.js';
import {receiveFulfillment} from './family-fulfillment-max.js';
import { createMenuWeeks, pricedCatalog } from './menu-weeks.js';
import { createRecipeWorkspace } from './recipe-workspace.js';
import { createRecipeCardStore } from './recipe-card.js';
import { workspaceFeature, menuMilestone } from './workspace-analytics.js';
import { isImportFailureOwner, importFailureReport, removeImportFailure } from './import-failures.js';
import { createMiniAppHealth, isIphoneWebView } from './mini-app-health.js';

const publicDir = path.resolve('public');
const gzipAsync = promisify(gzip);
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ico': 'image/x-icon' };
import { rateLimit } from './rate-limit.js';
import { validDishName, offerForMissingDish, generationView, generateMissingDish, saveGeneratedDish, pendingCatalogCover } from './catalog-generation.js';
let webDocument;
let miniDocument;
const miniAppHealth = createMiniAppHealth();
const recipeCards = createRecipeCardStore(db, {
  getRecipe(userId, id) { assertFirstRecipeReadable(userId, { recipeId: id }); return getRecipe(userId, id); },
  authorizeAsk(userId) { requireRecipeEntry(userId); rateLimit(`ai:${userId}`, 8, 60_000); },
  answer: input => answerRecipeQuestion({ ...input, profile: getFoodProfile(input.userId) })
});
const recipeWorkspace = createRecipeWorkspace(db, {
  archiveRecipe,
  cardStore: recipeCards,
  saveCatalogRecipe(userId, catalogId, options) {
    if(catalogId.startsWith('weekdish-')){
      if(!(demoMenu || hasMaxFamilyAccess(userId) || getFamilyAccess(userId)))
        throw Object.assign(new Error('Блюдо недоступно'),{status:404});
      return saveWeekDish(userId,catalogId);
    }
    // All catalogue writes, including the weekly planner, pass through this callback
    // inside the workspace transaction. Previously stored personal copies stay readable.
    if (!getSubscriptionAccess(userId).active) {
      if (!catalogRecipe(catalogId) && !(config.testContour && pickDetail(catalogId))) {
        throw Object.assign(new Error('Рецепт недоступен'), { status: 404 });
      }
      throw Object.assign(new Error('Чтобы добавить рецепт из каталога, нужен полный доступ.'), { status: 402, code: 'CATALOG_ACCESS' });
    }
    return saveCatalogRecipeForUser(userId, catalogId, options);
  },
  planner: {
    saved(userId) {
      const granted = firstRecipePreviewLocked(userId) ? new Set(publicCatalogRecipeIds(userId)) : null;
      return listRecipes(userId).filter(recipe => recipe.status === 'ready' && (!granted || granted.has(recipe.id)));
    },
    catalog: publicCatalogRecipes,
    context(userId) {
      const profile = getFoodProfile(userId);
      // Weekly shopping scales known source portions to the household size.
      // Smaller recipe yields need not be rejected by the dinner engine.
      // Catalog ratings already supply taste features and exact liked titles.
      // Only legacy free-text choices need lexical matching per candidate.
      const favoriteTitles = Object.entries(namedDishRatings(profile.dishRatings)).filter(([, rating]) => rating > 0).map(([title]) => normalizedRecipeTitle(title));
      return { profile: { ...profile, householdSize: null, dishPreferences: withoutCatalogDishes(profile.dishPreferences) },
        favoriteTitles: new Set(favoriteTitles), portions: profile.householdSize, feedback: { avoidTitles: getDislikedDinnerTitles(userId) } };
    }
  },
  getRecipe(userId, id, { readOnly = false } = {}) {
    // Active access is already sufficient; preview must not persist the
    // incidental first-recipe unlock performed by the normal read gate.
    if (!readOnly || !getSubscriptionAccess(userId).active) assertFirstRecipeReadable(userId, { recipeId: id });
    return getRecipe(userId, id);
  }
});

function securityHeaders(response, scriptHashes = '', metrika = false) {
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('permissions-policy', 'camera=(), microphone=(self), geolocation=()');
  const sdkOrigin = config.botPlatform === 'max' ? 'https://st.max.ru' : 'https://telegram.org';
  const frameOrigins = config.botPlatform === 'max' ? 'https://max.ru https://web.max.ru https://*.max.ru' : 'https://web.telegram.org https://*.telegram.org';
  response.setHeader('content-security-policy', `default-src 'self'; script-src 'self' ${sdkOrigin} ${scriptHashes}; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self'; frame-ancestors ${frameOrigins}`);
  if (metrika) response.setHeader('content-security-policy', `default-src 'self'; script-src 'self' ${sdkOrigin} ${scriptHashes} ${metrikaSources} https://yastatic.net https://tracker.metricool.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ${metrikaConnections}; child-src 'self' blob: ${metrikaSources}; frame-src 'self' blob: ${metrikaSources}; frame-ancestors 'self' ${frameOrigins} ${metrikaFrames}`);
}
function serializeJson(response, value) {
  if (response.recipeGateUserId) {
    value = protectFirstRecipeResponse(response.recipeGateUserId, value);
    value = withEngagementReceipts(response.recipeGateUserId, value);
  }
  return JSON.stringify(value);
}
function sendJson(response, status, body, headers = {}) {
  securityHeaders(response);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  response.end(body);
}
function json(response, status, value) {
  sendJson(response, status, serializeJson(response, value));
}
async function bodyJson(request, maxBytes = Math.ceil(config.maxUploadBytes * 4 / 3) + 100_000) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > maxBytes) throw Object.assign(new Error('Запрос слишком большой'), { status: 413 }); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw Object.assign(new Error('Неверный JSON'), { status: 400 }); }
}
async function bodyText(request, maxBytes = 16_000) {
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > maxBytes) throw Object.assign(new Error('Запрос слишком большой'), { status: 413 }); chunks.push(chunk); }
  return Buffer.concat(chunks).toString('utf8');
}
async function relayRobokassaResult(destination, body, params, contentType = 'application/x-www-form-urlencoded; charset=utf-8') {
  const response = await fetch(destination, {
    method: 'POST',
    headers: { 'content-type': contentType },
    redirect: 'error',
    body,
    signal: AbortSignal.timeout(5000)
  });
  const acknowledgement = (await response.text()).trim();
  const invId = Number(params.InvId ?? params.invid ?? params.INVID);
  if (!response.ok || !Number.isSafeInteger(invId) || acknowledgement !== `OK${invId}`) throw Object.assign(new Error('Callback платежа не подтверждён'), { status: 502 });
  return acknowledgement;
}
function htmlResponse(response, status, document, { paymentForm = false } = {}) {
  securityHeaders(response);
  if (paymentForm) response.setHeader('content-security-policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action https://auth.robokassa.ru; base-uri 'none'");
  else response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'");
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  response.end(document);
}
export function clientIp(request, trustProxy = config.trustProxy) {
  const remote = String(request.socket?.remoteAddress || '').trim();
  if (!trustProxy) return remote || 'unknown';
  const realIp = String(request.headers?.['x-real-ip'] || '').trim();
  const forwarded = String(request.headers?.['x-forwarded-for'] || '').split(',')[0].trim();
  if (net.isIP(realIp)) return realIp;
  if (net.isIP(forwarded)) return forwarded;
  return remote || 'unknown';
}
function authenticate(request, { readOnly = false } = {}) {
  const header = request.headers.authorization || '';
  const scheme = config.botPlatform === 'max' ? 'mxa ' : 'tma ';
  if (!header.startsWith(scheme)) throw Object.assign(new Error(`Откройте приложение из ${config.botPlatform === 'max' ? 'MAX' : 'Telegram'}`), { status: 401 });
  const telegramUser = config.botPlatform === 'max' ? validateMaxInitData(header.slice(4), config.maxToken) : validateTelegramInitData(header.slice(4), config.telegramToken);
  request.telegramUser = telegramUser;
  let user;
  if (readOnly) {
    const owner = db.prepare('SELECT * FROM users WHERE telegram_id=?').get(String(telegramUser.id));
    user = owner && (db.prepare('SELECT u.* FROM private_test_profiles p JOIN users u ON u.id=p.test_user_id WHERE p.owner_user_id=?').get(owner.id) || owner);
  } else user = resolvePrivateTelegramUser(telegramUser);
  // A verified MAX Mini App identity does not require a prior bot_started event.
  // Keep is_allowed as chat-start state: setting it here would fabricate starts,
  // returning acquisition users and permission to send chat messages.
  if (user) identifyProductUser(user.id);
  if (user && !readOnly) bindAppAdvertising(user, new URLSearchParams(header.slice(4)).get('start_param'));
  if (!user || (config.botPlatform !== 'max' && !user.is_allowed)) throw Object.assign(new Error('Вернитесь в чат бота и нажмите Start'), { status: 403 });
  rateLimit(`user:${user.id}`);
  return user;
}
function cleanRecipeInput(input, existing = {}) {
  const title = String(input.title ?? existing.title ?? '').trim().slice(0, 180);
  if (!title) throw Object.assign(new Error('Нужно название'), { status: 400 });
  const strings = (value, max = 100) => Array.isArray(value) ? value.slice(0, max).map((x) => String(x).trim()).filter(Boolean) : [];
  const ingredients = Array.isArray(input.ingredients) ? input.ingredients.slice(0, 100).map((x) => typeof x === 'string' ? { raw: x.slice(0, 400), name: x.slice(0, 180), quantity: null, unit: null, comment: null, confidence: 1 } : { raw: String(x.raw || x.name || '').slice(0, 400), name: String(x.name || x.raw || '').slice(0, 180), quantity: x.quantity != null && x.quantity !== '' && Number.isFinite(Number(x.quantity)) ? Number(x.quantity) : null, unit: x.unit ? String(x.unit).slice(0, 40) : null, comment: x.comment ? String(x.comment).slice(0, 180) : null, confidence: Math.max(0, Math.min(1, Number(x.confidence ?? 1))) }) : existing.ingredients || [];
  const steps = Array.isArray(input.steps) ? input.steps.slice(0, 100).map((x, i) => ({ position: i + 1, text: String(typeof x === 'string' ? x : x.text || '').trim().slice(0, 1200), confidence: Math.max(0, Math.min(1, Number(x.confidence ?? 1))) })).filter((x) => x.text) : existing.steps || [];
  const minutes = key => { const value = input[key] !== undefined ? input[key] : existing[key]; return value == null || value === '' ? null : Math.max(0, Math.min(2880, Number(value) || 0)); };
  return { ...(Object.hasOwn(input, 'totalMinutes') ? { totalMinutes: minutes('totalMinutes') } : {}), title, description: String(input.description ?? existing.description ?? '').slice(0, 2000), servings: input.servings === null || input.servings === '' ? null : Math.max(1, Math.min(100, Number(input.servings ?? existing.servings) || 1)), prepMinutes: minutes('prepMinutes'), cookMinutes: minutes('cookMinutes'), ingredients, steps, tags: input.tags ? strings(input.tags, 20).map((x) => x.slice(0, 50)) : existing.tags || [], warnings: input.warnings ? strings(input.warnings, 20).map((x) => x.slice(0, 300)) : existing.warnings || [], notes: String(input.notes ?? existing.notes ?? '').slice(0, 3000), sourceUrl: input.sourceUrl ?? existing.sourceUrl ?? null, sourceName: input.sourceName ?? existing.sourceName ?? null, status: ['draft','ready'].includes(input.status) ? input.status : existing.status || 'draft' };
}
function detectedImageMime(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return null;
}

// The list, daily suggestion and anonymous detail contain only a preview.
function catalogDetail(response, user, recipe) {
  if (!recipe) return json(response, 404, { error: 'Рецепт недоступен' });
  if (user && getSubscriptionAccess(user.id).active) {
    return json(response, 200, withEngagementReceipts(user.id, recipe));
  }
  const { id, title, minutes, image, servings } = recipe;
  const preview = { id, title, image, minutes, servings, ingredientCount: recipe.ingredients.length, locked: true };
  if (!user) return json(response, 200, preview);
  preview.trial = { eligible: !getTrialStatus(user.id).used };
  return json(response, 200, withEngagementReceipts(user.id, preview));
}

const demoMenu=config.testContour && config.botPlatform==='telegram';
const menuWeeks=createMenuWeeks(db);
const menuPrices=async()=>withMenuOffers(await readFamilyPrices(config.databasePath));

async function api(request, response, url) {
  const previewGroceries = url.pathname === '/api/workspace/groceries-preview';
  const previewPlan = url.pathname === '/api/workspace/smart-plan-preview';
  const user = authenticate(request, { readOnly: previewGroceries || previewPlan });
  identifyProductUser(user.id);
  if (!config.legacyRecipeFlowsEnabled && isRetiredRecipeRoute(url.pathname, request.method)) throw Object.assign(new Error('Этот сценарий отключён. Откройте коллекцию или каталог рецептов.'), { status: 410 });
  if(url.pathname==='/api/workspace/menu-product-search'){
    if(request.method!=='POST')return json(response,405,{error:'Метод не поддерживается'});
    rateLimit('menu-product:'+user.id,12);
    try{return json(response,200,await lookupMarket(await bodyJson(request,512)));}
    catch(e){if([400,429,503].includes(e.status))return json(response,e.status,{error:e.message});throw e;}
  }
  if(url.pathname==='/api/workspace/family-checkout'){
    const max=config.botPlatform==='max';
    if(request.method==='GET'){
      rateLimit('menu-payment-status:'+user.id,30);
      const active=max ? hasMaxFamilyAccess(user.id)||!!await pendingMaxPurchase(user) : !!getFamilyAccess(user.id);
      return json(response,200,{active});
    }
    if(request.method!=='POST')return json(response,405,{error:'Метод не поддерживается'});
    rateLimit('menu-payment:'+user.id,8);
    const order=await bodyJson(request,12000);
    if(max ? hasMaxFamilyAccess(user.id) : getFamilyAccess(user.id))return json(response,200,{active:true});
    if(!order||order.consent!==true||order.comparison!==1||order.offerRub!==familyPriceRub||
        typeof order.checkoutKey!=='string'||!/^[a-f0-9]{64}$/.test(order.checkoutKey))
      return json(response,400,{error:'Проверь условия доступа.'});
    if(max){
      const {adults,kids,comparison,basketCost,quote,checkoutMode,offerRub,consent,checkoutKey}=order;
      const state=validateMenuSettings(order);
      if(!Array.isArray(quote)||quote.length!==4||!quote.every(row=>Array.isArray(row)&&row.length===5&&
         row.every(n=>n===null||Number.isSafeInteger(n)))||!Number.isSafeInteger(basketCost)||checkoutMode!=='live'||
         !Array.isArray(state.plan)||state.plan.length!==7||state.plan.some(r=>!Array.isArray(r)||r.length!==3||!r.every(Number.isSafeInteger)))
        return json(response,400,{error:'Обнови расчёт перед оплатой.'});
      return json(response,200,await startMaxPurchase(user,{state,adults,kids,comparison,basketCost,quote,checkoutMode,offerRub,consent,checkoutKey}));
    }
    return json(response,200,await createMenuPurchase({id:user.id},order));
  }
  if (url.pathname==='/api/workspace/menu-weeks') {
    if(!['GET','POST'].includes(request.method))return json(response,405,{error:'Метод не поддерживается'});
    const input=request.method==='POST'?await bodyJson(request,24000):null;
    // MAX stores the expiry marker locally. Resolve the actual order and its
    // current scope on the issuing server, including on every edit.
    const max=config.botPlatform==='max';
    let remote=null;
    if(max){
      if(hasMaxFamilyAccess(user.id)){
        try{remote=await resolveMaxFamily(user);}
        catch(error){markFulfillmentIssue(db,user.id,'error');throw error;}
      }else if(request.method==='GET'){
        remote=await pendingMaxPurchase(user).catch(()=>{markFulfillmentIssue(db,user.id,'error');return null;});
      }
    }
    const access=max ? remote?.access??null : getFamilyAccess(user.id);
    const scope=access?.id||(demoMenu?'demo':'personal');
    const canReadCatalog=scope!=='personal' && getSubscriptionAccess(user.id).active;
    if(request.method==='GET'){
      let prices,weeks;
      try{
        prices=max ? (remote?remote.prices:await maxMenuPrices()) : await menuPrices();
        weeks=menuWeeks.list(user.id,scope);
      }catch(error){if(access?.paidAt)markFulfillmentIssue(db,user.id,'error');throw error;}
      const deliveryMarker=issueFulfillment(db,user.id,access);
      return json(response,200,{scope,access,prices,weeks,...(deliveryMarker?{deliveryMarker}:{}),
        ...(scope==='personal'?{priceRub:familyPriceRub}:scope==='demo'&&familyCheckoutMode()==='test'?{priceRub:familyPriceRub,testQuote:true}:{}),...(canReadCatalog?{catalog:pricedCatalog()}:{})});
    }
    try {
      const result=menuWeeks.save(user.id,scope,input,canReadCatalog);
      if(access&&result.version>input.version)recordProduct(user.id,'menu_saved',{step:'other'});
      return json(response,200,result);
    }
    catch(error) {
      if([400,403,409].includes(error.status))return json(response,error.status,{error:error.message});
      throw error;
    }
  }
  if (previewGroceries || previewPlan) {
    if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
    try {
      const input = await bodyJson(request, 16000);
      return json(response, 200, previewPlan ? await recipeWorkspace.smartPlanPreview(user.id, input) : recipeWorkspace.groceriesPreview(user.id, input));
    } catch (error) {
      if ([400, 402, 404, 409, 413, 422].includes(error.status)) return json(response, error.status, {
        error: error.message, ...(/^[A-Z_]{1,50}$/.test(error.code || '') ? { code: error.code } : {}),
        ...(error.offerPath ? { offerPath: error.offerPath } : {})
      });
      throw error;
    }
  }
  if (picksEnabled && request.method==='GET' && url.pathname.startsWith('/api/recipe-pick/')) {
    const card=pickDetail(url.pathname.slice('/api/recipe-pick/'.length));
    return catalogDetail(response, user, card);
  }
  if (url.pathname === '/api/catalog-name-search' && request.method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim();
    const picks = picksEnabled ? lookupPicks(url.searchParams) : null;
    const result = catalogSearch(url.searchParams,picks);
    if (picksEnabled) {
      result.picks = picks;
      const flowId=request.headers['x-recipe-flow'];
      if (/^[a-f0-9-]{36}$/i.test(flowId||'') && query && Number(url.searchParams.get('page')||1)===1)
        recordProduct(user.id,'pick_response',{step:'other',flowId,detail:{phase:picks?'prepared':result.total?'catalog':'empty'}});
    }
    if (!picks && !result.total && validDishName(query) && [...url.searchParams.keys()].every(k=>['q','page'].includes(k))) {
      const ref = offerForMissingDish(user.id, query);
      result.generation = {ref, ...generationView(user.id,ref)};
    }
    return json(response,200,result);
  }
  const cover = url.pathname.match(/^\/api\/catalog-generation\/([0-9a-f-]{36})\/cover$/);
  if (cover) {
    if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
    const view = generationView(user.id,cover[1]);
    if (view.state !== 'ready') return json(response,404,{error:'Обложка недоступна'});
    return json(response,200,{imagePending:view.imagePending,thumbnailUrl:view.recipe.thumbnailUrl || null});
  }
  const generation = url.pathname.match(/^\/api\/catalog-generation\/([0-9a-f-]{36})\/(create|save)$/);
  if (generation) {
    if (request.method !== 'POST') return json(response,405,{error:'Метод не поддерживается'});
    const {attempt=0} = await bodyJson(request,512);
    const [,ref,action] = generation;
    return json(response,200,action==='save' ? saveGeneratedDish(user.id,ref) : await generateMissingDish(user.id,ref,attempt));
  }
  if (url.pathname === '/api/chat-catalog') {
    if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
    const ref=url.searchParams.get('ref');
    const offer=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ref||'') && getSearchOffer(user.id,ref);
    if (!offer || offer.query.length>100) return json(response,404,{error:'Срок поиска истёк. Введи название блюда ещё раз.'});
    const result = catalogSearch(new URLSearchParams({q:offer.query}));
    const issued = db.prepare('SELECT 1 FROM catalog_generation_offers WHERE id=?').get(ref);
    if (issued || (!result.total && validDishName(offer.query))) {
      const offerRef = issued ? ref : offerForMissingDish(user.id,offer.query);
      result.generation = {ref:offerRef,...generationView(user.id,offerRef)};
    }
    return json(response,200,{query:offer.query,result});
  }
  response.recipeGateUserId=user.id;
  if (request.method === 'POST' && url.pathname === '/api/analytics') {
    return json(response, 200, acceptProductEvents(user.id, await bodyJson(request, 16000)));
  }
  if (request.method === 'POST' && url.pathname === '/api/engagement') {
    return json(response, 200, { recorded: acknowledgeEngagement(user.id, await bodyJson(request, 2000)) });
  }
  if (url.pathname === '/api/workspace') {
    if (request.method === 'GET') return json(response, 200, recipeWorkspace.read(user.id));
    if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
    const input = await bodyJson(request, 1_800_000);
    try {
      const started = Date.now();
      const result = recipeWorkspace.mutate(user.id, input);
      if (!result.operation?.replayed) {
        const feature = workspaceFeature(input.action);
        recordProduct(user.id, 'workspace_saved', { id: `workspace-${input.operationId}`, step: feature === 'collections' ? 'collection' : 'other',
          flowId: input.operationId, durationMs: Date.now() - started, detail: { feature, action: input.action, milestone: menuMilestone(input,result) } });
      }
      return json(response, 200, result);
    } catch (error) {
      if (error.status === 402 && error.code === 'CATALOG_ACCESS') {
        return json(response, 402, { error: error.message, code: error.code, offerPath: '/?view=offer' });
      }
      if ([400, 404, 409, 413, 415, 422].includes(error.status)) return json(response, error.status, {
        error: error.message,
        ...(/^[A-Z_]{1,50}$/.test(error.code || '') ? { code: error.code } : {}),
        ...(Number.isSafeInteger(error.currentVersion) ? { currentVersion: error.currentVersion } : {})
      });
      throw error;
    }
  }
  const cardRoute = url.pathname.match(/^\/api\/recipes\/([^/]+)\/card(?:\/(ask))?$/);
  if (cardRoute) {
    const id = decodeURIComponent(cardRoute[1]);
    if (!cardRoute[2] && request.method === 'GET') return json(response, 200, { ...recipeCards.read(user.id, id), workspaceVersion: recipeWorkspace.read(user.id).version });
    if (cardRoute[2] === 'ask' && request.method === 'POST') {
      const input = await bodyJson(request, 8000), started = Date.now();
      try {
        const result = await recipeCards.ask(user.id, id, input);
        if (result.status === 'completed' && !result.replayed) recordProduct(user.id, 'workspace_saved', {
          id: `workspace-${input.operationId}`, step: 'collection', flowId: input.operationId, durationMs: Date.now() - started,
          detail: { feature: 'collections', action: 'collections.askRecipe' }
        });
        return json(response, result.status === 'pending' ? 202 : 200, result);
      } catch (error) {
        // Only a known rejection with no durable attempt may unlock a new
        // question. A lost/proxy 5xx or an existing UUID remains ambiguous.
        const notStarted = [400, 402, 404, 429].includes(error.status)
          && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input?.operationId || '')
          && !recipeCards.hasQuestionOperation(user.id, input.operationId);
        if (Number.isInteger(error.status) && error.status >= 400 && error.status <= 599) return json(response, error.status, {
          error: error.message, ...(/^[A-Z_]{1,50}$/.test(error.code || '') ? { code: error.code } : {}),
          ...(error.operationId ? { operationId: error.operationId, replayed: Boolean(error.replayed) } : {}),
          ...(notStarted ? { operationId: input.operationId, started: false } : {}),
          ...(error.offerPath ? { offerPath: error.offerPath } : {})
        });
        throw error;
      }
    }
    return json(response, 405, { error: 'Метод не поддерживается' });
  }
  if (request.method === 'POST' && url.pathname === '/api/feedback') {
    const input = await bodyJson(request, 16000);
    const result = await submitFeedback(user.id, request.telegramUser, { ...input, source: 'app' }, sendFeedbackNotification);
    restoreFeedbackConversation(user.id);
    return json(response, 201, result);
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/promo/quote') {
    const input = await bodyJson(request, 1000);
    return json(response, 200, promoQuote(user.id, input.code, input.periodMonths ?? 1));
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/promo/redeem') {
    const input = await bodyJson(request, 1000);
    const redemption = redeemFreePromo(user.id, input.code, new Date(), input.periodMonths ?? 1);
    return json(response, 200, { ...redemption, payment: config.testContour && !billingAvailable() ? mockPaymentStatus(user.id) : getBillingOffer(user.id) });
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/trial') {
    const input = await bodyJson(request, 2000);
    // Preserve ordering without delaying activation for a separate telemetry request.
    if (input.offerView) { try { acknowledgeEngagement(user.id, input.offerView); } catch { /* Analytics cannot block access. */ } }
    recordEngagement(user.id, 'trial_clicked');
    const used = getTrialStatus(user.id).used;
    const trial = startTrial(user.id);
    if (!used && trial.active) {
      recordEngagement(user.id, 'trial_activated');
      addDinnerEvent(user.id, 'trial_started', { detail: { source: 'app' } });
      queueTrialWelcome(user.id, request.telegramUser.id, { ready: !getPendingFirstRecipe(user.id), timezone: input.timezone });
    }
    response.once('finish', () => { void deliverTrialWelcome(user.id); });
    return json(response, 200, config.testContour && !billingAvailable() ? mockPaymentStatus(user.id) : getBillingOffer(user.id));
  }
  if (request.method === 'GET' && url.pathname === '/api/billing/offer') {
    if (config.testContour && !billingAvailable()) return json(response, 200, mockPaymentStatus(user.id));
    return json(response, 200, getBillingOffer(user.id));
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/exposure') {
    const input = await bodyJson(request, 1000);
    if (input.campaign === true) recordCampaignPriceExposure(user.id);
    if (config.testContour && !billingAvailable()) return json(response, 200, { recorded: claimMockOffer(user.id) });
    return json(response, 200, { recorded: recordBillingExposure(user.id) });
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/orders') {
    const input = await bodyJson(request, 1000);
    if (config.testContour && !billingAvailable()) return json(response, 201, { ...createMockOrder(user.id, input.method || 'card', Boolean(input.autoRenew), input.promoCode, input.periodMonths), mode: 'mock' });
    recordProduct(user.id, 'checkout_requested', {step:'checkout'});
    const order = createPaymentOrder(user.id, { autoRenew: input.autoRenew === true, consentVersion: input.consentVersion, promoCode: input.promoCode, periodMonths: input.periodMonths });
    recordProduct(user.id, 'order_ready', {step:'checkout',detail:{orderId:order.id}});
    return json(response, 201, { ...order, mode: 'provider' });
  }
  const billingOrder = url.pathname.match(/^\/api\/billing\/orders\/([0-9a-f-]{36})$/i);
  if (request.method === 'GET' && billingOrder) return json(response, 200, getPaymentOrder(user.id, billingOrder[1]));
  const billingResult = url.pathname.match(/^\/api\/billing\/orders\/([0-9a-f-]{36})\/result$/i);
  if (request.method === 'POST' && billingResult && config.testContour && !billingAvailable()) {
    const input = await bodyJson(request, 1000);
    return json(response, 200, finishMockOrder(user.id, billingResult[1], input.result));
  }
  if (request.method === 'POST' && url.pathname === '/api/billing/auto-renew/cancel') {
    if (config.testContour && !billingAvailable()) return json(response, 200, cancelMockAutoRenew(user.id));
    return json(response, 200, cancelAutoRenew(user.id));
  }
  if (url.pathname.startsWith('/api/test/')) {
    if (!config.testContour) return json(response, 404, { error: 'Не найдено' });
    if (request.method === 'GET' && url.pathname === '/api/test/payment') return json(response, 200, mockPaymentStatus(user.id));
    if (request.method === 'POST' && url.pathname === '/api/test/orders') {
      const input = await bodyJson(request, 1000);
      return json(response, 201, createMockOrder(user.id, input.method));
    }
    const orderResult = url.pathname.match(/^\/api\/test\/orders\/([0-9a-f-]{36})\/result$/i);
    if (request.method === 'POST' && orderResult) {
      const input = await bodyJson(request, 1000);
      return json(response, 200, finishMockOrder(user.id, orderResult[1], input.result));
    }
    if (request.method === 'POST' && url.pathname === '/api/test/reset') {
      resetTestUser(user.telegram_id);
      return json(response, 200, { reset: true });
    }
    return json(response, 404, { error: 'Не найдено' });
  }
  if (request.method === 'GET' && url.pathname === '/api/family-menu/access') {
    if (config.botPlatform==='max' && hasMaxFamilyAccess(user.id)) return json(response,200,await resolveMaxFamily(user));
    if (config.botPlatform!=='telegram') return json(response,404,{error:'Не найдено'});
    const access=getFamilyAccess(user.id);
    if (!config.testContour && !access) return json(response,404,{error:'Не найдено'});
    return json(response,200,{access});
  }
  if (request.method === 'GET' && url.pathname === '/api/family-menu/prices') {
    if (!config.testContour && !getFamilyAccess(user.id)) return json(response, 404, { error: 'Не найдено' });
    const data = await readFamilyPrices(config.databasePath);
    return data ? json(response, 200, withMenuOffers(data)) : json(response, 503, { error: 'Цены временно недоступны' });
  }
  if (request.method === 'GET' && url.pathname === '/api/me') {
    const botUsername = config.botPlatform === 'max' ? config.maxBotUsername : config.testContour ? config.testBotUsername : 'Recipeboibot';
    return json(response, 200, { id: user.id, displayName: user.display_name, username: user.username, chatStarted: Boolean(user.is_allowed), legacyRecipeFlowsEnabled: config.legacyRecipeFlowsEnabled, testContour: config.testContour, platform: config.botPlatform, botUsername, botUrl: `${config.botPlatform === 'max' ? 'https://max.ru' : 'https://t.me'}/${botUsername}`,
      ...(hasMaxFamilyAccess(user.id) || (familyCheckoutMode()==='live' && getFamilyAccess(user.id))?{familyAccess:true}:{}) });
  }
  if (request.method === 'GET' && url.pathname === '/api/notifications/schedule') return json(response, 200, {...getNotificationSchedule(user.id),dailyDigest:config.legacyDinnerNotificationsEnabled && Boolean(digestMember(user.id))});
  if (request.method === 'PUT' && url.pathname === '/api/notifications/schedule') return json(response, 200, saveNotificationSchedule(user.id, await bodyJson(request, 2000)));
  const notificationAction = url.pathname.match(/^\/api\/notifications\/([0-9a-f-]{36})\/(open|select)$/i);
  if (request.method === 'POST' && notificationAction) {
    const [, id, action] = notificationAction;
    if (action === 'open') return json(response, 200, openNotificationDinner(user.id, id));
    const input = await bodyJson(request, 1000);
    const selected = selectNotificationDinner(user.id, id, String(input.recommendationId || ''));
    let telegramSent = Boolean(selected.delivery.choiceSentAt);
    if (!telegramSent) {
      try {
        await sendNotificationRecipeLink(selected.delivery, selected.recipe);
        markChoiceSent(id);
        telegramSent = true;
      } catch (error) {
        markChoiceFailed(id);
        log('warn', 'notification_choice_immediate_send_failed', { error, deliveryId: id });
      }
    }
    return json(response, 200, { status: selected.status, sessionId: selected.delivery.sessionId, recipe: selected.recipe, savedRecipe: selected.savedRecipe || null, telegramSent });
  }
  if (request.method === 'GET' && url.pathname === '/api/recipes') return json(response, 200, listRecipes(user.id));
  if(request.method==='GET' && url.pathname==='/api/import-jobs')return json(response,200,listImportJobs(user.id));
  const jobAction=/^\/api\/import-jobs\/([a-f0-9-]{36})\/(retry|remove)$/.exec(url.pathname);
  if(request.method==='POST' && jobAction) {
    const {revision}=await bodyJson(request,512);
    if(!Number.isSafeInteger(revision) || revision<0)return json(response,400,{error:'Неверная версия задания.'});
    const context=productContext.getStore();
    const changed=changeImport(user.id,jobAction[1],jobAction[2],revision,context?.id);
    if(context && changed && jobAction[2]==='retry')context.queuedImport=true;
    return json(response,200,{changed});
  }
  if (request.method === 'GET' && url.pathname === '/api/library') {
    const library = { recipes: listRecipes(user.id), jobs: listImportJobs(user.id) };
    const plain = Buffer.from(serializeJson(response, library));
    const compress = plain.length >= 1024 && acceptsGzip(request.headers['accept-encoding']);
    const body = compress ? await gzipAsync(plain) : plain;
    return sendJson(response, 200, body, {
      vary: 'Accept-Encoding', 'content-length': body.length, ...(compress ? { 'content-encoding': 'gzip' } : {})
    });
  }
  if (request.method === 'GET' && url.pathname === '/api/dinner/tastes') return json(response, 200, { ...getTasteCatalog(), profile: getFoodProfile(user.id) });
  if (request.method === 'PUT' && url.pathname === '/api/dinner/tastes') return json(response, 200, updateDinnerProfile(user.id, await bodyJson(request, 64000)));
  if (request.method === 'GET' && url.pathname === '/api/dinner/profile') return json(response, 200, getFoodProfile(user.id));
  if (request.method === 'GET' && url.pathname.startsWith('/api/dinner/recipes/')) {
    const found=getDinnerRecipe(user.id,decodeURIComponent(url.pathname.slice('/api/dinner/recipes/'.length)));
    if(!found)return json(response,404,{error:'Рецепт не найден'});
    assertFirstRecipeReadable(user.id,{catalog:true});
    const recipe = await ensureNutrition(user.id, found);
    if(recipe)response.once('finish',()=>markFirstRecipeReadForWelcome(user.id,decodeURIComponent(url.pathname.slice('/api/dinner/recipes/'.length))));
    return json(response, recipe ? 200 : 404, recipe ? { ...recipe, pantryMatch: pantryCoverage(recipe, getDinnerContext(user.id)) } : { error: 'Рецепт не найден' });
  }
  const dinnerShare = url.pathname.match(/^\/api\/dinner\/recipes\/([^/]+)\/share$/);
  if (request.method === 'POST' && dinnerShare) {
    assertFirstRecipeReadable(user.id,{catalog:true});
    const key = decodeURIComponent(dinnerShare[1]);
    const recipe = await ensureNutrition(user.id, getDinnerRecipe(user.id, key));
    const image = key.startsWith('dinner:') ? getDinnerOptionImage(key.slice(7)) : null;
    const token = recipe ? createDinnerRecipeShare(user.id, key, recipe, image) : null;
    return token ? json(response, 200, { token, path: `/share/${token}` }) : json(response, 404, { error: 'Рецепт не найден' });
  }
  if (request.method === 'PUT' && url.pathname === '/api/dinner/profile') return json(response, 200, updateDinnerProfile(user.id, await bodyJson(request, 64000)));
  if (request.method === 'POST' && url.pathname === '/api/dinner/open') return json(response, 200, startDinner(user.id));
  if (request.method === 'PUT' && url.pathname === '/api/dinner/request') return json(response, 200, await changeDinnerRequest(user.id, (await bodyJson(request, 4000)).query));
  if (request.method === 'POST' && url.pathname === '/api/dinner/onboarding/start') {
    const input = await bodyJson(request, 1000);
    return json(response, 200, startDinnerOnboarding(user.id, String(input.sessionId || '')));
  }
  if (request.method === 'POST' && url.pathname === '/api/dinner/recommend') {
    rateLimit(`dinner:${user.id}`, 12, 60_000);
    const input = await bodyJson(request, 1000);
    return json(response, 200, await recommendDinner(user.id, String(input.sessionId || '')));
  }
  if (request.method === 'POST' && url.pathname === '/api/dinner/reject-batch') {
    const input = await bodyJson(request, 2000);
    return json(response, 200, rejectDinnerBatch(user.id, input.ids));
  }
  if (request.method === 'POST' && url.pathname === '/api/dinner/next') {
    rateLimit(`dinner:${user.id}`, 12, 60_000);
    const input = await bodyJson(request, 2000);
    return json(response, 200, await nextDinner(user.id, input.ids));
  }
  if (request.method === 'POST' && url.pathname === '/api/dinner/prefetch') {
    const input = await bodyJson(request, 1000);
    return json(response, 200, prefetchDinner(user.id, String(input.sessionId || '')));
  }
  const dinnerAction = url.pathname.match(/^\/api\/dinner\/recommendations\/([0-9a-f-]{36})\/(accept|reject|reason|replace|cooked)$/i);
  if (request.method === 'POST' && dinnerAction) {
    const [, id, action] = dinnerAction;
    if (action === 'accept' || action === 'reject') return json(response, 200, decideDinner(user.id, id, action === 'accept' ? 'accepted' : 'rejected'));
    if (action === 'cooked') { assertFirstRecipeReadable(user.id); return json(response, 200, finishDinner(user.id, id)); }
    const input = await bodyJson(request, 1000);
    if (action === 'replace') {
      rateLimit(`dinner:${user.id}`, 12, 60_000);
      return json(response, 200, await replaceDinner(user.id, id, input.reason));
    }
    return json(response, 200, setDinnerRejectionReason(user.id, id, input.reason, input));
  }
  if (request.method === 'GET' && url.pathname === '/api/search') {
    const q = (url.searchParams.get('q') || '').slice(0,500);
    if (!q.trim()) return json(response, 200, listRecipes(user.id));
    return json(response, 200, searchRecipes(user.id, q).filter((recipe) => recipe.status === 'ready'));
  }
  if (request.method === 'POST' && url.pathname === '/api/recipe-request') {
    rateLimit(`ai:${user.id}`, 8, 60_000);
    const input = await bodyJson(request, 2000);
    return json(response, 200, await resolveRecipeRequest(user.id, input.query));
  }
  if (request.method === 'POST' && url.pathname === '/api/recipe-request/transcribe') {
    requireRecipeEntry(user.id);
    rateLimit(`ai:${user.id}`, 8, 60_000);
    const input = await bodyJson(request, 2_900_000);
    const mime = String(input.mime || '').split(';')[0].toLowerCase();
    if (!['audio/webm', 'audio/mp4', 'audio/ogg'].includes(mime)) throw Object.assign(new Error('Этот формат записи не поддерживается'), { status: 415 });
    if (typeof input.value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.value)) throw Object.assign(new Error('Запись не получена'), { status: 400 });
    const buffer = Buffer.from(input.value, 'base64');
    if (!buffer.length || buffer.length > 2 * 1024 * 1024) throw Object.assign(new Error('Запись должна быть короче или меньше 2 МБ'), { status: 413 });
    const filename = `request.${mime === 'audio/mp4' ? 'm4a' : mime === 'audio/ogg' ? 'ogg' : 'webm'}`;
    const text = String(await transcribeAudio({ userId: user.id, buffer, mime, filename }) || '').trim();
    if (!text) throw Object.assign(new Error('Не расслышал пожелание. Попробуйте ещё раз или напишите его.'), { status: 422 });
    return json(response, 200, { text: text.slice(0, 500) });
  }
  if (request.method === 'GET' && /^\/api\/suggestions\/[0-9a-f-]{36}$/i.test(url.pathname)) {
    const suggestion = getRecipeSuggestion(user.id, url.pathname.split('/').at(-1));
    if(!suggestion)return json(response,404,{error:'Рецепт не найден'});
    assertFirstRecipeReadable(user.id);
    if (suggestion) suggestion.recipe = await ensureNutrition(user.id, suggestion.recipe);
    return json(response, suggestion ? 200 : 404, suggestion || { error: 'Рецепт не найден' });
  }
  if (request.method === 'POST' && url.pathname === '/api/suggestions') {
    rateLimit(`ai:${user.id}`, 8, 60_000);
    const input = await bodyJson(request, 2000);
    return json(response, 200, await suggestForEmptySearch(user.id, input.query));
  }
  if (request.method === 'POST' && /^\/api\/suggestions\/[0-9a-f-]{36}\/save$/i.test(url.pathname)) {
    const suggestionId = url.pathname.split('/').at(-2);
    const suggestion = getRecipeSuggestion(user.id, suggestionId);
    if (!suggestion) return json(response, 404, { error: 'Предложение больше недоступно' });
    assertFirstRecipeReadable(user.id);
    assertSuggestionCurrent(user.id, suggestion);
    const recipe = saveRecipeSuggestion(user.id, suggestionId);
    if (!recipe) return json(response, 404, { error: 'Предложение больше недоступно' });
    if (suggestion?.query.startsWith('request:')) void ensureSuggestionImage(user.id, suggestion).then(() => ensureRecipeImage(user.id, getRecipe(user.id, recipe.id)));
    else void ensureRecipeImage(user.id, recipe);
    return json(response, 200, recipe);
  }
  const nutritionRoute = /^\/api\/recipes\/([^/]+)\/nutrition$/.exec(url.pathname);
  if (nutritionRoute && ['GET','POST'].includes(request.method)) {
    const id = decodeURIComponent(nutritionRoute[1]);
    let recipe = getRecipe(user.id,id);
    if (!recipe?.nutritionState || recipe.status === 'archived') return json(response,404,{error:'Рецепт не найден'});
    assertFirstRecipeReadable(user.id,{recipeId:id});
    if (request.method === 'POST') {
      rateLimit('nutrition-retry:'+user.id, 6, 60_000);
      recipe = retryVideoNutrition(user.id,id);
    }
    const { nutrition, nutritionState, nutritionRetryAvailable, servings, ingredients } = recipe;
    return json(response,200,{ nutrition, nutritionState, nutritionRetryAvailable, servings, ...(nutritionState==='ready'?{ingredients}:{}) });
  }
  if (request.method === 'GET' && /^\/api\/recipes\/[^/]+$/.test(url.pathname)) {
    let found=getRecipe(user.id,decodeURIComponent(url.pathname.split('/').at(-1)));
    if(!found||found.status==='archived')return json(response,404,{error:'Рецепт не найден'});
    assertFirstRecipeReadable(user.id,{recipeId:found.id});
    if (!found.nutritionState && !found.nutrition && /^(youtube|instagram|tiktok|vk|ok):/.test(found.sourceKey || '')) {
      db.prepare("UPDATE recipes SET nutrition_state='pending' WHERE id=? AND user_id=? AND nutrition_state IS NULL AND status='ready'").run(found.id,user.id);
      found=getRecipe(user.id,found.id);
    }
    const recipe = found.nutritionState || isPublicCatalogRecipe(user.id,found.id) ? found : await ensureNutrition(user.id, found);
    if (recipe?.origin==='generated' && !recipe.thumbnailUrl) {
      const ref=pendingCatalogCover(user.id,recipe.id);
      if (ref) recipe.pendingCoverRef=ref;
    }
    if(recipe)response.once('finish',()=>markFirstRecipeReadForWelcome(user.id,recipe.id));
    return recipe ? json(response, 200, recipe) : json(response, 404, { error: 'Рецепт не найден' });
  }
  if (request.method === 'POST' && /^\/api\/recipes\/[^/]+\/share$/.test(url.pathname)) {
    const id = decodeURIComponent(url.pathname.split('/').at(-2));
    const recipe = getRecipe(user.id, id);
    if (!recipe || recipe.status === 'archived') return json(response, 404, { error: 'Рецепт не найден' });
    assertFirstRecipeReadable(user.id,{recipeId:id});
    if(!recipe.nutritionState && !isPublicCatalogRecipe(user.id,id))await ensureNutrition(user.id, recipe);
    const token = createRecipeShare(user.id, id);
    return token ? json(response, 200, { token, path: `/share/${token}` }) : json(response, 404, { error: 'Рецепт не найден' });
  }
  if (request.method === 'POST' && url.pathname === '/api/import') {
    rateLimit(`ai:${user.id}`, 8, 60_000); const input = await bodyJson(request);
    const accept=source=>{
      requireRecipeEntry(user.id);
      const context=productContext.getStore();
      const job=enqueueImport(user.id,source,null,context?.id);
      if(context && job.status!=='ready')context.queuedImport=true;
      return json(response,job.recipe?200:202,{state:job.recipe?'existing':job.status,jobId:job.id,...(job.recipe?{recipe:job.recipe}:{})});
    };
    let outcome;
    if (input.kind === 'url') {
      const value = String(input.value || '');
      const playlist = youtubePlaylist(value);
      if (playlist && !getSubscriptionAccess(user.id).active) return json(response, 402, { error: 'Импорт плейлистов доступен только с активной подпиской или премиум-доступом к боту', offerPath: '/?view=offer' });
      if(input.background===true)return accept({kind:'url',url:value});
      if (playlist) {
        void importYoutubePlaylist(user.id, playlist.url).catch(error => log('error', 'api_playlist_import_failed', { error, userId: user.id }));
        return json(response, 202, { state: 'playlist', accepted: true, limit: 30 });
      }
      response.importKind = 'url';
      outcome = await importUrl(user.id, value);
    }
    if (input.kind === 'image') {
      const files = input.photos === undefined ? [input] : input.photos;
      if (!Array.isArray(files) || !files.length || files.length > 10) throw Object.assign(new Error('Выберите от 1 до 10 фото одного рецепта.'), { status: 400 });
      let bytes = 0;
      const photos = files.map(file => {
        if (!/^image\/(jpeg|png|webp)$/.test(file?.mime || '')) throw Object.assign(new Error('Разрешены JPEG, PNG и WEBP'), { status: 415 });
        const buffer = Buffer.from(String(file.value || ''), 'base64'); bytes += buffer.length;
        if (!buffer.length || bytes > config.maxUploadBytes) throw Object.assign(new Error('Общий размер фото превышает 6 МБ.'), { status: 413 });
        const mime = detectedImageMime(buffer); if (!mime || mime !== file.mime) throw Object.assign(new Error('Содержимое файла не совпадает с форматом изображения'), { status: 415 });
        return { buffer, mime };
      });
      response.importKind = 'image';
      if(input.background===true)return accept({kind:'image',photos:photos.map(p=>({value:p.buffer.toString('base64'),mime:p.mime})),text:String(input.caption || ''),sourceName:'Фото из Mini App'});
      outcome = await importText(user.id, String(input.caption || ''), { sourceType: 'image', sourceName: 'Фото из Mini App', photos });
    }
    if (!outcome) {
      response.importKind = 'text';
      if(input.background===true)return accept({kind:'text',text:String(input.value || ''),sourceName:'Текст из Mini App'});
      outcome = await importText(user.id, String(input.value || ''), { sourceType: 'text', sourceName: 'Текст из Mini App' });
    }
    return json(response, outcome.state === 'created' ? 201 : outcome.state === 'processing' ? 202 : 200, outcome);
  }
  if (request.method === 'PUT' && /^\/api\/recipes\/[^/]+$/.test(url.pathname)) {
    const id = decodeURIComponent(url.pathname.split('/').at(-1)), existing = getRecipe(user.id, id);
    if (!existing || existing.status === 'archived') return json(response, 404, { error: 'Рецепт не найден' });
    assertFirstRecipeReadable(user.id,{recipeId:id});
    const input = cleanRecipeInput(await bodyJson(request), existing);
    const changed = (existing.nutritionState && input.title !== existing.title) || input.servings !== existing.servings || JSON.stringify(input.ingredients) !== JSON.stringify(existing.ingredients) || JSON.stringify(input.steps) !== JSON.stringify(existing.steps);
    const candidate = { ...existing, ...input, nutrition: changed ? null : existing.nutrition };
    const enriched = existing.nutritionState || isPublicCatalogRecipe(user.id,id) ? candidate : await ensureNutrition(user.id, candidate);
    return json(response, 200, updateRecipe(user.id, id, { ...input, nutrition: enriched.nutrition }));
  }
  if (request.method === 'DELETE' && /^\/api\/recipes\/[^/]+$/.test(url.pathname)) return json(response, archiveRecipe(user.id, decodeURIComponent(url.pathname.split('/').at(-1))) ? 204 : 404, {});
  if (request.method === 'DELETE' && url.pathname === '/api/account') { deleteUserData(user.id); return json(response, 204, {}); }
  return json(response, 404, { error: 'Не найдено' });
}

function serveStatic(request, response, pathname) {
  // Old chat links retain query/hash navigation. Anonymous Telegram root stays
  // the public landing; hash-only Mini App launches switch to /app in mini-boot.
  const entryUrl = new URL(request.url, 'http://localhost');
  const appEntry = ['/app', '/app/', '/review/recime-20261109/index.html'].includes(entryUrl.pathname)
    || ['/', '/index.html'].includes(entryUrl.pathname) && (config.testContour || config.botPlatform === 'max' || entryUrl.searchParams.has('view') || entryUrl.searchParams.has('recipe'));
  if (appEntry) {
    miniDocument ??= buildMiniAppDocument(publicDir, { botPlatform: config.botPlatform, botUsername: config.botPlatform === 'max' ? config.maxBotUsername : config.testContour ? config.testBotUsername : 'Recipeboibot' });
    if (isIphoneWebView(request)) miniAppHealth.observe('opened');
    const compressed = acceptsGzip(request.headers['accept-encoding']);
    const bytes = compressed ? miniDocument.gzip : miniDocument.bytes;
    securityHeaders(response, miniDocument.scriptHashes);
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', vary: 'Accept-Encoding', 'content-length': bytes.length, ...(compressed ? { 'content-encoding': 'gzip' } : {}) });
    response.end(request.method === 'HEAD' ? undefined : bytes);
    return true;
  }
  const requested = pathname === '/' ? '/index.html' : pathname;
  if (requested === '/index.html') {
    webDocument ??= buildWebDocument(publicDir, { botPlatform: config.botPlatform, botUsername: config.botPlatform === 'max' ? config.maxBotUsername : config.testContour ? config.testBotUsername : undefined, metrikaCounterId: landingMetrikaCounter(config) });
    const compressed = acceptsGzip(request.headers['accept-encoding']);
    const bytes = compressed ? webDocument.gzip : webDocument.bytes;
    recordLandingHtmlLoad({ method: request.method, userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}` });
    securityHeaders(response, webDocument.scriptHashes, Boolean(landingMetrikaCounter(config)));
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'vary': 'Accept-Encoding', 'content-length': bytes.length, ...(compressed ? { 'content-encoding': 'gzip' } : {}) });
    response.end(request.method === 'HEAD' ? undefined : bytes);
    return true;
  }
  const file = path.resolve(publicDir, `.${requested}`);
  if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
  if (['/catalog.html','/catalog-legacy.html', '/review/recime-20261109/index.html'].includes(requested)) {
    const document = fs.readFileSync(file, 'utf8');
    securityHeaders(response); response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(request.method === 'HEAD' ? undefined : document); return true;
  }
  if (['/privacy.html', '/terms.html', '/offer.html'].includes(requested)) {
    const document = platformLegalDocument(fs.readFileSync(file, 'utf8'), config);
    securityHeaders(response); response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(request.method === 'HEAD' ? undefined : document); return true;
  }
  securityHeaders(response); response.writeHead(200, { 'content-type': mimeTypes[path.extname(file)] || 'application/octet-stream', 'cache-control': ['/dashboard.html', '/catalog.html'].includes(requested) ? 'no-store' : requested === '/index.html' ? 'no-cache' : 'public, max-age=3600' }); fs.createReadStream(file).pipe(response); return true;
}

export function createServer() {
  const primary=familyCheckoutMode()==='live';
  if(primary||config.botPlatform==='max'){
    try{setupFulfillment(db,primary);}catch{log('warn','family_fulfillment_setup_failed',{});}
  }
  return http.createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const retired = !config.legacyRecipeFlowsEnabled && isRetiredRecipeRoute(pathname, request.method);
    const step = apiStep(pathname) || (retired ? 'request' : null);
    if (step && (request.method !== 'GET' || step === 'boot' || retired)) {
      return productOperation(step, async context => {
        await handleRequest(request, response);
        context.status = response.statusCode;
      }, { flowId: request.headers['x-recipe-flow'] });
    }
    return handleRequest(request, response);
  });
}
async function handleRequest(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    try {
      const robokassaResult = url.pathname === '/api/payments/robokassa/result' && ['GET', 'POST'].includes(request.method);
      if (url.pathname === '/api/max/webhook') {
        if (config.botPlatform !== 'max') return json(response, 404, { error: 'Не найдено' });
        if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
        if (!verifyMaxWebhookSecret(request.headers['x-max-bot-api-secret'], config.maxWebhookSecret)) return json(response, 401, { error: 'Неверная подпись webhook' });
        const update = await bodyJson(request, 256000);
        enqueueMaxUpdate(update);
        return json(response, 200, { ok: true });
      }
      // Reopening the filter grid in a WebView without cache can fetch 35
      // product photos each time. Share the existing static photo budget.
      const dishPhoto = request.method === 'GET' && /^\/assets\/(?:(?:dinner|family-menu)\/[a-z0-9-]+\.jpg|filters\/(?:ingredients-v[23456]|variant2)\/[a-z0-9-]+\.webp)$/.test(url.pathname);
      // Several dish buttons can open separate uncached WebViews in one minute.
      // Charge only the static Mini App bundles to this bucket, never API calls.
      const appAsset = request.method === 'GET' && /^\/(?:review\/recime-20261109\/[a-z0-9-]+\.(?:css|js|woff2)|(?:import-failures|family-menu|unified-menu)\.(?:css|js)|(?:import-job-controls|video-nutrition-ui|family-menu-(?:data|engine|analytics|options)|family-savings|family-store-marks|menu-products|menu-lookup|week-recipes)\.js)$/.test(url.pathname);
      if (appAsset) rateLimit('app-assets:'+clientIp(request),600);
      // Each cold launch emits several readiness probes. Keep their rate
      // bounded independently so reopens cannot consume the API allowance.
      else if(request.method==='GET' && url.pathname==='/healthz' && url.searchParams.has('mini'))rateLimit('mini-health:'+clientIp(request),90);
      else if(request.method==='POST'&&url.pathname==='/api/family-menu/steps')rateLimit('family-steps:'+clientIp(request),90);
      else if(request.method==='POST'&&url.pathname==='/api/family-menu/price-assignment')rateLimit('family-price:'+clientIp(request),30);
      else rateLimit(`${robokassaResult ? 'payment' : dishPhoto ? 'dish-photo' : 'ip'}:${clientIp(request)}`, robokassaResult || dishPhoto ? 600 : 90);
      if(url.pathname==='/api/family-menu/mail-delivery'){
        const settings=familyCheckoutMode()==='live'&&mailSettings();
        if(!settings?.hook||request.headers.host!=='dishfinder.ru'||request.method!=='POST')return json(response,404,{ok:false});
        const event=deliveryEvent(await bodyText(request,65536),request.headers,settings.hook);
        if(!event)return json(response,401,{ok:false});
        const ok=markMailEvent(db,event);
        return json(response,ok?200:503,{ok});
      }
      if (url.pathname.startsWith('/family-menu') || url.pathname.startsWith('/api/family-menu/')) {
        if (await familySiteRoute(request,response,url,{json,bodyJson,limit:()=>rateLimit('family-checkout:'+clientIp(request),10)})) return;
      }
      if (url.pathname === '/web-login/preview' && config.testContour && request.method === 'GET') return htmlResponse(response,200,webLoginPreviewDocument());
      if (await webLoginRoute(request,response,url,{bodyJson,rateLimit,ip:clientIp(request)})) return;
      if (url.pathname === familyBridgePath) {
        const result=request.method==='POST' && familyMaxAvailable() && !url.search &&
          request.headers['content-type']==='application/json' &&
          await receiveFamilyBridge(await bodyJson(request,14000),{
            claim:claimMaxFamilyOrder,access:getMaxFamilyOrder,prices:menuPrices,
            checkout:(owner,data)=>getMaxFamilyOrder(owner.id,new Date())?{active:true}:createMenuPurchase(owner,data,'max'),
            live:familyCheckoutMode()==='live'
          });
        return result?json(response,200,result):json(response,404,{error:'Не найдено'});
      }
      if (url.pathname === '/api/internal/interview-slots') {
        const result=request.method==='POST' && config.botPlatform==='max' && receiveSlot(await bodyJson(request,512));
        return result?json(response,200,result):json(response,404,{error:'Не найдено'});
      }
      if (url.pathname === '/api/internal/dinner-interviews') {
        if (request.method!=='GET' || config.botPlatform!=='max' || !maxFunnelAuthorized(request.headers.authorization))
          return json(response,404,{error:'Не найдено'});
        return json(response,200,interviewReport());
      }
      if (url.pathname === '/api/internal/survey-pilot') {
        if (request.method !== 'GET' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response, 404, { error: 'Не найдено' });
        const wave = url.searchParams.get('wave');
        return json(response, 200, pilotReport(Date.now(), wave === 'auto' ? wave : wave === '2' ? 2 : 1));
      }
      if (url.pathname === '/api/internal/max-funnel') {
        if (request.method !== 'GET' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response, 404, { error: 'Не найдено' });
        return json(response, 200, maxFunnelSnapshot(url.searchParams.has('campaign') ? url.searchParams.get('campaign') : null));
      }
      if (url.pathname === '/api/internal/menu-intents') {
        if (request.method !== 'POST' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response,404,{error:'Не найдено'});
        const input=await bodyJson(request,100000);
        return json(response,200,menuSnapshot(input.visits,input.now));
      }
      if (url.pathname === '/api/internal/campaign-journey') {
        if (request.method !== 'POST' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response,404,{error:'Не найдено'});
        const input=await bodyJson(request,100000);
        return json(response,200,campaignJourneySnapshot(input.visits,input.now));
      }
      if (url.pathname === '/api/internal/tagged-starts') {
        if (request.method !== 'POST' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response,404,{error:'Не найдено'});
        const input=await bodyJson(request,16000);
        return json(response,200,taggedStartSnapshot(input.tokens));
      }
      if (url.pathname === '/api/internal/catalog-visits') {
        if (request.method !== 'GET' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response, 404, { error: 'Не найдено' });
        return json(response, 200, catalogDetailReport(catalogDetailFilters(url.searchParams,'max')));
      }
      if (url.pathname === '/api/internal/family-fulfillment') {
        if(request.method!=='POST'||config.botPlatform!=='max'||!maxFunnelAuthorized(request.headers.authorization))
          return json(response,404,{error:'Не найдено'});
        return json(response,200,receiveFulfillment(db,await bodyJson(request,16384)));
      }
      if (url.pathname === '/api/internal/support-stats') {
        if(request.method!=='GET'||config.botPlatform!=='max'||!maxFunnelAuthorized(request.headers.authorization))
          return json(response,404,{error:'Не найдено'});
        return json(response,200,internalSupport(db,url.searchParams));
      }
      if (url.pathname === '/api/internal/family-usage') {
        if(request.method!=='POST'||config.botPlatform!=='max'||!maxFunnelAuthorized(request.headers.authorization))
          return json(response,404,{error:'Не найдено'});
        return json(response,200,maxUsage(db,await bodyJson(request,4096)));
      }
      if (url.pathname === '/api/internal/user-ad-journeys') {
        if (request.method !== 'GET' || config.botPlatform !== 'max' || !maxFunnelAuthorized(request.headers.authorization)) return json(response,404,{error:'Не найдено'});
        return json(response,200,userAdJourneyReport(userAdJourneyFilters(url.searchParams,'max')));
      }
      if (url.pathname === samokatPath && request.method === 'GET' && config.testContour && config.botPlatform==='telegram') {
        return json(response, 200, samokatMetadata);
      }
      if (url.pathname === '/healthz') {
        if (isIphoneWebView(request)) {
          const stage = url.searchParams.get('mini');
          if (stage === 'entry-start' || stage === 'native-ready') miniAppHealth.observe('started');
          if (stage === 'view-rendered') miniAppHealth.observe('rendered');
        }
        return json(response, 200, { ok: true, service: 'recipeboibot', platform: config.botPlatform });
      }
      if (url.pathname === '/api/owner/import-failures' || url.pathname.startsWith('/api/owner/import-failures/')) {
        const header = request.headers.authorization || '', scheme = config.botPlatform === 'max' ? 'mxa ' : 'tma ';
        if (!header.startsWith(scheme)) return json(response,401,{error:'Откройте этот раздел из своего аккаунта в боте'});
        const identity = config.botPlatform === 'max' ? validateMaxInitData(header.slice(4),config.maxToken) : validateTelegramInitData(header.slice(4),config.telegramToken);
        if (!isImportFailureOwner(identity.id)) return json(response,403,{error:'Доступ только владельцу'});
        if (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host) return json(response,403,{error:'Запрос отклонён'});
        rateLimit(`import-failures:${identity.id}`,30);
        if (request.method === 'GET' && url.pathname === '/api/owner/import-failures') return json(response,200,importFailureReport());
        const id = url.pathname.slice('/api/owner/import-failures/'.length);
        if (request.method === 'DELETE' && /^[a-f0-9-]{36}$/.test(id)) { removeImportFailure(id); return json(response,200,{ok:true}); }
        return json(response,405,{error:'Метод не поддерживается'});
      }
      if (url.pathname.startsWith('/api/internal/catalog-handoff/')) {
        const action=url.pathname.slice('/api/internal/catalog-handoff/'.length);
        if(action==='key'&&request.method==='GET')return json(response,200,catalogHandoffPublicKey());
        if(!['resolve','outcome'].includes(action))return json(response,404,{error:'Не найдено'});
        if(request.method!=='POST')return json(response,405,{error:'Метод не поддерживается'});
        rateLimit(`handoff-internal:${clientIp(request)}`,120);
        const {source,data}=await verifyCatalogEnvelope(await bodyJson(request,16000));
        return json(response,200,action==='resolve'?catalogHandoffResolveForTarget(data?.token,source):acceptCatalogHandoffOutcome(data,source));
      }
      if (url.pathname === '/api/catalog-handoff') {
        if(request.method!=='POST')return json(response,405,{error:'Метод не поддерживается'});
        if(request.headers['x-catalog-request']!=='1'||(request.headers.origin&&new URL(request.headers.origin).host!==request.headers.host))return json(response,403,{error:'Запрос отклонён'});
        rateLimit(`catalog-handoff:${clientIp(request)}`,20);
        return json(response,200,createCatalogHandoff(await bodyJson(request,2000)));
      }
      if (url.pathname === '/api/analytics/public') {
        if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
        if (request.headers['x-analytics-request'] !== '1' || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return json(response, 403, { error: 'Запрос отклонён' });
        if (/bot\b|crawler|spider|preview/i.test(request.headers['user-agent'] || '')) return json(response, 200, { accepted: [] });
        rateLimit(`analytics:${clientIp(request)}`, 30);
        const input=await bodyJson(request,16000),result=acceptProductEvents(null,input);
        for(const event of input.events||[])if(result.accepted.includes(event.id)&&['catalog_list','catalog_open'].includes(event.event)){
          try{
            const stored=db.prepare('SELECT event,flow_id,detail_json FROM product_events WHERE subject=? AND id=?').get('v:'+input.visitor,event.id);
            if(stored?.event===event.event&&stored.flow_id===event.flowId&&JSON.parse(stored.detail_json).journey==='recipe-first-v1')registerCatalogAcquisitionVisit({...event,sessionId:input.visitor,visible:true});
          }catch{/* Telemetry must not block browsing. */}
        }
        return json(response, 200, result);
      }
      // Browsing is public. A full catalogue card requires a verified Mini App account with access.
      if (url.pathname === '/api/catalog' || url.pathname.startsWith('/api/catalog/')) {
        if (request.method !== 'GET') return json(response, 405, { error: 'Метод не поддерживается' });
        rateLimit(`catalog:${clientIp(request)}`, 180);
        if (url.pathname === '/api/catalog/daily') return json(response, 200, catalogDaily());
        if (url.pathname === '/api/catalog/preview') return json(response, 200, catalogPreview(url.searchParams));
        if (url.pathname === '/api/catalog') return json(response, 200, catalogSearch(url.searchParams));
        const recipe = catalogRecipe(url.pathname.slice('/api/catalog/'.length));
        const user = request.headers.authorization ? authenticate(request) : null;
        return catalogDetail(response, user, recipe);
      }
      if (/^\/(?:recipes|dinner)(?:\/[a-z0-9-]*)?$/.test(url.pathname)) {
        if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: 'Метод не поддерживается' });
        const id = url.pathname.split('/')[2], back = url.pathname.startsWith('/dinner') ? '/dinner' : '/recipes';
        if (id && !catalogRecipe(id)) return htmlResponse(response, 404, `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Рецепт не найден</title><h1>Рецепт не найден</h1><a href="${back}">Вернуться к рецептам</a></html>`);
        return serveStatic(request, response, !config.testContour && back === '/recipes' ? '/catalog-legacy.html' : '/catalog.html');
      }
      if (url.pathname === '/dashboard' || url.pathname === '/dashboard/') return serveStatic(request, response, '/dashboard.html');
      if (url.pathname.startsWith('/api/dashboard/')) {
        const cookie = String(request.headers.cookie || '').split(';').map(value => value.trim()).find(value => value.startsWith('funnel_session='))?.slice(15);
        if (request.method !== 'GET') {
          if (request.headers['x-funnel-request'] !== '1' || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return json(response, 403, { error: 'Запрос отклонён' });
        }
        const sessionCookie = token => `funnel_session=${token}; HttpOnly; SameSite=Strict; Path=/api/dashboard; Max-Age=${token ? 604800 : 0}${config.production ? '; Secure' : ''}`;
        if (request.method === 'POST' && url.pathname === '/api/dashboard/login') {
          rateLimit(`dashboard-login:${clientIp(request)}`, 5, 15 * 60000);
          const input = await bodyJson(request, 1000);
          const token = openDashboardSession(input.password);
          response.setHeader('set-cookie', sessionCookie(token));
          return json(response, 200, { ok: true });
        }
        if (!dashboardSessionValid(cookie)) return json(response, 401, { error: 'Войдите в дашборд' });
        if (request.method === 'GET' && url.pathname === '/api/dashboard/dinner-interviews') {
          if (url.searchParams.has('campaign') && url.searchParams.get('campaign')!=='all') return json(response,200,null);
          return json(response,200,await researchDashboard());
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/survey-pilot') {
          const wave = url.searchParams.get('wave');
          return json(response,200,await pilotDashboard(fetch, wave === 'auto' ? wave : wave === '2' ? 2 : 1));
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/generated-catalog') {
          const report=generatedCatalog.diagnostics();
          return json(response,200,{version:1,available:Boolean(report)&&Date.now()-Date.parse(report.generatedAt)<15*60000,report,count:generatedCatalog.read().length});
        }
        if (url.pathname === '/api/dashboard/campaign-journey') {
          if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
          return json(response,200,await campaignJourneyReport(campaignJourneyFilters(url.searchParams)));
        }
        if (url.pathname === '/api/dashboard/landing-heatmap') {
          if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
          return json(response,200,landingHeatmapReport(url.searchParams));
        }
        if (url.pathname === '/api/dashboard/landing-preview') {
          if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
          response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'none'; connect-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'self'; form-action 'none'; base-uri 'none'"});
          return response.end(landingHeatmapPreview(publicDir));
        }
        if (url.pathname === '/api/dashboard/catalog-visits') {
          if (request.method !== 'GET') return json(response, 405, { error: 'Метод не поддерживается' });
          return json(response, 200, await dashboardCatalogDetails(url.searchParams));
        }
        if (url.pathname === '/api/dashboard/user-ad-journeys') {
          if (request.method !== 'GET') return json(response,405,{error:'Метод не поддерживается'});
          return json(response,200,enrichUserAdJourneyReport(await dashboardUserAdJourneys(url.searchParams)));
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/web-login-prototype') return json(response,200,webLoginStore?.report() || null);
        if (request.method === 'POST' && url.pathname === '/api/dashboard/logout') {
          closeDashboardSession(cookie); response.setHeader('set-cookie', sessionCookie(''));
          return json(response, 200, { ok: true });
        }
        const mainSite = !config.testContour && !config.dashboardPreview && config.botPlatform==='telegram';
        const familyEnabled=mainSite && familyCheckoutMode()==='live';
        if(familyEnabled && request.method==='GET' && url.pathname==='/api/dashboard/family-usage'){
          const report=await familyUsage(db,url.searchParams);
          if (report.page===0 && report.source==='all' && !url.searchParams.has('key')) {
            report.support=await dashboardSupport(db,url.searchParams);
          }
          return json(response,200,report);
        }
        if(familyEnabled && request.method==='GET' && url.pathname==='/api/dashboard/family-details'){
          return json(response,200,familyDetailsReport(db,url.searchParams));
        }
        if(familyEnabled && request.method==='POST' && url.pathname==='/api/dashboard/family-payment'){
          rateLimit('family-payment-read:'+clientIp(request),12);
          const input=await bodyJson(request,256);
          const result=await inspectFamilyPayment(db,input?.key);
          return result?json(response,200,result):json(response,404,{error:'Заказ недоступен'});
        }
        if(request.method==='GET' && url.pathname==='/api/dashboard/family-spend' && familyEnabled){
          const {from,to}=familyPeriod(url.searchParams);
          return json(response,200,{from,to,stats:await familySpend(from,to)});
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/menu-intents' && mainSite) {
          return json(response,200,await menuReport(campaignJourneyFilters(url.searchParams),{placement:url.searchParams.get('placement')||'search'}));
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/offer-comparison' && mainSite) {
          return json(response,200,await offerReport(campaignJourneyFilters(url.searchParams)));
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/collection-ad' && mainSite) {
          return json(response,200,{stats:await collectionStats()});
        }
        if (request.method === 'GET' && url.pathname === '/api/dashboard/funnel') {
          if(familyEnabled && url.searchParams.get('campaign')===familyAd.slug){
            const campaigns=db.prepare('SELECT slug,name FROM acquisition_campaigns WHERE slug NOT IN (?,?) ORDER BY created_at').all(collectionAd.slug,familyAd.slug);
            return json(response,200,{familyOnly:true,campaign:familyAd,collectionAd,campaigns,contour:'main',
              family:familyLinkReport(db,url.searchParams),generatedAt:new Date().toISOString()});
          }
          // A reporting placement is not a new bot deep-link source. Never
          // render the legacy account cohort (or the all-users totals) as this ad.
          if (mainSite && (url.searchParams.get('campaign')===collectionAd.slug ||
             (!url.searchParams.has('campaign') && url.searchParams.get('initial')==='1'))) {
            const campaigns=db.prepare('SELECT slug,name FROM acquisition_campaigns WHERE slug<>? ORDER BY created_at').all(collectionAd.slug);
            return json(response,200,{journeyOnly:true,campaign:collectionAd,campaigns,contour:'main',familyAd:familyEnabled?familyAd:undefined,
              platform:'combined',generatedAt:new Date().toISOString()});
          }
          const report = await mergeMaxFunnelReport(dashboardFunnelReport(url.searchParams.get('campaign') || 'all'));
          if (mainSite) report.collectionAd=collectionAd;
          if (familyEnabled) report.familyAd=familyAd;
          if (config.testContour && (!url.searchParams.get('campaign') || url.searchParams.get('campaign') === 'all')) {
            const preview = ownerSurveyReport();
            if (preview?.runs) report.ownerSurveyPreview = preview;
          }
          report.landingStats = report.campaign?.slug === MAX_AD_PLACEMENT ? null : landingReport(report.campaign?.slug || 'all');
          if (report.landingStats) report.landingStats.startOutcomes = await landingStartOutcomes(report.campaign?.slug || 'all');
          return json(response, 200, report);
        }
        if (request.method === 'POST' && url.pathname === '/api/dashboard/direct-sync') {
          if (config.testContour || config.dashboardPreview) return json(response, 403, { error: 'Импорт Директа доступен в основном дашборде' });
          rateLimit('direct-sync', 2, 60000);
          const input = await bodyJson(request, 2000);
          return json(response, 200, await syncDirectCampaigns(input.campaign || config.yandexDirectPlacement));
        }
        if (request.method === 'POST' && url.pathname === '/api/dashboard/campaigns') {
          const input = await bodyJson(request, 2000), campaign = createCampaign(input.slug, input.name);
          return json(response, 201, { ...campaign, link: campaignLink(campaign.slug) });
        }
        if (request.method === 'PUT' && url.pathname === '/api/dashboard/stats') {
          const input = await bodyJson(request, 2000);
          if (directImportStatus(input.slug)) return json(response, 409, { error: 'Это размещение обновляется автоматически из Директа' });
          setCampaignStats(input.slug, input.impressions, input.reach ?? null);
          return json(response, 200, { ok: true });
        }
        return json(response, 404, { error: 'Не найдено' });
      }
      if (url.pathname === '/api/landing/view') {
        if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
        if (request.headers['x-landing-request'] !== '1' || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return json(response, 403, { error: 'Запрос отклонён' });
        const input = await bodyJson(request, 6000);
        return json(response, 200, recordLandingView(input, { userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}` }));
      }
      if (url.pathname === '/api/landing/click') {
        if (request.method !== 'POST') return json(response,405,{error:'Метод не поддерживается'});
        if(request.headers['x-landing-request']!=='1'||(request.headers.origin&&new URL(request.headers.origin).host!==request.headers.host))return json(response,403,{error:'Запрос отклонён'});
        const input=await bodyJson(request,1000);
        rateLimit(`landing-click:${input?.visitId}`,30,60000);
        return json(response,200,recordDirectLandingClick(input,{probe:isAdvertisingProbe({userAgent:request.headers['user-agent']||'',purpose:`${request.headers.purpose||''} ${request.headers['sec-purpose']||''}`})}));
      }
      if (url.pathname === '/api/landing/identity') {
        if (request.method !== 'POST') return json(response, 405, { error: 'Метод не поддерживается' });
        if (request.headers['x-landing-request'] !== '1' || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return json(response, 403, { error: 'Запрос отклонён' });
        const input = await bodyJson(request, 1000);
        rateLimit(`landing-identity:${input?.visitId}`, 6, 60000);
        return json(response, 200, recordLandingIdentity(input, { userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}` }));
      }
      if (url.pathname === '/api/landing/heatmap') {
        if (request.method !== 'POST') return json(response,405,{error:'Метод не поддерживается'});
        if (request.headers['x-landing-request'] !== '1' || (request.headers.origin && new URL(request.headers.origin).host !== request.headers.host)) return json(response,403,{error:'Запрос отклонён'});
        const input=await bodyJson(request,12000);
        for (const id of new Set((Array.isArray(input?.events)?input.events:[]).map(e=>e?.visitId).filter(id=>/^[a-f0-9]{32}$/.test(id)))) rateLimit(`landing-map:${id}`,120,60000);
        const adminCookie=String(request.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith('funnel_session='))?.slice(15);
        return json(response,200,recordLandingHeatmap(input,{internal:dashboardSessionValid(adminCookie),userAgent:request.headers['user-agent']||'',purpose:`${request.headers.purpose||''} ${request.headers['sec-purpose']||''}`}));
      }
      if (url.pathname === '/open/recipe-bot' || url.pathname.startsWith('/open/recipe-bot/')) {
        const destinationPlatform = url.pathname === '/open/recipe-bot' ? config.botPlatform
          : url.pathname === '/open/recipe-bot/telegram' ? 'telegram' : url.pathname === '/open/recipe-bot/max' ? 'max' : null;
        if (!destinationPlatform) return json(response, 404, { error: 'Не найдено' });
        if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: 'Метод не поддерживается' });
        const maxUsername = /^[A-Za-z0-9_]{5,64}$/.test(config.maxBotUsername) ? config.maxBotUsername : 'id500912857935_bot';
        const username = destinationPlatform === 'max' ? maxUsername : config.testContour ? config.testBotUsername : 'Recipeboibot';
        const destination = `${destinationPlatform === 'max' ? 'https://max.ru' : 'https://t.me'}/${encodeURIComponent(username)}?start=collection`;
        securityHeaders(response);
        response.setHeader('x-robots-tag', 'noindex, nofollow');
        response.writeHead(302, { location: destination, 'cache-control': 'no-store' });
        return response.end();
      }
      if (url.pathname === '/open/telegram' || url.pathname === '/open/telegram/button') {
        if (config.botPlatform === 'max') return json(response, 404, { error: 'Не найдено' });
        if (!['GET', 'HEAD'].includes(request.method)) return json(response, 405, { error: 'Метод не поддерживается' });
        const campaign = url.searchParams.get('campaign');
        const destination = campaign
          ? advertisingRedirect(campaign, { method: request.method, userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}`, searchParams: url.searchParams })
          : `https://t.me/${config.testContour ? config.testBotUsername : 'Recipeboibot'}?start=dinner`;
        const document = telegramOpenDocument(destination, { button: url.pathname.endsWith('/button') });
        securityHeaders(response);
        response.setHeader('x-robots-tag', 'noindex, nofollow');
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return response.end(request.method === 'HEAD' ? undefined : document);
      }
      if (url.pathname.startsWith('/landing/go/')) {
        const location = landingRedirect(url.pathname.slice(12), { platform: url.searchParams.get('platform') || 'telegram', method: request.method, userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}` });
        securityHeaders(response); response.writeHead(302, { location, 'cache-control': 'no-store' });
        return response.end();
      }
      if (url.pathname.startsWith('/go/')) {
        const location = advertisingRedirect(url.pathname.slice(4), { method: request.method, userAgent: request.headers['user-agent'] || '', purpose: `${request.headers.purpose || ''} ${request.headers['sec-purpose'] || ''}`, searchParams: url.searchParams });
        securityHeaders(response);
        response.writeHead(302, { location, 'cache-control': 'no-store' });
        return response.end();
      }
      if (url.pathname === '/readyz') {
        const billingReady = !config.billingRequired || billingAvailable();
        const pollingRequired = config.botPlatform === 'telegram' && config.telegramPolling;
        const ready = billingReady && (!pollingRequired || telegramPollingReady());
        return json(response, ready ? 200 : 503, {
          ok: ready,
          telegramPolling: { required: pollingRequired, ready: telegramPollingReady() },
          iphoneLaunchesStalled: miniAppHealth.stalled(),
          service: 'recipeboibot',
          platform: config.botPlatform,
          billing: { required: config.billingRequired, configured: billingAvailable() }
        });
      }
      if (robokassaResult) {
        let acknowledgement;
        if (request.method === 'POST') {
          const body = await bodyText(request);
          if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body.trim())) {
            const params = jwsRoutingParameters(body);
            const destination = callbackDestination(params, config, { jws: true });
            acknowledgement = destination ? await relayRobokassaResult(destination, body, params, 'application/jose') : processRobokassaResultJws(body);
          }
          else {
            const params = Object.fromEntries(new URLSearchParams(body));
            const destination = callbackDestination(params, config);
            acknowledgement = destination ? await relayRobokassaResult(destination, body, params) : processRobokassaResult(params,new Date(),verifiedMailOrigin(request));
          }
        } else {
          const params = Object.fromEntries(url.searchParams);
          const destination = callbackDestination(params, config);
          acknowledgement = destination ? await relayRobokassaResult(destination, url.searchParams.toString(), params) : processRobokassaResult(params,new Date(),verifiedMailOrigin(request));
        }
        securityHeaders(response);
        response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
        return response.end(acknowledgement);
      }
      if(request.method==='GET' && url.pathname==='/payment/family-frame'){
        rateLimit('menu-frame:'+clientIp(request),20);
        return await menuPaymentFrame(response);
      }
      if(request.method==='GET' && url.pathname==='/payment/family-return')
        return htmlResponse(response,200,'<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Проверка оплаты</title><p>Вернись в меню бота и нажми «Проверить оплату». Доступ откроется после подтверждения платежа.</p></html>');
      const paymentStart = url.pathname.match(/^\/payment\/start\/([0-9a-f-]{36})$/i);
      if (request.method === 'GET' && paymentStart) {
        const document=paymentRedirectDocument(paymentStart[1]);
        if(familyCheckoutMode()==='live')response.once('finish',()=>{
          if(response.statusCode===200)try{familyFormSent(db,paymentStart[1]);}catch{console.warn('family_handoff_metric_failed');}
        });
        return htmlResponse(response, 200, document, { paymentForm: true });
      }
      if (request.method === 'GET' && url.pathname === '/payment/success') return htmlResponse(response, 200, paymentReturnDocument('success', url.searchParams.get('order')));
      if (request.method === 'GET' && url.pathname === '/payment/fail') return htmlResponse(response, 200, paymentReturnDocument('fail', url.searchParams.get('order')));
      if (request.method === 'GET' && /^\/dinner-images\/[0-9a-f-]{36}$/i.test(url.pathname)) {
        const image = getDinnerOptionImage(url.pathname.split('/').at(-1));
        if (!image) return json(response, 404, { error: 'Изображение недоступно' });
        securityHeaders(response);
        response.writeHead(200, { 'content-type': image.mime, 'content-length': image.bytes.length, 'cache-control': 'public, max-age=86400' });
        return response.end(image.bytes);
      }
      if (request.method === 'GET' && /^\/recipe-images\/[0-9a-f-]{36}$/i.test(url.pathname)) {
        const image = getRecipeImage(url.pathname.split('/').at(-1));
        if (!image) return json(response, 404, { error: 'Изображение недоступно' });
        securityHeaders(response);
        response.writeHead(200, { 'content-type': image.mime, 'content-length': image.bytes.length, 'cache-control': 'public, max-age=86400' });
        return response.end(image.bytes);
      }
      if (request.method === 'GET' && /^\/shared-recipe-images\/[A-Za-z0-9_-]{32}$/.test(url.pathname)) {
        const image = getSharedRecipeImage(url.pathname.split('/').at(-1));
        if (!image) return json(response, 404, { error: 'Изображение недоступно' });
        securityHeaders(response);
        response.writeHead(200, { 'content-type': image.mime, 'content-length': image.bytes.length, 'cache-control': 'public, max-age=86400' });
        return response.end(image.bytes);
      }
      if (request.method === 'GET' && /^\/suggestion-images\/[0-9a-f-]{36}$/i.test(url.pathname)) {
        const image = getSuggestionImage(url.pathname.split('/').at(-1));
        if (!image) return json(response, 404, { error: 'Изображение недоступно' });
        securityHeaders(response);
        response.writeHead(200, { 'content-type': image.mime, 'content-length': image.bytes.length, 'cache-control': 'public, max-age=3600' });
        return response.end(image.bytes);
      }
      if (request.method === 'GET' && /^\/api\/shares\/[A-Za-z0-9_-]{32}$/.test(url.pathname)) {
        const found = getSharedRecipe(url.pathname.split('/').at(-1));
        const recipe = found?.nutritionState ? found : await ensureNutrition(null, found);
        return recipe ? json(response, 200, recipe) : json(response, 404, { error: 'Ссылка на рецепт недоступна' });
      }
      if (url.pathname.startsWith('/api/')) return await api(request, response, url);
      if (serveStatic(request, response, url.pathname)) return;
      if (!path.extname(url.pathname)) return serveStatic(request, response, '/index.html');
      json(response, 404, { error: 'Не найдено' });
    } catch (error) {
      log('error', 'http_error', { error, method: request.method, path: url.pathname });
      const message = response.importKind ? importErrorMessage(error, response.importKind) : error.status && error.status < 500 ? error.message : 'Сервис временно недоступен';
      json(response, error.status || 500, { error: message, ...(error.status === 402 ? { offerPath: '/?view=offer' } : {}) });
    }
}
