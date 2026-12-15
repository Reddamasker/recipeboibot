// Run manually. No browser sessions, access tokens, paid APIs or user data.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { audienceMetrics, weighted } from './build-recipe-picks.mjs';
import { gunzipSync } from 'node:zlib';
import { safeFetchText, safeFetchBuffer } from '../src/security.js';
import { youtubeSearchRows, parseYoutubePlayer } from '../src/youtube.js';

const hosts = new Set(['food.ru','eda.rambler.ru','www.gastronom.ru','www.iamcook.ru','1000.menu','vkuso.ru','www.youtube.com']);
const allowed = u => u.protocol==='https:' && hosts.has(u.hostname) && !u.port && !u.username && !u.password;
const get = async url => (await safeFetchText(url,6_000_000,{allowUrl:allowed})).text;
const text = s => String(s ?? '').replace(/<[^<>]*>/g,' ').replace(/&nbsp;|\s+/g,' ').trim();
const day = () => new Date().toISOString().slice(0,10);
export function websiteSnapshot(html, url) {
  const recipes=[];
  for(const match of html.matchAll(/<script\b[^>]*type\s*=\s*['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script>/gi)){
    let json;
    try{json=JSON.parse(match[1]);}catch{continue;}
    for(const row of [json].flat().flatMap(x=>x?.['@graph']||[x])){
      if([row?.['@type']].flat().includes('Recipe') && Array.isArray(row.recipeIngredient))recipes.push(row);
    }
  }
  if(recipes.length!==1)throw Error('ambiguous-or-missing-recipe');
  const r=recipes[0], a=r.aggregateRating;
  const votes=Number(a?.ratingCount),rating=Number(a?.ratingValue);
  if(!Number.isSafeInteger(votes)||votes<1||!(rating>0&&rating<=5)||Number(a.bestRating??5)!==5)throw Error('no-rating');
  const author=[r.author].flat().map(x=>text(x?.name||x)).filter(Boolean).join(', ');
  return {url,title:text(r.name),author,date:day(),rating,votes,published:r.datePublished?.slice(0,10),
    image:[r.image].flat().map(x=>x?.url||x).find(x=>typeof x==='string'&&x.startsWith('https://')),
    servings:r.recipeYield,time:r.totalTime,ingredients:r.recipeIngredient.map(text),
    steps:[r.recipeInstructions].flat().flatMap(x=>x?.itemListElement||x).map(x=>text(x?.text??x)).filter(Boolean)};
}
export async function videoSnapshot(url){
  const p=parseYoutubePlayer(await get(url)), d=p?.videoDetails, m=p?.microformat?.playerMicroformatRenderer;
  if(!d?.videoId||d.videoId!==new URL(url).searchParams.get('v')||!Number(d.viewCount)) throw Error('unavailable-video');
  return {url,title:d.title,author:d.author,views:Number(d.viewCount),likes:m?.likeCount==null?null:Number(m.likeCount),date:day(),published:m?.publishDate?.slice(0,10),description:d.shortDescription};
}
export function findPages(dir){
  const urls=new Set();
  for(const name of readdirSync(dir).filter(x=>/^(?:map_RecipePagesGroup_|sitemaps_recipes_|recipes-\d|sitemap-content-)/.test(x))){
    for(const m of readFileSync(join(dir,name),'utf8').matchAll(/<loc>\s*(https:\/\/[^\s<>]+)\s*<\/loc>/g)){
      if(allowed(new URL(m[1])))urls.add(m[1]);
    }
  }
  return [...urls];
}
async function loadIndexes(dir){
  mkdirSync(dir,{recursive:true});
  const indexes=['https://food.ru/sitemaps/recipes-1.xml','https://1000.menu/sitemap-content-1.xml',
    ...Array.from({length:5},(_,i)=>'https://www.gastronom.ru/sitemaps_recipes_'+i+'.xml'),
    ...[0,1].map(i=>'https://eda.rambler.ru/sitemap/map_RecipePagesGroup_https_'+i+'.xml.gz')];
  for(const url of indexes){
    const file=join(dir,url.split('/').pop());
    if(existsSync(file)&&!process.argv.includes('--refresh'))continue;
    try{
      const {buffer}=await safeFetchBuffer(url,25_000_000,{allowUrl:allowed});
      const data=buffer[0]===31?gunzipSync(buffer,{maxOutputLength:30_000_000}):buffer;
      if(!data.includes('<loc>'))throw Error('Missing sitemap');
      writeFileSync(file,data);
    }catch(error){console.warn(url,error.message);}
  }
}
async function collect(dir,queries){
  if(!process.argv.includes('--stats-only'))await loadIndexes(dir);
  const dest=join(dir,'snapshots');
  mkdirSync(dir,{recursive:true});
  const urls=process.argv.includes('--stats-only')?[]:findPages(dir);
  mkdirSync(dest,{recursive:true});
  const found={};
  const save=async(query,url,getRow)=>{
    (found[query]??=[]).push(url);
    const file=join(dest,createHash('sha256').update(url).digest('hex')+'.json');
    if(existsSync(file)&&!process.argv.includes('--refresh')&&!process.argv.includes('--stats-only'))return;
    try{
      const data=await getRow(url);
      writeFileSync(file,JSON.stringify(data));
    }catch(e){console.warn(new URL(url).hostname,e.message.slice(0,65),url.slice(0,145));}
    await sleep(500);
  };
  if(process.argv.includes('--stats-only')){
    const reviewed=JSON.parse(readFileSync('reports/recipe-picks/reviewed.json','utf8'));
    for(const recipe of reviewed.recipes){
      const host=new URL(recipe.url).hostname;
      if(!['www.youtube.com','www.gastronom.ru','food.ru','eda.rambler.ru'].includes(host)){
        console.warn('Keep dated snapshot until a new export is available',host);continue;
      }
      await save(recipe.title,recipe.url,host==='www.youtube.com'?videoSnapshot:async u=>websiteSnapshot(await get(u),u));
    }
    return;
  }
  const websites=Array.from(new Set(urls.map(x=>new URL(x).hostname)));
  await Promise.all([...websites.map(async host=>{
    const candidates=urls.filter(x=>new URL(x).hostname===host);
    for(const {slug,query} of queries){
      const pattern=new RegExp(slug,'i');
      const matches=candidates.filter(u=>pattern.test(u)).sort((a,b)=>a.length-b.length).slice(0,10);
      for(const url of matches)await save(query,url,async u=>websiteSnapshot(await get(u),u));
    }
  }),(async()=>{
    for(const {query} of queries){
      try{
        const items=youtubeSearchRows(await get('https://www.youtube.com/results?hl=ru&search_query='+encodeURIComponent(query+' рецепт')));
        for(const row of items.slice(0,10))await save(query,'https://www.youtube.com/watch?v='+row.id+'&hl=ru',videoSnapshot);
      }catch(e){console.warn('youtube',e.message.slice(0,80));}
    }
  })()]);
  writeFileSync(join(dir,'found.json'),JSON.stringify(found,null,2));
  const pool=readdirSync(dest).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(readFileSync(join(dest,f),'utf8')));
  writeFileSync(join(dir,'shortlist.json'),JSON.stringify(shortlist(found,pool),null,2));
}
// Small initial review queue per platform, then reserves if an author or
// variant repeats. Selection alone never qualifies a card for publication.
export function shortlist(found,pool){
  const byUrl=new Map(pool.map(row=>[row.url,row]));
  const output={};
  for(const [query,urls] of Object.entries(found)){
    const rows=[...new Set(urls)].map(url=>byUrl.get(url)).filter(Boolean);
    const groups=Object.groupBy(rows,row=>new URL(row.url).hostname);
    output[query]={};
    for(const [host,list] of Object.entries(groups)){
      const ranked=list.map(row=>{
        const {reaction,reach}=audienceMetrics(row,pool);
        const rank=weighted({reaction,reach});
        return rank&&{url:row.url,title:row.title,author:row.author,score:rank.score};
      }).filter(Boolean).sort((a,b)=>b.score-a.score);
      output[query][host]={first:ranked.slice(0,2),reserve:ranked.slice(2)};
    }
  }
  return output;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, , dir, manifest]=process.argv;
  await collect(dir,JSON.parse(readFileSync(manifest,'utf8')));
}
