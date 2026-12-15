// Read-only Yandex Direct export. One pair of reports per run, never append.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
const [, , target, credentials='data/yandex-direct-private.json']=process.argv;
if(!target||existsSync(join(target,'queries.tsv')))throw Error('Use a new private data directory for each report');
const {token,login}=JSON.parse(readFileSync(credentials,'utf8'));
async function request(action,params){
  const report=action==='reports';
  const headers={Authorization:'Bearer '+token,'Client-Login':login,'Content-Type':'application/json','Accept-Language':'ru'};
  if(report)Object.assign(headers,{processingMode:'auto',skipReportHeader:'true',skipColumnHeader:'false',skipReportSummary:'true'});
  for(let i=0;i<36;i++){
    const r=await fetch('https://api.direct.yandex.com/json/v501/'+action,{method:'POST',headers,body:JSON.stringify(report?{params}:{method:'get',params}),signal:AbortSignal.timeout(90000)});
    if([201,202].includes(r.status)){await sleep(Math.max(1500,(+r.headers.get('retryIn')||5)*1000));continue;}
    if(!r.ok)throw Error('Direct report failed: HTTP '+r.status);
    const text=await r.text();
    if(report&&!text.startsWith(params.FieldNames.join('\t')))throw Error('Unexpected report format');
    return report?text:JSON.parse(text).result;
  }
  throw Error('Report still processing');
}
const {Campaigns}=await request('campaigns',{SelectionCriteria:{},FieldNames:['Id','Name','StartDate','EndDate','State']});
const campaigns=Campaigns.filter(c=>/^(?:твои )?рецепты\s*\|/iu.test(c.Name));
if(!campaigns.length)throw Error('Verify campaign selection');
const DateFrom=campaigns.map(x=>x.StartDate).sort()[0];
const DateTo=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
const Filter=[{Field:'CampaignId',Operator:'IN',Values:campaigns.map(c=>String(c.Id))}];
mkdirSync(target,{recursive:true});
writeFileSync(join(target,'campaigns.json'),JSON.stringify({DateFrom,DateTo,campaigns},null,2));
console.log({DateFrom,DateTo,selected:campaigns.length,excluded:Campaigns.length-campaigns.length});
for(const [file,ReportType,field] of [['totals','CUSTOM_REPORT','AdNetworkType'],['queries','SEARCH_QUERY_PERFORMANCE_REPORT','Query']]){
  const body=await request('reports',{SelectionCriteria:{DateFrom,DateTo,Filter},FieldNames:['CampaignId',field,'Impressions','Clicks'],
    ReportName:'dish-demand-'+file+'-'+Date.now(),ReportType,DateRangeType:'CUSTOM_DATE',Format:'TSV',IncludeVAT:'YES'});
  writeFileSync(join(target,file+'.tsv'),body);
}
