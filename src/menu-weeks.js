// Per-account edits overlay the immutable checkout. The caller derives the scope
// from the authenticated account, never from a browser-supplied order ID.
import { validateMenuSettings } from './family-site.js';
import '../public/menu-products.js';
import '../public/week-recipes.js';
import { publicCatalogRecipes } from './public-catalog.js';

const eligible=new WeakMap();
export function pricedCatalog(){
  // Caller must verify catalog access before returning any contents.
  const cards=[];
  for(const r of publicCatalogRecipes()){
    if(!/^seed:[a-z0-9][a-z0-9-]{0,99}$/.test(r.id))continue;
    if(!eligible.has(r)){
      const covered=r.servings>0 && r.ingredients?.length>0 && !globalThis.WeekRecipes.amounts(r,1).unknown.length;
      eligible.set(r,covered?{id:r.id,title:r.title,servings:r.servings,ingredients:r.ingredients,
        steps:r.steps,tags:r.tags,thumbnailUrl:r.thumbnailUrl,sourceName:'Каталог рецептов',
        totalMinutes:r.totalMinutes||((r.prepMinutes||0)+(r.cookMinutes||0))}:null);
    }
    const card=eligible.get(r);
    if(card)cards.push(card);
  }
  return cards;
}

function reject(status=400) {
  throw Object.assign(Error(status===409?'Меню уже изменилось. Обнови данные.':'Проверь данные недели.'),{status});
}
const monday = n => Number.isSafeInteger(n) && n>=Date.UTC(2020,0,1) && n<Date.UTC(2100,0,1)
  && n%86400000===0 && new Date(n).getUTCDay()===1;
function sanitize(input,owns) {
  const {week,adults,kids,checked}=input ?? {};
  const {dishes}=globalThis.FamilyMenuData;
  const items=globalThis.MenuProducts.catalog;
  const state=validateMenuSettings(input);
  const {sourceMode='mix',picks={},manualOnly=false,allowIncomplete=false}=input.state;
  if(typeof allowIncomplete!=='boolean'||!['mine','mix','new'].includes(sourceMode)||typeof manualOnly!=='boolean'||!picks||
    typeof picks!=='object'||Array.isArray(picks)||Object.keys(picks).length>21)reject();
  for(const [key,id] of Object.entries(picks)){
    if(!/^[0-6]-[0-2]$/.test(key)||typeof id!=='string'||(id!==''&&(!/^(?:[0-9a-f-]{36}|seed:[a-z0-9][a-z0-9-]{0,99})$/i.test(id)||!owns(id))))reject();
  }
  if(input.state.sourceMode!==undefined||input.state.picks!==undefined||manualOnly)Object.assign(state,{sourceMode,picks,manualOnly,allowIncomplete});
  if(!monday(week) || !Array.isArray(checked) || checked.length>500 || checked.some(key=>{
    const parts=typeof key==='string' && key.match(/^(?:[0-9]|1[0-2])-[01]-([a-zA-Z0-9_]+)-\d{1,8}(?:\.\d{1,5})?$/);
    return !parts || (!Object.hasOwn(items,parts[1])&&!/^other_\d{1,10}$/.test(parts[1]));
  }) || !Array.isArray(state.plan) || state.plan.length!==7 ||
    state.plan.some(row=>!Array.isArray(row)||row.length!==3||row.some(n=>!Number.isInteger(n)||n<0||n>=dishes.length)))reject();
  return {week,adults,kids,checked:[...new Set(checked)],state:{...state,missing:false}};
}

export function createMenuWeeks(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS menu_week_edits (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL, monday INTEGER NOT NULL, version INTEGER NOT NULL,
    data_json TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id,scope,monday)
  )`);
  const query=db.prepare('SELECT version,data_json FROM menu_week_edits WHERE user_id=? AND scope=? AND monday=?');
  function list(userId,scope) {
    return db.prepare('SELECT version,data_json FROM menu_week_edits WHERE user_id=? AND scope=? ORDER BY updated_at DESC')
      .all(userId,scope).map(row=>({version:row.version,value:JSON.parse(row.data_json)}));
  }
  function save(userId,scope,input,canReadCatalog=false) {
    if(!input || input.scope!==scope) reject(409);
    if(!Number.isSafeInteger(input.version)||input.version<0) reject();
    // Personal calendars can persist shopping checks, never a generated
    // family plan. The actual manual entries live in the existing workspace.
    if(scope==='personal' && (input.value?.state?.manualOnly!==true ||
        Object.keys(input.value.state.picks??{}).length))reject(403);
    let available;
    const value=sanitize(input.value,id=>id.startsWith('seed:')
      ?canReadCatalog&&(available??=new Set(pricedCatalog().map(r=>r.id))).has(id)
      :db.prepare("SELECT 1 FROM recipes WHERE id=? AND user_id=? AND status='ready'").get(id,userId));
    const json=JSON.stringify(value);
    const previous=query.get(userId,scope,value.week);
    if(previous?.data_json===json)return {version:previous.version};
    if(input.version!==(previous?.version??0))reject(409);
    if(!previous && db.prepare('SELECT count(*) n FROM menu_week_edits WHERE user_id=? AND scope=?').get(userId,scope).n>=104)reject();
    const result=db.prepare(`INSERT INTO menu_week_edits VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id,scope,monday) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at,version=excluded.version
      WHERE menu_week_edits.version=excluded.version-1`).run(userId,scope,value.week,input.version+1,json,new Date().toISOString());
    if(!result.changes)reject(409);
    return {version:input.version+1};
  }
  return {list,save};
}
