import { catalogWord } from './catalog-search.js';

// The phrase matcher is deliberately stricter than the browsing search.
// Never discard a negation, a quantity, an ingredient or a cooking method.
const forms = new Map();
for(const group of [
  'аджарски аджарские аджарское аджарский аджарских',
  'мегрельски мегрельские мегрельское мегрельский мегрельских',
  'имеретински имеретинские имеретинское имеретинский имеретинских',
  'классический классическая классическое классические классических классического классической',
  'борщ борща борщу', 'рассольник рассольника', 'солянка солянки солянку', 'карбонара карбонары карбонару',
  'панкейки панкейков панкейк', 'селедка сельдь селедки селедку сельди', 'квашеная квашеной квашенная квашенной',
  'крабовый крабовые крабового крабовыми', 'пышные пышный пышная пышное пышных', 'синнабоны синабонн синабоннов синнабонны синнабоннов'
]) for(const word of group.split(' ')) forms.set(word,group.split(' ')[0]);

export function dishKey(value) {
  const clean=String(value??'').normalize('NFKC').toLowerCase().replaceAll('ё','е')
    .replace(/(?<![а-я])(?:в домашних условиях|с фото|шаг за шагом|как (?:можно )?(?:готовить|приготовить|сделать|испечь|стряпать))(?![а-я])/gu,' ');
  const words=(clean.match(/[\p{L}\d]+/gu)??[]).filter(w=>!/^(?:рецепт(?:ы|а|ов|ик)?|пошагов(?:ый|о|ая|ые)|вкусн(?:ый|ая|ые|ое)|прост(?:ой|ая|ое|ые)|очень|сам(?:ый|ая|ое|ые)|фото|видео|как|приготовить|готовить|приготовления)$/u.test(w));
  const result=words.map(w=>forms.get(w)??catalogWord(w));
  if(!result.length)return '';
  // Only fold word order for known safe equivalent phrases.
  const key=result.join(' ');
  if(/^(?:хачапури (?:по )?(?:аджарски|мегрельски|имеретински)|(?:аджарски|мегрельски|имеретински) хачапури)$/.test(key))
    return 'хачапури по '+result.find(w=>w.endsWith('ски'));
  if(/^(?:яблоко шарлотка|шарлотка яблоко)(?: |$)/.test(key))return key.replace(/^(яблоко шарлотка|шарлотка яблоко)/,'шарлотка с яблоко');
  if(key==='капуста квашеная')return 'квашеная капуста';
  return key;
}
