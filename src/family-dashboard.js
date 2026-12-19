import { familyCampaign, familyEditions, familySearchId } from './family-web/direct.mjs';
import { parseSpend, spendReader } from './offer-comparison.js';

export const familyAd={slug:familyCampaign.campaign,name:'Семейное меню · Директ № '+familySearchId};
export function familySpendReader(options={}) {
  return spendReader({...options,campaignId:familySearchId,parse:text=>{
    const rows=parseSpend(text,Object.values(familyEditions),true);
    const all={impressions:0,clicks:0,kopecks:0};
    for(const row of Object.values(rows))for(const key of Object.keys(all)){
      all[key]+=row[key];
      if(!Number.isSafeInteger(all[key]))throw Error('Invalid Direct totals');
    }
    return {all,budget:rows[familyEditions.budget],list:rows[familyEditions.list],at:new Date().toISOString()};
  }});
}
export const familySpend=familySpendReader();
