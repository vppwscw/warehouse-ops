// Step 17 headless self-check: Sync.gs finds all 5 sync tabs in the live sheet's real names (listTabs() 12-12-2026, trailing spaces).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const ROOT = new URL('../', import.meta.url);
const src = readFileSync(new URL('apps-script/Sync.gs', ROOT), 'utf8');
const LIVE = ["DATA test ","Stock Remaining","Model","OVERVIEW DATA","Within distance","Actual Receive ","Receive Location","DATA Pick","Pick Loc New PL","DATA Pick LOCK-DO","Pick Loc DO-LOCK","DATA PutAway","DATA PutAway (OT)","Putaway Location","Transaction PutAway","DATA Receive","Transportation IN","Transportation OUT","Return","Retrun %","Stock","DH DATA","Top 10 Receive","IN & OUT Summary","Pick Load","Location Pick","Data transfer","Retrun %","สำเนาของ Retrun %","Dockload TIme","Out.8 Hrs%","เงื่อนไขเดือน","Transportation IN&OUT","ชีต14","Copy of DH DATA"];
const ss = names => ({ getSheetByName: n => names.includes(n) ? { getName: () => n } : null, getSheets: () => names.map(n => ({ getName: () => n })) });
const ctx = { console: { log() {} }, module: { exports: {} } };
vm.createContext(ctx); vm.runInContext(src + '\n;globalThis.__t={PROD_TABS,prodFindSheet,prodTabNorm};', ctx);
const { PROD_TABS, prodFindSheet, prodTabNorm } = ctx.__t;
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const expect = { overview: 'OVERVIEW DATA', actual_receive: 'Actual Receive ', receive_location: 'Receive Location', top10_daily: 'Top 10 Receive', stock_remaining: 'Stock Remaining' };
ok(PROD_TABS.length === 5, '5 sync tabs');
for (const t of PROD_TABS) { const s = prodFindSheet(ss(LIVE), t); ok(s && s.getName() === expect[t.key], `${t.key} -> '${expect[t.key]}'`); }
// robustness: extra/missing spaces + case, never matches a different tab
const odd = ['  overview data', 'ACTUAL  RECEIVE', 'Receive Location  ', 'top 10 receive ', ' Stock Remaining', 'Stock', 'DATA Receive'];
for (const t of PROD_TABS) ok(prodFindSheet(ss(odd), t), `${t.key} found with odd spacing/case`);
ok(prodFindSheet(ss(['Stock', 'DATA Receive', 'Receive Location Old']), PROD_TABS.find(t => t.key === 'stock_remaining')) === null, 'no false match (Stock != Stock Remaining)');
ok(prodFindSheet(ss(['Receive Location Old']), PROD_TABS.find(t => t.key === 'receive_location')) === null, 'no prefix match');
ok(prodTabNorm('Actual Receive ') === 'actual receive', 'norm trims');
ok(!/TODO\(step13\)/.test(src), 'TODO resolved');
console.log(`Sync tab name checks passed: ${n}/${n}`);
