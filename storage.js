// IndexedDB boundary. No DOM, grading or network work.
// DB version is independent of the version field inside the stored document.
const HSKStorage=(()=>{
 const databaseName='hsk-quest-v1',databaseVersion=3,storeName='state',key='main';
 const messages={
  open:'Не удалось открыть хранилище прогресса. Данные не изменены. Повтори запуск.',
  read:'Не удалось прочитать прогресс. Данные не изменены. Повтори запуск.',
  write:'Не удалось сохранить прогресс. Предыдущие данные сохранены. Повтори действие.',
  conflict:'Прогресс изменён в другой вкладке. Обнови страницу перед продолжением.'
 };
 function failure(code,cause){const error=new Error(messages[code],{cause});error.code=code;return error}
 const snapshot=value=>JSON.stringify(value);
 function open({onBlocked=()=>{},onVersionChange=()=>{},factory=globalThis.indexedDB}={}){
  return new Promise((resolve,reject)=>{
   let request;
   try{request=factory.open(databaseName,databaseVersion)}catch(error){reject(failure('open',error));return}
   request.onupgradeneeded=()=>{
    // Structural upgrade only. Never write state/main or create a profile binding.
    if(!request.result.objectStoreNames.contains(storeName))request.result.createObjectStore(storeName);
    if(!request.result.objectStoreNames.contains('outbox'))request.result.createObjectStore('outbox',{keyPath:'operation_id'});
    if(!request.result.objectStoreNames.contains('sync_meta'))request.result.createObjectStore('sync_meta');
    if(!request.result.objectStoreNames.contains('migration_backups'))request.result.createObjectStore('migration_backups',{keyPath:'id'});
   };
   request.onerror=()=>reject(failure('open',request.error));
   request.onblocked=()=>onBlocked();
   request.onsuccess=()=>{
    const connection=request.result;
    connection.onversionchange=()=>{connection.close();onVersionChange()};
    resolve(connection);
   };
  });
 }
 function read(connection){return new Promise((resolve,reject)=>{
  let tx;
  try{
   tx=connection.transaction(storeName,'readonly');
   tx.onabort=()=>reject(failure('read',tx.error));tx.onerror=()=>{};
   const request=tx.objectStore(storeName).get(key);
   // Request success is not transaction completion.
   tx.oncomplete=()=>resolve(request.result);
  }catch(error){if(tx)try{tx.abort()}catch{}reject(failure('read',error))}
 })}
 // Work and request callbacks must be synchronous: never await inside an IDB transaction.
 function atomic(connection,stores,mode,work){return new Promise((resolve,reject)=>{
  let tx,result,refusal;
  const abort=error=>{refusal=error;try{tx.abort()}catch{reject(error)}};
  const guard=fn=>(...args)=>{try{return fn(...args)}catch(error){abort(failure(mode==='readonly'?'read':'write',error))}};
  try{
   tx=connection.transaction(stores,mode);
   tx.oncomplete=()=>resolve(result);tx.onerror=()=>{};
   tx.onabort=()=>reject(refusal||failure(mode==='readonly'?'read':'write',tx.error));
   work(tx,value=>{result=value},guard,abort);
  }catch(error){if(tx)abort(failure(mode==='readonly'?'read':'write',error));else reject(failure(mode==='readonly'?'read':'write',error))}
 })}
 function metadata(connection,key){return atomic(connection,['sync_meta'],'readonly',(tx,result)=>{
  const r=tx.objectStore('sync_meta').get(key);r.onsuccess=()=>result(r.result);
 })}
 const attemptKey=(binding,payload)=>JSON.stringify(['attempt',binding.profile_id,binding.learner_id,payload.source,payload.attempt_id]);
 const receiptKey=binding=>JSON.stringify(['received',binding.profile_id,binding.learner_id,binding.device_id]);
 function enqueue(tx,binding,item,previous){
  const operation={operation_id:globalThis.crypto.randomUUID(),...binding,
   attempt_id:item.payload.attempt_id,source:item.payload.source,schema_version:1,
   content_version:item.content_version,base_revision:previous.revision,revision:previous.revision+1,
   payload_hash:item.payload_hash,payload:item.payload};
  tx.objectStore('outbox').add(operation);
  tx.objectStore('sync_meta').put({...previous,revision:operation.revision},attemptKey(binding,item.payload));
 }
 function enqueueCompletedDaily(connection,{binding,server,expected,item}){
  if(item.payload.source!=='legacy_daily'||item.payload.status!=='completed')throw Error('Можно отправить только завершённую тренировку.');
  return atomic(connection,['state','outbox','sync_meta'],'readwrite',(tx,result,guard)=>{
   const meta=tx.objectStore('sync_meta'),control=meta.get('control'),saved=tx.objectStore(storeName).get(key);
   const previous=meta.get(attemptKey(binding,item.payload));let ready=0;
   const proceed=guard(()=>{
    if(++ready!==3)return;
    if(snapshot(control.result?.binding)!==snapshot(binding)||control.result.server!==server||control.result.active_profile!==binding.profile_id)throw Error('Профиль изменился. Проверь тренировку ещё раз.');
    if(snapshot(saved.result)!==expected)throw Error('Прогресс изменился. Проверь тренировку ещё раз.');
    if(previous.result)throw Error('У тренировки уже есть запись синхронизации. Проверь её статус ещё раз.');
    enqueue(tx,binding,item,{revision:0,acked:0});result(true);
   });
   control.onsuccess=proceed;saved.onsuccess=proceed;previous.onsuccess=proceed;
  });
 }
 async function write(connection,candidate,{expected,beforeWrite,requireUnbound=false}={}){
  // Hashing may be asynchronous; finish it before opening the write transaction.
  const value=structuredClone(candidate),control=await metadata(connection,'control');
  const binding=control?.binding;
  const mapped=x=>control?.id_map?HSKImport.normalize(x,control.id_map):x;
  const localOnly=new Set(control?.local_only_attempts);
  const prepared=binding?await HSKAdapters.prepare(mapped(expected===undefined?{}:JSON.parse(expected)),mapped(value),localOnly):[];
  return atomic(connection,['state','outbox','sync_meta'],'readwrite',(tx,result,guard,abort)=>{
   const store=tx.objectStore(storeName),meta=tx.objectStore('sync_meta');
   const saved=store.get(key),current=meta.get('control');let ready=0;
   const proceed=guard(()=>{
    if(++ready!==2)return;
    if(snapshot(saved.result)!==expected){abort(failure('conflict'));return}
    if(snapshot(current.result?.binding)!==snapshot(binding)||
       snapshot(current.result?.local_only_attempts)!==snapshot(control?.local_only_attempts)||
       snapshot(current.result?.id_map)!==snapshot(control?.id_map)){abort(failure('conflict'));return}
    if(requireUnbound&&binding){abort(new Error('Восстановление в подключённый профиль пока недоступно. Перенос истории — отдельный этап.'));return}
    if(beforeWrite)try{beforeWrite(saved.result)}catch(error){abort(error);return}
    for(const item of prepared){
     const k=attemptKey(binding,item.payload),r=meta.get(k);
     r.onsuccess=guard(()=>{
      enqueue(tx,binding,item,r.result||{revision:0,acked:0});
     });
    }
    store.put(value,key);
   });
   saved.onsuccess=proceed;current.onsuccess=proceed;
  });
 }
 // Preserve T01's plain JSON export, including recovery's unvalidated original.
 const exportJSON=value=>JSON.stringify(value,null,2);
 return Object.freeze({open,read,write,snapshot,exportJSON,atomic,metadata,attemptKey,receiptKey,enqueueCompletedDaily});
})();
