// Public Moscow offers only. Item keys and units follow FamilyMenuData.
export const stores = ['Пятёрочка', 'Перекрёсток', 'Магнит', 'Дикси', 'Чижик', 'Светофор', 'Лента', 'Ашан', 'Метро', 'ВкусВилл', 'Азбука вкуса', 'Яндекс Лавка', 'Самокат'];
export const moscowDate = (now = Date.now()) => new Date(+now + 10800000).toISOString().slice(0, 10).split('-').reverse().join('.');
const flat = s => s.toLowerCase().replaceAll('ё', 'е').replaceAll(/\s+/g, '');
const names = stores.map(flat);
const clean = s => (s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/g,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\u00ad/g,'').replace(/\s+/g,' ').trim();
const number = s => Number(s.replace(/\s/g,'').replace(',','.'));
const money = s => Math.round(number((s || '').match(/^[\d\s,.]+/)?.[0] || '') * 100);
const patterns = {
  o: /^(?=.*(?:овсян|геркулес))(?=.*(?:хлоп|геркулес))(?!.*(?:добав|фрукт|каш[аи]|шоколад|злак))/,
  m: /^молоко(?!.*(?:кокос|топлен|сгущ|козье|сухое|растительн|шоколад|банан|ванил|безлакт|овсяное|миндал|коллаген|козочк))/,
  a: /^яблок[иао]/, e:/^яйц[ао](?!.*(?:перепел|варен|порош))/,
  b:/^батон(?!чик)/, t:/^(?:томат[ы ]|помидор)(?!.*(?:огурц|ассорти|солен|вялен|марин|собственном))/,
  s:/^творог(?:\s|$)(?!.*(?:мягк|зернен|клубник|[сc] |ванил|десерт|изюм))/,
  r:/^рис(?:\s|$)(?!.*(?:из цветной капусты|овощ|бурый|дикий|смесь|черный|красный|приправ))/,
  z:/^(?:кабач|цукини)/, c:/^(?=.*филе)(?=.*(?:цыпл|курин|куриц))(?!.*(?:бедр|копчен|маринад|варен|рулет|фарш))/,
  w:/^морковь(?!.*(?:корейск|варен|сушен|квашен))/, p:/^картофел(?!.*(?:фри|с гриб|дольк|запе|варен|чипс|пюре))/,
  u:/^лук(?:\s|$)(?!.*(?:зелен|красн|порей|сушен|шалот))/, l:/^(?=.*чечевиц)(?=.*красн)/,
  f:/^(?=.*минта)(?=.*филе)(?!.*(?:панир|котлет|фарш|кляр|палоч|наггет))/,
  q:/^(?:макарон|спагетти|вермишель|паста |перья|рожки|пенне|фузилли)(?!.*(?:ржан|рисов|греч|начин|соус|лапш))/,
  g:/^(?=.*греч)(?=.*(?:крупа|гречка|ядриц))(?!.*(?:хлоп|зелен|продел))/,
  v:/^(?=.*масло)(?=.*подсолнеч)(?!.*(?:нерафинир|оливк|добавл))/,
  h:/^соль(?:\s|$)(?!.*(?:чеснок|приправ|специ|копчен|\sванн|пряност|травами))/,
  k:/^капуста(?!.*(?:китай|пекин|цветн|брюс|кольраби|кваш|марин|красно|брокк|морск|морков|кейл|кимчи|салат))/,
  y:/^сметана(?:\s|$)/
};
const extraPatterns = {
  cod:/^(?=.*(?:филе|спинка))(?:треска|филе трески|спинка трески)/,
  trout:/^(?=.*стейк)(?:форель|стейк (?:из )?форели)/,
  pinkSalmon:/^(?=.*филе)(?:горбуша|филе горбуши)/,
  salmon:/^(?=.*филе)(?:лосось|семга|филе (?:лосося|семги))/,
  hake:/^(?=.*хек)(?=.*филе)(?:хек |филе хека|медальон)/,
  tuna:/^тунец[ ,](?=.*(?:в собственном соку|натуральн))(?!.*(?:масл|соус|овощ|специ|салат с |паштет|суп |с перцем|салат овощ))/,
  herring:/^(?=.*филе)(?:сельдь |филе сельди )(?=.*в масле)(?!.*(?:копчен|прян|сливоч|добав|специ|лук|зелень|укроп|трав|лимон|с перцем|чеснок|соус|заливк|ассорти|бланш|горчиц))/,
  cheese:/^сыр (?:полутвердый|"голландский")(?!.*(?:копчен|плавлен|добавк|трюфел|перц|трав|олив|плесен|медов|сырный продукт))/,
  cucumber:/^огур(?:ец|цы)(?!.*(?:солен|марин|ассорти|консерв|салат|резан|томат))/,
  mushroom:/^(?:грибы )?шампиньон(?=.*зам(?:орож|\.))(?!.*(?:смесь|соус|овощ|куриц|масл))/,
  beet:/^(?=.*(?:вареная|отварная))(?:отварная |вареная )?свекла(?!.*(?:марин|заправ|майонез|чеснок|салат|уксус))/,
  beans:/^фасоль (?=.*(?:белая|красная))(?=.*(?:консервирован|в собственном соку|\(без доб\. сахара\)))(?!.*(?:томат|барбекю|чили|приправ|соус|овощ))/,
  peas:/^горошек (?=.*зелен)(?=.*замор)(?!.*(?:смесь|соус))/,
  beef:/^(?=.*говя)(?:мякоть|бедро|говядина мякоть)(?!.*(?:фарш|маринад|запеч|на кости))/,
  pork:/^(?:эскалоп (?:из )?свин(?!.*(?:маринад|панир|соус|копчен))|стейк сочный свиной мираторг охлажденный 400 г$)/,
  broccoli:/^(?:капуста )?брокколи(?=.*зам(?:ор|\.))(?!.*(?:смесь|соус|цветн|сливк))/,
  cauliflower:/^(?:капуста цветная|цветная капуста)(?=.*замор)(?!.*(?:смесь|соус|брокколи|сливк))/,
  pepper:/^перец (?=.*(?:сладк|болгарск|рамиро))(?!.*(?:остр|жгуч|чили|консерв|фаршир|молот|сушен))/,
  pumpkin:/^тыква(?:\s|$)(?!.*(?:семеч|каша|запеч|оцук|сушен|смесь|пюре))/,
  spinach:/^шпинат[ ,](?=.*замор)(?!.*(?:смесь|сливк|соус|пюре))/,
  flour:/^мука (?=.*пшенич)(?!.*(?:ржан|цельнозерн|рисов|самоподним|смесь|пицц))/
};
function packSize(k, text) {
  const m = [...text.toLowerCase().matchAll(/(\d+(?:[.,]\d+)?)\s*(кг|мл|г|л|шт)(?![а-яё])/g)].at(-1);
  if (!m || (k==='e' ? m[2]!=='шт' : k==='m'||k==='v' ? !['л','мл'].includes(m[2]) : !['г','кг'].includes(m[2]))) return null;
  const n = Math.round(number(m[1]) * (['кг','л'].includes(m[2]) ? 1000 : 1));
  return n > 0 && n <= (k==='e'?60:10000) ? n : null;
}
const plainFish = new Set(['cod','trout','pinkSalmon','salmon','hake']);
export function matches(k, label) {
  const s = label.toLowerCase().replaceAll('ё','е');
  if (plainFish.has(k) && /(?:фарш|икра|печень|молок[иа]|копчен|солен|вялен|сушен|панир|глазур[ьи] с|в масле|в собственном соку|соус|специ|марина|запеч|котлет|кляр|палоч|наггет|овощ|ассорти|смесь|брокколи|паштет|бакаляо|по-мурмански)/.test(s)) return false;
  return (patterns[k]||extraPatterns[k])?.test(s) && !/(?:\d\s*[xх×*]\s*\d|по карте|при покупке|нет в наличии|от \d+ шт)/.test(s);
}

export function parseComparison(html, k, u) {
  const age = html.match(/цены в магазинах Москвы\s*<span class="pp-date">на (\d\d\.\d\d\.\d{4})<\/span>/i)?.[1];
  if (!age) return [];
  const table = html.split('id="productList"')[1]?.split('</tbody>')[0] || '';
  const out = [];
  for (const [row] of table.matchAll(/<tr class="instock is_purchasable[ "][\s\S]*?<\/tr>/g)) {
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m=>clean(m[1]));
    if (cells.length !== 3) continue;
    const [price, name, label] = cells;
    const shop = names.indexOf(flat(name));
    if (shop<0 || !matches(k,label)) continue;
    const weighted = /₽\/кг/.test(price);
    const loose = weighted && /на вес/.test(price);
    // New menu alternatives must have an explicit sale unit. A whole pumpkin
    // cannot be billed as a loose 100 g piece and "~1 kg" is not a fixed pack.
    if (Object.hasOwn(extraPatterns,k) && (/[~≈]/.test(label+price) || (loose && !['cucumber','pepper','beef'].includes(k)))) continue;
    const size = loose ? 0 : packSize(k, weighted ? price.split('·').at(-1) : label);
    if (size === null || (weighted && !loose && !price.includes('·'))) continue;
    const cost = loose ? Math.round(Number(row.match(/data-ppu="([\d.]+)"/)?.[1]) * 100)
      : money(weighted ? price.split('₽/кг')[1].trim() : price);
    if (!cost || !price.includes('₽')) continue;
    out.push({shop, k, label, size, cost, age, u});
  }
  return out;
}

// Compare pack prices only. Cenza also displays unit prices and a median on the same row.
export function parseCenza(html,k,u) {
  const text = clean(html);
  const date = text.match(/Цены проверены (\d{1,2}) ([а-я]+) (\d{4})/i);
  if (!date || !/в Москве/.test(text)) return [];
  const month = 'января февраля марта апреля мая июня июля августа сентября октября ноября декабря'.split(' ').indexOf(date[2])+1;
  if (!month) return [];
  const age = [date[1].padStart(2,'0'),String(month).padStart(2,'0'),date[3]].join('.');
  const out = [];
  for (const [row] of html.matchAll(/<tr\b[^>]*>[\s\S]*?<\/tr>/g)) {
    const cells = [...row.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/g)].map(m=>clean(m[1]));
    if (cells.length<5) continue;
    const shop = names.indexOf(flat(cells[0].replace('дешевле всего','')));
    const detail = cells[4].match(/^(.+?)\s+(\d+(?:[,.]\d{1,2})?)\s*₽\s*·/);
    if (!detail || shop<0 || !matches(k,detail[1])) continue;
    const size = packSize(k,detail[1]);
    if (size) out.push({shop,k,size,label:detail[1],cost:money(detail[2]),age,u});
  }
  return out;
}

export function parseHistory(html, k, u) {
  const name = clean(html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1]);
  const source = clean(html).match(/Магазин:\s*(ВкусВилл vkusvill\.ru|Азбука вкуса av\.ru|Дикси dixy\.ru), Москва(?:\s|$)/i)?.[1];
  if (!source || !matches(k, name)) return [];
  const dixy=/dixy/i.test(source);
  if (dixy && (k!=='u'||u!=='https://inflationindex.ru/product/418'||!/^Лук репчатый 1\s*кг$/i.test(name))) return [];
  const size = packSize(k, name);
  if (!size) return [];
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)]
    .map(row=>clean(row[1]).match(/^(\d{4}-\d\d-\d\d)\s+([\d., ]+)\s*₽$/))
    .filter(Boolean).sort((a,b)=>b[1].localeCompare(a[1]));
  if (!rows.length) return [];
  const [,day,price] = rows[0];
  return [{shop:dixy ? 3 : /vkusvill/i.test(source) ? 9 : 10,k,label:name,size,cost:money(price),age:day.split('-').reverse().join('.'),u}];
}

export function parseLavka(html, keys, age) {
  if (!/"address":"[^"]{0,90}Москва[ ,]/i.test(html)) return [];
  const out = [];
  for (const card of html.split('data-type="product-card-link"').slice(1)) {
    const path = card.match(/^\s*href="(\/good\/[a-z0-9_-]+)"/i)?.[1];
    const label = clean(card.match(/<h3\b[^>]*>([\s\S]*?)<\/h3>/)?.[1]);
    // The discounted price can be targeted to new clients. Use the regular price.
    const prices = [...card.matchAll(/data-testid="price-(old-)?text"[^>]*>([^<]+)</g)];
    const price = (prices.find(p=>p[1]) || prices[0])?.[2];
    if (!path || !price?.includes('₽') || !label) continue;
    for (const k of keys) {
      const size = packSize(k,label);
      if (size && matches(k, label)) out.push({shop:11,k,size,label,cost:money(price),age,u:'https://lavka.yandex.ru'+path});
    }
  }
  return out;
}
