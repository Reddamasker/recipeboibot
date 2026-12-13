import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deployFromCloud } from './cloud-deploy.js';

const day = 86400000;
const change = (a, b) => a == null || b == null ? null : a - b;

// Optional reconciled MSK daily totals. Import costs include all failed calls,
// retries and fallback for that cohort of jobs. Never infer billing from tokens.
function costs(rows, window) {
  const sums = { yandexRub: 0, openaiRub: 0, importRub: 0, retries: 0 };
  for (let at = Date.parse(window.from); at <= Date.parse(window.through); at += day) {
    const row = rows?.[new Date(at).toISOString().slice(0, 10)];
    for (const key of Object.keys(sums)) {
      if (sums[key] === null) continue;
      const n = row?.[key];
      if (n == null) sums[key] = null;
      else if (!Number.isFinite(n) || n < 0 || (key === 'retries' && !Number.isSafeInteger(n))) throw Error('Invalid billing value');
      else sums[key] += n;
    }
  }
  const { yandexRub, openaiRub, importRub, retries } = sums;
  return { yandexRub, openaiRub, retries, billedRub: yandexRub == null || openaiRub == null ? null : yandexRub + openaiRub,
    importRub, rubPerImport: importRub != null && window.imports?.ready ? importRub / window.imports.ready : null };
}

function compare(a, b) {
  const cost = change(a.costs.rubPerImport, b.costs.rubPerImport);
  return { d1Points: change(a.d1?.percent, b.d1?.percent), d7Points: change(a.d7?.percent, b.d7?.percent),
    active: change(a.events?.active, b.events?.active), ready: change(a.imports?.ready, b.imports?.ready),
    errorPoints: change(a.events?.errorPercent, b.events?.errorPercent),
    billedRub: change(a.costs.billedRub, b.costs.billedRub), rubPerImport: cost,
    costPercent: cost != null && b.costs.rubPerImport ? 100 * cost / b.costs.rubPerImport : null };
}

// Only accept aggregate fields from the two fixed SSH commands. Dates are
// checked against the reporting day, not the clock of the remote container.
function validate(report, platform, today) {
  const keys = (value, names) => {
    const expected = names.split(' ');
    if (!value || Array.isArray(value) || Object.keys(value).length !== expected.length ||
        !expected.every(key => Object.hasOwn(value, key))) throw Error('Unexpected review schema');
  };
  const counts = (value, names, rates = []) => {
    keys(value, names);
    for (const [k, n] of Object.entries(value)) {
      if (rates.includes(k) ? n !== null && !(Number.isFinite(n) && n >= 0 && n <= 100)
        : !Number.isSafeInteger(n) || n < 0) throw Error('Invalid review counter');
    }
  };
  const date = ago => new Date(Date.parse(today) - ago * day).toISOString().slice(0, 10);
  const timestamp = value => new Date(value).toISOString() === value;
  keys(report, 'version platform source timeZone generatedAt latestEventAt windows survey');
  if (report.version !== 1 || report.source !== 'SQLite' || report.platform !== platform ||
      report.timeZone !== 'Europe/Moscow' || !timestamp(report.generatedAt) ||
      (report.latestEventAt !== null && !timestamp(report.latestEventAt)) ||
      new Date(Date.parse(report.generatedAt) + 10800000).toISOString().slice(0, 10) !== today) throw Error('Wrong source or date');
  const periods = { yesterday: [1, 1], previousDay: [2, 2], weekAgo: [8, 8], last7: [7, 1], previous7: [14, 8] };
  keys(report.windows, Object.keys(periods).join(' '));
  for (const [name, [from, through]] of Object.entries(periods)) {
    const w = report.windows[name];
    keys(w, 'from through d1 d7 newAccounts events imports cards payments web provider');
    if (w.from !== date(from) || w.through !== date(through)) throw Error('Wrong date range');
    for (const lag of [1, 7]) {
      const r = w['d' + lag];
      if (r === null) continue;
      const { from: first, through: last, ...numbers } = r;
      counts(numbers, 'eligible returned percent', ['percent']);
      if (first !== date(from + lag) || last !== date(through + lag) || r.returned > r.eligible ||
          r.percent !== (r.eligible ? 100 * r.returned / r.eligible : null)) throw Error('Invalid retention');
    }
    counts({ newAccounts: w.newAccounts }, 'newAccounts');
    if (w.payments !== null) counts({ payments: w.payments }, 'payments');
    if (w.events !== null) {
      counts(w.events, 'active attempts errors serverErrors errorPercent', ['errorPercent']);
      const { attempts, errors, serverErrors, errorPercent } = w.events;
      if (serverErrors > errors || errors > attempts || errorPercent !== (attempts ? 100 * errors / attempts : null)) {
        throw Error('Invalid event counts');
      }
    }
    if (w.imports !== null) {
      counts(w.imports, 'jobs ready failed pending readyPercent', ['readyPercent']);
      const { jobs, ready, failed, pending, readyPercent } = w.imports;
      if (ready + failed + pending !== jobs || readyPercent !== (jobs ? 100 * ready / jobs : null)) throw Error('Invalid import counts');
    }
    if (w.cards !== null) counts(w.cards, 'imported generated');
    if (w.web !== null) {
      keys(w.web, 'visits catalogSessionsOpened d1 d7');
      if (platform !== 'telegram' || w.web.d1 !== null || w.web.d7 !== null) throw Error('Invalid web scope');
      for (const n of [w.web.visits, w.web.catalogSessionsOpened]) if (n !== null) counts({ n }, 'n');
    }
    if (w.provider !== null) {
      const { byModel, ...total } = w.provider;
      counts(total, 'calls errors');
      const families = ['yandex/flash','yandex/alice','yandex/qwen','yandex/speechkit','yandex/art','yandex/other','openai','unknown'];
      if (!Array.isArray(byModel) || byModel.length > families.length) throw Error('Invalid provider list');
      for (const { family, ...numbers } of byModel) {
        if (!families.includes(family)) throw Error('Unknown provider');
        counts(numbers, 'calls errors missingUsage input cached output');
        if (numbers.errors > numbers.calls || numbers.missingUsage > numbers.calls) throw Error('Invalid provider counts');
      }
      if (['calls', 'errors'].some(k => total[k] !== byModel.reduce((n, r) => n + r[k], 0))) throw Error('Invalid provider total');
    }
  }
  if (report.survey !== null) {
    const { since, answers, ...s } = report.survey;
    counts(s, 'selected sent accepted declined finished problems');
    counts(answers, 'ok how error wrong later');
    if (!timestamp(since) || s.sent > s.selected || s.accepted + s.declined > s.sent ||
        s.finished > s.accepted || s.problems > s.finished) throw Error('Invalid survey');
  }
}

export function dailyReview(fetchReport, ledger = {}, at = Date.now()) {
  const today = new Date(at + 10800000).toISOString().slice(0, 10);
  const review = {};
  for (const platform of ['telegram', 'max']) {
    try {
      const report = fetchReport(platform === 'telegram' ? 'production' : 'max');
      validate(report, platform, today);
      const w = report.windows;
      for (const window of Object.values(w)) window.costs = costs(ledger[platform], window);
      report.changes = { day: compare(w.yesterday, w.previousDay), weekAgo: compare(w.yesterday, w.weekAgo),
        weeks: compare(w.last7, w.previous7) };
      review[platform] = report;
    } catch {
      review[platform] = null;
    }
  }
  return review;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ledger = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], 'utf8')) : {};
  const data = dailyReview(contour => deployFromCloud(contour, '--review'), ledger);
  console.log(JSON.stringify(data, null, 2));
  if (!data.telegram || !data.max) {
    console.error('Incomplete daily review: check the SSH review command, report freshness and billing file.');
    process.exitCode = 1;
  }
}
