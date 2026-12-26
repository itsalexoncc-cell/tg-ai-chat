'use strict';
/* ---------- быстрая настройка по коду или ссылке ---------- */
/* сервер возвращает только имя, лимит и модели: ключ и адрес остаются на сервере в скрытом системном слоте */
function applySetup(d){
  if(!PROV[d.provider]||PROV[d.provider].hidden)throw new Error('Неизвестный провайдер');
  const c=S.providers.managed;
  c.key='';c.base='';c.name='';
  c.used={in:0,out:0};c.by={};delete c.bal;
  c.meta=null;setManagedMeta(d);clearWebCaps('managed');
  const first=getModels('managed')[0];
  if(first){cur.model='managed|'+first;S.lastModel=cur.model}
  save();renderTop();
}
/* Возвращает false, если пользователь отказался от перезаписи (код при этом не списывается) */
async function redeemCode(raw){
  const m=String(raw||'').match(/startapp=([\w-]+)/i);
  const code=(m?m[1]:String(raw||'')).trim();
  const info=await cloudJson('POST','/setup/check',{code:code});
  if(info.existing){
    const addTxt=info.initial_credits>0?' На баланс будет дополнительно начислено '+fmtCr(info.initial_credits)+' VC.':'';
    const ok=await dialog({title:'Применить новый промокод?',text:'Системное подключение обновится данными из нового промокода.'+addTxt,ok:'Применить'});
    if(!ok)return false;
  }
  const d=await cloudJson('POST','/setup/redeem',{code:code});
  applySetup(d);
  if(!getModels('managed').length){
    await loadModels('managed');
    const c=S.providers.managed,list=allModels('managed').slice(0,20);
    if(list.length){c.enabled=list;cur.model='managed|'+list[0];S.lastModel=cur.model;save();renderTop()}
  }
  return true;
}

/* ---------- фоновая предзагрузка после синхронизации ключей ---------- */
let bgReady=false,bgWalStarted=false,bgAdminStarted=false,bgPrebuilt=false;
/* Страницы панели управления собираются заранее, пока они закрыты и за экраном: к моменту открытия остаётся только плавный выезд */
function bgPrebuildAdmin(){
  if(!isAdmin||bgPrebuilt)return;
  bgPrebuilt=true;
  [buildUpd,buildQSection,fbRender,renderFin].forEach((fn,i)=>{
    setTimeout(()=>idle(()=>{try{fn()}catch(e){}}),200+i*140);
  });
}
function bgPreloadAdmin(){
  if(!isAdmin||bgAdminStarted||!tg||!tg.initData)return;
  bgAdminStarted=true;
  setTimeout(()=>{
    loadFinAll(true).catch(()=>{});
    if(!FB.loaded)fbLoad(true).catch(()=>{});
    if(!Q_CODES.loaded)qLoad(true).catch(()=>{});
    if(!UP.ts)upLoad(true).catch(()=>{});
    if(!TH.loaded&&typeof loadThemesAdmin==='function')loadThemesAdmin(false,true).catch(()=>{});
    bgPrebuildAdmin();
  },120);
}
function startBgPreload(){
  bgReady=true;
  if(!tg||!tg.initData)return;
  if(!bgWalStarted&&(!isAdmin||isAvail('managed'))){
    bgWalStarted=true;
    setTimeout(()=>{loadWallet(true).catch(()=>{})},80);
  }
  if(isAdmin)bgPreloadAdmin();
}

/* высоты стеклянной шапки и нижней панели нужны ленте сообщений, чтобы текст прокручивался под ними */
(function(){
  const r=document.documentElement.style,t=$('#top'),b=$('#bottom');
  const upd=()=>{
    if(t)r.setProperty('--topH',t.offsetHeight+'px');
    if(b)r.setProperty('--botH',b.offsetHeight+'px');
  };
  upd();
  if(window.ResizeObserver){const ro=new ResizeObserver(upd);t&&ro.observe(t);b&&ro.observe(b)}
  window.addEventListener('resize',upd);
  window.addEventListener('load',upd);
  setTimeout(upd,300);
})();

/* ---------- init ---------- */
try{
  if(tg){
    tg.ready();tg.expand();
    applyTheme();
    try{tg.disableVerticalSwipes&&tg.disableVerticalSwipes()}catch(e){}
    tg.onEvent&&tg.onEvent('viewportChanged',fit);
    /* полный экран внутри Telegram (Bot API 8.0+, только телефоны) */
    try{
      if(tg.isVersionAtLeast&&tg.isVersionAtLeast('8.0')&&tg.requestFullscreen&&!tg.isFullscreen&&(tg.platform==='ios'||tg.platform==='android'))tg.requestFullscreen();
    }catch(e){}
    try{
      if(tg.onEvent){
        ['fullscreenChanged','fullscreenFailed','safeAreaChanged','contentSafeAreaChanged'].forEach(ev=>tg.onEvent(ev,()=>setTimeout(fit,30)));
      }
    }catch(e){}
  }
}catch(e){}
fit();
window.addEventListener('resize',fit);
if(window.visualViewport)window.visualViewport.addEventListener('resize',fit);
inp.addEventListener('focus',()=>{setTimeout(fit,60);setTimeout(fit,320)});
/* окна поверх чата поднимаются вместе с клавиатурой (одно обновление за кадр, без лишних записей) */
let kbRaf=0,kbLast='';
function kbFix(){
  if(kbRaf)return;
  kbRaf=requestAnimationFrame(()=>{
    kbRaf=0;
    const d=$('#dlg');
    if(!d.classList.contains('on')||d.classList.contains('context')){
      if(d.style.paddingBottom)d.style.paddingBottom='';
      if(d.style.paddingTop)d.style.paddingTop='';
      kbLast='';return;
    }
    const v=window.visualViewport,appH=$('#app').getBoundingClientRect().height;
    const vh=v?v.height:appH,kb=Math.max(0,Math.round(appH-vh-(v?v.offsetTop:0)));
    const sat=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat'))||0;
    const topPad=Math.max(20,Math.ceil(sat)+8);
    const botPad=Math.max(16,16+kb);
    const pad=botPad+'px',tpad=topPad+'px';
    const availH=Math.min(appH,vh)-topPad-20;
    const mh=Math.max(180,Math.round(availH))+'px';
    const card=d.querySelector('.dcard');
    if(kbLast===tpad+'|'+pad+'|'+mh&&card&&card.style.maxHeight===mh)return;
    kbLast=tpad+'|'+pad+'|'+mh;
    d.style.paddingTop=tpad;
    d.style.paddingBottom=pad;
    if(card)card.style.maxHeight=mh;
    requestAnimationFrame(kbScroll);
  });
}
function kbScroll(){
  const d=$('#dlg'),a=document.activeElement,card=d.querySelector('.dcard');
  if(!d.classList.contains('on')||!card||!a||!card.contains(a)||!/^(INPUT|TEXTAREA)$/.test(a.tagName))return;
  if(card.classList.contains('cn')){card.scrollTop=card.scrollHeight;return}   // окно подключения: до самого низа, к кнопке «Применить код»
  const r=a.getBoundingClientRect(),c=card.getBoundingClientRect();
  if(r.bottom>c.bottom-8)card.scrollTop+=r.bottom-c.bottom+16;
  else if(r.top<c.top+8)card.scrollTop-=c.top-r.top+16;
}
$('#dlg').addEventListener('focusin',()=>{kbFix();setTimeout(kbFix,250);setTimeout(()=>{kbFix();kbScroll()},420);setTimeout(kbScroll,750)});
$('#dlg').addEventListener('focusout',()=>{setTimeout(kbFix,120);setTimeout(kbFix,420)});
if(window.visualViewport)window.visualViewport.addEventListener('resize',kbFix);
try{tg&&tg.onEvent&&tg.onEvent('viewportChanged',kbFix)}catch(e){}
(async()=>{
  let failed=0;
  try{
    const res=await Promise.all([loadCloudKeys(),Promise.race([configP,new Promise(r=>setTimeout(r,6000))])]);
    failed=res[0]||0;
  }catch(e){failed=1}
  if(!configLoaded){
    try{await Promise.race([loadConfig(),new Promise(r=>setTimeout(r,3000))])}catch(e){}
  }
  if(!failed)startBgPreload();   // сеть — самое долгое: стартуем фоновую подгрузку сразу после синхронизации ключей, пока идёт анимация экрана загрузки
  newChat();
  if(failed){bootHide(true);return}   // не удалось связаться с облаком — не считаем пользователя новым
  const urlSp=(()=>{try{return new URLSearchParams(location.search).get('startapp')||''}catch(e){return ''}})();
  const sp=(tg&&tg.initDataUnsafe&&tg.initDataUnsafe.start_param)||urlSp;
  if(urlSp&&window.history&&history.replaceState){try{const u=new URL(location.href);u.searchParams.delete('startapp');history.replaceState(null,'',u.pathname+u.search+u.hash)}catch(e){}}
  const isAdminJump=sp==='admin_req'||sp==='admin_rev';
  if(isAdminJump){
    if(!isAdmin){try{await Promise.race([configP,new Promise(r=>setTimeout(r,2500))])}catch(e){}}
    if(isAdmin){
      bootHide(true);
      openFbPage(sp==='admin_rev'?'rev':'req');
      startBgPreload();
      return;
    }
  }
  if(sp&&!isAdminJump){
    let applied=false;
    try{
      if(!hasSetup()){
        bootText('Быстрая настройка','Применяем код подключения');
        await redeemCode(sp);
        applied=true;
      }else{
        bootHide(true);
        if(await redeemCode(sp))toast('Настройка обновлена');
      }
    }catch(e){
      bootHide(true);
      if(!hasSetup())showError(e,{where:'cloud',title:'Не удалось применить код настройки',noNav:true});
    }
    if(applied){
      await bootUnlock('Настройка применена',modelsReadyText());
      startBgPreload();
      return;
    }
  }
  if(hasSetup()||isAdmin){
    await bootUnlock('Ключи синхронизированы',modelsReadyText());
    startBgPreload();
  }else{
    bootHide(false);
    openConn();
    startBgPreload();
  }
})();
gcFiles();
