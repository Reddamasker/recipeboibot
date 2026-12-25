// Fixed read-only commands for each contour. No passthrough of user-provided
// shell arguments, remote diagnostics or raw database fields to the report.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join,resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSupportInbox } from '../src/support-inbox.js';

const names={telegram:'Telegram',site:'Сайт',max:'MAX'};
const categories={paid_no_access:'Оплачено, нет доступа',menu_unavailable:'Меню не открывается',other:'Другое'};
const date=value=>new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});
const safeCount=n=>Number.isSafeInteger(n)&&n>=0;

export function mergedSupportQueue(primary,max,now=Date.now()) {
  const rows=[],channels={};
  for (const [platform,name] of Object.entries(names)) {
    const input=(platform==='max'?max:primary)?.[platform];
    if (!input || !Array.isArray(input.rows) || input.rows.length>200 || !safeCount(input.total) ||
        input.rows.length!==Math.min(input.total,200) || typeof input.stale!=='boolean' || typeof input.routeReady!=='boolean' ||
        input.rows.some(r=>!r || typeof r.number!=='string' || typeof r.category!=='string' || !/^[0-9A-F]{10}$/.test(r.number) || !Object.hasOwn(categories,r.category) ||
          !['open','answered'].includes(r.state) || ![0,1,2].includes(r.priority) || !safeCount(r.dueAt) || r.dueAt>8640000000000000 ||
          [r.assigned,r.drafted,r.checkHistory].some(value=>![0,1].includes(value)))) {
      channels[platform]=null; continue;
    }
    channels[platform]={total:input.total,shown:input.rows.length,stale:input.stale,routeReady:input.routeReady};
    for (const row of input.rows) rows.push({platform,name,number:row.number,priority:row.priority,category:categories[row.category],
      status:row.checkHistory?'Сверить историю':row.state==='answered'?'Ждём подтверждения':row.drafted?'Черновик готов':'Нужен ответ',
      assigned:!!row.assigned,dueAt:row.dueAt,overdue:now>=row.dueAt});
  }
  rows.sort((a,b)=>a.priority-b.priority || a.dueAt-b.dueAt);
  const network={};
  const age=now-Date.parse(primary?.network?.checkedAt);
  for(const name of ['Вход в MAX','MAX через Москву','MAX через Петербург']){
    const data=primary?.network?.targets?.[name];
    network[name]=age>=0&&age<=300000&&data&&safeCount(data.sampled)&&data.sampled>0&&
      safeCount(data.down)&&data.down<=data.sampled&&safeCount(data.unknown)
      ? {sampled:data.sampled,down:data.down,unknown:data.unknown} : null;
  }
  return { channels,rows,network };
}

function remote() {
  const options=['-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=8'];
  const identity=process.env.SUPPORT_READER_IDENTITY || process.env.DEPLOY_IDENTITY || join(homedir(),'.ssh','recipeboibot_ed25519');
  if (existsSync(identity)) options.push('-i',identity);
  const target=process.env.SUPPORT_READER_TARGET || 'root@89.223.123.75';
  if (!/^[\w.]+@[a-zA-Z0-9.-]+$/.test(target)) throw Error();
  const cmd=['recipeboibot','recipeboibot-max'].map(container=>
    'timeout 6 docker exec '+container+' node src/support-inbox.js 2>/dev/null; echo ---').join('; ');
  const result=spawnSync('ssh',[...options,target,cmd],{encoding:'utf8',timeout:25000,maxBuffer:600000});
  const outputs=(result.stdout||'').split('---');
  return [0,1].map(i=>{try {return JSON.parse(outputs[i]);} catch {return null;}});
}

function show({channels,rows,network}) {
  for(const [name,stats] of Object.entries(network)){
    console.log(name+(stats ? ' — со сбоем '+stats.down+' из '+stats.sampled+' проверенных точек, без свежих данных '+stats.unknown : ' — нет свежих данных'));
  }
  for (const [id,label] of Object.entries(names)) {
    const data=channels[id];
    if (!data) { console.log(label+' — нет данных'); process.exitCode=1; continue; }
    console.log(label+' — '+data.total+(data.shown<data.total?' (показано '+data.shown+')':'')+
      (data.stale?' · проверка устарела':'')+(data.routeReady?'':' · доставка владельцу не подтверждена'));
  }
  if (rows.length) console.table(rows.map(r=>({
    Канал:r.name, Номер:r.number, Причина:r.category, Статус:r.status, Ответственный:r.assigned?'Владелец':'Назначить',
    'Срок по Москве':date(r.dueAt)+(r.overdue?' · просрочено':'')
  })));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [mode,mainFile,maxFile]=process.argv.slice(2);
  if (mode==='--server' && process.argv.length===3) show(mergedSupportQueue(...remote()));
  else if (mode==='--local' && process.argv.length===5) {
    const read=(file,platform)=>{try {return readSupportInbox(file,platform);} catch {return null;}};
    show(mergedSupportQueue(read(mainFile,'telegram'),read(maxFile,'max')));
  } else {
    console.error('node scripts/support-queue.js --server | --local <Telegram.sqlite> <MAX.sqlite>');
    process.exitCode=2;
  }
}
