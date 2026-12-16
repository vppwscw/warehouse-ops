'use strict';
const assert=require('node:assert/strict');
const p=require('../js/productivity.js');

assert.equal(p.localDate(new Date('2026-12-10T17:30:00.000Z')),'2026-12-11','Bangkok date boundary');
assert.deepEqual(p.rangePreset('month',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-12-01',to:'2026-12-11'});
assert.deepEqual(p.rangePreset('lastmonth',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-11-01',to:'2026-11-30'});
assert.deepEqual(p.rangePreset('7d',new Date('2026-12-10T17:30:00.000Z')),{from:'2026-12-05',to:'2026-12-11'});
assert.equal(p.roundHalfUp(70.5),71);
assert.deepEqual(p.aggregateTop([
  {brand:'VESPA',model:'SPRINT',quantity:2},
  {brand:'VESPA',model:'SPRINT',quantity:3},
  {brand:'APRILLIA',model:'UNKNOWN',quantity:1}
]),[
  {brand:'VESPA',model:'SPRINT',quantity:5},
  {brand:'APRILLIA',model:'UNKNOWN',quantity:1}
]);
assert.deepEqual(p.aggregateLocation([{location:'A-01',units:2},{location:'A-01',units:4},{location:'PDI',units:1}]),[
  {location:'A-01',units:6},{location:'PDI',units:1}
]);
assert.equal(p.esc('<img src=x onerror=alert(1)>'),'&lt;img src=x onerror=alert(1)&gt;');
// ---- step 12: topic tab bar + sub-pages ----
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const html=fs.readFileSync(path.join(root,'erp.html'),'utf8'),css=fs.readFileSync(path.join(root,'css/productivity.css'),'utf8'),src=fs.readFileSync(path.join(root,'js/productivity.js'),'utf8');
assert.deepEqual(p.TOPICS.map(t=>t.label),['OVERVIEW','RECEIVE','TRANSPORT','QC & RETURN','PICK','PUTAWAY','STOCK']);
const ready=p.TOPICS.flatMap(t=>t.subs.filter(s=>s.ready).map(s=>`${t.id}|${s.id}`)).sort();
assert.deepEqual(ready,['overview|overall','pick|daily','putaway|daily','receive|location','receive|top10','receive|wha','receive|wms','stock|remaining','transport|in_wms']);
assert.deepEqual(Object.keys(p.PAGES).sort(),ready,'every ready sub-page has a renderer and vice versa');
const XSS='<img src=x onerror=alert(1)>';
const D={
  overview:[{work_date:'2026-12-01',inbound_containers:2,inbound_units:100,inbound_hours:3,putaway_units:60,putaway_minutes:120,outbound_units:40,outbound_minutes:90,on_hand:null},
            {work_date:'2026-12-02',inbound_containers:1,inbound_units:50,inbound_hours:1,putaway_units:30,putaway_minutes:0,outbound_units:0,outbound_minutes:0,on_hand:3421}],
  receive:[{work_date:'2026-12-01',basis:'wms',containers:2,units:100,hours:3,headcount:null},{work_date:'2026-12-01',basis:'wh_a',containers:2,units:90,hours:4,headcount:3}],
  location:[{location:XSS,units:5}],
  top10:[{brand:XSS,model:'M1',quantity:7}],
  monthly:[{month_start:'2026-12-01',inbound_units:150,putaway_units:90,outbound_units:40}],
  stock:[{snapshot_date:'2026-12-01',unit_stock:10,deduct_order:1,item_count:2},{snapshot_date:'2026-12-02',unit_stock:12,deduct_order:2,item_count:3}],
  fresh:[]
};
const EMPTY={overview:[],receive:[],location:[],top10:[],monthly:[],stock:[],fresh:[]};
for(const t of p.TOPICS)for(const s of t.subs){
  const out=p.renderPage(t.id,s.id,D),empty=p.renderPage(t.id,s.id,EMPTY);
  assert.ok(!out.includes('<img'),`${t.id}|${s.id} escapes values`);
  assert.ok(!/NaN|undefined|Infinity/.test(out+empty),`${t.id}|${s.id} no NaN/undefined`);
  if(!s.ready){assert.match(out,/class="prod-soon"><b>เร็วๆ นี้<\/b>/,`${t.id}|${s.id} coming soon`);assert.equal(out,empty);}
  else assert.ok(!out.includes('prod-soon'),`${t.id}|${s.id} has content`);
}
assert.match(p.renderPage('receive','location',D),/&lt;img src=x/);
const OV=p.renderPage('overview','overall',D),OV0=p.renderPage('overview','overall',EMPTY);
assert.match(p.getTitle(),/Warehouse A KPI Overview/);assert.match(p.getTitle(),/Overall Performance/);
assert.match(OV,/INBOUND[\s\S]*PUTAWAY[\s\S]*OUTBOUND[\s\S]*STOCK ON HAND[\s\S]*Reject Transport QC/,'5 cards in order');
assert.match(OV,/Target : 64 units\/hr/);assert.match(OV,/Target : 78 units\/hr/);
assert.match(OV,/<b>3,421<\/b>/,'stock actual');
assert.match(p.renderPage('overview','overall',EMPTY),/ยังไม่มีข้อมูล/,'no-data note');
const DD={monthly:[],daily:[{work_date:'2026-11-03',inbound_units:10,putaway_units:5,outbound_units:1},{work_date:'2026-11-20',inbound_units:20,putaway_units:5,outbound_units:2},{work_date:'2026-12-02',inbound_units:7,putaway_units:0,outbound_units:3}],stock:[{snapshot_date:'2026-11-03',unit_stock:5},{snapshot_date:'2026-11-20',unit_stock:9},{snapshot_date:'2026-12-02',unit_stock:12}]};
const yv=p.ovView(DD,2026,null),mv=p.ovView(DD,2026,11);
assert.deepEqual(yv.line.map(r=>[r.n,r.inbound_units]),[[11,30],[12,7]],'monthly fallback aggregates daily');
assert.equal(yv.stock.length,12,'all 12 months');assert.deepEqual(yv.stock.filter(r=>r.value!=null).map(r=>[r.n,r.value]),[[11,9],[12,12]],'stock = last snapshot of month');assert.equal(yv.stock[0].value,null,'no data = null, never 0');
const fb=p.ovView({monthly:[{month_start:'2026-03-01',on_hand:500}],daily:[{work_date:'2026-04-10',on_hand:70},{work_date:'2026-04-20',on_hand:80}],stock:[]},2026,null).stock;assert.equal(fb[2].value,500,'monthly on_hand fallback');assert.equal(fb[3].value,80,'daily on_hand fallback');
assert.match(p.renderBottom(DD,{year:2026,month:null}),/prod-ov-empty/,'empty month row');
assert.deepEqual(mv.line.map(r=>r.n),[3,20],'day drill');assert.equal(mv.stock.length,2);
assert.equal(p.ovView(DD,2025,null).line.length,0,'other year empty');
const BT=p.renderBottom(DD,{year:2026,month:null});
assert.match(BT,/prod-ov-col/);assert.match(BT,/<line |<circle/);assert.ok(!BT.includes('data-ov-mode'),'toggle dropped');assert.match(BT,/data-ov-drill="11"/);assert.match(BT,/data-ov-year/);
for(const nm of ['INBOUND','PUTAWAY','OUTBOUND','STOCK ON HAND','Reject Transport QC'])assert.ok(BT.includes('>'+nm+'</text>'),'lane '+nm);
assert.match(BT,/ยังไม่มีข้อมูล/,'QC lane no data');assert.ok(!/class="prod-ov-yax|%<\/text>/.test(BT),'no y-axis labels');
{const mo=p.ovView({monthly:[{month_start:'2026-10-01',inbound_units:0,putaway_units:5,outbound_units:96}],daily:[{work_date:'2026-10-03',inbound_units:30,putaway_units:2,outbound_units:1},{work_date:'2026-12-04',inbound_units:7,putaway_units:0,outbound_units:0}],stock:[]},2026,null).line;
assert.equal(mo.find(r=>r.n===10).inbound_units,30,'monthly 0 -> daily sum');assert.equal(mo.find(r=>r.n===12).inbound_units,7,'missing month -> daily aggregate');assert.equal(mo.find(r=>r.n===12).putaway_units,null,'zero = gap not 0');}
assert.deepEqual(p.pctShares([1,1,1]).reduce((a,b)=>a+b,0),100,'shares sum to 100');assert.equal(p.pctShares([0,0,0]),null,'zero total = gap');
assert.match(p.renderBottom(DD,{year:2026,month:null}),/prod-ov-col/);
assert.match(p.renderBottom({monthly:[],daily:[],stock:[{snapshot_date:'2026-12-02',unit_stock:12,deduct_order:2}]},{year:2026,month:null}),/class="ded"/,'stacked stock');
assert.match(p.renderBottom(DD,{year:2026,month:11}),/data-ov-crumb="year"[\s\S]*<b>พ\.ย\.<\/b>/,'breadcrumb');
assert.ok(!/NaN|undefined/.test(BT),'no NaN');
assert.match(p.getTitle(),/Overall Performance \| - On Target/,'no data -> no fake 100%');
assert.ok(!/>1,314<|>760</.test(OV+OV0),'no screenshot values');
assert.match(p.renderPage('pick','daily',D),/Pick : Unit \(NEW PL\)[\s\S]*?>40<small>units/);
assert.match(p.renderPage('pick','daily',D),/<td>2026-12-02<\/td><td>0<\/td><td>0<\/td><td>-<\/td>/,'zero hours -> dash');
assert.match(p.renderPage('putaway','daily',D),/Putaway Excl OT[\s\S]*?>90<small>units/);
assert.match(p.renderPage('putaway','daily',D),/Putaway OT<\/div><div class="prod-kpi-value">-/);
assert.match(p.renderPage('stock','remaining',D),/Unit stock<\/div><div class="prod-kpi-value">12<small>/,'latest snapshot');
assert.match(p.renderPage('receive','wha',D),/Headcount<span class="prod-beta">beta<\/span><\/div><div class="prod-kpi-value">3\.0/);
assert.match(p.renderPage('receive','wms',D),/Headcount<span class="prod-beta">beta<\/span><\/div><div class="prod-kpi-value">-/);
const OD=p.renderPage('overview','overall',D);
assert.ok(!/Receive WMS|<td>รวม<\/td>|รายวัน/.test(OD),'daily table removed');assert.ok(!/overviewDailyTable/.test(require('fs').readFileSync(__dirname+'/../js/productivity.js','utf8')),'no dead daily code');assert.ok(!/prod-bar:has\(>\.prod-subs\[hidden\]\)/.test(require('fs').readFileSync(__dirname+'/../css/productivity.css','utf8')),'date bar not hidden with empty subs');
assert.equal(p.TOPICS.find(x=>x.id==='overview').subs.length,1,'one overview sub');
assert.equal(p.findSub('overview','productivity').s.id,'overall');assert.equal(p.findSub('overview','daily').s.id,'overall');
assert.equal(p.renderTopicBar('overview','overall',[]).subs,'','no sub bar');
assert.match(p.renderPage('transport','in_wms',D),/Used 8Hrs<span class="prod-beta">beta<\/span><\/div><div class="prod-kpi-value">-/);
assert.equal(p.renderPage('overview','overall',null),'','no data -> empty body');
// tab bar: unknown ids fall back, soon pills dashed with Thai tag, selection state
assert.deepEqual([p.findSub('nope','x').t.id,p.findSub('nope','x').s.id],['overview','overall']);
assert.equal(p.findSub('pick','zzz').s.id,'daily');
const bar=p.renderTopicBar('transport','in_wha');
assert.match(bar.topics,/data-prod-topic="transport" aria-current="page"/);
assert.equal((bar.topics.match(/aria-current="page"/g)||[]).length,1);
assert.equal((bar.topics.match(/class="prod-dot off"/g)||[]).length,7,'status unreadable -> all grey');
assert.match(bar.subs,/class="prod-sub active soon" data-prod-sub="in_wha" aria-pressed="true">IN · IMPORT WH-A<small>ขาเข้าคลัง A · เร็วๆ นี้<\/small>/);
assert.match(bar.subs,/class="prod-sub" data-prod-sub="in_wms" aria-pressed="false">IN · IMPORT WMS<small>ขาเข้าจาก WMS<\/small>/);
// status light: only the page's own tabs
assert.deepEqual(p.TOPICS.map(t=>t.sources),[['overview','actual_receive'],['actual_receive','receive_location','top10_daily'],['actual_receive'],[],['overview'],['overview'],['stock_remaining']]);
const H=levels=>Object.entries(levels).map(([tab,level])=>({tab,level,reason:'',lastOk:null,matchPct:null}));
const allOk=H({overview:'ok',actual_receive:'ok',receive_location:'ok',top10_daily:'ok',stock_remaining:'red'});
assert.equal(p.pageLevel('receive',allOk).level,'ok','stock failure does not colour receive');
assert.equal(p.pageLevel('stock',allOk).level,'bad');
assert.equal(p.pageLevel('receive',H({actual_receive:'ok',receive_location:'amber',top10_daily:'ok'})).level,'warn');
assert.equal(p.pageLevel('receive',H({actual_receive:'ok'})).level,'warn','missing rows are not green');
assert.equal(p.pageLevel('qc',allOk).level,'off');
assert.equal(p.pageLevel('pick',null).level,'off');
assert.ok(!p.renderSources('pick',allOk).includes('Stock Remaining'));
// page wiring + cache + date controls kept + UTF-8 Thai
assert.match(html,/id="prodTopics"/);assert.match(html,/id="prodSubs"/);assert.match(html,/id="prodBody"/);
for(const id of ['prodFrom','prodTo','prodRefresh','prodFresh','prodState','prodContent'])assert.match(html,new RegExp(`id="${id}"`));
assert.match(require('fs').readFileSync(__dirname+'/../js/productivity.js','utf8'),/data-prod-range="month"[\s\S]*data-prod-range="7d"[\s\S]*data-prod-range="lastmonth"/);
assert.doesNotMatch(html,/id="prodCards"|id="prodTable"|data-prod-tab=/);assert.match(html,/id="prodWh"/);
assert.match(html,/css\/productivity\.css\?v=21/);assert.match(html,/js\/productivity\.js\?v=19/);
assert.match(src,/'prod_sum_stock_daily','snapshot_date'/);
assert.doesNotMatch(src,/prod_raw_/,'client reads summary tables only');
for(const id of ['prodHead','prodLamp','prodPop'])assert.match(html,new RegExp(`id="${id}"`));
assert.match(css,/\.prod-sub\.soon\{/);assert.match(css,/\.prod-soon\{/);
for(const [n,t] of [['erp.html',html],['productivity.css',css],['productivity.js',src]])assert.ok(!t.includes('\u00e0\u00b8'),`${n} has no mojibake`);
console.log('Productivity self-check passed: Bangkok ranges, inclusive bounds, aggregation, rounding, escaping, topic tabs + sub-pages');
{const adm=fs.readFileSync(path.join(root,'js/admin.js'),'utf8');assert.match(adm,/sb\.hidden = \(id === 'productivity'\)/,'sync badge hidden on productivity only');var css0;assert.match(css0=fs.readFileSync(path.join(root,'css/admin.css'),'utf8'),/\.sync-box\[hidden\]\{display:none/);}

assert.ok(!/prod-ov-banner/.test(OD),'banner no longer in body');assert.match(require('fs').readFileSync(__dirname+'/../erp.html','utf8'),/class="prod-bar">\s*<div class="prod-title" id="prodTitle"/,'title slot inside filter bar');

assert.equal(p.rangeLabel('2026-12-01','2026-12-16'),'01/12/2026 – 16/12/2026');assert.equal(p.rangeLabel('',''),'เลือกช่วงวันที่');
const cc=p.calCells(2026,11);assert.equal(cc.filter(Boolean).length,31);assert.equal(cc.findIndex(Boolean),2,'Dec 1 2026 is Tuesday (Sun-first)');
let r1=p.pickDay({start:null,end:null},'2026-12-10');assert.equal(r1.done,false);let r2=p.pickDay(r1.pk,'2026-12-03');assert.deepEqual(r2,{pk:{start:'2026-12-03',end:'2026-12-10'},done:true},'swap when end<start');
assert.equal(p.pickDay(r2.pk,'2026-12-20').done,false,'third click restarts');
assert.match(p.calHtml(2026,11,r2.pk),/ธันวาคม 2026/);assert.equal((p.calHtml(2026,11,r2.pk).match(/class="prod-cal-d in/g)||[]).length,8,'range highlighted');
const erp0=require('fs').readFileSync(__dirname+'/../erp.html','utf8');assert.ok(/id="prodFrom" type="hidden"/.test(erp0)&&/id="prodRangeBtn"/.test(erp0)&&!/type="date"[^>]*prodFrom|id="prodFrom" type="date"/.test(erp0),'one range control, hidden from/to');

assert.ok(!/prod-gauge/.test(OV),'no gauge in cards');assert.equal((OV.match(/class="prod-ov-card /g)||[]).length,5);
assert.match(OV,/prod-ov-chip ok">ถึงเป้า/);assert.match(OV,/prod-ov-chip low">ต่ำกว่าเป้า/);assert.match(OV,/<div class="prod-ov-hero">100%/);assert.match(OV,/<i style="width:70%">/);
assert.match(OV,/prod-ov-card rej[\s\S]*prod-ov-chip na">ไม่มีข้อมูล[\s\S]*<i style="width:0%">/,'QC no data');
assert.ok(!/border-top:3px/.test(require('fs').readFileSync(__dirname+'/../css/productivity.css','utf8')),'no coloured top strip');

// one-screen + labels cap + gap connector + merged controls
const BTgap=p.renderBottom({monthly:[],daily:['2026-01-05','2026-03-05','2026-04-05'].map((d,i)=>({work_date:d,inbound_units:10+i,putaway_units:5+i,outbound_units:2+i})),stock:[]},{year:2026,month:null});
assert.match(BTgap,/prod-ov-gap/,'dashed connector across missing months');
const laneLabels=(BTgap.match(/class="prod-ov-pv"/g)||[]).length;assert.ok(laneLabels<=4*3,'<=4 labels per lane, got '+laneLabels);
const css1=require('fs').readFileSync(__dirname+'/../css/productivity.css','utf8'),erp1=require('fs').readFileSync(__dirname+'/../erp.html','utf8');
assert.match(css1,/height:var\(--ov-h,calc\(100vh - \d+px\)\)/,'one-screen height');assert.match(css1,/\.prod-sync\{/);
assert.ok(/class="prod-sync"[\s\S]*id="prodFresh"/.test(erp1)&&/class="prod-ico"/.test(erp1),'sync chip + calendar icon');

assert.match(css1,/height:var\(--ov-h,/,'measured height var');assert.match(css1,/\.main\.prod-fill\{padding:12px\}/,'full-width main');assert.equal(typeof p.fitOv,'function');p.fitOv();
