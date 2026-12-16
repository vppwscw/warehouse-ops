/* Productivity Phase 1: read-only summary views. KPI rules live in SQL. */
(function(root, factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  if(root) root.Productivity=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const PAGE=1000;
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const localDate=(d=new Date())=>{const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Bangkok',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);const p=Object.fromEntries(parts.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));return `${p.year}-${p.month}-${p.day}`;};
  const addDays=(iso,n)=>{const [y,m,d]=iso.split('-').map(Number);const x=new Date(Date.UTC(y,m-1,d+n,12));return `${x.getUTCFullYear()}-${String(x.getUTCMonth()+1).padStart(2,'0')}-${String(x.getUTCDate()).padStart(2,'0')}`;};
  const monthStart=iso=>`${iso.slice(0,7)}-01`;
  const sum=(rows,key)=>rows.reduce((n,r)=>n+(Number(r[key])||0),0);
  const roundHalfUp=n=>Math.floor(Number(n)+0.5);
  const fmt=n=>Number.isFinite(Number(n))?new Intl.NumberFormat('en-US',{maximumFractionDigits:0}).format(roundHalfUp(n)):'-';
  function rangePreset(name,now=new Date()){
    const today=localDate(now), month=monthStart(today);
    if(name==='today') return {from:today,to:today};
    if(name==='7d') return {from:addDays(today,-6),to:today};
    if(name==='lastmonth'){
      const d=new Date(`${month}T12:00:00Z`);d.setUTCMonth(d.getUTCMonth()-1);
      const from=`${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-01`;
      const end=new Date(`${month}T12:00:00Z`);end.setUTCDate(0);
      return {from,to:`${end.getUTCFullYear()}-${String(end.getUTCMonth()+1).padStart(2,'0')}-${String(end.getUTCDate()).padStart(2,'0')}`};
    }
    return {from:month,to:today};
  }
  function aggregateTop(rows){
    const map=new Map();
    for(const r of rows){const brand=String(r.brand||''),model=String(r.model||'UNKNOWN'),k=`${brand}\u0000${model}`;map.set(k,(map.get(k)||0)+(Number(r.quantity)||0));}
    return [...map].map(([k,quantity])=>{const [brand,model]=k.split('\u0000');return {brand,model,quantity};}).sort((a,b)=>b.quantity-a.quantity||a.brand.localeCompare(b.brand)||a.model.localeCompare(b.model)).slice(0,10);
  }
  function aggregateLocation(rows){
    const map=new Map();for(const r of rows){const name=r.location||'ไม่ระบุ';map.set(name,(map.get(name)||0)+(Number(r.units)||0));}
    return [...map].map(([location,units])=>({location,units})).sort((a,b)=>b.units-a.units||a.location.localeCompare(b.location));
  }
  function card(title,value,unit,extra='',beta=false){return `<article class="prod-kpi"><div class="prod-kpi-title">${esc(title)}${beta?'<span class="prod-beta">beta</span>':''}</div><div class="prod-kpi-value">${esc(value)}<small>${esc(unit||'')}</small></div>${extra?`<div class="prod-kpi-extra">${esc(extra)}</div>`:''}</article>`;}
  function table(headers,rows){return `<table><thead><tr>${headers.map(x=>`<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(x=>`<td>${esc(x)}</td>`).join('')}</tr>`).join(''):`<tr><td class="prod-empty" colspan="${headers.length}">ไม่พบข้อมูลในช่วงวันที่นี้</td></tr>`}</tbody></table>`;}
  const cards=list=>`<div class="prod-cards">${list.join('')}</div>`;
  const panel=(title,body,beta=false,note='')=>`<section class="card prod-panel"><h2>${esc(title)}${beta?' <span class="prod-beta">beta</span>':''}</h2>${note?`<p class="prod-muted">${esc(note)}</p>`:''}${body}</section>`;
  const tablePanel=(title,headers,rows,beta=false,note='')=>panel(title,`<div class="prod-table-wrap">${table(headers,rows)}</div>`,beta,note);
  const later=text=>`<p class="prod-later">${esc(text)} · เร็วๆ นี้</p>`;
  const perHour=(units,hours)=>hours?roundHalfUp(units/hours):null;
  const fmtOrDash=v=>v==null?'-':fmt(v);
  // Topic tree (step12-topic-map.md). ready=false -> "coming soon" (no synced data yet).
  const TOPICS=[
    {id:'overview',label:'OVERVIEW',sources:['overview','actual_receive'],icon:'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',subs:[{id:'overall',label:'Overall',cap:'ภาพรวมทั้งคลัง',ready:true}]},
    {id:'receive',label:'RECEIVE',sources:['actual_receive','receive_location','top10_daily'],icon:'M12 3v11m-4-4 4 4 4-4M4 16v4h16v-4',subs:[{id:'wms',label:'WMS',cap:'รับเข้าจาก WMS',ready:true},{id:'wha',label:'WH-A',cap:'รับเข้าคลัง A',ready:true},{id:'location',label:'LOCATION',cap:'ตำแหน่งรับสินค้า',ready:true},{id:'top10',label:'Top 10',cap:'รุ่นรับมากสุด',ready:true}]},
    {id:'transport',label:'TRANSPORT',sources:['actual_receive'],icon:'M3 7h11v9H3zM14 10h4l3 3v3h-7M7 19a2 2 0 100-.1M17 19a2 2 0 100-.1',subs:[{id:'in_wms',label:'IN · IMPORT WMS',cap:'ขาเข้าจาก WMS',ready:true},{id:'in_wha',label:'IN · IMPORT WH-A',cap:'ขาเข้าคลัง A'},{id:'in_status',label:'IN · IMPORT STATUS',cap:'สถานะขาเข้า'},{id:'out_wms',label:'OUT · EXPORT WMS',cap:'ขาออกจาก WMS'},{id:'out_wha',label:'OUT · EXPORT WH-A',cap:'ขาออกคลัง A'}]},
    {id:'qc',label:'QC & RETURN',sources:[],icon:'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5',subs:[{id:'return',label:'Return',cap:'สินค้าตีกลับ'},{id:'issues',label:'ISSUES Quantity',cap:'จำนวนที่พบปัญหา'},{id:'truck',label:'Truck Inspection',cap:'ตรวจรถขนส่ง'}]},
    {id:'pick',label:'PICK',sources:['overview'],icon:'M4 5h3l2 10h9l2-7H8M10 20h.1M17 20h.1',subs:[{id:'daily',label:'ภาพรวมรายวัน',cap:'สรุปการหยิบ',ready:true},{id:'newpl',label:'NEW PL',cap:'รายการ PL ใหม่'},{id:'newpl_loc',label:'NEW PL Location',cap:'ตำแหน่ง PL ใหม่'},{id:'lockdo',label:'LOCK DO',cap:'รายการล็อก DO'},{id:'dolock_loc',label:'DO-LOCK Location',cap:'ตำแหน่ง DO ที่ล็อก'}]},
    {id:'putaway',label:'PUTAWAY',sources:['overview'],icon:'M12 14V3m-4 4 4-4 4 4M4 12v8h16v-8',subs:[{id:'daily',label:'ภาพรวมรายวัน',cap:'สรุปการจัดเก็บ',ready:true},{id:'exot',label:'Excl OT',cap:'ไม่รวมล่วงเวลา'},{id:'ot',label:'OT',cap:'ช่วงล่วงเวลา'},{id:'txn',label:'Transaction',cap:'รายการเคลื่อนไหว'},{id:'loc',label:'Location',cap:'ตำแหน่งจัดเก็บ'}]},
    {id:'stock',label:'STOCK',sources:['stock_remaining'],icon:'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5',subs:[{id:'remaining',label:'Stock Remaining',cap:'สต็อกคงเหลือ',ready:true},{id:'aging',label:'Aging Stock',cap:'อายุสต็อก'}]}
  ];
  function findSub(topicId,subId){const t=TOPICS.find(x=>x.id===topicId)||TOPICS[0];const s=t.subs.find(x=>x.id===subId)||t.subs[0];return {t,s};}
  function barChart(rows,labelOf,series,aria){
    if(!rows.length)return '<p class="prod-muted">-</p>';
    const w=760,h=220,pad=30,max=Math.max(1,...rows.flatMap(r=>series.map(s=>Number(r[s[1]])||0))),slot=(w-pad*2)/rows.length,bw=Math.max(2,slot/(series.length+1.5));
    let svg=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(aria)}">`;
    const every=Math.max(1,Math.ceil(rows.length/12));
    for(let i=0;i<rows.length;i++){const x=pad+i*slot;for(let j=0;j<series.length;j++){const [label,key,color]=series[j],v=Number(rows[i][key])||0,bh=(h-56)*v/max;svg+=`<rect x="${(x+j*bw).toFixed(1)}" y="${(h-34-bh).toFixed(1)}" width="${(bw*0.9).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${color}"><title>${esc(label)}: ${esc(fmt(v))}</title></rect>`;}if(i%every===0)svg+=`<text x="${(x+slot/2).toFixed(1)}" y="${h-8}" text-anchor="middle">${esc(labelOf(rows[i]))}</text>`;}
    const legend=series.map(([label,,color])=>`<span><i style="background:${color}"></i>${esc(label)}</span>`).join('');
    return svg+`</svg><div class="prod-legend">${legend}</div>`;
  }
  const C_IN='#2457d6',C_PUT='#1f9d55',C_OUT='#d98a00';
  function overallCards(d){
    const units=sum(d.overview,'inbound_units'),containers=sum(d.overview,'inbound_containers'),hours=sum(d.overview,'inbound_hours');
    const putUnits=sum(d.overview,'putaway_units'),putHours=sum(d.overview,'putaway_minutes')/60,putProd=perHour(putUnits,putHours);
    const onHand=[...d.overview].reverse().find(r=>r.on_hand!=null)?.on_hand;
    return cards([
      card('INBOUND',fmt(units),'units',`Containers ${fmt(containers)} · Hours ${fmt(hours)}`),
      card('PUTAWAY',fmtOrDash(putProd),'units/hr',`Units ${fmt(putUnits)} · Hours ${fmt(putHours)}`),
      card('PUTAWAY vs target','-','','เป้าหมายและเพดานยังไม่ยืนยัน',true),
      card('OUTBOUND','-','','สูตรเปอร์เซ็นต์ยังไม่ยืนยัน',true),
      card('STOCK ON HAND',fmtOrDash(onHand),'units','Accuracy -',true),
      card('REJECT TRANSPORT QC','-','','ไม่มีแหล่งข้อมูลใน Phase 1')
    ]);
  }
  const monthlyPanel=d=>panel('รายเดือน',barChart(d.monthly,r=>String(r.month_start||'').slice(0,7),[['Inbound','inbound_units',C_IN],['Putaway','putaway_units',C_PUT],['Outbound','outbound_units',C_OUT]],'Monthly KPI values, beta'),true,'สูตรคอลัมน์กราฟยังไม่ยืนยัน แสดงเป็นค่าทดลอง');
  // OVERVIEW (Looker original). Targets live here only; never hardcode screenshot values.
  const TARGETS={inboundHoursPerContainer:1,putawayPerHour:64,outboundPerHour:78};
  const TH_MONTHS=['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.'];
  const pctOf=(actual,target)=>actual==null||!target?null:Math.round(Math.min(actual/target,1)*100);
  function ovCard(cls,title,m1,m2,pct,rate,target,note){
    const sub=([l,v])=>`<div><small>${esc(l)}</small><b>${esc(v)}</b></div>`;
    const has=pct!=null,noData=!has&&(cls==='rej'||!!note);
    const chip=has?(pct>=100?['ok','ถึงเป้า']:['low','ต่ำกว่าเป้า']):(noData?['na','ไม่มีข้อมูล']:['na','รอเป้าหมาย']);
    const hero=has?pct+'%':(cls==='stk'&&m2[1]!=='-'?m2[1]:'-');
    return `<article class="prod-ov-card ${cls}"><header><span class="prod-ov-dot"></span><span class="prod-ov-ttl">${esc(title)}</span><span class="prod-ov-chip ${chip[0]}">${chip[1]}</span></header><div class="prod-ov-hero">${esc(hero)}</div><div class="prod-ov-bar" role="img" aria-label="${has?pct+'%':'-'}"><i style="width:${has?pct:0}%"></i></div><div class="prod-ov-rate">${esc(rate)}</div><div class="prod-ov-metrics">${sub(m1)}${sub(m2)}</div><div class="prod-ov-target">Target : ${esc(target)}</div>${note?`<div class="prod-ov-note">${esc(note)}</div>`:''}</article>`;
  }
  // Bottom charts: own year fetch (independent of toolbar range), Year > Month > Day drill-down.
  const MONTH_KEYS=['inbound_units','putaway_units','outbound_units'];
  const monthLabel=m=>TH_MONTHS[m-1]||String(m);
  function monthlyFromDaily(daily){
    const m=new Map();
    for(const r of daily||[]){const k=String(r.work_date||'').slice(0,7);if(!k)continue;const x=m.get(k)||{month_start:`${k}-01`,inbound_units:0,putaway_units:0,outbound_units:0};for(const f of MONTH_KEYS)x[f]+=Number(r[f])||0;m.set(k,x);}
    return [...m.values()];
  }
  /** Rows for the two charts. month=null -> 12 months of the year; month=n -> days of that month. */
  function ovView(data,year,month){
    const dd=data||{monthly:[],daily:[],stock:[]},yk=String(year),mk=month?`${yk}-${String(month).padStart(2,'0')}`:null;
    const stockSorted=[...(dd.stock||[])].filter(r=>r.unit_stock!=null).sort((a,b)=>String(a.snapshot_date).localeCompare(String(b.snapshot_date)));
    if(!mk){
      // Per-month merge: monthly row first; any month missing, or a series stored as 0 while daily rows sum > 0, uses the daily aggregate. 0 everywhere = gap (null), never a fake point.
      const mm=new Map((dd.monthly||[]).map(r=>[String(r.month_start).slice(0,7),r])),dm=new Map(monthlyFromDaily((dd.daily||[]).filter(r=>String(r.work_date).slice(0,4)===yk)).map(r=>[String(r.month_start).slice(0,7),r]));
      const line=[];
      for(let n=1;n<=12;n++){const k=`${yk}-${String(n).padStart(2,'0')}`,m=mm.get(k),d=dm.get(k);if(!m&&!d)continue;const row={n,label:monthLabel(n)};for(const f of MONTH_KEYS){let v=m?Number(m[f])||0:0;if(!(v>0)&&d&&d[f]>0)v=d[f];row[f]=v>0?v:null;}line.push(row);}
      const last=new Map();for(const r of stockSorted){if(String(r.snapshot_date).slice(0,4)===yk)last.set(Number(String(r.snapshot_date).slice(5,7)),{v:Number(r.unit_stock),d:r.deduct_order==null?null:Number(r.deduct_order)});}
      // Fallback when a month has no stock snapshot: OVERVIEW DATA on_hand (monthly row, else last daily row of that month). No deduct split.
      const oh=new Map();
      for(const r of dd.daily||[]){if(String(r.work_date).slice(0,4)===yk&&r.on_hand!=null)oh.set(Number(String(r.work_date).slice(5,7)),Number(r.on_hand));}
      for(const r of dd.monthly||[]){if(String(r.month_start).slice(0,4)===yk&&r.on_hand!=null)oh.set(Number(String(r.month_start).slice(5,7)),Number(r.on_hand));}
      const stock=[];for(let n=1;n<=12;n++){const v=last.get(n);stock.push(v?{n,label:monthLabel(n),value:v.v,deduct:v.d}:oh.has(n)?{n,label:monthLabel(n),value:oh.get(n),deduct:null}:{n,label:monthLabel(n),value:null,deduct:null});}
      return {line,stock};
    }
    const line=(dd.daily||[]).filter(r=>String(r.work_date).slice(0,7)===mk).map(r=>({n:Number(String(r.work_date).slice(8,10)),label:String(Number(String(r.work_date).slice(8,10))),inbound_units:Number(r.inbound_units)||null,putaway_units:Number(r.putaway_units)||null,outbound_units:Number(r.outbound_units)||null})).sort((a,b)=>a.n-b.n);
    const stock=stockSorted.filter(r=>String(r.snapshot_date).slice(0,7)===mk).map(r=>({n:Number(String(r.snapshot_date).slice(8,10)),label:String(Number(String(r.snapshot_date).slice(8,10))),value:Number(r.unit_stock),deduct:r.deduct_order==null?null:Number(r.deduct_order)}));
    return {line,stock};
  }
  function crumbs(ov){
    const y=`<button type="button" class="prod-ov-crumb" data-ov-crumb="year">${esc(ov.year)}</button>`;
    return `<nav class="prod-ov-nav" aria-label="drill">${ov.month?`${y} › <b>${esc(monthLabel(ov.month))}</b>`:`<b>${esc(ov.year)}</b>`}</nav>`;
  }
  function ovSelects(ov){
    const cy=Number(localDate().slice(0,4)),ys=new Set([cy-2,cy-1,cy,ov.year]);
    const yo=[...ys].sort().map(y=>`<option value="${y}"${y===ov.year?' selected':''}>${y}</option>`).join('');
    const mo=`<option value="">ทุกเดือน</option>`+TH_MONTHS.map((l,i)=>`<option value="${i+1}"${ov.month===i+1?' selected':''}>${l}</option>`).join('');
    return `<span class="prod-ov-sel"><select data-ov-year aria-label="ปี">${yo}</select><select data-ov-month aria-label="เดือน">${mo}</select></span>`;
  }
  const SER=[['Inbound','inbound_units','#1B5E8C'],['Putaway','putaway_units','#2E8B6E'],['Outbound','outbound_units','#C9821A']];
  /** Share % of one row = value / (inbound+putaway+outbound); largest-remainder rounding so shares sum to exactly 100. Zero total -> null (gap). */
  function pctShares(vals){
    const t=vals.reduce((n,v)=>n+v,0);if(!(t>0))return null;
    const raw=vals.map(v=>v/t*100),fl=raw.map(Math.floor);let left=100-fl.reduce((n,v)=>n+v,0);
    raw.map((r,i)=>[r-fl[i],i]).sort((x,y)=>y[0]-x[0]).slice(0,left).forEach(([,i])=>{fl[i]++;});
    return fl;
  }
  const LANES=[['INBOUND','inbound_units','#1B5E8C'],['PUTAWAY','putaway_units','#2E8B6E'],['OUTBOUND','outbound_units','#C9821A'],['STOCK ON HAND','stock','#3C7A89'],['Reject Transport QC','qc','#B3392F']];
  /** 5 lanes (small multiples) in one SVG; each lane has its own min..max scale, no Y-axis numbers; null = gap (polyline breaks). */
  function laneChart(v,ov){
    const slots=ov.month?new Date(ov.year,ov.month,0).getDate():12,w=1000,labW=96,padR=14,lh=56,qh=44,top=6,bot=22;
    const heights=LANES.map((l,i)=>i===4?qh:lh),h=top+heights.reduce((a,b)=>a+b,0)+bot,slot=(w-labW-padR)/slots;
    const byN=new Map((v.line||[]).map(r=>[r.n,r])),stk=new Map((v.stock||[]).filter(r=>r.value!=null).map(r=>[r.n,r.value]));
    const val=(k,n)=>k==='stock'?(stk.has(n)?stk.get(n):null):k==='qc'?null:(byN.get(n)?byN.get(n)[k]:null);
    const lbl=n=>ov.month?String(n):monthLabel(n);
    let svg=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Overview monthly">`,y0=top;
    LANES.forEach(([name,k,c],li)=>{
      const lhh=heights[li],pts=[];for(let n=1;n<=slots;n++){const x=val(k,n);if(x!=null)pts.push({n,x});}
      svg+=`<rect x="0" y="${y0}" width="${w}" height="${lhh}" fill="${li%2?'#F8FAFB':'#fff'}"/><line x1="0" x2="${w}" y1="${y0+lhh}" y2="${y0+lhh}" stroke="var(--line,#DCE0E6)"/><text class="prod-ov-lane" x="10" y="${y0+lhh/2+4}" fill="${c}">${esc(name)}</text>`;
      if(!pts.length){svg+=`<text class="prod-ov-nodata" x="${labW+(w-labW-padR)/2}" y="${y0+lhh/2+4}" text-anchor="middle">ยังไม่มีข้อมูล</text>`;y0+=lhh;return;}
      const mn=Math.min(...pts.map(p=>p.x)),mx=Math.max(...pts.map(p=>p.x)),pad=lhh*0.3,inner=lhh-pad*2;
      const X=n=>labW+(n-0.5)*slot,Y=x=>mx===mn?y0+lhh/2:y0+pad+inner*(1-(x-mn)/(mx-mn));
      // continuous line: solid between consecutive months, dashed connector across missing months
      for(let i=1;i<pts.length;i++){const A=pts[i-1],B=pts[i],gap=B.n-A.n>1;
        svg+=`<line x1="${X(A.n).toFixed(1)}" y1="${Y(A.x).toFixed(1)}" x2="${X(B.n).toFixed(1)}" y2="${Y(B.x).toFixed(1)}" stroke="${c}" stroke-width="2"${gap?' stroke-dasharray="4 3" opacity=".5" class="prod-ov-gap"':''}/>`;}
      // labels only on first/last/min/max, alternate above/below, drop collisions (<28px)
      const want=[pts[0],pts.find(p=>p.x===mx),pts.find(p=>p.x===mn),pts[pts.length-1]].filter((p,i,a)=>a.indexOf(p)===i).sort((a,b)=>a.n-b.n);
      const shown=[];for(const p of want){const prev=shown[shown.length-1];if(prev&&Math.abs(X(p.n)-X(prev.n))<28){if(p===pts[pts.length-1]||p.x===mx){shown[shown.length-1]=p;}continue;}shown.push(p);}
      const lab=new Set(shown.map(p=>p.n));let alt=0;
      for(const p of pts){const cx=X(p.n),cy=Y(p.x);svg+=`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.5" fill="${c}" stroke="#fff" stroke-width="1.5"><title>${esc(name)} ${esc(lbl(p.n))}: ${esc(fmt(p.x))}</title></circle>`;
        if(lab.has(p.n)){const above=(alt++%2===0);svg+=`<text class="prod-ov-pv" x="${cx.toFixed(1)}" y="${(above?cy-7:cy+14).toFixed(1)}" text-anchor="middle">${esc(fmt(p.x))}</text>`;}}
      y0+=lhh;
    });
    const H=h-bot-top;
    for(let n=1;n<=slots;n++){const x=labW+(n-1)*slot;
      const aria=`${lbl(n)} ${LANES.slice(0,4).map(([nm,k])=>{const x2=val(k,n);return x2==null?null:`${nm} ${fmt(x2)}`;}).filter(Boolean).join(' ')||'ไม่มีข้อมูล'}`;
      svg+=`<g class="prod-ov-col" tabindex="0" role="button" data-ov-drill="${n}" aria-label="${esc(aria)}"><rect x="${x.toFixed(1)}" y="${top}" width="${slot.toFixed(1)}" height="${H}" fill="transparent"/><title>${esc(aria)}</title></g><text x="${(x+slot/2).toFixed(1)}" y="${h-8}" text-anchor="middle">${esc(lbl(n))}</text>`;}
    return svg+'</svg>';
  }
  function stockBars(rows){
    if(!rows.some(r=>r.value!=null))return '<p class="prod-muted">-</p>';
    const max=Math.max(1,...rows.map(r=>r.value||0));
    const seg=r=>{const dd=r.deduct==null?0:Math.max(0,Math.min(r.deduct,r.value));return [r.value-dd,dd];};
    const hasD=rows.some(r=>r.deduct!=null);
    return `<div class="prod-ov-bars">${rows.map(r=>{if(r.value==null)return `<div class="prod-ov-empty"><span>${esc(r.label)}</span><div class="prod-ov-track"><b class="prod-ov-val">-</b></div></div>`;const [fr,dd]=seg(r),wd=Math.max(6,r.value/max*100);return `<div><span>${esc(r.label)}</span><div class="prod-ov-track"><button type="button" class="prod-ov-bar" data-ov-drill="${r.n}" title="${esc(r.label)}: ${esc(fmt(r.value))}${r.deduct==null?'':' (Deduct '+esc(fmt(dd))+')'}" style="width:${wd.toFixed(1)}%"><i class="free" style="flex:${fr}"></i>${dd>0?`<i class="ded" style="flex:${dd}"></i>`:''}</button><b class="prod-ov-val">${esc(fmt(r.value))}</b></div></div>`;}).join('')}</div><div class="prod-legend prod-ov-legend"><span><i style="background:#3C7A89"></i>Stock</span>${hasD?'<span><i style="background:#9CC3CC"></i>Deduct Order</span>':''}</div>`;
  }
  function renderBottom(data,ov){
    let body1,body2;
    if(!data){body1=body2='<p class="prod-muted">กำลังโหลด…</p>';}
    else{const v=ovView(data,ov.year,ov.month);body1=laneChart(v,ov);body2=stockBars(v.stock);}
    return `<div class="prod-ov-bottom" id="prodOvBottom"><section class="prod-ov-line"><h2>Overview monthly ${crumbs(ov)}${ovSelects(ov)}</h2>${body1}</section><section class="prod-ov-stock"><h2>STOCK ON HAND ${crumbs(ov)}</h2>${body2}</section></div>`;
  }
  function overviewOriginal(d){
    const o=d.overview,containers=sum(o,'inbound_containers'),units=sum(o,'inbound_units'),inH=sum(o,'inbound_hours');
    const putU=sum(o,'putaway_units'),putH=sum(o,'putaway_minutes')/60,outU=sum(o,'outbound_units'),outH=sum(o,'outbound_minutes')/60;
    const inPer=containers?inH/containers:null,putR=putH?putU/putH:null,outR=outH?outU/outH:null;
    const onHand=[...o].reverse().find(r=>r.on_hand!=null)?.on_hand;
    const stockLast=[...(d.stock||[])].sort((a,b)=>String(a.snapshot_date).localeCompare(String(b.snapshot_date))).pop();
    // Range data first; else latest value from the own-year cache (toolbar range may hold no snapshot/on_hand rows).
    const yc=(typeof ovState==='function'&&ovState().cache[ovState().year])||{daily:[],monthly:[],stock:[]};
    const ycOn=[...(yc.daily||[])].reverse().find(r=>r.on_hand!=null)?.on_hand??[...(yc.monthly||[])].reverse().find(r=>r.on_hand!=null)?.on_hand;
    const ycStock=[...(yc.stock||[])].filter(r=>r.unit_stock!=null).sort((a,b)=>String(a.snapshot_date).localeCompare(String(b.snapshot_date))).pop();
    const stockV=onHand??(stockLast?stockLast.unit_stock:null)??ycOn??(ycStock?ycStock.unit_stock:null);
    const pcts=[pctOf(inPer,TARGETS.inboundHoursPerContainer),pctOf(putR,TARGETS.putawayPerHour),pctOf(outR,TARGETS.outboundPerHour)];
    const known=pcts.filter(x=>x!=null),onTarget=known.length?Math.round(known.filter(x=>x>=100).length/known.length*100):null;
    const rg=state&&state.range,wh=(state&&state.wh)||'A';
    const dates=rg?`${rg.from} - ${rg.to}`:'-';
    const per=(v,u)=>v==null?'-':`${fmt(v)} ${u}`;
    const cardsHtml=[
      ovCard('inb','INBOUND',['Container',fmt(containers)],['Units',fmt(units)],pcts[0],inPer==null?'-':`${inPer.toFixed(1)} hr/container`,`${TARGETS.inboundHoursPerContainer} hr/container`),
      ovCard('put','PUTAWAY',['Hours',fmt(putH)],['Units',fmt(putU)],pcts[1],per(putR,'units/hr'),`${TARGETS.putawayPerHour} units/hr`),
      ovCard('out','OUTBOUND',['Hours',fmt(outH)],['Units',fmt(outU)],pcts[2],per(outR,'units/hr'),`${TARGETS.outboundPerHour} units/hr`),
      ovCard('stk','STOCK ON HAND',['Target','-'],['Actual',stockV==null?'-':fmt(stockV)],null,'-','-',stockV==null?'ยังไม่มีข้อมูล':''),
      ovCard('rej','Reject Transport QC',['Reject','-'],['Cases','-'],null,'-','-','ยังไม่มีข้อมูล')
    ].join('');
    lastTitle=`<div class="prod-ov-title"><b>Warehouse ${esc(wh)} KPI Overview</b><span>${esc(dates)}</span></div><div class="prod-ov-pill">Overall Performance | ${onTarget==null?'-':onTarget+'%'} On Target</div>`;
    return `<div class="prod-ov"><div class="prod-ov-cards">${cardsHtml}</div>${renderBottom(ovState().cache[ovState().year],ovState())}</div>`;
  }
  const dayLabel=r=>String(r.work_date||'').slice(5);
  function receiveDaily(d,basis){return d.receive.filter(r=>r.basis===basis);}
  function receivePage(d,basis,title){
    const rows=receiveDaily(d,basis),containers=sum(rows,'containers'),units=sum(rows,'units'),hours=sum(rows,'hours');
    const hc=rows.filter(r=>r.headcount!=null);const avgHc=hc.length?sum(hc,'headcount')/hc.length:null;
    return cards([card('Container',fmt(containers),''),card('Unit',fmt(units),'units'),card('Headcount',avgHc==null?'-':avgHc.toFixed(1),'avg','',true),card('AVG HRS',containers?(hours/containers).toFixed(1):'-','hrs/container'),card('Hours',fmt(hours),'hrs')])+
      panel(`Container / Unit ตาม ${title}`,barChart(rows,dayLabel,[['Containers','containers',C_OUT],['Units','units',C_IN]],`Receive ${basis} by date`))+
      tablePanel('รายวัน',['Date','Containers','Units','Hours','Avg. headcount (beta)'],rows.map(r=>[r.work_date,fmt(r.containers),fmt(r.units),fmt(r.hours),r.headcount==null?'-':fmt(r.headcount)]));
  }
  function transportInWms(d){
    const rows=receiveDaily(d,'wms');
    return cards([card('Container',fmt(sum(rows,'containers')),''),card('Unit',fmt(sum(rows,'units')),'units'),card('Hours',fmt(sum(rows,'hours')),'hrs'),card('Used 8Hrs','-','','ยังไม่มีข้อมูลสรุป',true)])+
      tablePanel('รายวัน (Date WMS)',['Date','Containers','Units','Hours'],rows.map(r=>[r.work_date,fmt(r.containers),fmt(r.units),fmt(r.hours)]))+
      later('แยกตาม Gate / Type time / Top model');
  }
  function pickDaily(d){
    const units=sum(d.overview,'outbound_units'),hours=sum(d.overview,'outbound_minutes')/60;
    return cards([card('Pick : Unit (NEW PL)',fmt(units),'units',`Hours ${fmt(hours)}`),card('Pick productivity',fmtOrDash(perHour(units,hours)),'units/hr'),card('Pick : DO (LOCK DO)','-','','ยังไม่มีข้อมูลสรุป')])+
      panel('Pick รายวัน',barChart(d.overview,dayLabel,[['Pick units','outbound_units',C_OUT]],'Pick units by date'))+
      tablePanel('รายวัน',['Date','Pick units','Hours','Units/hr'],d.overview.map(r=>{const h=(Number(r.outbound_minutes)||0)/60;return [r.work_date,fmt(r.outbound_units),fmt(h),fmtOrDash(perHour(Number(r.outbound_units)||0,h))];}))+
      later('รายละเอียด NEW PL / LOCK DO / Location');
  }
  function putawayDaily(d){
    const units=sum(d.overview,'putaway_units'),hours=sum(d.overview,'putaway_minutes')/60;
    return cards([card('Putaway Excl OT',fmt(units),'units',`Hours ${fmt(hours)}`),card('Putaway productivity',fmtOrDash(perHour(units,hours)),'units/hr'),card('Putaway OT','-','','ยังไม่มีข้อมูลสรุป')])+
      panel('Putaway รายวัน',barChart(d.overview,dayLabel,[['Putaway units','putaway_units',C_PUT]],'Putaway units by date'))+
      tablePanel('รายวัน',['Date','Putaway units','Hours','Units/hr'],d.overview.map(r=>{const h=(Number(r.putaway_minutes)||0)/60;return [r.work_date,fmt(r.putaway_units),fmt(h),fmtOrDash(perHour(Number(r.putaway_units)||0,h))];}))+
      later('รายละเอียด OT / Transaction / Location');
  }
  function stockRemaining(d){
    const last=[...(d.stock||[])].sort((a,b)=>String(a.snapshot_date).localeCompare(String(b.snapshot_date))).pop();
    return cards([card('Unit stock',last?fmt(last.unit_stock):'-','units',last?`Snapshot ${last.snapshot_date}`:''),card('Deduct Order',last?fmt(last.deduct_order):'-','units'),card('Items',last?fmt(last.item_count):'-','rows')])+
      tablePanel('Snapshot ในช่วงวันที่',['Date','Unit stock','Deduct Order','Items'],(d.stock||[]).map(r=>[r.snapshot_date,fmt(r.unit_stock),fmt(r.deduct_order),fmt(r.item_count)]))+
      later('แยกตามแบรนด์ / รุ่น (VESPA, APRILIA, MOTO GUZZI, KTM, PIAGGIO)');
  }
  function soon(t,s){return `<div class="prod-soon"><b>เร็วๆ นี้</b>${esc(t.label)} · ${esc(s.label)}<br>ยังไม่มีข้อมูลซิงก์จากชีต</div>`;}
  const PAGES={
    'overview|overall':overviewOriginal,
    'receive|wms':d=>receivePage(d,'wms','Date WMS.R'),
    'receive|wha':d=>receivePage(d,'wh_a','Date Actual'),
    'receive|location':d=>tablePanel('Receive Location',['Location','Units','Hours (beta)','Location % (beta)'],aggregateLocation(d.location).map(r=>[r.location,fmt(r.units),'-','-'])),
    'receive|top10':d=>tablePanel('Top 10 Receive',['#','Brand','Model','Units'],aggregateTop(d.top10).map((r,i)=>[i+1,r.brand,r.model,fmt(r.quantity)])),
    'transport|in_wms':transportInWms,
    'pick|daily':pickDaily,
    'putaway|daily':putawayDaily,
    'stock|remaining':stockRemaining
  };
  const LAMP={ok:'ต่ออยู่',warn:'ต่อไม่ครบ',bad:'ไม่ต่อ',off:'ยังไม่ต่อ'};
  /** Status rows for one page's own tabs only. health = syncHealth() result, null = status not readable. */
  function pageSources(topicId,health){
    return findSub(topicId).t.sources.map(tab=>{
      const h=(health||[]).find(x=>x.tab===tab);
      const level=!h?'off':h.level==='red'?'bad':h.level==='amber'?'warn':'ok';
      return {tab,label:SYNC_TAB_LABEL[tab]||tab,level,text:h?LAMP[level]:'ตรวจสถานะไม่ได้',reason:h?h.reason:'',lastOk:h?h.lastOk:null,matchPct:h?h.matchPct:null};
    });
  }
  /** One light per page: red > orange > unknown (grey) > green; no source = grey. */
  function pageLevel(topicId,health){
    const list=pageSources(topicId,health).map(x=>x.level);
    if(!list.length)return {level:'off',text:'ยังไม่มีแหล่งข้อมูล'};
    if(list.includes('bad'))return {level:'bad',text:LAMP.bad};
    if(list.includes('warn'))return {level:'warn',text:LAMP.warn};
    if(list.every(x=>x==='ok'))return {level:'ok',text:LAMP.ok};
    if(list.every(x=>x==='off'))return {level:'off',text:'ตรวจสถานะไม่ได้'};
    return {level:'warn',text:LAMP.warn};
  }
  const dot=level=>`<span class="prod-dot ${level}" aria-hidden="true"></span>`;
  function renderSources(topicId,health){
    const list=pageSources(topicId,health);
    if(!list.length)return `<div class="prod-src">${dot('off')}<div><b>ยังไม่มีแหล่งข้อมูล</b></div></div>`;
    return list.map(x=>{
      const detail=[x.reason,x.lastOk?`อัปเดตล่าสุด ${new Date(x.lastOk).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'})}`:'',x.matchPct==null||x.level==='ok'?'':`ครบ ${fmt(x.matchPct)}%`].filter(Boolean).join(' · ');
      return `<div class="prod-src">${dot(x.level)}<div><b>${esc(x.label)}</b> · ${esc(x.text)}${detail?`<small>${esc(detail)}</small>`:''}</div></div>`;
    }).join('');
  }
  function renderTopicBar(topicId,subId,health){
    const {t,s}=findSub(topicId,subId);
    const topics=TOPICS.map(x=>{const l=pageLevel(x.id,health);return `<button type="button" class="prod-topic${x.id===t.id?' active':''}" data-prod-topic="${esc(x.id)}"${x.id===t.id?' aria-current="page"':''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${x.icon}"/></svg><span class="prod-name">${esc(x.label)}</span><span class="prod-dot ${l.level}" role="img" aria-label="${esc(l.text)}" title="${esc(l.text)}"></span></button>`;}).join('');
    const subs=t.subs.length<2?'':`<div class="prod-subs-title">${esc(t.label)}</div>`+t.subs.map(x=>`<button type="button" class="prod-sub${x.id===s.id?' active':''}${x.ready?'':' soon'}" data-prod-sub="${esc(x.id)}" aria-pressed="${x.id===s.id}">${esc(x.label)}<small>${esc(x.cap)}${x.ready?'':' · เร็วๆ นี้'}</small></button>`).join('');
    return {topics,subs};
  }
  function renderPage(topicId,subId,d){
    const {t,s}=findSub(topicId,subId);const fn=PAGES[`${t.id}|${s.id}`];
    if(!s.ready||!fn)return soon(t,s);
    return d?fn(d):'';
  }
  const SYNC_TAB_LABEL={overview:'Overview',actual_receive:'Actual Receive',receive_location:'Receive Location',top10_daily:'Top 10 Receive',stock_remaining:'Stock Remaining'};
  /** Per-tab sync health from prod_sync_status. red = stalled, amber = partial/error/missing, ok = fine. */
  function syncHealth(rows,now){
    const t=now instanceof Date?now.getTime():Number(now)||Date.now();
    return (rows||[]).map(r=>{
      const run=r.last_run_at?Date.parse(r.last_run_at):NaN,ok=r.last_ok_at?Date.parse(r.last_ok_at):NaN,every=Math.max(1,Number(r.expected_interval_min)||5)*60000;
      let level='ok',reason='';
      if(r.status==='stalled'||!Number.isFinite(run)){level='red';reason=Number.isFinite(run)?'หยุดดึงข้อมูล':'ยังไม่เคยดึงข้อมูล';}
      else if(t-run>3*every){level='red';reason='ตัวตั้งเวลาไม่ทำงาน';}
      else if(!Number.isFinite(ok)||t-ok>2*3600000){level='red';reason='ดึงไม่สำเร็จเกิน 2 ชั่วโมง';}
      else if(['partial','error','missing_tab','skipped_health'].includes(r.status)){level='amber';reason=r.status==='partial'?'กำลังดึงต่อจากจุดค้าง':r.status==='missing_tab'?'ไม่พบแท็บในชีต':'ดึงล่าสุดมีปัญหา';}
      return {tab:r.tab,label:SYNC_TAB_LABEL[r.tab]||r.tab,level,reason,lastOk:Number.isFinite(ok)?ok:null,matchPct:r.match_pct==null?null:Number(r.match_pct)};
    });
  }
  function renderStatus(){
    const {t,s}=findSub(state.topic,state.sub);
    const bar=renderTopicBar(t.id,s.id,state.health),l=pageLevel(t.id,state.health);
    if($('prodTopics'))$('prodTopics').innerHTML=bar.topics;
    if($("prodSubs")){$("prodSubs").innerHTML=bar.subs;$("prodSubs").hidden=!bar.subs;}
    if($('prodLamp')){$('prodLamp').className=`prod-lamp ${l.level}`;$('prodLamp').innerHTML=`${dot(l.level)}${esc(l.text)}`;}
    if($('prodPop'))$('prodPop').innerHTML=renderSources(t.id,state.health);
  }
  function closePop(){const pop=$('prodPop');if(pop)pop.hidden=true;$('prodLamp')?.setAttribute?.('aria-expanded','false');}
  async function loadSyncStatus(signal){
    if(!state.sb)return;
    let health=null;
    try{
      const res=await state.sb.from('prod_sync_status').select('tab,status,last_run_at,last_ok_at,expected_interval_min,match_pct').abortSignal(signal);
      if(!res.error)health=syncHealth(res.data||[],new Date()); // table not migrated yet: grey lights, page still works
    }catch(_){}
    if(signal.aborted)return;
    state.health=health;renderStatus();
  }
  function ovState(){if(!state.ov)state.ov={year:Number(localDate().slice(0,4)),month:null,mode:'pct',cache:{},loading:0};return state.ov;}
  let state={sb:null,ov:null,profile:null,controller:null,loadId:0,range:null,data:null,topic:'overview',sub:'overall',bound:false,wh:'A',whs:[],depts:[],dept:'',health:null};
  async function selectAll(sb,tableName,dateKey,from,to,signal,extra){
    const result=[];
    for(let start=0;;start+=PAGE){
      let q=sb.from(tableName).select('*').gte(dateKey,from).lte(dateKey,to).order(dateKey,{ascending:true}).range(start,start+PAGE-1);
      if(extra) q=extra(q);
      const res=await q.abortSignal(signal);
      if(res.error) throw res.error;
      const batch=res.data||[];result.push(...batch);
      if(batch.length<PAGE) return result;
    }
  }
  function setState(kind,message='',canRetry=false){
    const node=$('prodState'),content=$('prodContent');if(!node||!content)return;
    node.className=`prod-state ${kind}`;content.hidden=kind!=='ok';
    node.innerHTML=message?`${esc(message)}${canRetry?' <button type="button" id="prodRetry" class="btn-sm">ลองใหม่</button>':''}`:'';
    $('prodRetry')?.addEventListener('click',()=>load(true));
  }
  function refreshOv(){const n=$('prodOvBottom');if(n){const o=ovState();n.outerHTML=renderBottom(o.cache[o.year],o);}}
  async function ensureOv(){
    if(state.topic!=='overview'||state.sub!=='overall'||!state.sb||state.wh!=='A')return;
    const o=ovState(),year=o.year;if(o.cache[year]||o.loading===year)return;
    o.loading=year;const from=`${year}-01-01`,to=`${year}-12-31`,ctl=new AbortController();
    try{
      const [monthly,daily,stock]=await Promise.all([
        selectAll(state.sb,'prod_sum_overview_monthly','month_start',from,to,ctl.signal),
        selectAll(state.sb,'prod_sum_overview_daily','work_date',from,to,ctl.signal),
        selectAll(state.sb,'prod_sum_stock_daily','snapshot_date',from,to,ctl.signal)]);
      o.cache[year]={monthly,daily,stock};
    }catch(_){o.cache[year]={monthly:[],daily:[],stock:[]};console.error('Productivity overview year load failed');}
    o.loading=0;refreshOv();
  }
  let lastTitle='';
  // Fill viewport: measured top of dashboard -> --ov-h; .main loses its side/bottom padding while OVERVIEW shows.
  function fitOv(){
    if(typeof document==='undefined'||!document.querySelector)return;
    const ov=document.querySelector('.prod-ov'),main=ov&&ov.closest?ov.closest('.main'):null;
    if(main&&main.classList)main.classList.toggle('prod-fill',!!ov);
    else if(document.querySelector('.main.prod-fill'))document.querySelector('.main.prod-fill').classList.remove('prod-fill');
    if(!ov||!ov.getBoundingClientRect||typeof window==='undefined')return;
    ov.style.setProperty('--ov-h',Math.max(520,Math.floor(window.innerHeight-ov.getBoundingClientRect().top-24))+'px');
  }
  if(typeof window!=='undefined'&&window.addEventListener)window.addEventListener('resize',fitOv);
  function setSync(v){const n=$('prodRefresh');if(!n||!n.setAttribute)return;if(v)n.setAttribute('data-sync',v);else n.removeAttribute('data-sync');}
  function renderView(){
    const {t,s}=findSub(state.topic,state.sub);state.topic=t.id;state.sub=s.id;
    renderStatus();
    lastTitle='';
    if($('prodBody'))$('prodBody').innerHTML=renderPage(t.id,s.id,state.data);
    if($('prodTitle')){$('prodTitle').innerHTML=lastTitle;$('prodTitle').hidden=!lastTitle;}
    fitOv();if(typeof requestAnimationFrame==='function')requestAnimationFrame(fitOv);
    ensureOv();
  }
  async function load(bypass){
    if(!state.sb||state.wh!=='A'||!state.whs.includes('A'))return; // step 18: warehouse B has no data source, never query prod_* for it
    state.controller?.abort();state.controller=null;const id=++state.loadId;
    const from=$('prodFrom').value,to=$('prodTo').value;
    if(!from||!to){setState('error','กรุณาเลือกช่วงวันที่ให้ครบ',true);return;}
    if(from>to){setState('error','วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด',true);return;}
    const controller=new AbortController();state.controller=controller;state.range={from,to};
    setState('loading',`กำลังโหลดข้อมูล ${from} ถึง ${to}…`);setSync('');$('prodFresh').textContent='กำลังโหลด';
    try{
      const monthFrom=monthStart(from),monthTo=monthStart(to);
      const jobs=[
        selectAll(state.sb,'prod_sum_overview_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_receive_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_location_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_top10_daily','received_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_overview_monthly','month_start',monthFrom,monthTo,controller.signal),
        selectAll(state.sb,'prod_sum_stock_daily','snapshot_date',from,to,controller.signal),
        state.sb.from('prod_sync_log').select('tab,status,finished_at').eq('status','ok').order('finished_at',{ascending:false}).limit(5).abortSignal(controller.signal)
      ];
      loadSyncStatus(controller.signal);
      const [overview,receive,location,top10,monthly,stock,fresh]=await Promise.all(jobs);
      if(id!==state.loadId||controller.signal.aborted)return;
      if(fresh.error)throw fresh.error;
      state.data={overview,receive,location,top10,monthly,stock,fresh:fresh.data||[]};
      renderView();
      const latest=state.data.fresh[0]?.finished_at;
      $('prodFresh').textContent=latest?new Date(latest).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',day:'numeric',month:'numeric',hour:'2-digit',minute:'2-digit'}):'ยังไม่มีข้อมูลซิงก์';
      setState('ok');
    }catch(err){
      if(id!==state.loadId||controller.signal.aborted)return;
      if(err?.name==='AbortError')return;
      if(Number(err?.status)===401){try{await state.sb.auth.signOut();}catch(_){}return;}
      console.error('Productivity summary load failed');
      setState('error','โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่',true);$('prodFresh').textContent='โหลดไม่สำเร็จ';setSync('bad');
    }
  }
  // ---- single date-range picker (hidden #prodFrom/#prodTo stay the source of truth) ----
  const TH_MON=['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม'];
  const TH_DOW=['อา','จ','อ','พ','พฤ','ศ','ส'];
  const fmtDmy=iso=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||'');return m?`${m[3]}/${m[2]}/${m[1]}`:'';};
  const rangeLabel=(f,t)=>f&&t?`${fmtDmy(f)} – ${fmtDmy(t)}`:'เลือกช่วงวันที่';
  function calCells(y,m){const first=new Date(Date.UTC(y,m,1)).getUTCDay(),n=new Date(Date.UTC(y,m+1,0)).getUTCDate(),out=[];
    for(let i=0;i<first;i++)out.push(null);
    for(let d=1;d<=n;d++)out.push(`${y}-${String(m+1).padStart(2,'0')}-${String(d).padStart(2,'0')}`);
    return out;}
  function pickDay(pk,iso){
    if(!pk.start||pk.end)return {pk:{start:iso,end:null},done:false};
    const a=pk.start<=iso?pk.start:iso,b=pk.start<=iso?iso:pk.start;return {pk:{start:a,end:b},done:true};}
  function calHtml(y,m,pk,hover){
    const lo=pk.start,hi=pk.end||hover||pk.start;const a=lo&&hi&&lo>hi?hi:lo,b=lo&&hi&&lo>hi?lo:hi;
    const cells=calCells(y,m).map(d=>{if(!d)return '<span></span>';
      const on=a&&d>=a&&d<=b,edge=d===a||d===b;
      return `<button type="button" class="prod-cal-d${on?' in':''}${edge?' edge':''}" data-cal-day="${d}" aria-pressed="${!!edge}">${+d.slice(8)}</button>`;}).join('');
    return `<div class="prod-cal-h"><button type="button" data-cal-nav="-1" aria-label="เดือนก่อนหน้า">‹</button><b>${TH_MON[m]} ${y}</b><button type="button" data-cal-nav="1" aria-label="เดือนถัดไป">›</button></div><div class="prod-cal-w">${TH_DOW.map(x=>`<span>${x}</span>`).join('')}</div><div class="prod-cal-g">${cells}</div>`;}
  function bindRange(){
    const btn=$('prodRangeBtn'),pop=$('prodRangePop');if(!btn||!pop)return;
    const from=()=>$('prodFrom').value,to=()=>$('prodTo').value;
    let view={y:0,m:0},pk={start:null,end:null};
    const label=()=>{const sp=btn.querySelector('span');if(sp)sp.textContent=rangeLabel(from(),to());if(btn.setAttribute){const L=rangeLabel(from(),to());btn.setAttribute('title',L);btn.setAttribute('aria-label',L);}};
    const draw=hover=>{const c=pop.querySelector('.prod-cal');if(c)c.innerHTML=calHtml(view.y,view.m,pk,hover);};
    const apply=(f,t)=>{$('prodFrom').value=f;$('prodTo').value=t;label();close();load(false);};
    function close(){if(pop.hidden)return;pop.hidden=true;btn.setAttribute('aria-expanded','false');}
    function open(){const f=from()||localDate(new Date());view={y:+f.slice(0,4),m:+f.slice(5,7)-1};pk={start:from()||null,end:to()||null};draw();pop.hidden=false;btn.setAttribute('aria-expanded','true');}
    pop.innerHTML='<div class="prod-presets"><button type="button" data-prod-range="month">เดือนนี้</button><button type="button" data-prod-range="7d">7 วัน</button><button type="button" data-prod-range="lastmonth">เดือนก่อน</button></div><div class="prod-cal"></div><p class="prod-cal-hint">เลือกวันเริ่ม แล้วเลือกวันสิ้นสุด</p>';
    btn.addEventListener('click',()=>pop.hidden?open():close());
    pop.addEventListener('click',e=>{
      const pr=e.target.closest('[data-prod-range]');if(pr){const r=rangePreset(pr.dataset.prodRange);apply(r.from,r.to);return;}
      const nv=e.target.closest('[data-cal-nav]');if(nv){view.m+=+nv.dataset.calNav;if(view.m<0){view.m=11;view.y--;}if(view.m>11){view.m=0;view.y++;}draw();return;}
      const dy=e.target.closest('[data-cal-day]');if(dy){const r=pickDay(pk,dy.dataset.calDay);pk=r.pk;if(r.done)apply(pk.start,pk.end);else draw();}
    });
    pop.addEventListener('mouseover',e=>{const dy=e.target.closest('[data-cal-day]');if(dy&&pk.start&&!pk.end)draw(dy.dataset.calDay);});
    if(typeof document.addEventListener!=='function')return;
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!pop.hidden){close();btn.focus();}});
    document.addEventListener('click',e=>{if(!pop.hidden&&!e.target.closest('#prodRangeWrap'))close();});
    state.rangeLabel=label;label();
  }
  function bind(){
    if(state.bound)return;state.bound=true;
    $('prodRefresh')?.addEventListener('click',()=>load(true));
    ['prodFrom','prodTo'].forEach(id=>$(id)?.addEventListener('change',()=>load(false)));
    bindRange();
    $('prodTopics')?.addEventListener('click',e=>{const b=e.target.closest('[data-prod-topic]');if(!b)return;state.topic=b.dataset.prodTopic;state.sub='';closePop();renderView();});
    $('prodSubs')?.addEventListener('click',e=>{const b=e.target.closest('[data-prod-sub]');if(!b)return;state.sub=b.dataset.prodSub;closePop();renderView();});
    $('prodLamp')?.addEventListener('click',()=>{const pop=$('prodPop');if(!pop)return;pop.hidden=!pop.hidden;$('prodLamp').setAttribute('aria-expanded',String(!pop.hidden));});
    document.addEventListener?.('click',e=>{if(!e.target.closest?.('#prodLamp,#prodPop'))closePop();});
    document.addEventListener?.('keydown',e=>{if(e.key==='Escape')closePop();});
    $('prodBody')?.addEventListener('click',e=>{const mb=e.target.closest('[data-ov-mode]');if(mb){ovState().mode=mb.dataset.ovMode;refreshOv();return;}const d=e.target.closest('[data-ov-drill]');if(d){const o=ovState();if(!o.month){o.month=Number(d.dataset.ovDrill);refreshOv();}return;}if(e.target.closest('[data-ov-crumb]')){ovState().month=null;refreshOv();}});
    $('prodBody')?.addEventListener('keydown',e=>{if(e.key!=='Enter')return;const d=e.target.closest('.prod-ov-col[data-ov-drill]');if(d)d.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
    $('prodBody')?.addEventListener('change',e=>{const o=ovState();if(e.target.matches('[data-ov-year]')){o.year=Number(e.target.value);o.month=null;refreshOv();ensureOv();}else if(e.target.matches('[data-ov-month]')){o.month=e.target.value?Number(e.target.value):null;refreshOv();}});
    $('prodWh')?.addEventListener('click',e=>{const b=e.target.closest('[data-prod-wh]');if(b)setWh(b.dataset.prodWh);});
    $('prodWh')?.addEventListener('keydown',e=>{if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;const i=state.whs.indexOf(state.wh),d=e.key==='ArrowRight'?1:-1;e.preventDefault();setWh(state.whs[(i+d+state.whs.length)%state.whs.length]);$('prodWh')?.querySelector('[aria-selected="true"]')?.focus();});
    $('prodBody')?.addEventListener('click',e=>{const b=e.target.closest('[data-prod-dept]');if(!b||state.wh!=='B')return;state.dept=b.dataset.prodDept;$('prodBody').innerHTML=renderComingSoon(state.depts,state.dept);});
  }
  // step 18: warehouse A/B. B has no data source yet: coming-soon page only, no prod_* query, never A numbers.
  const WH_LABEL={A:'คลัง A',B:'คลัง B'};
  function pageTitle(wh){return `Productivity · ${WH_LABEL[wh]||wh}`;}
  function pickWh(whs,want){const list=(whs||[]).filter(w=>w==='A'||w==='B');return list.includes(want)?want:(list[0]||'');}
  function renderWhChips(whs,wh){
    if(!whs||whs.length<2)return '';
    return `<div class="prod-wh-chips" role="tablist" aria-label="เลือกคลัง">${whs.map(w=>`<button type="button" role="tab" data-prod-wh="${esc(w)}" aria-selected="${w===wh}" tabindex="${w===wh?0:-1}">${esc(WH_LABEL[w]||w)}</button>`).join('')}</div>`;
  }
  function renderComingSoon(depts,dept){
    const list=depts||[];
    if(!list.length)return '<p class="prod-later">ยังไม่มีแผนก · คลัง B ยังไม่มีแหล่งข้อมูล</p>';
    const cur=list.find(d=>d.code===dept)||list[0];
    const chips=`<div class="prod-dept-chips" role="group" aria-label="แผนก คลัง B">${list.map(d=>`<button type="button" data-prod-dept="${esc(d.code)}" aria-pressed="${d.code===cur.code}">${esc(d.name)}<span class="prod-dept-soon">เร็วๆ นี้</span></button>`).join('')}</div>`;
    return `${chips}<p class="prod-later">${esc(cur.name)} · เร็วๆ นี้ · คลัง B ยังไม่มีแหล่งข้อมูล</p>`;
  }
  function showA(on){
    const view=$('view-productivity');
    view?.querySelector('.prod-toolbar')?.toggleAttribute('hidden',!on);
    ['prodHead','prodTopics','prodSubs'].forEach(id=>{const n=$(id);if(n)n.hidden=!on;});
    closePop();
  }
  function renderWh(){
    const chips=$('prodWh');if(chips){chips.innerHTML=renderWhChips(state.whs,state.wh);chips.hidden=!chips.innerHTML;}
    const title=$('pageTitle');if(title)title.textContent=pageTitle(state.wh);
    if(state.wh==='B'){
      state.controller?.abort();state.controller=null;state.loadId++; // an in-flight A load can no longer paint over B
      showA(false);
      if($('prodBody'))$('prodBody').innerHTML=renderComingSoon(state.depts,state.dept);
      setState('ok');return false;
    }
    showA(true);return true;
  }
  function setWh(wh){
    const next=pickWh(state.whs,wh);if(!next||next===state.wh)return;
    state.wh=next;if(renderWh()){renderView();load(false);}
  }
  function mount(sb,profile,opts){
    if(!sb||!profile)return;
    const o=typeof opts==='object'&&opts?opts:{whs:opts?['A']:[]};
    const whs=(o.whs||[]).filter(w=>w==='A'||w==='B');
    if(!whs.length){state.whs=[];state.controller?.abort();state.loadId++;setState('error','ไม่มีสิทธิ์ดูเมนู Productivity');return;}
    state.sb=sb;state.profile=profile;state.whs=whs;state.depts=Array.isArray(o.depts)?o.depts:[];
    state.wh=pickWh(whs,o.wh||state.wh);if(o.dept)state.dept=o.dept;
    if(o.topic){state.topic=o.topic;state.sub='';}
    bind();
    if(!renderWh())return; // B: coming soon, no query
    renderView();
    if(!$('prodFrom').value){const r=rangePreset('month');$('prodFrom').value=r.from;$('prodTo').value=r.to;}
    state.rangeLabel&&state.rangeLabel();
    load(false);
  }
  return {fitOv,fmtDmy,rangeLabel,calCells,pickDay,calHtml,getTitle:()=>lastTitle,pctShares,ovView,monthlyFromDaily,renderBottom,mount,pageTitle,pickWh,renderWhChips,renderComingSoon,getState:()=>({wh:state.wh,whs:[...state.whs],loadId:state.loadId,topic:state.topic}),syncHealth,pageSources,pageLevel,renderSources,rangePreset,localDate,addDays,aggregateTop,aggregateLocation,roundHalfUp,esc,fmt,TOPICS,PAGES,findSub,renderTopicBar,renderPage,barChart};
});
