// Standalone read-only watchdog, run by the host timer. Never print data from
// untrusted output: alerts are selected only from the fixed strings below.
import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const parse=line=>{try{return JSON.parse(line);}catch{return null;}};
const healthy=(data,now)=>data?.enabled===true && data.stale===false &&
  now-Date.parse(data.lastSuccessAt)<300000 && Date.parse(data.lastSuccessAt)<=now+30000;
const numbers=(data,keys)=>keys.every(k=>Number.isSafeInteger(data?.[k])&&data[k]>=0);

export function serviceIssues({telegram,max,orders,ready,routes},now=Date.now(),privateAlerts=false){
  const issues=[];
  const purchase=(label,keys,count)=>{
    if(!privateAlerts||!Array.isArray(keys)||keys.length!==count||new Set(keys).size!==count||
       !keys.every(key=>typeof key==='string'&&/^[a-f0-9]{16}$/.test(key)))return issues.push(label);
    for(const key of keys)issues.push(label+' |case='+key);
  };
  for(const [name,data] of [['Telegram и сайт',telegram],['MAX',max]]){
    if(!healthy(data,now)||!numbers(data,['undelivered','unassigned','overdueDrafts','followUp','uncertain'])){
      issues.push(name+' — нет свежей проверки очереди обращений');
      continue;
    }
    const chat=name==='MAX'?'MAX':'Telegram';
    if(!numbers(data,['stalledUpdates']))issues.push(chat+' — нет данных об обработке входящих сообщений');
    else if(data.stalledUpdates)issues.push(chat+' — есть необработанные сообщения или нажатия старше 5 минут');
    if(data.routeReady!==true||data.unavailable!==false)issues.push(name+' — получатель обращений не подтверждён');
    if(data.undelivered)issues.push(name+' — уведомление об обращении не доставлено за 5 минут');
    if(data.unassigned)issues.push(name+' — обращение без ответственного более 30 минут');
    if(data.overdueDrafts)issues.push(name+' — срочное обращение без черновика более 15 минут');
    if(data.followUp)issues.push(name+' — спустя сутки нет подтверждения решения');
    if(data.uncertain)issues.push(name+' — проверьте историю отправки ответа перед повтором');
  }
  if(!healthy(orders,now)||!numbers(orders,['urgent','due','open']))issues.push('Не подтверждена регулярная сверка оплат');
  else {
    if(orders.unavailable!==false)issues.push('Данные о показе оплаченного меню неполные');
    if(Number.isSafeInteger(orders.missingLink)&&orders.missingLink>0)
      purchase('Прошло 10 минут после оплаты, ссылка на меню не сформирована. Проверьте заказ и статус возврата',orders.missingKeys,orders.missingLink);
    if(orders.mail?.stale)issues.push('Остановлена проверка отправки ссылок на почту');
    if(orders.mail?.blocked>0)
      purchase('Нет подтверждения доставки письма с доступом к меню. Проверьте заказ',orders.mail.keys,orders.mail.blocked);
    if(orders.mail?.unclaimed>0)
      purchase('Прошло 10 минут после приёма письма в Resend. Меню ещё не активировано, доставка неизвестна',orders.mail.unclaimedKeys,orders.mail.unclaimed);
    if(orders.urgent)issues.push('Ошибка выдачи оплаченного меню, нужен разбор');
    if(orders.due)purchase('Проверьте заказы без подтверждения открытия меню в отчёте после оплаты',orders.dueKeys,orders.due);
  }
  if(ready?.platform!=='max'||ready.ok!==true||ready.service!=='recipeboibot')issues.push('MAX — проверка готовности не прошла');
  else if(ready.iphoneLaunchesStalled===true)issues.push('MAX — на iPhone запуск без подтверждения первого экрана');
  const fresh=t=>Number.isFinite(t)&&now-t<300000&&t<=now+30000;
  if(!fresh(Date.parse(routes?.checkedAt))||!['Вход в MAX','MAX через Москву','MAX через Петербург',
    'Меню Telegram на 8443','Сайт dishfinder.ru на 8443','Сайт dishfinder.ru','Страница семейного меню'].every(
    k=>fresh(routes?.targets?.[k]?.routes?.['full-page']?.lastCheckedAt))){
    issues.push('Нет свежей проверки входов на сайт, в Telegram и MAX');
  }
  return issues;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const [telegram,max,orders,ready]=readFileSync(0,'utf8').trimEnd().split('\n').map(parse);
  let routes;
  try { routes=parse(readFileSync('/app/data/operator-route-state.json','utf8')); } catch { /* Missing heartbeat. */ }
  for(const issue of serviceIssues({telegram,max,orders,ready,routes},Date.now(),true)) console.log('Контроль обслуживания — '+issue);
}
