// The review gallery is local only. Public routes share the approved site tracker and assets.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../',import.meta.url));
export const names = ['video','collection','menu','week'];
const routes = JSON.stringify(names.map(name => '/my-recipes/'+name+'/'));
const shared = '/my-recipes/offer-assets/';
const read = f => readFileSync(join(root,f),'utf8').replaceAll('\r\n','\n');
function replace(s,a,b) {
  if(s.split(a).length!==2)throw Error('Check landing contract: '+a);
  return s.replace(a,()=>b);
}
function analytics(){
  const gate = '!'+routes+'.includes(location.pathname)';
  let tracker = read('public/landing-metrics.js');
  // Do not mix coordinates with an unrelated layout in the dashboard.
  tracker=replace(tracker,"void import('/landing-heatmap.js?v=1').then(module => module.start(visitId)).catch(() => {});",'');
  tracker=replace(tracker,'window.recipeHeroExperiment?.observe(visitId);','');
  tracker=tracker.replaceAll("import('/landing-", "import('"+shared+"landing-");
  let metrika=replace(read('public/landing-metrika.js'),"!['/','/index.html'].includes(location.pathname)",gate);
  metrika=replace(metrika,'params: { recipe_visit_id: linkedVisit,','params: { recipe_visit_id: linkedVisit, recipe_offer: root.dataset.offer,');
  metrika=replace(metrika,"const goals = new Set();",read('landing/offers/demo-events.js')+'\n  const goals = new Set();');
  const metricool=replace(read('public/landing-metricool.js'),"!['/', '/index.html'].includes(location.pathname)",gate);
  const frame=replace(read('landing/my-recipes/metrika-frame.js'),"location.pathname !== '/my-recipes/'",gate);
  const entry=`if (window.top!==window.self) {\n${frame}\n} else if (${routes}.includes(location.pathname)) {
    let internal=false;
    try{internal=Number(localStorage.getItem('recipe-landing-internal-until'))>Date.now()}catch{}
    if(!internal){\n${tracker}\n}
  }`;
  return {'metrics.js':entry,'landing-metrika.js':metrika,'landing-metricool.js':metricool};
}
export function buildOffers(counter) {
  if (!/^[1-9]\d{0,14}$/.test(counter))throw Error('Public counter required');
  const staging=mkdtempSync(join(tmpdir(),'dishfinder-offers-'));
  try{
    execFileSync(process.execPath,[join(root,'landing/offers/preview.mjs'),staging],{cwd:root});
    const files=analytics();
    for(const name of names){
      let html=readFileSync(join(staging,name+'.html'),'utf8')
        .replace(/\b(src|href|poster)="assets\//g, '$1="'+shared);
      html=replace(html,'<link rel="stylesheet" href="page.css">','<meta name="yandex-metrika-counter" content="'+counter+'"><link rel="stylesheet" href="'+shared+'page.css">');
      html=replace(html,'<script defer src="page.js"></script>','<script defer src="'+shared+'page.js"></script><script defer src="'+shared+'metrics.js"></script>');
      files[name+'.html']=html;
    }
    for(const name of readdirSync(join(staging,'assets')))files[name]=readFileSync(join(staging,'assets',name));
    files['page.js']=readFileSync(join(staging,'page.js'));
    // The local preview keeps fonts in assets/. The published CSS sits beside them.
    files['page.css']=Buffer.from(readFileSync(join(staging,'page.css'),'utf8').replaceAll('url(assets/','url('));
    return files;
  }finally{rmSync(staging,{recursive:true,force:true})}
}
if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const [target,counter]=process.argv.slice(2);
  const files=buildOffers(counter);
  mkdirSync(target);
  for(const [name,bytes] of Object.entries(files))writeFileSync(join(target,name),bytes);
}
