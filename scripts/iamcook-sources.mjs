// Manual editorial import. Only public, dated counters go into the comparison pool.
// Ingredients and instructions stay in the local working directory until review.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {safeFetchText} from '../src/security.js';
import {shortlist} from '../scripts/recipe-sources.mjs';

const origin='https://www.iamcook.ru';
const allowUrl=u=>u.origin===origin&&!u.username&&!u.password&&/^\/(?:theme|showrecipe|showsubsection)\/[\w-]+$/.test(u.pathname)&&!u.search;
const read=async url=>(await safeFetchText(url,5_000_000,{allowUrl})).text;
const text=value=>String(value??'').replace(/<[^<>]*>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim();
const paragraphs=html=>Array.from((html||'').matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi),m=>text(m[1])).filter(Boolean);
export function iamcookSnapshot(html,url,date=new Date().toISOString().slice(0,10)){
  if(!allowUrl(new URL(url))||!/^\/showrecipe\/\d+$/.test(new URL(url).pathname))throw Error('invalid URL');
  const recipes=[];
  for(const m of html.matchAll(/<script\b[^>]*type=['"]application\/ld\+json['"][^>]*>([\s\S]*?)<\/script>/gi)){
    try{const row=JSON.parse(m[1]);if(row['@type']==='Recipe')recipes.push(row)}catch{}
  }
  if(recipes.length!==1)throw Error('ambiguous recipe');
  const r=recipes[0],a=r.aggregateRating;
  const votes=Number(a?.ratingCount),rating=Number(a?.ratingValue);
  if(!Number.isSafeInteger(votes)||votes<1||!(rating>0&&rating<=5)||Number(a.bestRating??5)!==5)throw Error('no rating');
  const author=text(html.match(/class="authorinfo"[\s\S]{1,600}?class="ailink">\s*<a [^>]+>([^<]+)<\/a>/i)?.[1]);
  const ingredients=paragraphs(html.match(/class="ilist">([\s\S]*?)<\/div>/i)?.[1]);
  const block=html.match(/class="instructions">([\s\S]*?)(?=<div class="(?:recipehint|photo result-photo)|<h2|<hr\b)/i)?.[1];
  const steps=paragraphs(block);
  if(!author||!text(r.name)||ingredients.length<2||steps.length<2)throw Error('missing author, ingredients or steps');
  return {url,title:text(r.name),author,date,rating,votes,published:r.datePublished?.slice(0,10),servings:r.recipeYield,time:r.totalTime,
    image:[r.image].flat().map(x=>x?.url||x).find(x=>typeof x==='string'&&x.startsWith('https://')),ingredients,steps};
}
const topics=['khachapuri','khachapuri','cakes-sharlotka','milk-pancakes','/showsubsection/syrniki','draniki','salat-vinegret','sauerkraut','/showsubsection/borsch','olive','cinnabon','pancake','minipancakes-kefir','saltwort','salat-seledka','/showsubsection/pizza','carbonara-paste','soup-rassolnik','lazy-cabbage-rolls','/showsubsection/pancakes'];
const names=['хачапури по-аджарски','хачапури','шарлотка с яблоками','блины на молоке','сырники из творога','драники','винегрет','квашеная капуста','борщ','оливье','синнабоны','панкейки','оладьи на кефире','солянка','селёдка под шубой','пицца','карбонара','рассольник','ленивые голубцы','блины'];
export async function collectIamcook(dir,refresh=false){
  const dest=join(dir,'snapshots');mkdirSync(dest,{recursive:true});
  const found={},pool=new Map(),pages=new Map();
  for(const [i,name] of names.entries()){
    const topic=topics[i],page=origin+(topic.startsWith('/')?topic:'/theme/'+topic);
    try{
      if(!pages.has(page))pages.set(page,await read(page));
      const links=Array.from(pages.get(page).matchAll(/href="(\/showrecipe\/\d+)"[^>]*>([^<>]+)<\/a>/gi),m=>[origin+m[1],text(m[2])])
        .filter(([,label])=>label&&!label.includes('Посмотреть')&&(i!==0||/аджар/iu.test(label)));
      found[name]=[...new Set(links.map(([url])=>url))].slice(0,10);
      for(const url of found[name]){
        const file=join(dest,createHash('sha256').update(url).digest('hex')+'.json');
        if(pool.has(url))continue;
        if(!refresh&&existsSync(file)){pool.set(url,JSON.parse(readFileSync(file,'utf8')));continue}
        try{
          const row=iamcookSnapshot(await read(url),url);pool.set(url,row);
          writeFileSync(file,JSON.stringify(row));
        }catch(e){console.warn(url,e.message.slice(0,60))}
        await wait(550);
      }
      console.log(name,found[name].length,found[name].filter(x=>pool.has(x)).length);
    }catch(e){console.warn(page,e.message.slice(0,60))}
  }
  writeFileSync(join(dir,'iamcook-shortlist.json'),JSON.stringify(shortlist(found,[...pool.values()]),null,2));
  console.log('unique',pool.size);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  if(!process.argv[2])throw Error('Specify a private working directory');
  await collectIamcook(process.argv[2],process.argv.includes('--refresh'));
}
