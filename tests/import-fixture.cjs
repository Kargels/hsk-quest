// Synthetic supported histories only. No personal data or browser storage reads.
const {harness,complete}=require('./harness.cjs');
async function fixture(){
 const h=harness(undefined,{m01:true});
 await h.run("act('start')");await complete(h);await h.run("act('retry')");await complete(h);await h.run("act('start')");h.run('selection=1');await h.run("act('check')");
 await h.run("act('py-learn')");await h.run("act('py-hint')");h.run("pinyinDraft.input='wrong';pinyinDraft.tones=[1]");await h.run("act('py-continue')");await h.run("act('py-check')");await h.run("act('py-correct')");h.run("pinyinDraft.input='ai';pinyinDraft.tones=[4]");await h.run("act('py-continue')");await h.run("act('py-check')");await h.run("act('py-next')");await h.run("act('py-hint')");
 await h.run("act('hz-learn')");h.run('hzReady=true');await h.run("act('hz-hint')");await h.run("act('hz-giveup')");await h.run("act('hz-model')");await h.run("act('hz-practice')");await h.run("act('hz-giveup')");
 while(h.run('!!hzTraining()')){if(h.run('!hzTraining().current.endedAt'))await h.run("act('hz-giveup')");await h.run("act('hz-next')")}
 await h.run("act('hz-learn')");h.run('hzReady=true');await h.run("act('hz-hint')");
 await h.run("act('m01-start-L01')");
 while(h.run('!!m01Active()')){
  const kind=h.run('m01Step(m01Active()).kind');
  if(h.run('!!m01Step(m01Active()).audio'))h.run('m01Active().heard.push(m01Step(m01Active()).id)');
  if(kind==='choice'){h.run('m01Choice=m01Step(m01Active()).answer');await h.run("act('m01-check')")}
  if(kind==='pinyin'){h.run("{const w=M01_DATA.words[m01Step(m01Active()).word];Object.assign(m01Active().draft,{input:w.syllables.join(''),tones:[...w.tones],stage:'tones'})}");await h.run("act('m01-check')")}
  if(kind==='hanzi')await h.run("act('m01-giveup')");await h.run("act('m01-next')");
 }
 await h.run("act('m01-start-L01')");
 h.run("{const a=m01Active(),old=state.m01.attempts[0];a.cursor=M01_DATA.lessons.L01.steps.findIndex(s=>s.kind==='pinyin');a.answers=structuredClone(old.answers.filter(r=>M01_DATA.lessons.L01.steps.findIndex(s=>s.id===r.step)<a.cursor));a.heard=structuredClone(old.heard);m01Enter(a);a.draft.input='draft'}");await h.run("act('m01-hint')");
 const result=JSON.parse(h.snapshot());delete result.sessions[0].id;result.sessions[1].id='old,repeat("A")';
 const checked=harness(result,{m01:true});checked.run('parseBackup(JSON.stringify(state))');return result;
}
module.exports={fixture};
