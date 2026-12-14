import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { db, getRecipe, updateJob } from './db.js';
import { config } from './config.js';
import { normalizeSourceUrl, sourceKeyForText } from './importer.js';
import { isNetworkError } from './import-error-message.js';
import { discardImportFailure } from './import-failures.js';
import { recordProduct } from './product-analytics.js';
import { photoSourceKey } from './photo-sources.js';
import { youtubePlaylist } from './youtube.js';
import { recoverFirstRecipeImport } from './subscriptions.js';
import { importAttemptContext } from './import-attempt-context.js';
import { log } from './log.js';

const hash = input => createHash('sha256').update(input).digest('hex');
const backoff = [30_000, 120_000, 600_000, 3_600_000];
const day = 86400_000;
const terminal = status => ['ready','failed','interrupted'].includes(status);
const read = id => db.prepare('SELECT j.*,q.material,q.expires,q.cycle,q.attempts,q.budget,q.started,q.running,q.flow_id FROM import_jobs j LEFT JOIN import_queue q ON q.job_id=j.id WHERE j.id=?').get(id);
const sourceLost = () => Object.assign(new Error('Исходный материал больше недоступен.'), {code:'IMPORT_SOURCE_GONE',status:410});
export { sourceLost };
function transaction(fn) {
  if(db.isTransaction)return fn();
  db.exec('BEGIN IMMEDIATE');
  try { const result = fn(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}

let secret;
function materialKey() {
  if (!secret) {
    const file = config.databasePath + '.import-key';
    try { secret = readFileSync(file); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      try { writeFileSync(file,randomBytes(32),{ flag:'wx',mode:0o600 }); }
      catch (race) { if (race.code !== 'EEXIST') throw race; }
      secret = readFileSync(file);
    }
  }
  return secret;
}
function seal(id, source) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm',materialKey(),iv);
  cipher.setAAD(Buffer.from(id));
  const body = Buffer.concat([cipher.update(JSON.stringify(source),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]);
}
function open(job) {
  if (!job.material || job.expires && job.expires <= Date.now()) throw sourceLost();
  const data = Buffer.from(job.material), cipher = createDecipheriv('aes-256-gcm',materialKey(),data.subarray(0,12));
  cipher.setAAD(Buffer.from(job.id)); cipher.setAuthTag(data.subarray(12,28));
  try { return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)),cipher.final()])); }
  catch { throw sourceLost(); }
}
// Remember only the digest of a short link, so repeated deliveries reuse its resolved job.
db.exec(`CREATE TABLE IF NOT EXISTS import_aliases(
 user_id TEXT NOT NULL,alias TEXT NOT NULL,job_id TEXT NOT NULL REFERENCES import_jobs(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id,alias))`);
function identity(source) {
  if (source.url) {
    const parsed=URL.canParse(source.url)?new URL(source.url):null;
    if(['instagram.com','www.instagram.com'].includes(parsed?.hostname) && parsed.pathname.startsWith('/share/'))return {key:'share:'+hash(parsed.pathname),label:'Instagram',url:null};
    const playlist = youtubePlaylist(source.url);
    if (playlist) return {key:'playlist:'+playlist.id,label:'Плейлист YouTube',url:playlist.url};
    try {
      const normalized = normalizeSourceUrl(source.url);
      return {key:normalized.sourceKey,label:normalized.label,url:normalized.url};
    } catch { return {key:'link:'+hash(source.url),label:'Ссылка',url:null}; }
  }
  if (source.voice)return {key:source.sourceKey,label:'Голосовой рецепт'};
  if (source.parts || source.photos) {
    const names = source.parts?.map(p=>p.key);
    const key = names ? names.length === 1 ? config.botPlatform+'-photo:'+names[0] : 'album:'+hash(JSON.stringify(names))
      : photoSourceKey(source.photos.map(p=>({buffer:Buffer.from(p.value,'base64'),mime:p.mime})));
    return {key,label:'Фото рецепта'};
  }
  return {key:source.sourceKey || sourceKeyForText(source.text,source.kind),label:source.kind==='audio'?'Голосовой рецепт':'Текстовый рецепт'};
}
export function retainMaterial(job,source) {
  db.prepare('UPDATE import_queue SET material=? WHERE job_id=? AND running=1').run(seal(job.id,source),job.id);
}
function enqueueNotice(id,stage,cycle) {
  db.prepare('INSERT OR IGNORE INTO import_notices(origin,stage,cycle) VALUES(?,?,?)').run(id,stage,cycle);
}
function attachQueue(job,source,options={}) {
  db.prepare('INSERT INTO import_queue(job_id,material,budget,started) VALUES(?,?,?,?)')
    .run(job.id,seal(job.id,source),options.budget ?? 5,Date.now());
}
export function enqueueImport(userId, source, origin=null, clientFlow=null) {
  const {key:inputKey,label,url} = identity(source);
  const event = origin && hash(JSON.stringify([userId,origin.chat,origin.event || origin.mid,inputKey]));
  return transaction(() => {
    const previous = event && db.prepare('SELECT job_id FROM import_origins WHERE id=?').get(event);
    if (previous) return {id:previous.job_id,duplicate:true};
    const alias=db.prepare('SELECT j.source_key FROM import_aliases a JOIN import_jobs j ON j.id=a.job_id WHERE a.user_id=? AND a.alias=?').get(userId,inputKey);
    const key=alias?.source_key || inputKey;
    let job = db.prepare('SELECT * FROM import_jobs WHERE user_id=? AND source_key=?').get(userId,key);
    const existing = db.prepare('SELECT id FROM recipes WHERE user_id=? AND source_key=?').get(userId,key);
    if (!job) {
      const at = new Date().toISOString(), id=randomUUID();
      db.prepare(`INSERT INTO import_jobs(id,user_id,source_key,source_type,source_url,label,image_count,status,recipe_id,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,userId,key,source.kind,url || null,label,source.parts?.length || source.photos?.length || null,existing?'ready':'queued',existing?.id || null,at,at);
      job=read(id);
    }
    if (existing) {
      db.prepare("UPDATE recipes SET status='ready' WHERE id=? AND status='archived'").run(existing.id);
      updateJob(job.id,'ready',{recipeId:existing.id}); job.status='ready';
    } else if (!db.prepare('SELECT 1 FROM import_queue WHERE job_id=?').get(job.id) && ['failed','interrupted','queued'].includes(job.status)) {
      attachQueue(job,source); updateJob(job.id,'queued'); job.status='queued';
    }
    if(job.status==='queued' && clientFlow)db.prepare('UPDATE import_queue SET flow_id=COALESCE(flow_id,?) WHERE job_id=?').run(clientFlow,job.id);
    if (job.status==='queued' && !clientFlow)recordProduct(userId,'step_submit',{id:'import-submit-'+job.id+'-0',step:'import',flowId:job.id});
    if (event) {
      db.prepare('INSERT INTO import_origins VALUES(?,?,?,?,?,?,?)').run(event,job.id,String(origin.chat),String(origin.mid || ''),Number(Boolean(origin.groupMode)),Number(Boolean(existing)),Number(Boolean(origin.onboarding)));
      if(existing) {
        const flow=randomUUID();
        recordProduct(userId,'step_submit',{id:'existing-submit-'+event,step:'import',flowId:flow});
        recordProduct(userId,'operation_finished',{id:'existing-done-'+event,step:'import',flowId:flow,durationMs:0,detail:{status:200}});
      }
      if(!origin.silent || terminal(job.status))enqueueNotice(event,terminal(job.status)?'result':'ack',read(job.id).cycle || 0);
    }
    return {id:job.id,status:job.status,recipe:existing && getRecipe(userId,existing.id)};
  });
}
export function acceptChatImports(userId,sources,origin,afterAccept) {
  transaction(()=>{
    let added=false;
    for(const source of sources) {
      if(!enqueueImport(userId,source,origin).duplicate)added=true;
    }
    if(added)afterAccept?.();
  });
}
function noteResult(job,status,at) {
  const cycle=job.cycle || 0;
  recordProduct(job.user_id,'operation_finished',{id:'import-result-'+job.id+'-'+cycle,step:'import',flowId:job.flow_id || job.id,durationMs:Math.min(day,Math.max(0,at-job.started)),detail:{status,...(job.image_count?{photoCount:job.image_count}:{})}});
}
function finish(job,status,code,at) {
  if (status!=='ready') updateJob(job.id,'failed',{errorCode:code});
  const drop=status==='ready'||code==='IMPORT_SOURCE_GONE';
  db.prepare('UPDATE import_queue SET running=0,due=9007199254740991,material=CASE WHEN ? THEN NULL ELSE material END WHERE job_id=?').run(Number(drop),job.id);
  db.prepare("INSERT OR IGNORE INTO import_notices(origin,stage,cycle) SELECT id,'result',? FROM import_origins WHERE job_id=? AND chat IS NOT NULL").run(job.cycle,job.id);
}
export function transientImport(error) {
  const status=Number(error.providerStatus || error.telegramStatus || error.status);
  if (['provider_refusal','content_filter','invalid_api_key'].includes(error.errorCode))return false;
  if (['RECIPE_NOT_FOUND','RECIPE_EXTRACTION_INCOMPLETE','IMPORT_SOURCE_GONE','provider_refusal','SOURCE_TOO_SHORT'].includes(error.code)) return false;
  return isNetworkError(error) || error.name==='TimeoutError' || [408,409,425,429].includes(status) || status>=500 ||
    /TIMEOUT|QUEUE_FULL|WORKER_UNAVAILABLE|SOCIAL_VIDEO_UNAVAILABLE/.test(error.code || '');
}
function failAttempt(job,error,at) {
  if (job.attempts < job.budget && transientImport(error)) {
    const delay=Math.max(backoff[Math.min(job.attempts-1,3)],Number(error.retryAfter || 0)*1000 || 0);
    db.prepare('UPDATE import_queue SET running=0,due=? WHERE job_id=?').run(at+delay,job.id);
    updateJob(job.id,'retry_wait');
  } else {
    finish(job,'failed',error.code || 'IMPORT_FAILED',at);
    noteResult(job,Number(error.status)||500,at);
  }
}
export function recoverImportQueue(at=Date.now()) {
  transaction(()=>{
    for(const {job_id} of db.prepare('SELECT job_id FROM import_queue WHERE running=1').all()) {
      const job=read(job_id);
      const saved=job.recipe_id || db.prepare('SELECT id FROM recipes WHERE user_id=? AND source_key=?').get(job.user_id,job.source_key)?.id;
      recoverFirstRecipeImport(job.user_id,job.source_type==='url'?'import-url:'+job.source_key:'import:'+job.source_key,saved);
      if(saved || job.status==='ready') {
        updateJob(job.id,'ready',{recipeId:saved});finish(job,'ready',null,at);noteResult(job,200,at);
      } else failAttempt(job,{code:'PROCESS_INTERRUPTED',status:503},at);
    }
    db.prepare("UPDATE import_notices SET state=CASE WHEN stage='ack' THEN 'uncertain' ELSE 'pending' END,due=? WHERE state='sending'").run(at+30_000);
  });
}
export function changeImport(userId,id,action,revision,clientFlow=null) {
  return transaction(()=>{
    const job=read(id);
    if(!job || job.user_id!==userId) return false;
    if(!['failed','interrupted'].includes(job.status) || job.running || Number(revision)!==(job.cycle || 0)) return false;
    if(action==='remove') {
      if(job.source_type==='text' && job.material) {
        let text;
        try {text=open(job).text;} catch { /* Material already unavailable. */ }
        if(text)discardImportFailure(userId,text);
      }
      db.prepare('DELETE FROM import_jobs WHERE id=?').run(id);return true;
    }
    if(action!=='retry')return false;
    if(job.attempts==null && job.source_type==='url' && /^https?:\/\//i.test(job.source_url || '')) attachQueue(job,{kind:'url',url:job.source_url},{budget:1});
    else if(!job.material || job.expires && job.expires<=Date.now())return false;
    db.prepare('UPDATE import_queue SET cycle=cycle+1,budget=attempts+1,due=0,flow_id=?,started=? WHERE job_id=?').run(clientFlow || randomUUID(),Date.now(),id);
    db.prepare("UPDATE import_notices SET state='obsolete' WHERE origin IN (SELECT id FROM import_origins WHERE job_id=?) AND state='pending'").run(id);
    if(!clientFlow)recordProduct(userId,'step_submit',{id:'import-submit-'+id+'-'+((job.cycle||0)+1),step:'import',flowId:read(id).flow_id});
    updateJob(id,'queued');return true;
  });
}
export async function runImportAttempt(processSource,at=Date.now()) {
  const job=transaction(()=>{
    const next=db.prepare(`SELECT q.job_id FROM import_queue q JOIN import_jobs j ON j.id=q.job_id
      WHERE j.status IN ('queued','retry_wait') AND q.running=0 AND q.attempts<q.budget AND q.due<=?
      AND NOT EXISTS(SELECT 1 FROM import_queue WHERE running=1)
      ORDER BY q.due,j.created_at LIMIT 1`).get(at);
    if(!next)return null;
    db.prepare('UPDATE import_queue SET running=1,attempts=attempts+1 WHERE job_id=?').run(next.job_id);
    updateJob(next.job_id,'fetching');return read(next.job_id);
  });
  if(!job)return false;
  try {
    const outcome=await importAttemptContext.run(job.id,()=>processSource(job,open(job)));
    if(outcome?.merged || !db.prepare('SELECT 1 FROM import_queue WHERE job_id=?').get(job.id))return true;
    if(!outcome?.recipe && !outcome?.playlist) throw Object.assign(new Error('Обработка продолжается.'),{status:409});
    transaction(()=>{ updateJob(job.id,'ready',{recipeId:outcome.recipe?.id});finish(job,'ready',null,at);noteResult(job,200,Date.now()); });
  } catch(error) { if(db.prepare('SELECT 1 FROM import_queue WHERE job_id=?').get(job.id))transaction(()=>failAttempt(job,error,Math.max(at,Date.now()))); }
  return true;
}
// Once a share link resolves, all its receipts follow the canonical recipe job.
export function bindResolvedSource(job,source) {
  if(job.source_key===source.sourceKey)return true;
  return transaction(()=>{
    const other=db.prepare('SELECT id FROM import_jobs WHERE user_id=? AND source_key=?').get(job.user_id,source.sourceKey);
    if(job.source_key)db.prepare('INSERT OR REPLACE INTO import_aliases VALUES(?,?,?)').run(job.user_id,job.source_key,other?.id || job.id);
    if(other) {
      const target=read(other.id);
      if(terminal(target.status))noteResult(job,target.status==='ready'?200:422,Date.now());
      else db.prepare("DELETE FROM product_events WHERE id=? AND user_id=?").run('import-submit-'+job.id+'-0',job.user_id);
      db.prepare('UPDATE import_origins SET job_id=?,existing_recipe=? WHERE job_id=?').run(other.id,Number(target.status==='ready'),job.id);
      if(terminal(target.status))db.prepare("INSERT OR IGNORE INTO import_notices(origin,stage,cycle) SELECT id,'result',? FROM import_origins WHERE job_id=? AND chat IS NOT NULL").run(target.cycle||0,other.id);
      db.prepare('DELETE FROM import_jobs WHERE id=?').run(job.id);
      return false;
    }
    db.prepare('UPDATE import_jobs SET source_key=?,source_url=?,label=? WHERE id=?').run(source.sourceKey,source.url,source.label,job.id);
    return true;
  });
}
export async function runImportNotice(deliver,at=Date.now()) {
  const item=transaction(()=>{
    const row=db.prepare(`SELECT n.*,o.chat,o.mid,o.group_mode,o.onboarding,o.existing_recipe,j.id,j.user_id,j.status,j.label,j.recipe_id,j.error_code,q.expires,q.material IS NOT NULL AS retryable
      FROM import_notices n JOIN import_origins o ON o.id=n.origin JOIN import_jobs j ON j.id=o.job_id LEFT JOIN import_queue q ON q.job_id=j.id
      WHERE n.state='pending' AND n.due<=? AND o.chat IS NOT NULL
      AND (n.stage='ack' OR NOT EXISTS(SELECT 1 FROM import_notices a WHERE a.origin=n.origin AND a.stage='ack' AND a.state IN ('pending','sending')))
      ORDER BY n.rowid LIMIT 1`).get(at);
    if(row)db.prepare("UPDATE import_notices SET state='sending',attempts=attempts+1 WHERE origin=? AND stage=? AND cycle=?").run(row.origin,row.stage,row.cycle);
    return row;
  });
  if(!item)return false;
  let state='sent',due=0;
  try { await deliver(item); }
  catch(error) {
    const status=Number(error.telegramStatus || error.status);
    const ambiguous=isNetworkError(error)||error.name==='TimeoutError'||error.reason==='network';
    if(item.stage==='ack' && ambiguous)state='uncertain';
    else if(item.attempts<4 && (ambiguous || status===429 || status>=500)) {
      state='pending';due=at+Math.max(backoff[Math.min(item.attempts,3)],Number(error.retryAfter||0)*1000||0);
    } else state='failed';
    log('warn','import_notice_failed',{stage:item.stage,status:status||null,attempt:item.attempts+1,state});
  }
  db.prepare('UPDATE import_notices SET state=?,due=? WHERE origin=? AND stage=? AND cycle=?').run(state,due,item.origin,item.stage,item.cycle);
  if(item.stage==='result' && item.status==='ready' && state!=='pending') db.prepare('UPDATE import_origins SET chat=NULL,mid=NULL WHERE id=?').run(item.origin);
  return true;
}
export function startImportWorker(processSource,deliver) {
  recoverImportQueue();
  let active=null,sending=null,lastClean=0;
  const tick=()=>{
    if(Date.now()-lastClean>60000) {
      db.prepare(`INSERT OR IGNORE INTO import_notices(origin,stage,cycle) SELECT o.id,'result',0 FROM import_origins o
        JOIN import_jobs j ON j.id=o.job_id LEFT JOIN import_queue q ON q.job_id=j.id
        WHERE o.chat IS NOT NULL AND q.job_id IS NULL AND j.status IN ('ready','failed','interrupted')`).run();
      db.prepare('UPDATE import_queue SET material=NULL WHERE expires<=? AND running=0 AND material IS NOT NULL').run(Date.now());
      lastClean=Date.now();
    }
    if(!active)active=runImportAttempt(processSource).catch(()=>log('error','import_queue_failed')).finally(()=>{active=null;});
    if(!sending)sending=runImportNotice(deliver).catch(()=>log('error','import_notice_queue_failed')).finally(()=>{sending=null;});
  };
  const timer=setInterval(tick,250);timer.unref();tick();
  return {stop(){clearInterval(timer);return Promise.all([active,sending]);}};
}
