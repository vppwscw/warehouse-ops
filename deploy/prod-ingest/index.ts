// Local-only Apps Script ingestion endpoint. Verify JWT is OFF; x-sync-secret is the sole caller gate.
const TABS: Record<string, Set<string>> = {
  overview:new Set(['date','containers','units','containers_wms','units_wms','hours_container','headcount','pick_units','pick_minutes','pick_do','pick_do_minutes','putaway_units','putaway_minutes','putaway_ot_units','putaway_ot_minutes','on_hand','has_error','raw_data']),
  actual_receive:new Set(['container','date_wms','total_time_seconds','hours','units','model','date_actual','headcount','time_type','gate','used_8hrs','has_error','raw_data']),
  receive_location:new Set(['work_date','item_code','description','brand','quantity','model','lpn','vin','container','start_time','end_time','date_wh','minute_value','minute_edit','location_put','edit_loc','within_distance','time_type','has_error','raw_data']),
  top10_daily:new Set(['received_date','brand','model','quantity','has_error','raw_data']),
  stock_remaining:new Set(['snapshot_date','item_code','unit_stock','brand','deduct_order','model','has_error','raw_data'])
};
const DATE_FIELDS: Record<string,Set<string>>={overview:new Set(['date']),actual_receive:new Set(['date_wms','date_actual']),receive_location:new Set(['work_date','date_wh']),top10_daily:new Set(['received_date']),stock_remaining:new Set(['snapshot_date'])};
const NUM_FIELDS: Record<string,Set<string>>={overview:new Set(['containers','units','containers_wms','units_wms','hours_container','headcount','pick_units','pick_minutes','pick_do','pick_do_minutes','putaway_units','putaway_minutes','putaway_ot_units','putaway_ot_minutes','on_hand']),actual_receive:new Set(['total_time_seconds','hours','units','headcount','used_8hrs']),receive_location:new Set(['quantity','minute_edit','within_distance']),top10_daily:new Set(['quantity']),stock_remaining:new Set(['unit_stock','deduct_order'])};
const REQUIRED_FIELDS: Record<string,string[]>={overview:['date'],actual_receive:['container','date_actual'],receive_location:['work_date'],top10_daily:['received_date'],stock_remaining:['snapshot_date','item_code']};
const MAX_BODY=1024*1024, UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json','cache-control':'no-store'}});

async function readBody(req:Request):Promise<Record<string,unknown>>{
  const length=Number(req.headers.get('content-length')||0);if(length>MAX_BODY)throw new Error('body_too_large');
  const bytes=new Uint8Array(await req.arrayBuffer());if(bytes.byteLength>MAX_BODY)throw new Error('body_too_large');
  let value:unknown;try{value=JSON.parse(new TextDecoder().decode(bytes));}catch{throw new Error('invalid_json');}
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('invalid_body');
  return value as Record<string,unknown>;
}
async function equalSecret(a:string,b:string):Promise<boolean>{
  const enc=new TextEncoder(),[x,y]=await Promise.all([crypto.subtle.digest('SHA-256',enc.encode(a)),crypto.subtle.digest('SHA-256',enc.encode(b))]);
  const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];return diff===0;
}
function validateStage(body:Record<string,unknown>){
  const tab=String(body.tab||''),allowed=TABS[tab];if(!allowed)throw new Error('invalid_tab');
  if(!Array.isArray(body.rows)||body.rows.length<1||body.rows.length>2000)throw new Error('invalid_rows');
  for(const row of body.rows){
    if(!row||typeof row!=='object'||Array.isArray(row))throw new Error('invalid_row');
    const values=row as Record<string,unknown>;
    if(REQUIRED_FIELDS[tab].some(key=>values[key]===null||values[key]===undefined||values[key]===''))throw new Error('invalid_business_key');
    for(const [key,value] of Object.entries(values)){
      if(!allowed.has(key))throw new Error('unknown_field');
      if(value===null)continue;
      if(DATE_FIELDS[tab]?.has(key)){
        if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error('invalid_date');
        const [year,month,day]=value.split('-').map(Number),d=new Date(Date.UTC(year,month-1,day));
        if(d.getUTCFullYear()!==year||d.getUTCMonth()!==month-1||d.getUTCDate()!==day)throw new Error('invalid_date');
      }
      else if(NUM_FIELDS[tab]?.has(key)){if(typeof value!=='number'||!Number.isFinite(value))throw new Error('invalid_number');}
      else if(key==='has_error'){if(typeof value!=='boolean')throw new Error('invalid_flag');}
      else if(key==='raw_data'){
        if(typeof value!=='object'||Array.isArray(value)||value===null||Object.keys(value as object).length>32)throw new Error('invalid_raw_data');
        if(Object.values(value as Record<string,unknown>).some(v=>v!==null&&!['string','number','boolean'].includes(typeof v)))throw new Error('invalid_raw_data');
      }else if(typeof value!=='string')throw new Error('invalid_text');
    }
  }
  return tab;
}

const STATUS_VALUES=new Set(['ok','unchanged','partial','missing_tab','skipped_health','busy','error']);
const STAGES=new Set(['L1','L2','L3','L4','L5']);
const STATUS_INT=['sheet_rows','sent_rows','db_rows','retry_count','next_seq'];
function validateStatus(fields:unknown):Record<string,unknown>{
  if(!fields||typeof fields!=='object'||Array.isArray(fields))throw new Error('invalid_status');
  const f=fields as Record<string,unknown>,out:Record<string,unknown>={};
  if(!STATUS_VALUES.has(String(f.status)))throw new Error('invalid_status');out.status=f.status;
  if(f.stage!=null){if(!STAGES.has(String(f.stage)))throw new Error('invalid_stage');out.stage=f.stage;}
  for(const k of STATUS_INT)if(f[k]!=null){const n=Number(f[k]);if(!Number.isInteger(n)||n<0)throw new Error('invalid_'+k);out[k]=n;}
  for(const k of ['error_code','error_message'])if(f[k]!=null)out[k]=String(f[k]).slice(0,k==='error_code'?80:500);
  if(f.sync_id!=null){if(!UUID.test(String(f.sync_id)))throw new Error('invalid_sync_id');out.sync_id=String(f.sync_id);}
  for(const k of Object.keys(f))if(!(k in out)&&f[k]!=null)throw new Error('unknown_status_field');
  return out;
}
type RpcResult={ok:true,data:unknown}|{ok:false,status:number,code:string,message:string};
/** Calls a PostgREST RPC. On failure keeps the PostgREST error code (e.g. 21000, P0001, PGRST202) for the caller. */
async function rpc(supabaseUrl:string,serviceKey:string,name:string,args:Record<string,unknown>):Promise<RpcResult>{
  const response=await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`,{method:'POST',headers:{apikey:serviceKey,authorization:`Bearer ${serviceKey}`,'content-type':'application/json'},body:JSON.stringify(args)});
  const text=await response.text();
  if(!response.ok){let info:Record<string,unknown>={};try{info=JSON.parse(text)||{};}catch{/* not json */}
    return {ok:false,status:response.status,code:String(info.code||`http_${response.status}`).slice(0,40),message:String(info.message||'').slice(0,200)};}
  try{return {ok:true,data:text?JSON.parse(text):null};}catch{return {ok:false,status:502,code:'invalid_rpc_json',message:''};}
}
const rpcFail=(error:string,r:{status:number,code:string,message:string})=>json({error,code:r.code,pg_status:r.status,message:r.message},502);

Deno.serve(async(req:Request)=>{
  if(req.method!=='POST')return json({error:'method_not_allowed'},405);
  if(req.headers.has('origin'))return json({error:'origin_not_allowed'},403);
  const expected=Deno.env.get('PROD_SYNC_SECRET')||'',supabaseUrl=Deno.env.get('SUPABASE_URL')||'',serviceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')||'';
  if(!expected||!supabaseUrl||!serviceKey)return json({error:'server_configuration'},500);
  const given=req.headers.get('x-sync-secret')||'';if(!given||!await equalSecret(given,expected))return json({error:'unauthorized'},401);
  try{
    const body=await readBody(req),action=String(body.action||''),syncId=String(body.sync_id||''),tab=String(body.tab||'');
    if(!UUID.test(syncId))return json({error:'invalid_sync_id'},400);
    if(action==='stage'){
      const safeTab=validateStage(body),seq=Number(body.seq);if(!Number.isInteger(seq)||seq<0)return json({error:'invalid_seq'},400);
      const r=await rpc(supabaseUrl,serviceKey,'prod_stage_rows',{p_sync_id:syncId,p_tab:safeTab,p_seq:seq,p_rows:body.rows});
      if(!r.ok)return rpcFail('stage_failed',r);
      return json({ok:true,accepted:Number(r.data)||0});
    }
    if(action==='commit'){
      if(!TABS[tab])return json({error:'invalid_tab'},400);
      const chunkCount=Number(body.chunk_count),rowCount=Number(body.row_count),hash=String(body.tab_hash||'');
      if(!Number.isInteger(chunkCount)||chunkCount<1||!Number.isInteger(rowCount)||rowCount<1||!/^[a-f0-9]{32}$/i.test(hash))return json({error:'invalid_commit'},400);
      // Stock keeps history: replace only the snapshot dates sent (step 14). Other tabs: full replace.
      const r=tab==='stock_remaining'
        ?await rpc(supabaseUrl,serviceKey,'prod_commit_stock_history',{p_sync_id:syncId,p_chunk_count:chunkCount,p_row_count:rowCount})
        :await rpc(supabaseUrl,serviceKey,'prod_commit_tab',{p_sync_id:syncId,p_tab:tab});
      if(!r.ok)return rpcFail('commit_failed',r);
      if(!r.data||typeof r.data!=='object')return json({error:'invalid_commit_response'},502);
      const out=r.data as Record<string,unknown>;
      // 100% check needs the real DB count (Audit r1 A). Stock RPC returns db_rows itself; other tabs: count prod_raw_<tab>.
      if(out.ok===true&&tab!=='stock_remaining'){const c=await rpc(supabaseUrl,serviceKey,'prod_raw_count',{p_tab:tab});if(c.ok&&Number.isInteger(Number(c.data)))out.db_rows=Number(c.data);}
      return json(out);
    }
    if(action==='status'){
      if(!TABS[tab])return json({error:'invalid_tab'},400);
      const r=await rpc(supabaseUrl,serviceKey,'prod_status_upsert',{p_tab:tab,p_fields:validateStatus(body.fields)});
      if(!r.ok)return rpcFail('status_failed',r);
      return json({ok:true});
    }
    if(action==='resume'){
      if(!TABS[tab])return json({error:'invalid_tab'},400);
      const r=await rpc(supabaseUrl,serviceKey,'prod_stage_resume_point',{p_sync_id:syncId,p_tab:tab});
      if(!r.ok)return rpcFail('resume_failed',r);
      const next=Number(r.data);return json({ok:true,next_seq:Number.isInteger(next)&&next>=0?next:0});
    }
    if(action==='stall_check'){
      const r=await rpc(supabaseUrl,serviceKey,'prod_check_stalls',{});
      if(!r.ok)return rpcFail('stall_check_failed',r);
      return json({ok:true,stalled:Array.isArray(r.data)?r.data:[]});
    }
    if(action==='abort'){
      // Schema step 4 has no abort/cleanup RPC. Avoid direct table DML; report the limitation to the caller.
      return json({error:'abort_rpc_not_available',ok:false},501);
    }
    return json({error:'invalid_action'},400);
  }catch(error){
    const message=error instanceof Error?error.message:'request_failed';
    const status=message==='body_too_large'?413:400;
    return json({error:status===413?'body_too_large':message},status);
  }
});
