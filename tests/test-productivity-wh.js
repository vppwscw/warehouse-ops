// Headless self-check (step 18): Productivity warehouse A/B. B has no data source: no prod_* query, never A data.
const assert = require('node:assert/strict');
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

function setup() {
  const els = {};
  const mk = id => ({ id, innerHTML: '', textContent: '', value: '', hidden: false, className: '', attrs: {},
    addEventListener() {}, querySelector() { return null; },
    toggleAttribute(a, on) { if (on) this.attrs[a] = ''; else delete this.attrs[a]; } });
  const toolbar = mk('toolbar');
  const view = mk('view-productivity'); view.querySelector = sel => sel === '.prod-toolbar' ? toolbar : null;
  els['view-productivity'] = view;
  global.document = {
    getElementById: id => els[id] || (els[id] = mk(id)),
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const calls = [];
  const signals = [];
  const q = table => {
    const self = {
      select() { return self; }, gte() { return self; }, lte() { return self; }, order() { return self; },
      range() { return self; }, eq() { return self; }, limit() { return self; },
      abortSignal(s) { signals.push(s); return new Promise(() => {}); },   // never resolves: in-flight load
    };
    calls.push(table); return self;
  };
  const sb = { from: q, auth: { signOut() {} } };
  delete require.cache[require.resolve('../js/productivity.js')];
  const P = require('../js/productivity.js');
  return { P, els, sb, calls, signals, toolbar };
}
const prof = { role: 'ASSISTANT' };
const depts = [{ code: 'INB', name: 'INBOUND' }, { code: 'OUT', name: 'OUTBOUND' }];

// B only: no query, coming soon, title, A controls hidden
{
  const t = setup();
  t.P.mount(t.sb, prof, { whs: ['B'], wh: 'A', depts });
  ok(t.calls.length === 0, 'B-only user: zero queries even when A is requested');
  ok(t.P.getState().wh === 'B', 'B-only user lands on B');
  ok(t.els.pageTitle.textContent === 'Productivity · คลัง B', 'title B');
  ok('hidden' in t.toolbar.attrs && t.els.prodHead.hidden && t.els.prodTopics.hidden && t.els.prodSubs.hidden, 'toolbar/header/topic bars hidden on B');
  ok(/INBOUND · เร็วๆ นี้ · คลัง B ยังไม่มีแหล่งข้อมูล/.test(t.els.prodBody.innerHTML), 'coming soon line for first dept');
  ok(t.els.prodWh.hidden, 'single warehouse: no chips');
}
// B with no departments
{
  const t = setup();
  t.P.mount(t.sb, prof, { whs: ['B'], depts: [] });
  ok(/ยังไม่มีแผนก/.test(t.els.prodBody.innerHTML) && t.calls.length === 0, 'B no depts: one line, no query');
}
// both: A loads, then B aborts the in-flight A load
{
  const t = setup();
  t.P.mount(t.sb, prof, { whs: ['A', 'B'], wh: 'A', topic: 'stock', depts });
  ok(t.calls.length > 0 && t.calls.every(x => /^prod_/.test(x)), 'A loads prod_* summaries');
  ok(t.els.pageTitle.textContent === 'Productivity · คลัง A', 'title A');
  ok(/data-prod-wh="A"[^>]*aria-selected="true"/.test(t.els.prodWh.innerHTML) && !t.els.prodWh.hidden, 'both: A|B chips shown');
  ok(t.P.getState().topic === 'stock', 'deep link topic applied');
  const before = t.calls.length, id = t.P.getState().loadId;
  t.P.mount(t.sb, prof, { whs: ['A', 'B'], wh: 'B', dept: 'OUT', depts });
  ok(t.calls.length === before, 'switch to B: no new query');
  ok(t.signals.length > 0 && t.signals.every(s => s.aborted), 'in-flight A load aborted');
  ok(t.P.getState().loadId > id, 'loadId bumped so a late A result cannot paint');
  ok(/OUTBOUND · เร็วๆ นี้/.test(t.els.prodBody.innerHTML), 'picked B dept shown');
}
// none / legacy boolean
{
  const t = setup();
  t.P.mount(t.sb, prof, { whs: [] });
  ok(t.calls.length === 0 && /ไม่มีสิทธิ์/.test(t.els.prodState.innerHTML), 'no warehouse: denied, no query');
  const u = setup();
  u.P.mount(u.sb, prof, false);
  ok(u.calls.length === 0, 'legacy false: no query');
}
console.log(`Productivity warehouse A/B checks passed: ${n}/${n}`);
