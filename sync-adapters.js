// Lossless source adapters. No grading, mutation of state/main, or network access.
const HSKAdapters=(()=>{
 let references={};
 const configure=value=>{references=structuredClone(value)};
 const key=(source,id)=>JSON.stringify([source,id]);
 function attempts(state={}){
  const result=new Map();
  function add(source,id,status,raw,lesson=null){
   if(typeof id!=='string'||!id)throw new Error('Попытка не имеет устойчивого ID. Данные не изменены.');
   const payload={source,attempt_id:id,status,lesson_id:lesson,raw:structuredClone(raw)};
   const k=key(source,id);if(result.has(k))throw new Error('Повтор ID попытки. Данные не изменены.');result.set(k,payload);
  }
  for(const s of state.sessions||[])add('legacy_daily',s.id,'completed',s,s.lessonKey||null);
  if(state.session)add('legacy_daily',state.session.id,'in_progress',state.session,state.session.lessonKey||null);
  const active=state.pinyin?.active;
  for(const r of state.pinyin?.records||[])add('legacy_pinyin',r.id,active?.id===r.id?'in_progress':'completed',{record:r,draft:active?.id===r.id?active:null});
  if(active&&!result.has(key('legacy_pinyin',active.id)))add('legacy_pinyin',active.id,'in_progress',{record:null,draft:active});
  for(const t of state.hanzi?.trainings||[])add('legacy_hanzi',t.id,t.completedAt?'completed':'in_progress',t);
  for(const a of state.m01?.attempts||[])add('m01',a.id,a.endedAt?'completed':a.abandonedAt?'abandoned':'in_progress',a,a.lesson);
  return result;
 }
 function changes(before,after){
  const old=attempts(before),next=attempts(after),changed=[];
  for(const [k,value] of next){
   if(JSON.stringify(value)===JSON.stringify(old.get(k)))continue;
   // Keep the last pinyin checkpoint when moving to the next word.
   if(value.source==='legacy_pinyin'&&!value.raw.draft&&old.get(k)?.raw.draft)value.raw.draft=old.get(k).raw.draft;
   changed.push(value);
  }
  // Local reset is never a remote DELETE. Preserve interrupted work explicitly.
  for(const [k,value] of old)if(!next.has(k)&&value.status==='in_progress')changed.push({...value,status:'abandoned'});
  return changed;
 }
 function reference(p){
  if(p.source==='m01'){
   const lesson=references.m01?.lessons[p.lesson_id];
   return {lesson,strokeCounts:references.m01StrokeCounts,words:Object.fromEntries((lesson?.steps||[]).filter(s=>s.word).map(s=>[s.word,references.m01.words[s.word]]))};
  }
  if(p.source==='legacy_pinyin'){const id=p.raw.record?.wordId||p.raw.draft.wordId;return {word:references.vocab?.find(w=>w.id===id),pinyin:references.pinyin?.[id]}}
  const ids=p.source==='legacy_daily'?p.raw.items.map(id=>id.replace(/^listen:/,'')):p.raw.order;
  return {words:references.vocab?.filter(w=>ids.includes(w.id)),...(p.source==='legacy_hanzi'?{strokeCounts:references.strokeCounts}:{})};
 }
 async function hash(value){
  const bytes=new TextEncoder().encode(JSON.stringify(value));
  return [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256',bytes))].map(b=>b.toString(16).padStart(2,'0')).join('');
 }
 async function prepare(before,after,localOnly=new Set()){return Promise.all(changes(before,after).filter(p=>!localOnly.has(key(p.source,p.attempt_id))).map(async payload=>{
  const content_version=payload.source==='m01'?'m01-v1':'legacy-v0.5.1';
  payload={...payload,content_version,scoring_version:1,reference:reference(payload)};
  return {payload,payload_hash:await hash(payload),content_version};
 }))}
 return Object.freeze({configure,key,attempts,changes,prepare,hash});
})();
