// Canonical grocery units. Match a whole name, never a substring such as
// "молоко" in "кокосовое молоко". Product guesses cannot become a price.
(() => {
  const extra = {
    cream10:['Сливки 10%','мл'],cream20:['Сливки 20%','мл'],cream33:['Сливки 33%','мл'],
    parmesan:['Пармезан','г'],mozzarella:['Моцарелла','г'],feta:['Сыр фета','г'],
    butter:['Сливочное масло','г'],olive:['Оливковое масло','мл'],soy:['Соевый соус','мл'],
    garlic:['Чеснок','г'],lemon:['Лимон','г'],onionGreen:['Зелёный лук','г'],dill:['Укроп','г'],
    parsley:['Петрушка','г'],zucchini:['Цукини','г'],eggplant:['Баклажаны','г'],freshMushroom:['Шампиньоны свежие','г'],
    tomatoPaste:['Томатная паста','г'],sugar:['Сахар','г'],blackPepper:['Перец чёрный молотый','г'],
    paprika:['Паприка молотая','г'],honey:['Мёд','г'],banana:['Бананы','г'],avocado:['Авокадо','г'],
    kefir:['Кефир','мл'],yogurt:['Йогурт греческий','г'],couscous:['Кускус','г'],bulgur:['Булгур','г'],
    turkey:['Филе индейки','г'],mince:['Говяжий фарш','г'],bacon:['Бекон','г'],mustard:['Горчица','г'],
    mayonnaise:['Майонез','г'],cocoa:['Какао-порошок','г'],starch:['Кукурузный крахмал','г'],
    baking:['Разрыхлитель теста','г'],yeast:['Дрожжи сухие','г'],pita:['Лаваш','г']
  };
  const supplemental=Object.fromEntries(Object.entries(extra).map(([k,[name,unit]])=>[k,{name,unit,extra:true,split:0}]));
  const aliases={
    o:'овсянка|хлопья овсяные|геркулес',a:'яблоко',e:'яйцо|яйца куриные|куриные яйца|яйцо куриное|куриное яйцо',
    t:'помидор|помидоры|томат|свежие помидоры',r:'рис белый|рис длиннозерный|белый рис',
    c:'куриная грудка|грудка куриная|филе куриное|филе грудки|филе куриной грудки|филе цыпленка|филе курицы',
    p:'картошка|картофелина',u:'репчатый лук|лук репчатый|луковица',l:'чечевица красная',g:'крупа гречневая|гречневая крупа|гречка ядрица',
    q:'спагетти|пенне|паста|макаронные изделия|макароны из твердых сортов пшеницы|фузилли',
    v:'масло подсолнечное|рафинированное подсолнечное масло|растительное масло|масло растительное',h:'соль поваренная|поваренная соль|пищевая соль',
    z:'кабачок',k:'белокочанная капуста|капуста белокочанная',cucumber:'огурец|свежий огурец|огурцы свежие',
    cheese:'полутвердый сыр|сыр полутвердый',pepper:'перец болгарский|болгарский перец|перец сладкий|перец сладкий болгарский',
    flour:'мука|мука пшеничная',parmesan:'сыр пармезан|тертый пармезан|пармезан тертый',
    mozzarella:'сыр моцарелла', feta:'фета',butter:'масло сливочное',olive:'масло оливковое',soy:'соус соевый',
    dill:'зелень укропа',parsley:'зелень петрушки',garlic:'чеснок свежий',onionGreen:'лук зеленый',eggplant:'баклажан',freshMushroom:'шампиньоны|свежие шампиньоны',
    tomatoPaste:'паста томатная',sugar:'сахарный песок|сахар песок',blackPepper:'черный молотый перец|молотый черный перец|черный перец молотый',
    banana:'банан',yogurt:'греческий йогурт',mince:'фарш говяжий',turkey:'филе грудки индейки',baking:'разрыхлитель',yeast:'сухие дрожжи'
  };
  const normalize=s=>String(s||'').toLowerCase().replace(/ё/g,'е').replace(/["«».,()]/g,' ').replace(/[-\s]+/g,' ').replace(/\s+%/g,'%').trim();
  const catalog={...globalThis.FamilyMenuData.items,...supplemental};
  const index=new Map();
  for(const [key,item] of Object.entries(catalog)){
    index.set(normalize(item.name),key);
    for(const word of (aliases[key]||'').split('|'))if(word)index.set(normalize(word),key);
  }
  // Piece weights mirror the planner's stock controls. Conversions for
  // spoons and weight/volume are estimates, explicitly shown in the UI.
  const pieces={a:160,t:120,z:300,p:150,w:80,u:100,k:1000,b:400,cucumber:120,pepper:150,lemon:110,banana:150};
  const tablespoon={v:15,olive:15,soy:15,m:15,flour:10,y:15,butter:15,sugar:13,tomatoPaste:15,mayonnaise:15,h:18};
  function convert(item){
    if(typeof item==='string')item={name:item};
    const name=String(item.name||item.raw||'').trim(),key=index.get(normalize(name));
    const q=String(item.quantity??'').trim().replace(',','.');
    let amount=/^\d+(?:\.\d+)?$/.test(q)?Number(q):0,unit=normalize(item.unit);
    if(['кг','kg','килограмм','килограмма'].includes(unit)){amount*=1000;unit='г';}
    if(['л','l','литр','литра'].includes(unit)){amount*=1000;unit='мл';}
    if(['гр','g','грамм','грамма','граммов'].includes(unit))unit='г';
    if(['шт','штучки','штуки','штука','штук','pcs'].includes(unit))unit='шт.';
    if(['ml','миллилитров'].includes(unit))unit='мл';
    if(!unit&&key==='e')unit='шт.';
    let approx=key==='v'&&['растительное масло','масло растительное'].includes(normalize(name));
    const spoons={'ст л':1,'столовая ложка':1,'столовых ложек':1,'ч л':1/3,'чайная ложка':1/3};
    if(key&&amount>0){
      const convertBy=unit==='шт.'?pieces[key]:key==='garlic'&&/^зуб(?:чик|чика|чиков|ок|ка)$/.test(unit)?4:
        (key==='olive'||key==='v')&&unit==='г'?1/0.92:
        unit==='ч л'&&key==='blackPepper'?2:unit==='ч л'&&key==='baking'?4:
        Object.hasOwn(spoons,unit)?spoons[unit]*tablespoon[key]:0;
      if(convertBy){amount=+(amount*convertBy).toFixed(4);unit=catalog[key].unit;approx=true;}
    }
    const known=key && unit===catalog[key].unit && amount>0 && amount<=100000 && Number.isFinite(amount);
    return {key,name,approx,amount:known?amount:null,unit:known?unit:item.unit||'',quantity:item.quantity??'',water:/^(?:питьевая вода|вода|кипяток|вода питьевая)$/.test(normalize(name))};
  }
  globalThis.MenuProducts=Object.freeze({catalog,supplemental,normalize,convert});
})();
