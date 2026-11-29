// REAL Auth + PostgREST integration. No mock. LOCAL ONLY; four disposable users.
const assert=require('node:assert/strict');
const {randomUUID,randomBytes,createHash}=require('node:crypto');
const {fixtures}=require('./fixtures.cjs');
const root=process.env.T05_API_URL||'http://127.0.0.1:54321';
const url=new URL(root);
if(url.protocol!=='http:'||!['127.0.0.1','localhost'].includes(url.hostname)||url.port!=='54321'||url.pathname!=='/')throw Error('Only isolated local Supabase on loopback:54321 is allowed');
const admin=process.env.T05_SERVICE_ROLE_KEY,anon=process.env.T05_ANON_KEY;
if(!admin||!anon)throw Error('Supply local keys in environment; never print or commit them');
async function request(path,{token=anon,key=anon,method='GET',body}={}){
 const r=await fetch(root+path,{method,headers:{apikey:key,...(token?{Authorization:`Bearer ${token}`} : {}),'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});
 const text=await r.text();let data;try{data=JSON.parse(text)}catch{data=text}
 return {status:r.status,data,path};
}
const ok=r=>{assert.ok(r.status>=200&&r.status<300,`Expected success, HTTP ${r.status}, code ${r.data?.code||r.data?.error_code||''}, ${r.path}, ${r.data?.message||r.data?.msg||''}`);return r.data};
const denied=r=>assert.ok([400,401,403,404,422].includes(r.status),`Expected explicit client rejection, got HTTP ${r.status} at ${r.path}`);
const rest=(t,token,query='')=>request('/rest/v1/'+t+query,{token});
const insert=(t,body)=>request('/rest/v1/'+t,{token:admin,key:admin,method:'POST',body}).then(ok);
const send=(op,token)=>request('/rest/v1/rpc/accept_sync_operation',{token,method:'POST',body:{p_operation:JSON.stringify(op)}});
const hash=p=>createHash('sha256').update(JSON.stringify(p)).digest('hex');
function edit(op,fn){const x=structuredClone(op);x.operation_id=randomUUID();fn(x);x.payload_hash=hash(x.payload);return x}
async function user(){
 const email=`t05-${randomUUID()}@example.invalid`,password=randomBytes(36).toString('base64url');
 const created=ok(await request('/auth/v1/admin/users',{key:admin,token:admin,method:'POST',body:{email,password,email_confirm:true}}));
 const session=ok(await request('/auth/v1/token?grant_type=password',{method:'POST',body:{email,password}}));
 assert.ok(session.access_token);return {id:created.id,token:session.access_token};
}
(async()=>{
 const student=await user(),parent=await user(),otherStudent=await user(),stranger=await user();
 const lid=randomUUID(),otherLid=randomUUID();
 await insert('learners',[{id:lid,display_name:'T05 local student'},{id:otherLid,display_name:'T05 negative fixture'}]);
 await insert('learner_access',[{learner_id:lid,auth_user_id:student.id,role:'student'},{learner_id:lid,auth_user_id:parent.id,role:'parent'},{learner_id:otherLid,auth_user_id:otherStudent.id,role:'student'}]);
 const f=await fixtures(student.id,lid),g=await fixtures(otherStudent.id,otherLid),secondDevice=randomUUID();
 await insert('devices',[{id:f.device,learner_id:lid,auth_user_id:student.id},{id:secondDevice,learner_id:lid,auth_user_id:student.id},{id:g.device,learner_id:otherLid,auth_user_id:otherStudent.id}]);
 const enroll=(id,token, extra={})=>request('/rest/v1/rpc/register_student_device',{token,method:'POST',body:{p_device_id:id,...extra}});
 const newDevice=randomUUID();
 for(const token of [parent.token,stranger.token])assert.equal((await enroll(newDevice,token)).status,403);
 for(const token of [anon,null])denied(await enroll(newDevice,token));
 assert.equal((await enroll(g.device,student.token)).status,403);
 denied(await enroll(newDevice,student.token,{p_learner_id:otherLid}));
 assert.equal((await enroll(null,student.token)).status,422);
 const enrollmentRace=await Promise.all(Array.from({length:4},()=>enroll(newDevice,student.token)));
 enrollmentRace.forEach(r=>assert.deepEqual(ok(r),{profile_id:student.id,learner_id:lid,device_id:newDevice}));
 assert.equal(ok(await rest('devices',student.token,'?id=eq.'+newDevice)).length,1);
 await request('/rest/v1/devices?id=eq.'+newDevice,{token:admin,key:admin,method:'PATCH',body:{revoked_at:new Date().toISOString()}}).then(ok);
 assert.equal((await enroll(newDevice,student.token)).status,403);
 assert.ok(ok(await rest('devices',student.token,'?id=eq.'+newDevice))[0].revoked_at);
 const extraLearner=randomUUID();
 await insert('learners',{id:extraLearner,display_name:'T05 ambiguous-link fixture'});
 await insert('learner_access',{learner_id:extraLearner,auth_user_id:otherStudent.id,role:'student'});
 assert.equal((await enroll(randomUUID(),otherStudent.token)).status,403);
 await request('/rest/v1/learner_access?learner_id=eq.'+extraLearner,{token:admin,key:admin,method:'DELETE'}).then(ok);
 console.log('PASS real JWT: device enrollment with assigned own link, concurrent idempotency, anonymous/parent/stranger/foreign/revoked/ambiguous rejection');
 // Registration disabled, including a user attempting to supply its own role metadata.
 denied(await request('/auth/v1/signup',{method:'POST',body:{email:`t05-${randomUUID()}@example.invalid`,password:randomBytes(36).toString('base64url'),data:{role:'student',learner_id:lid}}}));
 const first=f.operations[0],otherFirst=g.operations[0];
 const freshRace=await Promise.all(Array.from({length:6},()=>send(otherFirst,otherStudent.token)));
 const freshAck=ok(freshRace[0]);freshRace.forEach(r=>assert.deepEqual(ok(r),freshAck));
 assert.equal(ok(await rest('sync_operations',otherStudent.token)).length,1);
 const ack=ok(await send(first,student.token));
 assert.deepEqual(ok(await send(first,student.token)),ack); // discard first ACK, retry exact bytes
 const concurrent=await Promise.all(Array.from({length:6},()=>send(first,student.token)));
 concurrent.forEach(r=>assert.deepEqual(ok(r),ack));
 const changed=structuredClone(first);changed.payload.raw.extra='changed';changed.payload_hash=hash(changed.payload);
 assert.equal((await send(changed,student.token)).status,422);
 for(const token of [parent.token,stranger.token,otherStudent.token])assert.equal((await send(first,token)).status,403);
 denied(await send(first,anon));
 denied(await send(first,null));
 assert.equal((await send(edit(first,x=>x.profile_id=parent.id),parent.token)).status,403);
 assert.equal((await send(edit(first,x=>x.learner_id=otherLid),student.token)).status,403);
 assert.equal((await send(edit(first,x=>x.device_id=g.device),student.token)).status,403);
 assert.equal((await send(edit(first,x=>x.device_id=randomUUID()),student.token)).status,403);
 assert.equal((await send(edit(first,x=>x.payload.attempt_id=randomUUID()),student.token)).status,422);
 assert.equal((await send(edit(first,x=>x.schema_version=2),student.token)).status,422);
 assert.equal((await send(edit(first,x=>{x.content_version='future';x.payload.content_version='future'}),student.token)).status,422);
 const badHash=edit(first,()=>{});badHash.payload_hash='0'.repeat(64);assert.equal((await send(badHash,student.token)).status,422);
 denied(await request('/rest/v1/rpc/responses',{token:student.token,method:'POST',body:{p:first.payload}}));
 const next=f.operations.find(x=>x.attempt_id===first.attempt_id&&x.revision===2);
 assert.equal((await send(edit(next,x=>x.device_id=secondDevice),student.token)).status,409);
 // A foreign native ID must not resolve to the other learner's server attempt.
 const stolen=edit(next,x=>{x.attempt_id=otherFirst.attempt_id;x.payload.attempt_id=x.attempt_id;x.payload.raw.id=x.attempt_id});
 assert.equal((await send(stolen,student.token)).status,409);
 assert.equal(ok(await rest('attempts',otherStudent.token))[0].revision,1);
 assert.equal((await send(edit(next,x=>{x.base_revision=8;x.revision=9}),student.token)).status,409);
 // Competing distinct operations on one base: exactly one accepted, loser 409.
 const a=edit(next,()=>{}),b=edit(next,()=>{});
 const race=await Promise.all([send(a,student.token),send(b,student.token)]);
 assert.deepEqual(race.map(x=>x.status).sort(),[200,409]);
 assert.equal((await send(edit(first,()=>{}),student.token)).status,409);
 for(const op of f.operations.filter(x=>!(x.attempt_id===first.attempt_id&&x.revision<=2)))ok(await send(op,student.token));
 console.log('PASS real JWT: all four T03 sources, revisions, ownership, retries and concurrent requests');
 // Read matrix on EVERY exposed table, including technical ones; seed import admin-only.
 await insert('migration_imports',[{id:randomUUID(),learner_id:lid,source_device_id:f.device,source_hash:'a'.repeat(64),source_schema_version:1,status:'pending'},
  {id:randomUUID(),learner_id:otherLid,source_device_id:g.device,source_hash:'b'.repeat(64),source_schema_version:1,status:'pending'}]);
 const tables=['learners','learner_access','devices','attempts','responses','attempt_checkpoints','migration_imports','sync_operations'];
 for(const t of tables){
  const idcol=t==='learners'?'id':'learner_id';
  for(const u of [student,parent]){
   const rows=ok(await rest(t,u.token));assert.ok(rows.length,`${t}: linked user should see fixture`);
   assert.ok(rows.every(r=>r[idcol]===lid),`${t}: leaked another learner`);
  }
  assert.deepEqual(ok(await rest(t,stranger.token)),[]);
  assert.ok(ok(await rest(t,otherStudent.token)).every(r=>r[idcol]===otherLid));
  denied(await rest(t,anon));
  denied(await rest(t,null));
  const sample=ok(await rest(t,student.token))[0];
  for(const u of [student,parent,stranger])for(const method of ['POST','PATCH','DELETE']){
   denied(await request('/rest/v1/'+t+(method==='POST'?'':`?${idcol}=eq.${lid}`),{token:u.token,method,body:method==='DELETE'?undefined:sample}));
  }
 }
 console.log('PASS real JWT: complete RLS read matrix and direct-write bypass denial');
 const attempts=ok(await rest('attempts',student.token));
 const done=f.operations.filter(x=>x.attempt_id===first.attempt_id).at(-1);
 assert.equal(done.payload.status,'completed');
 assert.equal((await send(edit(done,x=>{x.base_revision=x.revision;x.revision++}),student.token)).status,409);
 // Preserve first AND corrections in still-active Hanzi; independent M01 remains sendable.
 const hz=f.operations.filter(x=>x.source==='legacy_hanzi').at(-1);
 assert.ok(hz.payload.raw.records[0].practice.length);
 for(const mutate of [r=>r.first.errors++,r=>r.first.extra='changed',r=>r.practice[0].errors++,r=>r.practice.pop(),r=>r.modelViews.pop()]){
  const bad=edit(hz,x=>{x.base_revision=x.revision;x.revision++;mutate(x.payload.raw.records[0])});
  assert.equal((await send(bad,student.token)).status,422);
 }
 const abandoned=edit(hz,x=>{x.base_revision=x.revision;x.revision++;x.payload.status='abandoned'});
 ok(await send(abandoned,student.token));
 assert.equal((await send(edit(abandoned,x=>{x.base_revision=x.revision;x.revision++;x.payload.status='in_progress'}),student.token)).status,409);
 const m=f.operations.filter(x=>x.source==='m01').at(-1);
 for(const mutate of [r=>r.first.errors++,r=>r.corrections[0].errors++]){
  assert.equal((await send(edit(m,x=>{x.base_revision=x.revision;x.revision++;mutate(x.payload.raw.answers[0])}),student.token)).status,422);
 }
 ok(await send(edit(m,x=>{x.base_revision=x.revision;x.revision++}),student.token));
 // Failure AFTER inserts: invalid date at final attempt update aborts whole RPC.
 const broken=edit(next,x=>{x.attempt_id=randomUUID();x.payload.attempt_id=x.attempt_id;x.payload.raw.id=x.attempt_id;x.base_revision=0;x.revision=1;x.payload.raw.startedAt='not-a-date'});
 const before={};for(const t of ['attempts','responses','attempt_checkpoints','sync_operations'])before[t]=ok(await rest(t,student.token,'?order='+ (t==='attempt_checkpoints'?'attempt_id':t==='sync_operations'?'operation_id':'id')));
 assert.equal((await send(broken,student.token)).status,422);
 for(const t of Object.keys(before))assert.deepEqual(ok(await rest(t,student.token,'?order='+ (t==='attempt_checkpoints'?'attempt_id':t==='sync_operations'?'operation_id':'id'))),before[t]);
 assert.ok(attempts.length>=4);
 console.log('PASS real JWT: immutable results/corrections, independent attempt, full transaction rollback');
 console.log('T05 API integration passed. Disposable fixture users remain in this LOCAL stack; stop it when finished.');
})().catch(e=>{console.error('T05 integration FAILED:',e.message);console.error(e.stack?.split('\n').filter(x=>x.includes('api.cjs')).slice(0,3).join('\n'));process.exitCode=1});
