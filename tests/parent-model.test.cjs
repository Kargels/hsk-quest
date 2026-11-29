const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'../parent-model.js'),'utf8');
const M=vm.runInNewContext(source+'\nHSKParentModel',{Intl,Date,JSON,Map,Object});
test('parent details preserve first/correction/hints without grading and escape all imported content',()=>{
 const payload={reference:{word:{hanzi:'爱'}},raw:{draft:{input:'<img src=x onerror=alert(1)>',hints:[{level:1}]}}};
 const data={attempt:{source:'legacy_pinyin',status:'in_progress',started_at:null,server_updated_at:'2026-11-19T00:00:00Z'},checkpoint:{payload},responses:[
  {step_id:'["legacy_pinyin","legacy-v0.5.1",null,"ai"]',response_index:0,kind:'pinyin',payload:{input:'wrong<script>',correct:false,hints:[{level:1}],tones:[1]}},
  {step_id:'["legacy_pinyin","legacy-v0.5.1",null,"ai"]',response_index:1,kind:'pinyin',payload:{input:'ai',correct:true,hints:[],tones:[4]}}
 ]};
 const html=M.detail(data,'Europe/Moscow');assert.match(html,/Первый ответ/);assert.match(html,/Исправление \/ практика 1/);assert.match(html,/Частичный результат/);assert.match(html,/Нет данных/);assert.match(html,/&lt;script&gt;/);assert.doesNotMatch(html,/<script>|<img/);assert.match(html,/&quot;level&quot;:\s*1/);assert.equal(data.responses[0].payload.correct,false);
});
test('parent separates M01, legacy modes and actual timestamps; missing dates are not manufactured',()=>{
 assert.equal(M.title({source:'m01',lesson_id:'L01',saved_title:'Знакомство'}),'M01 · L01 · Знакомство');assert.equal(M.title({source:'legacy_daily'}),'Обычная тренировка');
 assert.equal(M.date(null,'Europe/Moscow'),'Нет данных');assert.equal(M.date('invalid','UTC'),'Нет данных');assert.notEqual(M.date('2026-11-19T00:00:00Z','UTC'),M.date('2026-11-19T00:00:00Z','Asia/Tokyo'));
 assert.equal(M.value(undefined),'Нет данных');assert.equal(M.value(false),'Нет');assert.equal(M.value(0),'0');
});
test('parent page has no learning storage, sync transport, or import code dependencies',()=>{
 const root=require('node:path').join(__dirname,'..'),html=fs.readFileSync(root+'/parent.html','utf8'),client=fs.readFileSync(root+'/parent.js','utf8');
 for(const script of ['storage.js','sync-client.js','sync-queue.js','sync-import.js'])assert.ok(!html.includes(script));
 for(const api of ['indexedDB','HSKStorage','HSKQueue','accept_sync_operation','accept_import_operation'])assert.ok(!client.includes(api));
 assert.match(client,/hsk-parent-auth-v1:/);assert.match(client,/hsk-parent-cache-v1:/);assert.match(client,/cache:'no-store'/);
});
