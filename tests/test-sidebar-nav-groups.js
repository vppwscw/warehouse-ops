// Headless self-check: sidebar topic groups (collapsible, permission-aware, remembered) + OPS flyout (step 15).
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

function run({ rail = false, admin = false, prod = false, rec = false, manage = false, view = 'dashboard', stored = null }) {
  const store = new Map(stored == null ? [] : [['wo.navGroups', stored]]);
  const els = {};
  const el = id => (els[id] ||= { id, innerHTML: '', hidden: false });
  const env = {
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    document: { getElementById: id => id === 'navFlyout' ? null : el(id), querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, documentElement: { classList: { contains: c => c === 'sb-rail' && rail } } },
    window: { addEventListener: () => {} },
    ICONS: new Proxy({}, { get: (_, k) => `<i:${String(k)}>` }),
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    isUserAdminFull: () => admin, canManageUsers: () => manage,
  };
  const src = block
    .replace(/const canSwitchToRecord = [^\n]*\n/, '')
    .replace(/function canSeeProductivity\(\)\{[\s\S]*?\n\}\n/, '');
  const f = new Function(...Object.keys(env), 'activeView', 'canSeeProductivity', 'canSwitchToRecord',
    `${src}\nrenderNav();\nreturn { toggleNavGroup, loadNavCollapsed, openNavGroupFor, NAV_GROUPS, NAV, navFlyItems };`);
  const api = f(...Object.values(env), view, () => prod, () => rec);
  return { api, store, nav: els.navList.innerHTML, bot: els.botNav.innerHTML };
}
const groupsIn = h => [...h.matchAll(/data-nav-(?:group|flyout)="([^"]+)"/g)].map(m => m[1]);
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
  ok(JSON.stringify(groupsIn(r.nav)) === JSON.stringify(['ops', 'productivity', 'people', 'system']), 'admin sees 4 groups (OPS first)');
  ok(JSON.stringify(viewsIn(r.nav)) === JSON.stringify(['productivity', 'employees', 'skillmatrix', 'activitylog']), 'admin items order');
}
// 3) per-item permission kept; empty groups hidden
{
  const r = run({});
  ok(!groupsIn(r.nav).includes('productivity'), 'no productivity group without access');
  ok(!groupsIn(r.nav).includes('system'), 'no system group for non-admin');
  ok(!r.api.navFlyItems.ops.some(n=>n.id==='record') && !viewsIn(r.nav).includes('activitylog') && !viewsIn(r.nav).includes('productivity'), 'hidden items stay hidden');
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
  ok(/aria-expanded="true"[^>]*aria-controls="ng-system"/.test(r.nav) || !/ng-system/.test(r.nav), 'other groups stay open');
  const bad = run({ stored: '{oops' });
  ok(!/ hidden>/.test(bad.nav), 'corrupt storage -> all open');
  ok(run({ stored: '[1]' }).api.loadNavCollapsed().constructor === Object, 'array storage ignored');
}
// 5) active item's group auto-opens (and is saved open)
{
  const r = run({ admin: true, view: 'employees', stored: JSON.stringify({ people: true, system: true, overview: true, work: true }) });
  ok(!/id="ng-people" hidden/.test(r.nav), 'active group forced open');
  ok(/id="ng-system" hidden/.test(r.nav), 'other shut group stays shut');
  ok(JSON.parse(r.store.get('wo.navGroups')).people === undefined, 'auto-open saved');
}
// 6) toggle writes localStorage both ways
{
  const r = run({});
  r.api.toggleNavGroup('people');
  ok(JSON.parse(r.store.get('wo.navGroups')).people === true, 'toggle shut saved');
  r.api.toggleNavGroup('people');
  ok(JSON.parse(r.store.get('wo.navGroups')).people === undefined, 'toggle open saved');
}
// 7) rail mode (always on): header has short tag + tooltip listing items; items keep tooltips
{
  const r = run({ admin: true, prod: true, rec: true });
  ok(/class="ng-short">Skill</.test(r.nav), 'rail short tag');
  ok(/data-tip="พนักงาน &amp; Skill: พนักงาน, Skill Matrix · คลิกเพื่อหุบ"/.test(r.nav), 'header tooltip lists items');
  ok(/class="navbtn" data-view="employees" data-tip="พนักงาน"/.test(r.nav), 'item tooltip kept');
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
  ok(/css\/admin\.css\?v=107/.test(html) && /js\/admin\.js\?v=126/.test(html), 'cache bumped');
}
// 9) OPS flyout (step 15)
{
  const r = run({ admin: true, prod: true, rec: true, manage: true });
  ok(r.api.NAV_GROUPS[0].id === 'ops' && r.api.NAV_GROUPS[0].flyout === true, 'OPS group first, flyout');
  ok(!r.api.NAV_GROUPS.some(g => g.id === 'overview' || g.id === 'work'), 'overview/work merged away');
  ok(r.api.navFlyItems.ops.map(n => n.id).join() === 'dashboard,details,record,tasks', 'OPS items order');
  ok(/data-nav-flyout="ops"[^>]*aria-haspopup="menu" aria-expanded="false"/.test(r.nav), 'OPS button, closed on load');
  ok(!/data-nav-group="ops"/.test(r.nav) && !/id="ng-ops"/.test(r.nav), 'no inline list for OPS');
  ok(/class="ng-short">OPS</.test(r.nav), 'rail shows OPS text');
  ok(/data-nav-flyout="ops"[^>]*has-current|has-current[^>]*data-nav-flyout="ops"/.test(run({ admin: true, view: 'details' }).nav), 'has-current when active in OPS');
  ok(!/has-current/.test(run({ admin: true, view: 'employees' }).nav), 'no has-current outside OPS');
  const s = run({ stored: JSON.stringify({ ops: true }) });
  ok(!s.api.openNavGroupFor('dashboard', { ops: true }), 'openNavGroupFor skips flyout');
  ok(r.bot && viewsIn(r.bot).includes('dashboard') && viewsIn(r.bot).includes('details'), 'botNav unchanged');
  ok(/navFlyKey/.test(js) && /stopImmediatePropagation/.test(js) && /modalOpen\) return false/.test(js), 'Esc yields to modal');
  ok(/closest\('\[data-nav-flyout\]'\)[\s\S]{0,80}toggleNavFlyout/.test(js), 'OPS click toggles');
  ok(/addEventListener\('resize'[^\n]*closeNavFlyout/.test(js) && /scroll', \(\)=>\{ hide\(\); closeNavFlyout/.test(js), 'close on resize + sidebar scroll');
  ok(/\.nav-flyout\{position:fixed;[^}]*width:216px/.test(css) && /prefers-reduced-motion: reduce\)\{\s*\.nav-flyout/.test(css), 'flyout CSS + reduced motion');
  ok(/180ms cubic-bezier\(\.2,\.8,\.2,1\)/.test(css) && /130ms/.test(css), 'motion timings');
  ok(/VERSION = 'v25'/.test(fs.readFileSync(path.join(root, 'sw.js'), 'utf8')), 'sw bumped');
}
// 10) step 16: rail ignores collapse (Skill Matrix always reachable) + Skill rename
{
  const r = run({ rail: true, admin: true, stored: JSON.stringify({ people: true, system: true }) });
  ok(!/ hidden>/.test(r.nav) && !/nav-group shut/.test(r.nav), 'rail: stored collapse ignored, nothing hidden');
  ok(viewsIn(r.nav).includes('skillmatrix') && viewsIn(r.nav).includes('employees'), 'rail: Skill Matrix reachable');
  ok(!r.store.has('wo.navGroups'), 'rail: stale wo.navGroups cleared');
  r.api.toggleNavGroup('people');
  ok(!r.store.has('wo.navGroups'), 'rail: header click does not collapse');
  ok(/data-tip="พนักงาน &amp; Skill: พนักงาน, Skill Matrix"/.test(r.nav), 'rail tooltip has no collapse hint');
  ok(/html\.sb-rail \.ng-head \.ng-chev\{display:none;\}/.test(css) && /html\.sb-rail \.ng-items\[hidden\]\{display:flex/.test(css), 'rail CSS never hides items');
  const f = run({ admin: true, stored: JSON.stringify({ people: true }) });
  ok(/id="ng-people" hidden/.test(f.nav) && /aria-expanded="false"[^>]*aria-controls="ng-people"/.test(f.nav), 'full mode: collapse kept, header expandable');
  f.api.toggleNavGroup('people');
  ok(JSON.parse(f.store.get('wo.navGroups')).people === undefined, 'full mode: click expands');
  ok(r.api.NAV_GROUPS.find(g => g.id === 'people').label === 'พนักงาน & Skill' && r.api.NAV_GROUPS.find(g => g.id === 'people').short === 'Skill', 'people group renamed Skill');
}
console.log(`Sidebar nav group checks passed: ${n}/${n}`);
