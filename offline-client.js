// Resource package UI only; never opens or clears progress/queue storage.
const HSKOffline=(()=>{
 const status={ready:false,loading:false,checking:false,done:0,total:0,waiting:false,message:'',supported:false};
 let registration=null,started=false;
 const scope='/hsk-quest/';
 const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function body(){return `<h2>Занятия без интернета</h2><p class="muted">Пакет: M01, занятия L01–L05, аудио и письмо. Также доступны обычная тренировка, пиньинь и иероглифы.</p><p class="mini">L05 откроется после L01–L04. Его аудио загружается заранее; статические материалы не являются секретными.</p><p role="status" aria-live="polite">${status.ready?'Доступно без интернета':status.checking?'Проверяем полный пакет…':status.loading?'Загружаем пакет…':'Офлайн-пакет ещё не готов'}</p>${status.loading?`<progress aria-label="Загрузка офлайн-пакета" max="${status.total||1}" value="${status.done}" style="width:100%"></progress><p class="mini">Файлы: ${status.done} из ${status.total||'…'}. Не закрывай страницу.</p>`:''}${status.message?`<p class="notice">${escape(status.message)}</p>`:''}${status.ready&&status.message?'<p class="mini">Ранее проверенный пакет остаётся доступным; новая загрузка не подтверждена.</p>':''}${status.waiting?'<p class="notice">Обновление скачано и проверено. Заверши занятие, закрой все вкладки HSK Quest и открой приложение снова. До этого работает прежняя версия.</p>':''}<button class="secondary" data-action="offline-download" ${!status.supported||status.loading||status.checking?'disabled':''}>${status.ready?'Проверить обновления':status.message&&status.supported?'Повторить загрузку':'Скачать для занятий без интернета'}</button><p class="mini">Готовность относится к этому браузеру. Браузер может освободить место; перед поездкой открой приложение и проверь статус. Прогресс остаётся на устройстве.</p>`}
 const card=()=>`<section class="card" id="offline-panel">${body()}</section>`;
 function paint(){const node=document.querySelector('#offline-panel');if(node)node.innerHTML=body()}
 function request(worker,type){return new Promise((resolve,reject)=>{
  const channel=new MessageChannel(),timer=setTimeout(()=>{channel.port1.close();reject(new Error('Проверка не завершилась. Повтори загрузку.'))},120000);
  channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();resolve(event.data)};
  worker.postMessage({type},[channel.port2]);
 })}
 async function refresh(){
  if(!registration)return;
  status.checking=true;paint();
  try{
   const active=registration.active;
   status.ready=active?.state==='activated'?(await request(active,'HSK_OFFLINE_STATUS')).ready:false;
   status.waiting=registration.waiting?!!(await request(registration.waiting,'HSK_OFFLINE_STATUS')).ready:false;
  }catch(error){status.ready=false;status.message=error.message}
  finally{status.checking=false;paint()}
 }
 function watch(worker){
  if(!worker)return;
  worker.addEventListener('statechange',()=>{
   if(worker.state==='installed'||worker.state==='activated'){status.loading=false;void refresh()}
   if(worker.state==='redundant'){status.loading=false;status.message||='Пакет загрузился не полностью. Проверь сеть и свободное место, затем повтори.';void refresh()}
  });
 }
 function attach(reg){registration=reg;reg.addEventListener('updatefound',()=>{status.loading=true;status.message='';watch(reg.installing);paint()});watch(reg.installing)}
 async function start(){
  if(started)return;started=true;
  status.supported=typeof navigator!=='undefined'&&'serviceWorker' in navigator&&globalThis.isSecureContext&&location.pathname.startsWith(scope);
  if(!status.supported){status.message='Офлайн-загрузка доступна по HTTPS на адресе /hsk-quest/ (для тестов на компьютере — localhost).';paint();return}
  paint();
  navigator.serviceWorker.addEventListener('message',event=>{
   if(!event.source?.scriptURL?.startsWith(new URL('sw.js',new URL(scope,location.origin)).href)||event.data?.type!=='HSK_OFFLINE')return;
   const data=event.data;
   if(data.phase==='loading'){status.loading=true;status.done=data.done;status.total=data.total}
   if(data.phase==='error'){status.loading=false;status.message=data.message;void refresh()}
   if(data.phase==='complete'||data.phase==='active'){status.loading=false;void refresh()}
   paint();
  });
  navigator.serviceWorker.addEventListener('controllerchange',()=>{void refresh()});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void refresh()});
  try{const reg=await navigator.serviceWorker.getRegistration(scope);if(reg&&new URL(reg.scope).pathname===scope){attach(reg);await refresh()}}
  catch(error){status.message=error.message;paint()}
 }
 async function download(){
  if(!status.supported||status.loading||status.checking)return;
  status.loading=true;status.message='';status.done=0;status.total=0;paint();
  try{
   const response=await fetch(scope+'offline-manifest.json',{cache:'no-store',credentials:'omit'});
   if(!response.ok)throw new Error('Не удалось получить список ресурсов. Проверь подключение и повтори.');
   const manifest=await response.json();
   if(manifest.schema!==1||manifest.scope!==scope||!/^t04-[a-f0-9]{20}$/.test(manifest.version))throw new Error('Неподдерживаемый пакет. Обнови приложение.');
   if(!registration?.active&&manifest.version!==HSK_BUILD)throw new Error('На сервере новая версия. Обнови страницу перед загрузкой пакета.');
   status.total=manifest.resources.length;paint();
   if(registration?.active&&(await request(registration.active,'HSK_OFFLINE_STATUS')).version===manifest.version){
    const result=await request(registration.active,'HSK_OFFLINE_REPAIR');if(!result.ok)throw new Error(result.message);
   }else{
    const reg=await navigator.serviceWorker.register(scope+'sw.js?package='+manifest.version,{scope,updateViaCache:'none'});attach(reg);
    // Keep progress visible while install fetches and verifies every resource.
    const worker=reg.installing;
    if(worker&&worker.state!=='redundant'&&worker.state!=='activated'&&worker.state!=='installed')await new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>reject(new Error('Загрузка не завершилась. Проверь сеть и повтори.')),120000);
     worker.addEventListener('statechange',()=>{if(['installed','activated','redundant'].includes(worker.state)){clearTimeout(timer);resolve()}});
    });
   }
   status.loading=false;await refresh();
  }catch(error){status.loading=false;status.message=error.message||'Загрузка прервана. Повтори при подключении.';await refresh()}
  finally{paint()}
 }
 return {card,start,download,refresh};
})();
