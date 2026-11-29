// Synthetic canonical historical data; real local user Auth + API + PostgreSQL + browser.
const assert=require('node:assert/strict'),{spawnSync}=require('node:child_process'),{randomUUID,randomBytes}=require('node:crypto');
const A=require('../analytics.js'),{fixture}=require('./analytics-fixture.cjs'),{start}=require('./sync-server.cjs'),{chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
async function until(fn,label='condition'){for(let n=0;n<240;n++){if(await fn())return;await new Promise(r=>setTimeout(r,250))}throw Error('Timeout '+label)}
async function main(){
 const stat=spawnSync('supabase',['status','-o','json'],{encoding:'utf8'});assert.equal(stat.status,0);const keys=JSON.parse(stat.stdout);assert.match(keys.API_URL,/^http:\/\/(127\.0\.0\.1|localhost):54321$/);
 async function call(path,method='GET',body,token=keys.SERVICE_ROLE_KEY){const r=await fetch(keys.API_URL+path,{method,headers:{apikey:keys.ANON_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});let data;try{data=await r.json()}catch{}return {status:r.status,data}}
 const ok=r=>{assert.ok(r.status>=200&&r.status<300,`HTTP ${r.status}: ${JSON.stringify(r.data)}`);return r.data};
 const admin=async(p,m,b)=>ok(await call('/rest/v1/'+p,m,b));
 async function user(){const email=`t09-${randomUUID()}@example.invalid`,password=randomBytes(32).toString('base64url'),u=ok(await call('/auth/v1/admin/users','POST',{email,password,email_confirm:true}));const session=ok(await call('/auth/v1/token?grant_type=password','POST',{email,password},keys.ANON_KEY));return {id:u.id,email,password,token:session.access_token}}
 const student=await user(),parent=await user(),stranger=await user(),other=await user(),lid=randomUUID(),foreign=randomUUID(),device=randomUUID();
 await admin('learners','POST',[{id:lid,display_name:'Аналитика: синтетический ученик',timezone:'Asia/Tokyo'},{id:foreign,display_name:'Пустой чужой профиль',timezone:'UTC'}]);
 await admin('learner_access','POST',[{learner_id:lid,auth_user_id:student.id,role:'student'},{learner_id:lid,auth_user_id:parent.id,role:'parent'},{learner_id:foreign,auth_user_id:other.id,role:'parent'}]);await admin('devices','POST',{id:device,learner_id:lid,auth_user_id:student.id});
 const records=fixture(),ids=Object.fromEntries(records.map(r=>[r.name,r.attempt.id]));
 for(const r of records){r.attempt.learner_id=lid;r.attempt.writer_device_id=device;for(const x of r.responses)x.learner_id=lid;await admin('attempts','POST',r.attempt);await admin('attempt_checkpoints','POST',{attempt_id:r.attempt.id,learner_id:lid,revision:1,payload:r.payload});if(r.responses.length)await admin('responses','POST',r.responses)}
 const rpc=(b,token=parent.token)=>call('/rest/v1/rpc/parent_analytics_page','POST',{p_learner:lid,p_days:0,...b},token);
 for(const token of [student.token,stranger.token,other.token,keys.ANON_KEY])assert.ok([401,403].includes((await rpc({},token)).status));assert.equal((await rpc({p_learner:foreign})).status,403);
 for(const b of [{p_offset:-1},{p_offset:null},{p_limit:51},{p_limit:0},{p_days:9},{p_days:null}])assert.equal((await rpc(b)).status,422);
 const all=[];let version;for(let offset=0;offset<records.length;offset+=3){const page=ok(await rpc({p_offset:offset,p_limit:3}));assert.equal(page.total,13);version??=page.revision;assert.equal(page.revision,version);all.push(...page.rows)}
 assert.equal(new Set(all.map(x=>x.attempt.id)).size,13);
 const db={attempts:await admin('attempts?learner_id=eq.'+lid),responses:await admin('responses?learner_id=eq.'+lid),checkpoints:await admin('attempt_checkpoints?learner_id=eq.'+lid),operations:await admin('sync_operations?learner_id=eq.'+lid)};
 const sort=a=>[...a].sort((x,y)=>x.id.localeCompare(y.id));for(const r of all){assert.deepEqual(r.attempt,db.attempts.find(x=>x.id===r.attempt.id));assert.deepEqual(sort(r.responses),sort(db.responses.filter(x=>x.attempt_id===r.attempt.id)));assert.deepEqual(r.payload,db.checkpoints.find(x=>x.attempt_id===r.attempt.id).payload)}
 const analytics=A.calculate(all),first=analytics.groups.study.first;
 // Independent explicit manual expectations, not calculated from the engine under test.
 for(const [skill,n,d] of [['recognition',1,2],['listening',1,2],['pinyin_word',2,4],['tones',4,8],['sentence_comprehension',1,2]])assert.deepEqual([first[skill].correct,first[skill].total],[n,d]);
 assert.deepEqual(first.writing.categories,{clean:1,corrected:1,assisted:1,incomplete:1});assert.equal(first.writing.unknown,1);assert.equal(analytics.diagnostic.count,2);assert.equal(analytics.partial_attempts,2);assert.equal(analytics.groups.study.corrections.pinyin_word.correct,1);
 const comparison=analytics.comparisons.find(g=>g.source==='m01'&&g.mode==='study'&&g.content_version==='m01-v1');assert.equal(comparison.first,ids.A);assert.equal(comparison.last,ids.B);assert.deepEqual(comparison.best.pinyin_word.ids,[ids.B]);
 console.log('PASS T09 real JWT/API: manual numerators/denominators, writing categories, corrections, partial, versions, explicit IDs; every normalized response/checkpoint equals PostgreSQL; paged reader and RLS/anon/student/forged learner refusal');
 const server=await start({url:keys.API_URL,publicKey:keys.ANON_KEY});let browser;
 try{
  browser=await chromium.launch({headless:true,channel:'chrome'});const ctx=await browser.newContext({viewport:{width:390,height:844}}),p=await ctx.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
  const loaded=()=>until(()=>p.locator('#parent-status').innerText().then(x=>x==='Кабинет обновлён.'||x.startsWith('Офлайн:')),'dashboard');
  async function login(u){await p.locator('#parent-email').fill(u.email);await p.locator('#parent-password').fill(u.password);await p.locator('#parent-password').press('Enter');await until(()=>p.locator('#parent-account').innerText().then(x=>x===u.email));await loaded()}
  await p.goto(server.url+'parent.html');await login(parent);await p.locator('#period-select').selectOption('0');await loaded();assert.equal(await p.locator('#summary-total').innerText(),'13');assert.equal(await p.locator('.history-row').count(),10);
  for(const skill of ['recognition','listening','sentence_comprehension'])assert.equal(await p.locator(`[data-metric="study:${skill}"]`).innerText(),'1/2 · 50%');assert.equal(await p.locator('[data-metric="study:pinyin_word"]').innerText(),'2/4 · 50%');assert.equal(await p.locator('[data-metric="study:tones"]').innerText(),'4/8 · 50%');assert.match(await p.locator('[data-metric="study:writing"]').innerText(),/Без ошибок: 1.*С исправлениями: 1.*С помощью: 1.*Не завершено: 1/);
  const expectedText=await p.locator('#parent-analytics').innerText();await p.locator('#parent-next').click();await loaded();assert.equal(await p.locator('#parent-analytics').innerText(),expectedText);
  // Evidence from outside the loaded history page opens authorized detail with original first/correction/hints.
  const onPage=new Set(await p.locator('.history-row [data-attempt]').evaluateAll(a=>a.map(x=>x.dataset.attempt)));const outside=[ids.A,ids.B,ids.D].find(id=>!onPage.has(id));assert.ok(outside);
  await p.locator(`#parent-analytics [data-evidence="${outside}"]`).first().evaluate(el=>{for(let x=el.parentElement;x;x=x.parentElement)if(x.tagName==='DETAILS')x.open=true});await p.locator(`#parent-analytics [data-evidence="${outside}"]`).first().click();await p.locator('#detail-heading').waitFor();assert.match(await p.locator('#parent-detail').innerText(),/Первый ответ/);await p.locator('#detail-close').click();
  const sample=p.locator('[data-sample="朋"]');await sample.locator('summary').click();await sample.locator('svg path').first().waitFor();assert.equal(await sample.locator('svg path').count(),8);
  await p.locator('#parent-analytics').getByText('Типичные ошибки',{exact:true}).click();await p.locator('#parent-analytics').getByText('Сравнение завершённых прохождений',{exact:true}).click();
  for(const width of [320,390,1280]){await p.setViewportSize({width,height:900});assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await p.screenshot({path:`/tmp/hsk-t09-${width}.png`,fullPage:true})}
  await p.locator('#period-select').focus();await p.keyboard.press('Tab');assert.equal(await p.evaluate(()=>document.activeElement.id),'parent-refresh');
  // Earlier cache only, isolated by account. Network is deliberately unavailable, not a mock response.
  await ctx.setOffline(true);await p.locator('#parent-refresh').click();await loaded();assert.match(await p.locator('#parent-status').innerText(),/^Офлайн:/);assert.equal(await p.locator('[data-metric="study:tones"]').innerText(),'4/8 · 50%');await ctx.setOffline(false);
  // Actual permission revocation discards analytics, including old offline copies.
  await admin('learner_access?learner_id=eq.'+lid+'&auth_user_id=eq.'+parent.id,'DELETE');await p.locator('#parent-refresh').click();await until(()=>p.locator('#parent-status').innerText().then(x=>x.includes('нет связанного')));assert.equal(await p.locator('#parent-analytics').innerText(),'');assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});await login(other);assert.equal(await p.locator('#summary-total').innerText(),'0');assert.equal(await p.locator('[data-metric="study:tones"]').innerText(),'Нет данных');assert.equal(await p.locator('[data-sample]').count(),0);
  // Hold a real successful analytics reply across logout; old results cannot restore DOM/cache.
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});await admin('learner_access','POST',{learner_id:lid,auth_user_id:parent.id,role:'parent'});
  await login(parent);await p.locator('#period-select').selectOption('0');await loaded();
  // Fault-injection over a real API reply tests refusal of mixed/incomplete batches, not RLS.
  for(const fault of ['revision','empty']){
   await p.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.includes('analytics:'))localStorage.removeItem(k)});
   const routeHandler=async route=>{const response=await route.fetch(),value=await response.json();if(fault==='revision')value.revision='different-revision';else value.rows=[];await route.fulfill({response,json:value})};
   await ctx.route('**/rest/v1/rpc/parent_analytics_page',routeHandler);await p.locator('#parent-refresh').click();
   await until(()=>p.locator('#parent-status').innerText().then(x=>x.includes(fault==='revision'?'изменились во время':'Неполная аналитика')),'reject mixed/incomplete analytics');assert.equal(await p.locator('#parent-data').isVisible(),false);
   await ctx.unroute('**/rest/v1/rpc/parent_analytics_page',routeHandler);await p.locator('#parent-refresh').click();await loaded();assert.equal(await p.locator('[data-metric="study:tones"]').innerText(),'4/8 · 50%');
  }
  await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});
  let arrived,release;const entered=new Promise(r=>arrived=r),gate=new Promise(r=>release=r);let held=false;
  await ctx.route('**/rest/v1/rpc/parent_analytics_page',async route=>{if(held){await route.continue();return}held=true;const response=await route.fetch();arrived();await gate;await route.fulfill({response})});
  await p.locator('#parent-email').fill(parent.email);await p.locator('#parent-password').fill(parent.password);await p.locator('#parent-password').press('Enter');await entered;await p.locator('#parent-logout').click();await p.locator('#parent-login').waitFor({state:'visible'});release();await p.waitForTimeout(400);assert.equal(await p.locator('#parent-analytics').innerText(),'');assert.equal(await p.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('hsk-parent-cache-v1:')).length),0);
  assert.deepEqual(errors,[]);assert.equal(await p.evaluate(async()=>(await indexedDB.databases()).some(x=>x.name==='hsk-quest-v1')),false);
  assert.deepEqual(sort(await admin('attempts?learner_id=eq.'+lid)),sort(db.attempts));assert.deepEqual(sort(await admin('responses?learner_id=eq.'+lid)),sort(db.responses));assert.deepEqual((await admin('attempt_checkpoints?learner_id=eq.'+lid)).sort((a,b)=>a.attempt_id.localeCompare(b.attempt_id)),db.checkpoints.sort((a,b)=>a.attempt_id.localeCompare(b.attempt_id)));assert.deepEqual(await admin('sync_operations?learner_id=eq.'+lid),db.operations);
  console.log('PASS T09 browser: whole-period > history page, off-page evidence, actual stroke preview, offline analytics, revoke/logout/account cache isolation, delayed API race, 320/390/desktop + keyboard, no teaching DB/outbox/server changes');await ctx.close();
 }finally{await browser?.close();await server.close()}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1});
