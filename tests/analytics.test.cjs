const test=require('node:test'),assert=require('node:assert/strict'),A=require('../analytics.js'),{fixture}=require('./analytics-fixture.cjs');
test('manual skill numerators/denominators, corrections, diagnostics and partial observations',()=>{
 const data=fixture(),before=JSON.stringify(data),a=A.calculate(data),first=a.groups.study.first;
 for(const [skill,n,d] of [['recognition',1,2],['listening',1,2],['pinyin_word',2,4],['tones',4,8],['sentence_comprehension',1,2]])assert.deepEqual([first[skill].correct,first[skill].total],[n,d],skill);
 assert.deepEqual(first.writing.categories,{clean:1,corrected:1,assisted:1,incomplete:1});assert.equal(first.writing.unknown,1);assert.equal(first.writing.pre_model,1);assert.equal(first.writing.pre_model_unknown,1);
 assert.equal(first.pinyin_word.unknown,1);assert.equal(first.tones.unknown,1);assert.equal(a.diagnostic.count,2);assert.equal(a.partial_attempts,2);assert.equal(a.model_events,1);
 assert.deepEqual([a.groups.study.corrections.pinyin_word.correct,a.groups.study.corrections.pinyin_word.total],[1,1]);assert.deepEqual([a.groups.study.corrections.tones.correct,a.groups.study.corrections.tones.total],[2,2]);assert.equal(a.groups.study.corrections.writing.categories.assisted,1);
 for(const [skill,n,d] of [['recognition',1,1],['listening',0,1],['pinyin_word',1,1],['tones',2,2],['sentence_comprehension',0,1]])assert.deepEqual([a.groups.test.first[skill].correct,a.groups.test.first[skill].total],[n,d]);
 assert.deepEqual([a.groups.unknown.first.recognition.correct,a.groups.unknown.first.recognition.total],[0,1]);assert.equal(a.groups.unknown.first.listening.correct,1);assert.equal(JSON.stringify(data),before);
});
test('explicit word alignment, sentence exclusion, exact spelling/tone/stroke groups and evidence',()=>{
 const rows=fixture(),a=A.calculate(rows),w=a.words.find(w=>w.key==='lexicon:pengyou'&&w.mode==='study');
 assert.deepEqual([w.skills.recognition.errors,w.skills.recognition.total],[1,2]);assert.deepEqual([w.skills.pinyin_word.errors,w.skills.pinyin_word.total,w.skills.pinyin_word.assisted],[2,3,1]);assert.deepEqual([w.skills.tones.errors,w.skills.tones.total],[4,6]);assert.equal(w.skills.sentence_comprehension,undefined);assert.equal(w.skills.writing.total,1);
 assert.equal(a.patterns.filter(p=>p.type==='tones'&&p.count===2).length,2);assert.equal(a.patterns.find(p=>p.type==='writing').count,2);assert.equal(a.patterns.find(p=>p.type==='pinyin'&&p.count===2).ids.length,2);
 assert.ok(a.words.some(w=>w.key.includes('m01-v2')));assert.ok(!w.ids.includes(rows.find(x=>x.name==='E').attempt.id));
 const all=new Set(rows.map(x=>x.attempt.id));for(const p of a.patterns)for(const id of p.ids)assert.ok(all.has(id));
 // Equal phonetic spelling with an unaligned ID never merges distinct lexical identities.
 const copy=structuredClone(rows.find(x=>x.name==='F'));copy.attempt.id='separate';copy.responses[0].word_id='unmapped';copy.payload.reference.word.id='unmapped';copy.payload.reference.word.hanzi='别字';copy.payload.reference.pinyin={syllables:['peng','you'],tones:[2,0]};const a2=A.calculate([...rows,copy]);assert.ok(a2.words.some(w=>w.key.includes('unmapped')));
});
test('first/last and best are per skill, completed same composition/mode/version only',()=>{
 const rows=fixture(),a=A.calculate(rows),ids=Object.fromEntries(rows.map(r=>[r.name,r.attempt.id])),g=a.comparisons.find(g=>g.content_version==='m01-v1'&&g.mode==='study'&&g.source==='m01');
 assert.equal(g.first,ids.A);assert.equal(g.last,ids.B);assert.deepEqual(g.best.recognition.ids,[ids.B]);assert.deepEqual(g.best.listening.ids,[ids.A]);assert.deepEqual(g.best.pinyin_word.ids,[ids.B]);assert.deepEqual(new Set(g.best.tones.ids),new Set([ids.A,ids.B]));assert.deepEqual(g.best.sentence_comprehension.ids,[ids.A]);assert.equal(g.attempts.length,2);assert.ok(!g.attempts.some(x=>x.id===ids.C||x.id===ids.E));assert.ok(a.version_warnings.length);
 const tied=structuredClone(rows);tied[1].attempt.started_at=tied[0].attempt.started_at;assert.equal(A.calculate(tied).comparisons.find(g=>g.mode==='study'&&g.content_version==='m01-v1'&&g.source==='m01').first,null);
});
test('missing marks/reference and empty observations are not restored from expected answers',()=>{
 const a=A.calculate([]);assert.equal(a.groups.study.first.recognition.total,0);assert.deepEqual(a.words,[]);
 const rows=fixture();rows[0].payload.reference=structuredClone(rows[0].payload.reference);delete rows[0].payload.reference.lesson;const result=A.calculate(rows);assert.ok(result.unknown.count>=6);assert.equal(result.groups.study.first.recognition.total,1);
 const f=result.words.find(w=>w.id==='ai');assert.equal(f.skills.pinyin_word.total,0);assert.equal(f.skills.pinyin_word.unknown,1);
});
test('pinned per-step control inside a study lesson stays separate in totals and comparisons',()=>{
 const rows=fixture();for(const name of ['A','B']){const r=rows.find(x=>x.name===name);r.payload.reference=structuredClone(r.payload.reference);r.payload.reference.lesson.steps.find(x=>x.id==='r').mode='test'}
 const a=A.calculate(rows);assert.equal(a.groups.study.first.recognition.total,0);assert.deepEqual([a.groups.test.first.recognition.correct,a.groups.test.first.recognition.total],[2,3]);
 const groups=a.comparisons.filter(g=>g.source==='m01'&&g.content_version==='m01-v1'&&g.label.includes('L01'));assert.equal(groups.find(g=>g.mode==='study').attempts[0].scores.recognition.total,0);assert.equal(groups.find(g=>g.mode==='test').attempts[0].scores.recognition.total,1);
});
test('writing previews load every shipped legacy and M01 character without executing imported markup',async()=>{
 const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),root=path.resolve(__dirname,'..');let requests=[];
 const counts=vm.runInNewContext(fs.readFileSync(root+'/hanzi-data/manifest.js','utf8')+';HANZI_COUNTS');
 const element=()=>({children:[],attrs:{},setAttribute(k,v){this.attrs[k]=v},append(x){this.children.push(x)}});
 const view=vm.runInNewContext(fs.readFileSync(root+'/analytics-view.js','utf8')+';HSKAnalyticsView',{HSKAnalytics:A,HSKParentModel:{esc:x=>String(x)},HANZI_COUNTS:counts,URL,location:{href:'http://localhost/hsk-quest/parent.html'},document:{createElementNS:()=>element()},fetch:async url=>{requests.push(url);return {ok:true,json:async()=>JSON.parse(fs.readFileSync(root+decodeURIComponent(url.pathname.replace('/hsk-quest','')),'utf8'))}}});
 for(const c of [...Object.keys(counts),'我','你','叫','妈','说']){
  const output={replaceChildren(svg){this.svg=svg}},node={open:true,dataset:{sample:c},querySelector:()=>output};await view.sample(node);assert.equal(node.dataset.loaded,'yes',c);
  const expected=JSON.parse(fs.readFileSync(path.join(root,'hanzi-data',c+'.json'),'utf8')).strokes;assert.equal(output.svg.children[0].children.length,expected.length,c);assert.equal(output.svg.children[0].children[0].attrs.d,expected[0]);
 }
 const before=requests.length,output={};await view.sample({open:true,dataset:{sample:'../<script>'},querySelector:()=>output});assert.equal(requests.length,before);assert.match(output.textContent,/недоступен/);
});
test('unknown historical skill/category names cannot resolve inherited object properties',()=>{
 const rows=fixture();rows[0].payload.reference=structuredClone(rows[0].payload.reference);rows[0].payload.reference.lesson.steps.find(s=>s.id==='r').skill='__proto__';rows[0].responses.find(r=>r.kind==='hanzi').payload.status='constructor';
 const a=A.calculate(rows);assert.equal(a.unknown.count,1);assert.equal(a.groups.study.first.writing.total,3);assert.equal(a.groups.study.first.writing.unknown,2);
});
