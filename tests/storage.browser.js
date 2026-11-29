// DevTools async function. Run twice in a NEW isolated local browser context:
// first to create the fixture, then after reload with the put counter below.
// Reload initScript: window.t02Writes=0;const put=IDBObjectStore.prototype.put;
// IDBObjectStore.prototype.put=function(...a){window.t02Writes++;return put.apply(this,a)};
async () => {
 const checks=[],check=(ok,name)=>{if(!ok)throw new Error(name);checks.push(name)};
 const previous=sessionStorage.getItem('t02-fixture');
 if(!previous){
  check(await read()===undefined,'new database is not written at startup');
  await act('start');selection=0;
  const original=JSON.stringify(await read()),memory=JSON.stringify(state),put=IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put=function(...args){const request=put.apply(this,args);request.addEventListener('success',()=>this.transaction.abort());return request};
  try{await act('check')}finally{IDBObjectStore.prototype.put=put}
  check(JSON.stringify(await read())===original&&JSON.stringify(state)===memory,'answer abort leaves database and UI state unchanged');
  await act('check');check(state.session.answers.length===1,'retry saves the answer once');
  await act('py-learn');await act('py-hint');
  await act('hz-learn');hzReady=true;await act('hz-hint');
  await act('m01-start-L01');
  // Simulate the completed audio event; sound/touch are outside this storage test.
  const candidate=structuredClone(state);candidate.m01.attempts[0].heard.push(m01Step(m01Active()).id);await commit(candidate);
  check(!!state.session&&!!state.pinyin.active&&!!state.hanzi.active&&!!state.m01.active,'all four active sources saved together');
  sessionStorage.setItem('t02-fixture',JSON.stringify(await read()));
  return {phase:'reload now with put counter',checks};
 }
 check(window.t02Writes===0,'reload issues no put');
 check(JSON.stringify(await read())===previous&&JSON.stringify(state)===previous,'reload preserves exact document');
 const old=JSON.parse(previous);
 await act('resume');await act('next');check(state.session.id===old.session.id&&state.session.cursor===1,'daily resumes the same attempt');
 await act('py-resume');await act('py-hint');check(state.pinyin.active.id===old.pinyin.active.id&&state.pinyin.active.hints.length===2,'pinyin resumes and saves hint');
 await act('hz-resume');hzReady=true;await hzEvent('mistake',hzTraining().current.stroke);check(hzTraining().current.id===old.hanzi.trainings[0].current.id&&hzTraining().current.errors===1,'hanzi resumes and saves error');
 await act('m01-start-L01');await act('m01-next');check(state.m01.active===old.m01.active&&m01Active().cursor===1,'M01 resumes and advances same attempt');
 check(JSON.stringify(await read())===JSON.stringify(state),'all continued actions committed');
 sessionStorage.removeItem('t02-fixture');
 return {phase:'complete',checks};
}
