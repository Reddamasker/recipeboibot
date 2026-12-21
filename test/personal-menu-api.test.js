import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

const file = `data/workspace-api-${randomUUID()}.sqlite`;
const platform = process.env.WORKSPACE_TEST_PLATFORM === 'max' ? 'max' : 'telegram';
Object.assign(process.env, { DATABASE_PATH: file, BOT_PLATFORM: platform, TEST_CONTOUR: 'true',
  TELEGRAM_BOT_TOKEN: 'workspace-api-local-only', TELEGRAM_POLLING: 'false', BILLING_REQUIRED: 'false',
  MAX_BOT_TOKEN: 'workspace-max-api-local-only',
  APP_URL: 'https://test-recipes.example.test',
  DINNER_LLM_ENABLED: 'false', DINNER_IMAGES_ENABLED: 'false', OPENAI_API_KEY: 'disabled', OPENAI_HTTPS_PROXY: '',
  OPENAI_TEXT_MODEL: 'fixture-only', DINNER_TEXT_MODEL: 'fixture-only' });
const { db, upsertTelegramUser, allowUser, getRecipe, deleteUserData } = await import('../src/db.js');
const { createServer } = await import('../src/server.js');
const { makeTelegramInitData } = await import('../src/security.js');
const { grantSubscription } = await import('../src/subscriptions.js');
let server, base, serial = 719300000;
function account() {
  const telegram = { id: serial++, first_name: 'Workspace API fixture' };
  const user = upsertTelegramUser(platform === 'max' ? { ...telegram, id: `max:${telegram.id}` } : telegram); allowUser(user.id);
  const token = platform === 'max' ? process.env.MAX_BOT_TOKEN : process.env.TELEGRAM_BOT_TOKEN;
  return { user, authorization: `${platform === 'max' ? 'mxa' : 'tma'} ${makeTelegramInitData(telegram, token)}` };
}
async function request(who, body, expected = 200) {
  const response = await fetch(base + '/api/workspace', { method: body ? 'POST' : 'GET',
    headers: { ...(who ? { authorization: who.authorization } : {}), 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const value = await response.json();
  assert.equal(response.status, expected, JSON.stringify(value)); return value;
}
const command = (expectedVersion, action, fields = {}) => ({ operationId: randomUUID(), expectedVersion, action, ...fields });
test.before(async () => {
  server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  await new Promise(resolve => server.close(resolve)); db.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
});

test('saving a family dish reuses its card and private scheduled recipes respect account and catalogue access',async()=>{
  const a=account(),b=account();
  const add=command(0,'collections.saveCatalog',{catalogId:'weekdish-0'});
  if(platform!=='telegram'){await request(a,add,404);return;}
  const first=await request(a,add),id=first.operation.result.recipeId;
  assert.equal((await request(a,add)).operation.result.recipeId,id);
  const pin=await request(a,command(first.version,'collections.updateCard',{recipeId:id,pinned:true,notes:'Проверка'}));
  const next=await request(a,command(pin.version,'collections.saveCatalog',{catalogId:'weekdish-0'}));
  assert.equal(next.operation.result.recipeId,id);
  assert.equal(next.recipeCards[id].pinned,true);
  assert.equal(getRecipe(a.user.id,id).notes,'Проверка');
  assert.equal(getRecipe(b.user.id,id),null);
  await request(a,command(next.version,'collections.saveCatalog',{catalogId:'weekdish-20000'}),404);
  const url=base+'/api/workspace/menu-weeks';
  const read=who=>fetch(url,{headers:{authorization:who.authorization}}).then(r=>r.json());
  const write=(who,pick)=>fetch(url,{method:'POST',headers:{authorization:who.authorization,'content-type':'application/json'},
    body:JSON.stringify({scope:'demo',version:0,value:{week:Date.UTC(2026,11,21),checked:['9-0-cream20-1','1-1-other_235-1'],adults:2,kids:1,
      state:{...FamilyMenuEngine.fresh(),sourceMode:'mix',picks:{'0-0':pick}}}})});
  assert.equal((await write(b,id)).status,400);
  assert.equal((await write(a,id)).status,200);
  assert.equal((await read(a)).weeks[0].value.state.picks['0-0'],id);
  assert.equal((await read(b)).catalog,undefined);
  assert.equal((await write(b,'seed:chicken-rice')).status,400);
  grantSubscription(b.user.id,'subscription',new Date(Date.now()+86400000).toISOString());
  const list=(await read(b)).catalog;
  assert.ok(list.length>0&&list.every(row=>row.id.startsWith('seed:')));
  assert.equal((await write(b,list[0].id)).status,200);
  const search=await fetch(base+'/api/workspace/menu-product-search',{method:'POST',headers:{authorization:a.authorization,'content-type':'application/json'},body:JSON.stringify({q:'https://example.test/'})});
  assert.equal(search.status,400);
});

test('week edits are private, versioned and isolated from real access and from personal plans',async()=>{
  const a=account(),b=account();
  const url=base+'/api/workspace/menu-weeks';
  async function send(who,body,expected=200){
    const res=await fetch(url,{headers:{...(who?{authorization:who.authorization}:{}),'content-type':'application/json'},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    assert.equal(res.status,expected);return res.json();
  }
  await send(null,null,401);
  const personal=platform==='max';
  const scope=personal?'personal':'demo';
  assert.deepEqual(await send(a),{access:null,scope,prices:null,weeks:[],...(personal?{priceRub:200}:{})});
  const state=FamilyMenuEngine.fresh(),week=Date.UTC(2026,11,21);
  const value={state,week,checked:['0-1-m-1'],adults:2,kids:1};
  const command={version:0,scope,value};
  if(personal){
    await send(a,command,403);
    await send(a,{...command,scope:'demo'},409);
    state.manualOnly=true;
  }
  assert.deepEqual(await send(a,command),{version:1});
  assert.deepEqual(await send(a,command),{version:1});
  assert.deepEqual((await send(b)).weeks,[]);
  assert.equal((await send(a)).weeks[0].value.week,week);
  const changed={...value,checked:[]};
  await send(a,{...command,value:changed},409);
  await send(a,{...command,scope:randomUUID()},409);
  await send(a,{...command,value:{...value,checked:['wrong-key']}},400);
  await send(a,{...command,value:{...value,week:week+86400000}},400);
  await send(a,{...command,value:{...value,state:{...state,plan:[]}}},400);
  const second=await send(a,{...command,version:1,value:changed});
  assert.equal(second.version,2);
  await send(a,{...command,value:{...value,week:week+604800000}});
  assert.equal((await send(a)).weeks.length,2);
  assert.deepEqual((await request(a)).plan,[]);
  deleteUserData(a.user.id);
  assert.equal(db.prepare('SELECT count(*) n FROM menu_week_edits WHERE user_id=?').get(a.user.id).n,0);
});
