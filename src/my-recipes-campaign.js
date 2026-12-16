import { config } from './config.js';

export const collectionAd = Object.freeze({
  slug: 'ya-my-recipes-202612', id: 717607138, since: '2026-12-16',
  name: 'Мои рецепты · Директ № 717607138'
});

// The landing and the map keep the original pair even when the messenger
// receives the generic site-landing payload. No first-touch rows are rewritten.
export const collectionVisit = `COALESCE(json_extract(v.tags_json,'$.campaign')='${collectionAd.slug}'
  AND json_extract(v.tags_json,'$.campaign_id')='${collectionAd.id}',0)`;

// Read-only Direct totals, independent of dashboard and MAX availability.
// Share a single request across tabs. Never replace an unavailable total with 0.
export function collectionStatsReader({transport=fetch, token=config.yandexDirectToken, login=config.yandexDirectLogin}={}) {
  let last, next=0, pending;
  return async function stats() {
    if (!token) return null;
    if (pending) return pending;
    if (Date.now()<next) return last ?? null;
    pending=(async()=>{
      try {
        const response=await transport('https://api.direct.yandex.com/json/v501/campaigns',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
          headers:{Authorization:'Bearer '+token,...(login?{'Client-Login':login}:{}),'Content-Type':'application/json; charset=utf-8','Accept-Language':'ru'},
          body:JSON.stringify({method:'get',params:{SelectionCriteria:{Ids:[collectionAd.id]},FieldNames:['Id','Statistics']}})
        });
        if(!response.ok) throw Error();
        const rows=(await response.json()).result?.Campaigns;
        const {Clicks,Impressions}=rows?.[0]?.Statistics ?? {};
        if(rows?.length!==1 || rows[0].Id!==collectionAd.id || ![Clicks,Impressions].every(n=>Number.isSafeInteger(n)&&n>=0)) throw Error();
        last={clicks:Clicks,impressions:Impressions,syncedAt:new Date().toISOString(),stale:false};
      } catch {
        if(last)last={...last,stale:true};
      }
      next=Date.now()+60000;
      return last ?? null;
    })();
    try {return await pending;} finally {pending=null;}
  };
}
export const collectionStats=collectionStatsReader();
