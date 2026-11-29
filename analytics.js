// Read-only analytics over canonical saved responses. Never grades or mutates learning data.
const HSKAnalytics=(()=>{
 const skills={recognition:'Узнавание',listening:'Аудирование',pinyin_word:'Написание пиньиня (слово)',tones:'Тоны (проверенные слоги)',writing:'Письмо',sentence_comprehension:'Понимание предложений'};
 const modes={study:'Обучение',test:'Контроль',unknown:'Режим не сохранён'};
 const categories={clean:'Без ошибок',corrected:'С исправлениями',assisted:'С помощью',incomplete:'Не завершено'};
 const legacyIds=new Set(['ai','xuexiao','pengyou','jintian','laoshi','shuiguo','mingtian','xihuan','dianhua','zhunbei']);
 const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
 const stable=x=>JSON.stringify(canonical(x));
 const metric=()=>({correct:0,total:0,unknown:0,assisted:0,help_unknown:0,partial:0,ids:[],categories:{clean:0,corrected:0,assisted:0,incomplete:0},pre_model:0,pre_model_unknown:0,during_model:0});
 const bank=()=>Object.fromEntries(Object.keys(skills).map(k=>[k,metric()]));
 const addId=(list,id)=>{if(!list.includes(id))list.push(id)};
 function mode(a,p,f,q){const saved=q?.mode??(['legacy_pinyin','legacy_hanzi'].includes(a.source)?f.mode:null)??a.mode??p.reference?.lesson?.type??p.raw?.mode??p.raw?.record?.first?.mode??p.raw?.draft?.mode;return ['learn','study'].includes(saved)?'study':['test','control'].includes(saved)?'test':'unknown'}
 function info(a,p,r){
  let step;try{step=JSON.parse(r.step_id).at(-1)}catch{}
  const q=p.reference?.lesson?.steps?.find(s=>s.id===step);
  let skill=a.source==='m01'?q?.skill:r.skill;
  if(r.kind==='pinyin')skill='pinyin_word';if(r.kind==='hanzi')skill='writing';
  if(skill==='pinyin')skill='pinyin_word';if(skill==='visual')skill='recognition';
  // Without the pinned M01 step diagnostic status cannot be established.
  return {step,q,skill,diagnostic:q?.diagnostic===true,unknown:a.source==='m01'&&!q};
 }
 function word(a,p,r,q){
  if(q?.skill==='sentence_comprehension')return null;
  const id=r.word_id||q?.word;if(!id)return null;
  let ref=p.reference?.word||p.reference?.words?.[id];if(Array.isArray(p.reference?.words))ref=p.reference.words.find(w=>w.id===id);
  if(a.source==='legacy_pinyin')ref={...ref,...p.reference?.pinyin};
  const legacy=a.source.startsWith('legacy_')&&a.content_version==='legacy-v0.5.1'&&legacyIds.has(id);
  // Explicit cross-source alignment: pinned M01 L03-W05 and legacy pengyou are 朋友.
  const aligned=(legacy&&id==='pengyou'||a.source==='m01'&&a.content_version==='m01-v1'&&id==='L03-W05')&&ref?.hanzi==='朋友';
  const key=aligned?'lexicon:pengyou':legacy?'legacy:legacy-v0.5.1:'+id:[a.source,a.content_version,id].join(':');
  return {key,label:ref?.hanzi||id,id,namespace:aligned?'Явное соответствие: legacy pengyou ↔ m01-v1 L03-W05':legacy?'Словарь legacy-v0.5.1':a.source+' · '+a.content_version,ref};
 }
 function help(f,writing){
  if(f.hints?.length||f.fullModel===true||f.sampleViewed===true||writing&&f.status==='assisted')return true;
  if(Array.isArray(f.hints)&&!f.hints.length&&(!writing||f.fullModel===false))return false;
  return null;
 }
 function preModel(a,q,f){
  if(q?.afterModel===true)return true;if(f.fullModel===false)return false;
  if(f.fullModel===true){if(a.source==='legacy_hanzi'||f.sampleViewed===false)return true;if(f.sampleViewed===true)return false}
  return null;
 }
 function observe(m,flag,id,partial,assistance,writing,pre,during){
  addId(m.ids,id);if(partial)m.partial++;
  if(assistance===true)m.assisted++;else if(assistance===null)m.help_unknown++;
  if(writing){if(Object.hasOwn(categories,flag)){m.total++;m.categories[flag]++}else m.unknown++;
   if(pre===true)m.pre_model++;else if(pre===null)m.pre_model_unknown++;if(during)m.during_model++;
  }else if(typeof flag==='boolean'){m.total++;if(flag)m.correct++}else m.unknown++;
 }
 function signature(a,p,rows){
  if(!a.content_version||a.scoring_version!==1||!p.reference)return null;
  let structure;
  if(a.source==='m01'){if(!Array.isArray(p.reference.lesson?.steps))return null;structure=p.reference}
  else if(a.source==='legacy_daily'){if(!Array.isArray(p.raw?.items)||!p.raw?.optionSets)return null;structure={reference:p.reference,items:[...p.raw.items].sort(),options:Object.fromEntries(Object.entries(p.raw.optionSets).map(([k,v])=>[k,Array.isArray(v)?[...v].sort():v]))}}
  else structure=p.reference;
  return stable({structure,observed:rows.filter(r=>r.response_index===0&&r.kind!=='model_view').map(r=>a.source==='legacy_hanzi'?[r.word_id,r.character,r.payload?.position,r.kind]:[r.step_id,r.kind]).sort((x,y)=>stable(x).localeCompare(stable(y)))});
 }
 function calculate(records){
  const result={schema:1,groups:Object.fromEntries(Object.keys(modes).map(m=>[m,{first:bank(),corrections:bank()}])),diagnostic:{count:0,ids:[]},unknown:{count:0,ids:[]},words:[],patterns:[],comparisons:[],version_warnings:[],attempts:[],partial_attempts:0,partial_ids:[],model_events:0,model_ids:[],samples:[]};
  const words=new Map(),patterns=new Map(),perAttempt=new Map(),groups=new Map(),lessonVersions=new Map();
  function pattern(type,key,label,id,at){const k=type+':'+key;let v=patterns.get(k);if(!v){v={type,label,count:0,ids:[],last_at:null};patterns.set(k,v)}v.count++;addId(v.ids,id);if(at&&(!v.last_at||at>v.last_at))v.last_at=at}
  for(const record of records){
   const a=record.attempt,p=record.payload||{},rows=record.responses||[],id=a.id,partial=a.status!=='completed';
   const m=mode(a,p,{}),scores=Object.fromEntries(Object.keys(modes).map(m=>[m,bank()]));perAttempt.set(id,scores);
   result.attempts.push({id,source:a.source,lesson_id:a.lesson_id,mode:a.mode,status:a.status,revision:a.revision,started_at:a.started_at,content_version:a.content_version,saved_title:p.reference?.lesson?.title||p.reference?.word?.hanzi});
   if(partial){result.partial_attempts++;result.partial_ids.push(id)}
   for(const r of rows){
    const f=r.payload||{};if(r.kind==='model_view'){result.model_events++;addId(result.model_ids,id);continue}
    const i=info(a,p,r);if(i.diagnostic){if(r.response_index===0){result.diagnostic.count++;addId(result.diagnostic.ids,id)}continue}
    if(i.unknown||!Object.hasOwn(skills,i.skill)){result.unknown.count++;addId(result.unknown.ids,id);continue}
    const rm=mode(a,p,f,i.q),correction=r.response_index>0,kind=correction?'corrections':'first',writing=i.skill==='writing',assistance=help(f,writing),pre=writing?preModel(a,i.q,f):null;
    if(writing){const c=f.character||r.character||i.q?.character;if(c&&!result.samples.includes(c))result.samples.push(c)}
    const w=word(a,p,r,i.q);let wordRow;
    if(w&&!correction){const k=w.key+':'+rm;wordRow=words.get(k);if(!wordRow){wordRow={...w,ref:undefined,mode:rm,skills:{},latest:[],undated:0,ids:[]};words.set(k,wordRow)}addId(wordRow.ids,id)}
    function emit(skill,flag,subindex){
     observe(result.groups[rm][kind][skill],flag,id,partial,assistance,writing,pre,f.sampleViewed===true);
     if(!correction)observe(scores[rm][skill],flag,id,partial,assistance,writing,pre,f.sampleViewed===true);
     if(wordRow){
      const wm=wordRow.skills[skill]||(wordRow.skills[skill]={correct:0,total:0,unknown:0,errors:0,assisted:0,help_unknown:0,categories:{clean:0,corrected:0,assisted:0,incomplete:0},stroke_events:0});
      if(assistance===true)wm.assisted++;else if(assistance===null)wm.help_unknown++;
      if(writing){if(Number.isInteger(f.errors)&&f.errors>=0){wm.total++;if(f.errors>0)wm.errors++;wm.stroke_events+=f.errors}else wm.unknown++;if(Object.hasOwn(categories,f.status))wm.categories[f.status]++}
      else if(typeof flag==='boolean'){wm.total++;if(flag)wm.correct++;else wm.errors++}else wm.unknown++;
      if(r.occurred_at)wordRow.latest.push({at:r.occurred_at,attempt_id:id,skill,correct:typeof flag==='boolean'?flag:null,category:writing?f.status:null,syllable:subindex??null});else wordRow.undated++;
     }
    }
    if(i.skill==='pinyin_word'){
     emit('pinyin_word',f.spellingCorrect);
     const tones=Array.isArray(f.toneCorrect)?f.toneCorrect:null;
     if(tones?.length){for(let n=0;n<tones.length;n++){
      // Tone assistance and partial counts use the same checked-syllable unit.
      observe(result.groups[rm][kind].tones,tones[n],id,partial,assistance,false,null,false);
      if(!correction)observe(scores[rm].tones,tones[n],id,partial,assistance,false,null,false);
      if(wordRow){const wm=wordRow.skills.tones||(wordRow.skills.tones={total:0,correct:0,errors:0,unknown:0,assisted:0,help_unknown:0});if(typeof tones[n]==='boolean'){wm.total++;if(tones[n])wm.correct++;else wm.errors++}else wm.unknown++;if(assistance===true)wm.assisted++;else if(assistance===null)wm.help_unknown++}
      if(!correction&&tones[n]===false){const ref=w?.ref||p.reference?.words?.[i.q?.word]||p.reference?.pinyin;
       const expected=ref?.tones?.[n],chosen=f.tones?.[n],syllable=ref?.syllables?.[n];
       pattern('tones',stable([w?.key||[a.source,a.content_version,i.step].join(':'),n,chosen??null,expected??null,rm]),`${w?.label||'Слово: Нет данных'} · ${syllable||'Слог '+(n+1)}: выбран ${chosen??'Нет данных'}, ожидаемый ${expected??'Нет данных'} · ${modes[rm]}`,id,r.occurred_at);
      }
     }}else {observe(result.groups[rm][kind].tones,null,id,partial,assistance,false,null,false);if(!correction)observe(scores[rm].tones,null,id,partial,assistance,false,null,false)}
     if(!correction&&f.spellingCorrect===false){const ref=w?.ref||p.reference?.pinyin;
      pattern('pinyin',stable([w?.key||id,f.input??null,ref?.syllables??null,rm]),`${w?.label||'Слово: Нет данных'} · введено ${f.input??'Нет данных'}; эталон ${ref?.syllables?.join('')||'Нет данных'} · ${modes[rm]}`,id,r.occurred_at)}
    }else {
     emit(i.skill,writing?f.status:f.correct);
     if(writing&&!correction&&Array.isArray(f.problemStrokes))for(const stroke of f.problemStrokes){if(Number.isInteger(stroke)&&stroke>0)pattern('writing',stable([f.character??r.character,stroke,rm]),`Иероглиф ${f.character||r.character||'Нет данных'} · проблемная черта ${stroke} · ${modes[rm]}`,id,r.occurred_at)}
    }
   }
   const identity=a.source==='m01'?a.module_id+':'+a.lesson_id:a.source==='legacy_pinyin'?p.raw?.record?.wordId||p.raw?.draft?.wordId:a.source==='legacy_daily'?a.lesson_id||p.raw?.lessonKey:a.source==='legacy_hanzi'?'training':null;
   for(const m of ['study','test'])if(a.status==='completed'&&identity&&Object.values(scores[m]).some(s=>s.total||s.unknown)){
    const base=stable([a.source,identity,m]),composition=signature(a,p,rows);
    if(!lessonVersions.has(base))lessonVersions.set(base,new Set());lessonVersions.get(base).add(stable([a.content_version,a.scoring_version,composition]));
    if(composition&&Object.values(scores[m]).some(s=>s.total||s.unknown)){
     const key=stable([base,a.content_version,a.scoring_version,composition]);if(!groups.has(key))groups.set(key,{label:a.source==='m01'?'M01 · '+a.lesson_id:a.source+' · '+identity,source:a.source,mode:m,content_version:a.content_version,scoring_version:a.scoring_version,attempts:[]});groups.get(key).attempts.push(a);
    }
   }
  }
  for(const [key,set] of lessonVersions)if(set.size>1)result.version_warnings.push({label:JSON.parse(key).join(' · '),message:'Версия или состав заданий различаются: группы сравниваются отдельно.'});
  for(const g of groups.values()){
   const sorted=[...g.attempts].filter(a=>Number.isFinite(Date.parse(a.started_at))).sort((a,b)=>Date.parse(a.started_at)-Date.parse(b.started_at)),chronology=sorted.length===g.attempts.length&&new Set(sorted.map(a=>Date.parse(a.started_at))).size===sorted.length;
   const best={};for(const skill of Object.keys(skills)){
    const candidates=g.attempts.filter(a=>{const x=perAttempt.get(a.id)[g.mode][skill];return x.total>0&&x.unknown===0});
    if(!candidates.length)continue;const totals=new Set(candidates.map(a=>perAttempt.get(a.id)[g.mode][skill].total));if(totals.size!==1)continue;
    const maximum=Math.max(...candidates.map(a=>{const x=perAttempt.get(a.id)[g.mode][skill];return skill==='writing'?x.categories.clean:x.correct}));
    best[skill]={correct:maximum,total:perAttempt.get(candidates[0].id)[g.mode][skill].total,ids:candidates.filter(a=>{const x=perAttempt.get(a.id)[g.mode][skill];return (skill==='writing'?x.categories.clean:x.correct)===maximum}).map(a=>a.id)};
   }
   result.comparisons.push({...g,attempts:g.attempts.map(a=>({id:a.id,scores:perAttempt.get(a.id)[g.mode]})),first:chronology&&sorted.length>1?sorted[0].id:null,last:chronology&&sorted.length>1?sorted.at(-1).id:null,best});
  }
  result.words=[...words.values()].map(w=>({...w,latest:w.latest.sort((a,b)=>b.at.localeCompare(a.at)).slice(0,3)})).sort((a,b)=>Object.values(b.skills).reduce((n,x)=>n+x.errors,0)-Object.values(a.skills).reduce((n,x)=>n+x.errors,0)||a.key.localeCompare(b.key));
  result.patterns=[...patterns.values()].sort((a,b)=>b.count-a.count||(b.last_at||'').localeCompare(a.last_at||''));return result;
 }
 return Object.freeze({calculate,skills,modes,categories});
})();
if(typeof module!=='undefined')module.exports=HSKAnalytics;
