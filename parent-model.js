// Presentation of saved values only: no grading, skill analytics or state storage.
const HSKParentModel=(()=>{
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const sources={m01:'M01',legacy_daily:'Обычная тренировка',legacy_pinyin:'Пиньинь',legacy_hanzi:'Письмо'};
 const statuses={in_progress:'В процессе',completed:'Завершено',abandoned:'Прервано'};
 const modes={study:'Обучение',learn:'Обучение',test:'Проверка',control:'Проверка'};
 const date=(x,zone)=>{if(!x||!Number.isFinite(Date.parse(x)))return 'Нет данных';try{return new Intl.DateTimeFormat('ru-RU',{timeZone:zone,dateStyle:'medium',timeStyle:'medium'}).format(new Date(x))}catch{return 'Нет данных'}};
 const title=a=>a.source==='m01'?`M01 · ${a.lesson_id||'Нет данных'}${a.saved_title?' · '+a.saved_title:''}`:a.source==='legacy_pinyin'?`Пиньинь${a.saved_title?' · '+a.saved_title:''}`:sources[a.source]||'Нет данных';
 const value=x=>x===undefined||x===null?'Нет данных':typeof x==='boolean'?(x?'Да':'Нет'):typeof x==='object'?JSON.stringify(x):String(x);
 const field=(k,v)=>`<dt>${esc(k)}</dt><dd>${esc(value(v))}</dd>`;
 const raw=(label,x)=>`<details><summary>${esc(label)}</summary><pre>${esc(x===undefined||x===null?'Нет данных':JSON.stringify(x,null,2))}</pre></details>`;
 function hints(value,zone){
  if(!Array.isArray(value))return undefined;if(!value.length)return 'Нет';
  return value.map(h=>{const description=h.level!==undefined?'Подсказка уровня '+h.level:h.type==='stroke'?'Подсветка черты '+h.stroke:h.type==='motion'?'Движение черты '+h.stroke:'Сохранённая помощь';return description+(h.at?' · '+date(h.at,zone):'')}).join('; ');
 }
 function response(row,payload,zone){
  if(row.kind==='model_view')return `<div class="answer"><h3>Просмотр образца ${row.response_index+1}</h3>${raw('Сохранённое событие помощи',row.payload?.event)}</div>`;
  const a=row.payload||{},ref=payload?.reference||{};let step;
  try{step=JSON.parse(row.step_id).at(-1)}catch{}
  const question=ref.lesson?.steps?.find(s=>s.id===step),options=question?.options||payload?.raw?.optionSets?.[step];
  const word=ref.words?.[question?.word]||ref.word||(Array.isArray(ref.words)?ref.words.find(w=>w.id===row.word_id):null);
  return `<div class="${row.response_index?'correction':'answer'}"><h3>${row.response_index?'Исправление / практика '+row.response_index:'Первый ответ'}</h3><p>${esc(question?.prompt||word?.hanzi||row.character||step||'Нет данных')}</p>${question?.diagnostic?'<p class="mini">Диагностическое задание, без итоговой оценки.</p>':''}<dl>${field('Время ответа (устройство)',date(row.occurred_at,zone))}${field('Ответ',a.input??(a.choice===undefined?undefined:options?.[a.choice]))}${a.choice!==undefined?field('Сохранённый индекс варианта',a.choice):''}${field('Правильность',a.correct)}${field('Выбранные тоны',a.tones)}${field('Подсказки',hints(a.hints,zone))}${row.kind==='hanzi'?field('Иероглиф',a.character)+field('Ошибки черт',a.errors)+field('Перезапуски',a.restarts)+field('После образца',a.fullModel)+field('Просмотр образца',a.sampleViewed)+field('Завершено написание',a.completed):''}</dl>${raw('Все сохранённые поля ответа',a)}</div>`;
 }
 function detail(data,zone){const a=data.attempt,cp=data.checkpoint,p=cp?.payload||{},r=p.raw||{};
  const named={...a,saved_title:p.reference?.lesson?.title||p.reference?.word?.hanzi};
  const groups=new Map();for(const row of data.responses||[]){if(!groups.has(row.step_id))groups.set(row.step_id,[]);groups.get(row.step_id).push(row)}
  return `<button class="textbutton" id="detail-close">← К истории</button><h2 id="detail-heading">${esc(title(named))}</h2>${a.status!=='completed'?'<p class="partial">Частичный результат: прохождение не завершено.</p>':''}<dl>${field('Статус',statuses[a.status])}${field('Режим',modes[a.mode||r.record?.first?.mode||r.draft?.mode] )}${field('Начало (устройство)',date(a.started_at,zone))}${field('Завершение (устройство)',date(a.ended_at,zone))}${field('Прерывание (устройство)',date(a.abandoned_at,zone))}${field('Получено сервером',date(a.server_updated_at,zone))}${field('Версия материалов',a.content_version)}</dl><h3>Первые ответы и последующие исправления</h3>${groups.size?[...groups.values()].map(rows=>rows.sort((a,b)=>a.response_index-b.response_index).map(x=>response(x,p,zone)).join('')).join(''):'<p class="muted">Проверенных ответов пока нет.</p>'}<h3>Сохранённое состояние продолжения</h3><dl>${field('Позиция',cp?.cursor)}${field('Прослушивания',cp?.plays)}${field('Услышанные этапы',cp?.heard)}</dl>${raw('Черновик и помощь',r.draft??r.current??cp?.draft)}${raw('Полный сохранённый снимок прохождения',p.raw)}`;
 }
 return Object.freeze({esc,date,title,sources,statuses,modes,value,detail});
})();
