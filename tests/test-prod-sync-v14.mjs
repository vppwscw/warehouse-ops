'use strict';
// Step 14 headless self-check: per-tab Sync.gs (mocked Apps Script), chunk resume, retry, status writes,
// prod-ingest new actions + PostgREST error code on 502, Productivity stall banner. No network, no DB.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ROOT = new URL('..', import.meta.url);
let passed = 0; const ok = (name) => { passed++; console.log('ok -', name); };

// ---------- Apps Script mock ----------
function makeEnv({ sheets, server }) {
  const props = new Map([['INGEST_URL', 'https://ingest.invalid'], ['SYNC_SECRET', 'test-only']]);
  const triggers = []; const sleeps = []; const calls = [];
  let uuid = 0;
  const range = (rows, r, c, nr, nc) => ({ getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (rows[r - 1 + i] || [])[c - 1 + j] ?? '')) });
  const sheetObj = (rows) => ({ getLastRow: () => rows.length, getRange: (r, c, nr, nc) => range(rows, r, c, nr, nc), getName: () => 'x' });
  const ctx = {
    console: { log: () => {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, String(v)), deleteProperty: (k) => props.delete(k) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: (n) => (sheets[n] ? sheetObj(sheets[n]) : null), getSheets: () => Object.keys(sheets).map((n) => ({ getName: () => n })) }) },
    Utilities: {
      getUuid: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, '0')}`,
      sleep: (ms) => sleeps.push(ms),
      formatDate: (d, _tz, _f) => d.toISOString().slice(0, 10),
      computeDigest: (_a, s) => [...createHash('md5').update(s, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
      DigestAlgorithm: { MD5: 'MD5' }, Charset: { UTF_8: 'UTF8' }
    },
    UrlFetchApp: { fetch: (_url, opt) => { const p = JSON.parse(opt.payload); calls.push(p); const [code, body] = server(p, calls); return { getResponseCode: () => code, getContentText: () => JSON.stringify(body) }; } },
    ScriptApp: {
      getProjectTriggers: () => triggers.map((t) => ({ getHandlerFunction: () => t.fn, _t: t })),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t._t), 1),
      newTrigger: (fn) => { const t = { fn }; return { timeBased: () => ({ everyMinutes: (m) => ({ create: () => { t.every = m; triggers.push(t); } }), everyHours: (h) => ({ create: () => { t.every = h * 60; triggers.push(t); } }), everyDays: () => ({ atHour: () => ({ create: () => { t.daily = true; triggers.push(t); } }) }) }) }; }
    },
    Date, JSON, Math, Number, String, Array, Object, Map, Set, Error
  };
  ctx.module = { exports: {} };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('apps-script/Sync.gs', ROOT), 'utf8'), ctx);
  return { api: ctx.module.exports, props, triggers, sleeps, calls, ctx };
}
const okServer = (p) => (p.action === 'resume' ? [200, { ok: true, next_seq: 0 }] : p.action === 'commit' ? [200, { ok: true, inserted: p.row_count, db_rows: p.row_count }] : [200, { ok: true }]);
const statusCalls = (calls, tab) => calls.filter((c) => c.action === 'status' && c.tab === tab).map((c) => c.fields);
const header = (n) => Array(n).fill('h');
const SHEETS = {
  'OVERVIEW DATA': [header(16), ['2026-12-10', ...Array(15).fill(1)], ['2026-12-11', ...Array(15).fill(2)]],
  'Actual Receive': [header(11), ['C1', '2026-12-10', '01:00:00', 1, 5, 'M', '2026-12-10', 2, 'N', 'G1', 0]],
  'Receive Location': [header(18), ...Array.from({ length: 4500 }, (_, i) => ['2026-12-10', 'I' + i, 'd', 'b', 1, 'm', 'l', 'v', 'c', 's', 'e', '2026-12-10', '', 1, 'L', 'x', 1, 'N'])],
  'Top 10 Receive': [header(4), ['2026-12-10', 'M', 'B', 2], ['2026-12-10', 'M', 'B', 3]],
  'Stock Remaining': [Array(31).fill('h'), [...Array(25).fill(''), '2026-12-11', 'IT1', 5, 'B', 1, 'M']]
};

// 1) per-tab sync: each entry syncs only its own tab, status written at start and end with sheet_rows
{
  const env = makeEnv({ sheets: SHEETS, server: okServer });
  const entries = { overview: 'syncOverview', actual_receive: 'syncActualReceive', top10_daily: 'syncTop10', stock_remaining: 'syncStock' };
  for (const [tab, fn] of Object.entries(entries)) {
    env.calls.length = 0;
    const out = env.api[fn]();
    assert.equal(out.status, 'ok', tab);
    assert.ok(env.calls.every((c) => c.tab === tab), `${tab} touches only its own tab`);
    const st = statusCalls(env.calls, tab);
    assert.equal(st[0].status, 'partial'); assert.equal(st.at(-1).status, 'ok');
    assert.ok(st.at(-1).sheet_rows > 0 && st.at(-1).db_rows === st.at(-1).sheet_rows, `${tab} sheet_rows=db_rows`);
  }
  assert.equal(env.api.syncOverview().status, 'unchanged', 'same hash -> unchanged (still writes status)');
  ok('per-tab sync x4 + status start/end + sheet_rows + unchanged');
  env.api.setupTriggers();
  assert.deepEqual(env.triggers.filter((t) => !t.daily).map((t) => [t.fn, t.every]).sort(), [['syncActualReceive', 10], ['syncOverview', 5], ['syncReceiveLocation', 10], ['syncStock', 60], ['syncTop10', 10]]);
  env.triggers.splice(env.triggers.findIndex((t) => t.fn === 'syncTop10'), 1);
  assert.deepEqual([...env.api.checkTriggers()], ['top10_daily']);
  ok('setupTriggers 5 own triggers + checkTriggers re-creates missing');
}

// 2) missing tab -> status missing_tab in DB; other tabs unaffected
{
  const env = makeEnv({ sheets: { 'OVERVIEW DATA': SHEETS['OVERVIEW DATA'] }, server: okServer });
  assert.equal(env.api.syncActualReceive().status, 'missing_tab');
  assert.equal(statusCalls(env.calls, 'actual_receive').at(-1).status, 'missing_tab');
  assert.equal(env.api.syncOverview().status, 'ok');
  ok('missing_tab logged, other tab still ok');
}

// 3) receive_location resumable chunks across runs (deadline hit mid-send)
{
  const staged = new Map();
  const server = (p) => {
    if (p.action === 'stage') { staged.set(p.seq, p.rows.length); return [200, { ok: true }]; }
    if (p.action === 'resume') return [200, { ok: true, next_seq: staged.size ? Math.max(...staged.keys()) + 1 : 0 }];
    if (p.action === 'commit') { assert.equal(staged.size, p.chunk_count, 'commit only after all chunks staged'); return [200, { ok: true, db_rows: p.row_count }]; }
    return [200, { ok: true }];
  };
  const env = makeEnv({ sheets: SHEETS, server });
  let t = 1_000_000; let stageCount = 0;
  const RealDate = Date;
  env.ctx.Date = class extends RealDate { static now() { return t; } };
  const origFetch = env.ctx.UrlFetchApp.fetch;
  env.ctx.UrlFetchApp.fetch = (u, o) => { const p = JSON.parse(o.payload); if (p.action === 'stage' && ++stageCount === 1) t += 301_000; return origFetch(u, o); };
  const run1 = env.api.syncReceiveLocation();
  assert.equal(run1.status, 'partial'); assert.equal(run1.next_seq, 1); assert.equal(staged.size, 1);
  const resume = JSON.parse(env.props.get('resume_receive_location'));
  t += 60_000;
  const run2 = env.api.syncReceiveLocation();
  assert.equal(run2.status, 'ok'); assert.equal(run2.sync_id, resume.sync_id, 'same sync_id reused');
  const stageSeqs = env.calls.filter((c) => c.action === 'stage').map((c) => c.seq);
  assert.ok(stageSeqs.length > 2); assert.deepEqual(stageSeqs, stageSeqs.map((_, i) => i), 'run 2 resumes at seq 1, no resend of seq 0');
  assert.equal(run2.db_rows, 4500); assert.equal(env.props.has('resume_receive_location'), false);
  ok('receive_location chunk resume across runs (seq 0 | 1..n), commit after all chunks');
}

// 4) retry x3 with backoff 2s/5s/10s on 5xx, PostgREST code kept; 4xx no retry; 3 errors pause tab
{
  let fails = 0;
  const env = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'stage' && fails++ < 2 ? [502, { error: 'stage_failed', code: '57014' }] : okServer(p)) });
  assert.equal(env.api.syncOverview().status, 'ok');
  assert.deepEqual(env.sleeps, [2000, 5000]); assert.equal(statusCalls(env.calls, 'overview').at(-1).retry_count, 2);
  ok('5xx retried, succeeds on 3rd try, retry_count sent');

  const env2 = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'stage' && p.tab === 'overview' ? [502, { error: 'stage_failed', code: '21000' }] : okServer(p)) });
  const out = env2.api.syncOverview();
  assert.equal(out.status, 'error'); assert.equal(out.error_code, '21000'); assert.deepEqual(env2.sleeps, [2000, 5000]);
  assert.equal(env2.calls.filter((c) => c.action === 'stage').length, 3, 'max 3 tries');
  env2.api.syncOverview(); env2.api.syncOverview();
  env2.calls.length = 0;
  assert.equal(env2.api.syncOverview().error_code, 'paused_after_3_errors');
  assert.equal(env2.calls.filter((c) => c.action === 'stage').length, 0, 'paused tab sends nothing');
  assert.equal(env2.api.syncTop10().status, 'ok', 'other tab unaffected');
  ok('3 tries max, PostgREST code in status, pause after 3 errors, other tab ok');

  const env3 = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'stage' ? [400, { error: 'invalid_row' }] : okServer(p)) });
  assert.equal(env3.api.syncOverview().status, 'error'); assert.deepEqual(env3.sleeps, []);
  ok('4xx not retried');
}

// 5) edge fn: new actions + PostgREST error code on 502 + stock history route
{
  const env = { PROD_SYNC_SECRET: randomUUID(), SUPABASE_URL: 'https://db.invalid', SUPABASE_SERVICE_ROLE_KEY: randomUUID() };
  globalThis.Deno = { serve(h) { globalThis.__h = h; }, env: { get: (k) => env[k] || '' } };
  const calls = []; let failNext = null;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (failNext) { const f = failNext; failNext = null; return new Response(JSON.stringify(f), { status: 400 }); }
    const name = String(url).split('/').pop();
    const body = name === 'prod_stage_resume_point' ? 3 : name === 'prod_raw_count' ? 7 : name === 'prod_check_stalls' ? [{ tab: 'overview', status: 'stalled', reason: 'trigger_dead' }] : name === 'prod_stage_rows' ? 1 : { ok: true };
    return new Response(JSON.stringify(body), { status: 200 });
  };
  await import('../supabase/functions/prod-ingest/index.ts?v14');
  const h = globalThis.__h; const sid = randomUUID();
  const req = (b) => h(new Request('https://f.invalid', { method: 'POST', headers: { 'content-type': 'application/json', 'x-sync-secret': env.PROD_SYNC_SECRET }, body: JSON.stringify(b) }));
  let r = await req({ action: 'status', sync_id: sid, tab: 'overview', fields: { status: 'ok', stage: 'L5', sheet_rows: 2, db_rows: 2 } });
  assert.equal(r.status, 200); assert.ok(calls.at(-1).url.endsWith('/prod_status_upsert')); assert.equal(calls.at(-1).body.p_fields.sheet_rows, 2);
  r = await req({ action: 'status', sync_id: sid, tab: 'overview', fields: { status: 'ok', evil: 1 } });
  assert.equal(r.status, 400, 'unknown status field rejected');
  r = await req({ action: 'resume', sync_id: sid, tab: 'receive_location' });
  assert.equal((await r.json()).next_seq, 3);
  r = await req({ action: 'stall_check', sync_id: sid, tab: 'overview' });
  assert.equal((await r.json()).stalled[0].reason, 'trigger_dead');
  r = await req({ action: 'commit', sync_id: sid, tab: 'stock_remaining', chunk_count: 1, row_count: 1, tab_hash: '0123456789abcdef0123456789abcdef' });
  assert.ok(calls.at(-1).url.endsWith('/prod_commit_stock_history'), 'stock uses history commit');
  assert.equal(calls.at(-1).body.p_chunk_count, 1); assert.equal(calls.at(-1).body.p_row_count, 1);
  r = await req({ action: 'commit', sync_id: sid, tab: 'overview', chunk_count: 1, row_count: 1, tab_hash: '0123456789abcdef0123456789abcdef' });
  assert.ok(calls.at(-1).url.endsWith('/prod_raw_count')); assert.equal((await r.json()).db_rows, 7, 'r1 A: commit returns real DB count');
  failNext = { code: '21000', message: 'ON CONFLICT DO UPDATE command cannot affect row a second time' };
  r = await req({ action: 'stage', sync_id: sid, tab: 'overview', seq: 0, rows: [{ date: '2026-12-01', has_error: false, raw_data: {} }] });
  const j = await r.json();
  assert.equal(r.status, 502); assert.equal(j.error, 'stage_failed'); assert.equal(j.code, '21000'); assert.equal(j.pg_status, 400);
  ok('edge fn: status/resume/stall_check/stock-history + 502 carries PostgREST code');
}

// 6) Productivity stall banner
{
  const P = require('../js/productivity.js');
  const now = new Date('2026-12-11T10:00:00Z');
  const iso = (minAgo) => new Date(now.getTime() - minAgo * 60000).toISOString();
  const rows = [
    { tab: 'overview', status: 'ok', last_run_at: iso(2), last_ok_at: iso(2), expected_interval_min: 5, match_pct: 100 },
    { tab: 'actual_receive', status: 'ok', last_run_at: iso(40), last_ok_at: iso(40), expected_interval_min: 10, match_pct: 100 },
    { tab: 'receive_location', status: 'never', last_run_at: null, last_ok_at: null, expected_interval_min: 10, match_pct: null },
    { tab: 'top10_daily', status: 'partial', last_run_at: iso(3), last_ok_at: iso(30), expected_interval_min: 10, match_pct: 50 },
    { tab: 'stock_remaining', status: 'ok', last_run_at: iso(30), last_ok_at: iso(30), expected_interval_min: 60, match_pct: 100 }
  ];
  const lv = Object.fromEntries(P.syncHealth(rows, now).map((x) => [x.tab, x.level]));
  assert.deepEqual(lv, { overview: 'ok', actual_receive: 'red', receive_location: 'red', top10_daily: 'amber', stock_remaining: 'ok' });
  const html = P.renderSyncBanner(rows, now);
  assert.match(html, /prod-stall-red/); assert.match(html, /Receive Location/); assert.match(html, /ตัวตั้งเวลาไม่ทำงาน/);
  assert.equal(P.renderSyncBanner([rows[0], rows[4]], now), '', 'all ok -> no banner');
  assert.doesNotMatch(P.renderSyncBanner([{ ...rows[2], tab: '<img>' }], now), /<img>/, 'escaped');
  ok('stall banner: red/amber/ok levels, hidden when healthy, escaped');
}

// 7) cache bump + mojibake scan
{
  const erp = readFileSync(new URL('erp.html', ROOT), 'utf8'); const sw = readFileSync(new URL('sw.js', ROOT), 'utf8');
  const ver = re => Number((erp.match(re) || [])[1] || 0); // version-agnostic: at least the step 14 bump
  assert.ok(ver(/productivity\.js\?v=(\d+)/) >= 4); assert.ok(ver(/productivity\.css\?v=(\d+)/) >= 4); assert.match(erp, /id="prodStall"/); assert.ok(Number((sw.match(/VERSION = 'v(\d+)'/) || [])[1] || 0) >= 26);
  const files = ['apps-script/Sync.gs', 'js/productivity.js', 'erp.html', 'css/productivity.css', 'supabase/functions/prod-ingest/index.ts', 'sql/2026-12-11-productivity-sync-v14.sql'];
  for (const f of files) { const s = readFileSync(new URL(f, ROOT), 'utf8'); assert.ok(!/�|à¸|à¹|Ã.|â€/.test(s), 'mojibake in ' + f); }
  ok('cache bump v4/v26 + 0 mojibake in 5 files');
}
// 8) r1 fixes: no sent-count fallback, busy keeps status, stall_check caller, unchanged keeps db_rows, deploy copy, migration
{
  const env = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'commit' ? [200, { ok: true }] : okServer(p)) });
  const out = env.api.syncTop10();
  assert.equal(out.status, 'partial'); assert.equal(out.error_code, 'db_count_unavailable'); assert.equal(out.db_rows, undefined, 'no fallback to sent rows');
  const env2 = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'commit' ? [200, { ok: true, db_rows: 1 }] : okServer(p)) });
  const o2 = env2.api.syncOverview();
  assert.equal(o2.db_rows, 1); assert.equal(o2.sheet_rows, 2, 'match_pct would be 50%, not forced 100');
  assert.ok(env2.calls.some((c) => c.action === 'stall_check'), 'overview run calls stall_check');
  env2.calls.length = 0; env2.api.syncOverview();
  assert.equal(statusCalls(env2.calls, 'overview').at(-1).db_rows, undefined, 'unchanged does not send sent count');
  env2.props.set('running_top10_daily', String(Date.now())); env2.calls.length = 0;
  assert.equal(env2.api.syncTop10().status, 'busy'); assert.equal(env2.calls.length, 0, 'busy writes no status');
  const live = readFileSync(new URL('supabase/functions/prod-ingest/index.ts', ROOT), 'utf8');
  assert.equal(readFileSync(new URL('deploy/prod-ingest/index.ts', ROOT), 'utf8'), live, 'tracked deploy copy == working edge fn');
  const sql = readFileSync(new URL('sql/2026-12-11-productivity-sync-v14.sql', ROOT), 'utf8');
  assert.equal(readFileSync(new URL('deploy/2026-12-11-productivity-sync-v14.sql', ROOT), 'utf8'), sql, 'tracked SQL copy == sql/');
  assert.match(sql, /'db_rows', v_db/); assert.match(sql, /row_count_mismatch/); assert.match(sql, /suspect_shrink/); assert.match(sql, /function public\.prod_raw_count/);
  for (const m of sql.matchAll(/delete from [^;]+;/gi)) assert.match(m[0], /where/i, 'DELETE without WHERE: ' + m[0]);
  ok('r1: real db_rows only, busy silent, stall_check caller, deploy copy synced, SQL guards + DELETE WHERE');
}
// 9) r2: B1 count unavailable -> next run re-commits (not unchanged); S1 stock sheet_rows deduped
{
  let withCount = false;
  const env = makeEnv({ sheets: SHEETS, server: (p) => (p.action === 'commit' ? [200, withCount ? { ok: true, db_rows: p.row_count } : { ok: true }] : okServer(p)) });
  assert.equal(env.api.syncTop10().error_code, 'db_count_unavailable');
  assert.equal(env.props.has('hash_top10_daily'), false, 'hash not saved without DB count');
  const again = env.api.syncTop10();
  assert.notEqual(again.status, 'unchanged', 'next run must re-commit');
  withCount = true;
  assert.equal(env.api.syncTop10().status, 'ok'); assert.equal(env.api.syncTop10().status, 'unchanged');
  const dupSheets = { ...SHEETS, 'Stock Remaining': [...SHEETS['Stock Remaining'], SHEETS['Stock Remaining'][1]] };
  const env2 = makeEnv({ sheets: dupSheets, server: okServer });
  const o = env2.api.syncStock();
  assert.equal(o.sheet_rows, 1, 'stock sheet_rows counts distinct (snapshot_date,item_code)');
  ok('r2: B1 no hidden unchanged after missing count; S1 stock dedupe count');
}
console.log(`\n${passed} checks passed`);
