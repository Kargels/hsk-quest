const test=require('node:test'),assert=require('node:assert/strict');
const {harness,complete}=require('./harness.cjs');
const h=initial=>harness(initial,{m01:true});
async function select(x,value){x.context.file={text:async()=>typeof value==='string'?value:JSON.stringify(value)};await x.run('selectBackup(file)')}
async function fixture(){
 const x=h();await x.run("act('start')");await complete(x);await x.run("act('retry')");await complete(x);await x.run("act('start')");
 await x.run("act('py-learn')");await x.run("act('py-hint')");
 x.run("pinyinDraft.input='wrong';pinyinDraft.tones=pinyinDraft.tones.map(()=>1)");await x.run("act('py-continue')");await x.run("act('py-check')");await x.run("act('py-correct')");
 x.run("pinyinDraft.input=PINYIN_WORDS[pinyinDraft.wordId].syllables.join('');pinyinDraft.tones=[...PINYIN_WORDS[pinyinDraft.wordId].tones]");await x.run("act('py-continue')");await x.run("act('py-check')");
 await x.run("act('hz-learn')");x.run('hzReady=true');await x.run("act('hz-hint')");
 await x.run("act('m01-start-L01')");x.run("window.confirm=()=>true");await x.run("act('m01-restart')");await x.run("act('m01-start-L01')");
 x.run("state.extra={note:'<img src=x onerror=alert(1)>',nested:[1,null,true]}");
 return JSON.parse(x.snapshot());
}
test('round-trip all sources, repeats, active M01, hints, corrections and extension fields',async()=>{
 const value=await fixture(),x=h();await select(x,value);assert.equal(x.db.puts,0);assert.ok(x.run('backupPreview'));
 await x.run("act('backup-confirm')");assert.deepEqual(x.db.value,value);assert.equal(x.snapshot(),JSON.stringify(value));assert.deepEqual(JSON.parse(h(x.db.value).snapshot()),value);
 assert.equal(value.sessions.length,2);assert.equal(value.pinyin.records[0].corrections.length,1);assert.equal(value.hanzi.trainings[0].current.hints.length,1);assert.equal(value.m01.attempts.length,2);
 const before=x.snapshot();await x.run("act('backup-confirm')");assert.equal(x.snapshot(),before);assert.equal(x.db.puts,1);
});
test('legacy representation and empty backup restore without normalization',async()=>{
 const source=h();await source.run("act('start')");await complete(source);const value=JSON.parse(source.snapshot());
 for(const a of value.sessions[0].answers)if(a.mode==='visual'){delete a.mode;delete a.questionKey}
 delete value.sessions[0].completedDay;delete value.sessions[0].lessonKey;
 for(const saved of [value,JSON.parse(h().snapshot())]){const x=h();await select(x,saved);await x.run('restoreBackup()');assert.deepEqual(x.db.value,saved)}
});
test('all occupied sections and unknown extensions refuse restore without writes',async()=>{
 const full=await fixture(),empty=JSON.parse(h().snapshot());
 for(const section of ['session','sessions','wordProgress','pinyin','hanzi','m01','extra']){
  const value={...empty,[section]:full[section]},x=h(value);const before=x.snapshot();await select(x,empty);
  assert.equal(x.run('backupPreview'),null,section);assert.equal(x.db.puts,0);assert.equal(x.snapshot(),before);
 }
});
test('invalid JSON, versions, sections and dangerous keys clear preview, preserve original',async()=>{
 const empty=JSON.parse(h().snapshot());
 for(const value of ['{','null','[]',JSON.stringify({...empty,version:99}),JSON.stringify({...empty,m01:{version:2}}),JSON.stringify({...empty,hanzi:{}}),JSON.stringify({...empty,pinyin:{}}),JSON.stringify(empty).replace('"version":1','"version":1,"extra":{"__proto__":{}}')]){
  const x=h();await select(x,empty);await select(x,value);assert.equal(x.run('backupPreview'),null);assert.equal(x.db.puts,0);assert.equal(x.db.value,undefined);
 }
});
test('abort after put leaves memory and database unchanged, retry commits once',async()=>{
 const value=await fixture(),x=h(),before=x.snapshot();await select(x,value);x.db.fail=true;await x.run('restoreBackup()');
 assert.equal(x.snapshot(),before);assert.equal(x.db.value,undefined);assert.ok(x.run('backupPreview'));
 x.db.fail=false;await x.run('restoreBackup()');assert.deepEqual(x.db.value,value);
});
test('held transaction blocks actions and publishes only on commit',async()=>{
 const x=h(),value=JSON.parse(h().snapshot());await select(x,value);x.db.hold=true;const promise=x.run('restoreBackup()');await new Promise(setImmediate);
 assert.equal(x.run('busy'),true);assert.equal(x.db.value,undefined);await x.run("act('start')");assert.equal(x.run('state.session'),null);
 x.db.pending();await promise;assert.deepEqual(x.db.value,value);
});
test('concurrent change after preview and transaction-time nonempty guard reject atomically',async()=>{
 const occupied=await fixture(),empty=JSON.parse(h().snapshot());
 const x=h();await select(x,empty);x.db.value=occupied;await x.run('restoreBackup()');assert.deepEqual(x.db.value,occupied);assert.equal(x.db.puts,0);assert.match(x.elements.get('#storage-message').textContent,/другой вкладке/);
 // Even a matching snapshot cannot bypass the emptiness check inside write().
 x.context.candidate=empty;x.run('savedSnapshot=JSON.stringify(testDB.value)');await assert.rejects(x.run('write(candidate,{restore:true})'),/пустую/);assert.equal(x.db.puts,0);
});
test('cancel and file read failure never write; imported M01 IDs are escaped',async()=>{
 const x=h(),value=await fixture();await select(x,value);await x.run("act('backup-cancel')");await x.run('restoreBackup()');assert.equal(x.db.puts,0);
 x.context.file={text:async()=>{throw new Error('read failed')}};await x.run('selectBackup(file)');assert.equal(x.run('backupPreview'),null);
 value.m01.attempts[0].id='\"><img src=x onerror=alert(1)>';const y=h(value);assert.doesNotMatch(y.run('m01Menu()'),/<img/);assert.match(y.run('m01Menu()'),/&lt;img/);
});
test('completed M01 and active pinyin draft with hints survive exact round-trip',async()=>{
 const x=h();await x.run("act('m01-start-L01')");
 while(x.run('!!m01Active()')){
  const kind=x.run('m01Step(m01Active()).kind');
  if(x.run('!!m01Step(m01Active()).audio'))x.run('m01Active().heard.push(m01Step(m01Active()).id)');
  if(kind==='choice'){x.run('m01Choice=m01Step(m01Active()).answer');await x.run("act('m01-check')")}
  if(kind==='pinyin'){x.run("{const w=M01_DATA.words[m01Step(m01Active()).word];Object.assign(m01Active().draft,{input:w.syllables.join(''),tones:[...w.tones],stage:'tones'})}");await x.run("act('m01-check')")}
  if(kind==='hanzi')await x.run("act('m01-giveup')");
  await x.run("act('m01-next')");
 }
 await x.run("act('m01-start-L01')");
 // Advance to a pinyin step using the already validated completed attempt as a fixture.
 x.run("{const a=m01Active();a.cursor=M01_DATA.lessons.L01.steps.findIndex(s=>s.kind==='pinyin');a.answers=structuredClone(state.m01.attempts[0].answers.filter(r=>M01_DATA.lessons.L01.steps.findIndex(s=>s.id===r.step)<a.cursor));a.heard=structuredClone(state.m01.attempts[0].heard);m01Enter(a)}");
 await x.run("act('m01-hint')");x.run("m01Active().draft.input='draft'");
 const value=JSON.parse(x.snapshot()),y=h();await select(y,value);assert.ok(y.run('backupPreview'));await y.run('restoreBackup()');assert.deepEqual(y.db.value,value);
 assert.ok(value.m01.attempts[0].endedAt);assert.equal(value.m01.attempts[1].draft.input,'draft');assert.equal(value.m01.attempts[1].draft.hints.length,1);
});
