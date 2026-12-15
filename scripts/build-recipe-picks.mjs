// Manual release builder. Only reviewed adaptations may become Mini App cards.
// A failed build never overwrites the active collection.
import { readFileSync, writeFileSync, readdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dishKey } from '../src/dish-key.js';
import { editorialSnapshots } from './build-social-recipe-stats.js';

const platforms={'food.ru':'Food.ru','www.gastronom.ru':'Гастроном','eda.rambler.ru':'Еда.ру','www.youtube.com':'YouTube',
  'www.instagram.com':'Instagram','www.tiktok.com':'TikTok','vk.com':'VK Видео','vkvideo.ru':'VK Видео','ok.ru':'Одноклассники','www.iamcook.ru':'Аймкук','1000.menu':'1000.menu'};
const platform=r=>platforms[new URL(r.url).hostname];
const known=n=>Number.isSafeInteger(n)&&n>=0;
const positive=n=>known(n)&&n>0;
const validSite=r=>Number.isFinite(r.rating)&&r.rating>0&&r.rating<=5&&positive(r.votes);
const validVideo=r=>positive(r.views)&&known(r.likes)&&r.likes<=r.views;
const mean=a=>a.reduce((s,n)=>s+n,0)/a.length;
const percentile=(v,all)=>all.length<5?null:Math.round(100*(all.filter(n=>n<v).length+0.5*all.filter(n=>n===v).length)/all.length);
const cohort=r=>!r.published?'unknown':Date.parse(r.date)-Date.parse(r.published)>365*86400000?'older':'year';
const key=r=>r.url.replace(/&hl=ru$/,'').replace(/\/$/,'');
const weights={reaction:50,reach:30,quality:20};
export function weighted(parts){
  const valid=Object.keys(weights).filter(k=>Number.isFinite(parts[k]));
  if(!valid.some(k=>k!=='quality'))return null;
  const sum=valid.reduce((s,k)=>s+weights[k],0);
  const contribution=Object.fromEntries(valid.map(k=>[k,weights[k]*parts[k]/sum]));
  return {score:Math.round(Object.values(contribution).reduce((s,x)=>s+x,0)*10)/10,contribution};
}
export function audienceMetrics(r,pool) {
  const peers=pool.filter(x=>platform(x)===platform(r));
  const recent=peers.filter(x=>cohort(x)===cohort(r));
  const population=recent.length>=30?recent:peers;
  const site=validSite(r);
  const audience=population.filter(site?validSite:validVideo);
  const ratio=x=>site?x.rating:x.likes/x.views;
  const trust=site?10:1000;
  const prior=audience.length?mean(audience.map(ratio)):0;
  const adjusted=x=>{const n=site?x.votes:x.views;return (n*ratio(x)+trust*prior)/(n+trust);};
  const reaction=site||validVideo(r)?percentile(adjusted(r),audience.map(adjusted)):null;
  const reach=positive(r.views)?percentile(r.views,population.filter(x=>positive(x.views)).map(x=>x.views)):null;
  return {reaction,reach,sample:population.length};
}
export function score(r,recipe,pool) {
  const {reaction,reach,sample}=audienceMetrics(r,pool);
  const quality=Math.round(50*recipe.items.filter(([,n])=>n>0).length/recipe.items.length)
    +(recipe.steps.length>=3?30:0)+(recipe.steps.some(s=>/\d+\s*(минут|час|секунд|°)/u.test(s))?20:0);
  const parts={reaction,reach,quality};
  const calculated=weighted(parts);
  if(!calculated)return null;
  return {...calculated,parts,sample};
}
export function selectThree(list,broad=false) {
  const ordered=[...list].sort((a,b)=>b.score-a.score||b.parts.quality-a.parts.quality||a.id.localeCompare(b.id));
  const selected=[];
  for(const item of ordered){
    if(selected.some(x=>x.id===item.id||x.url===item.url||(broad?x.variant===item.variant:x.author.trim().toLowerCase()===item.author.trim().toLowerCase())))continue;
    if(selected.length===3){
      if(selected[2].score-item.score>3)break;
      if(selected.slice(0,2).some(x=>x.platform===selected[2].platform)&&!selected.some(x=>x.platform===item.platform)){
        selected[2]=item;break;
      }
    }else selected.push(item);
  }
  return selected.length===3?selected:[];
}
const ru=n=>n.toLocaleString('ru-RU',{maximumFractionDigits:2});
export function explain([first,second]){
  const advantage=k=>(first.contribution[k]??0)-(second.contribution[k]??0);
  const k=Object.keys(weights).sort((a,b)=>advantage(b)-advantage(a))[0];
  const why=k==='reaction'?(first.votes?
    'На сайте «'+first.platform+'» этот рецепт получил '+ru(first.rating)+' из 5 ('+ru(first.votes)+' '+(first.votes%100>=11&&first.votes%100<=14?'оценок':first.votes%10===1?'оценка':first.votes%10>=2&&first.votes%10<=4?'оценки':'оценок')+').':
    'Лайков на 1 000 просмотров — '+ru(first.likes*1000/first.views)+'.'):
    k==='reach'?'У ролика '+ru(first.views)+' просмотров на '+first.platform+'.':'В инструкции указаны количества продуктов и последовательность действий.';
  const label={reaction:'отклик аудитории',reach:'просмотры',quality:'подробность инструкции'}[k];
  if(first.score===second.score)return 'Первые два рецепта набрали одинаковый балл. '+why;
  if(k==='quality'){
    const measured=r=>r.items.filter(([,n])=>n>0).length;
    return 'По подробности инструкции этот рецепт получил '+ru(first.parts.quality)+' из 100, второй — '+ru(second.parts.quality)+'. Количество указано для '+measured(first)+' из '+first.items.length+' ингредиентов.';
  }
  if(k==='reaction'&&first.parts[k]<=second.parts[k]&&first.votes&&first.parts.reach==null&&first.parts.quality===100){
    return why+' Указаны количества всех '+first.items.length+' ингредиентов и время приготовления. Просмотры недоступны, поэтому оценки и подробность рецепта получили больший вес.';
  }
  if(first.parts[k]>second.parts[k]&&second.parts[k]!=null)
    return why+' За '+label+' этот рецепт набрал '+ru(first.parts[k])+' из 100, а второй — '+ru(second.parts[k])+'.';
  if(second.contribution[k]!=null)return why+' С учётом доступных данных за '+label+' начислено '+ru(first.contribution[k])+' балла, второму рецепту — '+ru(second.contribution[k])+'.';
  return why+' За '+label+' рецепт получил '+ru(first.contribution[k])+' из '+ru(100*weights[k]/Object.keys(first.contribution).reduce((sum,name)=>sum+weights[name],0))+' возможных баллов. У второго рецепта этих данных нет, его рейтинг рассчитан по другим показателям.';
}
export function compile({recipes,groups},raw){
  const unique=new Map();
  for(const row of raw)if(!unique.has(key(row))||row.date>unique.get(key(row)).date)unique.set(key(row),row);
  const pool=[...unique.values()].filter(r=>platform(r)&&r.date);
  const cards={},answers={},seen=new Set();
  for(const recipe of recipes){
    if(!/^(?:pick-[a-f0-9]{12}|community-[a-f0-9]{24})$/.test(recipe.id)||cards[recipe.id]||seen.has(key(recipe)))throw Error('Repeated or invalid card '+recipe.id);
    seen.add(key(recipe));
    const r=unique.get(key(recipe));
    if(!r||!platform(r)||!r.date||!r.author||r.author!==recipe.author||!/^https:\/\//.test(r.url)||!positive(recipe.portion)||!positive(recipe.minutes)
      ||recipe.items.length<2||recipe.steps.length<2||recipe.steps.some(x=>typeof x!=='string'||!x.trim()))throw Error('Check source and recipe '+recipe.id);
    const rank=score(r,recipe,pool);
    if(!rank)continue;
    cards[recipe.id]={...recipe,...rank,platform:platform(r),date:r.date,
      ...(positive(r.views)?{views:r.views}:{}),...(validVideo(r)?{likes:r.likes}:{}),...(validSite(r)?{rating:r.rating,votes:r.votes}:{})};
  }
  for(const group of groups){
    const members=[...new Set(group.ids)].map(id=>cards[id]).filter(Boolean);
    const three=selectThree(members,group.broad);
    if(!three.length)continue;
    const answer={items:three.map(x=>x.id),reason:explain(three),compared:members.length,sources:new Set(members.map(x=>x.platform)).size};
    for(const query of group.queries){
      const k=dishKey(query);
      if(!k||Object.hasOwn(answers,k)&&answers[k]!==answer)throw Error('Overlapping queries '+query);
      answers[k]=answer;
    }
  }
  return {version:1,cards,answers};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, , dir='reports/recipe-picks', out='src/recipe-picks.json']=process.argv;
  const read=p=>JSON.parse(readFileSync(p,'utf8'));
  const manifest=read('reports/recipe-picks/reviewed.json');
  const fromRaw=existsSync(join(dir,'snapshots'));
  const pool=fromRaw?readdirSync(join(dir,'snapshots')).filter(f=>f.endsWith('.json')).map(f=>read(join(dir,'snapshots',f))):read(join(dir,'metrics.json'));
  const snapshots=new Map();
  const prior=fromRaw&&existsSync('reports/recipe-picks/metrics.json')?read('reports/recipe-picks/metrics.json'):[];
  for(const row of [...editorialSnapshots(),...prior,...pool]){
    const previous=snapshots.get(key(row));
    if(!previous||row.date>=previous.date)snapshots.set(key(row),row);
  }
  const metrics=[...snapshots.values()].map(({url,date,author,views,likes,rating,votes,published})=>({url,date,author,views,likes,rating,votes,published})).sort((a,b)=>a.url.localeCompare(b.url));
  const next=compile(manifest,metrics);
  if(!Object.keys(next.answers).length)throw Error('Empty release');
  const old=existsSync(out)?read(out).answers:{};
  const changes=Object.keys(next.answers).filter(k=>old[k]?.items[0]!==next.answers[k].items[0]);
  const lost=Object.keys(old).filter(k=>!Object.hasOwn(next.answers,k));
  console.log({cards:Object.keys(next.cards).length,keys:Object.keys(next.answers).length,changed:changes,lost});
  if(lost.length&&!process.argv.includes('--allow-incomplete'))throw Error('Check lost groups before release');
  if(fromRaw)writeFileSync('reports/recipe-picks/metrics.json',JSON.stringify(metrics,null,2)+'\n');
  writeFileSync(out+'.tmp',JSON.stringify(next,null,2)+'\n');
  renameSync(out+'.tmp',out);
}
