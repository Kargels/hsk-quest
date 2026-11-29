const test=require('node:test'),assert=require('node:assert/strict');
const {harness}=require('./harness.cjs');
test('study screens contain no account or storage controls; account owns these controls',()=>{
 const h=harness(),before=h.snapshot();
 for(const screen of ['home()','progress()'])assert.doesNotMatch(h.run(screen),/id="(?:sync|offline)-panel"|data-action="(?:export|reset)"|id="backup-file"/);
 const account=h.run('account()');assert.match(account,/id="sync-panel"/);assert.match(account,/id="offline-panel"/);assert.match(account,/id="backup-file"/);assert.match(account,/data-action="export"/);
 assert.equal(h.snapshot(),before);assert.equal(h.db.puts,0);
});
test('home recommends first unfinished module lesson, counts repeats once, excludes abandoned attempts',()=>{
 const h=harness();h.run("state.m01={version:1,active:null,attempts:[{id:'a',lesson:'L01',endedAt:'2026-11-29'},{id:'b',lesson:'L01',endedAt:'2026-11-29'},{id:'c',lesson:'L02',abandonedAt:'2026-11-29'}]}");
 assert.equal(h.run('nextModuleLesson().lesson.id'),'L02');assert.equal(h.run('nextModuleLesson().done.size'),1);
 assert.match(h.run('home()'),/m01-start-L02/);assert.doesNotMatch(h.run('home()'),/m01-start-L05/);
});
test('active module attempt takes precedence over the earliest unfinished lesson without writing state',()=>{
 const h=harness();h.run("state.m01={version:1,active:'active',attempts:[{id:'active',lesson:'L03'}]}");const before=h.snapshot();
 assert.match(h.run('home()'),/m01-start-L03/);assert.match(h.run('home()'),/Продолжить занятие/);assert.equal(h.snapshot(),before);assert.equal(h.db.puts,0);
});
test('after completing all module lessons home offers a repeat without creating another attempt',()=>{
 const h=harness();h.run("state.m01={version:1,active:null,attempts:['L01','L02','L03','L04','L05'].map((lesson,i)=>({id:String(i),lesson,endedAt:'2026-11-29'}))}");const before=h.snapshot();
 assert.equal(h.run('nextModuleLesson().done.size'),5);assert.match(h.run('home()'),/Повторить первый урок/);assert.equal(h.snapshot(),before);
});
test('account navigation preserves an unfinished daily attempt and restore preview stays expanded',async()=>{
 const h=harness();await h.run("act('start')");const before=h.snapshot();h.run("navigate('account')");assert.equal(h.run('page'),'account');assert.equal(h.snapshot(),before);
 h.run('backupPreview={candidate:state,expected:savedSnapshot}');assert.match(h.run('account()'),/<details open><summary>Резервные копии/);
});
