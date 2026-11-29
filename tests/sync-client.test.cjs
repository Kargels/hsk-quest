const test=require('node:test'),assert=require('node:assert/strict');
const {harness}=require('./harness.cjs');
test('connection accepts only public keys and HTTPS or loopback, default disabled',()=>{
 const h=harness();h.context.URL=URL;h.context.atob=s=>Buffer.from(s,'base64').toString();
 assert.equal(h.run('HSKSync.settings(null)'),null);
 const key=role=>'e30.'+Buffer.from(JSON.stringify({role})).toString('base64url')+'.signature';
 for(const role of ['service_role','authenticated']){h.context.cfg={url:'http://127.0.0.1:54321',publicKey:key(role)};assert.throws(()=>h.run('HSKSync.settings(cfg)'))}
 h.context.cfg={url:'http://127.0.0.1:54321',publicKey:key('anon')};assert.equal(h.run('HSKSync.settings(cfg).url'),'http://127.0.0.1:54321');
 for(const url of ['http://example.com','https://user:password@example.com','javascript:alert(1)']){h.context.cfg={url,publicKey:key('anon')};assert.throws(()=>h.run('HSKSync.settings(cfg)'))}
});
test('bound profile cannot import old backup through T01 write path',async()=>{
 const h=harness();await h.run("HSKQueue.bindForTesting(db,{profile_id:'test-A',learner_id:'learner-A'})");const before=h.snapshot();
 await assert.rejects(h.run('write(state,{restore:true})'),/Перенос истории/);
 assert.equal(h.snapshot(),before);assert.equal(h.db.value,undefined);assert.equal(h.db.maps.outbox.size,0);
});
test('explicit access retry never clears revision conflicts or another owner metadata',async()=>{
 const h=harness();await h.run("HSKQueue.bindForTesting(db,{profile_id:'test-A',learner_id:'learner-A'})");await h.run("act('start')");await h.run("act('py-learn')");
 const keys=[...h.db.maps.sync_meta.keys()].filter(k=>k.startsWith('["attempt"'));
 h.db.maps.sync_meta.get(keys[0]).blocked={code:403};h.db.maps.sync_meta.get(keys[1]).blocked={code:409};
 await h.run("HSKQueue.retryDenied(db,{profile_id:'test-B',learner_id:'learner-A'})");assert.equal(h.db.maps.sync_meta.get(keys[0]).blocked.code,403);
 await h.run("HSKQueue.retryDenied(db,{profile_id:'test-A',learner_id:'learner-A'})");assert.equal(h.db.maps.sync_meta.get(keys[0]).blocked,undefined);assert.equal(h.db.maps.sync_meta.get(keys[1]).blocked.code,409);assert.equal(h.db.maps.outbox.size,2);
});
