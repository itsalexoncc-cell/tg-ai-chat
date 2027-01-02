'use strict';
/* ---------- форма отзывов и предложений (для пользователей) ---------- */
const FB_TYPES=[
  {id:'review',label:'Отзыв',ph:'Поделитесь впечатлениями о приложении…'},
  {id:'idea',label:'Предложение',ph:'Какой функции не хватает или что можно улучшить?'},
  {id:'bug',label:'Ошибка',ph:'Опишите, что пошло не так и как это повторить…'}
];
let fbLastSent=0;
function openFeedback(){
  const d=$('#dlg');
  if(connOpen||d.classList.contains('on'))return;
  let type='review';
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>Отзыв или предложение</h4><button class="ib" data-fb="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<div class="fb-types">'+FB_TYPES.map(t=>'<button class="fb-type'+(t.id===type?' on':'')+'" data-fbt="'+t.id+'">'+t.label+'</button>').join('')+'</div>'+
      '<textarea class="fb-ta" id="fbText" maxlength="2000" placeholder="'+esc(FB_TYPES[0].ph)+'"></textarea>'+
      '<div class="fb-meta"><label class="fb-anon"><input type="checkbox" id="fbAnon"><span>Отправить анонимно</span></label><span id="fbCnt">0 / 2000</span></div>'+
      '<button class="btn pri cn-b" id="fbSendBtn" data-fb="send">Отправить</button>'+
    '</div>';
  d.classList.add('on');
  const ta=$('#fbText'),cnt=$('#fbCnt');
  const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';d.style.paddingTop='';popLayer(close)};
  pushLayer(close);
  ta.addEventListener('input',()=>{cnt.textContent=ta.value.length+' / 2000'});
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const tb=e.target.closest('[data-fbt]');
    if(tb){
      type=tb.dataset.fbt;
      d.querySelectorAll('[data-fbt]').forEach(x=>x.classList.toggle('on',x===tb));
      const meta=FB_TYPES.find(x=>x.id===type)||FB_TYPES[0];
      ta.placeholder=meta.ph;
      hap();
      return;
    }
    const b=e.target.closest('[data-fb]');if(!b)return;
    if(b.dataset.fb==='close'){close();return}
    if(b.dataset.fb==='send'){
      const text=ta.value.trim();
      if(text.length<3){infoBox('Слишком короткое сообщение','Напишите хотя бы несколько слов, чтобы мы поняли ваш отзыв или предложение.');return}
      const left=Math.ceil((30000-(Date.now()-fbLastSent))/1000);
      if(fbLastSent&&left>0){toast('Подождите '+left+' сек. перед следующей отправкой');return}
      const anonymous=!!($('#fbAnon')&&$('#fbAnon').checked);
      b.disabled=true;b.textContent='Отправка…';
      try{
        await cloudJson('POST','/feedback',{type:type,text:text,anonymous:anonymous});
        fbLastSent=Date.now();
        if(isAdmin){unreadFeedback++;syncFbBadges()}
        close();
        hap('medium');
        toast('Спасибо! Ваше сообщение отправлено');
      }catch(err){
        b.disabled=false;b.textContent='Отправить';
        if(err&&err.status===404){
          infoBox('Отзывы пока не подключены','Сервер приложения ещё не обновлён для приёма отзывов. Попробуйте чуть позже.');
        }else{
          showError(err,{where:'cloud',title:'Не удалось отправить сообщение',noNav:true});
        }
      }
    }
  };
}
async function submitCodeRequest(comment){
  const left=Math.ceil((30000-(Date.now()-fbLastSent))/1000);
  if(fbLastSent&&left>0){toast('Подождите '+left+' сек. перед следующей отправкой');return false}
  try{
    await cloudJson('POST','/feedback',{type:'code',text:comment||'Заявка на получение доступа',anonymous:false});
    fbLastSent=Date.now();
    if(isAdmin){unreadFeedback++;syncFbBadges()}
    hap('medium');
    return true;
  }catch(err){
    if(err&&err.status===404){
      infoBox('Заявки пока не подключены','Сервер приложения ещё не обновлён для приёма заявок. Попробуйте чуть позже.');
    }else{
      showError(err,{where:'cloud',title:'Не удалось отправить заявку',noNav:true});
    }
    return false;
  }
}
async function submitWelcomeBonusRequest(){
  try{
    const r=await cloudJson('POST','/feedback',{type:'code',text:'Заявка на приветственный бонус 50 000 токенов',welcome_bonus:true,anonymous:false});
    if(isAdmin&&!(r&&r.already_sent)){unreadFeedback++;syncFbBadges()}
    hap('medium');
    return {ok:true,already_sent:!!(r&&r.already_sent)};
  }catch(err){
    if(err&&err.status===404){
      infoBox('Заявки пока не подключены','Сервер приложения ещё не обновлён для приёма заявок. Попробуйте чуть позже.');
    }else{
      showError(err,{where:'cloud',title:'Не удалось отправить заявку',noNav:true});
    }
    return {ok:false};
  }
}
function openCodeRequest(){
  if(connOpen){openConn('request');return}
  const d=$('#dlg');
  if(d.classList.contains('on'))return;
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>Заявка на получение доступа</h4><button class="ib" data-cr="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<p class="hint" style="margin:10px 2px 12px">Заявка придёт администратору с вашим профилем Telegram. Когда доступ будет готов, бот пришлёт кнопку подключения прямо в чат.</p>'+
      '<textarea class="fb-ta" id="crText" maxlength="500" placeholder="Комментарий (необязательно): например, как вас зовут или какие модели нужны…"></textarea>'+
      '<div class="fb-meta"><span>Поле можно оставить пустым</span><span id="crCnt">0 / 500</span></div>'+
      '<button class="btn pri cn-b" id="crSendBtn" data-cr="send">Отправить заявку</button>'+
    '</div>';
  d.classList.add('on');
  const ta=$('#crText'),cnt=$('#crCnt');
  const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  ta.addEventListener('input',()=>{cnt.textContent=ta.value.length+' / 500'});
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-cr]');if(!b)return;
    if(b.dataset.cr==='close'){close();return}
    if(b.dataset.cr==='send'){
      b.disabled=true;b.textContent='Отправка…';
      const ok=await submitCodeRequest(ta.value.trim());
      if(ok){
        close();
        await notice({icon:'ok',title:'Заявка отправлена',text:'Администратор получил вашу заявку. Когда доступ будет готов, бот пришлёт кнопку подключения прямо в чат Telegram.'});
      }else{
        b.disabled=false;b.textContent='Отправить заявку';
      }
    }
  };
}

/* swipe gestures */
let sx=0,sy=0,st=0;
document.addEventListener('touchstart',e=>{const t=e.touches[0];sx=t.clientX;sy=t.clientY;st=Date.now()},{passive:true});
document.addEventListener('touchend',e=>{
  const t=e.changedTouches[0],dx=t.clientX-sx,dy=t.clientY-sy;
  if(Math.abs(dy)>70||Date.now()-st>700)return;
  if(V.open)return;
  if(!dOpen&&!bootVisible()&&!$('#settings').classList.contains('open')&&!$('#upd').classList.contains('open')&&!$('#fbPage').classList.contains('open')&&!$('#wallet').classList.contains('open')&&!$('#finPage').classList.contains('open')&&!$('#userAdminPage').classList.contains('open')&&!$('#voicePage').classList.contains('open')&&!$('#voiceCfgPage').classList.contains('open')&&!$('#routingTextPage').classList.contains('open')&&!($('#imageCfgPage')&&$('#imageCfgPage').classList.contains('open'))&&!$('#catalogPage').classList.contains('open')&&!($('#tracePage')&&$('#tracePage').classList.contains('open'))&&!$('#relPage').classList.contains('open')&&!($('#projectsPage')&&$('#projectsPage').classList.contains('open'))&&!($('#projectPage')&&$('#projectPage').classList.contains('open'))&&!($('#projFilesPage')&&$('#projFilesPage').classList.contains('open'))&&!popOpen&&sx<44&&dx>70)openDrawer();
  else if(dOpen&&dx<-70)closeDrawer();
},{passive:true});

/* ---------- полноэкранный просмотр фото ---------- */
const V={el:$('#viewer'),st:$('#vstage'),img:$('#vimg'),ids:[],i:0,s:1,x:0,y:0,open:false};
const vclamp=(v,a,b)=>Math.max(a,Math.min(b,v));
function vApply(anim){
  V.img.style.transition=(anim?'transform .22s cubic-bezier(.2,.8,.2,1),':'')+'opacity .15s';
  V.img.style.transform='translate('+V.x+'px,'+V.y+'px) scale('+V.s+')';
}
function vBounds(){
  const w=V.img.offsetWidth*V.s,h=V.img.offsetHeight*V.s;
  const mx=Math.max(0,(w-V.st.clientWidth)/2),my=Math.max(0,(h-V.st.clientHeight)/2);
  V.x=vclamp(V.x,-mx,mx);V.y=vclamp(V.y,-my,my);
}
async function vShow(i){
  V.i=i;V.s=1;V.x=0;V.y=0;vApply(false);
  V.el.style.background='';
  $('#vcount').textContent=V.ids.length>1?(i+1)+' / '+V.ids.length:'';
  $('#vPrev').hidden=$('#vNext').hidden=V.ids.length<2;
  V.img.style.opacity='0';
  const id=V.ids[i];let u=urlCache.get(id);
  if(!u){const b=await fileGet(id);if(b)u=getUrl(id,b)}
  if(!V.open||V.i!==i)return;
  if(!u){closeViewer();infoBox('Фото недоступно','Это изображение больше не хранится на устройстве. Такое бывает, если память приложения была очищена.');return}
  V.img.onload=()=>{V.img.style.opacity='1'};
  V.img.src=u;
  if(V.img.complete)V.img.style.opacity='1';
}
function openViewer(ids,i){
  if(V.open)return;
  V.ids=ids;V.open=true;V.el.classList.add('on');pushLayer(closeViewer);vShow(i);
}
function closeViewer(){
  if(!V.open)return;
  V.open=false;V.el.classList.remove('on');popLayer(closeViewer);
  vp.clear();vg=null;
  setTimeout(()=>{if(!V.open)V.img.removeAttribute('src')},230);
}
const vp=new Map();let vg=null,vTap={t:0,x:0,y:0};
const vcen=()=>{
  const a=Array.from(vp.values());
  return {n:a.length,x:a.reduce((t,p)=>t+p.x,0)/a.length,y:a.reduce((t,p)=>t+p.y,0)/a.length,
    d:a.length>1?Math.hypot(a[0].x-a[1].x,a[0].y-a[1].y):0};
};
function vStart(){const c=vcen();vg={n:c.n,cx:c.x,cy:c.y,d:c.d,s:V.s,x:V.x,y:V.y,t:Date.now(),moved:false}}
V.st.addEventListener('pointerdown',e=>{
  try{V.st.setPointerCapture(e.pointerId)}catch(_){}
  vp.set(e.pointerId,{x:e.clientX,y:e.clientY});vStart();
});
V.st.addEventListener('pointermove',e=>{
  if(!vp.has(e.pointerId)||!vg)return;
  vp.set(e.pointerId,{x:e.clientX,y:e.clientY});
  const c=vcen();
  if(c.n>=2&&vg.n>=2&&vg.d>0){            // щипок: масштаб + сдвиг
    V.s=vclamp(vg.s*c.d/vg.d,1,6);V.x=vg.x+(c.x-vg.cx);V.y=vg.y+(c.y-vg.cy);vg.moved=true;
  }else if(c.n===1&&vg.n===1){            // один палец
    const dx=c.x-vg.cx,dy=c.y-vg.cy;
    if(Math.abs(dx)+Math.abs(dy)>8)vg.moved=true;
    if(!vg.moved)return;
    V.x=vg.x+dx;V.y=vg.y+dy;
    if(V.s<=1.01)V.el.style.background='rgba(0,0,0,'+(1-Math.min(.6,Math.abs(V.y)/500))+')';
  }else return;
  vApply(false);
});
function vEnd(e){
  if(!vp.has(e.pointerId))return;
  vp.delete(e.pointerId);
  if(vp.size>0){vStart();return}
  const g=vg;vg=null;if(!g)return;
  if(V.s<=1.02){
    const dx=V.x,dy=V.y;
    if(g.moved&&g.n===1){
      if(Math.abs(dy)>110&&Math.abs(dy)>Math.abs(dx)){closeViewer();return}              // свайп вниз/вверх — закрыть
      if(Math.abs(dx)>70&&Math.abs(dx)>Math.abs(dy)&&V.ids.length>1){                   // свайп вбок — соседнее фото
        const n=V.i+(dx<0?1:-1);
        if(n>=0&&n<V.ids.length){vShow(n);return}
      }
    }
    V.s=1;V.x=0;V.y=0;V.el.style.background='';vApply(true);
  }else{vBounds();vApply(true)}
  if(!g.moved&&e.type==='pointerup'&&Date.now()-g.t<350){
    const now=Date.now(),r=V.img.getBoundingClientRect();
    const onImg=e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;
    if(now-vTap.t<320&&Math.hypot(e.clientX-vTap.x,e.clientY-vTap.y)<30){              // двойной тап — зум
      vTap.t=0;
      if(V.s>1.05){V.s=1;V.x=0;V.y=0}
      else{
        const rc=V.st.getBoundingClientRect(),k=2.5;
        V.s=k;V.x=-(k-1)*(e.clientX-(rc.left+rc.width/2));V.y=-(k-1)*(e.clientY-(rc.top+rc.height/2));vBounds();
      }
      vApply(true);return;
    }
    vTap={t:now,x:e.clientX,y:e.clientY};
    if(!onImg&&V.s<=1.02)closeViewer();                                                   // тап по тёмному фону — закрыть
  }
}
V.st.addEventListener('pointerup',vEnd);
V.st.addEventListener('pointercancel',vEnd);
V.st.addEventListener('wheel',e=>{
  e.preventDefault();
  V.s=vclamp(V.s*(e.deltaY<0?1.15:1/1.15),1,6);
  if(V.s<=1.01){V.s=1;V.x=0;V.y=0}
  vBounds();vApply(false);
},{passive:false});
$('#vClose').addEventListener('click',closeViewer);
$('#vSave').innerHTML=ic('download',22);
$('#vSave').addEventListener('click',()=>{const a=findAtt(V.ids[V.i]);if(a)downloadAtt(a,null)});
$('#vPrev').addEventListener('click',()=>{if(V.i>0)vShow(V.i-1)});
$('#vNext').addEventListener('click',()=>{if(V.i<V.ids.length-1)vShow(V.i+1)});
document.addEventListener('keydown',e=>{
  if(!V.open)return;
  if(e.key==='Escape')closeViewer();
  else if(e.key==='ArrowLeft'&&V.i>0)vShow(V.i-1);
  else if(e.key==='ArrowRight'&&V.i<V.ids.length-1)vShow(V.i+1);
});

/* ---------- settings ---------- */
const openProv=new Set();
let settingsGeneralOpen=false;
function openSettings(){
  if($('#settings').classList.contains('open'))return;
  renderSettings();$('#settings').classList.add('open');pushLayer(closeSettings);
  if(!configLoaded&&typeof loadConfig==='function')loadConfig();
  VISIBLE.forEach(p=>{if(p.balance&&(S.providers[p.id].key||isAdminServerProv(p.id)))fetchBal(p.id,true)});
  if(Date.now()-cloudSyncTs>20000&&typeof pullCloudSync==='function')pullCloudSync(false).catch(()=>{});
  else if(isAvail('managed'))syncManaged().then(()=>{save();renderUsageSafe()}).catch(()=>{});
}
function closeSettings(){
  if(!$('#settings').classList.contains('open'))return;
  $('#settings').classList.remove('open');popLayer(closeSettings);
  if(cur.model&&!avail().includes(cur.model)){const a=avail();cur.model=a.includes(S.lastModel)?S.lastModel:(a[0]||'')}
  else if(!cur.model){const a=avail();cur.model=a.includes(S.lastModel)?S.lastModel:(a[0]||'')}
  save();renderTop();
  if(!hasSetup()&&!isAdmin)openConn();
}
$('#setBack').addEventListener('click',closeSettings);

function byokRoutingHtml(){
  const br=normByokRouting(S.byokRouting);
  S.byokRouting=br;
  const models=typeof byokAllChatModels==='function'?byokAllChatModels():[];
  const modelOpts=(val,defLabel)=>{
    let h='<option value=""'+(!val?' selected':'')+'>'+esc(defLabel)+'</option>';
    let found=!val;
    models.forEach(m=>{
      const pm=splitM(m),lbl=provName(pm[0])+' · '+pm[1];
      const sel=val===m;if(sel)found=true;
      h+='<option value="'+esc(m)+'"'+(sel?' selected':'')+'>'+esc(lbl)+'</option>';
    });
    if(!found&&val)h+='<option value="'+esc(val)+'" selected>'+esc(val)+' (неактивна)</option>';
    return h;
  };
  const dispOpts=()=>{
    let h='<option value="local"'+(br.dispatcher==='local'?' selected':'')+'>Локально (бесплатно, 0 ток.)</option>';
    let found=br.dispatcher==='local';
    models.forEach(m=>{
      const pm=splitM(m),lbl=provName(pm[0])+' · '+pm[1];
      const sel=br.dispatcher===m;if(sel)found=true;
      h+='<option value="'+esc(m)+'"'+(sel?' selected':'')+'>'+esc(lbl)+'</option>';
    });
    if(!found&&br.dispatcher)h+='<option value="'+esc(br.dispatcher)+'" selected>'+esc(br.dispatcher)+'</option>';
    return h;
  };
  const imgProviders=[
    {id:'auto',label:'Авто (по доступным ключам)'},
    {id:'openrouter',label:'OpenRouter'+(S.providers.openrouter&&S.providers.openrouter.key?' · подключён':'')},
    {id:'gemini',label:'Google Gemini'+(S.providers.gemini&&S.providers.gemini.key?' · подключён':'')},
    {id:'openai',label:'OpenAI'+(S.providers.openai&&S.providers.openai.key?' · подключён':'')}
  ];
  const imgOpts=imgProviders.map(x=>'<option value="'+esc(x.id)+'"'+(br.image===x.id?' selected':'')+'>'+esc(x.label)+'</option>').join('');
  return '<div class="gb sr-card">'+
    '<div class="ntf-row">'+
      '<div class="ntf-lbl"><b class="sr-title">Smart Auto-Routing</b><small>Умный выбор моделей по вашим API</small></div>'+
      '<button type="button" class="ntf-sw'+(br.enabled?' on':'')+'" data-act="byokrtog" role="switch" aria-checked="'+br.enabled+'" aria-label="Smart Auto-Routing"><i></i></button>'+
    '</div>'+
    '<div class="pvw sr-panel'+(br.enabled?' on':'')+'" id="byokRoutingPanel"'+(br.enabled?'':' inert aria-hidden="true"')+'><div class="pvx">'+
      '<div class="sr-table">'+
        '<div class="sr-row"><label>Диспетчер</label><select data-byokr="dispatcher">'+dispOpts()+'</select></div>'+
        '<div class="sr-row"><label>Простые задачи</label><select data-byokr="simple">'+modelOpts(br.simple,'Текущая модель')+'</select></div>'+
        '<div class="sr-row"><label>Для кода</label><select data-byokr="coding">'+modelOpts(br.coding,'Текущая модель')+'</select></div>'+
        '<div class="sr-row"><label>Картинки</label><select data-byokr="image">'+imgOpts+'</select></div>'+
      '</div>'+
      (models.length?'':'<p class="hint" style="margin:8px 0 0">'+(isAdmin?'Для аккаунта администратора системная маршрутизация настраивается в разделе «Коэффициенты». Для личных BYOK-ключей добавьте ключ в «Ручной настройке API».':'Добавьте свои API-ключи в «Ручной настройке API», чтобы выбрать конкретные модели для слотов.')+'</p>')+
      '<p class="hint" style="margin:8px 0 0">Работает локально или через ваш ключ-диспетчер. Системная Decisions-модель никогда не расходуется на BYOK-запросы.</p>'+
    '</div></div>'+
  '</div>';
}
function toggleByokRouting(btn){
  S.byokRouting=normByokRouting(S.byokRouting);
  const next=!S.byokRouting.enabled;
  S.byokRouting.enabled=next;
  save();
  if(typeof pushCloudSettings==='function')pushCloudSettings();
  const panel=$('#byokRoutingPanel');
  if(btn){
    btn.classList.toggle('on',next);
    btn.setAttribute('aria-checked',String(next));
  }
  if(!panel){renderByokRouting();return}
  panel.setAttribute('aria-hidden',String(!next));
  panel.inert=!next;
  if(next){
    void panel.offsetHeight;
    requestAnimationFrame(()=>{if(S.byokRouting&&S.byokRouting.enabled)panel.classList.add('on')});
  }else{
    panel.classList.remove('on');
  }
}
function renderByokRouting(){
  const el=$('#byokRoutingBox');
  if(!el)return;
  el.innerHTML=byokRoutingHtml();
}
function renderByokRoutingSafe(){try{renderByokRouting()}catch(e){}}

function manualKeysBadgeText(){
  const n=VISIBLE.filter(p=>S.providers[p.id]&&S.providers[p.id].key).length;
  if(!n)return 'Нет ключей';
  const m=n%100,k=n%10;
  return n+' '+(m>=11&&m<=14?'ключей':k===1?'ключ':(k>=2&&k<=4?'ключа':'ключей'));
}
function updManualBadge(){
  const el=$('#manMeta');
  if(el)el.textContent=manualKeysBadgeText();
}
function renderSettings(){
  const memBadge=typeof MEM==='object'&&MEM.loaded?(MEM.settings.auto_remember?(MEM.count+' факт.'):'Выкл.'):'';
  const manBadge=manualKeysBadgeText();
  $('#setBody').innerHTML=
   '<h3>Токены и баланс</h3><div id="usage"></div>'+
   '<h3>API и память</h3>'+
   '<div class="set-tiles">'+
     '<button class="manbtn set-tile set-tile-api" data-act="openmanual">'+
       '<span class="set-tile-top"><span class="set-tile-ic api">'+ic('plug',25)+'</span><span class="set-tile-meta" id="manMeta">'+esc(manBadge)+'</span></span>'+
       '<span class="set-tile-foot"><span class="set-tile-body"><b class="set-tile-t">Ручная настройка API</b><small class="set-tile-d">Ключи и модели</small></span><span class="set-tile-chev" aria-hidden="true">'+ic('next',18)+'</span></span>'+
     '</button>'+
     '<button class="manbtn set-tile set-tile-mem" data-act="openmem">'+
       '<span class="set-tile-top"><span class="set-tile-ic mem">'+ic('brain',25)+'</span><span class="set-tile-meta" id="memMeta">'+esc(memBadge)+'</span></span>'+
       '<span class="set-tile-foot"><span class="set-tile-body"><b class="set-tile-t">Память и контекст</b><small class="set-tile-d">Факты и автопамять</small></span><span class="set-tile-chev" aria-hidden="true">'+ic('next',18)+'</span></span>'+
     '</button>'+
   '</div>'+
   '<button class="manbtn general-toggle'+(settingsGeneralOpen?' open':'')+'" data-act="general" aria-expanded="'+settingsGeneralOpen+'" aria-controls="generalPanel"><span>Промт и Чаты</span><span class="chev" id="generalChev">'+ic('chev',18)+'</span></button>'+
   '<div class="pvw general-panel'+(settingsGeneralOpen?' on':'')+'" id="generalPanel"'+(settingsGeneralOpen?'':' inert aria-hidden="true"')+'><div class="pvx"><div class="gb"><label>Свой промпт (для всех чатов)</label><textarea rows="3" data-g="system" placeholder="Например: отвечай на английском">'+esc(S.system)+'</textarea>'+
   '<p class="hint" style="margin:6px 0 0">Добавляется ко всем запросам.</p>'+
   '<div class="cf-compact-row gen-tok-row"><span>Максимум токенов в ответе<small>Claude, Gemini</small></span><input type="number" inputmode="numeric" class="cf-num-in md" data-g="maxTokens" value="'+esc(S.maxTokens)+'"></div>'+
   '<div class="btns general-actions"><button class="btn" data-act="resetall">Сбросить все счётчики</button><button class="btn dan" data-act="clearchats">Удалить все чаты</button></div></div></div></div>'+
   adminHtml()+
   (!isAdmin?'<button type="button" class="set-fb-link" data-act="openfb">Обратная связь</button>':'');

  renderUsage();
  syncFbBadges();
  if(typeof loadMemory==='function'&&tg&&tg.initData){
    loadMemory(false).then(()=>updMemBadge()).catch(()=>{});
  }
}
function toggleSettingsGeneral(btn){
  const panel=$('#generalPanel');if(!panel)return;
  settingsGeneralOpen=!settingsGeneralOpen;
  btn.classList.toggle('open',settingsGeneralOpen);
  btn.setAttribute('aria-expanded',String(settingsGeneralOpen));
  panel.setAttribute('aria-hidden',String(!settingsGeneralOpen));
  panel.inert=!settingsGeneralOpen;
  if(settingsGeneralOpen){
    void panel.offsetHeight;
    requestAnimationFrame(()=>{if(settingsGeneralOpen)panel.classList.add('on')});
  }else panel.classList.remove('on');
}
/* ---------- страница «Ручная настройка API» ---------- */
let manualFromConn=false;
function openManual(fromConn){
  if($('#manual').classList.contains('open'))return;
  manualFromConn=fromConn===true;
  $('#manBody').innerHTML='<div id="byokRoutingBox"></div><div id="provs"></div>'+
   '<p class="hint">Вставьте API-ключ — поддерживаемые функции (чат, STT, TTS, изображения, поиск) подключатся автоматически. Ключи шифруются и хранятся в облаке.</p>';
  renderByokRouting();
  renderProvs();
  $('#manual').classList.add('open');pushLayer(closeManual);
  VISIBLE.forEach(p=>{if(p.balance&&(S.providers[p.id].key||isAdminServerProv(p.id)))fetchBal(p.id,true)});
}
function closeManual(){
  if(!$('#manual').classList.contains('open'))return;
  $('#manual').classList.remove('open');popLayer(closeManual);
  const a=avail();
  if(!cur.model||!a.includes(cur.model))cur.model=a.includes(S.lastModel)?S.lastModel:(a[0]||'');
  save();renderTop();renderUsageSafe();renderByokRoutingSafe();updManualBadge();
  /* пришли из окна «Подключение API» и ничего не настроили — возвращаемся к нему, минуя обычные настройки */
  if(manualFromConn){manualFromConn=false;if(!hasSetup()&&!isAdmin)closeSettings()}
}
$('#manBack').innerHTML=ic('back',24);
$('#manBack').addEventListener('click',closeManual);
function adminHtml(){
  if(!isAdmin)return '';
  return '<h3>Администратор</h3><div class="gb" style="padding:14px"><button class="btn pri" data-act="openupd" style="display:flex;align-items:center;justify-content:center;gap:8px;width:100%"><span>Панель управления</span><span class="fb-badge on-pri" id="adminFbBadge"'+(unreadFeedback>0?'':' hidden')+'>'+unreadFeedback+'</span></button></div>';
}
async function adminRequest(method,text){
  const res=await fetch(CLOUD_API+'/admin/system-prompt',{method:method,
    headers:{'X-Telegram-Init-Data':tg.initData,'Content-Type':'application/json'},
    body:method==='PUT'?JSON.stringify({text:text}):undefined});
  let j={};try{j=await res.json()}catch(e){}
  if(!res.ok)throw cloudErr(res,j);
  return j;
}
function fmtCr(n){return Math.max(0,Math.round(Number(n)||0)).toLocaleString('ru-RU')}
const openUsage=new Set();
function renderUsage(){
  const el=$('#usage');if(!el)return;
  const own=VISIBLE.filter(p=>{const c=S.providers[p.id];return isAvail(p.id)||c.used.in+c.used.out>0});
  const mCr=(typeof WAL==='object'&&WAL&&WAL.data)||S.providers.managed.credits;
  const isInf=!!(mCr&&mCr.unlimited);
  const hasSystemWallet=isAvail('managed')||isInf||(!!(mCr&&mCr.enabled)&&Number(mCr.balance)>0);
  const activeTier=typeof getActiveTier==='function'?getActiveTier():'basic';
  const tierHtml=(hasSystemWallet&&!isInf&&typeof tierBadgeHtml==='function')?tierBadgeHtml(activeTier,'sz-sm'):'';
  const walBtn=isAdmin?'':'<button class="manbtn wal-btn" data-act="openwal"><span class="wal-mid"><span class="wal-ic-o">'+ic('wallet',20)+'</span><span>Кошелёк</span>'+tierHtml+'</span><span class="chev">'+ic('next',18)+'</span></button>';
  const ownHtml=own.map(p=>{
    const c=S.providers[p.id],tot=c.used.in+c.used.out;
    const canBal=!!(p.balance&&(c.key||isAdminServerProv(p.id)));
    const balHtml=(p.balance&&c.bal)?'<span class="ul-bal"><em>'+esc(c.bal.text)+'</em></span>':'';
    let limLine='',bar='';
    if(c.limit>0){
      const rem=Math.max(0,c.limit-tot),pc=Math.min(100,rem/c.limit*100);
      limLine='<div class="ul">Остаток по лимиту: <em>'+fmt(rem)+'</em> из '+fmt(c.limit)+' токенов</div>';
      bar='<div class="bar"><i class="'+(pc<15?'low':'')+'" style="width:'+pc.toFixed(1)+'%"></i></div>';
    }
    const modelKeys=Object.keys(c.by||{}).sort((a,b)=>(c.by[b].in+c.by[b].out)-(c.by[a].in+c.by[a].out)).slice(0,4);
    const hasModels=modelKeys.length>0;
    const isOpen=hasModels&&openUsage.has(p.id);
    const modelsHtml=hasModels
      ?'<div class="pvw uc-models-wrap'+(isOpen?' on':'')+'" aria-hidden="'+(!isOpen)+'"><div class="pvx"><div class="uc-models">'+
         modelKeys.map(m=>'<div class="ul sub">'+esc(m)+' — '+fmt(c.by[m].in+c.by[m].out)+'</div>').join('')+
       '</div></div></div>'
      :'';
    return '<div class="uc'+(hasModels?' uc-expandable':'')+(isOpen?' open':'')+'" data-pid="'+p.id+'"'+(hasModels?' role="button" tabindex="0" aria-expanded="'+isOpen+'"':'')+'>'+
      '<div class="uh"><b>'+esc(provName(p.id))+'</b>'+(canBal?'<button class="ib" data-act="bal" aria-label="Обновить баланс">'+ic('refresh',18)+'</button>':'')+'</div>'+
      '<div class="ul ul-stats"><span class="ul-cnt">Вход: <em>'+fmt(c.used.in)+'</em> · Выход: <em>'+fmt(c.used.out)+'</em> · Всего: <em>'+fmt(tot)+'</em></span>'+balHtml+'</div>'+
      limLine+bar+modelsHtml+'</div>';
  }).join('');
  if(!walBtn&&!own.length){setHtml(el,'<div class="uc"><div class="ul">Пока нет данных. Добавьте API ключ ниже.</div></div>');return}
  setHtml(el,walBtn+ownHtml+(own.length?'<p class="hint">Баланс OpenRouter и DeepSeek приходит с сервиса, у остальных считается по лимиту.</p>':''));
}
function renderUsageSafe(){try{renderUsage()}catch(e){}}
function sortModels(all,on){
  return all.filter(m=>on.has(m)).concat(all.filter(m=>!on.has(m)));
}
function reorderModelRows(list,all,on){
  const st=list.scrollTop,byM=new Map();
  list.querySelectorAll('.mrow').forEach(r=>byM.set(r.dataset.m,r));
  const frag=document.createDocumentFragment();
  sortModels(all,on).forEach(m=>{const r=byM.get(m);if(r)frag.appendChild(r)});
  list.appendChild(frag);
  list.scrollTop=st;
}
function modelsHtml(p){
  const all=allModels(p.id),on=new Set(getModels(p.id)),ordered=sortModels(all,on);
  const rows=ordered.map(m=>'<div class="mrow'+(on.has(m)?' on':'')+'" data-act="mtog" data-m="'+esc(m)+'" role="checkbox" aria-checked="'+on.has(m)+'">'+
    '<span class="cb">'+ic('check',14)+'</span><span class="mt">'+esc(m)+'</span>'+
    '<button class="mx" data-act="mdel" data-m="'+esc(m)+'" aria-label="Убрать из списка">'+ic('x',14)+'</button></div>').join('');
  return '<div class="mbox">'+
    '<div class="mtop"><button class="btn mload" data-act="load" aria-label="Загрузить список моделей">'+ic('download',18)+'</button>'+
      '<input data-f="newmodel" placeholder="Своя модель" autocapitalize="off" autocomplete="off" spellcheck="false">'+
      '<button class="btn plus" data-act="madd" aria-label="Добавить модель">'+ic('plus',20)+'</button></div>'+
    (all.length
      ?'<div class="mfilter">'+ic('filter',16)+'<input data-f="mfilter" size="6" placeholder="Фильтр" autocapitalize="off" autocomplete="off" spellcheck="false"></div>'+
       '<div class="mlist">'+rows+'</div>'
      :'<div class="mempty">Список пуст. Нажмите «Модели», чтобы загрузить, или добавьте свою.</div>')+
    '</div>';
}
function provCapsHtml(p){
  if(p.custom||typeof byokCapsFor!=='function')return '';
  const caps=byokCapsFor(p.id);
  if(!caps.length)return '';
  return '<div class="pv-caps">'+caps.map(k=>'<span class="pv-cap">'+esc((typeof CAP_LABELS==='object'&&CAP_LABELS[k])||k)+'</span>').join('')+'</div>';
}
const SEARCH_PROVS=VISIBLE.filter(p=>p.searchOnly);
function searchShortName(p){
  return String(p&&p.name||'').replace(/\s*\(Поиск\)\s*/i,'').trim()||p.id;
}
function searchConnBadgesHtml(){
  const active=SEARCH_PROVS.filter(p=>isAvail(p.id));
  if(!active.length)return '';
  return active.map(p=>'<span class="pv-conn-badge">'+esc(searchShortName(p))+'</span>').join('');
}
function searchGroupBodyHtml(){
  const rows=SEARCH_PROVS.map(p=>{
    const c=S.providers[p.id];
    const on=isAvail(p.id);
    const shortNm=searchShortName(p);
    if(isAdminServerProv(p.id)){
      return '<div class="sp-row" data-spid="'+p.id+'">'+
        '<div class="sp-lbl"><span class="dot'+(on?' on':'')+'"></span><span>'+esc(shortNm)+'</span></div>'+
        '<div class="adm-sec-pill" style="margin:4px 0 0"><i></i><span>Секрет Cloudflare Worker</span></div>'+
      '</div>';
    }
    return '<div class="sp-row" data-spid="'+p.id+'">'+
      '<div class="sp-lbl"><span class="dot'+(on?' on':'')+'"></span><span>'+esc(shortNm)+'</span></div>'+
      '<div class="key-row">'+
        '<div class="inw"><input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-f="key" value="'+esc(c.key)+'" placeholder="Вставьте API-ключ…"><button class="eye" data-act="eye" aria-label="Показать ключ">'+ic('eye',20)+'</button></div>'+
        '<button type="button" class="btn dan sm key-del" data-act="clearkey" aria-label="Удалить ключ '+esc(shortNm)+'">'+ic('minus',18)+'</button>'+
      '</div>'+
    '</div>';
  }).join('');
  return '<div class="pvb"><div class="pv-caps"><span class="pv-cap">Поиск</span></div>'+
    '<div class="sp-list">'+rows+'</div>'+
    '<p class="hint" style="margin:10px 0 0">Вставьте один или несколько ключей — поиск в сети заработает автоматически. При нескольких ключах шлюз сам перебирает их по доступности.</p></div>';
}
/* тело карточки провайдера: поля ключа, адрес, список моделей */
function pvBodyHtml(p){
  const c=S.providers[p.id];
  const capsH=provCapsHtml(p);
  if(isAdminServerProv(p.id)){
    return '<div class="pvb">'+capsH+
      '<div class="adm-sec-pill"><i></i><span>Используется секрет Cloudflare Worker · ключ не хранится в браузере</span></div>'+
      (p.audioOnly?'<p class="hint" style="margin:6px 0 0">Голосовые маршруты STT (Nova-3) и TTS (Flux) подключены через секрет сервера.</p>'
        :(p.searchOnly?'<p class="hint" style="margin:6px 0 0">Поисковый шлюз подключён через секрет сервера.</p>':modelsHtml(p)))+
      '<div class="btns">'+(p.balance?'<button class="btn sm" data-act="bal">Проверить баланс</button>':'')+'<button class="btn ghost sm" data-act="resetu">Сбросить счётчик</button></div></div>';
  }
  if(p.audioOnly){
    return '<div class="pvb">'+capsH+
      '<label>API ключ</label><div class="key-row"><div class="inw"><input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-f="key" value="'+esc(c.key)+'" placeholder="dg_…"><button class="eye" data-act="eye" aria-label="Показать ключ">'+ic('eye',20)+'</button></div>'+
      '<button type="button" class="btn dan sm key-del" data-act="clearkey" aria-label="Очистить ключ">'+ic('minus',18)+'</button></div>'+
      '<p class="hint" style="margin:8px 0 0">Просто вставьте API-ключ — распознавание речи (Nova-3) и озвучка (Flux) подключатся автоматически без настройки URL и параметров.</p></div>';
  }
  if(p.searchOnly){
    return '<div class="pvb">'+capsH+
      '<label>API ключ</label><div class="key-row"><div class="inw"><input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-f="key" value="'+esc(c.key)+'" placeholder="Вставьте API-ключ…"><button class="eye" data-act="eye" aria-label="Показать ключ">'+ic('eye',20)+'</button></div>'+
      '<button type="button" class="btn dan sm key-del" data-act="clearkey" aria-label="Очистить ключ">'+ic('minus',18)+'</button></div>'+
      '<p class="hint" style="margin:8px 0 0">Просто вставьте API-ключ — поиск в сети заработает автоматически без настройки URL. При нескольких ключах шлюз сам перебирает их по доступности.</p></div>';
  }
  return '<div class="pvb">'+capsH+
    (p.custom?'<label>Название (необязательно)</label><input data-f="name" maxlength="40" autocomplete="off" placeholder="Например: Together AI" value="'+esc(c.name||'')+'">':'')+
    '<div class="kl"><div class="kf"><label>API ключ</label><div class="inw"><input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" data-f="key" value="'+esc(c.key)+'" placeholder="'+(p.custom?'если требуется':'sk-…')+'"><button class="eye" data-act="eye" aria-label="Показать ключ">'+ic('eye',20)+'</button></div></div>'+
    '<div class="lf"><label>Лимит</label><input inputmode="numeric" data-f="limit" value="'+(c.limit||'')+'" placeholder="0"></div></div>'+
    '<label>Base URL'+(p.custom?' (обязательно)':' (необязательно)')+'</label><input data-f="base" autocapitalize="off" spellcheck="false" placeholder="'+esc(p.base||'https://example.com/v1')+'" value="'+esc(c.base)+'">'+
    modelsHtml(p)+
    '<div class="btns">'+(p.balance?'<button class="btn sm" data-act="bal">Проверить баланс</button>':'')+'<button class="btn ghost sm" data-act="resetu">Сбросить счётчик</button><button class="btn dan sm" data-act="clearkey" aria-label="Очистить поля ключа" style="margin-left:auto;padding:0;width:36px;height:36px;display:grid;place-items:center">'+ic('minus',18)+'</button></div></div>';
}
function syncSearchCardHead(pv){
  if(!pv)return;
  const anyOn=SEARCH_PROVS.some(p=>isAvail(p.id));
  const dot=pv.querySelector(':scope > .pvh > .dot');
  if(dot)dot.classList.toggle('on',anyOn);
  const bd=pv.querySelector(':scope > .pvh > .pv-conn-badges');
  if(bd)bd.innerHTML=searchConnBadgesHtml();
}
function renderProvs(){
  const el=$('#provs');if(!el)return;
  let searchInserted=false;
  const out=[];
  VISIBLE.forEach(p=>{
    if(p.searchOnly){
      if(searchInserted)return;
      searchInserted=true;
      const open=openProv.has('_search');
      const anyOn=SEARCH_PROVS.some(sp=>isAvail(sp.id));
      out.push('<div class="pv'+(open?' open':'')+'" data-pv="_search">'+
        '<button class="pvh" data-act="tog" aria-expanded="'+open+'">'+
          '<span class="dot'+(anyOn?' on':'')+'"></span>'+
          '<span class="pvn">Поиск в сети</span>'+
          '<span class="pv-conn-badges">'+searchConnBadgesHtml()+'</span>'+
          '<span class="chev">'+ic('chev',18)+'</span>'+
        '</button>'+
        (open?'<div class="pvw on"><div class="pvx">'+searchGroupBodyHtml()+'</div></div>':'')+
      '</div>');
      return;
    }
    const open=openProv.has(p.id);
    out.push('<div class="pv'+(open?' open':'')+'" data-pv="'+p.id+'"><button class="pvh" data-act="tog" aria-expanded="'+open+'"><span class="dot'+(isAvail(p.id)?' on':'')+'"></span><span class="pvn">'+esc(provName(p.id))+'</span><span class="chev">'+ic('chev',18)+'</span></button>'+
    (open?'<div class="pvw on"><div class="pvx">'+pvBodyHtml(p)+'</div></div>':'')+'</div>');
  });
  el.innerHTML=out.join('');
}
/* обновляет содержимое одной раскрытой карточки на месте: без перерисовки всего списка и без потери прокрутки */
function pvRefresh(pid){
  if(pid==='_search'||(PROV[pid]&&PROV[pid].searchOnly)){
    const spv=document.querySelector('#provs [data-pv="_search"]');
    if(!spv){renderProvs();return}
    syncSearchCardHead(spv);
    const x=spv.querySelector(':scope > .pvw > .pvx');
    if(x&&openProv.has('_search'))x.innerHTML=searchGroupBodyHtml();
    return;
  }
  const pv=document.querySelector('#provs [data-pv="'+pid+'"]');
  if(!pv){renderProvs();return}
  const hd=pv.querySelector('.pvn');if(hd)hd.textContent=provName(pid);
  const dot=pv.querySelector('.dot');if(dot)dot.classList.toggle('on',isAvail(pid));
  const x=pv.querySelector(':scope > .pvw > .pvx');
  if(x&&openProv.has(pid))x.innerHTML=pvBodyHtml(PROV[pid]);
}
/* плавное раскрытие / сворачивание: меняем только эту карточку, высота анимируется через grid 0fr → 1fr */
function pvToggle(pv,pid){
  const hd=pv.querySelector(':scope > .pvh');
  let w=pv.querySelector(':scope > .pvw');
  if(openProv.has(pid)){
    openProv.delete(pid);
    pv.classList.remove('open');if(hd)hd.setAttribute('aria-expanded','false');
    if(w){
      w.classList.remove('on');
      const kill=()=>{if(!openProv.has(pid)&&w.parentNode)w.remove()};
      w.addEventListener('transitionend',e=>{if(e.target===w&&e.propertyName==='grid-template-rows')kill()},{once:false});
      setTimeout(kill,520);   // запасной вариант, если transitionend не придёт (экономия заряда, скрытая вкладка)
    }
    return;
  }
  openProv.add(pid);
  pv.classList.add('open');if(hd)hd.setAttribute('aria-expanded','true');
  if(!w){
    w=document.createElement('div');w.className='pvw';
    w.innerHTML='<div class="pvx">'+(pid==='_search'?searchGroupBodyHtml():pvBodyHtml(PROV[pid]))+'</div>';
    pv.appendChild(w);
  }
  void w.offsetHeight;   // фиксируем начальное состояние (0fr), иначе переход не запустится
  requestAnimationFrame(()=>{if(openProv.has(pid))w.classList.add('on')});
  /* если карточка раскрылась у нижнего края экрана — мягко подводим её в зону видимости */
  setTimeout(()=>{
    const sc=$('#manBody');if(!sc||!openProv.has(pid))return;
    const r=pv.getBoundingClientRect(),sr=sc.getBoundingClientRect();
    if(r.bottom>sr.bottom-8){
      const to=Math.min(sc.scrollTop+(r.bottom-sr.bottom)+20,sc.scrollTop+Math.max(0,r.top-sr.top-70));
      if(to>sc.scrollTop)sc.scrollTo({top:to,behavior:'smooth'});
    }
  },120);
}
function updModelCount(pv,pid){
  const el=pv.querySelector('.mcnt');
  if(el)el.innerHTML='выбрано <b>'+getModels(pid).length+'</b> из '+allModels(pid).length;
}
function addModel(pv,pid){
  const ni=pv.querySelector('[data-f="newmodel"]'),v=ni?ni.value.trim():'';
  if(!v)return;
  const c=S.providers[pid],all=allModels(pid).slice(),en=new Set(getModels(pid));
  if(all.indexOf(v)<0)all.push(v);
  en.add(v);
  c.models=all;c.enabled=all.filter(x=>en.has(x));
  save();pvRefresh(pid);toast('Модель добавлена');
}
const onSet=(ev,fn)=>[$('#setBody'),$('#manBody')].forEach(h=>h.addEventListener(ev,fn));
onSet('input',e=>{
  const t=e.target;
  if(t.dataset.g){
    if(t.dataset.g==='maxTokens')S.maxTokens=Math.max(0,parseInt(t.value)||4096);else S[t.dataset.g]=t.value;
    save();return;
  }
  const sp=t.closest('[data-spid]');
  const pv=t.closest('[data-pv]');if(!pv||!t.dataset.f)return;
  const pid=sp?sp.dataset.spid:pv.dataset.pv;
  const c=S.providers[pid],f=t.dataset.f;
  if(!c)return;
  if(f==='mfilter'){
    t.size=Math.max(6,t.value.length+1);
    const q=t.value.trim().toLowerCase();
    pv.querySelectorAll('.mrow').forEach(r=>{r.hidden=!!q&&r.dataset.m.toLowerCase().indexOf(q)<0});
    return;
  }
  if(f==='newmodel')return;
  if(f==='key'){c.key=t.value.trim();return}
  else if(f==='base')c.base=t.value.trim();
  else if(f==='name'){c.name=t.value.trim().slice(0,40);const hn=pv.querySelector('.pvn');if(hn)hn.textContent=provName(pid)}
  else if(f==='limit')c.limit=Math.max(0,parseInt(t.value)||0);
  save();
  if(sp){const sd=sp.querySelector('.dot');if(sd)sd.classList.toggle('on',isAvail(pid));syncSearchCardHead(pv)}
  else{const d=pv.querySelector('.dot');if(d)d.classList.toggle('on',isAvail(pid))}
  renderUsage();
});
onSet('keydown',e=>{
  if(e.key!=='Enter')return;
  const t=e.target;
  if(t.dataset&&t.dataset.f==='newmodel'){e.preventDefault();const pv=t.closest('[data-pv]');if(pv)addModel(pv,pv.dataset.pv)}
});
onSet('change',e=>{
  const t=e.target;
  if(t.dataset&&t.dataset.byokr){
    S.byokRouting=normByokRouting(S.byokRouting);
    S.byokRouting[t.dataset.byokr]=t.value;
    save();
    hap();
    return;
  }
  if(t.dataset.f!=='key')return;
  const sp=t.closest('[data-spid]');
  const pv=t.closest('[data-pv]');if(!pv)return;
  const pid=sp?sp.dataset.spid:pv.dataset.pv,key=t.value.trim();
  if(!S.providers[pid])return;
  S.providers[pid].key=key;
  saveCloudKey(pid,key);
  if(sp){const sd=sp.querySelector('.dot');if(sd)sd.classList.toggle('on',isAvail(pid));syncSearchCardHead(pv)}
  else{const d=pv.querySelector('.dot');if(d)d.classList.toggle('on',isAvail(pid))}
  renderUsage();
  renderByokRoutingSafe();
});
onSet('click',async e=>{
  const b=e.target.closest('[data-act]');
  if(!b){
    const uc=e.target.closest('#usage .uc.uc-expandable[data-pid]');
    if(uc){
      const upid=uc.dataset.pid;
      const open=!openUsage.has(upid);
      if(open)openUsage.add(upid);else openUsage.delete(upid);
      uc.classList.toggle('open',open);
      uc.setAttribute('aria-expanded',String(open));
      const wrap=uc.querySelector('.uc-models-wrap');
      if(wrap){wrap.classList.toggle('on',open);wrap.setAttribute('aria-hidden',String(!open))}
      hap('light');
    }
    return;
  }
  const a=b.dataset.act,sp=b.closest('[data-spid]'),pv=b.closest('[data-pv]'),pu=b.closest('[data-pid]');
  const pid=sp?sp.dataset.spid:(pv?pv.dataset.pv:(pu?pu.dataset.pid:''));
  if(a==='general'){toggleSettingsGeneral(b)}
  else if(a==='byokrtog'){
    toggleByokRouting(b);
    hap();
  }
  else if(a==='tog'){if(pv)pvToggle(pv,pv.dataset.pv)}
  else if(a==='eye'){const i=b.parentElement.querySelector('input');i.type=i.type==='password'?'text':'password'}
  else if(a==='load'){b.disabled=true;b.innerHTML=ic('refresh',18);b.classList.add('spin');await loadModels(pid);pvRefresh(pid)}
  else if(a==='mtog'){
    const m=b.dataset.m,all=allModels(pid),set=new Set(getModels(pid)),c=S.providers[pid];
    if(set.has(m))set.delete(m);else set.add(m);
    c.enabled=all.filter(x=>set.has(x));save();
    b.classList.toggle('on',set.has(m));b.setAttribute('aria-checked',String(set.has(m)));
    const list=pv&&pv.querySelector('.mlist');
    if(list)reorderModelRows(list,all,set);
    updModelCount(pv,pid);hap();
  }
  else if(a==='mdel'){
    const m=b.dataset.m,c=S.providers[pid],set=new Set(getModels(pid));
    c.models=allModels(pid).filter(x=>x!==m);set.delete(m);
    c.enabled=c.models.filter(x=>set.has(x));save();
    const row=b.closest('.mrow');if(row)row.remove();
    updModelCount(pv,pid);
  }
  else if(a==='madd'){addModel(pv,pid)}
  else if(a==='openupd'){openUpd()}
  else if(a==='openwal'){openWallet()}
  else if(a==='openwalhist'){openWallet(true)}
  else if(a==='openfb'){openFeedback()}
  else if(a==='reqcode'){openCodeRequest()}
  else if(a==='openmanual'){openManual()}
  else if(a==='openmem'){openMemory()}
  else if(a==='bal'){fetchBal(pid,false,b)}
  else if(a==='crref'){b.disabled=true;syncManaged().then(()=>{save();renderUsageSafe();toast('Баланс обновлён')}).catch(err=>showError(err,{where:'cloud',title:'Не удалось обновить баланс',noNav:true})).finally(()=>{b.disabled=false})}
  else if(a==='setredeem'){
    const i=$('#setCode'),v=i?i.value.trim():'';
    if(!v){infoBox('Вставьте код','Скопируйте код быстрой настройки или ссылку, которую вам прислали, и вставьте в поле.');return}
    b.disabled=true;
    try{if(await redeemCode(v)){toast('Готово! Системное подключение обновлено');renderSettings()}}
    catch(err){showError(err,{where:'cloud',title:'Не удалось применить код',noNav:true})}
    b.disabled=false;
  }
  else if(a==='resetmanaged'){await resetManagedConn(b)}
  else if(a==='clearkey'){
    const ok=await dialog({title:'Очистить поля?',text:'Удалятся ключ и Base URL, лимит сбросится.',ok:'Очистить',danger:true});
    if(!ok)return;
    const c=S.providers[pid];
    c.key='';c.base='';c.limit=0;delete c.models;delete c.enabled;if(PROV[pid].custom)c.name='';
    delete c.bal;
    clearWebCaps(pid);save();saveCloudKey(pid,'');pvRefresh(pid);renderUsage();
  }
  else if(a==='resetu'){S.providers[pid].used={in:0,out:0};S.providers[pid].by={};save();renderUsage();toast('Счётчик сброшен')}
  else if(a==='resetall'){const ok=await dialog({title:'Сбросить все счётчики?',ok:'Сбросить'});if(ok){PROVIDERS.forEach(p=>{S.providers[p.id].used={in:0,out:0};S.providers[p.id].by={}});save();renderUsage()}}
  else if(a==='clearchats'){const ok=await dialog({title:'Удалить все чаты?',text:'Это действие нельзя отменить.',ok:'Удалить',danger:true});if(ok){stopGen();const ids=S.chats.map(c=>c.id);S.chats.forEach(c=>fileDel(chatFileIds(c)));S.chats=[];save();if(typeof syncClearChats==='function')syncClearChats(ids);newChat();toast('Чаты удалены')}}
});

async function fetchBal(pid,silent,btn){
  const p=PROV[pid],c=S.providers[pid];
  if(!p||!p.balance||!c)return;
  const adminSec=isAdminServerProv(pid);
  if(!adminSec&&!c.key)return;
  if(btn)btn.classList.add('spin');
  try{
    let text='';
    if(adminSec){
      const r=await managedFetch('balance','',undefined,undefined,'',pid);
      if(!r.ok)throw await apiErr(r);
      const j=await r.json();
      text=j&&j.text?String(j.text):'—';
    }else{
      const base=(c.base||p.base).replace(/\/+$/,''),H={Authorization:'Bearer '+c.key};
      if(p.balance==='deepseek'){
        const r=await fetch(base+'/user/balance',{headers:H});
        if(!r.ok)throw await apiErr(r);
        const j=await r.json();
        text=(j.balance_infos||[]).map(b=>b.total_balance+' '+b.currency).join(' · ')||'—';
      }else{
        let r=await fetch(base+'/credits',{headers:H});
        if(r.ok){const d=(await r.json()).data;text='$'+(d.total_credits-d.total_usage).toFixed(2)}
        else{r=await fetch(base+'/key',{headers:H});if(!r.ok)throw await apiErr(r);const j=await r.json();
          const d=j.data;text=d.limit_remaining!=null?'$'+Number(d.limit_remaining).toFixed(2):'потрачено $'+Number(d.usage).toFixed(2)}
      }
    }
    c.bal={text:text,t:Date.now()};save();
    if(!silent)toast('Баланс '+p.name+': '+text);
  }catch(e){
    delete c.bal;
    if(!silent)showError(e,{where:'models',provider:p.name,title:'Не удалось проверить баланс',noNav:true});
  }finally{
    if(btn)btn.classList.remove('spin');
  }
  renderUsage();
}
async function loadModels(pid){
  const p=provOf(pid),c=S.providers[pid],mg=pid==='managed',useProxy=mg||isAdminServerProv(pid),proxyProv=mg?'':pid;
  if(!isAvail(pid)){infoBox('Сначала подключите сервис',p.custom?'Укажите адрес сервиса (Base URL), а затем загрузите список моделей.':'Вставьте API-ключ, а затем загрузите список моделей.');return}
  const base=useProxy?'':(c.base||p.base).replace(/\/+$/,'');
  try{
    let list=[];
    if(useProxy){
      const r=await managedFetch('models','',undefined,undefined,'',proxyProv);
      if(!r.ok)throw await apiErr(r);const j=await r.json();
      list=p.type==='gemini'
        ?(j.models||[]).filter(m=>(m.supportedGenerationMethods||[]).indexOf('generateContent')>=0).map(m=>m.name.replace(/^models\//,''))
        :(j.data||[]).map(m=>m.id);
    }else if(p.type==='oai'){
      const r=await fetch(base+'/models',{headers:c.key?{Authorization:'Bearer '+c.key}:{}});
      if(!r.ok)throw await apiErr(r);const j=await r.json();list=(j.data||[]).map(m=>m.id);
    }else if(p.type==='anthropic'){
      const r=await fetch(base+'/v1/models?limit=100',{headers:{'x-api-key':c.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'}});
      if(!r.ok)throw await apiErr(r);const j=await r.json();list=(j.data||[]).map(m=>m.id);
    }else{
      const r=await fetch(base+'/models?pageSize=200&key='+encodeURIComponent(c.key));
      if(!r.ok)throw await apiErr(r);const j=await r.json();
      list=(j.models||[]).filter(m=>(m.supportedGenerationMethods||[]).indexOf('generateContent')>=0).map(m=>m.name.replace(/^models\//,''));
    }
    list=Array.from(new Set(list.filter(Boolean))).sort();
    if(!list.length){infoBox('Список моделей пуст','Сервис не вернул ни одной модели. Проверьте ключ и адрес сервиса или добавьте модель вручную кнопкой «+».');return}
    // что было отмечено до загрузки, остаётся отмеченным; остальное пользователь отмечает галочками
    const prev=new Set(getModels(pid));
    const extra=Array.from(prev).filter(m=>list.indexOf(m)<0);
    c.models=list.concat(extra).sort();
    c.enabled=c.models.filter(m=>prev.has(m));
    clearWebCaps(pid);
    openProv.add(pid);save();
    toast('Загружено моделей: '+list.length+'. Отметьте нужные галочками');
  }catch(e){showError(e,{where:'models',provider:provName(pid),title:'Не удалось загрузить список моделей',noNav:true})}
}


/* ---------- Кошелёк VEYRA Credits и пополнение (Этапы 4 и 5) ---------- */
const WAL={
  data:null,loading:false,scrollHist:false,ts:0,inflight:null,
  openTier:'pro',
  tierTokens:{basic:TIER_DEFAULT_TOKENS,pro:TIER_DEFAULT_TOKENS,ultra:TIER_DEFAULT_TOKENS}
};
const HIDDEN_USER_TX=new Set(['admin_debit','admin_tier','admin_unlimited','admin_limited']);
const TX_LBL={
  grant:'Промокод / бонус',
  purchase:'Покупка (Telegram Stars)',
  admin_grant:'Начисление админом',
  admin_debit:'Списание админом',
  admin_tier:'Смена тарифа',
  admin_unlimited:'Тариф Бесконечность (∞)',
  admin_limited:'Снятие безлимита',
  spend:'Запрос к ИИ'
};
function txModelDisplay(raw){
  const s=String(raw||'').trim();
  if(!s)return '';
  if(/(?:^|\/)free$|:free(?:\b|$)|\(free\)/i.test(s))return 'Lite Model';
  return s.split('/').pop()||s;
}
function txDesc(tx){
  let meta={};try{meta=JSON.parse(tx.meta||'{}')||{}}catch(e){}
  if(tx.type==='spend'){
    const m=meta.model?txModelDisplay(meta.model):'Модель';
    const io=(meta.in||meta.out)?(' · '+fmt(meta.in||0)+' / '+fmt(meta.out||0)+' ток.'):'';
    return {t:m,s:fbDate(tx.created_at)+io};
  }
  if(tx.type==='purchase'){
    const tObj=meta.tier?TIERS.find(x=>x.id===normPaidTier(meta.tier)):null;
    const tPart=tObj?(' · '+tObj.title):'';
    return {t:TX_LBL[tx.type]+tPart+(meta.stars?' ('+meta.stars+' ★)':''),s:fbDate(tx.created_at)};
  }
  if(tx.type==='admin_tier'){
    const tLbl=meta.tier?tierLabel(meta.tier):'';
    return {t:'Тариф'+(tLbl?' → '+tLbl:''),s:fbDate(tx.created_at)+(meta.reason?' · '+meta.reason:'')};
  }
  if(tx.type==='grant'&&meta.code){
    return {t:'Промокод '+meta.code,s:fbDate(tx.created_at)};
  }
  return {t:TX_LBL[tx.type]||tx.type,s:fbDate(tx.created_at)+(meta.reason?' · '+meta.reason:'')};
}
function toggleTxGroup(btn){
  const grp=btn&&btn.closest('.tx-grp');if(!grp)return;
  const open=!grp.classList.contains('open');
  grp.classList.toggle('open',open);
  btn.setAttribute('aria-expanded',String(open));
  const det=grp.querySelector('.tx-gd');
  if(det)det.hidden=!open;
  hap();
}
function isAuxTxModel(m){
  const s=String(m||'').trim();
  return !s||/^(Погода \(Open-Meteo\)|Веб-поиск|Голосовой ассистент|open-meteo)$/i.test(s);
}
function txDayKey(ts){
  const d=new Date(Number(ts)||0);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function txDayLabel(ts){
  if(!ts)return '';
  const d=new Date(Number(ts));
  const now=new Date();
  const sameYr=d.getFullYear()===now.getFullYear();
  return d.toLocaleDateString('ru-RU',sameYr?{day:'2-digit',month:'short'}:{day:'2-digit',month:'short',year:'2-digit'});
}
function extractTxOps(it){
  const ops=[];
  const m=it.meta||{};
  if(Array.isArray(m.ops)&&m.ops.length){
    let costSum=0,hasLlm=false;
    m.ops.forEach(o=>{
      if(!o||!o.op)return;
      const opName=String(o.op);
      const lbl=String(o.label||opName);
      const mdl=o.model?txModelDisplay(o.model):'';
      const c=Math.max(0,Number(o.cost)||0);
      costSum+=c;
      if(opName==='llm')hasLlm=true;
      ops.push({
        op:opName,
        label:lbl,
        model:mdl,
        inTok:Math.max(0,Number(o.in)||0),
        outTok:Math.max(0,Number(o.out)||0),
        cost:c,
        count:1
      });
    });
    // Для старых голосовых записей (до CAS-блокировки), где LLM-часть потерялась при параллельной записи STT/TTS
    const rem=it.amt-costSum;
    if(rem>0&&!hasLlm){
      const llmLbl=m.slot?('LLM · slot:'+m.slot):'LLM';
      const llmMdl=!isAuxTxModel(m.model)?txModelDisplay(m.model):'';
      ops.push({op:'llm',label:llmLbl,model:llmMdl,inTok:it.inTok,outTok:it.outTok,cost:rem,count:1});
    }
    return ops;
  }
  const kind=String(m.kind||'');
  if(kind==='web_search'){
    const isW=m.aux==='open-meteo'||m.provider==='open-meteo'||/open-meteo|погода/i.test(String(m.model||''));
    const src=m.aux||m.provider||'';
    ops.push({op:isW?'weather':'web_search',label:isW?'Погода (Open-Meteo)':'Поиск в интернете',model:src,inTok:0,outTok:0,cost:it.amt,count:1});
    return ops;
  }
  if(kind==='image_generation'||kind==='image_edit'){
    const im=m.model?txModelDisplay(m.model):'';
    ops.push({op:kind,label:kind==='image_edit'?'Редактирование изображения':'Генерация изображения',model:im,inTok:0,outTok:0,cost:it.amt,count:1});
    return ops;
  }
  if(m.decision_model){
    ops.push({op:'decisions',label:'Decisions',model:txModelDisplay(m.decision_model),inTok:0,outTok:0,cost:Math.max(0,Number(m.decisions_credits)||0),count:1});
  }
  const sttC=Math.max(0,Number(m.voice_stt)||0);
  const ttsC=Math.max(0,Number(m.voice_tts)||0);
  const decC=Math.max(0,Number(m.decisions_credits)||0);
  const llmC=Math.max(0,Number(m.llm_credits)||(it.amt-sttC-ttsC-decC));
  if(it.inTok||it.outTok||llmC>0){
    const llmLbl=m.slot?('LLM · slot:'+m.slot):'LLM';
    const llmMdl=!isAuxTxModel(m.model)?txModelDisplay(m.model):'';
    ops.push({op:'llm',label:llmLbl,model:llmMdl,inTok:it.inTok,outTok:it.outTok,cost:llmC,count:1});
  }
  if(sttC>0){
    const sm=m.stt_model?txModelDisplay(m.stt_model):'';
    ops.push({op:'stt',label:'STT (голос)',model:sm,inTok:0,outTok:0,cost:sttC,count:1});
  }
  if(ttsC>0){
    const tm=m.tts_model?txModelDisplay(m.tts_model):'';
    ops.push({op:'tts',label:'TTS (озвучка)',model:tm,inTok:0,outTok:0,cost:ttsC,count:1});
  }
  return ops;
}
function renderTxList(list,opts){
  const adminDel=!!(opts&&opts.adminDelete);
  const src=Array.isArray(list)
    ?(adminDel?list:list.filter(tx=>tx&&!HIDDEN_USER_TX.has(tx.type)&&!(tx.type==='admin_grant'&&Number(tx.amount)<0)))
    :[];
  if(!src.length)return '<div class="hint" style="text-align:center;padding:18px 8px">Операций пока нет.</div>';
  const chatTitleMap=new Map();
  if(typeof S==='object'&&S&&Array.isArray(S.chats)){
    S.chats.forEach(c=>{if(c&&c.id&&c.title)chatTitleMap.set(String(c.id),String(c.title))});
  }
  const rows=[],groups=new Map();
  src.forEach(tx=>{
    if(tx.type==='spend'){
      let meta={};try{meta=JSON.parse(tx.meta||'{}')||{}}catch(e){}
      const cid=typeof meta.chat_id==='string'?meta.chat_id.trim():'';
      const slotM=meta.slot_model||meta.initial_model||meta.target_model||'';
      const rawM=slotM||(!isAuxTxModel(meta.model)?meta.model:'')||meta.model||'Модель';
      const dispM=txModelDisplay(rawM)||'Модель';
      const gKey=cid?('chat:'+cid):('mdl:'+dispM);
      const chatLbl=cid?(chatTitleMap.get(cid)||(meta.chat_title&&meta.chat_title!=='Новый чат'?String(meta.chat_title):'')||dispM):dispM;
      let g=groups.get(gKey);
      if(!g){
        g={kind:'group',key:gKey,name:chatLbl,slot:meta.slot||'',credits:0,inTok:0,outTok:0,count:0,ts:Number(tx.created_at)||0,ids:[],days:new Map()};
        groups.set(gKey,g);
        rows.push(g);
      }else if(cid&&g.name===dispM&&chatLbl&&chatLbl!==dispM){
        g.name=chatLbl;
      }
      if(!g.slot&&meta.slot)g.slot=String(meta.slot);
      const amt=Math.abs(Number(tx.amount)||0);
      const inT=Number(meta.in)||0,outT=Number(meta.out)||0;
      const vCr=(Number(meta.voice_stt)||0)+(Number(meta.voice_tts)||0);
      const tTs=Number(tx.created_at)||0;
      g.credits+=amt;g.inTok+=inT;g.outTok+=outT;g.count++;
      if(tTs>g.ts)g.ts=tTs;
      if(tx.id)g.ids.push(tx.id);

      const dKey=txDayKey(tTs);
      let day=g.days.get(dKey);
      if(!day){
        day={key:dKey,ts:tTs,amt:0,count:0,bal:tx.balance_after,balTs:tTs,opsMap:new Map(),opsOrder:[]};
        g.days.set(dKey,day);
      }
      day.amt+=amt;
      day.count++;
      if(tTs>=day.balTs){day.balTs=tTs;day.bal=tx.balance_after}
      if(tTs>day.ts)day.ts=tTs;

      const it={id:tx.id,amt:amt,inTok:inT,outTok:outT,vCr:vCr,free:!!meta.free,bal:tx.balance_after,ts:tx.created_at,meta:meta};
      extractTxOps(it).forEach(op=>{
        const ok=op.op+'|'+op.label+'|'+op.model;
        let acc=day.opsMap.get(ok);
        if(!acc){
          acc={op:op.op,label:op.label,model:op.model,inTok:0,outTok:0,cost:0,count:0};
          day.opsMap.set(ok,acc);
          day.opsOrder.push(acc);
        }
        acc.inTok+=op.inTok;
        acc.outTok+=op.outTok;
        acc.cost+=op.cost;
        acc.count+=op.count;
      });
    }else{
      rows.push({kind:'tx',tx:tx,ts:Number(tx.created_at)||0});
    }
  });
  rows.sort((a,b)=>b.ts-a.ts);
  const wrapSwipe=(inner,txId)=>{
    if(!adminDel||!txId)return inner;
    return '<div class="tx-swipe" data-txid="'+esc(txId)+'">'+
      '<div class="tx-back">'+
        '<button type="button" class="tx-delact" data-ua="deltx" data-txid="'+esc(txId)+'" aria-label="Удалить запись">'+ic('minus',18)+'</button>'+
      '</div>'+
      inner+
    '</div>';
  };
  const wrapGroupSwipe=(inner,ids,name)=>{
    if(!adminDel||!ids.length)return inner;
    const joined=ids.join(',');
    return '<div class="tx-swipe grp" data-txids="'+esc(joined)+'">'+
      '<div class="tx-back">'+
        '<button type="button" class="tx-delact" data-ua="deltxgrp" data-txids="'+esc(joined)+'" data-nm="'+esc(name)+'" aria-label="Удалить блок операций">'+ic('minus',18)+'</button>'+
      '</div>'+
      inner+
    '</div>';
  };
  return '<div class="tx-list">'+rows.map(r=>{
    if(r.kind==='group'){
      const totTok=r.inTok+r.outTok;
      const dayList=Array.from(r.days.values()).sort((a,b)=>b.ts-a.ts);
      const sub=[dayList.length>1?(dayList.length+' дн.'):'',r.count+' запр.',totTok?(fmt(totTok)+' ток.'):''].filter(Boolean).join(' · ');
      const det=dayList.map(day=>{
        const balTxt=Number(day.bal)<0?'∞':fmtCr(day.bal);
        const dtLbl=day.count>1
          ?(txDayLabel(day.ts)+' · '+day.count+' запр.')
          :fbDate(day.ts);
        const opsHtml=day.opsOrder.length
          ?('<div class="tx-ops">'+day.opsOrder.map(o=>{
            const parts=[];
            if(o.inTok||o.outTok)parts.push(fmt(o.inTok)+'/'+fmt(o.outTok)+' ток.');
            if(o.model&&o.model!==o.label)parts.push(o.model);
            const cnt=o.count>1?(' ×'+o.count):'';
            const title=o.label+cnt+(parts.length?' · '+parts.join(' · '):'');
            const val=o.cost>0?('−'+fmtCr(o.cost)):'';
            return '<div class="tx-op"><span>'+esc(title)+'</span>'+(val?'<span class="tx-op-v">'+esc(val)+'</span>':'')+'</div>';
          }).join('')+'</div>')
          :'';
        return '<div class="tx-sub"><div class="tx-sub-top"><span class="tx-sub-dt">'+esc(dtLbl)+'</span>'+
          '<span class="tx-sub-sum"><b>−'+fmtCr(day.amt)+'</b><small>ост. '+balTxt+'</small></span></div>'+opsHtml+'</div>';
      }).join('');
      const grpHtml='<div class="tx-grp" data-gkey="'+esc(r.key)+'">'+
        '<button class="tx-gh" data-txg aria-expanded="false">'+
          '<div class="tx-l"><b>'+esc(r.name)+'</b><small>'+esc(sub)+'</small></div>'+
          '<div class="tx-r"><b class="neg">−'+fmtCr(r.credits)+'</b><small>всего</small></div>'+
          '<span class="tx-chev">'+ic('chev',16)+'</span>'+
        '</button>'+
        '<div class="tx-gd" hidden>'+det+'</div>'+
      '</div>';
      return wrapGroupSwipe(grpHtml,r.ids,r.name);
    }
    const tx=r.tx,d=txDesc(tx),amt=Number(tx.amount)||0,pos=amt>=0;
    const balTxt=Number(tx.balance_after)<0?'∞':fmtCr(tx.balance_after);
    let inner='';
    if(tx.type==='admin_tier'){
      let meta={};try{meta=JSON.parse(tx.meta||'{}')||{}}catch(e){}
      const tk=normTier(meta.tier||'basic');
      inner='<div class="tx"><div class="tx-l"><b>'+esc(d.t)+'</b><small>'+esc(d.s)+'</small></div>'+
        '<div class="tx-r">'+tierBadgeHtml(tk,'sz-xs')+'<small>Остаток: '+balTxt+'</small></div></div>';
    }else if(tx.type==='admin_unlimited'){
      inner='<div class="tx"><div class="tx-l"><b>'+esc(d.t)+'</b><small>'+esc(d.s)+'</small></div>'+
        '<div class="tx-r"><b class="pos" style="font-size:19px;line-height:1">∞</b><small>Без ограничений</small></div></div>';
    }else if(tx.type==='admin_limited'){
      inner='<div class="tx"><div class="tx-l"><b>'+esc(d.t)+'</b><small>'+esc(d.s)+'</small></div>'+
        '<div class="tx-r"><b class="neg">Лимит</b><small>Остаток: '+balTxt+'</small></div></div>';
    }else{
      inner='<div class="tx"><div class="tx-l"><b>'+esc(d.t)+'</b><small>'+esc(d.s)+'</small></div>'+
        '<div class="tx-r"><b class="'+(pos?'pos':'neg')+'">'+(pos?'+':'−')+fmtCr(Math.abs(amt))+'</b>'+
        '<small>Остаток: '+balTxt+'</small></div></div>';
    }
    return wrapSwipe(inner,tx.id,false);
  }).join('')+'</div>';
}
async function resetManagedConn(btn){
  if(!isAvail('managed'))return;
  const ok=await dialog({title:'Сбросить системный ключ?',text:'Скрытое системное подключение ('+provName('managed')+') будет удалено из вашего аккаунта, а его счётчик токенов обнулится.',ok:'Сбросить',danger:true});
  if(!ok)return;
  if(btn)btn.disabled=true;
  try{
    await cloudJson('DELETE','/managed');
    const c=S.providers.managed;
    c.meta=null;c.key='';c.base='';c.name='';c.limit=0;
    c.used={in:0,out:0};c.by={};delete c.models;delete c.enabled;delete c.bal;
    clearWebCaps('managed');
    if(S.lastModel&&S.lastModel.indexOf('managed|')===0)S.lastModel='';
    const av=avail();
    if(cur&&(!cur.model||!av.includes(cur.model)))cur.model=av.includes(S.lastModel)?S.lastModel:(av[0]||'');
    try{const stored=JSON.parse(JSON.stringify(S));PROVIDERS.forEach(p=>{if(stored.providers[p.id])stored.providers[p.id].key=''});localStorage.setItem(KEY,JSON.stringify(stored))}catch(e){}
    save();renderTop();renderSettings();syncDrawerWal();
    if($('#wallet')&&$('#wallet').classList.contains('open'))await loadWallet(true);
    hap('medium');toast('Системное подключение сброшено');
  }catch(err){
    if(btn)btn.disabled=false;
    showError(err,{where:'cloud',title:'Не удалось сбросить системный ключ',noNav:true});
  }
}
function renderTierAccordion(preview){
  const openTier=normPaidTier(WAL.openTier||'pro');
  const minLbl=typeof fmtShortTok==='function'?fmtShortTok(TIER_MIN_TOKENS):'200 тыс.';
  const maxLbl=typeof fmtShortTok==='function'?fmtShortTok(TIER_MAX_TOKENS):'5 млн';
  return '<div class="tier-list'+(preview?' preview':'')+'">'+TIERS.map(t=>{
    const isOpen=t.id===openTier;
    const tok=WAL.tierTokens[t.id]||TIER_DEFAULT_TOKENS;
    const offer=calcTierOffer(t.id,tok);
    const span=TIER_MAX_TOKENS-TIER_MIN_TOKENS;
    const pct=(span>0?((offer.tokens-TIER_MIN_TOKENS)/span*100):0).toFixed(2);
    return '<div class="tier-card tier-card-'+t.id+(isOpen?' open':'')+'" data-tier-card="'+t.id+'">'+
      '<button type="button" class="tier-hd" data-w="tier" data-tier="'+t.id+'" aria-expanded="'+(isOpen?'true':'false')+'">'+
        '<div class="tier-hd-l">'+
          '<div class="tier-name-row">'+
            tierBadgeHtml(t.id,'sz-card')+
            (t.badge?'<span class="tier-pop-badge">'+esc(t.badge)+'</span>':'')+
          '</div>'+
          '<div class="tier-desc">'+esc(t.desc)+'</div>'+
        '</div>'+
        '<div class="tier-min"><span>от '+t.minStars+'</span>'+STAR_SVG+'</div>'+
      '</button>'+
      '<div class="tier-body-wrap"><div class="tier-body">'+
        '<div class="tier-top-row">'+
          '<div class="tier-tok-wrap">'+
            '<span class="tier-tok" data-tiertok="'+t.id+'">'+fmtCr(offer.tokens)+' токенов</span>'+
            '<span class="tier-disc" data-tierdisc="'+t.id+'"'+(offer.discLabel?'':' hidden')+'>'+esc(offer.discLabel)+'</span>'+
          '</div>'+
          '<div class="tier-price"><span data-tierstars="'+t.id+'">'+fmtCr(offer.stars)+'</span>'+STAR_SVG+'</div>'+
        '</div>'+
        '<div class="tier-slider-wrap">'+
          '<input type="range" class="tier-range" data-tier-range="'+t.id+'" min="'+TIER_MIN_TOKENS+'" max="'+TIER_MAX_TOKENS+'" step="'+TIER_STEP_TOKENS+'" value="'+offer.tokens+'" style="--pct:'+pct+'%" aria-label="Количество токенов для тарифа '+esc(t.title)+'">'+
          '<div class="tier-limits"><span>'+esc(minLbl)+'</span><span>'+esc(maxLbl)+'</span></div>'+
        '</div>'+
        '<button type="button" class="btn pri tier-pay" data-w="buytier" data-tier="'+t.id+'"><span>Оплатить <span data-tierpay="'+t.id+'">'+fmtCr(offer.stars)+'</span></span>'+STAR_SVG+'</button>'+
      '</div></div>'+
    '</div>';
  }).join('')+'</div>';
}
function renderWallet(){
  const el=$('#walBody');if(!el)return;
  const d=WAL.data,c=S.providers.managed;
  const cr=d||c.credits||{balance:0,total_granted:0,total_spent:0,unlimited:false,tier:'free'};
  const activeTier=normTier(cr.unlimited?'infinity':(cr.tier||getActiveTier()));
  const isInf=!!cr.unlimited||activeTier==='infinity';
  const bal=Math.max(0,Number(cr.balance)||0),gr=Math.max(bal,Number(cr.total_granted)||0);
  const hasManaged=isAvail('managed');
  const hasSystemWallet=hasManaged||isInf||(!!(cr&&cr.enabled)&&bal>0);
  const hasOwnApi=VISIBLE.some(p=>!p.audioOnly&&!p.searchOnly&&isAvail(p.id));
  const freeActive=hasManaged&&!isInf&&(!!cr.free_active||activeTier==='free'||bal<=0);
  const freeDayLim=Math.max(1,Number(cr.free_daily_limit)||FREE_DAILY_LIMIT);
  const freeWeekLim=Math.max(1,Number(cr.free_weekly_limit)||FREE_WEEKLY_LIMIT);
  const freeDayRem=cr.free_daily_remaining!=null?Math.max(0,Number(cr.free_daily_remaining)||0):freeDayLim;
  const freeWeekRem=cr.free_weekly_remaining!=null?Math.max(0,Number(cr.free_weekly_remaining)||0):freeWeekLim;
  const dPct=Math.round(Math.min(100,Math.max(0,freeDayRem/freeDayLim*100)));
  const wPct=Math.round(Math.min(100,Math.max(0,freeWeekRem/freeWeekLim*100)));
  const barTone=p=>(p<=0||p<15)?'low':(p<35?'mid':'');
  const freeExhausted=freeActive&&(freeDayRem<=0||freeWeekRem<=0);
  const pc=isInf?100:(gr>0?Math.min(100,bal/gr*100):0);

  const heroHtml=!hasSystemWallet
    ?'<div class="uc wal-hero wal-hero-nosys">'+
       '<div class="wal-lbl">Системный доступ не подключён</div>'+
       '<div class="wal-nosys-desc">'+(hasOwnApi
         ?'Вы используете собственный API-ключ — тарифы и лимиты кошелька не применяются.'
         :'Подключите системный доступ ниже или пополните баланс через Telegram Stars, чтобы пользоваться встроенными моделями.')+'</div>'+
     '</div>'
    :(freeActive
      ?'<div class="uc wal-hero wal-hero-free">'+
         '<div class="wal-hero-tier">'+tierBadgeHtml('free','sz-hero')+'</div>'+
         '<div class="wal-lbl">Бесплатный тариф</div>'+
         '<div class="wal-free-bars">'+
           '<div class="wal-free-bar-item">'+
             '<div class="wal-free-bar-hd"><span class="wal-free-k" aria-label="Дневной лимит">D</span><b class="wal-free-pct">'+dPct+'%</b></div>'+
             '<div class="bar"><i class="'+barTone(dPct)+'" style="width:'+dPct+'%"></i></div>'+
           '</div>'+
           '<div class="wal-free-bar-item">'+
             '<div class="wal-free-bar-hd"><span class="wal-free-k" aria-label="Недельный лимит">W</span><b class="wal-free-pct">'+wPct+'%</b></div>'+
             '<div class="bar"><i class="'+barTone(wPct)+'" style="width:'+wPct+'%"></i></div>'+
           '</div>'+
         '</div>'+
         (freeExhausted?'<div class="wal-zero">Лимит тарифа Free исчерпан — пополните баланс или дождитесь обновления лимита.</div>':'')+
       '</div>'
      :'<div class="uc wal-hero">'+
         (!isInf?'<div class="wal-hero-tier">'+tierBadgeHtml(activeTier,'sz-hero')+'</div>':'')+
         '<div class="wal-lbl">Текущий баланс</div>'+
         '<div class="wal-num'+(isInf?' inf':'')+'">'+(isInf?'∞':fmtCr(bal))+'<span class="wal-vc">tok.</span></div>'+
         '<div class="wal-unit">'+(isInf?'Токены · Бесконечность':'Токены')+'</div>'+
         '<div class="wal-sub"><span>'+(isInf?'Лимит: без ограничений':'Начислено: '+fmtCr(cr.total_granted))+'</span><span>Потрачено: '+fmtCr(cr.total_spent)+'</span></div>'+
         (isInf||gr>0?'<div class="bar" style="margin-top:12px"><i class="'+(!isInf&&(pc<15||bal<=0)?'low':'')+'" style="width:'+pc.toFixed(1)+'%"></i></div>':'')+
       '</div>');

  const quickHtml=(hasManaged||!isAdmin)
    ?'<h3>Системное подключение</h3><div class="gb">'+
       (hasManaged
         ?'<p class="hint" style="margin:0">Активно системное подключение ('+esc(provName('managed'))+').</p>'+
          '<div class="btns" style="margin-top:10px"><button class="btn dan" data-w="resetmanaged" style="width:100%;text-align:center">Сбросить системное подключение</button></div>'
         :'<button class="btn" data-w="claimbonus" style="width:100%;text-align:center">Получить доступ</button>'+
          '<p class="hint" style="margin:8px 0 0">Отправляет заявку администратору на приветственный бонус 50 000 токенов (тариф Basic) и подключение доступа.</p>')+
     '</div>'
    :'';

  const showHist=hasSystemWallet||WAL.loading||(d&&Array.isArray(d.transactions)&&d.transactions.length>0);
  const histHtml=showHist
    ?'<h3 id="walHistHead">История операций</h3>'+(WAL.loading&&!d?'<div class="hint" style="text-align:center">Загрузка истории…</div>':renderTxList(d&&d.transactions,{adminDelete:false}))
    :'';

  el.innerHTML=
    heroHtml+
    '<h3>Пополнить через Telegram Stars</h3>'+renderTierAccordion(false)+
    '<p class="hint">Токены зачисляются автоматически сразу после подтверждения оплаты в Telegram Stars.</p>'+
    quickHtml+
    histHtml;

  if(WAL.scrollHist){
    WAL.scrollHist=false;
    const hh=$('#walHistHead');
    if(hh)setTimeout(()=>hh.scrollIntoView({behavior:'smooth',block:'start'}),80);
  }
}
async function loadWallet(silent){
  if(WAL.inflight)return WAL.inflight;
  WAL.loading=true;
  const walOpen=$('#wallet')&&$('#wallet').classList.contains('open');
  const rb=$('#walRefresh');
  if(rb&&!silent)rb.classList.add('spin');
  if(walOpen&&!WAL.data)renderWallet();
  const p=(async()=>{
    try{
      const j=await cloudJson('GET','/credits');
      WAL.data=j;WAL.ts=Date.now();
      S.providers.managed.credits={
        enabled:j.enabled,
        unlimited:!!j.unlimited,
        tier:normTier(j.unlimited?'infinity':j.tier),
        assigned_tier:normTier(j.assigned_tier||j.tier),
        free_active:!!j.free_active,
        free_daily_limit:Number(j.free_daily_limit)||FREE_DAILY_LIMIT,
        free_weekly_limit:Number(j.free_weekly_limit)||FREE_WEEKLY_LIMIT,
        free_daily_remaining:j.free_daily_remaining!=null?Number(j.free_daily_remaining):FREE_DAILY_LIMIT,
        free_weekly_remaining:j.free_weekly_remaining!=null?Number(j.free_weekly_remaining):FREE_WEEKLY_LIMIT,
        balance:j.balance,
        reserved:j.reserved,
        available:j.available,
        total_granted:j.total_granted,
        total_spent:j.total_spent
      };
      if(j.tier_pricing&&typeof applyTierPricing==='function')applyTierPricing(j.tier_pricing);
      if(Array.isArray(j.packages))S.walMeta={packages:j.packages};
      save();renderUsageSafe();syncDrawerWal();
    }catch(e){
      if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить кошелёк',noNav:true});
    }finally{
      WAL.loading=false;WAL.inflight=null;
      if(rb)rb.classList.remove('spin');
      if($('#wallet')&&$('#wallet').classList.contains('open'))renderWallet();
    }
  })();
  WAL.inflight=p;
  return p;
}
function openWallet(scrollHist){
  WAL.scrollHist=!!scrollHist;
  if($('#wallet').classList.contains('open')){
    loadWallet(true);
    return;
  }
  $('#wallet').classList.add('open');pushLayer(closeWallet);
  renderWallet();
  if(!WAL.data)loadWallet(false);
  else loadWallet(true);
}
function closeWallet(){
  if(!$('#wallet').classList.contains('open'))return;
  $('#wallet').classList.remove('open');popLayer(closeWallet);
}
async function processInvoice(payload,btn){
  if(btn)btn.disabled=true;
  try{
    const inv=await cloudJson('POST','/payments/invoice',payload);
    if(inv.invoice_url){
      if(tg&&tg.openInvoice){
        tg.openInvoice(inv.invoice_url,async status=>{
          if(status==='paid'){
            hap('medium');toast('Оплата прошла! Зачисляем токены…');
            for(let k=0;k<6;k++){
              await sleepMs(700);
              try{
                const st=await cloudJson('GET','/payments/status?id='+encodeURIComponent(inv.payment_id));
                if(st.status==='paid'){
                  if(st.credits){S.providers.managed.credits=st.credits;save();renderUsageSafe();syncDrawerWal()}
                  await loadWallet(true);
                  toast('Начислено +'+fmtCr(st.added)+' tok.!');
                  return;
                }
              }catch(e){}
            }
            await loadWallet(true);
          }else if(status==='failed'){
            warnBox('Оплата не прошла','Telegram не завершил платёж. Попробуйте ещё раз.');
          }
        });
      }else{
        infoBox('Откройте в Telegram','Оплата через Telegram Stars работает только внутри клиента Telegram.');
      }
    }
  }catch(err){
    showError(err,{where:'cloud',title:'Не удалось оформить оплату',noNav:true});
  }
  if(btn)btn.disabled=false;
}
async function buyTier(tier,tokens,stars,btn){
  await processInvoice({tier:normPaidTier(tier),tokens:Number(tokens),stars:Number(stars)},btn);
}
async function buyPackage(pkgId,btn){
  await processInvoice({package_id:pkgId},btn);
}
function setOpenTier(tierId,hostEl){
  const next=normPaidTier(tierId);
  WAL.openTier=next;
  const hosts=hostEl?[hostEl]:[$('#walBody')];
  hosts.forEach(host=>{
    if(!host)return;
    host.querySelectorAll('.tier-card').forEach(card=>{
      const on=card.dataset.tierCard===next;
      card.classList.toggle('open',on);
      const hd=card.querySelector('.tier-hd');
      if(hd)hd.setAttribute('aria-expanded',on?'true':'false');
    });
  });
  hap('light');
}
function syncTierSlider(input){
  const tier=normPaidTier(input.dataset.tierRange);
  const prev=WAL.tierTokens[tier];
  const offer=calcTierOffer(tier,input.value);
  WAL.tierTokens[tier]=offer.tokens;
  if(prev!==offer.tokens)hapSel();
  const pct=((offer.tokens-TIER_MIN_TOKENS)/(TIER_MAX_TOKENS-TIER_MIN_TOKENS)*100).toFixed(2);
  input.style.setProperty('--pct',pct+'%');
  const card=input.closest('.tier-card');
  if(!card)return;
  const tokEl=card.querySelector('[data-tiertok="'+tier+'"]');
  if(tokEl)tokEl.textContent=fmtCr(offer.tokens)+' токенов';
  const discEl=card.querySelector('[data-tierdisc="'+tier+'"]');
  if(discEl){
    discEl.textContent=offer.discLabel;
    discEl.hidden=!offer.discLabel;
  }
  const stEl=card.querySelector('[data-tierstars="'+tier+'"]');
  if(stEl)stEl.textContent=fmtCr(offer.stars);
  const payEl=card.querySelector('[data-tierpay="'+tier+'"]');
  if(payEl)payEl.textContent=fmtCr(offer.stars);
}
$('#walBack').innerHTML=ic('back',24);
$('#walBack').addEventListener('click',closeWallet);
$('#walRefresh').innerHTML=ic('refresh',20);
$('#walRefresh').addEventListener('click',()=>{hap();loadWallet(false)});
$('#walBody').addEventListener('input',e=>{
  const rng=e.target.closest('.tier-range');
  if(rng)syncTierSlider(rng);
});
$('#walBody').addEventListener('click',async e=>{
  const tgBtn=e.target.closest('[data-txg]');
  if(tgBtn){toggleTxGroup(tgBtn);return}
  const b=e.target.closest('[data-w]');if(!b)return;
  const a=b.dataset.w;
  if(a==='tier'){setOpenTier(b.dataset.tier)}
  else if(a==='buytier'){
    const t=normPaidTier(b.dataset.tier);
    const offer=calcTierOffer(t,WAL.tierTokens[t]);
    await buyTier(offer.tier,offer.tokens,offer.stars,b);
  }
  else if(a==='buy'){await buyPackage(b.dataset.pkg,b)}
  else if(a==='claimbonus'){
    b.disabled=true;b.textContent='Отправка…';
    const res=await submitWelcomeBonusRequest();
    if(res&&res.ok){
      b.textContent='Заявка отправлена';
      await notice({
        icon:'ok',
        title:res.already_sent?'Заявка уже отправлена':'Заявка отправлена',
        text:res.already_sent
          ?'Ваша заявка на приветственный бонус уже отправлена! Как только доступ будет готов, бот пришлёт кнопку подключения прямо в чат.'
          :'Заявка на приветственный бонус отправлена администратору. Как только доступ будет готов, бот пришлёт кнопку подключения прямо в чат Telegram.'
      });
    }else{
      b.disabled=false;b.textContent='Получить доступ';
    }
  }
  else if(a==='resetmanaged'){await resetManagedConn(b)}
});

/* ---------- страница «Память» (единое компактное текстовое окно + D1) ---------- */
let memDirty=false,memSavedText='';
function memFactsToText(facts){
  return (Array.isArray(facts)?facts:[]).map(f=>String((f&&f.content)||'').trim()).filter(Boolean).join('\n');
}
function syncMemSaveBtn(){
  const btn=$('#memSaveBtn');
  if(btn)btn.disabled=!memDirty;
  const cnt=$('#memLineCnt');
  const ta=$('#memTextEd');
  if(cnt&&ta){
    const n=ta.value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).length;
    cnt.textContent=n+' / 80';
  }
}
function updMemBadge(){
  const el=$('#memMeta');
  if(!el||typeof MEM!=='object')return;
  if(!MEM.loaded){el.textContent='';return}
  el.textContent=MEM.settings.auto_remember?(MEM.count+' факт.'):'Выкл.';
}
function renderMemoryPage(keepDraft){
  const body=$('#memBody');if(!body)return;
  const st=MEM.settings||{auto_remember:true,cross_chat:true};
  const facts=Array.isArray(MEM.facts)?MEM.facts:[];
  const prevTa=$('#memTextEd');
  const draft=(keepDraft&&memDirty&&prevTa)?prevTa.value:memFactsToText(facts);
  if(!keepDraft||!memDirty){memSavedText=memFactsToText(facts);memDirty=false}
  const lineCount=draft.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).length;
  const h='<div class="gb">'+
    '<div class="ntf-row">'+
      '<div class="ntf-lbl"><b>Автозапоминание</b><small>Извлекать важные факты из ваших сообщений</small></div>'+
      '<button type="button" class="ntf-sw'+(st.auto_remember?' on':'')+'" data-mem="togauto" role="switch" aria-checked="'+st.auto_remember+'" aria-label="Автозапоминание"><i></i></button>'+
    '</div>'+
    '<div class="mem-sep"></div>'+
    '<div class="ntf-row">'+
      '<div class="ntf-lbl"><b>Контекст прошлых диалогов</b><small>Подтягивать обсуждения из других чатов по запросу</small></div>'+
      '<button type="button" class="ntf-sw'+(st.cross_chat?' on':'')+'" data-mem="togcross" role="switch" aria-checked="'+st.cross_chat+'" aria-label="Контекст прошлых диалогов"><i></i></button>'+
    '</div>'+
  '</div>'+
  '<div class="mem-meta"><span>Что я о вас помню</span><b id="memLineCnt">'+lineCount+' / 80</b></div>'+
  '<div class="gb mem-box">'+
    '<textarea id="memTextEd" class="mem-textarea" rows="8" placeholder="Можете добавлять и редактировать информацию о себе">'+esc(draft)+'</textarea>'+
    '<div class="mem-save-row"><span>Один факт — одна строка. Редактируйте прямо здесь.</span></div>'+
  '</div>'+
  '<div class="mem-danger-zone">'+
    '<button type="button" class="btn dan" data-mem="clear" style="width:100%">Очистить всю память</button>'+
    '<p class="hint" style="margin:0 4px">Факты и резюме диалогов хранятся в зашифрованном виде с привязкой к вашему аккаунту Telegram.</p>'+
  '</div>';
  body.innerHTML=h;
  syncMemSaveBtn();
  updMemBadge();
}
async function saveMemoryText(){
  const ta=$('#memTextEd');if(!ta)return;
  const btn=$('#memSaveBtn');if(btn)btn.disabled=true;
  try{
    const r=await cloudJson('PUT','/memory/bulk',{text:ta.value});
    if(r&&r.ok){
      MEM.facts=Array.isArray(r.facts)?r.facts:[];
      MEM.count=typeof r.count==='number'?r.count:MEM.facts.length;
      MEM.loaded=true;MEM.ts=Date.now();
      memSavedText=memFactsToText(MEM.facts);
      memDirty=false;
      renderMemoryPage(false);
      hap();
      toast('Память сохранена');
    }
  }catch(err){
    syncMemSaveBtn();
    showError(err,{where:'memory',title:'Не удалось сохранить память',noNav:true});
  }
}
async function openMemory(){
  const page=$('#memoryPage');if(!page||page.classList.contains('open'))return;
  if(!tg||!tg.initData){infoBox('Недоступно','Память работает внутри Telegram Mini App с привязкой к вашему аккаунту.');return}
  memDirty=false;
  renderMemoryPage(false);
  page.classList.add('open');pushLayer(closeMemory);
  try{
    await loadMemory(true);
    renderMemoryPage(false);
  }catch(err){
    showError(err,{where:'memory',title:'Не удалось загрузить память',noNav:true});
  }
}
function closeMemory(){
  const page=$('#memoryPage');if(!page||!page.classList.contains('open'))return;
  page.classList.remove('open');popLayer(closeMemory);
  memDirty=false;
  updMemBadge();
}
$('#memRefresh').innerHTML=ic('refresh',20);
$('#memRefresh').addEventListener('click',async()=>{
  hap();
  await loadMemory(true);
  memDirty=false;
  renderMemoryPage(false);
  toast('Память обновлена');
});
$('#memSaveBtn').addEventListener('click',()=>{saveMemoryText()});
$('#memBody').addEventListener('input',e=>{
  if(e.target&&e.target.id==='memTextEd'){
    memDirty=e.target.value!==memSavedText;
    syncMemSaveBtn();
  }
});
$('#memBody').addEventListener('click',async e=>{
  const b=e.target.closest('[data-mem]');if(!b)return;
  const act=b.dataset.mem;
  if(act==='togauto'||act==='togcross'){
    const key=act==='togauto'?'auto_remember':'cross_chat';
    const next=!MEM.settings[key];
    MEM.settings[key]=next;
    renderMemoryPage(true);
    hap();
    try{
      const body={};body[key]=next;
      const r=await cloudJson('PUT','/memory/settings',body);
      if(r&&r.settings)MEM.settings=r.settings;
      updMemBadge();
    }catch(err){
      MEM.settings[key]=!next;
      renderMemoryPage(true);
      showError(err,{where:'memory',title:'Не удалось сохранить настройку',noNav:true});
    }
  }else if(act==='clear'){
    const ok=await dialog({
      title:'Очистить всю память?',
      text:'Все сохранённые факты о вас и резюме прошлых диалогов будут удалены без возможности восстановления.',
      ok:'Очистить',
      danger:true
    });
    if(!ok)return;
    try{
      await cloudJson('DELETE','/memory?summaries=1');
      MEM.facts=[];MEM.count=0;MEM.loaded=true;MEM.ts=Date.now();
      memSavedText='';memDirty=false;
      (S.chats||[]).forEach(c=>{delete c.summary;delete c.summaryCovered});
      saveLocalOnly();
      renderMemoryPage(false);
      hap();
      toast('Память очищена');
    }catch(err){
      showError(err,{where:'memory',title:'Не удалось очистить память',noNav:true});
    }
  }
});


