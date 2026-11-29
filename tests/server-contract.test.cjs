// Local contract checks only: these do NOT execute SQL or prove RLS.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {fixtures}=require('../supabase/tests/fixtures.cjs');
const digest=x=>createHash('sha256').update(x).digest('hex');
test('T05 fixture uses all unchanged T03 adapters and serializes exact payload hash',async()=>{
 const profile=randomUUID(),learner=randomUUID(),f=await fixtures(profile,learner);
 assert.deepEqual(new Set(f.operations.map(x=>x.source)),new Set(['legacy_daily','legacy_pinyin','legacy_hanzi','m01']));
 const revisions=new Map();
 for(const op of f.operations){
  assert.equal(op.profile_id,profile);assert.equal(op.learner_id,learner);assert.equal(op.device_id,f.device);
  assert.equal(digest(JSON.stringify(op.payload)),op.payload_hash);
  const request={p_operation:JSON.stringify(op)};
  const transported=JSON.parse(JSON.parse(JSON.stringify(request)).p_operation);
  assert.deepEqual(transported,op);assert.equal(digest(JSON.stringify(transported.payload)),op.payload_hash);
  assert.equal(op.base_revision,revisions.get(op.attempt_id)||0);assert.equal(op.revision,op.base_revision+1);revisions.set(op.attempt_id,op.revision);
 }
 const py=f.operations.filter(x=>x.source==='legacy_pinyin'&&x.payload.status==='completed').at(-1);
 assert.equal(py.payload.raw.record.corrections.length,1);
 const hz=f.operations.filter(x=>x.source==='legacy_hanzi').at(-1);
 assert.equal(hz.payload.raw.records[0].practice.length,1);assert.equal(hz.payload.raw.records[0].modelViews.length,1);
 assert.equal(f.operations.filter(x=>x.source==='legacy_daily').at(-1).payload.status,'completed');
 const m=f.operations.filter(x=>x.source==='m01').at(-1);
 assert.equal(m.payload.raw.answers[0].corrections.length,1);
 assert.equal(m.payload.raw.answers[0].corrections[0].sourceId,m.payload.raw.answers[0].first.id);
});
test('SQL preparation remains outside offline runtime; registration disabled locally',()=>{
 const root=path.join(__dirname,'..'),manifest=JSON.parse(fs.readFileSync(path.join(root,'offline-manifest.json')));
 assert.ok(!JSON.stringify(manifest).includes('supabase/'));
 assert.ok(!fs.readFileSync(path.join(root,'index.html'),'utf8').includes('accept_sync_operation'));
 const config=fs.readFileSync(path.join(root,'supabase/config.toml'),'utf8');
 assert.equal((config.match(/enable_signup = false/g)||[]).length,1);
 assert.match(config,/\[auth.email\][\s\S]*enabled = true/);
 assert.match(config,/enable_anonymous_sign_ins = false/);
});
