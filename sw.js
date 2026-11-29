'use strict';
importScripts('./offline-manifest.js');
const manifest=self.HSK_OFFLINE_MANIFEST,base=new URL(self.registration.scope);
const prefix='hsk-quest-offline:'+base.pathname+':',metaName=prefix+'meta';
const marker=new URL('__offline__/ready/'+manifest.version,base).href;
if(base.pathname!==manifest.scope)throw new Error('Неверная область офлайн-пакета');
if(new URL(self.location.href).searchParams.get('package')!==manifest.version)throw new Error('Версия worker и manifest не совпадает');
const entries=new Map();
for(const resource of manifest.resources)for(const alias of [resource.url,...resource.aliases||[]])entries.set(new URL(alias,base).href,resource);
let building=null;
const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
async function checked(response,resource){
 if(!response||response.status!==200||response.type==='opaque')throw new Error('Не удалось загрузить '+resource.url);
 const bytes=await response.clone().arrayBuffer();
 if(bytes.byteLength!==resource.bytes||await digest(bytes)!==resource.sha256)throw new Error('Проверка файла не пройдена: '+resource.url);
 return response;
}
async function pointer(){const response=await (await caches.open(metaName)).match(marker);return response?response.json():null}
async function verify(){
 try{
  const saved=await pointer();if(!saved||saved.version!==manifest.version||!saved.cache.startsWith(prefix+manifest.version+':'))return false;
  if(!(await caches.keys()).includes(saved.cache))return false;
  const cache=await caches.open(saved.cache);
  for(const resource of manifest.resources)await checked(await cache.match(new URL(resource.url,base)),resource);
  return true;
 }catch{return false}
}
async function broadcast(message){
 for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true}))if(client.url.startsWith(base.href))client.postMessage({type:'HSK_OFFLINE',version:manifest.version,...message});
}
async function buildPackage(){
 if(building)return building;
 building=(async()=>{
  const name=prefix+manifest.version+':'+crypto.randomUUID();let committed=false;
  try{
   if(await verify()){await broadcast({phase:'complete'});return}
   const cache=await caches.open(name);let done=0;
   await broadcast({phase:'loading',done,total:manifest.resources.length});
   for(const resource of manifest.resources){
    const url=new URL(resource.url,base);
    if(url.origin!==base.origin||!url.pathname.startsWith(base.pathname))throw new Error('Ресурс вне учебного пакета');
    const response=await fetch(url,{cache:'no-store',credentials:'omit',redirect:'error'});
    await checked(response,resource);await cache.put(url,response);
    done++;await broadcast({phase:'loading',done,total:manifest.resources.length});
   }
   // Read back every stored response before publishing the pointer.
   for(const resource of manifest.resources)await checked(await cache.match(new URL(resource.url,base)),resource);
   const previous=await pointer();
   await (await caches.open(metaName)).put(marker,new Response(JSON.stringify({version:manifest.version,cache:name}),{headers:{'Content-Type':'application/json'}}));
   committed=true;
   // Only this version's superseded copy; other releases survive until activation.
   if(previous?.cache&&previous.cache!==name)await caches.delete(previous.cache);
   await broadcast({phase:'complete'});
  }catch(error){
   if(!committed)await caches.delete(name);
   await broadcast({phase:'error',message:error.name==='QuotaExceededError'?'Не хватает места для полного офлайн-пакета. Освободи место на устройстве и повтори загрузку.':error.message||'Загрузка прервана. Повтори при подключении.'});
   throw error;
  }
 })().finally(()=>{building=null});
 return building;
}
self.addEventListener('install',event=>{
 // No skipWaiting: a complete update still waits until all old clients close.
 event.waitUntil(buildPackage());
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 if(!await verify())throw new Error('Офлайн-пакет не готов');
 const saved=await pointer();
 for(const name of await caches.keys())if(name.startsWith(prefix)&&name!==metaName&&name!==saved.cache)await caches.delete(name);
 const meta=await caches.open(metaName);for(const request of await meta.keys())if(request.url!==marker)await meta.delete(request);
 await self.clients.claim();await broadcast({phase:'active'});
})()));
self.addEventListener('message',event=>{
 if(!event.source?.url?.startsWith(base.href))return;
 const port=event.ports?.[0];
 if(event.data?.type==='HSK_OFFLINE_STATUS')event.waitUntil((async()=>{port?.postMessage({ready:await verify(),version:manifest.version,resources:manifest.resources.length,bytes:manifest.bytes})})());
 if(event.data?.type==='HSK_OFFLINE_REPAIR')event.waitUntil(buildPackage().then(()=>port?.postMessage({ok:true}),error=>port?.postMessage({ok:false,message:error.message})));
});
async function partial(response,header){
 const bytes=await response.arrayBuffer(),size=bytes.byteLength,match=/^bytes=(\d*)-(\d*)$/.exec(header);
 if(!match||(!match[1]&&!match[2]))return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
 const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]));
 const end=match[1]?(match[2]?Math.min(Number(match[2]),size-1):size-1):size-1;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=size)return new Response(null,{status:416,headers:{'Content-Range':`bytes */${size}`}});
 const headers=new Headers(response.headers);headers.set('Content-Range',`bytes ${start}-${end}/${size}`);headers.set('Content-Length',String(end-start+1));headers.set('Accept-Ranges','bytes');
 return new Response(bytes.slice(start,end+1),{status:206,headers});
}
function recoveryPage(){
 // Standalone UI works even if the browser evicted the entire old shell and
 // the server now hosts a different release. Never mix that release's scripts.
 return new Response(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HSK Quest — восстановить пакет</title><main style="max-width:32rem;margin:2rem auto;padding:1rem;font-family:system-ui;line-height:1.5"><h1>Офлайн-пакет неполон</h1><p>Подключись к интернету и скачай пакет заново. Учебные данные и очередь не удалены.</p><button id="retry" style="font:inherit;padding:1rem">Повторить загрузку</button><p id="status" role="status" aria-live="polite"></p></main><script>
 const button=document.querySelector('#retry'),status=document.querySelector('#status');
 button.onclick=async()=>{button.disabled=true;try{
  const response=await fetch('offline-manifest.json',{cache:'no-store',credentials:'omit'});if(!response.ok)throw Error('Нет подключения. Повтори при доступной сети.');
  const m=await response.json();if(m.schema!==1||m.scope!=='/hsk-quest/'||!/^t04-[a-f0-9]{20}$/.test(m.version))throw Error('Не удалось проверить версию пакета.');
  const reg=await navigator.serviceWorker.register('sw.js?package='+m.version,{scope:'/hsk-quest/',updateViaCache:'none'});
  if(reg.waiting){status.textContent='Пакет готов. Закрой все вкладки HSK Quest и открой приложение снова.';return}
  if(reg.installing){status.textContent='Загружаем полный пакет…';reg.installing.addEventListener('statechange',event=>{
   if(event.target.state==='installed')status.textContent='Пакет готов. Закрой все вкладки HSK Quest и открой приложение снова.';
   if(event.target.state==='redundant'){status.textContent='Не удалось загрузить пакет. Проверь сеть и место на устройстве.';button.disabled=false}
  });return}
  // Same worker version can repair its own evicted package.
  const channel=new MessageChannel();channel.port1.onmessage=event=>{status.textContent=event.data.ok?'Пакет готов. Открой приложение снова.':'Загрузка не завершена. Повтори при доступной сети.';button.disabled=false;channel.port1.close()};
  reg.active.postMessage({type:'HSK_OFFLINE_REPAIR'},[channel.port2]);status.textContent='Загружаем полный пакет…';
 }catch(error){status.textContent=error.message;button.disabled=false}};
 <\/script></html>`,{status:503,headers:{'Content-Type':'text/html;charset=utf-8'}});
}
async function serve(request,resource){
 const saved=await pointer();
 let response=saved?await (await caches.open(saved.cache)).match(new URL(resource.url,base)):null;
 if(!response){
  // Never mix new network code into an old release: verify against this worker's manifest.
  try{response=await checked(await fetch(new URL(resource.url,base),{cache:'no-store',credentials:'omit',redirect:'error'}),resource)}
  catch{if(resource.url==='index.html')return recoveryPage();return new Response('Офлайн-пакет неполон. Подключись к интернету и повтори загрузку.',{status:503,headers:{'Content-Type':'text/plain;charset=utf-8'}})}
 }
 if(request.headers.has('Range'))return partial(response,request.headers.get('Range'));
 return response;
}
self.addEventListener('fetch',event=>{
 // Exact static allowlist only. Unknown URLs, Auth/API, queries and writes pass through.
 const request=event.request,resource=entries.get(request.url);
 if(request.method==='GET'&&!request.headers.has('Authorization')&&resource)event.respondWith(serve(request,resource));
});
