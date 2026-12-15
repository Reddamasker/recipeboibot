import { config } from './config.js';
import { dishKey } from './dish-key.js';
import release from './recipe-picks.json' with {type:'json'};

export const picksEnabled=config.testContour && config.botPlatform==='telegram';
const own=(o,k)=>Object.hasOwn(o,k)?o[k]:null;

// These cards live outside publicCatalogRecipes: they cannot enter the public
// website, the daily rotation, the planner or an ingredient search by accident.
export function reviewedRecipe(id) {
  const r=picksEnabled && own(release.cards,id);
  if(!r)return null;
  return {id:'seed:'+id,title:r.title,origin:'seed',sourceName:r.author+' · '+r.platform,sourceUrl:r.url,
    thumbnailUrl:r.photo,servings:r.portion,prepMinutes:0,cookMinutes:r.minutes,
    description:'Адаптировано по публикации автора. Время и порции ориентировочные.',
    ingredients:r.items.map(([name,quantity,unit])=>({name,raw:name,quantity,unit})),
    steps:r.steps.map((text,i)=>({text,position:i+1})),tags:[],warnings:[],userSaved:false};
}
export function pickDetail(id){
  const r=reviewedRecipe(id);
  return r?{...r,id,image:r.thumbnailUrl,minutes:r.cookMinutes}:null;
}
export function lookupPicks(params,store=release){
  if([...params.keys()].some(k=>!['q','page'].includes(k))||params.getAll('q').length!==1)return null;
  const query=params.get('q').trim();
  if(!query||query.length>100||!/^[\p{L}\d ?,!.'’–—-]+$/u.test(query))return null;
  const answer=own(store.answers,dishKey(query));
  if(!answer?.reason||answer.items?.length!==3||new Set(answer.items).size!==3)return null;
  const cards=answer.items.map(id=>own(store.cards,id));
  if(cards.some(c=>!c?.steps?.length||!c.items?.length||!Number.isFinite(c.score)||!c.url))return null;
  return {...answer,items:cards.map(({id,title,minutes,photo,score,platform,author,date,rating,votes,likes,views,url})=>
    ({id,title,minutes,photo,score,platform,author,date,rating,votes,likes,views,url}))};
}
