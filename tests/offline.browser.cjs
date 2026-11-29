// Isolated profiles and localhost only. No production or personal progress access.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {start}=require('./offline-server.cjs');
const {openAccount}=require('./account-navigation.cjs');
const {createHash}=require('node:crypto');
const out=path.join(require('node:os').tmpdir(),'hsk-t04-screenshots');fs.mkdirSync(out,{recursive:true});
(async()=>{
 const server=await start(),browser=await chromium.launch({headless:true,channel:'chrome'});
 try{for(const width of (process.env.T04_WIDTHS||'320,390').split(',').map(Number)){
  server.state.release='A';server.state.offline=false;server.state.fail=null;server.state.alterFrame=false;
  const context=await browser.newContext({viewport:{width,height:844},isMobile:true,hasTouch:true});let page=await context.newPage();
  const errors=[];const track=p=>p.on('pageerror',e=>errors.push(e.message));track(page);page.setDefaultTimeout(20000);
  const act=async action=>{await page.evaluate(a=>act(a),action);await page.waitForFunction(()=>!busy)};
  const snapshot=()=>page.evaluate(async()=>({state:JSON.stringify(await read()),queue:JSON.stringify(await HSKQueue.pending(db,{profile_id:'test-A',learner_id:'learner-A'}))}));
  await page.goto(server.url);await page.waitForFunction(()=>!!state);await openAccount(page);await page.locator('[data-action="offline-download"]').waitFor();await page.waitForFunction(()=>!document.querySelector('[data-action="offline-download"]').disabled);
  const frame=server.a.resources.find(entry=>entry.url==='hanzi-frame.html');
  const frameResponse=await context.request.get(server.url+frame.url),bytes=await frameResponse.body();
  assert.ok(frameResponse.ok());assert.equal(bytes.length,frame.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'),frame.sha256);
  await page.evaluate(()=>HSKQueue.bindForTesting(db,{profile_id:'test-A',learner_id:'learner-A'}));
  await act('start');await page.evaluate(()=>{selection=0});await act('check');
  assert.equal(await page.locator('.profile-link').isVisible(),false);
  const original=await snapshot();
  await page.locator('[data-action="back"]').click();await openAccount(page);assert.deepEqual(await snapshot(),original);
  await page.locator('#content [data-page="home"]').click();await page.locator('[data-action="resume"]').click();
  assert.deepEqual(await snapshot(),original);
  await page.locator('[data-action="back"]').click();await openAccount(page);
  server.state.alterFrame=true;await page.locator('[data-action="offline-download"]').click();
  await page.getByText(/Проверка файла не пройдена: hanzi-frame.html/).waitFor();
  assert.equal(await page.getByText('Доступно без интернета',{exact:true}).count(),0);
  assert.deepEqual(await snapshot(),original);
  server.state.alterFrame=false;
  server.state.fail='modules/m01/control/L05-A.mp3';await page.locator('[data-action="offline-download"]').click();
  await page.waitForFunction(()=>document.querySelector('#offline-panel').innerText.includes('Повторить загрузку')&&!document.querySelector('[data-action="offline-download"]').disabled);
  assert.ok(!(await page.locator('#offline-panel').innerText()).includes('Доступно без интернета'));assert.deepEqual(await snapshot(),original);
  server.state.fail=null;await page.locator('[data-action="offline-download"]').click();await page.getByText('Доступно без интернета',{exact:true}).waitFor();
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);assert.deepEqual(await snapshot(),original);
  const reg=await page.evaluate(async()=>({scope:(await navigator.serviceWorker.getRegistration()).scope,script:navigator.serviceWorker.controller.scriptURL}));assert.equal(reg.scope,server.url);
  await page.screenshot({path:path.join(out,`ready-${width}.png`),fullPage:true});
  server.state.offline=true;await context.setOffline(true);await page.close();page=await context.newPage();track(page);await page.goto(server.url);await page.waitForFunction(()=>!!state);await openAccount(page);await page.getByText('Доступно без интернета',{exact:true}).waitFor();assert.deepEqual(await snapshot(),original);
  const ranges=await page.evaluate(async()=>{const response=await fetch('modules/m01/control/L05-A.mp3',{headers:{Range:'bytes=0-9'}});return {status:response.status,length:(await response.arrayBuffer()).byteLength}});assert.deepEqual(ranges,{status:206,length:10});
  await page.evaluate(()=>navigate('m01-menu'));assert.equal(await page.locator('[data-action="m01-start-L05"]').isDisabled(),true);await act('m01-start-L05');assert.equal(await page.evaluate(()=>state.m01),undefined);
  const legacy=await page.evaluate(()=>JSON.stringify({session:state.session,sessions:state.sessions,pinyin:state.pinyin,hanzi:state.hanzi,wordProgress:state.wordProgress}));
  let wrote=false,reloaded=false;
  async function listen(id){
   await page.locator(`[data-action="m01-play-${id}"]`).first().click();
   await page.waitForFunction(()=>activeAudio&&activeAudio.readyState>=2);await page.evaluate(()=>{activeAudio.playbackRate=8});await page.waitForFunction(()=>!activeAudio&&!busy);
  }
  async function stroke(points){
   await page.locator('#m01-hanzi-frame').scrollIntoViewIfNeeded();const box=await page.locator('#m01-hanzi-frame').boundingBox(),cdp=await context.newCDPSession(page);
   await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+1+points[0][0],y:box.y+1+points[0][1]}]});
   for(const [x,y] of points.slice(1))await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+1+x,y:box.y+1+y}]});
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();await page.waitForFunction(()=>!busy&&m01Ready);await page.waitForTimeout(60);
  }
  for(const lesson of ['L01','L02','L03','L04','L05']){
   await act('m01-start-'+lesson);
   while(await page.evaluate(()=>!!m01Active())){
    const step=await page.evaluate(()=>m01Step(m01Active()));
    if(step.audio&&['listen','choice','pinyin'].includes(step.kind)){
     await listen(step.audio);
     if(step.audio==='L05-A'&&step.kind==='listen'){
      await listen(step.audio);await listen(step.audio);await act('m01-play-L05-A');assert.equal(await page.evaluate(()=>m01Active().plays['L05-A'].started),3);assert.equal(await page.evaluate(()=>!!activeAudio),false);
     }
    }
    if(step.kind==='choice'){await page.evaluate(()=>{m01Choice=m01Step(m01Active()).answer});await act('m01-check')}
    if(step.kind==='pinyin'){
     const word=await page.evaluate(()=>M01_DATA.words[m01Step(m01Active()).word]);await page.locator('#m01-input').fill(word.syllables.join(''));await act('m01-continue');for(let i=0;i<word.tones.length;i++)await act('m01-tone-'+i+'-'+word.tones[i]);await act('m01-check');
    }
    if(step.kind==='model'){await page.waitForFunction(()=>m01Ready);await act('m01-animate')}
    if(step.kind==='hanzi'){
     await page.waitForFunction(()=>m01Ready);
     if(!wrote){
      const frame=()=>page.frames().find(f=>f.url().includes('hanzi-frame.html'));
      while(!await page.evaluate(()=>!!m01Active().draft.endedAt)){
       const points=await frame().evaluate(()=>{const t=HanziWriter.getScalingTransform(innerWidth,innerWidth,12);return charData.medians[attempt.stroke].map(([x,y])=>[t.x+x*t.scale,innerWidth-t.y-y*t.scale])});await stroke(points);
       if(!reloaded){const before=await snapshot();await page.reload();await page.waitForFunction(()=>!!state&&!busy);await page.evaluate(()=>navigate('m01-menu'));await act('m01-start-'+lesson);await page.waitForFunction(()=>m01Ready);assert.deepEqual(await snapshot(),before);reloaded=true}
      }
      wrote=true;assert.equal(await page.evaluate(()=>m01Active().draft.completed),true);await page.screenshot({path:path.join(out,`writing-${width}.png`),fullPage:true});
     }else await act('m01-giveup');
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);await act('m01-next');await page.evaluate(()=>validateState(state));
   }
   console.log(`PASS ${width}px offline ${lesson}`);await act('m01-menu');
  }
  assert.equal(await page.evaluate(()=>JSON.stringify({session:state.session,sessions:state.sessions,pinyin:state.pinyin,hanzi:state.hanzi,wordProgress:state.wordProgress})),legacy);
  const completed=await snapshot();await page.reload();await page.waitForFunction(()=>!!state);assert.deepEqual(await snapshot(),completed);assert.equal(await page.evaluate(()=>state.m01.attempts.filter(a=>a.endedAt).length),5);
  // Failed update must preserve the working release and all study/queue data.
  await context.setOffline(false);server.state.offline=false;server.state.release='B';server.state.fail='modules/m01/control/L05-A.mp3';
  await openAccount(page);await page.evaluate(()=>HSKOffline.download());await page.getByText('Доступно без интернета',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>navigator.serviceWorker.controller.scriptURL),reg.script);assert.deepEqual(await snapshot(),completed);
  server.state.fail=null;await act('m01-start-L01');const during=await snapshot();const pageBefore=await page.evaluate(()=>page);
  await page.evaluate(()=>HSKOffline.download());await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
  assert.equal(await page.evaluate(()=>navigator.serviceWorker.controller.scriptURL),reg.script);assert.equal(await page.evaluate(()=>page),pageBefore);assert.deepEqual(await snapshot(),during);
  await page.evaluate(()=>navigate('home'));await openAccount(page);await page.getByText(/Обновление скачано и проверено/).waitFor();await page.screenshot({path:path.join(out,`update-${width}.png`),fullPage:true});
  const countBefore=await page.evaluate(async()=> (await caches.keys()).filter(n=>n.startsWith('hsk-quest-offline:')).length);assert.ok(countBefore>=3);
  // Closing all clients permits natural activation; no forced reload or skipWaiting.
  await page.close();await new Promise(r=>setTimeout(r,500));server.state.offline=true;await context.setOffline(true);page=await context.newPage();track(page);await page.goto(server.url);await page.waitForFunction(()=>!!state);await openAccount(page);await page.getByText('Доступно без интернета',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>HSK_BUILD),server.b.version);assert.deepEqual(await snapshot(),during);
  assert.equal(await page.evaluate(async()=> (await caches.keys()).filter(n=>n.startsWith('hsk-quest-offline:')).length),2);
  // Entire cached shell evicted + different server release: recover without mixing scripts.
  await context.setOffline(false);server.state.offline=false;server.state.release='A';
  await page.evaluate(async()=>{for(const name of await caches.keys())if(name.startsWith('hsk-quest-offline:')&&!name.endsWith(':meta'))await caches.delete(name)});
  await page.goto(server.url);await page.getByRole('heading',{name:'Офлайн-пакет неполон'}).waitFor();await page.getByRole('button',{name:'Повторить загрузку'}).click();await page.getByText(/Закрой все вкладки/).waitFor();
  await page.close();await new Promise(r=>setTimeout(r,500));server.state.offline=true;await context.setOffline(true);page=await context.newPage();track(page);await page.goto(server.url);await page.waitForFunction(()=>!!state);assert.deepEqual(await snapshot(),during);
  assert.deepEqual(errors,[]);await context.close();console.log(`PASS ${width}px: download/failure/retry, cold offline launch, audio, real Hanzi touch, all five lessons, safe update, eviction recovery, state/outbox preservation`);
 }}finally{await browser.close();await server.close()}
 console.log('PASS T04 browser suite. Screenshots: '+out);
})().catch(error=>{console.error(error);process.exitCode=1});
