// One-off public checks. No alert delivery, private URLs or campaign parameters.
import { parseArgs } from 'node:util';
import { measureFullPage, measureOperators } from './operator-route-monitor.mjs';
import { names } from './build-offers.js';

const networks = [
  { asn: 8359, name: 'МТС' }, { asn: 3216, name: 'Билайн' },
  { asn: 25513, name: 'МГТС' }, { asn: 12389, name: 'Ростелеком' },
];
export const landings = [
  ['/', '<title>Твои Рецепты —'],
  ['/my-recipes/', '<title>Твои рецепты — от идеи на ужин'],
  ...names.map(name => ['/my-recipes/' + name + '/', 'data-offer="' + name + '"']),
];

export async function checkLanding(url, marker, external, full = measureFullPage, remote = measureOperators) {
  const { outcome, status, complete, markerFound, bytes, error } = await full(url, marker);
  const document = { outcome, status, complete, markerFound, bytes, error };
  const report = { url, document, ok: document.outcome === 'up' };
  if (external) {
    try {
      const { id, probes } = await remote(url, networks, marker);
      report.measurement = id;
      report.operators = probes.map(({ asn, name, city, status, outcome }) => ({ asn, name, city, status, outcome }));
      report.ok &&= networks.every(({ asn }) => probes.some(p => p.asn === asn && p.outcome === 'up'));
    } catch (error) {
      report.error = error.message;
      report.ok = false;
    }
  }
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { operators: { type: 'boolean' }, alternate: { type: 'boolean' } } });
  const origin = values.alternate ? 'https://dishfinder.ru:8443' : 'https://dishfinder.ru';
  let limited = false;
  for (const [path, marker] of landings) {
    const report = await checkLanding(origin + path, marker, values.operators && !limited);
    if (limited) {
      report.error = 'Operator checks skipped after Globalping HTTP 429';
      report.ok = false;
    }
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
    if (report.error === 'Globalping HTTP 429') limited = true;
  }
}
