import { SEED_RECIPES, recipeCategories, hasExcludedIngredient } from './dinner.js';
import { discoveryGroups, discoveryConditions } from './catalog-discovery.js';
import { publicCatalogRecipes } from './public-catalog.js';
import { interpretSearch } from './catalog-intent.js';
import { createCatalogSearchIndex } from './catalog-search.js';

export const cuisines = [['everyday','Домашняя'],['italian','Итальянская'],['georgian','Грузинская'],['russian','Русская'],['ukrainian','Украинская'],['belarusian','Белорусская'],['greek','Греческая'],['indian','Индийская'],['hungarian','Венгерская'],['japanese','Японская'],['chinese','Китайская'],['uzbek','Узбекская'],['eastern','Восточная'],['asian','Азиатская'],['european','Европейская'],['caucasian','Кавказская']];
export const categories = [['noodles','Лапша'],['rice','Рис'],['pasta','Паста'],['soup','Супы'],['salad','Салаты'],['baking','Выпечка'],['chicken','Курица'],['meat','Мясо'],['fish','Рыба'],['pizza','Пицца'],['home','Домашняя еда']];
// Browse by an identifiable cuisine rather than geographic umbrella tags.
// Keep the original taxonomy for saved links/history without rewriting seeds.
export const cuisineChoices = cuisines.filter(([id])=>!['asian','eastern','european','caucasian'].includes(id)).concat([['lebanese','Ливанская'],['turkish','Турецкая']]);
const sourceCuisine = {'ea-mujaddara':'lebanese','ea-hummus':'lebanese','ea-fattoush':'lebanese','ea-lentil-bulgur':'turkish'};
const normalize = value => String(value || '').toLocaleLowerCase('ru').replaceAll('ё','е').trim();
const noodleIngredient = name => /лапш|удон|соба|сомен|рамен|фунчоз|макароны широкие/iu.test(name);
function hasCookingProduct(recipe,product) {
  const selected=normalize(product);
  // Inclusion chooses the actual product, unlike broad allergy exclusion families.
  const precise={творог:/творог|творож/iu,молоко:/молоко|молока/iu,сыр:/сыр|брынз|моцарел|пармезан|фета/iu,фарш:/фарш/iu};
  if(precise[selected])return recipe.ingredients.some(i=>precise[selected].test(i.name));
  if(selected==='лапша')return recipe.ingredients.some(i=>noodleIngredient(i.name));
  if(selected==='макароны')return recipe.ingredients.some(i=>!noodleIngredient(i.name)&&(/макарон|спагетт|пенне|фузилли|феттуч|тальятелл|фарфалл|лингвин|вермишел|каннеллон|лазан|паста (?:сух|пшенич)/iu.test(i.name)||normalize(i.name)==='паста'));
  // An inclusive ingredient family: any vegetable, rather than all vegetables pictured.
  // Match whole ingredient words, not black pepper, dried spices or tomato paste.
  if(selected==='овощи')return recipe.ingredients.some(i=>!/(?:паст|сок|порош|крахмал)/iu.test(i.name)&&/(?:^|[^\p{L}])(?:овощ\p{L}*|картоф\p{L}*|морков\p{L}*|помидор\p{L}*|томат\p{L}*|огур\p{L}*|кабач\p{L}*|баклаж\p{L}*|капуст\p{L}*|брокколи|тыкв\p{L}*|свекл\p{L}*|лук|луковиц\p{L}*|сельдере\p{L}*|редис\p{L}*|болгарск\p{L}* пер\p{L}*|сладк\p{L}* пер\p{L}*)(?:$|[^\p{L}])/iu.test(i.name));
  const rice = normalize(product)==='рис';
  const ingredients=recipe.ingredients.filter(i=>!rice||!/рисов\p{L}*\s+(?:уксус|бумаг|лапш|мук)/iu.test(i.name));
  return hasExcludedIngredient({ingredients,title:'',steps:[]},[product]);
}
// Editorial styles for identifiable dishes; do not infer a national cuisine from a common ingredient.
const cuisineOverrides = {
  'pasta-tomato':['italian','european'], 'chicken-pasta':['italian','european'],
  'beef-pasta':['italian','european'], 'tuna-pasta-family':['italian','european'],
  'keftedes':['greek','european'], 'keema-potato':['indian','asian'],
  'beef-goulash-mash':['hungarian','european'], 'borscht-beef':['ukrainian'],
  'potato-draniki':['belarusian','european'], 'draniki-mince':['belarusian','european'],
  'dag-kurze-curd':['everyday','caucasian'], 'pork-pilaf':['everyday'],
  'braised-cabbage-tomato':['everyday'], 'zucchini-fritters':['everyday']
};
function catalogCategories(recipe) {
  const all = recipeCategories(recipe), override = cuisineOverrides[recipe.id.slice(5)];
  // Authored cuisine assignments take precedence over incidental words in food
  // names. Existing recipes retain their previous categories and overrides.
  if (recipe.cuisines?.length) return [...all.filter(id=>!cuisines.some(([c])=>c===id)),...recipe.cuisines];
  const result = override ? [...all.filter(id=>!cuisines.some(([c])=>c===id)),...override] : all;
  if(!result.some(id=>cuisines.some(([c])=>c===id))) result.push('everyday');
  return result;
}
let entries=[], availableDiscoveryGroups=[], dailyEntries=[], indexedRecipes=[];
let searchIndex;
// Reuse the product matches already computed for the 24 filter cards. Only
// the fixed catalogue choices are indexed, never arbitrary user input.
const productMatches=new Map();
function refreshCatalog() {
const recipes=publicCatalogRecipes();
// A reviewed card can be republished with the same id but an edited title.
if (searchIndex && recipes.length === indexedRecipes.length && recipes.every((r,i) => r === indexedRecipes[i])) return;
entries = recipes.map(recipe => {
  const assigned = catalogCategories(recipe);
  const cuisineId = sourceCuisine[recipe.id.slice(5)] || cuisineChoices.find(([id])=>assigned.includes(id))?.[0] || null;
  if (recipe.ingredients.some(i=>noodleIngredient(i.name))) {
    const pastaIndex=assigned.indexOf('pasta'); if(pastaIndex!==-1)assigned.splice(pastaIndex,1);
    assigned.push('noodles');
  }
  if (/пирог|кулебяк|самса|мчади|пицц|хачап|леп[её]шк/iu.test(recipe.title)) assigned.push('baking');
  return {
  id: recipe.id.slice(5), title: recipe.title, description: recipe.description,
  minutes: recipe.prepMinutes + recipe.cookMinutes, servings: recipe.servings,
  categories: [...new Set(assigned)], cuisineId, cuisineLabel: cuisineChoices.find(([id])=>id===cuisineId)?.[1] || null,
  image: recipe.thumbnailUrl, imageGenerated: recipe.imageGenerated,
  tags: recipe.tags, sourceName: recipe.sourceName, sourceUrl: recipe.sourceUrl, origin: recipe.origin, notes: recipe.notes, warnings: recipe.warnings,
  ingredients: recipe.ingredients.map(({name,quantity,unit,comment})=>({name,quantity,unit,...(comment ? {comment} : {})})),
  steps: recipe.steps.map(step=>step.text), nutrition: recipe.nutrition
}; });
searchIndex = createCatalogSearchIndex(entries);
productMatches.clear();
availableDiscoveryGroups=discoveryGroups.map(g=>({...g,choices:g.choices.map(c=>{
  if(g.id==='include'){
    const matches=new Set(entries.filter(r=>hasCookingProduct(r,c.id)));
    productMatches.set(c.id,matches);
    return {...c,count:matches.size};
  }
  const match=discoveryConditions(new URLSearchParams({[g.id]:c.id}))[0].matches;
  return {...c,count:entries.filter(match).length};
})}));
dailyEntries = [...entries].sort((a,b)=>a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
indexedRecipes = recipes;
}
export function catalogRecipe(id) { refreshCatalog(); return entries.find(recipe=>recipe.id === id) || null; }
// A stable cycle through the whole public catalog, independent of search pages,
// viewer timezone, process restarts and the order of recipes in the source file.
export function catalogDaily(now = new Date()) {
  refreshCatalog();
  const timestamp = now.getTime(), dayMs = 86400000, moscowOffset = 3 * 3600000;
  if (!Number.isFinite(timestamp)) throw new RangeError('Invalid catalog date');
  const day = Math.floor((timestamp + moscowOffset) / dayMs);
  const selected = dailyEntries[((day % dailyEntries.length) + dailyEntries.length) % dailyEntries.length];
  const {ingredients,steps,nutrition,...summary} = selected || {};
  return {
    discoveryGroups:availableDiscoveryGroups, date: new Date(day * dayMs).toISOString().slice(0,10), timeZone: 'Europe/Moscow',
    serverTime: now.toISOString(), nextChangeAt: new Date((day + 1) * dayMs - moscowOffset).toISOString(),
    recipe: selected ? {...summary,ingredientCount:ingredients.length} : null,
  };
}
function selectCatalog(params, allowAlternative=true) {
  refreshCatalog();
  const query = params.get('q')?.trim();
  const split = key => String(params.get(key)||'').slice(0,250).split(',').map(s=>s.trim()).filter(Boolean).slice(0,12);
  const include = split('include'), exclude = split('exclude');
  const cuisine = params.get('cuisine'), category = params.get('category');
  const exactCuisine = cuisineChoices.some(([id])=>id===cuisine);
  const max = Number(params.get('time')) || Infinity;
  const saved = params.has('saved') ? new Set(String(params.get('saved')).split(',').slice(0,250)) : null;
  const conditions=discoveryConditions(params);
  const option=(group,values,id,matches)=>{
    const label=values.find(([key])=>key===id)?.[1];
    conditions.push({group,choice:label?{id,label}:null,matches});
  };
  if(cuisine)option('cuisine',cuisineChoices,cuisine,r=>exactCuisine?r.cuisineId===cuisine:r.categories.includes(cuisine));
  if(category)option('category',categories,category,r=>r.categories.includes(category));
  if(max!==Infinity)conditions.push({group:'time',choice:Number.isSafeInteger(max)&&max>0&&max<=1440?{id:String(max),label:'До '+max+' мин'}:null,matches:r=>r.minutes<=max});
  const products=[...discoveryGroups.find(g=>g.id==='include').choices,{id:'лапша',label:'Лапша'},{id:'овощи',label:'Овощи'}];
  for(const id of new Set(include)){
    const matches=productMatches.get(id);
    conditions.push({group:'include',choice:products.find(c=>c.id===id),matches:r=>matches?matches.has(r):hasCookingProduct(r,id)});
  }
  // Count each recipe once. A single removable mismatch tells us exactly
  // which change would make this recipe appear, with all other criteria intact.
  const recipes=[], alternatives=new Map();
  const {items,labels,alternative}=interpretSearch(query,searchIndex,(group,id)=>
    discoveryConditions(new URLSearchParams({[group]:id}))[0].matches);
  next: for(const recipe of items){
    if(saved&&!saved.has(recipe.id))continue;
    let failed=null;
    for(const condition of conditions){
      if(condition.matches(recipe))continue;
      if(failed || !condition.choice || recipes.length)continue next;
      failed=condition;
    }
    if(exclude.length&&hasExcludedIngredient(recipe,exclude))continue;
    if(!failed)recipes.push(recipe);
    else alternatives.set(failed,(alternatives.get(failed)||0)+1);
  }
  // Prefer loosening the occasion or cooking method over dropping a product.
  if(!recipes.length){
    for(const group of ['occasion','method','time','cuisine','cuisines','category','meal','include']){
      const candidate=conditions.find(c=>c.group===group && alternatives.has(c));
      if(candidate)return {recipes,query,suggestion:{group,...candidate.choice,total:alternatives.get(candidate)}};
    }
  }
  if(!recipes.length && allowAlternative && alternative){
    const broader=new URLSearchParams(params);
    broader.set('q',alternative.query);
    const matches=selectCatalog(broader,false).recipes;
    if(matches.length)return {recipes,query,alternative:{...alternative,total:matches.length}};
  }
  return {recipes,query,...(labels?.length && recipes.length?{interpretation:labels}: {})};
}
export function catalogPreview(params = new URLSearchParams()) {
  const {recipes,suggestion}=selectCatalog(params);
  return {total:recipes.length,...(suggestion?{suggestion}:{})};
}
export function catalogSearch(params = new URLSearchParams(), picks = null) {
  const {recipes:all,query,suggestion,alternative,interpretation}=selectCatalog(params);
  const recipes=picks?all.filter(r=>!picks.items.some(item=>r.id===item.id||r.sourceUrl===item.url)):all;
  if (params.get('sort') === 'fast') recipes.sort((a,b)=>a.minutes-b.minutes);
  else if (params.get('sort') === 'name') recipes.sort((a,b)=>a.title.localeCompare(b.title,'ru'));
  else if (!query) recipes.sort((a,b)=>Number(Boolean(b.image))-Number(Boolean(a.image)));
  const total = recipes.length, pages = Math.max(1,Math.ceil(total/24));
  const page = Math.min(pages,Math.max(1,Math.floor(Number(params.get('page')))||1));
  const facets = list => list.map(([id,label])=>({id,label,count:entries.filter(r=>r.categories.includes(id)).length})).filter(f=>f.count);
  return { discoveryGroups:availableDiscoveryGroups, total, page, pages, ...(alternative?{alternative}:{}), ...(interpretation?{interpretation}:{}), ...(suggestion?{suggestion}:{}), catalogTotal: entries.length, cuisines: facets(cuisines), categories: facets(categories),
    cuisineChoices: cuisineChoices.map(([id,label])=>({id,label,count:entries.filter(r=>r.cuisineId===id).length})).filter(c=>c.count),
    recipes: recipes.slice((page-1)*24,page*24).map(({ingredients,steps,nutrition,...recipe})=>({...recipe,ingredientCount:ingredients.length})) };
}
