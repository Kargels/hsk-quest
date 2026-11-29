const test=require('node:test'),assert=require('node:assert/strict');
const {harness,complete}=require('./harness.cjs');
const h=()=>harness(undefined,{m01:true});
async function bind(x){await x.run("HSKQueue.bindForTesting(db,{profile_id:'parent-student-account',learner_id:'learner-A'})")}
const ops=x=>[...x.db.maps.outbox.values()];
const control=x=>x.db.maps.sync_meta.get('control');
const setupMock=x=>x.run("mock=HSKMockTransport.create();identity={profile_id:'parent-student-account',learner_id:'learner-A'}");
const flush=x=>x.run('HSKQueue.flush(db,{...identity,transport:mock})');

test('local-only actions create no outbox; binding is explicit and does not import old history',async()=>{
 const x=h();await x.run("act('start')");await complete(x);assert.equal(ops(x).length,0);assert.equal(control(x),undefined);
 const before=x.snapshot();await bind(x);assert.equal(x.snapshot(),before);assert.equal(ops(x).length,0);
 await x.run("act('retry')");assert.equal(ops(x).length,1);assert.notEqual(ops(x)[0].attempt_id,x.db.value.sessions[0].id);
});
test('all sources enqueue only changed attempts, preserve raw fields and content references',async()=>{
 const x=h();await bind(x);
 await x.run("act('start')");await x.run("act('py-learn')");await x.run("act('py-hint')");await x.run("act('hz-learn')");x.run('hzReady=true');await x.run("act('hz-hint')");await x.run("act('m01-start-L01')");
 assert.deepEqual(new Set(ops(x).map(o=>o.source)),new Set(['legacy_daily','legacy_pinyin','legacy_hanzi','m01']));
 const last=source=>ops(x).filter(o=>o.source===source).at(-1);
 assert.deepEqual(last('m01').payload.raw,x.db.value.m01.attempts[0]);assert.equal(last('m01').payload.reference.lesson.id,'L01');
 assert.equal(last('legacy_hanzi').payload.raw.current.hints.length,1);assert.equal(last('legacy_pinyin').payload.raw.draft.hints.length,1);
 for(const op of ops(x)){assert.equal(op.profile_id,control(x).binding.profile_id);assert.equal(op.device_id,control(x).binding.device_id);assert.equal(op.schema_version,1);assert.equal(op.payload.sessions,undefined);assert.equal(op.payload_hash.length,64);assert.ok(op.operation_id)}
});
test('state, queue and revisions roll back together after put/add success and retry once',async()=>{
 const x=h();await bind(x);const before=x.snapshot(),meta=JSON.stringify([...x.db.maps.sync_meta]);x.db.fail=true;await x.run("act('start')");
 assert.equal(x.snapshot(),before);assert.equal(x.db.value,undefined);assert.equal(ops(x).length,0);assert.equal(JSON.stringify([...x.db.maps.sync_meta]),meta);
 x.db.fail=false;await x.run("act('start')");assert.equal(ops(x).length,1);assert.equal(ops(x)[0].revision,1);
});
test('ACK loss retries identical ID and bytes, no duplicate result, ACK never updates main',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);const op=ops(x)[0],bytes=JSON.stringify(op),snapshot=x.snapshot(),puts=x.db.puts;
 x.run("mock.fault(state.session.id,'lose_ack')");await flush(x);assert.equal(ops(x).length,1);assert.equal(JSON.stringify(ops(x)[0]),bytes);assert.equal(x.run('mock.inspect().accepted'),1);
 await flush(x);assert.equal(ops(x).length,0);assert.equal(x.run('mock.inspect().accepted'),1);assert.equal(x.snapshot(),snapshot);assert.equal(x.db.puts,puts);
});
test('confirming one local daily attempt is atomic and concurrent confirmation cannot duplicate it',async()=>{
 const x=h();await x.run("act('start')");await complete(x);await bind(x);setupMock(x);
 x.context.expected=x.snapshot();
 x.context.binding=control(x).binding;
 [x.context.manual]=await x.run('HSKAdapters.prepare({},{sessions:[state.sessions[0]]})');
 const confirm=()=>x.run('HSKStorage.enqueueCompletedDaily(db,{binding,expected,item:manual})');
 const writes=await Promise.allSettled([confirm(),confirm()]);
 assert.equal(writes.filter(result=>result.status==='fulfilled').length,1);
 assert.equal(ops(x).length,1);assert.equal(ops(x)[0].revision,1);assert.equal(x.snapshot(),x.context.expected);
 await flush(x);assert.equal(ops(x).length,0);assert.equal(x.snapshot(),x.context.expected);
 assert.equal(x.run('mock.inspect().accepted'),1);
 assert.equal(await x.run('HSKStorage.metadata(db,HSKStorage.receiptKey(binding))'),true);
});
test('sequential revisions and repetitions preserve first answers and distinct attempt IDs',async()=>{
 const x=h();await bind(x);await x.run("act('start')");await complete(x);await x.run("act('retry')");setupMock(x);
 const all=ops(x),first=all[0].attempt_id,one=all.filter(o=>o.attempt_id===first);
 assert.equal(new Set(all.map(o=>o.attempt_id)).size,2);assert.ok(one.length>15);
 one.forEach((op,i)=>{assert.equal(op.base_revision,i);assert.equal(op.revision,i+1)});
 assert.equal(one.at(-1).payload.status,'completed');assert.equal(one.at(-1).payload.raw.answers.length,15);
 await flush(x);assert.equal(ops(x).length,0);assert.equal(x.run('mock.inspect().attempts.length'),2);
});
test('pinyin first/corrections and abandoned M01 are lossless snapshots',async()=>{
 const x=h();await bind(x);await x.run("act('py-learn')");await x.run("act('py-hint')");x.run("pinyinDraft.input='wrong';pinyinDraft.tones=[1]");await x.run("act('py-continue')");await x.run("act('py-check')");
 const first=JSON.stringify(x.db.value.pinyin.records[0].first);await x.run("act('py-correct')");x.run("pinyinDraft.input='ai';pinyinDraft.tones=[4]");await x.run("act('py-continue')");await x.run("act('py-check')");await x.run("act('py-next')");
 const py=ops(x).filter(o=>o.source==='legacy_pinyin'&&o.payload.status==='completed').at(-1);assert.equal(JSON.stringify(py.payload.raw.record.first),first);assert.equal(py.payload.raw.record.corrections.length,1);assert.ok(py.payload.raw.draft);
 await x.run("act('m01-start-L01')");x.run('window.confirm=()=>true');await x.run("act('m01-restart')");await x.run("act('m01-start-L01')");
 const m=ops(x).filter(o=>o.source==='m01');assert.equal(m[1].payload.status,'abandoned');assert.ok(m[1].payload.raw.abandonedAt);assert.notEqual(m[0].attempt_id,m[2].attempt_id);
 setupMock(x);await flush(x);assert.equal(ops(x).length,0);
});
test('one conflict blocks its attempt durably while independent work sends and study saves',async()=>{
 const x=h();await bind(x);await x.run("act('start')");await x.run("act('py-learn')");setupMock(x);x.run("mock.fault(state.session.id,'conflict')");await flush(x);
 assert.ok(ops(x).every(op=>op.source==='legacy_daily'));assert.equal(x.run('mock.inspect().accepted'),1);
 const old=ops(x).length;x.run('selection=0');await x.run("act('check')");assert.equal(ops(x).length,old+1);assert.equal(x.db.value.session.answers.length,1);
 x.run("mock.fault(state.session.id,null)");await flush(x);assert.equal(ops(x).length,old+1);
 const meta=[...x.db.maps.sync_meta.values()].find(v=>v.blocked);assert.equal(meta.blocked.code,409);assert.equal(meta.blocked.remote.revision,99);
});
test('two senders and expired lease retries preserve operation identity and server idempotency',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);
 let release,started;const ready=new Promise(r=>started=r);x.context.transport={send:async(op,identity)=>{started();await new Promise(r=>release=r);return x.context.sendMock(op,identity)}};
 x.context.sendMock=(op,id)=>{x.context.op=op;x.context.id=id;return x.run('mock.send(op,id)')};
 const first=x.run('HSKQueue.flush(db,{...identity,transport,now:()=>100,leaseMs:10})');await ready;
 assert.equal((await x.run('HSKQueue.flush(db,{...identity,transport:mock,now:()=>105})')).length,0);
 await x.run('HSKQueue.flush(db,{...identity,transport:mock,now:()=>111})');release();await first;
 assert.equal(ops(x).length,0);assert.equal(x.run('mock.inspect().accepted'),1);
});
test('account switch never rebinds or sends foreign results; owner can resume pending work',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);
 await x.run("HSKQueue.setActiveProfileForTesting(db,'different-account')");await flush(x);assert.equal(ops(x).length,1);assert.equal(x.run('mock.inspect().accepted'),0);
 await assert.rejects(x.run("HSKQueue.bindForTesting(db,{profile_id:'different-account',learner_id:'learner-B'})"));
 x.run('selection=0');await x.run("act('check')");assert.ok(ops(x).every(op=>op.profile_id==='parent-student-account'));
 await x.run("HSKQueue.flush(db,{profile_id:'different-account',learner_id:'learner-B',transport:mock})");assert.equal(x.run('mock.inspect().accepted'),0);
 await x.run("HSKQueue.setActiveProfileForTesting(db,'parent-student-account')");await flush(x);assert.equal(ops(x).length,0);
});
test('invalid ACK and send failure retain queue, new answers still save',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);const id=ops(x)[0].operation_id;
 await x.run('HSKQueue.flush(db,{...identity,transport:{send:async()=>({operation_id:"wrong",revision:1})}})');assert.equal(ops(x)[0].operation_id,id);
 x.run("mock.fault(state.session.id,'offline')");await flush(x);x.run('selection=0');await x.run("act('check')");assert.equal(x.db.value.session.answers.length,1);assert.equal(ops(x).length,2);
});
test('reset preserves queued history, records interruption and never creates remote DELETE',async()=>{
 const x=h();await bind(x);await x.run("act('start')");const id=ops(x)[0].operation_id;x.run('window.confirm=()=>true');await x.run("act('reset')");
 assert.equal(ops(x)[0].operation_id,id);assert.equal(ops(x).at(-1).payload.status,'abandoned');assert.equal(x.db.value.session,null);
 setupMock(x);await flush(x);assert.equal(x.run('mock.inspect().attempts[0].payload.status'),'abandoned');
});
test('mock rejects changed operation bytes, stale/future revision, and another writer',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);x.context.op=structuredClone(ops(x)[0]);await x.run('mock.send(op,identity)');
 for(const change of ['op.revision=9','op.operation_id=crypto.randomUUID();op.revision=3;op.base_revision=2','op.operation_id=crypto.randomUUID();op.revision=2;op.base_revision=1;op.device_id="other-device"']){
  x.context.op=structuredClone(ops(x)[0]);x.run(change);await assert.rejects(x.run('mock.send(op,identity)'),e=>[409,422].includes(e.code));
 }
 assert.equal(x.run('mock.inspect().accepted'),1);
});
test('competing state writes cannot leave a phantom queue operation or skipped revision',async()=>{
 const x=h();await bind(x);const a=JSON.parse(x.snapshot()),b=JSON.parse(x.snapshot());
 const fixture=h();await fixture.run("act('start')");a.session=structuredClone(fixture.db.value.session);await fixture.run("act('py-learn')");b.pinyin=structuredClone(fixture.db.value.pinyin);
 x.context.a=a;x.context.b=b;const results=await Promise.allSettled([x.run('commit(a)'),x.run('commit(b)')]);
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(ops(x).length,1);assert.equal(ops(x)[0].revision,1);
 assert.equal(ops(x)[0].source,x.db.value.session?'legacy_daily':'legacy_pinyin');
});
test('failed local ACK transaction retains queue; expired lease replay is idempotent',async()=>{
 const x=h();await bind(x);await x.run("act('start')");setupMock(x);const before=x.snapshot();
 x.context.failAck=()=>{x.db.fail=true};
 await assert.rejects(x.run('HSKQueue.flush(db,{...identity,now:()=>100,leaseMs:10,transport:{send:async(op,id)=>{const ack=await mock.send(op,id);failAck();return ack}}})'));
 assert.equal(ops(x).length,1);assert.equal(x.snapshot(),before);assert.equal(x.run('mock.inspect().accepted'),1);
 x.db.fail=false;await x.run('HSKQueue.flush(db,{...identity,transport:mock,now:()=>111})');assert.equal(ops(x).length,0);assert.equal(x.run('mock.inspect().accepted'),1);
});
test('session switch during request cannot send subsequent revisions under a new identity',async()=>{
 const x=h();await bind(x);await x.run("act('start')");x.run('selection=0');await x.run("act('check')");setupMock(x);
 x.context.switchSession=()=>x.run("HSKQueue.setActiveProfileForTesting(db,'test-B')");
 await x.run('HSKQueue.flush(db,{...identity,transport:{send:async(op,id)=>{await switchSession();return mock.send(op,id)}}})');
 assert.equal(x.run('mock.inspect().accepted'),1);assert.equal(ops(x).length,1);assert.equal(ops(x)[0].revision,2);assert.equal(ops(x)[0].profile_id,'parent-student-account');
});
