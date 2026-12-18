// Public, non-personal campaign parameters. Shared by the server, the
// consenting landing and the isolated counter. Never forward the input URL.
export const familyCampaign = Object.freeze({
  campaign:'ya-family-menu-202612',utm_source:'ya',utm_medium:'cpc',utm_campaign:'family_menu_search_202612'
});
export const familyAdsVersion='family-ads-20261218-v1';
export const familyCounter=114158743;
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
    ', familyCounter='+familyCounter+';\n'+familyClick.toString()+'\n';
}
