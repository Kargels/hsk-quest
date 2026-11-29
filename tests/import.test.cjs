const test=require('node:test'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {harness}=require('./harness.cjs'),{fixture}=require('./import-fixture.cjs');
const identity={profile_id:randomUUID(),learner_id:randomUUID(),device_id:randomUUID()};
async function preview(h){h.context.opts={identity,server:'http://127.0.0.1:54321',api:async()=>[]};return h.run('HSKImport.preview(db,{...opts,validate:parseBackupValueForTest})')}
function app(value){const h=harness(value,{m01:true});h.run('const parseBackupValueForTest=x=>parseBackup(JSON.stringify(x))');return h}
function count(h){return h.db.maps.outbox.size}
test('snapshot preview is immutable, hashed, lossless and repeat preserves missing ID mapping',async()=>{
 const value=await fixture(),h=app(value),original=h.snapshot();const plan=await preview(h);assert.equal(count(h),0);assert.equal(h.db.puts,0);assert.equal(h.snapshot(),original);
 assert.equal(plan.backup.text,original);h.context.text=original;assert.equal(await h.run('HSKImport.digest(text)'),plan.backup.source_hash);
 const second=await preview(h);assert.equal(second.backup.id,plan.backup.id);assert.equal(JSON.stringify(second.backup.id_map),JSON.stringify(plan.backup.id_map));assert.equal(h.db.maps.migration_backups.size,1);
 assert.equal(plan.expected.length,9);assert.equal(value.sessions[0].id,undefined);assert.match(plan.expected.find(x=>x.op.source==='legacy_daily').op.attempt_id,/^legacy-/);
 assert.equal(plan.counts.find(c=>c.source==='m01').unfinished,1);
});
test('import + binding + revisions abort together, retry/repeated confirmation adds no duplicates',async()=>{
 const h=app(await fixture()),plan=await preview(h),original=h.snapshot();h.context.plan=plan;h.db.fail=true;
 await assert.rejects(h.run('HSKImport.confirm(db,plan,parseBackupValueForTest)'));assert.equal(count(h),0);assert.equal(h.db.maps.sync_meta.get('control'),undefined);assert.equal(h.snapshot(),original);assert.equal(h.db.maps.migration_backups.size,1);
 h.db.fail=false;await h.run('HSKImport.confirm(db,plan,parseBackupValueForTest)');const queue=JSON.stringify([...h.db.maps.outbox]);assert.equal(count(h),9);assert.equal(h.db.puts,0);assert.equal(h.snapshot(),original);
 await h.run('HSKImport.confirm(db,plan,parseBackupValueForTest)');assert.equal(JSON.stringify([...h.db.maps.outbox]),queue);
});
test('new actions before confirmation and after binding follow snapshot revisions, no old state restore',async()=>{
 const h=app(await fixture()),plan=await preview(h);h.context.plan=plan;
 await h.run("act('resume')");await h.run("act('next')");h.run('selection=0');await h.run("act('check')");const current=h.snapshot();
 await h.run('HSKImport.confirm(db,plan,parseBackupValueForTest)');assert.equal(h.snapshot(),current);assert.equal(h.db.value.session.cursor,1);
 let q=[...h.db.maps.outbox.values()].filter(x=>x.attempt_id===h.db.value.session.id).sort((a,b)=>a.revision-b.revision);assert.deepEqual(q.map(x=>x.revision),[1,2]);assert.equal(q[1].payload.raw.answers.length,2);
 await h.run("act('next')");h.run('selection=0');await h.run("act('check')");q=[...h.db.maps.outbox.values()].filter(x=>x.attempt_id===h.db.value.session.id).sort((a,b)=>a.revision-b.revision);assert.deepEqual(q.map(x=>x.revision),[1,2,3,4]);
 assert.equal(h.db.maps.migration_backups.get(plan.backup.id).text,plan.backup.text);
});
test('concurrent local change while preparing import is rejected inside transaction',async()=>{
 const h=app(await fixture()),plan=await preview(h);h.context.plan=plan;
 let n=0;h.context.change=()=>{h.db.value={...h.db.value,extension:'concurrent'+(++n)}};
 await assert.rejects(h.run('HSKImport.confirm(db,plan,x=>{const r=parseBackupValueForTest(x);if(x!==undefined)change();return r})'));
 assert.equal(count(h),0);assert.match(h.db.value.extension,/concurrent/);assert.equal(h.db.maps.sync_meta.get('control'),undefined);
});
test('malformed snapshot never creates backup, binding, operations or repairs progress',async()=>{
 const h=app(await fixture());h.db.value.m01.version=99;const original=JSON.stringify(h.db.value);await assert.rejects(preview(h));assert.equal(count(h),0);assert.equal(h.db.maps.migration_backups.size,0);assert.equal(JSON.stringify(h.db.value),original);
});

test('missing archived ID remains stable across source snapshots when the historical record is unchanged',async()=>{
 const value=await fixture(),one=app(value),a=await preview(one),changed=structuredClone(value);changed.extra={later:'metadata'};
 const two=app(changed),b=await preview(two);assert.notEqual(a.backup.source_hash,b.backup.source_hash);assert.equal(a.backup.id_map['sessions/0'],b.backup.id_map['sessions/0']);
 assert.equal(JSON.stringify(changed.sessions[0]),JSON.stringify(value.sessions[0]));
});
