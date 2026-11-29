// Synthetic pinned results with independent expectations in ANALYTICS-EXPECTATIONS.md.
const {randomUUID}=require('node:crypto');
function fixture(){
 const friend={id:'L03-W05',hanzi:'朋友',syllables:['peng','you'],tones:[2,0]};
 const steps=[{id:'r',kind:'choice',skill:'recognition',word:friend.id,options:['朋友','别的'],answer:1},{id:'l',kind:'choice',skill:'listening',options:['yes','no'],answer:0},{id:'p',kind:'pinyin',skill:'pinyin',word:friend.id},{id:'w',kind:'hanzi',skill:'writing',character:'朋'},{id:'s',kind:'choice',skill:'sentence_comprehension',word:friend.id,options:['sentence A','sentence B'],answer:0},{id:'d',kind:'choice',skill:'listening',diagnostic:true,options:['A','B'],answer:0}];
 const records=[];
 function add(name,source,mode,status,version,lesson,reference,entries){
  const id=randomUUID(),index=records.length,started=new Date(Date.UTC(2026,10,10,0,0,index)).toISOString();
  const attempt={id,learner_id:null,native_id:'synthetic-'+name,source,module_id:source==='m01'?'M01':null,lesson_id:lesson,content_version:version,scoring_version:1,mode,status,started_at:started,ended_at:status==='completed'?started:null,abandoned_at:null,revision:1,writer_device_id:null,server_updated_at:started};
  const payload={source,attempt_id:attempt.native_id,lesson_id:lesson,status,content_version:version,scoring_version:1,reference,raw:{id:attempt.native_id,startedAt:started,answers:[]}};
  const responses=[];for(const [step,skill,kind,word_id,first,corrections=[]] of entries){const parent=randomUUID();[first,...corrections].forEach((f,j)=>responses.push({id:j?randomUUID():parent,learner_id:null,attempt_id:id,step_id:JSON.stringify([source,version,lesson,step]),kind,word_id,character:f.character??null,skill,response_index:j,parent_response_id:j?parent:null,occurred_at:started,payload:structuredClone(f)}))}
  const row={name,attempt,payload,responses};records.push(row);return row;
 }
 const choice=correct=>({correct,choice:0,at:'2026-11-10T00:00:00Z'});
 const py=(good,flags,tones,hints=[])=>({id:randomUUID(),input:good?'pengyou':'wrong',spellingCorrect:good,toneCorrect:flags,tones,hints,at:'2026-11-10T00:00:00Z'});
 const hz=(status,extra={})=>({status,character:'朋',completed:status!=='incomplete',errors:0,problemStrokes:[],fullModel:false,sampleViewed:false,hints:[],...extra});
 const ref={lesson:{id:'L01',title:'Synthetic comparison',type:'study',steps},words:{[friend.id]:friend}};
 const a=py(false,[false,true],[1,0],[{level:1}]),correction=py(true,[true,true],[2,0]);correction.sourceId=a.id;
 add('A','m01','study','completed','m01-v1','L01',ref,[['r','recognition','choice',friend.id,choice(false)],['l','listening','choice',null,choice(true)],['p','pinyin','pinyin',friend.id,a,[correction]],['w','writing','hanzi',null,hz('assisted',{fullModel:true})],['s','sentence_comprehension','choice',friend.id,choice(true)],['d','listening','choice',null,choice(false)]]);
 add('B','m01','study','completed','m01-v1','L01',ref,[['r','recognition','choice',friend.id,choice(true)],['l','listening','choice',null,choice(false)],['p','pinyin','pinyin',friend.id,py(true,[true,false],[2,1])],['w','writing','hanzi',null,hz('corrected',{errors:2,problemStrokes:[1,1]})],['s','sentence_comprehension','choice',friend.id,choice(false)],['d','listening','choice',null,choice(true)]]);
 add('C','m01','study','in_progress','m01-v1','L01',ref,[['p','pinyin','pinyin',friend.id,py(false,[false,false],[1,1])],['w','writing','hanzi',null,hz('incomplete')]]);
 add('D','m01','test','completed','m01-v1','L05',{...ref,lesson:{...ref.lesson,id:'L05',type:'test',steps:steps.filter(s=>s.id!=='d')}},[['r','recognition','choice',friend.id,choice(true)],['l','listening','choice',null,choice(false)],['p','pinyin','pinyin',friend.id,py(true,[true,true],[2,0])],['w','writing','hanzi',null,hz('clean')],['s','sentence_comprehension','choice',friend.id,choice(false)]]);
 add('E','m01','study','completed','m01-v2','L01',{...ref,lesson:{...ref.lesson,steps:steps.filter(s=>['p','w'].includes(s.id))}},[['p','pinyin','pinyin',friend.id,py(true,[true,true],[2,0])],['w','writing','hanzi',null,{character:'朋'}]]);
 const f=add('F','legacy_pinyin','learn','completed','legacy-v0.5.1',null,{word:{id:'ai',hanzi:'爱'},pinyin:{syllables:['ai'],tones:[4]}},[['ai','pinyin','pinyin','ai',{mode:'learn'}]]);f.payload.raw={record:{wordId:'ai',first:{mode:'learn'}},draft:null};
 add('G','legacy_daily',null,'in_progress','legacy-v0.5.1','day',{words:[{id:'pengyou',hanzi:'朋友'}]},[['pengyou','recognition','visual','pengyou',choice(false)],['listen:pengyou','listening','listening','pengyou',choice(true)]]);
 add('H','legacy_hanzi','learn','completed','legacy-v0.5.1',null,{words:[{id:'pengyou',hanzi:'朋友'}]},[['character-1','writing','hanzi','pengyou',hz('clean'),[hz('assisted',{fullModel:true,hints:[{type:'stroke',stroke:1}]})]],['character-1/modelViews','model_view','model_view','pengyou',{event:{at:'2026-11-10T00:01:00Z'}}]]);
 for(let i=0;i<5;i++)add('empty-'+i,'legacy_daily',null,'completed','legacy-v0.5.1','empty-'+i,{},[]);
 return records;
}
module.exports={fixture};
