/** Productivity IN_OUT sync, step 14: one independent sync per tab.
 * Run setupTriggers() once after binding to the source sheet (removes the old syncProductivity trigger).
 * Required Script Properties, set by the owner: INGEST_URL, SYNC_SECRET.
 * SYNC_SECRET is only sent as x-sync-secret; it is never printed or stored in source.
 *
 * Design (step14-sync-logic.md):
 * - Five entry functions (syncOverview, syncActualReceive, syncReceiveLocation, syncTop10, syncStock),
 *   each with its own trigger, own lock key, own state (hash_<tab>, resume_<tab>, err_<tab>). No shared cursor.
 * - Every run writes prod_sync_status (action 'status') at start and end, including failures.
 * - sheet_rows (non-blank key rows) is sent so DB can compute match_pct = db_rows / sheet_rows.
 * - Resumable send: sync_id + hash saved in resume_<tab>; next run asks the server for the resume point
 *   and continues from there. Commit only after all chunks are staged. Resume state expires after 2 h.
 * - Requests retry 3 times on 429/5xx/network with backoff 2s/5s/10s; 4xx is not retried.
 * - 3 consecutive errors on a tab: pause that tab for 1 h unless its data hash changes. Other tabs unaffected.
 */
const PROD_TZ = 'Asia/Bangkok';
const PROD_CHARS_PER_CHUNK = 90000; // conservative UTF-8 ceiling below the 1 MB function limit
const PROD_MAX_ROWS_PER_CHUNK = 2000;
const PROD_SEND_DEADLINE_MS = 300000; // stop sending chunks after 5 min; Apps Script hard limit is 6 min
const PROD_RESUME_TTL_MS = 2 * 3600000; // stage rows expire after 2 h on the server
const PROD_ERROR_PAUSE_MS = 3600000;
const PROD_RETRY_WAIT_MS = [2000, 5000, 10000];
const PROD_REQUIRED_KEYS = {overview:['date'],actual_receive:['container','date_actual'],receive_location:['work_date'],top10_daily:['received_date'],stock_remaining:['snapshot_date','item_code']};
// names: matched trimmed + case-insensitive (live sheet has trailing spaces, e.g. 'Actual Receive '). Confirmed by listTabs() 12-12-2026 (step 17).
const PROD_TABS = [
  {names:['OVERVIEW DATA'], key:'overview', fn:'syncOverview', minutes:5, start:1, width:16, fields:['date','containers','units','containers_wms','units_wms','hours_container','headcount','pick_units','pick_minutes','pick_do','pick_do_minutes','putaway_units','putaway_minutes','putaway_ot_units','putaway_ot_minutes','on_hand'], dates:[0], numbers:[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15]},
  {names:['Actual Receive'], key:'actual_receive', fn:'syncActualReceive', minutes:10, start:1, width:11, fields:['container','date_wms','total_time','hours','units','model','date_actual','headcount','time_type','gate','used_8hrs'], dates:[1,6], numbers:[3,4,7,10]},
  {names:['Receive Location'], key:'receive_location', fn:'syncReceiveLocation', minutes:10, start:1, width:18, fields:['work_date','item_code','description','brand','quantity','model','lpn','vin','container','start_time','end_time','date_wh','minute_value','minute_edit','location_put','edit_loc','within_distance','time_type'], dates:[0,11], numbers:[4,13,16]},
  {names:['Top 10 Receive'], key:'top10_daily', fn:'syncTop10', minutes:10, start:1, width:4, fields:['received_date','model','brand','quantity'], dates:[0], numbers:[3], aggregate:true},
  {names:['Stock Remaining'], key:'stock_remaining', fn:'syncStock', minutes:60, start:26, width:6, fields:['snapshot_date','item_code','unit_stock','brand','deduct_order','model'], dates:[0], numbers:[2,4]}
];

// ---- Entry points: one per tab, each on its own trigger ----
function syncOverview(){return prodRunTab('overview');}
function syncActualReceive(){return prodRunTab('actual_receive');}
function syncReceiveLocation(){return prodRunTab('receive_location');}
function syncTop10(){return prodRunTab('top10_daily');}
function syncStock(){return prodRunTab('stock_remaining');}

/** Creates one trigger per tab; removes the old shared syncProductivity trigger. Safe to run again. */
function setupTriggers(){
  const handlers=PROD_TABS.map(t=>t.fn).concat(['syncProductivity','checkTriggers']);
  ScriptApp.getProjectTriggers().filter(t=>handlers.includes(t.getHandlerFunction())).forEach(t=>ScriptApp.deleteTrigger(t));
  PROD_TABS.forEach(t=>prodNewTrigger(t));
  ScriptApp.newTrigger('checkTriggers').timeBased().everyDays(1).atHour(6).create();
  PropertiesService.getScriptProperties().deleteProperty('sync_cursor');
}
function setupTrigger(){setupTriggers();} // old name kept so a stale menu or note still works
/** Daily: re-creates any missing per-tab trigger. */
function checkTriggers(){
  const have=ScriptApp.getProjectTriggers().map(t=>t.getHandlerFunction());
  const added=PROD_TABS.filter(t=>!have.includes(t.fn)).map(t=>{prodNewTrigger(t);return t.key;});
  console.log(JSON.stringify({check_triggers:true,added}));
  return added;
}
function prodNewTrigger(tab){
  const b=ScriptApp.newTrigger(tab.fn).timeBased();
  (tab.minutes>=60?b.everyHours(Math.round(tab.minutes/60)):b.everyMinutes(tab.minutes)).create();
}
/** Lists tab names in the bound sheet (to confirm aliases). */
function listTabs(){const names=SpreadsheetApp.getActiveSpreadsheet().getSheets().map(s=>s.getName());console.log(JSON.stringify(names));return names;}

function prodTabByKey(key){const tab=PROD_TABS.find(t=>t.key===key);if(!tab)throw new Error('unknown_tab_'+key);return tab;}
function prodTabNorm(n){return String(n==null?'':n).replace(/\s+/g,' ').trim().toLowerCase();}
function prodFindSheet(ss,tab){for(const name of tab.names){const s=ss.getSheetByName(name);if(s)return s;}const want=tab.names.map(prodTabNorm);return ss.getSheets().find(s=>want.includes(prodTabNorm(s.getName())))||null;}

/** One tab run: own lock, own state, status written at start and end (also on failure). */
function prodRunTab(key){
  const tab=prodTabByKey(key), started=Date.now(), props=PropertiesService.getScriptProperties();
  const url=String(props.getProperty('INGEST_URL')||'').trim(), secret=props.getProperty('SYNC_SECRET');
  if(!url||!secret) throw new Error('missing_script_properties');
  const ctx={tab,props,url,secret,started,log:{tab:key}};
  const lock=prodTabLock(key);
  if(!lock){console.log(JSON.stringify({tab:key,status:'busy'}));return {status:'busy'};} // r1 C: busy never overwrites the running tab's status
  try{
    prodStatus(ctx,{status:'partial',stage:'L1'});
    const ss=SpreadsheetApp.getActiveSpreadsheet();
    if(!ss) throw new Error('spreadsheet_binding_required');
    const sheet=prodFindSheet(ss,tab);
    if(!sheet) return prodFinish(ctx,{status:'missing_tab',stage:'L1',error_code:'missing_tab',error_message:'none of: '+tab.names.join(' | ')});
    return prodSyncTab(ctx,sheet);
  }catch(e){
    const msg=String(e&&e.message||e);
    prodErrState(ctx,'add');
    return prodFinish(ctx,{status:'error',stage:ctx.stage||'L1',error_code:ctx.errorCode||msg.slice(0,60),error_message:msg});
  }finally{lock.releaseLock();}
}
/** Per-tab lock: a document-level lock is shared, so we keep a short-lived per-tab flag in a script lock. */
function prodTabLock(key){
  const lock=LockService.getScriptLock();
  if(!lock.tryLock(10000)) return null;
  const props=PropertiesService.getScriptProperties(), flag='running_'+key, now=Date.now();
  const busyAt=Number(props.getProperty(flag)||0);
  if(busyAt&&now-busyAt<6*60000){lock.releaseLock();return null;}
  props.setProperty(flag,String(now));lock.releaseLock();
  return {releaseLock(){props.deleteProperty(flag);}};
}
function prodStatus(ctx,fields){
  try{return prodRequest(ctx.url,ctx.secret,{action:'status',sync_id:ctx.syncId||prodResumeSyncId(ctx)||Utilities.getUuid(),tab:ctx.tab.key,fields});}
  catch(e){console.log(JSON.stringify({tab:ctx.tab.key,status_write_failed:String(e&&e.message||e)}));return null;}
}
function prodFinish(ctx,fields){
  const out=Object.assign({},fields);
  if(ctx.sheetRows!=null&&out.sheet_rows==null) out.sheet_rows=ctx.sheetRows;
  if(ctx.retries) out.retry_count=ctx.retries;
  if(out.status!=='error'&&out.status!=='busy') prodErrState(ctx,'clear');
  prodStatus(ctx,out);
  console.log(JSON.stringify(Object.assign(ctx.log,out,{total_ms:Date.now()-ctx.started})));
  return out;
}
/** err_<tab> = {n, at, hash}. 3 errors in a row pause the tab 1 h unless the data hash changes. */
function prodErrState(ctx,op,hash){
  const k='err_'+ctx.tab.key, p=ctx.props;
  let s={n:0,at:0,hash:''};try{s=Object.assign(s,JSON.parse(p.getProperty(k)||'{}'));}catch(_){}
  if(op==='add'){s.n+=1;s.at=Date.now();s.hash=ctx.hash||s.hash;p.setProperty(k,JSON.stringify(s));return s;}
  if(op==='clear'){if(s.n)p.deleteProperty(k);return null;}
  return s.n>=3&&Date.now()-s.at<PROD_ERROR_PAUSE_MS&&s.hash===hash; // op==='paused'
}
function prodSyncTab(ctx,sheet){
  const {tab,props,log}=ctx;
  ctx.stage='L1';let t=Date.now();
  const last=prodLastDataRow(sheet,tab.start);
  const values=last>1?sheet.getRange(2,tab.start,last-1,tab.width).getValues():[];
  log.read_ms=Date.now()-t;
  ctx.stage='L2';t=Date.now();
  let rows=values.map(row=>prodNormalizeRow(tab,row)).filter(row=>!row._blank).map(row=>{delete row._blank;return row;});
  ctx.sheetRows=rows.length; // non-blank key rows in the sheet
  if(tab.key==='stock_remaining'){ // r2 S1: DB keeps one row per (snapshot_date,item_code); count the sheet the same way
    const keys=new Set(rows.map(r=>String(r.snapshot_date)+'|'+String(r.item_code??'')));
    log.duplicate_keys=rows.length-keys.size;ctx.sheetRows=keys.size;
  }
  if(!rows.length) return prodFinish(ctx,{status:'skipped_health',stage:'L2',error_code:'empty_snapshot',sheet_rows:0});
  const health=prodHealth(tab,rows);
  if(!health.ok) return prodFinish(ctx,{status:'skipped_health',stage:'L2',error_code:health.reason});
  if(tab.aggregate){log.sheet_rows_raw=rows.length;rows=prodAggregateTop10(rows);ctx.sheetRows=rows.length;} // top10: compare aggregated rows
  const hash=prodHash(rows), hashKey='hash_'+tab.key;ctx.hash=hash;
  log.normalize_ms=Date.now()-t;
  if(props.getProperty(hashKey)===hash){props.deleteProperty('resume_'+tab.key);return prodFinish(ctx,{status:'unchanged',stage:'L2',sent_rows:0});} // db_rows kept from last real commit
  if(prodErrState(ctx,'paused',hash)) return prodFinish(ctx,{status:'error',stage:'L2',error_code:'paused_after_3_errors',error_message:'paused 1 h after 3 errors; resumes early if data changes'});
  // L3 resumable send
  ctx.stage='L3';t=Date.now();
  const chunks=prodChunks(rows), resumeKey='resume_'+tab.key;
  let resume=null;try{resume=JSON.parse(props.getProperty(resumeKey)||'null');}catch(_){}
  if(!resume||resume.hash!==hash||resume.chunks!==chunks.length||Date.now()-resume.at>PROD_RESUME_TTL_MS){
    resume={sync_id:Utilities.getUuid(),hash,chunks:chunks.length,at:Date.now()};
    props.setProperty(resumeKey,JSON.stringify(resume));
  }
  ctx.syncId=resume.sync_id;
  let next=0;
  if(chunks.length>1){const r=prodRequestCounted(ctx,{action:'resume',sync_id:resume.sync_id,tab:tab.key});next=Math.max(0,Math.min(Number(r&&r.next_seq)||0,chunks.length));}
  log.resume_from=next;
  for(let seq=next;seq<chunks.length;seq++){
    if(Date.now()-ctx.started>PROD_SEND_DEADLINE_MS){
      log.send_ms=Date.now()-t;
      return prodFinish(ctx,{status:'partial',stage:'L3',sync_id:resume.sync_id,next_seq:seq,sent_rows:prodRowsBefore(chunks,seq),error_code:'deadline_resume_next_run'});
    }
    prodRequestCounted(ctx,{action:'stage',sync_id:resume.sync_id,tab:tab.key,seq,rows:chunks[seq]});
  }
  log.send_ms=Date.now()-t;
  // L4 commit (+ L5 summary inside the RPC)
  ctx.stage='L4';
  const result=prodRequestCounted(ctx,{action:'commit',sync_id:resume.sync_id,tab:tab.key,chunk_count:chunks.length,row_count:rows.length,tab_hash:hash});
  if(!result||result.ok!==true){ctx.errorCode=String(result&&(result.skipped_reason||result.error)||'commit_not_ok');throw new Error('commit_not_ok_'+tab.key);}
  props.deleteProperty(resumeKey); // committed: stage rows are gone, never resume this sync_id
  // r1 A: db_rows must be the real count from the DB; no fallback to rows sent.
  // r2 B1: save the hash only after a valid DB count, so a missing count re-commits next run (never hidden as unchanged).
  const dbRows=Number(result.db_rows);
  if(result.db_rows==null||!Number.isInteger(dbRows)||dbRows<0){props.deleteProperty(hashKey);return prodFinish(ctx,{status:'partial',stage:'L4',sync_id:resume.sync_id,next_seq:0,sent_rows:rows.length,error_code:'db_count_unavailable'});}
  props.setProperty(hashKey,hash);
  const out=prodFinish(ctx,{status:'ok',stage:'L5',sync_id:resume.sync_id,next_seq:0,sent_rows:rows.length,db_rows:dbRows});
  if(tab.key==='overview') prodStallCheck(ctx); // r1 E: DB stall check caller (in case pg_cron is not installed)
  return out;
}
/** sync_id of an in-progress resumable send, so start/error status rows carry the real id (r1 D). */
function prodResumeSyncId(ctx){try{const r=JSON.parse(ctx.props.getProperty('resume_'+ctx.tab.key)||'null');return r&&r.sync_id||null;}catch(_){return null;}}
function prodStallCheck(ctx){try{prodRequest(ctx.url,ctx.secret,{action:'stall_check',sync_id:Utilities.getUuid(),tab:ctx.tab.key});}catch(e){console.log(JSON.stringify({stall_check_failed:String(e&&e.message||e)}));}}
function prodRowsBefore(chunks,seq){let n=0;for(let i=0;i<seq;i++)n+=chunks[i].length;return n;}
function prodRequestCounted(ctx,payload){return prodRequest(ctx.url,ctx.secret,payload,ctx);}

/** Last row with a real value in the key column. Formula blanks ('') do not count. */
function prodLastDataRow(sheet,col){
  const max=sheet.getLastRow();
  if(max<2) return max;
  const keys=sheet.getRange(2,col,max-1,1).getValues();
  for(let i=keys.length-1;i>=0;i--){if(String(keys[i][0]??'').trim()!=='')return i+2;}
  return 1;
}
function prodNormalizeRow(tab,row){
  const raw={},out={};let hasError=false,blank=true;
  tab.fields.forEach((field,i)=>{
    const v=row[i];raw[field]=prodRaw(v);if(String(v??'').trim()!=='')blank=false;
    if(tab.dates.includes(i)){const parsed=prodDate(v);out[field]=parsed.value;if(parsed.error)hasError=true;}
    else if(tab.numbers.includes(i)){const parsed=prodNumber(v,tab.key==='overview'&&i>=1&&i<=14);out[field]=parsed.value;if(parsed.error)hasError=true;}
    else {const text=prodText(v);if(/^#(REF|N\/A|VALUE|DIV\/0|ERROR)!$/.test(text)||text==='Loading...'){out[field]=null;hasError=true;}else out[field]=text;}
  });
  if(tab.key==='actual_receive'){
    const duration=prodDuration(row[2]);out.total_time_seconds=duration.value;if(duration.error)hasError=true;delete out.total_time;
  }
  if(tab.key==='receive_location'&&out.edit_loc)out.edit_loc=out.edit_loc.toUpperCase();
  if(tab.key==='top10_daily'&&(!out.model||out.model==='#N/A'))out.model='UNKNOWN';
  out.has_error=hasError;out.raw_data=raw;out._blank=blank;
  return out;
}
function prodRaw(v){return v instanceof Date?Utilities.formatDate(v,PROD_TZ,'yyyy-MM-dd'):v==null?'':String(v);}
function prodText(v){if(v==null)return '';return String(v).replace(/\u00a0/g,' ').replace(/\s+/g,' ').trim();}
function prodDate(v){
  if(v===''||v==null)return {value:null,error:false};
  let y,m,d;
  if(v instanceof Date){const s=Utilities.formatDate(v,PROD_TZ,'yyyy-MM-dd').split('-').map(Number);[y,m,d]=s;}
  else if(typeof v==='number'){const dt=new Date(Date.UTC(1899,11,30)+Math.floor(v)*86400000);[y,m,d]=[dt.getUTCFullYear(),dt.getUTCMonth()+1,dt.getUTCDate()];}
  else {const match=String(v).trim().match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);if(!match)return {value:null,error:true};[y,m,d]=match.slice(1).map(Number);}
  if(y>=2400)y-=543;
  const dt=new Date(Date.UTC(y,m-1,d));
  if(y<2000||y>new Date().getFullYear()+1||dt.getUTCFullYear()!==y||dt.getUTCMonth()!==m-1||dt.getUTCDate()!==d)return {value:null,error:true};
  return {value:Utilities.formatDate(dt,PROD_TZ,'yyyy-MM-dd'),error:false};
}
function prodNumber(v,blankZero){
  if(v===''||v==null)return {value:blankZero?0:null,error:false};
  const s=String(v).trim();if(/^#(REF|N\/A|VALUE|DIV\/0|ERROR)!$/.test(s)||s==='Loading...')return {value:null,error:true};
  const n=Number(s.replace(/[,%\s]/g,''));return Number.isFinite(n)?{value:s.includes('%')?n/100:n,error:false}:{value:null,error:true};
}
function prodDuration(v){
  if(v===''||v==null)return {value:null,error:false};
  if(typeof v==='number'&&Number.isFinite(v))return {value:Math.round(v*86400),error:false};
  const m=String(v).trim().match(/^(\d+):(\d{1,2}):(\d{1,2})$/);return m?{value:Number(m[1])*3600+Number(m[2])*60+Number(m[3]),error:false}:{value:null,error:true};
}
function prodAggregateTop10(rows){
  const map=new Map();for(const r of rows){const key=[r.received_date,r.brand,r.model].join('\u0000');const prev=map.get(key)||{received_date:r.received_date,brand:r.brand,model:r.model,quantity:0,has_error:false,raw_data:{}};prev.quantity+=(Number(r.quantity)||0);prev.has_error=prev.has_error||r.has_error;map.set(key,prev);}
  return [...map.values()];
}
function prodHealth(tab,rows){
  const serialized=JSON.stringify(rows);if(serialized.includes('Loading...'))return {ok:false,reason:'tab_unhealthy'};
  const required=PROD_REQUIRED_KEYS[tab.key]||[];if(rows.some(r=>required.some(key=>r[key]==null||r[key]==='')))return {ok:false,reason:'bad_business_key'};
  const numeric=tab.numbers;for(const i of numeric){const key=tab.fields[i],bad=rows.filter(r=>{const raw=r.raw_data[key];return raw!==''&&raw!=null&&r[key]==null;}).length;if(rows.length&&bad/rows.length>=0.05)return {ok:false,reason:'tab_unhealthy'};}
  return {ok:true};
}
function prodHash(value){return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5,JSON.stringify(value),Utilities.Charset.UTF_8).map(b=>('0'+((b+256)%256).toString(16)).slice(-2)).join('');}
function prodChunks(rows){const out=[];let chunk=[],size=2;for(const row of rows){const n=JSON.stringify(row).length+1;if(chunk.length&&(chunk.length>=PROD_MAX_ROWS_PER_CHUNK||size+n>PROD_CHARS_PER_CHUNK)){out.push(chunk);chunk=[];size=2;}chunk.push(row);size+=n;}if(chunk.length)out.push(chunk);return out;}
/** POST with retry: 3 tries on 429/5xx/network, waits 2s/5s/10s between them; 4xx fails at once. */
function prodRequest(url,secret,payload,ctx){
  const body=JSON.stringify(payload);let last;
  for(let attempt=0;attempt<3;attempt++){
    let status=0,text='';
    try{
      const res=UrlFetchApp.fetch(url,{method:'post',contentType:'application/json',payload:body,headers:{'x-sync-secret':secret},muteHttpExceptions:true});
      status=res.getResponseCode();text=res.getContentText();
    }catch(e){last=new Error('network_'+String(e&&e.message||e).slice(0,80));}
    if(status>=200&&status<300){try{return JSON.parse(text);}catch(_){throw new Error('invalid_ingest_response');}}
    if(status){
      let info={};try{info=JSON.parse(text)||{};}catch(_){}
      const code=info.code?('_'+info.code):'';
      last=new Error('ingest_http_'+status+'_'+String(info.error||'error')+code);
      if(ctx) ctx.errorCode=String(info.code||info.error||('http_'+status));
      if(status<500&&status!==429) throw last; // 4xx: bad payload/secret, no retry
    }
    if(attempt<2){if(ctx)ctx.retries=(ctx.retries||0)+1;Utilities.sleep(PROD_RETRY_WAIT_MS[attempt]);}
  }
  throw new Error('ingest_request_failed_'+String(last&&last.message||'network'));
}

// ---- Manual test: run ONE tab now and show its result line in the log ----
function testOverview(){return syncOverview();}
function testActualReceive(){return syncActualReceive();}
function testReceiveLocation(){return syncReceiveLocation();}
function testTop10(){return syncTop10();}
function testStock(){return syncStock();}

if(typeof module!=='undefined') module.exports={PROD_TABS,prodRunTab,prodSyncTab,prodRequest,prodChunks,prodErrState,setupTriggers,checkTriggers,syncOverview,syncActualReceive,syncReceiveLocation,syncTop10,syncStock};
