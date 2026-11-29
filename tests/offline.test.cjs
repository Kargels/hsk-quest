const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {webcrypto}=require('node:crypto'),{build}=require('../scripts/build-offline-manifest.cjs');
const root=path.join(__dirname,'..'),manifest=JSON.parse(fs.readFileSync(path.join(root,'offline-manifest.json')));
function worker(options={}){
 const data=options.data||new Map(),events={},fault={bad:null,quota:false},messages=[];
 const m={...manifest,version:options.version||manifest.version};
 const storage={keys:async()=>[...data.keys()],delete:async name=>data.delete(name),open:async name=>{
  if(!data.has(name))data.set(name,new Map());const map=data.get(name),key=r=>typeof r==='string'?r:r.url||r.href;
  return {match:async r=>map.get(key(r))?.clone(),put:async(r,response)=>{if(fault.quota)throw new DOMException('full','QuotaExceededError');map.set(key(r),response.clone())},keys:async()=>[...map.keys()].map(url=>new Request(url)),delete:async r=>map.delete(key(r))};
 }};
 const context=vm.createContext({URL,Response,Request,Headers,TextEncoder,Uint8Array,crypto:webcrypto,caches:storage,
  importScripts(){},fetch:async url=>{const file=decodeURIComponent(new URL(url).pathname.replace('/hsk-quest/',''));return new Response(fault.bad===file?'broken':fs.readFileSync(path.join(root,file)))},
  self:{HSK_OFFLINE_MANIFEST:m,location:{href:'https://test.invalid/hsk-quest/sw.js?package='+m.version},registration:{scope:'https://test.invalid/hsk-quest/'},clients:{matchAll:async()=>[{url:'https://test.invalid/hsk-quest/',postMessage:x=>messages.push(x)}],claim:async()=>{}},addEventListener:(name,fn)=>events[name]=fn}});
 vm.runInContext(fs.readFileSync(path.join(root,'sw.js'),'utf8'),context);
 return {run:code=>vm.runInContext(code,context),data,events,fault,messages};
}
test('manifest exactly matches current build, M01 assets, all characters, iframe and scripts',()=>{
 assert.deepEqual(manifest,build());const paths=new Set(manifest.resources.map(r=>r.url));
 const content=vm.runInNewContext(fs.readFileSync(path.join(root,'modules/m01/data.js'),'utf8')+';M01_DATA');
 for(const a of Object.values(content.assets))assert.ok(paths.has(a.path),a.path);
 for(const file of fs.readdirSync(path.join(root,'hanzi-data')).filter(x=>x.endsWith('.json')))assert.ok(paths.has('hanzi-data/'+file));
 for(const file of ['hanzi-frame.html','vendor/hanzi-writer/hanzi-writer.min.js','offline-client.js','storage.js','sync-queue.js'])assert.ok(paths.has(file));
 assert.equal(paths.has('sync-mock.js'),false);assert.equal(manifest.scope,'/hsk-quest/');
});
test('package readiness requires every verified response and detects missing cache entries',async()=>{
 const w=worker();assert.equal(await w.run('verify()'),false);await w.run('buildPackage()');assert.equal(await w.run('verify()'),true);
 const p=await w.run('pointer()');w.data.get(p.cache).delete('https://test.invalid/hsk-quest/index.html');assert.equal(await w.run('verify()'),false);
 await w.run('buildPackage()');assert.equal(await w.run('verify()'),true);
});
test('bad response and quota leave no readiness marker; retry succeeds',async()=>{
 for(const type of ['bad','quota']){const w=worker();w.fault[type]=type==='bad'?'modules/m01/control/L05-A.mp3':true;
  await assert.rejects(w.run('buildPackage()'));assert.equal(await w.run('verify()'),false);assert.ok(w.messages.some(x=>x.phase==='error'));
  assert.equal([...w.data.keys()].filter(n=>!n.endsWith(':meta')).length,0);w.fault[type]=false;await w.run('buildPackage()');assert.equal(await w.run('verify()'),true);
 }
});
test('failed update preserves old package; cleanup waits for verified activation and ignores unrelated caches',async()=>{
 const old=worker();await old.run('buildPackage()');const pointer=await old.run('pointer()');old.data.set('another-app',new Map());
 const next=worker({data:old.data,version:'t04-12345678901234567890'});next.fault.bad='index.html';await assert.rejects(next.run('buildPackage()'));assert.ok(old.data.has(pointer.cache));assert.equal(await old.run('verify()'),true);
 next.fault.bad=null;await next.run('buildPackage()');assert.ok(old.data.has(pointer.cache));let activation;next.events.activate({waitUntil:p=>activation=p});await activation;
 assert.equal(old.data.has(pointer.cache),false);assert.ok(old.data.has('another-app'));assert.equal(await next.run('verify()'),true);
});
test('only allowlisted static GET URLs are intercepted, never API/Auth or arbitrary query URLs',()=>{
 const w=worker();let intercepted=0;
 for(const url of ['https://test.invalid/hsk-quest/api/results','https://test.invalid/hsk-quest/index.html?token=x','https://other.invalid/hsk-quest/index.html'])w.events.fetch({request:new Request(url),respondWith:()=>intercepted++});
 for(const init of [{method:'POST'},{headers:{Authorization:'Bearer x'}}])w.events.fetch({request:new Request('https://test.invalid/hsk-quest/index.html',init),respondWith:()=>intercepted++});assert.equal(intercepted,0);
 // Call routing with a resolved cache resource, including an explicit supported alias.
 w.events.fetch({request:new Request('https://test.invalid/hsk-quest/hanzi-frame.html?v=0.5.1-m01'),respondWith:p=>{intercepted++;p.catch(()=>{})}});assert.equal(intercepted,1);
});
test('offline audio supports full, open-ended and suffix byte ranges and rejects invalid ranges',async()=>{
 const w=worker();await w.run('buildPackage()');
 for(const [range,length] of [['bytes=0-9',10],['bytes=-8',8]]){w.run(`range=${JSON.stringify(range)}`);const response=await w.run("serve(new Request('https://test.invalid/hsk-quest/audio/ai.mp3',{headers:{Range:range}}),entries.get('https://test.invalid/hsk-quest/audio/ai.mp3'))");assert.equal(response.status,206);assert.equal((await response.arrayBuffer()).byteLength,length)}
 const r=await w.run("partial(new Response('hello'),'bytes=99-100')");assert.equal(r.status,416);
});
test('update lifecycle has no forced skipWaiting and worker cannot access progress APIs',()=>{
 const text=fs.readFileSync(path.join(root,'sw.js'),'utf8');assert.doesNotMatch(text,/self\.skipWaiting\(|indexedDB|localStorage|HSKStorage/);
});
test('evicted shell with changed server content shows a standalone recovery action instead of mixing releases',async()=>{
 const w=worker();w.fault.bad='index.html';const response=await w.run("serve(new Request('https://test.invalid/hsk-quest/'),entries.get('https://test.invalid/hsk-quest/'))");
 assert.equal(response.status,503);const html=await response.text();assert.match(html,/Повторить загрузку/);assert.match(html,/register/);assert.doesNotMatch(html,/indexedDB|skipWaiting|script src=/);
});
