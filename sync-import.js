// Explicit import of a fixed snapshot. No state/main writes and no automatic ownership.
const HSKImport=(()=>{
 const clone=structuredClone;
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 async function digest(text){return [...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(x=>x.toString(16).padStart(2,'0')).join('')}
 const contentHash=x=>digest(JSON.stringify(canonical(x)));
 function normalize(state,map={}){
  const value=clone(state);for(let i=0;i<(value.sessions||[]).length;i++)if(value.sessions[i].id===undefined){const id=map['sessions/'+i];if(!id)throw Error('Нет устойчивого ID старого прохождения. Перенос не изменён.');value.sessions[i].id=id}return value;
 }
 async function mapping(state){const map={};for(let i=0;i<(state.sessions||[]).length;i++)if(state.sessions[i].id===undefined)map['sessions/'+i]='legacy-'+await digest(JSON.stringify(canonical(state.sessions[i])))+':sessions/'+i;return map}
 async function keepLocal(state){
  const id_map=await mapping(state);
  const local_only_attempts=[...HSKAdapters.attempts(normalize(state,id_map)).keys()];
  return {id_map,local_only_attempts};
 }

 const counts=items=>['legacy_daily','legacy_pinyin','legacy_hanzi','m01'].map(source=>({source,total:items.filter(x=>x.payload.source===source).length,completed:items.filter(x=>x.payload.source===source&&x.payload.status==='completed').length,unfinished:items.filter(x=>x.payload.source===source&&x.payload.status!=='completed').length}));
 const backups=db=>HSKStorage.atomic(db,['migration_backups'],'readonly',(tx,out)=>{const r=tx.objectStore('migration_backups').getAll();r.onsuccess=()=>out(r.result)});
 async function preview(db,{identity,server,validate,api}){
  const current=await HSKStorage.read(db);if(current===undefined)throw Error('Пока нет истории для переноса. Можно подключить пустой профиль.');
  // Retain exact original serialization, before ID assignment or adaptation.
  const text=JSON.stringify(current),hash=await digest(text);validate(JSON.parse(text));
  const control=await HSKStorage.metadata(db,'control');if(control?.binding)throw Error('Профиль уже подключён. Используй продолжение переноса.');
  let backup=(await backups(db)).find(b=>b.source_hash===hash);
  if(!backup){
   const id=crypto.randomUUID(),id_map=await mapping(current),items=await HSKAdapters.prepare({},normalize(current,id_map));
   // Check encodability before persisting preview, no grading or progress mutation.
   for(const item of items)if(new TextEncoder().encode(JSON.stringify(item.payload)).length>950000)throw Error('Прохождение слишком большое для переноса. Исходный прогресс сохранён.');
   backup={id,text,source_hash:hash,source_schema_version:current.version,id_map,created_at:new Date().toISOString()};
   await HSKStorage.atomic(db,['migration_backups','state','sync_meta'],'readwrite',(tx,out,guard)=>{
    const r=tx.objectStore('state').get('main'),c=tx.objectStore('sync_meta').get('control');let done=0;
    const go=guard(()=>{if(++done!==2)return;if(JSON.stringify(r.result)!==text||c.result?.binding)throw Error('Прогресс изменился. Повтори предпросмотр.');tx.objectStore('migration_backups').add(backup)});r.onsuccess=go;c.onsuccess=go;
   });
  }
  const items=await HSKAdapters.prepare({},normalize(JSON.parse(backup.text),backup.id_map));
  const expected=[];
  for(const item of items){
   const p=item.payload,rows=await api(`/rest/v1/attempts?learner_id=eq.${identity.learner_id}&source=eq.${p.source}&native_id=eq.${encodeURIComponent(p.attempt_id)}&select=id,revision,status,writer_device_id`,{},identity.profile_id);
   let revision=1,match=false,conflict=false;
   if(rows.length){const row=rows[0],cp=await api('/rest/v1/attempt_checkpoints?attempt_id=eq.'+row.id,{},identity.profile_id);match=!!cp[0]&&await contentHash(cp[0].payload)===await contentHash(p);conflict=!match||p.status==='in_progress'&&row.writer_device_id!==identity.device_id;revision=match?row.revision:1}
   const op={operation_id:crypto.randomUUID(),...identity,attempt_id:p.attempt_id,source:p.source,schema_version:1,content_version:item.content_version,base_revision:revision-1,revision,payload_hash:item.payload_hash,payload:p};
   expected.push({op,match,conflict,canonical_hash:await contentHash(p)});
  }
  return {backup,identity:clone(identity),server,counts:counts(items),expected};
 }
 async function confirm(db,plan,validate){
  const {backup,identity,server,expected}=plan;
  if(await digest(backup.text)!==backup.source_hash)throw Error('Контрольная сумма исходной копии не совпала.');validate(JSON.parse(backup.text));
  const current=await HSKStorage.read(db),text=JSON.stringify(current);validate(current);
  // Capture new actions since preview as revision successors, never replace current progress.
  const deltas=await HSKAdapters.prepare(normalize(JSON.parse(backup.text),backup.id_map),normalize(current,backup.id_map));
  const revisions=new Map(expected.map(x=>[HSKAdapters.key(x.op.source,x.op.attempt_id),x.op.revision]));
  const operations=expected.map(x=>x.op);
  for(const item of deltas){const p=item.payload,k=HSKAdapters.key(p.source,p.attempt_id),base=revisions.get(k)||0;
   operations.push({operation_id:crypto.randomUUID(),...identity,attempt_id:p.attempt_id,source:p.source,schema_version:1,content_version:item.content_version,base_revision:base,revision:base+1,payload_hash:item.payload_hash,payload:p});revisions.set(k,base+1);
  }
  const manifest={id:backup.id,learner_id:identity.learner_id,source_device_id:identity.device_id,source_hash:backup.source_hash,source_schema_version:backup.source_schema_version,counts:plan.counts,items:await Promise.all(expected.map(async x=>({operation_id:x.op.operation_id,source:x.op.source,attempt_id:x.op.attempt_id,revision:x.op.revision,payload_hash:x.op.payload_hash,canonical_hash:x.canonical_hash,operation_hash:await digest(JSON.stringify(x.op))})))};
  return HSKStorage.atomic(db,['state','outbox','sync_meta','migration_backups'],'readwrite',(tx,out,guard)=>{
   const meta=tx.objectStore('sync_meta'),c=meta.get('control'),s=tx.objectStore('state').get('main'),b=tx.objectStore('migration_backups').get(backup.id),q=tx.objectStore('outbox').getAll();let done=0;
   const go=guard(()=>{if(++done!==4)return;
    if(c.result?.binding){if(c.result.import_id===backup.id&&c.result.binding.profile_id===identity.profile_id&&c.result.binding.learner_id===identity.learner_id&&c.result.binding.device_id===identity.device_id&&c.result.server===server){out(c.result);return}throw Error('Профиль уже подключён; перепривязка запрещена.')}
    if(JSON.stringify(s.result)!==text||q.result.length||b.result?.text!==backup.text||b.result?.source_hash!==backup.source_hash)throw Error('Данные изменились. Повтори подтверждение.');
    for(const op of operations){tx.objectStore('outbox').add(op);meta.put({revision:op.revision,acked:0},HSKStorage.attemptKey(identity,op.payload))}
    // Matching records can start at a nonzero remote revision. First queued import op is still sent/verified.
    for(const x of expected){const k=HSKStorage.attemptKey(identity,x.op.payload);meta.put({revision:revisions.get(HSKAdapters.key(x.op.source,x.op.attempt_id)),acked:x.op.base_revision},k)}
    const control={...c.result,binding:identity,server,active_profile:identity.profile_id,id_map:backup.id_map,import_id:backup.id};
    meta.put(control,'control');meta.put({id:backup.id,status:'pending',manifest,verified:[]},'import:'+backup.id);out(control);
   });c.onsuccess=go;s.onsuccess=go;b.onsuccess=go;q.onsuccess=go;
  });
 }
 async function setStatus(db,id,patch){return HSKStorage.atomic(db,['sync_meta'],'readwrite',(tx,out,guard)=>{const m=tx.objectStore('sync_meta'),r=m.get('import:'+id);r.onsuccess=guard(()=>{if(!r.result)throw Error('Импорт не найден.');const next={...r.result,...patch};m.put(next,'import:'+id);out(next)})})}
 return Object.freeze({normalize,keepLocal,preview,confirm,backups,digest,contentHash,counts,setStatus});
})();
