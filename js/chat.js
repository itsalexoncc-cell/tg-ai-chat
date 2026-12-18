'use strict';
/* ---------- что умеет модель: фото и PDF ----------
   Значения: true — умеет, false — не умеет, null — неизвестно (пробуем и смотрим на ответ).
   Сначала смотрим на то, что приложение выяснило само (S.caps), затем на название модели. */
const NOVIS_RE=/(gpt-3\.5|gpt-4(-0\d{3}|-32k|-base)?$|o1-mini|o1-preview|text-davinci|babbage|embedding|whisper|tts|dall-e|moderation|claude-(2|instant)|deepseek-(chat|reasoner|coder|v[23]|r1)|mixtral|codestral|llama-?3(\.[013])?-(?!.*vision)|llama3-|llama-2|gemma-?[12]\b|grok-3|grok-code)/i;
const VIS_RE=/(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-4-turbo|gpt-4-vision|chatgpt-4o|(^|[\/:-])o1($|[^-])|(^|[\/:-])o3|(^|[\/:-])o4|claude|gemini|pixtral|llava|vision|[-_]vl([-_\d.]|$)|qwen.*vl|internvl|minicpm-v|llama-?4|llama-3\.2-(11|90)b|grok-(4|2-vision|vision)|mistral-(medium|small)|mistral-large-(2512|3)|molmo|nova-(lite|pro|premier)|glm-4\.?\dv|kimi-vl|phi-4-multimodal)/i;
function guessCaps(p,model){
  const id=String(model||'').toLowerCase(),real=p&&p.id,t=p&&p.type;
  let img=null,pdf=null;
  if(t==='anthropic'){img=/claude-(2|instant)/.test(id)?false:true;pdf=img}
  else if(t==='gemini'){img=/gemma-?[12]\b|embedding|aqa/.test(id)?false:true;pdf=img}
  else{
    if(NOVIS_RE.test(id))img=false;else if(VIS_RE.test(id))img=true;
    if(real==='deepseek'){img=false}
    if(real==='openai')pdf=img===true?true:(img===false?false:null);
    else if(real==='openrouter')pdf=true;           // OpenRouter сам извлекает текст из PDF для любой модели
    else if(real==='groq'||real==='xai'||real==='mistral'||real==='deepseek')pdf=false;
    else pdf=img===false?false:null;
  }
  return {img:img,pdf:pdf};
}
const capKey=(pid,model)=>pid+'|'+model;
function capsFor(pid,model){
  const L=(S.caps&&S.caps[capKey(pid,model)])||{},g=guessCaps(provOf(pid),model);
  return {img:L.img!=null?L.img:g.img,pdf:L.pdf!=null?L.pdf:g.pdf};
}
function capSet(pid,model,kinds,val){
  if(!S.caps)S.caps={};
  const k=capKey(pid,model),c=S.caps[k]||(S.caps[k]={});
  kinds.forEach(x=>{if(x==='image')c.img=val;else if(x==='pdf')c.pdf=val});
  save();
}
/* Окно «модель не умеет читать это»: возвращает 'model' | 'text' | 'force' | null */
function unsupportedDialog(kinds,pid,model){
  const img=kinds.indexOf('image')>=0,pdf=kinds.indexOf('pdf')>=0;
  const what=img&&pdf?'фото и PDF':pdf?'PDF-документы':'фото';
  return notice({icon:'img',
    title:img&&pdf?'Модель, скорее всего, не примет фото и PDF':pdf?'Модель, скорее всего, не читает PDF':'Модель, скорее всего, не видит фото',
    text:'«'+model+'» ('+provName(pid)+') похоже, работает только с текстом и не сможет прочитать ваши '+what+'. Что сделать?',
    actions:[{id:'model',label:'Выбрать другую модель',kind:'pri'},{id:'text',label:'Отправить без '+(img&&pdf?'файлов':pdf?'PDF':'фото')},{id:'force',label:'Всё равно отправить',kind:'ghost'}],
    dismiss:null});
}
/* Проверка перед отправкой: что приложено → поддерживает ли модель. Возвращает 'stop' или параметры отправки */
async function mediaCheck(pid,model,atts){
  const caps=capsFor(pid,model);
  const kinds=[];(atts||[]).forEach(a=>{const k=kindOf(a);if(k!=='text'&&kinds.indexOf(k)<0)kinds.push(k)});
  const bad=kinds.filter(k=>k==='image'?caps.img===false:caps.pdf===false);
  if(!bad.length)return {};
  const act=await unsupportedDialog(bad,pid,model);
  if(act==='model'){openPicker();return 'stop'}
  if(act==='text')return {noMedia:true};
  if(act==='force')return {force:true};
  return 'stop';
}

/* ---------- веб-поиск в интернете ----------
   tier:'auto' — API с бесплатным тарифом и умным встроенным поиском (Gemini, Groq Compound, :online, Sonar): работает автоматически.
   tier:'paid' — модели с отдельным переключателем поиска (OpenRouter, OpenAI, Claude, xAI, DeepSeek, Mistral, Groq GPT-OSS).
   null        — модели без выхода в интернет: чистые запросы без лишних параметров.
   Важно: сбои поиска не блокируют модель навсегда в localStorage — используется только короткая пауза в памяти (webCool). */
let paidWeb=false;
const webCool=new Map();
const isWebFreeOff=(pid,model)=>((webCool.get(capKey(pid,model))||0)>Date.now());
function clearWebCaps(pid){
  const pref=pid+'|';
  webCool.forEach((_,k)=>{if(k.indexOf(pref)===0)webCool.delete(k)});
  if(S.caps){
    let ch=false;
    Object.keys(S.caps).forEach(k=>{
      if(k.indexOf(pref)===0&&S.caps[k]&&S.caps[k].web!=null){
        delete S.caps[k].web;ch=true;
      }
    });
    if(ch)save();
  }
  syncWebBtn();
}
function webSpec(pid,model){
  if(!pid||!model)return null;
  const p=provOf(pid),c=S.providers[pid]||{},mg=pid==='managed',id=String(model).toLowerCase(),base=String(c.base||'').toLowerCase();
  if(p.type==='gemini'){
    if(/gemma|embedding|aqa|imagen|image|tts|audio|veo|learnlm|gemini-1\./i.test(id))return null;
    return {mode:'gemini',tier:'auto'};
  }
  if(p.id==='groq'){
    if(/compound/i.test(id))return {mode:'native',tier:'auto'};
    if(/gpt-oss-(20b|120b|safeguard-20b)/i.test(id))return {mode:'groq-browser',tier:'paid',noFee:true};
    return null;
  }
  if(p.id==='openrouter'||/openrouter\.ai/.test(base)){
    if(/embedding|moderation/i.test(id))return null;
    if(/:online$/i.test(id)||/^perplexity\/sonar/i.test(id))return {mode:'native',tier:'auto'};
    return {mode:'openrouter',tier:'paid'};
  }
  if(/perplexity\.ai/.test(base)||/(^|\/)sonar/i.test(id))return {mode:'native',tier:'auto'};
  if(p.type==='anthropic'){
    if(/claude-(2|instant)/i.test(id))return null;
    return {mode:'anthropic',tier:'paid'};
  }
  if(p.id==='xai'){
    if(/image|imagine|video/i.test(id))return null;
    return {mode:'responses',tier:'paid'};
  }
  if(p.id==='openai'){
    if(/search/i.test(id))return {mode:'oai-search',tier:'paid'};
    if((mg||!base||/api\.openai\.com/.test(base))&&!/^(dall-e|whisper|tts|text-embedding|moderation|gpt-image|sora)/i.test(id))return {mode:'responses',tier:'paid'};
    return null;
  }
  if(p.id==='deepseek'){
    if(/embedding|coder/i.test(id))return null;
    return {mode:'deepseek',tier:'paid',noFee:true};
  }
  if(p.id==='mistral'){
    if(/embed|moderation|ocr|voxtral|codestral-mamba/i.test(id))return null;
    return {mode:'mistral-conv',tier:'paid'};
  }
  return null;
}
const curWebSpec=()=>{const pm=cur&&cur.model?splitM(cur.model):['',''];return webSpec(pm[0],pm[1])};
function findWebModel(tierOnly){
  const a=avail();
  const score=m=>{
    const pm=splitM(m),ws=webSpec(pm[0],pm[1]);
    if(!ws||(tierOnly&&ws.tier!==tierOnly))return 0;
    if(ws.tier==='auto'){
      if(isWebFreeOff(pm[0],pm[1]))return 0;
      return ws.mode==='gemini'?10:9;
    }
    return ws.mode==='deepseek'||ws.mode==='groq-browser'?5:ws.mode==='openrouter'?4:ws.mode==='responses'||ws.mode==='oai-search'?3:ws.mode==='anthropic'||ws.mode==='mistral-conv'?2:1;
  };
  return a.filter(m=>score(m)>0).sort((x,y)=>score(y)-score(x))[0]||'';
}
let webHintT=0;
function collapseWebHint(btn){
  clearTimeout(webHintT);webHintT=0;
  const mh=$('#msgs'),el=btn||(mh&&mh.querySelector('.web-hint.open'));
  if(!el)return;
  el.classList.remove('open');
  el.setAttribute('aria-expanded','false');
}
function handleWebHintClick(btn){
  if(!btn)return;
  const kind=btn.dataset.whKind||'';
  if(btn.classList.contains('open')){
    collapseWebHint(btn);
    if(kind==='none')openPicker();
    else if(kind==='paid')toggleWeb().then(on=>{if(on)inp.focus()});
    return;
  }
  const inner=btn.querySelector('.wh-txt>span');
  const maxW=Math.max(120,window.innerWidth-96);
  const w=inner?Math.min(Math.ceil(inner.scrollWidth)+2,maxW):240;
  btn.style.setProperty('--wh-w',w+'px');
  btn.classList.add('open');
  btn.setAttribute('aria-expanded','true');
  hap('light');
  clearTimeout(webHintT);
  webHintT=setTimeout(()=>collapseWebHint(btn),3000);
}
function webHintPill(cls,ico,text,kind){
  return '<button class="web-hint'+cls+'" data-toggle-web data-wh-kind="'+kind+'" aria-expanded="false" aria-label="'+esc(text)+'">'+
    '<span class="wh-ic">'+ic(ico,15)+'</span>'+
    '<span class="wh-txt"><span>'+esc(text)+'</span></span>'+
    '<span class="wh-arr">'+ic('next',12)+'</span></button>';
}
function emptyWebHintHtml(){
  const pm=cur&&cur.model?splitM(cur.model):['',''],ws=webSpec(pm[0],pm[1]);
  if(ws&&ws.tier==='auto'){
    if(isWebFreeOff(pm[0],pm[1])){
      return webHintPill('','langoff','В бесплатной версии поиск недоступен','cooled');
    }
    return webHintPill(' auto','lang','Поиск в сети работает автоматически','auto');
  }
  if(ws&&ws.tier==='paid'){
    return paidWeb
      ?webHintPill(' on','lang','Веб-поиск включён · актуальные данные','paid-on')
      :webHintPill(' avail','lang','Для свежих новостей и цен включите поиск','paid');
  }
  return webHintPill('','langoff','Модель без интернета · выберите другую модель','none');
}
function syncWebBtn(){
  const b=$('#btnWeb');if(!b)return;
  const ws=curWebSpec();
  const isAuto=!!(ws&&ws.tier==='auto');
  const isPaid=!!(ws&&ws.tier==='paid');
  if(!isPaid&&paidWeb)paidWeb=false;
  b.hidden=isAuto;   // для автопоиска кнопка не нужна — всё работает универсально
  b.classList.toggle('on',isPaid&&paidWeb);
  b.classList.toggle('dim',!ws);
  const wic=b.querySelector('.wic');
  if(wic)wic.innerHTML=ic(ws?'lang':'langoff',20);
  b.setAttribute('aria-pressed',String(isPaid&&paidWeb));
  b.title=isPaid?(paidWeb?'Веб-поиск включён':(ws.noFee?'Включить веб-поиск':'Включить веб-поиск (может быть платным)')):'Эта модель без доступа в интернет';
  const el=$('#inp');
  if(el)el.placeholder=(isPaid&&paidWeb)?'Спроси — найду в интернете…':'Спроси что угодно…';
  clearTimeout(webHintT);webHintT=0;
  const mh=$('#msgs'),h=mh&&mh.querySelector('.web-hint');
  if(h)h.outerHTML=emptyWebHintHtml();
}
async function confirmPaidWeb(pid,ws){
  const autoAlt=findWebModel('auto');
  const isOR=ws.mode==='openrouter';
  const actions=[{id:'on',label:'Включить поиск',kind:'pri'}];
  if(autoAlt)actions.push({id:'auto',label:'Перейти на '+modelLabel(autoAlt)+' (автопоиск)'});
  actions.push({id:'close',label:'Отмена',kind:'ghost'});
  const act=await notice({icon:'web',title:'Веб-поиск может быть платным',
    text:isOR
      ?'В OpenRouter поиск в интернете оплачивается отдельно с баланса аккаунта — даже если выбрана бесплатная модель.'
      :'В сервисе «'+provName(pid)+'» обращение к интернету тарифицируется отдельно сверх обычных токенов.',
    tips:['Включайте поиск только когда нужны свежие новости, курсы или цены.',
      autoAlt?'У вас уже подключена модель с бесплатным автопоиском — можно переключиться на неё кнопкой ниже.':'В Google Gemini поиск в интернете встроен и работает автоматически (есть бесплатный тариф).'],
    actions:actions,dismiss:'close'});
  if(act==='on'){
    paidWeb=true;syncWebBtn();hap();toast('Веб-поиск включён');return true;
  }
  if(act==='auto'&&autoAlt){
    cur.model=autoAlt;S.lastModel=autoAlt;save();paidWeb=false;renderTop();hap('medium');
    toast('Выбрана '+modelLabel(autoAlt)+' · автопоиск в сети');return true;
  }
  return false;
}
async function toggleWeb(forceOn){
  if(!cur||!cur.model||!avail().includes(cur.model)){await needModel();return false}
  const pm=splitM(cur.model),pid=pm[0],model=pm[1],ws=webSpec(pid,model);
  if(ws&&ws.tier==='auto'){
    if(isWebFreeOff(pid,model)){
      webCool.delete(capKey(pid,model));syncWebBtn();hap();
      toast('Попробуем веб-поиск в следующем запросе');
      return true;
    }
    if(!forceOn)await infoBox('Поиск работает автоматически','«'+model+'» сама обращается в интернет, когда вы спрашиваете про свежие новости, цены или события. Если поиск не пройдёт, запрос автоматически отправится как обычный.');
    return true;
  }
  if(ws&&ws.tier==='paid'){
    if(paidWeb&&!forceOn){
      paidWeb=false;syncWebBtn();hap();toast('Веб-поиск выключен');return false;
    }
    if(paidWeb)return true;
    if(ws.noFee){
      paidWeb=true;syncWebBtn();hap();toast('Веб-поиск включён');return true;
    }
    return await confirmPaidWeb(pid,ws);
  }
  const autoAlt=findWebModel('auto'),paidAlt=!autoAlt?findWebModel('paid'):'';
  const alt=autoAlt||paidAlt;
  if(alt){
    const ap=splitM(alt);
    const act=await notice({icon:'web',title:'Эта модель работает без интернета',
      text:autoAlt
        ?'«'+model+'» ('+provName(pid)+') не умеет искать в сети. Переключиться на «'+ap[1]+'» — там веб-поиск работает автоматически?'
        :'«'+model+'» ('+provName(pid)+') не умеет искать в сети. Переключиться на «'+ap[1]+'» ('+provName(ap[0])+')? Обратите внимание: веб-поиск там может быть платным.',
      actions:[{id:'sw',label:autoAlt?'Переключить на '+modelLabel(alt):'Переключить и включить поиск',kind:'pri'},{id:'pick',label:'Выбрать другую модель'},{id:'close',label:'Отмена',kind:'ghost'}],dismiss:'close'});
    if(act==='sw'){
      cur.model=alt;S.lastModel=alt;save();
      paidWeb=!autoAlt;
      renderTop();hap('medium');
      toast(autoAlt?'Автопоиск в сети · '+modelLabel(alt):'Веб-поиск включён · '+modelLabel(alt));
      return true;
    }
    if(act==='pick')openPicker();
    return false;
  }
  const act=await notice({icon:'web',title:'У этой модели нет доступа в интернет',
    text:'«'+model+'» ('+provName(pid)+') отвечает только по своим знаниям и не видит свежих новостей, курсов и цен.',
    tips:['Для бесплатного автоматического поиска подключите Google Gemini (или Groq Compound).','Также веб-поиск по переключателю доступен в OpenRouter, OpenAI, Claude, Grok, DeepSeek, Mistral и Groq GPT-OSS.'],
    actions:[{id:'set',label:'Открыть настройки',kind:'pri'},{id:'close',label:'Понятно',kind:'ghost'}],dismiss:'close'});
  if(act==='set')openSettings();
  return false;
}
function addSource(g,url,title){
  if(!url||typeof url!=='string'||!/^https?:\/\//i.test(url))return;
  const list=g.msg.sources||(g.msg.sources=[]);
  if(list.length>=8||list.some(x=>x.url===url))return;
  let lbl=String(title||'').trim();
  if(!lbl){try{lbl=new URL(url).hostname.replace(/^www\./,'')}catch(e){lbl=url}}
  if(lbl.length>30)lbl=lbl.slice(0,29)+'…';
  list.push({url:url,title:lbl});
}
function sourcesHtml(m){
  if(!m||!m.sources||!m.sources.length)return '';
  return '<div class="srcs">'+m.sources.filter(s=>s&&/^https?:\/\//i.test(s.url)).map(s=>
    '<a class="src-chip" href="'+esc(s.url)+'" target="_blank" rel="noopener">'+ic('lang',13)+'<span>'+esc(s.title||s.url)+'</span></a>'
  ).join('')+'</div>';
}

async function needModel(){
  if(!avail().length){openConn();return}
  const a=await notice({icon:'info',title:'Сначала выберите модель',
    text:'Нажмите на название модели вверху экрана и выберите ту, с которой хотите общаться.',
    actions:[{id:'pick',label:'Выбрать модель',kind:'pri'},{id:'close',label:'Закрыть',kind:'ghost'}],dismiss:'close'});
  if(a==='pick')openPicker();
}

/* layers (back button) */
const layers=[];
function pushLayer(f){layers.push(f);syncBack()}
function popLayer(f){const i=layers.indexOf(f);if(i>=0)layers.splice(i,1);syncBack()}
const hasTgBack=!!(tg&&tg.BackButton&&(tg.initData||(tg.platform&&tg.platform!=='unknown'))&&(!tg.isVersionAtLeast||tg.isVersionAtLeast('6.1')));
if(hasTgBack)document.documentElement.classList.add('has-tg-back');
function syncBack(){try{if(tg&&tg.BackButton){layers.length?tg.BackButton.show():tg.BackButton.hide()}}catch(e){}}
try{if(tg&&tg.BackButton)tg.BackButton.onClick(()=>{const f=layers[layers.length-1];if(f)f()})}catch(e){}

/* ---------- markdown ---------- */
function inline(s){
  return s.replace(/`([^`]+)`/g,'<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g,'<b>$1</b>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*/g,'$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,'<a href="$2" target="_blank" rel="noopener">$1</a>');
}

function md(src){
  const blocks=[];
  src=src.replace(/```([\w+#.-]*)[ \t]*\n?([\s\S]*?)(```|$)/g,(m,l,c)=>{
    blocks.push({l:l,c:c.replace(/\n$/,'')});
    return '\n\u0000'+(blocks.length-1)+'\u0000\n';
  });

  const out=[];
  let list='';
  const close=()=>{
    if(list){out.push('</'+list+'>');list=''}
  };

  const lines=esc(src).split('\n');

  const cells=line=>line.trim()
    .replace(/^\|/,'')
    .replace(/\|$/,'')
    .split('|')
    .map(x=>x.trim());

  for(let i=0;i<lines.length;i++){
    const line=lines[i];
    let m;

    const isTable=line.includes('|') &&
      i+1<lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i+1]);

    if(isTable){
      close();
      const head=cells(line);
      i+=2;
      const rows=[];

      while(i<lines.length && lines[i].includes('|') && lines[i].trim()){
        rows.push(cells(lines[i]));
        i++;
      }
      i--;

      let html='<div class="tbl-wrap"><table class="md-table"><thead><tr>';
      head.forEach(c=>html+='<th>'+inline(c)+'</th>');
      html+='</tr></thead><tbody>';

      rows.forEach(row=>{
        html+='<tr>';
        head.forEach((_,j)=>html+='<td>'+inline(row[j]||'')+'</td>');
        html+='</tr>';
      });

      html+='</tbody></table></div>';
      out.push(html);
    }
    else if((m=line.match(/^\u0000(\d+)\u0000$/))){
      close();
      const b=blocks[+m[1]];
      out.push('<div class="code"><div class="ch"><span>'+esc(b.l||'код')+'</span><span class="chb"><button data-dlcode data-lang="'+esc(b.l||'')+'">Скачать</button><button data-copy>Копировать</button></span></div><pre><code>'+esc(b.c)+'</code></pre></div>');
    }
    else if((m=line.match(/^(#{1,4})\s+(.*)/))){
      close();out.push('<h3>'+inline(m[2])+'</h3>');
    }
    else if((m=line.match(/^\s*[-*•]\s+(.*)/))){
      if(list!=='ul'){close();out.push('<ul>');list='ul'}
      out.push('<li>'+inline(m[1])+'</li>');
    }
    else if((m=line.match(/^\s*\d+[.)]\s+(.*)/))){
      if(list!=='ol'){close();out.push('<ol>');list='ol'}
      out.push('<li>'+inline(m[1])+'</li>');
    }
    else if(!line.trim()){
      close();
    }
    else{
      close();out.push('<p>'+inline(line)+'</p>');
    }
  }

  close();
  return out.join('');
}
/* ---------- rendering ---------- */
const box=$('#msgs');let stick=true;
box.addEventListener('scroll',()=>{stick=box.scrollHeight-box.scrollTop-box.clientHeight<90});
const scrollDown=f=>{if(f||stick)box.scrollTop=box.scrollHeight};
/* Пока идёт ответ, отправленное сообщение закреплено у верхнего края. Закрепление держится, пока пользователь сам не прокрутил чат,
   и переустанавливается при любом изменении размеров (закрылась клавиатура, изменилась высота поля ввода и т.п.) */
let anchored=false;
function anchorLast(){
  const users=box.querySelectorAll('.m.u'),lu=users[users.length-1];
  if(!lu)return;
  const off=16+(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topH'))||0);   // под стеклянной шапкой
  const top=lu.getBoundingClientRect().top-box.getBoundingClientRect().top;
  if(Math.abs(top-off)>1)box.scrollTop+=top-off;
}
function anchorSoon(){
  anchorLast();
  requestAnimationFrame(anchorLast);
  [120,400,800].forEach(ms=>setTimeout(()=>{if(busy&&anchored)anchorLast()},ms));
}
['touchstart','wheel','pointerdown'].forEach(n=>box.addEventListener(n,()=>{anchored=false},{passive:true}));
/* любая «чужая» прокрутка во время ответа (инерция, браузерный scroll anchoring, клавиатура) возвращается на место */
let anchorQ=false;
box.addEventListener('scroll',()=>{
  if(!busy||!anchored||anchorQ)return;
  anchorQ=true;
  requestAnimationFrame(()=>{anchorQ=false;if(busy&&anchored)anchorLast()});
},{passive:true});
if(window.ResizeObserver){
  const ro=new ResizeObserver(()=>{if(busy&&anchored)anchorLast()});
  ro.observe(box);ro.observe($('#bottom'));
}

/* кнопки под ответом: копировать, скачать, повторить */
function actHtml(m,last){
  return '<div class="act"><button data-act="copy" aria-label="Копировать">'+ic('copy',18)+'</button>'+
    (m&&m.content?'<button data-act="dl" aria-label="Скачать ответ">'+ic('download',18)+'</button>':'')+
    (last?'<button data-act="regen" aria-label="Повторить">'+ic('refresh',18)+'</button>':'')+'</div>';
}
function renderMsgs(){
  const c=cur;

  if(!c.messages.length&&!errMsg){
    box.innerHTML='<div class="empty"><div class="empty-in"><div class="empty-t">Чем могу помочь?</div></div></div>';
    return;
  }

  box.innerHTML=c.messages.map((m,i)=>{
    if(m.role==='user'){
  const time=m.timestamp
    ?new Date(m.timestamp).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})
    :'';

  return '<div class="m u" data-i="'+i+'"><div class="uwrap">'+attHtml(m)+
    (m.content?'<div class="b">'+esc(m.content)+'</div>':'')+
    '<div class="ufoot">'+
      (time?'<span>'+time+'</span>':'')+
      '<button class="umore" data-user-menu aria-label="Действия сообщения">'+ic('dots',16)+'</button>'+
    '</div>'+
  '</div></div>';
}

    const last=i===c.messages.length-1;
    const act=(busy&&last)?'':actHtml(m,last);

    const waitHtml=(busy&&last&&G&&G.msg===m)?statusHtml(G):'<span class="dots"><i></i><i></i><i></i></span>';
    return '<div class="m a" data-i="'+i+'"><div class="b">'+(m.content?md(m.content):((m.files&&m.files.length)?'':waitHtml))+'</div>'+filesHtml(m)+(busy&&last?'':sourcesHtml(m))+act+'</div>';
  }).join('')+(busy?'<div class="send-space"></div>':'');

  hydrateAtts();
  if(busy){
    anchorLast();
  }else{
    if(stick)scrollDown(true);
  }
}
/* ---------- печать ответа и жизненный цикл генерации ----------
   busy остаётся true, пока ответ не получен И не допечатан на экране —
   всё это время кнопка работает как «Стоп», а нажатие полностью прекращает и запрос, и печать. */
let G=null;   // текущая генерация

function statusHtml(g){
  if(g&&g.status==='searching')return '<div class="gstat"><span class="gstat-ic">'+ic('lang',16)+'</span><span>Ищу в интернете</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  if(g&&g.status==='thinking')return '<div class="gstat"><span>Думает</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  return '<span class="dots"><i></i><i></i><i></i></span>';
}
function setGenStatus(g,st){
  if(G!==g||g.msg.content||g.status===st)return;
  g.status=st;
  if(cur!==g.chat)return;
  const i=g.chat.messages.indexOf(g.msg);
  const n=i>=0?box.querySelector('.m.a[data-i="'+i+'"] .b'):null;
  if(n)n.innerHTML=statusHtml(g);
}
/* Находит границу завершённых блоков Markdown (пустая строка вне блока кода ```), чтобы не перерисовывать весь текст заново */
function safeSplitPos(s){
  let inCode=false,pos=0,lastSafe=0;
  const lines=s.split('\n');
  for(let i=0;i<lines.length-1;i++){
    const line=lines[i];
    const fences=line.match(/```/g);
    if(fences&&fences.length%2)inCode=!inCode;
    pos+=line.length+1;
    if(!inCode&&!line.trim()&&i>0)lastSafe=pos;
  }
  return lastSafe;
}
/* Оборачивает в .word-in только новые и ещё не завершившие анимацию слова (age < 260 мс), оставляя остальной текст лёгким */
function animWords(root,startIdx,g,now){
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const nodes=[];
  while(walker.nextNode()){
    const nd=walker.currentNode;
    if(nd.parentElement&&nd.parentElement.closest('.ch'))continue;
    nodes.push(nd);
  }
  let count=startIdx;
  const dur=260;
  for(let j=0;j<nodes.length;j++){
    const node=nodes[j],parts=node.textContent.match(/\s+|\S+/g);
    if(!parts)continue;
    let wordNum=0;
    for(let k=0;k<parts.length;k++)if(!/^\s+$/.test(parts[k]))wordNum++;
    let needWrap=false;
    for(let k=0;k<wordNum;k++){
      const t=g.wordT[count+k];
      if(t===undefined||now-t<dur){needWrap=true;break}
    }
    if(!needWrap){count+=wordNum;continue}
    const frag=document.createDocumentFragment();
    let plain='';
    const flush=()=>{if(plain){frag.appendChild(document.createTextNode(plain));plain=''}};
    for(let k=0;k<parts.length;k++){
      const part=parts[k];
      if(/^\s+$/.test(part)){plain+=part;continue}
      let t=g.wordT[count];
      if(t===undefined){t=now;g.wordT[count]=t}
      const age=now-t;
      if(age<dur){
        flush();
        const span=document.createElement('span');
        span.className='word-in';
        if(age>8)span.style.animationDelay='-'+Math.round(age)+'ms';
        span.textContent=part;
        frag.appendChild(span);
      }else{
        plain+=part;
      }
      count++;
    }
    flush();
    node.parentNode.replaceChild(frag,node);
  }
  return count;
}
function paint(){
  const g=G;
  if(!g||g.painting)return;
  g.painting=true;

  function step(){
    if(G!==g){g.painting=false;return}
    const m=g.msg;
    const i=g.chat.messages.indexOf(m);
    const n=(cur===g.chat&&i>=0)?box.querySelector('.m.a[data-i="'+i+'"] .b'):null;

    if(n){
      let p=g.idx,len=m.content.length;
      while(p<len&&/\s/.test(m.content[p]))p++;
      while(p<len&&!/\s/.test(m.content[p]))p++;
      while(p<len&&/\s/.test(m.content[p]))p++;
      g.idx=p;

      if(!m.content){
        n.innerHTML=statusHtml(g);
      }else{
        const now=(window.performance&&performance.now)?performance.now():Date.now();
        const slice=m.content.slice(0,g.idx);
        if(!g.tail||g.tail.parentNode!==n){
          n.innerHTML='';
          g.tail=document.createElement('div');
          n.appendChild(g.tail);
          g.lockedPos=0;g.lockedWords=0;
        }
        const safe=safeSplitPos(slice);
        if(safe>g.lockedPos){
          const tmp=document.createElement('div');
          tmp.innerHTML=md(slice.slice(g.lockedPos,safe));
          g.lockedWords=animWords(tmp,g.lockedWords,g,now);
          const frag=document.createDocumentFragment();
          while(tmp.firstChild)frag.appendChild(tmp.firstChild);
          n.insertBefore(frag,g.tail);
          g.lockedPos=safe;
        }
        const tailText=slice.slice(g.lockedPos);
        g.tail.innerHTML=tailText?md(tailText):'';
        g.words=tailText?animWords(g.tail,g.lockedWords,g,now):g.lockedWords;
      }
    }else{
      g.idx=m.content.length;   // чат не на экране — печатать нечего
    }

    if(g.idx<m.content.length){
      g.paintT=setTimeout(()=>requestAnimationFrame(step),30);
    }else{
      g.painting=false;
      if(g.streamDone)finishGen(g);
    }
  }

  requestAnimationFrame(step);
}

/* Завершает генерацию (один раз): учёт токенов, сохранение, кнопки под ответом, окно с ошибкой */
function finishGen(g){
  if(g.done)return;
  g.done=true;
  const chat=g.chat,msg=g.msg,hasFiles=!!(msg.files&&msg.files.length);

  if(!g.got){g.uIn=est(g.hist);g.uOut=Math.ceil(msg.content.length/3.5)}
  if((g.uIn||g.uOut)&&!(g.err&&!g.got&&!msg.content&&!hasFiles))addUsage(g.pid,g.model,g.uIn,g.uOut);   // запрос, который не дошёл, токены не тратит

  let removed=false;
  if(!msg.content&&!hasFiles){
    const k=chat.messages.indexOf(msg);
    if(k>=0){chat.messages.splice(k,1);removed=true}
  }
  const failed=!!(g.err&&!g.stopped);

  if(G===g){G=null;busy=false;abortC=null}
  chat.updated=Date.now();save();
  if(g.pid==='managed'){WAL.ts=0;FIN.ts.stats=0;FIN.ts.users=0;setTimeout(()=>{loadWallet(true).catch(()=>{})},450)}

  if(cur!==chat)return;
  renderTop();
  updateComposer();
  box.querySelector('.send-space')?.remove();
  if(removed||hasFiles)renderMsgs();
  else{
    const last=box.querySelector('.m.a[data-i="'+(chat.messages.length-1)+'"]');
    if(last&&!last.querySelector('.act'))last.insertAdjacentHTML('beforeend',sourcesHtml(msg)+actHtml(msg,true));
  }
  if(failed)showGenError(g);
}

/* Остановка в любой момент: и пока идёт запрос, и пока ответ ещё печатается */
function stopGen(){
  const g=G;
  if(!g)return;
  g.stopped=true;
  clearTimeout(g.paintT);
  try{g.abort.abort()}catch(e){}
  // оставляем ровно то, что пользователь уже увидел на экране
  if(g.idx<g.msg.content.length)g.msg.content=g.msg.content.slice(0,g.idx);
  finishGen(g);
  hap();
}

function retryUserMessage(index){
  if(busy)return;

  cur.messages=cur.messages.slice(0,index+1);
  errMsg='';
  cur.updated=Date.now();

  save();
  renderAll();
  generate();
}

function positionContextMenu(anchor){
  const d=$('#dlg');
  const card=d.querySelector('.dcard');
  if(!card||!anchor)return;

  d.classList.add('context');

  const r=anchor.getBoundingClientRect();
  const root=$('#app').getBoundingClientRect();

  const w=card.offsetWidth;
  const h=card.offsetHeight;

  let x=r.right-w;
  let y=r.bottom+8;
  let opensUp=false;

  x=Math.max(12,Math.min(x,window.innerWidth-w-12));

  if(y+h>window.innerHeight-12){
    y=r.top-h-8;
    opensUp=true;
  }

  y=Math.max(12,y);

  card.style.left=(x-root.left)+'px';
  card.style.top=(y-root.top)+'px';
  const originX=Math.max(12,Math.min(r.left+r.width/2-x,w-12));
  card.style.transformOrigin=originX+'px '+(opensUp?'bottom':'top');
}

function openUserMessageMenu(index,anchor){
  const m=cur.messages[index];
  if(!m||m.role!=='user')return;

  const canRetry=!busy;
  const d=$('#dlg');

  d.innerHTML=
    '<div class="dcard" style="padding:10px">'+
      (m.content?'<button class="pi" data-user-action="copy">'+
        ic('copy',18)+
        '<span style="flex:1;margin-left:10px">Копировать</span>'+
      '</button>':'')+
      (canRetry?
        '<button class="pi" data-user-action="retry">'+
          ic('refresh',18)+
          '<span style="flex:1;margin-left:10px">Повторить отправку</span>'+
        '</button>':'')+
    '</div>';

  d.classList.add('on');
  positionContextMenu(anchor);

  const close=()=>{
    d.classList.remove('on');
    d.innerHTML='';
    popLayer(close);
    d.classList.remove('context');
  };

  pushLayer(close);

  d.onclick=e=>{
    if(e.target===d){
      close();
      return;
    }

    const b=e.target.closest('[data-user-action]');
    if(!b)return;

    const action=b.dataset.userAction;
    close();

    if(action==='copy'){
      copyText(m.content);
      hap();
    }

    if(action==='retry'){
      retryUserMessage(index);
    }
  };
}
/* Долгое нажатие на сообщение пользователя открывает меню; обычный тап по фото открывает его на весь экран */
let lp=null,lpFired=0,lpTouch=false;
const lpCancel=()=>{if(lp){clearTimeout(lp.t);lp=null}};
function lpOpen(b){
  const row=b.closest('.m.u');if(!row)return;
  lpFired=Date.now();
  hap('medium');
  openUserMessageMenu(+row.dataset.i,b);
}
box.addEventListener('touchstart',e=>{
  lpCancel();
  const b=e.target.closest('.m.u .uwrap');
  if(!b||e.touches.length!==1||e.target.closest('[data-user-menu]'))return;
  const t=e.touches[0];
  lp={x:t.clientX,y:t.clientY,t:setTimeout(()=>{lp=null;lpTouch=true;lpOpen(b)},450)};
},{passive:true});
box.addEventListener('touchmove',e=>{
  if(!lp)return;
  const t=e.touches[0];
  if(Math.abs(t.clientX-lp.x)>10||Math.abs(t.clientY-lp.y)>10)lpCancel();
},{passive:true});
const lpEnd=e=>{
  lpCancel();
  if(lpTouch){            // палец отпущен после долгого нажатия — гасим «хвостовой» клик
    lpTouch=false;lpFired=Date.now();
    if(e.cancelable)e.preventDefault();
  }
};
box.addEventListener('touchend',lpEnd,{passive:false});
box.addEventListener('touchcancel',lpEnd);
box.addEventListener('scroll',lpCancel,{passive:true});
box.addEventListener('contextmenu',e=>{   // ПК / Android: правая кнопка или системное долгое нажатие
  const b=e.target.closest('.m.u .uwrap');if(!b)return;
  e.preventDefault();
  if(Date.now()-lpFired<900||$('#dlg').classList.contains('on'))return;
  lpOpen(b);
});

box.addEventListener('click',e=>{
  if(Date.now()-lpFired<700)return;

  const selection=window.getSelection();

  // Не реагируем, если пользователь выделяет текст
  if(selection&&!selection.isCollapsed&&selection.toString().trim()){
    return;
  }

  const wh=e.target.closest('[data-toggle-web]');
  if(wh){handleWebHintClick(wh);return}

  const cp=e.target.closest('[data-copy]');
  if(cp){
    const pre=cp.closest('.code').querySelector('pre');
    copyText(pre.textContent);
    hap();
    return;
  }

  const dc=e.target.closest('[data-dlcode]');
  if(dc){
    const pre=dc.closest('.code').querySelector('pre');
    saveFlow(new Blob([pre.textContent],{type:'text/plain;charset=utf-8'}),codeFileName(dc.dataset.lang),dc);
    hap();
    return;
  }

  const fb=e.target.closest('[data-file]');
  if(fb){openFileSheet(fb.dataset.file,fb);return}

  const im=e.target.closest('img[data-att]');
  if(im){
    const row=im.closest('.m');
    const imgs=Array.prototype.slice.call(row.querySelectorAll('img[data-att]'));
    openViewer(imgs.map(x=>x.dataset.att),Math.max(0,imgs.indexOf(im)));
    return;
  }

  const more=e.target.closest('[data-user-menu]');
  if(more){
    openUserMessageMenu(+more.closest('.m.u').dataset.i,more);
    return;
  }

  if(e.target.closest('.m.u'))return;   // обычный тап по сообщению ничего не делает

  const b=e.target.closest('[data-act]');
  if(!b)return;

  const a=b.dataset.act;

  if(a==='copy'){
    const i=+b.closest('.m').dataset.i;
    copyText(cur.messages[i].content);
  }
  else if(a==='dl'){
    answerDownload(+b.closest('.m').dataset.i,b);
  }
  else if(a==='regen'||a==='retry'){
    generate();
  }
});

function updateComposer(){
  const has=$('#inp').value.trim().length>0||pending.length>0;
  const s=$('#btnSend');
  s.innerHTML=busy?ic('stop',22):ic('up',22);
  s.disabled=!has&&!busy;
  $('#sugg').classList.toggle('hide',cur.messages.length>0||has||busy);
}
function renderTop(){
  $('#modelName').textContent=modelLabel(cur.model);
  syncWebBtn();
}
function renderAll(){renderTop();renderMsgs();updateComposer()}

/* ---------- static icons ---------- */
$('#btnMenu').innerHTML=ic('menu',22);
$('#pchev').innerHTML=ic('chev',18);
$('#btnAttach').innerHTML=ic('plus',26);
$('#btnWeb').innerHTML='<span class="wic">'+ic('lang',20)+'</span><span class="wlbl">Поиск</span>';
$('#btnMic').innerHTML=ic('mic',22);
$('#sIc').innerHTML=ic('search',18);
$('#btnNew2').innerHTML=ic('edit',20);
$('#btnNew').innerHTML=ic('edit',20)+'<span>Новый чат</span>';
$('#gIc').innerHTML=ic('set',22);
$('#setBack').innerHTML=ic('back',24);
$('#icSun').innerHTML=ic('sun',18);
$('#icMoon').innerHTML=ic('moon',18);
$('#vClose').innerHTML=ic('x',22);
$('#vPrev').innerHTML=ic('back',22);
$('#vNext').innerHTML=ic('next',22);
$('#themeSw').addEventListener('click',e=>{
  if(e.target.closest('.sun'))setTheme('light');
  else if(e.target.closest('.moon'))setTheme('dark');
  else setTheme(currentTheme==='light'?'dark':'light');
  hap();
});
(function(){
  const cards=[
    ['book','Объясни тему','Просто о сложном','Объясни простыми словами: '],
    ['code','Помоги с кодом','Написать или починить','Помоги с кодом: '],
    ['lang','Переведи текст','На любой язык','Переведи на английский: '],
    ['pen','Напиши текст','Письма, посты, идеи','Напиши текст: ']
  ];
  $('#sugg').innerHTML=cards.map((c,i)=>'<button class="sc" data-i="'+i+'"><span class="tile">'+ic(c[0],20)+'</span><span><b>'+c[1]+'</b><small>'+c[2]+'</small></span></button>').join('');
  $('#sugg').addEventListener('click',e=>{const b=e.target.closest('.sc');if(!b)return;inp.value=cards[+b.dataset.i][3];autosize();inp.focus();updateComposer()});
})();
const user=tg&&tg.initDataUnsafe&&tg.initDataUnsafe.user;
$('#pname').textContent=user?([user.first_name,user.last_name].filter(Boolean).join(' ')||user.username||'Гость'):'Гость';
$('#av').textContent=($('#pname').textContent[0]||'A').toUpperCase();
/* Фото профиля Telegram; пока не загрузилось (или если скрыто в настройках приватности) остаётся буква */
if(user&&user.photo_url){
  const im=new Image();
  im.alt='';im.referrerPolicy='no-referrer';
  im.onload=()=>{const av=$('#av');av.textContent='';av.appendChild(im)};
  im.src=user.photo_url;
}

/* ---------- composer ---------- */
const inp=$('#inp');
function autosize(){inp.style.height='auto';inp.style.height=Math.min(inp.scrollHeight,160)+'px'}
inp.addEventListener('input',()=>{autosize();updateComposer()});
$('#btnSend').addEventListener('click',()=>{
  if(busy){stopGen();return}
  if(inp.value.trim()||pending.length)send();
});
$('#btnAttach').addEventListener('click',()=>$('#file').click());
$('#btnWeb').addEventListener('click',()=>toggleWeb());

/* ---------- вложения: фото, PDF, текстовые файлы и документы Office ----------
   Всё, что можно прочитать как текст (код, txt, csv, docx, xlsx, pptx), уходит модели обычным текстом — это работает с любой моделью.
   Фото и PDF уходят как вложения и требуют поддержки модели. */
const LIM={
  files:5,                 // файлов в одном сообщении
  img:30*MB,               // исходное фото (дальше всё равно сжимается)
  imgKeep:1.5*MB,          // фото меньше этого размера и разрешения не пересжимаем
  imgDim:2048,             // длинная сторона после сжатия
  imgOut:3*MB,             // целевой размер сжатого фото
  gif:2*MB,                // GIF больше этого превращаем в обычную картинку
  pdf:12*MB,
  doc:15*MB,               // исходный docx / xlsx / pptx
  text:300*KB,             // текст одного файла (≈ 100 страниц)
  total:12*MB,             // фото + PDF в одном сообщении (после сжатия)
  botSend:25*MB            // файл, отправляемый через бота
};
const IMG_MIME={jpg:'image/jpeg',jpeg:'image/jpeg',jpe:'image/jpeg',jfif:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',heic:'image/heic',heif:'image/heif',bmp:'image/bmp',avif:'image/avif',tif:'image/tiff',tiff:'image/tiff'};
const DIRECT_IMG=['image/jpeg','image/png','image/webp','image/gif'];
const OFFICE_EXT=new Set(['docx','xlsx','pptx']);
const LEGACY_EXT=new Set(['doc','xls','ppt','odt','ods','odp','pages','numbers','key','wps']);
const AV_EXT=new Set(['mp3','wav','ogg','oga','m4a','aac','flac','opus','amr','mp4','mov','avi','mkv','webm','m4v','3gp','wmv']);
const ARCH_EXT=new Set(['zip','rar','7z','tar','gz','tgz','bz2','xz','apk','exe','dmg','iso','msi','jar']);
const fext=n=>{const m=/\.([a-z0-9]+)$/i.exec(n||'');return m?m[1].toLowerCase():''};
const isPdf=t=>t==='application/pdf';
/* вид вложения: image | pdf | text (у старых сообщений поля kind нет — определяем по типу) */
function kindOf(a){
  if(a&&a.kind)return a.kind;
  const t=(a&&a.type)||'';
  return /^image\//.test(t)?'image':isPdf(t)?'pdf':'text';
}
class Rej extends Error{constructor(why,x){super(why);this.why=why;if(x)Object.assign(this,x)}}

const pending=[];            // вложения, ещё не отправленные: {id,name,state:'up'|'ok',kind,type,size,blob,w,h}
const memFiles=new Map();    // копия в памяти, пока файл не записан в IndexedDB (или если она недоступна)
const urlCache=new Map();    // id -> object URL для превью
let dbP=null;
function idb(){
  if(dbP)return dbP;
  dbP=new Promise((res,rej)=>{
    try{
      const r=indexedDB.open('tgai.files',1);
      r.onupgradeneeded=()=>r.result.createObjectStore('files',{keyPath:'id'});
      r.onsuccess=()=>res(r.result);
      r.onerror=()=>rej(r.error);
      r.onblocked=()=>rej(new Error('blocked'));
    }catch(e){rej(e)}
  });
  return dbP;
}
const readBuf=b=>b.arrayBuffer?b.arrayBuffer():new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=()=>rej(r.error);r.readAsArrayBuffer(b)});
const blobText=async b=>b.text?b.text():new TextDecoder().decode(await readBuf(b));
/* В IndexedDB кладём ArrayBuffer, а не Blob: на iOS Blob в IndexedDB бывает нечитаемым после перезапуска */
async function fileSave(id,blob){
  memFiles.set(id,blob);
  try{
    const buf=await readBuf(blob),db=await idb();
    await new Promise((res,rej)=>{const t=db.transaction('files','readwrite');t.objectStore('files').put({id:id,buf:buf,type:blob.type||''});t.oncomplete=res;t.onerror=()=>rej(t.error);t.onabort=()=>rej(t.error||new Error('abort'))});
    memFiles.delete(id);
    return true;
  }catch(e){return false}   // файл остаётся в памяти на время сессии
}
async function fileGet(id){
  if(memFiles.has(id))return memFiles.get(id);
  try{
    const db=await idb();
    const r=await new Promise((res,rej)=>{const q=db.transaction('files').objectStore('files').get(id);q.onsuccess=()=>res(q.result||null);q.onerror=()=>rej(q.error)});
    if(!r)return null;
    if(r.buf)return new Blob([r.buf],{type:r.type||''});
    return r.blob||null;   // записи старого формата
  }catch(e){return null}
}
async function fileDel(ids){
  ids=(ids||[]).filter(Boolean);if(!ids.length)return;
  ids.forEach(id=>{memFiles.delete(id);const u=urlCache.get(id);if(u){try{URL.revokeObjectURL(u)}catch(e){}urlCache.delete(id)}});
  try{
    const db=await idb();
    await new Promise(res=>{const t=db.transaction('files','readwrite');const st=t.objectStore('files');ids.forEach(id=>st.delete(id));t.oncomplete=res;t.onerror=res;t.onabort=res});
  }catch(e){}
}
const msgFileIds=m=>[].concat((m.attachments||[]).map(a=>a.id),(m.files||[]).map(a=>a.id));
async function gcFiles(){   // удаляет файлы, не привязанные ни к одному сообщению (например, не отправленные)
  try{
    const used=new Set();
    S.chats.forEach(c=>c.messages.forEach(m=>msgFileIds(m).forEach(id=>used.add(id))));
    const db=await idb();
    const keys=await new Promise((res,rej)=>{const q=db.transaction('files').objectStore('files').getAllKeys();q.onsuccess=()=>res(q.result||[]);q.onerror=()=>rej(q.error)});
    await fileDel(keys.filter(k=>!used.has(k)));
  }catch(e){}
}
const chatFileIds=c=>{const r=[];c.messages.forEach(m=>msgFileIds(m).forEach(id=>r.push(id)));return r};
function getUrl(id,blob){let u=urlCache.get(id);if(!u){u=URL.createObjectURL(blob);urlCache.set(id,u)}return u}
function findAtt(id){
  const scan=c=>{for(const m of c.messages){for(const a of msgFiles(m))if(a.id===id)return a}return null};
  return (cur&&scan(cur))||S.chats.reduce((r,c)=>r||scan(c),null);
}
const msgFiles=m=>[].concat(m.attachments||[],m.files||[]);

/* ----- фото ----- */
function loadImg(blob){
  return new Promise((res,rej)=>{
    const u=URL.createObjectURL(blob),i=new Image();
    i.onload=()=>{URL.revokeObjectURL(u);res(i)};
    i.onerror=()=>{URL.revokeObjectURL(u);rej(new Error('img'))};
    i.src=u;
  });
}
async function decodeImg(blob){
  if(window.createImageBitmap){try{return await createImageBitmap(blob)}catch(e){}}
  return loadImg(blob);
}
async function prepImageFile(f,mime){
  const e=fext(f.name);
  let im;
  try{im=await decodeImg(f.type===mime?f:new Blob([f],{type:mime}))}catch(err){throw new Rej('decode',{ext:e})}
  const w=im.naturalWidth||im.width,h=im.naturalHeight||im.height,mx=Math.max(w,h);
  if(!w||!h){if(im.close)im.close();throw new Rej('decode',{ext:e})}
  const direct=DIRECT_IMG.indexOf(mime)>=0,gif=mime==='image/gif';
  const needs=!direct||(gif?f.size>LIM.gif:(f.size>LIM.imgKeep||mx>LIM.imgDim));
  if(!needs){if(im.close)im.close();return {kind:'image',type:mime,blob:f.type===mime?f:new Blob([f],{type:mime}),size:f.size,w:w,h:h}}
  // сжимаем: длинная сторона до imgDim, JPEG; если вышло тяжело — ещё раз поменьше
  let k=Math.min(1,LIM.imgDim/mx),q=.86,out=null;
  try{
    for(let i=0;i<3;i++){
      const cv=document.createElement('canvas');
      cv.width=Math.max(1,Math.round(w*k));cv.height=Math.max(1,Math.round(h*k));
      const cx=cv.getContext('2d');cx.fillStyle='#fff';cx.fillRect(0,0,cv.width,cv.height);cx.drawImage(im,0,0,cv.width,cv.height);
      out=await new Promise(r=>cv.toBlob(r,'image/jpeg',q));
      cv.width=cv.height=0;
      if(!out)throw new Error('toBlob');
      if(out.size<=LIM.imgOut)break;
      k*=.75;q-=.08;
    }
  }catch(err){if(im.close)im.close();throw new Rej('decode',{ext:e})}
  if(im.close)im.close();
  if(direct&&!gif&&mx<=LIM.imgDim&&out.size>=f.size)return {kind:'image',type:mime,blob:f.type===mime?f:new Blob([f],{type:mime}),size:f.size,w:w,h:h};
  return {kind:'image',type:'image/jpeg',blob:out,size:out.size,w:Math.round(w*k),h:Math.round(h*k)};
}

/* ----- текст ----- */
function looksBinary(u){
  const n=Math.min(u.length,8192);let ctl=0;
  for(let i=0;i<n;i++){const b=u[i];if(b===0)return true;if(b<9||(b>13&&b<32&&b!==27))ctl++}
  return n>0&&ctl/n>0.1;
}
const bomOf=u=>(u[0]===0xFF&&u[1]===0xFE)?'utf-16le':(u[0]===0xFE&&u[1]===0xFF)?'utf-16be':'';
function decodeText(buf){
  const u=new Uint8Array(buf),bom=bomOf(u);
  if(bom)return new TextDecoder(bom).decode(u);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(u)}catch(e){}
  try{return new TextDecoder('windows-1251').decode(u)}catch(e){}   // старые русские .txt и .csv
  return new TextDecoder('utf-8').decode(u);
}
async function prepText(f){
  const head=new Uint8Array(await readBuf(f.slice(0,8192)));
  if(!bomOf(head)&&looksBinary(head))throw new Rej('type');
  if(f.size>LIM.text)throw new Rej('size',{size:f.size,max:LIM.text});
  const txt=decodeText(await readBuf(f));
  if(!txt.trim())throw new Rej('empty');
  const blob=new Blob([txt],{type:'text/plain;charset=utf-8'});
  return {kind:'text',type:'text/plain',blob:blob,size:blob.size};
}

/* ----- документы Office: достаём текст прямо в браузере (docx, xlsx, pptx — это zip с XML) ----- */
async function inflateRaw(u8){
  const ds=new DecompressionStream('deflate-raw'),w=ds.writable.getWriter();
  w.write(u8);w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}
async function unzip(buf,want){
  const u8=new Uint8Array(buf),dv=new DataView(buf),out=new Map();
  let e=u8.length-22;const min=Math.max(0,u8.length-65557);
  for(;e>=min;e--)if(dv.getUint32(e,true)===0x06054b50)break;
  if(e<min)throw new Error('zip');
  const cnt=dv.getUint16(e+10,true);let p=dv.getUint32(e+16,true);
  const td=new TextDecoder();
  for(let i=0;i<cnt;i++){
    if(dv.getUint32(p,true)!==0x02014b50)throw new Error('zip');
    const method=dv.getUint16(p+10,true),csize=dv.getUint32(p+20,true),usize=dv.getUint32(p+24,true);
    const nl=dv.getUint16(p+28,true),xl=dv.getUint16(p+30,true),cl=dv.getUint16(p+32,true),lho=dv.getUint32(p+42,true);
    const name=td.decode(u8.subarray(p+46,p+46+nl));
    p+=46+nl+xl+cl;
    if(!want(name))continue;
    if(usize>40*MB)throw new Error('zip bomb');
    const start=lho+30+dv.getUint16(lho+26,true)+dv.getUint16(lho+28,true),data=u8.subarray(start,start+csize);
    out.set(name,method===0?data:await inflateRaw(data));
  }
  return out;
}
const XENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
const xmlDec=s=>s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(m,g)=>{
  if(g[0]==='#'){const c=g[1]==='x'||g[1]==='X'?parseInt(g.slice(2),16):parseInt(g.slice(1),10);try{return String.fromCodePoint(c)}catch(e){return ''}}
  return XENT[g.toLowerCase()]||m;
});
function docxText(files){
  const xml=new TextDecoder().decode(files.get('word/document.xml')||new Uint8Array());
  let out='';
  const re=/<\/w:p>|<w:tab\/>|<w:br[^>]*\/>|<\/w:tc>|<\/w:tr>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g;let m;
  while((m=re.exec(xml))){
    const s=m[0];
    if(m[1]!==undefined)out+=xmlDec(m[1]);
    else if(s==='</w:p>'||s==='</w:tr>'||s.indexOf('<w:br')===0)out+='\n';
    else out+='\t';
  }
  return out.replace(/\n{3,}/g,'\n\n');
}
function pptxText(files){
  const td=new TextDecoder(),names=Array.from(files.keys()).sort((a,b)=>parseInt(a.replace(/\D+/g,''))-parseInt(b.replace(/\D+/g,'')));
  return names.map((n,i)=>{
    let t='';const re=/<\/a:p>|<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g;let m;const xml=td.decode(files.get(n));
    while((m=re.exec(xml)))t+=m[1]!==undefined?xmlDec(m[1]):'\n';
    return '--- Слайд '+(i+1)+' ---\n'+t.replace(/\n{2,}/g,'\n').trim();
  }).join('\n\n');
}
function xlsxText(files){
  const td=new TextDecoder(),get=n=>files.has(n)?td.decode(files.get(n)):'';
  const ss=[];
  for(const m of get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g))
    ss.push(xmlDec(Array.from(m[1].matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g),x=>x[1]).join('')));
  const rel={};
  for(const m of get('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)){
    const id=/\bId="([^"]+)"/.exec(m[0]),tg=/\bTarget="([^"]+)"/.exec(m[0]);
    if(id&&tg)rel[id[1]]=tg[1];
  }
  const sheets=[];
  for(const m of get('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)){
    const n=/\bname="([^"]*)"/.exec(m[0]),r=/\br:id="([^"]+)"/.exec(m[0]);
    let path=r&&rel[r[1]]?rel[r[1]].replace(/^\//,''):'';
    if(path&&path.indexOf('xl/')!==0)path='xl/'+path;
    if(n)sheets.push({name:xmlDec(n[1]),path:path});
  }
  if(!sheets.length)Array.from(files.keys()).filter(n=>/^xl\/worksheets\//.test(n)).sort().forEach((n,i)=>sheets.push({name:'Лист '+(i+1),path:n}));
  const col=s=>{let n=0;for(const ch of s)n=n*26+ch.charCodeAt(0)-64;return n-1};
  return sheets.map(sh=>{
    const xml=get(sh.path);if(!xml)return '';
    const lines=[];
    for(const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
      const row=[];
      for(const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
        const at=cm[1],inner=cm[2]||'',ref=/\br="([A-Z]+)\d+"/.exec(at),t=/\bt="(\w+)"/.exec(at),v=/<v>([\s\S]*?)<\/v>/.exec(inner);
        let val='';
        if(t&&t[1]==='s'&&v)val=ss[+v[1]]||'';
        else if(t&&t[1]==='inlineStr')val=xmlDec(Array.from(inner.matchAll(/<t[^>]*>([^<]*)<\/t>/g),x=>x[1]).join(''));
        else if(t&&t[1]==='b')val=v&&v[1]==='1'?'TRUE':'FALSE';
        else if(v)val=xmlDec(v[1]);
        const c=ref?col(ref[1]):row.length;
        if(c<300)row[c]=val;
      }
      const line=Array.from(row,x=>x==null?'':x).join('\t').replace(/\t+$/,'');
      if(line.trim())lines.push(line);
    }
    return lines.length?'## Лист «'+sh.name+'»\n'+lines.join('\n'):'';
  }).filter(Boolean).join('\n\n');
}
async function prepOffice(f,e){
  if(f.size>LIM.doc)throw new Rej('size',{size:f.size,max:LIM.doc});
  if(typeof DecompressionStream==='undefined')throw new Rej('nodecomp');
  let txt;
  try{
    const want=e==='docx'?n=>n==='word/document.xml'
      :e==='xlsx'?n=>/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(n)
      :n=>/^ppt\/slides\/slide\d+\.xml$/.test(n);
    const files=await unzip(await readBuf(f),want);
    txt=e==='docx'?docxText(files):e==='xlsx'?xlsxText(files):pptxText(files);
  }catch(err){throw new Rej('office')}
  txt=txt.replace(/[ \t]+\n/g,'\n').trim();
  if(!txt)throw new Rej('officeEmpty');
  let warn='';
  if(txt.length>LIM.text){txt=txt.slice(0,LIM.text)+'\n\n[…текст обрезан: документ слишком большой]';warn='Документ очень большой: модель получит только его начало (около '+fmtSize(LIM.text)+' текста).'}
  const blob=new Blob([txt],{type:'text/plain;charset=utf-8'});
  return {kind:'text',type:'text/plain',blob:blob,size:blob.size,from:e,warn:warn};
}

/* ----- общий разбор файла ----- */
async function prepareFile(f){
  const name=f.name||'',e=fext(name),t=(f.type||'').toLowerCase();
  if(!f.size)throw new Rej('empty');
  if((/^image\//.test(t)&&t!=='image/svg+xml')||(IMG_MIME[e]&&(!t||t==='application/octet-stream'))){
    if(f.size>LIM.img)throw new Rej('size',{size:f.size,max:LIM.img});
    return prepImageFile(f,(t==='image/jpg'?'image/jpeg':t)||IMG_MIME[e]);
  }
  if(t==='application/pdf'||e==='pdf'){
    if(f.size>LIM.pdf)throw new Rej('size',{size:f.size,max:LIM.pdf});
    const head=new Uint8Array(await readBuf(f.slice(0,1024)));
    if(!String.fromCharCode.apply(null,head).includes('%PDF-'))throw new Rej('badpdf');
    return {kind:'pdf',type:'application/pdf',blob:f.type==='application/pdf'?f:new Blob([f],{type:'application/pdf'}),size:f.size};
  }
  if(OFFICE_EXT.has(e))return prepOffice(f,e);
  if(LEGACY_EXT.has(e))throw new Rej('legacy',{ext:e});
  if(/^(audio|video)\//.test(t)||AV_EXT.has(e))throw new Rej('media');
  if(ARCH_EXT.has(e)||/zip|rar|7z|tar|gzip/.test(t))throw new Rej('archive');
  return prepText(f);
}

const REJ_TITLE={empty:'Файл пустой',size:'Файл слишком большой',count:'Слишком много файлов',total:'Слишком большой общий размер',legacy:'Этот формат не поддерживается',media:'Аудио и видео не поддерживаются',archive:'Архивы не поддерживаются',type:'Этот файл не поддерживается',badpdf:'Не удалось открыть PDF',decode:'Не удалось открыть фото',office:'Не удалось открыть документ',officeEmpty:'В документе нет текста',nodecomp:'Документ не открывается на этом устройстве',read:'Не удалось прочитать файл'};
function rejText(r){
  const n='«'+(r.name||'файл')+'»';
  switch(r.why){
    case 'empty':return n+' пустой или ещё не скачан на устройство. Если файл лежит в облаке (Google Диск, iCloud), сначала скачайте его на телефон.';
    case 'size':return n+' слишком большой: '+fmtSize(r.size)+', а можно до '+fmtSize(r.max)+'.';
    case 'count':return n+' не добавлен: к одному сообщению можно приложить не больше '+LIM.files+' файлов.';
    case 'total':return n+' не добавлен: фото и PDF в одном сообщении вместе могут весить не больше '+fmtSize(LIM.total)+'.';
    case 'legacy':return n+' — старый формат (.'+r.ext+'), его нельзя прочитать. Сохраните файл как .docx, .xlsx, .pptx или PDF.';
    case 'media':return n+' — аудио и видео пока нельзя отправить модели.';
    case 'archive':return n+' — архив. Распакуйте его и приложите нужные файлы по отдельности.';
    case 'type':return n+' — неизвестный или двоичный формат, прочитать его нельзя.';
    case 'badpdf':return n+' повреждён или это не PDF-документ.';
    case 'decode':return n+' не удалось открыть: файл повреждён или формат'+(r.ext?' .'+r.ext:'')+' не поддерживается. Попробуйте JPEG или PNG.';
    case 'office':return n+' не удалось прочитать: файл повреждён или защищён паролем.';
    case 'officeEmpty':return n+': текст в документе не найден (возможно, там только картинки). Сохраните его как PDF и приложите PDF.';
    case 'nodecomp':return n+': это устройство не умеет распаковывать документы. Сохраните как PDF или вставьте текст в сообщение.';
    default:return n+' не удалось прочитать. Если файл лежит в облаке, скачайте его на устройство и попробуйте снова.';
  }
}
async function attachProblems(rej,warn){
  if(rej.length){
    const one=rej.length===1;
    const unsupported=rej.some(r=>['type','media','archive','legacy'].indexOf(r.why)>=0);
    await notice({icon:'file',
      title:one?(REJ_TITLE[rej[0].why]||'Не удалось добавить файл'):'Не все файлы удалось добавить',
      text:one?rejText(rej[0]):'Эти файлы не добавлены:',
      list:one?null:rej.map(rejText),
      tips:[unsupported?'Подходят: фото (JPEG, PNG, WebP, GIF), PDF, документы Word, Excel и PowerPoint (.docx, .xlsx, .pptx), а также текстовые файлы и код.':null,
        rej.some(r=>r.why==='size'||r.why==='total')?'Сожмите файл или разделите его на части.':null,
        rej.some(r=>r.why==='count')?'Отправьте остальные файлы следующим сообщением.':null],
      actions:[{id:'ok',label:'Понятно',kind:'pri'}]});
  }
  for(const w of warn)await infoBox('Файл добавлен с оговоркой','«'+w.name+'»: '+w.msg);
}
async function addFiles(list){
  const rej=[],warn=[];
  for(const f of Array.from(list)){
    const nm=f.name||'файл';
    if(pending.length>=LIM.files){rej.push({name:nm,why:'count'});continue}
    const slot={id:uid(),name:nm,state:'up',kind:'file',type:'',size:f.size||0};
    pending.push(slot);renderAtts();
    try{
      const r=await prepareFile(f);
      if(pending.indexOf(slot)<0)continue;                      // пользователь убрал файл, пока он обрабатывался
      if(r.kind!=='text'){
        const used=pending.reduce((s,a)=>s+(a!==slot&&a.state==='ok'&&a.kind!=='text'?a.size:0),0);
        if(used+r.size>LIM.total)throw new Rej('total');
      }
      Object.assign(slot,{kind:r.kind,type:r.type,blob:r.blob,size:r.size,w:r.w,h:r.h,from:r.from,state:'ok'});
      if(r.warn)warn.push({name:nm,msg:r.warn});
      await fileSave(slot.id,r.blob);
    }catch(e){
      const i=pending.indexOf(slot);if(i>=0)pending.splice(i,1);
      rej.push({name:nm,why:(e&&e.why)||'read',size:e&&e.size,max:e&&e.max,ext:e&&e.ext});
      if(!(e&&e.why))console.warn('attach failed',e);
    }
    renderAtts();
  }
  if(rej.length||warn.length)await attachProblems(rej,warn);
}
function renderAtts(){
  $('#atts').innerHTML=pending.map(a=>{
    const thumb=a.kind==='image'&&a.blob;
    return '<div class="att'+(thumb?'':' pdf')+(a.state==='up'?' up':'')+'">'+
      (thumb?'<img alt="" src="'+getUrl(a.id,a.blob)+'">'
        :ic('file',22)+'<div class="an"><span>'+esc(a.name)+'</span><small>'+(a.state==='up'?'Обработка…':fmtSize(a.size))+'</small></div>')+
      '<button class="x" data-rm="'+esc(a.id)+'" aria-label="Убрать файл">'+ic('x',12)+'</button></div>';
  }).join('');
  updateComposer();
}
$('#atts').addEventListener('click',e=>{
  const b=e.target.closest('[data-rm]');if(!b)return;
  const i=pending.findIndex(a=>a.id===b.dataset.rm);if(i<0)return;
  const a=pending.splice(i,1)[0];fileDel([a.id]);renderAtts();hap();
});
/* Кнопка «+» сразу открывает системное окно выбора (одно поле без списка типов): фото и документы выбираются там же.
   Список расширений в accept не задаём — в WebView Telegram на Android он ломает окно, а режим «только картинки» блокирует остальные файлы */
function onPickFiles(e){
  const el=e.target,list=Array.prototype.slice.call(el.files||[]);
  if(!list.length)return;
  addFiles(list).then(()=>{try{el.value=''}catch(x){}},()=>{try{el.value=''}catch(x){}});
}
$('#file').addEventListener('change',onPickFiles);
/* вставка из буфера (Ctrl+V с картинкой) и перетаскивание файлов — на компьютере */
inp.addEventListener('paste',e=>{
  const fl=e.clipboardData&&e.clipboardData.files;
  if(fl&&fl.length){e.preventDefault();addFiles(Array.prototype.slice.call(fl))}
});
const hasFiles=e=>e.dataTransfer&&Array.prototype.indexOf.call(e.dataTransfer.types||[],'Files')>=0;
document.addEventListener('dragover',e=>{if(hasFiles(e)){e.preventDefault();$('#app').classList.add('drop')}});
document.addEventListener('dragleave',e=>{if(!e.relatedTarget)$('#app').classList.remove('drop')});
document.addEventListener('drop',e=>{
  $('#app').classList.remove('drop');
  if(!hasFiles(e))return;
  e.preventDefault();
  addFiles(Array.prototype.slice.call(e.dataTransfer.files||[]));
});

/* ----- маленькое меню возле кнопки ----- */
function sheet(anchor,items,onPick){
  return new Promise(res=>{
    const d=$('#dlg');
    if(d.classList.contains('on')){res(null);return}
    d.innerHTML='<div class="dcard" style="padding:10px">'+items.map(it=>
      '<button class="pi row" data-r="'+esc(it.id)+'"'+(it.danger?' style="color:#ff8a8a"':'')+'>'+(it.icon?ic(it.icon,18):'<span style="width:18px;flex:none"></span>')+'<span>'+esc(it.label)+'</span></button>').join('')+'</div>';
    d.classList.add('on');positionContextMenu(anchor);
    const done=v=>{d.classList.remove('on','context');d.innerHTML='';d.onclick=null;popLayer(cancel);res(v)};
    const cancel=()=>done(null);pushLayer(cancel);
    d.onclick=e=>{
      if(e.target===d)return done(null);
      const b=e.target.closest('[data-r]');if(!b)return;
      if(onPick)onPick(b.dataset.r);      // синхронно, внутри нажатия: иначе iOS не откроет выбор файла
      done(b.dataset.r);
    };
  });
}

/* ----- вложения в сообщениях и файлы, которые вернула модель ----- */
const fileBtn=a=>'<button class="ufile" data-file="'+esc(a.id)+'">'+ic('file',18)+'<span>'+esc(a.name)+'</span>'+(a.size?'<small>'+fmtSize(a.size)+'</small>':'')+'</button>';
function attHtml(m){
  if(!m.attachments||!m.attachments.length)return '';
  return '<div class="uatts">'+m.attachments.map(a=>kindOf(a)==='image'
    ?'<img class="uimg" data-att="'+esc(a.id)+'" alt="'+esc(a.name)+'">':fileBtn(a)).join('')+'</div>';
}
function filesHtml(m){
  if(!m.files||!m.files.length)return '';
  return '<div class="afiles">'+m.files.map(a=>kindOf(a)==='image'
    ?'<img class="aimg" data-att="'+esc(a.id)+'" alt="'+esc(a.name)+'">':fileBtn(a)).join('')+'</div>';
}
function hydrateAtts(){
  box.querySelectorAll('img[data-att]').forEach(async im=>{
    if(im.getAttribute('src'))return;
    const id=im.dataset.att;let u=urlCache.get(id);
    if(!u){const b=await fileGet(id);if(b)u=getUrl(id,b)}
    if(u)im.src=u;
    else if(im.isConnected)im.outerHTML=fileBtn({id:id,name:im.alt||'Изображение'});
  });
}

/* ---------- скачивание и «отдача» файлов ----------
   В мобильных клиентах Telegram обычная ссылка «скачать» не работает, поэтому порядок такой:
   1) системное меню «Поделиться / Сохранить в Файлы», если оно есть;
   2) отправка файла ботом в личный чат (универсально, работает во всех клиентах Telegram);
   3) обычная загрузка браузера (компьютер, веб-версия). */
const safeName=n=>String(n||'file').replace(/[\\\/:*?"<>|\u0000-\u001f]+/g,'_').replace(/^\.+/,'').slice(0,120)||'file';
const dlName=a=>a.from?a.name.replace(/\.[^.]+$/,'')+'.txt':a.name;
function anchorDownload(blob,name){
  const u=URL.createObjectURL(blob),a=document.createElement('a');
  a.href=u;a.download=name;a.rel='noopener';a.style.display='none';document.body.appendChild(a);a.click();
  setTimeout(()=>{a.remove();URL.revokeObjectURL(u)},4000);
}
async function sendFileToBot(blob,name){
  if(!tg||!tg.initData)throw needTg();
  if(blob.size>LIM.botSend){const er=new Error('too large');er.cloud=true;er.status=413;er.raw='Файл '+fmtSize(blob.size)+', лимит '+fmtSize(LIM.botSend);throw er}
  const fd=new FormData();fd.append('file',blob,name);
  let r;
  try{r=await fetch(CLOUD_API+'/files/send',{method:'POST',headers:{'X-Telegram-Init-Data':tg.initData},body:fd})}
  catch(e){throw new TypeError('network')}
  let j={};try{j=await r.json()}catch(e){}
  if(!r.ok)throw cloudErr(r,j);
}
async function deliverFile(blob,name,mode){
  const plat=(tg&&tg.platform)||'unknown',inTg=!!(tg&&tg.initData);
  if(mode==='bot'){await sendFileToBot(blob,name);return 'bot'}
  const mobile=/^(ios|macos|android|android_x)$/.test(plat);
  if(mobile){
    try{
      const file=new File([blob],name,{type:blob.type||'application/octet-stream'});
      if(navigator.canShare&&navigator.share&&navigator.canShare({files:[file]})){await navigator.share({files:[file]});return 'shared'}
    }catch(e){if(e&&e.name==='AbortError')return 'cancel'}
    if(inTg){await sendFileToBot(blob,name);return 'bot'}
  }
  anchorDownload(blob,name);
  return 'saved';
}
async function saveFlow(blob,name,anchor,mode){
  name=safeName(name);
  const plat=(tg&&tg.platform)||'unknown',inTg=!!(tg&&tg.initData);
  // в Telegram на компьютере обычная загрузка может не сработать — даём выбор
  if(!mode&&inTg&&anchor&&!/^(ios|macos|android|android_x|weba|webk)$/.test(plat)){
    const v=await sheet(anchor,[{id:'dl',icon:'download',label:'Скачать на компьютер'},{id:'bot',icon:'send',label:'Прислать в чат с ботом'}]);
    if(!v)return;
    mode=v==='bot'?'bot':'';
  }
  try{
    const r=await deliverFile(blob,name,mode);
    if(r==='bot'){
      const a=await notice({icon:'ok',title:'Файл отправлен в Telegram',
        text:'Мы прислали «'+name+'» вам в чат с ботом. Откройте переписку с ботом и нажмите на файл, чтобы сохранить или открыть его.',
        actions:[{id:'ok',label:'Понятно',kind:'pri'},{id:'chat',label:'Перейти в чат с ботом'}],dismiss:'ok'});
      if(a==='chat'){try{tg.close()}catch(e){}}
    }else if(r==='saved')toast('Загрузка файла началась');
  }catch(e){
    const act=await showError(e,{where:'file',retry:true,title:'Не удалось сохранить файл'});
    if(act==='retry')return saveFlow(blob,name,anchor,mode);
  }
}
async function downloadAtt(a,anchor,mode){
  const b=await fileGet(a.id);
  if(!b){await infoBox('Файл недоступен','«'+a.name+'» больше не хранится на этом устройстве. Такое бывает, если память приложения очистили. Приложите файл заново.');return}
  return saveFlow(b,dlName(a),anchor,mode);
}
async function openFileSheet(id,anchor){
  const a=findAtt(id);if(!a)return;
  const items=[{id:'dl',icon:'download',label:'Скачать'}];
  if(tg&&tg.initData)items.push({id:'bot',icon:'send',label:'Прислать в чат с ботом'});
  if(kindOf(a)==='text')items.push({id:'copy',icon:'copy',label:'Скопировать текст'});
  const v=await sheet(anchor,items);
  if(v==='dl')downloadAtt(a,null);
  else if(v==='bot')downloadAtt(a,null,'bot');
  else if(v==='copy'){const b=await fileGet(a.id);if(b)copyText(await blobText(b))}
}

/* код из ответа модели — в файл */
const LANG_EXT={python:'py',py:'py',javascript:'js',js:'js',typescript:'ts',ts:'ts',tsx:'tsx',jsx:'jsx',json:'json',html:'html',css:'css',scss:'scss',bash:'sh',sh:'sh',shell:'sh',zsh:'sh',sql:'sql',java:'java',kotlin:'kt',swift:'swift',c:'c',cpp:'cpp','c++':'cpp',csharp:'cs','c#':'cs',cs:'cs',go:'go',golang:'go',rust:'rs',rs:'rs',ruby:'rb',php:'php',yaml:'yml',yml:'yml',xml:'xml',markdown:'md',md:'md',toml:'toml',ini:'ini',csv:'csv',lua:'lua',r:'r',dart:'dart',scala:'scala',powershell:'ps1',ps1:'ps1',diff:'diff',tex:'tex',latex:'tex',text:'txt',txt:'txt',plaintext:'txt',svg:'svg',dockerfile:'Dockerfile',makefile:'Makefile'};
function codeFileName(lang){
  lang=String(lang||'').trim();
  if(/^[\w.-]+\.[A-Za-z0-9]{1,8}$/.test(lang))return lang;     // ```main.py
  const e=LANG_EXT[lang.toLowerCase()];
  if(e==='Dockerfile'||e==='Makefile')return e;
  return 'code.'+(e||'txt');
}
/* ответ целиком — в файл */
const plainMd=s=>String(s).replace(/```[\w+#.-]*[ \t]*\n?([\s\S]*?)```/g,'$1').replace(/^#{1,6}\s+/gm,'').replace(/\*\*([^*]+)\*\*/g,'$1').replace(/(^|[^*\w])\*([^*\n]+)\*/g,'$1$2').replace(/`([^`]+)`/g,'$1').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,'$1 ($2)');
async function answerDownload(i,anchor){
  const m=cur.messages[i];if(!m||!m.content)return;
  const v=await sheet(anchor,[{id:'txt',icon:'file',label:'Текстовый файл (.txt)'},{id:'md',icon:'code',label:'Markdown (.md)'},{id:'html',icon:'lang',label:'Веб-страница (.html)'}]);
  if(!v)return;
  const d=new Date(),p=n=>String(n).padStart(2,'0');
  const base='Ответ ИИ '+d.getFullYear()+'-'+p(d.getMonth()+1)+'-'+p(d.getDate())+' '+p(d.getHours())+'-'+p(d.getMinutes());
  let blob;
  if(v==='md')blob=new Blob([m.content],{type:'text/markdown;charset=utf-8'});
  else if(v==='html'){
    const body=md(m.content).replace(/<span class="chb">[\s\S]*?<\/span>/g,'');
    blob=new Blob(['<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Ответ ИИ</title><style>body{font:16px/1.55 -apple-system,Segoe UI,Roboto,sans-serif;max-width:760px;margin:24px auto;padding:0 16px;color:#111}pre{background:#f4f4f7;padding:12px;border-radius:10px;overflow:auto}code{background:#f4f4f7;padding:1px 5px;border-radius:5px}.ch{font-size:12px;color:#666;margin-bottom:4px}table{border-collapse:collapse}td,th{border-bottom:1px solid #ddd;padding:6px 10px;text-align:left}</style></head><body>'+body+'</body></html>'],{type:'text/html;charset=utf-8'});
  }else blob=new Blob([plainMd(m.content)],{type:'text/plain;charset=utf-8'});
  saveFlow(blob,base+'.'+v,anchor);
}

/* файлы, которые вернула модель (например, картинки от моделей с генерацией изображений) */
const OUT_EXT={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','application/pdf':'pdf','text/plain':'txt'};
function b64ToBlob(b64,mime){const bin=atob(b64),n=bin.length,u=new Uint8Array(n);for(let i=0;i<n;i++)u[i]=bin.charCodeAt(i);return new Blob([u],{type:mime})}
function addOutFile(g,mime,b64){
  mime=String(mime||'application/octet-stream').toLowerCase();
  if(!OUT_EXT[mime])return;                       // принимаем только безопасные типы: картинки, PDF, текст
  const blob=b64ToBlob(b64,mime),id=uid(),msg=g.msg;
  const n=(msg.files||[]).length+1,img=mime.indexOf('image/')===0;
  const a={id:id,name:(img?'image':'file')+'-'+n+'.'+OUT_EXT[mime],type:mime,kind:img?'image':(isPdf(mime)?'pdf':'text'),size:blob.size};
  (msg.files||(msg.files=[])).push(a);
  g.saves.push(fileSave(id,blob));
}

function dictate(){
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR){infoBox('Голосовой ввод недоступен','Этот клиент Telegram не поддерживает диктовку. Напечатайте сообщение или используйте микрофон на клавиатуре телефона.');return}
  if(rec){rec.stop();return}
  rec=new SR();rec.lang='ru-RU';rec.interimResults=true;
  const base=inp.value;
  rec.onresult=e=>{let t='';for(let i=0;i<e.results.length;i++)t+=e.results[i][0].transcript;inp.value=(base?base+' ':'')+t;autosize();updateComposer()};
  rec.onend=()=>{rec=null;$('#btnMic').classList.remove('on')};
  rec.onerror=()=>warnBox('Не удалось включить микрофон','Разрешите доступ к микрофону в настройках телефона или используйте диктовку на клавиатуре.');
  try{rec.start();$('#btnMic').classList.add('on')}catch(e){rec=null}
}

/* ---------- sending ---------- */
async function send(){
  if(busy)return;
  const text=inp.value.trim();
  if(pending.some(a=>a.state==='up')){toast('Подождите: файл ещё обрабатывается');return}
  const ready=pending.filter(a=>a.state==='ok');
  if(!text&&!ready.length)return;
  if(!cur.model||!avail().includes(cur.model)){await needModel();return}
  const pm=splitM(cur.model);
  const chk=await mediaCheck(pm[0],pm[1],ready);     // умеет ли модель читать приложенное
  if(chk==='stop'||busy)return;
  const atts=ready.map(a=>({id:a.id,name:a.name,type:a.type,kind:a.kind,size:a.size,from:a.from}));
  pending.splice(0);renderAtts();
  const um={role:'user',content:text,timestamp:Date.now()};
  if(atts.length)um.attachments=atts;
  cur.messages.push(um);
  if(cur.messages.length===1)cur.title=(text||atts[0].name).replace(/\s+/g,' ').slice(0,42);
  if(S.chats.indexOf(cur)<0)S.chats.unshift(cur);
  cur.updated=Date.now();S.lastModel=cur.model;save();
  inp.value='';autosize();errMsg='';hap();
  generate(Object.assign({checked:true},chk));
}
function est(hist){let n=sysPrompt().length;hist.forEach(m=>n+=m.content.length);return Math.ceil(n/3.5)}
function b64(blob){
  return new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]||'');r.onerror=()=>rej(r.error);r.readAsDataURL(blob)});
}
/* Превращает историю в нейтральный вид {role,text,files:[{type,kind,data,name}]}.
   Текстовые файлы вставляются в текст сообщения; фото и PDF — как вложения. Если запрос получается слишком тяжёлым,
   вложения убираются из самых старых сообщений (последнее сообщение не трогаем). */
async function wireHist(hist,o){
  o=o||{};
  const limit=(o.limitMb||24)*MB;
  let lastU=-1;for(let i=hist.length-1;i>=0;i--)if(hist[i].role==='user'){lastU=i;break}
  const out=[],missing=[],dropped=[];
  for(let i=0;i<hist.length;i++){
    const m=hist[i],atts=m.attachments||[];
    if(m.role!=='user'||!atts.length){out.push({role:m.role,text:m.content,files:[]});continue}
    let text=m.content||'';const files=[],notes=[];
    for(const a of atts){
      const k=kindOf(a),b=await fileGet(a.id);
      if(!b){missing.push({name:a.name,last:i===lastU});notes.push('[Файл «'+a.name+'» недоступен]');continue}
      if(k==='text'){text+='\n\n<attached_file name="'+String(a.name).replace(/"/g,"'")+'">\n'+await blobText(b)+'\n</attached_file>';continue}
      if(o.skip&&o.skip(a,i===lastU)){notes.push('[К сообщению '+(k==='pdf'?'прикладывался PDF-документ':'прикладывалось изображение')+' «'+a.name+'», но модель не может его просмотреть]');continue}
      files.push({type:a.type,kind:k,data:await b64(b),name:a.name});
    }
    out.push({role:'user',text:(text+(notes.length?'\n'+notes.join('\n'):'')).trim(),files:files,last:i===lastU});
  }
  const size=()=>out.reduce((s,m)=>s+m.files.reduce((t,f)=>t+f.data.length,0),0);
  let total=size();
  for(let i=0;i<out.length&&total>limit;i++){
    const m=out[i];if(!m.files.length||m.last)continue;
    m.text=(m.text+'\n'+m.files.map(f=>'[Вложение «'+f.name+'» не передано повторно: слишком большой диалог]').join('\n')).trim();
    m.files.forEach(f=>dropped.push(f.name));m.files=[];total=size();
  }
  if(total>limit){const er=new Error('too large');er.kind='toolarge';er.raw='Вложения занимают '+fmtSize(total)+', лимит запроса около '+fmtSize(limit);throw er}
  out.info={missing:missing,dropped:dropped};
  return out;
}
function addUsage(pid,model,i,o){
  const c=S.providers[pid];c.used.in+=i;c.used.out+=o;
  const b=c.by[model]||(c.by[model]={in:0,out:0});b.in+=i;b.out+=o;save();
}
async function sse(res,onData){
  const r=res.body.getReader(),d=new TextDecoder();let buf='';
  for(;;){
    const x=await r.read();if(x.done)break;
    buf+=d.decode(x.value,{stream:true});
    let i;
    while((i=buf.search(/\r?\n\r?\n/))>=0){
      const ev=buf.slice(0,i);buf=buf.slice(i).replace(/^\r?\n\r?\n/,'');
      const lines=ev.split(/\r?\n/);
      for(const l of lines){
        if(l.indexOf('data:')!==0)continue;
        const v=l.slice(5).trim();if(!v||v==='[DONE]')continue;
        let j;try{j=JSON.parse(v)}catch(e){continue}
        onData(j);
      }
    }
  }
}
/* Скрывает «размышления» моделей, которые некоторые сервисы присылают прямо в тексте ответа:
   <think>…</think>, <thinking>, <thought>, <reasoning>. Блок распознаётся только в самом начале ответа,
   чтобы не прятать обычный текст, где такие теги просто упоминаются. */
function thinkFilter(out,onThink){
  const OPENS=['<think>','<thinking>','<thought>','<reasoning>'];
  let buf='',inside='',shown=false;
  const emit=s=>{
    if(!shown){s=s.replace(/^\s+/,'');if(!s)return;shown=true}
    out(s);
  };
  return {
    feed(t){
      buf+=t;
      for(;;){
        if(inside){
          const m=new RegExp('</'+inside+'>','i').exec(buf);
          if(!m){buf=buf.slice(Math.max(0,buf.length-inside.length-2));return}   // блок ещё не закончился
          buf=buf.slice(m.index+m[0].length);inside='';continue;
        }
        if(!shown){
          const s=buf.replace(/^\s+/,''),m=/^<(think|thinking|thought|reasoning)>/i.exec(s);
          if(m){buf=s.slice(m[0].length);inside=m[1].toLowerCase();if(onThink)onThink();continue}
          if(!s||OPENS.some(o=>o.length>s.length&&o.indexOf(s.toLowerCase())===0)){buf=s;return}   // может оказаться началом тега — ждём
        }
        emit(buf);buf='';return;
      }
    },
    end(){if(!inside&&buf)emit(buf);buf=''}
  };
}
const genCtx=g=>({where:'chat',provider:provName(g.pid),model:g.model,kinds:g.kinds,web:!!g.webMode,webTier:g.webTier||'',managed:g.pid==='managed'});
function canWebFallback(e,g){
  if(!e||e.name==='AbortError'||e.cloud)return false;
  const st=e.status||0;
  if(st===401||st===413)return false;
  const k=classify(e,genCtx(g));
  if(k==='auth'&&st!==403)return false;
  if(k==='region'||k==='toolarge'||k==='context'||k==='toomany'||k==='nofiles'||k==='safety')return false;
  if(k==='network'&&g.webMode!=='responses'&&g.webMode!=='mistral-conv')return false;
  return true;
}
/* Окно с ошибкой генерации и действиями: повторить, без файлов, без поиска, другая модель… */
async function showGenError(g){
  const info=errInfo(g.err,genCtx(g));
  if(info.kind==='nofiles'&&g.kinds.length)capSet(g.pid,g.model,g.kinds,false);   // запоминаем: эта модель не принимает такие файлы
  const act=await notice(info.dialog);
  const o=g.opts||{};
  if(act==='topup')openWallet();
  else if(act==='model')openPicker();
  else if(act==='settings')openSettings();
  else if(act==='newchat')startNew();
  else if(act==='retry')generate({force:o.force,noWeb:o.noWeb});
  else if(act==='text')generate({noMedia:true,noWeb:o.noWeb});
  else if(act==='noold')generate({noOld:true,force:o.force,noWeb:o.noWeb});
  else if(act==='noweb'){paidWeb=false;syncWebBtn();generate({noWeb:true,force:o.force})}
}
async function generate(opts){
  opts=opts||{};
  if(busy)return;
  const chat=cur;
  let n=chat.messages.length;while(n&&chat.messages[n-1].role==='assistant')n--;
  if(!n)return;
  const pm=splitM(chat.model),pid=pm[0],model=pm[1];
  if(!pid||!isAvail(pid)){await needModel();return}
  if(!opts.checked&&!opts.noMedia&&!opts.force){
    const chk=await mediaCheck(pid,model,chat.messages[n-1].attachments||[]);
    if(chk==='stop'||busy||cur!==chat)return;
    Object.assign(opts,chk);
  }
  while(chat.messages.length&&chat.messages[chat.messages.length-1].role==='assistant')chat.messages.pop();
  const p=provOf(pid),c=S.providers[pid],mg=pid==='managed',caps=capsFor(pid,model);
  const hist=chat.messages.filter(m=>m.content||(m.attachments&&m.attachments.length)).map(m=>({role:m.role,content:m.content||'',attachments:m.attachments}));
  const msg={role:'assistant',content:'',model:chat.model};
  chat.messages.push(msg);
  const abort=new AbortController();
  const ws=opts.noWeb?null:webSpec(pid,model);
  const cooled=!!(ws&&ws.tier==='auto'&&isWebFreeOff(pid,model));
  const wm=ws?(ws.tier==='auto'?(cooled?null:ws.mode):(paidWeb?ws.mode:null)):null;
  const g={chat:chat,msg:msg,abort:abort,pid:pid,model:model,hist:hist,idx:0,words:0,wordT:[],lockedPos:0,lockedWords:0,tail:null,paintT:0,
    status:(wm&&ws&&ws.tier==='paid')?'searching':'',webMode:wm,webTier:wm&&ws?ws.tier:'',opts:opts,kinds:[],saves:[],err:null,
    got:false,uIn:0,uOut:0,streamDone:false,done:false,stopped:false,painting:false};
  G=g;busy=true;abortC=abort;errMsg='';stick=true;anchored=true;renderAll();anchorSoon();
  const signal=abort.signal;
  const base=mg?'':(c.base||p.base).replace(/\/+$/,'');
  let uIn=0,uOut=0,got=false,completed=false,filtered=false;
  const push=d=>{if(g.stopped)return;msg.content+=d;paint()};
  try{
    await Promise.race([configP,new Promise(r=>setTimeout(r,1500))]);
    if(signal.aborted)return;
    // что из вложений отправлять: старые фото/PDF не отправляем, если модель их не читает
    const skip=(a,isLast)=>{
      const k=kindOf(a);if(k==='text')return false;
      if(opts.noMedia)return true;
      if(opts.noOld&&!isLast)return true;
      return !isLast&&(k==='image'?caps.img===false:caps.pdf===false);
    };
    const W=await wireHist(hist,{limitMb:p.type==='anthropic'?28:p.type==='gemini'?18:24,skip:skip});
    if(signal.aborted)return;
    W.forEach(m=>m.files.forEach(f=>{if(g.kinds.indexOf(f.kind)<0)g.kinds.push(f.kind)}));
    const lost=W.info.missing.filter(x=>x.last);
    if(lost.length){
      const a=await notice({icon:'file',title:'Файл больше недоступен',
        text:'«'+lost.map(x=>x.name).join('», «')+'» больше не хранится на этом устройстве (память приложения была очищена). Модель его не увидит.',
        tips:['Можно отправить сообщение без этого файла или приложить файл заново.'],
        actions:[{id:'go',label:'Отправить без файла',kind:'pri'},{id:'cancel',label:'Отмена',kind:'ghost'}],dismiss:'cancel'});
      if(a!=='go'){g.cancelled=true;return}
    }
    if(W.info.dropped.length)toast('Старые вложения не переданы модели: не хватило места в запросе');
    if(signal.aborted)return;

    const runProvider=async activeWm=>{
      const think=thinkFilter(push,()=>setGenStatus(g,'thinking'));
      if(p.type==='oai'&&activeWm==='responses'){
        const input=W.map(m=>m.files.length
          ?{role:m.role,content:(m.text?[{type:'input_text',text:m.text}]:[]).concat(m.files.map(f=>f.kind==='pdf'
              ?{type:'input_file',filename:f.name||'document.pdf',file_data:'data:application/pdf;base64,'+f.data}
              :{type:'input_image',image_url:'data:'+f.type+';base64,'+f.data}))}
          :{role:m.role,content:m.text});
        const body={model:model,input:input,tools:[{type:'web_search'}],stream:true};
        if(sysPrompt())body.instructions=sysPrompt();
        const res=mg?await managedFetch('responses',model,JSON.stringify(body),signal)
          :await fetch(base+'/responses',{method:'POST',signal:signal,
            headers:Object.assign({'Content-Type':'application/json'},c.key?{Authorization:'Bearer '+c.key}:{}),body:JSON.stringify(body)});
        if(!res.ok)throw await apiErr(res);
        const onResp=j=>{
          if(!j||typeof j!=='object')return;
          if(j.type==='response.web_search_call.in_progress'||j.type==='response.web_search_call.searching'||j.type==='response.custom_tool_call.in_progress')setGenStatus(g,'searching');
          else if(j.type==='response.reasoning_summary_text.delta'||j.type==='response.reasoning_text.delta')setGenStatus(g,'thinking');
          else if(j.type==='response.output_text.delta'&&j.delta)think.feed(j.delta);
          else if(j.type==='response.output_text.annotation.added'&&j.annotation&&j.annotation.url)addSource(g,j.annotation.url,j.annotation.title);
          else if(j.type==='response.completed'&&j.response){
            const u=j.response.usage;
            if(u){uIn=u.input_tokens||u.prompt_tokens||0;uOut=u.output_tokens||u.completion_tokens||0;got=true}
            (j.response.output||[]).forEach(o=>{
              (o.content||[]).forEach(ct=>{(ct.annotations||[]).forEach(a=>{if(a&&a.url)addSource(g,a.url,a.title)})});
            });
          }else if(j.type==='response.failed'||j.type==='error'||j.error){
            const er=new Error((j.error&&j.error.message)||(j.response&&j.response.error&&j.response.error.message)||pickMsg(j.error)||'Ошибка API');
            er.raw=er.message;er.status=+(j.error&&(j.error.code||j.error.status))||0;throw er;
          }else if(Array.isArray(j.output)){
            j.output.forEach(o=>{(o.content||[]).forEach(ct=>{
              if(ct&&typeof ct.text==='string')think.feed(ct.text);
              (ct&&ct.annotations||[]).forEach(a=>{if(a&&a.url)addSource(g,a.url,a.title)});
            })});
            if(j.usage){uIn=j.usage.input_tokens||j.usage.prompt_tokens||0;uOut=j.usage.output_tokens||j.usage.completion_tokens||0;got=true}
          }
        };
        if(/application\/json/i.test(res.headers.get('content-type')||''))onResp(await res.json());
        else await sse(res,onResp);
      }else if(p.type==='oai'&&activeWm==='mistral-conv'){
        const inputs=W.map(m=>{
          const imgs=m.files.filter(f=>f.kind==='image');
          return imgs.length
            ?{role:m.role,content:(m.text?[{type:'text',text:m.text}]:[]).concat(imgs.map(f=>({type:'image_url',image_url:{url:'data:'+f.type+';base64,'+f.data}})))}
            :{role:m.role,content:m.text};
        });
        const body={model:model,inputs:inputs,tools:[{type:'web_search'}],store:false,stream:true};
        if(sysPrompt())body.instructions=sysPrompt();
        const res=mg?await managedFetch('conversations',model,JSON.stringify(body),signal)
          :await fetch(base+'/conversations',{method:'POST',signal:signal,
            headers:Object.assign({'Content-Type':'application/json','Accept':'text/event-stream'},c.key?{Authorization:'Bearer '+c.key}:{}),body:JSON.stringify(body)});
        if(!res.ok)throw await apiErr(res);
        const feedMistral=ct=>{
          if(typeof ct==='string'){if(ct)think.feed(ct);return}
          const arr=Array.isArray(ct)?ct:(ct&&typeof ct==='object'?[ct]:[]);
          arr.forEach(x=>{
            if(!x)return;
            if(typeof x==='string'){if(x)think.feed(x)}
            else if(x.type==='thinking')setGenStatus(g,'thinking');
            else if(x.type==='tool_reference'&&x.url)addSource(g,x.url,x.title);
            else if(typeof x.text==='string'&&x.text)think.feed(x.text);
          });
        };
        const onMistral=j=>{
          if(!j||typeof j!=='object')return;
          if(j.type==='conversation.response.error'||j.type==='error'||j.error){
            const er=new Error(j.message||pickMsg(j.error||j)||'Ошибка API');
            er.raw=er.message;er.status=+(j.code||(j.error&&(j.error.code||j.error.status)))||0;throw er;
          }
          if(j.type==='tool.execution.started')setGenStatus(g,'searching');
          else if(j.type==='message.output.delta')feedMistral(j.content);
          else if(j.type==='conversation.response.done'){
            if(j.usage){uIn=j.usage.prompt_tokens||0;uOut=j.usage.completion_tokens||0;got=true}
          }else if(Array.isArray(j.outputs)){
            j.outputs.forEach(o=>{if(o&&o.type==='message.output')feedMistral(o.content)});
            if(j.usage){uIn=j.usage.prompt_tokens||0;uOut=j.usage.completion_tokens||0;got=true}
          }
        };
        if(/application\/json/i.test(res.headers.get('content-type')||''))onMistral(await res.json());
        else await sse(res,onMistral);
      }else if(p.type==='oai'){
        const msgs=W.map(m=>m.files.length
          ?{role:m.role,content:(m.text?[{type:'text',text:m.text}]:[]).concat(m.files.map(f=>f.kind==='pdf'
              ?{type:'file',file:{filename:f.name||'document.pdf',file_data:'data:application/pdf;base64,'+f.data}}
              :{type:'image_url',image_url:{url:'data:'+f.type+';base64,'+f.data}}))}
          :{role:m.role,content:m.text});
        const body={model:model,messages:(sysPrompt()?[{role:'system',content:sysPrompt()}]:[]).concat(msgs),stream:true};
        if(p.usage)body.stream_options={include_usage:true};
        if(p.id==='openrouter'&&/image/i.test(model))body.modalities=['image','text'];   // модели, которые умеют рисовать
        if(activeWm==='openrouter')body.tools=[{type:'openrouter:web_search'}];
        else if(activeWm==='openrouter-plugin')body.plugins=[{id:'web'}];
        else if(activeWm==='oai-search')body.web_search_options={};
        else if(activeWm==='deepseek')body.tools=[{type:'deepseek_web_search',name:'deepseek_web_search'},{type:'deepseek_read_url',name:'deepseek_read_url'}];
        else if(activeWm==='groq-browser')body.tools=[{type:'browser_search'}];
        const res=mg?await managedFetch('chat',model,JSON.stringify(body),signal)
          :await fetch(base+'/chat/completions',{method:'POST',signal:signal,
            headers:Object.assign({'Content-Type':'application/json'},c.key?{Authorization:'Bearer '+c.key}:{}),body:JSON.stringify(body)});
        if(!res.ok)throw await apiErr(res);
        const onChunk=j=>{
          if(j&&j.error){const er=new Error(pickMsg(j.error)||'Ошибка API');er.raw=er.message;er.status=+(j.error.code||j.error.status)||0;throw er}
          if(Array.isArray(j.citations))j.citations.forEach(ct=>{
            if(typeof ct==='string')addSource(g,ct,'');
            else if(ct&&ct.url)addSource(g,ct.url,ct.title);
          });
          const ch=j.choices&&j.choices[0];
          if(ch){
            const dl=ch.delta||ch.message||{};
            if(activeWm&&dl.tool_calls&&dl.tool_calls.length)setGenStatus(g,'searching');
            if(dl.reasoning_content||dl.reasoning)setGenStatus(g,'thinking');
            const t=Array.isArray(dl.content)?dl.content.map(x=>(x&&(!x.type||x.type==='text'||x.type==='output_text')&&x.text)||'').join(''):(typeof dl.content==='string'?dl.content:'');
            if(t)think.feed(t);
            (dl.annotations||(ch.message&&ch.message.annotations)||[]).forEach(a=>{
              const uc=a&&(a.url_citation||a);
              if(uc&&uc.url)addSource(g,uc.url,uc.title);
            });
            (dl.executed_tools||(ch.message&&ch.message.executed_tools)||[]).forEach(et=>{
              const resList=et&&et.search_results&&et.search_results.results;
              if(Array.isArray(resList))resList.forEach(sr=>{if(sr&&sr.url)addSource(g,sr.url,sr.title)});
            });
            (dl.images||[]).forEach(im=>{
              const u=im&&((im.image_url&&im.image_url.url)||im.url),mm=/^data:([^;,]+);base64,(.+)$/.exec(u||'');
              if(mm)addOutFile(g,mm[1],mm[2]);
            });
            if(ch.finish_reason==='content_filter')filtered=true;
          }
          if(j.usage&&j.usage.prompt_tokens!=null){uIn=j.usage.prompt_tokens;uOut=j.usage.completion_tokens||0;got=true}
        };
        if(/application\/json/i.test(res.headers.get('content-type')||''))onChunk(await res.json());   // сервис ответил без потока
        else await sse(res,onChunk);
      }else if(p.type==='anthropic'){
        const wh=W.map(m=>m.files.length
          ?{role:m.role,content:m.files.map(f=>f.kind==='pdf'
              ?{type:'document',source:{type:'base64',media_type:'application/pdf',data:f.data}}
              :{type:'image',source:{type:'base64',media_type:f.type,data:f.data}}).concat(m.text?[{type:'text',text:m.text}]:[])}
          :{role:m.role,content:m.text});
        const body={model:model,max_tokens:Math.max(256,+S.maxTokens||4096),messages:wh,stream:true};
        if(sysPrompt())body.system=sysPrompt();
        if(activeWm==='anthropic')body.tools=[{type:'web_search_20250305',name:'web_search',max_uses:5}];
        const res=mg?await managedFetch('chat',model,JSON.stringify(body),signal):await fetch(base+'/v1/messages',{method:'POST',signal:signal,
          headers:{'Content-Type':'application/json','x-api-key':c.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},body:JSON.stringify(body)});
        if(!res.ok)throw await apiErr(res);
        await sse(res,j=>{
          if(j.type==='content_block_start'&&j.content_block){
            const cb=j.content_block;
            if(cb.type==='server_tool_use'&&cb.name==='web_search')setGenStatus(g,'searching');
            else if(cb.type==='thinking')setGenStatus(g,'thinking');
            else if(cb.type==='web_search_tool_result'&&Array.isArray(cb.content)){
              cb.content.forEach(x=>{if(x&&x.url)addSource(g,x.url,x.title)});
            }
          }else if(j.type==='content_block_delta'&&j.delta){
            if(j.delta.type==='thinking_delta')setGenStatus(g,'thinking');
            else if(j.delta.type==='citations_delta'&&j.delta.citation&&j.delta.citation.url)addSource(g,j.delta.citation.url,j.delta.citation.title);
            else if(j.delta.text&&(!j.delta.type||j.delta.type==='text_delta'))think.feed(j.delta.text);
          }else if(j.type==='message_start'&&j.message&&j.message.usage){uIn=(j.message.usage.input_tokens||0)+(j.message.usage.cache_read_input_tokens||0);got=true}
          else if(j.type==='message_delta'&&j.usage){uOut=j.usage.output_tokens||uOut;got=true;if(j.delta&&j.delta.stop_reason==='refusal')filtered=true}
          else if(j.type==='error'){
            const er=new Error((j.error&&j.error.message)||'Ошибка API');er.raw=er.message;
            er.status=(j.error&&j.error.type==='overloaded_error')?529:(j.error&&j.error.type==='rate_limit_error')?429:0;
            throw er;
          }
        });
      }else{
        const body={contents:W.map(m=>({role:m.role==='assistant'?'model':'user',
            parts:m.files.map(f=>({inline_data:{mime_type:f.type,data:f.data}})).concat(m.files.length&&!m.text?[]:[{text:m.text}])})),
          generationConfig:{maxOutputTokens:Math.max(256,+S.maxTokens||4096)}};
        if(/image/i.test(model))body.generationConfig.responseModalities=['TEXT','IMAGE'];   // модели, которые умеют рисовать
        if(activeWm==='gemini')body.tools=[{googleSearch:{}}];
        if(sysPrompt())body.systemInstruction={parts:[{text:sysPrompt()}]};
        const res=mg?await managedFetch('chat',model,JSON.stringify(body),signal):await fetch(base+'/models/'+encodeURIComponent(model)+':streamGenerateContent?alt=sse&key='+encodeURIComponent(c.key),
          {method:'POST',signal:signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        if(!res.ok)throw await apiErr(res);
        await sse(res,j=>{
          if(j&&j.error){const er=new Error(pickMsg(j.error)||'Ошибка API');er.raw=er.message;er.status=+(j.error.code||j.error.status)||0;throw er}
          const cand=j.candidates&&j.candidates[0],parts=cand&&cand.content&&cand.content.parts;
          const gm=cand&&cand.groundingMetadata;
          if(gm&&gm.webSearchQueries&&gm.webSearchQueries.length)setGenStatus(g,'searching');
          if(parts)parts.forEach(x=>{
            if(x.thought){setGenStatus(g,'thinking');return}   // «мысли» модели не показываем, но сообщаем, что она думает
            if(x.text)think.feed(x.text);
            const d=x.inlineData||x.inline_data;
            if(d&&d.data)addOutFile(g,d.mimeType||d.mime_type,d.data);
          });
          if(gm&&Array.isArray(gm.groundingChunks)){
            gm.groundingChunks.forEach(ch=>{if(ch&&ch.web&&ch.web.uri)addSource(g,ch.web.uri,ch.web.title)});
          }
          if((j.promptFeedback&&j.promptFeedback.blockReason)||(cand&&/SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(cand.finishReason||'')))filtered=true;
          if(j.usageMetadata){uIn=j.usageMetadata.promptTokenCount||uIn;uOut=(j.usageMetadata.candidatesTokenCount||0)+(j.usageMetadata.thoughtsTokenCount||0);got=true}
        });
      }
      think.end();
    };

    try{
      await runProvider(wm);
      completed=true;
    }catch(e){
      /* OpenRouter: если модель не поддерживает инструмент openrouter:web_search, пробуем универсальный плагин web */
      if(!g.stopped&&wm==='openrouter'&&!msg.content&&!(msg.files&&msg.files.length)&&canWebFallback(e,g)){
        try{
          g.webMode='openrouter-plugin';
          uIn=0;uOut=0;got=false;filtered=false;
          await runProvider('openrouter-plugin');
          completed=true;
        }catch(e2){e=e2}
      }
      if(!completed){
        /* Если веб-поиск не прошёл — сразу отправляем обычный запрос, НЕ отключая поддержку поиска навсегда */
        if(!g.stopped&&wm&&wm!=='native'&&!msg.content&&!(msg.files&&msg.files.length)&&canWebFallback(e,g)){
          const wasPaid=g.webTier==='paid';
          g.webMode=null;g.webTier='';g.status='';
          if(cur===chat){
            const idx=chat.messages.indexOf(msg);
            const nEl=idx>=0?box.querySelector('.m.a[data-i="'+idx+'"] .b'):null;
            if(nEl)nEl.innerHTML=statusHtml(g);
          }
          uIn=0;uOut=0;got=false;filtered=false;
          await runProvider(null);
          if(!wasPaid)webCool.set(capKey(pid,model),Date.now()+5*60*1000);
          if(cur===chat){
            syncWebBtn();
            toast(wasPaid?'Веб-поиск не прошёл — отправлен обычный запрос':'Поиск в сети временно недоступен — ответ без интернета');
          }
          completed=true;
        }else throw e;
      }
    }
  }catch(e){
    if(g.stopped||(e&&e.name==='AbortError')){/* остановлено пользователем */}
    else g.err=e;
  }finally{
    g.uIn=uIn;g.uOut=uOut;g.got=got;
    if(completed&&!g.err&&!g.stopped&&!msg.content&&!(msg.files&&msg.files.length)){
      const er=new Error('empty');er.kind=filtered?'safety':'empty';g.err=er;   // пустой ответ — тоже ошибка, о которой надо сказать
    }
    if(completed&&!g.err&&g.kinds.length)capSet(pid,model,g.kinds,true);   // модель приняла файлы — запоминаем
    try{await Promise.all(g.saves)}catch(e){}
    g.streamDone=true;
    if(!g.done){
      save();
      // запрос закончился; если ответ ещё печатается — завершим, когда допечатается (кнопка «Стоп» всё это время активна)
      if(g.idx>=msg.content.length)finishGen(g);
      else paint();
    }
  }
}

/* ---------- model picker ---------- */
let popOpen=false;
function openPicker(){
  if(popOpen)return;popOpen=true;
  const a=avail();let h='';
  if(!a.length){
    h='<div class="pn2">Нет доступных моделей. Добавьте API ключ и отметьте галочками нужные модели в настройках.</div><button class="pi" data-go="set"><span>Открыть настройки</span></button>';
  }else{
    PROVIDERS.forEach(p=>{
      const ms=isAvail(p.id)?getModels(p.id):[];if(!ms.length)return;
      h+='<div class="pg">'+esc(provName(p.id))+'</div>';
      ms.forEach(m=>{
        const v=p.id+'|'+m,ws=webSpec(p.id,m),fo=!!(ws&&ws.tier==='auto'&&isWebFreeOff(p.id,m));
        const wHtml=(ws&&!fo)
          ?'<span class="pi-web '+(ws.tier==='auto'?'auto':'paid')+'" aria-label="'+(ws.tier==='auto'?'Автопоиск в сети':'Веб-поиск по кнопке')+'">'+ic('lang',15)+'</span>'
          :'<span class="pi-web off" aria-label="'+(fo?'В бесплатной версии поиск недоступен':'Без доступа в интернет')+'">'+ic('langoff',15)+'</span>';
        h+='<button class="pi'+(v===cur.model?' sel':'')+'" data-m="'+esc(v)+'" aria-selected="'+(v===cur.model)+'"><span>'+esc(m)+'</span><span class="pi-meta">'+wHtml+'</span></button>';
      });
    });
  }
  $('#pcard').innerHTML=h;$('#pop').classList.add('on');pushLayer(closePicker);
  if(isAvail('managed')&&Date.now()-managedSyncTs>30000){
    const before=JSON.stringify(S.providers.managed.models||[]);
    syncManaged().then(()=>{
      save();
      const after=JSON.stringify(S.providers.managed.models||[]);
      if(popOpen&&before!==after){closePicker();openPicker()}
    }).catch(()=>{});
  }
}
function closePicker(){if(!popOpen)return;popOpen=false;$('#pop').classList.remove('on');popLayer(closePicker)}
$('#btnModel').addEventListener('click',()=>popOpen?closePicker():openPicker());
$('#pop').addEventListener('click',e=>{
  if(e.target.id==='pop'){closePicker();return}
  const b=e.target.closest('[data-m]');
  if(b){const changed=cur.model!==b.dataset.m,hadPaid=paidWeb;cur.model=b.dataset.m;S.lastModel=cur.model;if(changed)paidWeb=false;save();closePicker();renderTop();if(changed&&hadPaid)toast('Веб-поиск сброшен для новой модели');hap();return}
  if(e.target.closest('[data-go]')){closePicker();openSettings()}
});

/* ---------- dialog ---------- */
function dialog(o){
  return new Promise(res=>{
    const d=$('#dlg');
    d.innerHTML='<div class="dcard"><h4>'+esc(o.title||'')+'</h4>'+(o.text?'<p>'+esc(o.text)+'</p>':'')+
      (o.input!=null?'<input id="dIn" value="'+esc(o.input)+'" autocomplete="off">':'')+
      '<div class="drow"><button class="btn" data-r="0">Отмена</button><button class="btn '+(o.danger?'dan':'pri')+'" data-r="1">'+esc(o.ok||'OK')+'</button></div></div>';
    d.classList.add('on');
    const done=v=>{d.classList.remove('on');d.innerHTML='';popLayer(cancel);res(v)};
    const cancel=()=>done(null);
    pushLayer(cancel);
    d.onclick=e=>{
      if(e.target===d)return done(null);
      const b=e.target.closest('[data-r]');if(!b)return;
      if(b.dataset.r==='0')return done(null);
      const i=$('#dIn');done(i?i.value.trim():true);
    };
    const i=$('#dIn');if(i){i.focus();i.select()}
  });
}

/* ---------- окно «Подключение API» ---------- */
let connOpen=false,connView='';
function closeConn(){
  if(!connOpen)return;connOpen=false;connView='';
  const d=$('#dlg');d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(connBack);
}
const connBack=()=>{if(connView==='help'||connView==='request'){openConn();return}if(hasSetup())closeConn()};
function openConn(view){
  const d=$('#dlg');
  connView=view||'';
  if(!connOpen){connOpen=true;if(hasSetup())pushLayer(connBack);try{inp.blur()}catch(e){}}
  if(!hasSetup()){
    if(connView==='help'||connView==='request'){if(layers.indexOf(connBack)<0)pushLayer(connBack)}
    else popLayer(connBack);
  }
  d.classList.remove('context');
  d.innerHTML=view==='help'
    ?'<div class="dcard cn"><h4 style="font-size:20px;font-weight:700;margin:0 0 12px">Как получить API-ключ?</h4>'+
       '<p class="cn-p" style="text-align:left;margin:0 0 6px">Вы можете использовать бесплатные и сторонние AI-провайдеры. Например:</p>'+
       '<div class="cn-prov"><span class="cn-logo">Gq</span><span>Groq</span><span class="cn-chip">Есть бесплатный тариф</span></div>'+
       '<div class="cn-prov"><span class="cn-logo">OR</span><span>OpenRouter</span><span class="cn-chip">Есть бесплатные модели</span></div>'+
       '<div class="cn-prov"><span style="width:34px;flex:none;display:grid;place-items:center;color:var(--muted)">'+ic('cloud',26)+'</span><span>Другие сторонние провайдеры</span></div>'+
       '<div class="cn-sep"></div>'+
       '<h4 style="font-size:18px;font-weight:700;margin:0">Всего 4 простых шага:</h4>'+
       '<ol class="cn-steps"><li>Выберите AI-провайдера, например Groq или OpenRouter.</li>'+
       '<li>Перейдите на его официальный сайт и зарегистрируйтесь.</li>'+
       '<li>Перейдите в раздел API Keys и создайте новый API-ключ.</li>'+
       '<li>Скопируйте ключ, вернитесь в приложение, добавьте его в настройках и выберите модель.</li></ol>'+
       '<p class="cn-note">Условия бесплатного использования зависят от провайдера и выбранной модели. Некоторые сервисы требуют пополнения баланса.</p>'+
       '<button class="btn pri cn-b" data-cn="back">Понятно</button></div>'
    :view==='request'
    ?'<div class="dcard fb" role="dialog" aria-modal="true">'+
       '<div class="fb-h"><h4>Заявка на получение кода</h4><button class="ib" data-cn="back" aria-label="Назад">'+ic('x',20)+'</button></div>'+
       '<p class="hint" style="margin:10px 2px 12px">Заявка придёт администратору с вашим профилем Telegram. Когда код будет готов, бот пришлёт его вам прямо в чат.</p>'+
       '<textarea class="fb-ta" id="cnReqText" maxlength="500" placeholder="Комментарий (необязательно): например, как вас зовут или какие модели нужны…"></textarea>'+
       '<div class="fb-meta"><span>Поле можно оставить пустым</span><span id="cnReqCnt">0 / 500</span></div>'+
       '<button class="btn pri cn-b" data-cn="sendreq">Отправить заявку</button>'+
       '<button class="cn-l" data-cn="back">Назад</button></div>'
    :'<div class="dcard cn"><div class="cn-h"><h4>Подключение API</h4><span class="cn-st">Не подключено</span></div>'+
       '<div class="cn-ic">'+ic('plug',30)+'</div>'+
       '<div class="cn-t">Для начала работы подключите API</div>'+
       '<div class="cn-have"><button class="btn pri cn-b" data-cn="have">У меня есть API-ключ</button><button class="cn-ibtn" data-cn="help" aria-label="Как получить API-ключ?">i</button></div>'+
       '<div class="cn-sep"></div>'+
       '<div class="cn-code"><input id="cnCode" class="cn-promo" placeholder="Промокод" autocomplete="off" autocapitalize="off" spellcheck="false">'+
       '<button class="btn cn-b" data-cn="redeem">Применить код</button></div>'+
       '<div class="cn-f">Подключение занимает всего несколько минут</div></div>';
  d.classList.add('on');
  const card=d.querySelector('.dcard');if(card)card.scrollTop=0;
  if(view==='request'){
    const ta=$('#cnReqText'),cnt=$('#cnReqCnt');
    if(ta&&cnt)ta.addEventListener('input',()=>{cnt.textContent=ta.value.length+' / 500'});
  }
  d.onclick=async e=>{
    if(e.target===d){if(connView==='help'||connView==='request')openConn();else if(hasSetup())closeConn();return}
    const b=e.target.closest('[data-cn]');if(!b)return;
    const a=b.dataset.cn;
    if(a==='have'){closeConn();openSettings();openManual(true)}
    else if(a==='help')openConn('help');
    else if(a==='reqcode')openConn('request');
    else if(a==='back')openConn();
    else if(a==='sendreq'){
      const ta=$('#cnReqText'),text=ta?ta.value.trim():'';
      b.disabled=true;b.textContent='Отправка…';
      const ok=await submitCodeRequest(text);
      if(ok){
        openConn();
        await notice({icon:'ok',title:'Заявка отправлена',text:'Администратор получил вашу заявку на код настройки. Когда код будет готов, бот пришлёт его вам прямо в чат Telegram.'});
      }else{
        b.disabled=false;b.textContent='Отправить заявку';
      }
    }
    else if(a==='redeem'){
      const ci=$('#cnCode'),v=ci?ci.value.trim():'';
      if(!v){infoBox('Вставьте код','Скопируйте код быстрой настройки или ссылку, которую вам прислали, и вставьте в поле.');return}
      b.disabled=true;
      try{if(await redeemCode(v)){closeConn();toast('Готово! API подключён')}else b.disabled=false}
      catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось применить код',noNav:true})}
    }
  };
}

/* ---------- drawer ---------- */
let dOpen=false;
function syncDrawerWal(){const b=$('#btnDrawerWal');if(!b)return;const c=S.providers.managed,show=!isAdmin&&(isAvail('managed')||(c.credits&&c.credits.enabled));b.hidden=!show;if(show)$('#drWalBal').textContent=fmtCr((c.credits&&c.credits.balance)||0)}
function openDrawer(){if(dOpen)return;dOpen=true;$('#q').value='';renderDrawer();syncDrawerWal();$('#drawer').classList.add('open');$('#scrim').classList.add('on');pushLayer(closeDrawer);inp.blur()}
function closeDrawer(){if(!dOpen)return;dOpen=false;$('#drawer').classList.remove('open');$('#scrim').classList.remove('on');popLayer(closeDrawer)}
$('#btnMenu').addEventListener('click',openDrawer);
$('#scrim').addEventListener('click',closeDrawer);
const grp=t=>{const d=new Date();d.setHours(0,0,0,0);const day=864e5;
  if(t>=d.getTime())return 'Сегодня';if(t>=d.getTime()-day)return 'Вчера';if(t>=d.getTime()-7*day)return 'Последние 7 дней';return 'Ранее'};
function renderDrawer(){
  const q=$('#q').value.trim().toLowerCase();
  const list=S.chats.filter(c=>!q||c.title.toLowerCase().indexOf(q)>=0||c.messages.some(m=>m.content.toLowerCase().indexOf(q)>=0)).sort((a,b)=>b.updated-a.updated);
  if(!list.length){$('#chatList').innerHTML='<div class="noc">'+(q?'Ничего не найдено':'Пока нет чатов')+'</div>';return}
  let h='',g='';
  list.forEach(c=>{
    const gg=grp(c.updated);if(gg!==g){g=gg;h+='<div class="gl">'+g+'</div>'}
    h+='<div class="ci'+(c===cur?' sel':'')+'" data-id="'+c.id+'"><span class="t">'+esc(c.title)+'</span><button class="ib" data-more aria-label="Меню">'+ic('dots',20)+'</button></div>';
  });
  $('#chatList').innerHTML=h;
}
$('#q').addEventListener('input',renderDrawer);
function startNew(){stopGen();closeDrawer();newChat();hap()}
$('#btnNew').addEventListener('click',startNew);
$('#btnNew2').addEventListener('click',startNew);
$('#chatList').addEventListener('click',async e=>{
  const it=e.target.closest('.ci');if(!it)return;
  const chat=S.chats.find(c=>c.id===it.dataset.id);if(!chat)return;
  if(e.target.closest('[data-more]')){
    const v=await menuSheet(chat,e.target.closest('[data-more]'));
    if(v==='ren'){const n=await dialog({title:'Переименовать чат',input:chat.title,ok:'Сохранить'});if(n){chat.title=n.slice(0,80);save();renderDrawer()}}
    else if(v==='del'){const ok=await dialog({title:'Удалить чат?',text:'«'+chat.title+'» будет удалён без возможности восстановления.',ok:'Удалить',danger:true});
      if(ok){fileDel(chatFileIds(chat));S.chats=S.chats.filter(c=>c!==chat);save();if(cur===chat){stopGen();newChat()}renderDrawer()}}
    return;
  }
  stopGen();
  cur=chat;errMsg='';closeDrawer();renderAll();stick=true;
});
function menuSheet(chat,anchor){
  return new Promise(res=>{
    const d=$('#dlg');
    d.innerHTML='<div class="dcard" style="padding:10px"><div class="pg" style="text-transform:none;letter-spacing:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(chat.title)+'</div>'+
      '<button class="pi" data-r="ren">'+ic('edit',18)+'<span style="flex:1;margin-left:10px">Переименовать</span></button>'+
      '<button class="pi" data-r="del" style="color:#ff8a8a">'+ic('trash',18)+'<span style="flex:1;margin-left:10px">Удалить</span></button></div>';
    d.classList.add('context');
    d.classList.add('on');
    positionContextMenu(anchor);
    const done=v=>{d.classList.remove('on','context');d.innerHTML='';popLayer(cancel);res(v)};
    const cancel=()=>done(null);pushLayer(cancel);
    d.onclick=e=>{if(e.target===d)return done(null);const b=e.target.closest('[data-r]');if(b)done(b.dataset.r)};
  });
}
$('#btnSettings').addEventListener('click',()=>{closeDrawer();openSettings()});
$('#btnDrawerWal').addEventListener('click',()=>{closeDrawer();openWallet()});

