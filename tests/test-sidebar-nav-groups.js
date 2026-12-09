// Headless self-check: sidebar topic groups (collapsible, permission-aware, remembered).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const js = fs.readFileSync(path.join(root, 'js/admin.js'), 'utf8').replace(/\r\n/g, '\n');
const css = fs.readFileSync(path.join(root, 'css/admin.css'), 'utf8');
const html = fs.readFileSync(path.join(root, 'erp.html'), 'utf8');

const start = js.indexOf('const NAV = [');
const end = js.indexOf('renderNav();', js.indexOf('function renderNav(){'));
assert.ok(start > 0 && end > start, 'nav block found');
const block = js.slice(start, end);

function run({ admin = false, prod = false, rec = false, manage = false, view = 'dashboard', stored = null }) {
  const store = new Map(stored == null ? [] : [['wo.navGroups', stored]]);
  const els = {};
  const el = id => (els[id] ||= { id, innerHTML: '', hidden: false });
  const env = {
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)) },
    document: { getElementById: el, querySelector: () => null },
    ICONS: new Proxy({}, { get: (_, k) => `<i:${String(k)}>` }),
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    isUserAdminFull: () => admin, canManageUsers: () => manage,
  };
  const src = block
    .replace(/const canSwitchToRecord = [^\n]*\n/, '')
    .replace(/function canSeeProductivity\(\)\{[\s\S]*?\n\}\n/, '');
  const f = new Function(...Object.keys(env), 'activeView', 'canSeeProductivity', 'canSwitchToRecord',
    `${src}\nrenderNav();\nreturn { toggleNavGroup, loadNavCollapsed, openNavGroupFor, NAV_GROUPS, NAV };`);
  const api = f(...Object.values(env), view, () => prod, () => rec);
  return { api, store, nav: els.navList.innerHTML, bot: els.botNav.innerHTML };
}
const groupsIn = h => [...h.matchAll(/data-nav-group="([^"]+)"/g)].map(m => m[1]);
const viewsIn = h => [...h.matchAll(/data-view="([^"]+)"/g)].map(m => m[1]);
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// 1) every NAV item belongs to exactly one group; record too
{
  const { api } = run({});
  const ids = api.NAV_GROUPS.flatMap(g => g.ids);
  ok(new Set(ids).size === ids.length, 'no item in two groups');
  for (const it of api.NAV) ok(ids.includes(it.id), `NAV ${it.id} grouped`);
  ok(ids.includes('record'), 'record grouped');
}
// 2) ADMIN: all groups + items
{
  const r = run({ admin: true, prod: true, rec: true, manage: true });
  ok(JSON.stringify(groupsIn(r.nav)) === JSON.stringify(['overview', 'productivity', 'work', 'people', 'system']), 'admin sees 5 groups');
  ok(JSON.stringify(viewsIn(r.nav)) === JSON.stringify(['dashboard', 'productivity', 'details', 'record', 'tasks', 'employees', 'skillmatrix', 'activitylog']), 'admin items order');
}
// 3) per-item permission kept; empty groups hidden
{
  const r = run({});
  ok(!groupsIn(r.nav).includes('productivity'), 'no productivity group without access');
  ok(!groupsIn(r.nav).includes('system'), 'no system group for non-admin');
  ok(!viewsIn(r.nav).includes('record') && !viewsIn(r.nav).includes('activitylog') && !viewsIn(r.nav).includes('productivity'), 'hidden items stay hidden');
  ok(viewsIn(r.bot).join() === 'dashboard,details,tasks,employees,skillmatrix', 'bottom bar flat + same permissions');
  const p = run({ prod: true });
  ok(groupsIn(p.nav).includes('productivity') && viewsIn(p.nav).includes('productivity'), 'A-scope user sees productivity group');
}
// 4) collapse state from localStorage; corrupt value ignored
{
  const r = run({ stored: JSON.stringify({ people: true }) });
  ok(/data-nav-group-box="people"[^>]*>|nav-group shut" data-nav-group-box="people"/.test(r.nav), 'people group rendered shut');
  ok(/aria-controls="ng-people"[\s\S]*?id="ng-people" hidden/.test(r.nav) || /id="ng-people" hidden/.test(r.nav), 'people items hidden');
  ok(/aria-expanded="false"[^>]*aria-controls="ng-people"/.test(r.nav), 'people header aria-expanded=false');
  ok(/aria-expanded="true"[^>]*aria-controls="ng-work"/.test(r.nav), 'work stays open');
  const bad = run({ stored: '{oops' });
  ok(!/ hidden>/.test(bad.nav), 'corrupt storage -> all open');
  ok(run({ stored: '[1]' }).api.loadNavCollapsed().constructor === Object, 'array storage ignored');
}
// 5) active item's group auto-opens (and is saved open)
{
  const r = run({ view: 'employees', stored: JSON.stringify({ people: true, work: true }) });
  ok(!/id="ng-people" hidden/.test(r.nav), 'active group forced open');
  ok(/id="ng-work" hidden/.test(r.nav), 'other shut group stays shut');
  ok(JSON.parse(r.store.get('wo.navGroups')).people === undefined, 'auto-open saved');
}
// 6) toggle writes localStorage both ways
{
  const r = run({});
  r.api.toggleNavGroup('work');
  ok(JSON.parse(r.store.get('wo.navGroups')).work === true, 'toggle shut saved');
  r.api.toggleNavGroup('work');
  ok(JSON.parse(r.store.get('wo.navGroups')).work === undefined, 'toggle open saved');
}
// 7) rail mode (always on): header has short tag + tooltip listing items; items keep tooltips
{
  const r = run({ admin: true, prod: true, rec: true });
  ok(/class="ng-short">คน</.test(r.nav), 'rail short tag');
  ok(/data-tip="พนักงาน &amp; สกิล: พนักงาน, Skill Matrix · คลิกเพื่อหุบ"/.test(r.nav), 'header tooltip lists items');
  ok(/class="navbtn" data-view="tasks" data-tip="ชนิดงาน"/.test(r.nav), 'item tooltip kept');
  ok(/html\.sb-rail \.ng-short\{display:inline/.test(css) && /html\.sb-rail \.ng-tx\{display:none/.test(css), 'rail CSS');
  ok(/\.ng-items\[hidden\]\{display:none;\}/.test(css), 'hidden items CSS');
}
// 8) wiring: click handler + goView auto-open + cache bump
{
  ok(/closest\('\[data-nav-group\]'\)[\s\S]{0,80}toggleNavGroup/.test(js), 'header click toggles');
  const gv = js.slice(js.indexOf('function goView('), js.indexOf('function goView(') + 1500);
  ok(/openNavGroupFor\(id, m\)/.test(gv) && /setNavGroupShut\(g\.id, false\)/.test(gv), 'goView opens active group');
  const order = js.indexOf("closest('[data-nav-group]')") < js.indexOf("const navBtn = e.target.closest('[data-view]')");
  ok(order, 'group click handled before view click');
  ok(/css\/admin\.css\?v=105/.test(html) && /js\/admin\.js\?v=124/.test(html), 'cache bumped');
}
console.log(`Sidebar nav group checks passed: ${n}/${n}`);
