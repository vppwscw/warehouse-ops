'use strict';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const runtimeOnly={secret:randomUUID()+randomUUID(),url:'https://example.invalid',serviceKey:randomUUID()+randomUUID()};
const env={PROD_SYNC_SECRET:runtimeOnly.secret,SUPABASE_URL:runtimeOnly.url,SUPABASE_SERVICE_ROLE_KEY:runtimeOnly.serviceKey};
globalThis.Deno={serve(handler){globalThis.__ingestHandler=handler;},env:{get(key){return env[key]||'';}}};
const calls=[];
globalThis.fetch=async(url,init)=>{calls.push({url:String(url),init});return new Response(String(url).endsWith('prod_stage_rows')?'1':JSON.stringify({ok:true,inserted:1,updated:0,deleted:0}),{status:200,headers:{'content-type':'application/json'}});};
await import('../supabase/functions/prod-ingest/index.ts');
const handler=globalThis.__ingestHandler;
const request=(body,headers={})=>new Request('https://function.invalid',{method:'POST',headers:{'content-type':'application/json','x-sync-secret':runtimeOnly.secret,...headers},body:typeof body==='string'?body:JSON.stringify(body)});
const syncId=randomUUID();

let res=await handler(request({action:'stage',sync_id:syncId,tab:'overview',seq:0,rows:[{date:'2026-12-01',units:12,has_error:false,raw_data:{}}]}));
assert.equal(res.status,200);assert.equal((await res.json()).ok,true);assert.equal(calls.length,1);
assert.equal(calls[0].url,`${runtimeOnly.url}/rest/v1/rpc/prod_stage_rows`);
assert.equal(calls[0].init.headers.authorization,`Bearer ${runtimeOnly.serviceKey}`);

res=await handler(request({action:'commit',sync_id:syncId,tab:'overview',chunk_count:1,row_count:1,tab_hash:'0123456789abcdef0123456789abcdef'}));
assert.equal(res.status,200);assert.equal((await res.json()).ok,true);assert.equal(calls.length,2);
assert.equal(calls[1].url,`${runtimeOnly.url}/rest/v1/rpc/prod_commit_tab`);

res=await handler(request({action:'stage',sync_id:syncId,tab:'overview',seq:0,rows:[{unexpected:'reject'}]}));
assert.equal(res.status,400);assert.equal(calls.length,2,'invalid shape must not call database');
res=await handler(new Request('https://function.invalid',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
assert.equal(res.status,401);assert.equal(calls.length,2,'unauthenticated request must not call database');
res=await handler(request({action:'stage',sync_id:syncId,tab:'overview',seq:0,rows:[{date:'2026-12-01'}]},{origin:'https://untrusted.invalid'}));
assert.equal(res.status,403);assert.equal(calls.length,2,'browser origin must not call database');
res=await handler(request({action:'abort',sync_id:syncId,tab:'overview',reason:'test'}));
assert.equal(res.status,501,'abort cleanup is intentionally blocked by the current SQL contract');

console.log('prod-ingest self-check passed: auth, origin, allowlist, stage/commit RPC-only, abort schema guard');
