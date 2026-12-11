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
const reach = r => [...viewsIn(r.nav.replace(/<div class="ng-items"[^>]* hidden>[\s\S]*?<\/div>/g, '')), ...Object.values(r.api.navFlyItems).flat().map(n => n.id)].sort().join();
// 2) ADMIN: groups + items (step 16: people folded into OPS)
{
  const r = run({ admin: true, prod: true, rec: true, manage: true });
  ok(JSON.stringify(groupsIn(r.nav)) === JSON.stringify(['ops', 'productivity', 'system']), 'admin sees OPS, SCW, system');
  ok(JSON.stringify(viewsIn(r.nav)) === JSON.stringify(['productivity', 'activitylog']), 'inline items');
  ok(r.api.navFlyItems.ops.map(n => n.id).join() === 'dashboard,details,record,tasks,employees,skillmatrix', 'OPS holds work + Skill items');
}
// 3) per-item permission kept; empty groups hidden
{
  const r = run({});
  ok(!groupsIn(r.nav).includes('productivity') && !groupsIn(r.nav).includes('system'), 'no SCW/system group without access');
  ok(!r.api.navFlyItems.ops.some(n => n.id === 'record') && !viewsIn(r.nav).includes('activitylog'), 'hidden items stay hidden');
  ok(viewsIn(r.bot).join() === 'dashboard,details,tasks,employees,skillmatrix', 'bottom bar flat + same permissions');
  ok(groupsIn(run({ prod: true }).nav).includes('productivity'), 'A-scope user sees productivity group');
  ok(!run({}).api.NAV_GROUPS.some(g => g.id === 'people'), 'people group removed');
}
// 4) collapse disabled: stored/corrupt state ignored and cleared, toggle no-op
{
  const r = run({ admin: true, stored: JSON.stringify({ system: true, productivity: true, ops: true, people: true }) });
  ok(!/ hidden>/.test(r.nav) && !/nav-group shut/.test(r.nav), 'stored collapse ignored');
  ok(!r.store.has('wo.navGroups'), 'stale wo.navGroups cleared');
  r.api.toggleNavGroup('system');
  ok(!r.store.has('wo.navGroups') && !/ hidden>/.test(r.nav), 'toggle never collapses');
  ok(run({ stored: '{oops' }).api.loadNavCollapsed().constructor === Object, 'corrupt storage ignored');
  ok(/data-tip="ผู้ดูแลระบบ: [^"·]*"/.test(r.nav), 'header tooltip has no collapse hint');
  ok(/\.ng-head \.ng-chev\{display:none;\}/.test(css) && /\n\.ng-items\[hidden\]\{display:flex/.test(css), 'CSS never hides items');
}
// 5) USER RULE (step 16): no permitted item ever unreachable — every group x collapsed/expanded x rail/full x role x stale state
{
  const roles = [{}, { prod: true }, { rec: true }, { manage: true }, { admin: true }, { admin: true, prod: true, rec: true, manage: true }];
  const groupIds = ['ops', 'productivity', 'system', 'people', 'overview', 'work'];
  for (const role of roles) {
    const base = run({ ...role });
    const expect = reach(base);
    ok(expect.length > 0, 'role has items');
    for (const rail of [true, false]) for (const g of groupIds) for (const shut of [true, false]) {
      const r = run({ ...role, rail, stored: JSON.stringify({ [g]: shut }) });
      assert.equal(reach(r), expect, `reachable ${JSON.stringify(role)} rail=${rail} ${g}=${shut}`);
      r.api.toggleNavGroup(g);
      assert.equal(r.store.has('wo.navGroups'), false, 'toggle no state');
      n++;
    }
    const all = run({ ...role, stored: JSON.stringify(Object.fromEntries(groupIds.map(g => [g, true]))) });
    assert.equal(reach(all), expect, 'all groups shut'); n++;
  }
  ok(reach(run({ admin: true, prod: true, rec: true })).split(',').includes('skillmatrix'), 'Skill Matrix reachable for admin');
}
// 6) rail: short tags + tooltips
{
  const r = run({ rail: true, admin: true, prod: true, rec: true });
  ok(/class="ng-short">OPS</.test(r.nav) && /class="ng-short">SCW</.test(r.nav), 'rail short tags');
  ok(/class="navbtn" data-view="activitylog" data-tip="/.test(r.nav), 'item tooltip kept');
}
// 8) wiring: click handler + cache bump
{
  ok(/closest\('\[data-nav-group\]'\)[\s\S]{0,80}toggleNavGroup/.test(js), 'header click routed (no-op)');
  ok(/const NAV_COLLAPSE_ENABLED = false;/.test(js), 'collapse disabled');
  ok(/css\/admin\.css\?v=107/.test(html) && /js\/admin\.js\?v=126/.test(html), 'cache bumped');
}
// 9) OPS flyout (step 15)
{
  const r = run({ admin: true, prod: true, rec: true, manage: true });
  ok(r.api.NAV_GROUPS[0].id === 'ops' && r.api.NAV_GROUPS[0].flyout === true, 'OPS group first, flyout');
  ok(!r.api.NAV_GROUPS.some(g => g.id === 'overview' || g.id === 'work'), 'overview/work merged away');
  ok(r.api.navFlyItems.ops.map(n => n.id).join() === 'dashboard,details,record,tasks,employees,skillmatrix', 'OPS items order');
  ok(/data-nav-flyout="ops"[^>]*aria-haspopup="menu" aria-expanded="false"/.test(r.nav), 'OPS button, closed on load');
  ok(!/data-nav-group="ops"/.test(r.nav) && !/id="ng-ops"/.test(r.nav), 'no inline list for OPS');
  ok(/class="ng-short">OPS</.test(r.nav), 'rail shows OPS text');
  ok(/data-nav-flyout="ops"[^>]*has-current|has-current[^>]*data-nav-flyout="ops"/.test(run({ admin: true, view: 'details' }).nav), 'has-current when active in OPS');
  ok(!/has-current/.test(run({ admin: true, view: 'activitylog' }).nav), 'no has-current outside OPS');
  ok(/has-current/.test(run({ admin: true, view: 'skillmatrix' }).nav), 'has-current for Skill Matrix in OPS');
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
console.log(`Sidebar nav group checks passed: ${n}/${n}`);
