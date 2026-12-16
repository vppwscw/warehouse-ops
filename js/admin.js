// ===================== SUPABASE INIT =====================

// Departments are per-warehouse data now (public.departments, PK
// (warehouse, code) since 2026-09-14) — คลังใครคลังมัน: the same code can
// exist in A and B as two unrelated rows (own name/color/active), and adding
// one to a warehouse never creates or touches a row in the other.
// DEPT_BY_WH[wh] = {keys:[active codes...], plain:{code:name}, color:{code:hex}}.
// These seed a fallback (both warehouses = INB/OUT/INV) until loadDepartments() runs.
// keep this palette in step with the SQL that seeds departments.color on production.
function seedDeptBucket(){ return { keys:['INB','OUT','INV'],
  plain:{ INB:'INBOUND', OUT:'OUTBOUND', INV:'INVENTORY' },
  color:{ INB:'#9E5F1E', OUT:'#276F4E', INV:'#5B4A97' } }; }
let DEPT_BY_WH = { A: seedDeptBucket(), B: seedDeptBucket() };
let DEPT_ROWS  = [];   // full rows incl. inactive, each with .warehouse — for the management view
async function loadDepartments(){
  try{
    const { data, error } = await sb.from('departments').select('*').order('warehouse').order('sort').order('code');
    if (error) throw error;
    if (data && data.length){
      DEPT_ROWS = data;
      const byWh = { A:{keys:[],plain:{},color:{}}, B:{keys:[],plain:{},color:{}} };
      data.forEach(d=>{
        const b = byWh[d.warehouse] || (byWh[d.warehouse] = {keys:[],plain:{},color:{}});
        b.plain[d.code] = d.name;
        b.color[d.code] = d.color || '#6B7280';
        if (d.active) b.keys.push(d.code);
      });
      DEPT_BY_WH = byWh;
    }
  }catch(e){ /* keep the fallback */ }
}
// active codes for one warehouse, or the union of both when wh is falsy/'ALL'
// (used for "ทุกคลัง" contexts — filter chips, side cards, scope line).
function deptKeysFor(wh){
  if (wh && wh !== 'ALL') return (DEPT_BY_WH[wh] && DEPT_BY_WH[wh].keys) || [];
  return [...new Set(WH_KEYS.flatMap(w => (DEPT_BY_WH[w] && DEPT_BY_WH[w].keys) || []))];
}
// resolve a department code's name/color for a specific warehouse; without a
// warehouse (older call sites), fall back to whichever warehouse has that code.
function deptLookup(code, wh){
  if (wh && DEPT_BY_WH[wh] && DEPT_BY_WH[wh].plain[code] !== undefined){
    return { name: DEPT_BY_WH[wh].plain[code], color: DEPT_BY_WH[wh].color[code] || '#6B7280' };
  }
  for (const w of WH_KEYS){
    if (DEPT_BY_WH[w] && DEPT_BY_WH[w].plain[code] !== undefined){
      return { name: DEPT_BY_WH[w].plain[code], color: DEPT_BY_WH[w].color[code] || '#6B7280' };
    }
  }
  return { name: code, color: '#6B7280' };
}
const deptColor = (c, wh) => deptLookup(c, wh).color;
const deptName  = (c, wh) => deptLookup(c, wh).name;
function deptBadge(c, wh){
  const { name, color } = deptLookup(c, wh);
  return `<span class="badge" style="color:${esc(color)};background:${esc(color)}1f"><span class="dot" style="background:${esc(color)}"></span>${esc(name)}</span>`;
}

// ---- WCAG contrast guard for ADMIN-picked department colours ----
// deptBadge() renders text in `color` on a background of `color` tinted to
// ~12% opacity (hex suffix "1f") over the page's white card. A colour that
// looks fine as a swatch can still fail 4.5:1 once tinted that light — so
// check against the *actual rendered* background, not the raw swatch.
function hexToRgb(hex){
  const h = hex.replace('#','');
  return [0,2,4].map(i=>parseInt(h.slice(i,i+2),16));
}
function relLuminance([r,g,b]){
  const f = v => { v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4); };
  const [rl,gl,bl] = [f(r),f(g),f(b)];
  return 0.2126*rl + 0.7152*gl + 0.0722*bl;
}
function contrastRatio(hexA, hexB){
  const l1 = relLuminance(hexToRgb(hexA)), l2 = relLuminance(hexToRgb(hexB));
  const [hi,lo] = l1>l2 ? [l1,l2] : [l2,l1];
  return (hi+0.05)/(lo+0.05);
}
function tintOverWhite(hex, alpha){       // alpha 0..1, mimics CSS "<hex>1f" over #FFFFFF
  const [r,g,b] = hexToRgb(hex).map(v => Math.round(v*alpha + 255*(1-alpha)));
  return `#${[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('')}`;
}
function deptColorRatio(hex){
  return contrastRatio(hex, tintOverWhite(hex, 0x1f/255));
}
function deptColorHint(hex){
  if (!/^#[0-9a-fA-F]{6}$/.test(hex||'')) return { ok:true, html:'' };
  const ratio = deptColorRatio(hex);
  const ok = ratio >= 4.5;
  const html = ok
    ? `<span class="cc-ok">✓ ${ratio.toFixed(1)}:1</span>`
    : `<span class="cc-fail">⚠ ${ratio.toFixed(1)}:1 — อ่านยาก เข้มขึ้นอีก</span>`;
  return { ok, ratio, html };
}
function refreshColorHint(inputEl, hintEl){
  if (!inputEl || !hintEl) return true;
  const { ok, html } = deptColorHint(inputEl.value);
  hintEl.innerHTML = html;
  return ok;
}
const WH_KEYS = ['A','B'];
const WH_PLAIN = { A:'คลัง A', B:'คลัง B' };
const STATUS_LABEL = { pending:'รอตรวจ', approved:'เสร็จแล้ว', rejected:'ไม่ผ่าน', open:'กำลังทำงาน' };
const ADMIN_USERS_FN = SUPABASE_URL + '/functions/v1/admin-users';
// LV model: positions(id,name,lv,active,sort) loaded after login. role is only
// used to tell ADMIN apart; every other permission reads the position's LV.
let positions = [];
const posOf    = p => (p && p.position_id != null) ? positions.find(x=>x.id===p.position_id) : null;
const isAdminP = p => !!p && p.role === 'ADMIN';
const lvOf     = p => { const x = posOf(p); return x ? x.lv : 0; };
const posLabel = p => isAdminP(p) ? 'Admin' : (posOf(p) ? `${posOf(p).name} (LV${posOf(p).lv})` : '–');

// Every value that ends up inside an innerHTML template must go through esc() —
// full_name, employee_code, task names, crew names and the whole jobs.details
// blob are user-controlled and were an XSS vector before this.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const num = v => Number(v) || 0;

const FALLBACK_TASKS = {
  INB: [
    {id:'inb_unload',      label:'โหลดรถลงจากตู้คอนเทนเนอร์',  unit:'containers', unitLabel:'ตู้', vehiclesPerContainer:56},
    {id:'inb_palletdown',  label:'ยกรถลงจากแท่นพาเลท',        unit:'vehicles',   unitLabel:'คัน'},
    {id:'inb_putaway',     label:'เก็บรถเข้าที่จอด',           unit:'vehicles',   unitLabel:'คัน'},
  ],
  OUT: [
    {id:'out_precheck',  label:'หารถ + เขียนชื่อร้าน',       unit:'vehicles', unitLabel:'คัน'},
    {id:'out_push',      label:'เข็นรถออกจากคลัง',           unit:'vehicles', unitLabel:'คัน'},
    {id:'out_qccheck',   label:'โหลดรถขึ้นรถขนส่ง',          unit:'vehicles', unitLabel:'คัน', hasIssue:true},
  ],
  INV: [
    {id:'inv_packfree_onvehicle', label:'แพ็คของแถมติดรถ',  unit:'pieces', unitLabel:'ชิ้น'},
    {id:'inv_packfree_set',       label:'จัดชุดของแถม',      unit:'pieces', unitLabel:'ชิ้น'},
    {id:'inv_packship',           label:'แพ็คของส่งออก',     unit:'boxes',  unitLabel:'กล่อง'},
  ],
};
let TASKS = { INB:[...FALLBACK_TASKS.INB], OUT:[...FALLBACK_TASKS.OUT], INV:[...FALLBACK_TASKS.INV] };
const ALL_TASKS = () => Object.keys(TASKS).flatMap(d => (TASKS[d]||[]).map(t=>({...t, dept:d})));
const taskById = id => ALL_TASKS().find(t=>t.id===id);

const ICONS = {
  dash:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="9" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="14" width="8" height="7" rx="1.5"/></svg>',
  list:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1.4" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1.4" fill="currentColor" stroke="none"/></svg>',
  users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.2"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17.5" cy="9" r="2.6"/><path d="M15.8 14.2c2.7.4 4.7 2.5 4.7 5.8"/></svg>',
  lock:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/></svg>',
  gear:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 13.5a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  queue: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4.5h6a1 1 0 0 1 1 1V7H8V5.5a1 1 0 0 1 1-1z"/><rect x="4" y="6" width="16" height="15" rx="2"/><path d="M8.5 13.5l2.2 2.2 4.8-4.8"/></svg>',
  box:      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 3 7.5v9L12 21l9-4.5v-9L12 3z"/><path d="M3 7.5 12 12l9-4.5"/><path d="M12 12v9"/></svg>',
  matrix:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="3.5" width="6" height="6" rx="1.4"/><rect x="3.5" y="14.5" width="6" height="6" rx="1.4"/><rect x="14.5" y="14.5" width="6" height="6" rx="1.4"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/></svg>',
  id:       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c0-3.9 3.1-6.5 7-6.5s7 2.6 7 6.5"/></svg>',
  logout:   '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4h3a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-3"/><path d="M10 17l-5-5 5-5"/><path d="M5 12h11"/></svg>',
  chevron:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 7l-5 5 5 5"/></svg>',
  bolt:     '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8z"/></svg>',
};

let profile = null, currentUser = null;
let jobs = [], roster = [], users = [], allEmployees = [], taskList = [], scopes = [];
let realtimeChannel = null;
let dateRange = 'today', deptFilter = 'ALL', whFilter = 'ALL', searchTerm = '', activeView = 'dashboard';
let dateFrom = null, dateTo = null;   // ISO yyyy-mm-dd, used when dateRange === 'custom'
const ACTIVITY_PAGE_SIZE = 50;
let activityAction = 'ALL', activityNameQuery = '', activityRows = [], activityBusy = false;
let activityError = '', activityAuthNotice = '', activityHasMore = false, activityCursors = [{jobs:null,auth:null}], activityRequest = 0, activitySearchTimer = null;
let activityNextCursor = {jobs:null,auth:null};

// ---------- URL hash deep-link (2026-09-17) ----------
// view + คลัง + ฝั่ง + ช่วงวัน ผูกกับ #hash ไว้ — refresh/แชร์ลิงก์แล้วไม่เสีย
// state. ใช้ replaceState (ไม่ pushState) ผู้ใช้กด back แล้วไม่โดนสแปม
// ประวัติทีละคลิกฟิลเตอร์. ไม่รวม dateFrom/dateTo (custom range) — กรณีนั้น
// เก็บแค่ session ปัจจุบัน ยอมรับได้เพราะซับซ้อนเกินไปสำหรับ deep-link
function readHashState(){
  const p = new URLSearchParams(location.hash.replace(/^#/, ''));
  const out = {};
  if (p.has('view')) out.view = p.get('view');
  if (p.has('wh'))   out.wh   = p.get('wh');
  if (p.has('dept')) out.dept = p.get('dept');
  if (p.has('range') && p.get('range') !== 'custom') out.range = p.get('range');
  return out;
}
function writeHashState(){
  const p = new URLSearchParams();
  p.set('view', activeView);
  if (whFilter   !== 'ALL') p.set('wh', whFilter);
  if (deptFilter !== 'ALL') p.set('dept', deptFilter);
  if (dateRange  !== 'custom') p.set('range', dateRange);
  const hash = '#' + p.toString();
  if (location.hash !== hash) history.replaceState(null, '', hash);
}
let firstLoad = true;    // true until the first successful data load (drives the skeleton)
let loadError = null;    // set when the initial jobs load fails (drives the error card)

// Only ADMIN edits/approves in this app; LV3+ see ERP read-only
const isReadOnly = () => !profile || profile.role !== 'ADMIN';
// Only ADMIN opens the "ผู้ใช้งานระบบ" view (user 2026-11-24); others get their own profile.
const canManageUsers = () => !!profile && isAdminP(profile);
const isUserAdminFull = () => !!profile && profile.role === 'ADMIN';
// Only ADMIN sees both warehouses unconditionally; LV4-5 follow staff_scope, LV1-3 follow home warehouse
const seesAllWh = () => !!profile && isAdminP(profile);

// ---------- date helpers (Asia/Bangkok) ----------
function nowBkk(){ return new Date(new Date().toLocaleString('en-US', {timeZone:'Asia/Bangkok'})); }
function formatTimeBkk(value){
  const match=String(value||'').match(/^(\d{1,2}):(\d{2})$/);
  if(!match)return value||'–';
  const date=new Date(`1970-01-01T${match[1].padStart(2,'0')}:${match[2]}:00+07:00`);
  return date.toLocaleTimeString('th-TH',{hour:'2-digit',minute:'2-digit',hour12:false,timeZone:'Asia/Bangkok'});
}
function todayISO(){ return nowBkk().toLocaleDateString('sv-SE'); }
function daysAgoISO(n){ return new Date(nowBkk().getTime() - n*86400000).toLocaleDateString('sv-SE'); }

// ---------- auth ----------
function mapAuthError(err){
  const msg = (err && err.message) || '';
  if (/invalid login credentials/i.test(msg)) return 'รหัสพนักงานหรือรหัสผ่านไม่ถูกต้อง';
  if (/email not confirmed/i.test(msg)) return 'บัญชียังไม่ได้เปิดใช้งาน — ติดต่อแอดมิน';
  return 'เข้าสู่ระบบไม่สำเร็จ: ' + (msg || 'unknown error');
}
function mapDbError(err){
  if (!err) return 'unknown error';
  if (err.code === '42501' || /row-level security/i.test(err.message||'')) return 'ไม่มีสิทธิ์เข้าถึงข้อมูลนี้';
  if (err.code === '23505' && /employee_code/.test(err.message||'')) return 'รหัสพนักงานนี้ถูกใช้ไปแล้ว';
  if (err.code === '23505') return 'ข้อมูลซ้ำกับที่มีอยู่แล้ว';
  return err.message || err.code || 'unknown error';
}
function showScreen(id){
  const ls = document.getElementById('loginScreen');   // login lives at auth/login now
  if (ls) ls.hidden = id!=='login';
  document.getElementById('deniedScreen').hidden = id!=='denied';
  document.getElementById('appShell').hidden = id!=='app';
}

// Login lives on its own page (auth/login). Bounce there, optionally with a reason code.
function goLogin(code){
  location.replace('auth/login' + (code ? '?e=' + code : ''));
}
document.getElementById('logoutBtn').addEventListener('click', doLogout);
document.getElementById('deniedLogoutBtn').addEventListener('click', doLogout);

// Inline password modal — replaces window.prompt()/alert(), which some browsers
// and embedded webviews silently block. `onSubmit(pw)` returns an error string
// to show in place, or null on success (then the modal closes itself).
// opts.force: blocking mode (first-login change) — no Esc/cancel, the cancel
// button becomes "ออกจากระบบ"; opts.onDone() runs after success.
function askNewPassword(title, onSubmit, opts){
  const force = !!(opts && opts.force);
  const ov   = document.getElementById('pwModal');
  const a    = document.getElementById('pwNew');
  const b    = document.getElementById('pwNew2');
  const hint = document.getElementById('pwModalHint');
  const ok   = document.getElementById('pwConfirm');
  const no   = document.getElementById('pwCancel');
  document.getElementById('pwModalTitle').textContent = title || 'เปลี่ยนรหัสผ่าน';
  a.value = ''; b.value = ''; hint.textContent = ''; ok.disabled = false;
  const cancel0 = no.textContent;
  if (force) no.textContent = 'ออกจากระบบ';
  ov.hidden = false;
  setTimeout(()=>a.focus(), 30);

  function close(){ ov.hidden = true; no.textContent = cancel0; ok.removeEventListener('click', submit); no.removeEventListener('click', onCancel); ov.removeEventListener('keydown', onKey); }
  function onCancel(){ close(); if (force) doLogout(); }
  function onKey(e){ if (e.key === 'Enter') submit(); else if (e.key === 'Escape' && !force) close(); }
  async function submit(){
    const p = a.value, p2 = b.value;
    if (p.length < 8){ hint.textContent = 'รหัสผ่านต้องอย่างน้อย 8 ตัว'; return; }
    if (p !== p2){ hint.textContent = 'รหัสผ่านสองครั้งไม่ตรงกัน'; return; }
    ok.disabled = true; hint.textContent = 'กำลังบันทึก...';
    const err = onSubmit ? await onSubmit(p) : null;
    if (err){ ok.disabled = false; hint.textContent = err; return; }
    hint.textContent = 'สำเร็จ';
    if (force){ close(); if (opts.onDone) opts.onDone(); return; }
    setTimeout(close, 700);
  }
  ok.addEventListener('click', submit);
  no.addEventListener('click', onCancel);
  ov.addEventListener('keydown', onKey);
}

// First login after admin create/reset: must set own password before using the app.
function forcePasswordChange(){
  return new Promise((resolve)=>{
    askNewPassword('ตั้งรหัสผ่านใหม่', async (np)=>{
      const { error } = await sb.auth.updateUser({ password: np, data: { must_change_password: false } });
      return error ? ('ไม่สำเร็จ: ' + (error.message || error)) : null;
    }, { force:true, onDone: ()=>resolve(true) });
  });
}

function changeOwnPassword(){
  askNewPassword('เปลี่ยนรหัสผ่านของฉัน', async (np)=>{
    const { error } = await sb.auth.updateUser({ password: np });
    return error ? ('ไม่สำเร็จ: ' + (error.message || error)) : null;
  });
}

// --- profile modal: the only account UI a non-ADMIN / non-ASSISTANT sees ---
function openProfileModal(){
  if (!profile) return;
  document.getElementById('pmName').textContent  = profile.full_name || '–';
  document.getElementById('pmCode').textContent  = profile.employee_code || '–';
  document.getElementById('pmRole').textContent  = posLabel(profile);
  document.getElementById('pmHint').textContent = '';
  document.getElementById('profileModal').hidden = false;
}
document.getElementById('changePwBtn').addEventListener('click', ()=>{
  if (!currentUser) return;
  openProfileModal();
});

// Non-blocking toast — replaces alert(), which webviews and the
// "prevent additional dialogs" checkbox both suppress.
function toast(msg, kind){
  let host = document.getElementById('toastHost');
  if (!host){
    host = document.createElement('div'); host.id = 'toastHost';
    host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast ' + (kind === 'ok' ? 'toast-ok' : 'toast-err');
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(()=>{ el.classList.add('leaving'); setTimeout(()=>el.remove(), 130); }, kind === 'ok' ? 2600 : 4400);
}

// In-page confirm — replaces confirm(). Resolves true/false.
function confirmModal(text, opts){
  opts = opts || {};
  return new Promise(resolve=>{
    const ov  = document.getElementById('confirmModal');
    const yes = document.getElementById('confirmYes');
    const no  = document.getElementById('confirmNo');
    const match = document.getElementById('confirmMatchInput');
    document.getElementById('confirmText').textContent = text;
    document.getElementById('confirmTitle').textContent = opts.title || 'ยืนยัน';
    yes.textContent = opts.yes || 'ตกลง';
    yes.className = 'btn-sm ' + (opts.danger ? 'danger' : 'primary');
    let actionBusy = false;
    if (match){
      match.hidden = !opts.requireText;
      match.value = '';
      match.placeholder = opts.requireText ? `พิมพ์ ${(opts.requireText)} เพื่อยืนยัน` : '';
      match.setAttribute('aria-label', 'พิมพ์ชื่อชนิดงานเพื่อยืนยันการลบ');
      yes.disabled = !!opts.requireText;
      if (opts.requireText) match.oninput = ()=>{ yes.disabled = match.value !== opts.requireText; };
      else match.oninput = null;
    }
    ov.hidden = false;
    setTimeout(()=>opts.requireText ? match.focus() : no.focus(), 30);
    function done(v){ ov.hidden = true; yes.disabled = false; no.disabled = false; if(match){ match.hidden = true; match.value = ''; match.oninput = null; } yes.removeEventListener('click', onYes); no.removeEventListener('click', onNo); ov.removeEventListener('keydown', onKey); resolve(v); }
    function onYes(){
      if (yes.disabled) return;
      if (typeof opts.onConfirm !== 'function'){ done(true); return; }
      const idleLabel = opts.yes || 'ตกลง';
      actionBusy = true;
      yes.disabled = true; no.disabled = true; yes.textContent = 'กำลังลบ...';
      if (opts.onBusy) opts.onBusy(true);
      Promise.resolve().then(()=>opts.onConfirm()).then(ok=>{
        if (ok) done(true);
        else { actionBusy = false; yes.disabled = false; no.disabled = false; yes.textContent = idleLabel; if (opts.onBusy) opts.onBusy(false); }
      }).catch(()=>{
        actionBusy = false; yes.disabled = false; no.disabled = false; yes.textContent = idleLabel; if (opts.onBusy) opts.onBusy(false);
      });
    }
    function onNo(){ done(false); }
    function onKey(e){ if (e.key === 'Escape' && !actionBusy) done(false); else if (e.key === 'Enter'){ if (document.activeElement === yes && !yes.disabled) done(true); else if (document.activeElement === no && !no.disabled) done(false); } }
    yes.addEventListener('click', onYes);
    no.addEventListener('click', onNo);
    ov.addEventListener('keydown', onKey);
  });
}

async function doLogout(){
  try { sessionStorage.removeItem('gw-app'); } catch (e) {}  // next person gets device routing again
  try { await sb.auth.signOut(); } catch (e) {}
  profile = null; currentUser = null; jobs = []; roster = []; allJobs = null; allJobsStale = true;
  if (realtimeChannel){ sb.removeChannel(realtimeChannel); realtimeChannel = null; }
  goLogin();
}

// Which app(s) this account may open. An explicit profiles.apps wins; otherwise
// the LV default. 'erp' = /erp, 'mobile' = /app.
function allowedApps(p){
  if (p && Array.isArray(p.apps) && p.apps.length) return p.apps;
  if (!p) return [];
  if (isAdminP(p)) return ['erp','mobile'];
  if (lvOf(p) >= 3) return ['erp','mobile'];
  return ['mobile'];
}

// positions table (RLS: any active user reads; ADMIN also sees inactive ones)
async function loadPositions(){
  try{
    const { data, error } = await sb.from('positions').select('id,name,lv,active,sort').order('sort');
    if (error) throw error;
    positions = data || [];
  }catch(e){ /* keep previous list */ }
}

async function afterLogin(user){
  currentUser = user;
  // '*' already carries position_id + warehouse
  const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).single();
  if (error || !data){
    try { await sb.auth.signOut(); } catch (e) {}
    goLogin('notfound');
    return;
  }
  profile = data;
  await loadPositions();
  renderNav();
  if (profile.active === false){
    try { await sb.auth.signOut(); } catch (e) {}
    goLogin('inactive');
    return;
  }
  if (!allowedApps(profile).includes('erp')){
    if (allowedApps(profile).includes('mobile') && window.gwSwitchTo){
      window.gwSwitchTo('mobile');
      return;
    }
    try { await sb.auth.signOut(); } catch (e) {}
    goLogin('noaccess');
    return;
  }
  if (user.user_metadata && user.user_metadata.must_change_password){
    await forcePasswordChange();
  }
  showScreen('app');
  await loadDepartments();
  buildDeptChips();
  await loadTasksFromDb();
  wireRealtime();
  const hashed = readHashState();
  if (hashed.wh)    whFilter   = hashed.wh;
  if (hashed.dept)  deptFilter = hashed.dept;
  if (hashed.range) dateRange  = hashed.range;
  const validView = hashed.view && Object.prototype.hasOwnProperty.call(VIEW_FILTERS, hashed.view);
  await refreshAll(validView ? hashed.view : 'dashboard');
}

// ---------- tasks from DB (fallback to hardcoded) ----------
async function loadTasksFromDb(){
  try{
    const { data, error } = await sb.from('tasks').select('*').eq('active', true);
    if (error) throw error;
    if (data && data.length){
      const byDept = {};
      data.forEach(t=>{
        (byDept[t.department] = byDept[t.department] || []).push({ id:t.id, label:t.name, department:t.department,
          unit: t.unit_label ? 'custom' : 'vehicles', unitLabel: t.unit_label || 'จำนวน' });
      });
      Object.keys(byDept).forEach(d=>{ if (byDept[d].length) TASKS[d] = byDept[d]; });
    }
  }catch(e){ /* keep fallback */ }
}

// ---------- nav ----------
// Primary nav — shown in the sidebar (desktop / tablet rail) and the mobile
// bottom tab bar. `short` is the bottom-bar label.
const NAV = [
  {id:'productivity', label:'Productivity', short:'Productivity', icon:'dash', title:'Productivity', sub:'Productivity', productivityOnly:true},
  {id:'dashboard',  label:'ภาพรวม',      short:'ภาพรวม', icon:'dash',  title:'ภาพรวม', sub:'สรุปผลงานคลังสินค้าตามช่วงเวลาที่เลือก'},
  {id:'details',    label:'งานทั้งหมด',   short:'งาน',    icon:'list',  title:'งานทั้งหมด', sub:'รายการงานทุกชิ้นตามตัวกรองที่เลือก'},
  {id:'tasks',      label:'ชนิดงาน',      short:'ชนิด',   icon:'box',   title:'ชนิดงาน', sub:'ชนิดงานทั้งหมดของแต่ละฝั่ง — ปิดใช้งานหรือลบถาวรได้'},
  {id:'employees',  label:'พนักงาน',      short:'คน',    icon:'users', title:'พนักงาน', sub:'สรุปจำนวนงานที่ทำของพนักงานแต่ละคน'},
  {id:'skillmatrix', label:'Skill Matrix', short:'สกิล',  icon:'matrix', title:'Skill Matrix', sub:'ใครทำงานชนิดไหนได้บ้าง — แต้มนับจากจำนวนครั้งที่เคยทำสำเร็จ'},
  {id:'activitylog', label:'ประวัติการใช้งาน', short:'ประวัติ', icon:'list', title:'ประวัติการใช้งาน', sub:'รายการกิจกรรมในระบบสำหรับผู้ดูแล', adminOnly:true},
];
// Secondary — reached via the gear icon in the header, not the main nav.
const SECONDARY = [
  {id:'users', label:'ผู้ใช้งานระบบ', icon:'lock', title:'ผู้ใช้งานระบบ', sub:'รายชื่อบัญชีผู้ใช้งาน'},
];
const ALL_NAV = [...NAV, ...SECONDARY];

const canSwitchToRecord = () => !!profile && isAdminP(profile) || (!!profile && lvOf(profile) >= 3);
// step 18: warehouses this user may open in Productivity. ADMIN = A,B; others = warehouses with a
// staff_scope row AND the role rule (ASSISTANT, or SUPERVISOR LV3+). LV4+ also gets B (UI only: B has
// no data source). A is NOT widened here: RLS can_see_productivity() stays the real gate for A rows.
function productivityWhList(){
  if (!profile) return [];
  if (isAdminP(profile)) return ['A','B'];
  const role=String(profile.role||'').toUpperCase();
  const uid=currentUser && currentUser.id;
  const has=w=>!!uid && scopes.some(s=>s.profile_id===uid && String(s.warehouse).toUpperCase()===w);
  const roleOk=role==='ASSISTANT' || (role==='SUPERVISOR' && lvOf(profile)>=3);
  return ['A','B'].filter(w=>has(w) && (roleOk || (w==='B' && lvOf(profile)>=4)));
}
function canSeeProductivity(){ return productivityWhList().length > 0; }
// active departments of warehouse B from loaded departments data (never hard-coded)
function productivityDeptsB(){
  const b = DEPT_BY_WH.B || {keys:[],plain:{}};
  return (b.keys||[]).map(code=>({code, name: (b.plain&&b.plain[code]) || code}));
}
let prodNav = {wh:'', topic:'', dept:''};   // pick from the Productivity flyout, read by goView

// Sidebar topic groups (2026-12-09). Each group lists NAV ids in display order;
// a group renders only the items that passed their own permission check, and
// a group with no visible items is dropped. Bottom bar (phones) stays flat.
const NAV_RECORD = {id:'record', label:'บันทึกงาน', icon:'bolt'};
const NAV_GROUPS = [
  // step 15: ภาพรวม + งานคลัง merged into one OPS group that opens as a flyout panel to the right
  {id:'ops',          label:'OPS',                       short:'OPS',    ids:['dashboard','details','record','tasks','employees','skillmatrix'], flyout:true},
  {id:'productivity', label:'Productivity',              short:'Prod',   ids:['productivity'], flyout:true},
  {id:'system',       label:'ผู้ดูแลระบบ',                short:'ระบบ',   ids:['activitylog']},
];
const NAV_GROUPS_KEY = 'wo.navGroups';
function navGroupsFor(items){
  const byId = new Map(items.map(n=>[n.id, n]));
  return NAV_GROUPS.map(g=>({...g, items:g.ids.map(id=>byId.get(id)).filter(Boolean)})).filter(g=>g.items.length);
}
// step 16 (user rule): no menu item may ever disappear by collapsing, in any group, rail or full sidebar.
// Collapse is disabled everywhere; any old stored wo.navGroups state is cleared and ignored.
function navRail(){ return !!(document.documentElement && document.documentElement.classList.contains('sb-rail')); }
const NAV_COLLAPSE_ENABLED = false;
function loadNavCollapsed(){
  if (!NAV_COLLAPSE_ENABLED){ try{ localStorage.removeItem(NAV_GROUPS_KEY); }catch(e){} return {}; }
  try{ const v = JSON.parse(localStorage.getItem(NAV_GROUPS_KEY) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; }
  catch(e){ return {}; }
}
function saveNavCollapsed(map){ try{ localStorage.setItem(NAV_GROUPS_KEY, JSON.stringify(map)); }catch(e){} }
// opens the group that holds view `id`; returns true when something changed
function openNavGroupFor(id, map){
  const g = NAV_GROUPS.find(x=>x.ids.includes(id));
  if (!g || g.flyout || !map[g.id]) return false;
  delete map[g.id]; return true;
}
function setNavGroupShut(groupId, shut){
  if (NAV_GROUPS.find(x=>x.id===groupId)?.flyout) return;
  const box = document.querySelector(`[data-nav-group-box="${groupId}"]`); if (!box) return;
  const head = box.querySelector('.ng-head'), list = box.querySelector('.ng-items');
  box.classList.toggle('shut', shut); list.hidden = shut; head.setAttribute('aria-expanded', String(!shut));
  const g = NAV_GROUPS.find(x=>x.id===groupId);
  const names = [...list.querySelectorAll('.navbtn')].map(b=>b.dataset.tip).join(', ');
  if (g) head.dataset.tip = `${g.label}: ${names} · ${shut ? 'คลิกเพื่อขยาย' : 'คลิกเพื่อหุบ'}`;
}
function toggleNavGroup(groupId){
  if (!NAV_COLLAPSE_ENABLED) return;
  const map = loadNavCollapsed();
  const shut = !map[groupId];
  if (shut) map[groupId] = true; else delete map[groupId];
  saveNavCollapsed(map); setNavGroupShut(groupId, shut);
}

// ---- OPS flyout (step 15): panel appended to body, position:fixed right of the sidebar ----
let navFlyItems = {}, navFlyOpen = null;
function navFlyPanel(){ return document.getElementById('navFlyout'); }
function closeNavFlyout(focusBtn){
  const panel = navFlyPanel();
  if (panel){ panel.removeAttribute('id'); panel.classList.remove('on'); setTimeout(()=>panel.remove(), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 130); }
  const btn = navFlyOpen && document.querySelector(`[data-nav-flyout="${navFlyOpen}"]`);
  if (btn){ btn.setAttribute('aria-expanded','false'); btn.classList.remove('fly-open'); if (focusBtn) btn.focus(); }
  navFlyOpen = null;
}
function openNavFlyout(groupId, focusFirst){
  closeNavFlyout(false);
  const btn = document.querySelector(`[data-nav-flyout="${groupId}"]`), items = navFlyItems[groupId];
  if (!btn || !items || !items.length) return;
  const side = document.getElementById('sidebar'), r = btn.getBoundingClientRect(), sr = side ? side.getBoundingClientRect() : r;
  const panel = document.createElement('div');
  panel.id = 'navFlyout'; panel.className = 'nav-flyout'; panel.setAttribute('aria-label', btn.getAttribute('aria-label') || groupId);
  if (groupId === 'productivity'){
    const whs = productivityWhList(); if (!whs.length) return;
    panel.classList.add('nav-fly-prod'); panel.setAttribute('role','group');
    panel.dataset.wh = (activeView==='productivity' && whs.includes(prodNav.wh)) ? prodNav.wh : whs[0];
    panel.innerHTML = prodFlyHtml(whs, panel.dataset.wh);
  } else {
    panel.setAttribute('role','menu');
    panel.innerHTML = items.map(n=>`<button type="button" class="navbtn" role="menuitem" data-view="${n.id}" aria-current="${n.id===activeView}"><span class="nav-ic">${ICONS[n.icon]}</span><span class="nav-tx">${esc(n.label)}</span></button>`).join('');
  }
  document.body.appendChild(panel);
  panel.style.left = (sr.right + 8) + 'px';
  navFlyClamp(panel, r.top);
  navFlyOpen = groupId; btn.setAttribute('aria-expanded','true'); btn.classList.add('fly-open');
  document.querySelectorAll('.sb-tip').forEach(t=>t.classList.remove('on'));
  requestAnimationFrame(()=>panel.classList.add('on'));
  if (focusFirst){ const list = [...panel.querySelectorAll('.navbtn')]; (list.find(b=>b.getAttribute('aria-current')==='true') || list[0]).focus(); }
}
function navFlyClamp(panel, top){
  if (top == null) top = parseFloat(panel.style.top) || 8;
  const maxTop = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
  panel.style.top = Math.min(Math.max(8, top), maxTop) + 'px';
}
// step 18: Productivity panel = warehouse tabs (A|B) + that warehouse's list. B = coming soon, no data.
function prodFlyHtml(whs, wh){
  const label = {A:'คลัง A', B:'คลัง B'};
  const head = whs.length > 1
    ? `<div class="nfp-tabs" role="tablist" aria-label="เลือกคลัง">${whs.map(w=>`<button type="button" role="tab" class="nfp-tab" data-prod-tab="${w}" id="nfpTab${w}" aria-selected="${w===wh}" aria-controls="nfpList" tabindex="${w===wh?0:-1}">${label[w]}</button>`).join('')}</div>`
    : `<div class="nfp-head">${label[wh]}</div>`;
  let list;
  if (wh === 'A'){
    const topics = (window.Productivity && window.Productivity.TOPICS) || [];
    list = topics.map(t=>`<button type="button" class="navbtn" data-view="productivity" data-prod-wh="A" data-prod-topic="${esc(t.id)}"><span class="nav-tx">${esc(t.label)}</span></button>`).join('');
  } else {
    const depts = productivityDeptsB();
    list = depts.length
      ? depts.map(d=>`<button type="button" class="navbtn" data-view="productivity" data-prod-wh="B" data-prod-dept="${esc(d.code)}"><span class="nav-tx">${esc(d.name)}</span><span class="nfp-soon">เร็วๆ นี้</span></button>`).join('')
      : `<p class="nfp-empty">ยังไม่มีแผนก</p>`;
  }
  return `${head}<div class="nfp-list" id="nfpList"${whs.length>1?` role="tabpanel" aria-labelledby="nfpTab${wh}"`:''}>${list}</div>`;
}
function prodFlyTab(panel, wh, focus){
  const whs = productivityWhList(); if (!whs.includes(wh)) return;
  panel.dataset.wh = wh; panel.innerHTML = prodFlyHtml(whs, wh); navFlyClamp(panel);
  if (focus){ const t = panel.querySelector(`[data-prod-tab="${wh}"]`); if (t) t.focus(); }
}
function toggleNavFlyout(groupId, focusFirst){ if (navFlyOpen === groupId) closeNavFlyout(false); else openNavFlyout(groupId, focusFirst); }
function navFlyKey(e){
  if (!navFlyOpen && !e.target.closest('[data-nav-flyout]')) return false;
  const btn = e.target.closest('[data-nav-flyout]');
  if (btn && !navFlyOpen && ['Enter',' ','ArrowRight'].includes(e.key)){ e.preventDefault(); openNavFlyout(btn.dataset.navFlyout, true); return true; }
  const panel = navFlyPanel(); if (!panel) return false;
  const modalOpen = [...document.querySelectorAll('.modal, [role="dialog"]')].some(m=>!m.hidden && m.offsetParent !== null);
  if (e.key === 'Escape'){ if (modalOpen) return false; e.preventDefault(); e.stopImmediatePropagation(); closeNavFlyout(true); return true; }
  if (!panel.contains(e.target)) return false;
  const tab = e.target.closest('[data-prod-tab]');
  if (tab && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')){
    e.preventDefault(); const tabs = [...panel.querySelectorAll('[data-prod-tab]')], i = tabs.indexOf(tab), d = e.key === 'ArrowRight' ? 1 : -1;
    prodFlyTab(panel, tabs[(i + d + tabs.length) % tabs.length].dataset.prodTab, true); return true;
  }
  if (tab && e.key === 'ArrowDown'){ e.preventDefault(); const first = panel.querySelector('.navbtn'); if (first) first.focus(); return true; }
  const list = [...panel.querySelectorAll('.navbtn')], i = list.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp'){ e.preventDefault(); const d = e.key === 'ArrowDown' ? 1 : -1; list[(i + d + list.length) % list.length].focus(); return true; }
  if (e.key === 'ArrowLeft' || (e.key === 'Tab' && ((e.shiftKey && i === 0) || (!e.shiftKey && i === list.length - 1)))){ e.preventDefault(); closeNavFlyout(true); return true; }
  return false;
}
document.addEventListener('keydown', navFlyKey, true);
document.addEventListener('click', e=>{
  if (!navFlyOpen) return;
  const panel = navFlyPanel();
  if (panel && panel.contains(e.target)){
    const tab = e.target.closest('[data-prod-tab]');
    if (tab){ prodFlyTab(panel, tab.dataset.prodTab, false); return; }   // tab switch keeps the panel open
    const pick = e.target.closest('[data-prod-wh]');
    if (pick) prodNav = {wh: pick.dataset.prodWh, topic: pick.dataset.prodTopic || '', dept: pick.dataset.prodDept || ''};
    if (e.target.closest('[data-view]')) setTimeout(()=>closeNavFlyout(false), 0); return;
  }
  if (!e.target.closest('[data-nav-flyout]')) closeNavFlyout(false);
}, true);
window.addEventListener('resize', ()=>closeNavFlyout(false));

// adminOnly items (ตำแหน่ง & LV) only show for ADMIN — rebuilt on login/logout
function renderNav(){
  const items = NAV.filter(n => (!n.adminOnly || isUserAdminFull()) && (!n.productivityOnly || canSeeProductivity()));
  // non-admin sees only โปรไฟล์ของฉัน + ออกจากระบบ in the account menu
  const adm = canManageUsers();
  const showRec = canSwitchToRecord();
  document.getElementById('gearBtn').hidden = !adm;
  document.getElementById('mobUsersBtn').hidden = !adm;
  document.getElementById('exportCsvBtn').hidden = !adm;
  const navItems = showRec ? [...items, NAV_RECORD] : items;
  const groups = navGroupsFor(navItems);
  const collapsed = loadNavCollapsed();
  if (openNavGroupFor(activeView, collapsed)) saveNavCollapsed(collapsed);
  closeNavFlyout(false);
  navFlyItems = {};
  document.getElementById('navList').innerHTML = groups.map(g=>{
    if (g.flyout){
      navFlyItems[g.id] = g.items;
      const cur = g.items.some(n=>n.id===activeView);
      return `
  <div class="nav-group nav-group-fly" data-nav-group-box="${g.id}">
    <button type="button" class="navbtn ng-flybtn${cur ? ' has-current' : ''}" data-nav-flyout="${g.id}" data-tip="${esc(g.label)}: ${esc(g.items.map(n=>n.label).join(', '))}" aria-haspopup="${g.id==='productivity' ? 'dialog' : 'menu'}" aria-expanded="false" aria-controls="navFlyout" aria-label="${esc(g.label)}">
      <span class="nav-ic">${ICONS[g.id==='productivity' ? 'dash' : 'queue']}</span><span class="nav-tx">${esc(g.label)}</span><span class="ng-short">${esc(g.short)}</span><span class="ng-chev">${ICONS.chevron}</span>
    </button>
  </div>`;
    }
    const shut = !!collapsed[g.id];
    const names = g.items.map(n=>n.label).join(', ');
    const tip = !NAV_COLLAPSE_ENABLED ? `${g.label}: ${names}` : `${g.label}: ${names} · ${shut ? 'คลิกเพื่อขยาย' : 'คลิกเพื่อหุบ'}`;
    return `
  <div class="nav-group${shut ? ' shut' : ''}" data-nav-group-box="${g.id}">
    <button type="button" class="ng-head" data-nav-group="${g.id}" data-tip="${esc(tip)}" aria-expanded="${!shut}" aria-controls="ng-${g.id}" aria-label="${esc(g.label)}">
      <span class="ng-short">${esc(g.short)}</span><span class="ng-tx">${esc(g.label)}</span><span class="ng-chev">${ICONS.chevron}</span>
    </button>
    <div class="ng-items" id="ng-${g.id}"${shut ? ' hidden' : ''}>${g.items.map(n=>`
      <button type="button" class="navbtn" data-view="${n.id}" data-tip="${esc(n.label)}" aria-label="${esc(n.label)}" aria-current="${n.id===activeView}">
        <span class="nav-ic">${ICONS[n.icon]}</span><span class="nav-tx">${esc(n.label)}</span>
      </button>`).join('')}
    </div>
  </div>`;
  }).join('');
  document.getElementById('botNav').innerHTML = items.map(n=>`
  <button type="button" class="botbtn" data-view="${n.id}" aria-current="${n.id===activeView}">
    ${ICONS[n.icon]}<span>${n.short}</span>
  </button>`).join('') + (showRec ? `
  <button type="button" class="botbtn" data-view="record">
    ${ICONS.bolt}<span>บันทึก</span>
  </button>` : '');
}
renderNav();
document.getElementById('deniedLockIcon').innerHTML = ICONS.lock;

// account actions — give each a glyph + label, then dock the row into the
// sidebar bottom on tablet/desktop, or leave it in the page header on phones
// (where the sidebar is replaced by the bottom tab bar).
document.getElementById('gearBtn').dataset.tip = 'ผู้ใช้งานระบบ'; document.getElementById('changePwBtn').dataset.tip = 'โปรไฟล์ของฉัน'; document.getElementById('logoutBtn').dataset.tip = 'ออกจากระบบ';
document.getElementById('gearBtn').innerHTML      = ICONS.gear     + '<span class="act-tx">ผู้ใช้งานระบบ</span>';
document.getElementById('exportCsvBtn').innerHTML = ICONS.download + '<span>ส่งออก CSV</span>';
document.getElementById('changePwBtn').innerHTML  = ICONS.id       + '<span class="act-tx">โปรไฟล์ของฉัน</span>';
document.getElementById('logoutBtn').innerHTML    = ICONS.logout   + '<span class="act-tx">ออกจากระบบ</span>';
(function(){
  const acts = document.getElementById('acctActions');
  const side = document.querySelector('.sidebar');
  const head = document.querySelector('.pagehead');
  const mq   = window.matchMedia('(min-width:640px)');
  const place = () => { mq.matches ? side.appendChild(acts) : head.appendChild(acts); };
  place();
  mq.addEventListener('change', place);
})();

// ---- icon rail: always collapsed; only the hovered / focused item shows its label ----
(function(){
  const side = document.getElementById('sidebar');
  const tip = document.createElement('div'); tip.className = 'sb-tip'; tip.setAttribute('role','tooltip'); document.body.appendChild(tip);
  const hide = () => tip.classList.remove('on');
  const show = el => {
    if (el.matches('[data-nav-flyout]') && el.getAttribute('aria-expanded') === 'true') return hide();
    const txt = el.dataset.tip; if (!txt) return hide();
    const r = el.getBoundingClientRect();
    tip.textContent = txt; tip.style.left = (r.right + 14) + 'px'; tip.style.top = (r.top + r.height/2) + 'px'; tip.classList.add('on');
  };
  const tipEl = e => e.target.closest && e.target.closest('[data-tip]');
  side.addEventListener('mouseover', e => { const el = tipEl(e); el ? show(el) : hide(); });
  side.addEventListener('mouseleave', hide);
  side.addEventListener('focusin', e => { const el = tipEl(e); el ? show(el) : hide(); });
  side.addEventListener('focusout', hide);
  side.addEventListener('click', hide);
  side.addEventListener('scroll', ()=>{ hide(); closeNavFlyout(false); });
})();
// ---- table density (stored per browser) ----
(function(){
  const btns = document.querySelectorAll('[data-density]');
  const set = v => {
    document.body.classList.toggle('compact', v === '1');
    btns.forEach(b=>b.setAttribute('aria-pressed', String(b.dataset.density === v)));
  };
  let saved = '0'; try{ saved = localStorage.getItem('wo.density') || '0'; }catch(e){}
  set(saved);
  btns.forEach(b=>b.addEventListener('click', ()=>{ set(b.dataset.density); try{ localStorage.setItem('wo.density', b.dataset.density); }catch(e){} }));
})();

// which filter controls make sense on each view (others are hidden)
const VIEW_FILTERS = {
  productivity: [],
  dashboard: ['range','wh','dept','search'],
  details:   ['range','wh','dept'],   // this view has its own search box in the table toolbar
  queue:     ['wh','dept','search'],
  tasks:     [],   // master-detail has its own warehouse tabs and search
  positions: [],
  employees: ['range','wh','dept','search'],
  skillmatrix: [],   // the Skill page has its own warehouse tabs, search and dept chips
  users:     [],   // users view has its own search + tabs
  record:    ['range','wh','dept'],
  activitylog: ['range','wh'],
};
function syncFilterbar(){
  const show = VIEW_FILTERS[activeView] || ['range','wh','dept','search'];
  const set = (elId, key) => { const el = document.getElementById(elId); if (el) el.hidden = !show.includes(key); };
  set('rangeGroup','range'); set('whGroup','wh'); set('deptGroup','dept'); set('searchGroup','search');
  renderWhChips();     // may hide #whGroup further (single-warehouse user)
  buildDeptChips();
  const whLabel=document.querySelector('#whGroup .fb-label'), deptLabel=document.querySelector('#deptGroup .fb-label');
  if(whLabel) whLabel.textContent=activeView==='record'?'ฝั่ง':'คลัง';
  if(deptLabel) deptLabel.textContent=activeView==='record'?'แผนก':'ฝั่ง';
  syncDatePick();
  const bar = document.getElementById('filterbar');
  if (bar){
    const anyVisible = ['rangeGroup','whGroup','deptGroup','searchGroup']
      .some(id => { const el = document.getElementById(id); return el && !el.hidden; });
    bar.hidden = !anyVisible;
    bar.classList.toggle('filterbar--search-only',
      show.length === 1 && show[0] === 'search');
  }
}

// ADMIN sees every warehouse; LV4-5 see only staff_scope warehouses; LV1-3 see home warehouse only
function myWhList(){
  if (seesAllWh()) return WH_KEYS.slice();
  const lv = lvOf(profile);
  if (lv >= 4){
    const uid = currentUser && currentUser.id;
    return [...new Set(scopes.filter(s=>s.profile_id===uid).map(s=>s.warehouse))].sort();
  }
  return (profile && profile.warehouse) ? [profile.warehouse] : [];
}
function buildDeptChips(){
  const el = document.getElementById('deptSelect');
  if (!el) return;
  const recordPairs = activeView==='record' ? recAllowedPairs().filter(p=>whFilter==='ALL'||p.warehouse===whFilter) : null;
  const keys = recordPairs ? [...new Set(recordPairs.map(p=>p.department))].sort() : deptKeysFor(whFilter);
  if (deptFilter !== 'ALL' && !keys.includes(deptFilter)) deptFilter = 'ALL';
  el.innerHTML = [['ALL','ทั้งหมด'], ...keys.map(d=>[d, deptName(d, whFilter==='ALL' ? recordPairs?.find(p=>p.department===d)?.warehouse : whFilter)])].map(([v,label])=>
    `<option value="${esc(v)}" ${v===deptFilter?'selected':''}>${esc(label)}</option>`
  ).join('');
}
function renderWhChips(){
  const el = document.getElementById('whSelect');
  const grp = document.getElementById('whGroup');
  if (!el || !grp) return;
  const isAdm = seesAllWh();
  const mine = myWhList();
  let opts;
  if (activeView==='record') opts = [['ALL','ทั้งหมด'], ...mine.map(w=>[w, w])];
  else if (isAdm) opts = [['ALL','ทั้งหมด'], ...WH_KEYS.map(w=>[w, w])];
  else if (mine.length >= 2) opts = mine.map(w=>[w, w]);   // toggle A/B, no "ทั้งหมด"
  else opts = null;                                        // 0–1 warehouse -> no filter

  if (!opts){
    grp.hidden = true;
    whFilter = mine[0] || 'ALL';
    return;
  }
  const valid = opts.map(o=>o[0]);
  if (!valid.includes(whFilter)) whFilter = valid[0];
  el.innerHTML = opts.map(([v,label])=>
    `<option value="${esc(v)}" ${v===whFilter?'selected':''}>${esc(label)}</option>`
  ).join('');
}

function syncDatePick(){
  const custom = dateRange === 'custom';
  const btn = document.getElementById('calBtn');
  if (btn){
    btn.setAttribute('aria-pressed', custom);
    btn.title = custom ? ('ช่วง: ' + rangeLabel()) : 'เลือกช่วงวันที่';
  }
}
function applyCustomRange(){
  let f = document.getElementById('dateFromInput').value;
  let t = document.getElementById('dateToInput').value;
  if (!f && !t){ toast('เลือกวันที่อย่างน้อย 1 ช่อง'); return; }
  if (!f) f = t; if (!t) t = f;
  if (f > t){ [f, t] = [t, f]; }
  dateFrom = f; dateTo = t; dateRange = 'custom';
  document.getElementById('datePop').hidden = true;
  document.querySelectorAll('#rangeChips .chip').forEach(c=>c.setAttribute('aria-pressed','false'));
  syncDatePick(); render(); if(activeView==='activitylog')reloadActivityLogPage();
}

function goView(id){
  if (id === 'queue') id = 'dashboard';   // approval queue removed 2026-11-24
  if (id === 'productivity' && !canSeeProductivity()) id = 'dashboard';
  if (id === 'record' && !canSwitchToRecord()) return;
  if (id === 'users' && !canManageUsers()){ openProfileModal(); return; }
  if (id === 'activitylog' && !isUserAdminFull()) id = 'dashboard';
  if (id === 'positions'){ id = isUserAdminFull() ? 'users' : 'dashboard'; if (id==='users') setTimeout(openPosModal, 0); }
  activeView = id;
  syncFilterbar();
  document.querySelectorAll('[data-view]').forEach(b=>b.setAttribute('aria-current', b.dataset.view===id));
  { const m = loadNavCollapsed(); const g = NAV_GROUPS.find(x=>x.ids.includes(id));
    if (openNavGroupFor(id, m)){ saveNavCollapsed(m); if (g) setNavGroupShut(g.id, false); } }
  document.querySelectorAll('[data-nav-flyout]').forEach(b=>b.classList.toggle('has-current', (navFlyItems[b.dataset.navFlyout]||[]).some(n=>n.id===id)));
  document.querySelectorAll('.view').forEach(v=>v.classList.remove('active'));
  document.getElementById('view-'+id).classList.add('active');
  const n = ALL_NAV.find(x=>x.id===id) || NAV[0];
  document.getElementById('pageTitle').textContent = n.title;
  { const sb = document.getElementById('syncBox'); if (sb) sb.hidden = (id === 'productivity'); } // Productivity is not synced with the mobile app
  document.querySelectorAll('[data-top-views]').forEach(el=>el.classList.toggle('off', !el.dataset.topViews.split(' ').includes(id)));
  document.getElementById('addDeptOpenBtn').hidden = isReadOnly();
  if (id==='users') Promise.all([refreshUsers(), refreshScopes()]).then(renderUsersTable);
  if (id==='activitylog') { resetActivityLogPages(); Promise.resolve(users.length ? null : refreshUsers()).then(loadActivityLogPage); }
  if (id==='tasks') refreshTasksAdmin().then(render);
  if (id==='employees'){ allJobsStale = true; refreshEmployeesAll().then(render); }
  if (id==='record') { searchTerm=''; const si=document.getElementById('searchInput'); if(si)si.value=''; renderRecordPage(); }
  if (id==='productivity' && window.Productivity){
    // step 18: the mount guard gets the allowed warehouses; a B-only user can never load A data
    const whs = productivityWhList();
    const wh = whs.includes(prodNav.wh) ? prodNav.wh : whs[0];
    window.Productivity.mount(sb, profile, {whs, wh, topic: wh==='A' ? prodNav.topic : '', dept: prodNav.dept, depts: productivityDeptsB()});
    prodNav = {wh, topic:'', dept:''};
  }
  render();
}

document.addEventListener('change', e=>{
  if (e.target.id === 'whSelect'){ whFilter = e.target.value; buildDeptChips(); render(); if(activeView==='activitylog')reloadActivityLogPage(); return; }
  if (e.target.id === 'deptSelect'){ deptFilter = e.target.value; render(); return; }
  if (e.target.id === 'activityActionFilter'){ reloadActivityLogPage(); return; }
});
document.addEventListener('input', e=>{
  if(e.target.id!=='activityNameSearch')return;
  clearTimeout(activitySearchTimer);
  activitySearchTimer=setTimeout(reloadActivityLogPage,250);
});

// keyboard support for the sortable table headers (mouse-only before —
// clickable <th> with no key handler is a keyboard-nav dead end)
document.addEventListener('keydown', e=>{
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const th = e.target.closest('[data-dt-sort],[data-emp-sort]');
  if (!th) return;
  e.preventDefault();
  th.click();
});

document.addEventListener('input', e=>{
  if (e.target.id === 'ndColor'){ refreshColorHint(e.target, document.getElementById('ndColorHint')); return; }
  const key = e.target.dataset && e.target.dataset.deptColor;
  if (key){ refreshColorHint(e.target, document.querySelector(`[data-dept-color-hint="${key}"]`)); return; }
});

document.addEventListener('click', e=>{
  if (e.target.closest('#retryBtn')){ refreshAll(); return; }
  if (e.target.closest('[data-clear-filters]')){ clearFilters(); return; }

  if (e.target.closest('#gearBtn')){
    if (canManageUsers()) goView('users'); else openProfileModal();
    return;
  }
  if (e.target.closest('#pmClose')){ document.getElementById('profileModal').hidden = true; return; }
  if (e.target.closest('#pmChangePwBtn')){
    document.getElementById('profileModal').hidden = true;
    changeOwnPassword();
    return;
  }

  const empRow = e.target.closest('#employeesTable tbody tr[data-emp]');
  if (empRow){ openEmpPanel(empRow.dataset.emp); return; }
  if (e.target.closest('#empClose') || e.target.id === 'empModal'){ closeEmpModal(); return; }
  const erChip = e.target.closest('#emRange .chip');
  if (erChip){
    empPanel.range = erChip.dataset.er;
    document.querySelectorAll('#emRange .chip').forEach(c=>c.setAttribute('aria-pressed', String(c===erChip)));
    renderEmpPanel(); return;
  }
  const etChip = e.target.closest('#emTabs .chip');
  if (etChip){
    empPanel.tab = etChip.dataset.et;
    document.querySelectorAll('#emTabs .chip').forEach(c=>c.setAttribute('aria-pressed', String(c===etChip)));
    renderEmpTable(); return;
  }

  if (e.target.closest('#mobUsersBtn')){ goView('users'); return; }
  if (e.target.closest('#mobProfileBtn')){ openProfileModal(); return; }

  if (e.target.closest('#activityPrev')){ if(!activityBusy&&activityCursors.length>1){activityCursors.pop();loadActivityLogPage();} return; }
  if (e.target.closest('#activityNext')){ if(!activityBusy&&activityHasMore&&activityRows.length){activityCursors.push(activityNextCursor);loadActivityLogPage();} return; }
  if (e.target.closest('#activityRefresh')){ reloadActivityLogPage(); return; }

  const appSwitchBtn = e.target.closest('[data-app-switch]');
  if (appSwitchBtn){
    if (window.gwSwitchTo) window.gwSwitchTo(appSwitchBtn.dataset.appSwitch);
    return;
  }

  const navGroupBtn = e.target.closest('[data-nav-group]');
  if (navGroupBtn){ toggleNavGroup(navGroupBtn.dataset.navGroup); return; }
  const navFlyBtn = e.target.closest('[data-nav-flyout]');
  if (navFlyBtn){ toggleNavFlyout(navFlyBtn.dataset.navFlyout, e.detail === 0); return; }

  const navBtn = e.target.closest('[data-view]');
  if (navBtn){ goView(navBtn.dataset.view); return; }

  const rangeChip = e.target.closest('#rangeChips [data-range]');
  if (rangeChip){
    document.querySelectorAll('#rangeChips .chip').forEach(c=>c.setAttribute('aria-pressed','false'));
    rangeChip.setAttribute('aria-pressed','true');
    dateRange = rangeChip.dataset.range; dateFrom = dateTo = null;
    syncDatePick(); render(); if(activeView==='activitylog')reloadActivityLogPage(); return;
  }
  if (e.target.closest('#calBtn')){
    const pop = document.getElementById('datePop');
    pop.hidden = !pop.hidden;
    if (!pop.hidden){
      document.getElementById('dateFromInput').value = dateFrom || todayISO();
      document.getElementById('dateToInput').value   = dateTo   || todayISO();
    }
    return;
  }
  if (e.target.closest('#dateApplyBtn')){ applyCustomRange(); return; }
  if (e.target.closest('#dateClearBtn')){
    dateFrom = dateTo = null; dateRange = 'all';
    document.getElementById('datePop').hidden = true;
    document.querySelectorAll('#rangeChips .chip').forEach(c=>c.setAttribute('aria-pressed', c.dataset.range==='all'));
    syncDatePick(); render(); if(activeView==='activitylog')reloadActivityLogPage(); return;
  }
  // click outside the date popover closes it
  if (!e.target.closest('#datePick')){
    const pop = document.getElementById('datePop');
    if (pop && !pop.hidden) pop.hidden = true;
  }
  if (e.target.closest('#actionStripBtn')){ goView('queue'); return; }
  if (e.target.closest('#exportCsvBtn')){ exportJobsCsv(); return; }
  if (e.target.closest('#exportEmpCsvBtn')){ exportEmployeesXlsx(); return; }

  const batchBtn = e.target.closest('[data-approve-dept]');
  if (batchBtn){ approveDept(batchBtn.dataset.approveDept); return; }

  const approveBtn = e.target.closest('[data-approve-job]');
  if (approveBtn){
    const card = approveBtn.closest('.q-card');
    if (card) card.classList.add('q-done');       // brief ✓ until the queue re-renders
    setJobStatus(approveBtn.dataset.approveJob, 'approved');
    return;
  }
  const rejectBtn = e.target.closest('[data-reject-job]');
  if (rejectBtn){ setJobStatus(rejectBtn.dataset.rejectJob, 'rejected'); return; }
  const delJobBtn = e.target.closest('[data-del-job]');
  if (delJobBtn){ deleteJob(delJobBtn.dataset.delJob); return; }

  const taskToggleBtn = e.target.closest('[data-task-toggle]');
  if (taskToggleBtn){ toggleTaskActive(taskToggleBtn.dataset.taskToggle, taskToggleBtn.dataset.next === 'true'); return; }
  const taskDelBtn = e.target.closest('[data-task-del]');
  if (taskDelBtn){ deleteTask(taskDelBtn.dataset.taskDel); return; }

  if (e.target.closest('#createDeptBtn')){ createDeptFromForm(); return; }
  const deptSaveBtn = e.target.closest('[data-dept-save]');
  if (deptSaveBtn){ saveDeptRow(deptSaveBtn.dataset.deptSave); return; }
  const deptToggleBtn = e.target.closest('[data-dept-toggle]');
  if (deptToggleBtn){ toggleDeptActive(deptToggleBtn.dataset.deptToggle, deptToggleBtn.dataset.next === 'true'); return; }
  const deptDelBtn = e.target.closest('[data-dept-del]');
  if (deptDelBtn){ deleteDept(deptDelBtn.dataset.deptDel); return; }

  const ustat = e.target.closest('[data-ustatus]');
  if (ustat){ usersStatus = ustat.dataset.ustatus; renderUsersTable(); return; }
  const uwh = e.target.closest('[data-uwh]');
  if (uwh){ usersWh = uwh.dataset.uwh; usersDept = 'ALL'; renderUsersTable(); return; }
  const udept = e.target.closest('[data-udept]');
  if (udept){ usersDept = udept.dataset.udept; renderUsersTable(); return; }
  if (e.target.closest('[data-close-umodal]')){ closeUserModal(); return; }
  if (e.target.id === 'userModal'){ closeUserModal(); return; }
  if (e.target.id === 'addUserModal' || e.target.closest('#nuClose')){ document.getElementById('addUserModal').hidden = true; return; }
  if (e.target.id === 'posModal' || e.target.closest('#posClose')){ document.getElementById('posModal').hidden = true; return; }
  if (e.target.closest('#openPosBtn')){ openPosModal(); return; }
  if (e.target.closest('#openAddUserBtn')){ if (isUserAdminFull()){ document.getElementById('addUserModal').hidden = false; const c = document.getElementById('nuCode'); if (c) c.focus(); } return; }
  const openUser = e.target.closest('[data-open-user]');
  if (openUser){ openUserModal(openUser.dataset.openUser); return; }

  const kebab = e.target.closest('[data-kebab]');
  document.querySelectorAll('.uc-menu:not([hidden])').forEach(m=>{
    if (!kebab || m !== kebab.nextElementSibling){ m.hidden = true; const b = m.previousElementSibling; if (b) b.setAttribute('aria-expanded','false'); }
  });
  if (kebab){ const m = kebab.nextElementSibling; m.hidden = !m.hidden; kebab.setAttribute('aria-expanded', String(!m.hidden)); return; }
  const saveUserBtn = e.target.closest('[data-save-user]');
  if (saveUserBtn){ saveUserRow(saveUserBtn.dataset.saveUser); return; }
  const toggleUserBtn = e.target.closest('[data-toggle-user]');
  if (toggleUserBtn){ toggleUserActive(toggleUserBtn.dataset.toggleUser, toggleUserBtn.dataset.nextActive === 'true'); return; }
  const resetPassBtn = e.target.closest('[data-reset-pass]');
  if (resetPassBtn){ resetUserPassword(resetPassBtn.dataset.resetPass); return; }
  const delUserBtn = e.target.closest('[data-del-user]');
  if (delUserBtn){ deleteUserAccount(delUserBtn.dataset.delUser); return; }
  if (e.target.closest('#toggleAddUserBtn')){ const f = document.getElementById('addUserForm'); f.hidden = !f.hidden; return; }
  if (e.target.closest('#cancelAddUserBtn')){ document.getElementById('addUserForm').hidden = true; return; }
  if (e.target.closest('#nuGenPassBtn')){ generatedPw = genTempPassword(); document.getElementById('nuPass').value = generatedPw; document.getElementById('addUserHint').textContent = 'สร้างรหัสชั่วคราวแล้ว — จดไว้ก่อนกด สร้างบัญชี'; return; }
  if (e.target.closest('#createUserBtn')){ createUserFromForm(); return; }
  if (e.target.closest('#bulkUserBtn')){ openBulkModal(); return; }
  if (e.target.closest('#buClose')){ document.getElementById('bulkModal').hidden = true; return; }
  if (e.target.closest('#buSubmit')){ bulkCreateUsers(); return; }

  const empToggle = e.target.closest('[data-emp-toggle]');
  if (empToggle){ toggleEmpActive(empToggle.dataset.empToggle, empToggle.dataset.next === 'true'); return; }
  const empDel = e.target.closest('[data-emp-del]');
  if (empDel){ deleteEmp(empDel.dataset.empDel); return; }
  if (e.target.closest('#empNewBtn')){ openEmpAdd(); return; }
  if (e.target.closest('#cancelAddEmpBtn') || e.target.id === 'empAddModal'){ closeEmpAdd(); return; }
  const empTabBtn = e.target.closest('[data-emp-tab]');
  if (empTabBtn){ empTab = empTabBtn.dataset.empTab; render(); return; }

  // ----- งานทั้งหมด data table -----
  const dtSortTh = e.target.closest('#dtHead [data-dt-sort]');
  if (dtSortTh){
    const k = dtSortTh.dataset.dtSort;
    if (dtState.sortKey === k) dtState.sortDir = dtState.sortDir==='asc' ? 'desc' : 'asc';
    else { dtState.sortKey = k; dtState.sortDir = 'asc'; }
    render(); refocusSort('#dtHead', 'data-dt-sort', k); return;
  }

  const empSortTh = e.target.closest('#employeesHead [data-emp-sort]');
  if (empSortTh){
    const k = empSortTh.dataset.empSort;
    toggleSort(empSort, k); render(); refocusSort('#employeesHead', 'data-emp-sort', k); return;
  }

  const dtPg = e.target.closest('[data-dt-page]');
  if (dtPg){
    const m = dtPg.dataset.dtPage;
    if (m==='first') dtState.page = 0;
    else if (m==='prev') dtState.page -= 1;
    else if (m==='next') dtState.page += 1;
    else if (m==='last') dtState.page = 1e9;   // clamped in renderDetailsTable
    render(); return;
  }
  if (e.target.closest('#dtStatusBtn')){ toggleDtPop('dtStatusPop','dtStatusBtn'); return; }
  if (e.target.closest('#dtColsBtn')){ buildDtColsPop(); toggleDtPop('dtColsPop','dtColsBtn'); return; }
  if (e.target.closest('#dtSearchClear')){
    dtState.q = ''; dtState.page = 0;
    document.getElementById('dtSearch').value = '';
    document.getElementById('dtSearchClear').hidden = true;
    render(); return;
  }
  if (!e.target.closest('#view-details .dt-pop-wrap')){
    document.querySelectorAll('#view-details .dt-pop').forEach(p=>{ p.hidden = true; });
    document.querySelectorAll('#dtStatusBtn,#dtColsBtn').forEach(b=>b.setAttribute('aria-expanded','false'));
  }
});
{
  const us = document.getElementById('usersSearch');
  if (us) us.addEventListener('input', e=>{ usersQ = e.target.value.trim().toLowerCase(); renderUsersTable(); });
  document.addEventListener('keydown', e=>{
    const t = e.target;
    if (e.key === 'Enter' && t && t.matches && t.matches('tr[data-open-user]')){ openUserModal(t.dataset.openUser); return; }
    if (e.key !== 'Escape') return;
    const open = id => { const m = document.getElementById(id); return m && !m.hidden; };
    if (open('confirmModal') || open('pwModal')) return;   // those handle their own Esc
    if (open('posModal')){ document.getElementById('posModal').hidden = true; return; }
    if (open('addUserModal')){ document.getElementById('addUserModal').hidden = true; return; }
    if (open('userModal')) closeUserModal();
  });
}
document.getElementById('searchInput').addEventListener('input', e=>{ searchTerm = e.target.value.trim().toLowerCase(); render(); });

document.getElementById('dtSearch').addEventListener('input', e=>{
  dtState.q = e.target.value.trim().toLowerCase();
  dtState.page = 0;
  document.getElementById('dtSearchClear').hidden = !dtState.q;
  render();
});
document.addEventListener('change', e=>{
  const st = e.target.closest('[data-dt-status]');
  if (st){
    const s = st.dataset.dtStatus;
    dtState.statuses = st.checked
      ? [...dtState.statuses, s]
      : dtState.statuses.filter(x=>x!==s);
    dtState.page = 0; render(); return;
  }
  const cl = e.target.closest('[data-dt-col]');
  if (cl){
    if (cl.checked) dtState.hidden.delete(cl.dataset.dtCol);
    else dtState.hidden.add(cl.dataset.dtCol);
    render(); return;
  }
  if (e.target.id === 'dtPageSize'){
    dtState.size = Number(e.target.value) || 25;
    dtState.page = 0; render(); return;
  }
});

// ---------- data grouping (jobs table stores one row per employee) ----------
function groupJobs(rows){
  const map = new Map();
  rows.forEach(r=>{
    const key = r.job_group_id
      ? 'g:'+r.job_group_id
      : [r.department, r.task_id, (r.details&&r.details.date)||'', (r.details&&r.details.start)||'', (r.created_at||'').slice(0,16)].join('|');
    if (!map.has(key)) map.set(key, { ...r, crewNames: new Set(), rowIds: [] });
    const g = map.get(key);
    g.rowIds.push(r.id);          // every DB row in this group — approve/reject must hit them all
    if (r.employee_name) g.crewNames.add(r.employee_name);
  });
  return [...map.values()].map(g=>({...g, crew: (g.details && g.details.crew && g.details.crew.length) ? g.details.crew : [...g.crewNames]}));
}

// ---------- full job history (employees page) ----------
// `jobs` holds only the newest rows; all-time totals need every row, so page through them.
// Keyset paging on the unique id: rows deleted while paging cannot shift others past a page edge.
// The server may cap a page below the size asked for, so stop only on an empty page.
const ALL_JOBS_MAX_PAGES = 500;   // runaway guard
const TOO_MANY_JOBS = 'ประวัติงานมากเกินกว่าที่หน้านี้โหลดได้ ยอดสะสมจึงไม่แสดง — แจ้งผู้ดูแลระบบ';
let allJobs = null, allJobsStale = true, allJobsLoad = null;
const empJobs = () => allJobs || jobs;
function loadAllJobs(){
  if (allJobsLoad) return allJobsLoad;
  allJobsStale = false;
  allJobsLoad = (async()=>{
    try{
      const rows = [];
      let lastId = null;
      for (let page = 0;; page++){
        if (page >= ALL_JOBS_MAX_PAGES) throw new Error(TOO_MANY_JOBS);
        let q = sb.from('jobs')
          .select('id,job_group_id,warehouse,department,task_id,employee_name,status,details,created_at')
          .order('id', { ascending:true }).limit(1000);
        if (lastId !== null) q = q.gt('id', lastId);
        const { data, error } = await q;
        if (error) throw error;
        if (!data.length) break;
        rows.push(...data);
        lastId = data[data.length - 1].id;
      }
      // newest first, like `jobs`
      rows.sort((x,y)=>String(y.created_at||'').localeCompare(String(x.created_at||'')));
      allJobs = groupJobs(rows);
      return true;
    }catch(e){
      toast(e.message === TOO_MANY_JOBS ? TOO_MANY_JOBS
        : 'โหลดประวัติงานทั้งหมดไม่สำเร็จ — เปิดหน้าพนักงานอีกครั้งเพื่อลองใหม่');
      return false;
    }finally{ allJobsLoad = null; }
  })();
  return allJobsLoad;
}

// ---------- filtering ----------
function matchSearch(j){
  if (!searchTerm) return true;
  const task = taskById(j.task_id);
  return (((task?task.label:'') + ' ' + (j.crew||[]).join(' ')).toLowerCase()).includes(searchTerm);
}
// warehouse + department chip filters — every jobs list runs through this
function matchScope(j){
  if (whFilter!=='ALL' && j.warehouse!==whFilter) return false;
  if (deptFilter!=='ALL' && j.department!==deptFilter) return false;
  return true;
}
function filteredJobs(source = jobs){
  const todayStr = todayISO();
  let fromStr = null, toStr = null;
  if (dateRange==='today') fromStr = todayStr;
  else if (dateRange==='week') fromStr = daysAgoISO(6);
  else if (dateRange==='month') fromStr = daysAgoISO(29);
  else if (dateRange==='custom'){ fromStr = dateFrom; toStr = dateTo; }

  return source.filter(j=>{
    const d = j.details || {};
    if (fromStr && d.date < fromStr) return false;
    if (toStr && d.date > toStr) return false;
    if (dateRange==='today' && d.date !== todayStr) return false;
    if (!matchScope(j)) return false;
    return matchSearch(j);
  });
}

// ---------- CSV export (current filter) ----------
function csvCell(v){
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportJobsCsv(){
  const rows = filteredJobs();
  const head = ['วันที่','คลัง','ฝั่ง','งาน','ทีม','เริ่ม','จบ','นาที','จำนวน','หน่วย','มีปัญหา','สถานะ'];
  const lines = [head.join(',')];
  rows.forEach(j=>{
    const d = j.details || {};
    const task = taskById(j.task_id);
    const unit = task ? (task.unit==='containers' ? 'ตู้/คัน' : (task.unitLabel||'')) : '';
    const qty = task && task.unit==='containers'
      ? (num(d.vehicles) || num(d.containers)*(task.vehiclesPerContainer||56))
      : num(d.qty);
    lines.push([
      d.date||'', WH_PLAIN[j.warehouse]||j.warehouse||'',
      deptName(j.department, j.warehouse),
      task ? task.label : (j.task_id||''),
      (j.crew||[]).join(' / '),
      d.start||'', d.end||'', (d.mins==null?'':num(d.mins)),
      qty, unit,
      (task && task.hasIssue && d.hasIssue) ? num(d.issueCount) : '',
      STATUS_LABEL[j.status||'approved'] || j.status || '',
    ].map(csvCell).join(','));
  });
  const scope = deptFilter==='ALL' ? 'ทุกฝั่ง' : deptName(deptFilter, whFilter);
  const whScope = whFilter==='ALL' ? 'ทุกคลัง' : (WH_PLAIN[whFilter]||whFilter);
  const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const rangeTag = dateRange==='custom' ? `${dateFrom}_ถึง_${dateTo}` : dateRange;
  a.download = `warehouse-jobs_${whScope}_${scope}_${rangeTag}_${todayISO()}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 1000);
  toast(`ส่งออก ${rows.length} รายการ`, 'ok');
}

// Per-person export (พนักงาน view) — real Excel workbook, one SHEET per
// (คลัง × แผนก) so the split people asked for ("แยกแผนกเป็นชีทๆ") is a real
// worksheet tab, not just a sorted column — a flat CSV can't express that.
// Uses SheetJS (loaded from jsdelivr in admin.html) purely client-side.
function safeSheetName(name, used){
  let base = String(name).replace(/[:\\/?*\[\]]/g, '').trim().slice(0, 28) || 'Sheet';
  let n = base, i = 2;
  while (used.has(n)){ n = `${base}_${i}`; i++; }
  used.add(n);
  return n;
}
// One person's totals over a set of jobs: minutes are never split (the whole
// crew is present the full duration) but output quantity is divided by crew
// size per job — same convention as the employee detail panel's empJobShare.
function personOutputTotals(name, list){
  const bag = {};   // unit label -> qty (this person's share)
  let mins = 0, n = 0;
  list.forEach(j=>{
    if (!(j.crew||[]).includes(name)) return;
    n++;
    const d = j.details || {};
    if (d.mins != null) mins += num(d.mins);
    const t = taskById(j.task_id);
    if (!t) return;
    const cw = empCrew(j);
    if (t.unit === 'containers'){
      const veh = num(d.vehicles) || num(d.containers) * (t.vehiclesPerContainer || 56);
      bag['คัน'] = (bag['คัน'] || 0) + veh / cw;
    } else {
      const label = t.unitLabel || 'จำนวน';
      bag[label] = (bag[label] || 0) + num(d.qty) / cw;
    }
  });
  const outputTxt = Object.entries(bag).map(([u, q]) => `${Math.round(q * 10) / 10} ${u}`).join(' / ') || '-';
  return { n, mins, avgMins: n ? Math.round(mins / n) : 0, outputTxt };
}
// One row per (person, job) — "งานอะไรบ้าง" — sorted date then start time.
function personJobRows(name, list){
  return list.filter(j => (j.crew||[]).includes(name))
    .sort((a,b) => {
      const da = (a.details&&a.details.date)||'', db = (b.details&&b.details.date)||'';
      if (da !== db) return da.localeCompare(db);
      return ((a.details&&a.details.start)||'').localeCompare((b.details&&b.details.start)||'');
    })
    .map(j => {
      const d = j.details || {}; const t = taskById(j.task_id); const cw = empCrew(j);
      const status = j.status || 'approved';
      return [name, fmtThaiDate(d.date)||d.date||'', t ? t.label : (j.task_id||''),
        d.start||'-', d.end||'-', d.mins==null?'-':num(d.mins),
        empJobShare(t, d, cw), STATUS_LABEL[status] || status];
    });
}
async function exportEmployeesXlsx(){
  if (!allJobs || allJobsStale || allJobsLoad){
    if (!(await loadAllJobs())) return;   // never export capped totals
  }
  const closed = filteredJobs(allJobs);
  const people = peopleInScope();
  if (!people.length){ toast('ไม่มีพนักงานในขอบเขตนี้'); return; }
  if (typeof XLSX === 'undefined'){ toast('โหลดตัวสร้างไฟล์ Excel ไม่สำเร็จ — เช็คอินเทอร์เน็ตแล้วลองใหม่'); return; }

  const groups = new Map();   // "warehouse|department" -> {summary:[], byPerson:[{name, jobRows}]}
  people.forEach(r=>{
    const key = (r.warehouse||'-') + '|' + (r.department||'-');
    if (!groups.has(key)) groups.set(key, { summary:[], people:[] });
    const g = groups.get(key);
    const rangeStats = personOutputTotals(r.name, closed);
    const totalStats = personOutputTotals(r.name, allJobs);
    g.summary.push([
      r.name, WH_PLAIN[r.warehouse]||r.warehouse||'', deptName(r.department, r.warehouse),
      rangeStats.n, totalStats.n,
      rangeStats.mins, rangeStats.avgMins,
      rangeStats.outputTxt,
    ]);
    g.people.push({ name: r.name, jobRows: personJobRows(r.name, closed) });
  });

  const summaryHead = ['ชื่อ','คลัง','ฝั่ง','งานในช่วงที่เลือก','งานสะสมทั้งหมด','นาทีรวม (ช่วงที่เลือก)','เฉลี่ยนาที/งาน','จำนวนที่ทำได้ (ช่วงที่เลือก)'];
  const detailHead = ['ชื่อ','วันที่','งานที่ทำ','เริ่ม','จบ','นาที','ผลลัพธ์ (ส่วนของคนนี้)','สถานะ'];
  const wb = XLSX.utils.book_new();
  const usedNames = new Set();
  [...groups.entries()].sort(([a],[b])=>a.localeCompare(b)).forEach(([key, g])=>{
    const [wh, dept] = key.split('|');
    const label = `${WH_PLAIN[wh]||wh} ${deptName(dept, wh)}`;
    const aoa = [summaryHead, ...g.summary, [], ['รายละเอียดงานรายบุคคล (ตามตัวกรองช่วงเวลาปัจจุบัน)'], detailHead];
    g.people.forEach(p => { p.jobRows.forEach(row => aoa.push(row)); });
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [{wch:22},{wch:10},{wch:16},{wch:18},{wch:18},{wch:20},{wch:16},{wch:26}];
    XLSX.utils.book_append_sheet(wb, ws, safeSheetName(label, usedNames));
  });

  const scope = deptFilter==='ALL' ? 'ทุกฝั่ง' : deptName(deptFilter, whFilter);
  const whScope = whFilter==='ALL' ? 'ทุกคลัง' : (WH_PLAIN[whFilter]||whFilter);
  const rangeTag = dateRange==='custom' ? `${dateFrom}_ถึง_${dateTo}` : dateRange;
  XLSX.writeFile(wb, `warehouse-employees_${whScope}_${scope}_${rangeTag}_${todayISO()}.xlsx`);
  toast(`ส่งออก ${people.length} คน (${groups.size} ชีท)`, 'ok');
}

function formatResult(details, task){
  if (!task || !details) return '–';
  if (task.unit==='containers') return `${num(details.containers)} ตู้ / ${num(details.vehicles) || (num(details.containers)*(task.vehiclesPerContainer||56))} คัน`;
  let s = `${num(details.qty)} ${details.unitLabel || task.unitLabel}`;
  if (task.hasIssue && details.hasIssue) s += ` · มีปัญหา ${num(details.issueCount)} คัน`;
  return s;
}

// ---------- renderers ----------
// The `employees` roster table is the legacy list; USER/SUPERVISOR jobs log
// `employee_name` = the auth profile's full_name, which need not be on that
// roster. So "people in scope" is the union of roster names and names that
// actually appear in job crews — same approach as the mobile history/matrix.
// the page search box filters people by name (like mockup v10)
const matchName = n => !searchTerm || String(n||'').toLowerCase().includes(searchTerm);
function peopleInScope(){
  const inDept = d => deptFilter==='ALL' || d===deptFilter;
  const inWh = w => whFilter==='ALL' || w===whFilter;
  const byName = new Map(); // name -> {department, warehouse} (roster wins, else first job's)
  roster.forEach(r=>{ if (inDept(r.department) && inWh(r.warehouse)) byName.set(r.name, {department:r.department, warehouse:r.warehouse}); });
  empJobs().forEach(j=>{
    if (!inDept(j.department) || !inWh(j.warehouse)) return;
    (j.crew||[]).forEach(n=>{ if (!byName.has(n)) byName.set(n, {department:j.department, warehouse:j.warehouse}); });
  });
  return [...byName.entries()]
    .filter(([name])=>matchName(name))
    .map(([name, info])=>({name, department:info.department, warehouse:info.warehouse}))
    .sort((a,b)=>(a.warehouse||'').localeCompare(b.warehouse||'') || (a.department||'').localeCompare(b.department||'') || a.name.localeCompare(b.name,'th'));
}

// ---- dashboard: month names + age formatting (Asia/Bangkok) ----
const TH_MONTHS = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
function fmtThaiDate(iso){
  if (!iso) return '';
  const [y,m,d] = iso.split('-').map(Number);
  return `${d} ${TH_MONTHS[m-1]}`;
}
function rangeLabel(){
  if (dateRange==='today'){ const n = nowBkk(); return `วันนี้ (${n.getDate()} ${TH_MONTHS[n.getMonth()]})`; }
  if (dateRange==='week') return '7 วันล่าสุด';
  if (dateRange==='month') return '30 วันล่าสุด';
  if (dateRange==='custom') return dateFrom===dateTo ? fmtThaiDate(dateFrom) : `${fmtThaiDate(dateFrom)} – ${fmtThaiDate(dateTo)}`;
  return 'ทั้งหมด';
}
function ageText(iso){
  if (!iso) return '–';
  const h = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (h < 1) return 'ไม่ถึงชั่วโมง';
  if (h < 24) return h + ' ชม.';
  return Math.floor(h / 24) + ' วัน';
}

// ---- dashboard: KPI + SVG charts (dependency-free) ----

// Jobs of the previous equal-length window, same scope+search — powers the
// KPI delta chips. Returns null for the "ทั้งหมด" range (nothing to compare).
function prevPeriodJobs(){
  const dayMs = 86400000;
  let curFrom, curTo;
  if (dateRange==='today'){ curFrom = curTo = todayISO(); }
  else if (dateRange==='week'){ curFrom = daysAgoISO(6); curTo = todayISO(); }
  else if (dateRange==='month'){ curFrom = daysAgoISO(29); curTo = todayISO(); }
  else if (dateRange==='custom' && dateFrom && dateTo){ curFrom = dateFrom; curTo = dateTo; }
  else return null;
  const a = new Date(curFrom+'T00:00:00'), b = new Date(curTo+'T00:00:00');
  const len = Math.round((b - a) / dayMs) + 1;
  const pTo   = new Date(a.getTime() -     dayMs).toLocaleDateString('sv-SE');
  const pFrom = new Date(a.getTime() - len*dayMs).toLocaleDateString('sv-SE');
  return jobs.filter(j=>{
    const d = (j.details && j.details.date) || '';
    return d >= pFrom && d <= pTo && matchScope(j) && matchSearch(j);
  });
}

// ▲/▼ % vs the previous window. `invert` = a drop is the good direction (avg time).
function deltaChip(cur, prev, invert){
  if (prev == null) return '';
  if (prev === 0) return cur > 0 ? '<span class="kpi-delta up">ใหม่</span>' : '';
  const pct = Math.round((cur - prev) / prev * 100);
  if (pct === 0) return '<span class="kpi-delta flat">0%</span>';
  const up = pct > 0;
  const good = invert ? !up : up;
  return `<span class="kpi-delta ${good?'up':'down'}">${up?'▲':'▼'} ${Math.abs(pct)}%</span>`;
}

// how many distinct people logged work in this set
function peopleCount(set){
  const names = new Set();
  set.forEach(j => (j.crew||[]).forEach(n => { if (n) names.add(n); }));
  return names.size;
}

// output totalled by each task's OWN declared unit — never assume "คัน".
// containers tasks count as "ตู้" (their primary unit); a job that also needs
// a vehicle count is logged as its own vehicles-unit task type.
// `weight` (optional) scales each job's output — e.g. 1/crewSize for a per-person view
function unitTotals(set, weight){
  const wf = weight || (()=>1);
  const by = new Map();   // label -> qty
  const add = (label, q) => { if (label && q) by.set(label, (by.get(label)||0) + q); };
  set.forEach(j=>{
    const t = taskById(j.task_id), d = j.details || {}, k = wf(j);
    if (!t) return;
    if (t.unit==='containers') add('ตู้', num(d.containers)*k);
    else if (t.unit==='vehicles') add(t.unitLabel || 'คัน', num(d.qty)*k);
    else if (t.unit==='pieces')   add(t.unitLabel || 'ชิ้น', num(d.qty)*k);
    else if (t.unit==='boxes')    add(t.unitLabel || 'กล่อง', num(d.qty)*k);
    else add(t.unitLabel || 'หน่วย', num(d.qty)*k);   // custom
  });
  return [...by.entries()]
    .map(([label,n])=>({ label, n: n < 100 ? Math.round(n*10)/10 : Math.round(n) }))
    .sort((a,b)=>b.n-a.n);
}

// ---- dashboard (single landscape screen, mockup v10) ----
// Model + HTML are built from the already-filtered `closed` set; layout is pure CSS.
// Entry animation runs only when the filtered data changes.
let dashSig = '', dashTips = {}, dashTipN = 0;
const DASH_WD_FULL = ['จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์','อาทิตย์'];
const fmtH = v => (Math.round(v*10)/10).toLocaleString('en-US');
const jobMh = j => num((j.details||{}).mins) / 60;   // job hours (shared by crew)
const jobHour = j => { const m = /^(\d{1,2})/.exec((j.details||{}).start || ''); return m ? Math.min(23, +m[1]) : null; };
const isoPlus = (iso, n) => { const d = new Date(iso+'T00:00:00'); d.setDate(d.getDate()+n); return d.toLocaleDateString('sv-SE'); };
const shortDate = iso => `${+iso.slice(8,10)}/${+iso.slice(5,7)}`;
const pad2 = n => String(n).padStart(2,'0');
const dkEl = id => document.getElementById(id);
const sumOf = (a, f) => a.reduce((s,x)=>s+f(x), 0);
// admin-picked department colours are dark (text contrast); charts use a soft tint of the same hue
const softFill = c => `color-mix(in srgb, ${esc(c)} 62%, #fff)`;

// period of the current filter (pFrom..pTo) as a day list; "ทั้งหมด" = span of the data
function dashPeriod(closed){
  const t = todayISO();
  const ds = closed.map(j=>(j.details||{}).date).filter(Boolean).sort();
  let from, to;
  if (dateRange==='today') from = to = t;
  else if (dateRange==='week'){ from = daysAgoISO(6); to = t; }
  else if (dateRange==='month'){ from = daysAgoISO(29); to = t; }
  else {
    from = (dateRange==='custom' && dateFrom) || ds[0] || t;
    to   = (dateRange==='custom' && dateTo)   || ds[ds.length-1] || t;
  }
  if (from > to) to = from;
  const days = [];
  for (let d = from; d <= to && days.length < 800; d = isoPlus(d, 1)) days.push(d);
  return { from, to, days };
}

function niceStep(max){
  const raw = max/4, p = Math.pow(10, Math.floor(Math.log10(raw || 1)));
  return [1,2,2.5,5,10].map(x=>x*p).find(x=>x>=raw) || p*10;
}
const pctVs = (v, base) => base ? (v>=base?'+':'−') + Math.abs(Math.round((v-base)/base*100)) + '%' : '';

// registers a tooltip and returns the attribute that points at it
function tipAttr(title, rows, foot){
  const key = 't' + (dashTipN++);
  dashTips[key] = `<div class="tt-h">${esc(title)}</div>`
    + rows.map(([n,v,c])=>`<div class="tt-r">${c?`<i style="background:${c}"></i>`:''}<span>${esc(n)}</span><b>${esc(v)}</b></div>`).join('')
    + (foot ? `<small>${esc(foot)}</small>` : '');
  return `data-tip="${key}"`;
}
function spark(v){
  const m = Math.max(1, ...v), n = Math.max(1, v.length-1);
  const pts = v.map((x,i)=>`${i*100/n},${28 - x/m*25}`).join(' ');
  return `<svg class="sp" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polygon fill="currentColor" opacity=".12" points="0,30 ${pts} ${v.length>1?100:0},30"/><polyline fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts}"/></svg>`;
}

function renderDash(closed){
  const J = closed, per = dashPeriod(J), single = per.days.length === 1;
  const prev = prevPeriodJobs();
  dashTips = {}; dashTipN = 0;

  // columns: hours of one day, else days / weeks / 30-day blocks
  let hMin = 8, hMax = 17;
  // heatmap source: one day cannot show a weekly pattern, so it uses the 7 days ending that day
  const HJ = single ? jobs.filter(j=>{ const d=(j.details||{}).date; return d && d>=isoPlus(per.from,-6) && d<=per.from && matchScope(j) && matchSearch(j); }) : J;
  J.concat(HJ).forEach(j=>{ const h = jobHour(j); if (h!=null){ hMin = Math.min(hMin,h); hMax = Math.max(hMax,h); } });
  const hours = []; for (let h = hMin; h <= hMax; h++) hours.push(h);
  let buckets;
  if (single){
    buckets = hours.map(h=>({ label:pad2(h)+':00', short:pad2(h), list:J.filter(j=>jobHour(j)===h) }));
  } else {
    const n = per.days.length, step = n <= 31 ? 1 : n <= 217 ? 7 : 30;
    buckets = [];
    for (let i = 0; i < n; i += step){
      const days = per.days.slice(i, i+step), set = new Set(days), a = days[0], b = days[days.length-1];
      buckets.push({ label: step===1 ? shortDate(a) : shortDate(a)+'–'+shortDate(b), short:shortDate(a), list:J.filter(j=>set.has((j.details||{}).date)) });
    }
  }
  const unit = single ? 'ชั่วโมง' : per.days.length <= 31 ? 'วัน' : per.days.length <= 217 ? 'สัปดาห์' : '30 วัน';
  const tot = buckets.map(b=>sumOf(b.list, jobMh)), total = sumOf(J, jobMh);

  // average line: one day = per-hour average of the 7 days before; otherwise per column of this range
  let avg = total / (buckets.length || 1), avgName = 'เฉลี่ยช่วงนี้';
  if (single){
    const a0 = isoPlus(per.from,-7), a1 = isoPlus(per.from,-1);
    const before = jobs.filter(j=>{ const d=(j.details||{}).date; return d && d>=a0 && d<=a1 && matchScope(j) && matchSearch(j); });
    avg = sumOf(before, jobMh) / 7 / hours.length; avgName = 'เฉลี่ย 7 วัน';
  }

  const sig = [per.from, per.to, whFilter, deptFilter, searchTerm, J.length, Math.round(total*100)].join('|');
  const anim = sig !== dashSig ? ' anim' : ''; dashSig = sig;

  // KPI
  const delta = (cur, p, invert) => {
    if (!p) return '<span class="delta">ไม่มีช่วงเทียบ</span>';
    const q = Math.round((cur-p)/p*100);
    return `<span class="delta${(invert?q>0:q<0)?' dn':''}">${q>0?'▲':q<0?'▼':''} ${Math.abs(q)}% จากช่วงก่อน</span>`;
  };
  const avgMin = l => { const w = l.filter(j=>j.details && j.details.mins!=null); return w.length ? sumOf(w, j=>num(j.details.mins))/w.length : 0; };
  const kpi = (lab, v, dl, series, u) => `<section class="card" tabindex="0" ${series.length ? tipAttr(lab+' ราย'+unit, [['สูงสุด',fmtH(Math.max(...series))+' '+u],['ต่ำสุด',fmtH(Math.min(...series))+' '+u],['ล่าสุด',fmtH(series[series.length-1])+' '+u]]) : ''}><div class="mute">${lab}</div><div class="big">${v}</div><div>${dl}</div>${spark(series)}</section>`;
  const kp = `<div class="kp">`
    + kpi('ชั่วโมงงานรวม', fmtH(total), delta(total, prev && sumOf(prev, jobMh)), tot, 'ชม.')
    + kpi('งานทั้งหมด', J.length, delta(J.length, prev && prev.length), buckets.map(b=>b.list.length), 'งาน')
    + kpi('เฉลี่ย นาที/งาน', Math.round(avgMin(J)), delta(avgMin(J), prev && avgMin(prev), true), buckets.map(b=>avgMin(b.list)), 'นาที')
    + kpi('คนทำงาน', peopleCount(J), delta(peopleCount(J), prev && peopleCount(prev)), buckets.map(b=>peopleCount(b.list)), 'คน')
    + `</div>`;

  const none = '<div class="none"><b>ยังไม่มีข้อมูลในช่วงนี้</b><span class="mute">ลองเปลี่ยนช่วงเวลาหรือตัวกรอง</span><button type="button" class="btn-sm" data-clear-filters>ล้างตัวกรอง</button></div>';
  const box = (cls, title, insight, body) => `<section class="card ${cls}"><header><h2>${title}</h2><span class="insight">${J.length?insight:''}</span></header>${J.length?body:none}</section>`;

  const codes = [...new Set(J.map(j=>j.department).filter(Boolean))].sort();
  const nameOf = c => deptName(c, whFilter), fill = c => softFill(deptColor(c, whFilter));

  // trend: stacked columns with axis
  const peakV = Math.max(0, ...tot), peak = tot.indexOf(peakV);
  const ceil = Math.max(1, peakV, avg) * 1.1, st = niceStep(ceil), ticks = Math.ceil(ceil/st), top = st*ticks;
  const every = Math.max(1, Math.ceil(buckets.length/10)), allLabels = buckets.length <= 16;
  const idx = Array.from({length:ticks+1}, (_,i)=>i);
  const trend = `<div class="leg">${codes.map(c=>`<span><i class="sw" style="background:${fill(c)}"></i>${esc(nameOf(c))}</span>`).join('')}<span><i class="dash-k"></i>${avgName} ${fmtH(avg)} ชม./${unit}</span></div>`
    + `<div class="chart"><div class="yax"><small>ชม.</small>${idx.map(i=>`<span style="bottom:${i/ticks*100}%">${fmtH(i*st)}</span>`).join('')}</div>`
    + `<div class="plot">${idx.map(i=>`<hr style="bottom:${i/ticks*100}%">`).join('')}<div class="cols">`
    + buckets.map((b,x)=>{
        const v = tot[x];
        const parts = codes.map(c=>[c, sumOf(b.list.filter(j=>j.department===c), jobMh)]).filter(q=>q[1]>0);
        const rows = v ? parts.map(([c,n])=>[nameOf(c), fmtH(n)+' ชม. ('+Math.round(n/v*100)+'%)', fill(c)]) : [['ไม่มีงานบันทึก','–']];
        return `<div class="col${v && x===peak?' peak':''}" tabindex="0" aria-label="${esc(b.label)} ${fmtH(v)} ชั่วโมง" ${tipAttr(b.label+' · '+fmtH(v)+' ชม.', rows, avg ? pctVs(v,avg)+' เทียบ'+avgName+' ('+fmtH(avg)+')' : '')}>`
          + `<div class="stack" style="height:${v/top*100}%">${v && (allLabels || x===peak) ? `<em>${fmtH(v)}</em>` : ''}${parts.map(([c,n])=>`<i style="height:${n/v*100}%;background:${fill(c)}"></i>`).join('')}</div>${v || !allLabels ? '' : '<u>ไม่มีงาน</u>'}</div>`;
      }).join('')
    + `</div><div class="avg" style="bottom:${avg/top*100}%"><span>${fmtH(avg)}</span></div></div></div>`
    + `<div class="xl">${buckets.map((b,x)=>`<span class="${x===peak?'pk':''}">${x===peak || (x%every===0 && Math.abs(x-peak)>=every) ? esc(b.short) : ''}</span>`).join('')}</div>`;
  const trendNote = peakV ? `สูงสุด ${esc(buckets[peak].label)} · ${fmtH(peakV)} ชม.${avg ? ` (${pctVs(peakV,avg)} จาก${avgName})` : ''}` : '';

  // department share
  const dl = codes.map(c=>{ const l = J.filter(j=>j.department===c);
    return { c, v:sumOf(l,jobMh), a:sumOf(l.filter(j=>j.warehouse!=='B'),jobMh), b:sumOf(l.filter(j=>j.warehouse==='B'),jobMh), n:l.length }; }).sort((x,y)=>y.v-x.v);
  const share = v => Math.round(v/(total||1)*100);
  const dept = `<div class="rows">${dl.map(q=>`<div class="drow" tabindex="0" ${tipAttr(nameOf(q.c), [['ชั่วโมงงาน',fmtH(q.v)+' ชม.'],['สัดส่วน',share(q.v)+'%'],['คลัง A',fmtH(q.a)+' ชม.'],['คลัง B',fmtH(q.b)+' ชม.'],['จำนวนงาน',q.n+' งาน']])}>`
    + `<div class="line"><b>${esc(nameOf(q.c))}</b><span><strong>${share(q.v)}%</strong> <span class="mute">${fmtH(q.v)} ชม.</span></span></div>`
    + `<div class="hbar"><i style="width:${q.a/(total||1)*100}%;background:${fill(q.c)}"></i><i style="width:${q.b/(total||1)*100}%;background:${fill(q.c)};opacity:.5"></i></div>`
    + `<div class="mute ab">คลัง A ${fmtH(q.a)} · คลัง B ${fmtH(q.b)}</div></div>`).join('')}</div>`
    + `<div class="key mute"><i></i>สีเข้ม = คลัง A <i style="opacity:.5"></i>สีจาง = คลัง B</div>`;

  // rankings: tasks by job hours, people by shared hours (duration / crew)
  const tm = new Map(), pm = new Map();
  J.forEach(j=>{
    const t = taskById(j.task_id), label = t ? t.label : (j.task_id || 'ไม่ทราบ');
    const te = tm.get(label) || { name:label, v:0, n:0, c:j.department }; te.v += jobMh(j); te.n++; tm.set(label, te);
    const crewNames = (j.crew||[]).filter(Boolean);
    const h = num((j.details||{}).mins) / 60 / Math.max(1, crewNames.length);
    crewNames.forEach(n=>{
      const p = pm.get(n) || { name:n, v:0, n:0, by:{} }; p.v += h; p.n++;
      p.by[j.department] = (p.by[j.department]||0) + h; pm.set(n, p);
    });
  });
  pm.forEach(p=>{ p.c = Object.keys(p.by).sort((x,y)=>p.by[y]-p.by[x])[0]; });
  const byV = m => [...m.values()].sort((x,y)=>y.v-x.v);
  const rank = (m, withShare) => {
    const l = byV(m).slice(0,5), mean = sumOf([...m.values()], q=>q.v)/(m.size||1), max = (l[0] && l[0].v) || 1;
    return `<div class="rows">${l.map((q,i)=>`<div class="rw${i?'':' first'}" tabindex="0" ${tipAttr(q.name, [['แผนก',nameOf(q.c),fill(q.c)],['ชั่วโมง',fmtH(q.v)+' ชม.'],['จำนวนงาน',q.n+' งาน'], ...(withShare?[['สัดส่วนของทั้งหมด',share(q.v)+'%']]:[])], pctVs(q.v,mean)+' เทียบค่าเฉลี่ย ('+fmtH(mean)+' ชม.)')}>`
      + `<span class="no">${i+1}</span><span class="nm"><i class="sw" style="background:${fill(q.c)}"></i>${esc(q.name)}</span>`
      + `<span class="hbar"><i style="width:${q.v/max*100}%;background:${fill(q.c)}"></i></span><b class="num">${fmtH(q.v)} <small>ชม.</small></b></div>`).join('')}</div>`;
  };
  const ft = byV(tm)[0], fp = byV(pm)[0];

  // heatmap table: weekday x start hour, job hours, with row / column / grand totals
  const M = DASH_WD_FULL.map(()=>hours.map(()=>0));
  HJ.forEach(j=>{
    const d = (j.details||{}).date, h = jobHour(j);
    if (!d || h==null) return;
    M[(new Date(d+'T00:00:00').getDay()+6)%7][h-hMin] += jobMh(j);
  });
  const hmax = Math.max(0, ...M.flat()), rowT = M.map(r=>sumOf(r, v=>v)), colT = hours.map((_,c)=>sumOf(M, r=>r[c])), grand = sumOf(rowT, v=>v);
  const nf = v => v ? (v < 10 ? String(Math.round(v*10)/10) : Math.round(v).toLocaleString('en-US')) : '–';
  const lv = v => v ? Math.min(5, Math.max(1, Math.ceil(v/hmax*5 - 1e-9))) : 0;
  const isPk = v => hmax > 0 && hmax - v < 1e-9;
  const pr = M.findIndex(r=>r.some(isPk)), pc = pr < 0 ? -1 : M[pr].findIndex(isPk);
  const heat = `<div class="hm-wrap"><table class="hm"><thead><tr><th scope="col">วัน / เวลา</th>${hours.map(h=>`<th scope="col">${h}:00</th>`).join('')}<th scope="col" class="tot">รวม</th></tr></thead><tbody>`
    + DASH_WD_FULL.map((n,r)=>`<tr><th scope="row">${n}</th>${M[r].map((v,c)=>`<td class="l${lv(v)}${isPk(v)?' pk':''}" data-v="${v}" ${tipAttr(n+' '+hours[c]+':00–'+hours[c]+':59', [['ชั่วโมงงาน', v?fmtH(v)+' ชม.':'ไม่มีงาน']], v ? Math.round(v/hmax*100)+'% ของช่องสูงสุด'+(isPk(v)?' · ช่องสูงสุด':'') : '')}>${nf(v)}</td>`).join('')}<td class="tot" data-row="${rowT[r]}">${nf(rowT[r])}</td></tr>`).join('')
    + `</tbody><tfoot><tr><th scope="row">รวม</th>${colT.map(v=>`<td class="tot" data-col="${v}">${nf(v)}</td>`).join('')}<td class="tot all" data-all="${grand}">${nf(grand)}</td></tr></tfoot></table></div>`
    + `<div class="scale"><b>ชม.</b><span><i class="l0"></i>– ไม่มี</span>${hmax ? [1,2,3,4,5].map(k=>`<span><i class="l${k}"></i>${k===1?'>0':'>'+fmtH(hmax*(k-1)/5)}–${fmtH(hmax*k/5)}</span>`).join('') : ''}<span><i class="pk"></i>สูงสุด</span>${single?'<span>· ข้อมูล 7 วันล่าสุด</span>':''}</div>`;
  const heatNote = pr >= 0 ? `หนาแน่นสุด ${DASH_WD_FULL[pr]} ${hours[pc]}:00 · ${fmtH(hmax)} ชม.` : '';

  dkEl('dkRoot').className = 'dash' + anim;
  dkEl('dkRoot').innerHTML = kp
    + box('tr', `ชั่วโมงงานราย${unit}`, trendNote, trend)
    + box('dp', 'สัดส่วนแผนก', dl[0] ? `${esc(nameOf(dl[0].c))} มากสุด ${share(dl[0].v)}%` : '', dept)
    + box('tk', 'ชนิดงานยอดนิยม', ft ? `อันดับ 1 กินแรงงาน ${share(ft.v)}%` : '', rank(tm, true))
    + box('rk', 'ผลงานสูงสุด', fp ? `${esc(fp.name)} ${fmtH(fp.v)} ชม.` : '', rank(pm, false))
    + box('ht', 'ความหนาแน่นตามเวลา', heatNote, heat);
}

// one shared tooltip, delegated (mouse + keyboard focus)
function dashTipShow(target, x, y){
  const tip = dkEl('dkTip'); if (!tip) return;
  const t = target && target.closest ? target.closest('#view-dashboard [data-tip]') : null;
  if (!t || !dashTips[t.dataset.tip]){ tip.hidden = true; return; }
  tip.innerHTML = dashTips[t.dataset.tip]; tip.hidden = false;
  const box = t.getBoundingClientRect(), r = tip.getBoundingClientRect();
  if (x == null){ x = box.left; y = box.top; }
  let left = x + 14, top = y - r.height - 10;
  if (left + r.width > innerWidth - 8) left = Math.max(8, x - r.width - 14);
  if (top < 8) top = y + 16;
  tip.style.left = left + 'px'; tip.style.top = top + 'px';
}
document.addEventListener('mousemove', e=>dashTipShow(e.target, e.clientX, e.clientY));
document.addEventListener('focusin', e=>dashTipShow(e.target));
document.addEventListener('mouseleave', ()=>{ const tip = dkEl('dkTip'); if (tip) tip.hidden = true; });

// generic horizontal-bar list
function hbars(box, rows){
  const max = Math.max(1, ...rows.map(r=>r.n));
  box.innerHTML = rows.length
    ? rows.map(r=>`<div class="hbar-row">
        <span class="hbar-lab" title="${esc(r.label)}">${esc(r.label)}</span>
        <span class="hbar-track"><i style="transform:scaleX(${(Math.max(2, r.n/max*100)/100).toFixed(4)});background:${esc(r.color||'var(--accent)')}"></i></span>
        <b class="hbar-n num">${r.disp != null ? esc(r.disp) : r.n}</b>
      </div>`).join('')
    : '<p class="c-empty">ยังไม่มีข้อมูล</p>';
}

// One row renderer, shared by the dashboard table and the "งานทั้งหมด" view —
// they were two divergent tables (6 cols vs 9) before.
const _ICS = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"';
const IC_OK    = `<svg ${_ICS}><path d="M5 12l5 5L20 7"/></svg>`;
const IC_NO    = `<svg ${_ICS}><path d="M6 6l12 12M18 6L6 18"/></svg>`;
const IC_TRASH = `<svg ${_ICS}><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 002 2h8a2 2 0 002-2l1-12M9 7V4h6v3"/></svg>`;
const IC_DOTS  = `<svg ${_ICS}><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>`;
function jobRowHTML(j){
  const task = taskById(j.task_id); const d = j.details||{};
  const status = j.status || 'approved';
  const canAct = false;   // approval queue removed 2026-11-24
  return `<tr>
    <td class="mono">${esc(d.date)}</td>
    <td><span class="wh-tag">${esc(WH_PLAIN[j.warehouse]||j.warehouse||'–')}</span></td>
    <td>${deptBadge(j.department, j.warehouse)}</td>
    <td class="td-task">${esc(task?task.label:j.task_id)}</td>
    <td>${esc((j.crew||[]).join(', '))}</td>
    <td class="mono">${esc(formatTimeBkk(d.start))}–${esc(formatTimeBkk(d.end))}</td>
    <td class="mono">${d.mins == null ? '–' : num(d.mins)}</td>
    <td class="mono">${esc(formatResult(d,task))}</td>
    <td><span class="status-badge ${esc(status)}">${STATUS_LABEL[status]||esc(status)}</span></td>
    <td>${[
      isReadOnly() ? '' : `<button type="button" class="ic-btn trash" data-del-job="${esc(j.id)}" aria-label="ลบงาน" title="ลบงาน">${IC_TRASH}</button>`,
    ].filter(Boolean).join('') || '–'}</td>
  </tr>`;
}
function emptyRow(cols, msg){
  const clr = isFiltered() ? ` · <button type="button" class="link-btn" data-clear-filters>ล้างตัวกรอง</button>` : '';
  return `<tr><td colspan="${cols}" class="empty-note">${esc(msg)}${clr}</td></tr>`;
}
function renderJobRows(tbody, rows, emptyMsg){
  if (!tbody) return;
  tbody.innerHTML = rows.length
    ? rows.map(jobRowHTML).join('')
    : emptyRow(10, emptyMsg || 'ไม่พบรายการ');
}

// ---------- "งานทั้งหมด" data table: sort + status facet + column toggle + pager ----------
// Column order here is 1:1 with the <td> order in jobRowHTML() — the CSS
// column-hide rules key off nth-child, so keep the two in lockstep.
const DT_COLS = [
  { key:'date',   label:'วันที่',   always:true,  sort:j => ((j.details&&j.details.date)||'') + ((j.details&&j.details.start)||'') },
  { key:'wh',     label:'คลัง',     always:false, sort:j => j.warehouse || '' },
  { key:'dept',   label:'ฝั่ง',     always:false, sort:j => j.department || '' },
  { key:'task',   label:'งาน',     always:true,  sort:j => { const t = taskById(j.task_id); return (t ? t.label : j.task_id) || ''; } },
  { key:'crew',   label:'ทีม',     always:false, sort:j => (j.crew||[]).join(', ') },
  { key:'time',   label:'เริ่ม–จบ', always:false, sort:j => (j.details&&j.details.start) || '' },
  { key:'mins',   label:'นาที',    always:false, sort:j => { const m = j.details&&j.details.mins; return m == null ? -1 : Number(m); } },
  { key:'result', label:'ผลลัพธ์',  always:true,  sort:null },
  { key:'status', label:'สถานะ',   always:true,  sort:j => j.status || 'approved' },
  { key:'act',    label:'จัดการ',   always:true,  sort:null },
];
const DT_STATUS_ORDER = ['open','pending','approved','rejected'];
const dtState = { sortKey:'date', sortDir:'desc', page:0, size:25, statuses:[], q:'', hidden:new Set() };

function renderDtHead(){
  const head = document.getElementById('dtHead');
  if (!head) return;
  head.innerHTML = DT_COLS.map(c=>{
    const sortable = !!c.sort;
    const active = sortable && dtState.sortKey===c.key;
    const caret = active ? `<span class="dt-caret">${dtState.sortDir==='asc'?'▲':'▼'}</span>` : '';
    const ariaSort = !sortable ? '' : active ? (dtState.sortDir==='asc'?'ascending':'descending') : 'none';
    return `<th class="${sortable?'dt-sortable':''}${active?' dt-sorted':''}"`
      + `${sortable?` data-dt-sort="${c.key}" aria-sort="${ariaSort}" tabindex="0" role="button"`:''}>${esc(c.label)}${caret}</th>`;
  }).join('');
}
function buildDtStatusPop(pool){
  const counts = {};
  pool.forEach(j=>{ const s = j.status || 'approved'; counts[s] = (counts[s]||0) + 1; });
  const seen = DT_STATUS_ORDER.filter(s=>counts[s]);
  document.getElementById('dtStatusPop').innerHTML = `<div class="dt-pop-h">กรองสถานะ</div>` + (seen.length
    ? seen.map(s=>`<label class="dt-pop-row"><input type="checkbox" data-dt-status="${s}" ${dtState.statuses.includes(s)?'checked':''}>`
        + `<span>${esc(STATUS_LABEL[s]||s)}</span><span class="dt-pop-n">${counts[s]}</span></label>`).join('')
    : `<div class="dt-pop-empty">ไม่มีข้อมูล</div>`);
}
function syncDtStatusBadge(){
  const badge = document.getElementById('dtStatusCount');
  badge.hidden = !dtState.statuses.length;
  badge.textContent = dtState.statuses.length;
}
function buildDtColsPop(){
  document.getElementById('dtColsPop').innerHTML = `<div class="dt-pop-h">แสดงคอลัมน์</div>`
    + DT_COLS.filter(c=>!c.always).map(c=>`<label class="dt-pop-row">`
      + `<input type="checkbox" data-dt-col="${c.key}" ${dtState.hidden.has(c.key)?'':'checked'}>`
      + `<span>${esc(c.label)}</span></label>`).join('');
}
function renderDtPager(total, start, shown, pages){
  document.getElementById('dtPagerInfo').innerHTML = total
    ? `<span class="dt-strong">${start+1}–${start+shown}</span> จาก <span class="dt-strong">${total}</span>`
    : '0 รายการ';
  const set = (sel, dis) => { const b = document.querySelector(sel); if (b) b.disabled = dis; };
  set('[data-dt-page="first"]', dtState.page<=0);
  set('[data-dt-page="prev"]',  dtState.page<=0);
  set('[data-dt-page="next"]',  dtState.page>=pages-1);
  set('[data-dt-page="last"]',  dtState.page>=pages-1);
  const sz = document.getElementById('dtPageSize');
  if (sz && sz.value !== String(dtState.size)) sz.value = String(dtState.size);
}
function toggleDtPop(popId, btnId){
  const pop = document.getElementById(popId);
  const willOpen = pop.hidden;
  document.querySelectorAll('#view-details .dt-pop').forEach(p=>{ p.hidden = true; });
  document.querySelectorAll('#dtStatusBtn,#dtColsBtn').forEach(b=>b.setAttribute('aria-expanded','false'));
  pop.hidden = !willOpen;
  document.getElementById(btnId).setAttribute('aria-expanded', String(willOpen));
}

function renderDetailsTable(closed){
  renderDtHead();
  syncDtStatusBadge();
  // rebuild the facet list only while it's closed — rebuilding it open would
  // swap out the checkbox the user is mid-click on. Counts only move when the
  // outer filter changes, and that path re-renders anyway.
  if (document.getElementById('dtStatusPop').hidden) buildDtStatusPop(closed);
  const tbl = document.getElementById('detailsTable');
  DT_COLS.forEach(c=>{ if (!c.always) tbl.classList.toggle('dt-hide-'+c.key, dtState.hidden.has(c.key)); });

  let rows = closed.filter(j=>{
    if (dtState.statuses.length && !dtState.statuses.includes(j.status||'approved')) return false;
    if (dtState.q){
      const t = taskById(j.task_id);
      const hay = ((t?t.label:'') + ' ' + (j.crew||[]).join(' ') + ' ' + ((j.details&&j.details.date)||'')).toLowerCase();
      if (!hay.includes(dtState.q)) return false;
    }
    return true;
  });

  const col = DT_COLS.find(c=>c.key===dtState.sortKey);
  if (col && col.sort){
    const dir = dtState.sortDir==='asc' ? 1 : -1;
    rows = [...rows].sort((a,b)=>{
      const va = col.sort(a), vb = col.sort(b);
      if (va < vb) return -dir;
      if (va > vb) return dir;
      return 0;
    });
  }

  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / dtState.size));
  dtState.page = Math.min(Math.max(dtState.page, 0), pages - 1);
  const start = dtState.page * dtState.size;
  const pageRows = rows.slice(start, start + dtState.size);

  const rc = document.getElementById('dtRowCount');
  if (rc) rc.textContent = total ? `${total} รายการ` : '';
  renderJobRows(tbl.querySelector('tbody'), pageRows, 'ไม่พบรายการที่ตรงกับตัวกรอง');
  renderDtPager(total, start, pageRows.length, pages);
}

async function setJobStatus(jobId, status){
  // a "job" is a group of one-row-per-employee records — approve/reject them all
  const j = jobs.find(x=>x.id===jobId);
  const ids = (j && j.rowIds && j.rowIds.length) ? j.rowIds : [jobId];
  const { error } = await sb.from('jobs').update({
    status, approved_by: currentUser.id, approved_at: new Date().toISOString(),
  }).in('id', ids);
  if (error){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(error)); return; }
  await refreshJobs(); render();
}

// PostgREST returns no error when RLS blocks a DELETE (0 rows, HTTP 204), so every
// delete asks for the deleted ids back and compares the count with what was requested.
const DEL_FAIL_MSG = 'ลบไม่สำเร็จ: ไม่มีสิทธิ์ลบ หรือข้อมูลถูกใช้งานอยู่';
function delCountOk(data, want){
  const got = Array.isArray(data) ? data.length : 0;
  if (got >= want) return true;
  toast(got === 0 ? DEL_FAIL_MSG : `ลบได้ ${got} จาก ${want} รายการ — ส่วนที่เหลือไม่มีสิทธิ์ลบ หรือข้อมูลถูกใช้งานอยู่`);
  return false;
}

// Hard-delete a whole job group (one DB row per crew member). ADMIN only —
// gated in the UI by isReadOnly() and in the DB by the jobs_delete_admin policy.
async function deleteJob(jobId){
  const j = jobs.find(x=>x.id===jobId);
  const ids = (j && j.rowIds && j.rowIds.length) ? j.rowIds : [jobId];
  const task = (j && taskById(j.task_id)) || (j && taskList.find(t=>t.id===j.task_id));
  const name = task ? (task.label || task.name) : (j && j.task_id) || '';
  const when = (j && j.details && j.details.date) ? ` (${j.details.date})` : '';
  const go = await confirmModal(
    `ลบงาน "${name}"${when} ถาวร?\nลบ ${ids.length} แถว · กู้คืนไม่ได้`,
    { danger:true, yes:'ลบถาวร', title:'ลบงานนี้?' });
  if (!go) return;
  const { data, error } = await sb.from('jobs').delete().in('id', ids).select('id');
  if (error){ toast('ลบไม่สำเร็จ: ' + mapDbError(error)); return; }
  const ok = delCountOk(data, ids.length);
  try { await refreshJobs(); render(); }
  catch (e){ toast('โหลดรายการงานใหม่ไม่สำเร็จ: ' + mapDbError(e)); }
  if (ok) toast('ลบแล้ว', 'ok');
}

// ===================== APPROVAL QUEUE (phase 3) =====================
// Pending jobs in the current department scope, ignoring the date filter —
// an old pending job still needs approving even while looking at "วันนี้".
function queuePending(){
  return jobs.filter(j => (j.status||'approved')==='pending' && matchScope(j) && matchSearch(j));
}
function isProblem(j){
  const t = taskById(j.task_id);
  return j.department==='OUT' && t && t.hasIssue && j.details && j.details.hasIssue;
}
function crewMatesPending(j, list){
  const key = (j.crew||[]).join('|');
  return list.filter(o => o!==j && (o.crew||[]).join('|')===key).length;
}
// urgency = age in hours, + a bump for jobs whose crew has other work waiting
// (so a crew's jobs get reviewed together), + a big boost for flagged problems.
function urgencyScore(j, list){
  const ageH = (Date.now() - new Date(j.created_at || Date.now()).getTime()) / 3600000;
  let s = ageH;
  const mates = crewMatesPending(j, list);
  if (mates) s += 6 + mates * 2;
  if (isProblem(j)) s += 24;
  return s;
}
function urgencyReason(j, list){
  if (isProblem(j)) return { txt:'มีปัญหา', cls:'bad' };
  const ageH = (Date.now() - new Date(j.created_at || Date.now()).getTime()) / 3600000;
  if (ageH >= 24) return { txt:'ค้าง ' + Math.floor(ageH/24) + ' วัน', cls:'attention' };
  const mates = crewMatesPending(j, list);
  if (mates) return { txt:'รออีก ' + mates + ' งานของทีมนี้', cls:'note' };
  if (ageH >= 1) return { txt:'ค้าง ' + Math.floor(ageH) + ' ชม.', cls:'attention' };
  return { txt:'เพิ่งบันทึก', cls:'note' };
}

function renderQueue(){
  const list = queuePending();
  const scored = [...list].map(j=>({ j, s: urgencyScore(j, list) })).sort((a,b)=>b.s - a.s);
  const ro = isReadOnly();

  const bar = document.getElementById('qBatchBar');
  const byDept = deptKeysFor(whFilter).map(d=>({ d, n: list.filter(x=>x.department===d).length })).filter(x=>x.n);
  if (ro || byDept.length < 1){
    bar.hidden = true; bar.innerHTML = '';
  } else {
    bar.hidden = false;
    bar.innerHTML = `<span class="q-batch-lbl">อนุมัติทั้งฝั่ง:</span>` +
      byDept.map(({d,n})=>`<button type="button" class="btn-sm" data-approve-dept="${d}">${esc(deptName(d, whFilter))} (${n})</button>`).join('');
  }

  const el = document.getElementById('qList');
  if (!list.length){
    const clr = (deptFilter!=='ALL' || searchTerm) ? ` · <button type="button" class="link-btn" data-clear-filters>ล้างตัวกรอง</button>` : '';
    const emptyHTML = `<div class="empty-note">ไม่มีงานรออนุมัติ${deptFilter!=='ALL' ? 'ในฝั่งนี้' : ''}${clr}</div>`;
    if (window.Anim) Anim.flipList(el, '.q-card', () => { el.innerHTML = emptyHTML; });
    else el.innerHTML = emptyHTML;
    return;
  }
  const html = scored.map(({j})=>{
    const task = taskById(j.task_id); const d = j.details || {};
    const r = urgencyReason(j, list);
    return `<div class="q-card" data-dept="${esc(j.department)}" data-flip-id="${esc(j.id)}">
      <div class="q-main">
        <div class="q-top">
          <span class="wh-tag">${esc(WH_PLAIN[j.warehouse]||j.warehouse||'–')}</span>
          ${deptBadge(j.department, j.warehouse)}
          <span class="pill ${r.cls}">${esc(r.txt)}</span>
        </div>
        <div class="q-task">${esc(task ? task.label : j.task_id)}</div>
        <div class="q-metaline mono">${esc(d.date||'')} · ${esc(formatTimeBkk(d.start))}–${esc(formatTimeBkk(d.end))} · ${d.mins == null ? '–' : num(d.mins)} นาที · ${esc(formatResult(d, task))}</div>
        <div class="q-crew">${esc((j.crew||[]).join(', ')) || '–'}</div>
      </div>
      ${ro ? '' : `<div class="q-actions">
        <button type="button" class="q-btn ok" data-approve-job="${esc(j.id)}">อนุมัติ</button>
        <button type="button" class="q-btn no" data-reject-job="${esc(j.id)}">ไม่อนุมัติ</button>
      </div>`}
    </div>`;
  }).join('');
  if (window.Anim) Anim.flipList(el, '.q-card', () => { el.innerHTML = html; });
  else el.innerHTML = html;
}

async function approveDept(dept){
  const list = queuePending().filter(j=>j.department===dept);
  if (!list.length) return;
  const okGo = await confirmModal(`อนุมัติงานฝั่ง ${esc(deptName(dept, whFilter))} ทั้งหมด ${list.length} งาน?`, { yes:'อนุมัติทั้งหมด' });
  if (!okGo) return;
  const ids = list.flatMap(j => (j.rowIds && j.rowIds.length) ? j.rowIds : [j.id]);
  const { error } = await sb.from('jobs').update({
    status: 'approved', approved_by: currentUser.id, approved_at: new Date().toISOString(),
  }).in('id', ids);
  if (error){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(error)); return; }
  toast(`อนุมัติ ${list.length} งานแล้ว`, 'ok');
  await refreshJobs(); render();
}

// pending-count badge on the "คิวอนุมัติ" nav items (sidebar + bottom bar)
function updatePendingBadges(){
  const n = jobs.filter(j => (j.status||'approved')==='pending' && matchScope(j)).length;
  document.querySelectorAll('[data-view="queue"]').forEach(btn=>{
    let b = btn.querySelector('.nav-badge');
    if (n){
      if (!b){ b = document.createElement('span'); b.className = 'nav-badge'; btn.appendChild(b); }
      b.textContent = n;
    } else if (b){ b.remove(); }
  });
}

// ADMIN-only: manage the `employees` roster (add / deactivate / hard-delete).
// Shown above the read-only analytics table on the พนักงาน view.
let empTab = 'sum';   // ADMIN only: 'sum' (per-person summary) | 'roster' (manage names)
function openEmpAdd(){
  if (isReadOnly()) return;
  const neWh = document.getElementById('neWh'), neDept = document.getElementById('neDept');
  neWh.innerHTML = WH_KEYS.map(w=>`<option value="${w}">${WH_PLAIN[w]}</option>`).join('');
  if (whFilter !== 'ALL') neWh.value = whFilter;
  neDept.innerHTML = deptOptions(neWh.value);
  if (deptFilter !== 'ALL' && deptKeysFor(neWh.value).includes(deptFilter)) neDept.value = deptFilter;
  neWh.onchange = ()=>{ neDept.innerHTML = deptOptions(neWh.value); };
  document.getElementById('neName').value = '';
  document.getElementById('addEmpHint').textContent = '';
  document.getElementById('empAddModal').hidden = false;
  document.getElementById('neName').focus();
}
function closeEmpAdd(){ document.getElementById('empAddModal').hidden = true; }
document.getElementById('addEmpForm').addEventListener('submit', e=>{ e.preventDefault(); createEmpFromForm(); });
document.addEventListener('keydown', e=>{
  if (e.key === 'Escape' && !document.getElementById('empAddModal').hidden) closeEmpAdd();
});
function renderEmpRoster(){
  const ro = isReadOnly();
  if (ro) empTab = 'sum';
  const manage = !ro && empTab === 'roster';
  document.getElementById('empAdminBar').hidden = true;
  document.getElementById('empNewBtn').hidden = ro;
  document.getElementById('empTabs').hidden = ro;
  document.querySelectorAll('#empTabs [data-emp-tab]').forEach(b=>b.setAttribute('aria-pressed', String(b.dataset.empTab === empTab)));
  document.getElementById('empRosterWrap').hidden = !manage;
  document.getElementById('empSummary').hidden = manage;
  if (!manage) return;
  const tb = document.querySelector('#empRosterTable tbody');
  if (!tb) return;
  const list = allEmployees.filter(em => (whFilter==='ALL' || em.warehouse===whFilter)
    && (deptFilter==='ALL' || em.department===deptFilter) && matchName(em.name));
  if (!list.length){ tb.innerHTML = emptyRow(5, 'ยังไม่มีพนักงานในรายชื่อ — กด ＋ เพิ่มพนักงาน'); return; }
  tb.innerHTML = list.map(em=>{
    const on = em.active !== false;
    return `<tr class="${on?'':'row-inactive'}">
      <td>${esc(em.name)}</td>
      <td><span class="wh-tag">${esc(WH_PLAIN[em.warehouse]||em.warehouse||'–')}</span></td>
      <td>${deptBadge(em.department, em.warehouse)}</td>
      <td><span class="status-badge ${on?'approved':'rejected'}">${on?'ใช้งาน':'ปิดใช้งาน'}</span></td>
      <td>
        <button type="button" class="mini-btn ${on?'reject':'approve'}" data-emp-toggle="${esc(em.id)}" data-next="${on?'false':'true'}">${on?'ปิดใช้งาน':'เปิดใช้งาน'}</button>
        <button type="button" class="mini-btn reject" data-emp-del="${esc(em.id)}">ลบถาวร</button>
      </td>
    </tr>`;
  }).join('');
}

// ---------- generic sortable table head (ชนิดงาน / พนักงาน — งานทั้งหมด has its own dtState) ----------
function renderSortHead(headEl, cols, state, sortAttr){
  if (!headEl) return;
  headEl.innerHTML = `<tr>${cols.map(c=>{
    const sortable = !!c.sort;
    const active = sortable && state.key === c.key;
    const caret = active ? `<span class="dt-caret">${state.dir==='asc'?'▲':'▼'}</span>` : '';
    const ariaSort = !sortable ? '' : active ? (state.dir==='asc'?'ascending':'descending') : 'none';
    return `<th class="${sortable?'dt-sortable':''}${active?' dt-sorted':''}"`
      + `${sortable?` data-${sortAttr}="${c.key}" aria-sort="${ariaSort}" tabindex="0" role="button"`:''}>${esc(c.label)}${caret}</th>`;
  }).join('')}</tr>`;
}
function applySort(list, cols, state){
  const col = cols.find(c=>c.key===state.key);
  if (!col || !col.sort) return list;
  const sorted = list.slice().sort((a,b)=>{
    const av = col.sort(a), bv = col.sort(b);
    return av < bv ? -1 : av > bv ? 1 : 0;
  });
  if (state.dir === 'desc') sorted.reverse();
  return sorted;
}
function toggleSort(state, key){
  if (state.key === key) state.dir = state.dir === 'asc' ? 'desc' : 'asc';
  else { state.key = key; state.dir = 'asc'; }
}
// sorting rebuilds the <thead> innerHTML, which destroys the focused <th> —
// keyboard users would otherwise lose their place on every sort. Re-focus
// the same column's new element by its data attribute.
function refocusSort(headSel, attr, key){
  const th = document.querySelector(`${headSel} [${attr}="${key}"]`);
  if (th) th.focus();
}

// sort fns read the enriched {r, inRange, total} shape built in renderEmployeesTable
const EMP_COLS = [
  { key:'name',    label:'พนักงาน',                       sort:e => e.r.name || '' },
  { key:'wh',      label:'คลัง',                          sort:e => e.r.warehouse || '' },
  { key:'dept',    label:'ฝั่ง',                          sort:e => deptName(e.r.department, e.r.warehouse) },
  { key:'inRange', label:'งานในช่วงที่เลือก',     sort:e => e.inRange },
  { key:'total',   label:'งานสะสมทั้งหมด',                 sort:e => e.total },
];
const empSort = { key:'inRange', dir:'desc' };

// ---------- task types (ชนิดงาน view) ----------
async function refreshTasksAdmin(){
  try{
    const { data, error } = await sb.from('tasks').select('*').order('department').order('name');
    if (error) throw error;
    taskList = data || [];
  }catch(e){ /* non-critical panel */ }
}
// ---------- ชนิดงาน + แผนก: master-detail (mockup v10) ----------
// The page owns its warehouse / search state; the global filter bar is hidden here.
const TASK_DEFAULT_GROUP = 'ทั่วไป';
const taskGroupOf = t => (t.task_group && String(t.task_group).trim()) || TASK_DEFAULT_GROUP;
const C3 = { wh:'ALL', q:'', sel:null, tab:'jobs', grp:'', tq:'' };
const c3Key = d => d.warehouse + ':' + d.code;
const c3Tag = on => `<span class="status-badge ${on?'approved':'rejected'}">${on?'ใช้งาน':'ปิดใช้งาน'}</span>`;
function taskGroupOptions(t){
  const cur = taskGroupOf(t);
  const set = new Set(taskList.filter(x=>x.warehouse===t.warehouse && x.department===t.department).map(taskGroupOf));
  set.add(cur);
  return [...set].sort((a,b)=>a.localeCompare(b,'th'))
    .map(g=>`<option value="${esc(g)}"${g===cur?' selected':''}>${esc(g)}</option>`).join('') +
    `<option value="\u0000new">+ กลุ่มใหม่…</option>`;
}
// warehouses this account may see here (same rule as the global คลัง filter)
function c3Whs(){
  const mine = myWhList();
  return mine.length ? WH_KEYS.filter(w=>mine.includes(w)) : WH_KEYS.slice();
}
// department rows, plus any (คลัง, code) that only exists on a task so no task is ever hidden
function c3Depts(){
  const whs = c3Whs();
  const rows = DEPT_ROWS.filter(d=>whs.includes(d.warehouse)).slice();
  const have = new Set(rows.map(c3Key));
  taskList.forEach(t=>{
    const k = t.warehouse + ':' + t.department;
    if (!whs.includes(t.warehouse) || have.has(k)) return;
    have.add(k);
    rows.push({ warehouse:t.warehouse, code:t.department, name:deptName(t.department, t.warehouse), color:deptColor(t.department, t.warehouse), active:true, virtual:true });
  });
  return rows;
}
function renderTasksAdmin(){
  const wrap = document.getElementById('c3Wrap');
  if (!wrap) return;
  const ro = isReadOnly();
  // keep what is being typed (and focus) across re-renders from realtime updates
  const keepIds = ['c3Q','c3TaskQ','tqName','tqGroup','tqUnit'];
  const kept = {}; keepIds.forEach(id=>{ const el = document.getElementById(id); if (el) kept[id] = el.value; });
  const act = document.activeElement, focusId = act && keepIds.includes(act.id) ? act.id : null;
  const oldSel = wrap.dataset.sel || '';

  const whs = c3Whs();
  if (C3.wh !== 'ALL' && !whs.includes(C3.wh)) C3.wh = 'ALL';
  const q = C3.q.trim().toLowerCase();
  const list = c3Depts().filter(d=>(C3.wh==='ALL' || d.warehouse===C3.wh) && (!q || (d.code+' '+d.name).toLowerCase().includes(q)));
  const d = list.find(x=>c3Key(x)===C3.sel) || list[0];
  const tasksOf = x => taskList.filter(t=>t.warehouse===x.warehouse && t.department===x.code);
  const empOf = x => allEmployees.filter(e=>e.warehouse===x.warehouse && e.department===x.code);

  const whSeg = whs.length > 1 ? `<div class="seg c3-seg" role="group" aria-label="คลัง">${[['ALL','ทุกคลัง'], ...whs.map(w=>[w, WH_PLAIN[w]])].map(([v,l])=>`<button type="button" class="chip" data-c3-wh="${v}" aria-pressed="${C3.wh===v}">${l}</button>`).join('')}</div>` : '';
  const left = `<aside class="md-list card" aria-label="รายชื่อแผนก">${whSeg}<input type="search" id="c3Q" value="${esc(C3.q)}" placeholder="ค้นหาแผนก" aria-label="ค้นหาแผนก">`
    + (whs.filter(w=>list.some(x=>x.warehouse===w)).map(w=>`<h2 class="md-wh">${WH_PLAIN[w]}</h2>` + list.filter(x=>x.warehouse===w).map(x=>
        `<button type="button" class="md-item" data-c3-dept="${esc(c3Key(x))}" aria-current="${x===d}"><i class="sw" style="background:${esc(x.color||'#6B7280')}"></i><span><b>${esc(x.name)}</b><small>${tasksOf(x).length} ชนิดงาน · ${empOf(x).length} คน</small></span>${x.active===false?'<span class="status-badge rejected">ปิด</span>':''}</button>`).join('')).join('')
      || `<p class="empty-note">ไม่พบแผนก${C3.q?'<br><button type="button" class="btn-sm" data-c3-clear="dept">ล้างคำค้นหา</button>':''}</p>`)
    + `</aside>`;

  if (!d){
    wrap.dataset.sel = '';
    wrap.innerHTML = `<div class="md">${left}<section class="card md-detail"><p class="empty-note">ยังไม่ได้เลือกแผนก</p></section></div>`;
  } else {
    const key = c3Key(d), on = d.active !== false;
    C3.sel = key;
    if (key !== oldSel){ C3.grp = ''; C3.tq = ''; delete kept.c3TaskQ; delete kept.tqName; delete kept.tqGroup; delete kept.tqUnit; }
    const tasks = tasksOf(d), u = deptUsage(d.warehouse, d.code);
    const groups = [...new Set(tasks.map(taskGroupOf))].sort((a,b)=>a.localeCompare(b,'th'));
    if (!groups.includes(C3.grp)) C3.grp = '';
    const canDept = !ro && !d.virtual;
    if (ro) C3.tab = 'jobs';
    const head = `<header class="md-head"><div><h2><i class="sw" style="background:${esc(d.color||'#6B7280')}"></i>${esc(d.name)}</h2><div class="md-meta">${c3Tag(on)}<span class="mute">${WH_PLAIN[d.warehouse]||esc(d.warehouse)} · รหัส <span class="mono">${esc(d.code)}</span></span>`
      + (canDept ? `<span class="color-contrast-hint" id="c3Hint"></span><span class="mute">ใช้อยู่: สิทธิ์ ${u.inScope} · ชนิดงาน ${u.inTasks} · พนักงาน ${u.inEmp}</span>` : '') + `</div></div>`
      + (canDept
        ? `<div class="md-btns"><button type="button" class="btn-sm" data-c3-edit="${esc(key)}">แก้ชื่อ / สี</button><button type="button" class="btn-sm" data-dept-toggle="${esc(key)}" data-next="${on?'false':'true'}">${on?'ปิดใช้งาน':'เปิดใช้งาน'}</button><button type="button" class="btn-sm danger" data-dept-del="${esc(key)}" ${u.total?'disabled':''}>ลบแผนก</button></div>`
          + (u.total ? '<small class="mute md-why">ลบได้เมื่อไม่มีสิทธิ์สมาชิก ชนิดงาน และพนักงานเหลืออยู่ (ปิดใช้งานแทนได้)</small>' : '')
        : ro ? '<span class="u-chip">ดูอย่างเดียว</span>' : '') + `</header>`;
    const tabs = ro ? '' : `<div><div class="seg c3-seg" role="tablist">${[['jobs',`ชนิดงาน (${tasks.length})`],['people',`สมาชิก (${u.inScope})`]].map(([v,l])=>`<button type="button" class="chip" role="tab" data-c3-tab="${v}" aria-selected="${C3.tab===v}" aria-pressed="${C3.tab===v}">${l}</button>`).join('')}</div></div>`;

    let body;
    if (C3.tab === 'people'){
      const mem = scopes.filter(s=>s.warehouse===d.warehouse && s.department===d.code).map(s=>users.find(x=>x.id===s.profile_id));
      body = (d.virtual ? '' : `<div><button type="button" class="btn-sm primary" data-dept-members="${esc(key)}">จัดการสมาชิก</button></div>`)
        + (mem.length ? `<div class="md-people">${mem.map(p=>`<div class="${p && p.active!==false?'':'row-inactive'}"><span class="emp-avatar">${esc(((p&&p.full_name)||'?').trim().slice(0,1))}</span><span><b>${esc(p ? (p.full_name||'(ไม่มีชื่อ)') : '(ไม่พบบัญชี)')}</b><small>${p ? esc((p.employee_code||'–')+' · '+posLabel(p)) : ''}</small></span></div>`).join('')}</div>`
          : '<p class="empty-note">ยังไม่มีบัญชีที่มีสิทธิ์แผนกนี้<br>กด “จัดการสมาชิก” เพื่อเพิ่ม</p>');
    } else {
      const tq = C3.tq.trim().toLowerCase();
      const shown = tasks.filter(t=>(!C3.grp || taskGroupOf(t)===C3.grp) && (!tq || (t.name+' '+(t.unit_label||'')).toLowerCase().includes(tq)));
      const add = ro ? '<p class="mute">ดูอย่างเดียว · หัวหน้างานเพิ่มชนิดงานได้จากแอปมือถือ</p>'
        : `<div class="md-add" role="group" aria-label="เพิ่มชนิดงาน"><input type="text" id="tqName" placeholder="ชื่องานใหม่" maxlength="120" aria-label="ชื่องานใหม่" autocomplete="off"><input type="text" id="tqGroup" list="tqList" placeholder="กลุ่ม (เว้นว่าง = ${TASK_DEFAULT_GROUP})" value="${esc(C3.grp)}" maxlength="60" aria-label="กลุ่ม" autocomplete="off"><datalist id="tqList">${groups.map(g=>`<option value="${esc(g)}"></option>`).join('')}</datalist><input type="text" id="tqUnit" placeholder="หน่วย (เว้นว่าง = จำนวน)" maxlength="30" aria-label="หน่วย" autocomplete="off"><button type="button" class="btn-sm primary" id="tqAdd" data-key="${esc(key)}">＋ เพิ่มงาน</button><span id="tqHint" role="alert"></span></div>`;
      const chips = tasks.length ? `<div class="md-filter"><div class="md-chips">${[['','ทั้งหมด',tasks.length], ...groups.map(g=>[g,g,tasks.filter(t=>taskGroupOf(t)===g).length])].map(([v,l,n])=>`<button type="button" class="chip" data-c3-grp="${esc(v)}" aria-pressed="${C3.grp===v}">${esc(l)} <small>${n}</small></button>`).join('')}</div><input type="search" id="c3TaskQ" value="${esc(C3.tq)}" placeholder="ค้นหาชื่องาน" aria-label="ค้นหาชื่องาน"></div>` : '';
      const rows = groups.filter(g=>shown.some(t=>taskGroupOf(t)===g)).map(g=>`<div class="md-group"><div class="md-gh"><b>${esc(g)}</b>${ro?'':`<button type="button" class="mini-btn" data-grp-rename data-wh="${esc(d.warehouse)}" data-dept="${esc(d.code)}" data-grp="${esc(g)}">เปลี่ยนชื่อกลุ่ม</button>`}</div>`
        + shown.filter(t=>taskGroupOf(t)===g).sort((a,b)=>((a.active===false)-(b.active===false)) || String(a.name).localeCompare(String(b.name),'th')).map(t=>{
            const live = t.active !== false;
            const linked = jobs.reduce((n,j)=> n + (j.task_id===t.id ? ((j.rowIds&&j.rowIds.length)||1) : 0), 0);
            return `<div class="md-job${live?'':' off'}"><div><b>${esc(t.name)}</b><small>หน่วย: ${esc(t.unit_label||'จำนวน')} · ผูกกับงานที่บันทึกแล้ว ${linked} รายการ</small></div>`
              + (ro ? c3Tag(live)
                : `<label class="mv">กลุ่ม <select class="task-group-sel" data-task-group-sel="${esc(t.id)}" aria-label="กลุ่มงาน ${esc(t.name)}">${taskGroupOptions(t)}</select></label>`
                  + `<button type="button" class="switch" role="switch" aria-checked="${live}" data-task-toggle="${esc(t.id)}" data-next="${live?'false':'true'}" aria-label="ใช้งาน ${esc(t.name)}"><i></i>${live?'ใช้งาน':'ปิดอยู่'}</button>`
                  + `<button type="button" class="mini-btn reject" data-task-del="${esc(t.id)}">ลบ</button>`) + `</div>`;
          }).join('') + `</div>`).join('');
      body = add + chips + (rows || (tasks.length
        ? '<p class="empty-note">ไม่พบงานที่ค้นหา<br><button type="button" class="btn-sm" data-c3-clear="task">แสดงทั้งหมด</button></p>'
        : `<p class="empty-note">แผนกนี้ยังไม่มีชนิดงาน${ro?'':'<br>พิมพ์ชื่องานด้านบนเพื่อเพิ่มรายการแรก'}</p>`));
    }
    wrap.dataset.sel = key;
    wrap.innerHTML = `<div class="md">${left}<section class="card md-detail">${head}${tabs}${body}</section></div>`;
    const hint = document.getElementById('c3Hint');
    if (hint) refreshColorHint({ value:d.color||'#6B7280' }, hint);
  }
  ['tqName','tqGroup','tqUnit'].forEach(id=>{ const el = document.getElementById(id); if (el && kept[id] !== undefined) el.value = kept[id]; });
  if (focusId){
    const el = document.getElementById(focusId);
    if (el){ el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
  }
}
// ---- inline add (same insert as before) ----
async function addTaskInline(key){
  if (isReadOnly()) return;
  const [wh, dept] = key.split(':');
  const hint = document.getElementById('tqHint');
  const name = document.getElementById('tqName').value.trim();
  if (!name){ hint.textContent = 'พิมพ์ชื่องานก่อน'; return; }
  const norm = s => String(s||'').trim().replace(/\s+/g,' ').toLowerCase();
  if (taskList.some(t=>t.warehouse===wh && t.department===dept && norm(t.name)===norm(name))){ hint.textContent = 'มีงานชื่อนี้แล้ว'; return; }
  const grp = document.getElementById('tqGroup').value.trim();
  const taskGroup = (!grp || grp === TASK_DEFAULT_GROUP) ? null : grp;
  const unitLabel = document.getElementById('tqUnit').value.trim() || null;
  const btn = document.getElementById('tqAdd');
  btn.disabled = true; hint.textContent = 'กำลังเพิ่ม...';
  try{
    const id = wh.toLowerCase() + '_' + dept.toLowerCase() + '_' + Date.now();
    const { error } = await sb.from('tasks').insert({ id, warehouse: wh, department: dept, name, active: true, unit_label: unitLabel, task_group: taskGroup });
    if (error) throw error;
    document.getElementById('tqName').value = ''; document.getElementById('tqUnit').value = ''; hint.textContent = '';
    await refreshTasksAdmin(); await loadTasksFromDb(); render();
    toast(`เพิ่ม "${name}" แล้ว`, 'ok');
  }catch(err){
    const denied = err && (err.code === '42501' || /row-level security|permission/i.test(err.message||''));
    hint.textContent = denied ? 'คุณไม่มีสิทธิ์เพิ่มงานในแผนกนี้' : 'เพิ่มไม่สำเร็จ: ' + mapDbError(err);
  }finally{ btn.disabled = false; }
}
// ---- department add / edit drawers ----
function openDeptAdd(){
  if (isReadOnly()) return;
  const sel = document.getElementById('ndWh');
  if (!sel.options.length) sel.innerHTML = WH_KEYS.map(w=>`<option value="${w}">${WH_PLAIN[w]}</option>`).join('');
  if (C3.wh !== 'ALL') sel.value = C3.wh;
  document.getElementById('addDeptHint').textContent = '';
  document.getElementById('deptAddModal').hidden = false;
  refreshColorHint(document.getElementById('ndColor'), document.getElementById('ndColorHint'));
  setTimeout(()=>document.getElementById('ndCode').focus(), 30);
}
function openDeptEdit(key){
  if (isReadOnly()) return;
  const d = DEPT_ROWS.find(x=>c3Key(x)===key); if (!d) return;
  document.getElementById('deptEditBody').innerHTML =
    `<h3>แก้ไขแผนก ${esc(d.code)}</h3><p class="sub">${WH_PLAIN[d.warehouse]||esc(d.warehouse)} · อีกคลังไม่ได้รับผลกระทบ</p>`
    + `<div class="field"><label>ชื่อเต็ม</label><input type="text" data-dept-name="${esc(key)}" value="${esc(d.name)}"></div>`
    + `<div class="field"><label>สี</label><input type="color" data-dept-color="${esc(key)}" value="${esc(d.color||'#6B7280')}"><span class="color-contrast-hint" data-dept-color-hint="${esc(key)}"></span></div>`
    + `<div class="modal-actions"><button type="button" class="btn-sm" data-c3-close>ยกเลิก</button><button type="button" class="btn-sm primary" data-dept-save="${esc(key)}">บันทึก</button></div>`;
  document.getElementById('deptEditModal').hidden = false;
  refreshColorHint(document.querySelector('#deptEditBody [data-dept-color]'), document.querySelector('#deptEditBody [data-dept-color-hint]'));
}
function closeDeptDrawers(){
  document.getElementById('deptAddModal').hidden = true;
  document.getElementById('deptEditModal').hidden = true;
}
document.addEventListener('click', e=>{
  if (e.target.closest('#addDeptOpenBtn')){ openDeptAdd(); return; }
  if (e.target.closest('[data-c3-close]') || e.target.id === 'deptAddModal' || e.target.id === 'deptEditModal'){ closeDeptDrawers(); return; }
  const wh = e.target.closest('[data-c3-wh]');
  if (wh){ C3.wh = wh.dataset.c3Wh; renderTasksAdmin(); return; }
  const dp = e.target.closest('[data-c3-dept]');
  if (dp){ C3.sel = dp.dataset.c3Dept; renderTasksAdmin(); return; }
  const tab = e.target.closest('[data-c3-tab]');
  if (tab){ C3.tab = tab.dataset.c3Tab; renderTasksAdmin(); return; }
  const grp = e.target.closest('[data-c3-grp]');
  if (grp){
    C3.grp = grp.dataset.c3Grp;
    const g = document.getElementById('tqGroup'); if (g) g.value = C3.grp;
    renderTasksAdmin(); return;
  }
  const clr = e.target.closest('[data-c3-clear]');
  if (clr){
    const id = clr.dataset.c3Clear === 'dept' ? 'c3Q' : 'c3TaskQ';
    const el = document.getElementById(id); if (el) el.value = '';
    if (id === 'c3Q') C3.q = ''; else { C3.tq = ''; C3.grp = ''; }
    renderTasksAdmin(); return;
  }
  const edit = e.target.closest('[data-c3-edit]');
  if (edit){ openDeptEdit(edit.dataset.c3Edit); return; }
  const add = e.target.closest('#tqAdd');
  if (add){ addTaskInline(add.dataset.key); }
});
document.addEventListener('input', e=>{
  if (e.target.id === 'c3Q'){ C3.q = e.target.value; renderTasksAdmin(); }
  else if (e.target.id === 'c3TaskQ'){ C3.tq = e.target.value; renderTasksAdmin(); }
});
document.addEventListener('keydown', e=>{
  if (e.key === 'Escape' && document.getElementById('confirmModal').hidden){ closeDeptDrawers(); return; }
  if (e.key === 'Enter' && /^tq(Name|Group|Unit)$/.test(e.target.id || '')){
    const b = document.getElementById('tqAdd'); if (b && !b.disabled) addTaskInline(b.dataset.key);
  }
});
// in-page text prompt (window.prompt is blocked in some webviews)
function askGroupName(title, initial, existing){
  return new Promise(resolve=>{
    const ov = document.getElementById('groupModal');
    const inp = document.getElementById('groupInput');
    const hint = document.getElementById('groupHint');
    const ok = document.getElementById('groupOk'), no = document.getElementById('groupNo');
    document.getElementById('groupTitle').textContent = title;
    document.getElementById('groupList').innerHTML = (existing||[]).map(g=>`<option value="${esc(g)}"></option>`).join('');
    inp.value = initial || ''; hint.textContent = '';
    ov.hidden = false; setTimeout(()=>{ inp.focus(); inp.select(); }, 30);
    function done(v){ ov.hidden = true; ok.removeEventListener('click', onOk); no.removeEventListener('click', onNo); ov.removeEventListener('keydown', onKey); resolve(v); }
    function onOk(){ const v = inp.value.trim(); if (!v){ hint.textContent = 'พิมพ์ชื่อกลุ่มก่อน'; return; } done(v); }
    function onNo(){ done(null); }
    function onKey(e){ if (e.key==='Escape') done(null); else if (e.key==='Enter') onOk(); }
    ok.addEventListener('click', onOk); no.addEventListener('click', onNo); ov.addEventListener('keydown', onKey);
  });
}
// After a task leaves a group (deleted or moved), drop the saved task_groups row if no task
// (active or inactive) still uses it. Groups that never had a task are not touched.
async function dropGroupIfEmpty(t){
  if (!t) return;
  const name = taskGroupOf(t);
  try{
    const { data, error } = await sb.from('tasks').select('task_group').eq('warehouse', t.warehouse).eq('department', t.department);
    if (error) throw error;
    if (data.some(x=>taskGroupOf(x) === name)) return;
    const del = await sb.from('task_groups').delete().eq('warehouse', t.warehouse).eq('department', t.department).eq('name', name);
    if (del.error) throw del.error;
  }catch(err){ toast('ลบชื่อกลุ่มที่ว่างไม่สำเร็จ: ' + mapDbError(err)); }
}
async function setTaskGroup(id, grp){
  const before = taskList.find(x=>String(x.id)===String(id));
  try{
    const { error } = await sb.from('tasks').update({ task_group: grp === TASK_DEFAULT_GROUP ? null : grp }).eq('id', id);
    if (error) throw error;
    if (before && taskGroupOf(before) !== grp) await dropGroupIfEmpty(before);
    await refreshTasksAdmin(); await loadTasksFromDb(); render();
  }catch(err){ toast('ย้ายกลุ่มไม่สำเร็จ: ' + mapDbError(err)); render(); }
}
async function renameTaskGroup(wh, dept, oldName, newName){
  try{
    let q = sb.from('tasks').update({ task_group: newName === TASK_DEFAULT_GROUP ? null : newName }).eq('warehouse', wh).eq('department', dept);
    q = oldName === TASK_DEFAULT_GROUP ? q.is('task_group', null) : q.eq('task_group', oldName);
    const { error } = await q;
    if (error) throw error;
    // groups saved without tasks live in task_groups (mobile app); keep the name in step
    if (oldName !== TASK_DEFAULT_GROUP){
      if (newName === TASK_DEFAULT_GROUP) await sb.from('task_groups').delete().eq('warehouse', wh).eq('department', dept).eq('name', oldName);
      else await sb.from('task_groups').update({ name: newName }).eq('warehouse', wh).eq('department', dept).eq('name', oldName);
    }
    await refreshTasksAdmin(); await loadTasksFromDb(); render();
    toast('เปลี่ยนชื่อกลุ่มแล้ว', 'ok');
  }catch(err){ toast('เปลี่ยนชื่อกลุ่มไม่สำเร็จ: ' + mapDbError(err)); }
}
document.addEventListener('change', async e=>{
  const sel = e.target.closest('[data-task-group-sel]');
  if (!sel) return;
  const t = taskList.find(x=>String(x.id)===String(sel.dataset.taskGroupSel));
  if (!t) return;
  let v = sel.value;
  if (v === '\u0000new'){
    const existing = [...new Set(taskList.filter(x=>x.warehouse===t.warehouse && x.department===t.department).map(taskGroupOf))];
    v = await askGroupName('ย้ายไปกลุ่มใหม่ — ' + t.name, '', existing);
    if (!v){ render(); return; }
  }
  if (v === taskGroupOf(t)) return;
  setTaskGroup(t.id, v);
});
document.addEventListener('click', async e=>{
  const b = e.target.closest('[data-grp-rename]');
  if (!b) return;
  const { wh, dept, grp } = b.dataset;
  const existing = [...new Set(taskList.filter(x=>x.warehouse===wh && x.department===dept).map(taskGroupOf))];
  const nv = await askGroupName(`เปลี่ยนชื่อกลุ่ม "${grp}"`, grp, existing);
  if (!nv || nv === grp) return;
  if (existing.includes(nv) && !(await confirmModal(`มีกลุ่ม "${nv}" อยู่แล้ว — รวมงานเข้ากลุ่มนั้น?`, { yes:'รวมกลุ่ม' }))) return;
  renameTaskGroup(wh, dept, grp, nv);
});
async function toggleTaskActive(id, next){
  const t = taskList.find(x=>String(x.id)===String(id));
  if (!next && !(await confirmModal(`ปิดใช้งานชนิดงาน "${(t&&t.name)||''}"?\nงานที่บันทึกแล้วยังอยู่ครบ`, { danger:true, yes:'ปิดใช้งาน' }))) return;
  try{
    const { error } = await sb.from('tasks').update({ active: next }).eq('id', id);
    if (error) throw error;
    await refreshTasksAdmin(); await loadTasksFromDb(); render();
  }catch(err){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(err)); }
}
const taskDeleteLocks = new Set();
function taskDeleteRowBusy(id, busy){
  const button = [...document.querySelectorAll('[data-task-del]')].find(x=>String(x.dataset.taskDel)===String(id));
  if (!button) return;
  if (busy){
    if (!button.disabled) button.dataset.taskDeleteLabel = button.textContent;
    button.disabled = true; button.textContent = 'กำลังลบ...';
  }else{
    button.disabled = false; button.textContent = button.dataset.taskDeleteLabel || 'ลบ';
    delete button.dataset.taskDeleteLabel;
  }
}
async function deleteTask(id){
  const lockKey = String(id);
  if (taskDeleteLocks.has(lockKey)) return;
  taskDeleteLocks.add(lockKey);
  try{
    const t = taskList.find(x=>String(x.id)===lockKey);
    if (!t) return;
    const isAdmin = isAdminP(profile);
    const { count: expectedJobs, error: countError } = await sb.from('jobs').select('id', { count:'exact', head:true }).eq('task_id', id);
    if (countError || !Number.isInteger(expectedJobs)){
      toast('ตรวจจำนวนงานที่ผูกอยู่ไม่สำเร็จ: ' + mapDbError(countError || new Error('ไม่พบจำนวน')));
      return;
    }
    if (expectedJobs > 0 && !isAdmin){
      toast('ชนิดงานนี้มีงานผูกอยู่ — ใช้ "ปิดใช้งาน"');
      return;
    }
    const performDelete = async()=>{
      try{
        if (expectedJobs > 0){
          const { data: deletedJobs, error: jobsError } = await sb.from('jobs').delete().eq('task_id', id).select('id');
          if (jobsError) throw jobsError;
          const deletedCount = Array.isArray(deletedJobs) ? deletedJobs.length : 0;
          if (deletedCount !== expectedJobs){
            toast(`ลบงานไม่ครบ: ลบได้ ${deletedCount} จาก ${expectedJobs} รายการ — หยุดก่อนลบชนิดงาน`);
            return false;
          }
        }
        const { data, error } = await sb.from('tasks').delete().eq('id', id).select('id');
        if (error) throw error;
        if (!delCountOk(data, 1)) return false;
        await dropGroupIfEmpty(t);
        toast('ลบแล้ว', 'ok');
        return true;
      }catch(err){
        if (err.code === '23503' || /foreign key/i.test(err.message||'')){
          toast('ชนิดงานนี้มีงานผูกอยู่ — ใช้ "ปิดใช้งาน" แทนการลบถาวร');
        } else {
          toast('ลบไม่สำเร็จ: ' + mapDbError(err));
        }
        return false;
      }
    };
    const opts = { danger:true, yes:'ลบถาวร', onConfirm:performDelete, onBusy:busy=>taskDeleteRowBusy(id, busy) };
    const confirmed = expectedJobs > 0
      ? await confirmModal(`ชนิดงาน: ${t.name}\nงานที่บันทึกไว้: ${expectedJobs} รายการ\n\nลบถาวร กู้คืนไม่ได้`, {
          ...opts, title:'ลบชนิดงานและงานที่ผูกอยู่?', requireText:t.name })
      : await confirmModal(`ลบชนิดงาน "${t.name}" ถาวร?`, opts);
    if (confirmed){
      try { await refreshJobs(); await refreshTasksAdmin(); await loadTasksFromDb(); render(); }
      catch(err){ toast('ลบแล้ว แต่โหลดข้อมูลใหม่ไม่สำเร็จ: ' + mapDbError(err)); }
    }
  }finally{
    taskDeleteLocks.delete(lockKey);
    taskDeleteRowBusy(id, false);
  }
}

// ---------- ADMIN-only: departments (add / toggle / delete) ----------
// Per-warehouse (2026-09-14): the table shows only the currently selected
// คลัง chip's rows (both when "ทั้งหมด" is picked, each tagged with its
// warehouse). A row's identity is (warehouse, code) — never code alone,
// since the same code can exist independently in both warehouses.
function deptUsage(wh, code){
  const inScope = scopes.filter(s=>s.warehouse===wh && s.department===code).length;
  const inTasks = taskList.filter(t=>t.warehouse===wh && t.department===code).length;
  const inEmp   = allEmployees.filter(e=>e.warehouse===wh && e.department===code).length;
  return { inScope, inTasks, inEmp, total: inScope+inTasks+inEmp };
}
// ---------- dept scope members: who holds this (warehouse × dept) in staff_scope ----------
// Scope only matters for non-ADMIN, non-LV5 accounts (ADMIN/LV5 see every warehouse).
let deptMembersKey = null;
let deptMembersSel = new Set();
const usesScope = p => !!p && !isAdminP(p) && lvOf(p) < 5;
function deptMembersOpen(key){
  if (!profile || profile.role !== 'ADMIN') return;
  deptMembersKey = key; deptMembersSel = new Set();
  const q = document.getElementById('dmmSearch'); if (q) q.value = '';
  renderDeptMembers();
  document.getElementById('deptMembersModal').hidden = false;
  setTimeout(()=>document.getElementById('dmmSearch').focus(), 30);
}
function deptMembersClose(){ deptMembersKey = null; document.getElementById('deptMembersModal').hidden = true; }
function renderDeptMembers(){
  if (!deptMembersKey) return;
  const [wh, code] = deptMembersKey.split(':');
  const d = DEPT_ROWS.find(x=>x.warehouse===wh && x.code===code) || { name:code };
  const rows = scopes.filter(s=>s.warehouse===wh && s.department===code);
  const have = new Set(rows.map(s=>s.profile_id));
  document.getElementById('dmmHead').innerHTML =
    `<h3>สมาชิกแผนก ${esc(code)}${d.name && d.name!==code ? ' · '+esc(d.name) : ''}</h3><div class="dm-sub">${esc(WH_PLAIN[wh]||wh)} · ${rows.length} บัญชี</div>`;
  const mem = rows.map(s=>({ s, u: users.find(x=>x.id===s.profile_id) }))
    .sort((a,b)=>String((a.u&&a.u.full_name)||'').localeCompare(String((b.u&&b.u.full_name)||''),'th'));
  document.getElementById('dmmList').innerHTML = mem.length ? mem.map(({s,u})=>{
    const on = u && u.active !== false;
    return `<div class="dm-task${on?'':' row-inactive'}"><span class="dm-task-name">${u ? esc(u.full_name||'(ไม่มีชื่อ)') : '(ไม่พบบัญชี)'}</span>
      <span class="dm-task-unit mono">${u && u.employee_code ? esc(u.employee_code) : '–'}</span>
      <span class="dm-task-unit">${u ? esc(posLabel(u)) : '–'}</span>
      <span class="status-badge ${on?'approved':'rejected'}">${on?'ใช้งาน':'ปิดใช้งาน'}</span>
      <button type="button" class="mini-btn reject" data-dmm-del="${esc(s.id)}">ลบ</button></div>`;
  }).join('') : '<p class="empty-note">ยังไม่มีบัญชีที่มีสิทธิ์แผนกนี้</p>';
  const q = (document.getElementById('dmmSearch').value||'').trim().toLowerCase();
  const cand = users.filter(u=>u.active!==false && usesScope(u) && !have.has(u.id)
      && (!q || (u.full_name||'').toLowerCase().includes(q) || (u.employee_code||'').toLowerCase().includes(q)))
    .sort((a,b)=>String(a.full_name||'').localeCompare(String(b.full_name||''),'th'));
  deptMembersSel = new Set([...deptMembersSel].filter(id=>!have.has(id)));
  document.getElementById('dmmCand').innerHTML = cand.length ? cand.map(u=>
    `<label class="dept-cb"><input type="checkbox" data-dmm-pick="${esc(u.id)}"${deptMembersSel.has(u.id)?' checked':''}> ${esc(u.full_name||'(ไม่มีชื่อ)')} <span class="td-sub">${esc(u.employee_code||'')} · ${esc(posLabel(u))}</span></label>`
  ).join('') : '<p class="empty-note">ไม่พบบัญชีที่เพิ่มได้</p>';
  const btn = document.getElementById('dmmAddBtn');
  btn.textContent = `เพิ่มที่เลือก (${deptMembersSel.size})`; btn.disabled = !deptMembersSel.size;
}
async function reloadDeptMembers(){
  const ok = await refreshScopes();
  if (!ok) toast('โหลดสิทธิ์ล่าสุดไม่สำเร็จ — ข้อมูลที่เห็นอาจไม่ตรง');
  if (activeView === 'tasks') renderTasksAdmin();
  renderDeptMembers();
  if (typeof renderUsersTable === 'function') try{ renderUsersTable(); }catch(e){}
}
async function deptMembersAdd(){
  if (!profile || profile.role !== 'ADMIN' || !deptMembersKey || !deptMembersSel.size) return;
  const [wh, code] = deptMembersKey.split(':');
  const ids = [...deptMembersSel].filter(id=>!scopes.some(s=>s.profile_id===id && s.warehouse===wh && s.department===code));
  if (!ids.length) return;
  const btn = document.getElementById('dmmAddBtn'); btn.disabled = true;
  const { data, error } = await sb.from('staff_scope')
    .insert(ids.map(id=>({ profile_id:id, warehouse:wh, department:code, created_by: currentUser.id }))).select('id');
  if (error){ toast('เพิ่มไม่สำเร็จ: ' + mapDbError(error)); btn.disabled = false; return; }
  const got = Array.isArray(data) ? data.length : 0;
  deptMembersSel = new Set();
  if (got >= ids.length) toast(`เพิ่ม ${got} บัญชีแล้ว`, 'ok');
  else toast(`เพิ่มได้ ${got} จาก ${ids.length} บัญชี — ตรวจสิทธิ์แล้วลองใหม่`);
  await reloadDeptMembers();
}
async function deptMembersDel(scopeId){
  if (!profile || profile.role !== 'ADMIN') return;
  const s = scopes.find(x=>x.id===scopeId); if (!s) return;
  const u = users.find(x=>x.id===s.profile_id);
  const go = await confirmModal(`ลบ "${(u&&u.full_name)||'บัญชีนี้'}" ออกจากสิทธิ์แผนก ${s.department} (${WH_PLAIN[s.warehouse]||s.warehouse})?\nไม่กระทบบัญชีอื่น · เพิ่มกลับได้`, { danger:true, yes:'ลบสิทธิ์', title:'ลบสิทธิ์แผนก?' });
  if (!go) return;
  const { data, error } = await sb.from('staff_scope').delete().eq('id', scopeId).select('id');
  if (error){ toast('ลบไม่สำเร็จ: ' + mapDbError(error)); return; }
  const ok = delCountOk(data, 1);
  await reloadDeptMembers();
  if (ok) toast('ลบสิทธิ์แล้ว', 'ok');
}
document.addEventListener('click', e=>{
  const o = e.target.closest('[data-dept-members]');
  if (o){ deptMembersOpen(o.dataset.deptMembers); return; }
  if (e.target.closest('#dmmClose') || e.target.id === 'deptMembersModal'){ deptMembersClose(); return; }
  const del = e.target.closest('[data-dmm-del]');
  if (del){ deptMembersDel(del.dataset.dmmDel); return; }
  if (e.target.closest('#dmmAddBtn')){ deptMembersAdd(); return; }
});
document.addEventListener('change', e=>{
  const c = e.target.closest && e.target.closest('[data-dmm-pick]');
  if (!c) return;
  if (c.checked) deptMembersSel.add(c.dataset.dmmPick); else deptMembersSel.delete(c.dataset.dmmPick);
  const btn = document.getElementById('dmmAddBtn'); btn.textContent = `เพิ่มที่เลือก (${deptMembersSel.size})`; btn.disabled = !deptMembersSel.size;
});
document.addEventListener('input', e=>{ if (e.target.id === 'dmmSearch'){ deptMembersSel = new Set(); renderDeptMembers(); } });
document.addEventListener('keydown', e=>{
  const m = document.getElementById('deptMembersModal');
  if (e.key === 'Escape' && m && !m.hidden && document.getElementById('confirmModal').hidden) deptMembersClose();
});
async function reloadDeptsEverywhere(){
  await loadDepartments();
  buildDeptChips();
  await loadTasksFromDb();
  render();
}
async function createDeptFromForm(){
  if (!profile || profile.role !== 'ADMIN') return;
  const hint = document.getElementById('addDeptHint');
  const wh = document.getElementById('ndWh').value;
  const code = document.getElementById('ndCode').value.trim().toUpperCase();
  const name = document.getElementById('ndName').value.trim();
  const color = document.getElementById('ndColor').value || '#6B7280';
  if (!WH_KEYS.includes(wh)){ hint.textContent = 'เลือกคลัง'; return; }
  if (!/^[A-Z][A-Z0-9_]{1,11}$/.test(code)){ hint.textContent = 'รหัสต้องขึ้นต้นด้วยตัวอักษร A–Z ยาว 2–12 ตัว (A–Z ตัวเลข _)'; return; }
  if (!name){ hint.textContent = 'กรอกชื่อเต็ม'; return; }
  if (DEPT_ROWS.some(d=>d.code===code && d.warehouse===wh)){ hint.textContent = `รหัส "${code}" มีอยู่แล้วใน${WH_PLAIN[wh]}`; return; }
  if (!deptColorHint(color).ok){ hint.textContent = `สีนี้อ่านยากเกินไป (contrast ${deptColorRatio(color).toFixed(1)}:1, ต้อง ≥4.5:1) — เลือกสีเข้มขึ้น`; return; }
  hint.textContent = 'กำลังเพิ่ม...';
  const sort = (Math.max(0, ...DEPT_ROWS.filter(d=>d.warehouse===wh).map(d=>d.sort||0)) + 10);
  const { error } = await sb.from('departments').insert({ code, name, color, sort, active: true, warehouse: wh });
  if (error){ hint.textContent = 'ไม่สำเร็จ: ' + mapDbError(error); return; }
  ['ndCode','ndName'].forEach(id=>{ document.getElementById(id).value=''; });
  closeDeptDrawers();
  hint.textContent = '';
  toast(`เพิ่มแผนก ${code} ใน${WH_PLAIN[wh]}แล้ว`, 'ok');
  await reloadDeptsEverywhere();
}
async function saveDeptRow(key){
  if (!profile || profile.role !== 'ADMIN') return;
  const [wh, code] = key.split(':');
  const name = document.querySelector(`[data-dept-name="${key}"]`).value.trim();
  const color = document.querySelector(`[data-dept-color="${key}"]`).value;
  if (!name){ toast('ชื่อแผนกว่างไม่ได้'); return; }
  if (!deptColorHint(color).ok){ toast(`สีนี้อ่านยากเกินไป (contrast ${deptColorRatio(color).toFixed(1)}:1, ต้อง ≥4.5:1) — เลือกสีเข้มขึ้น`); return; }
  const { error } = await sb.from('departments').update({ name, color }).eq('warehouse', wh).eq('code', code);
  if (error){ toast('บันทึกไม่สำเร็จ: ' + mapDbError(error)); return; }
  closeDeptDrawers();
  toast('บันทึกแล้ว', 'ok');
  await reloadDeptsEverywhere();
}
async function toggleDeptActive(key, next){
  if (!profile || profile.role !== 'ADMIN') return;
  const [wh, code] = key.split(':');
  if (!next && !(await confirmModal(`ปิดใช้งานแผนก "${code}" (${WH_PLAIN[wh]})?\nข้อมูลเดิมยังอยู่ เปิดใช้งานกลับได้`, { danger:true, yes:'ปิดใช้งาน' }))) return;
  const { error } = await sb.from('departments').update({ active: next }).eq('warehouse', wh).eq('code', code);
  if (error){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(error)); return; }
  await reloadDeptsEverywhere();
}
async function deleteDept(key){
  if (!profile || profile.role !== 'ADMIN') return;
  const [wh, code] = key.split(':');
  const go = await confirmModal(`ลบแผนก "${code}" (${WH_PLAIN[wh]}) ถาวร?\nลบได้เฉพาะแผนกที่ยังไม่มี scope / ชนิดงาน / พนักงาน ผูกอยู่ · ไม่กระทบแผนกรหัสเดียวกันในอีกคลัง`, { danger:true, yes:'ลบถาวร' });
  if (!go) return;
  const { data, error } = await sb.from('departments').delete().eq('warehouse', wh).eq('code', code).select('code');
  if (error){
    if (error.code === '23503' || /foreign key/i.test(error.message||'')) toast('แผนกนี้ยังมีข้อมูลผูกอยู่ — ใช้ "ปิดใช้งาน" แทน');
    else toast('ลบไม่สำเร็จ: ' + mapDbError(error));
    return;
  }
  const ok = delCountOk(data, 1);
  if (ok) toast('ลบแล้ว', 'ok');
  await reloadDeptsEverywhere();
}

async function createEmpFromForm(){
  const hint = document.getElementById('addEmpHint');
  const name = document.getElementById('neName').value.trim();
  const department = document.getElementById('neDept').value;
  const warehouse = document.getElementById('neWh').value;
  if (!name){ hint.textContent = 'พิมพ์ชื่อพนักงานก่อน'; return; }
  if (allEmployees.some(e=>e.name===name && e.department===department && e.warehouse===warehouse)){ hint.textContent = `"${name}" มีอยู่ในรายชื่อคลัง/ฝั่งนี้แล้ว`; return; }
  hint.textContent = 'กำลังเพิ่ม...';
  const btn = document.getElementById('createEmpBtn');
  if (btn.disabled) return;
  btn.disabled = true;
  try{
    const { error } = await sb.from('employees').insert({ name, department, warehouse });
    if (error) throw error;
    closeEmpAdd();
    toast(`เพิ่ม "${name}" แล้ว`, 'ok');
    await Promise.all([refreshEmployeesAll(), refreshRoster()]); render();
  }catch(err){ hint.textContent = 'ไม่สำเร็จ: ' + mapDbError(err); }
  finally{ btn.disabled = false; }
}

async function toggleEmpActive(id, next){
  try{
    const { error } = await sb.from('employees').update({ active: next }).eq('id', id);
    if (error) throw error;
    await Promise.all([refreshEmployeesAll(), refreshRoster()]); render();
  }catch(err){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(err)); }
}

async function deleteEmp(id){
  const em = allEmployees.find(x=>String(x.id)===String(id));
  const go = await confirmModal(
    `ลบ "${(em&&em.name)||'พนักงานคนนี้'}" ออกจากรายชื่อถาวร?\nประวัติงานที่บันทึกชื่อไว้แล้วยังอยู่ครบ`,
    { danger:true, yes:'ลบถาวร' });
  if (!go) return;
  try{
    const { data, error } = await sb.from('employees').delete().eq('id', id).select('id');
    if (error) throw error;
    const ok = delCountOk(data, 1);
    await Promise.all([refreshEmployeesAll(), refreshRoster()]); render();
    if (ok) toast('ลบแล้ว', 'ok');
  }catch(err){
    if (err.code === '23503' || /foreign key/i.test(err.message||'')){
      toast('คนนี้มีประวัติงานผูกอยู่ — ใช้ "ปิดใช้งาน" แทนการลบถาวร');
    } else {
      toast('ลบไม่สำเร็จ: ' + mapDbError(err));
    }
  }
}

function renderEmpStrip(list, jobCount){
  const idle = list.filter(e=>!e.inRange).length;
  document.getElementById('empStrip').innerHTML = [
    [list.length, 'พนักงานในตัวกรอง'], [list.length - idle, 'มีงานในช่วงนี้'],
    [jobCount, 'งานในช่วงนี้ (1 งานนับครั้งเดียว)'], [idle, 'ยังไม่มีงานในช่วงนี้', true],
  ].map(([v,label,warn])=>`<div class="${warn && v ? 'warn' : ''}"><b class="num">${num(v)}</b><span>${label}</span></div>`).join('');
}
function renderEmployeesTable(closed){
  const people = peopleInScope();
  const tbody = document.querySelector('#employeesTable tbody');
  renderSortHead(document.getElementById('employeesHead'), EMP_COLS, empSort, 'emp-sort');
  const enriched = people.map(r=>({
    r,
    inRange: closed.filter(j=>(j.crew||[]).includes(r.name)).length,
    total: allJobs ? allJobs.filter(j=>(j.crew||[]).includes(r.name)).length : null,
  }));
  renderEmpStrip(enriched, closed.length);
  if (!enriched.length){ tbody.innerHTML = emptyRow(5, 'ยังไม่มีพนักงานในขอบเขตนี้'); return; }
  const max = Math.max(1, ...enriched.map(e=>e.inRange));
  tbody.innerHTML = applySort(enriched, EMP_COLS, empSort).map(({r,inRange,total})=>{
    const initials = esc(r.name.trim().slice(0,1));
    const deptCell = r.department
      ? `${deptBadge(r.department, r.warehouse)}`
      : '<span class="td-sub">–</span>';
    const stripe = r.department ? deptColor(r.department, r.warehouse) : 'transparent';
    return `<tr class="emp-row" style="--c:${esc(stripe)}" data-emp="${esc(r.name)}" tabindex="0" role="button" aria-label="ดูรายละเอียด ${esc(r.name)}">
      <td><span class="emp-name-cell"><span class="emp-avatar">${initials}</span>${esc(r.name)}</span></td>
      <td><span class="wh-tag">${esc(WH_PLAIN[r.warehouse]||r.warehouse||'–')}</span></td>
      <td>${deptCell}</td>
      <td><span class="emp-load"><b class="num">${num(inRange)}</b><span class="emp-meter" aria-hidden="true"><i style="width:${inRange/max*100}%"></i></span></span></td>
      <td class="mono">${total === null ? (allJobsLoad ? '…' : '–') : num(total)}</td>
    </tr>`;
  }).join('');
}

// ---------- Skill page v4 — ใครมีสกิลอะไรบ้าง (แต้ม = จำนวนครั้งที่เคยทำ) ----------
// Roster (tabs คลัง A/B, search, dept chips) on the left; "ภาพรวมทีม" or one
// person's view on the right. All numbers come from the live `jobs`, `roster`,
// `taskList` and department config already loaded for the other views — nothing
// is fetched here. The view owns its own warehouse/search state (the global
// filter bar is hidden for this view), so it never touches whFilter/deptFilter.
// Levels are by times done: 1–2 เริ่มต้น · 3–5 ปฏิบัติได้ · 6–10 ชำนาญ · 11+ เชี่ยวชาญ
// (same cut-offs the old heatmap used); 0 = no level, shown as a muted "—".
const SK_LV_START = [0,1,3,6,11];
const SK_LV_NAME  = ['—','เริ่มต้น','ปฏิบัติได้','ชำนาญ','เชี่ยวชาญ'];
const SK_LV_COL   = ['var(--heat-0)','var(--heat-1)','var(--heat-2)','var(--heat-3)','var(--heat-4)'];
const SK_GROUP_ORDER = ['งานหลัก','งานเสริม'];
const SK = { wh:null, sel:null, q:'', dp:'', sort:'cov', sig:'', lastFocus:null, bound:false };
let skM = null;
const skLv = n => n>=11 ? 4 : n>=6 ? 3 : n>=3 ? 2 : n>=1 ? 1 : 0;
const skGroupLv = a => a<.5 ? 0 : a<1.5 ? 1 : a<2.5 ? 2 : a<3.5 ? 3 : 4;
const skPct = v => Math.round(v*100);
const skAvg = (a,f) => a.reduce((s,x)=>s+f(x),0)/(a.length||1);
const skEl  = id => document.getElementById(id);
const skSplit = k => { const i = k.indexOf('|'); return i < 0 ? [k, ''] : [k.slice(0,i), k.slice(i+1)]; };
const skAgo = iso => {
  if (!iso) return '—';
  const x = Math.round((Date.parse(todayISO()+'T00:00:00Z') - Date.parse(iso+'T00:00:00Z'))/864e5);
  return x<=0 ? 'วันนี้' : x+' วันที่แล้ว';
};
const skPill = l => l ? `<span class="skpill lv${l}">${SK_LV_NAME[l]}</span>` : `<span style="color:var(--ink-3)">—</span>`;
const skCol = (c, wh) => esc(deptColor(c, wh));
const skKpi = (l,v,u,s) => `<div class="kpi"><div class="l">${l}</div><div class="v num">${v}<small>${u}</small></div><div class="s">${s}</div></div>`;

function skProfile(e, W, cnt, last){
  const c = cnt[e.name] || {}, l = last[e.name] || {};
  const rows = W.T.map(t => { const n = c[t.id] || 0; return { t, g:taskGroupOf(t), n, lv:skLv(n), last:l[t.id] || null }; });
  const total = rows.reduce((a,r)=>a+r.n, 0), done = rows.filter(r=>r.lv>0).length, mast = rows.filter(r=>r.lv>=3).length;
  const depts = W.depts.map(d => { const rr = rows.filter(r=>r.t.department===d); return { code:d, score: rr.length ? rr.reduce((a,r)=>a+r.lv,0)/(4*rr.length) : 0 }; });
  return { e, W, rows, total, done, mast, cov: W.T.length ? done/W.T.length : 0, depts };
}
function skBuildModel(){
  const mine = myWhList();
  const whs = WH_KEYS.filter(w => mine.includes(w));
  const cnt = {}, last = {};
  jobs.forEach(j => {
    const d = (j.details && j.details.date) || '';
    (j.crew||[]).forEach(n => {
      (cnt[n] = cnt[n] || {})[j.task_id] = ((cnt[n]||{})[j.task_id] || 0) + 1;
      if (d){ const l = (last[n] = last[n] || {}); if (!l[j.task_id] || d > l[j.task_id]) l[j.task_id] = d; }
    });
  });
  // same "people" rule as the other views: roster names + anyone who appears in a job crew
  const people = new Map();
  roster.forEach(r => people.set(r.name, { name:r.name, department:r.department, warehouse:r.warehouse }));
  jobs.forEach(j => (j.crew||[]).forEach(n => { if (!people.has(n)) people.set(n, { name:n, department:j.department, warehouse:j.warehouse }); }));
  const byWh = {};
  whs.forEach(w => {
    const T = taskList.filter(t => t.active !== false && t.warehouse === w);
    const dk = deptKeysFor(w), dset = [...new Set(T.map(t=>t.department))];
    const depts = [...dk.filter(d=>dset.includes(d)), ...dset.filter(d=>!dk.includes(d))];
    const gset = [...new Set(T.map(taskGroupOf))];
    const groups = [...SK_GROUP_ORDER.filter(g=>gset.includes(g)), ...gset.filter(g=>!SK_GROUP_ORDER.includes(g)).sort((a,b)=>a.localeCompare(b,'th'))];
    byWh[w] = { T, depts, groups };
  });
  const P = [...people.values()].filter(p => byWh[p.warehouse]).map(p => skProfile(p, byWh[p.warehouse], cnt, last));
  return { whs, cnt, last, byWh, P };
}
const skTeam = () => skM.P.filter(p => p.e.warehouse === SK.wh);
const skCap  = t => skM.P.filter(p => p.e.warehouse === t.warehouse && ((skM.cnt[p.e.name]||{})[t.id] || 0) >= 1);
const skN    = (p, t) => (skM.cnt[p.e.name]||{})[t.id] || 0;
function skGroupsOf(p){
  const out = [];
  p.W.depts.forEach(c => p.W.groups.forEach(g => {
    const rr = p.rows.filter(r => r.t.department===c && r.g===g);
    if (!rr.length) return;
    const a = skAvg(rr, r=>r.lv);
    out.push({ c, g, rr, lv:skGroupLv(a), avg:a, cov: rr.filter(r=>r.lv>0).length/rr.length, done: rr.filter(r=>r.lv>0).length, n: rr.reduce((s,r)=>s+r.n,0) });
  }));
  return out;
}

// ---------- shell + roster ----------
const SK_SHELL = `<div class="skv" data-wh="A">
  <div class="skmain">
    <aside class="skpanel" aria-label="รายชื่อพนักงาน">
      <nav class="sktabs" role="tablist" aria-label="เลือกคลังสินค้า" id="skTabs"></nav>
      <div class="rsearch"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg><input id="skQ" type="search" placeholder="ค้นหาชื่อ" aria-label="ค้นหาชื่อ" autocomplete="off"></div>
      <div class="chips" id="skChips" role="group" aria-label="กรองแผนก"></div>
      <div class="rbar"><span class="num" id="skCount"></span><div class="sort" role="group" aria-label="เรียงลำดับ"><button type="button" data-sort="cov">ครอบคลุม ↓</button><button type="button" data-sort="name">ชื่อ</button></div></div>
      <div class="rlist" id="skList"></div>
    </aside>
    <section id="skContent" style="min-width:0;min-height:0;display:grid"></section>
  </div>
  <div id="skModal" role="dialog" aria-modal="true" aria-labelledby="skMtitle"><div class="dlg" id="skDlg"></div></div>
</div>`;

function skRenderTabs(){
  skEl('skTabs').innerHTML = skM.whs.map(w => `<button type="button" class="sktab ${SK.wh===w?'on':''}" role="tab" aria-selected="${SK.wh===w}" data-wh="${esc(w)}">${esc(WH_PLAIN[w]||w)}<small class="num">${skM.P.filter(p=>p.e.warehouse===w).length}</small></button>`).join('');
  skEl('skTabs').style.gridTemplateColumns = `repeat(${skM.whs.length||1},1fr)`;
  document.querySelector('#skillMatrixWrap .skv').dataset.wh = SK.wh;
}
function skRenderRoster(){
  const W = skM.byWh[SK.wh], q = SK.q.toLowerCase();
  const base = skTeam().filter(p => !q || p.e.name.toLowerCase().includes(q));
  const nOf = c => base.filter(p => !c || p.e.department===c).length;
  skEl('skChips').style.gridTemplateColumns = `1.25fr repeat(${W.depts.length},1fr)`;
  skEl('skChips').innerHTML = [['','ทั้งหมด','ทุกแผนก']].concat(W.depts.map(d=>[d,d,deptName(d,SK.wh)])).map(([c,l,tt]) =>
    `<button type="button" class="skchip ${SK.dp===c?'on':''}" data-dp="${esc(c)}" aria-pressed="${SK.dp===c}" title="${esc(tt)}">${esc(l)}<b class="num">${nOf(c)}</b></button>`).join('');
  document.querySelectorAll('#skillMatrixWrap .sort button').forEach(b => b.classList.toggle('on', b.dataset.sort===SK.sort));
  const list = base.filter(p => !SK.dp || p.e.department===SK.dp);
  SK.sort==='name' ? list.sort((a,b)=>a.e.name.localeCompare(b.e.name,'th')) : list.sort((a,b)=>b.cov-a.cov || b.total-a.total || a.e.name.localeCompare(b.e.name,'th'));
  skEl('skCount').textContent = list.length + ' คน';
  const ov = `<button type="button" class="rrow ${SK.sel?'':'sel'}" data-ov="1" aria-current="${SK.sel?'false':'true'}"><span class="av ov"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></svg></span><span class="nmw"><span class="nm">ภาพรวมทีม</span></span><span class="pc"><span class="num">${skTeam().length}</span></span></button>`;
  skEl('skList').innerHTML = ov + (list.length ? list.map(p => { const e = p.e;
    return `<button type="button" class="rrow ${e.name===SK.sel?'sel':''}" data-id="${esc(e.name)}" title="${esc(e.name)} · ${esc(deptName(e.department,e.warehouse))} · ครอบคลุม ${skPct(p.cov)}%"><span class="av" style="background:${skCol(e.department,e.warehouse)}">${esc(e.name.trim().charAt(0))}</span>
    <span class="nmw"><span class="nm">${esc(e.name)}</span><span class="dc">${esc(e.department||'')}</span></span>
    <span class="pc"><span class="num">${skPct(p.cov)}%</span><span class="mb"><i style="width:${skPct(p.cov)}%"></i></span></span></button>`; }).join('') : '<div class="empty">ไม่พบพนักงานที่ตรงกับตัวกรอง</div>');
}

// ---------- team overview ----------
function skOverview(){
  const W = skM.byWh[SK.wh], wh = SK.wh, tm = skTeam(), T = W.T, N = tm.length, N1 = N || 1;
  const totalCnt = tm.reduce((s,p)=>s+p.total,0);
  const risk = T.filter(t=>skCap(t).length<=1).sort((a,b)=>skCap(a).length-skCap(b).length);
  const seniors = tm.filter(p=>p.mast>=3).length;
  const cells = tm.flatMap(p=>p.rows), cd = cells.filter(r=>r.lv>0), dist = [1,2,3,4].map(l=>cd.filter(r=>r.lv===l).length);
  const gAgg = [];
  W.depts.forEach(c => W.groups.forEach(g => {
    const ts = T.filter(t=>t.department===c && taskGroupOf(t)===g);
    if (!ts.length) return;
    const nt = ts.length, pp = tm.map(p => p.rows.filter(r=>r.t.department===c && r.g===g).filter(r=>r.lv>0).length);
    gAgg.push({ c, g, nt, full:pp.filter(x=>x===nt).length, part:pp.filter(x=>x>0&&x<nt).length });
  }));
  const top = tm.slice().sort((a,b)=>b.cov-a.cov||b.total-a.total).slice(0,5);
  const need = T.map(t => ({ t, low: tm.filter(p=>skN(p,t)<3).length })).sort((a,b)=>b.low-a.low||a.t.name.localeCompare(b.t.name,'th')).slice(0,5);
  const dtag = c => `<b class="dtag" style="--dc:${skCol(c,wh)}">${esc(c)}</b>`;
  const gcols = W.groups.length || 1;
  skEl('skContent').innerHTML = `<div class="skview" id="skOv">
   <div class="kpis">
    ${skKpi('ความครอบคลุมทักษะเฉลี่ย', skPct(skAvg(tm,p=>p.cov)), '%', 'งานที่ปฏิบัติได้ ÷ งานทั้งหมด')}
    ${skKpi('พนักงานในคลัง', N, 'คน', 'ครอบคลุม '+W.depts.length+' แผนก')}
    ${skKpi('ปฏิบัติรวม', totalCnt, 'ครั้ง', 'จากงานที่บันทึกไว้')}
    ${skKpi('ผู้ชำนาญหลายงาน', seniors, 'คน', 'ชำนาญขึ้นไป ≥ 3 งาน')}
    ${skKpi('งานเสี่ยง', risk.length, 'งาน', risk.length ? 'ผู้ปฏิบัติได้ ≤ 1 คน · ต้องวางแผนสำรอง' : 'ไม่มีงานเสี่ยง')}
   </div>
   <div class="row2" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1.25fr) minmax(0,.95fr)">
    <section class="skpanel"><div class="ph"><h2>ความครอบคลุมทักษะรายกลุ่มงาน</h2></div><div class="pb hm">
      <p class="cap">จำนวนคนในคลังที่ทำงานย่อยในกลุ่มได้ครบทุกงาน</p>
      <div class="hmg" style="grid-template-columns:76px repeat(${gcols},minmax(0,1fr));grid-template-rows:auto repeat(${W.depts.length||1},minmax(0,1fr))"><span></span>${W.groups.map(g=>`<b class="hh">${esc(g)}</b>`).join('')}
      ${W.depts.map(c => `<div class="rh"><b>${esc(deptName(c,wh))}</b><small>${esc(c)}</small></div>` + W.groups.map(g => {
        const a = gAgg.find(x=>x.c===c && x.g===g);
        if (!a) return '<div class="tl na">ไม่มีงานกลุ่มนี้</div>';
        const r = N ? a.full/N : 0, lv = r>=.67 ? 3 : r>=.34 ? 2 : 1;
        return `<button type="button" class="tl l${lv}" data-og="${esc(c)}|${esc(g)}" aria-label="${esc(deptName(c,wh))} ${esc(g)} ทำได้ครบ ${a.full} จาก ${N} คน ดูงานย่อย"><span class="big num">${a.full}<em> / ${N} คน</em></span><span class="sb">${a.part} คนทำได้บางส่วน</span></button>`;
      }).join('')).join('')}
      </div>
      <div class="hlg"><span>คนที่ทำได้ครบ:</span><span><i class="l1"></i>น้อย</span><span><i class="l2"></i>ปานกลาง</span><span><i class="l3"></i>มาก</span></div>
    </div></section>
    <section class="skpanel"><div class="ph"><h2>การกระจายระดับทักษะ</h2></div><div class="pb lvsb">
      <p class="cap">นับเฉพาะคู่ พนักงาน × งานย่อย ที่มีการปฏิบัติแล้ว (${cd.length} คู่)</p>
      <div class="lvcols">${dist.map((n,i)=>{ const l = i+1; return `<div class="lvc" role="button" tabindex="0" data-lv="${l}" style="--lc:${SK_LV_COL[l]}" title="ดูรายชื่อ ${SK_LV_NAME[l]}"><span class="ln">${SK_LV_NAME[l]}</span><b class="lvv num">${skPct(cd.length?n/cd.length:0)}<small>%</small></b><span class="lk num">${n} คู่</span></div>`; }).join('')}</div>
      <table class="dtb"><thead><tr><th>แผนก</th>${SK_LV_NAME.slice(1).map(n=>`<th class="r">${n}</th>`).join('')}</tr></thead><tbody>
      ${W.depts.map(c => { const cc = cd.filter(r=>r.t.department===c); return `<tr><td class="dd">${dtag(c)} <span>${esc(deptName(c,wh))}</span></td>${[1,2,3,4].map(l => { const f = cc.length ? cc.filter(r=>r.lv===l).length/cc.length : 0; return `<td class="hc num" data-lv="${l}|${esc(c)}" style="--lc:${SK_LV_COL[l]};--t:${Math.round(8+Math.min(1,f/.6)*47)}%" title="${esc(deptName(c,wh))} · ${SK_LV_NAME[l]} ${skPct(f)}% · คลิกดูรายชื่อ">${skPct(f)}</td>`; }).join('')}</tr>`; }).join('')}
      </tbody></table>
    </div></section>
    <section class="skpanel"><div class="ph"><h2>พนักงานที่มีทักษะโดดเด่น</h2><span class="hint">5 อันดับแรก</span></div><div class="pb" style="padding:4px 8px">
      <table><thead><tr><th>#</th><th>ชื่อ</th><th class="r">ครอบคลุม</th><th class="r">ครั้ง</th></tr></thead><tbody>
      ${top.map((p,i)=>`<tr><td class="num">${i+1}</td><td><button type="button" class="lnk" data-pick="${esc(p.e.name)}">${esc(p.e.name)}</button></td><td class="r num">${skPct(p.cov)}%</td><td class="r num">${p.total}</td></tr>`).join('')}
      </tbody></table></div></section>
   </div>
   <div class="row2" style="grid-template-columns:minmax(0,1.15fr) minmax(0,1fr)">
    <section class="skpanel"><div class="ph"><h2>งานเสี่ยง — มีผู้ปฏิบัติได้ไม่เกิน 1 คน</h2><span class="hint">${risk.length} งาน</span></div><div class="pb" style="padding:4px 8px">
      ${risk.length ? `<table><thead><tr><th>งาน</th><th>แผนก</th><th class="r">ผู้ปฏิบัติได้</th><th>สถานะ</th></tr></thead><tbody>
      ${risk.slice(0,5).map(t => { const c = skCap(t); return `<tr><td>${esc(t.name)}</td><td>${dtag(t.department)}</td><td class="r num">${c.length}${c[0] ? ' · <button type="button" class="lnk" data-pick="'+esc(c[0].e.name)+'">'+esc(c[0].e.name.split(' ')[0])+'</button>' : ''}</td><td>${c.length===0 ? '<span class="tag crit">ไม่มีผู้ปฏิบัติได้</span>' : '<span class="tag warn">เสี่ยง</span>'}</td></tr>`; }).join('')}
      </tbody></table>` : '<div class="empty">ทุกงานมีผู้ปฏิบัติได้อย่างน้อย 2 คน</div>'}
    </div></section>
    <section class="skpanel"><div class="ph"><h2>ความต้องการฝึกอบรม</h2><span class="hint">งานที่คนยังไม่ถึงระดับปฏิบัติได้มากที่สุด</span></div><div class="pb" style="padding:4px 8px">
      <table><thead><tr><th>งาน</th><th class="r">ต้องพัฒนา</th><th style="width:80px"></th></tr></thead><tbody>
      ${need.map(x=>`<tr><td>${esc(x.t.name)}</td><td class="r num">${x.low}/${N} คน</td><td><div class="bar"><i style="width:${skPct(x.low/N1)}%;background:var(--warn)"></i></div></td></tr>`).join('')}
      </tbody></table></div></section>
   </div></div>`;
}

// ---------- individual ----------
function skRadar(p, tmv, e){
  const W = 520, H = 340, cx = 260, cy = 170, R = 104, N = p.W.depts.length, wh = e.warehouse;
  const ang = i => -Math.PI/2 + i*2*Math.PI/N, pt = (i,f) => [cx+R*f*Math.cos(ang(i)), cy+R*f*Math.sin(ang(i))];
  const poly = a => a.map((f,i)=>pt(i,f).map(x=>x.toFixed(1)).join(',')).join(' ');
  const rings = [.25,.5,.75,1].map(f=>`<polygon points="${poly(p.W.depts.map(()=>f))}" fill="none" stroke="rgba(20,24,29,${f===1?.3:.12})" stroke-width="${f===1?1.6:1}"/>`).join('');
  const rl = [25,50,75,100].map(v=>`<text x="${cx+5}" y="${(cy-R*v/100+3).toFixed(1)}" font-size="9.5" style="fill:var(--ink-3)">${v}</text>`).join('');
  const axes = p.W.depts.map((_,i)=>{ const [x,y] = pt(i,1); return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="rgba(20,24,29,.12)"/>`; }).join('');
  const v = p.depts.map(d=>d.score);
  const dots = v.map((f,i)=>{ const [x,y] = pt(i,f); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5" style="fill:${skCol(p.W.depts[i],wh)}" stroke="#fff" stroke-width="2.5"/>`; }).join('');
  const tdots = tmv.map((f,i)=>{ const [x,y] = pt(i,f); return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.8" style="fill:var(--ink-2)"/>`; }).join('');
  const lab = p.W.depts.map((c,i)=>{
    const [x,y] = pt(i,1), val = skPct(v[i]), own = c===e.department, a = ang(i), co = Math.cos(a), si = Math.sin(a);
    const anc = co>.3 ? 'start' : co<-.3 ? 'end' : 'middle', dx = co>.3 ? 14 : co<-.3 ? -14 : 0;
    const top = si<-.5, bot = si>.45;
    const ny = top ? y-34 : bot ? y+22 : y-4, vy = top ? y-9 : bot ? y+48 : y+22, lx = (x+dx).toFixed(1);
    return `<text x="${lx}" y="${ny.toFixed(1)}" text-anchor="${anc}" font-size="12.5" font-weight="600" style="fill:var(--ink)">${esc(c)} <tspan font-weight="400" style="fill:var(--ink-2)">${esc(deptName(c,wh))}</tspan>${own?'<tspan style="fill:var(--warn)" font-size="11"> · หลัก</tspan>':''}</text><text x="${lx}" y="${vy.toFixed(1)}" text-anchor="${anc}" font-size="26" font-weight="700" style="fill:${skCol(c,wh)}" class="num">${val}%</text>`; }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%;display:block" role="img" aria-label="เรดาร์ระดับทักษะรายแผนก"><defs><radialGradient id="skRg" cx="50%" cy="50%" r="60%"><stop offset="0" stop-color="var(--wh)" stop-opacity=".08"/><stop offset="1" stop-color="var(--wh)" stop-opacity=".28"/></radialGradient></defs>${rings}${axes}${rl}
   <polygon points="${poly(tmv)}" fill="none" style="stroke:var(--ink-3)" stroke-width="1.6" stroke-dasharray="5 5" stroke-linejoin="round"/>
   <polygon points="${poly(v)}" style="fill:url(#skRg);stroke:var(--wh-ink)" stroke-width="2.5" stroke-linejoin="round"/>${tdots}${dots}${lab}</svg>`;
}
function skPerson(){
  const p = skM.P.find(x=>x.e.name===SK.sel), e = p.e, wh = e.warehouse, tm = skTeam(), T = p.W.T;
  const rank = tm.slice().sort((a,b)=>b.cov-a.cov||b.total-a.total).findIndex(x=>x.e.name===e.name)+1;
  const delta = (v,t) => { const d = t ? (v-t)/t*100 : 0; return `<span class="${d>=0?'up':'dn'}">${d>=0?'▲':'▼'} ${Math.abs(Math.round(d))}%</span> เทียบค่าเฉลี่ยทีม`; };
  const gs = skGroupsOf(p), main = gs.find(g=>g.c===e.department && g.g===p.W.groups[0]);
  const tmv = p.W.depts.map((_,i)=>skAvg(tm,x=>x.depts[i].score));
  const order = gs.filter(g=>g.done>0).sort((a,b)=>(b.c===e.department)-(a.c===e.department));
  const dev = p.rows.filter(r=>r.t.department===e.department && r.n>0 && r.lv<=1).map(r=>({r,cap:skCap(r.t).length})).sort((a,b)=>a.r.n-b.r.n||a.cap-b.cap).slice(0,4);
  const dep = p.rows.filter(r=>r.n>=1).map(r=>({r,cap:skCap(r.t)})).filter(x=>x.cap.length<=2).sort((a,b)=>a.cap.length-b.cap.length).slice(0,4);
  const dn = deptName(e.department, wh);
  skEl('skContent').innerHTML = `<div class="skview" id="skPv">
   <div class="skpanel" style="flex-direction:row;align-items:center;gap:12px;padding:8px 16px">
     <button type="button" class="skbtn pri" id="skBack">← กลับภาพรวม</button>
     <span class="av" style="width:38px;height:38px;background:${skCol(e.department,wh)}">${esc(e.name.trim().charAt(0))}</span>
     <div><div style="font-size:16px;font-weight:600">${esc(e.name)}</div><div style="color:var(--ink-3);font-size:12px">${esc(WH_PLAIN[wh]||wh)} · แผนก ${esc(e.department||'–')} ${esc(dn)}</div></div>
     <span class="sp"></span><span style="color:var(--ink-2)">อันดับความครอบคลุมในคลัง <b class="num" style="font-size:16px;color:var(--ink)">${rank}</b> / ${tm.length}</span>
   </div>
   <div class="kpis">
    ${skKpi('ความครอบคลุมทักษะ', skPct(p.cov), '%', delta(p.cov, skAvg(tm,x=>x.cov)))}
    ${skKpi('ระดับชำนาญขึ้นไป', p.mast, '/ '+T.length+' งาน', delta(p.mast, skAvg(tm,x=>x.mast)))}
    ${skKpi('ปฏิบัติรวม', p.total, 'ครั้ง', delta(p.total, skAvg(tm,x=>x.total)))}
    ${skKpi('ปฏิบัติได้', p.done, '/ '+T.length+' งาน', 'ระดับเริ่มต้นขึ้นไป')}
    <div class="kpi"><div class="l">ทักษะหลัก (${esc(e.department||'–')}${main?' · '+esc(main.g):''})</div><div style="margin:5px 0 3px">${skPill(main?main.lv:0)}</div><div class="s">ระดับของกลุ่มงานหลักประจำแผนก</div></div>
   </div>
   <div class="row2" style="grid-template-columns:minmax(0,1.15fr) minmax(0,1.2fr)">
    <section class="skpanel"><div class="ph"><h2>ระดับทักษะรายแผนก</h2></div><div class="pb" style="display:flex;flex-direction:column;padding:2px 6px">
      <div style="flex:1;min-height:0">${skRadar(p,tmv,e)}</div>
      <div class="lg" style="justify-content:center;margin:0"><span><em style="background:var(--wh)"></em>${esc(e.name.split(' ')[0])}</span><span><em class="avgem" style="width:16px!important;height:0!important;background:none;border-top:2px dashed var(--ink)"></em>ค่าเฉลี่ยทีม ${esc(WH_PLAIN[wh]||wh)}</span><span>ระดับทักษะเฉลี่ย 0–100%</span></div>
    </div></section>
    <section class="skpanel"><div class="ph"><h2>ทักษะรายกลุ่มงาน</h2><span class="hint">คลิกแถวเพื่อดูรายละเอียดงานย่อย</span></div><div class="pb" style="padding:0 8px">
      <table class="gtab"><thead><tr><th>กลุ่มงาน</th><th>ระดับทักษะ</th><th>ความครอบคลุม</th><th class="r">งานที่ปฏิบัติได้</th><th class="r">จำนวนครั้ง</th><th></th></tr></thead><tbody>
      ${order.map(g=>`<tr class="grow" tabindex="0" role="button" style="--dc:${skCol(g.c,wh)}" data-g="${esc(g.c)}|${esc(g.g)}" aria-label="ดูรายละเอียด ${esc(g.c)} ${esc(g.g)}"><td><span class="skdot"></span><b class="dtag">${esc(g.c)}</b> ${esc(g.g)} <span class="ts">${esc(deptName(g.c,wh))}${g.c===e.department?' · แผนกตัวเอง':''}</span></td><td>${skPill(g.lv)}</td>
        <td><div class="cvg"><div class="bar"><i style="width:${skPct(g.cov)}%;background:${skCol(g.c,wh)}"></i></div><b class="num">${skPct(g.cov)}%</b></div></td><td class="r num">${g.done}/${g.rr.length}</td><td class="r num">${g.n}</td><td class="go">›</td></tr>`).join('')}
      </tbody></table>
    </div></section>
   </div>
   <div class="row2" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
    <section class="skpanel"><div class="ph"><h2>ทักษะที่ควรพัฒนา</h2><span class="hint">งานในแผนกที่ยังต่ำกว่าระดับปฏิบัติได้</span></div><div class="pb" style="padding:4px 8px">
     ${dev.length ? `<table><thead><tr><th>งาน</th><th>ระดับ</th><th class="r">ครั้ง</th><th></th></tr></thead><tbody>${dev.map(x=>`<tr><td>${esc(x.r.t.name)}</td><td>${skPill(x.r.lv)}</td><td class="r num">${x.r.n}</td><td>${x.cap<=1?'<span class="tag warn">ลดความเสี่ยงของทีม</span>':''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">ไม่มีงานในแผนกที่ต้องพัฒนาเพิ่ม</div>'}
    </div></section>
    <section class="skpanel"><div class="ph"><h2>งานที่ทีมพึ่งพาบุคคลนี้</h2><span class="hint">ผู้ปฏิบัติได้ ≤ 2 คน</span></div><div class="pb" style="padding:4px 8px">
     ${dep.length ? `<table><thead><tr><th>งาน</th><th>ระดับ</th><th class="r">ผู้ปฏิบัติได้</th><th></th></tr></thead><tbody>${dep.map(x=>`<tr><td>${esc(x.r.t.name)}</td><td>${skPill(x.r.lv)}</td><td class="r num">${x.cap.length} คน</td><td>${x.cap.length<=1?'<span class="tag crit">คนเดียว</span>':'<span class="tag warn">เสี่ยง</span>'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">ไม่มีงานที่พึ่งพาบุคคลนี้เพียงลำพัง</div>'}
    </div></section>
   </div></div>`;
}

// ---------- modals ----------
function skOpen(html, c){
  SK.lastFocus = document.activeElement;
  const dlg = skEl('skDlg');
  dlg.style.setProperty('--dc', c ? deptColor(c, SK.wh) : 'var(--wh)');
  dlg.innerHTML = html;
  skEl('skModal').classList.add('open');
  skEl('skMclose').focus();
}
function skClose(){
  const m = skEl('skModal');
  if (!m || !m.classList.contains('open')) return;
  m.classList.remove('open');
  if (SK.lastFocus && SK.lastFocus.focus) SK.lastFocus.focus();
}
const skFoot = '<footer><button type="button" class="skbtn pri" id="skMclose">ปิด</button></footer>';
const skX = '<button type="button" class="x" id="skMx" aria-label="ปิด">✕</button>';
function skOpenGroup(key){
  const [c,g] = skSplit(key), p = skM.P.find(x=>x.e.name===SK.sel), wh = p.e.warehouse, gr = skGroupsOf(p).find(x=>x.c===c && x.g===g);
  if (!gr) return;
  const rows = gr.rr.filter(r=>r.n>0);
  skOpen(`<header><h3 id="skMtitle"><span class="dtag" style="--dc:${skCol(c,wh)}">${esc(c)}</span> · ${esc(g)} — ${esc(p.e.name)}</h3>${skPill(gr.lv)}${skX}</header>
   <div class="body"><div class="sum"><span>แผนก ${esc(deptName(c,wh))}</span><span>ความครอบคลุม <b class="num">${skPct(gr.cov)}%</b> (${gr.done}/${gr.rr.length} งาน)</span><span>ปฏิบัติรวม <b class="num">${gr.n}</b> ครั้ง</span></div>
   <table><thead><tr><th>งานย่อย</th><th class="r">จำนวนครั้งที่ปฏิบัติ</th><th>ระดับทักษะ</th><th>ปฏิบัติล่าสุด</th><th style="width:210px">ความคืบหน้าสู่ระดับถัดไป</th></tr></thead><tbody>
   ${rows.map(r => { const nx = SK_LV_START[r.lv+1], st = SK_LV_START[r.lv], f = nx ? (r.n-st)/(nx-st) : 1;
    return `<tr><td>${esc(r.t.name)}</td><td class="r num">${r.n}</td><td>${skPill(r.lv)}</td><td>${r.last ? esc(fmtThaiDate(r.last))+' <span style="color:var(--ink-3)">('+esc(skAgo(r.last))+')</span>' : '—'}</td>
    <td>${nx ? `<div class="bar"><i style="width:${skPct(f)}%"></i></div><div class="num" style="font-size:11.5px;color:var(--ink-3)">${r.n}/${nx} ครั้ง → ${SK_LV_NAME[r.lv+1]}</div>` : '<span class="tag ok">ถึงระดับสูงสุดแล้ว</span>'}</td></tr>`; }).join('')}
   </tbody></table></div>${skFoot}`, c);
}
function skOpenOvGroup(key){
  const [c,g] = skSplit(key), tm = skTeam(), N = tm.length, N1 = N || 1, wh = SK.wh;
  const ts = skM.byWh[wh].T.filter(t=>t.department===c && taskGroupOf(t)===g);
  const rows = ts.map(t => ({ t, n: tm.filter(p=>skN(p,t)>0).length })).sort((a,b)=>a.n-b.n||a.t.name.localeCompare(b.t.name,'th'));
  skOpen(`<header><h3 id="skMtitle"><span class="dtag" style="--dc:${skCol(c,wh)}">${esc(c)}</span> ${esc(deptName(c,wh))} · ${esc(g)} — งานย่อยและจำนวนคนที่เคยทำ</h3>${skX}</header>
   <div class="body"><div class="sum"><span>${rows.length} งานย่อย</span><span>พนักงานทั้งคลัง <b class="num">${N}</b> คน</span><span>เรียงจากน้อยไปมาก (งานที่คนทำได้น้อยอยู่บนสุด)</span></div>
   <table><thead><tr><th>งานย่อย</th><th class="r">เคยทำแล้ว</th><th style="width:240px">สัดส่วน</th></tr></thead><tbody>
   ${rows.map(r=>`<tr><td ${r.n<=1?'style="color:var(--crit)"':''}>${esc(r.t.name)}</td><td class="r num"><b>${r.n}</b>/${N} คน</td><td><div class="bar"><i style="width:${skPct(r.n/N1)}%;background:${skCol(c,wh)}"></i></div></td></tr>`).join('')}
   </tbody></table></div>${skFoot}`, c);
}
function skOpenLevel(key){
  const [l,c] = skSplit(key), lv = +l, tm = skTeam(), wh = SK.wh;
  const rows = tm.flatMap(p=>p.rows.filter(r=>r.lv===lv && (!c || r.t.department===c)).map(r=>({p,r}))).sort((a,b)=>a.p.e.name.localeCompare(b.p.e.name,'th')||b.r.n-a.r.n);
  const ppl = new Set(rows.map(x=>x.p.e.name)).size;
  skOpen(`<header><h3 id="skMtitle">${skPill(lv)} ${c ? `<span class="dtag" style="--dc:${skCol(c,wh)}">${esc(c)}</span> ${esc(deptName(c,wh))}` : 'ทุกแผนก'} — ${esc(WH_PLAIN[wh]||wh)}</h3>${skX}</header>
   <div class="body"><div class="sum"><span><b class="num">${ppl}</b> คน</span><span><b class="num">${rows.length}</b> งานย่อย</span><span>คลิกชื่อเพื่อดูรายบุคคล</span></div>
   <table><thead><tr><th>พนักงาน</th><th>งานย่อย</th><th>แผนก · กลุ่มงาน</th><th class="r">จำนวนครั้ง</th></tr></thead><tbody>
   ${rows.map((x,i)=>{ const first = i===0 || rows[i-1].p!==x.p; return `<tr><td>${first?`<button type="button" class="lnk" data-pick="${esc(x.p.e.name)}">${esc(x.p.e.name)}</button>`:''}</td><td>${esc(x.r.t.name)}</td><td><b class="dtag" style="--dc:${skCol(x.r.t.department,wh)}">${esc(x.r.t.department)}</b> ${esc(x.r.g)}</td><td class="r num">${x.r.n}</td></tr>`; }).join('') || '<tr><td colspan="4" style="color:var(--ink-3)">ไม่มีข้อมูล</td></tr>'}
   </tbody></table></div>${skFoot}`, c);
}

// ---------- wiring ----------
function skCountUp(){
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  document.querySelectorAll('#skillMatrixWrap .kpi .v').forEach(el => {
    const n = el.firstChild;
    if (!n || n.nodeType !== 3) return;
    const to = +n.nodeValue;
    if (!isFinite(to)) return;
    const t0 = performance.now();
    (function f(t){ const k = Math.min(1,(t-t0)/600), e = 1-Math.pow(1-k,3); n.nodeValue = Math.round(to*e); if (k<1) requestAnimationFrame(f); })(t0);
  });
}
function skRender(anim){
  skRenderTabs(); skRenderRoster();
  SK.sel ? skPerson() : skOverview();
  if (anim) skCountUp();
}
function skBind(wrap){
  if (SK.bound) return;
  SK.bound = true;
  wrap.addEventListener('click', e => {
    if (e.target.id === 'skModal'){ skClose(); return; }
    // .sktab[data-wh] — never a bare [data-wh]: the .skv root carries data-wh too
    const t = e.target.closest('[data-lv],.sktab[data-wh],[data-id],[data-pick],[data-g],[data-og],[data-dp],[data-sort],[data-ov],#skBack,#skMx,#skMclose');
    if (!t || !wrap.contains(t)) return;
    if (t.matches('.sktab')){ SK.wh = t.dataset.wh; SK.sel = null; SK.q = ''; SK.dp = ''; skEl('skQ').value = ''; skRender(true); }
    else if (t.dataset.dp !== undefined){ SK.dp = t.dataset.dp; skRenderRoster(); }
    else if (t.dataset.sort){ SK.sort = t.dataset.sort; skRenderRoster(); }
    else if (t.dataset.ov){ if (SK.sel != null){ SK.sel = null; skRender(); } }
    else if (t.dataset.id || t.dataset.pick){ SK.sel = t.dataset.id || t.dataset.pick; if (t.dataset.pick) skEl('skModal').classList.remove('open'); skRender(); }
    else if (t.dataset.lv) skOpenLevel(t.dataset.lv);
    else if (t.dataset.og) skOpenOvGroup(t.dataset.og);
    else if (t.dataset.g) skOpenGroup(t.dataset.g);
    else if (t.id === 'skBack'){ SK.sel = null; skRender(); }
    else skClose();
  });
  wrap.addEventListener('input', e => { if (e.target.id === 'skQ'){ SK.q = e.target.value.trim(); skRenderRoster(); } });
  wrap.addEventListener('keydown', e => {
    if (e.key === 'Escape'){ skClose(); return; }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('.grow,.lvc')){ e.preventDefault(); e.target.click(); }
  });
}
function renderSkillMatrix(){
  const wrap = document.getElementById('skillMatrixWrap');
  if (!wrap) return;
  skBind(wrap);
  // realtime refreshes call render() often — skip when nothing this page reads has changed
  const sig = [jobs.length, jobs[0] && jobs[0].id, jobs.reduce((s,j)=>s+(j.crew||[]).length,0), roster.map(r=>r.name+r.department+r.warehouse).join(','),
    taskList.map(t=>t.id+t.name+t.department+t.warehouse+(t.task_group||'')+t.active).join(','), DEPT_ROWS.length, myWhList().join(',')].join('|');
  const built = !!wrap.querySelector('.skv');
  if (built && sig === SK.sig) return;
  SK.sig = sig;
  skM = skBuildModel();
  if (!skM.whs.length || !skM.whs.some(w=>skM.byWh[w].T.length)){
    wrap.innerHTML = `<p class="empty-note">${skM.whs.length ? 'ยังไม่มีชนิดงานในขอบเขตนี้' : 'ไม่มีคลังในขอบเขตของคุณ'}</p>`;
    return;
  }
  if (!skM.whs.includes(SK.wh)){ SK.wh = skM.whs.find(w=>skM.byWh[w].T.length) || skM.whs[0]; SK.sel = null; SK.q = ''; SK.dp = ''; }
  if (SK.sel && !skM.P.some(p=>p.e.name===SK.sel && p.e.warehouse===SK.wh)) SK.sel = null;
  if (!built) wrap.innerHTML = SK_SHELL;
  const qi = skEl('skQ'); if (qi) qi.value = SK.q;
  skRender(!built);   // count-up only on first paint (and on warehouse switch, in the click handler)
}

// ---- employee detail panel (personal KPIs + day/month/year breakdown) ----
// Full-width overlay; all figures computed client-side from `jobs`.
let empPanel = { name:null, range:'all', tab:'day' };
// a group job is attributed to one person by dividing its OUTPUT by the crew size
// (time is never divided — the whole crew is present the full duration)
const empCrew = j => (j.crew||[]).length || 1;

function empPanelFrom(range){
  if (range==='today') return todayISO();
  if (range==='week')  return daysAgoISO(6);
  if (range==='month') return daysAgoISO(29);
  if (range==='year')  return nowBkk().getFullYear() + '-01-01';
  return null;   // 'all'
}
const empPanelJobs = () => empJobs().filter(j => (j.crew||[]).includes(empPanel.name));
// same date window drives the whole panel — KPIs, the คลัง/แผนก split, and the table
function empRangedJobs(){
  const from = empPanelFrom(empPanel.range);
  const all  = empPanelJobs();
  return from ? all.filter(j => ((j.details&&j.details.date)||'') >= from) : all;
}

function openEmpPanel(name){
  empPanel = { name, range:'all', tab:'day' };
  const mine = empJobs().filter(j=>(j.crew||[]).includes(name));
  document.getElementById('emName').textContent   = name;
  document.getElementById('emAvatar').textContent = name.trim().slice(0,1);

  // home department from the roster (mobile logs one department per person)
  const rEntry   = roster.find(r=>r.name===name);
  const homeDept = (rEntry && rEntry.department) || [...new Set(mine.map(j=>j.department))][0];
  document.getElementById('emDept').innerHTML = deptBadge(homeDept, rEntry && rEntry.warehouse)
    + (rEntry && rEntry.warehouse ? ` <span class="emp-home-wh">คลังหลัก ${esc(rEntry.warehouse)}</span>` : '');
  document.querySelectorAll('#emRange .chip').forEach(c=>c.setAttribute('aria-pressed', String(c.dataset.er==='all')));
  document.querySelectorAll('#emTabs .chip').forEach(c=>c.setAttribute('aria-pressed', String(c.dataset.et==='day')));
  renderEmpPanel();
  document.getElementById('empModal').hidden = false;
}
function closeEmpModal(){ document.getElementById('empModal').hidden = true; }

function renderEmpPanel(){
  const rng = empRangedJobs();
  const wt  = j => 1 / empCrew(j);   // per-person share

  const wm     = rng.filter(j => j.details && j.details.mins!=null);
  const totMin = wm.reduce((s,j)=>s+num(j.details.mins),0);
  const avg    = wm.length ? Math.round(totMin/wm.length) : 0;
  const days   = new Set(rng.map(j=>(j.details&&j.details.date)).filter(Boolean)).size;
  const top    = unitTotals(rng, wt)[0];

  const kpi = (n,l)=>`<div class="ek"><div class="ek-n num">${n}</div><div class="ek-l">${esc(l)}</div></div>`;
  document.getElementById('emStats').innerHTML =
    kpi(rng.length, 'งานทั้งหมด') +
    kpi(days, 'วันที่ทำงาน') +
    kpi(days ? (rng.length/days).toFixed(1) : '0', 'งาน/วัน') +
    kpi(avg, 'เฉลี่ย นาที/งาน') +
    kpi(Math.round(totMin/60), 'ชม.รวม') +
    kpi(top ? `${top.n.toLocaleString('en-US')} ${esc(top.label)}` : '–', 'ผลงานหลัก (ส่วนของคนนี้)');

  // proportion breakdowns — which warehouses, which departments (scoped to range)
  const pct = n => rng.length ? Math.round(n/rng.length*100) : 0;
  const whRows = WH_KEYS
    .map(w=>({ label:WH_PLAIN[w], n:rng.filter(j=>j.warehouse===w).length, color:'var(--accent)' }))
    .filter(r=>r.n>0)
    .map(r=>({ ...r, disp:`${r.n} · ${pct(r.n)}%` }));
  const dCount = {};
  rng.forEach(j=>{ if (j.department) dCount[j.department] = (dCount[j.department]||0) + 1; });
  const deptRows = Object.entries(dCount).sort((a,b)=>b[1]-a[1])
    .map(([d,n])=>({ label:deptName(d), n, color:deptColor(d), disp:`${n} · ${pct(n)}%` }));
  hbars(document.getElementById('emByWh'), whRows);
  hbars(document.getElementById('emByDept'), deptRows);

  renderEmpTable();
}

// this person's share of one job's output, formatted with unit
function empJobShare(t, d, cw){
  if (!t) return '–';
  const nf = v => { v = num(v)/cw; return (v < 100 ? Math.round(v*10)/10 : Math.round(v)).toLocaleString('en-US'); };
  if (t.unit==='containers') return num(d.vehicles) ? `${nf(d.vehicles)} คัน` : `${nf(d.containers)} ตู้`;
  return `${nf(d.qty)} ${t.unitLabel||''}`.trim() || '–';
}

function renderEmpTable(){
  const box = document.getElementById('emTable');
  const set = empRangedJobs().filter(j => j.details && j.details.date);
  if (!set.length){ box.innerHTML = '<p class="c-empty">ไม่มีข้อมูลในช่วงนี้</p>'; return; }

  // รายวัน — one row per job, with its open/close time
  if (empPanel.tab === 'day'){
    const key = j => (j.details.date||'') + (j.details.start||'') + (j.id||'');
    const rows = [...set].sort((a,b)=>key(b).localeCompare(key(a))).slice(0,200);
    let lastD = null;
    box.innerHTML = `
      <table class="emp-tbl">
        <thead><tr><th>วันที่</th><th>งานที่ทำ</th><th>เปิด–ปิด</th><th>ผลลัพธ์</th><th>นาที</th></tr></thead>
        <tbody>${rows.map(j=>{
          const d = j.details, t = taskById(j.task_id);
          const show = d.date !== lastD; lastD = d.date;
          return `<tr class="${show?'et-first':''}">
            <td>${show ? esc(fmtThaiDate(d.date)) : ''}</td>
            <td class="et-task">${esc(t ? t.label : j.task_id)}</td>
            <td class="mono">${esc(formatTimeBkk(d.start))}–${esc(formatTimeBkk(d.end))}</td>
            <td class="mono">${esc(empJobShare(t, d, empCrew(j)))}</td>
            <td class="mono">${d.mins==null ? '–' : num(d.mins)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>`;
    return;
  }

  // รายเดือน / รายปี — aggregate by period × task type
  const perOf = empPanel.tab==='month' ? (d=>d.slice(0,7)) : (d=>d.slice(0,4));
  const g = new Map();
  set.forEach(j=>{
    const d = j.details, cw = empCrew(j);
    const period = perOf(d.date), k = period + '|' + j.task_id;
    const b = g.get(k) || { period, task_id:j.task_id, n:0, min:0, wm:0, qty:0, containers:0, vehicles:0 };
    b.n++;
    if (d.mins!=null){ b.min += num(d.mins); b.wm++; }
    b.qty += num(d.qty)/cw; b.containers += num(d.containers)/cw; b.vehicles += num(d.vehicles)/cw;
    g.set(k, b);
  });
  const rows = [...g.values()].sort((a,b)=> b.period.localeCompare(a.period) || b.n - a.n);

  const label = empPanel.tab==='month' ? 'เดือน' : 'ปี';
  const fmtP  = p => empPanel.tab==='month'
    ? `${TH_MONTHS[+p.slice(5,7)-1]} ${(+p.slice(0,4))+543}` : `${(+p)+543}`;
  const nf = n => (n < 100 ? Math.round(n*10)/10 : Math.round(n)).toLocaleString('en-US');
  const outStr = b => {
    const t = taskById(b.task_id);
    if (!t) return '–';
    if (t.unit==='containers') return b.vehicles ? `${nf(b.vehicles)} คัน` : `${nf(b.containers)} ตู้`;
    return `${nf(b.qty)} ${t.unitLabel||''}`.trim() || '–';
  };
  let lastP = null;
  box.innerHTML = `
    <table class="emp-tbl">
      <thead><tr><th>${label}</th><th>งานที่ทำ</th><th>จำนวน</th><th>ผลลัพธ์</th><th>นาทีรวม</th><th>เฉลี่ย นาที/งาน</th></tr></thead>
      <tbody>${rows.map(b=>{
        const t = taskById(b.task_id);
        const show = b.period !== lastP; lastP = b.period;
        return `<tr class="${show?'et-first':''}">
          <td>${show ? esc(fmtP(b.period)) : ''}</td>
          <td class="et-task">${esc(t ? t.label : (b.task_id||'–'))}</td>
          <td class="mono">${b.n}</td>
          <td class="mono">${esc(outStr(b))}</td>
          <td class="mono">${b.min.toLocaleString('en-US')}</td>
          <td class="mono">${b.wm ? Math.round(b.min/b.wm) : '–'}</td>
        </tr>`;
      }).join('')}</tbody>
    </table>`;
}

document.addEventListener('keydown', e=>{
  const m = document.getElementById('empModal');
  if (e.key === 'Escape' && m && !m.hidden){ closeEmpModal(); return; }
  const row = e.target.closest && e.target.closest('#employeesTable tbody tr[data-emp]');
  if (row && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); openEmpPanel(row.dataset.emp); }
});

// ตำแหน่ง dropdown: active positions "name (LVn)" + an "Admin" choice. `sel` is a
// position id (string/number) or 'ADMIN'; an inactive current position is kept so it displays.
function positionOptions(sel, withAdmin){
  const s = sel == null ? '' : String(sel);
  const list = positions.filter(x => x.active !== false || String(x.id) === s)
    .sort((a,b)=> (a.sort-b.sort) || (a.lv-b.lv));
  return list.map(x=>`<option value="${esc(x.id)}" ${String(x.id)===s?'selected':''}>${esc(x.name)} (LV${esc(x.lv)})${x.active===false?' · ปิด':''}</option>`).join('')
    + (withAdmin ? `<option value="ADMIN" ${s==='ADMIN'?'selected':''}>Admin</option>` : '');
}
function whOptions(sel){
  return WH_KEYS.map(w=>`<option value="${w}" ${sel===w?'selected':''}>${esc(WH_PLAIN[w])}</option>`).join('');
}
function deptOptions(wh, sel){
  const keys = deptKeysFor(wh);
  return keys.map(d=>`<option value="${esc(d)}" ${sel===d?'selected':''}>${esc(deptName(d, wh))}</option>`).join('');
}
// A SUPERVISOR / USER may cover more than one department (profiles.departments).
function userDepts(u){
  if (Array.isArray(u.departments) && u.departments.length) return u.departments;
  return u.department ? [u.department] : [];
}
function deptCheckboxes(selected, cls, disabled){
  const set = new Set(selected || []);
  return `<span class="dept-cb-row">` + deptKeysFor(null).map(d=>
    `<label class="dept-cb"><input type="checkbox" class="${cls}" value="${d}" ${set.has(d)?'checked':''} ${disabled?'disabled':''}> ${esc(deptName(d))}</label>`
  ).join('') + `</span>`;
}

// ---------- staff_scope: the (warehouse × department) grant grid ----------
function userScopePairs(uid){
  return scopes.filter(s=>s.profile_id===uid).map(s=>({ warehouse:s.warehouse, department:s.department }));
}
// Departments are per-warehouse now — a single dept×warehouse grid would imply
// a shared row set that no longer exists, so each warehouse gets its own
// checkbox column built from *its own* department list (คลังใครคลังมัน).
function scopeGridHTML(pairs, cls){
  const set = new Set((pairs||[]).map(p=>p.warehouse+':'+p.department));
  return `<div class="scope-grid-wh">` + WH_KEYS.map(w=>{
    const keys = deptKeysFor(w);
    const body = keys.length
      ? keys.map(d=>`<label class="dept-cb"><input type="checkbox" class="${cls}" data-wh="${w}" data-dept="${d}"${set.has(w+':'+d)?' checked':''}> ${esc(deptName(d, w))}</label>`).join('')
      : `<span class="td-sub">ยังไม่มีแผนก</span>`;
    return `<div class="scope-grid-col"><b>${esc(WH_PLAIN[w])}</b>${body}</div>`;
  }).join('') + `</div>`;
}
function readScopeGrid(root, cls){
  return [...root.querySelectorAll('.'+cls+':checked')].map(c=>({ warehouse:c.dataset.wh, department:c.dataset.dept }));
}
function scopeSummary(pairs){
  if (!pairs.length) return '<span class="td-sub">ยังไม่กำหนด</span>';
  return WH_KEYS.filter(w=>pairs.some(p=>p.warehouse===w)).map(w=>{
    const ds = deptKeysFor(w).filter(d=>pairs.some(p=>p.warehouse===w && p.department===d));
    return `<span class="scope-sum"><b>${esc(WH_PLAIN[w])}</b> ` + ds.map(d=>esc(deptName(d, w))).join(', ') + `</span>`;
  }).join(' ');
}
// desired vs current -> {add:[], del:[staff_scope rows]}
function diffScope(uid, desired){
  const cur = scopes.filter(s=>s.profile_id===uid);
  const want = new Set(desired.map(p=>p.warehouse+':'+p.department));
  const have = new Set(cur.map(s=>s.warehouse+':'+s.department));
  return {
    add: desired.filter(p=>!have.has(p.warehouse+':'+p.department)),
    del: cur.filter(s=>!want.has(s.warehouse+':'+s.department)),
  };
}
const APP_LABEL = { erp:'Skill Matrix', mobile:'มือถือ' };
function appCheckboxes(selected, cls, disabled){
  const set = new Set(selected || []);
  return `<span class="dept-cb-row">` + ['erp','mobile'].map(a=>
    `<label class="dept-cb"><input type="checkbox" class="${cls}" value="${a}" ${set.has(a)?'checked':''} ${disabled?'disabled':''}> ${APP_LABEL[a]}</label>`
  ).join('') + `</span>`;
}

// ---------- users view: filters + sorted table + detail modal ----------
let usersStatus = 'active', usersWh = 'ALL', usersDept = 'ALL', usersQ = '', usersModalId = null;
const userRank = u => isAdminP(u) ? 99 : lvOf(u);
const whOrd = w => { const i = WH_KEYS.indexOf(w); return i < 0 ? 99 : i; };
const userDeptName = u => u.department ? String(deptName(u.department, u.warehouse) || '') : '';

// Admin first, then LV5..LV1, then no position; within a level: คลัง A,B -> แผนก -> ชื่อ (Thai)
function sortedUsers(){
  return users.slice().sort((a,b)=>
    (userRank(b) - userRank(a))
    || (whOrd(a.warehouse) - whOrd(b.warehouse))
    || userDeptName(a).localeCompare(userDeptName(b), 'th')
    || String(a.full_name||'').localeCompare(String(b.full_name||''), 'th'));
}

function userSegHTML(items, cur, attr){
  return items.map(it=>`<button type="button" class="chip" ${attr}="${esc(it.k)}" aria-pressed="${it.k===cur}">${esc(it.label)} <span class="u-n">${it.n}</span></button>`).join('');
}

function userHomeText(u){
  if (isAdminP(u)) return 'ทุกคลัง · ทุกแผนก';
  return u.warehouse ? `${esc(WH_PLAIN[u.warehouse]||u.warehouse)} · ${u.department ? esc(deptName(u.department, u.warehouse)) : '–'}` : '–';
}
function userAppChips(u){
  const chips = allowedApps(u).map(a=>`<span class="u-chip">${a==='erp'?'ERP':esc(APP_LABEL[a]||a)}</span>`).join('');
  return chips + (Array.isArray(u.apps) && u.apps.length ? '' : ' <span class="td-sub">(ตามตำแหน่ง)</span>');
}
function userRoleCls(u){ const l = lvOf(u); return isAdminP(u) ? 'r-admin' : l >= 4 ? 'r-asst' : l >= 2 ? 'r-sup' : 'r-user'; }

function closeUserModal(){
  usersModalId = null;
  const ov = document.getElementById('userModal'); if (ov) ov.hidden = true;
  const b = document.getElementById('userModalBody'); if (b){ b.innerHTML = ''; b.removeAttribute('data-user-row'); }
}
function openUserModal(id){
  if (!canManageUsers()) return;
  usersModalId = id; renderUserModal();
}

function renderUserModal(){
  const ov = document.getElementById('userModal'), body = document.getElementById('userModalBody');
  if (!ov || !body) return;
  const u = usersModalId && canManageUsers() ? users.find(x=>x.id===usersModalId) : null;
  if (!u){ closeUserModal(); return; }
  const full = isUserAdminFull();
  const active = u.active !== false;
  const isSelf = currentUser && u.id === currentUser.id;
  const isAdm = isAdminP(u);
  const nm = u.full_name || '–';
  const pairs = userScopePairs(u.id);
  const effApps = allowedApps(u);
  const head = `
    <div class="u-mhead">
      <span class="emp-avatar uc-av" aria-hidden="true">${esc(nm.trim().slice(0,1))}</span>
      <div class="uc-title">
        <span class="uc-name">${esc(nm)}${isSelf ? ' <span class="u-self">บัญชีคุณ</span>' : ''}</span>
        <div class="uc-sub">${u.employee_code ? `<span class="u-code">${esc(u.employee_code)}</span>` : '<span class="td-sub">ยังไม่มีรหัสพนักงาน (เข้าสู่ระบบไม่ได้)</span>'}</div>
      </div>
      <span class="role-pill ${userRoleCls(u)}">${esc(posLabel(u))}</span>
      <span class="status-badge ${active?'approved':'rejected'}">${active?'ใช้งาน':'ปิดใช้งาน'}</span>
    </div>`;
  let inner;
  if (!full){
    inner = `${head}
      <div class="uc-fields">
        <div class="uc-field"><span class="uc-lbl">คลัง · แผนกหลัก</span><div>${userHomeText(u)}</div></div>
        <div class="uc-field"><span class="uc-lbl">สิทธิ์เสริม (คลัง×แผนก)</span><div>${scopeSummary(pairs)}</div></div>
        <div class="uc-field"><span class="uc-lbl">ระบบที่ใช้ได้</span><div>${userAppChips(u)}</div></div>
      </div>
      <div class="modal-actions"><button type="button" class="btn-sm" data-close-umodal>ปิด</button></div>`;
  } else {
    const scopeCell = `<span class="td-sub" data-scope-admin ${isAdm?'':'hidden'}>ทุกคลัง · ทุกแผนก</span><div data-scope-grid ${isAdm?'hidden':''}>${scopeGridHTML(pairs, 'u-scope-cb')}</div>`;
    inner = `${head}
      <div class="uc-fields">
        <div class="uc-field">
          <span class="uc-lbl">ตำแหน่ง</span>
          <select class="mini-select" data-u-pos ${isSelf?'disabled title="เปลี่ยนตำแหน่งตัวเองไม่ได้"':''}>${positionOptions(isAdm ? 'ADMIN' : u.position_id, true)}</select>
        </div>
        <div class="uc-field" data-home-block ${isAdm?'hidden':''}>
          <span class="uc-lbl">คลังหลัก</span>
          <select class="mini-select" data-u-wh>${whOptions(u.warehouse)}</select>
        </div>
        <div class="uc-field" data-home-block ${isAdm?'hidden':''}>
          <span class="uc-lbl">แผนกหลัก</span>
          <select class="mini-select" data-u-dept>${deptOptions(u.warehouse || WH_KEYS[0], u.department)}</select>
        </div>
        <div class="uc-field" style="grid-column:1/-1;">
          <span class="uc-lbl">สิทธิ์เสริม (คลัง×แผนก) · ไม่บังคับ</span>
          <div class="scope-cell">${scopeCell}</div>
        </div>
        <div class="uc-field">
          <span class="uc-lbl">ระบบที่ใช้ได้</span>
          ${appCheckboxes(effApps, 'u-app-cb')}
        </div>
        <div class="uc-field">
          <span class="uc-lbl">รหัสพนักงาน</span>
          <input type="text" class="code-input" data-u-code value="${esc(u.employee_code||'')}" placeholder="รหัส" readonly title="รหัสพนักงานแก้ไม่ได้ (ใช้เป็นชื่อเข้าสู่ระบบ)">
        </div>
      </div>
      <div class="uc-btns">
        <button type="button" class="mini-btn approve" data-save-user="${esc(u.id)}">บันทึก</button>
        <button type="button" class="mini-btn" data-reset-pass="${esc(u.id)}">รีเซ็ตรหัส</button>
        ${isSelf ? '' : `<button type="button" class="mini-btn" data-toggle-user="${esc(u.id)}" data-next-active="${active?'false':'true'}">${active?'ปิดใช้งาน':'เปิดใช้งาน'}</button>`}
        ${!isSelf && !isAdm ? `<button type="button" class="mini-btn reject" data-del-user="${esc(u.id)}">ลบถาวร</button>` : ''}
        <span class="u-spacer"></span>
        <button type="button" class="btn-sm" data-close-umodal>ปิด</button>
      </div>`;
  }
  const keepScroll = body.scrollTop;
  body.setAttribute('data-user-row', u.id);
  body.innerHTML = inner;
  body.scrollTop = keepScroll;
  ov.hidden = false;
}

function renderUsersTable(){
  const wrap = document.getElementById('usersList');
  if (!wrap) return;
  if (!canManageUsers()){ wrap.innerHTML = ''; closeUserModal(); return; }
  const full = isUserAdminFull();          // ADMIN = full toolset; LV4+ = read-only
  const bar = document.getElementById('userAdminBar');
  if (bar) bar.hidden = true;
  const hb = document.getElementById('usersHeadBtns'); if (hb) hb.hidden = !full;
  const pb = document.getElementById('openPosBtn'); if (pb) pb.hidden = !isUserAdminFull();
  const note = document.getElementById('usersViewNote');
  if (note) note.textContent = full
    ? 'เพิ่มบัญชี / แก้สิทธิ์-แผนก-รหัสพนักงาน / ปิดใช้งาน หรือ ลบถาวรได้จากที่นี่ · บัญชีที่มีประวัติงานลบถาวรไม่ได้ ให้ปิดใช้งานแทน'
    : 'LV4 ขึ้นไป — อ่านอย่างเดียว · เห็นเฉพาะบัญชีในคลังที่ได้รับมอบหมาย (แก้ไขไม่ได้ · ติดต่อผู้ดูแลระบบ)';
  const nuPos = document.getElementById('nuPos');
  if (full && nuPos){
    // positions can change (ตำแหน่ง & LV view) — rebuild options, keep the pick
    const keep = nuPos.value;
    nuPos.innerHTML = positionOptions(keep || (positions.find(x=>x.active!==false) || {}).id, true);
    const nuWh = document.getElementById('nuWh');
    if (!nuWh.options.length){
      nuWh.innerHTML = whOptions(WH_KEYS[0]);
      document.getElementById('nuDept').innerHTML = deptOptions(nuWh.value);
    }
    const grid = document.getElementById('nuScopeGrid');
    if (grid && !grid.innerHTML) grid.innerHTML = scopeGridHTML([], 'nu-scope-cb');
    const acbs = document.getElementById('nuAppCbs');
    if (acbs && !acbs.innerHTML) acbs.innerHTML = ['erp','mobile'].map(a=>
      `<label class="dept-cb"><input type="checkbox" class="nu-app-cb" value="${a}"> ${APP_LABEL[a]}</label>`).join('');
    syncNewUserAdmin();
  }

  const base = users.filter(u=> full || !isAdminP(u));   // non-admin never sees ADMIN rows (RLS also enforces)
  const whs = seesAllWh() ? WH_KEYS.slice() : myWhList();
  if (usersWh !== 'ALL' && !whs.includes(usersWh)) usersWh = 'ALL';
  if (usersWh === 'ALL' || !deptKeysFor(usersWh).includes(usersDept)) usersDept = 'ALL';
  const q = usersQ;
  const mq = u => !q || (u.full_name||'').toLowerCase().includes(q) || (u.employee_code||'').toLowerCase().includes(q);
  const ms = u => usersStatus === 'all' || (usersStatus === 'active') === (u.active !== false);
  const mw = u => usersWh === 'ALL' || u.warehouse === usersWh;
  const md = u => usersDept === 'ALL' || u.department === usersDept;

  const cnt = f => base.filter(f).length;
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  set('usersStatusTabs', userSegHTML([
    { k:'active', label:'ใช้งาน',  n: cnt(u=>mq(u)&&mw(u)&&md(u)&&u.active!==false) },
    { k:'off',    label:'ปิดแล้ว', n: cnt(u=>mq(u)&&mw(u)&&md(u)&&u.active===false) },
    { k:'all',    label:'ทั้งหมด', n: cnt(u=>mq(u)&&mw(u)&&md(u)) },
  ], usersStatus, 'data-ustatus'));
  set('usersWhTabs', userSegHTML(
    [{ k:'ALL', label:'ทุกคลัง', n: cnt(u=>mq(u)&&ms(u)) }]
      .concat(whs.map(w=>({ k:w, label:WH_PLAIN[w]||w, n: cnt(u=>mq(u)&&ms(u)&&u.warehouse===w) }))),
    usersWh, 'data-uwh'));
  const dEl = document.getElementById('usersDeptTabs');
  if (dEl){
    dEl.hidden = usersWh === 'ALL';
    dEl.innerHTML = usersWh === 'ALL' ? '' : userSegHTML(
      [{ k:'ALL', label:'ทุกแผนก', n: cnt(u=>mq(u)&&ms(u)&&u.warehouse===usersWh) }]
        .concat(deptKeysFor(usersWh).map(d=>({ k:d, label:deptName(d, usersWh), n: cnt(u=>mq(u)&&ms(u)&&u.warehouse===usersWh&&u.department===d) }))),
      usersDept, 'data-udept');
  }

  const list = sortedUsers().filter(u=> (full || !isAdminP(u)) && mq(u) && ms(u) && mw(u) && md(u));
  if (!list.length){
    wrap.innerHTML = `<tr><td colspan="6" class="empty-note">ไม่พบผู้ใช้ตามตัวกรอง</td></tr>`;
  } else {
    const grp = u => isAdminP(u) ? 'Admin' : lvOf(u) > 0 ? 'LV' + lvOf(u) : 'ไม่มีตำแหน่ง';
    const gCount = new Map(); list.forEach(u=>{ const g = grp(u); gCount.set(g, (gCount.get(g)||0) + 1); });
    let lastG = null;
    wrap.innerHTML = list.map(u=>{
      const g = grp(u);
      const gRow = g !== lastG ? `<tr class="u-group"><td colspan="6">${esc(g)} <span class="u-n">${gCount.get(g)}</span></td></tr>` : '';
      lastG = g;
      const active = u.active !== false;
      const isSelf = currentUser && u.id === currentUser.id;
      const nm = u.full_name || '–';
      return gRow + `<tr class="u-row ${active?'':'row-inactive'}" data-open-user="${esc(u.id)}" tabindex="0">
        <td><div class="u-name"><span class="emp-avatar uc-av" aria-hidden="true">${esc(nm.trim().slice(0,1))}</span>
          <div><b>${esc(nm)}</b>${isSelf ? ' <span class="u-self">บัญชีคุณ</span>' : ''}
          <div class="u-code">${u.employee_code ? esc(u.employee_code) : '<span class="td-sub">ยังไม่มีรหัส</span>'}</div></div></div></td>
        <td><span class="role-pill ${userRoleCls(u)}">${esc(posLabel(u))}</span></td>
        <td>${userHomeText(u)}</td>
        <td>${userAppChips(u)}</td>
        <td><span class="status-badge ${active?'approved':'rejected'}">${active?'ใช้งาน':'ปิดใช้งาน'}</span></td>
        <td class="u-manage">จัดการ ›</td>
      </tr>`;
    }).join('');
  }
  renderUserModal();   // keep an open detail modal in sync after save / toggle / delete
}

async function saveUserRow(userId){
  if (!isUserAdminFull()) return;   // ASSISTANT view is read-only
  const row = document.querySelector(`[data-user-row="${userId}"]`);
  if (!row) return;
  const posVal = row.querySelector('[data-u-pos]').value;
  const wasAdmin = isAdminP(users.find(x=>x.id===userId));
  const toAdmin = posVal === 'ADMIN';
  const upd = {};
  let desiredScope = [];
  if (toAdmin){
    // Admin: no home / position; extra scope irrelevant
    if (!wasAdmin) upd.role = 'ADMIN';
    upd.position_id = null;
  } else {
    const position_id = Number(posVal);
    const warehouse = row.querySelector('[data-u-wh]').value;
    const department = row.querySelector('[data-u-dept]').value;
    if (!position_id || !positions.some(x=>x.id===position_id)){ toast('เลือกตำแหน่ง'); return; }
    if (!WH_KEYS.includes(warehouse) || !department){ toast('ต้องเลือกตำแหน่ง + คลังหลัก + แผนกหลัก'); return; }
    desiredScope = readScopeGrid(row, 'u-scope-cb');
    Object.assign(upd, { position_id, warehouse, department, departments: [department] });
    // role of a non-admin is synced from the position by a DB trigger; only
    // demoting a former ADMIN needs a role value (placeholder, trigger rewrites it)
    if (wasAdmin) upd.role = 'USER';
  }

  const appsChecked = [...row.querySelectorAll('.u-app-cb:checked')].map(c=>c.value);
  if (!appsChecked.length){ toast('เลือกระบบที่ใช้ได้อย่างน้อย 1 ระบบ (Skill Matrix / มือถือ)'); return; }
  upd.apps = appsChecked;

  const btn = row.querySelector('[data-save-user]');
  const label = btn.textContent; btn.textContent = '...'; btn.disabled = true;
  try{
    const { error } = await sb.from('profiles').update(upd).eq('id', userId);
    if (error) throw error;
    // staff_scope diff — ADMIN / USER end up with desiredScope = [] -> all rows removed
    const { add, del } = diffScope(userId, desiredScope);
    if (del.length){
      const { error: dErr } = await sb.from('staff_scope').delete().in('id', del.map(s=>s.id));
      if (dErr) throw dErr;
    }
    if (add.length){
      const { error: aErr } = await sb.from('staff_scope').insert(
        add.map(p=>({ profile_id: userId, warehouse: p.warehouse, department: p.department, created_by: currentUser.id })));
      if (aErr) throw aErr;
    }
    await Promise.all([refreshUsers(), refreshScopes()]); renderUsersTable();
    toast('บันทึกแล้ว', 'ok');
  }catch(err){
    toast('บันทึกไม่สำเร็จ: ' + mapDbError(err));
    btn.textContent = label; btn.disabled = false;
  }
}

async function toggleUserActive(userId, next){
  if (!isUserAdminFull()) return;   // ASSISTANT view is read-only
  if (currentUser && userId === currentUser.id){ toast('ปิดใช้งานบัญชีตัวเองไม่ได้'); return; }
  if (!next){
    const go = await confirmModal('ปิดใช้งานบัญชีนี้? ผู้ใช้จะเข้าสู่ระบบไม่ได้ (ข้อมูลงานยังอยู่ครบ)', { danger:true, yes:'ปิดใช้งาน' });
    if (!go) return;
  }
  try{
    const { error } = await sb.from('profiles').update({ active: next }).eq('id', userId);
    if (error) throw error;
    await refreshUsers(); renderUsersTable();
  }catch(err){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(err)); }
}

function resetUserPassword(userId){
  if (!isUserAdminFull()) return;
  const u = users.find(x=>x.id===userId);
  const name = (u && u.full_name) || 'ผู้ใช้นี้';
  askNewPassword(`ตั้งรหัสผ่านใหม่: ${name}`, async (pw)=>{
    try{
      const { data: { session } } = await sb.auth.getSession();
      const res = await fetch(ADMIN_USERS_FN, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + session.access_token,
          'apikey': SUPABASE_ANON_KEY,
        },
        body: JSON.stringify({ action: 'set-password', user_id: userId, password: pw }),
      });
      const out = await res.json().catch(()=>({}));
      if (!res.ok || out.error) return (out.error || ('HTTP ' + res.status));
      return null;
    }catch(err){ return 'รีเซ็ตรหัสไม่สำเร็จ: ' + (err.message || err); }
  });
}

async function deleteUserAccount(userId){
  if (!isUserAdminFull()) return;
  if (currentUser && userId === currentUser.id){ toast('ลบบัญชีตัวเองไม่ได้'); return; }
  const u = users.find(x=>x.id===userId);
  const name = (u && u.full_name) || 'บัญชีนี้';
  const go = await confirmModal(
    `ลบบัญชี "${name}" ถาวร?\nลบทั้งบัญชีเข้าระบบ + โปรไฟล์ + ขอบเขตสิทธิ์ · กู้คืนไม่ได้\nถ้าบัญชีเคยเปิดงาน ระบบจะไม่ลบให้ — ใช้ "ปิดใช้งาน" แทน`,
    { danger:true, yes:'ลบถาวร' });
  if (!go) return;
  try{
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch(ADMIN_USERS_FN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token,
        'apikey': SUPABASE_ANON_KEY,
      },
      body: JSON.stringify({ action: 'delete', user_id: userId }),
    });
    const out = await res.json().catch(()=>({}));
    if (!res.ok || out.error) throw new Error(out.error || ('HTTP ' + res.status));
    await Promise.all([refreshUsers(), refreshScopes()]); renderUsersTable();
    toast('ลบบัญชีแล้ว', 'ok');
  }catch(err){ toast('ลบไม่สำเร็จ: ' + (err.message || err)); }
}

// random temp password (no look-alike chars), shown once in the create-form hint
let generatedPw = '';
function genTempPassword(){
  const abc = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const buf = new Uint32Array(10); crypto.getRandomValues(buf);
  return Array.from(buf, n => abc[n % abc.length]).join('');
}

async function createUserFromForm(){
  if (!isUserAdminFull()) return;
  const hint = document.getElementById('addUserHint');
  const employee_code = normalizeEmpCode(document.getElementById('nuCode').value);
  const rawCode = document.getElementById('nuCode').value.trim();
  const full_name = document.getElementById('nuName').value.trim();
  const password = document.getElementById('nuPass').value;
  const posVal = document.getElementById('nuPos').value;
  const isAdmNew = posVal === 'ADMIN';
  const warehouse = document.getElementById('nuWh').value;
  const department = document.getElementById('nuDept').value;
  const scope = isAdmNew ? [] : readScopeGrid(document.getElementById('nuScopeGrid'), 'nu-scope-cb');
  const apps = [...document.querySelectorAll('#nuAppCbs .nu-app-cb:checked')].map(c=>c.value);
  if (!rawCode || !full_name || !password){ hint.textContent = 'กรอก รหัสพนักงาน / ชื่อ / รหัสผ่าน ให้ครบ'; return; }
  if (!employee_code){ hint.textContent = 'รูปแบบรหัสพนักงานไม่ถูกต้อง (ตัวอักษร/ตัวเลข/ขีด 3-20 ตัว)'; return; }
  if (password.length < 8){ hint.textContent = 'รหัสผ่านต้องอย่างน้อย 8 ตัว'; return; }
  const position_id = Number(posVal);
  if (!isAdmNew && !positions.some(x=>x.id===position_id && x.active!==false)){ hint.textContent = 'เลือกตำแหน่ง'; return; }
  if (!isAdmNew && (!WH_KEYS.includes(warehouse) || !department)){ hint.textContent = 'ต้องเลือกตำแหน่ง + คลังหลัก + แผนกหลัก'; return; }
  const payload = isAdmNew
    ? { action: 'create', employee_code, password, full_name, role: 'ADMIN', scope: [], apps }
    : { action: 'create', employee_code, password, full_name, role: 'USER', position_id, warehouse, department, departments: [department], scope, apps };
  hint.textContent = 'กำลังสร้างบัญชี...';
  try{
    const { data: { session } } = await sb.auth.getSession();
    const res = await fetch(ADMIN_USERS_FN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + session.access_token,
        'apikey': SUPABASE_ANON_KEY,
      },
      body: JSON.stringify(payload),
    });
    const out = await res.json().catch(()=>({}));
    if (!res.ok || out.error) throw new Error(out.error || ('HTTP ' + res.status));
    hint.textContent = `สร้างบัญชีรหัส ${employee_code} แล้ว` + (generatedPw && generatedPw === password ? ` — รหัสผ่านชั่วคราว: ${password} (แจ้งผู้ใช้ตอนนี้ จะไม่แสดงอีก)` : '');
    ['nuCode','nuName','nuPass'].forEach(id=>{ document.getElementById(id).value = ''; });
    document.querySelectorAll('#nuScopeGrid .nu-scope-cb:checked, #nuAppCbs .nu-app-cb:checked').forEach(c=>{ c.checked = false; });
    await Promise.all([refreshUsers(), refreshScopes()]); renderUsersTable();
    generatedPw = '';
    // keep the message (it may hold the one-time temp password) until the next form edit
  }catch(err){ hint.textContent = 'ไม่สำเร็จ: ' + err.message; }
}

// ---------- bulk create: one line per account, one shared initial password ----------
function openBulkModal(){
  if (!isUserAdminFull()) return;
  // dropdowns = defaults for lines that omit the position / คลัง / แผนก column
  const pos = document.getElementById('buPos');
  pos.innerHTML = positionOptions(pos.value || (positions.find(x=>x.active!==false) || {}).id, true);
  const bw = document.getElementById('buWh');
  if (!bw.options.length){
    bw.innerHTML = whOptions(WH_KEYS[0]);
    document.getElementById('buDept').innerHTML = deptOptions(bw.value);
    document.getElementById('buAppCbs').innerHTML = ['erp','mobile'].map(a=>
      `<label class="dept-cb"><input type="checkbox" class="bu-app-cb" value="${a}"> ${APP_LABEL[a]}</label>`).join('');
  }
  document.getElementById('buScopeGrid').innerHTML = scopeGridHTML([], 'bu-scope-cb');
  document.getElementById('buHint').textContent = '';
  document.getElementById('buResults').textContent = '';
  document.getElementById('buSubmit').disabled = false;
  document.getElementById('bulkModal').hidden = false;
}

async function bulkCreateUsers(){
  if (!isUserAdminFull()) return;
  const hint = document.getElementById('buHint');
  const out = document.getElementById('buResults');
  const btn = document.getElementById('buSubmit');
  const password = document.getElementById('buPass').value;
  const defPos = document.getElementById('buPos').value;
  const defWh = document.getElementById('buWh').value;
  const defDept = document.getElementById('buDept').value;
  const scope = readScopeGrid(document.getElementById('buScopeGrid'), 'bu-scope-cb');
  const apps = [...document.querySelectorAll('#buAppCbs .bu-app-cb:checked')].map(c=>c.value);
  const lines = document.getElementById('buLines').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if (!lines.length){ hint.textContent = 'ใส่รายชื่ออย่างน้อย 1 บรรทัด'; return; }
  if (password.length < 8){ hint.textContent = 'รหัสผ่านต้องอย่างน้อย 8 ตัว'; return; }
  const lc = s => String(s||'').trim().toLowerCase();
  const posByName = n => positions.find(x=>x.active!==false && lc(x.name)===lc(n));
  const whByText = t => WH_KEYS.find(w=>lc(w)===lc(t) || lc(WH_PLAIN[w])===lc(t));
  const deptByText = (wh, t) => deptKeysFor(wh).find(d=>lc(d)===lc(t) || lc(deptName(d, wh))===lc(t));
  btn.disabled = true; out.textContent = '';
  let ok = 0, bad = 0;
  const addLine = (good, text)=>{ out.textContent += (good ? '✓ ' : '✗ ') + text + '\n'; };
  try{
    const { data: { session } } = await sb.auth.getSession();
    for (let i = 0; i < lines.length; i++){
      hint.textContent = `กำลังสร้าง ${i+1}/${lines.length}...`;
      // "รหัส ชื่อ-นามสกุล | ตำแหน่ง | คลัง | แผนก" (separator | , or tab; last 3 optional)
      const cols = lines[i].split(/\s*[|\t,]\s*/);
      const m = cols[0].match(/^(\S+)\s+(.+)$/);
      const employee_code = m ? normalizeEmpCode(m[1]) : '';
      const full_name = m ? m[2].trim() : '';
      if (!m){ bad++; addLine(false, `${lines[i]} — ต้องมีรหัสและชื่อ`); continue; }
      if (!employee_code){ bad++; addLine(false, `${m[1]} — รูปแบบรหัสพนักงานไม่ถูกต้อง`); continue; }
      let body;
      if (!cols[1] && defPos === 'ADMIN'){
        body = { action: 'create', employee_code, password, full_name, role: 'ADMIN', scope: [], apps };
      } else {
        const px = cols[1] ? posByName(cols[1]) : positions.find(x=>x.id===Number(defPos));
        if (!px){ bad++; addLine(false, `${employee_code} ${full_name} — ไม่พบตำแหน่ง "${cols[1]||defPos}"`); continue; }
        const wh = cols[2] ? whByText(cols[2]) : defWh;
        if (!wh){ bad++; addLine(false, `${employee_code} ${full_name} — คลัง "${cols[2]}" ไม่ถูกต้อง (A/B)`); continue; }
        const dp = cols[3] ? deptByText(wh, cols[3]) : (deptKeysFor(wh).includes(defDept) ? defDept : null);
        if (!dp){ bad++; addLine(false, `${employee_code} ${full_name} — ไม่พบแผนก "${cols[3]||defDept}" ในคลัง ${wh}`); continue; }
        body = { action: 'create', employee_code, password, full_name, role: 'USER', position_id: px.id, warehouse: wh, department: dp, departments: [dp], scope, apps };
      }
      try{
        const res = await fetch(ADMIN_USERS_FN, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + session.access_token,
            'apikey': SUPABASE_ANON_KEY,
          },
          body: JSON.stringify(body),
        });
        const r =await res.json().catch(()=>({}));
        if (!res.ok || r.error) throw new Error(r.error || ('HTTP ' + res.status));
        ok++; addLine(true, `${employee_code} ${full_name}`);
      }catch(err){ bad++; addLine(false, `${employee_code} ${full_name} — ${err.message || err}`); }
    }
  }catch(err){ hint.textContent = 'ไม่สำเร็จ: ' + (err.message || err); btn.disabled = false; return; }
  hint.textContent = `เสร็จ: สำเร็จ ${ok} · ไม่สำเร็จ ${bad}`;
  btn.disabled = false;
  await Promise.all([refreshUsers(), refreshScopes()]); renderUsersTable();
}

// ---------- view state: loading skeleton / load-error card ----------
function isFiltered(){ return dateRange!=='all' || deptFilter!=='ALL' || whFilter!=='ALL' || !!searchTerm; }

function clearFilters(){
  dateRange = 'all'; deptFilter = 'ALL'; whFilter = 'ALL'; searchTerm = ''; dateFrom = dateTo = null;
  const s = document.getElementById('searchInput'); if (s) s.value = '';
  document.querySelectorAll('#rangeChips .chip').forEach(c=>c.setAttribute('aria-pressed', c.dataset.range==='all'));
  const dp = document.getElementById('datePop'); if (dp) dp.hidden = true;
  syncDatePick();
  renderWhChips();   // resets whFilter to a valid value for this user
  buildDeptChips();
  render();
}

function skeletonHTML(){
  const b = n => Array(n).fill('<div class="sk sk-row"></div>').join('');
  if (activeView==='dashboard')
    return `<div class="sk sk-strip"></div>
      <div class="sk-cards"><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div><div class="sk sk-card"></div></div>
      <div class="sk sk-chart"></div>${b(4)}`;
  if (activeView==='queue')
    return `<div class="sk sk-qcard"></div><div class="sk sk-qcard"></div><div class="sk sk-qcard"></div>`;
  return b(7);
}

function showViewState(kind){
  const vs = document.getElementById('viewState');
  document.querySelector('.main').classList.toggle('has-state', !!kind);
  if (!kind){ vs.hidden = true; vs.innerHTML = ''; return; }
  vs.hidden = false;
  vs.innerHTML = kind==='error'
    ? `<div class="state-card">
         <div class="state-ic">!</div>
         <div class="state-title">โหลดข้อมูลไม่สำเร็จ</div>
         <div class="state-sub">${esc(loadError || 'เชื่อมต่อฐานข้อมูลไม่ได้')}</div>
         <button type="button" class="btn-sm primary" id="retryBtn">ลองใหม่</button>
       </div>`
    : skeletonHTML();
}

// ---------- in-ERP job recording (same jobs/tasks/task_groups model as mobile) ----------
const REC = { date:todayISO(), wh:'', dept:'', step:1, group:'', task:null, unit:'', crew:new Set(), people:[], eligible:null, groups:[], tasks:[], crewWhTab:null, form:{}, busy:false, pending:null };
const recAllowedPairs = () => {
  if (!profile) return [];
  const out=[];
  if (isAdminP(profile)) WH_KEYS.forEach(w=>deptKeysFor(w).forEach(d=>out.push({warehouse:w,department:d})));
  else {
    const lv=lvOf(profile), home=profile.warehouse;
    if (lv>=1 && lv<=3){
      if (home && profile.department) out.push({warehouse:home,department:profile.department});
    } else if (lv>=4){
      (scopes||[]).filter(s=>s.profile_id===currentUser.id).forEach(s=>out.push({warehouse:s.warehouse,department:s.department}));
    }
  }
  return [...new Map(out.map(p=>[p.warehouse+'|'+p.department,p])).values()];
};
function renderRecordFilters(){
  const pairs=recAllowedPairs(), whs=[...new Set(pairs.map(p=>p.warehouse))];
  const targetPair=deptFilter!=='ALL' ? pairs.find(p=>(whFilter==='ALL'||p.warehouse===whFilter)&&p.department===deptFilter) : null;
  const targetWh=targetPair?.warehouse || (whFilter==='ALL'?(whs[0]||''):whFilter);
  const candidates=pairs.filter(p=>p.warehouse===targetWh);
  REC.wh=targetWh;
  if(!candidates.some(p=>p.department===REC.dept)) REC.dept=(deptFilter!=='ALL'&&candidates.some(p=>p.department===deptFilter)?deptFilter:candidates[0]?.department)||'';
}
function renderRecordPage(){
  renderRecordFilters();
  const hasScope=recAllowedPairs().length>0;
  const addBtn=document.getElementById('recordAddBtn'); if(addBtn) addBtn.disabled=!hasScope;
  const rows=hasScope ? filteredJobs().filter(j=>recAllowedPairs().some(p=>p.warehouse===j.warehouse&&p.department===j.department))
    .sort((a,b)=>String(b.details?.date||'').localeCompare(String(a.details?.date||''))||String(b.details?.start||'').localeCompare(String(a.details?.start||''))) : [];
  const emptyMsg=hasScope
    ? 'ยังไม่มีงานในช่วงที่เลือก'
    : 'ยังไม่ได้รับสิทธิ์คลัง/แผนก (staff_scope) — ติดต่อแอดมินเพื่อกำหนดสิทธิ์ก่อนบันทึกงาน';
  const body=document.getElementById('recordRows');
  body.innerHTML=rows.map(j=>{const t=taskById(j.task_id),d=j.details||{};return `<tr><td>${esc(formatTimeBkk(d.start))}–${esc(formatTimeBkk(d.end))}</td><td>${esc(WH_PLAIN[j.warehouse]||j.warehouse)} · ${esc(deptName(j.department,j.warehouse))}</td><td>${esc(t?t.label:j.task_id)}</td><td>${esc(d.qty??'–')} ${esc(d.unitLabel||(t&&t.unitLabel)||'')}</td><td>${esc((j.crew||[]).join(', ')||'–')}</td><td>${esc(j.employee_name||'–')}</td></tr>`;}).join('')||`<tr><td colspan="6" class="empty">${emptyMsg}</td></tr>`;
  document.getElementById('recordCount').textContent=`${rows.length} รายการ · ${rangeLabel()} · ${whFilter==='ALL'?'ทั้งหมด':esc(WH_PLAIN[whFilter]||whFilter)} · ${deptFilter==='ALL'?'ทุกแผนก':esc(deptName(deptFilter,whFilter==='ALL'?undefined:whFilter))}`;
}
function recModal(){return document.getElementById('recordWizard');}
function closeRecordWizard(){const m=recModal();if(m)m.remove();}
function renderRecordCrewChoices(){
  const modal=recModal(), box=modal&&modal.querySelector('.record-people'), search=modal&&modal.querySelector('#recPeopleSearch');
  if(!box||REC.eligible!=='ok')return;
  const tab=REC.crewWhTab||REC.wh, q=String(REC.form.search||'').trim().toLowerCase();
  const tabs=document.createElement('div');tabs.className='record-crew-tabs';tabs.setAttribute('role','group');tabs.setAttribute('aria-label','เลือกคลังพนักงาน');
  tabs.innerHTML=WH_KEYS.map(w=>{
    const count=REC.people.filter(p=>REC.crew.has(String(p.id))&&(p.warehouse||REC.wh)===w).length;
    return `<button type="button" class="record-crew-tab ${tab===w?'active':''}" data-rec-wh="${esc(w)}" aria-pressed="${tab===w}">${esc(WH_PLAIN[w])}${w===REC.wh?'':' (มาช่วย)'}${count?` · ${count}`:''}</button>`;
  }).join('');
  const inTab=p=>(p.warehouse||REC.wh)===tab, match=p=>!q||String(p.name).toLowerCase().includes(q), isHome=p=>tab===REC.wh&&p.department===REC.dept;
  const byName=(a,b)=>String(a.name).localeCompare(String(b.name),'th');
  const home=REC.people.filter(p=>inTab(p)&&isHome(p)&&match(p)).sort(byName);
  const rest=REC.people.filter(p=>inTab(p)&&!isHome(p)&&match(p)).sort(byName);
  const otherDepts=[...new Set(rest.map(p=>p.department||''))].sort((a,b)=>String(a).localeCompare(String(b),'th'));
  const item=p=>`<label class="record-crew-person"><input type="checkbox" data-rec-person="${esc(p.id)}" ${REC.crew.has(String(p.id))?'checked':''}><span><b>${esc(p.name)}</b><small>${esc(p.department||'')} · ${(()=>{const n=(jobs||[]).filter(j=>j.task_id===REC.task?.id&&(j.crew||[]).includes(p.name)).length;return n?`ทำงานนี้ ${n} ครั้ง`:'ยังไม่เคยทำงานนี้';})()}</small></span></label>`;
  box.innerHTML=(home.length?home.map(item).join(''):'')+otherDepts.map(dept=>`<p class="record-crew-other">มาช่วย · ${esc(deptName(dept,tab)||dept||'ไม่ระบุแผนก')}</p>${rest.filter(p=>(p.department||'')===dept).map(item).join('')}`).join('')||`<p class="record-empty">${q?'ไม่พบชื่อที่ค้นหา':`ไม่มีรายชื่อใน${esc(WH_PLAIN[tab]||tab)}`}</p>`;
  if(search)search.closest('.record-field').before(tabs);
}
function showRecordWizard(step){
  const current=recModal();
  if(step===4&&current?.querySelector('#recDate')) REC.form={qty:current.querySelector('#recQty')?.value,date:current.querySelector('#recDate')?.value,start:current.querySelector('#recStart')?.value,end:current.querySelector('#recEnd')?.value,search:current.querySelector('#recPeopleSearch')?.value||''};
  REC.step=step;
  let m=recModal(); if(!m){m=document.createElement('div');m.id='recordWizard';m.className='record-overlay';document.body.appendChild(m);}
  const selectedGroup=REC.group||'เลือกกลุ่มงาน';
  const taskGroups=[...new Set(REC.tasks.map(t=>String(t.task_group||'ทั่วไป').trim()).filter(Boolean))];
  const groups=[...new Set([...REC.groups.map(g=>g.name),...taskGroups])];
  let content='';
  if(step===1) content=`<h2>เลือกกลุ่มงาน</h2><p class="record-summary">คลัง ${esc(WH_PLAIN[REC.wh]||REC.wh)} · ${esc(deptName(REC.dept,REC.wh))}</p><div class="record-options">${groups.map(g=>`<button type="button" data-rec-group="${esc(g)}" class="record-option ${REC.group===g?'selected':''}">${esc(g)}</button>`).join('')||'<p>ยังไม่มีกลุ่มงาน</p>'}</div><form id="recGroupForm" class="record-create"><input name="name" maxlength="80" placeholder="ชื่อกลุ่มงานใหม่" required><button class="btn-sm" type="submit">＋ สร้างกลุ่มงานใหม่</button></form><p id="recCreateError" class="record-error" role="alert"></p>`;
  if(step===2) content=`<h2>เลือกชนิดงาน</h2><p class="record-summary">${esc(selectedGroup)}</p><div class="record-options">${REC.tasks.filter(t=>(String(t.task_group||'').trim()||'ทั่วไป')===REC.group).map(t=>`<button type="button" data-rec-task="${esc(t.id)}" class="record-option ${REC.task&&REC.task.id===t.id?'selected':''}"><b>${esc(t.name)}</b><small>${esc(t.unit_label||'จำนวน')}${t.fixed_qty?` · ล็อก ${esc(t.fixed_qty)}`:''}</small></button>`).join('')||'<p>ยังไม่มีชนิดงานในกลุ่มนี้</p>'}</div><form id="recTaskForm" class="record-create"><input name="name" maxlength="100" placeholder="ชื่อชนิดงานใหม่" required><input name="unit" maxlength="30" placeholder="หน่วยนับ เช่น ชิ้น / คัน" required><button class="btn-sm" type="submit">＋ สร้างชนิดงาน</button></form><p id="recCreateError" class="record-error" role="alert"></p>`;
  if(step===3) content=`<h2>หน่วยนับ</h2><p class="record-summary">${esc(REC.task?.name||'')} · ${esc(REC.group)}</p><div class="record-options record-unit-options">${[...new Set([REC.task?.unit_label,...REC.tasks.map(t=>t.unit_label),'\u0e04\u0e31\u0e19','\u0e0a\u0e34\u0e49\u0e19','\u0e01\u0e25\u0e48\u0e2d\u0e07','\u0e15\u0e39\u0e49','\u0e08\u0e33\u0e19\u0e27\u0e19'])].filter(Boolean).map(unit=>`<button type="button" data-rec-unit="${esc(unit)}" class="record-option ${REC.unit===unit?'selected':''}">${esc(unit)}</button>`).join('')}</div><label class="record-field">หน่วย QTY<input id="recUnit" list="recUnits" maxlength="30" value="${esc(REC.unit)}"><datalist id="recUnits"><option value="คัน"><option value="ชิ้น"><option value="กล่อง"><option value="ตู้"><option value="จำนวน"></datalist></label><p class="sub">หน่วยเริ่มต้นจากชนิดงาน แก้ได้สำหรับงานนี้</p>`;
  if(step===4){const failed=REC.eligible!=='ok',q=document.getElementById('recPeopleSearch')?.value.trim().toLowerCase()||'';content=`<h2>รายละเอียดงาน</h2><p class="record-summary">${esc(REC.group)} · ${esc(REC.task?.name||'')} · ${esc(REC.unit)}</p><div class="record-step4"><div class="record-details"><div class="record-grid"><label class="record-field">จำนวน<input id="recQty" type="number" min="0" step="any" value="${esc(REC.task?.fixed_qty||'')}" ${REC.task?.fixed_qty?'readonly':''} required></label><label class="record-field">วันที่<input id="recDate" type="date" min="${daysAgoISO(3)}" max="${todayISO()}" value="${esc(REC.date)}"></label><label class="record-field">เวลาเริ่ม<input id="recStart" type="text" inputmode="numeric" autocomplete="off" maxlength="5" pattern="(?:[01]\\d|2[0-3]):[0-5]\\d" placeholder="HH:MM" value="${esc(REC.form.start||'08:00')}"></label><label class="record-field">เวลาจบ<input id="recEnd" type="text" inputmode="numeric" autocomplete="off" maxlength="5" pattern="(?:[01]\\d|2[0-3]):[0-5]\\d" placeholder="HH:MM" value="${esc(REC.form.end||'09:00')}"></label></div></div><div class="record-team"><label class="record-field">ค้นหาพนักงาน<input id="recPeopleSearch" type="search" placeholder="พิมพ์ชื่อ"></label><div class="record-people">${failed?`<p class="record-error">${esc(REC.eligible==='loading'?'กำลังตรวจสอบสิทธิ์และรายชื่อผู้ทำงาน…':REC.eligible)}</p>`:REC.people.filter(p=>!q||String(p.name).toLowerCase().includes(q)).map(p=>`<label><input type="checkbox" data-rec-person="${esc(p.id)}" ${REC.crew.has(String(p.id))?'checked':''}><span>${esc(p.name)} <small>${esc(WH_PLAIN[p.warehouse]||p.warehouse||'')} · ${esc(deptName(p.department,p.warehouse))}</small></span></label>`).join('')||'<p>ไม่พบรายชื่อพนักงานที่มีสิทธิ์</p>'}</div></div></div><p id="recError" class="record-error" role="alert"></p>`;}
  m.innerHTML=`<div class="record-dialog" role="dialog" aria-modal="true" aria-labelledby="recTitle"><button type="button" class="record-close" data-rec-close aria-label="ปิด">×</button><div class="record-steps">${['กลุ่มงาน','ชนิดงาน','หน่วย','รายละเอียด'].map((x,i)=>`<span class="${step===i+1?'active':''}">${i+1} ${x}</span>`).join('')}</div><div id="recTitle" class="sr">บันทึกงาน</div>${content}<div class="record-actions"><button type="button" class="btn-sm" data-rec-back ${step===1?'disabled':''}>ย้อนกลับ</button><button type="button" class="btn-sm primary" data-rec-next>${step===4?'บันทึกงาน':'ถัดไป'}</button></div></div>`;
  if(step===4){['recQty','recDate','recStart','recEnd'].forEach((id,i)=>{const input=document.getElementById(id),key=['qty','date','start','end'][i];if(input&&REC.form[key]!==undefined&&REC.form[key]!== '')input.value=REC.form[key];});const search=document.getElementById('recPeopleSearch');if(search)search.value=REC.form.search||'';renderRecordCrewChoices();}
  m.classList.add('open');
  if(step===4&&REC.eligible===null) loadRecordCrew();
}
async function loadRecordCrew(){
  REC.eligible='loading'; showRecordWizard(4);
  const rpc=await sb.rpc('crew_eligible_employees');
  if(rpc.error||!Array.isArray(rpc.data)){REC.eligible=(rpc.error&&rpc.error.message)||'ตรวจสอบสิทธิ์ผู้ทำงานไม่สำเร็จ กรุณาลองใหม่';REC.people=[];}
  else {const ids=new Set(rpc.data.map(p=>String(p.id)));REC.people=rpc.data;REC.crew=new Set([...REC.crew].filter(id=>ids.has(String(id))));REC.eligible='ok';}
  showRecordWizard(4);
}
function recordWizardEvents(){
  document.getElementById('recordAddBtn')?.addEventListener('click',async()=>{if(!canSwitchToRecord()||!REC.wh||!REC.dept)return;REC.group='';REC.task=null;REC.crew.clear();REC.people=[];REC.eligible=null;REC.crewWhTab=null;REC.form={};REC.date=REC.date||todayISO();const [g,t]=await Promise.all([sb.from('task_groups').select('warehouse,department,name').eq('warehouse',REC.wh).eq('department',REC.dept),sb.from('tasks').select('*').eq('active',true).eq('warehouse',REC.wh).eq('department',REC.dept)]);REC.groups=g.error?[]:(g.data||[]);REC.tasks=t.error?[]:(t.data||[]);showRecordWizard(1);});
  document.addEventListener('click',async e=>{
    const unitOption=e.target.closest('[data-rec-unit]');
    if(unitOption){const input=document.getElementById('recUnit');if(input){input.value=unitOption.dataset.recUnit;REC.unit=input.value;showRecordWizard(3);}return;}
    const crewWh=e.target.closest('[data-rec-wh]');if(crewWh){REC.crewWhTab=crewWh.dataset.recWh;showRecordWizard(4);return;}
    const b=e.target.closest('[data-rec-group],[data-rec-task],[data-rec-back],[data-rec-next],[data-rec-close]');if(!b)return;
    if(b.hasAttribute('data-rec-close')){closeRecordWizard();return;}
    if(b.dataset.recGroup!==undefined){REC.group=b.dataset.recGroup;showRecordWizard(1);return;}
    if(b.dataset.recTask){REC.task=REC.tasks.find(t=>t.id===b.dataset.recTask)||null;REC.unit=REC.task?.unit_label||'จำนวน';showRecordWizard(2);return;}
    if(b.hasAttribute('data-rec-back')){showRecordWizard(Math.max(1,REC.step-1));return;}
    if(REC.step===1){if(!REC.group){alert('เลือกหรือสร้างกลุ่มงานก่อน');return;}showRecordWizard(2);return;}
    if(REC.step===2){if(!REC.task){alert('เลือกชนิดงานก่อน');return;}REC.unit=REC.task.unit_label||'จำนวน';showRecordWizard(3);return;}
    if(REC.step===3){REC.unit=(document.getElementById('recUnit').value||'').trim();if(!REC.unit){alert('กรอกหน่วยนับก่อน');return;}showRecordWizard(4);return;}
    await saveRecordWizard(b);
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&recModal())closeRecordWizard();});
  document.addEventListener('click',e=>{if(e.target===recModal())closeRecordWizard();});
  document.addEventListener('change',e=>{if(e.target.matches('[data-rec-person]')){const id=String(e.target.dataset.recPerson);e.target.checked?REC.crew.add(id):REC.crew.delete(id);}});
  document.addEventListener('input',e=>{if(e.target.id==='recPeopleSearch'&&REC.step===4){REC.form.search=e.target.value;showRecordWizard(4);document.getElementById('recPeopleSearch')?.focus();}});
  document.addEventListener('submit',async e=>{
    if(e.target.id==='recGroupForm'){e.preventDefault();const name=new FormData(e.target).get('name').trim();if(!name)return;const {error}=await sb.from('task_groups').insert({warehouse:REC.wh,department:REC.dept,name});if(error&&error.code!=='23505'){document.getElementById('recCreateError').textContent='สร้างกลุ่มไม่สำเร็จ: '+mapDbError(error);return;}REC.group=name;REC.groups.push({name});showRecordWizard(2);}
    if(e.target.id==='recTaskForm'){e.preventDefault();const fd=new FormData(e.target),name=fd.get('name').trim(),unit=fd.get('unit').trim();if(!name||!unit)return;const norm=s=>String(s||'').toLowerCase().replace(/\s+/g,'');if(REC.tasks.some(t=>norm(t.name)===norm(name))){document.getElementById('recCreateError').textContent='มีงานชื่อนี้แล้ว';return;}const id=REC.wh.toLowerCase()+'_'+REC.dept.toLowerCase()+'_'+Date.now();const {error}=await sb.from('tasks').insert({id,warehouse:REC.wh,department:REC.dept,name,active:true,unit_label:unit,task_group:REC.group==='ทั่วไป'?null:REC.group,fixed_qty:null});if(error){document.getElementById('recCreateError').textContent='สร้างชนิดงานไม่สำเร็จ: '+mapDbError(error);return;}const task={id,warehouse:REC.wh,department:REC.dept,name,active:true,unit_label:unit,task_group:REC.group};REC.tasks.push(task);REC.task=task;REC.unit=unit;showRecordWizard(3);await refreshTasksAdmin();}
  });
}
async function saveRecordWizard(btn){
  const errEl=document.getElementById('recError'),fail=s=>{if(errEl)errEl.textContent=s;};
  if(REC.busy)return; if(!REC.wh||!REC.dept){fail('ยังไม่ได้รับสิทธิ์คลัง/แผนก — ติดต่อแอดมิน');return;} if(REC.eligible!=='ok'){fail('ยังตรวจสอบสิทธิ์รายชื่อไม่ได้ กรุณาปิดแล้วเปิดใหม่');return;}
  if(!REC.crew.size){fail('เลือกผู้ทำงานอย่างน้อย 1 คน');return;}
  const date=document.getElementById('recDate').value,start=document.getElementById('recStart').value,end=document.getElementById('recEnd').value,qty=Number(document.getElementById('recQty').value);
  if(date>todayISO()||date<daysAgoISO(3)){fail('เลือกวันที่ย้อนหลังได้ไม่เกิน 3 วัน');return;} if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end)){fail('กรอกเวลาแบบ 24 ชั่วโมง HH:MM เช่น 08:00');return;} if(end<=start){fail('เวลาจบต้องหลังเวลาเริ่ม');return;}if(!Number.isFinite(qty)||qty<0||document.getElementById('recQty').value===''){fail('กรอกจำนวนตั้งแต่ 0 ขึ้นไป');return;}
  const ids=new Set(REC.eligible==='ok'?REC.people.map(p=>String(p.id)):[]),members=[...REC.crew].filter(id=>ids.has(id)).map(id=>REC.people.find(p=>String(p.id)===id));if(members.length!==REC.crew.size){fail('รายชื่อผู้ทำงานเปลี่ยน กรุณาเลือกใหม่');return;}
  const [hh,mm]=end.split(':').map(Number),[sh,sm]=start.split(':').map(Number),mins=(hh*60+mm)-(sh*60+sm),details={date,start,end,mins,qty,unitLabel:REC.unit,crew:members.map(p=>p.name)};
  const key=JSON.stringify([REC.wh,REC.dept,REC.task.id,[...REC.crew].sort(),details]);
  if(!REC.pending||REC.pending.key!==key)REC.pending={key,id:crypto.randomUUID()};
  const groupId=REC.pending.id,now=new Date().toISOString(),startedAt=new Date(`${date}T${start}:00+07:00`).toISOString(),endedAt=new Date(`${date}T${end}:00+07:00`).toISOString();
  const rows=members.map(p=>({warehouse:REC.wh,department:REC.dept,task_id:REC.task.id,employee_id:p.id,employee_name:p.name,created_by:currentUser.id,status:'approved',approved_by:currentUser.id,approved_at:now,job_group_id:groupId,started_at:startedAt,ended_at:endedAt,details}));
  REC.busy=true;btn.disabled=true;btn.textContent='กำลังบันทึก…';
  try{const exists=async()=>{const q=await sb.from('jobs').select('id').eq('job_group_id',groupId).limit(1);return !q.error&&!!q.data?.length;};if(!(await exists())){const {error}=await sb.from('jobs').insert(rows);if(error&&!(await exists()))throw error;}REC.pending=null;closeRecordWizard();await refreshJobs();await render();renderRecordPage();}
  catch(error){fail('บันทึกไม่สำเร็จ: '+mapDbError(error));}
  finally{REC.busy=false;if(btn.isConnected){btn.disabled=false;btn.textContent='บันทึกงาน';}}
}
recordWizardEvents();

const ACTIVITY_ACTION_LABELS = {
  login:'เข้าสู่ระบบ', logout:'ออกจากระบบ', 'job.insert':'บันทึกงาน',
  'job.update':'แก้ไขงาน', 'job.delete':'ลบงาน', 'job.approve':'อนุมัติงาน',
  'admin.change':'เปลี่ยนการตั้งค่าแอดมิน'
};
function resetActivityLogPages(){
  activityCursors=[{jobs:null,auth:null}]; activityRows=[]; activityHasMore=false; activityError=''; activityAuthNotice='';
}
function reloadActivityLogPage(){
  if(!isUserAdminFull()||activeView!=='activitylog')return;
  activityAction=document.getElementById('activityActionFilter')?.value||'ALL';
  activityNameQuery=String(document.getElementById('activityNameSearch')?.value||'').trim().toLocaleLowerCase('th');
  resetActivityLogPages();
  loadActivityLogPage();
}
function nextActivityDate(iso){
  const d=new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate()+1);
  return d.toISOString().slice(0,10);
}
function activityDateBounds(){
  if(dateRange==='today')return [todayISO(),todayISO()];
  if(dateRange==='week')return [daysAgoISO(6),todayISO()];
  if(dateRange==='month')return [daysAgoISO(29),todayISO()];
  if(dateRange==='custom'&&dateFrom&&dateTo)return [dateFrom,dateTo];
  return null;
}
async function loadActivityLogPage(){
  if(!isUserAdminFull())return;
  const request=++activityRequest, cursor=activityCursors[activityCursors.length-1];
  activityBusy=true; activityError=''; activityAuthNotice=''; renderActivityLogPage();
  try{
    let userIds=null;
    if(activityNameQuery){
      userIds=users.filter(u=>String(u.full_name||'').toLocaleLowerCase('th').includes(activityNameQuery)).map(u=>u.id).filter(Boolean);
    }
    const bounds=activityDateBounds();
    const from=bounds?new Date(`${bounds[0]}T00:00:00+07:00`).toISOString():new Date(Date.now()-180*86400000).toISOString();
    const to=bounds?new Date(`${nextActivityDate(bounds[1])}T00:00:00+07:00`).toISOString():new Date().toISOString();
    const jobRows=[];
    if(activityAction==='ALL'||activityAction.startsWith('job.')||activityAction==='admin.change'){
      let q=sb.from('activity_log')
        .select('id,user_id,action,target_table,target_id,warehouse,department,ip_address,user_agent,details,created_at')
        .order('created_at',{ascending:false}).order('id',{ascending:false}).limit(ACTIVITY_PAGE_SIZE+1);
    if(bounds){
        q=q.gte('created_at',from).lt('created_at',to);
    }
    if(whFilter!=='ALL')q=q.eq('warehouse',whFilter);
      if(activityAction!=='ALL')q=q.eq('action',activityAction);
      if(userIds)q=userIds.length?q.in('user_id',userIds):q.eq('user_id','00000000-0000-0000-0000-000000000000');
      if(cursor.jobs){
        const stamp=String(cursor.jobs.created_at||'').replace(/[(),]/g,'');
        q=q.or(`created_at.lt.${stamp},and(created_at.eq.${stamp},id.lt.${String(cursor.jobs.id)})`);
      }
      const {data,error}=await q;
      if(error)throw error;
      jobRows.push(...(data||[]).map(row=>({...row,_source:'jobs'})));
    }
    if(request!==activityRequest)return;
    let authRows=[],authMore=false;
    if((activityAction==='ALL'||activityAction==='login'||activityAction==='logout')&&whFilter==='ALL'){
      try{
        let matched=[];
        const matchedUsers=users.filter(u=>!activityNameQuery||String(u.full_name||'').toLocaleLowerCase('th').includes(activityNameQuery));
        const matchedIds=new Set(matchedUsers.map(u=>String(u.id)));
        const matchedEmails=new Set(matchedUsers.map(u=>String(u.email||'').toLocaleLowerCase('en')));
        let scanCursor=cursor.auth;
        while(matched.length<=ACTIVITY_PAGE_SIZE){
          const {data,error}=await sb.rpc('admin_auth_activity',{
            p_from:from,p_to:to,p_before_created_at:scanCursor?.created_at||null,p_before_id:scanCursor?.id||null,p_limit:100
          });
          if(error)throw error;
          const batch=data||[];
          for(const row of batch){
            const action=row.action==='login'?'login':row.action==='logout'?'logout':null;
            if(!action||(activityAction!=='ALL'&&activityAction!==action))continue;
            const user=users.find(u=>String(u.id)===String(row.user_id));
            if(activityNameQuery&&!matchedIds.has(String(row.user_id))&&!matchedEmails.has(String(row.email||'').toLocaleLowerCase('en'))&&!String(user?.full_name||'').toLocaleLowerCase('th').includes(activityNameQuery))continue;
            matched.push({...row,id:row.event_id,action,target_table:null,target_id:null,warehouse:null,department:null,user_agent:null,details:{email:row.email},_source:'auth'});
          }
          if(!batch.length||batch.length<100){authMore=false;break;}
          const last=batch[batch.length-1];scanCursor={created_at:last.created_at,id:last.event_id};authMore=true;
          if(matched.length>ACTIVITY_PAGE_SIZE)break;
        }
        authRows=matched;
      }catch(e){
        if(request!==activityRequest)return;
        activityAuthNotice='โหลดประวัติเข้า/ออกจากระบบไม่สำเร็จ แสดงเฉพาะรายการงาน; ยังไม่รวม admin.change';
        authRows=[];authMore=false;
      }
    }
    const merged=[...jobRows,...authRows].sort((a,b)=>{
      const time=String(b.created_at).localeCompare(String(a.created_at));
      return time||String(b.id).localeCompare(String(a.id));
    });
    activityHasMore=merged.length>ACTIVITY_PAGE_SIZE||authMore||jobRows.length>ACTIVITY_PAGE_SIZE;
    activityRows=merged.slice(0,ACTIVITY_PAGE_SIZE);
    activityNextCursor={jobs:cursor.jobs,auth:cursor.auth};
    for(const row of activityRows){
      if(row._source==='jobs')activityNextCursor.jobs={created_at:row.created_at,id:row.id};
      else activityNextCursor.auth={created_at:row.created_at,id:row.event_id||row.id};
    }
  }catch(e){
    if(request!==activityRequest)return;
    activityError=(e&&e.message)||'โหลดประวัติการใช้งานไม่สำเร็จ';
    activityRows=[]; activityHasMore=false;
  }finally{
    if(request===activityRequest){activityBusy=false;renderActivityLogPage();}
  }
}
function formatActivityTime(value){
  if(!value)return '–';
  const date=new Date(value); if(Number.isNaN(date.getTime()))return '–';
  return new Intl.DateTimeFormat('th-TH-u-nu-latn',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(date);
}
function shortActivityDevice(value){
  const ua=String(value||'').toLowerCase(); if(!ua)return '–';
  const platform=/android/.test(ua)?'Android':/iphone|ipad|ipod/.test(ua)?'iOS':/windows/.test(ua)?'Windows':/macintosh|mac os/.test(ua)?'macOS':/linux/.test(ua)?'Linux':'อุปกรณ์';
  const browser=/edg\//.test(ua)?'Edge':/opr\//.test(ua)?'Opera':/firefox\//.test(ua)?'Firefox':/chrome\//.test(ua)&&!/edg\//.test(ua)?'Chrome':/safari\//.test(ua)?'Safari':'เบราว์เซอร์';
  return `${platform} · ${browser}`;
}
function activityDetailText(row){
  const d=row.details&&typeof row.details==='object'?row.details:{};
  const out=[];
  if(Array.isArray(d.changed_fields)&&d.changed_fields.length)out.push(`ช่องที่เปลี่ยน: ${d.changed_fields.map(String).join(', ')}`);
  if(d.status_old!=null||d.status_new!=null)out.push(`สถานะ: ${d.status_old??'–'} → ${d.status_new??'–'}`);
  if(d.actor==='system')out.push('ระบบดำเนินการ');
  return out.join(' · ')||'–';
}
function renderActivityLogPage(){
  if(!isUserAdminFull())return;
  const body=document.getElementById('activityLogRows'),status=document.getElementById('activityLogStatus');
  const prev=document.getElementById('activityPrev'),next=document.getElementById('activityNext');
  if(!body)return;
  if(activityBusy)body.innerHTML='<tr><td colspan="8" class="empty">กำลังโหลดประวัติ…</td></tr>';
  else if(activityError)body.innerHTML=`<tr><td colspan="8" class="empty">${esc(activityError)}</td></tr>`;
  else if(!activityRows.length)body.innerHTML='<tr><td colspan="8" class="empty">ไม่พบประวัติในตัวกรองนี้</td></tr>';
  else body.innerHTML=activityRows.map(row=>{
    const user=users.find(u=>String(u.id)===String(row.user_id));
    const actor=row.details?.actor==='system'?'ระบบ':user?.full_name||row.details?.email||'ไม่พบชื่อผู้ใช้';
    const target=row._source==='auth'?'–':row.target_id?`${row.target_table||'เป้าหมาย'} #${row.target_id}`:row.target_table||'–';
    const scope=[row.warehouse,row.department?deptName(row.department,row.warehouse):''].filter(Boolean).join(' · ')||'–';
    return `<tr><td class="activity-time">${esc(formatActivityTime(row.created_at))}</td><td>${esc(actor)}</td><td>${esc(ACTIVITY_ACTION_LABELS[row.action]||row.action||'–')}</td><td>${esc(target)}</td><td>${esc(scope)}</td><td>${esc(row.ip_address||'–')}</td><td>${esc(row._source==='auth'?'–':shortActivityDevice(row.user_agent))}</td><td class="activity-details">${esc(row._source==='auth'?'–':activityDetailText(row))}</td></tr>`;
  }).join('');
  const note=document.getElementById('activityAuthNotice');
  if(note){note.textContent=activityAuthNotice||'ยังไม่รวมการเปลี่ยนค่าผู้ดูแลระบบ (admin.change)';note.hidden=false;}
  const page=activityCursors.length;
  if(status)status.textContent=activityBusy?'กำลังค้นหา…':`หน้า ${page} · ${activityRows.length} รายการ${activityHasMore?' · ยังมีรายการถัดไป':''}`;
  if(prev)prev.disabled=activityBusy||activityCursors.length<=1;
  if(next)next.disabled=activityBusy||!activityHasMore;
}

function render(){
  if (loadError){ showViewState('error'); return; }
  if (firstLoad){ showViewState('loading'); return; }
  showViewState(null);
  renderWhChips();                 // keep the คลัง filter in sync with the user's scope
  const closed = filteredJobs();
  updatePendingBadges();
  if (activeView==='dashboard'){
    renderDash(closed);
  } else if (activeView==='queue'){
    renderQueue();
  } else if (activeView==='details'){
    renderDetailsTable(closed);
  } else if (activeView==='employees'){
    if (allJobsStale && !allJobsLoad) loadAllJobs().then(()=>render());
    renderEmpRoster();
    renderEmployeesTable(filteredJobs(empJobs()));
  } else if (activeView==='skillmatrix'){
    renderSkillMatrix();
  } else if (activeView==='tasks'){
    renderTasksAdmin();
  } else if (activeView==='users'){
    renderUsersTable();
  } else if (activeView==='activitylog'){
    renderActivityLogPage();
  } else if (activeView==='record'){
    renderRecordPage();
  }
  if (!document.getElementById('posModal').hidden) renderPositions();
  writeHashState();
}

// ---------- data refresh ----------
async function refreshJobs(){
  const { data, error } = await sb.from('jobs').select('*').order('created_at', { ascending:false }).limit(2000);
  if (error) throw error;                 // jobs is critical — let refreshAll surface it
  jobs = groupJobs(data || []);
  allJobsStale = true;
}
async function refreshRoster(){
  try{
    const { data, error } = await sb.from('employees').select('*').eq('active', true).order('name');
    if (error) throw error;
    roster = data || [];
  }catch(e){ /* keep as-is */ }
}
// The full roster (incl. deactivated) — only the ADMIN employees-management block needs it.
async function refreshEmployeesAll(){
  try{
    const { data, error } = await sb.from('employees').select('*').order('department').order('name');
    if (error) throw error;
    allEmployees = data || [];
  }catch(e){ /* keep as-is */ }
}
async function refreshUsers(){
  try{
    const { data, error } = await sb.from('profiles').select('*')
      .order('active', { ascending: false }).order('full_name');
    if (error) throw error;
    users = data || [];
  }catch(e){ /* admin-only view; ignore errors for non-critical panel */ }
}
async function refreshScopes(){
  try{
    const { data, error } = await sb.from('staff_scope').select('*');
    if (error) throw error;
    scopes = data || [];
    return true;
  }catch(e){ scopes = []; toast('โหลดสิทธิ์แผนกไม่สำเร็จ: ' + mapDbError(e)); return false; }
}
async function refreshAll(initialView=null){
  document.getElementById('syncText').textContent = 'กำลังโหลดข้อมูล...';
  loadError = null;
  if (firstLoad) render();                        // paints the skeleton
  const [jobsRes, , , scopeRes] = await Promise.allSettled([refreshJobs(), refreshRoster(), refreshUsers(), refreshScopes(), refreshEmployeesAll(), refreshTasksAdmin()]);
  // Scope-backed menu visibility and hash routing must wait until staff_scope is available.
  renderNav();
  if (initialView){
    const scopeLoaded = scopeRes.status === 'fulfilled' && scopeRes.value === true;
    const canOpenProductivity = initialView === 'productivity' &&
      (isAdminP(profile) || (scopeLoaded && canSeeProductivity()));
    goView(initialView === 'productivity' && !canOpenProductivity ? 'dashboard' : initialView);
  }
  if (jobsRes.status === 'rejected'){
    loadError = mapDbError(jobsRes.reason);
    document.getElementById('syncText').textContent = 'โหลดข้อมูลไม่สำเร็จ';
    render();
    return;
  }
  firstLoad = false;
  document.getElementById('syncText').textContent = 'ซิงก์สดกับแอปมือถือ';
  render();
}

function wireRealtime(){
  if (realtimeChannel) sb.removeChannel(realtimeChannel);
  // realtime refreshes never blow away the view — a transient failure just
  // notes it in the sync line; the full error state is for the initial load.
  const softRefresh = fn => () => fn().then(render).catch(()=>{
    document.getElementById('syncText').textContent = 'อัปเดตล่าสุดไม่สำเร็จ · จะลองใหม่';
  });
  realtimeChannel = sb.channel('erp-jobs-changes-'+(currentUser?currentUser.id:'anon'))
    .on('postgres_changes', {event:'*', schema:'public', table:'jobs'}, softRefresh(refreshJobs))
    .on('postgres_changes', {event:'*', schema:'public', table:'employees'}, softRefresh(()=>Promise.all([refreshRoster(), refreshEmployeesAll()])))
    .on('postgres_changes', {event:'*', schema:'public', table:'tasks'}, softRefresh(()=>Promise.all([refreshTasksAdmin(), loadTasksFromDb()])))
    .on('postgres_changes', {event:'*', schema:'public', table:'staff_scope'}, softRefresh(refreshScopes))
    .subscribe();
}

// ---------- boot ----------
render();
(async () => {
  const { data: { session } } = await sb.auth.getSession();
  if (session && session.user){
    await afterLogin(session.user);
  } else {
    goLogin();
    return;
  }
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT'){ goLogin(); }
    if (event === 'PASSWORD_RECOVERY'){
      askNewPassword('ตั้งรหัสผ่านใหม่', async (pw)=>{
        const { error } = await sb.auth.updateUser({ password: pw });
        return error ? (error.message || String(error)) : null;
      });
    }
  });
})();

// position change in user card: Admin hides home คลัง/แผนก + scope grid, others show them
document.addEventListener('change', e => {
  const t = e.target; if (!t || !t.closest) return;
  const sel = t.closest('[data-u-pos]');
  if (sel){
    const card = sel.closest('[data-user-row]'); if (!card) return;
    const isAdmin = sel.value === 'ADMIN';
    card.querySelectorAll('[data-scope-admin]').forEach(el => el.hidden = !isAdmin);
    card.querySelectorAll('[data-scope-grid]').forEach(el => el.hidden = isAdmin);
    card.querySelectorAll('[data-home-block]').forEach(el => el.hidden = isAdmin);
    return;
  }
  // home คลัง change -> refill that card's home แผนก list
  const wh = t.closest('[data-u-wh]');
  if (wh){
    const card = wh.closest('[data-user-row]'); if (!card) return;
    card.querySelector('[data-u-dept]').innerHTML = deptOptions(wh.value);
    return;
  }
  if (t.id === 'nuWh'){ document.getElementById('nuDept').innerHTML = deptOptions(t.value); return; }
  if (t.id === 'buWh'){ document.getElementById('buDept').innerHTML = deptOptions(t.value); return; }
  if (t.id === 'nuPos'){ syncNewUserAdmin(); return; }
});
// create form: Admin has no home คลัง/แผนก and no extra scope
function syncNewUserAdmin(){
  const p = document.getElementById('nuPos'); if (!p) return;
  document.querySelectorAll('#addUserForm .nu-nonadmin').forEach(el => el.hidden = p.value === 'ADMIN');
}

// ---------- ตำแหน่ง & LV (ADMIN only; direct writes, RLS is_admin) ----------
function renderPositions(){
  const tb = document.querySelector('#positionsTable tbody');
  if (!tb) return;
  const full = isUserAdminFull();
  document.getElementById('addPositionForm').hidden = !full;
  if (!full){ tb.innerHTML = ''; return; }
  const cnt = new Map();
  users.forEach(u=>{ if (u.position_id != null) cnt.set(u.position_id, (cnt.get(u.position_id)||0) + 1); });
  const rows = positions.slice().sort((a,b)=> (a.sort-b.sort) || (a.lv-b.lv));
  if (!rows.length){ tb.innerHTML = `<tr><td colspan="5" class="empty-note">ยังไม่มีตำแหน่ง</td></tr>`; return; }
  tb.innerHTML = rows.map(p=>{
    const on = p.active !== false, n = cnt.get(p.id) || 0;
    const lvSel = [1,2,3,4,5].map(l=>`<option value="${l}" ${p.lv===l?'selected':''}>LV${l}</option>`).join('');
    return `<tr class="${on?'':'row-inactive'}" data-pos-row="${esc(p.id)}">
      <td><input type="text" class="code-input" data-pos-name value="${esc(p.name)}" maxlength="30" aria-label="ชื่อตำแหน่ง"></td>
      <td><select class="mini-select" data-pos-lv aria-label="LV">${lvSel}</select></td>
      <td><span class="status-badge ${on?'approved':'rejected'}">${on?'ใช้งาน':'ปิดใช้งาน'}</span></td>
      <td class="mono">${n}</td>
      <td>
        <button type="button" class="mini-btn approve" data-pos-save="${esc(p.id)}">บันทึก</button>
        <button type="button" class="mini-btn ${on?'reject':'approve'}" data-pos-toggle="${esc(p.id)}" data-next="${on?'false':'true'}">${on?'ปิดใช้งาน':'เปิดใช้งาน'}</button>
        <button type="button" class="mini-btn reject" data-pos-del="${esc(p.id)}" ${n?`disabled title="มีผู้ใช้ ${n} คน — ลบไม่ได้"`:''}>ลบ</button>
      </td>
    </tr>`;
  }).join('');
}
function openPosModal(){
  if (!isUserAdminFull()) return;
  document.getElementById('posModal').hidden = false;
  Promise.all([loadPositions(), refreshUsers()]).then(renderPositions);
  renderPositions();
}
async function positionsRefresh(msg){
  await Promise.all([loadPositions(), refreshUsers()]);
  render();
  if (msg) toast(msg, 'ok');
}
async function addPosition(){
  if (!isUserAdminFull()) return;
  const hint = document.getElementById('addPositionHint');
  const name = document.getElementById('npName').value.trim();
  const lv = Number(document.getElementById('npLv').value);
  if (!name){ hint.textContent = 'กรอกชื่อตำแหน่ง'; return; }
  if (!(lv >= 1 && lv <= 5)){ hint.textContent = 'เลือก LV 1-5'; return; }
  if (positions.some(x=>x.name.toLowerCase() === name.toLowerCase())){ hint.textContent = 'มีชื่อตำแหน่งนี้แล้ว'; return; }
  hint.textContent = '';
  const sort = positions.reduce((m,x)=>Math.max(m, x.sort||0), 0) + 10;
  const { error } = await sb.from('positions').insert({ name, lv, sort });
  if (error){ toast('เพิ่มไม่สำเร็จ: ' + mapDbError(error)); return; }
  document.getElementById('npName').value = '';
  await positionsRefresh('เพิ่มตำแหน่งแล้ว');
}
async function savePosition(id){
  if (!isUserAdminFull()) return;
  const row = document.querySelector(`[data-pos-row="${id}"]`); if (!row) return;
  const name = row.querySelector('[data-pos-name]').value.trim();
  const lv = Number(row.querySelector('[data-pos-lv]').value);
  if (!name){ toast('ชื่อตำแหน่งห้ามว่าง'); return; }
  const { error } = await sb.from('positions').update({ name, lv }).eq('id', id);
  if (error){ toast('บันทึกไม่สำเร็จ: ' + mapDbError(error)); return; }
  await positionsRefresh('บันทึกแล้ว');
}
async function togglePosition(id, next){
  if (!isUserAdminFull()) return;
  if (!next){
    const go = await confirmModal('ปิดใช้งานตำแหน่งนี้? สร้าง/ย้ายผู้ใช้ไปตำแหน่งนี้ไม่ได้อีก (ผู้ใช้เดิมยังอยู่)', { danger:true, yes:'ปิดใช้งาน' });
    if (!go) return;
  }
  const { error } = await sb.from('positions').update({ active: next }).eq('id', id);
  if (error){ toast('ทำรายการไม่สำเร็จ: ' + mapDbError(error)); return; }
  await positionsRefresh();
}
async function deletePosition(id){
  if (!isUserAdminFull()) return;
  const p = positions.find(x=>String(x.id)===String(id));
  if (users.some(u=>String(u.position_id)===String(id))){ toast('ลบไม่ได้: ยังมีผู้ใช้ในตำแหน่งนี้'); return; }
  const go = await confirmModal(`ลบตำแหน่ง "${(p && p.name) || ''}" ถาวร?`, { danger:true, yes:'ลบถาวร' });
  if (!go) return;
  const { data, error } = await sb.from('positions').delete().eq('id', id).select('id');
  if (error){ toast('ลบไม่สำเร็จ: ' + (error.code === '23503' ? 'ยังมีผู้ใช้ในตำแหน่งนี้' : mapDbError(error))); return; }
  if (!delCountOk(data, 1)){ await positionsRefresh(); return; }
  await positionsRefresh('ลบตำแหน่งแล้ว');
}
document.addEventListener('click', e=>{
  const sv = e.target.closest('[data-pos-save]');   if (sv){ savePosition(sv.dataset.posSave); return; }
  const tg = e.target.closest('[data-pos-toggle]'); if (tg){ togglePosition(tg.dataset.posToggle, tg.dataset.next === 'true'); return; }
  const dl = e.target.closest('[data-pos-del]');    if (dl && !dl.disabled){ deletePosition(dl.dataset.posDel); return; }
  if (e.target.closest('#createPositionBtn')){ addPosition(); return; }
});
