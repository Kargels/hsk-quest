// Native Auth/REST transport; no SDK, administrative credentials or automatic import.
const HSKSync=(()=>{
 let db,config,sessionKey,deviceKey,started=false,running=false,again=false,timer,attempt=0,nextAt=0;
 let message='Сохранено на устройстве',loginMessage='',binding=null,user=null,working=false,plan=null,importState=null,newOnly=false,dailyReview=null;
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const error=(code,text)=>Object.assign(new Error(text),{code});
 function settings(value){
  if(!value)return null;
  const u=new URL(value.url);if(u.username||u.password||u.search||u.hash||!['https:','http:'].includes(u.protocol)||u.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('Нужен HTTPS или локальный Supabase.');
  const key=value.publicKey;
  if(typeof key!=='string')throw Error('Нужен публичный ключ.');
  if(!key.startsWith('sb_publishable_')){
   let role;try{role=JSON.parse(atob(key.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).role}catch{}
   if(role!=='anon')throw Error('Допустим только публичный anon/publishable ключ.');
  }
  return {url:u.href.replace(/\/$/,''),publicKey:key};
 }
 const saved=()=>{try{return JSON.parse(localStorage.getItem(sessionKey))||{session:null}}catch{return {session:null}}};
 function save(session,audience=session?saved().audience:null){localStorage.setItem(sessionKey,JSON.stringify({session,audience,epoch:crypto.randomUUID()}));user=session?.user||null}
 const lock=fn=>navigator.locks.request('hsk-auth:'+config.url,fn);
 async function request(path,{token,body,method='GET'}={}){
  let response;
  try{response=await fetch(config.url+path,{method,cache:'no-store',credentials:'omit',headers:{apikey:config.publicKey,...(token?{Authorization:'Bearer '+token}:{}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000)})}catch{throw error(0,'Нет связи. Результаты сохранены на устройстве.')}
  let value;try{value=await response.json()}catch{value={}}
  if(!response.ok){const e=error(response.status,response.status===401?'Требуется вход':response.status===403?'Нет доступа. Результаты сохранены на устройстве.':response.status===409?'Конфликт попытки. Результаты сохранены на устройстве.':response.status===422?'Операция требует проверки. Результаты сохранены на устройстве.':'Ошибка синхронизации. Результаты сохранены на устройстве.');e.remote=value?.details||null;e.authCode=value?.error_code;throw e}
  return value;
 }
 async function token(expected,force=false,oldToken){return lock(async()=>{
  let s=saved().session;
  if(!s||s.user.id!==expected)throw error(401,'Войди под владельцем локального прогресса.');
  if(!force&&s.expires_at>Date.now()/1000+45||force&&oldToken&&s.access_token!==oldToken)return s.access_token;
  try{
   const next=await request('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:{refresh_token:s.refresh_token}});
   if(next.user?.id!==expected)throw error(401,'Профиль сессии изменился.');
   save(next);return next.access_token;
  }catch(e){if([400,401,403].includes(e.code)){save(null);throw error(401,'Сессия истекла. Войди снова. Результаты сохранены на устройстве.')}throw e}
 })}
 async function api(path,options={},expected=saved().session?.user.id){
  const first=await token(expected);
  try{return await request(path,{...options,token:first})}catch(e){if(e.code!==401)throw e;const fresh=await token(expected,true,first);try{return await request(path,{...options,token:fresh})}catch(second){if(second.code===401)await lock(()=>{if(saved().session?.user.id===expected)save(null)});throw second}}
 }
 const accessPath='/rest/v1/learner_access?select=role';
 function audienceFor(access){
  if(!Array.isArray(access))throw Error('Не удалось проверить роль аккаунта.');
  if(access.some(row=>row.role==='student'))return 'student';
  return access.some(row=>row.role==='parent')?'parent':'unlinked';
 }
 async function openParent(session){
  const key='hsk-parent-auth-v1:'+config.url;
  await navigator.locks.request('hsk-parent-auth:'+config.url,()=>{
   let previous;try{previous=JSON.parse(localStorage.getItem(key))?.session?.user?.id}catch{}
   if(previous&&previous!==session.user.id){
    const prefix='hsk-parent-cache-v1:'+config.url+':'+previous+':';
    for(const item of Object.keys(localStorage))if(item.startsWith(prefix))localStorage.removeItem(item);
   }
   localStorage.setItem(key,JSON.stringify({session,epoch:crypto.randomUUID()}));
  });
  save(null);
  location.replace(new URL('parent.html',location.href).href);
 }
 async function routeSavedAccount(){
  const {session,audience}=saved();
  if(!session||audience)return;
  const role=audienceFor(await api(accessPath,{},session.user.id));
  await lock(async()=>{
   const current=saved();
   if(current.session?.user.id!==session.user.id||current.audience)return;
   if(role==='parent')await openParent(current.session);
   else save(current.session,role);
  });
 }
 function installationId(){let id=localStorage.getItem(deviceKey);if(!id){id=crypto.randomUUID();localStorage.setItem(deviceKey,id)}return id}
 const emptyQueueMessage=async identity=>await HSKStorage.metadata(db,HSKStorage.receiptKey(identity))
  ?'Результаты получены сервером.':'Нет результатов для отправки.';
 async function studentIdentity(){
  const profile_id=saved().session?.user.id;
  if(!profile_id)throw error(401,'Требуется вход ученика.');
  const access=await api('/rest/v1/learner_access?role=eq.student&auth_user_id=eq.'+profile_id,{},profile_id);
  if(access.length!==1)throw error(403,'Вход выполнен, но профиль ученика не подключён к этому аккаунту. Обратись к администратору.');
  const device_id=await lock(()=>{
   if(saved().session?.user.id!==profile_id)throw error(401,'Сессия изменилась.');
   return installationId();
  });
  return {profile_id,learner_id:access[0].learner_id,device_id};
 }
 async function registerDevice(identity){
  const receipt=await api('/rest/v1/rpc/register_student_device',{
   method:'POST',body:{p_device_id:identity.device_id}
  },identity.profile_id).catch(e=>{
   if(e.code===403)throw error(403,'Не удалось подключить эту установку к ученику. Обратись к администратору; прогресс сохранён на устройстве.');
   throw e;
  });
  if(receipt?.device_id!==identity.device_id||receipt.learner_id!==identity.learner_id||receipt.profile_id!==identity.profile_id){
   throw Error('Сервер вернул другую привязку. Прогресс сохранён на устройстве.');
  }
 }
 const loginForm=()=>`<form id="sync-login-form" class="auth-form" method="post">
  <div class="auth-field"><label for="sync-email">Email</label><input class="auth-input" id="sync-email" name="email" type="email" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false" required></div>
  <div class="auth-field"><label for="sync-password">Пароль</label><div class="auth-password"><input class="auth-input" id="sync-password" name="password" type="password" autocomplete="current-password" required><button type="button" class="auth-password-toggle" data-password-toggle aria-controls="sync-password" aria-label="Показать пароль">Показать</button></div></div>
  <button class="secondary" type="submit" data-action="sync-login" ${working?'disabled':''}>Войти</button>
  <p class="auth-message" data-auth-message role="status" aria-live="polite">${esc(loginMessage)}</p>
 </form>`;
 function body(){
  if(!config)return '<h2>Сохранение результатов</h2><p class="mini">Занятия сохраняются на устройстве. Облачное подключение сейчас недоступно.</p>';
  const {session:s,audience}=saved();user=s?.user||null;
  if(s&&audience!=='student'&&!binding)return `<h2>Аккаунт</h2><p class="account-email">${esc(s.user.email)}</p>
   <p class="account-status" data-sync-message role="status">${audience==='unlinked'?'У этого аккаунта пока нет назначенной роли.':esc(message)}</p>
   ${!audience?'<button class="secondary" data-action="sync-check-role">Проверить доступ к аккаунту</button>':''}
   <button class="textbutton" data-action="sync-logout">Выйти из аккаунта</button>`;
  const owner=s&&binding?.profile_id===s.user.id;
  const retry=!!importState&&importState.status!=='completed'||!['Результаты получены сервером.','Нет результатов для отправки.','Сохранено на устройстве. Профиль не подключён.','Синхронизация…'].includes(message);
  return `<h2>${s?'Аккаунт ученика':'Вход в аккаунт'}</h2>${s?`<p class="account-email">${esc(s.user.email)}</p>`:'<p class="muted">Войди со своим email и паролем.</p>'}
   <p class="account-status" data-sync-message role="status" aria-live="polite">${esc(message)}</p>
   ${s?binding?`<p class="mini">${owner?'Новые результаты отправляются автоматически.':'На этом устройстве подключён другой аккаунт. Войди под владельцем сохранённых занятий.'}</p>${owner&&newOnly?'<details data-account-details><summary>Занятия до подключения</summary><p class="mini">Ранее начатые занятия остались на устройстве. Отправку отдельной тренировки можно проверить на экране её результата.</p></details>':''}`:`<p class="mini">Один раз подключи это устройство. После этого новые занятия будут сохраняться в облаке автоматически. Прежние занятия останутся на устройстве.</p><div class="account-actions"><button class="primary" data-action="sync-bind" ${working?'disabled':''}>Подключить это устройство</button></div><details data-account-details><summary>Перенести прежние результаты</summary><p class="mini">Используй, если хочешь отправить родителю уже сохранённые занятия.</p><button class="secondary" data-action="sync-import-preview" ${working?'disabled':''}>Посмотреть результаты для переноса</button></details>`:loginForm()}
   ${importBody(s)}${s&&retry?`<button class="textbutton" data-action="sync-retry" ${working?'disabled':''}>${importState&&importState.status!=='completed'?'Продолжить перенос':'Попробовать отправить снова'}</button>`:''}${s?`<button class="textbutton" data-action="sync-logout" ${working?'disabled':''}>Выйти из аккаунта</button><p class="mini">После выхода локальные результаты сохранятся. Отправка возобновится после входа.</p>`:''}`;
 }

 function importBody(s){
  if(!s)return '';
  if(importState&&binding?.profile_id===s.user.id)return `<p class="notice">${importState.status==='completed'?'Перенос завершён: исходный снимок подтверждён и сверен.':'Перенос не завершён. Можно продолжать занятия. Исходная копия и результаты сохранены на устройстве.'}</p><button class="textbutton" data-action="sync-import-export">Скачать исходный JSON переноса</button>`;
  if(!plan||plan.identity.profile_id!==s.user.id)return '';
  const names={legacy_daily:'Обычные тренировки',legacy_pinyin:'Пиньинь',legacy_hanzi:'Письмо',m01:'M01'};
  return `<section aria-label="Предпросмотр переноса"><h3>Результаты для ${esc(plan.learnerName)}</h3>${plan.counts.map(c=>`<p>${names[c.source]}: ${c.total}; завершено ${c.completed}; незавершено ${c.unfinished}.</p>`).join('')}<p class="mini">Снимок зафиксирован. Новые ответы будут отправлены после него. Совпадений на сервере: ${plan.expected.filter(x=>x.match&&!x.conflict).length}; требуют разбора: ${plan.expected.filter(x=>x.conflict).length}.</p><button class="secondary" data-action="sync-import-export">Скачать резервный JSON до переноса</button><label class="import-owner"><input id="sync-import-owner" type="checkbox"> Подтверждаю: эти результаты принадлежат ученику ${esc(plan.learnerName)} (${esc(s.user.email)})</label><button class="primary" data-action="sync-import-confirm" ${working?'disabled':''}>Подтвердить перенос</button><button class="textbutton" data-action="sync-import-cancel">Отмена</button></section>`;
 }
 function dailyBody(index){
  if(saved().session?.user.id!==binding?.profile_id)return '<p>Чтобы проверить отправку, войди под владельцем профиля в личном кабинете.</p>';
  const review=dailyReview?.index===index?dailyReview:null;
  const date=value=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString('ru-RU'):'Нет данных';
  return `<h2>Отправка этой тренировки</h2>${review?`<p>Результат: ${esc(review.score)}</p><p class="mini">Начало: ${esc(date(review.started))}<br>Завершение: ${esc(date(review.finished))}<br>${esc(review.timing)}</p><p role="status">${esc(review.status)}</p>${review.canSend?'<p class="mini">Подтверди, что эта тренировка принадлежит подключённому ученику.</p><button class="primary" data-action="sync-daily-confirm">Подтвердить отправку этой тренировки</button>':''}`:''}<button class="textbutton" data-action="sync-daily-inspect" ${working?'disabled':''}>Проверить отправку этой тренировки</button>`;
 }
 function dailyCard(index){
  return `<section class="card" id="sync-daily-panel" data-index="${index}" ${!config||!binding?'hidden':''}>${config&&binding?dailyBody(index):''}</section>`;
 }
 async function inspectDaily(index){
  const control=await HSKStorage.metadata(db,'control'),identity=control?.binding;
  if(!identity||control.server!==config.url||saved().session?.user.id!==identity.profile_id)throw Error('Войди под владельцем подключённого профиля.');
  const current=await HSKStorage.read(db),s=HSKImport.normalize(validateState(current),control.id_map).sessions[index];
  if(!s)throw Error('Эта завершённая тренировка не найдена на устройстве.');
  const payload={source:'legacy_daily',attempt_id:s.id},k=HSKStorage.attemptKey(identity,payload);
  const [metadata,queue]=await Promise.all([HSKStorage.metadata(db,k),HSKQueue.pending(db,identity)]);
  const localOnly=!!control.local_only_attempts?.includes(HSKAdapters.key(payload.source,payload.attempt_id));
  const timing=localOnly?'Попытка уже была на устройстве при подключении профиля.':Array.isArray(control.local_only_attempts)?'Этой попытки ещё не было в локальной истории при подключении профиля.':'Время подключения для этой попытки неизвестно.';
  const review={index,identity,k,timing,score:`${s.correct}/${s.total}`,started:s.startedAt,finished:s.completedAt,canSend:false};
  const enqueued=queue.some(op=>op.source===payload.source&&op.attempt_id===payload.attempt_id);
  let remote;
  try{
   const params=new URLSearchParams({learner_id:'eq.'+identity.learner_id,source:'eq.legacy_daily',native_id:'eq.'+s.id,select:'id,status'});
   [remote]=await api('/rest/v1/attempts?'+params,{},identity.profile_id);
   if(remote?.status==='completed'){
    const [checkpoint]=await api('/rest/v1/attempt_checkpoints?attempt_id=eq.'+remote.id+'&select=payload',{},identity.profile_id);
    const matched=checkpoint?.payload?.raw&&await HSKImport.contentHash(checkpoint.payload.raw)===await HSKImport.contentHash(s);
    review.status=matched?'Тренировка получена сервером. Обнови родительский кабинет.':'На сервере есть тренировка с этим ID, но её данные отличаются. Прогресс сохранён.';
    return review;
   }
  }catch(e){
   review.status=metadata?.acked===metadata?.revision&&metadata?.acked>0?'Сервер уже подтвердил эту тренировку.':enqueued?'Тренировка в очереди. Для проверки сервера нужно подключение.':'Сервер не удалось проверить. Подключись к интернету и повтори проверку.';
   return review;
  }
  if(enqueued)review.status=metadata?.blocked?'Тренировка в очереди, но сервер пока её не принял. Проверь статус синхронизации.':'Тренировка в очереди и ждёт подтверждения сервера.';
  else if(remote||metadata)review.status='Статусы устройства и сервера не совпали. Обратись к администратору. Прогресс сохранён.';
  else{
   review.status=localOnly?'Сохранена на устройстве. На сервере этой тренировки нет.':'На сервере и в очереди этой тренировки нет.';
   const [item]=await HSKAdapters.prepare({},{sessions:[s]});
   review.item=item;review.expected=HSKStorage.snapshot(current);
   review.repair=Array.isArray(control.local_only_attempts)&&!localOnly;
   review.canSend=!review.repair;
  }
  return review;
 }
 async function queueReviewedDaily(review){
  await lock(async()=>{
   if(saved().session?.user.id!==review.identity.profile_id)throw Error('Сессия изменилась. Проверь тренировку ещё раз.');
   await HSKStorage.enqueueCompletedDaily(db,{binding:review.identity,server:config.url,expected:review.expected,item:review.item});
  });
  dailyReview={...review,item:null,expected:null,repair:false,canSend:false,waiting:true,status:'Тренировка в очереди и ждёт подтверждения сервера.'};
 }
 async function checkDailyReceipt(identity){
  if(!dailyReview?.waiting||dailyReview.identity.profile_id!==identity.profile_id)return;
  const reviewed=await HSKStorage.metadata(db,dailyReview.k);
  if(reviewed?.acked>0){dailyReview.waiting=false;dailyReview.status='Тренировка получена сервером. Обнови родительский кабинет.'}
  else if(reviewed?.blocked){dailyReview.waiting=false;dailyReview.status='Сервер пока не принял тренировку. Операция сохранена в очереди.'}
 }
 async function importIdentity(){
  const identity=await studentIdentity();
  const learner=await api('/rest/v1/learners?id=eq.'+identity.learner_id,{},identity.profile_id);
  return {identity,learnerName:learner[0]?.display_name||identity.learner_id};
 }
 async function verifyImport(control){
  if(!control.import_id)return;
  const data=await HSKStorage.metadata(db,'import:'+control.import_id);if(!data)return;
  importState=data;
  if(data.status==='completed')return;
  const queue=await HSKQueue.pending(db,control.binding),ids=new Set(data.manifest.items.map(i=>i.operation_id));
  if(queue.some(op=>ids.has(op.operation_id)))return;
  const result=await api('/rest/v1/rpc/finish_migration_import',{method:'POST',body:{p_manifest:data.manifest}},control.binding.profile_id);
  if(result.id!==data.id||result.status!=='completed'||result.verified!==data.manifest.items.length||result.source_hash!==data.manifest.source_hash)return;
  // Read the persisted import receipts through RLS, rather than trusting one success code.
  for(const item of data.manifest.items){
   const rows=await api('/rest/v1/migration_import_items?import_id=eq.'+data.id+'&operation_id=eq.'+item.operation_id,{},control.binding.profile_id),row=rows[0];
   if(!row?.verified_at||row.payload_hash!==item.payload_hash||row.operation_hash!==item.operation_hash||row.revision!==item.revision||row.ack?.operation_id!==item.operation_id)throw Error('Сверка переноса не завершена. Исходная копия сохранена.');
  }
  importState=await HSKImport.setStatus(db,data.id,{status:'completed',verified_at:new Date().toISOString(),verified:data.manifest.items.map(i=>i.operation_id)});
 }
 const card=()=>`<section class="card" id="sync-panel">${body()}</section>`;
 function paint(){
  const node=document.querySelector('#sync-panel');
  if(node){
   const login=node.querySelector('[data-action="sync-login"]');
   if(config&&login&&!saved().session){
    // Network and other tabs can change the status while the learner is typing.
    const syncMessage=node.querySelector('[data-sync-message]');
    if(syncMessage.textContent!==message)syncMessage.textContent=message;
    HSKAuthForm.message(login.form,loginMessage);
    login.disabled=working;
    const retry=node.querySelector('[data-action="sync-retry"]');
    if(retry){retry.disabled=working;retry.textContent=importState&&importState.status!=='completed'?'Продолжить перенос':'Попробовать отправить снова'}
   }else{
    const details=node.querySelector('[data-account-details]');
    const expandedLabel=details?.open?details.querySelector('summary').textContent:null;
    node.innerHTML=body();
    const updated=node.querySelector('[data-account-details]');
    if(updated&&updated.querySelector('summary').textContent===expandedLabel)updated.open=true;
   }
  }
  const daily=document.querySelector('#sync-daily-panel');
  if(daily){daily.hidden=!config||!binding;if(!daily.hidden)daily.innerHTML=dailyBody(Number(daily.dataset.index))}
 }
 async function connect(){
  if((await HSKStorage.metadata(db,'control'))?.binding)throw Error('Профиль уже подключён.');
  const current=await HSKStorage.read(db),expected=HSKStorage.snapshot(current);
  const localHistory=await HSKImport.keepLocal(validateState(current));
  const identity=await studentIdentity();
  await registerDevice(identity);
  await lock(async()=>{
   if(saved().session?.user.id!==identity.profile_id)throw error(401,'Сессия изменилась.');
   await HSKStorage.atomic(db,['state','sync_meta','outbox'],'readwrite',(tx,result,guard)=>{
    const meta=tx.objectStore('sync_meta'),a=meta.get('control'),b=tx.objectStore('state').get('main'),q=tx.objectStore('outbox').getAll();let done=0;
    const ready=guard(()=>{if(++done!==3)return;
     if(a.result?.binding)throw Error('Профиль уже закреплён. Перепривязка запрещена.');
     if(HSKStorage.snapshot(b.result)!==expected)throw Error('Прогресс изменился. Повтори подключение.');
     if(q.result.length)throw Error('Неотправленные результаты уже принадлежат другому профилю.');
     meta.put({...a.result,...localHistory,binding:identity,server:config.url,active_profile:identity.profile_id},'control');result(identity);
    });a.onsuccess=ready;b.onsuccess=ready;q.onsuccess=ready;
   });
  });
 }
 async function synchronize(){
  if(!db||!config)return;
  if(running){again=true;return}
  clearTimeout(timer);running=true;again=false;
  try{
   const control=await HSKStorage.metadata(db,'control');binding=control?.binding||null;
   newOnly=!!control?.local_only_attempts?.length;
   const s=saved().session;user=s?.user||null;
   importState=control?.import_id?await HSKStorage.metadata(db,'import:'+control.import_id):null;
   await HSKQueue.setActiveProfile(db,user?.id||null);
   if(!binding){message='Сохранено на устройстве. Профиль не подключён.';return}
   if(control.server!==config.url){message='Ошибка синхронизации: привязка другого сервера. Результаты сохранены на устройстве.';return}
   const queue=await HSKQueue.pending(db,binding);
   if(!s||s.user.id!==binding.profile_id){message='Требуется вход владельца. Сохранено на устройстве.';return}
   if(!queue.length){await verifyImport(control);await checkDailyReceipt(binding);message=await emptyQueueMessage(binding);attempt=0;nextAt=0;return}
   if(Date.now()<nextAt){message='Сохранено на устройстве. Отправим при подключении.';timer=setTimeout(kick,nextAt-Date.now());return}
   message='Синхронизация…';paint();
   const results=await HSKQueue.flush(db,{...binding,transport:{send:async(op,identity)=>{
    if(saved().session?.user.id!==identity.profile_id)throw error(401,'Требуется вход владельца.');
    try{
     const data=control.import_id?await HSKStorage.metadata(db,'import:'+control.import_id):null;
     if(data?.manifest.items.some(i=>i.operation_id===op.operation_id))return await api('/rest/v1/rpc/accept_import_operation',{method:'POST',body:{p_manifest:data.manifest,p_operation:JSON.stringify(op)}},identity.profile_id);
     return await api('/rest/v1/rpc/accept_sync_operation',{method:'POST',body:{p_operation:JSON.stringify(op)}},identity.profile_id);
    }catch(e){
     if(e.code===409)try{
      const rows=await api(`/rest/v1/attempts?learner_id=eq.${op.learner_id}&source=eq.${op.source}&native_id=eq.${encodeURIComponent(op.attempt_id)}&select=id,revision,status`,{},identity.profile_id);
      if(rows.length===1){const checkpoint=await api('/rest/v1/attempt_checkpoints?attempt_id=eq.'+rows[0].id,{},identity.profile_id);e.remote={...rows[0],checkpoint:checkpoint[0]||null}}
     }catch{}throw e;
    }
   }}});
   await verifyImport(control);
   const pending=await HSKQueue.pending(db,binding);
   const states=await Promise.all(pending.map(op=>HSKStorage.metadata(db,HSKStorage.attemptKey(op,op.payload))));
   if(states.some(x=>x?.last_error?.code===401)){message='Требуется вход. Результаты сохранены на устройстве.';return}
   const blocked=states.some(x=>x?.blocked);
   message=blocked?'Ошибка синхронизации: нет доступа или конфликт попытки. Остальные попытки отправляются.':pending.length?'Сохранено на устройстве. Отправим при подключении.':await emptyQueueMessage(binding);
   await checkDailyReceipt(binding);
   if(pending.length&&states.some(x=>!x?.blocked)){
    attempt=results.some(x=>x.outcome==='retry')?attempt+1:0;
    nextAt=Date.now()+Math.min(60000,1000*2**Math.min(attempt,6))*(0.5+Math.random()*0.5);timer=setTimeout(kick,nextAt-Date.now());
   }else {attempt=0;nextAt=0}
  }catch(e){message=e.message||'Ошибка синхронизации. Сохранено на устройстве.';nextAt=Date.now()+Math.min(60000,1000*2**Math.min(++attempt,6));timer=setTimeout(kick,nextAt-Date.now())}
  finally{running=false;paint();if(again)kick()}
 }
 function kick(){if(started)void synchronize()}
 async function action(name){
  if(!config||working)return;working=true;
  try{
   if(name==='sync-login'){
    const form=document.querySelector('#sync-login-form');if(!form)return;
    const body=HSKAuthForm.values(form);
    loginMessage='Выполняем вход…';paint();
    try{
     await lock(async()=>{
      if(saved().session)throw error(409);
      const s=await request('/auth/v1/token?grant_type=password',{method:'POST',body});
      if(!s?.access_token||!s.user?.id)throw error(500);
      const audience=audienceFor(await request(accessPath,{token:s.access_token}));
      if(audience==='parent')await openParent(s);
      else save(s,audience);
     });
     HSKAuthForm.clearPassword(form);loginMessage='';
    }catch(e){loginMessage=HSKAuthForm.loginError(e.code,e.authCode);return}
   }else if(name==='sync-check-role'){
    await routeSavedAccount();
   }else if(name==='sync-import-preview'){
    const target=await importIdentity();plan=await HSKImport.preview(db,{...target,server:config.url,validate:parseBackupValue,api});plan.learnerName=target.learnerName;
    message='Предпросмотр готов. Скачай копию и подтверди принадлежность результатов.';
   }else if(name==='sync-import-confirm'){
    if(!plan||!document.querySelector('#sync-import-owner')?.checked)throw Error('Подтверди принадлежность результатов выбранному ученику.');
    await registerDevice(plan.identity);
    await lock(async()=>{if(saved().session?.user.id!==plan.identity.profile_id)throw error(401,'Войди под выбранным учеником.');await HSKImport.confirm(db,plan,parseBackupValue)});plan=null;
   }else if(name==='sync-import-export'){
    if(binding&&saved().session?.user.id!==binding.profile_id)throw error(401,'Для этой копии войди под исходным владельцем.');
    const id=plan?.backup.id||importState?.id,backup=(await HSKImport.backups(db)).find(b=>b.id===id);
    if(!backup||await HSKImport.digest(backup.text)!==backup.source_hash)throw Error('Исходная копия не прошла проверку.');
    const url=URL.createObjectURL(new Blob([backup.text],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='hsk-before-import-'+backup.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),5000);
   }else if(name==='sync-import-cancel'){plan=null;
   }else if(name==='sync-logout'){
    plan=null;dailyReview=null;loginMessage='';
    await lock(async()=>{const s=saved().session;save(null);await HSKQueue.setActiveProfile(db,null);if(s)try{await request('/auth/v1/logout?scope=local',{method:'POST',token:s.access_token})}catch{}});
    message='Выход выполнен. Результаты сохранены на устройстве.';
   }else if(name==='sync-bind'){await connect();plan=null;}
   else if(name==='sync-daily-inspect'){
    const panel=document.querySelector('#sync-daily-panel');if(!panel)return;
    dailyReview=await inspectDaily(Number(panel.dataset.index));
    if(!dailyReview.repair)return;
    await queueReviewedDaily(dailyReview);
   }else if(name==='sync-daily-confirm'){
    const panel=document.querySelector('#sync-daily-panel'),review=dailyReview;
    if(!panel||!review?.canSend||review.index!==Number(panel.dataset.index))return;
    await queueReviewedDaily(review);
   }
   else if(name==='sync-retry'&&binding&&saved().session?.user.id===binding.profile_id){
    const c=await HSKStorage.metadata(db,'control');if(c?.server===config.url)await HSKQueue.retryDenied(db,binding);
   }
   nextAt=0;kick();
  }catch(e){message=e.message}finally{working=false;paint()}
 }
 const parseBackupValue=value=>parseBackup(JSON.stringify(value));
 async function start(connection){
  if(started)return;db=connection;
  try{config=settings(globalThis.HSK_SYNC_CONFIG);if(!config){paint();return}
   if(!navigator.locks)throw Error('Для безопасного входа нужен браузер с Web Locks. Локальные занятия доступны.');
   sessionKey='hsk-auth-v1:'+config.url;deviceKey='hsk-device-v1:'+config.url;started=true;
   window.addEventListener('online',()=>{nextAt=0;kick()});
   document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'){nextAt=0;kick()}});
   window.addEventListener('storage',e=>{if(e.key===sessionKey){nextAt=0;kick()}});
   void routeSavedAccount().then(()=>kick(),()=>{});
   await synchronize();
  }catch(e){message=e.message;config=null;paint()}
 }
 return Object.freeze({start,card,dailyCard,action,kick,installationId,settings});
})();
