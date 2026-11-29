const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require('node:path').join(__dirname,'../storage.js'),'utf8');
function storage(){return vm.runInNewContext(source+'\nHSKStorage',{structuredClone})}
function opening(){
 const api=storage(),request={},calls=[],connection={objectStoreNames:{contains:name=>{calls.push(['contains',name]);return false}},createObjectStore:name=>calls.push(['create',name]),close:()=>calls.push(['close'])};
 request.result=connection;
 const factory={open:(...args)=>{calls.push(['open',...args]);return request}};
 return {api,request,calls,connection,factory};
}
test('storage open creates only original store; blocked and versionchange are delegated',async()=>{
 const {api,request,calls,connection,factory}=opening();let blocked=0,changed=0;
 const promise=api.open({factory,onBlocked:()=>blocked++,onVersionChange:()=>changed++});request.onblocked();assert.equal(blocked,1);
 request.onupgradeneeded();request.onsuccess();assert.equal(await promise,connection);connection.onversionchange();assert.equal(changed,1);
 assert.deepEqual(calls,[['open','hsk-quest-v1',3],['contains','state'],['create','state'],['contains','outbox'],['create','outbox'],['contains','sync_meta'],['create','sync_meta'],['contains','migration_backups'],['create','migration_backups'],['close']]);
});
test('opening existing database does not create or write anything',async()=>{
 const {api,request,calls,connection,factory}=opening();const pending=api.open({factory});request.onsuccess();assert.equal(await pending,connection);assert.deepEqual(calls,[['open','hsk-quest-v1',3]]);
});
test('open failures preserve causes, including unavailable IndexedDB',async()=>{
 const {api,request,factory}=opening(),cause=new Error('VersionError');const p=api.open({factory});request.error=cause;request.onerror();await assert.rejects(p,e=>e.code==='open'&&e.cause===cause);
 await assert.rejects(api.open({factory:{open(){throw cause}}}),e=>e.code==='open'&&e.cause===cause);
 await assert.rejects(api.open({factory:undefined}),e=>e.code==='open');
});
test('read resolves only on completion; read aborts and synchronous failures reject',async()=>{
 const api=storage(),request={result:{version:1}},tx={objectStore:name=>{assert.equal(name,'state');return {get:key=>{assert.equal(key,'main');return request}}}};
 const connection={transaction:(name,mode)=>{assert.equal(name,'state');assert.equal(mode,'readonly');return tx}};
 let done=false;const promise=api.read(connection).then(v=>{done=true;return v});await Promise.resolve();assert.equal(done,false);tx.oncomplete();assert.equal(await promise,request.result);
 const failed=api.read(connection);tx.error=new Error('AbortError');tx.onabort();await assert.rejects(failed,e=>e.code==='read'&&e.cause===tx.error);
 await assert.rejects(api.read({transaction(){throw new Error('closed')}}),e=>e.code==='read');
});
test('synchronous put failure aborts with a useful error rather than hanging',async()=>{
 const {harness}=require('./harness.cjs'),x=harness(),original=x.db.transaction,cause=new Error('DataCloneError');
 x.db.transaction=(names,mode)=>{const tx=original(names,mode),store=tx.objectStore;tx.objectStore=name=>{const s=store(name);if(name==='state')s.put=()=>{throw cause};return s};return tx};
 await assert.rejects(x.run('write(newState())'),e=>e.code==='write'&&e.cause===cause);assert.equal(x.db.value,undefined);
});
test('transaction creation and get failures settle with storage errors',async()=>{
 const api=storage(),cause=new Error('NotFoundError');let aborted=false;
 const tx={abort(){aborted=true;queueMicrotask(()=>tx.onabort())},objectStore(){return {get(){throw cause}}}};
 await assert.rejects(api.write({transaction:()=>tx},{}),e=>e.code==='read'&&e.cause===cause);assert.equal(aborted,true);
 aborted=false;await assert.rejects(api.read({transaction:()=>tx}),e=>e.code==='read'&&e.cause===cause);assert.equal(aborted,true);
});
