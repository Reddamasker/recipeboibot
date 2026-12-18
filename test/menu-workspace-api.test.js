import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const file = `data/menu-workspace-api-${randomUUID()}.sqlite`;
const platform = process.env.WORKSPACE_TEST_PLATFORM === 'max' ? 'max' : 'telegram';
Object.assign(process.env, { DATABASE_PATH: file, BOT_PLATFORM: platform, TEST_CONTOUR: 'true',
  TELEGRAM_BOT_TOKEN: 'menu-api-local-only', TELEGRAM_POLLING: 'false', BILLING_REQUIRED: 'false', MAX_BOT_TOKEN: 'menu-max-api-local-only',
  APP_URL: 'https://test-recipes.example.test', DINNER_LLM_ENABLED: 'false', DINNER_IMAGES_ENABLED: 'false', OPENAI_API_KEY: 'disabled', OPENAI_HTTPS_PROXY: '' });
const { db, upsertTelegramUser, allowUser, createRecipe, getRecipe } = await import('../src/db.js');
const { createServer } = await import('../src/server.js');
const { getFoodProfile, saveFoodProfile } = await import('../src/dinner-store.js');
const { plannerScore } = await import('../src/smart-meal-plan.js');
const { makeTelegramInitData } = await import('../src/security.js');
let server, base, serial = 719400000;
function account() {
  const telegram = { id: serial++, first_name: 'Menu API fixture' };
  const user = upsertTelegramUser(platform === 'max' ? { ...telegram, id: `max:${telegram.id}` } : telegram); allowUser(user.id);
  return { user, authorization: `${platform === 'max' ? 'mxa' : 'tma'} ${makeTelegramInitData(telegram, platform === 'max' ? process.env.MAX_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN)}` };
}
const command = (expectedVersion, action, fields = {}) => ({ operationId: randomUUID(), expectedVersion, action, ...fields });
async function request(who, body = null, status = 200) {
  const response = await fetch(base + '/api/workspace', { method: body ? 'POST' : 'GET', headers: {
    ...(who ? { authorization: who.authorization } : {}), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json(); assert.equal(response.status, status, JSON.stringify(value)); return value;
}
test.before(async () => { server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(async () => { await new Promise(resolve => server.close(resolve)); db.close(); for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true }); });

async function weeklyPreview(who, weekStart, status = 200) {
  const res = await fetch(base + '/api/workspace/smart-plan-preview', { method: 'POST',
    headers: { ...(who ? { authorization: who.authorization } : {}), 'content-type': 'application/json' }, body: JSON.stringify({ weekStart }) });
  const value = await res.json();
  assert.equal(res.status, status, JSON.stringify(value));
  return value;
}

test('smart dinners distinguish standalone drinks, desserts and preparations from dishes containing those ingredients', () => {
  const score = (title, tags = [], ingredients = [{ name: 'Мука' }]) => plannerScore({ title, tags, ingredients,
    id: 'fixture', prepMinutes: 10, cookMinutes: 15, servings: 2, steps: [{ text: 'Приготовьте по рецепту.' }] }, {});
  for (const [title, tags] of [['Компот из боярышника'], ['Пшенное молочко', ['напиток']], ['Настойка из калины'],
    ['Пряный кленово-бурбонный фиц с шампанским', ['коктейль']], ['Домашнее взбитое коричневое масло', ['масло']],
    ['Яблочная шарлотка'], ['Яблочный штрудель с творогом', ['dessert']], ['Простой яблочный пирог'],
    ['Хрустящие малосольные огурцы с зеленью'], ['Сливочный соус для пасты'], ['Белый соус'], ['Торт медовый']]) {
    assert.equal(score(title, tags), null, title);
  }
  for (const [title, tags] of [['Куриная печень с соусом', ['соус']], ['Рыба в маринаде'], ['Суп с квашеной капустой'],
    ['Паста с чесночным маслом', ['масло']], ['Салат со сладким перцем'], ['Штрудель с капустой'],
    ['Тортилья с курицей'], ['Тортеллини с сыром']]) assert.ok(score(title, tags), title);
});

test('smart week preview respects calendar, ownership and food preferences without saving drafts', async () => {
  const a = account(), b = account(), week = '2026-12-28';
  const dinner = { status: 'ready', title: 'Гречка с луком', servings: 2, cookMinutes: 18, prepMinutes: 2,
    ingredients: [{ name: 'Гречка', quantity: 150, unit: 'г' }, { name: 'Лук' }], steps: [{ text: 'Сварить гречку' }] };
  const own = createRecipe(a.user.id, dinner), foreign = createRecipe(b.user.id, { ...dinner, title: 'Чужой рецепт' });
  const excluded = createRecipe(a.user.id, { ...dinner, title: 'Гречка с шампиньонами', ingredients: [{ name: 'Шампиньоны' }] });
  const draft = createRecipe(a.user.id, { ...dinner, status: 'draft', title: 'Черновой рецепт' });
  saveFoodProfile(a.user.id, { ...getFoodProfile(a.user.id), householdSize: 4, excludedIngredients: ['грибы'] });
  await request(a, command(0, 'plan.add', { date: week, meal: 'dinner', kind: 'note', note: 'Готовит семья' }));
  const before = db.prepare('SELECT total_changes() n').get().n;
  await weeklyPreview(null, week, 401);
  for (const start of ['2026-12-29', '2026-02-30', 'not-a-date']) await weeklyPreview(a, start, 400);
  const preview = await weeklyPreview(a, week);
  assert.equal(db.prepare('SELECT total_changes() n').get().n, before);
  assert.equal(preview.version, 1); assert.equal(preview.days.length, 7); assert.equal(preview.days.at(-1).date, '2027-01-03');
  assert.deepEqual(preview.days[0], { date: week, occupied: true, existingTitle: 'Готовит семья' });
  assert.equal(preview.candidates[0].recipeId, own.id); assert.equal(preview.candidates[0].servings, 4);
  assert.ok(preview.candidates.some(item => item.catalogId));
  assert.ok(preview.candidates.every(item => ![foreign.id, excluded.id, draft.id].includes(item.recipeId) && !item.ingredients && !item.steps));
  assert.equal(new Set(preview.candidates.map(item => item.title)).size, preview.candidates.length);

  const pick = preview.candidates.find(item => item.catalogId);
  const initialRecipes = db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(a.user.id).n;
  const publicEntry = { date: '2026-12-29', meal: 'dinner', servings: pick.servings, catalogId: pick.catalogId };
  await request(a, command(1, 'plan.apply', { smartWeek: week, entries: [publicEntry] }), 402);
  assert.equal((await request(a)).version, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(a.user.id).n, initialRecipes);
  (await import('../src/subscriptions.js')).startTrial(a.user.id);
  const ownEntry = { date: '2026-12-30', meal: 'dinner', servings: 4, recipeId: own.id };
  saveFoodProfile(a.user.id, { ...getFoodProfile(a.user.id), excludedIngredients: ['грибы', 'гречка'] });
  const stale = await request(a, command(1, 'plan.apply', { smartWeek: week, entries: [publicEntry, ownEntry] }), 409);
  assert.equal(stale.code, 'SMART_PLAN_CHANGED');
  saveFoodProfile(a.user.id, { ...getFoodProfile(a.user.id), excludedIngredients: ['грибы'] });
  for (const [invalid, status] of [[{ ...ownEntry, date: week }, 409], [{ ...ownEntry, date: '2027-01-04' }, 400],
    [{ ...ownEntry, recipeId: foreign.id }, 404], [{ ...publicEntry, catalogId: 'made-up-recipe' }, 404]]) {
    await request(a, command(1, 'plan.apply', { smartWeek: week, entries: [publicEntry, invalid] }), status);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(a.user.id).n, initialRecipes);
  assert.equal(db.prepare('SELECT count(*) n FROM catalog_recipe_grants WHERE user_id=?').get(a.user.id).n, 0);
  const confirm = command(1, 'plan.apply', { smartWeek: week, entries: [publicEntry, ownEntry] });
  const result = await request(a, confirm);
  assert.equal(result.version, 2); assert.equal(result.plan.length, 3);
  assert.deepEqual(result.operation.result.entryIds, result.plan.slice(1).map(entry => entry.id));
  assert.equal(result.plan[1].recipe.title, pick.title); assert.equal(result.plan[2].recipeId, own.id);
  const savedDinner = getRecipe(a.user.id, result.plan[1].recipeId);
  assert.ok(savedDinner.ingredients.every(item => item.name)); assert.ok(savedDinner.steps.every(step => step.text));
  assert.ok(savedDinner.ingredients.length && savedDinner.steps.length);
  const replay = await request(a, confirm);
  assert.equal(replay.operation.replayed, true); assert.deepEqual(replay.operation.result, result.operation.result);
  assert.equal(db.prepare('SELECT count(*) n FROM recipes WHERE user_id=?').get(a.user.id).n, initialRecipes + 1);
  assert.equal(db.prepare('SELECT count(*) n FROM catalog_recipe_grants WHERE user_id=?').get(a.user.id).n, 1);
  assert.equal((await weeklyPreview(a, week)).candidates.some(item => item.recipeId === own.id || item.catalogId === pick.catalogId), false);
  const emptyLibrary = await weeklyPreview(account(), week);
  assert.ok(emptyLibrary.candidates.length >= 7 && emptyLibrary.candidates.every(item => item.catalogId));
  db.prepare('INSERT INTO first_dinner_previews(user_id,trial_gate) VALUES(?,1)').run(b.user.id);
  assert.ok((await weeklyPreview(b, week)).candidates.every(item => !item.recipeId));
});

test('large personal library fills the replacement pool after exclusions, every choice refers to a readable personal recipe', async () => {
  const a = account(), ids = new Set(), week = '2027-01-04';
  saveFoodProfile(a.user.id, { ...getFoodProfile(a.user.id), excludedIngredients: ['грибы'] });
  for (let index = 0; index < 65; index++) {
    const excluded = index < 8, ingredient = excluded ? 'Шампиньоны' : 'Рис';
    const recipe = createRecipe(a.user.id, { status: 'ready', title: 'Вариант ужина ' + index, servings: 2, cookMinutes: 20, prepMinutes: 2,
      ingredients: [{ name: ingredient, quantity: 150, unit: 'г' }], steps: [{ text: 'Тушить на медленном огне.' }] });
    if (!excluded) ids.add(recipe.id);
  }
  const preview = await weeklyPreview(a, week);
  assert.equal(preview.candidates.length, 56);
  assert.ok(preview.candidates.every(item => ids.has(item.recipeId) && getRecipe(a.user.id, item.recipeId).steps.length));
  assert.equal(new Set(preview.candidates.map(item => item.recipeId)).size, 56);
  const replacement = preview.candidates.at(-1), confirm = command(0, 'plan.apply', { smartWeek: week,
    entries: [{ recipeId: replacement.recipeId, servings: replacement.servings, date: week, meal: 'dinner' }] });
  const saved = await request(a, confirm);
  assert.equal(saved.plan[0].recipe.title, replacement.title);
  const groceries = await request(a, command(saved.version, 'groceries.fromPlan', { entryIds: saved.operation.result.entryIds }));
  assert.equal(groceries.groceries.items[0].name, 'Рис'); assert.equal(groceries.groceries.items[0].quantity, 150);
});

test('menu notes, optional meals and cooked use the private workspace API without recipe gates or AI leakage', async () => {
  const a = account(), b = account(), saved = createRecipe(a.user.id, { status: 'ready', title: 'Закрытый рис', servings: 2,
    ingredients: [{ name: 'Рис', quantity: 200, unit: 'г' }], steps: [{ text: 'Сварить' }] });
  db.prepare('INSERT INTO first_dinner_previews(user_id,trial_gate) VALUES(?,1)').run(a.user.id);
  const beforeProviders = db.prepare('SELECT COUNT(*) n FROM provider_requests').get().n;
  const beforeReservations = db.prepare('SELECT COUNT(*) n FROM ai_reservations').get().n;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = (url, options) => { assert.equal(new URL(url).origin, base, 'Menu edits must never call AI or external services'); return previousFetch(url, options); };
  try {
    await request(null, null, 401);
    const add = command(0, 'plan.add', { kind: 'note', date: '2026-11-12', note: 'Личная заметка о встрече', meal: null });
    let s = await request(a, add), entryId = s.plan[0].id;
    assert.equal(s.plan[0].kind, 'note'); assert.equal(s.plan[0].recipe, null); assert.equal(s.plan[0].recipeId, null); assert.equal(s.plan[0].servings, null);
    assert.equal(s.plan[0].cooked, false); assert.equal(s.plan[0].meal, null);
    assert.equal((await request(a, add)).operation.replayed, true);
    await request(a, command(s.version, 'plan.add', { recipeId: saved.id, date: '2026-11-12' }), 402);
    const onlyNotes = await request(a, command(s.version, 'groceries.fromPlan', { entryIds: [entryId] }), 422);
    assert.equal(onlyNotes.code, 'PLAN_RECIPES_REQUIRED');
    await request(b, command(0, 'plan.update', { entryId, cooked: true }), 404);
    s = await request(a, command(s.version, 'plan.update', { entryId, cooked: true, date: '2026-11-13', meal: 'lunch', note: 'Личное изменение' }));
    assert.equal(s.plan[0].cooked, true); assert.equal(s.plan[0].note, 'Личное изменение');
    const version = s.version;
    await request(a, command(version - 1, 'plan.delete', { entryId }), 409);
    await request(a, command(version, 'plan.update', { entryId, cooked: 'true' }), 400);
    await request(a, command(version, 'plan.update', { entryId, kind: 'recipe', recipeId: saved.id }), 402);
    assert.equal((await request(a)).version, version);
    await request(a, command(version, 'collections.saveCatalog', { catalogId: 'pasta-tomato' }), 402);
    (await import('../src/subscriptions.js')).startTrial(a.user.id);
    s = await request(a, command(version, 'collections.saveCatalog', { catalogId: 'pasta-tomato' }));
    const recipeId = s.operation.result.recipeId, original = getRecipe(a.user.id, recipeId);
    s = await request(a, command(s.version, 'plan.apply', { entries: [
      { recipeId, date: '2026-11-14', cooked: true }, { kind: 'note', note: 'Свободная заметка', date: '2026-11-15' }
    ] }));
    const recipeEntry = s.plan.find(entry => entry.recipeId === recipeId);
    assert.equal(recipeEntry.kind, 'recipe'); assert.equal(recipeEntry.meal, null); assert.equal(recipeEntry.cooked, true);
    assert.equal(recipeEntry.note, null); assert.equal(recipeEntry.recipeAvailable, true);
    s = await request(a, command(s.version, 'groceries.fromPlan', { entryIds: s.plan.map(entry => entry.id) }));
    assert.equal(s.operation.result.count, 1); assert.equal(s.groceries.sources.length, 1); assert.ok(s.groceries.items.length);
    assert.equal(s.groceries.sources[0].planEntryId, recipeEntry.id);
    s = await request(a, command(s.version, 'plan.update', { entryId: recipeEntry.id, kind: 'note', note: 'Блюдо отменено' }));
    assert.equal(s.plan.find(entry => entry.id === recipeEntry.id).cooked, false); assert.equal(s.groceries.sources.length, 0); assert.equal(s.groceries.items.length, 0);
    assert.deepEqual(getRecipe(a.user.id, recipeId), original);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM recipe_card_metadata WHERE user_id=?').get(a.user.id).n, 0, 'Entry cooked is separate from recipe cooked');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM dinner_events WHERE user_id=?').get(a.user.id).n, 0, 'Entry cooked does not fabricate dinner history');
    assert.equal(db.prepare('SELECT COUNT(*) n FROM provider_requests').get().n, beforeProviders);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM ai_reservations').get().n, beforeReservations);
    const events = db.prepare("SELECT id,flow_id,detail_json FROM product_events WHERE user_id=? AND event='workspace_saved'").all(a.user.id);
    assert.equal(events.length, 6); assert.equal(new Set(events.map(event => event.id)).size, 6);
    assert.ok(events.every(event => event.id === 'workspace-' + event.flow_id));
    assert.ok(events.every(event => {
      const row=JSON.parse(event.detail_json), keys=Object.keys(row).sort().join(',');
      return keys==='action,feature' || (keys==='action,feature,milestone' &&
        ((row.milestone==='meal' && ['plan.add','plan.apply','plan.update'].includes(row.action)) ||
         (row.milestone==='list' && row.action==='groceries.fromPlan')));
    }));
    assert.ok(events.every(event => !event.detail_json.includes('Личн') && !event.detail_json.includes('cooked') && !event.detail_json.includes('note')));
  } finally { globalThis.fetch = previousFetch; }
});

test('menu experiment accepts committed recipe plans and nonempty lists, never notes, failures or replays', async()=>{
  const a=account(), dish=createRecipe(a.user.id,{status:'ready',title:'Рис с луком',servings:2,
    ingredients:[{name:'Рис',quantity:160,unit:'г'}],steps:[{text:'Сварить рис'}]});
  const events=()=>db.prepare("SELECT detail_json FROM product_events WHERE user_id=? AND event='workspace_saved' ORDER BY rowid").all(a.user.id)
    .map(r=>JSON.parse(r.detail_json).milestone).filter(Boolean);
  await request(a,command(0,'plan.add',{date:'2026-12-19',kind:'note',note:'Встреча'}));
  await request(a,command(1,'groceries.fromPlan',{}),422);
  assert.deepEqual(events(),[]);
  const add=command(1,'plan.add',{date:'2026-12-20',recipeId:dish.id,meal:'dinner'});
  const data=await request(a,add);
  await request(a,add);
  assert.deepEqual(events(),['meal']);
  const list=command(2,'groceries.fromPlan',{entryIds:[data.plan.find(row=>row.recipeId===dish.id).id]});
  const saved=await request(a,list);
  assert.ok(saved.groceries.items.length);
  await request(a,list);
  assert.deepEqual(events(),['meal','list']);
  await request(a,command(3,'plan.apply',{entries:[{recipeId:dish.id,meal:'dinner',date:'2026-12-21'}]}));
  assert.deepEqual(events(),['meal','list','meal']);
});
