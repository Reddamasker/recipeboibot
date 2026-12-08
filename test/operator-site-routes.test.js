import assert from 'node:assert/strict';
import test from 'node:test';
import { httpOutcome, routeTargets } from '../scripts/operator-route-monitor.mjs';

test('operator checks use the public website and Telegram menu on 8443', () => {
  const [site, menu, legacy] = routeTargets(0);
  assert.equal(site.url, 'https://dishfinder.ru:8443/');
  assert.equal(menu.url, 'https://dishfinder.ru:8443/app?view=collection&v=production-1');
  assert.equal(legacy.url, 'https://dishfinder.ru/');
  assert.equal(legacy.redirect, site.url);
  assert.equal(legacy.stateKey, 'Сайт dishfinder.ru');
  const rotation = site.networks.map((_, cycle) => {
    const [,, nextLegacy] = routeTargets(cycle);
    assert.equal(nextLegacy.networks.length, 1);
    return nextLegacy.networks[0].asn;
  });
  assert.deepEqual(rotation, site.networks.map(network => network.asn));
});

test('legacy route requires a permanent redirect to the exact public URL', () => {
  const redirect = 'https://dishfinder.ru:8443/';
  function result(statusCode, location) {
    return { status: 'finished', statusCode, headers: { location } };
  }
  assert.equal(httpOutcome(result(301, redirect), redirect), 'up');
  assert.equal(httpOutcome(result(308, redirect), redirect), 'up');
  assert.equal(httpOutcome(result(302, redirect), redirect), 'down');
  assert.equal(httpOutcome(result(301, 'https://dishfinder.ru/'), redirect), 'down');
  assert.equal(httpOutcome(result(200), redirect), 'down');
  assert.equal(httpOutcome(result(200)), 'up');
  assert.equal(httpOutcome(result(301, redirect)), 'down');
  assert.equal(httpOutcome({ status: 'failed', rawOutput: 'ETIMEDOUT' }, redirect), 'down');
  assert.equal(httpOutcome(undefined, redirect), 'unknown');
});
