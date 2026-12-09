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
  function card(title,value,unit,extra='',beta=false){return `<article class="prod-kpi"><div class="prod-kpi-title">${esc(title)}${beta?'<span class="prod-beta">beta</span>':''}</div><div class="prod-kpi-value">${esc(value)}<small>${esc(unit||'')}</small></div>${extra?`<div class="prod-kpi-extra">${extra}</div>`:''}</article>`;}
  function table(headers,rows){return `<table><thead><tr>${headers.map(x=>`<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.map(r=>`<tr>${r.map(x=>`<td>${esc(x)}</td>`).join('')}</tr>`).join(''):`<tr><td class="prod-empty" colspan="${headers.length}">ไม่พบข้อมูลในช่วงวันที่นี้</td></tr>`}</tbody></table>`;}
  let state={sb:null,profile:null,controller:null,loadId:0,range:null,data:null,tab:'wms',bound:false};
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
  function renderCards(d){
    const units=sum(d.overview,'inbound_units'),containers=sum(d.overview,'inbound_containers'),hours=sum(d.overview,'inbound_hours');
    const putUnits=sum(d.overview,'putaway_units'),putMinutes=sum(d.overview,'putaway_minutes'),putHours=putMinutes/60;
    const putProd=putHours?roundHalfUp(putUnits/putHours):null;
    const onHand=[...d.overview].reverse().find(r=>r.on_hand!=null)?.on_hand;
    $('prodCards').innerHTML=
      card('INBOUND',fmt(units),'units',`Containers ${fmt(containers)} · Hours ${fmt(hours)}`)+
      card('PUTAWAY',putProd==null?'-':fmt(putProd),'units/hr',`Units ${fmt(putUnits)} · Hours ${fmt(putHours)}`)+
      card('PUTAWAY vs target','-','', 'เป้าหมายและเพดานยังไม่ยืนยัน',true)+
      card('OUTBOUND','-','','สูตรเปอร์เซ็นต์ยังไม่ยืนยัน',true)+
      card('STOCK ON HAND',onHand==null?'-':fmt(onHand),'units','Accuracy -',true)+
      card('REJECT TRANSPORT QC','-','','ไม่มีแหล่งข้อมูลใน Phase 1');
  }
  function renderChart(rows){
    const node=$('prodChart');if(!rows.length){node.innerHTML='<p class="prod-muted">-</p>';return;}
    const w=760,h=220,pad=30,series=[['Inbound','inbound_units','#2457d6'],['Putaway','putaway_units','#1f9d55'],['Outbound','outbound_units','#d98a00']];
    const max=Math.max(1,...rows.flatMap(r=>series.map(s=>Number(r[s[1]])||0))),slot=(w-pad*2)/rows.length;let svg=`<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly KPI values, beta">`;
    for(let i=0;i<rows.length;i++){const x=pad+i*slot;for(let j=0;j<series.length;j++){const [label,key,color]=series[j],v=Number(rows[i][key])||0,bh=(h-56)*v/max;svg+=`<rect x="${x+j*slot/4}" y="${h-34-bh}" width="${Math.max(4,slot/5)}" height="${bh}" rx="2" fill="${color}"><title>${label}: ${fmt(v)}</title></rect>`;}svg+=`<text x="${x+slot/2}" y="${h-8}" text-anchor="middle">${esc(rows[i].month_start.slice(0,7))}</text>`;}
    node.innerHTML=svg+'</svg>';
  }
  function renderTable(){
    const d=state.data;if(!d)return;
    const tableNode=$('prodTable');if(!tableNode)return;
    if(state.tab==='wms'||state.tab==='wha'){
      const basis=state.tab==='wms'?'wms':'wh_a';const rows=d.receive.filter(r=>r.basis===basis).map(r=>[r.work_date,fmt(r.containers),fmt(r.units),fmt(r.hours),r.headcount==null?'-':fmt(r.headcount)]);
      tableNode.innerHTML=table(['Date','Containers','Units','Hours','Avg. headcount (beta)'],rows);return;
    }
    if(state.tab==='location'){
      const rows=aggregateLocation(d.location).map(r=>[r.location,fmt(r.units),'-','-']);
      tableNode.innerHTML=table(['Location','Units','Hours (beta)','Location % (beta)'],rows);return;
    }
    tableNode.innerHTML=table(['#','Brand','Model','Units'],aggregateTop(d.top10).map((r,i)=>[i+1,r.brand,r.model,fmt(r.quantity)]));
  }
  async function load(bypass){
    if(!state.sb)return;
    state.controller?.abort();state.controller=null;const id=++state.loadId;
    const from=$('prodFrom').value,to=$('prodTo').value;
    if(!from||!to){setState('error','กรุณาเลือกช่วงวันที่ให้ครบ',true);return;}
    if(from>to){setState('error','วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด',true);return;}
    const controller=new AbortController();state.controller=controller;state.range={from,to};
    setState('loading',`กำลังโหลดข้อมูล ${from} ถึง ${to}…`);$('prodFresh').textContent='กำลังโหลด';
    try{
      const monthFrom=monthStart(from),monthTo=monthStart(to);
      const jobs=[
        selectAll(state.sb,'prod_sum_overview_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_receive_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_location_daily','work_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_top10_daily','received_date',from,to,controller.signal),
        selectAll(state.sb,'prod_sum_overview_monthly','month_start',monthFrom,monthTo,controller.signal),
        state.sb.from('prod_sync_log').select('tab,status,finished_at').eq('status','ok').order('finished_at',{ascending:false}).limit(5).abortSignal(controller.signal)
      ];
      const [overview,receive,location,top10,monthly,fresh]=await Promise.all(jobs);
      if(id!==state.loadId||controller.signal.aborted)return;
      if(fresh.error)throw fresh.error;
      state.data={overview,receive,location,top10,monthly,fresh:fresh.data||[]};
      renderCards(state.data);renderChart(monthly);renderTable();
      const latest=state.data.fresh[0]?.finished_at;
      $('prodFresh').textContent=latest?`Updated ${new Date(latest).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'})}`:'ยังไม่มีข้อมูลซิงก์';
      setState('ok');
    }catch(err){
      if(id!==state.loadId||controller.signal.aborted)return;
      if(err?.name==='AbortError')return;
      if(Number(err?.status)===401){try{await state.sb.auth.signOut();}catch(_){}return;}
      console.error('Productivity summary load failed');
      setState('error','โหลดข้อมูลไม่สำเร็จ กรุณาลองใหม่',true);$('prodFresh').textContent='โหลดไม่สำเร็จ';
    }
  }
  function bind(){
    if(state.bound)return;state.bound=true;
    $('prodRefresh')?.addEventListener('click',()=>load(true));
    ['prodFrom','prodTo'].forEach(id=>$(id)?.addEventListener('change',()=>load(false)));
    document.querySelectorAll('[data-prod-range]').forEach(btn=>btn.addEventListener('click',()=>{const r=rangePreset(btn.dataset.prodRange);$('prodFrom').value=r.from;$('prodTo').value=r.to;load(false);}));
    document.querySelectorAll('[data-prod-tab]').forEach(btn=>btn.addEventListener('click',()=>{state.tab=btn.dataset.prodTab;document.querySelectorAll('[data-prod-tab]').forEach(b=>b.classList.toggle('active',b===btn));renderTable();}));
  }
  function mount(sb,profile,allowed){
    if(!sb||!profile)return;
    if(!allowed){setState('error','ไม่มีสิทธิ์ดูเมนู Productivity');return;}
    state.sb=sb;state.profile=profile;bind();
    if(!$('prodFrom').value){const r=rangePreset('month');$('prodFrom').value=r.from;$('prodTo').value=r.to;}
    load(false);
  }
  return {mount,rangePreset,localDate,addDays,aggregateTop,aggregateLocation,roundHalfUp,esc};
});
