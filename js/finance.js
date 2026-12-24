'use strict';
/* ---------- Финансовая админ-панель (Этап 6) ---------- */
const FIN={tab:'stats',days:30,payDays:0,stats:null,users:[],q:'',payments:[],packages:[],loading:false,ts:{stats:0,users:0,payments:0,packs:0},inflightAll:null,inflight:{}};const FIN_TTL=45000;
const FIN_PERS=[[1,'Сегодня'],[7,'7 дней'],[30,'30 дней'],[0,'Всё время']];
const fmtUsd=n=>{const v=Number(n)||0,a=Math.abs(v);return (v<0?'−':'')+'$'+a.toFixed(a>0&&a<1?4:2)};

function renderFinTabs(){
  const el=$('#finTabs');if(!el)return;
  const tabs=[['stats','Сводка'],['payments','Оплаты'],['packs','Пакеты']];
  if(!el.firstChild)el.innerHTML=tabs.map(t=>'<button class="fin-tab" data-fin="tab" data-t="'+t[0]+'">'+t[1]+'</button>').join('');
  el.querySelectorAll('.fin-tab').forEach(b=>b.classList.toggle('on',b.dataset.t===FIN.tab));
}
function renderFinUsers(forceFade){
  const el=$('#fbBalPane');if(!el)return;
  const q=(FIN.q||'').trim().toLowerCase();
  const list=(FIN.users||[]).filter(u=>!q||String(u.user_id).indexOf(q)>=0||String(u.first_name||'').toLowerCase().indexOf(q)>=0||String(u.username||'').toLowerCase().indexOf(q)>=0);
  const html=
    '<div class="row" style="margin:2px 0 12px;gap:8px">'+
      '<label class="search" style="flex:1"><span>'+ic('search',16)+'</span><input id="finSearch" value="'+esc(FIN.q)+'" placeholder="Поиск по имени, @username, ID" autocomplete="off"></label>'+
      '<button class="btn pri sm" data-fin="adjbyid" style="height:44px;padding:0 14px;white-space:nowrap">+ По ID</button>'+
    '</div>'+
    (FIN.loading&&!FIN.ts.users?skel([110,110,110]):
      !list.length?'<div class="fb-empty">Пользователи не найдены.</div>':
      list.map(u=>{
        const nm=u.first_name||('ID '+u.user_id);
        const isInf=!!Number(u.unlimited);
        const sub=[u.username?'@'+String(u.username).replace(/^@/,''):'','ID '+u.user_id,u.has_managed?'промокод':'свой API'].filter(Boolean).join(' · ');
        return '<div class="fin-u"><div class="fin-u-top"><div class="fin-u-who"><b>'+esc(nm)+'</b><small>'+esc(sub)+'</small></div>'+
          '<div class="fin-u-bal">'+(isInf?'<span class="inf-sym" aria-label="Безлимит">∞</span>':fmtCr(u.balance))+'<small>потр. '+fmt(u.total_spent)+'</small></div></div>'+
          '<div class="rc-acts">'+
            '<button class="btn pri sm rc-open" data-fin="uopen" data-uid="'+esc(u.user_id)+'" data-nm="'+esc(nm)+'">Настройки</button>'+
          '</div></div>';
      }).join(''));
  setHtml(el,html,forceFade?'force':true);
}
async function deleteFinUser(uid,name,btn){
  const nm=name||('ID '+uid);
  const ok=await dialog({
    title:'Удалить пользователя?',
    text:'У «'+nm+'» будет сброшено системное подключение, полностью удалены вся информация о пользователе, баланс, история операций и карточка. Сводка выданных кредитов обновится.',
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
        '<button class="fin-actbtn" data-fin="creditsettings">Коэффициенты и курс</button>'+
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
          (lowCov?'<div class="fin-warn">У пользователей на балансе ('+fmtCr(s.total_balances)+') больше кредитов, чем осталось у провайдера.</div>':'')+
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
        '<div class="fin-ch"><h4>Кошелёк провайдера и кредиты</h4><button class="btn sm" data-fin="pwedit">Расчёт</button></div>'+
        pwHero+
        '<div class="fin-split">'+
          '<div class="fin-stat"><small>Выдано кредитов</small><b>'+fmtCr(s.total_granted_all)+'</b><span>На руках: '+fmtCr(s.total_balances)+' ('+s.wallet_users+' чел.)</span></div>'+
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
          '<div class="fin-row"><div class="fin-row-l">Курс и списание<small>Базовая ставка 1 токен = 1 Credit</small></div><div class="fin-row-r">1 ⭐ = $'+s.star_usd_rate+'</div></div>'+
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
        '<small>'+esc(fbDate(p.paid_at||p.created_at))+' · +'+fmtCr(p.credits)+' Cr</small></div>'+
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
            '<div><div class="pkg-t">'+esc(p.title||'Пакет')+'</div><div class="pkg-cr">'+fmtCr(p.credits)+'<small>VEYRA Credits</small></div></div>'+
            '<span class="pkg-st">'+p.stars+' ⭐</span></div>';
        }).join('')+'</div>'
      :'<div class="hint" style="text-align:center">Нет активных пакетов</div>';

    put(
      '<h3>Пакеты VEYRA Credits</h3>'+
      '<div class="pk-adm-grid">'+
      FIN.packages.map((p,i)=>
        '<div class="pk-adm">'+
          '<div class="pk-adm-top">'+
            '<div class="pk-adm-t">'+esc(p.title||'Пакет')+'</div>'+
            '<div class="pk-adm-cr">'+fmtCr(p.credits)+'</div>'+
            '<div class="pk-adm-sub">'+p.stars+' ⭐'+(p.badge?' · '+esc(p.badge):'')+(p.active===false?' · скрыт':'')+'</div>'+
          '</div>'+
          '<div class="pk-adm-acts">'+
            '<button class="btn sm pk-ed" data-fin="pkedit" data-i="'+i+'">Изм.</button>'+
            '<button class="btn dan sm pk-dl" data-fin="pkdel" data-i="'+i+'" aria-label="Удалить пакет">'+ic('trash',14)+'</button>'+
          '</div>'+
        '</div>'
      ).join('')+
      '</div>'+
      '<div class="btns one"><button class="btn pri" data-fin="pkadd">+ Добавить пакет</button><button class="btn" data-fin="pkreset">По умолчанию</button></div>'+
      '<h3>Превью кошелька пользователя</h3>'+
      '<div class="wal-prev">'+
        '<div class="uc wal-hero">'+
          '<div class="wal-hero-tier">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml('pro','sz-hero'):'')+'</div>'+
          '<div class="wal-lbl">Текущий баланс</div>'+
          '<div class="wal-num">200 000</div>'+
          '<div class="wal-unit">VEYRA Credits</div>'+
          '<div class="wal-sub"><span>Начислено: 200 000</span><span>Потрачено: 0</span></div>'+
          '<div class="bar" style="margin-top:10px"><i style="width:100%"></i></div>'+
        '</div>'+
        '<div class="wp-h">Пополнить через Telegram Stars</div>'+
        (typeof renderTierAccordion==='function'?renderTierAccordion(true):prevCards)+
      '</div>');
  }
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
    }catch(e){
      // совместимость со старой версией воркера без /admin/finance/all
      if(e&&e.status===404){
        const now=Date.now();
        await Promise.all([
          upApi('GET','/admin/finance/stats?days='+FIN.days).then(j=>{FIN.stats=j;FIN.ts.stats=now}).catch(()=>{}),
          upApi('GET','/admin/finance/users').then(j=>{FIN.users=Array.isArray(j.items)?j.items:[];FIN.ts.users=now}).catch(()=>{}),
          upApi('GET','/admin/finance/payments?days='+FIN.payDays).then(j=>{FIN.payments=Array.isArray(j.items)?j.items:[];FIN.ts.payments=now}).catch(()=>{}),
          upApi('GET','/admin/finance/packages').then(j=>{FIN.packages=Array.isArray(j.packages)?j.packages:[];FIN.ts.packs=now}).catch(()=>{})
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
      if($('#fbPage')&&$('#fbPage').classList.contains('open'))renderFinUsers();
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
        FIN.packages=Array.isArray(j.packages)?j.packages:[];FIN.ts.packs=Date.now();
      }
    }catch(e){
      if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить данные финансов',noNav:true});
    }finally{
      FIN.loading=false;FIN.inflight[tab]=null;FIN.tried=true;
      if(rb)rb.classList.remove('spin');
      if(tab==='users'){
        if($('#fbPage')&&$('#fbPage').classList.contains('open'))renderFinUsers();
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
async function openCreditSettingsModal(){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  let cfg={coefficients:{},conversion:{credits_per_usd:100000},budget:{}};
  let imageCfg={enabled:true,model:'',base_credits:1000};
  let mediaFree={free:{}};
  try{
    cfg=await upApi('GET','/admin/finance/credit-settings');
    imageCfg=await upApi('GET','/admin/finance/image-generation');
    try{mediaFree=await upApi('GET','/admin/finance/media-free')}catch(e){mediaFree={free:{}}}
  }catch(e){showError(e,{where:'cloud',title:'Не удалось загрузить коэффициенты',noNav:true});return}
  const tiers=['free','basic','pro','ultra'],cats=[['general','Общие'],['voice','Голосовой чат'],['image','Изображения']];
  d.classList.remove('context');
  d.innerHTML='<div class="dcard fb fin-dialog" role="dialog" aria-modal="true">'+
    '<div class="fb-h"><h4>Коэффициенты списания</h4><button class="ib" data-cs="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
    '<div class="fin-grid2">'+cats.map(c=>(
      '<div><b>'+esc(c[1])+'</b>'+tiers.map(t=>
        '<label style="display:block;margin:8px 0 3px;color:var(--muted);font-size:12px">'+t.toUpperCase()+'</label>'+
        '<input data-cs-coeff="'+t+':'+c[0]+'" inputmode="decimal" value="'+esc((cfg.coefficients[t]&&cfg.coefficients[t][c[0]])||1)+'">'
      ).join('')
    )).join('')+'</div>'+
    '<label style="display:block;margin:10px 0 5px">Курс: VEYRA Credits за $1 API</label>'+
    '<input id="csConv" inputmode="numeric" value="'+esc(cfg.conversion.credits_per_usd||100000)+'">'+
    '<div class="fin-grid2">'+
      '<div><label>Дневной лимит OpenRouter $</label><input id="csDaily" inputmode="decimal" value="'+esc(cfg.budget.daily_usd||0)+'"></div>'+
      '<div><label>Месячный лимит $</label><input id="csMonthly" inputmode="decimal" value="'+esc(cfg.budget.monthly_usd||0)+'"></div>'+
    '</div>'+
    '<label style="display:block;margin:8px 0 5px">Максимум одного запроса $</label><input id="csMax" inputmode="decimal" value="'+esc(cfg.budget.max_request_usd||0)+'">'+
    '<h4 style="margin:14px 0 8px">Генерация изображений</h4>'+
    '<label class="fb-anon" style="margin:0 0 8px"><input type="checkbox" id="csImageEnabled"'+(imageCfg.enabled!==false?' checked':'')+'><span>Функция включена</span></label>'+
    '<label style="display:block;margin:8px 0 5px">OpenRouter model ID</label><input id="csImageModel" value="'+esc(imageCfg.model||'')+'" placeholder="provider/model">'+
    '<label style="display:block;margin:8px 0 5px">Базовая цена одной генерации, VC</label><input id="csImageCredits" inputmode="numeric" value="'+esc(imageCfg.base_credits||1000)+'">'+
    '<h4 style="margin:16px 0 6px">Бесплатный резерв (free-модели)</h4>'+
    '<small style="display:block;margin-bottom:6px;color:var(--muted)">Используется, когда у пользователя нет своего ключа и он не на подписке. Только модели с нулевой ценой. Пустое поле — функция недоступна.</small>'+
    [['stt','Распознавание речи'],['tts','Озвучка'],['image','Изображения']].map(fn=>{
      const cur=(mediaFree&&mediaFree.free&&mediaFree.free[fn[0]])||{};
      return '<label style="display:block;margin:8px 0 3px;color:var(--muted);font-size:12px">'+fn[1]+'</label>'+
        '<div class="fin-grid2">'+
          '<select data-mf-prov="'+fn[0]+'">'+['','openrouter','openai','gemini','groq'].map(p=>'<option value="'+p+'"'+((cur.provider||'')===p?' selected':'')+'>'+(p||'— выкл —')+'</option>').join('')+'</select>'+
          '<input data-mf-model="'+fn[0]+'" value="'+esc(cur.model||'')+'" placeholder="provider/model или пусто">'+
        '</div>';
    }).join('')+
    '<button class="btn pri cn-b" data-cs="save">Сохранить</button>'+
  '</div>';
  d.classList.add('finance-dialog','on');
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-cs]');if(!b)return;
    if(b.dataset.cs==='close'){close();return}
    if(b.dataset.cs==='save'){
      const coefficients={};tiers.forEach(t=>coefficients[t]={});
      d.querySelectorAll('[data-cs-coeff]').forEach(i=>{const [t,c]=i.dataset.csCoeff.split(':');coefficients[t][c]=Number(i.value)||1});
      const payload={coefficients,conversion:{credits_per_usd:Number($('#csConv').value)||100000},budget:{daily_usd:Number($('#csDaily').value)||0,monthly_usd:Number($('#csMonthly').value)||0,max_request_usd:Number($('#csMax').value)||0}};
      b.disabled=true;
      try{
        await upApi('PUT','/admin/finance/credit-settings',payload);
        await upApi('PUT','/admin/finance/image-generation',{
          enabled:!!$('#csImageEnabled').checked,
          model:$('#csImageModel').value.trim(),
          base_credits:Number($('#csImageCredits').value)||1000
        });
        const free={};
        ['stt','tts','image'].forEach(fn=>{
          const prov=d.querySelector('[data-mf-prov="'+fn+'"]');
          const mdl=d.querySelector('[data-mf-model="'+fn+'"]');
          const model=mdl?String(mdl.value||'').trim():'';
          free[fn]={provider:model&&prov?prov.value:'',model:model};
        });
        await upApi('PUT','/admin/finance/media-free',{free});
        close();toast('Настройки списания сохранены');
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось сохранить коэффициенты',noNav:true})}
    }
  };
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
function openAdjustDialog(uid,name,dir,isInf,currentTier){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  const isAdd=dir>=0;
  const inf=!!isInf;
  const tier=typeof normTier==='function'?normTier(currentTier||'basic'):(currentTier||'basic');
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb fin-dialog" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>'+(isAdd?'Начислить кредиты':'Списать кредиты')+'</h4><button class="ib" data-fa="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<p class="hint" style="margin:8px 2px 10px">'+esc(name)+(uid?' · ID '+esc(uid):'')+(inf?' · <b style="color:var(--acc)">Безлимит (∞)</b>':'')+'</p>'+
      (!uid?'<input id="faUid" inputmode="numeric" placeholder="Telegram ID пользователя" autocomplete="off">':'')+
      '<label style="display:block;margin:8px 2px 5px;color:var(--muted);font-size:13px">Тариф пользователя</label>'+
      '<select id="faTier"><option value="free"'+(tier==='free'?' selected':'')+'>FREE</option><option value="basic"'+(tier==='basic'?' selected':'')+'>BASIC</option><option value="pro"'+(tier==='pro'?' selected':'')+'>PRO</option><option value="ultra"'+(tier==='ultra'?' selected':'')+'>ULTRA</option></select>'+
      '<button class="btn sm cn-b" data-fa="tier" style="margin:8px 0 12px">Сохранить тариф</button>'+
      '<input id="faAmt" inputmode="numeric" placeholder="Количество VEYRA Credits" value="'+(isAdd?'200000':'')+'" autocomplete="off">'+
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
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-fa]');if(!b)return;
    const a=b.dataset.fa;
    if(a==='close'){close();return}
    if(a==='tier'){
      const targetId=(uid||($('#faUid')&&$('#faUid').value.trim())||'').trim();
      if(!/^\d{3,20}$/.test(targetId)){infoBox('Неверный ID','Введите числовой Telegram ID пользователя.');return}
      b.disabled=true;
      try{
        await upApi('POST','/admin/finance/users/'+encodeURIComponent(targetId)+'/adjust',{tier:$('#faTier').value,reason:'Изменение тарифа администратором',notify:false});
        close();hap('medium');toast('Тариф пользователя сохранён');
        FIN.ts.stats=0;FIN.ts.users=0;loadFin(true,'users');
        if(user&&String(user.id)===targetId){WAL.ts=0;loadWallet(true).catch(()=>{})}
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось изменить тариф',noNav:true})}
      return;
    }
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
      if(!rawAmt){infoBox('Укажите сумму','Введите количество VEYRA Credits.');return}
      const delta=isAdd?rawAmt:-rawAmt;
      const reason=($('#faReason')&&$('#faReason').value.trim())||'';
      const notify=isAdd&&!!($('#faNotify')&&$('#faNotify').checked);
      b.disabled=true;
      try{
        await upApi('POST','/admin/finance/users/'+encodeURIComponent(targetId)+'/adjust',{amount:delta,reason:reason,notify:notify});
        close();hap('medium');toast(isAdd?'Начислено +'+fmtCr(rawAmt)+' Cr':'Списано −'+fmtCr(rawAmt)+' Cr');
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
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;popLayer(close)};
  pushLayer(close);
  d.onclick=e=>{
    const tgBtn=e.target.closest('[data-txg]');
    if(tgBtn){toggleTxGroup(tgBtn);return}
    const archive=e.target.closest('[data-archive-tx]');
    if(archive){
      dialog({title:'Скрыть запись в кошельке?',text:'Запись останется в административном учёте и не будет показана пользователю.',ok:'Скрыть',danger:true}).then(async ok=>{
        if(!ok)return;
        try{
          await upApi('POST','/admin/finance/users/'+encodeURIComponent(uid)+'/tx/'+encodeURIComponent(archive.dataset.archiveTx)+'/archive');
          toast('Запись скрыта в кошельке');
          const j=await upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx');
          const l=$('#ftList');if(l)l.innerHTML=renderTxList(j.items||[],true);
        }catch(err){showError(err,{where:'cloud',title:'Не удалось скрыть запись',noNav:true})}
      });
      return;
    }
    if(e.target===d||e.target.closest('[data-ft="close"]'))close();
  };
  try{
    const j=await upApi('GET','/admin/finance/users/'+encodeURIComponent(uid)+'/tx');
    const l=$('#ftList');if(l)l.innerHTML=renderTxList(j.items||[],true);
  }catch(err){close();showError(err,{where:'cloud',title:'Не удалось загрузить историю',noNav:true})}
}
async function openUserModelsModal(uid,name){
  const d=$('#dlg');if(d.classList.contains('on'))return;
  d.classList.remove('context');
  d.innerHTML='<div class="dcard fb fin-user-dialog fin-dialog um-dialog" role="dialog" aria-modal="true"><div class="fb-h"><h4>Настройки: '+esc(name)+'</h4><button class="ib" data-um="close">'+ic('x',20)+'</button></div><div id="umBody" class="fin-dialog-content"><div class="hint" style="text-align:center">Загрузка…</div></div></div>';
  d.classList.add('finance-dialog','on');
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.oninput=null;d.onchange=null;d.onkeydown=null;d.style.paddingBottom='';popLayer(close)};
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
        '<div><label style="display:block;margin:0 0 5px;color:var(--muted);font-size:13px">VEYRA Credits</label><input id="pkCr" inputmode="numeric" value="'+(ex?ex.credits:'500000')+'"></div>'+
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
      if(cr<1000||st<1){infoBox('Проверьте поля','Минимум 1 000 кредитов и 1 ⭐.');return}
      const next=FIN.packages.map(x=>Object.assign({},x));
      const obj={id:ex?ex.id:('pack_'+Date.now().toString(36)),title:title||(fmtCr(cr)+' Cr'),credits:cr,stars:st,badge:badge,active:true};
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
$('#finPage').addEventListener('click',async e=>{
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
  else if(a==='creditsettings'){openCreditSettingsModal()}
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

/* ==========================================================================
   Страница пользователя (Пользователи → «Настройки»)
   Одна кнопка в списке открывает отдельную панель: тариф, безлимит, кредиты,
   системное подключение, история операций и удаление пользователя.
   ========================================================================== */
const FINU = { uid: '', name: '', tx: [], loading: false, ts: 0 };
const FINU_TIERS = [['free', 'FREE'], ['basic', 'BASIC'], ['pro', 'PRO'], ['ultra', 'ULTRA']];

function finUserOf(uid) {
  return (FIN.users || []).find(u => String(u.user_id) === String(uid)) || null;
}

/* кто и когда менял тариф/безлимит — из журнала операций */
function finUserRightsLog(tx) {
  const out = [];
  (tx || []).forEach(t => {
    if (t.type !== 'admin_tier' && t.type !== 'admin_unlimited' && t.type !== 'admin_limited') return;
    let m = {};
    try { m = JSON.parse(t.meta || '{}') || {}; } catch (e) {}
    const what = t.type === 'admin_tier'
      ? 'Тариф → ' + String(m.tier || '').toUpperCase()
      : (t.type === 'admin_unlimited' ? 'Безлимит включён' : 'Безлимит снят');
    out.push(what + ' · ' + fbDate(t.created_at) + (m.by ? ' · админ ' + m.by : ''));
  });
  return out.slice(0, 4);
}

function renderFinUser() {
  const el = $('#fbUserBody');
  if (!el) return;
  const u = finUserOf(FINU.uid) || { user_id: FINU.uid, balance: 0, tier: 'basic', unlimited: 0, total_spent: 0 };
  const isInf = !!Number(u.unlimited);
  const tier = String(u.tier || 'basic').toLowerCase();
  const nm = u.first_name || FINU.name || ('ID ' + u.user_id);
  const sub = [u.username ? '@' + String(u.username).replace(/^@/, '') : '', 'ID ' + u.user_id, u.has_managed ? 'промокод' : 'свой API'].filter(Boolean).join(' · ');
  const log = finUserRightsLog(FINU.tx);

  const tierBtns = FINU_TIERS.map(t =>
    '<button class="btn sm' + (t[0] === tier ? ' pri' : '') + '" data-fu="tier" data-t="' + t[0] + '">' + t[1] + '</button>'
  ).join('');

  el.innerHTML =
    '<div class="uc wal-hero">' +
      '<div class="wal-lbl">' + esc(nm) + '</div>' +
      '<div class="wal-num' + (isInf ? ' inf' : '') + '">' + (isInf ? '∞' : fmtCr(u.balance)) + '</div>' +
      '<div class="wal-unit">' + (isInf ? 'VEYRA Credits · Безлимит' : 'VEYRA Credits · ' + tier.toUpperCase()) + '</div>' +
      '<div class="wal-sub"><span>' + esc(sub) + '</span><span>Потрачено: ' + fmtCr(u.total_spent) + '</span></div>' +
    '</div>' +
    '<h3>Тариф</h3>' +
    '<div class="btns" style="flex-wrap:wrap;gap:8px">' + tierBtns + '</div>' +
    '<p class="hint" style="margin:8px 0 0">Тариф применяется на Worker сразу. Приветственный BASIC снимается сам после исчерпания бонусных кредитов; назначенный администратором тариф не снимается.</p>' +
    '<h3>Безлимит</h3>' +
    '<div class="gb"><div class="ntf-row"><div class="ntf-lbl"><b>Безлимитный доступ (∞)</b><small>Отдельное разрешение, не связано с тарифом</small></div>' +
      '<button class="ntf-sw" data-fu="unlimited" role="switch" aria-checked="' + (isInf ? 'true' : 'false') + '" aria-label="Безлимит"><i></i></button></div></div>' +
    (log.length ? '<p class="hint" style="margin:8px 0 0">' + log.map(esc).join('<br>') + '</p>' : '') +
    '<h3>Кредиты</h3>' +
    '<div class="btns" style="gap:8px">' +
      '<button class="btn pri" data-fu="grant" style="flex:1">Начислить</button>' +
      '<button class="btn" data-fu="debit" style="flex:1">Списать</button>' +
    '</div>' +
    '<h3>Системное подключение</h3>' +
    '<button class="btn" data-fu="managed" style="width:100%">Настроить провайдера и модели</button>' +
    '<h3>История операций</h3>' +
    (FINU.loading && !FINU.tx.length
      ? '<div class="hint" style="text-align:center;padding:14px 0">Загрузка…</div>'
      : renderTxList(FINU.tx, true)) +
    '<h3>Удаление</h3>' +
    '<button class="btn dan" data-fu="delete" style="width:100%">Удалить пользователя</button>' +
    '<p class="hint" style="margin:8px 0 0">Удаляются карточка, баланс, системное подключение и история операций. Действие необратимо. В списке то же самое доступно свайпом строки влево.</p>';
}

async function loadFinUserTx() {
  if (!FINU.uid) return;
  FINU.loading = true;
  try {
    const j = await upApi('GET', '/admin/finance/users/' + encodeURIComponent(FINU.uid) + '/tx');
    FINU.tx = Array.isArray(j.items) ? j.items : [];
    FINU.ts = Date.now();
  } catch (e) {
    FINU.tx = [];
  } finally {
    FINU.loading = false;
    if ($('#fbUser').classList.contains('open')) renderFinUser();
  }
}

async function refreshFinUser() {
  try {
    const j = await upApi('GET', '/admin/finance/users');
    if (Array.isArray(j.items)) FIN.users = j.items;
  } catch (e) {}
  await loadFinUserTx();
  renderFinUser();
  renderFinUsers();
}

function openFinUser(uid, name) {
  FINU.uid = String(uid);
  FINU.name = name || '';
  FINU.tx = [];
  const t = $('#fbUserTitle');
  if (t) t.textContent = name || 'Пользователь';
  $('#fbUser').classList.add('open');
  pushLayer(closeFinUser);
  renderFinUser();
  loadFinUserTx();
}

function closeFinUser() {
  if (!$('#fbUser').classList.contains('open')) return;
  $('#fbUser').classList.remove('open');
  popLayer(closeFinUser);
  FINU.uid = '';
}

async function finUserSetTier(tier, btn) {
  if (!FINU.uid) return;
  if (btn) btn.disabled = true;
  try {
    const j = await upApi('POST', '/admin/finance/users/' + encodeURIComponent(FINU.uid) + '/adjust', { tier: tier, notify: false });
    const u = finUserOf(FINU.uid);
    if (u && j && j.credits) Object.assign(u, { tier: j.credits.tier, balance: j.credits.balance, unlimited: j.credits.unlimited ? 1 : 0 });
    toast('Тариф изменён: ' + String(tier).toUpperCase());
    await loadFinUserTx();
    renderFinUser();
    renderFinUsers();
  } catch (err) {
    showError(err, { where: 'cloud', title: 'Не удалось изменить тариф', noNav: true });
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function finUserSetUnlimited(on, btn) {
  if (!FINU.uid) return;
  if (btn) btn.disabled = true;
  try {
    const j = await upApi('POST', '/admin/finance/users/' + encodeURIComponent(FINU.uid) + '/adjust', { unlimited: !!on });
    const u = finUserOf(FINU.uid);
    if (u && j && j.credits) Object.assign(u, { tier: j.credits.tier, balance: j.credits.balance, unlimited: j.credits.unlimited ? 1 : 0 });
    toast(on ? 'Безлимит включён' : 'Безлимит снят');
    await loadFinUserTx();
    renderFinUser();
    renderFinUsers();
  } catch (err) {
    showError(err, { where: 'cloud', title: 'Не удалось изменить безлимит', noNav: true });
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function finUserArchiveTx(txId) {
  if (!FINU.uid || !txId) return;
  const ok = await dialog({
    title: 'Скрыть запись в кошельке?',
    text: 'Запись останется в административном учёте и не будет показана пользователю.',
    ok: 'Скрыть',
    danger: true
  });
  if (!ok) return;
  try {
    await upApi('POST', '/admin/finance/users/' + encodeURIComponent(FINU.uid) + '/tx/' + encodeURIComponent(txId) + '/archive');
    toast('Запись скрыта в кошельке');
    await loadFinUserTx();
  } catch (err) {
    showError(err, { where: 'cloud', title: 'Не удалось скрыть запись', noNav: true });
  }
}
