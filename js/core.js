'use strict';
const tg=window.Telegram&&window.Telegram.WebApp;
const IS_ANDROID=(()=>{try{const p=tg&&tg.platform;return p==='android'||p==='android_x'||((!p||p==='unknown')&&/Android/i.test(navigator.userAgent||''));}catch(e){return false}})();
if(IS_ANDROID){try{document.documentElement.dataset.android='1'}catch(e){}}
const $=s=>document.querySelector(s);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>(window.crypto&&crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+Math.random().toString(36).slice(2));
const hap=t=>{try{tg&&tg.HapticFeedback&&tg.HapticFeedback.impactOccurred(t||'light')}catch(e){}};
const hapSel=()=>{try{if(window.Telegram&&window.Telegram.WebApp&&window.Telegram.WebApp.HapticFeedback&&window.Telegram.WebApp.HapticFeedback.selectionChanged)window.Telegram.WebApp.HapticFeedback.selectionChanged()}catch(e){}};

/* ---------- Тарифы VEYRA Credits и типографические бейджи ---------- */
let TIER_MIN_TOKENS=200000;
let TIER_MAX_TOKENS=5000000;
let TIER_STEP_TOKENS=50000;
let TIER_DEFAULT_TOKENS=1000000;
let TIER_MAX_DISCOUNT=0.10;
let FREE_DAILY_LIMIT=5000;
let FREE_WEEKLY_LIMIT=15000;
const TIERS=[
  {id:'basic',title:'Basic',desc:'Базовые модели',badge:'',baseRate:6,minStars:24},
  {id:'pro',title:'Pro',desc:'Быстрые и стабильные модели',baseRate:15,minStars:60,badge:'Популярный'},
  {id:'ultra',title:'Ultra',desc:'Флагманские модели',badge:'',baseRate:60,minStars:240}
];
function fmtShortTok(n){
  const v=Math.max(0,Math.round(Number(n)||0));
  if(v>=1000000){const m=v/1000000;return (Math.abs(m-Math.round(m))<0.01?Math.round(m):m.toFixed(1).replace(/\.0$/,''))+' млн'}
  if(v>=1000){const k=v/1000;return (Math.abs(k-Math.round(k))<0.01?Math.round(k):k.toFixed(1).replace(/\.0$/,''))+' тыс.'}
  return String(v);
}
function applyTierPricing(raw){
  if(!raw||typeof raw!=='object')return;
  if(Number(raw.step_tokens)>=10000)TIER_STEP_TOKENS=Math.round(Number(raw.step_tokens)/10000)*10000;
  if(Number(raw.min_tokens)>=TIER_STEP_TOKENS)TIER_MIN_TOKENS=Math.round(Number(raw.min_tokens)/TIER_STEP_TOKENS)*TIER_STEP_TOKENS;
  if(Number(raw.max_tokens)>TIER_MIN_TOKENS)TIER_MAX_TOKENS=Math.round(Number(raw.max_tokens)/TIER_STEP_TOKENS)*TIER_STEP_TOKENS;
  if(raw.max_discount!=null&&Number.isFinite(Number(raw.max_discount))){
    TIER_MAX_DISCOUNT=Math.max(0,Math.min(0.6,Number(raw.max_discount)));
  }
  if(raw.free_daily_limit!=null&&Number.isFinite(Number(raw.free_daily_limit))){
    FREE_DAILY_LIMIT=Math.max(0,Math.min(10000000,Math.round(Number(raw.free_daily_limit))));
  }
  if(raw.free_weekly_limit!=null&&Number.isFinite(Number(raw.free_weekly_limit))){
    const wk=Math.max(0,Math.min(50000000,Math.round(Number(raw.free_weekly_limit))));
    FREE_WEEKLY_LIMIT=FREE_DAILY_LIMIT>0?Math.max(FREE_DAILY_LIMIT,wk):wk;
  }
  const freeItem=typeof ALL_TIERS!=='undefined'&&ALL_TIERS.find(x=>x.id==='free');
  if(freeItem){
    freeItem.desc=FREE_DAILY_LIMIT.toLocaleString('ru-RU')+' / день · '+FREE_WEEKLY_LIMIT.toLocaleString('ru-RU')+' / нед.';
  }
  TIER_DEFAULT_TOKENS=Math.max(TIER_MIN_TOKENS,Math.min(TIER_MAX_TOKENS,Math.round(1000000/TIER_STEP_TOKENS)*TIER_STEP_TOKENS));
  const rt=raw.tiers&&typeof raw.tiers==='object'?raw.tiers:{};
  TIERS.forEach(t=>{
    const src=rt[t.id];
    if(src&&typeof src==='object'){
      if(typeof src.title==='string'&&src.title.trim())t.title=src.title.trim();
      if(typeof src.desc==='string')t.desc=src.desc.trim()||t.desc;
      if(typeof src.badge==='string')t.badge=src.badge.trim();
      const r=Number(src.baseRate);
      if(Number.isFinite(r)&&r>0)t.baseRate=r;
    }
    t.minStars=Math.max(1,Math.ceil((TIER_MIN_TOKENS/TIER_STEP_TOKENS)*t.baseRate));
  });
}
function getTierPricingSnapshot(){
  const tiers={};
  TIERS.forEach(t=>{tiers[t.id]={id:t.id,title:t.title,desc:t.desc,badge:t.badge||'',baseRate:t.baseRate,minStars:t.minStars}});
  return {
    min_tokens:TIER_MIN_TOKENS,
    max_tokens:TIER_MAX_TOKENS,
    step_tokens:TIER_STEP_TOKENS,
    max_discount:TIER_MAX_DISCOUNT,
    free_daily_limit:FREE_DAILY_LIMIT,
    free_weekly_limit:FREE_WEEKLY_LIMIT,
    tiers:tiers
  };
}
const ALL_TIERS=[
  {id:'free',title:'Free',desc:'5 000 / день · 15 000 / нед.'},
  {id:'basic',title:'Basic',desc:'Базовые модели'},
  {id:'pro',title:'Pro',desc:'Быстрые и стабильные модели'},
  {id:'ultra',title:'Ultra',desc:'Флагманские модели'},
  {id:'infinity',title:'Бесконечность',desc:'Без ограничений',adminOnly:true}
];
const STAR_SVG='<svg class="tg-star" viewBox="0 0 24 24" aria-hidden="true"><path fill="#F5A800" d="M12 2.4c.55 0 1.05.31 1.29.81l2.33 4.86 5.34.72c.55.07 1.01.45 1.18.98.17.53.02 1.11-.39 1.49l-3.9 3.72.97 5.31c.1.55-.13 1.11-.58 1.43-.45.33-1.05.37-1.54.1L12 19.25l-4.7 2.57c-.49.27-1.09.23-1.54-.1-.45-.32-.68-.88-.58-1.43l.97-5.31-3.9-3.72c-.41-.38-.56-.96-.39-1.49.17-.53.63-.91 1.18-.98l5.34-.72 2.33-4.86c.24-.5.74-.81 1.29-.81Z"/><path fill="#FFE15A" d="M12 2.4c.55 0 1.05.31 1.29.81l2.33 4.86 5.34.72c.55.07 1.01.45 1.18.98.06.2.08.4.05.6-.44-.12-1.85-.28-4.55.34-4.18.96-6.95 3.12-8.88 5.29l-.97 5.31c-.07.37.02.74.22 1.04-.44-.08-.84-.36-1.02-.81-.09-.23-.12-.48-.07-.74l.97-5.31-3.9-3.72c-.41-.38-.56-.96-.39-1.49.17-.53.63-.91 1.18-.98l5.34-.72 2.33-4.86c.24-.5.74-.81 1.29-.81Z" opacity=".62"/></svg>';
function normTier(t){
  const k=String(t||'basic').trim().toLowerCase();
  return k==='free'||k==='basic'||k==='pro'||k==='ultra'||k==='infinity'?k:'basic';
}
function normPaidTier(t){
  const k=String(t||'basic').trim().toLowerCase();
  return k==='pro'||k==='ultra'?k:'basic';
}
function calcTierOffer(tierId,rawTokens){
  const t=TIERS.find(x=>x.id===normPaidTier(tierId))||TIERS[1];
  const n=Number(rawTokens);
  const clamped=Math.max(TIER_MIN_TOKENS,Math.min(TIER_MAX_TOKENS,Math.round((Number.isFinite(n)?n:TIER_DEFAULT_TOKENS)/TIER_STEP_TOKENS)*TIER_STEP_TOKENS));
  const steps=clamped/TIER_STEP_TOKENS;
  const span=TIER_MAX_TOKENS-TIER_MIN_TOKENS;
  const discount=span>0?(TIER_MAX_DISCOUNT*(clamped-TIER_MIN_TOKENS)/span):0;
  const stars=Math.max(1,Math.ceil(steps*t.baseRate*(1-discount)));
  const pct=discount*100;
  const discLabel=pct>0.01?('-'+(Math.abs(pct-Math.round(pct))<0.05?Math.round(pct):pct.toFixed(1))+'%'):'';
  return {tier:t.id,title:t.title,tokens:clamped,stars:stars,discount:discount,discLabel:discLabel};
}
function getActiveTier(){
  try{
    if(typeof isAdmin!=='undefined'&&isAdmin)return 'infinity';
    if(typeof WAL==='object'&&WAL&&WAL.data){
      if(WAL.data.unlimited||WAL.data.tier==='infinity')return 'infinity';
      if(WAL.data.tier)return normTier(WAL.data.tier);
    }
    if(typeof S==='object'&&S&&S.providers&&S.providers.managed&&S.providers.managed.credits){
      const cr=S.providers.managed.credits;
      if(cr.unlimited||cr.tier==='infinity')return 'infinity';
      if(cr.tier)return normTier(cr.tier);
    }
  }catch(e){}
  return 'basic';
}
function tierLabel(tier){
  const k=normTier(tier);
  const o=ALL_TIERS.find(x=>x.id===k);
  return o?o.title:'Basic';
}
function tierBadgeHtml(tier,cls){
  const k=normTier(tier);
  const extra=cls?(' '+cls):'';
  if(k==='infinity'){
    return infinityBadgeHtml(cls);
  }
  if(k==='free'){
    return '<span class="tier-word tier-free'+extra+'">Free</span>';
  }
  const label=k==='ultra'?'Ultra':(k==='pro'?'Pro':'Basic');
  if(k==='basic'){
    return '<span class="tier-word tier-basic'+extra+'">'+label+'</span>';
  }
  if(k==='pro'){
    return '<span class="tier-word tier-pro'+extra+'">'+
      '<span class="tw-extrude" aria-hidden="true">'+label+'</span>'+
      '<span class="tw-face">'+label+'</span>'+
    '</span>';
  }
  return '<span class="tier-word tier-ultra'+extra+'">'+
    '<span class="tw-glow" aria-hidden="true"></span>'+
    '<span class="tw-extrude" aria-hidden="true">'+label+'</span>'+
    '<span class="tw-face">'+label+'</span>'+
    '<span class="tw-sp sp1" aria-hidden="true">✦</span>'+
    '<span class="tw-sp sp2" aria-hidden="true">✦</span>'+
    '<span class="tw-sp sp3" aria-hidden="true">✦</span>'+
    '<span class="tw-sp sp4" aria-hidden="true">✦</span>'+
  '</span>';
}
const INF_SVG='<svg class="inf-svg" viewBox="0 0 36 18" fill="none" aria-hidden="true"><path d="M9.5 14.2C6.4 14.2 4 11.9 4 9s2.4-5.2 5.5-5.2c3.2 0 5.7 2.5 8.5 5.2 2.8 2.7 5.3 5.2 8.5 5.2 3.1 0 5.5-2.3 5.5-5.2S29.6 3.8 26.5 3.8c-3.2 0-5.7 2.5-8.5 5.2-2.8 2.7-5.3 5.2-8.5 5.2Z" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function infinityBadgeHtml(cls){
  const extra=cls?(' '+cls):'';
  return '<span class="tier-word tier-bh'+extra+'" aria-label="Бесконечность">'+
    '<span class="bh-shape-glow" aria-hidden="true">'+INF_SVG+'</span>'+
    '<span class="bh-core">'+INF_SVG+'</span>'+
  '</span>';
}
/* Записывает разметку, только если она изменилась: фоновое обновление данных не перерисовывает экран и не мигает */
function setHtml(el,html,fade){
  if(!el)return false;
  if(el.__h===html&&(html===''||el.firstChild))return false;
  const first=el.__h===undefined||el.__sk;
  el.__h=html;el.__sk=false;el.innerHTML=html;
  if(fade&&html&&(first||fade==='force')){
    el.classList.remove('fade-in');void el.offsetWidth;el.classList.add('fade-in');
    clearTimeout(el.__ft);el.__ft=setTimeout(()=>el.classList.remove('fade-in'),340);
  }
  return true;
}
/* заглушки-скелеты: те же размеры, что у будущих карточек, поэтому при появлении данных ничего не прыгает */
function skel(heights){
  return heights.map(h=>'<div class="sk" style="height:'+h+'px"></div>').join('');
}
function setSkel(el,heights){
  if(!el)return;
  const html=skel(heights);
  if(el.__h===html)return;
  el.__h=html;el.__sk=true;el.innerHTML=html;
}
/* выполнить работу, когда браузер свободен (не во время анимации открытия страниц) */
const idle=(fn,t)=>{try{if(window.requestIdleCallback)return requestIdleCallback(fn,{timeout:t||800})}catch(e){}return setTimeout(fn,60)};

/* ---------- icons ---------- */
const I={
 menu:'<path d="M4 7h16M4 12h16M4 17h16"/>',
 chev:'<path d="M6 9l6 6 6-6"/>',
 plus:'<path d="M12 5v14M5 12h14"/>',
 minus:'<path d="M5 12h14"/>',
 mic:'<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
 wave:'<path d="M5 10v4M8.5 7v10M12 4v16M15.5 8v8M19 10.5v3"/>',
 up:'<path d="M12 19V5M5 12l7-7 7 7"/>',
 stop:'<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
 set:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
 trash:'<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
 edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
 copy:'<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
 refresh:'<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
 search:'<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>',
 back:'<path d="M15 18l-6-6 6-6"/>',
 eye:'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
 check:'<path d="M5 12l5 5L20 7"/>',
 dots:'<circle cx="5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="19" cy="12" r="1.2" fill="currentColor"/>',
 book:'<path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2Z"/><path d="M4 19V5M9 8h6"/>',
 code:'<path d="m8 8-5 4 5 4M16 8l5 4-5 4M14 5l-4 14"/>',
 lang:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
 langoff:'<g opacity=".65"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></g><path d="M4 4l16 16" stroke-width="2.1"/>',
 pen:'<path d="M4 20l4-1L19.5 7.5a2.1 2.1 0 0 0-3-3L5 16Z"/><path d="M14 6l4 4"/>',
 file:'<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
 x:'<path d="M6 6l12 12M18 6L6 18"/>',
 next:'<path d="M9 18l6-6-6-6"/>',
 download:'<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
 filter:'<path d="M3 5h18l-7 8v6l-4 2v-8Z"/>',
 sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
 moon:'<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>',
 plug:'<path d="M9 2v5M15 2v5M7 7h10v4a5 5 0 0 1-10 0Z"/><path d="M12 16v6"/>',
 brain:'<path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"/><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"/><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"/><path d="M17.6 6.5a3 3 0 0 0 .4-1.375M6 5.125A3 3 0 0 0 6.4 6.5M3.48 10.9a4 4 0 0 1 .58-.4M19.94 10.5a4 4 0 0 1 .58.4M6 18a4 4 0 0 1-1.97-.52M19.97 17.48A4 4 0 0 1 18 18"/>',
 cloud:'<path d="M7 18a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 18 9.5a4 4 0 0 1-.5 8.5Z"/>',
 warn:'<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>',
 info:'<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
 okc:'<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
 net:'<path d="M2 8.8a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16.2a5 5 0 0 1 7 0M12 20h.01"/><path d="M4 4l16 16"/>',
 lock:'<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
 img:'<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.7"/><path d="m21 16-5-5-9 9"/>',
 send:'<path d="M22 2 11 13M22 2l-7 20-4-9-9-4Z"/>',
 wallet:'<rect x="3" y="6" width="18" height="14" rx="3.5"/><path d="M16.5 6 14.3 3.8a1.6 1.6 0 0 0-1.6-.4L6.5 6"/><path d="M21 12.5h-4a2 2 0 0 0 0 4h4"/><circle cx="17.3" cy="14.5" r=".7" fill="currentColor" stroke="none"/>',
 dollar:'<line x1="12" y1="2" x2="12" y2="22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
 th_snow:'<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.8 5.2 12 7.2l2.2-2M9.8 18.8 12 16.8l2.2 2M5.2 10.6 7.5 9.4 7.1 6.7M18.8 13.4 16.5 14.6 16.9 17.3M16.9 6.7 16.5 9.4 18.8 10.6M7.1 17.3 7.5 14.6 5.2 13.4"/>',
 th_petals:'<circle cx="12" cy="12" r="2.2"/><path d="M10.6 9.7C8.7 6.2 10.2 3.4 12 3.4C13.8 3.4 15.3 6.2 13.4 9.7M13.8 10C16.5 7.1 19.6 7.6 20.2 9.3C20.7 11.1 18.5 13.3 14.6 12.6M14.5 13C18.1 14.8 18.5 17.9 17.1 19C15.6 20 12.7 18.6 12.2 14.7M11.8 14.7C11.3 18.6 8.4 20 6.9 19C5.5 17.9 5.9 14.8 9.5 13M9.4 12.6C5.5 13.3 3.3 11.1 3.8 9.3C4.4 7.6 7.5 7.1 10.2 10"/>',
 th_easter:'<path d="M12 3c-3.9 0-7 5.2-7 10.2A7 7 0 0 0 12 21a7 7 0 0 0 7-7.8C19 8.2 15.9 3 12 3Z"/><path d="M5.4 13l2.6-2 2.7 2 2.6-2 2.7 2 2.6-2"/>',
 th_solstice:'<path d="M12 3v3M5.6 7.6l2.1 2.1M18.4 7.6l-2.1 2.1M3 16h18M6 20h12M7.5 16a4.5 4.5 0 0 1 9 0"/>',
 th_leaves:'<path d="M19 4C11.5 4 6 8.5 6 15.5c0 1.4.4 2.6 1 3.5.9.6 2.1 1 3.5 1C17.5 20 20 14.5 20 7c0-1.1-.3-2.2-1-3Z"/><path d="M5 19c2.5-2.5 6-6 10-9"/>',
 th_halloween:'<path d="M12 6.5c0-1.8.8-2.8 2.2-3.3M12 6.5c-4.7 0-8 2.7-8 6.7S7.3 20 12 20s8-2.8 8-6.8-3.3-6.7-8-6.7Z"/><circle cx="9.2" cy="12" r=".95" fill="currentColor" stroke="none"/><circle cx="14.8" cy="12" r=".95" fill="currentColor" stroke="none"/><path d="M8.5 15.5l1.7 1.2 1.8-1 1.8 1 1.7-1.2"/>',
 th_stars:'<path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2Z"/>',
 th_rain:'<path d="M7 15a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 8.5 3.5 3.5 0 0 1 17 15H7Z"/><path d="M9 18.5l-1 2M15 18.5l-1 2"/>',
 th_v2:'<path d="M12 3 3 7.5 12 12l9-4.5L12 3Z"/><path d="m3 12 9 4.5 9-4.5"/><path d="m3 16.5 9 4.5 9-4.5"/>',
 th_glass:'<path d="M12 2.8S5.5 9.6 5.5 14.2a6.5 6.5 0 0 0 13 0C18.5 9.6 12 2.8 12 2.8Z"/><path d="M9.5 14.5a2.5 2.5 0 0 0 2.5 2.5"/>',
 wave:'<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
 micOff:'<path d="M9 5a3 3 0 0 1 6 0v5a3 3 0 0 1-.4 1.5M19 10v1a7 7 0 0 1-1.6 4.5M5 10v1a7 7 0 0 0 11 5.7M12 18v4M8 22h8M3 3l18 18"/>',
 vol:'<path d="M11 5 6 9H3v6h3l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/>',
 phoneOff:'<path d="M10.7 13.3a16 16 0 0 0 4 4l1.8-1.8a1.5 1.5 0 0 1 1.6-.3c1 .4 2 .6 3.1.7a1.5 1.5 0 0 1 1.3 1.5v2.8a1.5 1.5 0 0 1-1.6 1.5A19.5 19.5 0 0 1 3 4.1 1.5 1.5 0 0 1 4.5 2.5h2.8a1.5 1.5 0 0 1 1.5 1.3c.1 1.1.3 2.1.7 3.1a1.5 1.5 0 0 1-.3 1.6L7.4 10.3"/><path d="M15 3l6 6M21 3l-6 6"/>',
 chatBubble:'<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>',
 folder:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
 folderPlus:'<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M12 11v6M9 14h6"/>',
 briefcase:'<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
 rocket:'<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09Z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2Z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
 palette:'<circle cx="13.5" cy="6.5" r=".8" fill="currentColor" stroke="none"/><circle cx="17.5" cy="10.5" r=".8" fill="currentColor" stroke="none"/><circle cx="8.5" cy="7.5" r=".8" fill="currentColor" stroke="none"/><circle cx="6.5" cy="12.5" r=".8" fill="currentColor" stroke="none"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c3.31 0 6-2.69 6-6 0-4.96-4.49-9-10-9Z"/>',
 grid:'<rect x="3" y="3" width="7" height="7" rx="1.8"/><rect x="14" y="3" width="7" height="7" rx="1.8"/><rect x="3" y="14" width="7" height="7" rx="1.8"/><rect x="14" y="14" width="7" height="7" rx="1.8"/>'
};
const ic=(n,s)=>{s=s||22;return '<svg width="'+s+'" height="'+s+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+I[n]+'</svg>'};

/* ---------- providers ---------- */
const PROVIDERS=[
 {id:'openai',name:'OpenAI',type:'oai',base:'https://api.openai.com/v1',models:['gpt-4o','gpt-4o-mini'],usage:true},
 {id:'anthropic',name:'Anthropic (Claude)',type:'anthropic',base:'https://api.anthropic.com',models:['claude-sonnet-5-5','claude-opus-5-5','claude-haiku-5-5']},
 {id:'gemini',name:'Google Gemini',type:'gemini',base:'https://generativelanguage.googleapis.com/v1beta',models:['gemini-2.5-pro','gemini-2.5-flash']},
 {id:'deepseek',name:'DeepSeek',type:'oai',base:'https://api.deepseek.com',models:['deepseek-chat','deepseek-reasoner'],usage:true,balance:'deepseek'},
 {id:'openrouter',name:'OpenRouter',type:'oai',base:'https://openrouter.ai/api/v1',models:['openai/gpt-4o-mini','google/gemini-2.5-flash','deepseek/deepseek-chat'],usage:true,balance:'openrouter'},
 {id:'xai',name:'xAI (Grok)',type:'oai',base:'https://api.x.ai/v1',models:['grok-4']},
 {id:'mistral',name:'Mistral',type:'oai',base:'https://api.mistral.ai/v1',models:['mistral-large-latest','mistral-small-latest']},
 {id:'groq',name:'Groq',type:'oai',base:'https://api.groq.com/openai/v1',models:['llama-3.3-70b-versatile']},
 {id:'deepgram',name:'Deepgram (Голос)',type:'audio',base:'https://api.deepgram.com',models:[],audioOnly:true},
 {id:'serper',name:'Serper (Поиск)',type:'search',base:'https://google.serper.dev',models:[],searchOnly:true},
 {id:'tavily',name:'Tavily (Поиск)',type:'search',base:'https://api.tavily.com',models:[],searchOnly:true},
 {id:'brave',name:'Brave Search (Поиск)',type:'search',base:'https://api.search.brave.com',models:[],searchOnly:true},
 {id:'exa',name:'Exa (Поиск)',type:'search',base:'https://api.exa.ai',models:[],searchOnly:true},
 {id:'custom',name:'Endpoint 1',type:'oai',base:'',models:[],custom:true},
 {id:'custom2',name:'Endpoint 2',type:'oai',base:'',models:[],custom:true},
 {id:'custom3',name:'Endpoint 3',type:'oai',base:'',models:[],custom:true},
 {id:'custom4',name:'Endpoint 4',type:'oai',base:'',models:[],custom:true},
 /* скрытый системный слот: заполняется только кодом быстрой настройки, ключ хранится на сервере и в браузер не попадает */
 {id:'managed',name:'Системный',type:'oai',base:'',models:[],hidden:true,managed:true}
];
const PROV={};PROVIDERS.forEach(p=>PROV[p.id]=p);
const VISIBLE=PROVIDERS.filter(p=>!p.hidden);

/* Готовые BYOK-адаптеры: пользователю достаточно вставить API-ключ, функции определяются автоматически */
const BYOK_ADAPTERS={
  openrouter:{caps:['chat','stt','tts','image','web'],stt:'fish-audio/transcribe-2-pro:free',tts:'fish-audio/s3-pro:free',image:'google/gemini-2.5-flash-image'},
  groq:{caps:['chat','stt'],stt:'whisper-large-v3-turbo'},
  deepgram:{caps:['stt','tts'],stt:'nova-3',tts:'flux-olga-ru'},
  gemini:{caps:['chat','stt','tts','image','web'],stt:'gemini-2.5-flash',tts:'gemini-2.5-flash-preview-tts',image:'gemini-2.5-flash-image'},
  openai:{caps:['chat','stt','tts','image','web'],stt:'whisper-1',tts:'gpt-4o-mini-tts',image:'gpt-image-1'},
  anthropic:{caps:['chat','web']},
  deepseek:{caps:['chat']},
  xai:{caps:['chat','web']},
  mistral:{caps:['chat']},
  serper:{caps:['web']},
  tavily:{caps:['web']},
  brave:{caps:['web']},
  exa:{caps:['web']}
};
const CAP_LABELS={chat:'Чат',stt:'STT',tts:'TTS',image:'Изображения',web:'Поиск'};
function byokCapsFor(pid){
  const a=BYOK_ADAPTERS[pid];
  return a&&Array.isArray(a.caps)?a.caps.slice():['chat'];
}
function normByokRouting(raw){
  const r=raw&&typeof raw==='object'?raw:{};
  return {
    enabled:!!r.enabled,
    dispatcher:typeof r.dispatcher==='string'&&r.dispatcher.trim()?r.dispatcher.trim():'local',
    simple:typeof r.simple==='string'?r.simple.trim():'',
    coding:typeof r.coding==='string'?r.coding.trim():'',
    image:typeof r.image==='string'&&r.image.trim()?r.image.trim():'auto'
  };
}
function byokAllChatModels(){
  const out=[];
  VISIBLE.forEach(p=>{
    if(p.audioOnly||p.searchOnly)return;
    if(!isAvail(p.id)||isAdminServerProv(p.id))return;
    getModels(p.id).forEach(m=>out.push(p.id+'|'+m));
  });
  return out;
}
function byokImageProviders(){
  const order=['openrouter','gemini','openai'];
  const pref=S&&S.byokRouting&&S.byokRouting.image&&S.byokRouting.image!=='auto'?S.byokRouting.image:'';
  const sorted=pref&&order.indexOf(pref)>=0?[pref].concat(order.filter(x=>x!==pref)):order;
  const out=[];
  sorted.forEach(pid=>{
    const c=S&&S.providers&&S.providers[pid];
    if(c&&c.key&&!isAdminServerProv(pid)){
      out.push({id:pid,key:c.key,base:(c.base||PROV[pid].base).replace(/\/+$/,''),model:BYOK_ADAPTERS[pid].image,name:provName(pid)});
    }
  });
  return out;
}
function byokSearchKeys(){
  const keys={};
  ['serper','tavily','brave','exa','openrouter','gemini','openai','xai','anthropic'].forEach(pid=>{
    const c=S&&S.providers&&S.providers[pid];
    if(c&&c.key&&!isAdminServerProv(pid))keys[pid]=c.key.trim();
  });
  return keys;
}
const _CL_RUW='[а-яёa-z0-9]';
const _CL_IMG_NOUNS='(?:картинк'+_CL_RUW+'*|изображен'+_CL_RUW+'*|фото(?:графи'+_CL_RUW+'*)?|фотк'+_CL_RUW+'*|арт'+_CL_RUW+'*|логотип'+_CL_RUW+'*|иллюстрац'+_CL_RUW+'*|обложк'+_CL_RUW+'*|аватар'+_CL_RUW+'*|рисун'+_CL_RUW+'*|портрет'+_CL_RUW+'*|постер'+_CL_RUW+'*|баннер'+_CL_RUW+'*|обо[ий]'+_CL_RUW+'*|эскиз'+_CL_RUW+'*|открытк'+_CL_RUW+'*|стикер'+_CL_RUW+'*|мем'+_CL_RUW+'*)';
const _CL_IMG_RE=new RegExp('(?:^|[\\s,.;:!?])((?:нарисуй(?:те)?|нарисовать|отрисуй(?:те)?|изобрази(?:те)?|визуализируй(?:те)?)|(?:сгенерируй(?:те)?|сгенерировать|создай(?:те)?|создать|сделай(?:те)?|сделать|покажи(?:те)?|выдай(?:те)?|придумай(?:те)?\\s+и\\s+(?:нарисуй|сделай|создай))\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}'+_CL_IMG_NOUNS+'|(?:generate|create|make|render|paint|draw)\\s+(?:[a-z0-9-]+\\s+){0,3}(?:image|picture|photo|photograph|illustration|logo|art|artwork|portrait|poster|banner|avatar|wallpaper|sketch)|draw\\s+(?:me\\s+)?(?:an?\\s+)?)','i');
const _CL_IMG_EXCL_RE=/(\b(?:css|svg|canvas|html|matplotlib|chart\.js|echarts|plotly|mermaid|graphviz|react|three\.js)\b|(?:^|[\s,.;:!?])как\s+(?:нарисовать|сделать|создать|сгенерировать|отрисовать)|промпт[а-яё]*\s+(?:для|на)\s+(?:генерац|картин|изображ|фото|midjourney|flux|dall)|prompt\s+for\s+(?:image|midjourney|flux|dall))/i;
const _CL_DOC_NOUNS='(?:заявлен'+_CL_RUW+'*|жалоб'+_CL_RUW+'*|претензи'+_CL_RUW+'*|договор'+_CL_RUW+'*|соглашен'+_CL_RUW+'*|акт'+_CL_RUW+'*|доверенност'+_CL_RUW+'*|резюме|коммерческ'+_CL_RUW+'*\\s+предложен'+_CL_RUW+'*|приказ'+_CL_RUW+'*|докладн'+_CL_RUW+'*|объяснительн'+_CL_RUW+'*|характеристик'+_CL_RUW+'*|ходатайств'+_CL_RUW+'*|иск(?:ов'+_CL_RUW+'*\\s+заявлен'+_CL_RUW+'*|а|у|ом)?|расписк'+_CL_RUW+'*|уведомлен'+_CL_RUW+'*|обращен'+_CL_RUW+'*|справк'+_CL_RUW+'*|протокол'+_CL_RUW+'*|служебн'+_CL_RUW+'*\\s+записк'+_CL_RUW+'*|официальн'+_CL_RUW+'*\\s+письм'+_CL_RUW+'*|документ'+_CL_RUW+'*|отч[её]т'+_CL_RUW+'*|файл'+_CL_RUW+'*\\s+(?:pdf|docx|txt|pages|ворд|word)|pdf|docx|pages|ворд'+_CL_RUW+'*|word)';
const _CL_DOC_RE=new RegExp('(?:^|[\\s,.;:!?])((?:составь(?:те)?|составить|напиши(?:те)?|написать|подготовь(?:те)?|подготовить|сделай(?:те)?|сделать|оформи(?:те)?|оформить|сгенерируй(?:те)?|сгенерировать|создай(?:те)?|создать|сформируй(?:те)?|сформировать|выпиши(?:те)?)\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}'+_CL_DOC_NOUNS+'|(?:нужн[оаы]?|нужен|требуется)\\s+(?:[а-яёa-z0-9-]+\\s+){0,2}(?:заявлен'+_CL_RUW+'*|жалоб'+_CL_RUW+'*|претензи'+_CL_RUW+'*|договор'+_CL_RUW+'*|доверенност'+_CL_RUW+'*|расписк'+_CL_RUW+'*|резюме|ходатайств'+_CL_RUW+'*|акт\\s+|документ'+_CL_RUW+'*)|(?:сохрани(?:те)?|экспортируй(?:те)?|выгрузи(?:те)?)\\s+(?:в|как)\\s+(?:pdf|docx|txt|pages|файл|документ)|в\\s+формате\\s+(?:pdf|docx|txt|pages)|(?:export|save)\\s+(?:as|to)\\s+(?:pdf|docx|txt|pages)|(?:generate|create|draft|write|prepare)\\s+(?:[a-z0-9-]+\\s+){0,3}(?:document|report|contract|agreement|complaint|application|letter|resume|cv|pdf|docx|pages))','i');
const _CL_DOC_EXCL_RE=/(?:^|[\s,.;:!?])(?:как\s+(?:написать|составить|оформить|подготовить|сделать|подать)|что\s+такое\s+(?:договор|акт|заявлен|жалоб|претензи|доверенност)|проверь(?:те)?\s+(?:договор|документ|заявлен)|разбери(?:те)?\s+(?:договор|документ))/i;
const _CL_WEB_RE=new RegExp('(?:^|[\\s,.;:!?])((?:погугли(?:те)?|загугли(?:те)?|в\\s+интернет[еа]?|в\\s+сети|в\\s+гугл[еа]?|в\\s+яндекс[еа]?)|(?:найди(?:те)?|найти|поищи(?:те)?|поискать|посмотри(?:те)?|проверь(?:те)?|узнай(?:те)?)\\s+(?:[а-яёa-z0-9-]+\\s+){0,3}(?:в\\s+(?:интернет|сет[иь]|гугл|яндекс|веб)|информац'+_CL_RUW+'*|новост'+_CL_RUW+'*|цен[ауы]?|курс'+_CL_RUW+'*|погод'+_CL_RUW+'*|отзыв'+_CL_RUW+'*|сайт'+_CL_RUW+'*|расписан'+_CL_RUW+'*|контакт'+_CL_RUW+'*|адрес'+_CL_RUW+'*|телефон'+_CL_RUW+'*)|(?:свеж'+_CL_RUW+'*|последн'+_CL_RUW+'*|главн'+_CL_RUW+'*|актуальн'+_CL_RUW+'*|сегодняшн'+_CL_RUW+'*)\\s+новост'+_CL_RUW+'*|новост'+_CL_RUW+'*\\s+(?:за\\s+)?(?:сегодня|вчера|мир'+_CL_RUW+'*|росси'+_CL_RUW+'*|недел'+_CL_RUW+'*)|что\\s+(?:произошло|случилось|нового)\\s+(?:сегодня|вчера|в\\s+мире|сейчас)|(?:прогноз\\s+погод'+_CL_RUW+'*|(?:какая|какой|будет|сколько)\\s+(?:[а-яё-]+\\s+){0,2}погод'+_CL_RUW+'*|погод[ауеы]\\s+(?:в|на|сейчас|сегодня|завтра|утром|вечером|[а-яё]{3,}))|(?:курс\\s+(?:[а-яёa-z0-9-]+\\s+){0,2}(?:доллар'+_CL_RUW+'*|евро|рубл'+_CL_RUW+'*|юан'+_CL_RUW+'*|фунт'+_CL_RUW+'*|биткоин'+_CL_RUW+'*|эфир'+_CL_RUW+'*|btc|eth|usdt|usd|eur|валют'+_CL_RUW+'*|крипт'+_CL_RUW+'*)|какой\\s+(?:сейчас|сегодня)\\s+курс)|сколько\\s+(?:сейчас\\s+|сегодня\\s+)?сто[ия]т\\s+(?:доллар|евро|биткоин|btc|eth|акци|золот|нефт|iphone|айфон|macbook|ps5|квадратн|билет|[а-яёa-z0-9-]+)|актуальн'+_CL_RUW+'*\\s+(?:цен'+_CL_RUW+'*|тариф'+_CL_RUW+'*|верси'+_CL_RUW+'*|расписан'+_CL_RUW+'*|курс'+_CL_RUW+'*|ставк'+_CL_RUW+'*|данн'+_CL_RUW+'*|информац'+_CL_RUW+'*)|кто\\s+(?:сейчас|ныне|сегодня)\\s+(?:президент|премьер|мэр|глава|тренер|чемпион)|(?:какой\\s+)?сч[её]т\\s+матча|результат'+_CL_RUW+'*\\s+(?:матч'+_CL_RUW+'*|игр'+_CL_RUW+'*|выбор'+_CL_RUW+'*)|когда\\s+(?:выйдет|выходит|вышел|состоится|начн[её]тся)\\s+|search\\s+(?:the\\s+)?web|google\\s+(?:it|this)|look\\s+up|latest\\s+news|current\\s+(?:price|weather|rate)|weather\\s+in|exchange\\s+rate|what\\s+happened\\s+today)','i');
/* «Карточные» запросы (погода / курсы и котировки / расписание / товар и цена / место и часы работы) — нужен поиск в сети и виджет */
const _CL_CARD_RE=/(?:^|[\s,.;:!?])(?:прогноз\s+погод[а-яё]*|погод[ауеы]\s+(?:в|во|на|сейчас|сегодня|завтра|послезавтра)|температур[ауы]\s+(?:воздуха|на\s+улице|сейчас|сегодня|завтра|в\s+[а-яё]{3,})|weather\s+(?:in|for|today|tomorrow)|курс[ауы]?\s+(?:[а-яёa-z0-9/$-]+\s+){0,2}(?:доллар[а-яё]*|евро|рубл[а-яё]*|юан[а-яё]*|фунт[а-яё]*|биткоин[а-яё]*|эфир[а-яё]*|btc|eth|usdt|usd|eur|rub|валют[а-яё]*|крипт[а-яё]*)|котировк[иа]|цен[аы]\s+акци[ий]|\b(?:usd|eur|btc|eth)\s*[\/-]\s*(?:rub|usd|eur|usdt)\b|расписани[еяю]\s+(?:поезд[а-яё]*|электрич[а-яё]*|автобус[а-яё]*|рейс[а-яё]*|самол[её]т[а-яё]*)|(?:статус|табло)\s+рейс[а-яё]*|рейс\s+[a-zа-я]{1,3}[-\s]?\d{2,5}\b|flight\s+(?:status|schedule)|(?:сколько\s+(?:сейчас\s+)?сто[ия]т|цен[аы]\s+на|где\s+купить)\s+(?:iphone|айфон|macbook|ipad|airpods|samsung|galaxy|xiaomi|pixel|ps5|playstation|xbox|смартфон[а-яё]*|ноутбук[а-яё]*|наушник[а-яё]*|телевизор[а-яё]*|видеокарт[а-яё]*)|(?:адрес|часы\s+работы|режим\s+работы|график\s+работы|телефон|где\s+находится)\s+(?:кафе|ресторан[а-яё]*|кофейн[а-яё]*|бар|аптек[а-яё]*|магазин[а-яё]*|музе[яй]|кинотеатр[а-яё]*|клиник[а-яё]*|отел[яь]|гостиниц[а-яё]*))/i;
const _CL_CODE_RE=/(```|\b(?:function|const|let|var|class|import|export|async|await|SELECT\s+.+\s+FROM|CREATE\s+TABLE|def\s+\w+|public\s+static|console\.log|docker|kubernetes|nginx|git\s+|npm\s+|pip\s+|regex|typescript|javascript|python|golang|rust|kotlin|swift|solidity|graphql)\b|напиши\s+(?:код|скрипт|функци|запрос\s+sql|программ)|исправь\s+(?:баг|ошибк|код)|рефакторинг|отладк)/i;
const _CL_REASON_RE=/(докажи|теорем|пошагов(?:ый|ое)\s+(?:анализ|разбор|план)|глубок(?:ий|ое)\s+анализ|сравни\s+подробно|архитектур(?:а|у|ное)|бизнес-?план|стратеги(?:я|ю)|математическ|дифференциальн|интеграл|сложн(?:ая|ый)\s+задач|analyze\s+in\s+depth|step[- ]by[- ]step\s+proof|architecture\s+design|trade-?offs)/i;
function clientClassifyTask(text){
  const s=String(text||'').trim();
  const intents=[];
  if(_CL_IMG_RE.test(s)&&!_CL_IMG_EXCL_RE.test(s))intents.push('generate_image');
  if(_CL_DOC_RE.test(s)&&!_CL_DOC_EXCL_RE.test(s)&&intents.indexOf('generate_image')<0)intents.push('generate_document');
  if(_CL_WEB_RE.test(s)||(_CL_CARD_RE.test(s)&&!_CL_CODE_RE.test(s)))intents.push('web_search');
  let task='simple_chat';
  if(_CL_CODE_RE.test(s))task='coding';
  else if(_CL_REASON_RE.test(s)||s.length>=480)task='deep_reasoning';
  return {task:task,intents:intents,engine:'local'};
}

/* реальное описание провайдера: для системного слота берём тип/флаги того провайдера, что указан в коде */
const provOf=pid=>{if(pid==='managed'){const m=S.providers.managed.meta;return (m&&PROV[m.provider])||PROV.managed}return PROV[pid]};
const IS_DEV=window.location.pathname==='/tg-ai-chat/dev'||window.location.pathname.startsWith('/tg-ai-chat/dev/');
const CLOUD_API=IS_DEV?'https://tg-ai-chat-dev.itsalexoncc.workers.dev':'https://tg-ai-api.itsalexoncc.workers.dev';
const APP_LINK='https://t.me/Ghataimodel_bot';   // если у Mini App есть короткое имя: https://t.me/Ghataimodel_bot/ИМЯ_APP
/* Базовый промпт: добавляется к каждому запросу у всех пользователей. Свой промпт из настроек дописывается после него. */
const DEFAULT_SYSTEM='';   // по умолчанию базового промпта нет; его задаёт администратор на сервере
let remoteSystem=null,isAdmin=false,unreadFeedback=0;   // базовый промпт с сервера, признак администратора и число новых отзывов
let adminProviders=[],adminSecrets={};   // провайдеры с настроенными секретами Worker для админа (только ID, без ключей)
let adminNotify={req:true,rev:true};
let adminTracesEnabled=true;
let serverVoice={enabled:false,stt:false,tts:false,byok_free_stt:false,byok_free_tts:false,stt_label:'',tts_label:'',stt_credits:0,tts_per_100_credits:0};
let voiceMode=false;
const VOICE_SYSTEM_ADDON='Ты сейчас в живом голосовом звонке. Отвечай ОЧЕНЬ кратко: максимум 1–3 коротких разговорных предложения (до 45 слов), сразу по сути, без длинных вступлений, без списков, таблиц, markdown и звёздочек — текст сразу озвучивается вслух. Если вопрос объёмный, дай краткую суть и спроси, рассказать ли подробнее.';
const sysPrompt=()=>{
  const base=remoteSystem!==null?remoteSystem:DEFAULT_SYSTEM;
  const u=(S.system||'').trim();
  const proj=(typeof cur==='object'&&cur&&cur.projectId&&typeof getProject==='function')?getProject(cur.projectId):null;
  const pi=(proj&&proj.instructions&&proj.instructions.trim())?('Инструкции проекта «'+proj.name+'»:\n'+proj.instructions.trim()):'';
  const v=voiceMode?VOICE_SYSTEM_ADDON:'';
  return [base,u,pi,v].filter(Boolean).join('\n\n').trim();
};
/* ---------- Система контекста и памяти (D1, привязка к пользователю) ---------- */
const MEM_CAT_LABELS={profile:'Профиль',preference:'Предпочтения',style:'Стиль общения',task:'Задачи',detail:'Детали'};
const MEM={loaded:false,loading:false,settings:{auto_remember:true,cross_chat:true},facts:[],count:0,ts:0};
async function loadMemory(force){
  if(!tg||!tg.initData)return MEM;
  if(MEM.loading)return MEM;
  if(!force&&MEM.loaded&&Date.now()-MEM.ts<45000)return MEM;
  MEM.loading=true;
  try{
    const j=await cloudJson('GET','/memory');
    if(j&&j.ok){
      MEM.settings={
        auto_remember:!(j.settings&&j.settings.auto_remember===false),
        cross_chat:!(j.settings&&j.settings.cross_chat===false)
      };
      MEM.facts=Array.isArray(j.facts)?j.facts:[];
      MEM.count=typeof j.count==='number'?j.count:MEM.facts.length;
      MEM.loaded=true;
      MEM.ts=Date.now();
    }
  }catch(e){}
  finally{MEM.loading=false}
  return MEM;
}
function clientSummarizeLocal(messages,prevSummary,maxLen){
  maxLen=maxLen||1100;
  const parts=[];
  const prev=String(prevSummary||'').trim();
  if(prev)parts.push(prev);
  (Array.isArray(messages)?messages:[]).forEach(m=>{
    if(!m||!m.content)return;
    const role=m.role==='assistant'?'Ассистент':'Пользователь';
    const clean=String(m.content).replace(/\s+/g,' ').trim();
    if(!clean)return;
    parts.push(role+': '+(clean.length>140?clean.slice(0,139).trimEnd()+'…':clean));
  });
  if(!parts.length)return '';
  const joined=parts.join('\n');
  if(joined.length<=maxLen)return joined;
  if(prev){
    const headLen=Math.min(320,prev.length);
    const tailLen=Math.max(260,maxLen-headLen-8);
    return prev.slice(0,headLen).trimEnd()+'\n…\n'+joined.slice(-tailLen).trimStart();
  }
  return '…\n'+joined.slice(-(maxLen-2)).trimStart();
}
function clientMayContainFact(text){
  const s=String(text||'').trim();
  if(s.length<10)return false;
  if(s.endsWith('?')&&s.length<45)return false;
  return /(?:^|[\s,])(?:меня\s+зовут|зови\s+меня|я\s+(?:(?:всегда|очень|сильно|безумно|просто|обычно)\s+){0,2}(?:живу|работаю|учусь|занимаюсь|делаю|пишу|использую|люблю|обожаю|ненавижу|не\s+люблю|предпочитаю|не\s+переношу|хочу|планирую)|мне\s+(?:очень\s+|сильно\s+)?(?:нравится|не\s+нравится)|мой\s+(?:проект|бизнес|город|возраст|опыт|стек)|моя\s+(?:работа|профессия|цель|задача|компания|команда)|мои\s+(?:предпочтения|интересы|цели)|запомни|отвечай\s+(?:кратко|подробно|на\s+)|пиши\s+(?:кратко|подробно|на\s+)|обращайся\s+|my\s+name|call\s+me|i\s+(?:really\s+)?(?:live|work|use|prefer|like|love|hate|am\s+a)|remember\s+that|my\s+(?:project|goal|job))/i.test(s)||s.length>=60;
}
function ctxCharBudget(model){
  const m=String(model||'').toLowerCase();
  if(/(claude|gemini-2\.5|gemini-3|gpt-4\.1|gpt-5|o3|o4|grok-4)/.test(m))return 48000;
  if(/(gpt-4o|deepseek|mistral-large|qwen)/.test(m))return 32000;
  return 22000;
}
let configLoaded=false,configInFlight=null;
function loadConfig(){
  if(configLoaded)return Promise.resolve();
  if(configInFlight)return configInFlight;
  configInFlight=(async function(){
    try{
      if(!window.Telegram||!window.Telegram.WebApp||!window.Telegram.WebApp.initData)return;
      const r=await fetch(CLOUD_API+'/config',{headers:{'X-Telegram-Init-Data':window.Telegram.WebApp.initData}});
      if(!r.ok)return;
      const j=await r.json();
      configLoaded=true;
      if(typeof j.system_prompt==='string')remoteSystem=j.system_prompt;
      isAdmin=!!j.admin;
      adminProviders=isAdmin&&Array.isArray(j.admin_providers)?j.admin_providers.slice():[];
      adminSecrets=isAdmin&&j.admin_secrets&&typeof j.admin_secrets==='object'?Object.assign({},j.admin_secrets):{};
      if(isAdmin&&adminProviders.length&&typeof S==='object'&&S&&S.providers){
        adminProviders.forEach(pid=>{if(S.providers[pid])S.providers[pid].key=''});
      }
      if(typeof j.unread_feedback==='number')unreadFeedback=Math.max(0,j.unread_feedback);
      if(j.admin_notify&&typeof j.admin_notify==='object')adminNotify={req:j.admin_notify.req!==false,rev:j.admin_notify.rev!==false};
      if(typeof j.admin_traces_enabled==='boolean')adminTracesEnabled=j.admin_traces_enabled;
      if(j.voice&&typeof j.voice==='object')serverVoice=Object.assign({},serverVoice,j.voice);
      if(j.tier_pricing&&typeof applyTierPricing==='function')applyTierPricing(j.tier_pricing);
      if('seasonal_theme' in j&&typeof applySeasonalTheme==='function')applySeasonalTheme(j.seasonal_theme||null,true);
      if(isAdmin&&adminProviders.length){
        if(typeof cur==='object'&&cur&&typeof avail==='function'){
          const av=avail();
          if((!cur.model||av.indexOf(cur.model)<0)&&av.length){
            cur.model=av.indexOf(S.lastModel)>=0?S.lastModel:av[0];
            if(typeof renderTop==='function')renderTop();
          }
        }
        if(typeof connOpen!=='undefined'&&connOpen&&typeof hasSetup==='function'&&hasSetup()&&typeof closeConn==='function')closeConn();
      }
      syncFbBadges();
      if(typeof syncNotifySw==='function')syncNotifySw();
      if(typeof syncDrawerWal==='function')syncDrawerWal();
      if($('#settings')&&$('#settings').classList.contains('open'))renderSettings();
      if($('#manual')&&$('#manual').classList.contains('open')&&typeof renderProvs==='function')renderProvs();
      if(isAdmin&&typeof bgReady!=='undefined'&&bgReady&&typeof bgPreloadAdmin==='function')bgPreloadAdmin();
    }catch(e){}
    finally{configInFlight=null}
  })();
  return configInFlight;
}
const configP=loadConfig();

/* Безопасный повтор запросов к своему серверу при кратковременном обрыве сети или 502/503/504.
   Повторяются только идемпотентные методы (GET/PUT/DELETE/HEAD), 4xx и 500 никогда не скрываются. */
const RETRY_METHODS=new Set(['GET','PUT','DELETE','HEAD']);
const RETRY_STATUSES=new Set([502,503,504]);
async function fetchRetry(url,init,opts){
  init=init||{};opts=opts||{};
  const method=String(init.method||'GET').toUpperCase();
  const canRetry=opts.retry!=null?!!opts.retry:RETRY_METHODS.has(method);
  const maxTries=canRetry?(opts.tries||3):1;
  const timeoutMs=opts.timeoutMs||18000;
  const extSig=opts.signal||init.signal||null;
  if(extSig&&extSig.aborted){
    throw Object.assign(new Error('Aborted'),{name:'AbortError'});
  }
  let lastErr=null;
  for(let attempt=0;attempt<maxTries;attempt++){
    if(attempt>0)await new Promise(r=>setTimeout(r,attempt===1?600:1400));
    if(extSig&&extSig.aborted){
      throw Object.assign(new Error('Aborted'),{name:'AbortError'});
    }
    const ctrl=typeof AbortController!=='undefined'?new AbortController():null;
    let timedOut=false;
    const onExtAbort=extSig&&ctrl?()=>{try{ctrl.abort()}catch(e){}}:null;
    if(extSig&&onExtAbort){
      try{extSig.addEventListener('abort',onExtAbort,{once:true})}catch(e){}
    }
    const t=ctrl?setTimeout(()=>{timedOut=true;try{ctrl.abort()}catch(e){}},timeoutMs):0;
    const cleanup=()=>{
      if(t)clearTimeout(t);
      if(extSig&&onExtAbort){try{extSig.removeEventListener('abort',onExtAbort)}catch(e){}}
    };
    try{
      const res=await fetch(url,ctrl?Object.assign({},init,{signal:ctrl.signal}):init);
      cleanup();
      if(canRetry&&RETRY_STATUSES.has(res.status)&&attempt+1<maxTries){
        try{res.body&&res.body.cancel&&res.body.cancel()}catch(e){}
        continue;
      }
      return res;
    }catch(e){
      cleanup();
      if(extSig&&extSig.aborted)throw e;
      const isTimeout=timedOut;
      const err=isTimeout?Object.assign(new Error('timeout'),{status:504,raw:'Превышено время ожидания сервера'}):e;
      lastErr=err;
      if(!canRetry||attempt+1>=maxTries)throw err;
    }
  }
  throw lastErr||new TypeError('network');
}

async function cloudKeyRequest(method,provider,key){
  if(!tg||!tg.initData)throw needTg();
  const query=(method==='GET'||method==='DELETE')?'?provider='+encodeURIComponent(provider):'';
  const options={method,headers:{'X-Telegram-Init-Data':tg.initData}};
  if(method==='PUT'){
    options.headers['Content-Type']='application/json';
    options.body=JSON.stringify({provider,key});
  }
  const res=await fetchRetry(CLOUD_API+'/keys'+query,options);
  let data={};try{data=await res.json()}catch(e){}
  if(!res.ok)throw cloudErr(res,data);
  return data;
}

/* ---------- state ---------- */
const KEY=(IS_DEV?'dev.':'')+'tgai.state.v1';
const THEME_KEY=(IS_DEV?'dev.':'')+'tgai.theme.v1';
let currentTheme='dark';
try{currentTheme=localStorage.getItem(THEME_KEY)==='light'?'light':'dark'}catch(e){}

function parseRgba(str){
  const m=String(str||'').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)/);
  return m?[+m[1],+m[2],+m[3],m[4]!=null?+m[4]:1]:null;
}
function hexToRgb(h){
  const m=String(h||'').trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if(!m)return null;
  let x=m[1];if(x.length===3)x=x[0]+x[0]+x[1]+x[1]+x[2]+x[2];
  return [parseInt(x.slice(0,2),16),parseInt(x.slice(2,4),16),parseInt(x.slice(4,6),16)];
}
function syncTgChrome(){
  const defRgb=currentTheme==='light'?[248,250,252]:[11,13,18];
  const bgVar=document.documentElement.dataset.adminOpen==='1'?'--base-bg':'--bg';
  const cssBg=(getComputedStyle(document.documentElement).getPropertyValue(bgVar)||'').trim();
  const parsedBg=hexToRgb(cssBg)||parseRgba(cssBg)||defRgb;
  let rgb=[parsedBg[0],parsedBg[1],parsedBg[2]];
  const baseHex='#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
  const layers=['#scrim.on','#dlg.on:not(.context)','#dlg2.on','#viewer.on'];
  for(let i=0;i<layers.length;i++){
    const el=$(layers[i]);
    if(!el)continue;
    const ov=parseRgba(getComputedStyle(el).backgroundColor);
    if(ov&&ov[3]>0.01){
      const a=ov[3];
      rgb=[
        Math.max(0,Math.min(255,Math.round(ov[0]*a+rgb[0]*(1-a)))),
        Math.max(0,Math.min(255,Math.round(ov[1]*a+rgb[1]*(1-a)))),
        Math.max(0,Math.min(255,Math.round(ov[2]*a+rgb[2]*(1-a))))
      ];
    }
  }
  const hex='#'+rgb.map(v=>v.toString(16).padStart(2,'0')).join('');
  const meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',hex);
  try{
    if(tg){
      if(tg.setHeaderColor)tg.setHeaderColor(hex);
      if(tg.setBackgroundColor)tg.setBackgroundColor(baseHex);
      if(tg.setBottomBarColor)tg.setBottomBarColor(hex);
    }
  }catch(e){}
}
function applyTheme(){
  document.documentElement.dataset.theme=currentTheme;
  const sw=document.getElementById('themeToggle');
  if(sw){sw.setAttribute('aria-checked',String(currentTheme!=='light'));sw.setAttribute('aria-label',currentTheme==='light'?'Светлая тема':'Тёмная тема')}
  syncTgChrome();
}
if(window.MutationObserver){
  const tgChromeObs=new MutationObserver(syncTgChrome);
  ['#scrim','#dlg','#dlg2','#viewer'].forEach(sel=>{
    const el=$(sel);
    if(el)tgChromeObs.observe(el,{attributes:true,attributeFilter:['class']});
  });
}
applyTheme();
function setTheme(t){
  currentTheme=t==='light'?'light':'dark';
  try{localStorage.setItem(THEME_KEY,currentTheme)}catch(e){}
  applyTheme();
  if(typeof save==='function')save();
}
let S=null;
try{S=JSON.parse(localStorage.getItem(KEY)||'null')}catch(e){S=null}
S=Object.assign({providers:{},chats:[],projects:[],system:'',maxTokens:4096,lastModel:'',caps:{},webOn:{},deletedChats:{},byokRouting:normByokRouting(),settingsUpdated:0,cloudSyncedAt:0},S||{});
S.byokRouting=normByokRouting(S.byokRouting);
if(!Array.isArray(S.projects))S.projects=[];
if(!S.caps||typeof S.caps!=='object')S.caps={};
if(!S.webOn||typeof S.webOn!=='object')S.webOn={};
if(!S.deletedChats||typeof S.deletedChats!=='object')S.deletedChats={};
const PROJECT_COLORS=['#3b82f6','#8b5cf6','#ec4899','#f97316','#eab308','#22c55e','#06b6d4','#64748b'];
const PROJECT_ICONS=['folder','code','book','briefcase','th_stars','rocket','palette','lang'];
function normProject(raw){
  if(!raw||typeof raw!=='object')return null;
  const id=String(raw.id||'').trim().slice(0,80);
  if(!id)return null;
  const name=String(raw.name||'Проект').trim().slice(0,60)||'Проект';
  const color=PROJECT_COLORS.indexOf(raw.color)>=0?raw.color:PROJECT_COLORS[0];
  const icon=PROJECT_ICONS.indexOf(raw.icon)>=0?raw.icon:PROJECT_ICONS[0];
  const instructions=typeof raw.instructions==='string'?raw.instructions.trim().slice(0,2500):'';
  const created=Math.max(0,Number(raw.created)||Date.now());
  const updated=Math.max(created,Number(raw.updated)||created);
  const summary=typeof raw.summary==='string'?raw.summary.trim().slice(0,2800):'';
  const summaryUpdated=Math.max(0,Number(raw.summaryUpdated)||0);
  const summaryAuto=raw.summaryAuto!==false;
  const summaryVersion=Math.max(0,Math.round(Number(raw.summaryVersion)||0));
  const summaryHash=typeof raw.summaryHash==='string'?raw.summaryHash.slice(0,64):'';
  const summaryAiUpdated=Math.max(0,Number(raw.summaryAiUpdated)||0);
  const summaryDirtyMsgs=Math.max(0,Math.round(Number(raw.summaryDirtyMsgs)||0));
  const summaryDirtyChars=Math.max(0,Math.round(Number(raw.summaryDirtyChars)||0));
  const summaryPending=Array.isArray(raw.summaryPending)?raw.summaryPending.slice(-12).map(x=>{
    if(!x||typeof x!=='object')return null;
    const u=typeof x.u==='string'?x.u.trim().slice(0,380):'';
    const a=typeof x.a==='string'?x.a.trim().slice(0,380):'';
    if(!u&&!a)return null;
    return {
      cid:String(x.cid||'').trim().slice(0,80),
      ct:String(x.ct||'').trim().slice(0,80),
      u:u,
      a:a,
      ts:Math.max(0,Number(x.ts)||Date.now()),
      sal:Math.max(0,Number(x.sal)||0)
    };
  }).filter(Boolean):[];
  const files=Array.isArray(raw.files)?raw.files.slice(0,20).map(f=>{
    if(!f||typeof f!=='object'||!f.id)return null;
    return {
      id:String(f.id).trim().slice(0,80),
      name:String(f.name||'file').trim().slice(0,160),
      kind:String(f.kind||'text').trim().slice(0,20),
      type:String(f.type||'').trim().slice(0,80),
      size:Math.max(0,Math.round(Number(f.size)||0)),
      added:Math.max(0,Number(f.added)||Date.now()),
      chars:Math.max(0,Math.round(Number(f.chars)||0))
    };
  }).filter(Boolean):[];
  return {
    id:id,name:name,color:color,icon:icon,instructions:instructions,created:created,updated:updated,
    summary:summary,summaryUpdated:summaryUpdated,summaryAuto:summaryAuto,
    summaryVersion:summaryVersion,summaryHash:summaryHash,summaryAiUpdated:summaryAiUpdated,
    summaryDirtyMsgs:summaryDirtyMsgs,summaryDirtyChars:summaryDirtyChars,summaryPending:summaryPending,
    files:files
  };
}
function normProjectMemoryUsage(raw){
  const r=(raw&&typeof raw==='object')?raw:{};
  const byProject={};
  if(r.byProject&&typeof r.byProject==='object'){
    Object.keys(r.byProject).slice(0,60).forEach(k=>{
      const p=r.byProject[k];
      if(!p||typeof p!=='object')return;
      byProject[k]={
        promptTokens:Math.max(0,Math.round(Number(p.promptTokens)||0)),
        completionTokens:Math.max(0,Math.round(Number(p.completionTokens)||0)),
        costUsd:Math.max(0,Number(p.costUsd)||0),
        aiCalls:Math.max(0,Math.round(Number(p.aiCalls)||0)),
        localOps:Math.max(0,Math.round(Number(p.localOps)||0)),
        cacheHits:Math.max(0,Math.round(Number(p.cacheHits)||0)),
        skippedUpdates:Math.max(0,Math.round(Number(p.skippedUpdates)||0)),
        savedTokensEst:Math.max(0,Math.round(Number(p.savedTokensEst)||0))
      };
    });
  }
  return {
    promptTokens:Math.max(0,Math.round(Number(r.promptTokens)||0)),
    completionTokens:Math.max(0,Math.round(Number(r.completionTokens)||0)),
    costUsd:Math.max(0,Number(r.costUsd)||0),
    aiCalls:Math.max(0,Math.round(Number(r.aiCalls)||0)),
    localOps:Math.max(0,Math.round(Number(r.localOps)||0)),
    cacheHits:Math.max(0,Math.round(Number(r.cacheHits)||0)),
    skippedUpdates:Math.max(0,Math.round(Number(r.skippedUpdates)||0)),
    savedTokensEst:Math.max(0,Math.round(Number(r.savedTokensEst)||0)),
    byProject:byProject
  };
}
S.projects=S.projects.map(normProject).filter(Boolean).slice(0,60);
S.projectMemoryUsage=normProjectMemoryUsage(S.projectMemoryUsage);
function getProject(id){
  if(!id||!Array.isArray(S.projects))return null;
  const k=String(id);
  return S.projects.find(p=>p&&String(p.id)===k)||null;
}
function projectChats(pid){
  if(!pid||!Array.isArray(S.chats))return [];
  const k=String(pid);
  return S.chats.filter(c=>c&&String(c.projectId||'')===k).sort((a,b)=>(Number(b.updated)||0)-(Number(a.updated)||0));
}
PROVIDERS.forEach(p=>{S.providers[p.id]=Object.assign({key:'',base:'',name:'',limit:0,used:{in:0,out:0},by:{}},S.providers[p.id]||{})});
/* ---------- полная облачная синхронизация (настройки, модели, текстовая история чатов) ---------- */
let cloudSyncReady=false,cloudSyncTs=0,cloudSyncInflight=null,lastSettingsSnap='',settingsSyncT=0;
const chatSyncTimers=new Map();
function saveLocalOnly(){
  try{
    const stored=JSON.parse(JSON.stringify(S));
    PROVIDERS.forEach(p=>{if(stored.providers[p.id])stored.providers[p.id].key=''});
    (stored.chats||[]).forEach(ch=>{
      (ch.messages||[]).forEach(m=>{
        if(m&&m.docRef&&m.docData)delete m.docData;
      });
    });
    localStorage.setItem(KEY,JSON.stringify(stored));
  }catch(e){}
}
function extractCloudSettings(){
  const provs={};
  VISIBLE.forEach(p=>{
    const c=S.providers[p.id];
    if(!c)return;
    const o={};
    if(c.base)o.base=c.base;
    if(p.custom&&c.name)o.name=c.name;
    if(c.limit)o.limit=c.limit;
    if(Array.isArray(c.models))o.models=c.models.slice();
    if(Array.isArray(c.enabled))o.enabled=c.enabled.slice();
    if(c.used&&(c.used.in||c.used.out))o.used={in:Math.max(0,Number(c.used.in)||0),out:Math.max(0,Number(c.used.out)||0)};
    if(c.by&&Object.keys(c.by).length)o.by=c.by;
    if(Object.keys(o).length)provs[p.id]=o;
  });
  const projs=(Array.isArray(S.projects)?S.projects:[]).map(p=>{
    const np=normProject(p);
    if(!np)return null;
    delete np.summaryPending;
    return np;
  }).filter(Boolean).slice(0,60);
  const chatProjects={};
  const projIds=new Set(projs.map(p=>p.id));
  (Array.isArray(S.chats)?S.chats:[]).forEach(c=>{
    if(c&&c.id&&c.projectId&&projIds.has(String(c.projectId)))chatProjects[String(c.id)]=String(c.projectId);
  });
  return {
    v:1,
    providers:provs,
    system:S.system||'',
    maxTokens:S.maxTokens||4096,
    lastModel:S.lastModel||'',
    webOn:S.webOn&&typeof S.webOn==='object'?S.webOn:{},
    byokRouting:normByokRouting(S.byokRouting),
    theme:currentTheme,
    projects:projs,
    chatProjects:chatProjects
  };
}
function settingsFingerprint(){
  try{return JSON.stringify(extractCloudSettings())}catch(e){return ''}
}
function hasMeaningfulLocalSettings(){
  if((S.system||'').trim()||(S.maxTokens&&S.maxTokens!==4096))return true;
  if(Array.isArray(S.projects)&&S.projects.length>0)return true;
  if(S.webOn&&Object.keys(S.webOn).length)return true;
  if(S.byokRouting&&S.byokRouting.enabled)return true;
  return VISIBLE.some(p=>{
    const c=S.providers[p.id];
    if(!c)return false;
    return !!(c.base||(p.custom&&c.name)||c.limit>0||Array.isArray(c.models)||Array.isArray(c.enabled)||(c.used&&(c.used.in||c.used.out)));
  });
}
function applyCloudSettings(cs,ts){
  if(!cs||typeof cs!=='object')return;
  const provs=cs.providers||{};
  VISIBLE.forEach(p=>{
    const c=S.providers[p.id],r=provs[p.id];
    if(r&&typeof r==='object'){
      c.base=typeof r.base==='string'?r.base:'';
      if(p.custom)c.name=typeof r.name==='string'?r.name:'';
      c.limit=Math.max(0,Number(r.limit)||0);
      if(Array.isArray(r.models))c.models=r.models.slice();
      else delete c.models;
      if(Array.isArray(r.enabled))c.enabled=r.enabled.slice();
      else delete c.enabled;
      if(r.used&&typeof r.used==='object')c.used={in:Math.max(0,Number(r.used.in)||0),out:Math.max(0,Number(r.used.out)||0)};
      else c.used={in:0,out:0};
      if(r.by&&typeof r.by==='object')c.by=r.by;
      else c.by={};
    }else{
      c.base='';
      if(p.custom)c.name='';
      c.limit=0;
      delete c.models;
      delete c.enabled;
      c.used={in:0,out:0};
      c.by={};
    }
  });
  if(typeof cs.system==='string')S.system=cs.system;
  if(Number.isFinite(Number(cs.maxTokens))&&Number(cs.maxTokens)>=0)S.maxTokens=Number(cs.maxTokens);
  if(typeof cs.lastModel==='string')S.lastModel=cs.lastModel;
  S.webOn=(cs.webOn&&typeof cs.webOn==='object')?Object.assign({},cs.webOn):{};
  S.byokRouting=normByokRouting(cs.byokRouting);
  if(Array.isArray(cs.projects)){
    S.projects=cs.projects.map(normProject).filter(Boolean).slice(0,60);
    if(cs.chatProjects&&typeof cs.chatProjects==='object'){
      const validPids=new Set(S.projects.map(p=>p.id));
      (Array.isArray(S.chats)?S.chats:[]).forEach(c=>{
        if(!c||!c.id)return;
        const mapped=cs.chatProjects[String(c.id)];
        if(mapped&&validPids.has(String(mapped)))c.projectId=String(mapped);
        else if(c.projectId&&!validPids.has(String(c.projectId)))delete c.projectId;
      });
    }
  }
  if((cs.theme==='light'||cs.theme==='dark')&&cs.theme!==currentTheme){
    currentTheme=cs.theme;
    try{localStorage.setItem(THEME_KEY,currentTheme)}catch(e){}
    applyTheme();
  }
  S.settingsUpdated=Number(ts)||Date.now();
  lastSettingsSnap=settingsFingerprint();
}
async function pushCloudSettings(){
  if(!tg||!tg.initData)return;
  const payload=extractCloudSettings();
  lastSettingsSnap=JSON.stringify(payload);
  try{
    const r=await cloudJson('PUT','/sync/settings',{settings:payload,updated_at:S.settingsUpdated||Date.now()});
    if(r&&r.updated_at){S.settingsUpdated=r.updated_at;saveLocalOnly()}
  }catch(e){}
}
function scheduleSettingsSync(){
  if(!cloudSyncReady||!tg||!tg.initData)return;
  clearTimeout(settingsSyncT);
  settingsSyncT=setTimeout(()=>{pushCloudSettings()},900);
}
function cleanImgMetaForCloud(raw){
  if(!raw||typeof raw!=='object')return null;
  const o={};
  if(typeof raw.prompt==='string'&&raw.prompt.trim()){
    o.prompt=raw.prompt.trim().replace(/data:[a-z0-9.+\/-]{3,40};base64,[A-Za-z0-9+\/=\r\n]{100,}/gi,'[изображение]').slice(0,400);
  }
  if(Array.isArray(raw.history)&&raw.history.length){
    o.history=raw.history.slice(-8).filter(x=>typeof x==='string'&&x.trim()).map(x=>x.trim().slice(0,200));
    if(!o.history.length)delete o.history;
  }
  if(raw.provider)o.provider=String(raw.provider).slice(0,40);
  if(raw.model)o.model=String(raw.model).slice(0,120);
  if(typeof raw.fromSystem==='boolean')o.fromSystem=raw.fromSystem;
  if(raw.attId)o.attId=String(raw.attId).slice(0,80);
  if(typeof raw.url==='string'&&/^https?:\/\//i.test(raw.url))o.url=raw.url.slice(0,400);
  return Object.keys(o).length?o:null;
}
function cleanDocRefForCloud(m){
  const ref=m&&m.docRef&&typeof m.docRef==='object'?m.docRef:(m&&m.docData&&typeof m.docData==='object'?{id:m.docData.id||'',title:m.docData.title||'Документ',subtitle:m.docData.subtitle||'',ext:m.docData.format||'docx',summary:m.docData.summary||''}:null);
  if(!ref)return null;
  const o={id:String(ref.id||'').slice(0,80),title:String(ref.title||'Документ').slice(0,140)};
  if(ref.subtitle)o.subtitle=String(ref.subtitle).slice(0,180);
  if(ref.ext)o.ext=String(ref.ext).slice(0,12);
  if(ref.summary)o.summary=String(ref.summary).slice(0,320);
  if(ref.fileId)o.fileId=String(ref.fileId).slice(0,80);
  if(Number.isFinite(Number(ref.size))&&Number(ref.size)>=0)o.size=Math.round(Number(ref.size));
  return (o.id||o.title)?o:null;
}
function cleanChatForCloud(c){
  if(!c||!c.id)return null;
  const msgs=(Array.isArray(c.messages)?c.messages:[]).map(m=>{
    const content=String(m.content||'').replace(/data:[a-z0-9.+\/-]{3,40};base64,[A-Za-z0-9+\/=\r\n]{120,}/gi,'[изображение]');
    const o={role:m.role==='assistant'?'assistant':'user',content:content};
    if(m.model)o.model=String(m.model);
    if(m.timestamp)o.timestamp=Number(m.timestamp)||0;
    if(m.widget&&typeof m.widget==='object'&&m.widget.widget_type)o.widget=m.widget;
    if(Array.isArray(m.sources)&&m.sources.length)o.sources=m.sources.slice(0,12).map(s=>({url:String(s.url||''),title:String(s.title||'')}));
    if(Array.isArray(m.attachments)&&m.attachments.length)o.attachments=m.attachments.map(a=>({id:a.id,name:a.name,type:a.type,kind:a.kind,size:a.size,from:a.from}));
    if(Array.isArray(m.files)&&m.files.length)o.files=m.files.map(a=>({id:a.id,name:a.name,type:a.type,kind:a.kind,size:a.size}));
    const dr=cleanDocRefForCloud(m);if(dr)o.docRef=dr;
    const im=cleanImgMetaForCloud(m.imgMeta);if(im)o.imgMeta=im;
    if(m.usage&&typeof m.usage==='object'){
      o.usage={
        prompt_tokens:Math.max(0,Math.round(Number(m.usage.prompt_tokens)||0)),
        completion_tokens:Math.max(0,Math.round(Number(m.usage.completion_tokens)||0)),
        total_tokens:Math.max(0,Math.round(Number(m.usage.total_tokens)||0)),
        cached_tokens:Math.max(0,Math.round(Number(m.usage.cached_tokens)||0)),
        estimated_prompt_tokens:Math.max(0,Math.round(Number(m.usage.estimated_prompt_tokens)||0)),
        saved_tokens:Math.max(0,Math.round(Number(m.usage.saved_tokens)||0)),
        source:m.usage.source==='api'?'api':'estimated'
      };
    }
    return o;
  });
  const out={id:String(c.id),title:String(c.title||'Новый чат').slice(0,120),model:String(c.model||''),updated:Number(c.updated)||Date.now(),messages:msgs};
  if(c.projectId)out.projectId=String(c.projectId).slice(0,80);
  if(typeof c.summary==='string'&&c.summary.trim())out.summary=c.summary.trim().slice(0,1200);
  if(Number(c.summaryCovered)>0)out.summaryCovered=Math.round(Number(c.summaryCovered));
  if(c.tokenStats&&typeof c.tokenStats==='object'){
    out.tokenStats={
      prompt:Math.max(0,Math.round(Number(c.tokenStats.prompt)||0)),
      completion:Math.max(0,Math.round(Number(c.tokenStats.completion)||0)),
      cached:Math.max(0,Math.round(Number(c.tokenStats.cached)||0)),
      saved_est:Math.max(0,Math.round(Number(c.tokenStats.saved_est)||0)),
      turns:Math.max(0,Math.round(Number(c.tokenStats.turns)||0))
    };
  }
  return out;
}
function syncPushChat(chat){
  if(!chat||!chat.id||!tg||!tg.initData)return;
  if(!chat.messages||!chat.messages.length)return;
  const id=String(chat.id);
  if(S.deletedChats&&S.deletedChats[id])delete S.deletedChats[id];
  clearTimeout(chatSyncTimers.get(id));
  chatSyncTimers.set(id,setTimeout(()=>{
    chatSyncTimers.delete(id);
    const curObj=S.chats.find(x=>String(x.id)===id);
    if(!curObj||!curObj.messages||!curObj.messages.length)return;
    const cleaned=cleanChatForCloud(curObj);
    if(cleaned)cloudJson('PUT','/sync/chats',{chats:[cleaned]}).catch(()=>{});
  },350));
}
async function syncPushChatsBatch(list){
  if(!list||!list.length||!tg||!tg.initData)return;
  const cleaned=list.map(cleanChatForCloud).filter(c=>c&&c.messages.length);
  for(let i=0;i<cleaned.length;i+=20){
    try{await cloudJson('PUT','/sync/chats',{chats:cleaned.slice(i,i+20)})}catch(e){break}
  }
}
function syncDeleteChat(id){
  if(!id)return;
  id=String(id);
  clearTimeout(chatSyncTimers.get(id));chatSyncTimers.delete(id);
  if(!S.deletedChats||typeof S.deletedChats!=='object')S.deletedChats={};
  S.deletedChats[id]=Date.now();
  saveLocalOnly();
  if(tg&&tg.initData)cloudJson('DELETE','/sync/chats/'+encodeURIComponent(id)).catch(()=>{});
}
function syncClearChats(ids){
  const now=Date.now();
  if(!S.deletedChats||typeof S.deletedChats!=='object')S.deletedChats={};
  (ids||[]).forEach(id=>{
    id=String(id);
    clearTimeout(chatSyncTimers.get(id));chatSyncTimers.delete(id);
    S.deletedChats[id]=now;
  });
  saveLocalOnly();
  if(tg&&tg.initData)cloudJson('DELETE','/sync/chats').catch(()=>{});
}
async function pullCloudSync(isBoot){
  if(!tg||!tg.initData)return;
  if(cloudSyncInflight)return cloudSyncInflight;
  const p=(async()=>{
    try{
      const reqs=[cloudJson('GET','/sync')];
      if(!isBoot){
        reqs.push(cloudJson('GET','/keys?all=1').catch(()=>null));
        if(isAvail('managed'))reqs.push(syncManaged().catch(()=>null));
      }
      const res=await Promise.all(reqs);
      const j=res[0];
      if(!j||typeof j!=='object')return;

      let uiChanged=false,chatsChanged=false,curUpdated=false,curDeleted=false;

      // При фоновом обновлении подхватываем и изменения API-ключей с других устройств
      const keysData=res[1];
      if(keysData&&keysData.keys&&typeof keysData.keys==='object'){
        VISIBLE.forEach(pr=>{
          if(isAdminServerProv(pr.id)){S.providers[pr.id].key='';return}
          const nextK=keysData.keys[pr.id]||'';
          if(S.providers[pr.id].key!==nextK){S.providers[pr.id].key=nextK;uiChanged=true}
        });
      }

      // 1. Синхронизация настроек, моделей, своих endpoint-ов и тумблеров поиска
      const remoteSettings=j.settings&&typeof j.settings==='object'?j.settings:null;
      const remoteTs=Number(j.settings_updated_at)||0;
      const localTs=Number(S.settingsUpdated)||0;
      if(remoteSettings){
        if(!S.cloudSyncedAt||remoteTs>localTs){
          const prevSnap=settingsFingerprint();
          applyCloudSettings(remoteSettings,remoteTs);
          if(settingsFingerprint()!==prevSnap)uiChanged=true;
        }else if(localTs>remoteTs){
          pushCloudSettings();
        }
      }else if(hasMeaningfulLocalSettings()){
        S.settingsUpdated=S.settingsUpdated||Date.now();
        pushCloudSettings();
      }
      cloudSyncReady=true;
      lastSettingsSnap=settingsFingerprint();

      // 2. Синхронизация текстовой истории чатов (слияние по chat.id и updated)
      const now=Date.now(),delCutoff=now-30*86400000;
      if(!S.deletedChats||typeof S.deletedChats!=='object')S.deletedChats={};
      Object.keys(S.deletedChats).forEach(k=>{if((Number(S.deletedChats[k])||0)<delCutoff)delete S.deletedChats[k]});

      const remoteDel=new Map();
      (Array.isArray(j.deleted_chats)?j.deleted_chats:[]).forEach(d=>{
        if(d&&d.id)remoteDel.set(String(d.id),Number(d.updated)||0);
      });
      const remoteMap=new Map();
      (Array.isArray(j.chats)?j.chats:[]).forEach(rc=>{
        if(rc&&rc.id)remoteMap.set(String(rc.id),rc);
      });

      // Отправляем в облако локальные удаления, которые ещё не дошли до сервера
      const pendingDels=[];
      Object.keys(S.deletedChats).forEach(id=>{
        const ldt=Number(S.deletedChats[id])||0;
        const rdt=remoteDel.get(id)||0;
        const rc=remoteMap.get(id);
        if(rc&&(Number(rc.updated)||0)>ldt){delete S.deletedChats[id];return}
        if(ldt>rdt&&(rc||!rdt))pendingDels.push(id);
      });
      if(pendingDels.length){
        Promise.all(pendingDels.slice(0,20).map(id=>cloudJson('DELETE','/sync/chats/'+encodeURIComponent(id)).catch(()=>{}))).catch(()=>{});
      }

      const localMap=new Map();
      S.chats.forEach(c=>{if(c&&c.id)localMap.set(String(c.id),c)});

      // Применяем пришедшие с сервера чаты
      const remoteChatProjects=(remoteSettings&&remoteSettings.chatProjects&&typeof remoteSettings.chatProjects==='object')?remoteSettings.chatProjects:null;
      remoteMap.forEach((rc,id)=>{
        const ldt=Number(S.deletedChats[id])||0;
        const rUpd=Number(rc.updated)||0;
        if(ldt&&ldt>=rUpd)return;
        if(busy&&cur&&String(cur.id)===id)return;
        const lc=localMap.get(id);
        const rMsgs=Array.isArray(rc.messages)?rc.messages:[];
        const rPid=(typeof rc.projectId==='string'&&rc.projectId.trim())?rc.projectId.trim():(remoteChatProjects&&remoteChatProjects[id]?String(remoteChatProjects[id]).trim():'');
        if(!lc){
          const added={id:id,title:rc.title||'Новый чат',model:rc.model||'',updated:rUpd,messages:rMsgs};
          if(rPid)added.projectId=rPid;
          if(typeof rc.summary==='string'&&rc.summary)added.summary=rc.summary;
          if(Number(rc.summaryCovered)>0)added.summaryCovered=Math.round(Number(rc.summaryCovered));
          if(rc.tokenStats&&typeof rc.tokenStats==='object')added.tokenStats=rc.tokenStats;
          S.chats.push(added);
          localMap.set(id,added);
          chatsChanged=true;
        }else{
          const lUpd=Number(lc.updated)||0,lMsgs=Array.isArray(lc.messages)?lc.messages:[];
          if(rUpd>lUpd||(rUpd===lUpd&&rMsgs.length>lMsgs.length)){
            lc.title=rc.title||lc.title;
            lc.model=rc.model||lc.model;
            lc.updated=rUpd;
            lc.messages=rMsgs;
            if(rPid)lc.projectId=rPid;
            else if(remoteTs>localTs)delete lc.projectId;
            if(typeof rc.summary==='string'&&rc.summary)lc.summary=rc.summary;
            if(Number(rc.summaryCovered)>0)lc.summaryCovered=Math.round(Number(rc.summaryCovered));
            if(rc.tokenStats&&typeof rc.tokenStats==='object')lc.tokenStats=rc.tokenStats;
            chatsChanged=true;
            if(cur&&String(cur.id)===id)curUpdated=true;
          }
        }
      });

      // Применяем удалённые на других устройствах чаты
      remoteDel.forEach((dUpd,id)=>{
        const lc=localMap.get(id);
        if(!lc)return;
        if(busy&&cur&&String(cur.id)===id)return;
        if((Number(lc.updated)||0)<=dUpd){
          if(typeof fileDel==='function'&&typeof chatFileIds==='function')fileDel(chatFileIds(lc));
          S.chats=S.chats.filter(x=>String(x.id)!==id);
          localMap.delete(id);
          chatsChanged=true;
          if(cur&&String(cur.id)===id)curDeleted=true;
        }
      });

      S.chats.sort((a,b)=>(Number(b.updated)||0)-(Number(a.updated)||0));

      // Выгружаем в облако локальные чаты, которых ещё нет на сервере или которые новее
      const toPush=[];
      S.chats.forEach(lc=>{
        if(!lc||!lc.id||!lc.messages||!lc.messages.length)return;
        const id=String(lc.id),lUpd=Number(lc.updated)||0;
        const dUpd=remoteDel.get(id)||0;
        if(dUpd&&dUpd>=lUpd)return;
        const rc=remoteMap.get(id);
        if(!rc||lUpd>(Number(rc.updated)||0))toPush.push(lc);
      });
      if(toPush.length)syncPushChatsBatch(toPush).catch(()=>{});

      S.cloudSyncedAt=now;
      cloudSyncTs=now;
      saveLocalOnly();

      if(!isBoot){
        if(cur&&typeof avail==='function'){
          const av=avail();
          if((!cur.model||!av.includes(cur.model))&&av.length){
            cur.model=av.includes(S.lastModel)?S.lastModel:av[0];
            uiChanged=true;
          }
        }
        if(curDeleted&&!busy&&typeof newChat==='function')newChat();
        else if(curUpdated&&!busy&&typeof renderMsgs==='function')renderMsgs();
        if(uiChanged&&typeof renderTop==='function')renderTop();
        if((chatsChanged||uiChanged)&&typeof renderDrawer==='function')renderDrawer();
        if((chatsChanged||uiChanged)&&typeof renderDrawerProjects==='function')renderDrawerProjects();
        if((chatsChanged||uiChanged)&&$('#projectsPage')&&$('#projectsPage').classList.contains('open')&&typeof renderProjectsPage==='function')renderProjectsPage();
        if((chatsChanged||uiChanged)&&$('#projectPage')&&$('#projectPage').classList.contains('open')&&typeof renderProjectPage==='function')renderProjectPage();
        if(uiChanged&&typeof popOpen!=='undefined'&&popOpen&&typeof closePicker==='function'&&typeof openPicker==='function'){closePicker();openPicker()}
        if(uiChanged&&$('#settings')&&$('#settings').classList.contains('open')&&typeof renderSettings==='function')renderSettings();
        if(uiChanged&&$('#manual')&&$('#manual').classList.contains('open')&&typeof renderProvs==='function')renderProvs();
      }
    }catch(e){
      // Если воркер ещё старой версии (404 на /sync) — не ломаем работу приложения
      if(e&&e.status===404){cloudSyncReady=false}
    }finally{
      cloudSyncInflight=null;
    }
  })();
  cloudSyncInflight=p;
  return p;
}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&!busy&&tg&&tg.initData&&Date.now()-cloudSyncTs>20000){
    pullCloudSync(false).catch(()=>{});
  }
});
let saveT;const save=()=>{clearTimeout(saveT);saveT=setTimeout(()=>{saveLocalOnly();if(cloudSyncReady){const fp=settingsFingerprint();if(fp!==lastSettingsSnap){lastSettingsSnap=fp;S.settingsUpdated=Date.now();scheduleSettingsSync()}}},150)};
/* Однократная очистка старых залипших блокировок веб-поиска в localStorage */
if(S.webCapsVer!==2){
  Object.keys(S.caps).forEach(k=>{if(S.caps[k]&&S.caps[k].web!=null)delete S.caps[k].web});
  S.webCapsVer=2;save();
}
async function saveCloudKey(provider,key){
  try{
    if(key)await cloudKeyRequest('PUT',provider,key);
    else await cloudKeyRequest('DELETE',provider);
    clearWebCaps(provider);
    toast(key?'API ключ сохранён в облаке':'API ключ удалён из облака');
  }catch(e){showError(e,{where:'cloud',title:'Не удалось сохранить ключ',retry:true}).then(a=>{if(a==='retry')saveCloudKey(provider,key)})}
}
/* статус системного подключения с сервера (только имя, лимит и список моделей — без ключа и адреса) */
let managedSyncTs=0;
function setManagedMeta(d){
  const c=S.providers.managed,prev=c.meta;
  const initCr=Math.max(0,Number(d.initial_credits!=null?d.initial_credits:d.limit)||0);
  const nextModels=Array.isArray(d.models)?d.models:[];
  const curModels=Array.isArray(c.models)?c.models:[];
  c.meta={provider:d.provider,name:d.name||'',limit:initCr};
  if(!prev||prev.provider!==d.provider||JSON.stringify(nextModels)!==JSON.stringify(curModels)){
    delete c.models;delete c.enabled;
    if(nextModels.length){c.models=nextModels.slice();c.enabled=nextModels.slice()}
    clearWebCaps('managed');
  }
  c.limit=initCr;
  if(d.credits&&typeof d.credits==='object'){
    c.credits=d.credits;
    if(typeof WAL==='object'&&WAL&&WAL.data)Object.assign(WAL.data,d.credits);
  }
  if(cur&&cur.model&&cur.model.indexOf('managed|')===0){
    const av=avail();
    if(!av.includes(cur.model)){cur.model=av[0]||'';S.lastModel=cur.model;renderTop()}
  }
}
async function syncManaged(){
  const d=await cloudJson('GET','/managed');
  managedSyncTs=Date.now();
  const c=S.providers.managed;
  if(d.credits&&typeof d.credits==='object'){
    c.credits=d.credits;
    if(typeof WAL==='object'&&WAL&&WAL.data)Object.assign(WAL.data,d.credits);
  }
  if(d.active)setManagedMeta(d);
  else if(c.meta){c.meta=null;c.limit=0;delete c.models;delete c.enabled;delete c.bal}
}
function genAdminTraceId(){
  if(!isAdmin||!adminTracesEnabled)return '';
  const ts=Date.now().toString(36);
  let rnd='';
  try{
    const a=new Uint8Array(6);crypto.getRandomValues(a);
    rnd=Array.from(a,b=>b.toString(16).padStart(2,'0')).join('');
  }catch(e){rnd=Math.random().toString(36).slice(2,12)}
  return 'tr_'+ts+'_'+rnd;
}
function sendAdminTraceEvents(traceId,summary,events){
  if(!isAdmin||!adminTracesEnabled||!traceId||!tg||!tg.initData)return;
  fetch(CLOUD_API+'/admin/traces/events',{
    method:'POST',
    headers:{'Content-Type':'application/json','X-Telegram-Init-Data':tg.initData,'X-Trace-Id':traceId},
    body:JSON.stringify({trace_id:traceId,summary:summary||{},events:Array.isArray(events)?events:[]})
  }).catch(()=>{});
}
async function cloudJson(method,path,body,traceId,opts){
  if(!tg||!tg.initData)throw needTg();
  const h={'X-Telegram-Init-Data':tg.initData};
  if(body!==undefined)h['Content-Type']='application/json';
  if(isAdmin&&traceId)h['X-Trace-Id']=String(traceId);
  const reqOpts=Object.assign({},opts||{});
  if(!reqOpts.timeoutMs){
    if(path==='/images/generate')reqOpts.timeoutMs=120000;
    else if(path==='/search/web'||path==='/byok/search')reqOpts.timeoutMs=45000;
  }
  const res=await fetchRetry(CLOUD_API+path,{method:method,headers:h,body:body!==undefined?JSON.stringify(body):undefined},reqOpts);
  let j={};try{j=await res.json()}catch(e){}
  if(!res.ok)throw cloudErr(res,j);
  return j;
}
/* запрос к провайдеру через воркер: ключ подставляется на сервере */
function managedFetch(op,model,body,signal,vturn,provider,routed,maxPrice,traceId,txMeta){
  if(!tg||!tg.initData)return Promise.reject(needTg());
  const h={'X-Telegram-Init-Data':tg.initData},hasBody=body!==undefined;
  if(hasBody)h['Content-Type']='application/json';
  if(isAdmin&&traceId)h['X-Trace-Id']=String(traceId);
  const mp=(maxPrice!==undefined&&maxPrice!==null&&Number(maxPrice)>0)?'&max_price='+encodeURIComponent(String(maxPrice)):'';
  const tm=(txMeta&&typeof txMeta==='object')
    ?((txMeta.slot?'&slot='+encodeURIComponent(String(txMeta.slot)):'')
      +(txMeta.decModel?'&dec_model='+encodeURIComponent(String(txMeta.decModel)):'')
      +(txMeta.decEngine?'&dec_engine='+encodeURIComponent(String(txMeta.decEngine)):'')
      +(txMeta.chatId?'&chat_id='+encodeURIComponent(String(txMeta.chatId)):'')
      +(txMeta.chatTitle?'&chat_title='+encodeURIComponent(String(txMeta.chatTitle).slice(0,80)):''))
    :'';
  const q='?op='+op+(provider?'&provider='+encodeURIComponent(provider):'')+(model?'&model='+encodeURIComponent(model):'')+(vturn?'&vturn='+encodeURIComponent(vturn):'')+(routed?'&routed=1':'')+mp+tm;
  return fetch(CLOUD_API+'/managed/proxy'+q,
    {method:'POST',signal:signal,headers:h,body:hasBody?body:undefined});
}
function voiceApiFetch(path,body,signal){
  if(!tg||!tg.initData)return Promise.reject(needTg());
  return fetch(CLOUD_API+path,{
    method:'POST',
    signal:signal,
    headers:{'X-Telegram-Init-Data':tg.initData,'Content-Type':'application/json'},
    body:body
  });
}
/* ---------- экран синхронизации ключей при запуске ---------- */
let bootT=Date.now(),bootHideT=0;
const bootVisible=()=>{const b=$('#boot');return !!(b&&!b.hidden&&!b.classList.contains('hide'))};
function bootShow(title,sub){
  const b=$('#boot');if(!b)return;
  clearTimeout(bootHideT);
  bootT=Date.now();
  b.hidden=false;
  b.classList.remove('ok','hide');
  if(title)$('#bootTitle').textContent=title;
  if(sub)$('#bootSub').textContent=sub;
}
function bootText(title,sub){
  if(title&&$('#bootTitle'))$('#bootTitle').textContent=title;
  if(sub&&$('#bootSub'))$('#bootSub').textContent=sub;
}
function bootHide(fast){
  const b=$('#boot');if(!b||b.hidden)return;
  clearTimeout(bootHideT);
  b.classList.add('hide');
  bootHideT=setTimeout(()=>{b.hidden=true},fast?180:340);
}
async function bootUnlock(title,sub){
  const b=$('#boot');if(!b||b.hidden||b.classList.contains('hide'))return;
  const minWait=Math.max(0,180-(Date.now()-bootT));
  if(minWait)await new Promise(r=>setTimeout(r,minWait));
  if(b.hidden||b.classList.contains('hide'))return;
  bootText(title||'Ключи синхронизированы',sub||'Готово к работе');
  b.classList.add('ok');
  try{if(tg&&tg.HapticFeedback&&tg.HapticFeedback.notificationOccurred)tg.HapticFeedback.notificationOccurred('success');else hap('light')}catch(e){}
  await new Promise(r=>setTimeout(r,380));
  bootHide(false);
}
function modelsReadyText(){
  const n=avail().length;
  return n?'Доступно моделей: '+n:'Готово к работе';
}
async function loadCloudKeys(){
  if(!tg||!tg.initData){bootHide(true);showError(needTg(),{where:'cloud'});return 1}
  let migrated=0,loaded=0,failed=0;
  const toMig=VISIBLE.filter(p=>S.providers[p.id].key&&!isAdminServerProv(p.id));
  const keysTask=(async()=>{
    try{
      if(toMig.length){
        await Promise.all(toMig.map(async p=>{
          await cloudKeyRequest('PUT',p.id,S.providers[p.id].key);migrated++;
        }));
      }
      const data=await cloudJson('GET','/keys?all=1');
      if(data&&data.keys&&typeof data.keys==='object'){
        VISIBLE.forEach(p=>{
          if(isAdminServerProv(p.id)){S.providers[p.id].key='';return}
          const k=data.keys[p.id];
          if(k&&!S.providers[p.id].key){S.providers[p.id].key=k;loaded++}
        });
        return;
      }
      throw new Error('fallback');
    }catch(err){
      // совместимость со старой версией воркера без ?all=1
      if(err&&err.status===401){failed++;return}
      await Promise.all(VISIBLE.map(async p=>{
        const c=S.providers[p.id];
        if(c.key||isAdminServerProv(p.id))return;
        try{const data=await cloudKeyRequest('GET',p.id);if(data.key){c.key=data.key;loaded++}}
        catch(e){failed++}
      }));
    }
  })();
  const syncP=pullCloudSync(true).catch(()=>{});
  await Promise.all([keysTask,syncManaged().catch(()=>{failed++}),Promise.race([syncP,new Promise(r=>setTimeout(r,450))])]);
  saveLocalOnly();
  if(failed){bootHide(true);syncFailedNotice()}
  else if((migrated||loaded)&&!bootVisible())toast('Ключи синхронизированы с облаком');
  return failed;
}
function syncFailedNotice(){
  notice({icon:'net',title:'Не удалось загрузить ваши ключи',
    text:'Приложение не смогло связаться со своим сервером, поэтому сохранённые API-ключи пока недоступны.',
    tips:['Проверьте интернет.','Когда соединение появится, нажмите «Повторить».'],
    details:'Раздел: sync/keys\nТип: network · '+new Date().toLocaleString('ru-RU'),
    isError:true,
    actions:[{id:'retry',label:'Повторить',kind:'pri'},{id:'close',label:'Закрыть',kind:'ghost'}],dismiss:'close'
  }).then(async a=>{
    if(a!=='retry')return;
    bootShow('Синхронизация ключей','Повторное подключение');
    const f=await loadCloudKeys();
    const av=avail();
    if(cur&&(!cur.model||av.indexOf(cur.model)<0))cur.model=av.indexOf(S.lastModel)>=0?S.lastModel:(av[0]||'');
    if(!f&&(hasSetup()||isAdmin))closeConn();
    renderTop();
    if(!f){
      if(hasSetup()||isAdmin){await bootUnlock('Ключи синхронизированы',modelsReadyText());startBgPreload()}
      else bootHide(false);
    }
  });
}

const isAdminServerProv=pid=>!!(isAdmin&&Array.isArray(adminProviders)&&adminProviders.indexOf(pid)>=0);
const allModels=pid=>{const c=S.providers[pid];return Array.isArray(c.models)?c.models:PROV[pid].models};
/* модели, отмеченные галочкой (доступны на главном экране); если галочки ещё не трогали — доступны все */
const getModels=pid=>{const c=S.providers[pid],all=allModels(pid);return Array.isArray(c.enabled)?all.filter(m=>c.enabled.indexOf(m)>=0):all};
const provName=pid=>{const c=S.providers[pid];if(pid==='managed')return (c&&c.meta&&(c.meta.name||(PROV[c.meta.provider]&&PROV[c.meta.provider].name)))||'Системный';const p=PROV[pid];return (p&&p.custom&&c&&c.name)||(p&&p.name)||pid||'Модель'};
const isAvail=pid=>{const p=PROV[pid],c=S.providers[pid];if(!p||!c)return false;if(p.managed)return !!c.meta;if(isAdminServerProv(pid))return true;return p.custom?!!c.base:!!c.key};
const hasSystemAuto=()=>isAvail('managed')||(isAdmin&&Array.isArray(adminProviders)&&adminProviders.length>0);
const hasSetup=()=>!!isAdmin||PROVIDERS.some(p=>!p.audioOnly&&!p.searchOnly&&isAvail(p.id));
const avail=()=>{const r=[];if(hasSystemAuto())r.push('managed|auto');PROVIDERS.forEach(p=>{if(!p.audioOnly&&!p.searchOnly&&isAvail(p.id))getModels(p.id).forEach(m=>r.push(p.id+'|'+m))});return r};
const splitM=s=>{const i=(s||'').indexOf('|');return i<0?['','']:[s.slice(0,i),s.slice(i+1)]};
const modelLabel=s=>{if(s==='managed|auto')return 'Авто';const m=splitM(s)[1];if(!m)return 'Выбрать модель';if(m==='auto')return 'Авто';const t=m.split('/').pop();return t.length>20?t.slice(0,19)+'…':t};

let cur=null,busy=false,abortC=null,errMsg='',rec=null;
function newChat(projectId){
  const a=avail();
  cur={id:uid(),title:'Новый чат',model:a.includes(S.lastModel)?S.lastModel:(a[0]||''),messages:[],updated:Date.now()};
  if(projectId&&getProject(projectId))cur.projectId=String(projectId);
  errMsg='';renderAll();
  if(typeof syncDrawerSel==='function')syncDrawerSel();
}

/* ---------- helpers ---------- */
function toast(t){const e=$('#toast');e.textContent=t;e.classList.add('on');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('on'),2600)}
function getTopSafePx(){
  const sa=Math.max(0,Number(tg&&tg.safeAreaInset&&tg.safeAreaInset.top)||0);
  const csa=Math.max(0,Number(tg&&tg.contentSafeAreaInset&&tg.contentSafeAreaInset.top)||0);
  const fromTg=sa+csa;
  const topEl=$('#top');
  const fromCss=topEl?(parseFloat(getComputedStyle(topEl).paddingTop)||0):0;
  return Math.ceil(Math.max(fromTg,fromCss));
}
function getBotSafePx(){
  const sb=Math.max(0,Number(tg&&tg.safeAreaInset&&tg.safeAreaInset.bottom)||0);
  const csb=Math.max(0,Number(tg&&tg.contentSafeAreaInset&&tg.contentSafeAreaInset.bottom)||0);
  const botEl=$('#bottom');
  const fromCss=botEl?(parseFloat(getComputedStyle(botEl).paddingBottom)||0):0;
  return Math.ceil(Math.max(sb+csb,fromCss));
}
function fit(){
  const v=window.visualViewport;
  const h=(tg&&tg.viewportHeight)||(v&&v.height)||window.innerHeight;
  const root=document.documentElement;
  root.style.setProperty('--h',h+'px');
  try{
    const sa=Math.max(0,Number(tg&&tg.safeAreaInset&&tg.safeAreaInset.top)||0);
    const csa=Math.max(0,Number(tg&&tg.contentSafeAreaInset&&tg.contentSafeAreaInset.top)||0);
    if(csa>0){
      root.dataset.tgCsa='1';
      root.style.setProperty('--model-top',Math.round(sa+csa/2)+'px');
    }else{
      delete root.dataset.tgCsa;
      root.style.removeProperty('--model-top');
    }
    const satPx=getTopSafePx();
    if(satPx>0)root.style.setProperty('--sat-px',satPx+'px');
    else root.style.removeProperty('--sat-px');
  }catch(e){}
  window.scrollTo(0,0);
  if(typeof kbFix==='function'){
    const d=$('#dlg');
    if(d&&d.classList.contains('on')&&!d.classList.contains('context'))kbFix();
  }
  if(busy&&anchored)anchorLast();
  else if(stick&&!busy)box.scrollTop=box.scrollHeight;
}
const fmt=n=>n>=1e6?(n/1e6).toFixed(n>=1e7?0:1)+'M':n>=1e3?(n/1e3).toFixed(n>=1e4?0:1)+'k':String(Math.round(n));
function copyText(t){
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(()=>toast('Скопировано'),()=>fb())}else fb();
  function fb(){const a=document.createElement('textarea');a.value=t;a.style.position='fixed';a.style.opacity='0';document.body.appendChild(a);a.select();try{document.execCommand('copy');toast('Скопировано')}catch(e){toast('Не удалось скопировать')}a.remove()}
}

/* ---------- единицы измерения ---------- */
const KB=1024,MB=1024*KB;
const fmtSize=n=>{n=+n||0;return n>=MB?(n/MB).toFixed(n>=10*MB?0:1).replace('.',',')+' МБ':n>=KB?Math.round(n/KB)+' КБ':n+' Б'};

/* ---------- диалоги-уведомления (вместо исчезающих тостов и сырых ошибок) ----------
   notice({icon,title,text,list,tips,details,isError,reportable,actions:[{id,label,kind}],dismiss}) → Promise<id | dismiss>
   Для обычных пользователей системные ошибки компактные: кратко суть + «Понятно» (синяя) и «Отправить отчёт» (серая),
   без подсказок и технических данных. Для админа окно показывается полностью со всеми техническими данными. */
const NT_ICON={error:'warn',warn:'warn',info:'info',ok:'okc',net:'net',lock:'lock',img:'img',file:'file',bot:'send',web:'lang'};
let ntQ=Promise.resolve();
function notice(o){
  const p=ntQ.then(()=>ntShow(o));
  ntQ=p.then(()=>{},()=>{});
  return p;
}
function envDiagLine(){
  const plat=(tg&&tg.platform)||'web';
  const ver=(tg&&tg.version)||'';
  const env=IS_DEV?'dev':'prod';
  const m=(cur&&cur.model)?cur.model:'';
  return 'Среда: '+plat+(ver?' (TG '+ver+')':'')+' · '+env+(m?' · модель '+m:'');
}
function buildAutoDetails(o){
  const lines=[];
  if(o.details)lines.push(String(o.details));
  else{
    if(o.title)lines.push('Ошибка: '+o.title);
    if(o.list&&o.list.length)lines.push('Детали: '+o.list.join(' | '));
    lines.push('Тип: '+(o.errKind||o.icon||'warn')+' · '+new Date().toLocaleString('ru-RU'));
  }
  const envLine=envDiagLine();
  if(lines.join('\n').indexOf('Среда:')<0)lines.push(envLine);
  return lines.join('\n');
}
function buildErrorReport(o){
  const parts=['[Автоотчёт об ошибке]'];
  if(o.title)parts.push('Ошибка: '+o.title);
  if(o.text)parts.push('Текст: '+String(o.text).replace(/\s+/g,' ').trim());
  if(o.list&&o.list.length)parts.push('Файлы/список:\n- '+o.list.join('\n- '));
  parts.push('\nТехнические данные:\n'+buildAutoDetails(o));
  const s=parts.join('\n');
  return s.length>1950?(s.slice(0,1947)+'…'):s;
}
async function sendErrorReport(o){
  if(!tg||!tg.initData){toast('Отправка отчёта доступна только в Telegram');return false}
  const text=buildErrorReport(o);
  try{
    await cloudJson('POST','/feedback',{type:'bug',text:text,anonymous:false});
    if(typeof fbLastSent==='number')fbLastSent=Date.now();
    if(isAdmin){unreadFeedback++;if(typeof syncFbBadges==='function')syncFbBadges()}
    hap('medium');
    toast('Отчёт отправлен администратору');
    return true;
  }catch(err){
    if(err&&err.status===429)toast((err&&err.message)||'Отчёт уже недавно отправлялся');
    else toast('Не удалось отправить отчёт');
    return false;
  }
}
function ntShow(o){
  return new Promise(res=>{
    const d=$('#dlg2');
    const admin=!!isAdmin;
    const isErr=!!o.isError;
    const compact=!admin&&(isErr||o.errKind==='nocredits');
    const canReport=isErr&&o.reportable!==false&&!!(tg&&tg.initData);
    let acts;
    if(!admin&&isErr&&!o.keepActions){
      const okId=o.dismiss!==undefined&&o.dismiss!==null?o.dismiss:'ok';
      acts=[{id:okId,label:'Понятно',kind:'pri'}];
      if(canReport)acts.push({id:'__report',label:'Отправить отчёт',kind:''});
    }else if(!admin&&o.errKind==='nocredits'){
      acts=[{id:'topup',label:'Пополнить баланс',kind:'pri'},{id:'close',label:'Понятно',kind:''}];
    }else{
      acts=(o.actions&&o.actions.length)?o.actions:[{id:'ok',label:'Понятно',kind:'pri'}];
    }
    const para=(o.text?String(o.text).split(/\n{2,}/):[]).map(t=>'<p class="nt-p">'+esc(t)+'</p>').join('');
    const ico=o.icon||'info';
    const showTips=admin||(!isErr&&o.errKind!=='nocredits');
    const tips=showTips&&o.tips?o.tips.filter(Boolean):[];
    const detText=admin&&(o.details||isErr)?buildAutoDetails(o):'';
    d.innerHTML='<div class="dcard nt'+(compact?' nt-sm':'')+'" role="alertdialog" aria-modal="true">'+
      '<div class="nt-ic '+esc(ico)+'">'+ic(NT_ICON[ico]||'info',compact?24:30)+'</div>'+
      '<h4>'+esc(o.title||'')+'</h4>'+para+
      (o.list&&o.list.length?'<ul class="nt-list">'+o.list.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul>':'')+
      (tips.length?'<ul class="nt-tips">'+tips.map(t=>'<li>'+esc(t)+'</li>').join('')+'</ul>':'')+
      (detText?'<details class="nt-det" open><summary>Технические подробности</summary><pre>'+esc(detText)+'</pre><button class="btn sm" data-nt="__copy">Скопировать</button></details>':'')+
      '<div class="nt-btns">'+acts.map(a=>'<button class="btn '+esc(a.kind||'')+'" data-nt="'+esc(a.id)+'">'+esc(a.label)+'</button>').join('')+'</div></div>';
    d.classList.add('on');
    try{document.activeElement&&document.activeElement.blur&&document.activeElement.blur()}catch(e){}
    let sending=false;
    const done=v=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;popLayer(cancel);res(v)};
    const cancel=()=>{if(!sending)done(o.dismiss!==undefined?o.dismiss:null)};
    pushLayer(cancel);
    d.onclick=async e=>{
      if(e.target===d){cancel();return}
      const b=e.target.closest('[data-nt]');if(!b)return;
      if(b.dataset.nt==='__copy'){copyText(detText);return}
      if(b.dataset.nt==='__report'){
        if(sending||b.disabled)return;
        sending=true;b.disabled=true;b.textContent='Отправка…';
        const ok=await sendErrorReport(o);
        sending=false;
        if(ok)done(o.dismiss!==undefined?o.dismiss:null);
        else if(b.isConnected){b.disabled=false;b.textContent='Отправить отчёт'}
        return;
      }
      if(sending)return;
      done(b.dataset.nt);
    };
  });
}
const warnBox=(title,text,o)=>notice(Object.assign({icon:'warn',title:title,text:text,isError:true},o||{}));
const infoBox=(title,text,o)=>notice(Object.assign({icon:'info',title:title,text:text},o||{}));

/* ---------- разбор ответа с ошибкой от провайдера ---------- */
/* Достаёт читаемый текст из разных форматов ошибок (OpenAI, Anthropic, Gemini, Mistral, OpenRouter и др.) */
function pickMsg(j){
  if(j==null)return '';
  if(typeof j==='string')return j;
  if(Array.isArray(j))return j.map(pickMsg).filter(Boolean).join('; ');
  if(typeof j!=='object')return String(j);
  const e=j.error!==undefined?j.error:j;
  if(typeof e==='string')return e;
  if(e&&typeof e==='object'){
    const m=e.message!==undefined?e.message:(e.detail!==undefined?e.detail:(e.msg!==undefined?e.msg:''));
    let t=typeof m==='string'?m:pickMsg(m);
    if(t&&e.metadata&&e.metadata.raw)t+=' ('+pickMsg(e.metadata.raw)+')';
    if(t)return t;
    try{return JSON.stringify(e).slice(0,300)}catch(_){return ''}
  }
  return '';
}
async function apiErr(res){
  let raw='',body=null;
  try{raw=await res.text();try{body=JSON.parse(raw)}catch(e){}}catch(e){}
  const msg=body?pickMsg(body):String(raw||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0,300);
  const er=new Error((res.status||'')+(msg?': '+msg:''));
  er.status=res.status;er.raw=msg||res.statusText||'';er.api=true;
  if(body&&typeof body.code==='string'&&APP_CODES.indexOf(body.code)>=0){er.cloud=true;er.code=body.code}   // ответил наш сервер, а не провайдер ИИ
  return er;
}
const APP_CODES=['need_telegram','session','forbidden','no_managed','no_credits','upstream','bot_blocked','too_large','bad_request','server','rate','guardrail_blocked','tier_required','byok_key_required','byok_no_system_decision','voice_overloaded','no_model_within_price_limit','search_not_configured','image_edit_limit'];
const needTg=()=>{const er=new Error('need telegram');er.cloud=true;er.code='need_telegram';return er};
/* Ошибка собственного сервера (Worker) */
function cloudErr(res,j){
  const er=new Error((j&&j.error)||('Ошибка '+res.status));
  er.status=res.status;er.code=j&&j.code;er.cloud=true;er.raw=(j&&j.error)||'';
  if(j&&j.edit_limit!=null)er.editLimit=j.edit_limit;
  if(j&&j.edit_used!=null)er.editUsed=j.edit_used;
  if(j&&j.reset_in)er.resetIn=j.reset_in;
  if(j&&Array.isArray(j.required_tiers))er.requiredTiers=j.required_tiers;
  return er;
}

function classify(e,ctx){
  ctx=ctx||{};
  if(e&&e.kind)return e.kind;
  if(e&&e.name==='AbortError')return 'abort';
  const st=(e&&e.status)||0;
  if(e instanceof TypeError||(e&&e.net))return 'network';
  const s=String((e&&(e.raw||e.message))||'').toLowerCase();
  if(e&&e.cloud){
    if(e.code==='bot_blocked')return 'botblock';
    if(e.code==='need_telegram')return 'needtg';
    if(e.code==='no_managed')return 'nomanaged';
    if(e.code==='no_credits')return 'nocredits';
    if(e.code==='guardrail_blocked')return 'guardrail';
    if(e.code==='tier_required')return 'tier_req';
    if(e.code==='image_edit_limit')return 'img_edit_limit';
    if(e.code==='byok_key_required')return 'byok_key';
    if(e.code==='upstream')return 'server';
    if(e.code==='rate'||st===429)return 'rate';
    if(e.code==='too_large'||st===413)return 'toolarge';
    if(e.code==='session'||st===401)return 'session';
    if(e.code==='forbidden'||st===403)return 'forbidden';
    if(e.code==='server'||st>=500)return 'cloudserver';
    return 'msg';
  }
  const files=!!(ctx.kinds&&ctx.kinds.length);
  if(/unsupported_country|country, region, or territory|not available in your (country|region)|location is not supported|user location is not supported/.test(s))return 'region';
  if(st===402||/insufficient[_ ]quota|exceeded your current quota|billing|insufficient (credit|balance|funds)|credit balance|payment required|out of credits|no credits/.test(s))return 'quota';
  if(st===401||/invalid[_ ]api[_ ]key|incorrect api key|api key not valid|invalid x-api-key|unauthorized|authentication (failed|error)/.test(s))return 'auth';
  if(st===429||/rate[_ ]?limit|too many requests/.test(s))return 'rate';
  if(/too many (images|files|attachments|documents)|maximum (number )?of (images|files)|at most \d+ (images|files)|up to \d+ images|limit of \d+ images|max(imum)? \d+ images/.test(s))return 'toomany';
  if(/context[_ ](length|window)|maximum context|too many tokens|token limit|prompt is too long|input is too long|reduce the length|input token count|tokens? (exceed|limit)|exceeds the.*tokens/.test(s))return 'context';
  if(st===413||/request[_ ]entity too large|payload too large|request too large|body.*too large|image.*(exceeds|larger than|too big|too large)|(exceeds|larger than).*(\d+ ?mb|size limit)|image size|more than \d+ pages|page limit|content[_ ]length/.test(s))return 'toolarge';
  if(ctx.web&&(st===400||st===404||st===405||st===410||st===422||st===501)&&/web[_ ]?search|google[_ ]?search|browser_search|deepseek_web_search|openrouter:web_search|search_parameters|web_search_options|conversations|responses|plugins|grounding|tool|online|unknown field|extra_forbidden|unrecognized|not support|unsupported/.test(s))return 'noweb';
  if(files&&(st===400||st===404||st===415||st===422||st===500||st===501)&&/image|vision|multimodal|multi-modal|modalit|pdf|document|file|attachment|content|must be a string|valid string|expected a string|invalid type|unknown variant|does not support|not support|unsupported|cannot (read|process)|image_url|mime|base64/.test(s))return 'nofiles';
  if(st===403)return 'auth';
  if(st===404||/model.*(not found|does not exist|not available|decommissioned|deprecated|no longer)|unknown model|invalid model|no such model|is not a valid model/.test(s))return 'model';
  if(/safety|content[_ ]policy|content_filter|moderation|prohibited|refus/.test(s))return 'safety';
  if(st===408||st===504||/timeout|timed out/.test(s))return 'timeout';
  if(st>=500||/overloaded|temporarily unavailable|service unavailable|internal server error|bad gateway/.test(s))return 'server';
  if(st===400||st===422)return 'badreq';
  return 'unknown';
}

const ACT={
  retry:{id:'retry',label:'Повторить',kind:'pri'},
  model:{id:'model',label:'Выбрать другую модель',kind:'pri'},
  topup:{id:'topup',label:'Пополнить баланс',kind:'pri'},
  ultra:{id:'ultra',label:'Перейти на Ultra',kind:'pri'},
  switch_sub:{id:'switch_sub',label:'Перейти на подписку',kind:'pri'},
  settings:{id:'settings',label:'Открыть настройки',kind:'pri'},
  text:{id:'text',label:'Отправить без файлов',kind:''},
  noweb:{id:'noweb',label:'Отправить без поиска',kind:'pri'},
  noold:{id:'noold',label:'Без старых вложений',kind:'pri'},
  newchat:{id:'newchat',label:'Начать новый чат',kind:''},
  close:{id:'close',label:'Закрыть',kind:'ghost'},
  ok:{id:'ok',label:'Понятно',kind:'pri'}
};
const CHAT_ONLY=['retry','text','noold','noweb','newchat'];
const GENERIC_KINDS=['network','server','timeout','unknown','msg','cloudserver','badreq'];

/* Переключение на подписку в один клик (Smart Fallback для BYOK) */
function switchToSubscription(){
  const av=avail();
  const sysM=av.find(x=>x==='managed|auto')||av.find(x=>x.indexOf('managed|')===0);
  if(sysM&&cur){
    cur.model=sysM;
    S.lastModel=sysM;
    save();
    if(typeof renderTop==='function')renderTop();
    toast('Переключено на подписку ('+modelLabel(sysM)+')');
    return true;
  }
  if(typeof openWallet==='function')openWallet();
  return false;
}

/* Тексты для людей: что случилось, почему, что делать */
function copyFor(kind,ctx,e){
  const prov=ctx.provider||'сервис ИИ',mdl=ctx.model?'«'+ctx.model+'»':'выбранная модель';
  const files=!!(ctx.kinds&&ctx.kinds.length);
  const hasImg=files&&ctx.kinds.indexOf('image')>=0,hasPdf=files&&ctx.kinds.indexOf('pdf')>=0;
  const what=hasImg&&hasPdf?'фото и PDF':hasPdf?'PDF-документ':'фото';
  const canSmartSub=ctx.where==='chat'&&!ctx.managed&&!isAdmin;
  switch(kind){
    case 'network':
      if(ctx.where==='chat'&&files)return {icon:'img',title:'Сервис не принимает этот файл',
        text:'Данный сервис («'+prov+'») не принимает этот формат файла.',
        tips:['Выберите другую модель или сервис, который умеет читать '+(hasImg&&hasPdf?'фото и PDF':hasPdf?'PDF':'фото')+'.','Или отправьте сообщение без файла — модель ответит только по тексту.','Если файл большой, попробуйте приложить файл поменьше.'],
        acts:['model','text','retry','close']};
      return (ctx.where==='chat'||ctx.where==='models')?{icon:'net',title:'Сервис ИИ не ответил',
        text:'Запрос не дошёл до «'+prov+'» или сервис не вернул ответ.',
        tips:[ctx.where==='chat'?'Нажмите «Повторить» или выберите другую модель.':'Попробуйте ещё раз. Если не помогает, проверьте API-ключ и адрес сервиса (Base URL) в настройках.','Если сервис недоступен в вашей стране или сети — включите VPN или укажите адрес прокси (Base URL) в настройках.'],
        acts:ctx.where==='chat'?['retry','model','close']:['retry','close']}
      :{icon:'net',title:'Нет связи с сервером',
        text:'Приложению не удалось связаться со своим сервером. Скорее всего, пропал интернет или соединение нестабильно.',
        tips:['Проверьте интернет и повторите попытку.'],acts:['ok']};
    case 'auth':
      return {icon:'lock',title:'Сервис не принял ключ доступа',
        text:'«'+prov+'» отклонил запрос: ключ неверный, отозван или у него нет доступа к этой модели.',
        tips:ctx.managed?['Это системное подключение — сообщите администратору, что оно перестало работать.']:['Откройте настройки и проверьте API-ключ: в нём не должно быть лишних пробелов.','Убедитесь, что ключ создан именно в сервисе «'+prov+'».'],
        acts:[ctx.managed?null:'settings','model','close']};
    case 'quota':
      if(ctx.web&&ctx.webTier==='paid')return {icon:'web',title:'Для веб-поиска нужен баланс',
        text:'«'+prov+'» отклонил запрос с веб-поиском: поиск в интернете оплачивается отдельно, даже на бесплатных моделях.',
        tips:['Отправьте этот же вопрос без веб-поиска — обычный запрос сработает бесплатно.','Или выберите модель с бесплатным автопоиском (например, Google Gemini).'],
        acts:['noweb','model','close']};
      if(canSmartSub)return {icon:'warn',title:'На вашем API-ключе закончился баланс',
        text:'«'+prov+'» отклонил запрос: на личном счёте нет средств или исчерпан лимит. Вы можете переключиться на подписку в один клик и продолжить работу без перерыва.',
        tips:['Нажмите «Перейти на подписку», чтобы использовать системные модели без настройки ключей.','Либо пополните баланс в личном кабинете «'+prov+'».'],
        acts:['switch_sub','model','close'],keepActions:true};
      return {icon:'warn',title:'На аккаунте закончились средства',
        text:'Сервис отказал в запросе: на счёте нет денег или исчерпан лимит. Это ограничение самого сервиса, а не приложения.',
        tips:['Пополните баланс или проверьте лимиты в личном кабинете «'+prov+'».','Либо выберите другую модель или другой сервис.'],acts:['model','close']};
    case 'rate':
      if(canSmartSub)return {icon:'warn',title:'Сработал Rate Limit на вашем ключе',
        text:'«'+prov+'» временно ограничил число запросов по вашему ключу. Можно подождать или переключиться на подписку в один клик.',
        tips:['Нажмите «Перейти на подписку» для стабильной работы без лимитов бесплатного ключа.','Или подождите минуту и повторите попытку.'],
        acts:['switch_sub','retry','close'],keepActions:true};
      return {icon:'warn',title:'Слишком много запросов',
        text:'Сервис временно ограничил число запросов — так бывает на бесплатных тарифах и при высокой нагрузке.',
        tips:['Подождите минуту и повторите попытку.'],acts:['retry','model','close']};
    case 'guardrail': {
      const gt=String((e&&(e.raw||e.message))||'');
      return {icon:'lock',title:'Запрос отклонён фильтром защиты',
        text:/[А-Яа-яЁё]/.test(gt)?gt:'Запрос не прошёл проверку защиты от спама и злоупотреблений. Измените текст сообщения и попробуйте снова.',
        acts:['ok'],keepActions:true,notError:true};
    }
    case 'tier_req': {
      const tt=String((e&&(e.raw||e.message))||'');
      return {icon:'lock',title:'Функция доступна на Pro / Ultra',
        text:/[А-Яа-яЁё]/.test(tt)?tt:'Генерация изображений, документов и системный веб-поиск на системных ключах доступны на тарифах Pro и Ultra.',
        tips:['Перейдите на тариф Pro или Ultra в кошельке.','Либо подключите свой API-ключ (OpenRouter, Google Gemini или OpenAI) в настройках.'],
        acts:['topup','settings','close'],keepActions:true,notError:true};
    }
    case 'img_edit_limit': {
      const lt=String((e&&(e.raw||e.message))||'');
      const canUltra=!e||!Array.isArray(e.requiredTiers)||e.requiredTiers.indexOf('ultra')>=0;
      return {icon:'lock',title:'Лимит редактирования на сегодня исчерпан',
        text:/[А-Яа-яЁё]/.test(lt)?lt:(canUltra?'Дневной лимит редактирования изображений исчерпан. Подождите сброса лимита или перейдите на тариф Ultra.':'Дневной лимит редактирования изображений исчерпан. Подождите сброса лимита.'),
        tips:canUltra
          ?['Вы можете продолжать генерировать новые изображения по текстовому описанию.','На тарифе Ultra доступен повышенный дневной лимит редактирования изображений.']
          :['Вы можете продолжать генерировать новые изображения по текстовому описанию.'],
        acts:canUltra?['ultra','close']:['close'],keepActions:true,notError:true};
    }
    case 'byok_key': {
      const bt=String((e&&(e.raw||e.message))||'');
      return {icon:'info',title:'Нужен подходящий API-ключ или Pro / Ultra',
        text:/[А-Яа-яЁё]/.test(bt)?bt:'Для этой функции подключите подходящий API-ключ в настройках или перейдите на тариф Pro / Ultra.',
        acts:['settings','switch_sub','close'],keepActions:true,notError:true};
    }
    case 'toomany':
      return {icon:'file',title:'Слишком много вложений в диалоге',
        text:'Модель принимает ограниченное число фото и файлов за один запрос, а в этом диалоге их накопилось слишком много. Старые вложения отправляются модели при каждом сообщении.',
        acts:['noold','newchat','close']};
    case 'toolarge':
      if(ctx.where==='file')return {icon:'file',title:'Файл слишком большой для отправки',
        text:'Сервер приложения принимает для отправки в Telegram файлы только до '+fmtSize(LIM.botSend)+'.',
        tips:['Сохраните файл поменьше или разделите его на части.'],acts:['ok']};
      return {icon:'file',title:'Файлы слишком большие',
        text:'Сервис не принял запрос из-за размера: фото и документы вместе с перепиской получились слишком тяжёлыми.',
        tips:['Приложите меньше файлов или файлы поменьше.','Начните новый чат: старые вложения тоже отправляются при каждом сообщении.'],
        acts:[files?'noold':null,files?'text':null,'newchat','close']};
    case 'context':
      return {icon:'warn',title:'Диалог слишком длинный для модели',
        text:'Вся переписка и прикреплённые файлы не помещаются в память этой модели.',
        tips:['Начните новый чат.','Приложите файл поменьше или выберите модель с большим контекстом.'],acts:['newchat','model','close']};
    case 'noweb':
      return {icon:'web',title:'Эта модель не поддерживает веб-поиск',
        text:mdl+' не смогла выполнить поиск в интернете. Можно отправить вопрос без поиска или выбрать другую модель.',
        tips:['Встроенный веб-поиск поддерживается в Google Gemini, OpenRouter, OpenAI, Claude, xAI (Grok), DeepSeek, Mistral и Groq (Compound / GPT-OSS).'],
        acts:['noweb','model','close']};
    case 'nofiles':
      return {icon:'img',title:hasImg&&hasPdf?'Эта модель не принимает фото и PDF':hasPdf?'Эта модель не читает PDF':'Эта модель не принимает фото',
        text:mdl+' не смогла обработать прикреплённое ('+what+'). Скорее всего, она работает только с текстом. Реже причина в том, что файл повреждён.',
        tips:[hasImg?'Выберите модель с поддержкой изображений: в названии обычно есть vision, vl, 4o, а также Gemini и Claude.':null,hasPdf?'Для PDF подойдут Claude, Gemini и модели OpenAI. Если нужна другая — скопируйте текст из PDF в сообщение.':null,'Или отправьте вопрос без файлов — модель ответит только по тексту.'],
        acts:['model','text','close']};
    case 'model':
      return {icon:'warn',title:'Модель недоступна',
        text:mdl+' не найдена у «'+prov+'»: её могли убрать, либо у вас нет к ней доступа.',
        tips:['Выберите другую модель в списке вверху экрана.'],acts:['model','close']};
    case 'safety':
      return {icon:'warn',title:'Запрос отклонён фильтром безопасности',
        text:'Сервис ИИ отказался отвечать на этот запрос из-за своих правил. Попробуйте переформулировать вопрос или выберите другую модель.',acts:['model','close']};
    case 'region':
      return {icon:'net',title:'Сервис недоступен в вашей стране',
        text:'«'+prov+'» не принимает запросы из вашего региона.',
        tips:['Включите VPN или укажите адрес прокси (Base URL) в настройках.','Либо выберите другой сервис.'],acts:['settings','model','close']};
    case 'server':
      return {icon:'warn',title:'Сервис ИИ временно недоступен',
        text:'У «'+prov+'» сейчас сбой или высокая нагрузка. Это не ошибка приложения.',
        tips:['Подождите немного и повторите попытку.','Или выберите другую модель.'],acts:['retry','model','close']};
    case 'timeout':
      return {icon:'warn',title:'Сервис слишком долго отвечал',
        text:'Ответ не пришёл вовремя. Так бывает при высокой нагрузке или очень большом запросе.',
        acts:['retry',files?'text':null,'close']};
    case 'empty':
      return {icon:'warn',title:'Модель не дала ответа',
        text:'Запрос дошёл, но ответ пришёл пустым. Так бывает, когда модель не работает с вложениями, перегружена или сработал фильтр.',
        tips:['Нажмите «Повторить».',files?'Либо отправьте вопрос без файлов.':null,'Либо выберите другую модель.'],acts:['retry',files?'text':null,'model','close']};
    case 'badreq':
      return {icon:'error',title:'Сервис не принял запрос',
        text:'«'+prov+'» не смог обработать запрос'+(files?' — возможно, из-за вложений':'')+'.',
        tips:[files?'Попробуйте отправить без файлов.':null,'Если ошибка повторяется, выберите другую модель.'],acts:['retry',files?'text':null,'model','close']};
    case 'session':
      return {icon:'lock',title:'Сессия Telegram устарела',
        text:'Приложение не смогло подтвердить, что это вы. Закройте его и откройте заново из чата с ботом.',acts:['ok']};
    case 'forbidden':
      return {icon:'lock',title:'Недостаточно прав',text:'Это действие доступно только администратору.',acts:['ok']};
    case 'needtg':
      return {icon:'bot',title:'Откройте приложение в Telegram',
        text:'Ключи, чаты и отправка файлов привязаны к вашему аккаунту Telegram, поэтому работают только внутри Telegram. Откройте бота и запустите приложение кнопкой меню.',acts:['ok']};
    case 'botblock':
      return {icon:'bot',title:'Бот не может написать вам',
        text:'Telegram не разрешил боту отправить файл в ваш чат.',
        tips:['Откройте чат с ботом и нажмите «Запустить» (или отправьте /start).','Если вы блокировали бота — разблокируйте его.','Затем вернитесь сюда и повторите.'],acts:['retry','ok']};
    case 'nomanaged':
      return {icon:'lock',title:'Системное подключение отключено',
        text:'Код быстрой настройки, по которому подключён ассистент, больше не действует: администратор мог его отозвать или удалить.',
        tips:['Подключите свой API-ключ в настройках или запросите новый доступ.'],acts:['settings','close']};
    case 'nocredits':
      return {icon:'warn',title:'Закончились токены',
        text:'На вашем балансе не осталось токенов. Пополните баланс, чтобы продолжить общение.',
        tips:['Нажмите «Пополнить баланс», чтобы выбрать пакет токенов и сразу продолжить работу.','Либо переключитесь на свой API-ключ.'],acts:['topup','model','close']};
    case 'cloudserver':
      return {icon:'warn',title:'Сервер приложения временно недоступен',text:'Это сбой на стороне приложения, не ваш. Повторите попытку чуть позже.',acts:['retry','close']};
    case 'msg': {
      const t=String((e&&e.message)||'');
      return {icon:'error',title:'Не получилось',text:/[А-Яа-яЁё]/.test(t)?t:'Сервер не принял запрос. Попробуйте ещё раз.',acts:['ok']};
    }
    default:
      return {icon:'error',title:'Что-то пошло не так',
        text:'Не удалось выполнить действие. Попробуйте ещё раз или отправьте отчёт.',acts:['retry','close']};
  }
}

/* ctx: {where:'chat'|'cloud'|'file'|..., title, provider, model, kinds:['image','pdf'], managed} */
function errInfo(e,ctx){
  ctx=ctx||{};
  const kind=classify(e,ctx),C=copyFor(kind,ctx,e);
  let title=C.title;
  if(ctx.title&&GENERIC_KINDS.indexOf(kind)>=0)title=ctx.title;
  const lines=[];
  if(ctx.where)lines.push('Раздел: '+ctx.where);
  if(e&&e.status)lines.push('Код ответа: '+e.status);
  if(e&&e.code)lines.push('Код ошибки: '+e.code);
  if(ctx.provider)lines.push('Сервис: '+ctx.provider+(ctx.managed?' (системный)':''));
  if(ctx.model)lines.push('Модель: '+ctx.model);
  if(ctx.web)lines.push('Веб-поиск: да');
  if(ctx.kinds&&ctx.kinds.length)lines.push('Вложения: '+ctx.kinds.join(', '));
  const raw=String((e&&(e.raw||e.message))||'').slice(0,700);
  if(raw)lines.push('Ответ сервера: '+raw);
  lines.push('Тип: '+kind+' · '+new Date().toLocaleString('ru-RU'));
  const chat=ctx.where==='chat';
  let acts=(C.acts||['ok']).filter(Boolean).filter(id=>chat||(id==='retry'?!!ctx.retry:CHAT_ONLY.indexOf(id)<0));
  if(ctx.noNav)acts=acts.filter(id=>id!=='model'&&id!=='settings'&&id!=='newchat'&&id!=='switch_sub');
  if(!chat)acts=acts.map(id=>id==='close'?'ok':id);
  if(ctx.retry&&!chat&&kind!=='needtg'&&kind!=='toolarge'&&acts.indexOf('retry')<0)acts.unshift('retry');   // «Повторить» вне чата (например, при сохранении файла)
  if(ctx.retry&&!chat)acts=acts.map(id=>id==='ok'?'close':id);
  acts=acts.filter((id,i)=>acts.indexOf(id)===i);
  if(!acts.length)acts=['ok'];
  const nonErr=kind==='nocredits'||!!C.notError;
  return {kind:kind,title:title,short:title,
    dialog:{icon:C.icon||'error',title:title,text:C.text,tips:C.tips,details:lines.join('\n'),
      errKind:kind,isError:!nonErr,keepActions:!!C.keepActions,reportable:!nonErr&&kind!=='needtg',
      actions:acts.map(id=>ACT[id]),dismiss:'close'}};
}
/* Показывает окно ошибки; «Выбрать модель», «Настройки», «Новый чат», «Перейти на подписку» выполняются сразу, остальное возвращается вызывающему коду */
async function showError(e,ctx){
  if(e&&e.name==='AbortError')return null;
  const info=errInfo(e,ctx);
  const act=await notice(info.dialog);
  if(act==='topup'||act==='ultra')openWallet();
  else if(act==='switch_sub')switchToSubscription();
  else if(act==='model')openPicker();
  else if(act==='settings')openSettings();
  else if(act==='newchat')startNew();
  return act;
}


/* ---------- Сезонное оформление (CSS из корня GitHub + лёгкие эффекты) ---------- */
const SEASON_KEY=(IS_DEV?'dev.':'')+'tgai.season.v1';
const SEASON_FILE_RE=/^(?:themes\/[a-z0-9_-]{1,50}\.css|theme-[a-z0-9_-]{1,50}\.css)$/i;
let activeSeason=null;
const SFX={raf:0,mode:'none',parts:[],w:0,h:0,last:0,tick:null};

function stopSeasonFx(){
  if(SFX.raf){cancelAnimationFrame(SFX.raf);SFX.raf=0}
  SFX.mode='none';SFX.parts=[];SFX.tick=null;
  const cv=$('#seasonFx');
  if(cv){
    const ctx=cv.getContext('2d');
    if(ctx)ctx.clearRect(0,0,cv.width,cv.height);
    cv.hidden=true;
  }
}
function isAdminViewOpen(){
  return ['#upd','#fbPage','#finPage','#relPage','#voicePage','#voiceCfgPage','#routingTextPage','#imageCfgPage','#catalogPage','#tracePage','#userAdminPage'].some(sel=>{const el=$(sel);return !!(el&&el.classList.contains('open'))});
}
function syncAdminThemeScope(){
  const open=isAdminViewOpen();
  const prev=document.documentElement.dataset.adminOpen==='1';
  if(open)document.documentElement.dataset.adminOpen='1';
  else delete document.documentElement.dataset.adminOpen;
  if(open){
    if(SFX.raf){cancelAnimationFrame(SFX.raf);SFX.raf=0}
    const cv=$('#seasonFx');
    if(cv){const ctx=cv.getContext('2d');if(ctx)ctx.clearRect(0,0,cv.width,cv.height)}
  }else if(activeSeason&&activeSeason.effect&&activeSeason.effect!=='none'){
    startSeasonFx(activeSeason.effect);
  }
  if(prev!==open)syncTgChrome();
}
if(window.MutationObserver){
  const adminThemeObs=new MutationObserver(syncAdminThemeScope);
  ['#upd','#fbPage','#finPage','#relPage','#voicePage','#voiceCfgPage','#routingTextPage','#imageCfgPage','#catalogPage','#tracePage','#userAdminPage'].forEach(sel=>{
    const el=$(sel);
    if(el)adminThemeObs.observe(el,{attributes:true,attributeFilter:['class']});
  });
}
// Случайный вариант раскладки сезонных украшений (например, сугробов) на текущую сессию
try{document.documentElement.dataset.snowLayout=String(Math.floor(Math.random()*3))}catch(e){}
function startSeasonFx(effect){
  effect=String(effect||'none').toLowerCase();
  if(IS_ANDROID||effect==='none'||(window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches)){
    stopSeasonFx();return;
  }
  if(isAdminViewOpen()){
    if(SFX.raf){cancelAnimationFrame(SFX.raf);SFX.raf=0}
    SFX.mode='none';
    return;
  }
  const cv=$('#seasonFx');if(!cv)return;
  if(SFX.mode===effect&&SFX.raf)return;
  stopSeasonFx();
  SFX.mode=effect;
  cv.hidden=false;
  cv.style.transform='translateZ(0)';
  cv.style.willChange='transform';
  const ctx=cv.getContext('2d',{alpha:true,desynchronized:true})||cv.getContext('2d');if(!ctx)return;
  const resize=()=>{
    /* dpr=1 снижает нагрузку на GPU до 4x — идеально для лёгких фоновых частиц */
    SFX.w=window.innerWidth;SFX.h=window.innerHeight;
    cv.width=SFX.w;cv.height=SFX.h;
    ctx.setTransform(1,0,0,1,0,0);
  };
  resize();
  if(!SFX._bound){
    SFX._bound=true;
    window.addEventListener('resize',()=>{if(SFX.mode!=='none')resize()});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden){if(SFX.raf){cancelAnimationFrame(SFX.raf);SFX.raf=0}}
      else if(SFX.mode!=='none'&&!SFX.raf&&SFX.tick&&!isAdminViewOpen()){SFX.last=0;SFX.raf=requestAnimationFrame(SFX.tick)}
    });
  }

  /* Режимы коротких вылетов строго вдоль краёв экрана (не заходят в центр) */
  const EDGE_MODES=new Set(['leaves','halloween','petals','easter','solstice']);
  const isEdge=EDGE_MODES.has(effect);

  function spawnEdgeParticle(p,initial){
    const W=SFX.w||360, H=SFX.h||640;
    const side=Math.random()<0.5?-1:1;          // -1 = левый край, +1 = правый край
    const maxReach=Math.min(effect==='halloween'?86:72,Math.max(30,W*(effect==='halloween'?0.20:0.16)));
    p.side=side;
    p.reach=maxReach*(0.52+Math.random()*0.48);
    p.swirl=5+Math.random()*9;
    p.ph=Math.random()*Math.PI*2;
    p.rot=Math.random()*Math.PI*2;
    p.vrot=(Math.random()<0.5?-1:1)*(1.8+Math.random()*2.6);
    p.flip=Math.random()*Math.PI*2;
    p.vflip=2.4+Math.random()*3.0;
    p.life=0;
    p.wait=initial?(Math.random()*2.2):(0.5+Math.random()*2.0);

    if(effect==='leaves'){
      p.kind=Math.random()<0.55?'maple':'oak';
      p.y0=H*(0.06+Math.random()*0.72);
      p.dy=55+Math.random()*75;
      p.maxLife=2.1+Math.random()*1.3;
      p.r=5.2+Math.random()*3.6;
      const pal=['#f59e0b','#ea580c','#d97706','#b45309','#be123c'];
      p.col=pal[Math.floor(Math.random()*pal.length)];
      p.op=0.70+Math.random()*0.25;
    }else if(effect==='halloween'){
      const isBat=p.slot<6;                     // 6 заметных летучих мышей + 6 угольков
      p.kind=isBat?'bat':'ember';
      if(isBat){
        p.y0=H*(0.09+Math.random()*0.66);
        p.dy=(Math.random()-0.5)*85;
        p.maxLife=2.2+Math.random()*1.3;
        p.wait=initial?(0.15+p.slot*0.42):(0.55+Math.random()*1.7);
        p.r=9.5+Math.random()*4.5;
        p.swirl=6+Math.random()*10;
        p.col='#160d26';
        p.op=0.92;
      }else{
        p.y0=H*(0.45+Math.random()*0.50);
        p.dy=-(75+Math.random()*95);            // искорки-угольки медленно поднимаются вверх
        p.maxLife=1.9+Math.random()*1.3;
        p.r=1.8+Math.random()*1.8;
        p.col=Math.random()<0.82?'#ff7518':'#a3e635';
        p.op=0.72+Math.random()*0.25;
      }
    }else if(effect==='petals'){
      p.kind='sakura';
      p.y0=H*(0.04+Math.random()*0.72);
      p.dy=70+Math.random()*90;
      p.maxLife=2.1+Math.random()*1.3;
      p.r=4.6+Math.random()*3.0;
      const pal=['#fbcfe8','#f9a8d4','#fde2ec','#fed7aa'];
      p.col=pal[Math.floor(Math.random()*pal.length)];
      p.op=0.70+Math.random()*0.25;
    }else if(effect==='easter'){
      /* Только пастельное конфетти (прямоугольники, ромбики, кружки) и редкие маргаритки — без жёлтых огоньков */
      const rnd=Math.random();
      p.kind=rnd<0.52?'confetti':rnd<0.74?'ribbon':rnd<0.88?'dot':'daisy';
      p.y0=H*(0.06+Math.random()*0.76);
      p.dy=52+Math.random()*78;
      p.maxLife=2.1+Math.random()*1.3;
      p.r=p.kind==='daisy'?(3.8+Math.random()*2.0):(3.4+Math.random()*2.4);
      const pal=['#6ee7b7','#fde047','#c4b5fd','#7dd3fc','#f9a8d4','#fdba74'];
      p.col=pal[Math.floor(Math.random()*pal.length)];
      p.op=0.74+Math.random()*0.22;
    }else{ /* solstice */
      p.kind='solstice';
      p.y0=H*(0.30+Math.random()*0.64);
      p.dy=-(55+Math.random()*85);
      p.maxLife=2.2+Math.random()*1.4;
      p.r=2.2+Math.random()*2.4;
      p.col=Math.random()<0.7?'#fde047':'#fb923c';
      p.op=0.64+Math.random()*0.28;
    }
  }

  SFX.parts=[];
  const scaleCnt=n=>IS_ANDROID?Math.max(4,Math.round(n*0.55)):n;
  if(isEdge){
    const count=scaleCnt(effect==='halloween'?12:effect==='easter'?12:effect==='solstice'?9:10);
    for(let i=0;i<count;i++){
      const p={slot:i};
      spawnEdgeParticle(p,true);
      SFX.parts.push(p);
    }
  }else{
    const count=scaleCnt(effect==='rain'?30:effect==='stars'?24:22);
    for(let i=0;i<count;i++){
      const op=0.28+Math.random()*0.50;
      SFX.parts.push({
        x:Math.random()*SFX.w,
        y:Math.random()*SFX.h,
        r:effect==='rain'?(10+Math.random()*9):(1.6+Math.random()*2.5),
        vy:effect==='rain'?(260+Math.random()*130):(effect==='stars'?0:(18+Math.random()*26)),
        vx:effect==='rain'?-35:(effect==='stars'?0:(-8+Math.random()*16)),
        ph:Math.random()*Math.PI*2,
        sp:0.6+Math.random()*1.2,
        op:op,
        colD:effect==='rain'?('rgba(186,230,253,'+(op*0.42).toFixed(2)+')'):('rgba(240,249,255,'+op.toFixed(2)+')'),
        colL:effect==='rain'?('rgba(59,130,246,'+(op*0.35).toFixed(2)+')'):('rgba(148,184,224,'+(op*0.85).toFixed(2)+')')
      });
    }
  }

  /* Быстрые отрисовщики без save/restore и без shadowBlur */
  function setXform(x,y,rot,sx){
    const c=Math.cos(rot),s=Math.sin(rot);
    ctx.setTransform(c*sx,s*sx,-s,c,x,y);
  }
  function drawLeaf(r,kind){
    ctx.beginPath();
    if(kind==='maple'){
      ctx.moveTo(0,-r);
      ctx.lineTo(r*0.35,-r*0.25);
      ctx.lineTo(r*0.95,-r*0.35);
      ctx.lineTo(r*0.5,r*0.18);
      ctx.lineTo(r*0.72,r*0.72);
      ctx.lineTo(0,r*0.42);
      ctx.lineTo(-r*0.72,r*0.72);
      ctx.lineTo(-r*0.5,r*0.18);
      ctx.lineTo(-r*0.95,-r*0.35);
      ctx.lineTo(-r*0.35,-r*0.25);
      ctx.closePath();
    }else{
      ctx.ellipse(0,0,r*0.92,r*0.48,0,0,Math.PI*2);
    }
    ctx.fill();
  }
  function drawBat(r,flap,light){
    const wy=Math.sin(flap)*r*0.52;
    ctx.beginPath();
    /* Острые ушки и размах крыльев */
    ctx.moveTo(-r*0.16,-r*0.22);
    ctx.lineTo(-r*0.10,-r*0.46);
    ctx.lineTo(0,-r*0.24);
    ctx.lineTo(r*0.10,-r*0.46);
    ctx.lineTo(r*0.16,-r*0.22);
    ctx.quadraticCurveTo(r*0.55,-r*0.75+wy,r*1.08,wy-r*0.05);
    ctx.quadraticCurveTo(r*0.72,r*0.18+wy*0.3,r*0.45,r*0.22);
    ctx.quadraticCurveTo(r*0.26,r*0.10,r*0.18,r*0.24);
    ctx.lineTo(0,r*0.40);
    ctx.lineTo(-r*0.18,r*0.24);
    ctx.quadraticCurveTo(-r*0.26,r*0.10,-r*0.45,r*0.22);
    ctx.quadraticCurveTo(-r*0.72,r*0.18+wy*0.3,-r*1.08,wy-r*0.05);
    ctx.quadraticCurveTo(-r*0.55,-r*0.75+wy,-r*0.16,-r*0.22);
    ctx.closePath();
    ctx.fillStyle=light?'#3b0764':'#150c24';
    ctx.fill();
    if(!light){
      ctx.strokeStyle='rgba(196,132,252,0.58)';
      ctx.lineWidth=1.05;
      ctx.stroke();
    }
    /* Крошечные светящиеся глазки */
    ctx.fillStyle='#ff7518';
    ctx.fillRect(-r*0.11,-r*0.10,1.6,1.6);
    ctx.fillRect(r*0.04,-r*0.10,1.6,1.6);
  }
  function drawSakuraPetal(r){
    ctx.beginPath();
    ctx.moveTo(0,-r);
    ctx.bezierCurveTo(r*0.75,-r*0.6,r*0.7,r*0.55,0,r*0.88);
    ctx.bezierCurveTo(-r*0.7,r*0.55,-r*0.75,-r*0.6,0,-r);
    ctx.fill();
  }
  function drawDaisy(r){
    ctx.fillStyle='#ffffff';
    for(let k=0;k<5;k++){
      const a=k*1.2566;
      ctx.beginPath();
      ctx.arc(Math.cos(a)*r*0.58,Math.sin(a)*r*0.58,r*0.42,0,Math.PI*2);
      ctx.fill();
    }
    ctx.fillStyle='#facc15';
    ctx.beginPath();ctx.arc(0,0,r*0.34,0,Math.PI*2);ctx.fill();
  }

  let canvasDirty=true;
  /* Порог 12ms: на 120 Гц мягко ограничивает до 60 FPS, на 60 Гц даёт плавные 60 FPS,
     а в режиме энергосбережения iOS (30 Гц) НЕ режет частоту вдвое до 15 FPS!
     На Android ограничиваем до ~30 FPS и ставим на паузу во время голосового режима. */
  const FRAME_MS=IS_ANDROID?33:12;
  function tick(now){
    if(SFX.mode!==effect||document.hidden||isAdminViewOpen()){SFX.raf=0;return}
    SFX.raf=requestAnimationFrame(tick);
    if(IS_ANDROID&&typeof voiceMode!=='undefined'&&voiceMode)return;
    if(SFX.last&&now-SFX.last<FRAME_MS)return;
    const dt=SFX.last?Math.min(0.05,Math.max(0.008,(now-SFX.last)/1000)):0.016;
    SFX.last=now;
    const light=currentTheme==='light';

    if(isEdge){
      let anyVisible=false;
      for(let i=0;i<SFX.parts.length;i++){
        const p=SFX.parts[i];
        if(p.wait>0){p.wait-=dt;continue}
        p.life+=dt;
        if(p.life>=p.maxLife){spawnEdgeParticle(p,false);continue}
        anyVisible=true;
      }
      ctx.setTransform(1,0,0,1,0,0);
      if(!anyVisible){
        if(canvasDirty){ctx.clearRect(0,0,SFX.w,SFX.h);canvasDirty=false}
        return;
      }
      /* Очищаем только левую и правую боковые полосы (~30% площади экрана) вместо всего холста */
      const stripW=Math.min(SFX.w,Math.ceil(Math.max(115,SFX.w*0.24)));
      if(stripW*2>=SFX.w){
        ctx.clearRect(0,0,SFX.w,SFX.h);
      }else{
        ctx.clearRect(0,0,stripW,SFX.h);
        ctx.clearRect(SFX.w-stripW,0,stripW,SFX.h);
      }
      canvasDirty=true;

      for(let i=0;i<SFX.parts.length;i++){
        const p=SFX.parts[i];
        if(p.wait>0||p.life<=0)continue;
        const t=p.life/p.maxLife;
        const env=Math.sin(t*Math.PI);
        p.rot+=p.vrot*dt;
        p.flip+=p.vflip*dt;
        const swirl=Math.sin(t*Math.PI*2+p.ph)*p.swirl*env;
        const depth=env*p.reach+swirl;
        const x=p.side<0?(-10+depth):(SFX.w+10-depth);
        const y=p.y0+p.dy*t+Math.cos(t*Math.PI*2+p.ph)*6*env;
        const alpha=p.op*(env*1.6>1?1:env*1.6);
        if(alpha<0.03)continue;

        ctx.globalAlpha=alpha;
        if(effect==='leaves'){
          setXform(x,y,p.rot,0.35+0.65*Math.abs(Math.cos(p.flip)));
          ctx.fillStyle=p.col;
          drawLeaf(p.r,p.kind);
        }else if(effect==='halloween'){
          if(p.kind==='bat'){
            setXform(x,y,p.side<0?-0.16:0.16,1);
            drawBat(p.r,p.life*16+p.ph,light);
          }else{
            ctx.setTransform(1,0,0,1,0,0);
            const pulse=0.65+0.35*Math.sin(p.life*9+p.ph);
            ctx.fillStyle=p.col;
            ctx.globalAlpha=alpha*0.24*pulse;
            ctx.beginPath();ctx.arc(x,y,p.r*2.3,0,Math.PI*2);ctx.fill();
            ctx.globalAlpha=alpha*pulse;
            ctx.beginPath();ctx.arc(x,y,p.r,0,Math.PI*2);ctx.fill();
          }
        }else if(effect==='petals'){
          setXform(x,y,p.rot,0.38+0.62*Math.abs(Math.cos(p.flip)));
          ctx.fillStyle=p.col;
          drawSakuraPetal(p.r);
        }else if(effect==='easter'){
          if(p.kind==='daisy'){
            setXform(x,y,p.rot*0.6,1);
            drawDaisy(p.r);
          }else if(p.kind==='dot'){
            ctx.setTransform(1,0,0,1,0,0);
            ctx.fillStyle=p.col;
            ctx.beginPath();ctx.arc(x,y,p.r*0.58,0,Math.PI*2);ctx.fill();
          }else if(p.kind==='ribbon'){
            setXform(x,y,p.rot,0.32+0.68*Math.abs(Math.cos(p.flip)));
            ctx.fillStyle=p.col;
            ctx.beginPath();
            ctx.moveTo(0,-p.r*0.85);ctx.lineTo(p.r*0.65,0);ctx.lineTo(0,p.r*0.85);ctx.lineTo(-p.r*0.65,0);
            ctx.closePath();ctx.fill();
          }else{
            setXform(x,y,p.rot,0.32+0.68*Math.abs(Math.cos(p.flip)));
            ctx.fillStyle=p.col;
            ctx.fillRect(-p.r*0.82,-p.r*0.44,p.r*1.64,p.r*0.88);
          }
        }else if(effect==='solstice'){
          ctx.setTransform(1,0,0,1,0,0);
          const pulse=0.55+0.45*Math.sin(p.life*5.5+p.ph);
          if(light){
            const br=p.r*3.0;
            ctx.fillStyle='#fbbf24';
            ctx.globalAlpha=alpha*0.20*pulse;
            ctx.beginPath();ctx.arc(x,y,br,0,Math.PI*2);ctx.fill();
            ctx.fillStyle='#fef3c7';
            ctx.globalAlpha=alpha*0.36*pulse;
            ctx.beginPath();ctx.arc(x,y,br*0.52,0,Math.PI*2);ctx.fill();
          }else{
            ctx.fillStyle=p.col;
            ctx.globalAlpha=alpha*0.24*pulse;
            ctx.beginPath();ctx.arc(x,y,p.r*2.5,0,Math.PI*2);ctx.fill();
            ctx.fillStyle='#fef9c3';
            ctx.globalAlpha=alpha*pulse;
            ctx.beginPath();ctx.arc(x,y,p.r*0.9,0,Math.PI*2);ctx.fill();
          }
        }
      }
      ctx.setTransform(1,0,0,1,0,0);
      ctx.globalAlpha=1;
      return;
    }

    /* Классические режимы (snow, stars, rain) */
    ctx.setTransform(1,0,0,1,0,0);
    ctx.globalAlpha=1;
    ctx.clearRect(0,0,SFX.w,SFX.h);
    if(effect==='rain')ctx.lineWidth=1.1;
    if(effect==='stars')ctx.fillStyle=light?'#3b82f6':'#fffadc';
    for(let i=0;i<SFX.parts.length;i++){
      const p=SFX.parts[i];
      p.ph+=p.sp*dt;
      if(effect==='stars'){
        ctx.globalAlpha=p.op*(0.35+0.65*(0.5+0.5*Math.sin(p.ph*2.2)));
        ctx.beginPath();ctx.arc(p.x,p.y,p.r*0.75,0,Math.PI*2);ctx.fill();
        continue;
      }
      p.y+=p.vy*dt;
      p.x+=(p.vx+Math.sin(p.ph)*14)*dt;
      if(p.y>SFX.h+16){p.y=-14;p.x=Math.random()*SFX.w}
      if(p.x>SFX.w+16)p.x=-14;
      if(p.x<-16)p.x=SFX.w+14;
      if(effect==='snow'){
        ctx.fillStyle=light?p.colL:p.colD;
        ctx.beginPath();ctx.arc(p.x,p.y,p.r,0,Math.PI*2);ctx.fill();
      }else if(effect==='rain'){
        ctx.strokeStyle=light?p.colL:p.colD;
        ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x-2.5,p.y+p.r);ctx.stroke();
      }
    }
    ctx.globalAlpha=1;
  }
  SFX.tick=tick;
  SFX.last=0;
  SFX.raf=requestAnimationFrame(tick);
}
function applySeasonalTheme(theme,persist){
  const rawFile=theme&&typeof theme==='object'?String(theme.file||''):'';
  const valid=Boolean(rawFile)&&SEASON_FILE_RE.test(rawFile)&&!/^(?:themes\/)?theme-default-v2\.css$/i.test(rawFile);
  activeSeason=valid?{
    file:String(theme.file),
    name:String(theme.name||theme.file),
    desc:String(theme.desc||''),
    effect:String(theme.effect||'none'),
    accent:String(theme.accent||''),
    v:String(theme.v||theme.sha||'')
  }:null;
  if(persist){
    try{
      if(activeSeason)localStorage.setItem(SEASON_KEY,JSON.stringify(activeSeason));
      else localStorage.removeItem(SEASON_KEY);
    }catch(e){}
  }
  let link=document.getElementById('seasonThemeCss');
  if(!activeSeason){
    if(link)link.remove();
    delete document.documentElement.dataset.season;
    stopSeasonFx();
    syncTgChrome();
  }else{
    const href='./'+activeSeason.file.split('/').map(encodeURIComponent).join('/')+(activeSeason.v?('?v='+encodeURIComponent(activeSeason.v)):'');
    if(!link){
      link=document.createElement('link');
      link.id='seasonThemeCss';
      link.rel='stylesheet';
      document.head.appendChild(link);
    }
    if(link.getAttribute('href')!==href){
      link.onload=()=>syncTgChrome();
      link.setAttribute('href',href);
    }
    document.documentElement.dataset.season=activeSeason.file.replace(/^(?:themes\/)?(?:theme-)?|\.css$/gi,'');
    startSeasonFx(activeSeason.effect);
    setTimeout(syncTgChrome,120);
  }
  if(typeof renderThemesAdmin==='function')renderThemesAdmin();
}
// Мгновенно применяем закэшированную сезонную тему при запуске (до ответа /config)
try{
  const cachedSeason=JSON.parse(localStorage.getItem(SEASON_KEY)||'null');
  if(cachedSeason&&cachedSeason.file)applySeasonalTheme(cachedSeason,false);
}catch(e){}
