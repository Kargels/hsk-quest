// DevTools async function, THREE phases in a NEW isolated context only.
// Start on /tests/ (inert directory listing), run, navigate to /, run,
// reload /, run. The normal application never loads sync-mock.js.
async () => {
 const checks=[],check=(ok,name)=>{if(!ok)throw new Error(name);checks.push(name)};
 const phase=sessionStorage.getItem('t03-phase');
 const queue=()=>HSKStorage.atomic(db,['outbox'],'readonly',(tx,result)=>{const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>result(r.result)});
 if(!phase){
  check((await indexedDB.databases()).length===0,'isolated origin has no database');
  const legacy={version:1,session:null,sessions:[],wordProgress:{},createdAt:'2026-11-15T00:00:00.000Z',extension:{preserve:true}};
  const old=await new Promise((resolve,reject)=>{const r=indexedDB.open('hsk-quest-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
  await new Promise((resolve,reject)=>{const tx=old.transaction('state','readwrite');tx.objectStore('state').put(legacy,'main');tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error)});
  let versionchange=false,blocked=false,puts=0;old.onversionchange=()=>{versionchange=true};
  await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/storage.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});
  const put=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(...args){puts++;return put.apply(this,args)};
  let migrated;
  try{migrated=await HSKStorage.open({onBlocked:()=>{blocked=true;old.close()}})}finally{IDBObjectStore.prototype.put=put}
  check(versionchange&&blocked,'v1 connection receives versionchange and upgrade waits on blocked');
  check(migrated.version===3&&[...migrated.objectStoreNames].join(',')==='migration_backups,outbox,state,sync_meta','version 3 adds the specified stores without rewriting state');
  check(JSON.stringify(await HSKStorage.read(migrated))===JSON.stringify(legacy)&&puts===0,'structural upgrade never rewrites legacy progress');
  check(await HSKStorage.metadata(migrated,'control')===undefined,'upgrade does not bind a profile');
  migrated.close();sessionStorage.setItem('t03-original',JSON.stringify(legacy));sessionStorage.setItem('t03-phase','migrated');
  return {phase:'navigate to /',checks};
 }
 if(phase==='migrated'){
  check(JSON.stringify(state)===sessionStorage.getItem('t03-original'),'application startup preserves migrated legacy state');
  await act('start');check((await queue()).length===0,'local training has no queue before binding');
  await HSKQueue.bindForTesting(db,{profile_id:'test-A',learner_id:'learner-A'});
  selection=0;await act('check');await act('py-learn');await act('py-hint');await act('hz-learn');hzReady=true;await act('hz-hint');
  const before=JSON.stringify(await read()),queued=JSON.stringify(await queue()),add=IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add=function(...args){const r=add.apply(this,args);r.addEventListener('success',()=>this.transaction.abort());return r};
  try{await act('m01-start-L01')}finally{IDBObjectStore.prototype.add=add}
  check(JSON.stringify(await read())===before&&JSON.stringify(await queue())===queued&&!state.m01,'real abort after outbox.add rolls back state and queue');
  await act('m01-save');check(!!state.m01&&!!(await queue()).find(op=>op.source==='m01'),'retry atomically saves M01 and its operation');
  check(new Set((await queue()).map(op=>op.source)).size===4,'all four real exercise paths use the queue');
  sessionStorage.setItem('t03-state',JSON.stringify(await read()));sessionStorage.setItem('t03-queue',JSON.stringify(await queue()));sessionStorage.setItem('t03-phase','queued');
  return {phase:'reload /',checks};
 }
 check(JSON.stringify(await read())===sessionStorage.getItem('t03-state'),'state survives restart');
 check(JSON.stringify(await queue())===sessionStorage.getItem('t03-queue'),'queue IDs, bytes and ownership survive restart');
 await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src='/sync-mock.js';script.onload=resolve;script.onerror=reject;document.head.append(script)});
 const mock=HSKMockTransport.create(),identity={profile_id:'test-A',learner_id:'learner-A'};
 mock.fault(state.session.id,'lose_ack');mock.fault(state.pinyin.active.id,'conflict');
 const main=JSON.stringify(await read());await HSKQueue.flush(db,{...identity,transport:mock});
 let pending=await queue();check(pending.some(op=>op.source==='legacy_daily')&&pending.some(op=>op.source==='legacy_pinyin')&&!pending.some(op=>op.source==='m01'||op.source==='legacy_hanzi'),'ACK loss and conflict retain work while independent attempts send');
 const accepted=mock.inspect().accepted;await HSKQueue.flush(db,{...identity,transport:mock});
 check(mock.inspect().accepted===accepted&&!(await queue()).some(op=>op.source==='legacy_daily'),'lost ACK retries without duplicate result');
 check(JSON.stringify(await read())===main,'ACKs and conflicts do not modify state/main');
 await HSKQueue.setActiveProfileForTesting(db,'test-B');await act('resume');await act('next');
 const count=(await queue()).length;await HSKQueue.flush(db,{...identity,transport:mock});
 check((await queue()).length===count,'account switch stops sending original owner operations');
 await HSKQueue.setActiveProfileForTesting(db,'test-A');
 // Two actual windows share IDB; share only the local mock server object, not client state.
 const peer=window.open('/','t03-parallel-peer');check(!!peer,'second tab opened');
 try{
  while(!peer.eval('typeof state!=="undefined"&&!!state'))await new Promise(r=>setTimeout(r,10));
  peer.testTransport=mock;
  const options={...identity,transport:mock},acceptedBefore=mock.inspect().accepted,eligible=(await queue()).filter(op=>op.source==='legacy_daily').length;
  await Promise.all([HSKQueue.flush(db,options),peer.eval("HSKQueue.flush(db,{profile_id:'test-A',learner_id:'learner-A',transport:testTransport})")]);
  check(!(await queue()).some(op=>op.source==='legacy_daily')&&mock.inspect().accepted===acceptedBefore+eligible,'parallel senders drain ordered attempt once');
  selection=0;await act('check');
  const newer=JSON.stringify(await read()),oldPeer=peer.eval('JSON.stringify(state)');
  await peer.eval("act('resume')");peer.eval('selection=1');await peer.eval("act('check')");
  check(JSON.stringify(await read())===newer&&peer.eval('JSON.stringify(state)')===oldPeer&&peer.document.querySelector('#storage-message').textContent.includes('другой вкладке'),'second tab cannot overwrite state or queue after a concurrent answer');
 }finally{peer.close()}
 check((await queue()).filter(op=>op.source==='legacy_pinyin').length===2,'conflict remains durable across flushes');
 return {phase:'complete',checks};
}
