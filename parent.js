// Parent-only reader. No learning storage, profile binding, queue or import dependencies.
const HSKParent=(()=>{
 const M=HSKParentModel,$=s=>document.querySelector(s);
 let config,key,prefix,epoch,links=[],learner=null,days=7,offset=0,data=null,seq=0,busy=false,account=null,detailId=null,detailTrigger=null;
 const failure=(code,message)=>Object.assign(new Error(message),{code});
 function settings(value){
  if(!value)return null;const url=new URL(value.url),publicKey=value.publicKey;
  if(url.username||url.password||url.search||url.hash||!['https:','http:'].includes(url.protocol)||url.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(url.hostname))throw Error('Для подключения нужен HTTPS или локальный Supabase.');
  let role;try{role=JSON.parse(atob(publicKey.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role}catch{}
  if(typeof publicKey!=='string'||!publicKey.startsWith('sb_publishable_')&&role!=='anon')throw Error('Допустим только публичный anon/publishable ключ.');
  return {url:url.href.replace(/\/$/,''),publicKey};
 }
 const saved=()=>{try{return JSON.parse(localStorage.getItem(key))||{session:null}}catch{return {session:null}}};
 const lock=fn=>navigator.locks.request('hsk-parent-auth:'+config.url,fn);
 const cachePrefix=uid=>prefix+uid+':';
 function clearCache(uid){if(!uid)return;for(const k of Object.keys(localStorage))if(k.startsWith(cachePrefix(uid)))localStorage.removeItem(k)}
 function cacheRead(uid,name){try{const x=JSON.parse(localStorage.getItem(cachePrefix(uid)+name));return x?.account===uid?x:null}catch{return null}}
 function cacheWrite(uid,name,payload){try{localStorage.setItem(cachePrefix(uid)+name,JSON.stringify({account:uid,...payload}))}catch{/* Quota failure disables this cache entry, never hides received data. */}}
 const active=(id,e)=>saved().session?.user.id===id&&saved().epoch===e;
 function status(text){$('#parent-status').textContent=text}
 function hide(){data=null;$('#parent-data').hidden=true;$('#parent-detail').hidden=true;for(const id of ['parent-freshness','parent-overview','parent-history','parent-analytics','parent-detail','parent-page'])$('#'+id).replaceChildren();$('#learner-select').replaceChildren()}
 function paintSession(){const s=saved().session;$('#parent-login').hidden=!!s;$('#parent-controls').hidden=!s;$('#parent-account').textContent=s?.user.email||''}
 function setBusy(x){busy=x;for(const id of ['parent-refresh','learner-select','period-select','parent-next','parent-prev'])$( '#'+id).disabled=x;$('#login-form [type="submit"]').disabled=x;$('#parent-prev').disabled=x||!data||offset===0;$('#parent-next').disabled=x||!data||offset+10>=data.total}
 async function request(path,{token,body,method='GET'}={}){
  let r;try{r=await fetch(config.url+path,{method,cache:'no-store',credentials:'omit',headers:{apikey:config.publicKey,...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000)})}catch{throw failure(0,'Нет связи с сервером.')}
  let value;try{value=await r.json()}catch{value=null}
  if(!r.ok)throw Object.assign(failure(r.status,r.status===401?'Сессия истекла. Войди снова.':r.status===403?'Доступ к ученику отсутствует.':'Не удалось получить данные. Повтори обновление.'),{authCode:value?.error_code});
  if(value===null)throw failure(500,'Сервер вернул неподдерживаемый ответ.');return value;
 }
 async function accessToken(uid,e,force=false,previous){return lock(async()=>{
  let stored=saved(),s=stored.session;if(!active(uid,e))throw failure(401,'Сессия изменилась. Войди снова.');
  if(!force&&s.expires_at>Date.now()/1000+45||force&&previous&&previous!==s.access_token)return s.access_token;
  try{
   const next=await request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:s.refresh_token}});
   if(next.user?.id!==uid)throw failure(401,'Сессия изменилась.');
   localStorage.setItem(key,JSON.stringify({session:next,epoch:e}));return next.access_token;
  }catch(err){if([400,401,403].includes(err.code)||err.code===0&&s.expires_at<=Date.now()/1000){clearCache(uid);localStorage.setItem(key,JSON.stringify({session:null,epoch:crypto.randomUUID()}));throw failure(401,'Сессия истекла. Войди снова.')}throw err}
 })}
 async function api(path,body,uid,e){
  const t=await accessToken(uid,e);
  try{return await request(path,{token:t,method:body===undefined?'GET':'POST',body})}catch(err){if(err.code!==401)throw err;const refreshed=await accessToken(uid,e,true,t);return request(path,{token:refreshed,method:body===undefined?'GET':'POST',body})}
 }
 async function store(uid,e,name,payload,ticket){await lock(()=>{if(ticket===seq&&active(uid,e))cacheWrite(uid,name,payload)})}
 function draw(view,loadedAt,offline){
  const zone=view.learner.timezone;data=view;
  $('#parent-data').hidden=false;
  $('#parent-freshness').innerHTML=`<strong>${offline?'Офлайн · ранее загруженные данные':'Данные получены с сервера'}</strong><br>Обновление кабинета: ${M.esc(M.date(loadedAt,zone))}<br>Последнее подтверждение сервером: ${M.esc(M.date(view.last_sync_at,zone))}<br>Последний результат получен сервером: ${M.esc(M.date(view.last_result_received_at,zone))}<p class="mini">Часовой пояс: ${M.esc(zone)}. Новые занятия могли остаться на устройстве ученика и ещё не поступить на сервер.${offline?' Доступ проверялся при последней загрузке; изменения на сервере сейчас недоступны.':''}</p>`;
  const latest=view.latest;
  $('#parent-overview').innerHTML=`<h2>${M.esc(view.learner.display_name)}</h2><div class="statgrid"><div class="stat"><small>Прохождений за период</small><strong id="summary-total">${view.total}</strong></div><div class="stat"><small>Завершено</small><strong id="summary-completed">${view.completed}</strong></div><div class="stat"><small>В процессе</small><strong id="summary-active">${view.in_progress}</strong></div><div class="stat"><small>Прервано</small><strong id="summary-abandoned">${view.abandoned}</strong></div></div><p class="mini">Незавершённых (в процессе и прервано): <strong id="summary-unfinished">${view.in_progress+view.abandoned}</strong></p><section class="card"><h2>Завершённые занятия</h2><p>Уникальных уроков M01: <strong id="summary-unique-m01">${view.unique_m01}</strong></p><p>Уникальных обычных тренировок: <strong id="summary-unique-daily">${view.unique_daily}</strong></p><p class="mini">Повтор M01 не добавляет уникальный урок. Обычные тренировки группируются по сохранённому занятию/дню. Прежние тренировки учитываются отдельно от M01: завершённых прохождений ${view.legacy_completed}.</p></section><section class="card"><h2>Последнее полученное за период</h2>${latest?`<p><strong>${M.esc(M.title(latest))}</strong></p><p>Начало по устройству: ${M.esc(M.date(latest.started_at,zone))}</p><p>Получено сервером: ${M.esc(M.date(latest.server_updated_at,zone))}</p><p>${M.esc(M.statuses[latest.status]||'Нет данных')}</p>`:'<p>Нет полученных результатов за выбранный период. Это не означает, что ученик не занимался.</p>'}</section>${view.unknown_start?`<p class="notice">Без известной даты начала: ${view.unknown_start}. ${days?'Они не включены в этот период; выбери «Весь период», чтобы увидеть их.':'Номер прохождения для записей без известного времени начала — «Нет данных».'}</p>`:''}`;
  $('#parent-analytics').innerHTML=HSKAnalyticsView.render(view.analytics,zone);
  $('#parent-history').innerHTML=view.rows.length?view.rows.map(row=>`<article class="history-row"><div><span class="pill">${M.esc(M.sources[row.source]||'Нет данных')}</span><h3>${M.esc(M.title(row))}</h3><p>${M.esc(M.date(row.started_at,zone))} · ${M.esc(M.modes[row.saved_mode]||'Нет данных')}</p><p>${M.esc(M.statuses[row.status]||'Нет данных')}${row.status!=='completed'?' · частичный результат':''}</p><p class="mini">Прохождение № ${row.occurrence??'Нет данных'}</p></div><button class="secondary" data-attempt="${M.esc(row.id)}">Подробнее</button></article>`).join(''):'<p class="card">Полученной истории за этот период пока нет.</p>';
  $('#parent-page').textContent=`Страница ${Math.floor(offset/10)+1} из ${Math.max(1,Math.ceil(view.total/10))}`;
  $('#parent-prev').disabled=offset===0||busy;$('#parent-next').disabled=offset+10>=view.total||busy;
 }
 async function analytics(view,uid,e,ticket){
  const name=`analytics:${HSK_BUILD}:${learner}:${days}:${view.revision}`,old=cacheRead(uid,name);
  if(old?.value?.schema===1)return old.value;
  if(view.total>5000)throw failure(422,'Аналитика этого периода превышает лимит 5000 прохождений. Выбери меньший период.');
  const records=[],ids=new Set();let bytes=0;
  do{
   if(ticket!==seq||!active(uid,e))throw failure(409,'Загрузка отменена: сессия изменилась.');
   const page=await api('/rest/v1/rpc/parent_analytics_page',{p_learner:learner,p_days:days,p_offset:records.length,p_limit:25},uid,e);
   if(page.learner_id!==learner||page.revision!==view.revision||page.total!==view.total||page.period_from!==view.period_from||page.period_until!==view.period_until||!Array.isArray(page.rows))throw failure(409,'Результаты изменились во время загрузки. Обнови кабинет.');
   bytes+=new TextEncoder().encode(JSON.stringify(page)).byteLength;if(bytes>25*1024*1024)throw failure(422,'Слишком большой объём аналитики. Выбери меньший период.');
   for(const r of page.rows){if(!r.attempt||r.attempt.learner_id!==learner||ids.has(r.attempt.id)||!Array.isArray(r.responses)||r.responses.some(x=>x.learner_id!==learner||x.attempt_id!==r.attempt.id))throw failure(500,'Аналитика не прошла проверку.');ids.add(r.attempt.id);records.push(r)}
   if(records.length>view.total||!page.rows.length&&records.length<view.total)throw failure(409,'Неполная аналитика. Обнови кабинет.');
  }while(records.length<view.total);
  const value=HSKAnalytics.calculate(records);await store(uid,e,name,{value},ticket);return value;
 }
 async function denied(uid,text){clearCache(uid);hide();links=[];$('#learner-select').replaceChildren();status(text)}
 async function refresh(){
  if(!config)return;const s=saved(),uid=s.session?.user.id,e=s.epoch,ticket=++seq;
  if(account&&account!==uid)clearCache(account);account=uid;hide();paintSession();if(!uid){status('Войди под аккаунтом родителя.');setBusy(false);return}
  epoch=e;setBusy(true);status('Загружаем данные…');let offline=false,available;
  try{
   try{
    const access=await api('/rest/v1/learner_access?auth_user_id=eq.'+uid+'&role=eq.parent',undefined,uid,e);
    if(!access.length)throw failure(403,'У этого аккаунта нет связанного ученика.');
    available=[];
    for(const a of access){const row=await api('/rest/v1/learners?id=eq.'+a.learner_id,undefined,uid,e);if(row.length!==1)throw failure(403,'Доступ к ученику отсутствует.');available.push(row[0])}
    await store(uid,e,'links',{value:available,loaded_at:new Date().toISOString()},ticket);
   }catch(err){if(err.code!==0)throw err;const cached=cacheRead(uid,'links');if(!cached)throw err;available=cached.value;offline=true}
   if(ticket!==seq||!active(uid,e))return;
   const requested=new URL(location.href).searchParams.get('learner_id');
   learner=learner||requested||available[0]?.id;
   if(!available.some(x=>x.id===learner))throw failure(403,'У выбранного ученика нет связи с этим аккаунтом.');
   links=available;$('#learner-select').innerHTML=links.map(l=>`<option value="${M.esc(l.id)}">${M.esc(l.display_name)}</option>`).join('');$('#learner-select').value=learner;
   const cacheName=`page:${learner}:${days}:${offset}`;let view,loaded;
   try{
    if(offline)throw failure(0,'Нет связи.');
    view=await api('/rest/v1/rpc/parent_dashboard',{p_learner:learner,p_days:days,p_offset:offset,p_limit:10},uid,e);
    if(view.learner?.id!==learner||!Array.isArray(view.rows))throw failure(500,'Ответ кабинета не прошёл проверку.');
    const old=cacheRead(uid,cacheName);
    if(offset>0&&old?.value.revision!==undefined&&old.value.revision!==view.revision){offset=0;return refresh()}
    // A page change compares against the currently loaded first-page revision, too.
    const first=cacheRead(uid,`page:${learner}:${days}:0`);
    if(offset>0&&first&&first.value.revision!==view.revision){offset=0;return refresh()}
    if(offset>0&&!view.rows.length){offset=0;return refresh()}
    view.analytics=await analytics(view,uid,e,ticket);
    loaded=new Date().toISOString();await store(uid,e,cacheName,{value:view,learner,days,offset,loaded_at:loaded},ticket);
   }catch(err){if(err.code!==0)throw err;const cached=cacheRead(uid,cacheName);if(!cached||cached.learner!==learner)throw failure(0,'Эта страница не была загружена. Обнови кабинет при подключении.');view=cached.value;loaded=cached.loaded_at;offline=true}
   if(ticket!==seq||!active(uid,e))return;
   setBusy(false);draw(view,loaded,offline);status(offline?'Офлайн: показана сохранённая копия с датой загрузки.':'Кабинет обновлён.');
  }catch(err){if(ticket!==seq)return;
   if([401,403].includes(err.code)){await denied(uid,err.message);if(err.code===401)await lock(()=>{if(active(uid,e))localStorage.setItem(key,JSON.stringify({session:null,epoch:crypto.randomUUID()}))});paintSession()}
   else status(err.message);
  }finally{if(ticket===seq){setBusy(false);if(data){$('#parent-prev').disabled=offset===0;$('#parent-next').disabled=offset+10>=data.total}}}
 }
 async function openDetail(id,trigger){
  if(!data||!data.rows.some(x=>x.id===id)&&!data.analytics?.attempts.some(x=>x.id===id))return;
  const s=saved(),uid=s.session?.user.id,e=s.epoch,ticket=++seq,chosen=learner,zone=data.learner.timezone,row=data.rows.find(x=>x.id===id)||data.analytics.attempts.find(x=>x.id===id);
  $('#parent-detail').hidden=true;status('Загружаем подробности…');
  const name=`detail:${chosen}:${id}:${row.revision}`;let result,offline=false,loaded;
  try{
   try{result=await api('/rest/v1/rpc/parent_attempt_detail',{p_learner:chosen,p_attempt:id},uid,e);
    if(result.attempt?.learner_id!==chosen||result.attempt?.id!==id||!Array.isArray(result.responses))throw failure(500,'Детали не прошли проверку.');
    loaded=new Date().toISOString();await store(uid,e,name,{value:result,learner:chosen,loaded_at:loaded},ticket);
   }catch(err){if(err.code!==0)throw err;const cached=cacheRead(uid,name);if(!cached||cached.learner!==chosen)throw failure(0,'Эти детали ещё не загружены. Подключись к сети.');result=cached.value;loaded=cached.loaded_at;offline=true}
   if(ticket!==seq||!active(uid,e)||learner!==chosen)return;
   detailId=id;detailTrigger=trigger;$('#parent-detail').innerHTML=`<p class="notice">${offline?'Офлайн · ранее загруженные детали. ':'Детали загружены. '}Обновление: ${M.esc(M.date(loaded,zone))}</p>`+M.detail(result,zone);$('#parent-detail').hidden=false;$('#parent-detail').focus();status(offline?'Показаны сохранённые детали.':'Детали получены.');
  }catch(err){if(ticket!==seq)return;if([401,403].includes(err.code)){await denied(uid,err.message);if(err.code===401)await lock(()=>{if(active(uid,e))localStorage.setItem(key,JSON.stringify({session:null,epoch:crypto.randomUUID()}))});paintSession()}else status(err.message)}
 }
 async function login(event){event.preventDefault();if(busy)return;
  const form=event.currentTarget,body=HSKAuthForm.values(form),ticket=++seq;
  setBusy(true);HSKAuthForm.message(form,'Выполняем вход…');
  try{
   await lock(async()=>{const response=await request('/auth/v1/token?grant_type=password',{method:'POST',body});if(ticket!==seq)return;if(!response.access_token||!response.user?.id)throw failure(500);clearCache(saved().session?.user.id);localStorage.setItem(key,JSON.stringify({session:response,epoch:crypto.randomUUID()}))});
   if(ticket!==seq)return;
   HSKAuthForm.clearPassword(form);HSKAuthForm.message(form,'');
   learner=null;offset=0;days=7;$('#period-select').value='7';await refresh();
  }catch(err){if(ticket===seq)HSKAuthForm.message(form,HSKAuthForm.loginError(err.code,err.authCode))}finally{setBusy(false)}
 }
 async function logout(){const current=saved().session;++seq;hide();links=[];learner=null;offset=0;setBusy(false);
  await lock(()=>{clearCache(account);clearCache(current?.user.id);localStorage.setItem(key,JSON.stringify({session:null,epoch:crypto.randomUUID()}))});paintSession();$('#parent-email').value='';$('#parent-password').value='';status('Выход выполнен. Кэш кабинета очищен.');
  if(current)try{await request('/auth/v1/logout?scope=local',{method:'POST',token:current.access_token})}catch{}
 }
 async function prepareOffline(){
  const output=$('#parent-offline-status');if(!('serviceWorker' in navigator)){output.textContent='Офлайн-запуск не поддерживается этим браузером.';return}
  $('#parent-offline').disabled=true;output.textContent='Загружаем и проверяем пакет приложения…';
  try{
   const scope=new URL('./',location.href).pathname,r=await navigator.serviceWorker.register(new URL('sw.js?package='+HSK_BUILD,location.href),{scope,updateViaCache:'none'});
   const worker=r.installing||r.waiting||r.active;
   if(worker?.state==='installing')await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Загрузка не завершилась. Повтори подготовку.')),120000);worker.addEventListener('statechange',()=>{if(['installed','activated','redundant'].includes(worker.state)){clearTimeout(timer);worker.state==='redundant'?reject(Error('Пакет не загружен полностью. Повтори.')):resolve()}})});
   const w=r.waiting||r.active;if(!w)throw Error('Пакет ещё не готов. Повтори.');
   const checked=await new Promise((resolve,reject)=>{const c=new MessageChannel(),t=setTimeout(()=>reject(Error('Проверка не завершилась. Повтори.')),120000);c.port1.onmessage=e=>{clearTimeout(t);c.port1.close();resolve(e.data)};w.postMessage({type:'HSK_OFFLINE_STATUS'},[c.port2])});
   if(!checked.ready)throw Error('Полный пакет не подтверждён. Повтори подготовку.');
   output.textContent=r.waiting?'Обновление проверено. Заверши занятия, закрой все вкладки HSK Quest и открой снова.':'Офлайн-просмотр приложения готов. Доступны только ранее загруженные страницы и детали с отметкой актуальности.';
  }catch(err){output.textContent=err.message}finally{$('#parent-offline').disabled=false}
 }
 async function start(){
  try{config=settings(globalThis.HSK_SYNC_CONFIG);if(!config){status('Подключение кабинета не настроено.');return}
   if(!navigator.locks)throw Error('Для безопасного входа нужен браузер с Web Locks.');
   key='hsk-parent-auth-v1:'+config.url;prefix='hsk-parent-cache-v1:'+config.url+':';
   $('#parent-offline').addEventListener('click',()=>void prepareOffline());$('#login-form').addEventListener('submit',login);$('#parent-logout').addEventListener('click',()=>void logout());$('#parent-refresh').addEventListener('click',()=>void refresh());
   $('#period-select').addEventListener('change',()=>{days=Number($('#period-select').value);offset=0;void refresh()});
   $('#learner-select').addEventListener('change',()=>{learner=$('#learner-select').value;offset=0;void refresh()});
   $('#parent-next').addEventListener('click',()=>{if(data&&offset+10<data.total){offset+=10;void refresh()}});$('#parent-prev').addEventListener('click',()=>{offset=Math.max(0,offset-10);void refresh()});
   document.addEventListener('click',event=>{const b=event.target.closest('[data-attempt],[data-evidence]');if(b)void openDetail(b.dataset.attempt||b.dataset.evidence,b);if(event.target.id==='detail-close'){const id=detailId;$('#parent-detail').hidden=true;(detailTrigger?.isConnected?detailTrigger:document.querySelector(`[data-attempt="${id}"]`))?.focus()}});
   document.addEventListener('toggle',event=>{if(event.target.matches('.writing-sample'))void HSKAnalyticsView.sample(event.target)},true);
   document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&!busy)void refresh()});window.addEventListener('online',()=>{if(!busy)void refresh()});window.addEventListener('pagehide',()=>{++seq;hide()});window.addEventListener('pageshow',event=>{if(event.persisted)void refresh()});
   window.addEventListener('storage',event=>{if(event.key===key&&saved().epoch!==epoch){++seq;hide();learner=null;void refresh()}});
   await refresh();
  }catch(err){status(err.message)}
 }
 return Object.freeze({start,refresh,settings});
})();
void HSKParent.start();
