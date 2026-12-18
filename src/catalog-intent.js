// Only remove phrases with a known interpretation. Unrecognised food words
// still have to match the index. Never fuzzy-match away negative constraints.
const normalize = text => String(text || '').normalize('NFKC').toLowerCase().replaceAll('ё','е')
  .replace(/[,.!?«»:;]+/gu,' ').replace(/\s+/g,' ').trim();
const sensitive = /(?:^|\s)(?:без|кроме|исключ\p{L}*|нельзя|не|нет|аллерг\p{L}*|неперенос\p{L}*|постн\p{L}*|веган\p{L}*|вегетариан\p{L}*|диет\p{L}*|халяль\p{L}*|безглютен\p{L}*|безлактоз\p{L}*)(?=\s|$)/u;
const dishes = [
  ['пицца','пиццы',/^пицц[аыуе]$/u], ['суп','супы',/^суп[аы]?$/u],
  ['салат','салаты',/^салат[аы]?$/u], ['паста','пасты',/^паст[аыу]$/u],
  ['котлеты','котлеты',/^котлет[аы]?$/u], ['пирог','пироги',/^пирог[аи]?$/u],
  ['блины','блины',/^блин(?:ы|ов|чики)?$/u], ['оладьи','оладьи',/^олад(?:ьи|ий)$/u],
  ['плов','варианты плова',/^плов[а]?$/u], ['борщ','варианты борща',/^борщ[а]?$/u],
  ['шарлотка','шарлотки',/^шарлотк[ауы]$/u], ['рагу','варианты рагу',/^рагу$/u],
  ['лазанья','варианты лазаньи',/^лазань[яюи]$/u], ['омлет','омлеты',/^омлет[аы]?$/u],
  ['запеканка','запеканки',/^запеканк[ауыи]$/u], ['хачапури','варианты хачапури',/^хачапури$/u],
  ['торт','торты',/^торт[аы]?$/u], ['рулет','рулеты',/^рулет[аы]?$/u],
  ['сырники','сырники',/^сырник(?:и|ов)?$/u], ['пельмени','пельмени',/^пельмен(?:и|ей)$/u],
];
const numberWords = {двоих:2,троих:3,четверых:4,пятерых:5,шестерых:6,семерых:7,восьмерых:8,десятерых:10};
const refinement = /^(?:(?:а|давай|хочу|что[- ]то|что[- ]нибудь) )?(?:попроще|проще|прост(?:ое|ой|ая|ые|ую)|побыстрее|быстрее|быстр(?:ое|ый|ая|ые|ую)|(?:за|до) \d{1,3} мин(?:ут[уы]?)?|на (?:\d{1,2}(?: человек[а]?| гостей| порци[йи])?|двоих|троих|четверых|пятерых|шестерых|семерых|восьмерых|десятерых)|в духовке|на сковороде)$/u;
export function isRefinement(text){return refinement.test(normalize(text));}

export function catalogIntent(text) {
  const raw=normalize(text);
  if(!raw || raw.length>160 || sensitive.test(raw))return null;
  let q=' '+raw+' ';
  const rules=[], labels=[];
  // Boundaries are explicit because JS \b is ASCII-only.
  const take = (pattern,apply=()=>{}) => {
    q=q.replace(new RegExp(' ('+pattern+')(?= )','gu'),(_,phrase)=>{apply(phrase);return ' ';}).replace(/ +/g,' ');
  };
  let minutes=0, servings=0, meal='', method='', simple=false, company=false;
  take('(?:за|до) [1-9][0-9]{0,2} мин(?:ут[уы]?)?',s=>{
    const n=Number(s.match(/\d+/)[0]);minutes=Math.min(minutes||Infinity,n);
  });
  take('на (?:[1-9][0-9]? (?:человек[а]?|гостей|персон[ы]?|порци[йи])|[1-9][0-9]?(?= $)|'+Object.keys(numberWords).join('|')+')',s=>{
    const n=s.split(' ')[1];servings=Math.max(servings,numberWords[n]||Number(n));
  });
  take('(?:на|для) (?:большую компанию|большой компании|много гостей)|большая компания|на компанию|на толпу',()=>{company=true;});
  take('(?:к приходу гостей|для гостей|на праздник|на день рождения|на праздничный стол)',()=>{servings=Math.max(servings,4);});
  take('(?:на )?(?:горячее|горячие|второе|вторые|основное|основные)(?: блюд[оа])?',()=>{meal='main';});
  take('(?:на |к )?(?:ужин|обед)(?:у)?',()=>{meal ||= 'main';});
  take('(?:на )?завтрак',()=>{meal='breakfast';});
  take('в духовке|на сковороде',s=>{method=s==='в духовке'?'oven':'pan';});
  take('(?:что[- ]то |что[- ]нибудь )?(?:по)?быстр(?:ее|ое|ую|ая|ый|ые|о)',()=>{minutes=Math.min(minutes||Infinity,30);});
  take('(?:что[- ]то |что[- ]нибудь )?(?:попроще|проще|прост(?:ое|ую|ой|ая|ые))',()=>{simple=true;});
  take('из простых продуктов',()=>{simple=true;});
  take('(?:что |как )?(?:можно )?(?:приготовить|сготовить|сделать)(?: покушать| поесть)?|как делать|что на ужин|из горячего блюда|из горячего|блюдо|блюда|посоветуй|подскажи|найди|покажи|хочу|рецепт(?:ы|ов)?|что[- ]то новое|что[- ]нибудь новое|на доставку|для доставки');
  take('в домашних условиях|для всей семьи|дома|(?:и )?вкусн(?:о|ый|ое|ую|ая|ые)');
  q=q.trim();
  if(company)servings=Math.max(6,servings);
  if(q==='что' && meal)q='';
  // A connector may remain after removing a recognised phrase. Do not
  // consume any noun here: an unknown ingredient must still be matched.
  if(q==='и' && minutes)q='';
  if(!q&&!meal&&(minutes||company))meal='main';
  if(meal && !/^(?:салат|суп|десерт|каша|омлет|закуск|блин)/u.test(q)){
    rules.push({[meal==='main'?'main':'breakfast']:true});
    labels.push(meal==='main'?'Горячее':'Завтрак');
  }
  if(method){rules.push({method});labels.push(method==='oven'?'В духовке':'На сковороде');}
  if(minutes){rules.push({minutes});labels.push('До '+minutes+' мин');}
  if(servings){
    rules.push({servings});
    const unit=servings%10===1 && servings%100!==11?'порции':'порций';
    labels.push('От '+servings+' '+unit);
  }
  if(!rules.length&&!q)return null;
  if(!rules.length&&/^(?:в|на|для|с|из|и|к)$/u.test(q))return null;
  const dish=dishes.find(([, ,matches])=>matches.test(q.split(' ')[0]));
  // Only an explicit choice may replace a requested variation with the base
  // dish. Never change time, portion, method or dietary constraints to do so.
  let alternative=null;
  // Related names and occasions are suggestions, never claims of an exact
  // match. These closed forms cannot discard another ingredient or method.
  if(!rules.length && /^(?:зимний салат|салат зимний|зимнего салата|салата зимнего)$/u.test(q)){
    alternative={query:'оливье',label:'варианты оливье'};
  }else if(rules.length===1 && rules[0].main && /^(?:на новый год|на новогодний стол|новогоднее|новогодние)$/u.test(q)){
    alternative={query:'горячее в духовке на шестерых',label:'горячие блюда в духовке от 6 порций'};
  }else if(dish && !rules.length && q.includes(' ') && !/[-\d]|(?:^| )(?:из|для|тесто|детск\p{L}*|ребен\p{L}*)(?: |$)/u.test(q)){
    alternative={query:dish[0],label:dish[1]};
  }
  return {q,raw,rules,labels,simple,alternative,dish:dish?.[0]};
}

export function interpretSearch(query,search,condition) {
  const intent=catalogIntent(query);
  if(!intent)return {items:search(query)};
  const {q,raw,rules,labels,simple,dish}=intent;
  const tests=rules.map(rule=>{
    if(rule.minutes)return r=>r.minutes<=rule.minutes;
    if(rule.servings)return r=>r.servings>=rule.servings;
    if(rule.method)return condition('method',rule.method);
    return condition('meal',rule.main?'main':'breakfast');
  });
  const base=search(query);
  const sauce=/^соус(?: |$)/u.test(q);
  if(!sauce && base.length && (normalize(base[0].title)===raw || (rules.length && rules.every(rule=>rule.method))))return {items:base};
  const related=!!dish && !q.includes(' ') && !rules.length;
  const parsed=rules.length || (!base.length && q!==raw) || simple;
  // Preserve direct title matches, including established recipe aliases.
  const pool=parsed && (!base.length||rules.length)?search(q):base;
  let items=pool.filter(r=>tests.every(check=>check(r)));
  // A sauce used in a main course is not a recipe for that sauce.
  if(sauce)items=items.filter(r=>/(?:^| )соус(?: |$)/u.test(normalize(r.title)));
  if((related||simple||rules.length)&&dish==='пицца'&&!/тест[оа]/u.test(q))items=items.filter(r=>!/^тесто | тесто для /iu.test(r.title));
  if(simple)items.sort((a,b)=>(a.steps.length+a.ingredients.length+a.minutes/5)-(b.steps.length+b.ingredients.length+b.minutes/5));
  if(simple&&items.length)labels.push('Сначала простые');
  if(!labels.length&&parsed&&items.length&&dish)labels.push('По запросу «'+dish+'»');
  return {items,labels,alternative:intent.alternative};
}
