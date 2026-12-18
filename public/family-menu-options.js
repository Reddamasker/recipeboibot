// Shared visual choices in the web questionnaire and the messenger setting screen.
(() => {
  const productGroups=[
    ['Овощи и фрукты','a t z p w u k cucumber pepper beet mushroom broccoli cauliflower pumpkin spinach'],
    ['Мясо и рыба','c f beef pork'],
    ['Молочные продукты и яйца','m e s y cheese'],
    ['Хлеб, крупы и бобовые','b o r q g l flour beans peas'],
    ['Масло и приправы','v h']
  ];
  const groups=productGroups.map(([name,keys])=>[name,keys.split(' ').filter(k=>Object.hasOwn(globalThis.FamilyMenuData.items,k))]);
  const others=Object.keys(globalThis.FamilyMenuData.items).filter(k=>!groups.some(([,keys])=>keys.includes(k)));
  if(others.length)groups.push(['Другие продукты',others]);
  const names={a:'apple',t:'tomato',z:'zucchini',p:'potato',w:'carrot',u:'onion',k:'cabbage',m:'milk',e:'egg',
    c:'chicken',f:'fish',s:'curd',l:'lentils',r:'rice',q:'pasta',g:'buckwheat'};
  const byVersion={
    'ingredients-v2':'beef cheese chicken egg fish mushroom pork potato rice tomato',
    'ingredients-v3':'pasta',
    'ingredients-v4':'apple beans beet buckwheat cabbage cucumber curd lentils milk peas zucchini',
    'variant2':'onion carrot'
  };
  const assets={};
  for(const key of Object.keys(globalThis.FamilyMenuData.items)){
    const name=names[key]||key;
    const set=Object.keys(byVersion).find(v=>byVersion[v].split(' ').includes(name));
    if(set)assets[key]=`/assets/filters/${set}/${name}.webp`;
  }
  const paths={
    any:'M4 17h24M6 17a10 10 0 0 1 20 0M16 7V4m-2 0h4M7 21l2 3h14l2-3M11 13l2-2',
    quick:'M16 7a10 10 0 1 0 7 3M13 3h6m-3 0v4M23 9l2-2m-9 5v6l4 2M2 12h5M2 18h3',
    simple:'M5 10h22l-3 16H8zM10 10l4-6m8 6-4-6M12 15l1 6m7-6-1 6',
    variety:'M5 5h8v8H5zM19 5h8v8h-8zM5 19h8v8H5zM19 23l4-5 5 5-5 5z',
    adults:'M15 10a5 5 0 1 1-10 0 5 5 0 1 1 10 0M2 26v-2a8 7 0 0 1 16 0v2M20 6a5 5 0 0 1 0 10m2 3q7 1 7 7',
    kids:'M5 16a11 11 0 1 1 22 0 11 11 0 1 1-22 0M16 5c-1 7 8 5 4 1M12 15v1m8-1v1m-7 4q3 3 6 0',
    stove:'M4 4h24v24H4zM8 11a4 4 0 1 1 8 0 4 4 0 1 1-8 0m11 10a3 3 0 1 1 6 0 3 3 0 1 1-6 0M8 23h2m3 0h1m8-15v3',
    oven:'M5 3h22v26H5zM5 11h22M10 7h1m4 0h1m5 0h1M10 16h12v8H10z',
    airfryer:'M5 18V10q0-6 6-6h10q6 0 6 6v8l-2 8q-1 2-4 2H11q-3 0-4-2zM5 15h22M13 15h6v8h-6zM12 10h3m4 0h1',
    multi:'M5 14h22v8q0 5-6 5H11q-6 0-6-5zM4 14q0-7 7-7h10q7 0 7 7M12 7V4h8v3M2 17h3m22 0h3m-18 2h8v4h-8z',
    microwave:'M3 7h26v19H3zM22 7v19M7 12h11v9H7zM25 12v1m0 4v1m0 4v1',
    grill:'M4 16h24l-3 7H7zM9 23l-2 5m16-5 2 5M5 16l2-5h18l2 5M10 6q-2-2 0-4m6 4q-2-2 0-4m6 4q-2-2 0-4',
    steam:'M5 13h22l-2 6H7zM7 19h18l-2 8H9zM3 13q3-5 13-5t13 5M12 5q-2-2 0-3m7 3q-2-2 0-3M14 23h4'
  };
  const icon=k=>`<svg class="family-symbol" aria-hidden="true" viewBox="0 0 32 32" width="32" height="32"><path d="${paths[k]}" stroke="currentColor" fill="none" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const art={
    b:'<g transform="rotate(-32 32 32)"><rect x="3" y="18" width="58" height="29" rx="14" fill="#c98131"/><rect x="4" y="17" width="56" height="25" rx="12" fill="#eaa551"/><path d="M17 25l5 8m5-8 5 8m5-8 5 8" stroke="#ffe0a2" stroke-width="5" stroke-linecap="round"/></g>',
    y:'<path d="M6 30q4 27 26 27t26-27" fill="#94b7cc"/><ellipse cx="32" cy="30" rx="26" ry="12" fill="#c8dbe2"/><ellipse cx="32" cy="31" rx="23" ry="10" fill="#fffdf3"/><path d="M11 30q9-2 17-17 1 8 12 5l12 12" fill="#faf6e9"/><path d="M17 31q9-6 19-4t11 5" fill="none" stroke="#dedaca" stroke-width="2"/>',
    v:'<path d="M25 12h14v9l8 9v23q0 5-5 5H22q-5 0-5-5V30l8-9z" fill="#ffdd72" stroke="#d3a43a" stroke-width="2"/><rect x="22" y="5" width="20" height="10" rx="3" fill="#387752"/><path d="M17 32h30v17H17z" fill="#fff3bc"/><circle cx="32" cy="40" r="7" fill="#e1942b"/><circle cx="32" cy="40" r="4" fill="#81553a"/>',
    h:'<path d="M17 21h30l4 33q-16 7-38 0z" fill="#e8eff4" stroke="#c3cede" stroke-width="2"/><rect x="15" y="10" width="34" height="14" rx="5" fill="#8191ac"/><path d="M23 15h2m5 0h2m5 0h2" stroke="#324064" stroke-width="3"/><path d="M16 32h32l1 15H15z" fill="#90bfe4"/>',
    pepper:'<path d="M32 22q4-9 0-14" stroke="#467740" stroke-width="7" fill="none"/><path d="M32 19Q3 10 13 43t19 10q16 12 20-13t-20-21" fill="#e4462d"/><ellipse cx="23" cy="33" rx="8" ry="14" fill="#f96747"/>',
    flour:'<path d="M15 7h34l-3 12q9 11 7 38H11q-2-27 7-38z" fill="#e4bd8c"/><path d="M17 19h30M32 48V27m0 6-6-5m6 12 7-6m-7 11-7-6" fill="none" stroke="#956534" stroke-width="3"/>',
    pumpkin:'<path d="M32 22q5-6-1-15" stroke="#5d7940" stroke-width="6"/><ellipse cx="32" cy="36" rx="29" ry="19" fill="#e5801e"/><ellipse cx="32" cy="36" rx="19" ry="21" fill="#fa9a2c"/><ellipse cx="32" cy="37" rx="9" ry="20" fill="#ffb331"/>',
    spinach:'<path d="M30 54Q-7 17 20 14q15-1 14 29Q39 7 52 16T30 54" fill="#4a8d44"/><path d="M31 55 18 24m13 31 16-30" stroke="#8cc15e" stroke-width="3"/>'
  };
  function product(k){
    const src=globalThis.FamilyIngredientAssets?.[k]||assets[k];
    if(src)return `<img class="family-product" alt="" src="${src}">`;
    const veg=`<path d="M15 28l13 27h8l14-28" fill="#82ae51"/><g fill="${k==='cauliflower'?'#ebdfbd':'#488441'}"><circle cx="18" cy="26" r="13"/><circle cx="46" cy="26" r="13"/><circle cx="32" cy="17" r="14"/><circle cx="31" cy="31" r="13"/></g>`;
    return `<svg class="family-product" viewBox="0 0 64 64" aria-hidden="true" width="48" height="48">${art[k]||veg}</svg>`;
  }
  const labels={a:'Яблоки',t:'Помидоры',z:'Кабачки',u:'Лук',v:'Масло',o:'Овсянка',f:'Минтай',l:'Чечевица',k:'Капуста',
    cheese:'Сыр',cucumber:'Огурцы',mushroom:'Шампиньоны',beet:'Свёкла',beans:'Фасоль',peas:'Горошек',beef:'Говядина',pork:'Свинина',
    broccoli:'Брокколи',cauliflower:'Цветная капуста',pepper:'Перец',pumpkin:'Тыква',spinach:'Шпинат',flour:'Мука'};
  const label=k=>labels[k]||globalThis.FamilyMenuData.items[k].name;
  globalThis.FamilyOptions={groups,assets,icon,product,label};
})();
