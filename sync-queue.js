// Local outbox protocol. No default transport, automatic login, timers or requests.
const HSKQueue=(()=>{
 const same=(a,b)=>a?.profile_id===b?.profile_id&&a?.learner_id===b?.learner_id;
 const allowed=(control,identity)=>same(control?.binding,identity)&&control.active_profile===identity.profile_id;
 function testIdentity(identity){if(!identity||!['profile_id','learner_id'].every(k=>typeof identity[k]==='string'&&identity[k].length))throw new Error('Test profile and learner IDs are required')}
 // Test-only seam, intentionally not exposed in the application UI. Does not import history.
 function bindForTesting(connection,identity){
  testIdentity(identity);
  return HSKStorage.atomic(connection,['sync_meta'],'readwrite',(tx,result,guard)=>{
   const store=tx.objectStore('sync_meta'),r=store.get('control');
   r.onsuccess=guard(()=>{
    const old=r.result;
    if(old?.binding&&!same(old.binding,identity))throw new Error('Локальный прогресс уже принадлежит другому профилю. Перепривязка запрещена.');
    const binding=old?.binding||{profile_id:identity.profile_id,learner_id:identity.learner_id,device_id:globalThis.crypto.randomUUID()};
    store.put({...old,binding,active_profile:identity.profile_id},'control');result(binding);
   });
  });
 }
 function setActiveProfileForTesting(connection,profile_id){return HSKStorage.atomic(connection,['sync_meta'],'readwrite',(tx,result,guard)=>{
  const store=tx.objectStore('sync_meta'),r=store.get('control');r.onsuccess=guard(()=>{
   // Switching the session never changes the owner of state or queued operations.
   store.put({...r.result,active_profile:profile_id},'control');
  });
 })}
 function pending(connection,identity){return HSKStorage.atomic(connection,['outbox'],'readonly',(tx,result)=>{
  const r=tx.objectStore('outbox').getAll();r.onsuccess=()=>result(r.result.filter(op=>same(op,identity)));
 })}
 function claim(connection,identity,excluded,now,leaseMs){return HSKStorage.atomic(connection,['outbox','sync_meta'],'readwrite',(tx,result,guard)=>{
  const meta=tx.objectStore('sync_meta'),control=meta.get('control'),all=tx.objectStore('outbox').getAll();let ready=0;
  const proceed=guard(()=>{
   if(++ready!==2||!allowed(control.result,identity))return;
   const heads=new Map();
   for(const op of all.result){
    if(!same(op,identity))continue;
    const k=HSKStorage.attemptKey(op,op.payload),head=heads.get(k);
    if(!head||op.revision<head.revision)heads.set(k,op);
   }
   let selected=false;
   for(const [k,op] of heads){
    if(excluded.has(k))continue;
    const r=meta.get(k);r.onsuccess=guard(()=>{
     const status=r.result;
     if(selected||!status||status.blocked||status.lease?.until>now||op.base_revision!==status.acked) return;
     selected=true;
     const token=globalThis.crypto.randomUUID();
     meta.put({...status,lease:{token,until:now+leaseMs}},k);result({op,token,k});
    });
   }
  });control.onsuccess=proceed;all.onsuccess=proceed;
 })}
 function settle(connection,claim,ack,error){return HSKStorage.atomic(connection,['outbox','sync_meta'],'readwrite',(tx,result,guard)=>{
  const meta=tx.objectStore('sync_meta'),queue=tx.objectStore('outbox'),r=meta.get(claim.k),op=queue.get(claim.op.operation_id);let ready=0;
  const proceed=guard(()=>{
   if(++ready!==2||!op.result||r.result?.lease?.token!==claim.token)return;
   const status={...r.result};delete status.lease;
   if(ack&&ack.operation_id===claim.op.operation_id&&ack.revision===claim.op.revision&&ack.payload_hash===claim.op.payload_hash&&same(ack,claim.op)){
    queue.delete(claim.op.operation_id);status.acked=ack.revision;delete status.last_error;
    meta.put(true,HSKStorage.receiptKey(claim.op));result('ack');
   }else{
    status.last_error={code:error?.code||'invalid_ack',message:String(error?.message||'Подтверждение не соответствует операции')};
    // Permanent refusal blocks just this attempt; leave original operations intact.
    if([403,409,422].includes(error?.code))status.blocked={...status.last_error,operation_id:claim.op.operation_id,remote:error.remote??null};
    result(status.blocked?'blocked':'retry');
   }
   meta.put(status,claim.k);
  });r.onsuccess=proceed;op.onsuccess=proceed;
 })}
 function retryDenied(connection,identity){return HSKStorage.atomic(connection,['outbox','sync_meta'],'readwrite',(tx,result,guard)=>{
  const meta=tx.objectStore('sync_meta'),c=meta.get('control'),q=tx.objectStore('outbox').getAll();let ready=0;
  const go=guard(()=>{if(++ready!==2||!allowed(c.result,identity))return;
   for(const op of q.result)if(same(op,identity)){const k=HSKStorage.attemptKey(op,op.payload),r=meta.get(k);r.onsuccess=guard(()=>{
    if(r.result?.blocked?.code===403){const next={...r.result};delete next.blocked;delete next.last_error;meta.put(next,k)}
   })}
  });c.onsuccess=go;q.onsuccess=go;
 })}
 async function flush(connection,{profile_id,learner_id,transport,leaseMs=30000,now=()=>Date.now()}){
  const identity={profile_id,learner_id};testIdentity(identity);
  if(!transport||typeof transport.send!=='function')throw new Error('Explicit transport.send is required');
  const excluded=new Set(),results=[];
  // A failed attempt is retried on the next explicit flush, not in a tight loop.
  for(;;){
   const item=await claim(connection,identity,excluded,now(),leaseMs);if(!item)break;
   let ack,error;
   try{
    if(!allowed(await HSKStorage.metadata(connection,'control'),identity))throw new Error('Профиль изменён. Операция сохранена.');
    // Both the payload and identity are fixed for this request, including during logout.
    ack=await transport.send(structuredClone(item.op),Object.freeze({...identity}));
   }catch(e){error=e}
   const outcome=await settle(connection,item,ack,error);
   results.push({operation_id:item.op.operation_id,outcome:outcome||'lease_lost'});
   if(outcome!=='ack')excluded.add(item.k);
  }
  return results;
 }
 return Object.freeze({bindForTesting,setActiveProfile:setActiveProfileForTesting,setActiveProfileForTesting,pending,flush,retryDenied});
})();
