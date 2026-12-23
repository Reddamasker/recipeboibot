import {test} from 'node:test';
import assert from 'node:assert/strict';
import {dashboardSupport,validMaxSupport} from '../src/support-report.js';

const now=Date.parse('2026-12-24T05:30:00Z'), since=new Date(now-300000).toISOString();
const sample={open:1,submit:1,saved:1,repeat:0,error:0,status:2,week_request:0,week_sent:0,week_denied:0,week_error:0,avgMs:0};
const good={since,channels:{max:sample}};
const origin='https://recipeboibot-max.89-223-123-75.sslip.io',token='x'.repeat(48);
test('MAX bridge only accepts known aggregate fields, never misstates an unavailable queue as zero',async()=>{
  assert.ok(validMaxSupport(good));
  for(const input of [null,{...good,message:'text'},{...good,channels:{max:{...sample,reply:'text'}}},
    {...good,channels:{max:{...sample,open:-1}}},{...good,since:'yesterday'},{...good,channels:{max:{...sample,avgMs:86400001}}}]) {
    assert.ok(!validMaxSupport(input));
    const stats=await dashboardSupport(null,new URLSearchParams('platform=max'),{now,origin,token,transport:async()=>Response.json(input)});
    assert.deepEqual(stats,{max:null});
  }
});
test('dates cross the bridge without customer data, source filters isolate platforms',async()=>{
  const readLocal=()=>({since,channels:{site:sample,telegram:sample}});
  let calls=0;
  const transport=async(url,settings)=>{
    calls++;
    assert.equal(settings.redirect,'error');
    assert.equal(settings.headers.authorization,'Bearer '+token);
    assert.equal(url,origin+'/api/internal/support-stats?period=custom&from=2026-12-24&to=2026-12-24');
    return Response.json(good);
  };
  for(const platform of ['telegram','all','max']) {
    const stats=await dashboardSupport(null,new URLSearchParams('period=today&platform='+platform),{now,origin,token,readLocal,transport});
    assert.deepEqual(Object.keys(stats),platform==='all'?['telegram','site','max']:[platform]);
    for(const row of Object.values(stats))assert.deepEqual(row,{since,...sample});
  }
  assert.equal(calls,2);
});
