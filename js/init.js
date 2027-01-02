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
    const addTxt=info.initial_credits>0?' На баланс будет дополнительно начислено '+fmtCr(info.initial_credits)+' токенов.':'';
    const ok=await dialog({title:'Обновить системное подключение?',text:'Системное подключение обновится новыми настройками.'+addTxt,ok:'Применить'});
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
function kbApply(){
  const d=$('#dlg');
  if(!d)return;
  if(!d.classList.contains('on')||d.classList.contains('context')){
    if(d.style.paddingBottom)d.style.paddingBottom='';
    if(d.style.paddingTop)d.style.paddingTop='';
    if(d.style.alignItems)d.style.alignItems='';
    kbLast='';return;
  }
  if(window.scrollY)window.scrollTo(0,0);
  const v=window.visualViewport,appEl=$('#app'),appH=appEl?appEl.getBoundingClientRect().height:window.innerHeight;
  const vh=v?v.height:appH,vTop=v?Math.max(0,Math.round(v.offsetTop)):0;
  const kb=Math.max(0,Math.round(appH-vh-vTop));
  const sat=typeof getTopSafePx==='function'?getTopSafePx():0;
  const sab=typeof getBotSafePx==='function'?getBotSafePx():0;
  const ae=document.activeElement;
  const focusedInput=!!(ae&&d.contains(ae)&&/^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName));
  const isMobile=!!(tg&&(tg.platform==='ios'||tg.platform==='android'))||/iPhone|iPad|Android/i.test(navigator.userAgent);
  const kbOpen=kb>20||(isMobile&&focusedInput&&window.screen&&appH<window.screen.height*0.78);
  const topPad=vTop+Math.max(20,sat+10);
  const botPad=kb>20?(kb+12):(kbOpen?12:Math.max(20,sab));
  const availH=Math.max(180,Math.round(appH-topPad-botPad));
  const card=d.querySelector('.dcard');
  const cap=card&&card.classList.contains('fin-user-dialog')&&!kbOpen?Math.min(availH,650):availH;
  const tpad=topPad+'px',pad=botPad+'px',mh=Math.max(180,Math.round(cap))+'px',al=kbOpen?'flex-start':'';
  const key=tpad+'|'+pad+'|'+mh+'|'+al;
  if(kbLast===key&&card&&card.style.maxHeight===mh)return;
  kbLast=key;
  d.style.paddingTop=tpad;
  d.style.paddingBottom=pad;
  d.style.alignItems=al;
  if(card)card.style.maxHeight=mh;
  requestAnimationFrame(kbScroll);
}
function kbFix(sync){
  if(sync){kbApply();return}
  if(kbRaf)return;
  kbRaf=requestAnimationFrame(()=>{kbRaf=0;kbApply()});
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
if(window.visualViewport){
  window.visualViewport.addEventListener('resize',()=>kbFix());
  window.visualViewport.addEventListener('scroll',()=>kbFix());
}
if(window.MutationObserver){
  new MutationObserver(()=>{kbFix(true)}).observe($('#dlg'),{attributes:true,attributeFilter:['class']});
}
try{tg&&tg.onEvent&&tg.onEvent('viewportChanged',()=>kbFix())}catch(e){}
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
  if(typeof warmDrawer==='function')warmDrawer();
  else{
    if(typeof renderDrawerProjects==='function')renderDrawerProjects();
    if(typeof renderDrawer==='function')renderDrawer();
    if(typeof syncDrawerWal==='function')syncDrawerWal(false,true);
  }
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
if(typeof migrateLegacyDocs==='function')migrateLegacyDocs().finally(()=>{gcFiles()});
else gcFiles();
