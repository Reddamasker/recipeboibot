// Public, non-personal campaign parameters. Shared by the server, the
// consenting landing and the isolated counter. Never forward the input URL.
export const familyCampaign = Object.freeze({
  campaign:'ya-family-menu-202612',utm_source:'ya',utm_medium:'cpc',utm_campaign:'family_menu_search_202612'
});
export const familyAdsVersion='family-ads-20261218-v1';
export const familyBehaviorVersion='family-public-20261221-v2';
export const familyFunnelVersion='family-funnel-20261221-v1';
// Starts from a recognised campaign are measurements, never a visitor's consent.
export const familyDirectVersion='family-direct-20261231-v1';
export const familyCounter=114158743;
export const familySearchId='717740041';
export const familyEditions=Object.freeze({
  budget:'1930174373516323420',list:'1930174373516323421'
});
// A public link variant, shared by every reader of that offer. Never read a click ID here.
export function familyEdition(params) {
  const expected={...familyCampaign,campaign_id:familySearchId};
  if(params.has('return') || params.has('failed') ||
    Object.entries(expected).some(([k,v])=>params.getAll(k).length!==1 || params.get(k)!==v))return;
  const ads=params.getAll('ad_id');
  if(ads.length===0)return 'campaign';
  if(ads.length!==1 || !/^[1-9][0-9]{0,19}$/.test(ads[0]))return;
  return Object.keys(familyEditions).find(k=>familyEditions[k]===ads[0]) || 'campaign';
}
export function familyEditionScript() {
  return 'const familyCampaign='+JSON.stringify(familyCampaign)+', familySearchId='+JSON.stringify(familySearchId)+
    ', familyEditions='+JSON.stringify(familyEditions)+';\n'+familyEdition.toString()+'\n';
}
export function familyClick(params) {
  const number=(key,pattern)=>{
    const value=params.get(key);
    return params.getAll(key).length===1 && pattern.test(value) ? value : null;
  };
  if(params.has('return') || params.has('failed') ||
    Object.entries(familyCampaign).some(([key,value])=>params.getAll(key).length!==1 || params.get(key)!==value))return null;
  const yclid=number('yclid',/^[1-9][0-9]{0,127}$/);
  const campaign_id=number('campaign_id',/^[1-9][0-9]{0,19}$/);
  const ad_id=number('ad_id',/^[1-9][0-9]{0,19}$/);
  if(!yclid || !campaign_id || (params.has('ad_id')&&!ad_id))return null;
  return {...familyCampaign,campaign_id,...(ad_id?{ad_id}:{}),yclid};
}
export function familyAdsConstants(){
  return 'const familyCampaign='+JSON.stringify(familyCampaign)+', familyAdsVersion='+JSON.stringify(familyAdsVersion)+
    ', familyBehaviorVersion='+JSON.stringify(familyBehaviorVersion)+', familyFunnelVersion='+JSON.stringify(familyFunnelVersion)+', familyDirectVersion='+JSON.stringify(familyDirectVersion)+', familyCounter='+familyCounter+';\n'+familyClick.toString()+'\n';
}
