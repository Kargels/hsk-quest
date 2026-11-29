// Real local Auth/RLS reader, two isolated browser contexts. No personal records.
const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),{randomUUID,randomBytes,createHash}=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),{start}=require('./sync-server.cjs'),{fixture}=require('./import-fixture.cjs');
async function until(fn,label='condition'){for(let i=0;i<240;i++){if(await fn())return;await new Promise(r=>setTimeout(r,250))}throw Error('Timeout '+label)}
async function main(){
 const stat=spawnSync('supabase',['status','-o','json'],{encoding:'utf8'});assert.equal(stat.status,0);const keys=JSON.parse(stat.stdout);assert.match(keys.API_URL,/^http:\/\/(127\.0\.0\.1|localhost):54321$/);
 async function call(path,method='GET',body,token=keys.SERVICE_ROLE_KEY){const r=await fetch(keys.API_URL+path,{method,headers:{apikey:token===keys.SERVICE_ROLE_KEY?keys.SERVICE_ROLE_KEY:keys.ANON_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});let data;try{data=await r.json()}catch{}return {status:r.status,data}}
 const ok=r=>{assert.ok(r.status>=200&&r.status<300,`HTTP ${r.status}: ${r.data?.code||''} ${r.data?.message||''}`);return r.data};
 const admin=async(p,m,b)=>ok(await call('/rest/v1/'+p,m,b));
 async function user(){const email=`t08-${randomUUID()}@example.invalid`,password=randomBytes(32).toString('base64url'),u=ok(await call('/auth/v1/admin/users','POST',{email,password,email_confirm:true}));return {id:u.id,email,password}}
 const student=await user(),parent=await user(),stranger=await user(),parent2=await user(),lid=randomUUID(),foreign=randomUUID();
 await admin('learners','POST',[{id:lid,display_name:'Тестовый ученик <img src=x onerror=alert(1)>',timezone:'Asia/Tokyo'},{id:foreign,display_name:'Другой синтетический ученик',timezone:'UTC'}]);
 await admin('learner_access','POST',[{learner_id:lid,auth_user_id:student.id,role:'student'},{learner_id:lid,auth_user_id:parent.id,role:'parent'},{learner_id:foreign,auth_user_id:parent2.id,role:'parent'}]);
 const server=await start({url:keys.API_URL,publicKey:keys.PUBLISHABLE_KEY||keys.ANON_KEY});let browser;
 try{
  browser=await chromium.launch({headless:true,channel:'chrome',timeout:30000});
  const sc=await browser.newContext({viewport:{width:390,height:844}}),pc=await browser.newContext({viewport:{width:390,height:844}});
  const s=await sc.newPage(),p=await pc.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));s.on('pageerror',e=>errors.push(e.message));
  const ready=()=>s.waitForFunction(()=>typeof state!=='undefined'&&!!state&&!busy);
  async function parentLogin(u){await p.locator('#parent-email').fill(u.email);await p.locator('#parent-password').fill(u.password);await p.locator('#parent-password').press('Enter');await until(()=>p.locator('#parent-account').innerText().then(t=>t===u.email),'parent login')}
  async function loaded(){await until(()=>p.locator('#parent-status').innerText().then(t=>t==='Кабинет обновлён.'||t.startsWith('Офлайн:')),'dashboard loaded')}
  const parentToken=()=>p.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-parent-auth-v1:'));return JSON.parse(localStorage.getItem(k)).session.access_token});
  await p.goto(server.url+'parent.html');await parentLogin(parent);await loaded();assert.equal(await p.locator('#summary-total').innerText(),'0');
  const initial=ok(await call('/rest/v1/rpc/parent_dashboard','POST',{p_learner:lid,p_days:7},await parentToken())),serverNow=Date.parse(initial.queried_at);
  const tokyo=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(serverNow)),parts=Object.fromEntries(tokyo.map(x=>[x.type,x.value]));
  const midnight=Date.UTC(+parts.year,+parts.month-1,+parts.day)-9*3600000,lower7=midnight-6*86400000,lower30=midnight-29*86400000,upper=midnight+86400000;
  assert.equal(Date.parse(initial.period_from),lower7);assert.equal(Date.parse(initial.period_until),upper);
  await s.goto(server.url);await ready();
  const original=await fixture();
  await s.evaluate(()=>navigate('progress'));
  await s.locator('#backup-file').setInputFiles({
   name:'synthetic-history.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(original))
  });
  await s.locator('[data-action="backup-confirm"]').click();
  await until(()=>s.evaluate(async()=>!!(await HSKStorage.read(db))?.m01?.attempts?.length),'T01 restore');
  await s.evaluate(()=>navigate('home'));
  await s.locator('#sync-email').fill(student.email);await s.locator('#sync-password').fill(student.password);await s.locator('[data-action="sync-login"]').click();await s.locator('[data-action="sync-logout"]').waitFor();
  const device=await s.evaluate(()=>HSKSync.installationId());
  const devices=()=>admin('devices?learner_id=eq.'+lid);
  assert.deepEqual(await devices(),[], 'Signing in never enrolls a device');
  await s.locator('[data-action="sync-import-preview"]').click();await s.locator('#sync-import-owner').waitFor();
  assert.deepEqual(await devices(),[], 'Preview never enrolls a device');
  await s.locator('#sync-import-owner').check();await s.locator('[data-action="sync-import-confirm"]').click();
  const queue=()=>s.evaluate(()=>HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)}));
  const drained=()=>until(async()=>!(await queue()).length,'student queue');
  await until(()=>s.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');return !!c?.import_id&&(await HSKStorage.metadata(db,'import:'+c.import_id))?.status==='completed'}),'T07 import verified');
  assert.deepEqual((await devices()).map(d=>[d.id,d.auth_user_id]),[[device,student.id]]);
  const imported=await admin('attempts?learner_id=eq.'+lid);
  // New actual app answers in each source, independently of the imported baseline.
  await s.evaluate(async()=>{
   await act('resume');await act('next');selection=0;await act('check');
   await act('py-resume');pinyinDraft.input='wrong';pinyinDraft.tones=pinyinDraft.tones.map(()=>1);await act('py-continue');await act('py-check');await act('py-correct');pinyinDraft.input=PINYIN_WORDS[pinyinDraft.wordId].syllables.join('');pinyinDraft.tones=[...PINYIN_WORDS[pinyinDraft.wordId].tones];await act('py-continue');await act('py-check');
   await act('hz-resume');await act('hz-giveup');await act('hz-model');await act('hz-practice');await act('hz-giveup');
   await act('m01-start-L01');let a=m01Active(),w=M01_DATA.words[m01Step(a).word];a.draft.input='wrong';a.draft.tones=w.tones.map(()=>1);a.draft.stage='tones';await act('m01-check');await act('m01-practice');a=m01Active();w=M01_DATA.words[m01Step(a).word];a.draft.input=w.syllables.join('');a.draft.tones=[...w.tones];a.draft.stage='tones';await act('m01-check');navigate('home');
  });await drained();
  // Finish the restored daily session and complete a separate new repeat without pressing retry sync.
  const freshAttempt=await s.evaluate(async()=>{
   async function finishDaily(){
    const max=state.session.items.length;
    for(let i=0;i<max&&state.session;i++){
     const s=state.session;
     if(s.answers.length===s.cursor){selection=0;await act('check')}
     await act('next');
    }
    if(state.session)throw Error('Daily practice did not complete');
   }
   await act('resume');await finishDaily();
   await act('retry');const nativeId=state.session.id;await finishDaily();navigate('home');
   return nativeId;
  });
  await drained();
  const synced=await admin('attempts?learner_id=eq.'+lid);
  const fresh=synced.find(a=>a.native_id===freshAttempt);
  assert.ok(fresh?.status==='completed'&&fresh.source==='legacy_daily','New completed repeat reached PostgreSQL');
  assert.ok(!imported.some(a=>a.id===fresh.id));
  const freshAnswers=await admin('responses?attempt_id=eq.'+fresh.id);
  const freshLocal=await s.evaluate(id=>state.sessions.find(x=>x.id===id).answers,freshAttempt);
  assert.equal(freshAnswers.length,freshLocal.length);
  for(const answer of freshLocal)assert.ok(freshAnswers.some(x=>require('node:util').isDeepStrictEqual(x.payload,answer)));
  const studentToken=await s.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));return JSON.parse(localStorage.getItem(k)).session.access_token});
  const basePayloads=await s.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');return HSKAdapters.prepare({},HSKImport.normalize(state,c.id_map))});
  const base=basePayloads.find(x=>x.payload.source==='m01'&&x.payload.status==='completed').payload;
  // Add repeat history through real user RPC for pagination and exact Tokyo date boundaries.
  const times=[lower7-1,lower7,upper-1,upper,lower30-1,lower30,...Array.from({length:23},(_,i)=>midnight-86400000+i*1000)];
  for(const [index,time] of times.entries()){
   const payload=structuredClone(base),id=randomUUID(),delta=time-Date.parse(base.raw.startedAt);
   function shift(x){if(Array.isArray(x))return x.map(shift);if(x&&typeof x==='object')return Object.fromEntries(Object.entries(x).map(([k,v])=>[k,shift(v)]));if(typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T.*Z$/.test(x))return new Date(Date.parse(x)+delta).toISOString();return x}
   payload.raw=shift(payload.raw);payload.raw.id=id;payload.attempt_id=id;
   const op={operation_id:randomUUID(),profile_id:student.id,learner_id:lid,device_id:device,source:payload.source,attempt_id:id,schema_version:1,content_version:payload.content_version,base_revision:0,revision:1,payload_hash:createHash('sha256').update(JSON.stringify(payload)).digest('hex'),payload};
   ok(await call('/rest/v1/rpc/accept_sync_operation','POST',{p_operation:JSON.stringify(op)},studentToken));
  }
  const interrupted=structuredClone(base);interrupted.raw.id=randomUUID();interrupted.attempt_id=interrupted.raw.id;interrupted.raw.endedAt=null;interrupted.raw.abandonedAt=new Date(serverNow).toISOString();interrupted.status='abandoned';
  const interruptedOp={operation_id:randomUUID(),profile_id:student.id,learner_id:lid,device_id:device,source:'m01',attempt_id:interrupted.attempt_id,schema_version:1,content_version:interrupted.content_version,base_revision:0,revision:1,payload_hash:createHash('sha256').update(JSON.stringify(interrupted)).digest('hex'),payload:interrupted};
  ok(await call('/rest/v1/rpc/accept_sync_operation','POST',{p_operation:JSON.stringify(interruptedOp)},studentToken));
  // Unknown historical sync time is not silently substituted: use an isolated fixture learner with no receipts.
  const unknown=randomUUID();await admin('learners','POST',{id:unknown,display_name:'Исторический тест без квитанций',timezone:'UTC'});await admin('learner_access','POST',[{learner_id:unknown,auth_user_id:parent.id,role:'parent'}]);
  const oldDevice=randomUUID(),oldAttempt=randomUUID();await admin('learner_access','POST',{learner_id:unknown,auth_user_id:student.id,role:'student'});await admin('devices','POST',{id:oldDevice,learner_id:unknown,auth_user_id:student.id});
  await admin('attempts','POST',{id:oldAttempt,learner_id:unknown,native_id:'historical-without-receipt',source:'legacy_daily',lesson_id:'historical-day',content_version:'legacy-v0.5.1',scoring_version:1,status:'completed',writer_device_id:oldDevice,revision:1,started_at:'2020-01-01T00:00:00Z',ended_at:'2020-01-01T01:00:00Z',server_updated_at:'2021-01-01T00:00:00Z'});
  await admin('attempt_checkpoints','POST',{attempt_id:oldAttempt,learner_id:unknown,revision:1,payload:{raw:{}}});
  // Capture exact learning state/queue/server results before any dashboard browsing.
  const beforeLocal=await s.evaluate(async()=>({state:await HSKStorage.read(db),queue:await HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)})}));
  const attempts=await admin('attempts?learner_id=eq.'+lid),responses=await admin('responses?learner_id=eq.'+lid),checkpoints=await admin('attempt_checkpoints?learner_id=eq.'+lid);
  const operations=await admin('sync_operations?learner_id=eq.'+lid),imports=await admin('migration_import_items?learner_id=eq.'+lid);
  function expected(days){const lower=days===7?lower7:lower30;return attempts.filter(x=>!days||x.started_at&&Date.parse(x.started_at)>=lower&&Date.parse(x.started_at)<upper)}
  async function compare(days){const selected=expected(days);assert.equal(Number(await p.locator('#summary-total').innerText()),selected.length);assert.equal(Number(await p.locator('#summary-completed').innerText()),selected.filter(x=>x.status==='completed').length);assert.equal(Number(await p.locator('#summary-active').innerText()),selected.filter(x=>x.status==='in_progress').length);assert.equal(Number(await p.locator('#summary-abandoned').innerText()),selected.filter(x=>x.status==='abandoned').length);assert.equal(Number(await p.locator('#summary-unfinished').innerText()),selected.filter(x=>x.status!=='completed').length);assert.equal(Number(await p.locator('#summary-unique-m01').innerText()),new Set(selected.filter(x=>x.source==='m01'&&x.status==='completed').map(x=>x.module_id+':'+x.lesson_id)).size);assert.equal(Number(await p.locator('#summary-unique-daily').innerText()),1);assert.equal(await p.locator('[data-attempt]').count(),Math.min(selected.length,10))}
  let reads=0;p.on('request',r=>{if(r.url().includes('/rpc/parent_dashboard'))reads++});const beforeVisibility=reads;await p.bringToFront();await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));await loaded();assert.ok(reads>beforeVisibility,'visibility refresh must reach real API');await compare(7);
  for(const name of ['parent_dashboard','parent_attempt_detail']){assert.equal((await call('/rest/v1/rpc/'+name,'POST',{p_learner:lid,...(name==='parent_attempt_detail'?{p_attempt:attempts[0].id}:{})},studentToken)).status,403);assert.ok([401,403].includes((await call('/rest/v1/rpc/'+name,'POST',{p_learner:lid,...(name==='parent_attempt_detail'?{p_attempt:attempts[0].id}:{})},keys.ANON_KEY)).status))}
  for(const bad of [{p_days:99},{p_days:null},{p_offset:-1},{p_limit:51}])assert.equal((await call('/rest/v1/rpc/parent_dashboard','POST',{p_learner:lid,...bad},await parentToken())).status,422);
  const fresh7=ok(await call('/rest/v1/rpc/parent_dashboard','POST',{p_learner:lid,p_days:7},await parentToken()));assert.equal(Date.parse(fresh7.period_from),lower7);assert.equal(fresh7.unknown_start,attempts.filter(x=>!x.started_at).length);
  assert.equal(Date.parse(fresh7.last_result_received_at),Math.max(...attempts.map(x=>Date.parse(x.server_updated_at))));assert.equal(Date.parse(fresh7.last_sync_at),Math.max(...operations.map(x=>Date.parse(x.accepted_at)),...imports.map(x=>Date.parse(x.verified_at))));
  await p.locator('#parent-next').click();await loaded();assert.ok((await p.locator('#parent-page').innerText()).startsWith('Страница 2'));assert.equal(Number(await p.locator('#summary-total').innerText()),expected(7).length);
  const page2ids=await p.locator('[data-attempt]').evaluateAll(x=>x.map(n=>n.dataset.attempt));assert.equal(new Set(page2ids).size,page2ids.length);
  await p.locator('#period-select').selectOption('30');await loaded();await compare(30);
  await p.locator('#period-select').selectOption('0');await loaded();await compare(0);
  assert.ok(await p.locator(`#parent-history [data-attempt="${fresh.id}"]`).count(),'New repeat appears in the linked parent history');
  // Walk EVERY page, compare all UUIDs and occurrence numbers against independent saved timestamps.
  const seen=[];for(;;){
   const rendered=await p.locator('.history-row').evaluateAll(rows=>rows.map(r=>({id:r.querySelector('[data-attempt]').dataset.attempt,ordinal:r.querySelector('.mini').textContent})));
   for(const rr of rendered){const a=attempts.find(x=>x.id===rr.id);if(a.source==='m01'){const peers=attempts.filter(x=>x.source==='m01'&&x.module_id===a.module_id&&x.lesson_id===a.lesson_id&&x.content_version===a.content_version&&x.mode===a.mode&&x.started_at).sort((x,y)=>Date.parse(x.started_at)-Date.parse(y.started_at)||x.id.localeCompare(y.id));const tied=peers.filter(x=>x.started_at===a.started_at).length>1;assert.equal(rr.ordinal,'Прохождение № '+(!a.started_at||tied?'Нет данных':peers.findIndex(x=>x.id===a.id)+1))}}
   for(const id of await p.locator('[data-attempt]').evaluateAll(x=>x.map(n=>n.dataset.attempt)))seen.push(id);if(await p.locator('#parent-next').isDisabled())break;await p.locator('#parent-next').click();await loaded()}
  assert.equal(seen.length,attempts.length);assert.equal(new Set(seen).size,attempts.length);assert.deepEqual(new Set(seen),new Set(attempts.map(x=>x.id)));
  // Inspect all four imported/live sources. Details match actual normalized database payloads.
  for(const source of ['legacy_daily','legacy_pinyin','legacy_hanzi','m01']){
   const a=attempts.find(x=>x.source===source&&x.status==='in_progress')||attempts.find(x=>x.source===source);
   const direct=ok(await call('/rest/v1/rpc/parent_attempt_detail','POST',{p_learner:lid,p_attempt:a.id},await parentToken()));assert.deepEqual(direct.attempt,a);assert.deepEqual(direct.checkpoint,checkpoints.find(x=>x.attempt_id===a.id));assert.deepEqual(direct.responses.sort((x,y)=>x.id.localeCompare(y.id)),responses.filter(x=>x.attempt_id===a.id).sort((x,y)=>x.id.localeCompare(y.id)));
   // Navigate to the page containing this attempt, then open its real button.
   await p.locator('#parent-refresh').click();await loaded(); // refresh preserves offset; use previous until first
   while(!await p.locator('#parent-prev').isDisabled()){await p.locator('#parent-prev').click();await loaded()}
   while(!await p.locator(`[data-attempt="${a.id}"]`).count()){await p.locator('#parent-next').click();await loaded()}
   await p.locator(`[data-attempt="${a.id}"]`).click();await p.locator('#detail-heading').waitFor();
   const detail=await p.locator('#parent-detail').innerText();assert.ok(detail.includes('Первый ответ'));if(a.status!=='completed')assert.ok(detail.includes('Частичный результат'));
   for(const row of direct.responses){if(row.payload.input!==undefined)assert.ok(detail.includes(row.payload.input));if(row.response_index>0&&row.kind!=='model_view')assert.ok(detail.includes('Исправление / практика '+row.response_index));assert.ok(detail.includes('Подсказки')||row.kind==='model_view')}
   if(source==='legacy_pinyin')assert.ok(detail.includes('Нет данных'));await p.locator('#detail-close').click();assert.equal(await p.locator(`[data-attempt="${a.id}"]`).evaluate(el=>el===document.activeElement),true);
  }
  console.log('PASS T08: automatic enrollment at T07 confirmation, 4 live sources, new completed repeat synced without manual retry, parent refresh, full-period aggregates, Tokyo 7/30/all boundaries, all pages, exact PostgreSQL details and partial histories');
  // Explicit offline shell preparation. Auth/API must not enter Cache Storage.
  await p.locator('#parent-offline').click();await until(()=>p.locator('#parent-offline-status').innerText().then(x=>x.includes('готов')||x.includes('Обновление проверено')),'offline package');
  const stored=await p.evaluate(async()=>{const all=[];for(const n of await caches.keys())for(const r of await (await caches.open(n)).keys())all.push(r.url);return all});assert.ok(!stored.some(x=>x.includes('/auth/v1/')||x.includes('/rest/v1/')));
  const currentOffset=await p.locator('#parent-page').innerText(),cachedDetailId=attempts.find(x=>x.source==='m01'&&x.status==='in_progress').id;await pc.setOffline(true);await p.locator('#parent-refresh').click();await loaded();assert.match(await p.locator('#parent-status').innerText(),/^Офлайн:/);assert.equal(await p.locator('#parent-page').innerText(),currentOffset);
  // This already loaded detail remains available with an explicit offline timestamp.
  await p.locator(`[data-attempt="${cachedDetailId}"]`).click();await until(()=>p.locator('#parent-detail').isVisible());assert.ok((await p.locator('#parent-detail').innerText()).includes('Офлайн · ранее загруженные детали'));await p.locator('#detail-close').click();
  await p.reload();await loaded();assert.match(await p.locator('#parent-status').innerText(),/^Офлайн:/);
  await pc.setOffline(false);await p.locator('#parent-refresh').click();await loaded();
  // Force expiry then invalid refresh: cache is not used as a substitute for authentication.
  await p.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-parent-auth-v1:')),v=JSON.parse(localStorage.getItem(k));v.session.expires_at=0;localStorage.setItem(k,JSON.stringify(v))});await p.locator('#parent-refresh').click();await loaded();
  await p.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-parent-auth-v1:')),v=JSON.parse(localStorage.getItem(k));v.session.expires_at=0;v.session.refresh_token='invalid-parent-test';localStorage.setItem(k,JSON.stringify(v))});await p.locator('#parent-refresh').click();await p.locator('#parent-login').waitFor({state:'visible'});assert.equal(await p.locator('#parent-data').isVisible(),false);assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  await parentLogin(parent);await loaded();
  // Unknown sync timestamp fixture is shown as missing, never as the latest lesson date.
  await p.locator('#learner-select').selectOption(unknown);await loaded();const u=ok(await call('/rest/v1/rpc/parent_dashboard','POST',{p_learner:unknown,p_days:0},await parentToken()));assert.equal(u.last_sync_at,null);assert.equal(u.last_result_received_at,'2021-01-01T00:00:00+00:00');assert.ok((await p.locator('#parent-freshness').innerText()).includes('Последнее подтверждение сервером: Нет данных'));
  await p.locator('#learner-select').selectOption(lid);await loaded();
  // Revoked link: a real 403 must clear all previously cached data, including offline fallback.
  await admin('learner_access?learner_id=eq.'+lid+'&auth_user_id=eq.'+parent.id,'DELETE');await p.locator('#parent-refresh').click();await until(()=>p.locator('#parent-status').innerText().then(x=>x.includes('нет связи')||x.includes('отсутствует')||x.includes('нет связанного')),'revoked access');assert.equal(await p.locator('#parent-data').isVisible(),false);assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  await pc.setOffline(true);await p.locator('#parent-refresh').click();await until(()=>p.locator('#parent-status').innerText().then(t=>!t.includes('Загружаем')));assert.equal(await p.locator('#parent-data').isVisible(),false);await pc.setOffline(false);
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});await parentLogin(stranger);await until(()=>p.locator('#parent-status').innerText().then(x=>x.includes('нет связанного')));assert.equal(await p.locator('#parent-data').isVisible(),false);
  let token=await parentToken();for(const name of ['parent_dashboard','parent_attempt_detail'])assert.equal((await call('/rest/v1/rpc/'+name,'POST',{p_learner:lid,...(name==='parent_attempt_detail'?{p_attempt:attempts[0].id}:{})},token)).status,403);
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});await parentLogin(parent2);await loaded();assert.ok((await p.locator('#parent-overview').innerText()).includes('Другой синтетический'));assert.ok(!(await p.locator('#parent-overview').innerText()).includes('Тестовый ученик'));
  token=await parentToken();assert.equal((await call('/rest/v1/rpc/parent_dashboard','POST',{p_learner:lid},token)).status,403);assert.equal((await call('/rest/v1/rpc/parent_attempt_detail','POST',{p_learner:foreign,p_attempt:attempts[0].id},token)).status,403);
  await p.goto(server.url+'parent.html?learner_id='+lid);await until(()=>p.locator('#parent-status').innerText().then(x=>x.includes('нет связи')),'forged learner URL');assert.equal(await p.locator('#parent-data').isVisible(),false);assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  await p.evaluate(()=>history.replaceState(null,'','parent.html'));
  // Account logout removes actual DOM data and browser cache. Delayed responses cannot restore them.
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});assert.equal(await p.locator('#parent-overview').innerText(),'');assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  // Restore parent access only as local fixture admin, then test keyboard and responsive layouts.
  await admin('learner_access','POST',{learner_id:lid,auth_user_id:parent.id,role:'parent'});await parentLogin(parent);await loaded();await p.locator('#learner-select').selectOption(lid);await loaded();
  for(const width of [320,390,1280]){await p.setViewportSize({width,height:900});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await p.screenshot({path:`/tmp/hsk-t08-${width}.png`,fullPage:true})}
  await p.locator('#period-select').focus();await p.keyboard.press('ArrowDown');await p.keyboard.press('Enter');await loaded();assert.equal(await p.locator('#period-select').getAttribute('id'),'period-select');
  assert.equal(await p.locator('img').count(),0,'Imported display name must not execute HTML');assert.deepEqual(errors,[]);
  assert.deepEqual(await s.evaluate(async()=>({state:await HSKStorage.read(db),queue:await HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)})})),beforeLocal);
  const sorted=(a,k)=>a.sort((x,y)=>String(x[k]).localeCompare(String(y[k])));assert.deepEqual(sorted(await admin('attempts?learner_id=eq.'+lid),'id'),sorted(attempts,'id'));assert.deepEqual(sorted(await admin('responses?learner_id=eq.'+lid),'id'),sorted(responses,'id'));assert.deepEqual(sorted(await admin('attempt_checkpoints?learner_id=eq.'+lid),'attempt_id'),sorted(checkpoints,'attempt_id'));assert.deepEqual(sorted(await admin('sync_operations?learner_id=eq.'+lid),'operation_id'),sorted(operations,'operation_id'));
  assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-auth-v1:')||k.startsWith('hsk-device-v1:')).length),0);assert.equal(await p.evaluate(async()=>(await indexedDB.databases()).some(x=>x.name==='hsk-quest-v1')),false);
  let release,arrived;const gate=new Promise(r=>release=r),entered=new Promise(r=>arrived=r);let held=false;
  await pc.route('**/rest/v1/rpc/parent_dashboard',async route=>{if(held){await route.continue();return}held=true;const response=await route.fetch();arrived();await gate;await route.fulfill({response})});
  await p.locator('#parent-refresh').click();await entered;
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});await parentLogin(parent2);await loaded();release();await p.waitForTimeout(400);
  assert.equal(await p.locator('#parent-account').innerText(),parent2.email);assert.ok((await p.locator('#parent-overview').innerText()).includes('Другой синтетический'));assert.equal(await p.evaluate(uid=>Object.keys(localStorage).filter(k=>k.includes('hsk-parent-cache-v1:')&&k.includes(uid)).length,parent.id),0);
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);

  console.log('PASS T08: offline/cache reload and isolation, real refresh/expiry, access revoke, unrelated/forged learner/attempt refusal, logout/account switch, 320/390/desktop, keyboard/focus, no learning/queue/server mutations');
  await sc.close();await pc.close();
 }finally{await browser?.close();await server.close()}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});
