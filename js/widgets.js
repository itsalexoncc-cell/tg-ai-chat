'use strict';
/* =====================================================================
   СИСТЕМА СТРУКТУРИРОВАННЫХ КАРТОЧЕК (ВИДЖЕТОВ) ДЛЯ ВЕБ-ПОИСКА
   Диспетчер WidgetRenderer + 5 карточек:
   WeatherCard, FinanceCard, ScheduleCard, ProductCard, PlaceCard
   ===================================================================== */
(function(){
  const escHtml=s=>typeof esc==='function'
    ?esc(s)
    :String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  function cleanText(v){
    if(v===null||v===undefined||typeof v==='boolean')return '';
    const s=String(v).replace(/\s+/g,' ').trim();
    if(!s||s==='null'||s==='undefined'||s==='NaN'||s==='N/A')return '';
    return s;
  }

  function toNum(v){
    if(v===null||v===undefined||typeof v==='boolean')return null;
    if(typeof v==='number')return Number.isFinite(v)?v:null;
    if(typeof v==='string'){
      const c=v.replace(/[\u00a0\s]/g,'').replace(/,/g,'.').replace(/^\+/,'');
      if(!c||!/^-?\d+(\.\d+)?$/.test(c))return null;
      const n=Number(c);
      return Number.isFinite(n)?n:null;
    }
    return null;
  }

  function safeUrl(u){
    const s=cleanText(u);
    return /^https?:\/\/[^\s"'<>]+$/i.test(s)?s:'';
  }

  function safeTel(p){
    const raw=cleanText(p);
    if(!raw)return '';
    const digits=raw.replace(/[^\d+]/g,'');
    return digits.replace(/\D/g,'').length>=5?digits:'';
  }

  const CURRENCY_MAP={RUB:'₽',RUR:'₽',USD:'$',EUR:'€',GBP:'£',CNY:'¥',JPY:'¥',KZT:'₸',TRY:'₺',BYN:'Br'};
  function fmtPrice(num,curRaw){
    const n=toNum(num);
    if(n===null)return '';
    const abs=Math.abs(n);
    const maxFrac=abs===0?0:(abs<0.01?6:(abs<1?4:(abs>=1000&&Math.abs(n-Math.round(n))<0.005?0:2)));
    const minFrac=(abs>=1&&abs<1000&&Math.abs(n-Math.round(n))>=0.005)?2:0;
    let numStr;
    try{
      numStr=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:minFrac,maximumFractionDigits:maxFrac}).format(n);
    }catch(e){
      numStr=String(Math.round(n*100)/100);
    }
    const c=cleanText(curRaw);
    if(!c)return numStr;
    const up=c.toUpperCase();
    const sym=CURRENCY_MAP[up]||c;
    if(sym==='$'||sym==='€'||sym==='£')return sym+numStr;
    return numStr+'\u00a0'+sym;
  }

  function fmtSignedNum(n,suffix,maxFrac){
    const v=toNum(n);
    if(v===null)return '';
    const sign=v>0?'+':(v<0?'−':'');
    const abs=Math.abs(v);
    let s;
    try{
      s=new Intl.NumberFormat('ru-RU',{minimumFractionDigits:0,maximumFractionDigits:maxFrac!=null?maxFrac:(abs<1?4:2)}).format(abs);
    }catch(e){s=String(Math.round(abs*100)/100)}
    return sign+s+(suffix||'');
  }

  function fmtTemp(n,unit){
    const v=toNum(n);
    if(v===null)return '';
    const r=Math.abs(v-Math.round(v))<0.15?Math.round(v):(Math.round(v*10)/10);
    const sign=r>0?'+':(r<0?'−':'');
    const absStr=String(Math.abs(r)).replace('.',',');
    const u=String(unit||'C').toUpperCase()==='F'?'F':'C';
    return {main:sign+absStr+'°',unit:u,full:sign+absStr+'°'+u};
  }

  function pluralReviews(n){
    const v=Math.abs(Math.round(Number(n)||0));
    const m10=v%10,m100=v%100;
    if(m10===1&&m100!==11)return 'отзыв';
    if(m10>=2&&m10<=4&&(m100<12||m100>14))return 'отзыва';
    return 'отзывов';
  }

  /* ---------- Векторные иконки погоды и карточек ---------- */
  function weatherSvg(kind,size){
    const s=size||36;
    const k=String(kind||'partly_cloudy').toLowerCase();
    if(k==='sun'){
      return '<svg class="sw-wic sw-w-sun" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<circle cx="18" cy="18" r="7.5" fill="currentColor" opacity=".92"/>'+
        '<g stroke="currentColor" stroke-width="2.2" stroke-linecap="round">'+
          '<path d="M18 4.2v3.1M18 28.7v3.1M4.2 18h3.1M28.7 18h3.1M8.2 8.2l2.2 2.2M25.6 25.6l2.2 2.2M27.8 8.2l-2.2 2.2M10.4 25.6l-2.2 2.2"/>'+
        '</g></svg>';
    }
    if(k==='cloud'){
      return '<svg class="sw-wic sw-w-cloud" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<path d="M11.2 26.5h14.3a5.8 5.8 0 0 0 .7-11.55A8.2 8.2 0 0 0 10.3 13a6.8 6.8 0 0 0 .9 13.5Z" fill="currentColor" opacity=".88"/></svg>';
    }
    if(k==='rain'){
      return '<svg class="sw-wic sw-w-rain" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<path d="M11 23h14.2a5.4 5.4 0 0 0 .6-10.76A7.8 7.8 0 0 0 10.5 10.4 6.4 6.4 0 0 0 11 23Z" fill="currentColor" opacity=".84"/>'+
        '<g stroke="#60a5fa" stroke-width="2.1" stroke-linecap="round"><path d="M13 26.5l-1.5 4M18.5 26.5l-1.5 4M24 26.5l-1.5 4"/></g></svg>';
    }
    if(k==='snow'){
      return '<svg class="sw-wic sw-w-snow" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<path d="M11 22.8h14.2a5.4 5.4 0 0 0 .6-10.76 7.8 7.8 0 0 0-15.3-1.84A6.4 6.4 0 0 0 11 22.8Z" fill="currentColor" opacity=".84"/>'+
        '<g fill="#93c5fd"><circle cx="13" cy="27.5" r="1.6"/><circle cx="18.5" cy="29.5" r="1.6"/><circle cx="24" cy="27.5" r="1.6"/></g></svg>';
    }
    if(k==='storm'){
      return '<svg class="sw-wic sw-w-storm" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<path d="M11 22.5h14.2a5.4 5.4 0 0 0 .6-10.76 7.8 7.8 0 0 0-15.3-1.84A6.4 6.4 0 0 0 11 22.5Z" fill="currentColor" opacity=".84"/>'+
        '<path d="M19.2 21.5l-3.4 5.6h3.3l-1.6 5.2 5.3-6.6h-3.4l1.8-4.2Z" fill="#fbbf24"/></svg>';
    }
    if(k==='fog'){
      return '<svg class="sw-wic sw-w-fog" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
        '<path d="M11.5 20.5h13.8a5 5 0 0 0 .5-9.96A7.3 7.3 0 0 0 11.4 8.8a6 6 0 0 0 .1 11.7Z" fill="currentColor" opacity=".72"/>'+
        '<g stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity=".75"><path d="M8 24.8h20M10.5 28.8h15"/></g></svg>';
    }
    // partly_cloudy
    return '<svg class="sw-wic sw-w-partly" width="'+s+'" height="'+s+'" viewBox="0 0 36 36" fill="none" aria-hidden="true">'+
      '<circle cx="13.2" cy="13.2" r="5.4" fill="#fbbf24"/>'+
      '<g stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round"><path d="M13.2 4.6v2M13.2 19.8v2M4.6 13.2h2M7.1 7.1l1.4 1.4M19.3 7.1l-1.4 1.4"/></g>'+
      '<path d="M13.5 27h12.8a5.2 5.2 0 0 0 .6-10.36 7.3 7.3 0 0 0-14.2-1.7A5.9 5.9 0 0 0 13.5 27Z" fill="currentColor" opacity=".92"/></svg>';
  }

  function miniIcon(name){
    if(name==='drop')return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2.7l5.5 6.3a7.8 7.8 0 1 1-11 0L12 2.7Z"/></svg>';
    if(name==='wind')return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.7 7.7a2.5 2.5 0 1 1 1.8 4.3H2"/><path d="M9.6 4.6A2 2 0 1 1 11 8H2"/><path d="M12.6 19.4A2 2 0 1 0 14 16H2"/></svg>';
    if(name==='pin')return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 5.5-8 12-8 12S4 15.5 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/></svg>';
    if(name==='clock')return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M12 7v5l3.2 2"/></svg>';
    if(name==='phone')return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6.2 6.2l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.7.7A2 2 0 0 1 22 16.9Z"/></svg>';
    if(name==='ext')return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17L17 7"/><path d="M8 7h9v9"/></svg>';
    if(name==='cal')return '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';
    if(name==='star')return '<svg width="13" height="13" viewBox="0 0 24 24" fill="#f59e0b" aria-hidden="true"><path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9L12 2.5Z"/></svg>';
    return '';
  }

  /* ---------- 1. WeatherCard ---------- */
  function WeatherCard(d){
    if(!d||typeof d!=='object')return '';
    const loc=cleanText(d.location);
    const tObj=fmtTemp(d.temperature,d.unit);
    if(!loc||!tObj)return '';

    const cond=cleanText(d.condition);
    const feels=fmtTemp(d.feels_like,d.unit);
    const hum=toNum(d.humidity);
    const wind=toNum(d.wind_speed);

    const pills=[];
    if(hum!==null&&hum>=0&&hum<=100){
      pills.push('<span class="sw-pill">'+miniIcon('drop')+'<span>Влажность '+Math.round(hum)+'%</span></span>');
    }
    if(wind!==null&&wind>=0){
      const ws=String(Math.round(wind*10)/10).replace('.',',');
      pills.push('<span class="sw-pill">'+miniIcon('wind')+'<span>Ветер '+ws+' м/с</span></span>');
    }

    let fcHtml='';
    if(Array.isArray(d.forecast)&&d.forecast.length){
      const items=[];
      d.forecast.slice(0,6).forEach(f=>{
        if(!f||typeof f!=='object')return;
        const lbl=cleanText(f.label);
        const fMax=fmtTemp(f.max,d.unit);
        const fMin=fmtTemp(f.min,d.unit);
        if(!lbl||(!fMax&&!fMin))return;
        const range=(fMax&&fMin&&fMax.main!==fMin.main)
          ?('<b>'+escHtml(fMax.main)+'</b><span>'+escHtml(fMin.main)+'</span>')
          :('<b>'+escHtml((fMax||fMin).main)+'</b>');
        items.push(
          '<div class="sw-fc-item">'+
            '<span class="sw-fc-lbl">'+escHtml(lbl)+'</span>'+
            weatherSvg(f.icon||'partly_cloudy',22)+
            '<div class="sw-fc-t">'+range+'</div>'+
          '</div>'
        );
      });
      if(items.length)fcHtml='<div class="sw-fc">'+items.join('')+'</div>';
    }

    return '<article class="sw-card sw-weather" aria-label="Погода: '+escHtml(loc)+'">'+
      '<div class="sw-w-top">'+
        '<div class="sw-w-head">'+
          '<div class="sw-w-loc">'+escHtml(loc)+'</div>'+
          (cond?'<div class="sw-w-cond">'+escHtml(cond)+'</div>':'')+
        '</div>'+
        '<div class="sw-w-icon">'+weatherSvg(d.icon||'partly_cloudy',42)+'</div>'+
      '</div>'+
      '<div class="sw-w-hero">'+
        '<div class="sw-w-temp">'+escHtml(tObj.main)+'<small>'+escHtml(tObj.unit)+'</small></div>'+
        (feels?'<div class="sw-w-feels">Ощущается как '+escHtml(feels.main)+'</div>':'')+
      '</div>'+
      (pills.length?'<div class="sw-pills">'+pills.join('')+'</div>':'')+
      fcHtml+
    '</article>';
  }

  /* ---------- 2. FinanceCard ---------- */
  function buildSparklineSvg(points,trend){
    if(!Array.isArray(points))return '';
    const pts=points.map(toNum).filter(n=>n!==null);
    if(pts.length<2)return '';
    const w=116,h=40,pad=4;
    let min=pts[0],max=pts[0];
    for(let i=1;i<pts.length;i++){
      if(pts[i]<min)min=pts[i];
      if(pts[i]>max)max=pts[i];
    }
    const span=max-min||1;
    const coords=pts.map((v,i)=>{
      const x=pad+(i/(pts.length-1))*(w-pad*2);
      const y=h-pad-((v-min)/span)*(h-pad*2);
      return x.toFixed(1)+','+y.toFixed(1);
    });
    const firstX=pad.toFixed(1),lastX=(w-pad).toFixed(1),baseY=(h-1).toFixed(1);
    const area='M '+firstX+','+baseY+' L '+coords.join(' L ')+' L '+lastX+','+baseY+' Z';
    const line='M '+coords.join(' L ');
    const gid='swSpk'+Math.random().toString(36).slice(2,8);
    const col=trend==='up'?'#22c55e':(trend==='down'?'#ef4444':'#60a5fa');
    return '<svg class="sw-spark" viewBox="0 0 '+w+' '+h+'" width="'+w+'" height="'+h+'" aria-hidden="true">'+
      '<defs><linearGradient id="'+gid+'" x1="0" y1="0" x2="0" y2="1">'+
        '<stop offset="0%" stop-color="'+col+'" stop-opacity=".28"/>'+
        '<stop offset="100%" stop-color="'+col+'" stop-opacity="0"/>'+
      '</linearGradient></defs>'+
      '<path d="'+area+'" fill="url(#'+gid+')"/>'+
      '<path d="'+line+'" fill="none" stroke="'+col+'" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'+
    '</svg>';
  }

  function FinanceCard(d){
    if(!d||typeof d!=='object')return '';
    const sym=cleanText(d.symbol);
    const name=cleanText(d.name);
    const cur=cleanText(d.currency);
    const priceNum=toNum(d.price);
    if(!sym||!name||priceNum===null||!cur)return '';

    const priceTxt=fmtPrice(priceNum,cur);
    const chVal=toNum(d.change_value);
    const chPct=toNum(d.change_percent);
    const rawTr=cleanText(d.trend).toLowerCase();
    const ref=chPct!==null?chPct:chVal;
    const trend=(rawTr==='up'||rawTr==='down'||rawTr==='flat')
      ?rawTr
      :(ref===null||ref===0?'flat':(ref>0?'up':'down'));

    const chParts=[];
    if(chVal!==null)chParts.push(fmtSignedNum(chVal,''));
    if(chPct!==null)chParts.push((chParts.length?'(':'')+fmtSignedNum(chPct,'%',2)+(chParts.length?')':''));
    const arrow=trend==='up'?'▲':(trend==='down'?'▼':'•');
    const badgeHtml=(chParts.length||rawTr==='up'||rawTr==='down')
      ?'<span class="sw-trend sw-tr-'+trend+'"><span>'+arrow+'</span>'+(chParts.length?'<span>'+escHtml(chParts.join(' '))+'</span>':'')+'</span>'
      :'';

    const upd=cleanText(d.updated_at);
    const spark=buildSparklineSvg(d.chart_points,trend);

    return '<article class="sw-card sw-finance" aria-label="Котировка: '+escHtml(sym)+'">'+
      '<div class="sw-f-top">'+
        '<div class="sw-f-id">'+
          '<span class="sw-ticker">'+escHtml(sym)+'</span>'+
          '<span class="sw-f-name">'+escHtml(name)+'</span>'+
        '</div>'+
        (upd?'<span class="sw-f-upd">'+escHtml(upd)+'</span>':'')+
      '</div>'+
      '<div class="sw-f-main">'+
        '<div class="sw-f-nums">'+
          '<div class="sw-f-price">'+escHtml(priceTxt)+'</div>'+
          badgeHtml+
        '</div>'+
        spark+
      '</div>'+
    '</article>';
  }

  /* ---------- 3. ScheduleCard ---------- */
  function statusTone(st){
    const s=String(st||'').toLowerCase();
    if(!s)return '';
    if(/отмен|cancel/.test(s))return 'bad';
    if(/задерж|опазд|перенес|ожидан|delay|late/.test(s))return 'warn';
    if(/расписан|вовремя|отправ|прибыл|идёт|открыт|on\s*time|landed|departed/.test(s))return 'ok';
    return 'info';
  }

  function ScheduleCard(d){
    if(!d||typeof d!=='object')return '';
    const title=cleanText(d.title);
    const start=cleanText(d.start_time);
    if(!title||!start)return '';

    const status=cleanText(d.status);
    const tone=statusTone(status);
    const end=cleanText(d.end_time);
    const date=cleanText(d.date);
    const from=cleanText(d.location_from);
    const to=cleanText(d.location_to);
    const extra=cleanText(d.extra);

    let routeHtml='';
    if(from&&to){
      routeHtml='<div class="sw-sc-route">'+
        '<div class="sw-sc-pt"><b>'+escHtml(from)+'</b></div>'+
        '<div class="sw-sc-line" aria-hidden="true"><i></i><span></span><em>▸</em></div>'+
        '<div class="sw-sc-pt sw-r"><b>'+escHtml(to)+'</b></div>'+
      '</div>';
    }else if(from||to){
      routeHtml='<div class="sw-sc-loc">'+miniIcon('pin')+'<span>'+escHtml(from||to)+'</span></div>';
    }

    return '<article class="sw-card sw-schedule" aria-label="Расписание: '+escHtml(title)+'">'+
      '<div class="sw-sc-top">'+
        '<b class="sw-sc-title">'+escHtml(title)+'</b>'+
        (status?'<span class="sw-badge sw-b-'+tone+'">'+escHtml(status)+'</span>':'')+
      '</div>'+
      '<div class="sw-sc-time-row">'+
        '<div class="sw-sc-time">'+escHtml(start)+(end?'<span class="sw-sc-sep">→</span>'+escHtml(end):'')+'</div>'+
        (date?'<span class="sw-pill">'+miniIcon('cal')+'<span>'+escHtml(date)+'</span></span>':'')+
      '</div>'+
      routeHtml+
      (extra?'<div class="sw-sc-extra">'+escHtml(extra)+'</div>':'')+
    '</article>';
  }

  /* ---------- 4. ProductCard ---------- */
  function ProductCard(d){
    if(!d||typeof d!=='object')return '';
    const name=cleanText(d.name);
    if(!name)return '';

    const priceNum=toNum(d.price);
    const priceTxt=priceNum!==null&&priceNum>0?fmtPrice(priceNum,cleanText(d.currency)||'₽'):'';
    const rating=toNum(d.rating);
    const revCnt=toNum(d.reviews_count);
    const imgUrl=safeUrl(d.image_url);
    const store=cleanText(d.store);
    const buyUrl=safeUrl(d.buy_url);
    const highlights=Array.isArray(d.highlights)
      ?d.highlights.map(cleanText).filter(Boolean).slice(0,3)
      :[];

    const metaBits=[];
    if(rating!==null&&rating>0){
      const rTxt=String(Math.round(rating*10)/10).replace('.',',');
      const revTxt=(revCnt!==null&&revCnt>0)?' ('+Math.round(revCnt).toLocaleString('ru-RU')+' '+pluralReviews(revCnt)+')':'';
      metaBits.push('<span class="sw-rate">'+miniIcon('star')+'<b>'+escHtml(rTxt)+'</b>'+(revTxt?'<small>'+escHtml(revTxt)+'</small>':'')+'</span>');
    }
    if(store){
      metaBits.push('<span class="sw-store-tag">'+escHtml(store)+'</span>');
    }

    return '<article class="sw-card sw-product" aria-label="Товар: '+escHtml(name)+'">'+
      '<div class="sw-pr-body">'+
        (imgUrl
          ?'<div class="sw-prod-media"><img class="sw-prod-img" src="'+escHtml(imgUrl)+'" alt="" loading="lazy" referrerpolicy="no-referrer"></div>'
          :'')+
        '<div class="sw-pr-info">'+
          '<b class="sw-pr-name">'+escHtml(name)+'</b>'+
          (metaBits.length?'<div class="sw-pr-meta">'+metaBits.join('')+'</div>':'')+
          (priceTxt?'<div class="sw-pr-price">'+escHtml(priceTxt)+'</div>':'')+
        '</div>'+
      '</div>'+
      (highlights.length
        ?'<ul class="sw-pr-hl">'+highlights.map(h=>'<li>'+escHtml(h)+'</li>').join('')+'</ul>'
        :'')+
      (buyUrl
        ?'<div class="sw-actions"><a class="sw-btn pri" href="'+escHtml(buyUrl)+'" target="_blank" rel="noopener noreferrer"><span>'+(store?'Открыть в '+escHtml(store):'Перейти к товару')+'</span>'+miniIcon('ext')+'</a></div>'
        :'')+
    '</article>';
  }

  /* ---------- 5. PlaceCard ---------- */
  function PlaceCard(d){
    if(!d||typeof d!=='object')return '';
    const name=cleanText(d.name);
    if(!name)return '';

    const cat=cleanText(d.category);
    const addr=cleanText(d.address);
    const rating=toNum(d.rating);
    const revCnt=toNum(d.reviews_count);
    const hours=cleanText(d.hours);
    const phone=cleanText(d.phone);
    const telHref=safeTel(phone);
    const mapUrl=safeUrl(d.map_url);

    let rateHtml='';
    if(rating!==null&&rating>0){
      const rTxt=String(Math.round(rating*10)/10).replace('.',',');
      const revTxt=(revCnt!==null&&revCnt>0)?' ('+Math.round(revCnt).toLocaleString('ru-RU')+')':'';
      rateHtml='<span class="sw-rate sw-rate-pill">'+miniIcon('star')+'<b>'+escHtml(rTxt)+'</b>'+(revTxt?'<small>'+escHtml(revTxt)+'</small>':'')+'</span>';
    }

    const rows=[];
    if(addr){
      rows.push('<div class="sw-pl-row">'+miniIcon('pin')+'<span>'+escHtml(addr)+'</span></div>');
    }
    if(hours){
      const hTone=/закрыт|closed/i.test(hours)?' sw-h-closed':(/открыт|круглосут|24\/7|open/i.test(hours)?' sw-h-open':'');
      rows.push('<div class="sw-pl-row'+hTone+'">'+miniIcon('clock')+'<span>'+escHtml(hours)+'</span></div>');
    }
    if(phone){
      rows.push('<div class="sw-pl-row">'+miniIcon('phone')+(telHref?'<a class="sw-pl-tel" href="tel:'+escHtml(telHref)+'">'+escHtml(phone)+'</a>':'<span>'+escHtml(phone)+'</span>')+'</div>');
    }

    return '<article class="sw-card sw-place" aria-label="Место: '+escHtml(name)+'">'+
      '<div class="sw-pl-top">'+
        '<div class="sw-pl-head">'+
          '<b class="sw-pl-name">'+escHtml(name)+'</b>'+
          (cat?'<span class="sw-pl-cat">'+escHtml(cat)+'</span>':'')+
        '</div>'+
        rateHtml+
      '</div>'+
      (rows.length?'<div class="sw-pl-rows">'+rows.join('')+'</div>':'')+
      (mapUrl
        ?'<div class="sw-actions"><a class="sw-btn" href="'+escHtml(mapUrl)+'" target="_blank" rel="noopener noreferrer">'+miniIcon('pin')+'<span>Открыть на карте</span>'+miniIcon('ext')+'</a></div>'
        :'')+
    '</article>';
  }

  const CARD_MAP={
    weather:WeatherCard,
    finance:FinanceCard,
    schedule:ScheduleCard,
    product:ProductCard,
    place:PlaceCard
  };

  function renderSourcesList(sources){
    if(!Array.isArray(sources)||!sources.length)return '';
    const valid=sources.filter(s=>s&&safeUrl(s.url));
    if(!valid.length)return '';
    const langIc=typeof ic==='function'?ic('lang',13):'';
    return '<div class="srcs">'+valid.map(s=>{
      const u=safeUrl(s.url);
      let lbl=cleanText(s.title);
      if(!lbl){try{lbl=new URL(u).hostname.replace(/^www\./,'')}catch(e){lbl=u}}
      if(lbl.length>30)lbl=lbl.slice(0,29)+'…';
      return '<a class="src-chip" href="'+escHtml(u)+'" target="_blank" rel="noopener noreferrer">'+langIc+'<span>'+escHtml(lbl)+'</span></a>';
    }).join('')+'</div>';
  }

  function renderMarkdownFallback(text){
    const s=cleanText(text)?String(text):'';
    if(!s)return '';
    return typeof md==='function'?md(s):'<p>'+escHtml(s)+'</p>';
  }

  const WidgetRenderer={
    components:CARD_MAP,
    isValidWidget(payload){
      if(!payload||typeof payload!=='object')return false;
      const wt=cleanText(payload.widget_type).toLowerCase();
      const fn=CARD_MAP[wt];
      if(!fn||!payload.data||typeof payload.data!=='object')return false;
      return Boolean(fn(payload.data));
    },
    render(payload,opts){
      opts=opts||{};
      const includeSources=opts.includeSources!==false;
      const animate=Boolean(opts.animate);
      if(!payload||typeof payload!=='object'){
        return '';
      }
      const wt=cleanText(payload.widget_type).toLowerCase();
      const fn=CARD_MAP[wt];
      const cardHtml=(fn&&payload.data&&typeof payload.data==='object')?fn(payload.data):'';
      const sumText=cleanText(payload.summary)?String(payload.summary).trim():'';
      const srcHtml=includeSources?renderSourcesList(payload.sources):'';

      // Fallback: если widget_type === null, тип неизвестен или не хватило обязательных полей — обычный текстовый ответ + источники
      if(!cardHtml){
        return renderMarkdownFallback(sumText)+srcHtml;
      }

      const captionHtml=sumText
        ?'<div class="sw-caption">'+renderMarkdownFallback(sumText)+'</div>'
        :'';
      return '<div class="sw-block'+(animate?' sw-enter':'')+'">'+cardHtml+captionHtml+'</div>'+srcHtml;
    },
    toCopyText(payload,fallbackContent){
      if(!payload||typeof payload!=='object'||!this.isValidWidget(payload)){
        return String(fallbackContent||(payload&&payload.summary)||'');
      }
      const wt=cleanText(payload.widget_type).toLowerCase();
      const d=payload.data||{};
      const lines=[];
      if(wt==='weather'){
        const t=fmtTemp(d.temperature,d.unit);
        lines.push([cleanText(d.location),t?t.full:'',cleanText(d.condition)].filter(Boolean).join(' · '));
        const sub=[];
        const fl=fmtTemp(d.feels_like,d.unit);
        if(fl)sub.push('Ощущается как '+fl.full);
        if(toNum(d.humidity)!==null)sub.push('Влажность '+Math.round(toNum(d.humidity))+'%');
        if(toNum(d.wind_speed)!==null)sub.push('Ветер '+(Math.round(toNum(d.wind_speed)*10)/10)+' м/с');
        if(sub.length)lines.push(sub.join(' · '));
      }else if(wt==='finance'){
        const pr=fmtPrice(d.price,d.currency);
        const pct=toNum(d.change_percent)!==null?(' ('+fmtSignedNum(d.change_percent,'%',2)+')'):'';
        lines.push(cleanText(d.symbol)+' ('+cleanText(d.name)+'): '+pr+pct);
      }else if(wt==='schedule'){
        lines.push([cleanText(d.title),cleanText(d.status)].filter(Boolean).join(' · '));
        lines.push([cleanText(d.start_time)+(cleanText(d.end_time)?' → '+cleanText(d.end_time):''),cleanText(d.date)].filter(Boolean).join(' · '));
        if(cleanText(d.location_from)||cleanText(d.location_to)){
          lines.push([cleanText(d.location_from),cleanText(d.location_to)].filter(Boolean).join(' → '));
        }
        if(cleanText(d.extra))lines.push(cleanText(d.extra));
      }else if(wt==='product'){
        const pr=toNum(d.price)!==null?fmtPrice(d.price,d.currency):'';
        lines.push([cleanText(d.name),pr,cleanText(d.store)].filter(Boolean).join(' · '));
        if(Array.isArray(d.highlights)&&d.highlights.length)lines.push(d.highlights.map(cleanText).filter(Boolean).join(', '));
        if(safeUrl(d.buy_url))lines.push(safeUrl(d.buy_url));
      }else if(wt==='place'){
        lines.push([cleanText(d.name),cleanText(d.category)].filter(Boolean).join(' · '));
        if(cleanText(d.address))lines.push('Адрес: '+cleanText(d.address));
        if(cleanText(d.hours))lines.push('Часы работы: '+cleanText(d.hours));
        if(cleanText(d.phone))lines.push('Телефон: '+cleanText(d.phone));
        if(safeUrl(d.map_url))lines.push(safeUrl(d.map_url));
      }
      const sum=cleanText(payload.summary);
      if(sum)lines.push('\n'+sum);
      return lines.filter(Boolean).join('\n').trim()||String(fallbackContent||'');
    }
  };

  // Скрываем превью фото товара без битой иконки, если внешний хост заблокировал загрузку
  document.addEventListener('error',e=>{
    const t=e&&e.target;
    if(t&&t.tagName==='IMG'&&t.classList&&t.classList.contains('sw-prod-img')){
      const wrap=t.closest('.sw-prod-media');
      if(wrap)wrap.hidden=true;else t.hidden=true;
    }
  },true);

  window.WeatherCard=WeatherCard;
  window.FinanceCard=FinanceCard;
  window.ScheduleCard=ScheduleCard;
  window.ProductCard=ProductCard;
  window.PlaceCard=PlaceCard;
  window.WidgetRenderer=WidgetRenderer;
})();
