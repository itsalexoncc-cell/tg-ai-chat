'use strict';
/* ---------- Финансовая админ-панель (Этап 6) ---------- */
const FIN={tab:'stats',days:30,payDays:0,stats:null,users:[],q:'',payments:[],packages:[],tierPricing:null,loading:false,ts:{stats:0,users:0,payments:0,packs:0},inflightAll:null,inflight:{}};const FIN_TTL=45000;
const FIN_PERS=[[1,'Сегодня'],[7,'7 дней'],[30,'30 дней'],[0,'Всё время']];
const fmtUsd=n=>{const v=Number(n)||0,a=Math.abs(v);return (v<0?'−':'')+'$'+a.toFixed(a>0&&a<1?4:2)};

function renderFinTabs(){
  const el=$('#finTabs');if(!el)return;
  const tabs=[['stats','Сводка'],['payments','Оплаты'],['packs','Тарифы']];
  if(!el.firstChild)el.innerHTML=tabs.map(t=>'<button class="fin-tab" data-fin="tab" data-t="'+t[0]+'">'+t[1]+'</button>').join('');
  el.querySelectorAll('.fin-tab').forEach(b=>b.classList.toggle('on',b.dataset.t===FIN.tab));
}
const FIN_SWIPE={w:58,el:null,card:null,pid:null,sx:0,sy:0,base:0,tx:0,drag:false,locked:false,lastDragAt:0};
function finSwipeCloseAll(except){
  document.querySelectorAll('#fbBalPane .fin-u-swipe.sw-open').forEach(el=>{
    if(el===except)return;
    el.classList.remove('sw-open');
    const c=el.querySelector('.fin-u');
    if(c)c.style.transform='';
  });
}
function finSwipeJustDragged(){
  return Date.now()-(FIN_SWIPE.lastDragAt||0)<120;
}
function userAccessMode(u){
  if(!u)return 'none';
  if(u.access_mode==='managed'||u.access_mode==='byok'||u.access_mode==='none')return u.access_mode;
  const hasSys=!!Number(u.has_managed)||(!!Number(u.has_wallet)&&(Number(u.balance)>0||!!Number(u.unlimited)||Number(u.total_granted)>0));
  return hasSys?'managed':(Number(u.has_byok)?'byok':'none');
}
function renderFinUsers(forceFade){
  const el=$('#fbBalPane');if(!el)return;
  const allUsers=FIN.users||[];
  const q=(FIN.q||'').trim().toLowerCase();
  const list=allUsers.filter(u=>!q||String(u.user_id).indexOf(q)>=0||String(u.first_name||'').toLowerCase().indexOf(q)>=0||String(u.username||'').toLowerCase().indexOf(q)>=0);
  const blockedCnt=allUsers.filter(u=>Number(u.blocked)===1).length;
  const activeCnt=Math.max(0,allUsers.length-blockedCnt);
  const summaryHtml=allUsers.length
    ?'<div class="fin-u-summary"><span>Всего: <b>'+allUsers.length+'</b></span><span>Активных: <b>'+activeCnt+'</b></span><span>Заблокировали: <b>'+blockedCnt+'</b></span></div>'
    :'';
  const html=
    '<div class="row" style="margin:2px 0 12px;gap:8px">'+
      '<label class="search" style="flex:1"><span>'+ic('search',16)+'</span><input id="finSearch" value="'+esc(FIN.q)+'" placeholder="Поиск по имени, @username, ID" autocomplete="off"></label>'+
      '<button class="btn pri sm" data-fin="adjbyid" style="height:44px;padding:0 14px;white-space:nowrap">+ По ID</button>'+
    '</div>'+
    summaryHtml+
    (FIN.loading&&!FIN.ts.users?skel([110,110,110]):
      !list.length?'<div class="fb-empty">Пользователи не найдены.</div>':
      list.map(u=>{
        const nm=u.first_name||('ID '+u.user_id);
        const mode=userAccessMode(u);
        const isInf=!!Number(u.unlimited)||normTier(u.assigned_tier||u.tier)==='infinity';
        const dispTier=isInf?'infinity':normTier(u.tier||(Number(u.balance)>0?(u.assigned_tier||'basic'):'free'));
        const isBlocked=Number(u.blocked)===1;
        const primaryBadge=mode==='managed'
          ?(typeof tierBadgeHtml==='function'?tierBadgeHtml(dispTier,'sz-xs'):'')
          :(mode==='byok'
            ?'<span class="u-st-badge byok" title="Свой API">API</span>'
            :'<span class="u-st-badge noaccess" title="Без доступа">Без дост.</span>');
        const blockedBadge=isBlocked?'<span class="u-st-badge blocked" title="Заблокировал бот">Блок</span>':'';
        const sub=[u.username?'@'+String(u.username).replace(/^@/,''):'','ID '+u.user_id].filter(Boolean).join(' · ');
        const showBal=mode==='managed'||Number(u.total_spent)>0;
        return '<div class="fin-u-swipe" data-uid="'+esc(u.user_id)+'">'+
          '<div class="fin-u-back">'+
            '<button type="button" class="fin-u-delact" data-fin="udel" data-uid="'+esc(u.user_id)+'" data-nm="'+esc(nm)+'" aria-label="Удалить пользователя">'+ic('minus',20)+'</button>'+
          '</div>'+
          '<div class="fin-u">'+
            '<div class="fin-u-top">'+
              '<div class="fin-u-who">'+
                '<div class="fin-u-name"><b>'+esc(nm)+'</b>'+primaryBadge+blockedBadge+'</div>'+
                '<small>'+esc(sub)+'</small>'+
              '</div>'+
              '<div class="fin-u-right">'+
                (showBal?'<div class="fin-u-bal">'+(isInf?'<span class="inf-sym" aria-label="Безлимит">∞</span>':fmtCr(u.balance))+'<small>потр. '+fmt(u.total_spent)+'</small></div>':'')+
                '<button type="button" class="btn sm fin-u-setbtn" data-fin="usettings" data-uid="'+esc(u.user_id)+'" data-nm="'+esc(nm)+'" aria-label="Настройки">'+ic('set',16)+'</button>'+
              '</div>'+
            '</div>'+
          '</div>'+
        '</div>';
      }).join(''));
  setHtml(el,html,forceFade?'force':true);
}
(function initFinSwipe(){
  const pane=$('#fbBalPane');if(!pane)return;
  const reset=()=>{
    if(FIN_SWIPE.el)FIN_SWIPE.el.classList.remove('sw-drag');
    FIN_SWIPE.el=null;FIN_SWIPE.card=null;FIN_SWIPE.pid=null;FIN_SWIPE.drag=false;FIN_SWIPE.locked=false;
  };
  pane.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'&&e.button!==0)return;
    if(e.target.closest('.fin-u-delact'))return;
    const sw=e.target.closest('.fin-u-swipe');
    if(!sw){finSwipeCloseAll();return}
    const card=sw.querySelector('.fin-u');if(!card)return;
    FIN_SWIPE.el=sw;FIN_SWIPE.card=card;FIN_SWIPE.pid=e.pointerId;
    FIN_SWIPE.sx=e.clientX;FIN_SWIPE.sy=e.clientY;
    FIN_SWIPE.base=sw.classList.contains('sw-open')?-FIN_SWIPE.w:0;
    FIN_SWIPE.tx=FIN_SWIPE.base;
    FIN_SWIPE.drag=false;FIN_SWIPE.locked=false;
  });
  pane.addEventListener('pointermove',e=>{
    if(!FIN_SWIPE.el||e.pointerId!==FIN_SWIPE.pid)return;
    const dx=e.clientX-FIN_SWIPE.sx,dy=e.clientY-FIN_SWIPE.sy;
    if(!FIN_SWIPE.locked){
      if(Math.abs(dx)<8&&Math.abs(dy)<8)return;
      if(Math.abs(dx)>Math.abs(dy)*1.15){
        FIN_SWIPE.locked=true;FIN_SWIPE.drag=true;
        finSwipeCloseAll(FIN_SWIPE.el);
        FIN_SWIPE.el.classList.add('sw-drag');
        try{pane.setPointerCapture(e.pointerId)}catch(_){}
      }else{
        reset();return;
      }
    }
    if(!FIN_SWIPE.drag)return;
    let nx=FIN_SWIPE.base+dx;
    if(nx>0)nx=0;
    if(nx<-FIN_SWIPE.w)nx=-FIN_SWIPE.w+(nx+FIN_SWIPE.w)*0.25;
    FIN_SWIPE.tx=nx;
    FIN_SWIPE.card.style.transform='translate3d('+nx.toFixed(1)+'px,0,0)';
  });
  const finish=e=>{
    if(!FIN_SWIPE.el||e.pointerId!==FIN_SWIPE.pid)return;
    const sw=FIN_SWIPE.el,card=FIN_SWIPE.card,wasDrag=FIN_SWIPE.drag,tx=FIN_SWIPE.tx;
    try{if(pane.hasPointerCapture&&pane.hasPointerCapture(e.pointerId))pane.releasePointerCapture(e.pointerId)}catch(_){}
    sw.classList.remove('sw-drag');
    card.style.transform='';
    if(wasDrag){
      const open=tx<-FIN_SWIPE.w*0.42;
      sw.classList.toggle('sw-open',open);
      FIN_SWIPE.lastDragAt=Date.now();
      if(open)hap();
    }else if(sw.classList.contains('sw-open')&&!e.target.closest('.fin-u-delact')){
      sw.classList.remove('sw-open');
      FIN_SWIPE.lastDragAt=Date.now();
    }
    reset();
  };
  pane.addEventListener('pointerup',finish);
  pane.addEventListener('pointercancel',finish);
})();
async function deleteFinUser(uid,name,btn){
  const nm=name||('ID '+uid);
  const ok=await dialog({
    title:'Удалить пользователя?',
    text:'У «'+nm+'» будет сброшено системное подключение, полностью удалены вся информация о пользователе, баланс, история операций и карточка. Сводка выданных токенов обновится.',
    ok:'Удалить',
    danger:true
  });
  if(!ok)return;
  if(btn)btn.disabled=true;
  try{
    await upApi('DELETE','/admin/finance/users/'+encodeURIComponent(uid)+'/balance');
    FIN.users=(FIN.users||[]).filter(u=>String(u.user_id)!==String(uid));
    FIN.ts.users=Date.now();
    FIN.ts.stats=0;
    if(typeof UA!=='undefined'&&String(UA.uid)===String(uid)&&$('#userAdminPage')&&$('#userAdminPage').classList.contains('open')){
      closeUserAdminPage();
    }
    renderFinUsers();
    loadFin(true,'stats').catch(()=>{});
    if(user&&String(user.id)===String(uid)){
      WAL.ts=0;
      syncManaged().then(()=>{save();renderTop();if(typeof renderUsageSafe==='function')renderUsageSafe();if(typeof syncDrawerWal==='function')syncDrawerWal()}).catch(()=>{});
    }
    hap('medium');
    toast('Пользователь и подключение удалены');
  }catch(err){
    if(btn)btn.disabled=false;
    showError(err,{where:'cloud',title:'Не удалось удалить пользователя',noNav:true});
  }
}
function renderFin(){
  if(FIN.tab==='users')FIN.tab='stats';
  renderFinTabs();
  const el=$('#finContent');if(!el)return;
  const tabChanged=el.__tab!==FIN.tab;el.__tab=FIN.tab;
  const put=h=>{setHtml(el,h,tabChanged?'force':true)};
  const putSk=h=>{setHtml(el,h);el.__sk=true};

  if(FIN.tab==='stats'){
    const s=FIN.stats;
    const perObj=FIN_PERS.find(x=>x[0]===FIN.days)||FIN_PERS[2];
    const barHtml=
      '<div class="fin-bar1">'+
        '<button class="fin-actbtn" data-fin="permenu"><span>Период: '+esc(perObj[1])+'</span>'+ic('chev',15)+'</button>'+
      '</div>';
    if(!s){putSk(barHtml+skel([300,290]));return}

    const pw=s.provider_wallet||{base_tokens:0,set_at:0,spent_since_set:0,remaining_tokens:0,cost_per_1m_usd:0};
    const hasPw=pw.base_tokens>0;
    const pc=hasPw?Math.min(100,pw.remaining_tokens/pw.base_tokens*100):0;
    const lowCov=hasPw&&s.total_balances>pw.remaining_tokens;

    const pwHero=hasPw
      ?'<div class="fin-hero">'+
          '<div class="fin-big'+(pc<15||pw.remaining_tokens<=0?' neg':'')+'">~ '+fmtCr(pw.remaining_tokens)+'</div>'+
          '<div class="fin-big-sub">токенов осталось у провайдера · из '+fmtCr(pw.base_tokens)+(pw.spent_since_set?' (−'+fmtCr(pw.spent_since_set)+')':'')+'</div>'+
          '<div class="bar" style="margin-top:10px"><i class="'+(pc<15||pw.remaining_tokens<=0?'low':'')+'" style="width:'+pc.toFixed(1)+'%"></i></div>'+
          (lowCov?'<div class="fin-warn">У пользователей на балансе ('+fmtCr(s.total_balances)+') больше токенов, чем осталось у провайдера.</div>':'')+
        '</div>'
      :'<div class="fin-hero">'+
          '<div class="fin-big-sub" style="margin-top:0">Внесите текущий остаток токенов у вашего провайдера — приложение будет автоматически вычитать из него каждый запрос.</div>'+
          '<div class="fin-inrow"><input id="pwQuickBal" inputmode="numeric" placeholder="Например: 5000000" autocomplete="off"><button class="btn pri" data-fin="pwquick">Сохранить</button></div>'+
        '</div>';

    const profVal=Number(s.profit_usd)||0;
    const profCls=profVal>0?'pos':(profVal<0?'neg':'');
    const margin=s.revenue_usd>0?Math.round((profVal/s.revenue_usd)*100):null;
    const costHint=pw.cost_per_1m_usd>0
      ?(fmt(s.period_tokens)+' ток. × $'+pw.cost_per_1m_usd+' / 1M')
      :(fmt(s.period_tokens)+' ток. · укажите $/1M в «Расчёт»');

    put(
      barHtml+
      '<div class="fin-card">'+
        '<div class="fin-ch"><h4>Кошелёк провайдера и токены</h4><button class="btn sm" data-fin="pwedit">Расчёт</button></div>'+
        pwHero+
        '<div class="fin-split">'+
          '<div class="fin-stat"><small>Выдано токенов</small><b>'+fmtCr(s.total_granted_all)+'</b><span>На руках: '+fmtCr(s.total_balances)+' ('+s.wallet_users+' чел.)</span></div>'+
          '<div class="fin-stat"><small>Израсходовано ('+esc(perObj[1].toLowerCase())+')</small><b>'+fmtCr(s.credits_spent)+'</b><span>Всего: '+fmtCr(s.total_spent_all)+' · '+s.requests_count+' запр.</span></div>'+
        '</div>'+
      '</div>'+
      '<div class="fin-card">'+
        '<div class="fin-ch"><h4>Сводка по прибыли · '+esc(perObj[1])+'</h4></div>'+
        '<div class="fin-hero">'+
          '<div class="fin-big '+profCls+'">'+(profVal>0?'+':'')+fmtUsd(profVal)+(margin!==null?'<span class="fin-margin'+(margin<0?' neg':'')+'">'+margin+'%</span>':'')+'</div>'+
          '<div class="fin-big-sub">Чистая прибыль за выбранный период</div>'+
        '</div>'+
        '<div class="fin-ledger">'+
          '<div class="fin-row"><div class="fin-row-l">Выручка (Telegram Stars)<small>'+s.paid_count+' опл. · '+s.paying_users+' покуп.'+(s.paid_count?' · ср. чек '+s.avg_check_stars+' ⭐':'')+'</small></div><div class="fin-row-r pos">+'+fmtUsd(s.revenue_usd)+' ('+fmtCr(s.revenue_stars)+' ⭐)</div></div>'+
          '<div class="fin-row"><div class="fin-row-l">Расходы API<small>'+esc(costHint)+'</small></div><div class="fin-row-r'+(s.api_cost_usd>0?' neg':'')+'">'+(s.api_cost_usd>0?'−':'')+fmtUsd(s.api_cost_usd)+'</div></div>'+
          (s.project_memory?'<div class="fin-row"><div class="fin-row-l">Память проектов<small>'+esc((Number(s.project_memory.ai_calls)||0)+' вызов. ИИ · '+fmt((Number(s.project_memory.prompt_tokens)||0)+(Number(s.project_memory.completion_tokens)||0))+' ток.')+'</small></div><div class="fin-row-r'+(s.project_memory.cost_usd>0?' neg':'')+'">'+(s.project_memory.cost_usd>0?'−':'')+fmtUsd(s.project_memory.cost_usd)+'</div></div>':'')+
          '<div class="fin-row"><div class="fin-row-l">Курс и списание<small>Базовая ставка 1:1 по токенам</small></div><div class="fin-row-r">1 ⭐ = $'+s.star_usd_rate+'</div></div>'+
        '</div>'+
      '</div>');
    return;
  }

  if(FIN.tab==='payments'){
    const perObj=FIN_PERS.find(x=>x[0]===FIN.payDays)||FIN_PERS[3];
    const list=FIN.payments||[];
    const barHtml=
      '<div class="fin-bar1">'+
        '<button class="fin-actbtn" data-fin="paypermenu"><span>'+esc(perObj[1])+'</span>'+ic('chev',15)+'</button>'+
      '</div>';
    if(FIN.loading&&!FIN.ts.payments){putSk(barHtml+skel([66,66,66]));return}
    if(!list.length){put(barHtml+'<div class="fb-empty">Оплат за выбранный период пока нет.</div>');return}
    put(barHtml+'<div class="tx-list">'+list.map(p=>{
      const who=[p.first_name||('ID '+p.user_id),p.username?'@'+String(p.username).replace(/^@/,''):''].filter(Boolean).join(' · ');
      return '<div class="tx"><div class="tx-l">'+
        '<div style="display:flex;align-items:center;gap:6px"><b style="min-width:0">'+esc(who)+'</b><span class="pay-tag real">⭐ Оплата</span></div>'+
        '<small>'+esc(fbDate(p.paid_at||p.created_at))+' · +'+fmtCr(p.credits)+' tok.</small></div>'+
        '<div class="tx-r"><b class="pos">'+fmtCr(p.stars)+' ⭐</b><small>'+fmtUsd(p.usd_value)+'</small></div></div>';
    }).join('')+'</div>');
    return;
  }

  if(FIN.tab==='packs'){
    const visPkgs=FIN.packages.filter(p=>p.active!==false);
    const prevCards=visPkgs.length
      ?'<div class="pkg-grid">'+visPkgs.map((p,idx)=>{
          const badgeText=(p.badge&&String(p.badge).trim())||(idx===0||p.id==='pack_200k'?'Базовый':'');
          const isBase=!!(badgeText&&/базов/i.test(badgeText));
          const pop=!!(badgeText&&/попул/i.test(badgeText));
          return '<div class="pkg'+(pop?' pop':'')+'">'+
            (badgeText?'<span class="pkg-b'+(isBase?' base':'')+'">'+esc(badgeText)+'</span>':'')+
            '<div><div class="pkg-t">'+esc(p.title||'Пакет')+'</div><div class="pkg-cr">'+fmtCr(p.credits)+'<small>tok.</small></div></div>'+
            '<span class="pkg-st">'+p.stars+' ⭐</span></div>';
        }).join('')+'</div>'
      :'<div class="hint" style="text-align:center">Нет активных пакетов</div>';

    const tp=FIN.tierPricing||(typeof getTierPricingSnapshot==='function'?getTierPricingSnapshot():null);
    if(tp)FIN.tierPricing=JSON.parse(JSON.stringify(tp));
    const curTp=FIN.tierPricing||{min_tokens:200000,max_tokens:5000000,step_tokens:50000,max_discount:0.10,free_daily_limit:FREE_DAILY_LIMIT,free_weekly_limit:FREE_WEEKLY_LIMIT,tiers:{}};
    const freeDayVal=curTp.free_daily_limit!=null?Number(curTp.free_daily_limit):FREE_DAILY_LIMIT;
    const freeWeekVal=curTp.free_weekly_limit!=null?Number(curTp.free_weekly_limit):FREE_WEEKLY_LIMIT;
    const discPct=Math.round((Number(curTp.max_discount)||0)*1000)/10;
    const freeCardHtml=
      '<div class="gb fin-tier-ed">'+
        '<div class="fin-tier-ed-h">'+
          '<div class="fin-tier-ed-badge">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml('free','sz-card'):'Free')+'</div>'+
          '<div class="fin-tier-ed-meta" data-ftmeta="free">'+fmtCr(freeDayVal)+' / день · '+fmtCr(freeWeekVal)+' / нед.</div>'+
        '</div>'+
        '<div class="cf-compact-list">'+
          '<div class="cf-compact-row"><span>Лимит в день (ток.)</span><input type="number" inputmode="numeric" min="0" max="10000000" step="500" class="cf-num-in lg" data-ftg="free_daily_limit" value="'+freeDayVal+'"></div>'+
          '<div class="cf-compact-row"><span>Лимит в неделю (ток.)</span><input type="number" inputmode="numeric" min="0" max="50000000" step="1000" class="cf-num-in lg" data-ftg="free_weekly_limit" value="'+freeWeekVal+'"></div>'+
        '</div>'+
      '</div>';
    const tierCardsHtml=['basic','pro','ultra'].map(tid=>{
      const def=TIERS.find(x=>x.id===tid)||{id:tid,title:tid,desc:'',badge:'',baseRate:10};
      const t=(curTp.tiers&&curTp.tiers[tid])||def;
      const offerMin=calcTierOffer(tid,curTp.min_tokens||TIER_MIN_TOKENS);
      const offer1m=calcTierOffer(tid,1000000);
      return '<div class="gb fin-tier-ed" data-ftcard="'+tid+'">'+
        '<div class="fin-tier-ed-h">'+
          '<div class="fin-tier-ed-badge">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml(tid,'sz-card'):esc(t.title||tid))+'</div>'+
          '<div class="fin-tier-ed-meta" data-ftmeta="'+tid+'">от '+fmtCr(offerMin.stars)+' ⭐ · 1 млн ≈ '+fmtCr(offer1m.stars)+' ⭐</div>'+
        '</div>'+
        '<div class="cf-compact-list">'+
          '<div class="cf-compact-row"><span>⭐ за '+esc(fmtShortTok(curTp.step_tokens||50000))+' ток.</span><input type="number" inputmode="decimal" min="0.5" max="10000" step="0.5" class="cf-num-in sm" data-ft="rate" data-tid="'+tid+'" value="'+(t.baseRate!=null?t.baseRate:def.baseRate)+'"></div>'+
          '<div class="cf-compact-row"><span>Бейдж</span><input type="text" maxlength="24" class="cf-txt-in sm" data-ft="badge" data-tid="'+tid+'" value="'+esc(t.badge||'')+'" placeholder="например Популярный"></div>'+
          '<div class="cf-compact-row"><span>Описание</span><input type="text" maxlength="80" class="cf-txt-in" data-ft="desc" data-tid="'+tid+'" value="'+esc(t.desc||'')+'" placeholder="Краткое описание"></div>'+
        '</div>'+
      '</div>';
    }).join('');

    put(
      '<h3>Тарифы и лимиты</h3>'+
      '<div class="fin-tier-list">'+freeCardHtml+tierCardsHtml+'</div>'+
      '<div class="gb fin-tier-ed" style="margin-top:10px">'+
        '<div class="fin-tier-ed-h" style="margin-bottom:4px"><b>Параметры ползунка и скидки</b></div>'+
        '<div class="cf-compact-list">'+
          '<div class="cf-compact-row"><span>Мин. токенов</span><input type="number" inputmode="numeric" min="50000" max="5000000" step="50000" class="cf-num-in lg" data-ftg="min_tokens" value="'+(curTp.min_tokens||200000)+'"></div>'+
          '<div class="cf-compact-row"><span>Макс. токенов</span><input type="number" inputmode="numeric" min="200000" max="50000000" step="100000" class="cf-num-in lg" data-ftg="max_tokens" value="'+(curTp.max_tokens||5000000)+'"></div>'+
          '<div class="cf-compact-row"><span>Шаг (ток.)</span><input type="number" inputmode="numeric" min="10000" max="500000" step="10000" class="cf-num-in md" data-ftg="step_tokens" value="'+(curTp.step_tokens||50000)+'"></div>'+
          '<div class="cf-compact-row"><span>Макс. скидка (%)</span><input type="number" inputmode="decimal" min="0" max="60" step="1" class="cf-num-in sm" data-ftg="max_discount_pct" value="'+discPct+'"></div>'+
        '</div>'+
      '</div>'+
      '<div class="btns one"><button class="btn pri" data-fin="tiersave">Сохранить тарифы</button><button class="btn" data-fin="tierreset">По умолчанию</button></div>'+
      '<h3>Интерактивное превью кошелька</h3>'+
      '<div class="wal-prev" id="finTierPreview">'+
        '<div class="uc wal-hero">'+
          '<div class="wal-hero-tier" id="finPrevHeroTier">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml(WAL.openTier||'pro','sz-hero'):'')+'</div>'+
          '<div class="wal-lbl">Текущий баланс</div>'+
          '<div class="wal-num">200 000<span class="wal-vc">tok.</span></div>'+
          '<div class="wal-unit">Токены</div>'+
          '<div class="wal-sub"><span>Начислено: 200 000</span><span>Потрачено: 0</span></div>'+
          '<div class="bar" style="margin-top:10px"><i style="width:100%"></i></div>'+
        '</div>'+
        '<div class="wp-h">Пополнить через Telegram Stars</div>'+
        '<div id="finTierPrevAcc">'+(typeof renderTierAccordion==='function'?renderTierAccordion(true):prevCards)+'</div>'+
      '</div>');
  }
}

function refreshFinTierPreview(){
  if(FIN.tierPricing&&typeof applyTierPricing==='function')applyTierPricing(FIN.tierPricing);
  const acc=$('#finTierPrevAcc');
  if(acc&&typeof renderTierAccordion==='function')acc.innerHTML=renderTierAccordion(true);
  const fm=document.querySelector('[data-ftmeta="free"]');
  if(fm&&FIN.tierPricing){
    const fd=FIN.tierPricing.free_daily_limit!=null?Number(FIN.tierPricing.free_daily_limit):FREE_DAILY_LIMIT;
    const fw=FIN.tierPricing.free_weekly_limit!=null?Number(FIN.tierPricing.free_weekly_limit):FREE_WEEKLY_LIMIT;
    fm.textContent=fmtCr(fd)+' / день · '+fmtCr(fw)+' / нед.';
  }
  ['basic','pro','ultra'].forEach(tid=>{
    const m=document.querySelector('[data-ftmeta="'+tid+'"]');
    if(!m)return;
    const oMin=calcTierOffer(tid,TIER_MIN_TOKENS);
    const o1m=calcTierOffer(tid,1000000);
    m.textContent='от '+fmtCr(oMin.stars)+' ⭐ · 1 млн ≈ '+fmtCr(o1m.stars)+' ⭐';
  });
}

async function loadFinAll(silent){
  if(FIN.inflightAll)return FIN.inflightAll;
  const open=$('#finPage')&&$('#finPage').classList.contains('open');
  const rb=$('#finRefresh');
  if(rb&&!silent)rb.classList.add('spin');
  FIN.loading=true;
  if(open&&!FIN.ts[FIN.tab])renderFin();
  const p=(async()=>{
    try{
      const j=await upApi('GET','/admin/finance/all?days='+FIN.days+'&pay_days='+FIN.payDays);
      const now=Date.now();
      if(j.stats){FIN.stats=j.stats;FIN.ts.stats=now}
      if(Array.isArray(j.users)){FIN.users=j.users;FIN.ts.users=now}
      if(Array.isArray(j.payments)){FIN.payments=j.payments;FIN.ts.payments=now}
      if(Array.isArray(j.packages)){FIN.packages=j.packages;FIN.ts.packs=now}
      if(j.tier_pricing){FIN.tierPricing=j.tier_pricing;FIN.ts.packs=now;if(typeof applyTierPricing==='function')applyTierPricing(j.tier_pricing)}
    }catch(e){
      // совместимость со старой версией воркера без /admin/finance/all
      if(e&&e.status===404){
        const now=Date.now();
        await Promise.all([
          upApi('GET','/admin/finance/stats?days='+FIN.days).then(j=>{FIN.stats=j;FIN.ts.stats=now}).catch(()=>{}),
          upApi('GET','/admin/finance/users').then(j=>{FIN.users=Array.isArray(j.items)?j.items:[];FIN.ts.users=now}).catch(()=>{}),
          upApi('GET','/admin/finance/payments?days='+FIN.payDays).then(j=>{FIN.payments=Array.isArray(j.items)?j.items:[];FIN.ts.payments=now}).catch(()=>{}),
          upApi('GET','/admin/finance/packages').then(j=>{FIN.packages=Array.isArray(j.packages)?j.packages:[];if(j.tier_pricing){FIN.tierPricing=j.tier_pricing;if(typeof applyTierPricing==='function')applyTierPricing(j.tier_pricing)}FIN.ts.packs=now}).catch(()=>{})
        ]);
      }else if(!silent){
        showError(e,{where:'cloud',title:'Не удалось загрузить данные финансов',noNav:true});
      }
    }finally{
      FIN.loading=false;FIN.inflightAll=null;FIN.tried=true;
      if(rb)rb.classList.remove('spin');
      /* открытую страницу обновляем сразу (если что-то изменилось), закрытую — тихо, в момент простоя, чтобы к открытию всё уже было готово */
      if($('#finPage')&&$('#finPage').classList.contains('open'))renderFin();
      else idle(()=>{try{renderFin()}catch(e){}});
      if($('#fbPage')&&$('#fbPage').classList.contains('open')){renderFinUsers();if(typeof fbRender==='function')fbRender()}
      else idle(()=>{try{renderFinUsers()}catch(e){}});
    }
  })();
  FIN.inflightAll=p;
  return p;
}
async function loadFin(silent,tabOverride){
  const tab=tabOverride||FIN.tab;
  if(FIN.inflight[tab])return FIN.inflight[tab];
  const finOpen=$('#finPage')&&$('#finPage').classList.contains('open');
  const fbOpen=$('#fbPage')&&$('#fbPage').classList.contains('open');
  const rb=tab==='users'?$('#fbRefresh'):$('#finRefresh');
  const hasData=!!FIN.ts[tab];
  if(rb&&!silent)rb.classList.add('spin');
  FIN.loading=true;
  if(tab==='users'){if(fbOpen&&!hasData)renderFinUsers()}
  else if(finOpen&&!hasData)renderFin();
  const p=(async()=>{
    try{
      if(tab==='stats'){
        const j=await upApi('GET','/admin/finance/stats?days='+FIN.days);
        FIN.stats=j;FIN.ts.stats=Date.now();
      }else if(tab==='users'){
        const j=await upApi('GET','/admin/finance/users');
        FIN.users=Array.isArray(j.items)?j.items:[];FIN.ts.users=Date.now();
      }else if(tab==='payments'){
        const j=await upApi('GET','/admin/finance/payments?days='+FIN.payDays);
        FIN.payments=Array.isArray(j.items)?j.items:[];FIN.ts.payments=Date.now();
      }else if(tab==='packs'){
        const j=await upApi('GET','/admin/finance/packages');
        FIN.packages=Array.isArray(j.packages)?j.packages:[];
        if(j.tier_pricing){FIN.tierPricing=j.tier_pricing;if(typeof applyTierPricing==='function')applyTierPricing(j.tier_pricing)}
        FIN.ts.packs=Date.now();
      }
    }catch(e){
      if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить данные финансов',noNav:true});
    }finally{
      FIN.loading=false;FIN.inflight[tab]=null;FIN.tried=true;
      if(rb)rb.classList.remove('spin');
      if(tab==='users'){
        if($('#fbPage')&&$('#fbPage').classList.contains('open')){renderFinUsers();if(typeof fbRender==='function')fbRender()}
        else idle(()=>{try{renderFinUsers()}catch(e){}});
      }else{
        if($('#finPage')&&$('#finPage').classList.contains('open'))renderFin();
        else idle(()=>{try{renderFin()}catch(e){}});
      }
    }
  })();
  FIN.inflight[tab]=p;
  return p;
}
function openFinPage(){
  if(!isAdmin||$('#finPage').classList.contains('open'))return;
  $('#finPage').classList.add('open');pushLayer(closeFinPage);
  renderFin();
  const stale=!FIN.ts[FIN.tab]||(Date.now()-FIN.ts[FIN.tab]>FIN_TTL);
  const anyMissing=!FIN.ts.stats||!FIN.ts.users||!FIN.ts.payments||!FIN.ts.packs;
  if(anyMissing)loadFinAll(!!FIN.ts[FIN.tab]);
  else if(stale)loadFin(true);
}
function closeFinPage(){
  if(!$('#finPage').classList.contains('open'))return;
  $('#finPage').classList.remove('open');popLayer(closeFinPage);
}
function openProviderWalletModal(){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  const s=FIN.stats||{};
  const pw=s.provider_wallet||{base_tokens:0,remaining_tokens:0,cost_per_1m_usd:0};
  let mode='set';
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>Кошелёк провайдера и расчёт</h4><button class="ib" data-pw="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<div class="fb-types" style="grid-template-columns:1fr 1fr;margin:12px 0 8px">'+
        '<button class="fb-type on" data-pwm="set">Задать остаток</button>'+
        '<button class="fb-type" data-pwm="add">Добавить токены</button>'+
      '</div>'+
      '<label style="display:block;margin:6px 0 5px;color:var(--muted);font-size:13px" id="pwBalLbl">Текущий баланс у провайдера (токенов)</label>'+
      '<input id="pwBal" inputmode="numeric" value="'+(pw.remaining_tokens||pw.base_tokens||'')+'" placeholder="Например: 5000000" autocomplete="off">'+
      '<div class="fin-grid2">'+
        '<div><label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">Цена $/1M токенов</label><input id="pwCost" inputmode="decimal" value="'+(pw.cost_per_1m_usd||0)+'" placeholder="0.50"></div>'+
        '<div><label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">Курс 1 ⭐ ($)</label><input id="pwRate" inputmode="decimal" value="'+(s.star_usd_rate||0.013)+'" placeholder="0.013"></div>'+
      '</div>'+
      '<p class="hint" style="margin:4px 2px 12px">После сохранения все новые запросы пользователей будут вычитаться из этого баланса. Цена $/1M нужна для расчёта расходов API и чистой прибыли.</p>'+
      '<button class="btn pri cn-b" data-pw="save">Сохранить</button>'+
    '</div>';
  d.classList.add('on');
  const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const mb=e.target.closest('[data-pwm]');
    if(mb){
      mode=mb.dataset.pwm==='add'?'add':'set';
      d.querySelectorAll('[data-pwm]').forEach(x=>x.classList.toggle('on',x===mb));
      const lbl=$('#pwBalLbl'),inpBal=$('#pwBal');
      if(lbl)lbl.textContent=mode==='add'?'Сколько токенов добавить к остатку':'Текущий баланс у провайдера (токенов)';
      if(inpBal)inpBal.value=mode==='add'?'':(pw.remaining_tokens||pw.base_tokens||'');
      hap();return;
    }
    const b=e.target.closest('[data-pw]');if(!b)return;
    if(b.dataset.pw==='close'){close();return}
    if(b.dataset.pw==='save'){
      const rawBal=$('#pwBal').value.trim();
      const rawCost=String($('#pwCost').value||'').replace(',','.').trim();
      const rawRate=String($('#pwRate').value||'').replace(',','.').trim();
      const payload={mode:mode};
      if(rawBal!==''){
        const bv=parseInt(rawBal.replace(/\s+/g,''));
        if(!Number.isFinite(bv)||bv<0){infoBox('Проверьте баланс','Введите число токенов, например 5000000.');return}
        payload.base_tokens=bv;
      }
      if(rawCost!==''){
        const cv=parseFloat(rawCost);
        if(!Number.isFinite(cv)||cv<0){infoBox('Проверьте цену','Введите стоимость 1 млн токенов в USD, например 0.50.');return}
        payload.cost_per_1m_usd=cv;
      }
      if(rawRate!==''){
        const rv=parseFloat(rawRate);
        if(!Number.isFinite(rv)||rv<=0){infoBox('Проверьте курс','Например: 0.013');return}
        payload.star_usd_rate=rv;
      }
      b.disabled=true;
      try{
        await upApi('PUT','/admin/finance/provider-wallet',payload);
        close();hap('medium');toast('Кошелёк провайдера обновлён');
        loadFin(true);
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось сохранить настройки',noNav:true})}
    }
  };
}
function openAdjustDialog(uid,name,dir,isInf){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  const isAdd=dir>=0;
  const inf=!!isInf;
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb fin-dialog" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>'+(isAdd?'Начислить токены':'Списать токены')+'</h4><button class="ib" data-fa="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<p class="hint" style="margin:8px 2px 10px">'+esc(name)+(uid?' · ID '+esc(uid):'')+(inf?' · <b style="color:var(--acc)">Безлимит (∞)</b>':'')+'</p>'+
      (!uid?'<input id="faUid" inputmode="numeric" placeholder="Telegram ID пользователя" autocomplete="off">':'')+
      '<input id="faAmt" inputmode="numeric" placeholder="Количество токенов" value="'+(isAdd?'200000':'')+'" autocomplete="off">'+
      '<div class="fin-chips">'+[50000,200000,500000,1000000].map(v=>'<button class="fb-chip" data-fa="preset" data-v="'+v+'">+'+fmt(v)+'</button>').join('')+'</div>'+
      '<input id="faReason" maxlength="120" placeholder="Комментарий (необязательно)" autocomplete="off">'+
      (isAdd?'<label class="fb-anon" style="margin:0 2px 12px;font-size:13.5px;color:var(--muted)"><input type="checkbox" id="faNotify" checked><span>Уведомить пользователя в боте</span></label>':'')+
      (isAdd
        ?'<div class="fin-adj-row">'+
          '<button class="btn pri cn-b" data-fa="go" style="flex:1">Начислить</button>'+
          '<button class="btn inf-btn'+(inf?' on':'')+'" data-fa="inf" title="Выдать безлимит (∞)" aria-label="Бесконечный баланс (∞)">'+(typeof INF_SVG==='string'?INF_SVG:'∞')+'</button>'+
         '</div>'
        :'<button class="btn dan cn-b" data-fa="go">Списать</button>')+
      (inf?'<button class="btn dan cn-b" data-fa="uninf" style="margin-top:8px">Снять безлимит (∞)</button>':'')+
    '</div>';
  d.classList.add('finance-dialog','on');
  if(typeof kbFix==='function')kbFix(true);
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';d.style.paddingTop='';d.style.alignItems='';popLayer(close)};
  pushLayer(close);
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-fa]');if(!b)return;
    const a=b.dataset.fa;
    if(a==='close'){close();return}
    if(a==='preset'){const i=$('#faAmt');if(i)i.value=b.dataset.v;hap();return}
    if(a==='inf'||a==='uninf'){
      const targetId=(uid||($('#faUid')&&$('#faUid').value.trim())||'').trim();
      if(!/^\d{3,20}$/.test(targetId)){infoBox('Неверный ID','Введите числовой Telegram ID пользователя.');return}
      const makeInf=a==='inf';
      const reason=($('#faReason')&&$('#faReason').value.trim())||'';
      const notify=makeInf&&!!($('#faNotify')&&$('#faNotify').checked);
      b.disabled=true;
      try{
        await upApi('POST','/admin/finance/users/'+encodeURIComponent(targetId)+'/adjust',{unlimited:makeInf,reason:reason,notify:notify});
        close();hap('medium');toast(makeInf?'Выдан безлимит (∞)':'Безлимит снят');
        FIN.ts.stats=0;FIN.ts.users=0;loadFin(true,'users');loadFin(true,'stats');
        if(user&&String(user.id)===targetId){WAL.ts=0;loadWallet(true).catch(()=>{})}
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось изменить баланс',noNav:true})}
      return;
    }
    if(a==='go'){
      const targetId=(uid||($('#faUid')&&$('#faUid').value.trim())||'').trim();
      if(!/^\d{3,20}$/.test(targetId)){infoBox('Неверный ID','Введите числовой Telegram ID пользователя.');return}
      const rawAmt=Math.abs(parseInt($('#faAmt').value)||0);
      if(!rawAmt){infoBox('Укажите сумму','Введите количество токенов.');return}
      const delta=isAdd?rawAmt:-rawAmt;
      const reason=($('#faReason')&&$('#faReason').value.trim())||'';
      const notify=isAdd&&!!($('#faNotify')&&$('#faNotify').checked);
      b.disabled=true;
      try{
        await upApi('POST','/admin/finance/users/'+encodeURIComponent(targetId)+'/adjust',{amount:delta,reason:reason,notify:notify});
        close();hap('medium');toast(isAdd?'Начислено +'+fmtCr(rawAmt)+' tok.':'Списано −'+fmtCr(rawAmt)+' tok.');
        FIN.ts.stats=0;FIN.ts.users=0;loadFin(true,'users');loadFin(true,'stats');
        if(user&&String(user.id)===targetId){WAL.ts=0;loadWallet(true).catch(()=>{})}
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось изменить баланс',noNav:true})}
    }
  };
}
async function openUserTxModal(uid,name){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  d.classList.remove('context');
  d.innerHTML='<div class="dcard fb fin-user-dialog fin-dialog" role="dialog" aria-modal="true"><div class="fb-h"><h4>История: '+esc(name)+'</h4><button class="ib" data-ft="close">'+ic('x',20)+'</button></div><div id="ftList" class="fin-dialog-content"><div class="hint" style="text-align:center">Загрузка…</div></div></div>';
  d.classList.add('finance-dialog','on');
  if(typeof kbFix==='function')kbFix(true);
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';d.style.paddingTop='';d.style.alignItems='';popLayer(close)};
  pushLayer(close);
  d.onclick=e=>{
    const tgBtn=e.target.closest('[data-txg]');
    if(tgBtn){toggleTxGroup(tgBtn);return}
    if(e.target===d||e.target.closest('[data-ft="close"]'))close();
  };
  try{
    const j=await upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx');
    const l=$('#ftList');if(l)l.innerHTML=renderTxList(j.items||[]);
  }catch(err){close();showError(err,{where:'cloud',title:'Не удалось загрузить историю',noNav:true})}
}
async function openUserModelsModal(uid,name){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  d.classList.remove('context');
  d.innerHTML='<div class="dcard fb fin-user-dialog fin-dialog um-dialog" role="dialog" aria-modal="true"><div class="fb-h"><h4>Настройки: '+esc(name)+'</h4><button class="ib" data-um="close">'+ic('x',20)+'</button></div><div id="umBody" class="fin-dialog-content"><div class="hint" style="text-align:center">Загрузка…</div></div></div>';
  d.classList.add('finance-dialog','on');
  if(typeof kbFix==='function')kbFix(true);
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.oninput=null;d.onchange=null;d.onkeydown=null;d.style.paddingBottom='';d.style.paddingTop='';d.style.alignItems='';popLayer(close)};
  pushLayer(close);

  const st={
    active:false,
    provider:'openrouter',origProvider:'',
    key:'',hasKey:false,keyHint:'',
    base:'',origBase:'',
    name:'',origName:'',
    all:[],origAll:[],on:new Set(),origOn:new Set(),
    filter:''
  };
  const ordered=()=>st.all.filter(m=>st.on.has(m)).concat(st.all.filter(m=>!st.on.has(m)));
  const updHint=()=>{
    const h=$('#umCnt');
    if(!h)return;
    h.textContent='выбрано '+st.on.size+' из '+st.all.length;
  };
  const reorderRows=()=>{
    const list=$('#umBody .mlist');if(!list)return;
    const scroll=list.scrollTop,byM=new Map();
    list.querySelectorAll('.mrow').forEach(r=>byM.set(r.dataset.m,r));
    const frag=document.createDocumentFragment();
    ordered().forEach(m=>{const r=byM.get(m);if(r)frag.appendChild(r)});
    list.appendChild(frag);
    list.scrollTop=scroll;
  };
  const render=()=>{
    const host=$('#umBody');if(!host)return;
    const pObj=PROV[st.provider]||PROV.openrouter;
    const isCustom=!!(pObj&&pObj.custom);
    const sameProv=st.active&&st.provider===st.origProvider;
    const keyPh=sameProv&&st.hasKey
      ?('Сохранён ('+(st.keyHint||'••••')+')')
      :(isCustom?'если требуется':'Введите API-ключ');
    const q=st.filter.trim().toLowerCase();
    const rows=ordered().map(m=>
      '<div class="mrow'+(st.on.has(m)?' on':'')+'" data-um="tog" data-m="'+esc(m)+'" role="checkbox" aria-checked="'+st.on.has(m)+'"'+(q&&m.toLowerCase().indexOf(q)<0?' hidden':'')+'>'+
        '<span class="cb">'+ic('check',14)+'</span><span class="mt">'+esc(m)+'</span>'+
        '<button class="mx" data-um="del" data-m="'+esc(m)+'" aria-label="Убрать">'+ic('x',14)+'</button>'+
      '</div>'
    ).join('');
    host.innerHTML=
      '<div class="um-grid2">'+
        '<div><label class="um-lbl">Провайдер</label><select id="umProv">'+VISIBLE.map(p=>'<option value="'+p.id+'"'+(p.id===st.provider?' selected':'')+'>'+esc(p.name)+'</option>').join('')+'</select></div>'+
        '<div><label class="um-lbl">Название</label><input id="umName" maxlength="40" value="'+esc(st.name)+'" placeholder="Необязательно" autocomplete="off"></div>'+
      '</div>'+
      '<label class="um-lbl">API-ключ</label>'+
      '<div class="inw"><input type="password" id="umKey" value="'+esc(st.key)+'" placeholder="'+esc(keyPh)+'" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="button" class="eye" data-um="eye" aria-label="Показать ключ">'+ic('eye',18)+'</button></div>'+
      '<label class="um-lbl">Base URL'+(isCustom?' (обязательно)':' (необязательно)')+'</label>'+
      '<input id="umBase" value="'+esc(st.base)+'" placeholder="'+esc((pObj&&pObj.base)||'https://example.com/v1')+'" autocomplete="off" autocapitalize="off" spellcheck="false">'+
      '<div class="um-mhd"><span class="um-lbl" style="margin:0">Модели</span><small id="umCnt">выбрано '+st.on.size+' из '+st.all.length+'</small></div>'+
      '<div class="mbox" style="margin-top:0">'+
        '<div class="mtop">'+
          '<button class="btn mload" data-um="load" aria-label="Загрузить список моделей">'+ic('download',18)+'</button>'+
          '<input id="umNew" placeholder="Своя модель" autocapitalize="off" autocomplete="off" spellcheck="false">'+
          '<button class="btn plus" data-um="add" aria-label="Добавить модель">'+ic('plus',20)+'</button>'+
        '</div>'+
        (st.all.length
          ?'<div class="mfilter">'+ic('filter',16)+'<input id="umFilter" value="'+esc(st.filter)+'" size="'+Math.max(6,st.filter.length+1)+'" placeholder="Фильтр" autocapitalize="off" autocomplete="off" spellcheck="false"></div><div class="mlist">'+rows+'</div>'
          :'<div class="mempty">Список пуст. Нажмите значок загрузки или добавьте модель вручную.</div>')+
      '</div>'+
      '<label class="fb-anon um-ntf"><input type="checkbox" id="umNotify"><span>Уведомить в боте</span></label>'+
      '<button class="btn pri cn-b" data-um="save">Сохранить</button>';
  };

  const addCustom=()=>{
    const ni=$('#umNew'),v=ni?ni.value.trim():'';if(!v)return;
    if(st.all.indexOf(v)<0)st.all.unshift(v);
    st.on.add(v);render();hap();
  };

  d.onchange=e=>{
    if(e.target.id!=='umProv')return;
    st.provider=e.target.value||'openrouter';
    st.filter='';
    if(st.active&&st.provider===st.origProvider){
      st.base=st.origBase;
      st.name=st.origName;
      st.all=st.origAll.slice();
      st.on=new Set(st.origOn);
    }else{
      st.base='';
      st.name='';
      const defM=(PROV[st.provider]&&PROV[st.provider].models)||[];
      st.all=defM.slice();
      st.on=new Set();
    }
    render();hap();
  };
  d.oninput=e=>{
    const id=e.target.id;
    if(id==='umKey'){st.key=e.target.value;return}
    if(id==='umBase'){st.base=e.target.value;return}
    if(id==='umName'){st.name=e.target.value;return}
    if(id!=='umFilter')return;
    st.filter=e.target.value;
    e.target.size=Math.max(6,st.filter.length+1);
    const q=st.filter.trim().toLowerCase();
    d.querySelectorAll('#umBody .mrow').forEach(r=>{r.hidden=!!q&&r.dataset.m.toLowerCase().indexOf(q)<0});
  };
  d.onkeydown=e=>{if(e.key==='Enter'&&e.target.id==='umNew'){e.preventDefault();addCustom()}};
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-um]');if(!b)return;
    const a=b.dataset.um;
    if(a==='close'){close();return}
    if(a==='eye'){
      const i=$('#umKey');if(i)i.type=i.type==='password'?'text':'password';
      return;
    }
    if(a==='tog'){
      const m=b.dataset.m;
      if(st.on.has(m))st.on.delete(m);else st.on.add(m);
      b.classList.toggle('on',st.on.has(m));
      b.setAttribute('aria-checked',String(st.on.has(m)));
      reorderRows();updHint();hap();
    }else if(a==='del'){
      const m=b.dataset.m;
      st.all=st.all.filter(x=>x!==m);st.on.delete(m);
      const row=b.closest('.mrow');if(row)row.remove();
      updHint();hap();
    }else if(a==='add'){addCustom()}
    else if(a==='load'){
      const pObj=PROV[st.provider];
      const sameProv=st.active&&st.provider===st.origProvider;
      const keyVal=st.key.trim(),baseVal=st.base.trim();
      if(pObj&&pObj.custom&&!/^https:\/\//i.test(baseVal)){infoBox('Укажите Base URL','Для endpoint укажите адрес сервиса, начинающийся с https://');return}
      if(!keyVal&&!(sameProv&&st.hasKey)&&!(pObj&&pObj.custom)){infoBox('Введите API-ключ','Укажите API-ключ выбранного провайдера, чтобы загрузить список моделей.');return}
      b.disabled=true;b.innerHTML=ic('refresh',18);b.classList.add('spin');
      try{
        const j=await upApi('POST','/admin/finance/users/'+encodeURIComponent(uid)+'/managed/models',{provider:st.provider,key:keyVal,base:baseVal});
        const loaded=Array.isArray(j.models)?j.models:[];
        const extra=st.all.filter(m=>loaded.indexOf(m)<0);
        st.all=Array.from(st.on).concat(loaded.filter(m=>!st.on.has(m)),extra.filter(m=>!st.on.has(m)));
        render();toast('Загружено моделей: '+loaded.length);
      }catch(err){b.disabled=false;b.classList.remove('spin');b.innerHTML=ic('download',18);showError(err,{where:'cloud',title:'Не удалось загрузить модели',noNav:true})}
    }else if(a==='save'){
      const pObj=PROV[st.provider];
      const sameProv=st.active&&st.provider===st.origProvider;
      const keyVal=st.key.trim(),baseVal=st.base.trim(),nameVal=st.name.trim();
      if(pObj&&pObj.custom&&!/^https:\/\//i.test(baseVal)){infoBox('Укажите Base URL','Для endpoint укажите адрес сервиса, начинающийся с https://');return}
      if(!keyVal&&!(sameProv&&st.hasKey)&&!(pObj&&pObj.custom)){infoBox('Введите API-ключ','Чтобы сменить провайдера или подключить его впервые, вставьте API-ключ.');return}
      const models=ordered().filter(m=>st.on.has(m));
      if(!models.length){infoBox('Выберите модели','Отметьте галочкой хотя бы одну модель, чтобы пользователь мог продолжать общение.');return}
      const notify=!!($('#umNotify')&&$('#umNotify').checked);
      b.disabled=true;b.textContent='Сохранение…';
      try{
        await upApi('PUT','/admin/finance/users/'+encodeURIComponent(uid)+'/managed',{
          provider:st.provider,
          key:keyVal,
          base:baseVal,
          name:nameVal,
          models:models,
          notify:notify
        });
        const uItem=(FIN.users||[]).find(x=>String(x.user_id)===String(uid));
        if(uItem){uItem.has_managed=1;renderFinUsers()}
        close();hap('medium');toast('Настройки обновлены ('+models.length+' мод.)');
        if(user&&String(user.id)===String(uid)){syncManaged().then(()=>{save();renderTop()}).catch(()=>{})}
      }catch(err){b.disabled=false;b.textContent='Сохранить';showError(err,{where:'cloud',title:'Не удалось сохранить настройки',noNav:true})}
    }
  };

  try{
    const j=await upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/managed');
    st.active=!!j.active;
    if(j.active){
      st.provider=j.provider||'openrouter';
      st.origProvider=st.provider;
      st.hasKey=!!j.has_key;
      st.keyHint=j.key_hint||'';
      st.base=j.base||'';
      st.origBase=st.base;
      st.name=j.name||'';
      st.origName=st.name;
      const curM=Array.isArray(j.models)?j.models:[];
      const defM=(PROV[st.provider]&&PROV[st.provider].models)||[];
      st.all=Array.from(new Set(curM.concat(defM)));
      st.origAll=st.all.slice();
      st.on=new Set(curM);
      st.origOn=new Set(curM);
    }else{
      st.provider='openrouter';
      st.all=((PROV.openrouter&&PROV.openrouter.models)||[]).slice();
      st.on=new Set();
    }
    render();
  }catch(err){close();showError(err,{where:'cloud',title:'Не удалось загрузить подключение',noNav:true})}
}
function openPkgModal(idx){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  const ex=idx!=null?FIN.packages[idx]:null;
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>'+(ex?'Редактировать пакет':'Новый пакет')+'</h4><button class="ib" data-pk="close">'+ic('x',20)+'</button></div>'+
      '<label style="display:block;margin:10px 0 5px;color:var(--muted);font-size:13px">Название</label><input id="pkTitle" value="'+esc(ex?ex.title:'')+'" placeholder="Например: Оптимальный" maxlength="40">'+
      '<div class="fin-grid2">'+
        '<div><label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">Токены</label><input id="pkCr" inputmode="numeric" value="'+(ex?ex.credits:'500000')+'"></div>'+
        '<div><label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">Цена (⭐ Stars)</label><input id="pkSt" inputmode="numeric" value="'+(ex?ex.stars:'100')+'"></div>'+
      '</div>'+
      '<label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">Бейдж (необязательно)</label><input id="pkBadge" value="'+esc(ex?ex.badge:'')+'" placeholder="Например: Базовый или Выгода 20%" maxlength="24">'+
      '<button class="btn pri cn-b" data-pk="save">Сохранить</button>'+
    '</div>';
  d.classList.add('on');
  const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-pk]');if(!b)return;
    if(b.dataset.pk==='close'){close();return}
    if(b.dataset.pk==='save'){
      const title=$('#pkTitle').value.trim(),cr=parseInt($('#pkCr').value)||0,st=parseInt($('#pkSt').value)||0,badge=$('#pkBadge').value.trim();
      if(cr<1000||st<1){infoBox('Проверьте поля','Минимум 1 000 токенов и 1 ⭐.');return}
      const next=FIN.packages.map(x=>Object.assign({},x));
      const obj={id:ex?ex.id:('pack_'+Date.now().toString(36)),title:title||(fmtCr(cr)+' tok.'),credits:cr,stars:st,badge:badge,active:true};
      if(ex)next[idx]=obj;else next.push(obj);
      b.disabled=true;
      try{
        const j=await upApi('PUT','/admin/finance/packages',{packages:next});
        FIN.packages=j.packages||next;FIN.ts.packs=Date.now();WAL.ts=0;close();renderFin();toast('Пакеты сохранены');
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось сохранить пакеты',noNav:true})}
    }
  };
}
$('#finBack').innerHTML=ic('back',24);
$('#finBack').addEventListener('click',closeFinPage);
$('#finRefresh').innerHTML=ic('refresh',20);
$('#finRefresh').addEventListener('click',()=>{hap();loadFinAll(false)});
$('#finPage').addEventListener('input',e=>{
  const rng=e.target.closest('.tier-range');
  if(rng&&typeof syncTierSlider==='function'){syncTierSlider(rng);return}
  const ft=e.target.closest('[data-ft]');
  if(ft){
    if(!FIN.tierPricing&&typeof getTierPricingSnapshot==='function')FIN.tierPricing=getTierPricingSnapshot();
    const tid=ft.dataset.tid,field=ft.dataset.ft;
    if(FIN.tierPricing&&FIN.tierPricing.tiers&&FIN.tierPricing.tiers[tid]){
      if(field==='rate'){
        const v=Number(ft.value);
        if(Number.isFinite(v)&&v>0)FIN.tierPricing.tiers[tid].baseRate=v;
      }else if(field==='desc'){
        FIN.tierPricing.tiers[tid].desc=ft.value;
      }else if(field==='badge'){
        FIN.tierPricing.tiers[tid].badge=ft.value;
      }
      refreshFinTierPreview();
    }
    return;
  }
  const ftg=e.target.closest('[data-ftg]');
  if(ftg){
    if(!FIN.tierPricing&&typeof getTierPricingSnapshot==='function')FIN.tierPricing=getTierPricingSnapshot();
    if(!FIN.tierPricing)return;
    const k=ftg.dataset.ftg,v=Number(ftg.value);
    if(k==='max_discount_pct'){
      if(Number.isFinite(v)&&v>=0)FIN.tierPricing.max_discount=Math.min(0.6,v/100);
    }else if(k==='free_daily_limit'||k==='free_weekly_limit'){
      if(Number.isFinite(v)&&v>=0)FIN.tierPricing[k]=Math.round(v);
    }else if(Number.isFinite(v)&&v>0){
      FIN.tierPricing[k]=Math.round(v);
    }
    refreshFinTierPreview();
  }
});
$('#finPage').addEventListener('click',async e=>{
  const prevBtn=e.target.closest('#finTierPreview [data-w]');
  if(prevBtn){
    const wa=prevBtn.dataset.w;
    if(wa==='tier'){
      const tid=normPaidTier(prevBtn.dataset.tier);
      if(typeof setOpenTier==='function')setOpenTier(tid,$('#finTierPreview'));
      const ht=$('#finPrevHeroTier');
      if(ht&&typeof tierBadgeHtml==='function')ht.innerHTML=tierBadgeHtml(tid,'sz-hero');
    }else if(wa==='buytier'){
      const tid=normPaidTier(prevBtn.dataset.tier);
      const offer=calcTierOffer(tid,WAL.tierTokens[tid]);
      hap('light');
      toast('Превью: '+offer.title+' · '+fmtCr(offer.tokens)+' ток. = '+fmtCr(offer.stars)+' ⭐');
    }
    return;
  }
  const b=e.target.closest('[data-fin]');if(!b)return;
  const a=b.dataset.fin;
  if(a==='tab'){FIN.tab=b.dataset.t;hap();renderFin();if(!FIN.ts[FIN.tab])loadFin(false);else if(Date.now()-FIN.ts[FIN.tab]>FIN_TTL)loadFin(true)}
  else if(a==='permenu'){
    const items=FIN_PERS.map(x=>({id:String(x[0]),label:x[1],icon:FIN.days===x[0]?'check':''}));
    const v=await sheet(b,items);
    if(v!=null&&+v!==FIN.days){FIN.days=+v;hap();loadFin(false)}
  }
  else if(a==='paypermenu'){
    const items=FIN_PERS.map(x=>({id:String(x[0]),label:x[1],icon:FIN.payDays===x[0]?'check':''}));
    const v=await sheet(b,items);
    if(v!=null&&+v!==FIN.payDays){FIN.payDays=+v;hap();loadFin(false)}
  }
  else if(a==='pwquick'){
    const i=$('#pwQuickBal'),v=parseInt(String(i&&i.value||'').replace(/\s+/g,''))||0;
    if(v<=0){infoBox('Укажите баланс','Введите количество токенов у провайдера, например 5000000.');return}
    b.disabled=true;
    try{
      await upApi('PUT','/admin/finance/provider-wallet',{base_tokens:v,mode:'set'});
      hap('medium');toast('Баланс провайдера сохранён');
      loadFin(true);
    }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось сохранить баланс',noNav:true})}
  }
  else if(a==='pwedit'){openProviderWalletModal()}
  else if(a==='tiersave'){
    const payload=FIN.tierPricing||(typeof getTierPricingSnapshot==='function'?getTierPricingSnapshot():null);
    if(!payload)return;
    b.disabled=true;b.textContent='Сохранение…';
    try{
      const j=await upApi('PUT','/admin/finance/tiers',{tier_pricing:payload});
      FIN.tierPricing=j.tier_pricing||payload;
      if(typeof applyTierPricing==='function')applyTierPricing(FIN.tierPricing);
      FIN.ts.packs=Date.now();WAL.ts=0;
      hap('medium');toast('Тарифы сохранены');
      renderFin();
    }catch(err){showError(err,{where:'cloud',title:'Не удалось сохранить тарифы',noNav:true})}
    finally{b.disabled=false;b.textContent='Сохранить тарифы'}
  }
  else if(a==='tierreset'){
    const ok=await dialog({title:'Сбросить тарифы по умолчанию?',ok:'Сбросить'});
    if(!ok)return;
    b.disabled=true;
    try{
      const j=await upApi('PUT','/admin/finance/tiers',{reset:true});
      FIN.tierPricing=j.tier_pricing||null;
      if(FIN.tierPricing&&typeof applyTierPricing==='function')applyTierPricing(FIN.tierPricing);
      FIN.ts.packs=Date.now();WAL.ts=0;
      hap('medium');toast('Тарифы восстановлены');
      renderFin();
    }catch(err){showError(err,{where:'cloud',title:'Не удалось сбросить тарифы',noNav:true})}
    finally{b.disabled=false}
  }
  else if(a==='pkadd'){openPkgModal(null)}
  else if(a==='pkedit'){openPkgModal(+b.dataset.i)}
  else if(a==='pkdel'){
    const i=+b.dataset.i,p=FIN.packages[i];if(!p)return;
    if(FIN.packages.length<=1){infoBox('Нельзя удалить последний пакет','Должен остаться хотя бы один пакет пополнения.');return}
    const ok=await dialog({title:'Удалить пакет?',text:'«'+p.title+'» ('+p.stars+' ⭐) будет удалён.',ok:'Удалить',danger:true});
    if(!ok)return;
    const next=FIN.packages.filter((_,k)=>k!==i);
    try{const j=await upApi('PUT','/admin/finance/packages',{packages:next});FIN.packages=j.packages||next;FIN.ts.packs=Date.now();WAL.ts=0;renderFin();toast('Пакет удалён')}
    catch(err){showError(err,{where:'cloud',title:'Не удалось удалить пакет',noNav:true})}
  }
  else if(a==='pkreset'){
    const ok=await dialog({title:'Сбросить пакеты по умолчанию?',ok:'Сбросить'});
    if(!ok)return;
    try{const j=await upApi('PUT','/admin/finance/packages',{reset:true});FIN.packages=j.packages||[];FIN.ts.packs=Date.now();WAL.ts=0;renderFin();toast('Пакеты восстановлены')}
    catch(err){showError(err,{where:'cloud',title:'Не удалось сбросить пакеты',noNav:true})}
  }
});

/* ---------- Страница настроек пользователя в админке (#userAdminPage) ---------- */
const UA={
  uid:'',
  name:'',
  user:null,
  tx:[],
  txLoaded:false,
  managed:{
    loaded:false,active:false,
    provider:'openrouter',origProvider:'',
    key:'',hasKey:false,useWorkerKey:false,keyHint:'',
    base:'',origBase:'',
    name:'',origName:'',
    all:[],origAll:[],on:new Set(),origOn:new Set(),
    filter:''
  },
  balAmount:'200000',
  balReason:'',
  balNotify:true,
  manNotify:false
};
function uaFindUser(uid){
  return (FIN.users||[]).find(x=>String(x.user_id)===String(uid))||null;
}
function uaManagedOrdered(){
  const m=UA.managed;
  return m.all.filter(x=>m.on.has(x)).concat(m.all.filter(x=>!m.on.has(x)));
}
function uaUpdModelCount(){
  const h=$('#uaCnt');
  if(h)h.textContent='выбрано '+UA.managed.on.size+' из '+UA.managed.all.length;
}
function uaReorderRows(){
  const list=$('#uaManagedBox .mlist');if(!list)return;
  const scroll=list.scrollTop,byM=new Map();
  list.querySelectorAll('.mrow').forEach(r=>byM.set(r.dataset.m,r));
  const frag=document.createDocumentFragment();
  uaManagedOrdered().forEach(x=>{const r=byM.get(x);if(r)frag.appendChild(r)});
  list.appendChild(frag);
  list.scrollTop=scroll;
}
function uaSyncCredits(cr){
  if(!cr)return;
  const uid=String(UA.uid);
  const isInf=!!cr.unlimited||normTier(cr.assigned_tier||cr.tier)==='infinity';
  const patch={
    balance:Math.max(0,Number(cr.balance)||0),
    total_granted:Math.max(0,Number(cr.total_granted)||0),
    total_spent:Math.max(0,Number(cr.total_spent)||0),
    unlimited:isInf?1:0,
    tier:normTier(cr.tier||(isInf?'infinity':(Number(cr.balance)>0?(cr.assigned_tier||'basic'):'free'))),
    assigned_tier:normTier(cr.assigned_tier||(isInf?'infinity':cr.tier)),
    free_active:!!cr.free_active,
    free_daily_limit:Number(cr.free_daily_limit)||FREE_DAILY_LIMIT,
    free_weekly_limit:Number(cr.free_weekly_limit)||FREE_WEEKLY_LIMIT,
    free_daily_remaining:cr.free_daily_remaining!=null?Number(cr.free_daily_remaining):FREE_DAILY_LIMIT,
    free_weekly_remaining:cr.free_weekly_remaining!=null?Number(cr.free_weekly_remaining):FREE_WEEKLY_LIMIT
  };
  UA.user=Object.assign({user_id:uid,first_name:UA.name},UA.user||{},patch);
  const idx=(FIN.users||[]).findIndex(x=>String(x.user_id)===uid);
  if(idx>=0)FIN.users[idx]=Object.assign({},FIN.users[idx],patch);
  FIN.ts.users=Date.now();
  renderFinUsers();
  if(user&&String(user.id)===uid){
    WAL.ts=0;
    syncManaged().then(()=>{save();renderTop();if(typeof renderUsageSafe==='function')renderUsageSafe();if(typeof syncDrawerWal==='function')syncDrawerWal()}).catch(()=>{});
    loadWallet(true).catch(()=>{});
  }
}
function uaHeroHtml(){
  const u=UA.user||{user_id:UA.uid,first_name:UA.name,balance:0,total_granted:0,total_spent:0,unlimited:0,tier:'free',assigned_tier:'free'};
  const nm=u.first_name||UA.name||('ID '+UA.uid);
  const mode=userAccessMode(u);
  const isBlocked=Number(u.blocked)===1;
  const isInf=!!Number(u.unlimited)||normTier(u.assigned_tier||u.tier)==='infinity';
  const assigned=isInf?'infinity':normTier(u.assigned_tier||u.tier||'basic');
  const dispTier=isInf?'infinity':normTier(u.tier||(Number(u.balance)>0?assigned:'free'));
  const freeActive=mode==='managed'&&!isInf&&(!!u.free_active||assigned==='free'||Number(u.balance)<=0);
  const modeLbl=mode==='managed'?'системный API':(mode==='byok'?'свой API':'без доступа');
  const sub=[u.username?'@'+String(u.username).replace(/^@/,''):'','ID '+UA.uid,modeLbl].filter(Boolean).join(' · ');
  const freeDayRem=u.free_daily_remaining!=null?Number(u.free_daily_remaining):FREE_DAILY_LIMIT;
  const freeWeekRem=u.free_weekly_remaining!=null?Number(u.free_weekly_remaining):FREE_WEEKLY_LIMIT;
  const freeDayLim=Number(u.free_daily_limit)||FREE_DAILY_LIMIT;
  const freeWeekLim=Number(u.free_weekly_limit)||FREE_WEEKLY_LIMIT;
  const tierHtml=mode==='managed'
    ?(typeof tierBadgeHtml==='function'?tierBadgeHtml(dispTier,'sz-sm'):esc(tierLabel(dispTier)))
    :(mode==='byok'?'<span class="u-st-badge byok">Свой API</span>':'<span class="u-st-badge noaccess">Без доступа</span>');
  const blockedHtml=isBlocked?'<span class="u-st-badge blocked">Заблокировал бот</span>':'';
  return '<div class="gb ua-hero">'+
    '<div class="ua-hero-top">'+
      '<div class="ua-hero-who"><b>'+esc(nm)+'</b><small>'+esc(sub)+'</small>'+
        (blockedHtml?'<div class="fin-u-badges">'+blockedHtml+'</div>':'')+
      '</div>'+
      '<div class="ua-hero-tier">'+tierHtml+'</div>'+
    '</div>'+
    '<div class="ua-hero-bal">'+(isInf?'<span class="inf-sym" aria-label="Безлимит">∞</span>':fmtCr(u.balance))+'<small>tok.</small></div>'+
    '<div class="ua-hero-meta"><span>Начислено: <b>'+fmtCr(u.total_granted||0)+'</b></span><span>Потрачено: <b>'+fmtCr(u.total_spent||0)+'</b></span></div>'+
    (freeActive
      ?'<div class="wal-free-box">'+
          '<div class="wal-free-row"><span>Free сегодня</span><b>'+fmtCr(freeDayRem)+' / '+fmtCr(freeDayLim)+'</b></div>'+
          '<div class="wal-free-row"><span>Free за неделю</span><b>'+fmtCr(freeWeekRem)+' / '+fmtCr(freeWeekLim)+'</b></div>'+
        '</div>'
      :'')+
  '</div>';
}
function uaTiersHtml(){
  const u=UA.user||{};
  const isInf=!!Number(u.unlimited)||normTier(u.assigned_tier||u.tier)==='infinity';
  const assigned=isInf?'infinity':normTier(u.assigned_tier||u.tier||'basic');
  const fallbackNote=!isInf&&assigned!=='free'&&Number(u.balance||0)<=0
    ?'<p class="hint" style="margin:8px 2px 0">Баланс равен 0 — сейчас у пользователя автоматически действуют лимиты тарифа Free (5 000 / день, 15 000 / нед.).</p>'
    :'';
  return '<div class="gb ua-sec">'+
    '<div class="ua-tiers">'+
      ALL_TIERS.map(t=>{
        const on=assigned===t.id;
        return '<button type="button" class="ua-tier-btn'+(on?' on':'')+(t.id==='infinity'?' inf':'')+'" data-ua="tier" data-tier="'+t.id+'" aria-pressed="'+on+'">'+
          '<span class="ua-tier-hd">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml(t.id,'sz-xs'):esc(t.title))+(t.id==='infinity'?'<span class="ua-tier-inf-t">Бесконечность</span>':'')+'</span>'+
          '<small>'+esc(t.desc)+'</small>'+
        '</button>';
      }).join('')+
    '</div>'+
    fallbackNote+
  '</div>';
}
function uaBalanceHtml(){
  return '<div class="gb ua-sec">'+
    '<label class="um-lbl" style="margin-top:4px">Сумма (токены)</label>'+
    '<input id="uaBalAmt" inputmode="numeric" value="'+esc(UA.balAmount)+'" placeholder="Количество токенов" autocomplete="off">'+
    '<div class="fin-chips">'+[50000,200000,500000,1000000].map(v=>'<button type="button" class="fb-chip" data-ua="preset" data-v="'+v+'">+'+fmt(v)+'</button>').join('')+'</div>'+
    '<label class="um-lbl">Комментарий</label>'+
    '<input id="uaBalReason" maxlength="120" value="'+esc(UA.balReason)+'" placeholder="Необязательно" autocomplete="off">'+
    '<label class="fb-anon" style="margin:8px 2px 12px;font-size:13.5px;color:var(--muted)"><input type="checkbox" id="uaBalNotify"'+(UA.balNotify?' checked':'')+'><span>Уведомить пользователя в боте при начислении</span></label>'+
    '<div class="ua-bal-acts">'+
      '<button type="button" class="btn pri" data-ua="grant">Начислить</button>'+
      '<button type="button" class="btn dan" data-ua="debit">Списать</button>'+
    '</div>'+
    '<p class="hint" style="margin:8px 2px 0">Списания администратором и смена тарифов скрыты в кошельке пользователя.</p>'+
  '</div>';
}
function uaManagedInnerHtml(){
  const m=UA.managed;
  if(!m.loaded)return skel([220]);
  const pObj=PROV[m.provider]||PROV.openrouter;
  const isCustom=!!(pObj&&pObj.custom);
  const sameProv=m.active&&m.provider===m.origProvider;
  const hasWorkerSec=typeof isAdminServerProv==='function'&&isAdminServerProv(m.provider);
  const keyPh=sameProv&&m.hasKey&&!m.useWorkerKey
    ?('Сохранён ('+(m.keyHint||'••••')+')')
    :(hasWorkerSec?'Секрет Worker (оставьте пустым)':(isCustom?'если требуется':'Введите API-ключ'));
  const showWorkerPill=hasWorkerSec&&!m.key.trim()&&(!sameProv||m.useWorkerKey||!m.hasKey);
  const q=m.filter.trim().toLowerCase();
  const rows=uaManagedOrdered().map(id=>
    '<div class="mrow'+(m.on.has(id)?' on':'')+'" data-ua="mtog" data-m="'+esc(id)+'" role="checkbox" aria-checked="'+m.on.has(id)+'"'+(q&&id.toLowerCase().indexOf(q)<0?' hidden':'')+'>'+
      '<span class="cb">'+ic('check',14)+'</span><span class="mt">'+esc(id)+'</span>'+
      '<button type="button" class="mx" data-ua="mdel" data-m="'+esc(id)+'" aria-label="Убрать">'+ic('x',14)+'</button>'+
    '</div>'
  ).join('');
  return '<div class="gb ua-sec">'+
    '<div class="um-grid2">'+
      '<div><label class="um-lbl">Провайдер</label><select id="uaProv">'+VISIBLE.map(p=>'<option value="'+p.id+'"'+(p.id===m.provider?' selected':'')+'>'+esc(p.name)+'</option>').join('')+'</select></div>'+
      '<div><label class="um-lbl">Название</label><input id="uaName" maxlength="40" value="'+esc(m.name)+'" placeholder="Необязательно" autocomplete="off"></div>'+
    '</div>'+
    '<label class="um-lbl">API-ключ</label>'+
    (showWorkerPill?'<div class="adm-sec-pill" style="margin:0 0 8px"><i></i><span>Будет использован секрет Worker · ключ можно не вводить</span></div>':'')+
    '<div class="inw"><input type="password" id="uaKey" value="'+esc(m.key)+'" placeholder="'+esc(keyPh)+'" autocomplete="off" autocapitalize="off" spellcheck="false"><button type="button" class="eye" data-ua="eye" aria-label="Показать ключ">'+ic('eye',18)+'</button></div>'+
    '<label class="um-lbl">Base URL'+(isCustom?' (обязательно)':' (необязательно)')+'</label>'+
    '<input id="uaBase" value="'+esc(m.base)+'" placeholder="'+esc((pObj&&pObj.base)||'https://example.com/v1')+'" autocomplete="off" autocapitalize="off" spellcheck="false">'+
    '<div class="um-mhd"><span class="um-lbl" style="margin:0">Модели</span><small id="uaCnt">выбрано '+m.on.size+' из '+m.all.length+'</small></div>'+
    '<div class="mbox" style="margin-top:0">'+
      '<div class="mtop">'+
        '<button type="button" class="btn mload" data-ua="mload" aria-label="Загрузить список моделей">'+ic('download',18)+'</button>'+
        '<input id="uaNew" placeholder="Своя модель" autocapitalize="off" autocomplete="off" spellcheck="false">'+
        '<button type="button" class="btn plus" data-ua="madd" aria-label="Добавить модель">'+ic('plus',20)+'</button>'+
      '</div>'+
      (m.all.length
        ?'<div class="mfilter">'+ic('filter',16)+'<input id="uaFilter" value="'+esc(m.filter)+'" size="'+Math.max(6,m.filter.length+1)+'" placeholder="Фильтр" autocapitalize="off" autocomplete="off" spellcheck="false"></div><div class="mlist">'+rows+'</div>'
        :'<div class="mempty">Список пуст. Нажмите значок загрузки или добавьте модель вручную.</div>')+
    '</div>'+
    '<label class="fb-anon um-ntf"><input type="checkbox" id="uaManNotify"'+(UA.manNotify?' checked':'')+'><span>Уведомить пользователя в боте</span></label>'+
    '<button type="button" class="btn pri cn-b" data-ua="msave">Сохранить подключение</button>'+
  '</div>';
}
function uaTxInnerHtml(){
  if(!UA.txLoaded)return skel([120]);
  return renderTxList(UA.tx,{adminDelete:true});
}
function renderUaHero(){
  const el=$('#uaHeroBox');if(el)el.innerHTML=uaHeroHtml();
  const te=$('#uaTierBox');if(te)te.innerHTML=uaTiersHtml();
}
function renderUaManaged(){
  const el=$('#uaManagedBox');if(el)el.innerHTML=uaManagedInnerHtml();
}
function renderUaTx(preserveOpen){
  const el=$('#uaTxBox');if(!el)return;
  const openKeys=new Set();
  if(preserveOpen){
    el.querySelectorAll('.tx-grp.open').forEach(g=>{
      const k=g.dataset.gkey||(g.querySelector('.tx-gh .tx-l b')&&g.querySelector('.tx-gh .tx-l b').textContent)||'';
      if(k)openKeys.add(k);
    });
  }
  el.innerHTML=uaTxInnerHtml();
  if(openKeys.size){
    el.querySelectorAll('.tx-grp').forEach(g=>{
      const k=g.dataset.gkey||(g.querySelector('.tx-gh .tx-l b')&&g.querySelector('.tx-gh .tx-l b').textContent)||'';
      if(k&&openKeys.has(k)){
        g.classList.add('open');
        const btn=g.querySelector('.tx-gh');if(btn)btn.setAttribute('aria-expanded','true');
        const det=g.querySelector('.tx-gd');if(det)det.hidden=false;
      }
    });
  }
}
function renderUserAdminPage(){
  const body=$('#uaBody');if(!body)return;
  const t=$('#uaTitle');
  const nm=(UA.user&&UA.user.first_name)||UA.name||('ID '+UA.uid);
  if(t)t.textContent=nm;
  body.innerHTML=
    '<div id="uaHeroBox">'+uaHeroHtml()+'</div>'+
    '<h3>Тариф</h3>'+
    '<div id="uaTierBox">'+uaTiersHtml()+'</div>'+
    '<h3>Баланс</h3>'+
    '<div id="uaBalBox">'+uaBalanceHtml()+'</div>'+
    '<h3>Системная настройка</h3>'+
    '<div id="uaManagedBox">'+uaManagedInnerHtml()+'</div>'+
    '<h3>История операций</h3>'+
    '<div id="uaTxBox">'+uaTxInnerHtml()+'</div>';
}
async function loadUserAdminData(silent){
  const uid=UA.uid;if(!uid)return;
  const rb=$('#uaRefresh');
  if(rb&&!silent)rb.classList.add('spin');
  try{
    const [manRes,txRes]=await Promise.all([
      upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/managed').catch(e=>({_err:e})),
      upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx').catch(e=>({_err:e})),
      (!silent||!UA.user)?loadFin(true,'users').catch(()=>{}):Promise.resolve()
    ]);
    if(UA.uid!==uid)return;
    const freshU=uaFindUser(uid);
    if(freshU)UA.user=Object.assign({},freshU);
    if(manRes&&!manRes._err){
      const m=UA.managed;
      m.loaded=true;
      m.active=!!manRes.active;
      if(manRes.active){
        m.provider=manRes.provider||'openrouter';
        m.origProvider=m.provider;
        m.hasKey=!!manRes.has_key;
        m.useWorkerKey=!!manRes.use_worker_key;
        m.keyHint=manRes.key_hint||'';
        m.key='';
        m.base=manRes.base||'';
        m.origBase=m.base;
        m.name=manRes.name||'';
        m.origName=m.name;
        const curM=Array.isArray(manRes.models)?manRes.models:[];
        const defM=(PROV[m.provider]&&PROV[m.provider].models)||[];
        m.all=Array.from(new Set(curM.concat(defM)));
        m.origAll=m.all.slice();
        m.on=new Set(curM);
        m.origOn=new Set(curM);
      }else{
        m.provider='openrouter';m.origProvider='';
        m.hasKey=false;m.useWorkerKey=false;m.keyHint='';m.key='';
        m.base='';m.origBase='';m.name='';m.origName='';
        m.all=((PROV.openrouter&&PROV.openrouter.models)||[]).slice();
        m.origAll=m.all.slice();
        m.on=new Set();m.origOn=new Set();
      }
    }else{
      UA.managed.loaded=true;
    }
    if(txRes&&!txRes._err){
      UA.tx=Array.isArray(txRes.items)?txRes.items:[];
      UA.txLoaded=true;
    }else{
      UA.txLoaded=true;
    }
    const t=$('#uaTitle');
    if(t&&UA.user&&UA.user.first_name)t.textContent=UA.user.first_name;
    renderUaHero();
    renderUaManaged();
    renderUaTx(false);
  }catch(err){
    if(!silent)showError(err,{where:'cloud',title:'Не удалось загрузить настройки пользователя',noNav:true});
  }finally{
    if(rb)rb.classList.remove('spin');
  }
}
function openUserAdminPage(uid,name){
  if(!isAdmin||!uid)return;
  finSwipeCloseAll();
  const page=$('#userAdminPage');if(!page)return;
  UA.uid=String(uid);
  UA.name=name||('ID '+uid);
  UA.user=uaFindUser(uid)?Object.assign({},uaFindUser(uid)):{user_id:UA.uid,first_name:UA.name,balance:0,total_granted:0,total_spent:0,unlimited:0,tier:'free',assigned_tier:'free'};
  UA.tx=[];
  UA.txLoaded=false;
  UA.balAmount='200000';
  UA.balReason='';
  UA.balNotify=true;
  UA.manNotify=false;
  UA.managed={
    loaded:false,active:false,
    provider:'openrouter',origProvider:'',
    key:'',hasKey:false,useWorkerKey:false,keyHint:'',
    base:'',origBase:'',name:'',origName:'',
    all:[],origAll:[],on:new Set(),origOn:new Set(),filter:''
  };
  if(!page.classList.contains('open')){
    page.classList.add('open');
    pushLayer(closeUserAdminPage);
  }
  const bd=$('#uaBody');if(bd)bd.scrollTop=0;
  renderUserAdminPage();
  loadUserAdminData(false);
}
function closeUserAdminPage(){
  const page=$('#userAdminPage');
  if(!page||!page.classList.contains('open'))return;
  page.classList.remove('open');
  popLayer(closeUserAdminPage);
}
(function initUserAdminPage(){
  const page=$('#userAdminPage');if(!page)return;
  const back=$('#uaBack'),ref=$('#uaRefresh');
  if(back){back.innerHTML=ic('back',24);back.addEventListener('click',closeUserAdminPage)}
  if(ref){ref.innerHTML=ic('refresh',20);ref.addEventListener('click',()=>{hap();loadUserAdminData(false)})}
  const addCustomModel=()=>{
    const ni=$('#uaNew'),v=ni?ni.value.trim():'';if(!v)return;
    const m=UA.managed;
    if(m.all.indexOf(v)<0)m.all.unshift(v);
    m.on.add(v);
    renderUaManaged();hap();
  };
  page.addEventListener('change',e=>{
    const id=e.target.id;
    if(id==='uaBalNotify'){UA.balNotify=!!e.target.checked;return}
    if(id==='uaManNotify'){UA.manNotify=!!e.target.checked;return}
    if(id!=='uaProv')return;
    const m=UA.managed;
    m.provider=e.target.value||'openrouter';
    m.filter='';
    if(m.active&&m.provider===m.origProvider){
      m.base=m.origBase;m.name=m.origName;
      m.all=m.origAll.slice();m.on=new Set(m.origOn);
    }else{
      m.base='';m.name='';
      const defM=(PROV[m.provider]&&PROV[m.provider].models)||[];
      m.all=defM.slice();m.on=new Set();
    }
    renderUaManaged();hap();
  });
  page.addEventListener('input',e=>{
    const id=e.target.id;
    if(id==='uaBalAmt'){UA.balAmount=e.target.value;return}
    if(id==='uaBalReason'){UA.balReason=e.target.value;return}
    if(id==='uaKey'){UA.managed.key=e.target.value;return}
    if(id==='uaBase'){UA.managed.base=e.target.value;return}
    if(id==='uaName'){UA.managed.name=e.target.value;return}
    if(id!=='uaFilter')return;
    UA.managed.filter=e.target.value;
    e.target.size=Math.max(6,UA.managed.filter.length+1);
    const q=UA.managed.filter.trim().toLowerCase();
    page.querySelectorAll('#uaManagedBox .mrow').forEach(r=>{r.hidden=!!q&&r.dataset.m.toLowerCase().indexOf(q)<0});
  });
  page.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.id==='uaNew'){e.preventDefault();addCustomModel()}
  });
  page.addEventListener('click',async e=>{
    const tgBtn=e.target.closest('[data-txg]');
    if(tgBtn&&!e.target.closest('[data-ua]')){toggleTxGroup(tgBtn);return}
    const b=e.target.closest('[data-ua]');if(!b)return;
    const a=b.dataset.ua,uid=UA.uid;if(!uid)return;
    if(a==='preset'){
      UA.balAmount=String(b.dataset.v||'');
      const i=$('#uaBalAmt');if(i)i.value=UA.balAmount;
      hap();return;
    }
    if(a==='tier'){
      const tier=normTier(b.dataset.tier);
      b.disabled=true;
      try{
        const j=await upApi('POST','/admin/finance/users/'+encodeURIComponent(uid)+'/tier',{tier:tier});
        if(j&&j.credits)uaSyncCredits(j.credits);
        renderUaHero();
        upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx').then(r=>{
          if(UA.uid===uid&&r&&Array.isArray(r.items)){UA.tx=r.items;UA.txLoaded=true;renderUaTx(true)}
        }).catch(()=>{});
        hap('medium');toast('Тариф обновлён: '+tierLabel(tier));
      }catch(err){
        showError(err,{where:'cloud',title:'Не удалось применить тариф',noNav:true});
      }finally{b.disabled=false}
      return;
    }
    if(a==='grant'||a==='debit'){
      const isAdd=a==='grant';
      const rawAmt=Math.abs(parseInt(String(UA.balAmount||'').replace(/\s+/g,''))||0);
      if(!rawAmt){infoBox('Укажите сумму','Введите количество токенов.');return}
      const delta=isAdd?rawAmt:-rawAmt;
      const reason=String(UA.balReason||'').trim();
      const notify=isAdd&&!!UA.balNotify;
      b.disabled=true;
      try{
        const j=await upApi('POST','/admin/finance/users/'+encodeURIComponent(uid)+'/adjust',{amount:delta,reason:reason,notify:notify});
        if(j&&j.credits)uaSyncCredits(j.credits);
        FIN.ts.stats=0;loadFin(true,'stats').catch(()=>{});
        renderUaHero();
        upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx').then(r=>{
          if(UA.uid===uid&&r&&Array.isArray(r.items)){UA.tx=r.items;UA.txLoaded=true;renderUaTx(true)}
        }).catch(()=>{});
        hap('medium');toast(isAdd?'Начислено +'+fmtCr(rawAmt)+' tok.':'Списано −'+fmtCr(rawAmt)+' tok.');
      }catch(err){
        showError(err,{where:'cloud',title:'Не удалось изменить баланс',noNav:true});
      }finally{b.disabled=false}
      return;
    }
    if(a==='eye'){
      const i=$('#uaKey');if(i)i.type=i.type==='password'?'text':'password';
      return;
    }
    if(a==='mtog'){
      const id=b.dataset.m,m=UA.managed;
      if(m.on.has(id))m.on.delete(id);else m.on.add(id);
      b.classList.toggle('on',m.on.has(id));
      b.setAttribute('aria-checked',String(m.on.has(id)));
      uaReorderRows();uaUpdModelCount();hap();
      return;
    }
    if(a==='mdel'){
      const id=b.dataset.m,m=UA.managed;
      m.all=m.all.filter(x=>x!==id);m.on.delete(id);
      const row=b.closest('.mrow');if(row)row.remove();
      uaUpdModelCount();hap();
      return;
    }
    if(a==='madd'){addCustomModel();return}
    if(a==='mload'){
      const m=UA.managed,pObj=PROV[m.provider];
      const sameProv=m.active&&m.provider===m.origProvider;
      const keyVal=m.key.trim(),baseVal=m.base.trim();
      const hasWorkerSec=typeof isAdminServerProv==='function'&&isAdminServerProv(m.provider);
      if(pObj&&pObj.custom&&!/^https:\/\//i.test(baseVal)){infoBox('Укажите Base URL','Для endpoint укажите адрес сервиса, начинающийся с https://');return}
      if(!keyVal&&!(sameProv&&m.hasKey)&&!hasWorkerSec&&!(pObj&&pObj.custom)){infoBox('Введите API-ключ','Укажите API-ключ выбранного провайдера, чтобы загрузить список моделей.');return}
      b.disabled=true;b.innerHTML=ic('refresh',18);b.classList.add('spin');
      try{
        const j=await upApi('POST','/admin/finance/users/'+encodeURIComponent(uid)+'/managed/models',{provider:m.provider,key:keyVal,base:baseVal});
        const loaded=Array.isArray(j.models)?j.models:[];
        const extra=m.all.filter(x=>loaded.indexOf(x)<0);
        m.all=Array.from(m.on).concat(loaded.filter(x=>!m.on.has(x)),extra.filter(x=>!m.on.has(x)));
        renderUaManaged();toast('Загружено моделей: '+loaded.length);
      }catch(err){
        b.disabled=false;b.classList.remove('spin');b.innerHTML=ic('download',18);
        showError(err,{where:'cloud',title:'Не удалось загрузить модели',noNav:true});
      }
      return;
    }
    if(a==='msave'){
      const m=UA.managed,pObj=PROV[m.provider];
      const sameProv=m.active&&m.provider===m.origProvider;
      const keyVal=m.key.trim(),baseVal=m.base.trim(),nameVal=m.name.trim();
      const hasWorkerSec=typeof isAdminServerProv==='function'&&isAdminServerProv(m.provider);
      if(pObj&&pObj.custom&&!/^https:\/\//i.test(baseVal)){infoBox('Укажите Base URL','Для endpoint укажите адрес сервиса, начинающийся с https://');return}
      if(!keyVal&&!(sameProv&&m.hasKey)&&!hasWorkerSec&&!(pObj&&pObj.custom)){infoBox('Введите API-ключ','Чтобы сменить провайдера или подключить его впервые, вставьте API-ключ.');return}
      const models=uaManagedOrdered().filter(x=>m.on.has(x));
      if(!models.length){infoBox('Выберите модели','Отметьте галочкой хотя бы одну модель, чтобы пользователь мог продолжать общение.');return}
      b.disabled=true;b.textContent='Сохранение…';
      try{
        const j=await upApi('PUT','/admin/finance/users/'+encodeURIComponent(uid)+'/managed',{
          provider:m.provider,key:keyVal,base:baseVal,name:nameVal,models:models,notify:!!UA.manNotify
        });
        m.active=true;m.origProvider=m.provider;m.key='';
        m.hasKey=!!(j&&j.has_key);m.useWorkerKey=!!(j&&j.use_worker_key);m.keyHint=(j&&j.key_hint)||'';
        m.origBase=m.base;m.origName=m.name;m.origAll=m.all.slice();m.origOn=new Set(models);
        if(UA.user)UA.user.has_managed=1;
        const uItem=uaFindUser(uid);if(uItem){uItem.has_managed=1;renderFinUsers()}
        renderUaHero();renderUaManaged();
        hap('medium');toast('Подключение сохранено ('+models.length+' мод.)');
        if(user&&String(user.id)===uid){syncManaged().then(()=>{save();renderTop()}).catch(()=>{})}
      }catch(err){
        b.disabled=false;b.textContent='Сохранить подключение';
        showError(err,{where:'cloud',title:'Не удалось сохранить настройки',noNav:true});
      }
      return;
    }
    if(a==='deltxgrp'){
      const ids=String(b.dataset.txids||'').split(',').filter(Boolean);
      if(!ids.length)return;
      const nm=b.dataset.nm||'Операции';
      const ok=await dialog({
        title:'Удалить блок операций?',
        text:'Все записи ('+ids.length+') для «'+nm+'» будут удалены из истории пользователя. Текущий баланс при этом не изменится.',
        ok:'Удалить',
        danger:true
      });
      if(!ok)return;
      b.disabled=true;
      try{
        await Promise.all(ids.map(id=>upApi('DELETE','/admin/finance/users/'+encodeURIComponent(uid)+'/tx/'+encodeURIComponent(id))));
        const delSet=new Set(ids.map(String));
        UA.tx=(UA.tx||[]).filter(x=>!delSet.has(String(x.id)));
        renderUaTx(true);
        if(user&&String(user.id)===uid){WAL.ts=0;loadWallet(true).catch(()=>{})}
        hap('medium');toast('Блок удалён ('+ids.length+')');
      }catch(err){
        b.disabled=false;
        showError(err,{where:'cloud',title:'Не удалось удалить блок операций',noNav:true});
      }
      return;
    }
    if(a==='deltx'){
      const txId=b.dataset.txid;if(!txId)return;
      const ok=await dialog({
        title:'Удалить запись из истории?',
        text:'Эта запись будет удалена из истории операций пользователя. Текущий баланс при этом не изменится.',
        ok:'Удалить',
        danger:true
      });
      if(!ok)return;
      b.disabled=true;
      try{
        await upApi('DELETE','/admin/finance/users/'+encodeURIComponent(uid)+'/tx/'+encodeURIComponent(txId));
        UA.tx=(UA.tx||[]).filter(x=>String(x.id)!==String(txId));
        renderUaTx(true);
        if(user&&String(user.id)===uid){WAL.ts=0;loadWallet(true).catch(()=>{})}
        hap('medium');toast('Запись удалена');
      }catch(err){
        b.disabled=false;
        showError(err,{where:'cloud',title:'Не удалось удалить запись',noNav:true});
      }
    }
  });

  // Свайп влево для удаления записей и целых блоков в истории операций
  const TX_SW={el:null,fg:null,w:54,pid:null,sx:0,sy:0,base:0,tx:0,drag:false,locked:false};
  const txCloseAll=except=>{
    page.querySelectorAll('.tx-swipe.sw-open').forEach(el=>{
      if(el===except)return;
      el.classList.remove('sw-open');
      const f=el.querySelector(':scope > .tx, :scope > .tx-grp');
      if(f)f.style.transform='';
    });
  };
  const txReset=()=>{
    if(TX_SW.el)TX_SW.el.classList.remove('sw-drag');
    TX_SW.el=null;TX_SW.fg=null;TX_SW.pid=null;TX_SW.drag=false;TX_SW.locked=false;
  };
  page.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'&&e.button!==0)return;
    if(e.target.closest('.tx-delact'))return;
    const sw=e.target.closest('.tx-swipe');
    if(!sw){txCloseAll();return}
    const fg=sw.querySelector(':scope > .tx, :scope > .tx-grp');if(!fg)return;
    TX_SW.el=sw;TX_SW.fg=fg;TX_SW.w=54;
    TX_SW.pid=e.pointerId;TX_SW.sx=e.clientX;TX_SW.sy=e.clientY;
    TX_SW.base=sw.classList.contains('sw-open')?-TX_SW.w:0;
    TX_SW.tx=TX_SW.base;TX_SW.drag=false;TX_SW.locked=false;
  });
  page.addEventListener('pointermove',e=>{
    if(!TX_SW.el||e.pointerId!==TX_SW.pid)return;
    const dx=e.clientX-TX_SW.sx,dy=e.clientY-TX_SW.sy;
    if(!TX_SW.locked){
      if(Math.abs(dx)<8&&Math.abs(dy)<8)return;
      if(Math.abs(dx)>Math.abs(dy)*1.15){
        TX_SW.locked=true;TX_SW.drag=true;
        txCloseAll(TX_SW.el);
        TX_SW.el.classList.add('sw-drag');
        try{page.setPointerCapture(e.pointerId)}catch(_){}
      }else{
        txReset();return;
      }
    }
    if(!TX_SW.drag)return;
    let nx=TX_SW.base+dx;
    if(nx>0)nx=0;
    if(nx<-TX_SW.w)nx=-TX_SW.w+(nx+TX_SW.w)*0.25;
    TX_SW.tx=nx;
    TX_SW.fg.style.transform='translate3d('+nx.toFixed(1)+'px,0,0)';
  });
  const txFinish=e=>{
    if(!TX_SW.el||e.pointerId!==TX_SW.pid)return;
    const sw=TX_SW.el,fg=TX_SW.fg,wasDrag=TX_SW.drag,tx=TX_SW.tx,w=TX_SW.w;
    try{if(page.hasPointerCapture&&page.hasPointerCapture(e.pointerId))page.releasePointerCapture(e.pointerId)}catch(_){}
    sw.classList.remove('sw-drag');
    fg.style.transform='';
    if(wasDrag){
      const open=tx<-w*0.4;
      sw.classList.toggle('sw-open',open);
      if(open)hap();
    }else if(sw.classList.contains('sw-open')&&!e.target.closest('.tx-delact')){
      sw.classList.remove('sw-open');
    }
    txReset();
  };
  page.addEventListener('pointerup',txFinish);
  page.addEventListener('pointercancel',txFinish);
})();

