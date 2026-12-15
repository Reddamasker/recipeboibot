// Compare releases locally, without sending queries to any provider.
// Reports contain only aggregate counts and the approved names of recipe groups.
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {lookupPicks} from '../src/recipe-picks.js';

function population(phrases,previous,next){
  let impressions=0,priorHits=0,currentHits=0;
  const counts=new Map();
  for(const [kind,key,query,n] of phrases){
    if(kind!=='dish')continue;
    if(!Number.isSafeInteger(n)||n<0)throw Error('Invalid impressions');
    impressions+=n;
    if(!Object.hasOwn(previous.answers,key)&&!Object.hasOwn(next.answers,key))continue;
    const params=new URLSearchParams({q:query});
    const before=lookupPicks(params,previous),after=lookupPicks(params,next);
    if(before)priorHits+=n;
    if(after)currentHits+=n;
    if(before||after)counts.set(key,(counts.get(key)||0)+n);
  }
  return {impressions,priorHits,currentHits,counts};
}
const pct=(n,total)=>total?100*n/total:null;
const round=n=>n==null?null:Math.round(n*10000)/10000;
const share=(n,all)=>({covered:n,total:all,percent:round(pct(n,all))});
export function comparePicks(previous,next,oldPhrases,newPhrases){
  const baseline=population(oldPhrases,previous,previous);
  const current=population(newPhrases,previous,next);
  const oldRate=pct(baseline.priorHits,baseline.impressions);
  const sameCollection=pct(current.priorHits,current.impressions);
  const finalRate=pct(current.currentHits,current.impressions);
  const changes=[];
  for(const key of new Set([...Object.keys(previous.answers),...Object.keys(next.answers)])){
    const a=lookupPicks(new URLSearchParams({q:key}),previous);
    const b=lookupPicks(new URLSearchParams({q:key}),next);
    if(!a&&!b)continue;
    const first=a?.items[0],last=b?.items[0];
    const status=!a?'added':!b?'lost':first.id!==last.id?'leaderChanged':
      a.items.some((x,i)=>x.id!==b.items[i].id)?'orderChanged':
      a.items.some((x,i)=>x.score!==b.items[i].score)?'scoreChanged':null;
    if(status)changes.push({key,status,previous:first?.title??null,current:last?.title??null,
      impressions:current.counts.get(key)??0});
  }
  return {previous:share(baseline.priorHits,baseline.impressions),
    previousOnNewDemand:share(current.priorHits,current.impressions),
    current:share(current.currentHits,current.impressions),
    demandDeltaPoints:oldRate==null||sameCollection==null?null:round(sameCollection-oldRate),
    collectionDeltaPoints:sameCollection==null||finalRate==null?null:round(finalRate-sameCollection),
    changes:changes.sort((a,b)=>b.impressions-a.impressions||a.key.localeCompare(b.key,'ru'))};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [before,after,oldDir,newDir]=process.argv.slice(2);
  if(!newDir)throw Error('Specify previous and current release files, then previous and current Direct report directories');
  const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  console.log(JSON.stringify(comparePicks(read(before),read(after),read(join(oldDir,'phrases.json')),read(join(newDir,'phrases.json'))),null,2));
}
