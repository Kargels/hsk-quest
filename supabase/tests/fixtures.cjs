// Generate operations using the unchanged T03 app, not a second wire implementation.
const {harness,complete}=require('../../tests/harness.cjs');
async function fixtures(profile_id,learner_id){
 const h=harness(undefined,{m01:true});h.context.identity={profile_id,learner_id};
 await h.run('HSKQueue.bindForTesting(db,identity)');
 await h.run("act('start')");await complete(h);
 await h.run("act('py-learn')");await h.run("act('py-hint')");
 h.run("pinyinDraft.input='wrong';pinyinDraft.tones=[1]");await h.run("act('py-continue')");await h.run("act('py-check')");
 await h.run("act('py-correct')");h.run("pinyinDraft.input='ai';pinyinDraft.tones=[4]");await h.run("act('py-continue')");await h.run("act('py-check')");await h.run("act('py-next')");
 await h.run("act('hz-learn')");await h.run("act('hz-giveup')");await h.run("act('hz-model')");await h.run("act('hz-practice')");await h.run("act('hz-giveup')");
 await h.run("act('m01-start-L01')");
 // Produce real M01 answer/correction payloads; simulated media is not an audio test.
 h.run("{const a=m01Active();a.cursor=M01_DATA.lessons.L01.steps.findIndex(s=>s.kind==='hanzi');m01Enter(a)}");
 await h.run("act('m01-giveup')");await h.run("act('m01-practice')");await h.run("act('m01-giveup')");
 return {device:h.db.maps.sync_meta.get('control').binding.device_id,operations:[...h.db.maps.outbox.values()]};
}
module.exports={fixtures};
