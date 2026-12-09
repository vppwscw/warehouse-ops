const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const adminJs = fs.readFileSync(path.join(root, 'js/admin.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'erp.html'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'sql/2026-12-09-productivity-scw-wh-a.sql'), 'utf8');

const match = adminJs.match(/function canSeeProductivity\(\)\s*\{[\s\S]*?\n\}/);
assert.ok(match, 'canSeeProductivity function found');
const makeGate = new Function('profile', 'currentUser', 'scopes', 'isAdminP', 'lvOf', `return (${match[0]});`);
const grant = (id, role, lv, warehouses) => makeGate(
  { role }, { id }, warehouses.map(warehouse => ({ profile_id: id, warehouse })),
  p => p.role === 'ADMIN', p => lv
)();

assert.equal(grant('a1', 'ADMIN', 1, []), true, 'ADMIN always allowed');
assert.equal(grant('a2', 'ASSISTANT', 4, ['A']), true, 'ASSISTANT with A allowed');
assert.equal(grant('a3', 'ASSISTANT', 4, ['B']), false, 'ASSISTANT without A denied');
assert.equal(grant('a4', 'SUPERVISOR', 3, ['A']), true, 'LV3 with A allowed');
assert.equal(grant('a5', 'SUPERVISOR', 4, ['B']), false, 'LV4 with B only denied');
assert.equal(grant('a6', 'SUPERVISOR', 2, ['A']), false, 'below LV3 denied');

assert.match(adminJs, /label:'Productivity SCW · คลัง A'/);
assert.match(adminJs, /scopes\.some\(s=>s\.profile_id===uid && String\(s\.warehouse\)\.toUpperCase\(\)==='A'\)/);
assert.match(html, /aria-label="Productivity SCW · คลัง A"/);
assert.match(html, /js\/admin\.js\?v=122/);
assert.match(migration, /p\.role = 'ADMIN'/);
assert.match(migration, /p\.role = 'ASSISTANT'[\s\S]*?s\.warehouse = 'A'/);
assert.match(migration, /public\.my_lv\(\) >= 3[\s\S]*?s\.warehouse = 'A'/);
assert.match(migration, /revoke all on function public\.can_see_productivity\(\) from public, anon/i);
assert.match(migration, /grant execute on function public\.can_see_productivity\(\) to authenticated/i);

console.log('Productivity SCW warehouse A scope checks passed.');
