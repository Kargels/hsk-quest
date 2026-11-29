// Real local Supabase + isolated persistent Chrome profile; synthetic histories only.
const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),{randomUUID,randomBytes,createHash}=require('node:crypto'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),{start}=require('./sync-server.cjs'),{fixture}=require('./import-fixture.cjs');
async function until(fn,label='condition'){for(let i=0;i<240;i++){if(await fn())return;await new Promise(r=>setTimeout(r,250))}throw Error('Timeout: '+label)}
async function main(){
 const cli=spawnSync('supabase',['status','-o','json'],{encoding:'utf8'});assert.equal(cli.status,0,'Start local Supabase');const keys=JSON.parse(cli.stdout);assert.match(keys.API_URL,/^http:\/\/(127\.0\.0\.1|localhost):54321$/);
 async function admin(p,method='GET',body){const r=await fetch(keys.API_URL+p,{method,headers:{apikey:keys.SERVICE_ROLE_KEY,Authorization:'Bearer '+keys.SERVICE_ROLE_KEY,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.ok(r.ok,`Fixture/inspection ${r.status}: ${p}`);return data}
 async function user(){const email=`t07-${randomUUID()}@example.invalid`,password=randomBytes(32).toString('base64url');const u=await admin('/auth/v1/admin/users','POST',{email,password,email_confirm:true});return {id:u.id,email,password}}
 const owner=await user(),parent=await user(),other=await user(),lid=randomUUID();
 await admin('/rest/v1/learners','POST',{id:lid,display_name:'T07 synthetic learner'});
 await admin('/rest/v1/learner_access','POST',[{learner_id:lid,auth_user_id:owner.id,role:'student'},{learner_id:lid,auth_user_id:parent.id,role:'parent'}]);
 const original=await fixture(),server=await start({url:keys.API_URL,publicKey:keys.ANON_KEY}),dir=fs.mkdtempSync(path.join(os.tmpdir(),'hsk-t07-'));let context;
 const errors=[];let page;
 const ready=async p=>p.waitForFunction(()=>typeof state!=='undefined'&&!!state&&!busy);
 const navigate=async()=>{await page.goto(server.url);await ready(page);await until(()=>page.locator('[data-action="sync-login"], [data-action="sync-logout"]').count())};
 const launch=async()=>{context=await chromium.launchPersistentContext(dir,{headless:true,channel:'chrome',timeout:30000,viewport:{width:390,height:844}});context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)));await context.route('**/rest/v1/rpc/**',routeHandler);page=await context.newPage();await navigate()};
 const queue=()=>page.evaluate(()=>HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)}));
 const meta=()=>page.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');return {control:c,import:c?.import_id?await HSKStorage.metadata(db,'import:'+c.import_id):null}});
 const snapshot=()=>page.evaluate(()=>JSON.stringify(state));
 async function login(u){await page.locator('#sync-email').fill(u.email);await page.locator('#sync-password').fill(u.password);await page.locator('[data-action="sync-login"]').click();await page.locator('[data-action="sync-logout"]').waitFor()}
 async function logout(){await page.evaluate(()=>navigate('home'));await page.locator('[data-action="sync-logout"]').click();await page.locator('[data-action="sync-login"]').waitFor()}
 const readBackups=()=>page.evaluate(()=>HSKImport.backups(db));
 let stopNetwork=false,loseAck=false,lostId=null;
 async function routeHandler(route){
  // Device authorization is online. Simulate a loss of the transport for the queued import only.
  if(new URL(route.request().url()).pathname.endsWith('/register_student_device')){await route.continue();return}
  if(stopNetwork){await route.abort('internetdisconnected');return}
  const p=route.request().postDataJSON();if(loseAck&&p.p_operation){const op=JSON.parse(p.p_operation);const r=await route.fetch();assert.ok(r.ok(),`real import RPC ${r.status()}`);lostId=op.operation_id;loseAck=false;stopNetwork=true;await route.abort('failed');return}await route.continue();
 }
 try{
  await launch();
  // Actual v2 -> v3 structural upgrade in another isolated context, with a retained outbox item.
  const upgrade=await chromium.launch({headless:true,channel:'chrome',timeout:30000});try{
   const uc=await upgrade.newContext(),up=await uc.newPage();await up.route('**/missing-inert-page',r=>r.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>isolated upgrade fixture</title>'}));await up.goto(server.url+'missing-inert-page');
   await up.evaluate(value=>new Promise((resolve,reject)=>{const r=indexedDB.open('hsk-quest-v1',2);r.onupgradeneeded=()=>{r.result.createObjectStore('state');r.result.createObjectStore('outbox',{keyPath:'operation_id'});r.result.createObjectStore('sync_meta')};r.onerror=()=>reject(r.error);r.onsuccess=()=>{const db=r.result,t=db.transaction(['state','outbox','sync_meta'],'readwrite');t.objectStore('state').put(value,'main');t.objectStore('outbox').add({operation_id:'retained-test-operation',profile_id:'old-test-owner'});t.objectStore('sync_meta').put({value:'retained'},'upgrade-marker');t.oncomplete=()=>{db.close();resolve()}}}),original);
   await up.addInitScript(()=>{globalThis.stateWrites=0;const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){if(this.name==='state')stateWrites++;return put.apply(this,args)}});
   await up.goto(server.url);await ready(up);assert.equal(await up.evaluate(()=>db.version),3);assert.equal(await up.evaluate(()=>stateWrites),0);
   assert.deepEqual(await up.evaluate(()=>HSKStorage.read(db)),original);assert.equal((await up.evaluate(()=>HSKImport.backups(db))).length,0);
   assert.equal(await up.evaluate(()=>HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result.length)})),1);
   assert.deepEqual(await up.evaluate(()=>HSKStorage.metadata(db,'upgrade-marker')),{value:'retained'});await uc.close();
  }finally{await upgrade.close()}
  // Seed only this disposable profile via the actual T01 restore path.
  await page.evaluate(async value=>{await commit(parseBackup(JSON.stringify(value)));navigate('home')},original);
  const before=await snapshot();await login(parent);
  await page.locator('[data-action="sync-import-preview"]').click();await until(()=>page.locator('#sync-panel').innerText().then(x=>x.includes('только ученику')),'parent refusal');
  assert.equal((await readBackups()).length,0);assert.equal((await queue()).length,0);await logout();
  await login(owner);assert.equal((await meta()).control?.binding,undefined);
  const device=await page.evaluate(()=>HSKSync.installationId());
  await page.locator('[data-action="sync-import-preview"]').click();await page.locator('#sync-import-owner').waitFor();
  assert.deepEqual(await admin('/rest/v1/devices?id=eq.'+device),[]);
  const b=(await readBackups())[0];assert.equal(b.text,before);assert.equal(b.source_hash,createHash('sha256').update(before).digest('hex'));assert.equal(await snapshot(),before);assert.equal((await queue()).length,0);
  const panel=await page.locator('#sync-panel').innerText();for(const text of ['Обычные тренировки: 3','Пиньинь: 2','Письмо: 2','M01: 2'])assert.ok(panel.includes(text));
  await page.locator('[data-action="sync-import-confirm"]').click();await until(()=>page.locator('#sync-panel').innerText().then(x=>x.includes('Подтверди принадлежность')));assert.equal((await queue()).length,0);
  // Download the exact backup, never the subsequently modified current state.
  const downloadPromise=page.waitForEvent('download');await page.locator('[data-action="sync-import-export"]').click();const download=await downloadPromise;assert.equal(fs.readFileSync(await download.path(),'utf8'),before);
  const tab=await context.newPage();await tab.goto(server.url);await ready(tab);await tab.locator('[data-action="sync-logout"]').waitFor();await tab.locator('[data-action="sync-import-preview"]').click();await tab.locator('#sync-import-owner').waitFor();
  // New local answer AFTER preview but BEFORE confirmation.
  await page.evaluate(async()=>{await act('resume');await act('next');selection=0;await act('check');navigate('home')});
  stopNetwork=true;
  // Real IDB abort after an outbox.add request succeeded must roll back binding/meta/queue.
  const beforeAbort=await snapshot();
  await page.evaluate(()=>{const add=IDBObjectStore.prototype.add;globalThis.abortImportOnce=true;IDBObjectStore.prototype.add=function(...args){const r=add.apply(this,args);if(this.name==='outbox'&&abortImportOnce){abortImportOnce=false;globalThis.abortedImportOperation=args[0].operation_id;r.addEventListener('success',()=>this.transaction.abort(),{once:true})}return r}});
  await page.locator('#sync-import-owner').check();await page.locator('[data-action="sync-import-confirm"]').click();
  await until(()=>page.locator('#sync-panel').innerText().then(x=>x.includes('Не удалось сохранить')),'real import transaction abort');
  assert.equal((await meta()).control?.binding,undefined);assert.equal((await queue()).length,0);assert.equal(await snapshot(),beforeAbort);assert.equal((await readBackups())[0].text,before);
  // An authorized server enrollment is reusable after a local write failure.
  assert.equal((await admin('/rest/v1/devices?id=eq.'+device))[0]?.auth_user_id,owner.id);
  await page.locator('#sync-import-owner').check();await page.locator('[data-action="sync-import-confirm"]').click();await until(async()=>!!(await meta()).control?.binding,'atomic import binding');
  const firstQueueIds=(await queue()).map(o=>o.operation_id).sort();assert.ok(firstQueueIds.includes(await page.evaluate(()=>abortedImportOperation)));await tab.locator('#sync-import-owner').check();await tab.locator('[data-action="sync-import-confirm"]').click();
  assert.deepEqual((await queue()).map(o=>o.operation_id).sort(),firstQueueIds,'second tab must reuse committed import, not add operations');
  const initial=await meta(),iid=initial.control.import_id,manifest=initial.import.manifest;
  assert.equal(initial.import.status,'pending');assert.equal(manifest.items.length,9);assert.ok((await queue()).length>9);assert.equal((await readBackups())[0].text,before);
  // Two tabs share one import; expired auth is refreshed through the real service.
  await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:'));const v=JSON.parse(localStorage.getItem(k));v.session.expires_at=0;localStorage.setItem(k,JSON.stringify(v))});
  loseAck=true;stopNetwork=false;await page.locator('[data-action="sync-retry"]').click();
  await until(()=>!!lostId,'lost ACK after real import commit');await until(async()=>stopNetwork&&(await queue()).some(o=>o.operation_id===lostId),'queue retains lost ACK');
  const partial=await admin('/rest/v1/migration_imports?id=eq.'+iid);assert.equal(partial[0].status,'pending');
  await tab.close();await page.evaluate(()=>navigate('home'));
  // Continue the same active M01 during partial import.
  await page.evaluate(async()=>{await act('m01-resume');if(page!=='m01')await act('m01-start-L01');await act('m01-hint');navigate('home')});
  await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:')),v=JSON.parse(localStorage.getItem(k));v.session.expires_at=0;v.session.refresh_token='invalid-t07-refresh';localStorage.setItem(k,JSON.stringify(v));window.dispatchEvent(new Event('online'))});
  await page.locator('[data-action="sync-login"]').waitFor();
  const afterActions=await snapshot(),beforeCloseQueue=await queue();assert.ok(beforeCloseQueue.length);
  await context.close();await launch();assert.equal(await snapshot(),afterActions);assert.deepEqual(await queue(),beforeCloseQueue);assert.equal((await readBackups())[0].text,before);
  // Wrong account must not send the pending import.
  if(await page.locator('[data-action="sync-logout"]').count())await logout();await login(other);await page.waitForTimeout(500);assert.deepEqual(await queue(),beforeCloseQueue);assert.equal((await meta()).control.binding.profile_id,owner.id);
  await logout();stopNetwork=false;await login(owner);await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await until(async()=>!(await queue()).length&&(await meta()).import?.status==='completed','resume/verify import');
  assert.equal(await snapshot(),afterActions);assert.equal((await readBackups())[0].text,before);
  const serverImport=(await admin('/rest/v1/migration_imports?id=eq.'+iid))[0];assert.equal(serverImport.status,'completed');assert.equal(serverImport.source_hash,b.source_hash);
  const items=await admin('/rest/v1/migration_import_items?import_id=eq.'+iid);assert.equal(items.length,9);assert.ok(items.every(x=>x.ack&&x.verified_at));assert.equal(items.filter(x=>x.operation_id===lostId).length,1);
  const localPayloads=await page.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');return HSKAdapters.prepare({},HSKImport.normalize(state,c.id_map))});
  const ats=await admin('/rest/v1/attempts?learner_id=eq.'+lid),cps=await admin('/rest/v1/attempt_checkpoints?learner_id=eq.'+lid),responses=await admin('/rest/v1/responses?learner_id=eq.'+lid);
  for(const {payload:p} of localPayloads){const a=ats.find(x=>x.source===p.source&&x.native_id===p.attempt_id);assert.ok(a);let raw=cps.find(x=>x.attempt_id===a.id).payload;
   // Last retained pinyin draft is intentionally preserved when a word completes.
   const expected=structuredClone(p);if(p.source==='legacy_pinyin'&&raw.raw.draft&&!expected.raw.draft)expected.raw.draft=raw.raw.draft;
   assert.deepEqual(raw,expected);
   const records=p.source==='m01'?p.raw.answers:p.source==='legacy_hanzi'?p.raw.records:p.source==='legacy_pinyin'?(p.raw.record?[p.raw.record]:[]):p.raw.answers.map(first=>({first,corrections:[]}));
   for(const r of records)for(const [index,answer] of [r.first,...(r.corrections||r.practice||[])].entries()){
    const row=responses.find(x=>x.attempt_id===a.id&&x.response_index===index&&require('node:util').isDeepStrictEqual(x.payload,answer));assert.ok(row,'server first/correction equals local');
    if(index>0){const parent=responses.find(x=>x.id===row.parent_response_id);assert.ok(parent&&parent.attempt_id===a.id&&parent.step_id===row.step_id&&parent.response_index===0)}
   }
  }
  const protectedStatus=await page.evaluate(async({manifest,op})=>{
   const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:')),s=JSON.parse(localStorage.getItem(k)).session;
   const send=async(name,body)=>{const r=await fetch(HSK_SYNC_CONFIG.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:HSK_SYNC_CONFIG.publicKey,Authorization:'Bearer '+s.access_token,'Content-Type':'application/json'},body:JSON.stringify(body)});return r.status};
   const changed=structuredClone(manifest);changed.source_hash='0'.repeat(64);
   return [await send('accept_sync_operation',{p_operation:JSON.stringify(op)}),await send('begin_migration_import',{p_manifest:changed})];
  },{manifest,op:beforeCloseQueue.find(o=>manifest.items.some(i=>i.operation_id===o.operation_id))});assert.deepEqual(protectedStatus,[422,422]);
  assert.equal(ats.length,9);assert.ok(responses.some(r=>r.payload.hints?.length));assert.ok(responses.some(r=>r.kind==='model_view'));
  // Repeated finish/refresh never imports a second copy.
  await page.locator('[data-action="sync-retry"]').click();await page.reload();await ready(page);await page.waitForTimeout(500);assert.equal((await admin('/rest/v1/attempts?learner_id=eq.'+lid)).length,9);assert.equal((await readBackups()).length,1);
  // The original active M01 still resumes and can produce the next saved state.
  await page.evaluate(async()=>{await act('m01-start-L01');const a=m01Active();a.draft.input=M01_DATA.words[m01Step(a).word].syllables.join('');await act('m01-menu');navigate('home')});await until(async()=>!(await queue()).length,'continuation ACK');assert.equal((await readBackups())[0].text,before);
  for(const width of [320,390]){await page.setViewportSize({width,height:844});await page.evaluate(()=>navigate('home'));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))}
  await page.screenshot({path:'/tmp/hsk-t07-import.png',fullPage:true});
  console.log('PASS T07 browser: parent denied, explicit preview/backup, 9 mixed attempts, missing ID mapping, new answers, partial import, lost ACK, browser restart, expired/invalid refresh, two tabs, account switch, exact PostgreSQL responses/checkpoints/links, completion and continued M01');
  // A second isolated database imports an identical fixed snapshot against existing history.
  // Use the original device ID for active attempts: ownership transfer is intentionally forbidden.
  const ctx2=await chromium.launch({headless:true,channel:'chrome',timeout:30000});try{
   for(let repeat=0;repeat<2;repeat++){const c2=await ctx2.newContext({viewport:{width:320,height:844}}),p2=await c2.newPage();await p2.goto(server.url);await ready(p2);
   const oldPage=page;page=p2;
   // Capture exactly current native state; same ID mapping for the original missing-ID record.
   const currentState=await oldPage.evaluate(()=>structuredClone(state));
   await p2.evaluate(async({value,device})=>{await commit(value);const key='hsk-device-v1:'+HSK_SYNC_CONFIG.url;localStorage.setItem(key,device);navigate('home')},{value:currentState,device});
   await login(owner);await p2.locator('[data-action="sync-import-preview"]').click();await p2.locator('#sync-import-owner').waitFor();
   // The synthetic second copy carries the persisted mapping, as a native-ID export would.
   const previewText=await p2.locator('#sync-panel').innerText();assert.ok(previewText.includes('Совпадений на сервере:'));
   await p2.locator('#sync-import-owner').check();await p2.locator('[data-action="sync-import-confirm"]').click();
   await until(async()=>{const m=await meta();return m.import?.status==='completed'},'matching existing history').catch(async e=>{console.error('MATCH DIAGNOSTIC',await p2.locator('#sync-panel').innerText(),await p2.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control');return Promise.all((await HSKQueue.pending(db,c.binding)).map(async o=>{const m=await HSKStorage.metadata(db,HSKStorage.attemptKey(c.binding,o.payload));return {source:o.source,id:o.attempt_id,revision:o.revision,base:o.base_revision,error:m?.last_error,blocked:m?.blocked?.code}}))}));throw e});
   assert.equal((await admin('/rest/v1/attempts?learner_id=eq.'+lid)).length,9);await c2.close();page=oldPage;}
  }finally{await ctx2.close()}
  // Conflicting existing ID is retained for review; an independent new repeat still imports.
  const collisionBrowser=await chromium.launch({headless:true,channel:'chrome',timeout:30000});try{
   const cc=await collisionBrowser.newContext(),p3=await cc.newPage();await p3.goto(server.url);await ready(p3);const oldPage=page;
   const state3=await oldPage.evaluate(()=>structuredClone(state));state3.sessions[0].id=initial.control.id_map['sessions/0'];state3.sessions[1].note='different original data';
   const newRepeat=structuredClone(state3.sessions[1]);newRepeat.id=randomUUID();delete newRepeat.note;state3.sessions.push(newRepeat);
   page=p3;await p3.evaluate(async({value,device})=>{await commit(value);localStorage.setItem('hsk-device-v1:'+HSK_SYNC_CONFIG.url,device);navigate('home')},{value:state3,device});
   await login(owner);await p3.locator('[data-action="sync-import-preview"]').click();await p3.locator('#sync-import-owner').waitFor();assert.ok((await p3.locator('#sync-panel').innerText()).includes('требуют разбора: 1'));
   await p3.locator('#sync-import-owner').check();await p3.locator('[data-action="sync-import-confirm"]').click();
   await until(async()=>{const q=await queue();if(q.length!==1)return false;return await p3.evaluate(async()=>{const c=await HSKStorage.metadata(db,'control'),ops=await HSKQueue.pending(db,c.binding);return !!(await HSKStorage.metadata(db,HSKStorage.attemptKey(c.binding,ops[0].payload))).blocked?.remote?.checkpoint})},'one preserved collision');
   assert.equal((await meta()).import.status,'pending');assert.equal((await queue())[0].attempt_id,state3.sessions[1].id);
   const latest=await admin('/rest/v1/attempts?learner_id=eq.'+lid);assert.equal(latest.length,10);const collided=latest.find(x=>x.native_id===state3.sessions[1].id);
   const saved=(await admin('/rest/v1/attempt_checkpoints?attempt_id=eq.'+collided.id))[0];assert.equal(saved.payload.raw.note,undefined);assert.equal((await readBackups())[0].text,JSON.stringify(state3));
   const import3=(await meta()).import;assert.equal((await admin('/rest/v1/migration_imports?id=eq.'+import3.id))[0].status,'pending');
   // Neither parent nor unrelated JWT can accept or finish this student's import.
   for(const u of [owner,parent,other]){
    if(u!==owner){await logout();await login(u)}
    const rights=await p3.evaluate(async({manifest,learner})=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:')),s=JSON.parse(localStorage.getItem(k)).session;
     const path=HSK_SYNC_CONFIG.url+'/rest/v1/migration_import_items',headers={apikey:HSK_SYNC_CONFIG.publicKey,Authorization:'Bearer '+s.access_token,'Content-Type':'application/json'};
     const read=await fetch(path+'?learner_id=eq.'+learner,{headers}),rows=await read.json(),codes=[];
     for(const method of ['POST','PATCH','DELETE']){const r=await fetch(path+(method==='POST'?'':'?learner_id=eq.'+learner),{method,headers,body:method==='DELETE'?undefined:JSON.stringify(rows[0]||{import_id:manifest.id})});codes.push(r.status)}
     const anon=await fetch(path,{headers:{apikey:HSK_SYNC_CONFIG.publicKey}});return {read:read.status,count:rows.length,codes,anon:anon.status};
    },{manifest:import3.manifest,learner:lid});assert.equal(rights.read,200);assert.equal(rights.count>0,u!==other);assert.ok(rights.codes.every(x=>x>=400&&x<500));assert.ok([401,403].includes(rights.anon));
    if(u===owner)continue;
    const statusCodes=await p3.evaluate(async manifest=>{const k=Object.keys(localStorage).find(k=>k.startsWith('hsk-auth-v1:')),s=JSON.parse(localStorage.getItem(k)).session;
     const codes=[];for(const name of ['begin_migration_import','finish_migration_import','accept_import_operation']){const r=await fetch(HSK_SYNC_CONFIG.url+'/rest/v1/rpc/'+name,{method:'POST',headers:{apikey:HSK_SYNC_CONFIG.publicKey,Authorization:'Bearer '+s.access_token,'Content-Type':'application/json'},body:JSON.stringify({p_manifest:manifest,...(name==='accept_import_operation'?{p_operation:'{}'}:{})})});codes.push(r.status)}return codes},import3.manifest);assert.deepEqual(statusCodes,[403,403,403]);
   }
   await cc.close();page=oldPage;
  }finally{await collisionBrowser.close()}
  console.log('PASS T07 existing history: identical records reused without duplicates; differing native ID preserved as conflict, independent repeat accepted; parent/unrelated import RPC refused');
  const corruptBrowser=await chromium.launch({headless:true,channel:'chrome',timeout:30000});try{
   const badContext=await corruptBrowser.newContext(),badPage=await badContext.newPage();await badPage.goto(server.url);await ready(badPage);
   const bad=structuredClone(original);bad.m01.version=99;
   await badPage.evaluate(value=>HSKStorage.atomic(db,['state'],'readwrite',tx=>tx.objectStore('state').put(value,'main')),bad);
   await badPage.reload();await badPage.locator('[data-action="export"]').waitFor();assert.ok((await badPage.locator('body').innerText()).includes('Прогресс требует проверки'));
   assert.equal(await badPage.evaluate(async()=>(await HSKImport.backups(db)).length),0);
   assert.equal(await badPage.evaluate(async()=>(await HSKStorage.atomic(db,['outbox'],'readonly',(tx,out)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>out(r.result)})).length),0);
   const exportPromise=badPage.waitForEvent('download');await badPage.locator('[data-action="export"]').click();const dl=await exportPromise;assert.deepEqual(JSON.parse(fs.readFileSync(await dl.path(),'utf8')),bad);
   assert.equal((await admin('/rest/v1/attempts?learner_id=eq.'+lid)).length,10);await badContext.close();
  }finally{await corruptBrowser.close()}
  console.log('PASS T07 malformed format: recovery/export original, no binding/import/queue/server changes');
  assert.deepEqual(errors,[]);
 }finally{await context?.close();await server.close();fs.rmSync(dir,{recursive:true,force:true})}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});
