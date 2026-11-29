// Real browser + local or explicitly selected hosted Supabase. Only public configuration is served.
const assert=require('node:assert/strict'),{randomUUID,randomBytes}=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {start}=require('./sync-server.cjs');
const {fixture}=require('./import-fixture.cjs');
const {openAccount}=require('./account-navigation.cjs');
const {testTarget,browserEnvironment,apiHeaders}=require('./supabase-target.cjs');
async function until(fn){for(let i=0;i<160;i++){if(await fn())return;await new Promise(r=>setTimeout(r,250))}throw Error('Condition did not settle')}
async function testSite(keys){
 const pages=process.env.HSK_QA_PAGES_URL;
 if(!pages)return start({url:keys.API_URL,publicKey:keys.ANON_KEY});
 if(!process.env.HSK_QA_URL||pages!=='https://kargels.github.io/hsk-quest/')throw Error('Select the hosted family deployment explicitly');
 const response=await fetch(pages+'sync-config.js',{cache:'no-store',signal:AbortSignal.timeout(15000)});
 const expected='globalThis.HSK_SYNC_CONFIG = '+JSON.stringify({url:keys.API_URL,publicKey:keys.ANON_KEY})+';';
 assert.ok(response.ok&&(await response.text()).trim()===expected,'Published configuration differs from the confirmed QA target');
 return {url:pages,close:async()=>{}};
}
async function checkLoginForm(page,context,formId){
 const form=page.locator('#'+formId),email=form.locator('[name="email"]'),password=form.locator('[name="password"]');
 await form.waitFor();
 for(const width of [320,390]){
  await page.setViewportSize({width,height:844});
  assert.ok(await form.evaluate(form=>{
   const email=form.elements.email,password=form.elements.password,submit=form.querySelector('[type="submit"]');
   const a=email.getBoundingClientRect(),b=password.getBoundingClientRect(),c=submit.getBoundingClientRect();
   return [email,password].every(input=>input.labels.length===1&&input.getBoundingClientRect().height>=48&&
    parseFloat(getComputedStyle(input).fontSize)>=16&&parseFloat(getComputedStyle(input).paddingLeft)>=10)&&
    form.method==='post'&&email.autocomplete==='username'&&password.autocomplete==='current-password'&&
    b.top-a.bottom>=12&&c.top-b.bottom>=12&&document.documentElement.scrollWidth<=innerWidth+1;
  }),`Login form contract at ${width} px`);
 }
 await email.fill('ui-check@example.invalid');await password.fill('ui-check-password');
 await email.focus();await page.keyboard.press('Tab');assert.ok(await password.evaluate(input=>input===document.activeElement));
 await form.getByRole('button',{name:'Показать пароль'}).click();assert.equal(await password.getAttribute('type'),'text');
 await form.getByRole('button',{name:'Скрыть пароль'}).click();assert.equal(await password.getAttribute('type'),'password');
 const endpoint='**/auth/v1/token?grant_type=password',status=form.locator('[data-auth-message]');
 for(const [http,code,expected] of [
  [400,'invalid_credentials',/Проверь email и пароль/],
  [429,'over_request_rate_limit',/Подожди несколько минут/],
  [0,'',/Проверь подключение к интернету/],
 ]){
  const mock=route=>http?route.fulfill({status:http,json:{error_code:code},headers:{'Access-Control-Allow-Origin':'*'}}):route.abort('internetdisconnected');
  await context.route(endpoint,mock);
  try{
   await password.press('Enter');
   await until(async()=>expected.test(await status.innerText()));
   assert.doesNotMatch(await status.innerText(),/Ошибка синхронизации|Очередь/);
   assert.ok(await form.locator('[type="submit"]').isEnabled());
  }finally{await context.unroute(endpoint,mock)}
 }
}
async function main(){
 const keys=testTarget();
 const server=await testSite(keys);let browser;
 const adminHeaders=apiHeaders(keys);
 async function admin(path,method='GET',body){const r=await fetch(keys.API_URL+path,{method,headers:adminHeaders,body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.ok(r.ok,`Setup/inspection failed ${r.status} ${path}`);return data}
 async function makeUser(){const email=`t06-${randomUUID()}@example.invalid`,password=randomBytes(30).toString('base64url');const u=await admin('/auth/v1/admin/users','POST',{email,password,email_confirm:true});return {id:u.id,email,password}}
 try{
  const owner=await makeUser(),other=await makeUser(),learner=randomUUID();
  await admin('/rest/v1/learners','POST',{id:learner,display_name:'T06 isolated fixture'});
  await admin('/rest/v1/learner_access','POST',{learner_id:learner,auth_user_id:owner.id,role:'student'});
  browser=await chromium.launch({headless:true,channel:'chrome',env:browserEnvironment()});const context=await browser.newContext({viewport:{width:390,height:844}});
  let page=await context.newPage();const errors=[];context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));page.on('pageerror',e=>errors.push(e.message));
  const ready=async p=>p.waitForFunction(()=>typeof state!=='undefined'&&!!state&&!busy).catch(async e=>{console.error('READY:',await p.locator('body').innerText(),errors);throw e});
  await page.goto(server.url);await ready(page);await openAccount(page);
  const beforeSignIn=await page.evaluate(()=>HSKStorage.read(db));
  await checkLoginForm(page,context,'sync-login-form');
  assert.deepEqual(await page.evaluate(()=>HSKStorage.read(db)),beforeSignIn);
  assert.match(await page.locator('[data-sync-message]').innerText(),/Сохранено на устройстве/);
  async function login(p,u,{duringReconnect=false}={}){
   await openAccount(p);
   const email=p.locator('#sync-email'),password=p.locator('#sync-password');
   await email.fill(u.email);await password.fill(u.password);
   if(duringReconnect){
    await p.evaluate(()=>window.dispatchEvent(new Event('online')));
    await p.waitForTimeout(250);
    assert.ok(await email.inputValue()===u.email&&await password.inputValue()===u.password,'Synchronization status must preserve the login fields');
   }
   const reply=p.waitForResponse(r=>r.url().endsWith('/auth/v1/token?grant_type=password'),{timeout:20000}).catch(()=>null);
   await p.locator('[data-action="sync-login"]').click();
   const response=await reply;
   assert.ok(response?.ok(),`Password sign-in failed: HTTP ${response?.status()??'no response'}`);
   await p.locator('[data-action="sync-logout"]').waitFor();
  }
  await login(page,owner);console.log('STEP login');
  const device=await page.evaluate(()=>HSKSync.installationId());
  assert.deepEqual(await admin('/rest/v1/devices?id=eq.'+device),[]);
  assert.equal(await page.evaluate(async()=>(await HSKStorage.metadata(db,'control'))?.binding??null),null,'Login is not binding');
  await page.locator('[data-action="sync-bind"]').click();
  await until(()=>page.evaluate(async()=>!!(await HSKStorage.metadata(db,'control'))?.binding));
  const [enrolled]=await admin('/rest/v1/devices?id=eq.'+device);
  assert.equal(enrolled?.learner_id,learner);
  assert.equal(enrolled?.auth_user_id,owner.id);
  const queue=async p=>p.evaluate(()=>HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)}));
  const drained=async p=>{for(let i=0;i<160;i++){if(!(await queue(p)).length)return;await p.waitForTimeout(250)}throw Error('Queue not drained: '+await p.locator('#sync-status').innerText())};
  console.log('STEP bound');await page.locator('[data-action="offline-download"]').click();await page.waitForFunction(()=>document.querySelector('#offline-panel').textContent.includes('Доступно без интернета'),{},{timeout:30000}).catch(async e=>{console.error('Offline package:',await page.locator('#offline-panel').innerText());throw e});
  console.log('STEP package ready');await page.reload();await ready(page);
  await context.setOffline(true);
  await page.evaluate(async()=>{
   await act('start');selection=0;await act('check');
   await act('py-learn');await act('py-hint');pinyinDraft.input='wrong';pinyinDraft.tones=[1];await act('py-continue');await act('py-check');
   await act('py-correct');pinyinDraft.input='ai';pinyinDraft.tones=[4];await act('py-continue');await act('py-check');await act('py-next');
   await act('hz-learn');await act('hz-giveup');await act('hz-model');await act('hz-practice');await act('hz-giveup');
   await act('m01-start-L01');
   while(m01Step(m01Active()).kind!=='hanzi'){
    const s=m01Step(m01Active());
    if(m01NeedsAudio(m01Active(),s)){await m01Play(s.audio);if(activeAudio)activeAudio.playbackRate=16;while(!m01Active().heard.includes(s.id)||busy)await new Promise(r=>setTimeout(r,20))}
    if(s.kind==='choice'){m01Choice=s.answer;await act('m01-check')}
    if(s.kind==='pinyin'){const w=M01_DATA.words[s.word];m01Active().draft.input=w.syllables.join('');m01Active().draft.tones=[...w.tones];m01Active().draft.stage='tones';await act('m01-check')}
    await act('m01-next');
   }
   await act('m01-giveup');await act('m01-practice');await act('m01-giveup');
  });
  const pending=await queue(page);assert.ok(pending.length>10);assert.equal(new Set(pending.map(x=>x.source)).size,4);
  const snapshot=await page.evaluate(()=>JSON.stringify(state));
  await page.close();page=await context.newPage();await page.goto(server.url);await ready(page);
  assert.equal(await page.evaluate(()=>JSON.stringify(state)),snapshot);assert.deepEqual(await queue(page),pending);
  await context.setOffline(false);await page.evaluate(()=>window.dispatchEvent(new Event('online')));await drained(page);
  console.log('STEP drained', (await queue(page)).length);const attempts=await admin('/rest/v1/attempts?learner_id=eq.'+learner),checkpoints=await admin('/rest/v1/attempt_checkpoints?learner_id=eq.'+learner),responses=await admin('/rest/v1/responses?learner_id=eq.'+learner),receipts=await admin('/rest/v1/sync_operations?learner_id=eq.'+learner);
  const last=new Map();for(const op of pending)if(!last.has(op.attempt_id)||last.get(op.attempt_id).revision<op.revision)last.set(op.attempt_id,op);
  for(const [id,op] of last){const a=attempts.find(a=>a.native_id===id);assert.ok(a,JSON.stringify({missing:id,source:op.source,server:attempts.map(x=>({id:x.native_id,source:x.source}))}));assert.deepEqual(checkpoints.find(c=>c.attempt_id===a.id).payload,op.payload);assert.equal(a.revision,op.revision)}
  for(const op of pending)assert.ok(receipts.some(x=>x.operation_id===op.operation_id&&x.payload_hash===op.payload_hash));
  for(const [id,op] of last){
   const aid=attempts.find(a=>a.native_id===id).id,raw=op.payload.raw;
   const records=op.source==='m01'?raw.answers:op.source==='legacy_hanzi'?raw.records:op.source==='legacy_pinyin'?(raw.record?[raw.record]:[]):raw.answers.map(first=>({first,corrections:[]}));
   for(const r of records)for(const [index,answer] of [r.first,...(r.corrections||r.practice||[])].entries())assert.ok(responses.some(x=>x.attempt_id===aid&&x.response_index===index&&require('node:util').isDeepStrictEqual(x.payload,answer)),'Normalized server answer must equal local first/correction');
  }
  assert.ok(responses.some(x=>x.response_index>0));assert.ok(responses.some(x=>x.payload.hints?.length));
  assert.equal(await page.evaluate(()=>JSON.stringify(state)),snapshot,'ACK does not write state');
  console.log('PASS browser: login + explicit empty binding, 4 sources offline, close/reopen, RPC, exact PostgreSQL payloads/receipts, corrections/hints');
  // Lost ACK after PostgreSQL commits; repeated original operation must return original receipt.
  let lostId;await context.route('**/rest/v1/rpc/accept_sync_operation',async route=>{const op=JSON.parse(route.request().postDataJSON().p_operation);const response=await route.fetch();if(!lostId){lostId=op.operation_id;await route.abort('failed')}else await route.fulfill({response})});
  await page.evaluate(async()=>{await act('resume');await act('next');selection=1;await act('check')});await drained(page);
  assert.ok(lostId);assert.equal((await admin('/rest/v1/sync_operations?operation_id=eq.'+lostId)).length,1);await context.unroute('**/rest/v1/rpc/accept_sync_operation');
  console.log('PASS browser: dropped ACK after real RPC commit, retry without duplicate');
  // Actual invalid access JWT reaches the API (401), then valid refresh retries it.
  await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));const s=JSON.parse(localStorage.getItem(k));s.session.access_token='invalid-access-token';localStorage.setItem(k,JSON.stringify(s))});
  await page.evaluate(async()=>{await act('next');selection=0;await act('check')});await drained(page);
  let transient=null;const retryTimes=[];
  await context.route('**/rest/v1/rpc/accept_sync_operation',async route=>{const op=JSON.parse(route.request().postDataJSON().p_operation);if(!transient)transient=op.operation_id;if(op.operation_id===transient)retryTimes.push(Date.now());if(retryTimes.length===1&&op.operation_id===transient)await route.fulfill({status:503,contentType:'application/json',body:'{}'});else await route.continue()});
  await page.evaluate(async()=>{await act('next');selection=0;await act('check')});await drained(page);await context.unroute('**/rest/v1/rpc/accept_sync_operation');assert.ok(retryTimes.length>=2);assert.ok(retryTimes[1]-retryTimes[0]>=400);console.log('PASS browser: real 401 refresh and injected 503 bounded retry');
  // Refresh rotation is shared between two documents with Web Locks.
  await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));const s=JSON.parse(localStorage.getItem(k));s.session.expires_at=0;localStorage.setItem(k,JSON.stringify(s))});
  const tab=await context.newPage();await tab.goto(server.url);await ready(tab);
  await page.evaluate(async()=>{await act('next');selection=0;await act('check')});await drained(page);
  assert.ok(await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));return JSON.parse(localStorage.getItem(k)).session.expires_at>Date.now()/1000}));
  await context.setOffline(true);await page.evaluate(async()=>{await act('next');selection=0;await act('check')});const beforeSwitch=await queue(page);assert.ok(beforeSwitch.length);
  await page.evaluate(()=>navigate('home'));await openAccount(page);await page.locator('[data-action="sync-logout"]').click();await page.locator('[data-action="sync-login"]').waitFor();
  await context.setOffline(false);await login(page,other,{duringReconnect:true});await page.waitForTimeout(1300);assert.deepEqual(await queue(page),beforeSwitch);assert.match(await page.locator('#sync-panel').innerText(),/владельц/);
  await page.locator('[data-action="sync-logout"]').click();await page.locator('[data-action="sync-login"]').waitFor();await login(page,owner);await drained(page);
  await tab.close();console.log('PASS browser: expired access token, two tabs, logout/account switch retains original owner queue');
  // Invalid refresh token requires login, not deleting operations.
  await context.setOffline(true);await page.evaluate(async()=>{await act('resume');await act('next');selection=0;await act('check');const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));const s=JSON.parse(localStorage.getItem(k));s.session.expires_at=0;s.session.refresh_token='invalid-test-token';localStorage.setItem(k,JSON.stringify(s))});
  const expiredPending=await queue(page);await context.setOffline(false);await page.evaluate(()=>{navigate('home');window.dispatchEvent(new Event('online'))});await openAccount(page);await page.locator('[data-action="sync-login"]').waitFor();assert.deepEqual(await queue(page),expiredPending);await login(page,owner);await drained(page);
  console.log('PASS browser: invalid refresh requires re-login without queue loss');
  // Server-side competing revision for ONE attempt; independent attempt must drain.
  await context.setOffline(true);await page.evaluate(async()=>{await act('resume');await act('next');selection=0;await act('check');await act('py-resume');await act('py-hint')});
  const conflictQueue=await queue(page),daily=conflictQueue.filter(x=>x.source==='legacy_daily').sort((a,b)=>a.revision-b.revision)[0];assert.ok(daily);
  const auth=await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));return JSON.parse(localStorage.getItem(k)).session.access_token});
  const competing={...daily,operation_id:randomUUID()};const rr=await fetch(keys.API_URL+'/rest/v1/rpc/accept_sync_operation',{method:'POST',headers:{apikey:keys.ANON_KEY,Authorization:'Bearer '+auth,'Content-Type':'application/json'},body:JSON.stringify({p_operation:JSON.stringify(competing)})});assert.ok(rr.ok);
  await context.setOffline(false);await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await until(()=>page.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');const all=await HSKQueue.pending(db,c.binding);return all.length>0&&all.every(o=>o.source==='legacy_daily')&&!!(await HSKStorage.metadata(db,HSKStorage.attemptKey(c.binding,all[0].payload))).blocked}));
  assert.ok((await queue(page)).every(x=>x.source==='legacy_daily'));
  assert.ok(await page.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');const q=await HSKQueue.pending(db,c.binding);return (await HSKStorage.metadata(db,HSKStorage.attemptKey(c.binding,q[0].payload))).blocked.remote.checkpoint?.payload}));console.log('PASS browser: real revision conflict blocks one attempt while independent source drains');
  // Revoked device -> real 403, retained outbox. Local answers continue.
  await admin('/rest/v1/devices?id=eq.'+device,'PATCH',{revoked_at:new Date().toISOString()});
  await page.evaluate(async()=>{await act('py-resume');await act('py-hint')});await until(()=>page.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');for(const o of await HSKQueue.pending(db,c.binding)){const m=await HSKStorage.metadata(db,HSKStorage.attemptKey(c.binding,o.payload));if(m?.blocked?.code===403)return true}return false}));
  assert.ok((await queue(page)).some(x=>x.source==='legacy_pinyin'));console.log('PASS browser: real access refusal retains queue and local learning');
  await admin('/rest/v1/devices?id=eq.'+device,'PATCH',{revoked_at:null});await page.evaluate(()=>navigate('home'));await openAccount(page);await page.locator('[data-action="sync-retry"]').click();
  await until(async()=>{const q=await queue(page);return q.length>0&&q.every(x=>x.source==='legacy_daily')});
  console.log('PASS browser: explicit retry after access restored; conflict stays blocked');
  // SW must never store API/Auth, including successful session requests.
  const cached=await page.evaluate(async()=>{let u=[];for(const n of await caches.keys())for(const r of await (await caches.open(n)).keys())u.push(r.url);return u});assert.ok(!cached.some(x=>x.includes('/auth/v1/')||x.includes('/rest/v1/')));
  for(const width of [320,390]){await page.setViewportSize({width,height:844});await page.evaluate(()=>navigate('home'));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))}
  await page.screenshot({path:'/tmp/hsk-t06-390.png',fullPage:true});
  // Separate learner and parent verify a launch with existing local-only history.
  const freshStudent=await makeUser(),freshParent=await makeUser(),freshLearner=randomUUID();
  await admin('/rest/v1/learners','POST',{id:freshLearner,display_name:'New results only QA'});
  await admin('/rest/v1/learner_access','POST',[
   {learner_id:freshLearner,auth_user_id:freshStudent.id,role:'student'},
   {learner_id:freshLearner,auth_user_id:freshParent.id,role:'parent'}
  ]);
  const local=await browser.newContext({viewport:{width:320,height:844}}),p2=await local.newPage();
  await p2.goto(server.url);await ready(p2);
  const oldHistory=await fixture();
  await p2.evaluate(async history=>{await commit(parseBackup(JSON.stringify(history)));navigate('home')},oldHistory);
  await login(p2,freshStudent);
  const d2=await p2.evaluate(()=>HSKSync.installationId());
  const freshAttempts=()=>admin('/rest/v1/attempts?learner_id=eq.'+freshLearner);
  assert.deepEqual(await admin('/rest/v1/devices?id=eq.'+d2),[]);
  assert.deepEqual(await freshAttempts(),[]);
  await p2.locator('[data-action="sync-bind"]').click();
  await until(()=>p2.evaluate(async()=>!!(await HSKStorage.metadata(db,'control'))?.binding));
  const control=await p2.evaluate(()=>HSKStorage.metadata(db,'control'));
  assert.equal(control.local_only_attempts.length,9);
  assert.ok(control.id_map['sessions/0'],'Historic completed session without an ID remains local');
  assert.deepEqual(await p2.evaluate(()=>HSKStorage.read(db)),oldHistory);
  assert.deepEqual(await freshAttempts(),[]);
  assert.equal((await queue(p2)).length,0);
  await p2.reload();await ready(p2);await openAccount(p2);
  assert.deepEqual(await p2.evaluate(()=>HSKStorage.read(db)),oldHistory);
  await p2.getByText('Нет результатов для отправки.',{exact:true}).first().waitFor();
  assert.doesNotMatch(await p2.locator('#sync-panel').innerText(),/Подключи профиль/);
  async function finishDaily(p){return p.evaluate(async()=>{
    const max=state.session.items.length;
    for(let i=0;i<max&&state.session;i++){
     const session=state.session;
     if(session.answers.length===session.cursor){selection=0;await act('check')}
     await act('next');
    }
    if(state.session)throw Error('Daily practice did not complete');
     return state.sessions.at(-1).id;
  })}
  await p2.evaluate(async()=>{
   await act('py-resume');await act('py-hint');
   await act('hz-resume');await act('hz-giveup');
   await act('m01-start-L01');await act('m01-hint');
   await act('resume');
  });
  const oldId=await finishDaily(p2);
  const oldResult=await p2.evaluate(()=>HSKStorage.read(db));
  assert.deepEqual(await queue(p2),[]);
  await p2.locator('[data-action="sync-daily-inspect"]').click();
  const review=p2.locator('#sync-daily-panel');
  await review.getByText('Попытка уже была на устройстве при подключении профиля.',{exact:false}).waitFor();
  assert.deepEqual(await freshAttempts(),[]);
  assert.deepEqual(await queue(p2),[]);
  await local.setOffline(true);
  await review.locator('[data-action="sync-daily-confirm"]').click();
  await until(async()=> (await queue(p2)).length===1);
  const [manual]=await queue(p2);
  assert.equal(manual.attempt_id,oldId);
  assert.equal(manual.base_revision,0);
  assert.deepEqual(manual.payload.raw,oldResult.sessions.at(-1));
  assert.deepEqual(await p2.evaluate(()=>HSKStorage.read(db)),oldResult);
  await local.setOffline(false);await p2.evaluate(()=>window.dispatchEvent(new Event('online')));
  await drained(p2);
  await review.getByText(/Тренировка получена сервером/).waitFor();
  const [sentOld,...otherOld]=await freshAttempts();
  assert.equal(otherOld.length,0,'Confirmation sends exactly one archived attempt');
  assert.equal(sentOld.native_id,oldId);assert.equal(sentOld.status,'completed');
  const [storedOld]=await admin('/rest/v1/attempt_checkpoints?attempt_id=eq.'+sentOld.id);
  assert.deepEqual(storedOld.payload.raw,oldResult.sessions.at(-1));
  await review.locator('[data-action="sync-daily-inspect"]').click();
  await review.getByText(/Тренировка получена сервером/).waitFor();
  assert.equal(await review.locator('[data-action="sync-daily-confirm"]').count(),0);
  await p2.evaluate(()=>act('retry'));
  const freshId=await finishDaily(p2);
  await p2.evaluate(()=>navigate('home'));
  await drained(p2);await openAccount(p2);
  await until(async()=>await p2.locator('[data-sync-message]').innerText()==='Результаты получены сервером.');
  const delivered=await freshAttempts(),freshAttempt=delivered.find(a=>a.native_id===freshId);
  assert.equal(delivered.length,2,'Only the explicitly sent archived result and the new attempt reach the server');
  assert.equal(freshAttempt?.native_id,freshId);
  assert.equal(freshAttempt.status,'completed');
  const restoredHistory=await p2.evaluate(()=>HSKStorage.read(db));
  assert.deepEqual(restoredHistory.sessions.slice(0,oldHistory.sessions.length),oldHistory.sessions);
  assert.ok(restoredHistory.sessions.some(s=>s.id===oldHistory.session.id),'Continued old session is still local');
  const missed=await p2.evaluate(async()=>{
   const snapshot=await HSKStorage.read(db),raw={...snapshot.sessions.at(-1),id:crypto.randomUUID()};
   snapshot.sessions.push(raw);
   // Simulate a prior version saving one post-binding result without writing its outbox entry.
   await HSKStorage.atomic(db,['state'],'readwrite',tx=>tx.objectStore('state').put(snapshot,'main'));
   return raw;
  });
  await p2.reload();await ready(p2);await p2.evaluate(()=>navigate('result'));
  assert.deepEqual(await queue(p2),[]);
  await p2.locator('[data-action="sync-daily-inspect"]').click();
  await review.getByText(/Тренировка получена сервером/).waitFor();
  assert.equal(await review.locator('[data-action="sync-daily-confirm"]').count(),0);
  const repaired=(await freshAttempts()).find(a=>a.native_id===missed.id);
  assert.equal(repaired?.status,'completed');
  const [storedRepair]=await admin('/rest/v1/attempt_checkpoints?attempt_id=eq.'+repaired.id);
  assert.deepEqual(storedRepair.payload.raw,missed);
  const linkedParentContext=await browser.newContext();
  const linkedParentPage=await linkedParentContext.newPage();
  await linkedParentPage.goto(server.url+'parent.html');
  await checkLoginForm(linkedParentPage,linkedParentContext,'login-form');
  await linkedParentPage.locator('#parent-email').fill(freshParent.email);
  await linkedParentPage.locator('#parent-password').fill(freshParent.password);
  await linkedParentPage.locator('#parent-password').press('Enter');
  await linkedParentPage.locator('#parent-history [data-attempt="'+freshAttempt.id+'"]').waitFor();
  await linkedParentPage.locator('#parent-history [data-attempt="'+sentOld.id+'"]').waitFor();
  await linkedParentPage.locator('#parent-history [data-attempt="'+repaired.id+'"]').waitFor();
  assert.equal(await linkedParentPage.locator('#summary-total').innerText(),'3');
  const parentEntry=await browser.newContext({viewport:{width:320,height:844}}),parentFromStudent=await parentEntry.newPage();
  const parentAuthKey='hsk-parent-auth-v1:'+keys.API_URL,studentAuthKey='hsk-auth-v1:'+keys.API_URL;
  await parentFromStudent.goto(server.url);await ready(parentFromStudent);
  await parentFromStudent.evaluate(async()=>{await act('start');navigate('home')});
  const guestState=await parentFromStudent.evaluate(()=>HSKStorage.read(db));
  await openAccount(parentFromStudent);
  assert.equal(await parentFromStudent.getByRole('link',{name:'Родительский кабинет'}).getAttribute('href'),'parent.html');
  await parentFromStudent.locator('#sync-email').fill(freshParent.email);
  await parentFromStudent.locator('#sync-password').fill(freshParent.password);
  await parentFromStudent.locator('#sync-password').press('Enter');
  await parentFromStudent.waitForURL(server.url+'parent.html');
  await parentFromStudent.locator('#parent-history [data-attempt="'+freshAttempt.id+'"]').waitFor();
  await parentFromStudent.evaluate(({parentAuthKey,studentAuthKey})=>{
   const {session}=JSON.parse(localStorage.getItem(parentAuthKey));
   localStorage.removeItem(parentAuthKey);
   localStorage.setItem(studentAuthKey,JSON.stringify({session,epoch:crypto.randomUUID()}));
  },{parentAuthKey,studentAuthKey});
  await parentFromStudent.goto(server.url);await parentFromStudent.waitForURL(server.url+'parent.html');
  await parentFromStudent.locator('#parent-history [data-attempt="'+freshAttempt.id+'"]').waitFor();
  await parentFromStudent.goto(server.url);await ready(parentFromStudent);await openAccount(parentFromStudent);
  await parentFromStudent.locator('[data-action="sync-login"]').waitFor();
  assert.deepEqual(await parentFromStudent.evaluate(()=>HSKStorage.read(db)),guestState);
  assert.deepEqual(await queue(parentFromStudent),[]);
  assert.deepEqual(await admin('/rest/v1/devices?auth_user_id=eq.'+freshParent.id),[]);
  await parentEntry.close();
  console.log('PASS browser: new and existing parent-only sessions on the study page open the linked dashboard with no enrollment or learning writes');
  await linkedParentContext.close();await local.close();
  console.log('PASS browser: old attempts stay local until explicit confirmation; linked parent sees the confirmed old result, the automatically sent new result, and the repaired missing result');
  console.log('PASS browser: accessible student and parent forms at 320/390 px, password visibility, Enter, separate credentials/rate-limit/offline errors');
  assert.deepEqual(errors,[]);await context.close();console.log('PASS browser: API not cached; 320/390 px no overflow; no page errors');
 }finally{await browser?.close();await server.close()}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});
