import {createCampusNavigator} from './campus-navigation.js?v=20261112-floor-fit';
import {MAP_STORAGE_KEY,mapLinks,readMapState,saveMapSnapshot,restoreMapSnapshot,validateClosures} from './map-preview.js?v=20261112-floor-fit';

const $=id=>document.getElementById(id);
const status=message=>{
 $('status').classList.remove('campus-loading');
 $('status').textContent=message;
};
const node=(tag,text,className)=>{const el=document.createElement(tag);if(text!=null)el.textContent=text;if(className)el.className=className;return el;};
const moscowDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Moscow'});
const formatDate=value=>value?moscowDate.format(new Date(value)):null;
const period=closure=>`${formatDate(closure.startsAt)||'без начала'} — ${formatDate(closure.endsAt)||'без окончания'}`;

async function fetchServerMapState(){
 try{
  const response=await fetch('/api/v1/map-versions',{signal:AbortSignal.timeout(2500)});
  if(!response.ok||!response.headers.get('content-type')?.includes('application/json'))return null;
  return await response.json();
 }catch{
  return null;
 }
}

function mirrorStateToStorage(state){
 try{
  localStorage.setItem(MAP_STORAGE_KEY,JSON.stringify({version:1,currentId:state.currentId,snapshots:state.snapshots}));
 }catch{
  // Ignore quota/storage errors when mirroring server state.
 }
}

async function init(){
 const responses=await Promise.all(['floor-geometry','floor-spaces'].map(name=>fetch(`./data/${name}.json`)));
 if(responses.some(response=>!response.ok))throw new Error('Не удалось загрузить данные этажей.');
 const [geometry,spaces]=await Promise.all(responses.map(response=>response.json()));
 const navigator=createCampusNavigator(geometry,spaces),links=mapLinks(navigator),byId=new Map(links.map(link=>[link.id,link]));
 if(!links.length)throw new Error('В графе нет доступных переходов.');
 for(const link of links){const option=node('option',link.label);option.value=link.id;$('link').append(option);}
 let state,draft=[],serverBacked=false;
 const serverState=await fetchServerMapState();
 if(serverState&&Array.isArray(serverState.snapshots)){
  serverBacked=true;
  state=serverState;
  draft=structuredClone(state.snapshots.find(item=>item.id===state.currentId)?.closures||[]);
  if(state.currentId)mirrorStateToStorage(state);
 }else{
  try{state=readMapState(localStorage,navigator);draft=structuredClone(state.snapshots.find(item=>item.id===state.currentId)?.closures||[]);}
  catch(error){status(`История недоступна: ${error.message}. Сохранение невозможно до устранения ошибки.`);state={version:1,currentId:null,snapshots:[]};}
 }
 const notice=$('main')?.querySelector('.notice');
 if(serverBacked&&notice){
  const strong=notice.querySelector('strong'),p=notice.querySelector('p');
  if(strong)strong.textContent='Серверное хранение (PostgreSQL)';
  if(p)p.textContent='Версии закрытий сохраняются в базе данных и зеркалируются в локальный предпросмотр.';
 }
 function render(){
  $('count').textContent=`Закрытий: ${draft.length}`;
  const list=$('closures');list.replaceChildren();
  if(!draft.length)list.append(node('p','В черновике пока нет закрытий.','empty'));
  draft.forEach((closure,index)=>{
   const row=node('div',null,'row'),info=node('div');
   info.append(node('strong',byId.get(closure.linkId)?.label||closure.linkId),node('p',period(closure)));
   if(closure.reason)info.append(node('p',closure.reason));
   info.append(node('p',closure.linkId,'link-id'));
   const remove=node('button','Удалить','button button-danger');remove.type='button';remove.setAttribute('aria-label',`Удалить закрытие: ${byId.get(closure.linkId)?.label||closure.linkId}`);remove.addEventListener('click',()=>{draft.splice(index,1);render();status('Черновик изменён. Сохраните новую версию.');});
   row.append(info,remove);list.append(row);
  });
  const versions=$('versions');versions.replaceChildren();
  if(!state.snapshots.length)versions.append(node('p','Сохранённых версий пока нет.','empty'));
  for(const snapshot of state.snapshots){
   const row=node('div',null,'row'),info=node('div'),current=snapshot.id===state.currentId;
   info.append(node('strong',`${formatDate(snapshot.createdAt)}${current?' · текущая':''}`),node('p',`Закрытий: ${snapshot.closures.length}`));
   const restore=node('button','Восстановить','button');restore.type='button';restore.disabled=current;restore.addEventListener('click',async()=>{
    try{
     if(serverBacked){
      const res=await fetch(`/api/v1/map-versions/${encodeURIComponent(snapshot.id)}/restore`,{method:'POST'});
      if(!res.ok)throw new Error('Сервер отклонил восстановление.');
      const next=await fetchServerMapState();
      if(next){state=next;mirrorStateToStorage(state);}
     }else{
      state=restoreMapSnapshot(localStorage,navigator,snapshot.id);
     }
     draft=structuredClone(state.snapshots.find(item=>item.id===state.currentId)?.closures||[]);
     render();
     status('Версия восстановлена. Откройте демо-маршрут для проверки.');
    }catch(error){status(`Не удалось восстановить версию: ${error.message}`);}
   });row.append(info,restore);versions.append(row);
  }
  $('export').disabled=!state.snapshots.length;
 }
 $('closure-form').addEventListener('submit',event=>{
  event.preventDefault();
  try{
   const starts=$('starts').value,ends=$('ends').value;
   const [closure]=validateClosures([{
    linkId:$('link').value,startsAt:starts?starts+'+03:00':null,endsAt:ends?ends+'+03:00':null,reason:$('reason').value,
   }],navigator);
   draft.push(closure);
   $('closure-form').reset();render();status('Добавлено в черновик. Сохраните новую версию.');
  }catch(error){status(error.message);}
 });
 $('save').addEventListener('click',async()=>{
  try{
   const safe=validateClosures(draft,navigator);
   if(serverBacked){
    const res=await fetch('/api/v1/map-versions',{
     method:'POST',
     headers:{'Content-Type':'application/json'},
     body:JSON.stringify({closures:safe}),
    });
    if(!res.ok)throw new Error('Сервер отклонил сохранение.');
    const next=await fetchServerMapState();
    if(next){state=next;mirrorStateToStorage(state);}
   }else{
    state=saveMapSnapshot(localStorage,navigator,safe);
   }
   draft=structuredClone(state.snapshots.find(item=>item.id===state.currentId)?.closures||[]);
   render();
   status(serverBacked?'Версия сохранена в PostgreSQL. Можно открыть демо-маршрут.':'Локальная версия сохранена. Теперь её можно открыть в демо-маршруте.');
  }catch(error){status(`Не удалось сохранить версию: ${error.message}`);}
 });
 $('export').addEventListener('click',()=>{
  const blob=new Blob([JSON.stringify(state,null,2)],{type:'application/json'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='vnutri-map-local-versions.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 });
 $('editor').hidden=false;render();
 if(!$('status').textContent.startsWith('История недоступна'))status('');
}
init().catch(error=>status(`Редактор недоступен: ${error.message}`));
