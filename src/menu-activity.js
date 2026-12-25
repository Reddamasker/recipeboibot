// Only fixed public recipe keys can cross the analytics boundary. A private
// card is represented by a category, never its title, UUID or ingredients.
import '../public/family-menu-data.js';
import { publicCatalogRecipes } from './public-catalog.js';

const bounded=(n,a,b)=>Number.isInteger(n)&&n>=a&&n<=b;
const columns=new Set(['id','event','step','version','session','ageMs','attempts','menu','deliveryMarker']);
const views=['week','day','trip','resume','undo','restore'];
const interactions=['family_recipe','family_swap','family_check','family_groceries','family_budget','family_setup','family_generate','family_instructions','family_offer','family_plan','family_estimate','family_checkout','family_source_mine','family_source_new','family_source_mix'];
const invalid=()=>{throw Object.assign(Error('Неверные данные экрана меню'),{status:400});};
export function dishName(key){
  if(key==='private')return 'Личный рецепт';
  if(Number.isInteger(key))return globalThis.FamilyMenuData.dishes[key]?.[0]??null;
  if(typeof key==='string' && /^seed:[a-z0-9][a-z0-9-]{0,99}$/.test(key))
    return publicCatalogRecipes().find(r=>r.id===key)?.title??null;
  return null;
}
export function menuFields(row){
  const m=row.menu, observation=row.event==='menu_observation';
  if(row.deliveryMarker!==undefined&&(!observation||m?.view!=='week'||typeof row.deliveryMarker!=='string'||
    !/^[0-9a-f]{48}$/.test(row.deliveryMarker)))return invalid();
  if(!observation && m===undefined)return {};
  const saving=row.event==='workspace_action'&&row.action==='collections.saveCatalog'&&row.outcome==='started';
  if(!m||typeof m!=='object'||Array.isArray(m)||!bounded(m.week,1,4)||row.step!==(saving?'collection':'other'))return invalid();
  const keys=['week'];
  if(observation){
    if(Object.keys(row).some(k=>!columns.has(k))||!views.includes(m.view))return invalid();
    keys.push('view');
    if(m.view==='day')keys.push('day');
    if(m.view==='trip')keys.push('trip');
    if(m.view==='resume'){
      if(!['week','budget','groceries','setup','swap','recipe','offer'].includes(m.panel))return invalid();
      keys.push('panel');
    }
  }else{
    if(!saving&&(row.event!=='workspace_interaction'||!interactions.includes(row.kind)))return invalid();
    if(saving||['family_recipe','family_swap','family_instructions'].includes(row.kind)){
      keys.push('day','meal','dish');
      if(!bounded(m.meal,0,2)||!dishName(m.dish))return invalid();
    }
    if(row.kind==='family_check'){
      if(typeof m.checked!=='boolean')return invalid();
      keys.push('trip','checked');
    }
  }
  if(keys.includes('day')&&!bounded(m.day,0,6)||keys.includes('trip')&&!bounded(m.trip,0,1)||
    Object.keys(m).length!==keys.length||keys.some(k=>!Object.hasOwn(m,k)))return invalid();
  return {menu:m};
}
