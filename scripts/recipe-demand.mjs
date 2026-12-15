// Input: one non-overlapping search query report and matching campaign totals.
// Output is private. Raw search phrases must never be shipped in the runtime.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { dishKey } from '../src/dish-key.js';
import { lookupPicks } from '../src/recipe-picks.js';

const dishes=/^(?:лагман|варень|маринова|фарширова|тушен|болоньез|мочен|засол|квасить|запечен|солить|подлив|засоли|шницел|чуррос|пастром|тарталетк|канапе|фокачч|заварн|тыквенн|эклер|треугольник|харчо|сациви|глинтвейн|фалафел|кулич|мамалыг|сангрия|крутоны|морс$|бородинск|брускет|чизбургер|бургер|хачапури|панкейк|синнабон|шарлотк|драник|сырник|оладь|блины|пельмен|манты|мантов|хинкал|голубц|плов|плова|пицц|винегрет|оливье|солянк|борщ|рассольник|цезар|свекольник|шубой|мимоз|лазан|бешбармак|шурп|лапш|чебурек|пирож|суп|супа|солянк|торт|пирог|гуляш|азу|чахохбили|селедк|харчо|окрошк|шаверм|шаурм|наггетс|шницел|капкейк|котлет|фрикадел|тефтел|отбивн|запеканк|фриттат|яичниц|омлет|салат|жульен|кекс|шашлык|кулебяк|вареник|чизкейк|карбонар|пельмеш|булочк|пончики|пончиков|вафл|самс[аыу]|холодец|холодца|гренк|медовик|наполеон|баклажанн|паэль|сочник|маффин|зраз|фокачч|тушенк|чакчак|аджик|расстег|рагу|картофел|морков|манник|пахлав|щи$|киш$|квас$|лечо|цукат|шакшук|брауни|грибниц|крокет|гуляш|лазан|пюре|смузи|бисквит|хумус|печень[ея]|чахохбили|безе$|зефир|тирамису|рамен|макарон|ризотто|фунчоз|кутаб|шпрот|хашлам|форшмак|шаурм|батон|синнаб|коврижк|гратен|сулугун|долм[аыу]|курник|беляш|творожник|кисел|компот|мармелад|лаваш|манта|буженин|хворост|песто|бефстроган|шавух|кулич|сметанник|расстега|квашен|кабачков|пастил|шарлот|засолк|булк|пончик|пудинг|рулет|круассан|профитрол|колбаск|морожен|кутаб|булгур|киш$|крем$|оладуш)/u;
const general=/^(?:салат[ыа]?|суп[ыа]?|пирог[аи]?|торт[аы]?|морковь|картофель|печенье|печенья|макароны|лапша|булочки|бутерброды|выпечка|печень|запеканка|соус|каша|тесто|паста|лаваш|хлеб|крем|кабачковые|морковка|баклажанная)$/u;
const notRecipe=/(?:скачать|приложени|ресторан|заказать|купить|магазин|доставк|калорийност|сколько калорий|картинк|сериал|нейросет|кафе |игра |таблет|элек[т]?ронн|врач|медицин|бесплатно онлайн|яндекс еда|стихи|шутк)/u;
export function classify(q,key=dishKey(q)){
  if(notRecipe.test(q)||/https?:|@/.test(q))return 'excluded';
  const words=key.split(' ');
  if(!key||general.test(key)||/^(?:в духовка|ужина|на ужин|ужин|обеда|аэрогриль|котлеты на ужин из чего|что на ужин)$/.test(key)||/(?:на праздничный стол|на день рождения|на каждый день|на новый год|на зиму|на скорую руку|на праздник|без майонеза|на ужин|на обед)/u.test(key)&&/^(салат|блюда|рецепты|закуски)/.test(key)&&!/(?: с | из |цезарь|мимоза|оливье)/.test(key))return 'general';
  if(/(?:^| )(?:том ям|грибной суп|сырный суп|мясо по французски|морковь по корейски|греческий салат|творог запеканка|крабовый салат|курица суп|крабовый палочками|гороховый суп|сок из |запеканка из |овощное рагу|паста карбонара|жаркое|крем суп|творог пирог|салат крабовый)(?: |$)/u.test(key)||words.some(w=>dishes.test(w)&&!general.test(w))||
     /(?:^| )(?:салат|суп|каша|макароны|тесто|соус|торт|пирог|печенье|бутерброды|хлеб|запеканка|лапша|крем|паста|пироги) (?:с |из |для |на )?[а-я]{3,}/u.test(key)||
     /(?:жарен|тушен|запечен|маринова|солен|запечь|в духовка|на сковорода|по французски|по деревенски|под шуба|по флотски|по корейски|в аэрогриль)/u.test(key)&&words.length>2&&!/ужин|завтрак|обед|что |можно|блюда|быстро/.test(key))return 'dish';
  return /(?:^| )(?:что|ужин|обед|праздник|праздничный|завтрак|меню|блюда|аэрогриль|подборка|вкусно|рецепты|перекус|мультиварка|идеи|закуски|кулинария|еда|перекусить|готовим|приготовление)(?: |$)/u.test(key)?'general':'review';
}
const count=s=>{if(!/^\d+$/.test(s))throw Error('Invalid counter');return Number(s)};
export function analyze(raw,totals,lookup=()=>false) {
  const summary={},groups=new Map(),byCampaign={};
  const rows=(s,header)=>{const [names,...body]=s.trimEnd().replace(/^\uFEFF/,'').split(/\r?\n/);if(names!==header)throw Error('Unexpected columns');return body;};
  for(const line of rows(totals,'CampaignId\tAdNetworkType\tImpressions\tClicks')){
    const [id,network,i,c]=line.split('\t');
    if(network!=='SEARCH')continue;
    if(byCampaign[id])throw Error('Duplicate campaign totals');
    byCampaign[id]={impressions:count(i),clicks:count(c),reported:0,reportedClicks:0};
  }
  const phrases=new Map();
  for(const line of rows(raw,'CampaignId\tQuery\tImpressions\tClicks')){
    const [id,phrase,i,c]=line.split('\t'),a=byCampaign[id];
    if(!a)throw Error('Unexpected campaign '+id);
    const impressions=count(i),clicks=count(c);
    a.reported+=impressions;a.reportedClicks+=clicks;
    const q=phrase.trim().toLowerCase().replaceAll('ё','е').replace(/\s+/g,' ');
    const current=phrases.get(q)||{impressions:0,clicks:0};
    current.impressions+=impressions;current.clicks+=clicks;phrases.set(q,current);
  }
  for(const a of Object.values(byCampaign))if(a.reported>a.impressions||a.reportedClicks>a.clicks)throw Error('Report overlap or mismatched dates');
  const classified=[];
  for(const [q,{impressions,clicks}] of phrases){
    const key=dishKey(q),kind=classify(q,key);
    const total=summary[kind]??={phrases:0,impressions:0,clicks:0};
    total.phrases++; total.impressions+=impressions;total.clicks+=clicks;
    const hasAnswer=kind==='dish'&&Boolean(lookup(key,q));
    classified.push([kind,key,q,impressions,clicks,hasAnswer]);
    if(kind!=='dish')continue;
    const g=groups.get(key)||{key,example:q,phrases:0,impressions:0,clicks:0,best:0,covered:0};
    if(hasAnswer)g.covered+=impressions;
    if(impressions>g.best){g.best=impressions;g.example=q;}
    g.phrases++;g.impressions+=impressions;g.clicks+=clicks;groups.set(key,g);
  }
  const ranked=[...groups.values()].sort((a,b)=>b.impressions-a.impressions||b.clicks-a.clicks||a.key.localeCompare(b.key,'ru'));
  const all=summary.dish?.impressions??0;
  let cumulative=0,required=0,covered=0,ready=0;
  for(const g of ranked){
    if(cumulative<all*.95)required++;
    cumulative+=g.impressions;g.share=cumulative/all;
    g.ready=g.covered>0&&g.covered===g.impressions;
    covered+=g.covered;
    if(g.ready)ready++;
  }
  return {ranked,classified,report:{byCampaign,summary,groups:ranked.length,required,ready,covered,coverage:all?covered/all:null}};
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, , dir, release]=process.argv;
  const store=release?JSON.parse(readFileSync(release,'utf8')):null;
  const {ranked,classified,report}=analyze(...['queries','totals'].map(x=>readFileSync(join(dir,x+'.tsv'),'utf8')),(key,q)=>store&&Object.hasOwn(store.answers,key)&&lookupPicks(new URLSearchParams({q}),store));
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'demand.json'),JSON.stringify(report,null,2));
  writeFileSync(join(dir,'groups.json'),JSON.stringify(ranked));
  writeFileSync(join(dir,'phrases.json'),JSON.stringify(classified));
  console.log(JSON.stringify(report),ranked.slice(0,20).map(g=>g.key+' '+g.impressions));
}
