const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=['sync-config.js','sync-import.js','sync-client.js','offline-version.js','offline-client.js','sync-adapters.js','sync-queue.js','sync-mock.js','storage.js'].map(file=>fs.readFileSync(path.join(__dirname,'..',file),'utf8')).join('\n')+'\n'+fs.readFileSync(path.join(__dirname,'../hanzi-data/manifest.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../hanzi.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../pinyin.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../index.html'),'utf8').match(/<script>([\s\S]*?)<\/script>/)[1].replace(/\nstartup\(\);\s*$/,'');
const clone=x=>x===undefined?undefined:structuredClone(x);
// Explicit transaction lifecycle: request success is separate from commit/abort.
function database(initial){
 const maps={state:new Map(initial===undefined?[]:[['main',clone(initial)]]),outbox:new Map(),sync_meta:new Map(),migration_backups:new Map()};
 const db={fail:false,hold:false,pending:null,puts:0,maps};
 Object.defineProperty(db,'value',{get:()=>maps.state.get('main'),set:value=>maps.state.set('main',value)});
 const waiting=[];let running=false;
 function start(){if(running||!waiting.length)return;running=true;waiting.shift()()}
 db.transaction=(names='state',mode='readwrite')=>{
  const stores=Array.isArray(names)?names:[names],requests=[];let staged,started=false,ended=false,writing=false;
  function finish(){db.pending=null;if(ended)return;ended=true;
   if(writing&&db.fail){tx.error=new Error('QuotaExceededError');tx.onabort?.()}
   else{if(writing)for(const name of stores){maps[name].clear();for(const [k,v] of staged[name])maps[name].set(k,v)}tx.oncomplete?.()}
   running=false;start();
  }
  function pump(){if(!started||ended)return;const job=requests.shift();if(job){job();queueMicrotask(pump)}else if(writing&&db.hold)db.pending=finish;else finish()}
  function request(fn){const req={};requests.push(()=>{if(ended)return;try{req.result=clone(fn());req.onsuccess?.()}catch(error){tx.error=error;tx.abort()}});return req}
  const tx={error:null,abort(){if(ended)return;ended=true;queueMicrotask(()=>{tx.onabort?.();running=false;start()})},objectStore(name){
   if(!stores.includes(name))throw new Error('NotFoundError');
   return {
    get:key=>request(()=>staged[name].get(key)),getAll:()=>request(()=>[...staged[name].values()]),
    put:(value,key)=>request(()=>{writing=true;if(name==='state')db.puts++;staged[name].set(key??value.operation_id,clone(value))}),
    add:value=>request(()=>{writing=true;const key=name==='migration_backups'?value.id:value.operation_id;if(staged[name].has(key))throw new Error('ConstraintError');staged[name].set(key,clone(value))}),
    delete:key=>request(()=>{writing=true;staged[name].delete(key)})
   };
  }};
  waiting.push(()=>{staged=Object.fromEntries(stores.map(name=>[name,new Map([...maps[name]].map(([k,v])=>[k,clone(v)]))]));started=true;queueMicrotask(pump)});
  queueMicrotask(start);return tx;
 };
 return db;
}
function harness(initial,options={}){
 const listeners=[],elements=new Map(),audio=[];
 function element(){return {innerHTML:'',textContent:'',dataset:{},disabled:false,classList:{add(){},remove(){},toggle(){}}}}
 const document={querySelector(s){if(!elements.has(s))elements.set(s,element());return elements.get(s)},querySelectorAll(){return []},addEventListener(type,fn){listeners.push({type,fn})},createElement(){return {click(){}}}};
 class Audio{constructor(url){this.url=url;this.currentTime=0;this.preservesPitch=true;audio.push(this)}play(){return new Promise((res,rej)=>{this.resolve=res;this.reject=rej})}pause(){this.paused=true}}
 const db=database(initial),context=vm.createContext({document,Audio,structuredClone,Date,Math,Blob,URL,setTimeout,TextEncoder,crypto:require('node:crypto').webcrypto,console:{error(){}},window:{addEventListener(){},confirm:()=>false,crypto:{randomUUID:require('node:crypto').randomUUID}},location:{reload(){}},testDB:db,testSaved:clone(initial)});
 const run=code=>vm.runInContext(code,context);
 run(source);if(options.m01)run(fs.readFileSync(path.join(__dirname,'../modules/m01/data.js'),'utf8')+'\n'+fs.readFileSync(path.join(__dirname,'../modules/m01/module.js'),'utf8'));run("HSKAdapters.configure({vocab:VOCAB,pinyin:PINYIN_WORDS,strokeCounts:HANZI_COUNTS,m01StrokeCounts:typeof M01_COUNTS==='undefined'?undefined:M01_COUNTS,m01:typeof M01_DATA==='undefined'?undefined:M01_DATA})");run('db=testDB;rawSaved=testSaved;savedSnapshot=JSON.stringify(rawSaved);state=validateState(rawSaved)');
 return {run,db,audio,listeners,elements,context,snapshot:()=>run('JSON.stringify(state)')};
}
async function complete(h){
 for(let i=0;i<15;i++){
  h.run("selection=optionsFor(state.session,state.session.items[state.session.cursor],VOCAB.find(w=>w.id===state.session.items[state.session.cursor].replace(/^listen:/,''))).indexOf(VOCAB.find(w=>w.id===state.session.items[state.session.cursor].replace(/^listen:/,'')).ru)");
  await h.run("act('check')");await h.run("act('next')");
 }
}

module.exports={harness,complete,database};
