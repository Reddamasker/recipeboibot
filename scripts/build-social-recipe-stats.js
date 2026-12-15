// Rebuild the public snapshots from reviewed releases. No user collections or drafts.
import { readFileSync } from 'node:fs';
import sources from '../src/editorial-sources.json' with { type: 'json' };
import { catalogVideoUrl } from '../src/catalog-video-source.js';

export function editorialSnapshots(){
const snapshots = {};
for (const report of ['external-recipes-20261121', 'vk-english-20261122', 'instagram-recipes-20261122']) {
  const rows = JSON.parse(readFileSync(new URL('../reports/' + report + '/outcomes.json', import.meta.url)));
  const date = report.slice(-8).replace(/(....)(..)(..)/, '$1-$2-$3');
  for (const row of rows.filter(r => r.status === 'published')) {
    const id = row.catalog.split('/').pop();
    const shorts = /^https:\/\/www\.youtube\.com\/shorts\/[\w-]{11}$/.test(row.url);
    if ((!catalogVideoUrl(row.url) && !shorts) || sources[id]?.sourceUrl !== row.url || snapshots[id]) throw Error('Check source ' + id);
    snapshots[id] = { url:row.url, author:sources[id].sourceName.split(' · ')[0], views:row.views, likes:row.likes ?? null, date };
  }
}
return Object.values(snapshots);
}
