const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const adminJs = fs.readFileSync(path.join(root, 'js/admin.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'erp.html'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'sql/2026-12-09-productivity-scw-wh-a.sql'), 'utf8');
const afterLoginStart = adminJs.indexOf('async function afterLogin(');
const afterLoginEnd = adminJs.indexOf('// ---------- tasks from DB', afterLoginStart);
const afterLogin = adminJs.slice(afterLoginStart, afterLoginEnd);
const refreshAllStart = adminJs.indexOf('async function refreshAll(');
const refreshAllEnd = adminJs.indexOf('function wireRealtime()', refreshAllStart);
const refreshAll = adminJs.slice(refreshAllStart, refreshAllEnd);

// step 18: canSeeProductivity() = productivityWhList() not empty; A access is checked via the list
const gStart = adminJs.indexOf('function productivityWhList(){'), gEnd = adminJs.indexOf('function productivityDeptsB(){');
assert.ok(gStart > 0 && gEnd > gStart, 'productivityWhList + canSeeProductivity found');
const makeGate = new Function('profile', 'currentUser', 'scopes', 'isAdminP', 'lvOf', `${adminJs.slice(gStart, gEnd)}; return () => ({ any: canSeeProductivity(), list: productivityWhList() });`);
const gate = (id, role, lv, warehouses) => makeGate(
  { role }, { id }, warehouses.map(warehouse => ({ profile_id: id, warehouse })),
  p => p.role === 'ADMIN', p => lv
)();
const grant = (...a) => gate(...a).list.includes('A');   // warehouse A data access (unchanged rule)

assert.equal(grant('a1', 'ADMIN', 1, []), true, 'ADMIN always allowed');
assert.equal(grant('a2', 'ASSISTANT', 4, ['A']), true, 'ASSISTANT with A allowed');
assert.equal(grant('a3', 'ASSISTANT', 4, ['B']), false, 'ASSISTANT without A denied A');
assert.deepEqual(gate('a3', 'ASSISTANT', 4, ['B']).list, ['B'], 'ASSISTANT with B sees B (coming soon) only');
assert.equal(grant('a4', 'SUPERVISOR', 3, ['A']), true, 'LV3 with A allowed');
assert.equal(grant('a5', 'SUPERVISOR', 4, ['B']), false, 'LV4 with B only denied A');
assert.equal(gate('a7', 'STAFF', 2, ['A', 'B']).any, false, 'no role, LV2: no menu');
assert.equal(grant('a6', 'SUPERVISOR', 2, ['A']), false, 'below LV3 denied');

assert.match(adminJs, /label:'Productivity'/);
assert.match(adminJs, /scopes\.some\(s=>s\.profile_id===uid && String\(s\.warehouse\)\.toUpperCase\(\)===w\)/);
assert.match(adminJs, /w==='B' && lvOf\(profile\)>=4/, 'LV4 widening is B only (UI, no data)');
assert.match(html, /aria-label="Productivity"/);
assert.match(html, /js\/admin\.js\?v=127/);
assert.match(afterLogin, /await refreshAll\(validView \? hashed\.view : 'dashboard'\);/);
assert.doesNotMatch(afterLogin, /goView\(validView/,
  'the deep link is not routed before staff_scope finishes loading');
const scopeWait = refreshAll.indexOf('await Promise.allSettled(');
const navRender = refreshAll.indexOf('renderNav();');
const deferredRoute = refreshAll.indexOf('goView(initialView');
const jobsFailure = refreshAll.indexOf("if (jobsRes.status === 'rejected')");
assert.ok(scopeWait >= 0 && scopeWait < navRender, 'scope load completes before nav refresh');
assert.ok(navRender < deferredRoute && deferredRoute < jobsFailure,
  'requested page is restored after scope load and before error return');
assert.match(refreshAll, /scopeRes\.status === 'fulfilled' && scopeRes\.value === true/);
assert.match(migration, /p\.role = 'ADMIN'/);
assert.match(migration, /p\.role = 'ASSISTANT'[\s\S]*?s\.warehouse = 'A'/);
assert.match(migration, /public\.my_lv\(\) >= 3[\s\S]*?s\.warehouse = 'A'/);
assert.match(migration, /revoke all on function public\.can_see_productivity\(\) from public, anon/i);
assert.match(migration, /grant execute on function public\.can_see_productivity\(\) to authenticated/i);

console.log('Productivity SCW warehouse A scope checks passed.');
