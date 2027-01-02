'use strict';
/* ---------- что умеет модель: фото и PDF ----------
   Значения: true — умеет, false — не умеет, null — неизвестно (пробуем и смотрим на ответ).
   Сначала смотрим на то, что приложение выяснило само (S.caps), затем на название модели. */
const NOVIS_RE=/(gpt-3\.5|gpt-4(-0\d{3}|-32k|-base)?$|o1-mini|o1-preview|text-davinci|babbage|embedding|whisper|tts|dall-e|moderation|claude-(2|instant)|deepseek-(chat|reasoner|coder|v[23]|r1)|mixtral|codestral|llama-?3(\.[013])?-(?!.*vision)|llama3-|llama-2|gemma-?[12]\b|grok-3|grok-code)/i;
const VIS_RE=/(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-5|gpt-4-turbo|gpt-4-vision|chatgpt-4o|(^|[\/:-])o1($|[^-])|(^|[\/:-])o3|(^|[\/:-])o4|claude|gemini|gemma-?3|deepseek-vl|pixtral|llava|vision|[-_]vl([-_\d.]|$)|qwen.*vl|internvl|minicpm-v|llama-?4|llama-3\.2-(11|90)b|grok-(4|2-vision|vision)|mistral-(medium|small)|mistral-large-(2512|3)|molmo|nova-(lite|pro|premier)|glm-4\.?\dv|kimi-vl|phi-4-multimodal)/i;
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
/* Проверка перед отправкой: фото (медиа) требуют vision-модели; PDF и документы конвертируются в текст автоматически, если модель не поддерживает PDF */
async function mediaCheck(pid,model,atts){
  const caps=capsFor(pid,model);
  const kinds=[];(atts||[]).forEach(a=>{const k=kindOf(a);if(k==='image'&&kinds.indexOf(k)<0)kinds.push(k)});
  const bad=kinds.filter(k=>caps.img===false);
  if(!bad.length)return {};
  const act=await unsupportedDialog(bad,pid,model);
  if(act==='model'){openPicker();return 'stop'}
  if(act==='text')return {noMedia:true};
  if(act==='force')return {force:true};
  return 'stop';
}

/* ---------- веб-поиск в интернете ----------
   По умолчанию поиск выключен для всех моделей (кроме изначально поисковых :online / sonar / compound).
   Включается и выключается отдельной кнопкой прямо в списке выбора моделей и сохраняется по каждой модели в S.webOn. */
function clearWebCaps(pid){
  const pref=pid+'|';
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
/* Встроенные платные search-инструменты отдельных AI-провайдеров отключены:
   весь веб-поиск работает через единый поисковый шлюз Worker (Exa / Tavily / Brave / Serper). */
let activeTool='';   // '' | 'doc' | 'img' | 'web'
function webSpec(){return null}
function isWebOn(){return activeTool==='web'}
function setWebOn(){}
function syncWebBtn(){
  const el=$('#inp');if(!el)return;
  if(activeTool==='doc')el.placeholder='Опишите документ (заявление, договор, .docx / .pdf)…';
  else if(activeTool==='img')el.placeholder='Опишите изображение для генерации…';
  else if(activeTool==='web')el.placeholder='Спроси — найду в интернете…';
  else el.placeholder='Спроси что угодно…';
  document.querySelectorAll('#chatTools .ct-btn').forEach(b=>{
    const on=b.dataset.tool===activeTool;
    b.classList.toggle('on',on);
    b.setAttribute('aria-pressed',String(on));
  });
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
/* Структурированная карточка веб-поиска (погода / финансы / расписание / товар / место) */
let _justRevealWidgetMsg=null;
function hasWidget(m){return !!(m&&m.widget&&window.WidgetRenderer&&WidgetRenderer.isValidWidget(m.widget))}
function widgetHtml(m,animate){
  const anim=!!(animate||(m&&_justRevealWidgetMsg===m));
  if(m&&_justRevealWidgetMsg===m)_justRevealWidgetMsg=null;
  return WidgetRenderer.render(m.widget,{includeSources:false,animate:anim});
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
box.addEventListener('scroll',()=>{stick=box.scrollHeight-box.scrollTop-box.clientHeight<90},{passive:true});
const scrollDown=f=>{if(f||stick)box.scrollTop=box.scrollHeight};
/* Пока идёт ответ, отправленное сообщение закреплено у верхнего края. Закрепление держится, пока пользователь сам не прокрутил чат,
   и переустанавливается при любом изменении размеров (закрылась клавиатура, изменилась высота поля ввода и т.п.) */
let anchored=false,keepSpaceChat=null;
function updateSendSpace(){
  const sp=box.querySelector('.send-space');
  if(!sp)return;
  const users=box.querySelectorAll('.m.u'),lu=users[users.length-1];
  if(!lu){sp.style.height='0px';return}
  const off=16+(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topH'))||0);
  const padBot=parseFloat(getComputedStyle(box).paddingBottom)||0;
  const pairH=sp.getBoundingClientRect().top-lu.getBoundingClientRect().top;
  const need=Math.max(0,Math.ceil(box.clientHeight-off-padBot-pairH));
  const h=need+'px';
  if(sp.style.height!==h)sp.style.height=h;
}
function anchorLast(){
  updateSendSpace();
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
  const ro=new ResizeObserver(()=>{
    if(busy&&anchored)anchorLast();
    else if(keepSpaceChat===cur)updateSendSpace();
  });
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
  const proj=(c&&c.projectId&&typeof getProject==='function')?getProject(c.projectId):null;

  if(!c.messages.length&&!errMsg){
    box.innerHTML='<div class="empty"><div class="empty-in">'+
      '<div class="empty-t">Чем могу помочь?</div>'+
      (proj&&proj.instructions?'<div class="chat-proj-hint">Инструкции проекта активны</div>':'')+
    '</div></div>';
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

    const waitHtml=(busy&&last&&G&&G.msg===m)?statusHtml(G):'<div class="gstat"><span>Думаю</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
    return '<div class="m a" data-i="'+i+'"><div class="b">'+(hasWidget(m)?widgetHtml(m):(m.content?md(m.content):((m.files&&m.files.length)?'':waitHtml)))+'</div>'+filesHtml(m)+(busy&&last?'':sourcesHtml(m))+act+'</div>';
  }).join('')+((busy||keepSpaceChat===c)?'<div class="send-space"></div>':'');

  hydrateAtts();
  if(busy||keepSpaceChat===c){
    anchorLast();
  }else{
    if(stick)scrollDown(true);
  }
}
/* ---------- печать ответа и жизненный цикл генерации ----------
   busy остаётся true, пока ответ не получен И не допечатан на экране —
   всё это время кнопка работает как «Стоп», а нажатие полностью прекращает и запрос, и печать. */
let G=null;   // текущая генерация

let _justRevealImgId='';
function statusHtml(g){
  if(g&&g.status==='converting')return '<div class="gstat"><span class="gstat-ic no-spin">'+ic('file',16)+'</span><span>Конвертирую файл в текст</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  if(g&&g.status==='docgen')return '<div class="gstat"><span class="gstat-ic no-spin">'+ic('file',16)+'</span><span>Создаю документ</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  if(g&&g.status==='imggen')return '<div class="img-paint-card" role="status" aria-live="polite">'+
    '<div class="img-paint-glow"></div>'+
    '<div class="img-paint-sweep"></div>'+
    '<div class="img-paint-strokes"><span></span><span></span><span></span></div>'+
    '<div class="img-paint-lbl">'+ic('img',16)+'<span>'+(g.imgEditMode?'Перерисовываю изображение':'Рисую изображение')+'</span><span class="dots sm"><i></i><i></i><i></i></span></div>'+
  '</div>';
  if(g&&g.status==='retrying')return '<div class="gstat"><span>Переподключаюсь</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  if(g&&g.status==='searching')return '<div class="gstat"><span class="gstat-ic">'+ic('lang',16)+'</span><span>Ищу в интернете</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  if(g&&g.status==='thinking')return '<div class="gstat"><span>Размышляю</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
  return '<div class="gstat"><span>Думаю</span><span class="dots sm"><i></i><i></i><i></i></span></div>';
}
function setGenStatus(g,st){
  if(G!==g||g.msg.content||g.status===st)return;
  g.status=st;
  if(st==='imggen'&&!g.imgAnimStart)g.imgAnimStart=Date.now();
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
  const fastAndroid=typeof IS_ANDROID!=='undefined'&&IS_ANDROID;

  function step(){
    if(G!==g){g.painting=false;return}
    const m=g.msg;
    const i=g.chat.messages.indexOf(m);
    const n=(cur===g.chat&&i>=0)?box.querySelector('.m.a[data-i="'+i+'"] .b'):null;
    const now=(window.performance&&performance.now)?performance.now():Date.now();

    if(n&&hasWidget(m)){
      // карточка выводится сразу целиком, без посимвольной печати
      n.innerHTML=widgetHtml(m,true);
      g.idx=m.content.length;g.tail=null;
      updateSendSpace();
    }else if(n){
      let p=g.idx,len=m.content.length;
      const steps=fastAndroid?6:1;
      for(let s=0;s<steps&&p<len;s++){
        while(p<len&&/\s/.test(m.content[p]))p++;
        while(p<len&&!/\s/.test(m.content[p]))p++;
        while(p<len&&/\s/.test(m.content[p]))p++;
      }
      g.idx=p;

      if(!m.content){
        n.innerHTML=statusHtml(g);
      }else{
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
          if(!fastAndroid)g.lockedWords=animWords(tmp,g.lockedWords,g,now);
          const frag=document.createDocumentFragment();
          while(tmp.firstChild)frag.appendChild(tmp.firstChild);
          n.insertBefore(frag,g.tail);
          g.lockedPos=safe;
        }
        const tailText=slice.slice(g.lockedPos);
        g.tail.innerHTML=tailText?md(tailText):'';
        if(!fastAndroid)g.words=tailText?animWords(g.tail,g.lockedWords,g,now):g.lockedWords;
      }
      if(!fastAndroid||g.idx>=m.content.length||!g._lastSpTs||now-g._lastSpTs>=150){
        g._lastSpTs=now;
        updateSendSpace();
      }
    }else{
      g.idx=m.content.length;   // чат не на экране — печатать нечего
    }

    if(g.idx<m.content.length){
      g.paintT=setTimeout(()=>requestAnimationFrame(step),fastAndroid?48:30);
    }else{
      g.painting=false;
      if(g.streamDone)finishGen(g);
    }
  }

  requestAnimationFrame(step);
}

/* Фоновое извлечение устойчивых фактов и сжатие длинного диалога (не блокирует UI) */
function scheduleMemoryExtract(chat,userText,assistantText,isByok){
  if(!tg||!tg.initData||!chat||!userText)return;
  if(typeof MEM==='object'&&MEM.loaded&&MEM.settings&&MEM.settings.auto_remember===false)return;
  if(typeof clientMayContainFact==='function'&&!clientMayContainFact(userText))return;
  setTimeout(()=>{
    cloudJson('POST','/memory/extract',{
      chat_id:String(chat.id||''),
      user_text:String(userText||'').slice(0,2000),
      assistant_text:String(assistantText||'').slice(0,700),
      is_byok:!!isByok
    }).then(r=>{
      if(r&&Array.isArray(r.saved)&&r.saved.length&&typeof MEM==='object'){
        const existing=Array.isArray(MEM.facts)?MEM.facts.slice():[];
        r.saved.forEach(sf=>{
          if(!sf||!sf.id)return;
          const idx=existing.findIndex(x=>String(x.id)===String(sf.id));
          if(idx>=0)existing[idx]=sf;
          else existing.unshift(sf);
        });
        MEM.facts=existing;
        MEM.count=existing.length;
        MEM.ts=0;
        if(typeof updMemBadge==='function')updMemBadge();
      }
    }).catch(()=>{});
  },200);
}
const _sumInFlight=new Set();
async function callByokSummarizeDetailed(cand,sysMsg,userMsg,maxTokens){
  if(!cand||!cand.pid||!cand.model)return null;
  const pr=PROV[cand.pid],cfg=S.providers&&S.providers[cand.pid];
  if(!pr||!cfg||!cfg.key||pr.audioOnly||pr.searchOnly)return null;
  const bUrl=(cfg.base||pr.base||'').replace(/\/+$/,'');
  if(!bUrl)return null;
  const maxOut=Math.max(120,Math.min(Number(maxTokens)||320,600));
  const ctrl=new AbortController();
  const tm=setTimeout(()=>{try{ctrl.abort()}catch(e){}},8000);
  const CE=window.ContextEngine;
  const estIn=()=>CE?CE.estimateTextTokens(sysMsg+'\n'+userMsg):Math.ceil((sysMsg.length+userMsg.length)/3);
  const estOut=t=>CE?CE.estimateTextTokens(t):Math.ceil(String(t||'').length/3);
  try{
    if(pr.type==='oai'){
      const r=await fetch(bUrl+'/chat/completions',{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key},
        body:JSON.stringify({model:cand.model,temperature:0.1,max_tokens:maxOut,messages:[{role:'system',content:sysMsg},{role:'user',content:userMsg}]})
      });
      if(!r.ok)return null;
      const j=await r.json();
      const text=String((j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||'').trim();
      if(!text)return null;
      const u=j.usage||{};
      return {
        text:text,
        promptTokens:Math.max(0,Math.round(Number(u.prompt_tokens)||estIn())),
        completionTokens:Math.max(0,Math.round(Number(u.completion_tokens)||estOut(text))),
        model:cand.model,
        provider:cand.pid
      };
    }
    if(pr.type==='gemini'){
      const genCfg={temperature:0.1,maxOutputTokens:maxOut};
      if(/gemini-2\.5|gemini-3/i.test(cand.model))genCfg.thinkingConfig={thinkingBudget:0};
      const r=await fetch(bUrl+'/models/'+encodeURIComponent(cand.model)+':generateContent?key='+encodeURIComponent(cfg.key),{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({systemInstruction:{parts:[{text:sysMsg}]},contents:[{role:'user',parts:[{text:userMsg}]}],generationConfig:genCfg})
      });
      if(!r.ok)return null;
      const j=await r.json();
      const pts=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts)||[];
      const text=pts.filter(x=>x&&x.text&&!x.thought).map(x=>x.text).join(' ').trim();
      if(!text)return null;
      const u=j.usageMetadata||{};
      return {
        text:text,
        promptTokens:Math.max(0,Math.round(Number(u.promptTokenCount)||estIn())),
        completionTokens:Math.max(0,Math.round(Number(u.candidatesTokenCount)||estOut(text))),
        model:cand.model,
        provider:cand.pid
      };
    }
    if(pr.type==='anthropic'){
      const r=await fetch(bUrl+'/v1/messages',{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json','x-api-key':cfg.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
        body:JSON.stringify({model:cand.model,max_tokens:maxOut,system:sysMsg,messages:[{role:'user',content:userMsg}]})
      });
      if(!r.ok)return null;
      const j=await r.json();
      const text=String((j.content&&j.content[0]&&j.content[0].text)||'').trim();
      if(!text)return null;
      const u=j.usage||{};
      return {
        text:text,
        promptTokens:Math.max(0,Math.round(Number(u.input_tokens)||estIn())),
        completionTokens:Math.max(0,Math.round(Number(u.output_tokens)||estOut(text))),
        model:cand.model,
        provider:cand.pid
      };
    }
  }catch(e){}
  finally{clearTimeout(tm)}
  return null;
}
async function callByokSummarize(cand,sysMsg,userMsg){
  const res=await callByokSummarizeDetailed(cand,sysMsg,userMsg,320);
  return res?res.text:'';
}
function scheduleChatSummarize(chat,isByok,activeModelSpec){
  if(!chat||!Array.isArray(chat.messages))return;
  const cid=String(chat.id||'');
  if(!cid||_sumInFlight.has(cid))return;
  const CE=window.ContextEngine;
  const chk=CE?CE.shouldTriggerSummary(chat):{needed:false};
  if(!chk.needed)return;
  const msgs=chat.messages.filter(m=>m&&(m.content||(m.files&&m.files.length)||m.docRef||m.docData));
  const sliceToSum=msgs.slice(chk.prevCovered,chk.targetCovered).map(m=>({
    role:m.role==='assistant'?'assistant':'user',
    content:(CE?CE.messageToHistoryText(m,{maxLen:900,compactJson:true}):String(m.content||'').slice(0,900))
  })).filter(m=>m.content);
  if(!sliceToSum.length)return;
  const prevSum=String(chat.summary||'');
  const targetCovered=chk.targetCovered;
  const pick=CE?CE.pickBackgroundSummaryModel(activeModelSpec||chat.model||''):{byokCandidate:null,preferredCloudModels:[]};
  _sumInFlight.add(cid);
  setTimeout(async()=>{
    try{
      let newSum='',sumModel='local',sumEngine='local';
      if(isByok){
        if(pick.byokCandidate){
          const sysMsg='Сожми историю диалога в очень краткое, фактическое резюме на русском языке (до 900 символов). Сохрани ключевые факты, цели пользователя, принятые решения, названия/ID документов и открытые вопросы. Без воды и вступлений.';
          const transcript=(prevSum?('Предыдущее резюме:\n'+prevSum.slice(0,600)+'\n\nНовые сообщения:\n'):'')+
            sliceToSum.map(m=>(m.role==='assistant'?'Ассистент: ':'Пользователь: ')+m.content).join('\n').slice(0,4500);
          const byokSum=await callByokSummarize(pick.byokCandidate,sysMsg,transcript);
          if(byokSum&&byokSum.length>=20){
            newSum=byokSum.replace(/\s+/g,' ').trim().slice(0,1200);
            sumModel=pick.byokCandidate.model;
            sumEngine='byok';
          }
        }
        if(!newSum&&typeof clientSummarizeLocal==='function'){
          newSum=clientSummarizeLocal(sliceToSum,prevSum,1200);
          sumModel='local';sumEngine='local';
        }
        if(newSum&&tg&&tg.initData){
          cloudJson('PUT','/memory/summary/'+encodeURIComponent(cid),{summary:newSum,covered_count:targetCovered}).catch(()=>{});
        }
      }else if(tg&&tg.initData){
        const r=await cloudJson('POST','/memory/summarize',{
          chat_id:cid,
          prev_summary:prevSum,
          covered_count:targetCovered,
          messages:sliceToSum,
          exclude_model:String(activeModelSpec||''),
          preferred_models:pick.preferredCloudModels||[],
          is_byok:false
        });
        if(r&&r.ok&&r.summary){
          newSum=r.summary;
          sumModel=r.model||'cloud';
          sumEngine=r.engine||'cloud';
        }
      }
      if(newSum){
        // Не перезаписываем, если пользователь откатил чат назад во время фоновой суммаризации
        const curMsgsLen=chat.messages.filter(m=>m&&(m.content||(m.files&&m.files.length)||m.docRef||m.docData)).length;
        if(curMsgsLen>=targetCovered){
          chat.summary=newSum;
          chat.summaryCovered=targetCovered;
          saveLocalOnly();
          if(CE)CE.logContextMetrics('background_summary',{
            chat_id:cid,
            reason:chk.reason,
            active_tokens:chk.activeTokens,
            active_msgs:chk.activeMsgs,
            covered:targetCovered,
            model:sumModel,
            engine:sumEngine,
            summary_chars:newSum.length
          });
        }
      }
    }catch(e){}
    finally{_sumInFlight.delete(cid)}
  },350);
}

/* Завершает генерацию (один раз): учёт токенов, сохранение, кнопки под ответом, окно с ошибкой */
function finishGen(g){
  if(g.done)return;
  g.done=true;
  const chat=g.chat,msg=g.msg,hasFiles=!!(msg.files&&msg.files.length||msg.docRef);
  const CE=window.ContextEngine;

  if(!g.got){
    g.uIn=(g.ctxStats&&g.ctxStats.builtEstTokens)||est(g.hist);
    g.uOut=CE?CE.estimateTextTokens(msg.content||''):Math.ceil(msg.content.length/2.5);
  }
  const hasTurnData=!!(msg.content||hasFiles);
  if((g.uIn||g.uOut)&&!(g.err&&!g.got&&!hasTurnData))addUsage(g.pid,g.model,g.uIn,g.uOut);   // запрос, который не дошёл, токены не тратит

  if((g.uIn||g.uOut||g.uCacheRead)&&hasTurnData&&!(g.err&&!g.got)){
    const estIn=(g.ctxStats&&g.ctxStats.builtEstTokens)||g.uIn||0;
    const savedEst=(g.ctxStats&&g.ctxStats.savedEstTokens)||0;
    const cachedTok=Math.max(0,Math.round(Number(g.uCacheRead)||0));
    msg.usage={
      prompt_tokens:Math.max(0,Math.round(Number(g.uIn)||0)),
      completion_tokens:Math.max(0,Math.round(Number(g.uOut)||0)),
      total_tokens:Math.max(0,Math.round((Number(g.uIn)||0)+(Number(g.uOut)||0))),
      cached_tokens:cachedTok,
      estimated_prompt_tokens:Math.max(0,Math.round(estIn)),
      saved_tokens:Math.max(0,Math.round(savedEst)),
      source:g.got?'api':'estimated'
    };
    const ts=chat.tokenStats||(chat.tokenStats={prompt:0,completion:0,cached:0,saved_est:0,turns:0});
    ts.prompt+=msg.usage.prompt_tokens;
    ts.completion+=msg.usage.completion_tokens;
    ts.cached+=msg.usage.cached_tokens;
    ts.saved_est+=msg.usage.saved_tokens;
    ts.turns+=1;
    if(CE)CE.logContextMetrics('post_response',{
      model:g.model,
      source:msg.usage.source,
      prompt_tokens:msg.usage.prompt_tokens,
      est_prompt_tokens:msg.usage.estimated_prompt_tokens,
      completion_tokens:msg.usage.completion_tokens,
      cached_tokens:msg.usage.cached_tokens,
      saved_est_tokens:msg.usage.saved_tokens,
      cache_bp:!!(g.ctxStats&&g.ctxStats.cacheControlEnabled)
    });
  }

  let removed=false;
  if(!msg.content&&!hasFiles){
    const k=chat.messages.indexOf(msg);
    if(k>=0){chat.messages.splice(k,1);removed=true}
  }
  const failed=!!(g.err&&!g.stopped);

  if(G===g){G=null;busy=false;abortC=null}
  chat.updated=Date.now();save();
  if(typeof renderDrawer==='function')renderDrawer();
  if(chat.messages.length&&typeof syncPushChat==='function')syncPushChat(chat);
  if(g.pid==='managed'){WAL.ts=0;FIN.ts.stats=0;FIN.ts.users=0;setTimeout(()=>{loadWallet(true).catch(()=>{})},450)}

  if(!failed&&!g.stopped&&!removed&&!(g.opts&&g.opts.voice)&&g.lastUserText){
    const isByok=!(g.pid==='managed'||isAdminServerProv(g.pid));
    scheduleMemoryExtract(chat,g.lastUserText,msg.content||'',isByok);
    scheduleChatSummarize(chat,isByok,(g.proxyProv||g.pid)+'|'+g.model);
    if(chat&&chat.projectId&&typeof scheduleProjectSummarize==='function'){
      scheduleProjectSummarize(chat.projectId,chat,isByok,(g.proxyProv||g.pid)+'|'+g.model,{userText:g.lastUserText,assistantText:msg.content||''});
    }
  }

  if(cur!==chat)return;
  renderTop();
  updateComposer();
  if(removed||hasFiles||(g.opts&&g.opts.voice))renderMsgs();
  else{
    const last=box.querySelector('.m.a[data-i="'+(chat.messages.length-1)+'"]');
    if(last&&!last.querySelector('.act'))last.insertAdjacentHTML('beforeend',sourcesHtml(msg)+actHtml(msg,true));
    updateSendSpace();
  }
  if(failed&&!(g.opts&&g.opts.voice))showGenError(g);
  if(g.opts&&typeof g.opts.onDone==='function'){try{g.opts.onDone(g)}catch(e){}}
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
  if(Number(cur.summaryCovered)>index){
    cur.summary='';
    cur.summaryCovered=0;
  }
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

  const opj=e.target.closest('[data-open-proj]');
  if(opj&&typeof openProjectPage==='function'){openProjectPage(opj.dataset.openProj);return}

  const fb=e.target.closest('[data-file]');
  if(fb){openFileSheet(fb.dataset.file,fb);return}

  const ddl=e.target.closest('[data-docdl]');
  if(ddl){
    e.stopPropagation();
    const row=ddl.closest('.m');
    const mi=row?+row.dataset.i:-1;
    const m=mi>=0&&cur&&cur.messages[mi];
    if(m){
      const docFile=(m.files||[]).find(f=>kindOf(f)!=='image');
      if((m.docRef||m.docData)&&window.DocGen&&typeof loadMsgDocData==='function'){
        loadMsgDocData(m).then(docObj=>{
          if(docObj){
            try{
              const out=DocGen.generateDocFile(docObj,'docx');
              if(out&&out.blob)saveFlow(out.blob,out.name,ddl);
              hap();
            }catch(err){toast('Не удалось скачать документ')}
          }else if(docFile){
            downloadAtt(docFile,ddl);
            hap();
          }else{
            toast('Документ недоступен на этом устройстве');
          }
        }).catch(()=>{toast('Не удалось скачать документ')});
      }else if(docFile){
        downloadAtt(docFile,ddl);
        hap();
      }
    }
    return;
  }

  const dop=e.target.closest('[data-docopen]');
  if(dop){
    const row=dop.closest('.m');
    const mi=row?+row.dataset.i:-1;
    if(mi>=0&&typeof openDocViewer==='function')openDocViewer(mi);
    return;
  }

  const ie=e.target.closest('[data-imgedit]');
  if(ie){
    e.stopPropagation();
    const row=ie.closest('.m');
    const mi=row?+row.dataset.i:-1;
    const wrap=ie.closest('.aimg-wrap');
    const imgEl=wrap?wrap.querySelector('img[data-att]'):null;
    if(mi>=0&&ie.dataset.imgedit)openImgEditor(mi,ie.dataset.imgedit,imgEl);
    return;
  }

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
    const cm=cur.messages[i];copyText(hasWidget(cm)?WidgetRenderer.toCopyText(cm.widget,cm.content):cm.content);
  }
  else if(a==='dl'){
    answerDownload(+b.closest('.m').dataset.i,b);
  }
  else if(a==='regen'||a==='retry'){
    generate();
  }
});

function canShowChatTools(){
  if(typeof isAdmin!=='undefined'&&isAdmin)return true;
  const t=typeof getActiveTier==='function'?getActiveTier():'basic';
  return t==='pro'||t==='ultra'||t==='infinity';
}
let _ctShown=false,_ctChatId=null;
function updateComposer(){
  const has=$('#inp').value.trim().length>0||pending.length>0;
  const s=$('#btnSend');
  s.innerHTML=busy?ic('stop',22):ic('up',22);
  s.disabled=!has&&!busy;
  const bar=$('#chatTools');
  if(bar){
    const allowTools=canShowChatTools();
    if(!allowTools&&activeTool){activeTool='';if(typeof syncWebBtn==='function')syncWebBtn();}
    const showTools=allowTools&&cur.messages.length===0&&!busy;
    const cid=cur&&cur.id;
    const replay=showTools&&(!_ctShown||_ctChatId!==cid);
    bar.classList.toggle('hide',!showTools);
    if(replay){
      bar.classList.remove('enter');
      void bar.offsetWidth;
      bar.classList.add('enter');
    }else if(!showTools){
      bar.classList.remove('enter');
    }
    _ctShown=showTools;
    _ctChatId=cid;
  }
}
function syncTopTier(){}
function renderTop(){
  $('#modelName').textContent=modelLabel(cur.model);
  syncWebBtn();
  const pBtn=$('#topProjBtn');
  if(pBtn){
    const proj=(cur&&cur.projectId&&typeof getProject==='function')?getProject(cur.projectId):null;
    if(proj){
      const bg=(typeof hexAlpha==='function')?hexAlpha(proj.color,0.18):'rgba(59,130,246,.16)';
      pBtn.innerHTML='<span class="cp-ic" style="background:'+bg+';color:'+esc(proj.color)+'">'+ic(proj.icon||'folder',13)+'</span><span class="cp-n">'+esc(proj.name)+'</span>';
      pBtn.dataset.openProj=proj.id;
      pBtn.hidden=false;
    }else{
      pBtn.hidden=true;
      pBtn.removeAttribute('data-open-proj');
    }
  }
}
if($('#topProjBtn'))$('#topProjBtn').addEventListener('click',function(){
  if(this.dataset.openProj&&typeof openProjectPage==='function')openProjectPage(this.dataset.openProj);
});
function renderAll(){renderTop();renderMsgs();updateComposer()}

/* ---------- static icons ---------- */
$('#btnMenu').innerHTML=ic('menu',22);
$('#pchev').innerHTML=ic('chev',15);
$('#btnAttach').innerHTML=ic('plus',26);
$('#btnMic').innerHTML=ic('mic',22);
$('#sIc').innerHTML=ic('search',17);
if($('#qClear'))$('#qClear').innerHTML=ic('x',15);
$('#btnNew2').innerHTML=ic('chatBubble',18)+'<span>New</span>';
$('#gIc').innerHTML=ic('set',20);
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
  const bar=$('#chatTools');if(!bar)return;
  const defs={doc:['file','Создать документ'],img:['img','Сгенерировать изображение'],web:['lang','Найти в интернете']};
  bar.querySelectorAll('.ct-btn').forEach(b=>{
    const d=defs[b.dataset.tool];
    if(d)b.innerHTML='<span class="ct-ic">'+ic(d[0],18)+'</span><span>'+d[1]+'</span>';
  });
  bar.addEventListener('click',e=>{
    const b=e.target.closest('.ct-btn');if(!b||busy)return;
    const t=b.dataset.tool||'';
    activeTool=(activeTool===t)?'':t;
    syncWebBtn();
    hap('light');
    if(activeTool)inp.focus();
  });
})();
const user=tg&&tg.initDataUnsafe&&tg.initDataUnsafe.user;
const _userDisplayName=user?([user.first_name,user.last_name].filter(Boolean).join(' ')||user.username||'Гость'):'Гость';
if($('#pname'))$('#pname').textContent=_userDisplayName;
if($('#av'))$('#av').textContent=(_userDisplayName[0]||'A').toUpperCase();
/* Фото профиля Telegram; пока не загрузилось (или если скрыто в настройках приватности) остаётся буква */
if(user&&user.photo_url){
  const im=new Image();
  im.alt='';im.referrerPolicy='no-referrer';
  im.onload=()=>{const av=$('#av');if(av){av.textContent='';av.appendChild(im)}};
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

/* ---------- вложения: логика хранения, парсинга и конвертации PDF вынесена в js/files.js ---------- */
async function addFiles(list){
  const rej=[],warn=[];
  for(const f of Array.from(list)){
    const nm=f.name||'файл';
    if(pending.length>=LIM.files){rej.push({name:nm,why:'count'});continue}
    const slot={id:uid(),name:nm,state:'up',kind:'file',type:'',size:f.size||0};
    pending.push(slot);renderAtts();
    try{
      let r=await prepareFile(f);
      if(pending.indexOf(slot)<0)continue;                      // пользователь убрал файл, пока он обрабатывался
      if(r.kind!=='text'){
        const used=pending.reduce((s,a)=>s+(a!==slot&&a.state==='ok'&&a.kind!=='text'?a.size:0),0);
        if(used+r.size>LIM.total){
          const fit=r.kind==='image'?await recompressImageToBudget(r,LIM.total-used):null;
          if(fit)r=fit;
          else throw new Rej('total');
        }
      }
      Object.assign(slot,{kind:r.kind,type:r.type,blob:r.blob,textBlob:r.textBlob||null,size:r.size,textSize:r.textSize||0,w:r.w,h:r.h,from:r.from,state:'ok'});
      if(r.warn)warn.push({name:nm,msg:r.warn});
      await fileSave(slot.id,r.blob);
      if(r.textBlob)await fileSave(txtKey(slot.id),r.textBlob);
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
  const docMeta=(m&&m.docRef&&typeof m.docRef==='object')?m.docRef:(m&&m.docData&&typeof m.docData==='object'?m.docData:null);
  if((!m.files||!m.files.length)&&!docMeta)return '';
  const hasGenDoc=!!docMeta;
  let docSqHtml='';
  if(hasGenDoc){
    const docFile=(m.files||[]).find(f=>kindOf(f)!=='image');
    const title=(docMeta.title||(docFile&&docFile.name)||'Документ').trim();
    const docSize=Number(docMeta.size)||(docFile&&Number(docFile.size))||0;
    const sub=docMeta.subtitle
      ?String(docMeta.subtitle).trim()
      :(docSize?fmtSize(docSize)+' · Открыть':'Нажмите, чтобы открыть');
    const ext=(docMeta.ext||docMeta.format||(docFile&&docFile.name&&docFile.name.split('.').pop())||'docx').toUpperCase();
    docSqHtml=
      '<div class="doc-sq" role="button" tabindex="0" data-docopen aria-label="Открыть документ '+esc(title)+'">'+
        '<div class="doc-sq-top">'+
          '<span class="doc-sq-ic">'+ic('file',20)+'</span>'+
          '<span class="doc-sq-ext">.'+esc(ext)+'</span>'+
        '</div>'+
        '<div class="doc-sq-body">'+
          '<div class="doc-sq-title">'+esc(title)+'</div>'+
          '<div class="doc-sq-sub">'+esc(sub)+'</div>'+
        '</div>'+
        '<button type="button" class="doc-sq-dl" data-docdl aria-label="Скачать документ">'+ic('download',16)+'</button>'+
      '</div>';
  }
  const items=(m.files||[]).map(a=>{
    if(kindOf(a)==='image'){
      const rev=(_justRevealImgId&&a.id===_justRevealImgId)?' img-reveal':'';
      return '<div class="aimg-wrap"><img class="aimg'+rev+'" data-att="'+esc(a.id)+'" alt="'+esc(a.name)+'"><button type="button" class="aimg-edit-btn" data-imgedit="'+esc(a.id)+'" aria-label="Редактировать изображение">'+ic('pen',16)+'</button></div>';
    }
    if(hasGenDoc)return '';
    return fileBtn(a);
  }).join('');
  return '<div class="afiles">'+items+docSqHtml+'</div>';
}
function hydrateAtts(){
  box.querySelectorAll('img[data-att]').forEach(async im=>{
    if(im.getAttribute('src'))return;
    const id=im.dataset.att;let u=urlCache.get(id);
    if(!u){const b=await fileGet(id);if(b)u=getUrl(id,b)}
    if(u){im.onload=()=>{if(keepSpaceChat===cur)updateSendSpace()};im.src=u}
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
  // В новом формате оригинал лежит под a.id, а текст в a.id:txt; в старых чатах под a.id лежал .txt
  const hasTxt=a.from?!!(await fileGet(txtKey(a.id))):true;
  return saveFlow(b,hasTxt?a.name:dlName(a),anchor,mode);
}
async function getAttReadableText(a){
  const k=kindOf(a);
  if(k==='pdf'){
    const cached=await fileGet(txtKey(a.id));
    if(cached)return {text:await blobText(cached)};
    toast('Извлекаем текст из PDF…');
    try{
      const r=await ensurePdfText(a);
      if(!r)return {missing:true};
      if(r.isScan)return {scan:true};
      return {text:r.text||''};
    }catch(e){return {error:true}}
  }
  if(k==='doc'){
    const cached=await fileGet(txtKey(a.id));
    if(cached)return {text:await blobText(cached)};
    const pm=typeof findAttMsg==='function'?findAttMsg(a.id):null;
    if(pm&&pm.docRef&&pm.docRef.id&&typeof docGetText==='function'){
      const txt=await docGetText(pm.docRef.id);
      if(txt)return {text:txt};
    }
    if(pm&&(pm.docRef||pm.docData)&&typeof loadMsgDocData==='function'&&window.DocGen&&typeof DocGen.buildReadableText==='function'){
      const dObj=await loadMsgDocData(pm);
      const txt=dObj?DocGen.buildReadableText(dObj):'';
      if(txt)return {text:txt};
    }
    return {binary:true};
  }
  const tb=await fileGetTextBlob(a);
  if(!tb)return {missing:true};
  return {text:await blobText(tb)};
}
function showFileTextModal(name,text){
  return new Promise(res=>{
    const d=$('#dlg'),prev=text.length>60000?(text.slice(0,60000)+'\n\n[…показаны первые 60 000 символов; при копировании скопируется весь текст]'):text;
    const meta=text.length.toLocaleString('ru-RU')+' симв. · ~'+estTokens(text).toLocaleString('ru-RU')+' токенов';
    d.innerHTML='<div class="dcard"><h3>'+esc(name||'Текст файла')+'</h3><div class="ftxt-meta">'+esc(meta)+'</div><pre class="ftxt-pre">'+esc(prev)+'</pre><div class="da"><button class="btn" data-ft="close">Закрыть</button><button class="btn pri" data-ft="copy">Копировать</button></div></div>';
    d.classList.add('on');
    const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;popLayer(close);res()};
    pushLayer(close);
    d.onclick=e=>{
      if(e.target===d)return close();
      const b=e.target.closest('[data-ft]');if(!b)return;
      if(b.dataset.ft==='copy')copyText(text);
      close();
    };
  });
}
async function openFileSheet(id,anchor){
  const a=findAtt(id);if(!a)return;
  const k=kindOf(a);
  const items=[{id:'dl',icon:'download',label:'Скачать'}];
  if(tg&&tg.initData)items.push({id:'bot',icon:'send',label:'Прислать в чат с ботом'});
  let canViewText=(k==='text'||k==='pdf');
  if(k==='doc'){
    const cached=await fileGet(txtKey(a.id));
    const pm=typeof findAttMsg==='function'?findAttMsg(a.id):null;
    canViewText=!!(cached||(pm&&(pm.docRef||pm.docData)&&window.DocGen&&typeof DocGen.buildReadableText==='function'));
  }
  if(canViewText){
    items.push({id:'view',icon:'file',label:'Посмотреть текст'});
    items.push({id:'copy',icon:'copy',label:'Скопировать текст'});
  }
  const v=await sheet(anchor,items);
  if(v==='dl')downloadAtt(a,null);
  else if(v==='bot')downloadAtt(a,null,'bot');
  else if(v==='copy'||v==='view'){
    const r=await getAttReadableText(a);
    if(r.missing){await infoBox('Файл недоступен','«'+a.name+'» больше не хранится на этом устройстве.');return}
    if(r.scan){await infoBox('В PDF нет текстового слоя','«'+a.name+'» состоит из отсканированных страниц — извлечь текст напрямую не получилось.');return}
    if(r.binary||r.error){await infoBox('Просмотр текста недоступен','Скачайте файл «'+a.name+'», чтобы открыть его в редакторе документов.');return}
    if(!r.text){toast('Текст не найден');return}
    if(v==='copy')copyText(r.text);
    else await showFileTextModal(a.name,r.text);
  }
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

/* файлы, которые вернула модель (например, картинки или сгенерированные документы) */
const OUT_EXT={
  'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif',
  'application/pdf':'pdf','text/plain':'txt','text/plain;charset=utf-8':'txt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx',
  'application/vnd.apple.pages':'pages'
};
function b64ToBlob(b64,mime){const bin=atob(b64),n=bin.length,u=new Uint8Array(n);for(let i=0;i<n;i++)u[i]=bin.charCodeAt(i);return new Blob([u],{type:mime})}
function addOutFile(g,mime,b64,customName){
  mime=String(mime||'application/octet-stream').toLowerCase();
  const baseMime=mime.split(';')[0].trim();
  const ext=OUT_EXT[mime]||OUT_EXT[baseMime];
  if(!ext)return null;
  const blob=b64ToBlob(b64,mime),id=uid(),msg=g.msg;
  const n=(msg.files||[]).length+1,img=baseMime.indexOf('image/')===0;
  const fname=customName||((img?'image':'file')+'-'+n+'.'+ext);
  const kind=img?'image':(isPdf(baseMime)?'pdf':(isBinaryDoc({name:fname,type:baseMime})?'doc':'text'));
  const a={id:id,name:fname,type:mime,kind:kind,size:blob.size};
  (msg.files||(msg.files=[])).push(a);
  g.saves.push(fileSave(id,blob));
  return a;
}
function addOutBlob(g,blob,name,mime,readableText){
  if(!blob)return;
  const id=uid(),msg=g.msg;
  const fname=name||'document.docx';
  const m=String(mime||blob.type||'application/octet-stream').toLowerCase();
  const baseMime=m.split(';')[0].trim();
  const kind=isPdf(baseMime)?'pdf':(isBinaryDoc({name:fname,type:baseMime})?'doc':'text');
  const a={id:id,name:fname,type:m,kind:kind,size:blob.size};
  (msg.files||(msg.files=[])).push(a);
  g.saves.push(fileSave(id,blob));
  if(typeof readableText==='string'&&readableText.trim()){
    g.saves.push(fileSaveText(id,readableText));
  }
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
  if(typeof renderDrawer==='function')renderDrawer();
  if(typeof syncPushChat==='function')syncPushChat(cur);
  const chosenTool=activeTool;
  activeTool='';syncWebBtn();
  inp.value='';autosize();errMsg='';hap();
  generate(Object.assign({checked:true,tool:chosenTool},chk));
}
function est(hist){
  if(window.ContextEngine&&typeof window.ContextEngine.estimateMessagesTokens==='function'){
    return window.ContextEngine.estimateMessagesTokens(hist,sysPrompt());
  }
  let n=sysPrompt().length;(hist||[]).forEach(m=>n+=String((m&&m.content)||'').length);return Math.ceil(n/3);
}
function b64(blob){
  return new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]||'');r.onerror=()=>rej(r.error);r.readAsDataURL(blob)});
}
/* Собирает историю для отправки модели: не теряет ответы ассистента только с файлами (msg.files)
   и склеивает подряд идущие сообщения одной роли (например, два user после прерванного/упавшего запроса),
   чтобы API со строгим чередованием ролей (Anthropic, Gemini, часть моделей OpenRouter) не возвращали 400. */
function buildHist(messages,lastAttSet){
  const out=[];
  for(let i=0;i<messages.length;i++){
    const m=messages[i],atts=m.attachments||[],files=m.files||[];
    let text=m.content||'';
    if(!text&&!atts.length&&!files.length&&!m.docRef&&!m.docData)continue;
    if(m.role==='assistant'&&window.ContextEngine){
      text=window.ContextEngine.messageToHistoryText(m,{compactJson:true});
    }else if(!text&&m.role==='assistant'&&files.length){
      const allImg=files.every(f=>kindOf(f)==='image');
      if(allImg){
        const pHint=m.imgMeta&&m.imgMeta.prompt?(' по запросу «'+String(m.imgMeta.prompt).slice(0,180)+'»'):'';
        text='Пользователю было показано сгенерированное изображение'+pHint+'.';
      }else{
        text='Пользователю отправлен файл: '+files.map(f=>f.name||'file').join(', ')+'.';
      }
    }
    const prev=out.length?out[out.length-1]:null;
    if(prev&&prev.role===m.role){
      if(text)prev.content=prev.content?(prev.content+'\n\n'+text):text;
      if(atts.length)prev.attachments=(prev.attachments||[]).concat(atts);
    }else{
      out.push({role:m.role,content:text,attachments:atts.length?atts.slice():undefined,lastAttSet:lastAttSet});
    }
  }
  if(out.length&&out[0].role!=='user'){
    out.unshift({role:'user',content:'…',attachments:undefined,lastAttSet:lastAttSet});
  }
  return out;
}
/* Превращает историю в нейтральный вид {role,text,files:[{type,kind,data,name}]}.
   Текстовые файлы и документы вставляются в текст сообщения (с контролем бюджета контекста для старых сообщений);
   фото — как медиа-вложения; PDF — нативно для моделей с поддержкой PDF, либо автоматически конвертируется
   в текст (или в JPEG-страницы, если это скан и модель умеет vision), когда o.pdfAsText === true. */
async function wireHist(hist,o){
  o=o||{};
  const limit=(o.limitMb||24)*MB;
  let lastU=-1;for(let i=hist.length-1;i>=0;i--)if(hist[i].role==='user'){lastU=i;break}
  const out=[],missing=[],dropped=[],convertedPdfs=[],scanBlocked=[],pdfErrors=[],trimmedText=[];
  for(let i=0;i<hist.length;i++){
    const m=hist[i],atts=m.attachments||[];
    if(m.role!=='user'||!atts.length||m.isHistorical){out.push({role:m.role,text:m.content,files:[],textAtts:[]});continue}
    const baseText=m.content||'',files=[],notes=[],textAtts=[];
    for(const a of atts){
      const isLastAtt=m.lastAttSet?m.lastAttSet.has(a):(i===lastU);
      const k=kindOf(a);
      if(k==='text'||k==='doc'){
        const tb=await fileGetTextBlob(a);
        if(!tb){missing.push({name:a.name,last:isLastAtt});notes.push('[Файл «'+a.name+'» недоступен]');continue}
        textAtts.push({name:a.name,format:a.from||'text',content:await blobText(tb),last:isLastAtt});
        continue;
      }
      if(k==='pdf'&&o.pdfAsText){
        if(o.skip&&o.skip(a,isLastAtt)){notes.push('[К сообщению прикладывался PDF-документ «'+a.name+'», но он пропущен]');continue}
        const b=await fileGet(a.id);
        if(!b){missing.push({name:a.name,last:isLastAtt});notes.push('[Файл «'+a.name+'» недоступен]');continue}
        const hasCache=!!(await fileGet(txtKey(a.id)));
        if(!hasCache&&o.onConvert)o.onConvert(a);
        let res=null;
        try{res=await ensurePdfText(a,b)}catch(err){
          console.warn('pdf extract failed',err);
          pdfErrors.push({name:a.name,last:isLastAtt});
          notes.push('[Не удалось извлечь текст из PDF «'+a.name+'»]');
          continue;
        }
        if(res&&!res.isScan&&res.text){
          textAtts.push({name:a.name,format:'pdf-text',content:res.text,last:isLastAtt});
          convertedPdfs.push({name:a.name,mode:'text',last:isLastAtt,pages:res.pages,totalPages:res.totalPages});
          continue;
        }
        if(res&&res.isScan){
          if(o.canVision){
            if(o.onConvert)o.onConvert(a);
            try{
              const rendered=await pdfScanToImages(a,b,LIM.pdfScanPages);
              if(rendered.images.length){
                for(const im of rendered.images){
                  files.push({type:im.type,kind:'image',data:await b64(im.blob),name:im.name,last:isLastAtt});
                }
                convertedPdfs.push({name:a.name,mode:'images',last:isLastAtt,count:rendered.images.length,totalPages:rendered.totalPages});
                if(rendered.totalPages>rendered.images.length){
                  notes.push('[PDF «'+a.name+'» — скан ('+rendered.totalPages+' стр.), модели отправлены первые '+rendered.images.length+' стр. как изображения]');
                }
                continue;
              }
            }catch(err){console.warn('pdf scan render failed',err)}
          }
          scanBlocked.push({name:a.name,totalPages:res.totalPages,last:isLastAtt});
          notes.push('[PDF «'+a.name+'» — скан без текстового слоя, модель не может его прочитать]');
          continue;
        }
        pdfErrors.push({name:a.name,last:isLastAtt});
        notes.push('[В PDF «'+a.name+'» не найден текст]');
        continue;
      }
      const b=await fileGet(a.id);
      if(!b){missing.push({name:a.name,last:isLastAtt});notes.push('[Файл «'+a.name+'» недоступен]');continue}
      if(o.skip&&o.skip(a,isLastAtt)){notes.push('[К сообщению '+(k==='pdf'?'прикладывался PDF-документ':'прикладывалось изображение')+' «'+a.name+'», но модель не может его просмотреть]');continue}
      files.push({type:a.type,kind:k,data:await b64(b),name:a.name,last:isLastAtt});
    }
    out.push({role:'user',text:baseText,notes:notes,files:files,textAtts:textAtts,last:i===lastU});
  }
  // Контроль расхода токенов для текстовых вложений из СТАРЫХ сообщений (последнее сообщение всегда целиком)
  let histBudget=LIM.histText;
  for(let i=out.length-1;i>=0;i--){
    const m=out[i];
    if(!m.textAtts||!m.textAtts.length)continue;
    for(let j=m.textAtts.length-1;j>=0;j--){
      const ta=m.textAtts[j];
      if(ta.last)continue;
      if(ta.content.length<=histBudget){
        histBudget-=ta.content.length;
      }else{
        ta.omitted=true;
        trimmedText.push(ta.name);
      }
    }
  }
  // Собираем финальный текст каждого сообщения
  for(let i=0;i<out.length;i++){
    const m=out[i];
    if(!m.textAtts&&!m.notes)continue;
    let txt=m.text||'';
    const notes=(m.notes||[]).slice();
    (m.textAtts||[]).forEach(ta=>{
      if(ta.omitted){
        notes.push('[Содержимое файла «'+ta.name+'» из раннего сообщения скрыто для экономии контекста и токенов]');
      }else{
        const fmt=ta.format&&ta.format!=='text'?(' format="'+String(ta.format).replace(/"/g,"'")+'"'):'';
        txt+='\n\n<attached_file name="'+String(ta.name).replace(/"/g,"'")+'"'+fmt+'>\n'+ta.content+'\n</attached_file>';
      }
    });
    if(notes.length)txt+=(txt?'\n':'')+notes.join('\n');
    m.text=txt.trim();
    delete m.textAtts;delete m.notes;
  }
  const size=()=>out.reduce((s,m)=>s+m.files.reduce((t,f)=>t+f.data.length,0),0);
  let total=size();
  for(let i=0;i<out.length&&total>limit;i++){
    const m=out[i];if(!m.files.length)continue;
    const keep=m.files.filter(f=>f.last),drop=m.files.filter(f=>!f.last);
    if(!drop.length)continue;
    m.text=(m.text+'\n'+drop.map(f=>'[Вложение «'+f.name+'» не передано повторно: слишком большой диалог]').join('\n')).trim();
    drop.forEach(f=>dropped.push(f.name));m.files=keep;total=size();
  }
  if(total>limit){const er=new Error('too large');er.kind='toolarge';er.raw='Вложения занимают '+fmtSize(total)+', лимит запроса около '+fmtSize(limit);throw er}
  out.info={missing:missing,dropped:dropped,convertedPdfs:convertedPdfs,scanBlocked:scanBlocked,pdfErrors:pdfErrors,trimmedText:trimmedText};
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
const genCtx=g=>({where:'chat',provider:provName(g.pid),model:g.model,kinds:g.kinds,web:!!g.webMode,webTier:g.webTier||'',managed:g.pid==='managed'||isAdminServerProv(g.pid)});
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
/* Если модель отклонила нативный PDF — автоматически конвертируем его в текст и повторяем запрос */
function canPdfFallback(e,g){
  if(!e||e.name==='AbortError'||e.cloud||g.pdfConverted)return false;
  if(!g.kinds||g.kinds.indexOf('pdf')<0)return false;
  const k=classify(e,genCtx(g));
  if(k==='nofiles')return true;
  if(k==='badreq'||k==='toolarge'){
    const s=String((e&&(e.raw||e.message))||'').toLowerCase();
    if(/pdf|document|file|input_file|file_data|mime|media[_ ]?type|unsupported|not support|page|content|invalid type|unknown variant/.test(s))return true;
  }
  return false;
}
/* Разовый тихий повтор только для реально временных сбоев провайдера (до первого токена).
   Ошибки ключа, квоты, баланса, безопасности и региона никогда не повторяются и не скрываются. */
function canTransientRetry(e,g){
  if(!e||e.name==='AbortError'||g.transientRetried)return false;
  if(e.cloud&&e.code!=='upstream'&&e.code!=='server')return false;
  const st=e.status||0;
  if(st===401||st===402||st===403||st===404||st===413||st===422)return false;
  const rawTxt=String((e&&(e.raw||e.message))||'');
  if(st===429&&/free-models-per-day|дневной\s+лимит/i.test(rawTxt))return false;
  const k=classify(e,genCtx(g));
  if(k==='server'||k==='timeout'||k==='empty'||k==='rate')return true;
  if(k==='network'&&!e.cloud)return true;
  return st===502||st===503||st===504||st===529;
}
function trimHistForContext(h,g){
  if(!h||h.length<=2)return null;
  let cut=Math.max(1,Math.floor(h.length*0.45));
  while(cut<h.length-1&&h[cut].role!=='user')cut++;
  if(cut>=h.length)cut=h.length-1;
  const dropped=h.slice(0,cut);
  const next=h.slice(cut);
  if(next.length>=h.length)return null;
  if(g&&typeof clientSummarizeLocal==='function'){
    const comp=clientSummarizeLocal(dropped,g.chatSummary||'');
    if(comp)g.chatSummary=comp;
  }
  return next;
}
/* Рабочая память диалога: применяет сохранённое резюме + контролирует бюджет токенов,
   оставляя «вживую» последние N сообщений и сжимая вытесненную часть в резюме. */
function applyWorkingMemory(chat,hist,model,g){
  if(!Array.isArray(hist)||hist.length<=4)return hist;
  const keepLive=8;
  let startIdx=0;
  let summary=String((g&&g.chatSummary)||(chat&&chat.summary)||'').trim();
  const covered=Math.max(0,Number((g&&g.summaryCovered)||(chat&&chat.summaryCovered))||0);
  if(summary&&covered>=4&&hist.length>keepLive+1){
    startIdx=Math.min(covered,hist.length-keepLive);
    while(startIdx>0&&hist[startIdx].role!=='user')startIdx--;
  }
  let live=hist.slice(startIdx);
  const budget=(typeof ctxCharBudget==='function'?ctxCharBudget(model):28000);
  let chars=live.reduce((s,m)=>s+String(m.content||'').length,0);
  if(chars>budget&&live.length>4){
    let cut=0;
    const minKeep=Math.min(4,live.length);
    while(live.length-cut>minKeep&&chars>budget){
      chars-=String(live[cut].content||'').length;
      cut++;
    }
    while(cut<live.length-minKeep&&live[cut].role!=='user'){
      chars-=String(live[cut].content||'').length;
      cut++;
    }
    if(cut>0){
      if(typeof clientSummarizeLocal==='function'){
        summary=clientSummarizeLocal(live.slice(0,cut),summary);
      }
      live=live.slice(cut);
    }
  }
  if(g&&summary)g.chatSummary=summary;
  if(live.length&&live[0].role!=='user'){
    live=[{role:'user',content:'…',attachments:undefined}].concat(live);
  }
  return live;
}
function sleepSignal(ms,signal){
  return new Promise((res,rej)=>{
    if(signal&&signal.aborted){const e=new Error('abort');e.name='AbortError';rej(e);return}
    const t=setTimeout(()=>{if(signal)signal.removeEventListener('abort',onAb);res()},ms);
    const onAb=()=>{clearTimeout(t);const e=new Error('abort');e.name='AbortError';rej(e)};
    if(signal)signal.addEventListener('abort',onAb,{once:true});
  });
}
/* Клиентский диспетчер BYOK: использует ТОЛЬКО личный ключ пользователя (или локальный классификатор), НИКОГДА не обращается к системной Decisions-модели */
async function classifyByokDispatcher(dispSpec,text,signal,routerCtx){
  const t0=Date.now();
  const localRes=clientClassifyTask(text);
  if(!dispSpec||dispSpec==='local'){
    return Object.assign({},localRes,{duration_ms:Date.now()-t0,skip_reason:'В Smart Auto-Routing выбран локальный классификатор'});
  }
  const dm=splitM(dispSpec),dpid=dm[0],dmodel=dm[1];
  if(!dpid||!dmodel||dpid==='managed'||isAdminServerProv(dpid)){
    return Object.assign({},localRes,{duration_ms:Date.now()-t0,skip_reason:'Диспетчер BYOK не настроен — локальный классификатор'});
  }
  const dp=PROV[dpid],dc=S.providers[dpid];
  if(!dp||!dc||!dc.key||dp.audioOnly){
    return Object.assign({},localRes,{duration_ms:Date.now()-t0,skip_reason:'Ключ провайдера диспетчера BYOK отсутствует — локальный fallback',fallback_from:dpid+'|'+dmodel});
  }
  const dbase=(dc.base||dp.base||'').replace(/\/+$/,'');
  if(!dbase)return Object.assign({},localRes,{duration_ms:Date.now()-t0});
  const sysMsg='Classify the user message strictly as JSON: {"task":"simple_chat|coding|deep_reasoning","intents":[]}. Allowed intents: "generate_image", "generate_document", "web_search". If brief dialog context is provided, classify ONLY the CURRENT user message (use context solely to resolve short follow-ups). Reply with JSON only.';
  let snippet=String(text||'').slice(0,900);
  if(routerCtx&&(routerCtx.summary||(Array.isArray(routerCtx.recent_messages)&&routerCtx.recent_messages.length))){
    const parts=[];
    const sum=String(routerCtx.summary||'').trim().slice(0,420);
    if(sum)parts.push('Summary: '+sum);
    const rec=Array.isArray(routerCtx.recent_messages)?routerCtx.recent_messages.slice(-3):[];
    if(rec.length){
      const lines=rec.map(m=>(m&&m.role==='assistant'?'Assistant: ':'User: ')+String((m&&m.content)||'').trim().slice(0,260)).filter(Boolean);
      if(lines.length)parts.push('Recent dialog:\n'+lines.join('\n'));
    }
    parts.push('Current user message: '+String((routerCtx.current_text!=null?routerCtx.current_text:text)||'').slice(0,900));
    snippet=parts.join('\n\n');
  }
  const ctrl=new AbortController();
  const timer=setTimeout(()=>{try{ctrl.abort()}catch(e){}},4000);
  const onAb=()=>{try{ctrl.abort()}catch(e){}};
  if(signal)signal.addEventListener('abort',onAb,{once:true});
  let failReason='';
  try{
    let rawTxt='';
    if(dp.type==='oai'){
      const r=await fetch(dbase+'/chat/completions',{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+dc.key},
        body:JSON.stringify({model:dmodel,temperature:0,max_tokens:70,messages:[{role:'system',content:sysMsg},{role:'user',content:snippet}]})
      });
      if(r.ok){const j=await r.json();rawTxt=(j.choices&&j.choices[0]&&j.choices[0].message&&j.choices[0].message.content)||''}
      else failReason='HTTP '+r.status;
    }else if(dp.type==='gemini'){
      const r=await fetch(dbase+'/models/'+encodeURIComponent(dmodel)+':generateContent?key='+encodeURIComponent(dc.key),{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({systemInstruction:{parts:[{text:sysMsg}]},contents:[{role:'user',parts:[{text:snippet}]}],generationConfig:{temperature:0,maxOutputTokens:70}})
      });
      if(r.ok){const j=await r.json();rawTxt=(j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts&&j.candidates[0].content.parts[0]&&j.candidates[0].content.parts[0].text)||''}
      else failReason='HTTP '+r.status;
    }else if(dp.type==='anthropic'){
      const r=await fetch(dbase+'/v1/messages',{
        method:'POST',signal:ctrl.signal,
        headers:{'Content-Type':'application/json','x-api-key':dc.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},
        body:JSON.stringify({model:dmodel,max_tokens:70,system:sysMsg,messages:[{role:'user',content:snippet}]})
      });
      if(r.ok){const j=await r.json();rawTxt=(j.content&&j.content[0]&&j.content[0].text)||''}
      else failReason='HTTP '+r.status;
    }
    const m=String(rawTxt||'').match(/\{[\s\S]*\}/);
    if(m){
      const parsed=JSON.parse(m[0]);
      const validT=['simple_chat','coding','deep_reasoning'];
      const validI=['generate_image','generate_document','web_search'];
      const task=validT.indexOf(parsed.task)>=0?parsed.task:localRes.task;
      const fromDisp=Array.isArray(parsed.intents)?parsed.intents.filter(x=>validI.indexOf(x)>=0):[];
      const intents=Array.from(new Set(fromDisp.concat(localRes.intents||[])));
      return {task:task,intents:intents,engine:'byok-dispatcher',disp_provider:dpid,disp_model:dmodel,duration_ms:Date.now()-t0};
    }
    if(!failReason)failReason='Диспетчер не вернул JSON';
  }catch(e){
    failReason=(e&&e.name==='AbortError')?'Таймаут диспетчера (4с)':String((e&&e.message)||'Ошибка сети');
  }
  finally{clearTimeout(timer);if(signal)signal.removeEventListener('abort',onAb)}
  return Object.assign({},localRes,{duration_ms:Date.now()-t0,disp_failed:true,disp_provider:dpid,disp_model:dmodel,fail_reason:failReason||'Сбой диспетчера BYOK'});
}
/* Окно с ошибкой генерации и действиями: повторить, без файлов, без поиска, переход на подписку… */
async function showGenError(g){
  const info=errInfo(g.err,genCtx(g));
  if(info.kind==='nofiles'&&g.kinds.length)capSet(g.pid,g.model,g.kinds,false);   // запоминаем: эта модель не принимает такие файлы
  if(info.kind==='model'&&g.pid==='managed'){syncManaged().then(()=>save()).catch(()=>{})}
  const act=await notice(info.dialog);
  const o=g.opts||{};
  if(act==='topup'||act==='ultra')openWallet();
  else if(act==='switch_sub'){if(switchToSubscription())generate({force:o.force,noWeb:o.noWeb})}
  else if(act==='model')openPicker();
  else if(act==='settings')openSettings();
  else if(act==='newchat')startNew();
  else if(act==='retry')generate({force:o.force,noWeb:o.noWeb});
  else if(act==='text')generate({noMedia:true,noWeb:o.noWeb});
  else if(act==='noold')generate({noOld:true,force:o.force,noWeb:o.noWeb});
  else if(act==='noweb'){setWebOn(g.pid,g.model,false);syncWebBtn();generate({noWeb:true,force:o.force})}
}
function isTextAutoCandidate(mid){
  const s=String(mid||'').trim();
  if(!s||s==='auto')return false;
  return !/fish-audio|whisper|transcribe|(^|[\/:-])(tts|dall-e|imagen|flux|muse-image|grok-imagine|hy-image|mai-image|qwen-image|krea|embed|rerank|moderation|guard)|-image(-|$|:)|image-preview|decision/i.test(s);
}
function isImageModelCandidate(mid){
  const s=String(mid||'').trim();
  if(!s||s==='auto')return false;
  return /(^|[\/:-])(dall-e|gpt-image|imagen|flux|muse-image|grok-imagine|hy-image|mai-image|qwen-image|krea|sdxl|stable-diffusion|recraft|ideogram|seedream|riverflow)|-image(-|$|:)|image-preview|image-generation/i.test(s);
}
function mightNeedCloudTools(text){
  const s=String(text||'').trim();
  if(!s)return false;
  return /(погод|температур|дожд|снег|ветер|прогноз|курс|доллар|евро|рубл|юан|биткоин|крипт|акци[яийю]|котировк|новост|сегодня|вчера|завтра|сейчас|нынешн|актуальн|последн(?:ие|ий|яя|их)|свеж(?:ие|ий|ая|их)|202[5-9]|рейс|поезд|расписан|табло|матч|сч[её]т|чемпион|выбор[аы]|президент|мэр|цена|цены|сто[ия]т|купить|адрес|часы\s+работ|режим\s+работ|кафе|ресторан|аптек|магазин|отел|погугл|загугл|интернет|в\s+сети|найд[иу]|поищ|проверь|узнай|нарису|отрису|изображ|картинк|фото|арт|логотип|постер|баннер|аватар|эскиз|иллюстрац|сгенериру|документ|договор|заявлен|жалоб|претензи|доверенност|резюме|расписк|справк|приказ|отч[её]т|акт\b|pdf|docx|word|ворд|pages|файл|weather|forecast|price|rate|exchange|news|today|yesterday|latest|current|recent|flight|schedule|score|match|draw|paint|render|image|photo|picture|logo|document|contract|resume|report|search|google)/i.test(s);
}
function buildAutoTextCandidates(dec,slot){
  const now=Date.now();
  const cool=(window._autoFailCool instanceof Map)?window._autoFailCool:(window._autoFailCool=new Map());
  const isCooled=k=>{const ts=cool.get(k);return !!(ts&&(now-ts<60000));};
  const wantStrong=slot==='coding'||slot==='deep_reasoning';
  const isSlow=m=>/(^|[\/:-])(o1|o3|o4|r1|qwq|reasoner|thinking)([\/:-]|$)/i.test(m);
  const isFreeOrFast=(pid,m)=>{
    if(pid==='gemini'){
      if(wantStrong)return /pro/i.test(m)?0:1;
      return /flash-lite|flash/i.test(m)?0:1;
    }
    if(pid==='groq')return 0;
    if(/flash-lite|flash|nano|mini|haiku|small/i.test(m))return 1;
    return isSlow(m)?3:2;
  };

  // 1. Все текстовые модели, добавленные пользователем в список выбора в чате (openrouter/free всегда идёт ПОСЛЕ них)
  const addedPrimary=[],addedFreeFallback=[],addedPaidOr=[];
  let idx=0;
  PROVIDERS.forEach(pr=>{
    if(pr.audioOnly||pr.searchOnly||!isAvail(pr.id))return;
    const ms=getModels(pr.id);
    if(!Array.isArray(ms)||!ms.length)return;
    const isMg=pr.id==='managed';
    const isAdmSec=isAdminServerProv(pr.id);
    const realProv=isMg?((S.providers.managed&&S.providers.managed.meta&&S.providers.managed.meta.provider)||'managed'):pr.id;
    // Приоритет: 0 = личный ключ пользователя, 1 = назначенные managed-модели, 2 = прямые серверные провайдеры админа
    const baseTier=!isMg&&!isAdmSec?0:(isMg?1:2);
    ms.forEach(m=>{
      if(!isTextAutoCandidate(m))return;
      const isGenericFree=m==='openrouter/free';
      const isFreeM=isGenericFree||/:free$/i.test(m);
      const isPaidAdmOr=isAdmSec&&pr.id==='openrouter'&&!isFreeM;
      const dedupKey=realProv+'|'+m;
      const item={
        pid:pr.id,
        model:m,
        useProxy:isMg||isAdmSec,
        proxyProv:isMg?'':(isAdmSec?pr.id:''),
        routed:false,
        maxPrice:null,
        source:'added',
        dedupKey:dedupKey,
        tierRank:baseTier,
        speedRank:isFreeOrFast(realProv,m),
        cooled:isCooled(dedupKey)?1:0,
        origIdx:idx++
      };
      if(isGenericFree)addedFreeFallback.push(item);
      else if(isPaidAdmOr)addedPaidOr.push(item);
      else addedPrimary.push(item);
    });
  });

  const cmpCand=(a,b)=>
    (a.cooled-b.cooled)||
    (a.tierRank-b.tierRank)||
    (a.speedRank-b.speedRank)||
    (a.origIdx-b.origIdx);
  addedPrimary.sort(cmpCand);
  addedPaidOr.sort(cmpCand);
  addedFreeFallback.sort(cmpCand);

  const out=[],seen=new Set();
  const pushCand=c=>{
    if(!c||!c.model||seen.has(c.dedupKey))return;
    seen.add(c.dedupKey);
    out.push(c);
  };
  addedPrimary.forEach(pushCand);
  addedFreeFallback.forEach(pushCand);

  // 2. Резервные системные API Cloudflare Worker: только если все модели пользователя не ответили
  const sysFree=[],sysPaid=[];
  const makeSys=r=>{
    const rProv=String(r.provider||'').trim();
    const rModel=String(r.model||'').trim();
    if(!rProv||!rModel)return null;
    return {
      pid:(isAdmin&&isAdminServerProv(rProv))?rProv:'managed',
      model:rModel,
      useProxy:true,
      proxyProv:rProv,
      routed:true,
      maxPrice:(r.max_price!=null&&Number(r.max_price)>0)?Number(r.max_price):null,
      source:'system',
      dedupKey:rProv+'|'+rModel
    };
  };
  if(dec&&Array.isArray(dec.fallback_routes)&&dec.fallback_routes.length){
    dec.fallback_routes.forEach(r=>{
      const c=r&&makeSys(r);if(!c)return;
      if(r.is_free||r.model==='openrouter/free'||/:free$/i.test(r.model)||r.provider==='groq')sysFree.push(c);
      else sysPaid.push(c);
    });
  }
  if(dec&&dec.route&&dec.route.model){
    const rc=makeSys({provider:dec.route.provider||'openrouter',model:dec.route.model,max_price:dec.route.max_price});
    if(rc){
      if(!addedPrimary.length)sysFree.unshift(rc);
      else if(dec.route.free_fallback||rc.model==='openrouter/free'||/:free$/i.test(rc.model))sysFree.push(rc);
      else sysPaid.unshift(rc);
    }
  }
  sysFree.forEach(pushCand);
  addedPaidOr.forEach(pushCand);
  sysPaid.forEach(pushCand);
  return out;
}

function buildAutoImageCandidates(preferred,allowSystem){
  const out=[],seen=new Set();
  const push=c=>{
    if(!c)return;
    const k=c.kind==='system_img'?('sys|'+(c.provider||'')+'|'+(c.model||'')):(c.kind+'|'+c.id+'|'+c.model);
    if(seen.has(k))return;
    seen.add(k);
    out.push(c);
  };
  const pref=preferred&&typeof preferred==='object'?preferred:null;
  const prefProv=pref?String(pref.provider||'').trim().toLowerCase():'';
  const prefModel=pref?String(pref.model||'').trim():'';

  // Если редактируем системную картинку — сразу начинаем с той же системной модели, без перебора с нуля
  if(pref&&pref.fromSystem&&allowSystem&&prefModel){
    push({kind:'system_img',provider:prefProv,model:prefModel,fromSystem:true});
  }

  // 1. Сначала добавленные пользователем модели изображений из его списка (BYOK -> остальные)
  const listCands=[];
  let idx=0;
  PROVIDERS.forEach(pr=>{
    if(pr.audioOnly||pr.searchOnly||!isAvail(pr.id))return;
    if(pr.id!=='openrouter'&&pr.id!=='gemini'&&pr.id!=='openai')return;
    const c=S&&S.providers&&S.providers[pr.id];
    const isAdmSec=isAdminServerProv(pr.id);
    if(isAdmSec||!c||!c.key)return;
    const ms=getModels(pr.id);
    if(!Array.isArray(ms)||!ms.length)return;
    const base=(c.base||pr.base||'').replace(/\/+$/,'');
    ms.forEach(m=>{
      if(!isImageModelCandidate(m))return;
      listCands.push({
        kind:'byok',
        id:pr.id,
        key:c.key,
        base:base,
        model:m,
        source:'added',
        isPref:!!(prefModel&&m===prefModel&&(!prefProv||pr.id===prefProv)),
        origIdx:idx++
      });
    });
  });
  listCands.sort((a,b)=>(b.isPref-a.isPref)||(a.origIdx-b.origIdx));
  listCands.forEach(push);

  // 2. Личные BYOK ключи с дефолтной моделью генерации изображений (если не добавлены явно в список)
  const byokDef=typeof byokImageProviders==='function'?byokImageProviders():[];
  byokDef.forEach(bp=>{
    push({
      kind:'byok',
      id:bp.id,
      key:bp.key,
      base:bp.base,
      model:bp.model,
      source:'byok_key',
      isPref:!!(prefModel&&bp.model===prefModel&&(!prefProv||bp.id===prefProv))
    });
  });

  // Если редактировали конкретную BYOK-модель — переносим её на 1-е место
  if(pref&&!pref.fromSystem&&prefModel){
    const hit=out.findIndex(x=>x.kind==='byok'&&x.model===prefModel&&(!prefProv||x.id===prefProv));
    if(hit>0){
      const [m]=out.splice(hit,1);
      out.unshift(m);
    }
  }

  // 3. Системный /images/generate (Cloudflare Worker) — как резерв, либо единственный вариант если своих ключей нет
  if(allowSystem){
    push({kind:'system_img',provider:prefProv,model:prefModel,fromSystem:true});
  }
  return out;
}
async function generate(opts){
  opts=opts||{};
  if(busy)return;
  const chat=cur;
  let n=chat.messages.length;while(n&&chat.messages[n-1].role==='assistant')n--;
  if(!n)return;
  const lastUserMsg=chat.messages[n-1];
  const pm=splitM(chat.model);
  let pid=pm[0],model=pm[1];
  const isSysAuto=pid==='managed'&&model==='auto'&&hasSystemAuto();
  if(!pid||(!isSysAuto&&!isAvail(pid))){await needModel();return}
  if(!opts.checked&&!opts.noMedia&&!opts.force&&!isSysAuto){
    const chk=await mediaCheck(pid,model,lastUserMsg.attachments||[]);
    if(chk==='stop'||busy||cur!==chat)return;
    Object.assign(opts,chk);
  }
  while(chat.messages.length&&chat.messages[chat.messages.length-1].role==='assistant')chat.messages.pop();
  let p=provOf(pid),c=S.providers[pid],mg=pid==='managed',useProxy=mg||isAdminServerProv(pid),proxyProv=mg?'':pid,caps=capsFor(pid,model);
  let activeHist=buildHist(chat.messages,new Set(lastUserMsg.attachments||[]));
  const msg={role:'assistant',content:'',model:chat.model};
  chat.messages.push(msg);
  const abort=new AbortController();
  const ws=opts.noWeb||isSysAuto?null:webSpec(pid,model);
  const wm=(ws&&isWebOn(pid,model))?ws.mode:null;
  const traceId=(isAdmin&&typeof genAdminTraceId==='function')?genAdminTraceId():'';
  const g={chat:chat,msg:msg,abort:abort,pid:pid,proxyProv:proxyProv,model:model,hist:activeHist,idx:0,words:0,wordT:[],lockedPos:0,lockedWords:0,tail:null,paintT:0,
    status:'',webMode:null,webTier:'',opts:opts,kinds:[],saves:[],err:null,
    traceId:traceId,traceStart:Date.now(),traceSeq:0,traceEvents:[],traceSummary:{source_mode:useProxy?'managed':'byok',routing_type:opts.voice?'voice':(isSysAuto?'system_auto':'manual'),initial_provider:proxyProv||pid,initial_model:model},
    routed:false,slot:'',maxPrice:null,byokImgDirect:null,sysImgGen:false,docGenMode:false,docFormat:'',docBuffer:'',sysOverride:'',searchContext:'',
    memoryPrompt:'',pastContext:'',chatSummary:String(chat.summary||''),summaryCovered:Math.max(0,Number(chat.summaryCovered)||0),lastUserText:String(lastUserMsg.content||''),
    builtCtx:null,ctxStats:null,ephemeralDocs:[],
    pdfConverted:false,noOldTried:false,ctxTrimmed:false,compatTried:false,transientRetried:false,noStreamUsage:false,noCacheControl:false,foldSystem:false,voiceReasoningLow:false,noVoiceFast:false,
    turnId:opts.voiceTurn||('t_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,8)),decisionModel:'',decisionEngine:'',
    got:false,uIn:0,uOut:0,uCacheRead:0,uCacheCreate:0,streamDone:false,done:false,stopped:false,painting:false};
  const trEv=(stage,extra)=>{
    if(!g.traceId)return;
    g.traceSeq+=1;
    g.traceEvents.push(Object.assign({
      seq:g.traceSeq,
      stage:stage,
      source_mode:useProxy?'managed':'byok',
      provider:proxyProv||pid||'',
      model:model||'',
      status:'ok',
      duration_ms:0,
      reason:'',
      created_at:Date.now()
    },extra||{}));
  };
  G=g;busy=true;keepSpaceChat=chat;abortC=abort;errMsg='';stick=true;anchored=true;
  if(!opts.voice){renderAll();anchorSoon();}
  const signal=abort.signal;
  let base=useProxy?'':(c.base||p.base).replace(/\/+$/,'');
  let uIn=0,uOut=0,uCacheRead=0,uCacheCreate=0,got=false,completed=false,filtered=false,W=[];
  const push=d=>{
    if(g.stopped)return;
    if(g.docGenMode){g.docBuffer+=d;return}
    msg.content+=d;
    if(opts.voice){
      g.idx=msg.content.length;
      if(opts.onDelta){try{opts.onDelta(d)}catch(e){}}
      return;
    }
    paint();
    if(opts.onDelta){try{opts.onDelta(d)}catch(e){}}
  };
  try{
    await Promise.race([configP,new Promise(r=>setTimeout(r,1500))]);
    if(signal.aborted)return;

    /* ---------- Двухуровневая маршрутизация и определение интентов ---------- */
    const lastText=String(lastUserMsg.content||'');
    const routerCtx=(window.ContextEngine&&typeof ContextEngine.buildRouterContext==='function')?ContextEngine.buildRouterContext(chat,lastText):null;
    if(g.traceId){
      g.traceSummary.query_preview=lastText.slice(0,180);
      g.traceSummary.created_at=g.traceStart;
      trEv('request_received',{seq:1,operation:opts.voice?'voice_turn':(opts.tool?('tool:'+opts.tool):'chat_message'),meta:{selected:chat.model||''}});
    }
    const projSearchNeeded=(chat&&chat.projectId&&typeof shouldNeedD1ProjectSearch==='function')
      ?shouldNeedD1ProjectSearch(chat.projectId,chat.id,lastText,chat.messages.slice(0,n))
      :false;
    const projCovered=(chat&&chat.projectId&&projSearchNeeded&&typeof getProjectSummaryCoveredTerms==='function')
      ?getProjectSummaryCoveredTerms(chat.projectId)
      :[];
    const memPayload={query:lastText.slice(0,1800),chat_id:String(chat.id||'')};
    if(chat&&chat.projectId){
      memPayload.project_id=String(chat.projectId);
      memPayload.project_search_needed=!!projSearchNeeded;
      if(projCovered.length)memPayload.project_covered_terms=projCovered;
    }
    const memP=(tg&&tg.initData&&!opts.voice)
      ?Promise.race([
        cloudJson('POST','/memory/context',memPayload).catch(()=>null),
        new Promise(r=>setTimeout(()=>r(null),1600))
      ])
      :Promise.resolve(null);
    const explicitTool=String(opts.tool||'');
    let wantImg=explicitTool==='img';
    let wantDoc=explicitTool==='doc';
    let wantWeb=explicitTool==='web';
    let webDone=false;
    let decSearchRoute='';

    // Если предыдущее сообщение ассистента — сгенерированное изображение, а пользователь просит переделать / изменить его
    if(!explicitTool&&!opts.allowTextFallback&&!opts.voice&&n>=2){
      const prevA=chat.messages[n-2];
      const prevImg=(prevA&&prevA.role==='assistant'&&Array.isArray(prevA.files))?prevA.files.find(f=>kindOf(f)==='image'):null;
      if(prevImg&&typeof isImgRedoRequest==='function'&&isImgRedoRequest(lastText)){
        const prevUser=(n>=3&&chat.messages[n-3]&&chat.messages[n-3].role==='user')?String(chat.messages[n-3].content||''):'';
        const baseMeta=prevA.imgMeta&&typeof prevA.imgMeta==='object'?prevA.imgMeta:null;
        const basePrompt=(baseMeta&&baseMeta.prompt)||prevUser||lastText;
        const prevHist=(baseMeta&&Array.isArray(baseMeta.history)&&baseMeta.history.length)?baseMeta.history.slice():[basePrompt];
        wantImg=true;
        g.imgEditMode=true;
        g.imgRef={attId:prevImg.id,basePrompt:basePrompt,history:prevHist,meta:baseMeta};
      }
    }
    // Если пользователь прикрепил фото и просит отредактировать / перерисовать — тоже маршрутизируем в image_edit (обход лимита скачиванием блокируется)
    if(!wantImg&&!explicitTool&&!opts.allowTextFallback&&!opts.voice&&lastUserMsg&&Array.isArray(lastUserMsg.attachments)){
      const userImg=lastUserMsg.attachments.find(a=>a&&kindOf(a)==='image'&&a.id);
      if(userImg&&typeof isImgRedoRequest==='function'&&isImgRedoRequest(lastText)){
        wantImg=true;
        g.imgEditMode=true;
      }
    }

    const applySearchRes=sr=>{
      if(!sr)return;
      if(Array.isArray(sr.sources)){
        sr.sources.forEach(item=>{if(item&&item.url)addSource(g,item.url,item.title)});
      }
      if(Array.isArray(sr.results)&&sr.results.length){
        sr.results.forEach(item=>{if(item&&item.url)addSource(g,item.url,item.title)});
      }
      // Бэкенд уже собрал структурированный ответ по найденным данным → показываем его сразу, без второго вызова модели
      if(sr.synthesized&&sr.route&&sr.route!=='default'&&typeof sr.summary==='string'&&sr.summary.trim()){
        const wp={route:sr.route,widget_type:sr.widget_type||null,summary:sr.summary,data:sr.data||null,sources:Array.isArray(sr.sources)?sr.sources:[]};
        g.synth={payload:wp,widget:(sr.widget_type&&window.WidgetRenderer&&WidgetRenderer.isValidWidget(wp))?wp:null,llm:(sr.llm_model?((sr.llm_provider||'managed')+'|'+sr.llm_model):'')};
      }else if(sr.context_text){
        g.searchContext='[Актуальные результаты поиска в сети ('+(sr.model||sr.provider||'web')+'):]\n'+sr.context_text+'\n\n[Инструкция: опирайся на эти актуальные факты при ответе и указывай ссылки на источники там, где это уместно.]';
      }
    };
    const hasProAccess=()=>{
      if(!useProxy)return true;
      if(isAdmin)return true;
      const t=typeof getActiveTier==='function'?getActiveTier():'basic';
      return t==='pro'||t==='ultra'||t==='infinity';
    };
    const promptProGate=async(title,text)=>{
      const a=await notice({icon:'lock',title:title,text:text,
        actions:[{id:'topup',label:'Перейти на Pro / Ultra',kind:'pri'},{id:'settings',label:'Подключить свой API'},{id:'textonly',label:'Ответить текстом',kind:'ghost'}],
        dismiss:'cancel',keepActions:true});
      if(a==='topup'){g.cancelled=true;setTimeout(openWallet,60);return 'stop'}
      if(a==='settings'){g.cancelled=true;setTimeout(openSettings,60);return 'stop'}
      if(a!=='textonly'){g.cancelled=true;return 'stop'}
      return 'textonly';
    };

    if(isSysAuto){
      const locAuto=(!explicitTool&&!wantImg&&!opts.allowTextFallback&&!opts.voice&&typeof clientClassifyTask==='function')?clientClassifyTask(lastText):null;
      const locAutoIntents=(locAuto&&Array.isArray(locAuto.intents))?locAuto.intents:[];
      // Если пользователь явно нажал кнопку «Изображение», просит переделать предыдущее фото или локальный классификатор уверенно распознал генерацию картинки,
      // сразу идём в генерацию изображений (сначала добавленные модели изображений, затем системный API)
      if(explicitTool==='img'||g.imgEditMode||locAutoIntents.indexOf('generate_image')>=0){
        wantImg=true;
        if(g.traceId){
          const skipR=explicitTool==='img'
            ?'Облачный классификатор Decisions не запускался: явно выбрана кнопка «Изображение»'
            :(g.imgEditMode
              ?'Облачный классификатор Decisions не запускался: повторная правка сгенерированного изображения'
              :'Облачный классификатор Decisions не запускался: локальный классификатор уверенно распознал генерацию изображения');
          g.traceSummary.routing_type=explicitTool==='img'?'explicit_tool':'system_auto';
          g.traceSummary.classifier_engine=explicitTool==='img'?'skipped':'local';
          g.traceSummary.classifier_skip_reason=skipR;
          trEv('classification_skipped',{seq:10,operation:g.imgEditMode?'image_redo_shortcut':'image_shortcut',provider:'local',model:explicitTool==='img'?'explicit_tool':'client_regex',status:'skipped',reason:skipR});
        }
      }else{
        const applyAutoCandidate=cand=>{
          if(!cand)return;
          pid=cand.pid;
          model=cand.model;
          p=(cand.routed&&cand.proxyProv&&PROV[cand.proxyProv])?PROV[cand.proxyProv]:provOf(pid);
          c=S.providers[pid]||{};
          mg=pid==='managed';
          useProxy=!!cand.useProxy;
          proxyProv=cand.proxyProv||'';
          base=useProxy?'':((c.base||p.base||'').replace(/\/+$/,''));
          caps=capsFor(proxyProv||pid,model);
          g.pid=pid;
          g.proxyProv=proxyProv;
          g.model=model;
          g.routed=!!cand.routed;
          g.maxPrice=cand.maxPrice||null;
          msg.model=(proxyProv||pid)+'|'+model;
          g.noStreamUsage=false;g.noCacheControl=false;g.foldSystem=false;g.voiceReasoningLow=false;g.noVoiceFast=false;g.compatTried=false;g.transientRetried=false;
          if(g.traceId){
            g.traceSummary.final_provider=proxyProv||pid;
            g.traceSummary.final_model=model;
          }
        };
        g.applyAutoCandidate=applyAutoCandidate;

        const isDirectDoc=!opts.voice&&(explicitTool==='doc'||(!explicitTool&&!opts.allowTextFallback&&locAutoIntents.indexOf('generate_document')>=0));
        if(isDirectDoc)wantDoc=true;
        const preSlot=opts.voice?'simple_chat':(isDirectDoc?'coding':((locAuto&&locAuto.task)||'simple_chat'));
        const preChain=buildAutoTextCandidates(null,preSlot);
        const preAdded=preChain.find(x=>x.source==='added')||null;
        const canDirectAdded=!!(preAdded&&(
          opts.voice||
          isDirectDoc||
          (!explicitTool&&!opts.allowTextFallback&&!locAutoIntents.length&&!mightNeedCloudTools(lastText))
        ));

        if(canDirectAdded){
          // Текст, голосовой чат и документы в режиме «Авто»: сначала добавленные модели из списка пользователя,
          // при отказе — следующая добавленная, и только при отказе всех — системный API Worker / openrouter/free
          g.slot=preSlot;
          g.autoChain=preChain;
          g.autoIdx=0;
          g.needLazySysFallback=true;
          applyAutoCandidate(preChain[0]);
          if(g.traceId){
            g.traceSummary.routing_type=opts.voice?'voice':(explicitTool==='doc'?'explicit_tool':'system_auto');
            g.traceSummary.classifier_engine='local';
            g.traceSummary.slot_operation='slot:'+preSlot;
            g.traceSummary.initial_provider=proxyProv||pid;
            g.traceSummary.initial_model=model;
            trEv('model_selected',{
              seq:20,
              source_mode:useProxy?'managed':'byok',
              operation:'slot:'+preSlot,
              provider:proxyProv||pid,
              model:model,
              status:'ok',
              reason:'Выбор добавленной модели из списка чата'+(opts.voice?' (голосовой чат)':(isDirectDoc?' (документ)':'')),
              meta:{slot:preSlot,task:preSlot,candidates:preChain.length}
            });
          }
        }else{
          // Уровень 1: Системная маршрутизация Decisions (ТОЛЬКО подписка / админ)
          const vCacheKey=(isAdmin?'admin':(typeof getActiveTier==='function'?getActiveTier():'basic'));
          const vCached=(opts.voice&&window._voiceAutoCache&&window._voiceAutoCache.key===vCacheKey&&(Date.now()-window._voiceAutoCache.ts<180000))?window._voiceAutoCache.dec:null;
          const forceIntent=explicitTool==='doc'||locAutoIntents.indexOf('generate_document')>=0
            ?'generate_document'
            :(explicitTool==='web'||locAutoIntents.indexOf('web_search')>=0?'web_search':'');
          const canParallelWeb=forceIntent==='web_search'&&!opts.noWeb&&hasProAccess();
          if(canParallelWeb)setGenStatus(g,'searching');
          const chatMeta={chat_id:String(chat.id||''),chat_title:String(chat.title||'').slice(0,80)};
          const decBody=Object.assign(
            {text:lastText,turn_id:g.turnId},
            routerCtx?{router_context:{summary:routerCtx.summary,recent_messages:routerCtx.recent_messages}}:{},
            chatMeta,
            forceIntent?{force_intent:forceIntent}:{},
            opts.voice?{fast_voice:true}:{},
            (preAdded&&!opts.voice)?{preferred_added:{provider:preAdded.proxyProv||preAdded.pid,model:preAdded.model}}:{}
          );
          const decP=vCached
            ?Promise.resolve(vCached)
            :cloudJson('POST','/route/decide',decBody,g.traceId);
          const webTargetM=preAdded?preAdded.model:(model&&model!=='auto'?model:'');
          const webP=canParallelWeb
            ?cloudJson('POST','/search/web',Object.assign({query:lastText,system:sysPrompt(),turn_id:g.turnId},chatMeta,webTargetM?{target_model:webTargetM}:{}),g.traceId).then(r=>({ok:true,r:r}),e=>({ok:false,e:e}))
            :null;
          const dec=await decP;
          if(signal.aborted)return;
          if(opts.voice&&!vCached&&dec&&dec.route&&dec.route.model){
            window._voiceAutoCache={key:vCacheKey,ts:Date.now(),dec:dec};
          }
          if(dec&&dec.search_route)decSearchRoute=String(dec.search_route);
          if(dec&&dec.decision_model)g.decisionModel=String(dec.decision_model);
          if(dec&&dec.engine)g.decisionEngine=String(dec.engine);
          if(webP){
            const wr=await webP;
            if(signal.aborted)return;
            webDone=true;
            if(wr.ok)applySearchRes(wr.r);
            else if(explicitTool==='web')toast((wr.e&&wr.e.raw)||'Не удалось выполнить поиск в сети, отвечаю без поиска');
            setGenStatus(g,'');
          }
          const decIntents=Array.isArray(dec.intents)?dec.intents:[];
          if(!explicitTool&&!opts.allowTextFallback&&!opts.voice){
            if(decIntents.indexOf('generate_image')>=0)wantImg=true;
            if(decIntents.indexOf('generate_document')>=0||locAutoIntents.indexOf('generate_document')>=0)wantDoc=true;
            if(decIntents.indexOf('web_search')>=0||locAutoIntents.indexOf('web_search')>=0)wantWeb=true;
          }
          g.slot=dec.slot||'';
          if(g.traceId&&g.slot)g.traceSummary.slot_operation='slot:'+g.slot;
          // Для ВСЕХ текстовых/голосовых/документных/поисковых запросов в режиме «Авто»:
          // сначала пробуем добавленные модели из списка выбора в чате, при отказе — следующую, затем системные API Worker
          if(!wantImg){
            const chain=buildAutoTextCandidates(dec,g.slot||(wantDoc?'coding':'simple_chat'));
            if(chain.length){
              g.autoChain=chain;
              g.autoIdx=0;
              applyAutoCandidate(chain[0]);
              if(g.traceId){
                g.traceSummary.initial_provider=proxyProv||pid;
                g.traceSummary.initial_model=model;
              }
            }
          }
          if(!g.autoChain){
            if(dec.route&&dec.route.model){
              const rProv=dec.route.provider||'';
              model=dec.route.model;
              proxyProv=rProv;
              if(rProv&&PROV[rProv])p=PROV[rProv];
              caps=capsFor(rProv||'managed',model);
              g.model=model;
              g.routed=true;
              g.maxPrice=(dec.route.max_price!=null&&Number(dec.route.max_price)>0)?Number(dec.route.max_price):null;
              msg.model=(rProv||'managed')+'|'+model;
              if(g.traceId){
                if(!g.traceSummary.initial_provider)g.traceSummary.initial_provider=rProv||'managed';
                if(!g.traceSummary.initial_model)g.traceSummary.initial_model=model;
              }
            }else{
              const fb=avail().find(x=>x!=='managed|auto'&&(x.indexOf('managed|')===0||(isAdmin&&isAdminServerProv(splitM(x)[0]))));
              if(fb){
                const fpm=splitM(fb);
                pid=fpm[0];model=fpm[1];p=provOf(pid);c=S.providers[pid];mg=pid==='managed';useProxy=mg||isAdminServerProv(pid);proxyProv=mg?'':pid;caps=capsFor(pid,model);
                g.pid=pid;g.model=model;msg.model=fb;
                trEv('fallback',{seq:55,operation:'client_route_fallback',provider:proxyProv||pid,model:model,status:'fallback',reason:'/route/decide не вернул модель — выбрана первая доступная системная модель'});
              }
            }
          }
        }
      }
    }else if(!useProxy&&S.byokRouting&&S.byokRouting.enabled&&!opts.voice){
      // Уровень 2: BYOK Smart Auto-Routing (НИКОГДА не вызывает системную Decisions-модель за счёт админа)
      const br=normByokRouting(S.byokRouting);
      if(g.traceId){
        g.traceSummary.source_mode='byok';
        g.traceSummary.routing_type='byok_auto';
        trEv('classification_start',{seq:10,source_mode:'byok',operation:'byok_dispatcher',provider:br.dispatcher==='local'?'local':splitM(br.dispatcher)[0],model:br.dispatcher==='local'?'regex_rules':splitM(br.dispatcher)[1]});
      }
      const dec=await classifyByokDispatcher(br.dispatcher,lastText,signal,routerCtx);
      if(signal.aborted)return;
      if(g.traceId){
        if(dec.disp_failed){
          trEv('classification_error',{seq:12,source_mode:'byok',operation:'byok_dispatcher',provider:dec.disp_provider||'',model:dec.disp_model||'',status:'error',duration_ms:dec.duration_ms||0,reason:dec.fail_reason||'Сбой BYOK диспетчера'});
          trEv('fallback',{seq:13,source_mode:'byok',operation:'local_classifier',provider:'local',model:'regex_rules',status:'fallback',reason:'Диспетчер BYOK не ответил — локальный fallback',meta:{task:dec.task,intents:dec.intents||[]}});
          g.traceSummary.classifier_engine='local';
        }else{
          trEv('classification_done',{seq:12,source_mode:'byok',operation:dec.engine==='byok-dispatcher'?'byok_dispatcher':'local_classifier',provider:dec.disp_provider||'local',model:dec.disp_model||'regex_rules',status:dec.fallback_from?'fallback':'ok',duration_ms:dec.duration_ms||0,reason:dec.skip_reason||'',meta:{task:dec.task,intents:dec.intents||[]}});
          g.traceSummary.classifier_engine=dec.engine||'local';
          if(dec.skip_reason)g.traceSummary.classifier_skip_reason=dec.skip_reason;
        }
      }
      const decIntents=Array.isArray(dec.intents)?dec.intents:[];
      if(!explicitTool&&!opts.allowTextFallback){
        if(decIntents.indexOf('generate_image')>=0)wantImg=true;
        if(decIntents.indexOf('generate_document')>=0)wantDoc=true;
        if(decIntents.indexOf('web_search')>=0)wantWeb=true;
      }
      g.slot=dec.task||'';
      if(!wantImg){
        const targetSpec=dec.task==='simple_chat'?br.simple:br.coding;
        if(targetSpec){
          const tm=splitM(targetSpec),tpid=tm[0],tmodel=tm[1];
          if(tpid&&tmodel&&tpid!=='managed'&&!isAdminServerProv(tpid)&&isAvail(tpid)&&!PROV[tpid].audioOnly&&!PROV[tpid].searchOnly){
            pid=tpid;model=tmodel;p=PROV[pid];c=S.providers[pid];base=(c.base||p.base).replace(/\/+$/,'');caps=capsFor(pid,model);
            g.pid=pid;g.model=model;msg.model=pid+'|'+model;
          }
        }
        trEv('model_selected',{seq:18,source_mode:'byok',operation:'byok_slot:'+(dec.task||'simple_chat'),provider:pid,model:model,status:'ok'});
        g.traceSummary.initial_provider=pid;g.traceSummary.initial_model=model;
      }
    }else if(!explicitTool&&!opts.allowTextFallback&&!opts.voice&&typeof clientClassifyTask==='function'){
      // Авто-детекция интентов даже при ручном выборе конкретной модели
      const loc=clientClassifyTask(lastText);
      const li=Array.isArray(loc.intents)?loc.intents:[];
      if(li.indexOf('generate_image')>=0)wantImg=true;
      if(li.indexOf('generate_document')>=0)wantDoc=true;
      if(li.indexOf('web_search')>=0)wantWeb=true;
      if(g.traceId){
        const skipReason='Облачный Decisions не запускался: модель выбрана вручную ('+(proxyProv||pid)+'|'+model+')';
        g.traceSummary.routing_type='manual';
        g.traceSummary.classifier_engine=li.length?'local_intents':'skipped';
        g.traceSummary.classifier_skip_reason=skipReason;
        trEv('classification_skipped',{seq:10,operation:'manual_model',provider:proxyProv||pid,model:model,status:'skipped',reason:skipReason,meta:li.length?{local_intents:li}:{}});
        trEv('model_selected',{seq:15,operation:'manual_selection',provider:proxyProv||pid,model:model,status:'ok'});
      }
    }else if(g.traceId){
      const skipReason=opts.voice
        ?'Классификатор не запускался: живой голосовой режим (используется текущая модель чата)'
        :(explicitTool
          ?('Классификатор не запускался: явно выбран инструмент «'+explicitTool+'» при ручной модели')
          :'Классификатор не запускался: повтор с текстовым режимом');
      g.traceSummary.routing_type=opts.voice?'voice':(explicitTool?'explicit_tool':'manual');
      g.traceSummary.classifier_engine='skipped';
      g.traceSummary.classifier_skip_reason=skipReason;
      trEv('classification_skipped',{seq:10,operation:opts.voice?'voice_mode':'explicit_mode',provider:proxyProv||pid,model:model,status:'skipped',reason:skipReason});
      trEv('model_selected',{seq:15,operation:'selected_model',provider:proxyProv||pid,model:model,status:'ok'});
    }

    /* ---------- Обработка интента: Генерация изображения (сначала добавленные модели из списка, затем системный API) ---------- */
    if(!wantImg&&!opts.allowTextFallback&&!opts.voice&&!isSysAuto&&((p&&p.id==='openrouter')||proxyProv==='openrouter')&&isOpenRouterImagesOnlyClient(model)){
      wantImg=true;
    }
    if(wantImg){
      const allowSysImg=useProxy&&hasProAccess();
      const prefImgMeta=g.imgRef?g.imgRef.meta:((!isSysAuto&&isImageModelCandidate(model))?{provider:proxyProv||pid,model:model,fromSystem:useProxy}:null);
      const imgChain=buildAutoImageCandidates(prefImgMeta,allowSysImg);
      if(!imgChain.length){
        if(useProxy){
          const resGate=await promptProGate('Генерация изображений — на Pro / Ultra','Генерация изображений на системных ключах доступна на тарифах Pro, Ultra и Бесконечность.');
          if(resGate==='stop')return;
          wantImg=false;
        }else{
          const a=await notice({icon:'info',title:'Нужен API-ключ для изображений или Pro / Ultra',
            text:'Для генерации изображений подключите API-ключ OpenRouter, Google Gemini или OpenAI в настройках либо перейдите на тариф Pro / Ultra.',
            actions:[{id:'settings',label:'Открыть настройки',kind:'pri'},{id:'switch_sub',label:'Перейти на подписку'},{id:'textonly',label:'Ответить текстом',kind:'ghost'}],
            dismiss:'cancel',keepActions:true});
          if(a==='settings'){g.cancelled=true;setTimeout(openSettings,60);return}
          if(a==='switch_sub'){g.cancelled=true;setTimeout(switchToSubscription,60);return}
          if(a!=='textonly'){g.cancelled=true;return}
          wantImg=false;
        }
      }else{
        g.imgChain=imgChain;
        g.sysImgGen=true;
        const firstC=imgChain[0];
        if(firstC.kind==='byok'){
          pid=firstC.id;model=firstC.model;p=PROV[pid];c=S.providers[pid]||{};base=firstC.base;
          g.pid=pid;g.model=model;msg.model=pid+'|'+model;
          trEv('model_selected',{seq:19,source_mode:'byok',operation:'added_image_selection',provider:pid,model:model,status:'ok',meta:{candidates:imgChain.length}});
          g.traceSummary.initial_provider=pid;g.traceSummary.initial_model=model;
        }else{
          g.model=firstC.model||'image';
          msg.model=(firstC.provider||'managed')+'|'+(firstC.model||'image');
        }
        setGenStatus(g,'imggen');
      }
    }

    /* ---------- Обработка интента: Единый поисковый шлюз ---------- */
    if(wantWeb&&!wantImg&&!opts.noWeb&&!webDone){
      if(useProxy&&!hasProAccess()){
        if(explicitTool==='web'){
          const resGate=await promptProGate('Поиск в сети — на Pro / Ultra','Единый системный поиск в сети доступен на тарифах Pro, Ultra и Бесконечность.');
          if(resGate==='stop')return;
        }
        wantWeb=false;
      }else if(!useProxy){
        const sKeys=typeof byokSearchKeys==='function'?byokSearchKeys():{};
        if(!Object.keys(sKeys).length){
          if(explicitTool==='web'){
            const a=await notice({icon:'info',title:'Нужен API-ключ поиска или Pro / Ultra',
              text:'Вставьте ключ Exa, Tavily, Brave Search, Serper, OpenRouter, Google Gemini или OpenAI в Профиле («Ручная настройка API») — поиск заработает автоматически. Либо перейдите на Pro / Ultra.',
              actions:[{id:'settings',label:'Открыть настройки',kind:'pri'},{id:'switch_sub',label:'Перейти на подписку'},{id:'textonly',label:'Ответить без поиска',kind:'ghost'}],
              dismiss:'cancel',keepActions:true});
            if(a==='settings'){g.cancelled=true;setTimeout(openSettings,60);return}
            if(a==='switch_sub'){g.cancelled=true;setTimeout(switchToSubscription,60);return}
            if(a!=='textonly'){g.cancelled=true;return}
          }
          wantWeb=false;
        }
      }
      if(wantWeb){
        setGenStatus(g,'searching');
        try{
          const sr=useProxy
            ?await cloudJson('POST','/search/web',Object.assign({query:lastText,system:sysPrompt(),turn_id:g.turnId,chat_id:String(chat.id||''),chat_title:String(chat.title||'').slice(0,80)},decSearchRoute?{route:decSearchRoute}:{},g.slot?{slot:g.slot}:{},g.decisionModel?{decision_model:g.decisionModel}:{},g.decisionEngine?{decision_engine:g.decisionEngine}:{},model&&model!=='auto'?{target_model:model}:{}),g.traceId)
            :await cloudJson('POST','/byok/search',{query:lastText,keys:(typeof byokSearchKeys==='function'?byokSearchKeys():{}),system:sysPrompt(),llm:(p&&p.id&&model?{provider:p.id,model:model,key:String((c&&c.key)||'').trim(),base:(c&&c.base&&c.base!==p.base)?String(c.base):''}:undefined)},g.traceId);
          if(signal.aborted)return;
          applySearchRes(sr);
        }catch(se){
          trEv('fallback',{seq:95,operation:'web_search_fallback',status:'fallback',reason:((se&&se.raw)||'Поиск в сети завершился ошибкой — ответ без поиска')});
          if(explicitTool==='web')toast((se&&se.raw)||'Не удалось выполнить поиск в сети, отвечаю без поиска');
        }
        setGenStatus(g,'');
      }
    }

    /* ---------- Обработка интента: Генерация документа (по умолчанию .docx; остальные форматы — по требованию в просмотре) ---------- */
    if(wantDoc&&!wantImg&&window.DocGen){
      if(useProxy&&!hasProAccess()){
        const resGate=await promptProGate('Генерация документов — на Pro / Ultra','Создание документов (.docx, .pdf, .txt, .pages) на системных ключах доступно на тарифах Pro, Ultra и Бесконечность.');
        if(resGate==='stop')return;
        wantDoc=false;
      }else{
        g.docGenMode=true;
        g.docFormat='docx';
        g.sysOverride=DocGen.buildDocSystemPrompt('docx');
        setGenStatus(g,'docgen');
      }
    }

    const memRes=await memP;
    if(signal.aborted)return;
    if(memRes&&memRes.ok){
      if(typeof MEM==='object'){
        MEM.settings={auto_remember:memRes.auto_remember!==false,cross_chat:memRes.cross_chat!==false};
        if(typeof memRes.facts_count==='number')MEM.count=memRes.facts_count;
      }
      if(memRes.facts_prompt)g.memoryPrompt=memRes.facts_prompt;
      if(memRes.past_context)g.pastContext=memRes.past_context;
      if(memRes.summary&&(Number(memRes.summary_covered)||0)>=g.summaryCovered){
        g.chatSummary=memRes.summary;
        g.summaryCovered=Number(memRes.summary_covered)||0;
        chat.summary=memRes.summary;
        chat.summaryCovered=g.summaryCovered;
      }
    }
    if(chat&&chat.projectId&&typeof buildProjectContextBlock==='function'){
      try{
        const projCtx=await buildProjectContextBlock(chat.projectId,chat.id,{
          query:lastText,
          currentMsgs:chat.messages.slice(0,n),
          existingContextText:[g.memoryPrompt,g.chatSummary].filter(Boolean).join('\n'),
          d1HistoryContext:(memRes&&memRes.project_history_context)||''
        });
        if(signal.aborted)return;
        if(projCtx)g.pastContext=[projCtx,g.pastContext].filter(Boolean).join('\n\n').trim();
      }catch(e){}
    }
    if(!g.sysImgGen){
      const CE=window.ContextEngine;
      if(CE&&typeof CE.buildModelContext==='function'){
        const priorMsgs=chat.messages.slice(0,n);
        const refHits=(!g.docGenMode&&typeof CE.detectReferencedArtifacts==='function')
          ?CE.detectReferencedArtifacts(lastText,priorMsgs)
          :[];
        const ephDocs=[];
        for(const hit of refHits){
          if(signal.aborted)return;
          try{
            let txt='';
            if(hit.kind==='doc'){
              if(typeof docGetText==='function')txt=await docGetText(hit.id);
              if(!txt&&hit.docData&&window.DocGen&&typeof DocGen.buildReadableText==='function'){
                txt=DocGen.buildReadableText(hit.docData)||'';
              }
            }else if(hit.kind==='att'&&hit.att){
              if(typeof fileGetTextBlob==='function'){
                const tb=await fileGetTextBlob(hit.att);
                if(tb)txt=await blobText(tb);
              }
              if(!txt&&typeof getAttReadableText==='function'){
                const r=await getAttReadableText(hit.att);
                txt=(r&&r.text)||'';
              }
            }
            if(txt&&txt.trim()){
              ephDocs.push({id:hit.id,title:hit.title,text:txt.trim()});
            }
          }catch(e){}
        }
        if(signal.aborted)return;
        g.ephemeralDocs=ephDocs;
        const builtCtx=CE.buildModelContext({
          rawMessages:priorMsgs,
          currentUserMsg:lastUserMsg,
          staticSystem:g.sysOverride||sysPrompt(),
          memoryPrompt:g.memoryPrompt,
          chatSummary:g.chatSummary,
          summaryCovered:g.summaryCovered,
          pastContext:g.pastContext,
          ephemeralDocs:ephDocs,
          searchContext:g.searchContext,
          providerId:(p&&p.id)||proxyProv||pid,
          providerType:(p&&p.type)||'oai',
          model:model,
          noCacheControl:!!g.noCacheControl
        });
        g.builtCtx=builtCtx;
        g.ctxStats=builtCtx.stats;
        activeHist=builtCtx.windowMessages;
        g.hist=activeHist;
        if(typeof CE.logContextMetrics==='function')CE.logContextMetrics('pre_request',builtCtx.stats);
        if(g.traceId&&builtCtx.stats){
          const st=builtCtx.stats;
          trEv('context_built',{seq:195,operation:'context_builder',meta:{
            raw_est_tok:st.rawEstTokens,sent_est_tok:st.builtEstTokens,saved_est_tok:st.savedEstTokens,
            saved_pct:st.savedPct,raw_msgs:st.rawMsgCount,win_msgs:st.windowMsgCount,
            has_summary:st.summaryUsed,cache_bp:st.cacheControlEnabled,
            eph_docs:st.ephemeralDocsCount,eph_search:st.ephemeralSearchChars
          }});
        }
      }else{
        activeHist=applyWorkingMemory(chat,activeHist,model,g);
        g.hist=activeHist;
      }
    }

    const limitMb=p.type==='anthropic'?28:p.type==='gemini'?18:24;
    const prepareWire=async(pdfAsText,isFallback)=>{
      const skip=(a,isLast)=>{
        const k=kindOf(a);if(k==='text')return false;
        if(opts.noMedia)return true;
        if(opts.noOld&&!isLast)return true;
        if(k==='pdf'&&pdfAsText)return false;   // при конвертации PDF в текст включаем и прошлые PDF (с учётом бюджета контекста)
        if(opts.force&&isLast)return false;
        return !isLast&&(k==='image'?caps.img!==true:caps.pdf!==true);
      };
      const built=await wireHist(activeHist,{
        limitMb:limitMb,
        skip:skip,
        pdfAsText:pdfAsText,
        canVision:caps.img!==false,
        onConvert:()=>setGenStatus(g,'converting')
      });
      if(signal.aborted)return false;
      setGenStatus(g,(g.sysImgGen||g.byokImgDirect)?'imggen':((g.webMode&&g.webMode!=='native')?'searching':(g.docGenMode?'docgen':'')));
      if(!isFallback){
        const lost=built.info.missing.filter(x=>x.last);
        if(lost.length){
          const a=await notice({icon:'file',title:'Файл больше недоступен',
            text:'«'+lost.map(x=>x.name).join('», «')+'» больше не хранится на этом устройстве (память приложения была очищена). Модель его не увидит.',
            tips:['Можно отправить сообщение без этого файла или приложить файл заново.'],
            actions:[{id:'go',label:'Отправить без файла',kind:'pri'},{id:'cancel',label:'Отмена',kind:'ghost'}],dismiss:'cancel'});
          if(a!=='go'){g.cancelled=true;return false}
        }
      }
      const scans=built.info.scanBlocked.filter(x=>x.last);
      if(scans.length){
        const a=await notice({icon:'file',title:'PDF оказался сканом без текста',
          text:'«'+scans.map(x=>x.name).join('», «')+'» состоит из отсканированных страниц без текстового слоя. Модель «'+model+'» работает только с текстом и не сможет его прочитать.',
          tips:['Выберите модель с поддержкой PDF или изображений (например, Claude, Gemini, GPT-4o / GPT-5).'],
          actions:[{id:'model',label:'Выбрать другую модель',kind:'pri'},{id:'nomedia',label:'Отправить без PDF'},{id:'cancel',label:'Отмена',kind:'ghost'}],dismiss:'cancel'});
        if(a==='model'){g.cancelled=true;setTimeout(openPicker,60);return false}
        if(a==='nomedia'){opts.noMedia=true;return prepareWire(pdfAsText,true)}
        g.cancelled=true;return false;
      }
      const pErrs=built.info.pdfErrors.filter(x=>x.last);
      if(pErrs.length){
        const a=await notice({icon:'file',title:'Не удалось извлечь текст из PDF',
          text:'Модель «'+model+'» не читает PDF напрямую, а извлечь текст из «'+pErrs.map(x=>x.name).join('», «')+'» не получилось.',
          tips:['Возможно, файл защищён паролем или повреждён. Выберите модель с нативной поддержкой PDF (Claude, Gemini, GPT) или отправьте сообщение без файла.'],
          details:'Раздел: chat/pdf_extract\nСервис: '+provName(pid)+'\nМодель: '+model+'\nФайлы: '+pErrs.map(x=>x.name).join(', ')+'\nТип: pdf_extract · '+new Date().toLocaleString('ru-RU'),
          errKind:'pdf_extract',
          isError:true,
          actions:[{id:'model',label:'Выбрать другую модель',kind:'pri'},{id:'nomedia',label:'Отправить без PDF'},{id:'cancel',label:'Отмена',kind:'ghost'}],dismiss:'cancel'});
        if(a==='model'){g.cancelled=true;setTimeout(openPicker,60);return false}
        if(a==='nomedia'){opts.noMedia=true;return prepareWire(pdfAsText,true)}
        g.cancelled=true;return false;
      }
      W=built;
      const ephText=(g.builtCtx&&g.builtCtx.ephemeralSuffix)||g.searchContext||'';
      if(ephText&&W.length){
        const lastW=W[W.length-1];
        if(lastW&&lastW.role==='user'){
          lastW.text=(lastW.text?(lastW.text+'\n\n'):'')+ephText;
        }
      }
      g.kinds=[];
      W.forEach(m=>m.files.forEach(f=>{if(g.kinds.indexOf(f.kind)<0)g.kinds.push(f.kind)}));
      if(built.info.dropped.length)toast('Старые вложения не переданы модели: не хватило места в запросе');
      else if(cur===chat&&built.info.convertedPdfs.some(x=>x.last)){
        const hasImgs=built.info.convertedPdfs.some(x=>x.last&&x.mode==='images');
        if(isFallback)toast(hasImgs?'Модель не читает PDF — скан отправлен как фото':'Модель не читает PDF — файл сконвертирован в текст');
        else if(hasImgs)toast('PDF оказался сканом — страницы отправлены как фото');
        else toast('PDF сконвертирован в текст для этой модели');
      }
      return true;
    };
    const initialPdfAsText=!opts.force&&caps.pdf===false;
    if(initialPdfAsText)g.pdfConverted=true;
    if(!(await prepareWire(initialPdfAsText,false)))return;
    if(signal.aborted)return;

    const resolveBuiltCtx=()=>{
      if(g.sysOverride)return {block1:g.sysOverride,block2:''};
      if(g.builtCtx)return g.builtCtx;
      const sumBlk=g.chatSummary?('[Краткое резюме предыдущей части диалога:]\n'+g.chatSummary):'';
      return {block1:sysPrompt(),block2:[g.memoryPrompt,sumBlk,g.pastContext].filter(Boolean).join('\n\n').trim()};
    };

    const runProvider=async activeWm=>{
      const think=thinkFilter(push,()=>setGenStatus(g,'thinking'));
      if(g.imgChain&&g.imgChain.length){
        let refPayload=(g.imgRef&&g.imgRef.attId)?await prepareRefImage(g.imgRef.attId):null;
        if(!refPayload&&lastUserMsg&&Array.isArray(lastUserMsg.attachments)){
          const attImg=lastUserMsg.attachments.find(a=>a&&kindOf(a)==='image'&&a.id);
          if(attImg)refPayload=await prepareRefImage(attImg.id);
        }
        const ctxPrompt=g.imgRef?buildImgContextPrompt(g.imgRef.basePrompt,g.imgRef.history,lastText):lastText.slice(0,4000);
        let lastImgErr=null;
        let result=null;
        for(let ci=0;ci<g.imgChain.length;ci++){
          const cand=g.imgChain[ci];
          if(signal.aborted)return;
          if(ci>0){
            trEv('model_switch',{
              seq:205+ci,
              source_mode:cand.kind==='byok'?'byok':'managed',
              operation:cand.kind==='byok'?'image_added_failover':'image_system_fallback',
              provider:cand.kind==='byok'?cand.id:(cand.provider||'managed'),
              model:cand.model||'image',
              status:'fallback',
              reason:'Отказ предыдущей модели изображений — мгновенное переключение'
            });
          }
          try{
            if(cand.kind==='byok'){
              const tByok=Date.now();
              trEv('provider_request',{seq:210+ci,source_mode:'byok',operation:'byok_image_generation',provider:cand.id,model:cand.model});
              const r=await editImageViaByok(cand,ctxPrompt,lastText,refPayload,signal);
              if(signal.aborted)return;
              trEv('provider_response',{seq:212+ci,source_mode:'byok',operation:'byok_image_generation',provider:cand.id,model:cand.model,status:'ok',duration_ms:Date.now()-tByok});
              result={images:[{mime:r.mime||'image/png',b64:r.b64}],text:'',provider:r.provider||cand.id,model:r.model||cand.model,fromSystem:false};
              break;
            }else{
              const isEditReq=!!(g.imgEditMode||g.imgRef||refPayload);
              const reqBody=Object.assign(
                {prompt:ctxPrompt,turn_id:g.turnId,chat_id:String(chat.id||''),chat_title:String(chat.title||'').slice(0,80),slot:isEditReq?'image_edit':'image'},
                isEditReq?{is_edit:true,edit_prompt:lastText.slice(0,2000)}:{},
                (cand.provider&&cand.model)?{preferred_provider:cand.provider,preferred_model:cand.model}:{},
                refPayload?{reference_image:refPayload}:{},
                g.decisionModel?{decision_model:g.decisionModel}:{},
                g.decisionEngine?{decision_engine:g.decisionEngine}:{}
              );
              const j=await cloudJson('POST','/images/generate',reqBody,g.traceId,{timeoutMs:120000,signal:signal});
              if(signal.aborted)return;
              if(j&&Array.isArray(j.images)&&j.images.some(x=>x&&(x.b64||x.url))){
                const resolvedImgs=[];
                for(const im of j.images){
                  const rr=await resolveClientImageItem(im,signal);
                  if(rr&&rr.b64)resolvedImgs.push(rr);
                }
                if(signal.aborted)return;
                if(resolvedImgs.length){
                  result={images:resolvedImgs,text:j.text||'',provider:j.provider||'managed',model:j.model||cand.model||'',fromSystem:true};
                  break;
                }
              }
              throw new Error((j&&j.text)||'Модель не вернула изображение');
            }
          }catch(err){
            if(signal.aborted)return;
            lastImgErr=err;
            if(cand.kind==='byok'){
              trEv('provider_error',{seq:213+ci,source_mode:'byok',operation:'byok_image_generation',provider:cand.id,model:cand.model,status:'error',reason:String((err&&(err.raw||err.message))||'Ошибка генерации').slice(0,180)});
            }
            if(err&&err.cloud&&(err.code==='no_credits'||err.code==='guardrail_blocked'||err.code==='pro_required'||err.code==='tier_required'||err.code==='image_edit_limit'))break;
          }
        }
        if(!result){
          if(lastImgErr)throw lastImgErr;
          throw new Error('Не удалось получить изображение от модели. Попробуйте уточнить описание.');
        }
        await waitMinImgAnim(g.imgAnimStart,signal,1900);
        if(signal.aborted)return;
        if(result.model){
          msg.model=(result.provider||'managed')+'|'+result.model;
          g.traceSummary.final_provider=result.provider||'managed';
          g.traceSummary.final_model=result.model;
        }
        let addedImg=null;
        result.images.forEach(im=>{if(im&&im.b64){const f=addOutFile(g,im.mime||'image/png',im.b64);if(f&&!addedImg)addedImg=f}});
        if(addedImg){
          const nextHist=g.imgRef?g.imgRef.history.concat([lastText]):[lastText];
          msg.imgMeta={
            attId:addedImg.id,
            prompt:g.imgRef?g.imgRef.basePrompt:lastText,
            history:nextHist.slice(-12),
            provider:result.provider||'managed',
            model:result.model||'',
            fromSystem:!!result.fromSystem
          };
          _justRevealImgId=addedImg.id;
          setTimeout(()=>{if(_justRevealImgId===addedImg.id)_justRevealImgId=''},1400);
        }
        if(result.text)think.feed(result.text);
        else if(!msg.files||!msg.files.length)think.feed('Не удалось получить изображение от модели. Попробуйте уточнить описание.');
        think.end();
        return;
      }
      const fastNoThink=!!(g.docGenMode||g.searchContext||g.slot==='simple_chat');
      const noteProxySwitch=res=>{
        if(!useProxy||!res||!res.headers)return;
        const fp=res.headers.get('x-final-provider')||'';
        const fm=res.headers.get('x-final-model')||'';
        if(fm){
          g.traceSummary.final_provider=fp||proxyProv||pid;
          g.traceSummary.final_model=fm;
          if(fm!==model)msg.model=(fp||proxyProv||'managed')+'|'+fm;
        }
      };
      const tProv0=Date.now();
      const ctxBlocks=resolveBuiltCtx();
      const CE=window.ContextEngine;
      if(!useProxy)trEv('provider_request',{seq:210+g.traceSeq,source_mode:'byok',operation:g.docGenMode?'byok_doc_chat':'byok_chat',provider:pid,model:model});
      if(p.type==='oai'){
        const msgs=W.map(m=>m.files.length
          ?{role:m.role,content:(m.text?[{type:'text',text:m.text}]:[]).concat(m.files.map(f=>f.kind==='pdf'
              ?{type:'file',file:{filename:f.name||'document.pdf',file_data:'data:application/pdf;base64,'+f.data}}
              :{type:'image_url',image_url:{url:'data:'+f.type+';base64,'+f.data}}))}
          :{role:m.role,content:m.text});
        let oaiMsgs=msgs;
        if(CE&&typeof CE.formatProviderPayload==='function'){
          const fp=CE.formatProviderPayload({
            providerType:'oai',
            providerId:(p.id||proxyProv||pid),
            model:model,
            builtCtx:ctxBlocks,
            wireMessages:msgs,
            foldSystem:!!g.foldSystem,
            noCacheControl:!!g.noCacheControl
          });
          oaiMsgs=fp.messages;
        }else{
          const sp=[ctxBlocks.block1,ctxBlocks.block2].filter(Boolean).join('\n\n').trim();
          if(sp){
            if(g.foldSystem&&msgs.length){
              const first=msgs[0];
              oaiMsgs=[typeof first.content==='string'
                ?{role:first.role,content:sp+'\n\n'+first.content}
                :{role:first.role,content:[{type:'text',text:sp}].concat(first.content)}].concat(msgs.slice(1));
            }else{
              oaiMsgs=[{role:'system',content:sp}].concat(msgs);
            }
          }
        }
        const body={model:model,messages:oaiMsgs,stream:true};
        if(p.usage&&!g.noStreamUsage)body.stream_options={include_usage:true};
        if(p.id==='openrouter'&&/image/i.test(model))body.modalities=['image','text'];   // модели, которые умеют рисовать
        if(fastNoThink&&!g.noVoiceFast){
          if(p.id==='openrouter'||/openrouter\.ai/i.test(base))body.reasoning={effort:g.voiceReasoningLow?'low':'none',exclude:true};
          else if(p.id==='openai'&&/(^|[\/:-])(o1|o3|o4|gpt-5)/i.test(model))body.reasoning_effort='low';
        }
        const res=useProxy?await managedFetch('chat',model,JSON.stringify(body),signal,g.turnId,proxyProv,g.routed,g.maxPrice,g.traceId,{slot:g.slot,decModel:g.decisionModel,decEngine:g.decisionEngine,chatId:String(chat.id||''),chatTitle:String(chat.title||'').slice(0,80)})
          :await fetch(base+'/chat/completions',{method:'POST',signal:signal,
            headers:Object.assign({'Content-Type':'application/json'},c.key?{Authorization:'Bearer '+c.key}:{}),body:JSON.stringify(body)});
        noteProxySwitch(res);
        if(!res.ok){
          const er=await apiErr(res);
          if(!useProxy)trEv('provider_error',{seq:220+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'error',duration_ms:Date.now()-tProv0,reason:'HTTP '+res.status+': '+String(er.raw||er.message||'').slice(0,180)});
          throw er;
        }
        const onChunk=j=>{
          if(j&&j.error){const er=new Error(pickMsg(j.error)||'Ошибка API');er.raw=er.message;er.status=+(j.error.code||j.error.status)||0;throw er}
          if(Array.isArray(j.citations))j.citations.forEach(ct=>{
            if(typeof ct==='string')addSource(g,ct,'');
            else if(ct&&ct.url)addSource(g,ct.url,ct.title);
          });
          const ch=j.choices&&j.choices[0];
          if(ch){
            const dl=ch.delta||ch.message||{};
            if(dl.reasoning_content||dl.reasoning)setGenStatus(g,'thinking');
            const t=Array.isArray(dl.content)?dl.content.map(x=>(x&&(!x.type||x.type==='text'||x.type==='output_text')&&x.text)||'').join(''):(typeof dl.content==='string'?dl.content:'');
            if(t)think.feed(t);
            (dl.annotations||(ch.message&&ch.message.annotations)||[]).forEach(a=>{
              const uc=a&&(a.url_citation||a);
              if(uc&&uc.url)addSource(g,uc.url,uc.title);
            });
            (dl.images||[]).forEach(im=>{
              const u=im&&((im.image_url&&im.image_url.url)||im.url),mm=/^data:([^;,]+);base64,(.+)$/.exec(u||'');
              if(mm)addOutFile(g,mm[1],mm[2]);
            });
            if(ch.finish_reason==='content_filter')filtered=true;
          }
          if(j.usage&&j.usage.prompt_tokens!=null){
            uIn=j.usage.prompt_tokens;
            uOut=j.usage.completion_tokens||0;
            const pd=j.usage.prompt_tokens_details||j.usage.input_tokens_details;
            const cr=Number((pd&&pd.cached_tokens)||j.usage.cache_read_input_tokens)||0;
            if(cr>0)uCacheRead=Math.max(uCacheRead,cr);
            const cc=Number(j.usage.cache_creation_input_tokens)||0;
            if(cc>0)uCacheCreate=Math.max(uCacheCreate,cc);
            got=true;
          }
        };
        if(/application\/json/i.test(res.headers.get('content-type')||''))onChunk(await res.json());   // сервис ответил без потока
        else await sse(res,onChunk);
        if(!useProxy)trEv('provider_response',{seq:225+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'ok',duration_ms:Date.now()-tProv0});
      }else if(p.type==='anthropic'){
        const wh=W.map(m=>m.files.length
          ?{role:m.role,content:m.files.map(f=>f.kind==='pdf'
              ?{type:'document',source:{type:'base64',media_type:'application/pdf',data:f.data}}
              :{type:'image',source:{type:'base64',media_type:f.type,data:f.data}}).concat(m.text?[{type:'text',text:m.text}]:[])}
          :{role:m.role,content:m.text});
        const body={model:model,max_tokens:Math.max(256,+S.maxTokens||4096),messages:wh,stream:true};
        if(CE&&typeof CE.formatProviderPayload==='function'){
          const fp=CE.formatProviderPayload({
            providerType:'anthropic',
            providerId:(p.id||proxyProv||pid),
            model:model,
            builtCtx:ctxBlocks,
            wireMessages:wh,
            noCacheControl:!!g.noCacheControl
          });
          if(fp.system)body.system=fp.system;
        }else{
          const sp=[ctxBlocks.block1,ctxBlocks.block2].filter(Boolean).join('\n\n').trim();
          if(sp)body.system=sp;
        }
        const res=useProxy?await managedFetch('chat',model,JSON.stringify(body),signal,g.turnId,proxyProv,g.routed,g.maxPrice,g.traceId,{slot:g.slot,decModel:g.decisionModel,decEngine:g.decisionEngine,chatId:String(chat.id||''),chatTitle:String(chat.title||'').slice(0,80)}):await fetch(base+'/v1/messages',{method:'POST',signal:signal,
          headers:{'Content-Type':'application/json','x-api-key':c.key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'},body:JSON.stringify(body)});
        noteProxySwitch(res);
        if(!res.ok){
          const er=await apiErr(res);
          if(!useProxy)trEv('provider_error',{seq:220+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'error',duration_ms:Date.now()-tProv0,reason:'HTTP '+res.status+': '+String(er.raw||er.message||'').slice(0,180)});
          throw er;
        }
        await sse(res,j=>{
          if(j.type==='content_block_start'&&j.content_block){
            const cb=j.content_block;
            if(cb.type==='thinking')setGenStatus(g,'thinking');
          }else if(j.type==='content_block_delta'&&j.delta){
            if(j.delta.type==='thinking_delta')setGenStatus(g,'thinking');
            else if(j.delta.text&&(!j.delta.type||j.delta.type==='text_delta'))think.feed(j.delta.text);
          }else if(j.type==='message_start'&&j.message&&j.message.usage){
            const u=j.message.usage;
            const cr=Number(u.cache_read_input_tokens)||0;
            const cc=Number(u.cache_creation_input_tokens)||0;
            uIn=(Number(u.input_tokens)||0)+cr+cc;
            if(cr>0)uCacheRead=Math.max(uCacheRead,cr);
            if(cc>0)uCacheCreate=Math.max(uCacheCreate,cc);
            got=true;
          }
          else if(j.type==='message_delta'&&j.usage){uOut=j.usage.output_tokens||uOut;got=true;if(j.delta&&j.delta.stop_reason==='refusal')filtered=true}
          else if(j.type==='error'){
            const er=new Error((j.error&&j.error.message)||'Ошибка API');er.raw=er.message;
            er.status=(j.error&&j.error.type==='overloaded_error')?529:(j.error&&j.error.type==='rate_limit_error')?429:0;
            throw er;
          }
        });
        if(!useProxy)trEv('provider_response',{seq:225+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'ok',duration_ms:Date.now()-tProv0});
      }else{
        const body={contents:W.map(m=>({role:m.role==='assistant'?'model':'user',
            parts:m.files.map(f=>({inline_data:{mime_type:f.type,data:f.data}})).concat(m.files.length&&!m.text?[]:[{text:m.text}])})),
          generationConfig:{maxOutputTokens:Math.max(256,+S.maxTokens||4096)}};
        if(/image/i.test(model))body.generationConfig.responseModalities=['TEXT','IMAGE'];   // модели, которые умеют рисовать
        if(fastNoThink&&!g.noVoiceFast&&/gemini-2\.5|gemini-3/i.test(model)){
          body.generationConfig.thinkingConfig={thinkingBudget:/pro/i.test(model)?128:0};
        }
        if(CE&&typeof CE.formatProviderPayload==='function'){
          const fp=CE.formatProviderPayload({
            providerType:'gemini',
            providerId:(p.id||proxyProv||pid),
            model:model,
            builtCtx:ctxBlocks,
            wireMessages:body.contents
          });
          if(fp.systemInstruction)body.systemInstruction=fp.systemInstruction;
        }else{
          const sp=[ctxBlocks.block1,ctxBlocks.block2].filter(Boolean).join('\n\n').trim();
          if(sp)body.systemInstruction={parts:[{text:sp}]};
        }
        const res=useProxy?await managedFetch('chat',model,JSON.stringify(body),signal,g.turnId,proxyProv,g.routed,g.maxPrice,g.traceId,{slot:g.slot,decModel:g.decisionModel,decEngine:g.decisionEngine,chatId:String(chat.id||''),chatTitle:String(chat.title||'').slice(0,80)}):await fetch(base+'/models/'+encodeURIComponent(model)+':streamGenerateContent?alt=sse&key='+encodeURIComponent(c.key),
          {method:'POST',signal:signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        noteProxySwitch(res);
        if(!res.ok){
          const er=await apiErr(res);
          if(!useProxy)trEv('provider_error',{seq:220+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'error',duration_ms:Date.now()-tProv0,reason:'HTTP '+res.status+': '+String(er.raw||er.message||'').slice(0,180)});
          throw er;
        }
        await sse(res,j=>{
          if(j&&j.error){const er=new Error(pickMsg(j.error)||'Ошибка API');er.raw=er.message;er.status=+(j.error.code||j.error.status)||0;throw er}
          const cand=j.candidates&&j.candidates[0],parts=cand&&cand.content&&cand.content.parts;
          if(parts)parts.forEach(x=>{
            if(x.thought){setGenStatus(g,'thinking');return}   // «мысли» модели не показываем, но сообщаем, что она думает
            if(x.text)think.feed(x.text);
            const d=x.inlineData||x.inline_data;
            if(d&&d.data)addOutFile(g,d.mimeType||d.mime_type,d.data);
          });
          if((j.promptFeedback&&j.promptFeedback.blockReason)||(cand&&/SAFETY|PROHIBITED|BLOCKLIST|SPII/.test(cand.finishReason||'')))filtered=true;
          if(j.usageMetadata){
            uIn=j.usageMetadata.promptTokenCount||uIn;
            uOut=(j.usageMetadata.candidatesTokenCount||0)+(j.usageMetadata.thoughtsTokenCount||0);
            const cr=Number(j.usageMetadata.cachedContentTokenCount)||0;
            if(cr>0)uCacheRead=Math.max(uCacheRead,cr);
            got=true;
          }
        });
        if(!useProxy)trEv('provider_response',{seq:225+g.traceSeq,source_mode:'byok',operation:'byok_chat',provider:pid,model:model,status:'ok',duration_ms:Date.now()-tProv0});
      }
      think.end();
      if(!g.stopped&&msg.files&&msg.files.some(f=>kindOf(f)==='image')&&!msg.imgMeta){
        if(g.imgAnimStart)await waitMinImgAnim(g.imgAnimStart,signal,1900);
        const firstImg=msg.files.find(f=>kindOf(f)==='image');
        const nextHist=g.imgRef?g.imgRef.history.concat([lastText]):[lastText];
        msg.imgMeta={attId:firstImg?firstImg.id:'',prompt:g.imgRef?g.imgRef.basePrompt:lastText,history:nextHist.slice(-12),provider:proxyProv||pid,model:model};
        if(firstImg){
          _justRevealImgId=firstImg.id;
          setTimeout(()=>{if(_justRevealImgId===firstImg.id)_justRevealImgId=''},1400);
        }
      }
      if(g.docGenMode&&window.DocGen&&!g.stopped){
        const docObj=DocGen.parseDocJson(g.docBuffer,lastText,'docx');
        const docId=uid();
        const built=DocGen.generateDocFile(docObj,'docx');
        const cleanTxt=(built&&built.readableText)||(typeof DocGen.buildReadableText==='function'?DocGen.buildReadableText(docObj):'');
        let fileId='',fileSize=0;
        if(built&&built.blob){
          addOutBlob(g,built.blob,built.name,built.mime,cleanTxt);
          const docFile=(msg.files||[]).find(f=>kindOf(f)!=='image');
          if(docFile){fileId=docFile.id;fileSize=Number(docFile.size)||built.blob.size}
        }
        if(typeof docSave==='function'){
          g.saves.push(docSave(docId,docObj,cleanTxt));
        }
        const summary=docObj.summary||('Документ «'+docObj.title+'» сформирован. Нажмите на карточку ниже, чтобы открыть, отредактировать или экспортировать его.');
        // Паттерн «Ссылки вместо контента»: в истории храним только компактную ссылку docRef, а полный текст — в IndexedDB
        msg.docRef={
          id:docId,
          title:String(docObj.title||'Документ'),
          subtitle:String(docObj.subtitle||''),
          ext:'docx',
          summary:String(summary).replace(/\s+/g,' ').trim().slice(0,320),
          fileId:fileId,
          size:fileSize
        };
        delete msg.docData;
        g.docGenMode=false;
        msg.content=summary;
        paint();
      }
    };

    const runWithWebFallback=async()=>{
      try{
        await runProvider(g.webMode);
      }catch(e){
        /* OpenRouter: если модель не поддерживает инструмент openrouter:web_search, пробуем универсальный плагин web */
        if(!g.stopped&&g.webMode==='openrouter'&&!msg.content&&!(msg.files&&msg.files.length)&&canWebFallback(e,g)){
          trEv('fallback',{seq:240+g.traceSeq,operation:'openrouter_web_plugin',status:'fallback',reason:'Модель не поддерживает openrouter:web_search — переключение на плагин web'});
          try{
            g.webMode='openrouter-plugin';
            uIn=0;uOut=0;uCacheRead=0;uCacheCreate=0;got=false;filtered=false;
            await runProvider('openrouter-plugin');
            return;
          }catch(e2){e=e2}
        }
        /* Если веб-поиск не прошёл — сразу отправляем обычный запрос, не ломая настройку модели */
        if(!g.stopped&&g.webMode&&g.webMode!=='native'&&!msg.content&&!(msg.files&&msg.files.length)&&canWebFallback(e,g)){
          trEv('fallback',{seq:245+g.traceSeq,operation:'disable_web_fallback',status:'fallback',reason:'Инструмент веб-поиска отклонён моделью — повтор без веб-поиска'});
          g.webMode=null;g.webTier='';g.status='';
          if(cur===chat){
            const idx=chat.messages.indexOf(msg);
            const nEl=idx>=0?box.querySelector('.m.a[data-i="'+idx+'"] .b'):null;
            if(nEl)nEl.innerHTML=statusHtml(g);
          }
          uIn=0;uOut=0;uCacheRead=0;uCacheCreate=0;got=false;filtered=false;
          await runProvider(null);
          if(cur===chat){
            syncWebBtn();
            toast('Веб-поиск не прошёл — отправлен обычный запрос');
          }
          return;
        }
        throw e;
      }
    };

    if(g.synth&&!g.docGenMode&&!g.sysImgGen&&!g.byokImgDirect){
      msg.content=g.synth.payload.summary;
      if(g.synth.widget){msg.widget=g.synth.widget;_justRevealWidgetMsg=msg}
      if(g.synth.llm&&useProxy){
        msg.model=g.synth.llm;
        const sm=splitM(g.synth.llm);
        g.traceSummary.final_provider=sm[0]||'managed';
        g.traceSummary.final_model=sm[1]||g.synth.llm;
      }
      got=true;completed=true;
      setGenStatus(g,'');
      paint();
    }
    const maxGuard=Math.max(12,(g.autoChain?g.autoChain.length:0)+12);
    for(let guard=0;guard<maxGuard&&!completed;guard++){
      try{
        uIn=0;uOut=0;uCacheRead=0;uCacheCreate=0;got=false;filtered=false;
        await runWithWebFallback();
        if(!g.stopped&&!msg.content&&!(msg.files&&msg.files.length)&&!filtered&&(g.needLazySysFallback||(g.autoChain&&g.autoIdx+1<g.autoChain.length))){
          const er=new Error('empty');er.kind='empty';throw er;
        }
        completed=true;
        break;
      }catch(e){
        if(g.stopped||signal.aborted||msg.content||(msg.files&&msg.files.length))throw e;
        const errKind=classify(e,genCtx(g));
        const rawMsg=String((e&&(e.raw||e.message))||'');
        /* 1) Модель не поддерживает нативный PDF → запоминаем и конвертируем в текст */
        if(canPdfFallback(e,g)){
          if(errKind==='nofiles')capSet(pid,model,['pdf'],false);
          g.pdfConverted=true;
          trEv('retry',{seq:260+guard,operation:'pdf_to_text_fallback',status:'retry',reason:'Модель не приняла нативный PDF — конвертация PDF в текст и повтор'});
          if(!(await prepareWire(true,true)))return;
          if(signal.aborted)return;
          continue;
        }
        /* 2) Слишком много/тяжёлые старые вложения → разово отправляем только свежие */
        const hasOldFiles=W.some(m=>m.files&&m.files.some(f=>!f.last));
        if(!g.noOldTried&&(errKind==='toomany'||errKind==='toolarge')&&hasOldFiles){
          g.noOldTried=true;opts.noOld=true;
          trEv('retry',{seq:260+guard,operation:'drop_old_attachments',status:'retry',reason:'Превышен лимит вложений — пропуск старых файлов и повтор'});
          if(!(await prepareWire(g.pdfConverted,true)))return;
          if(signal.aborted)return;
          if(cur===chat)toast('Старые вложения пропущены, чтобы запрос прошёл');
          continue;
        }
        /* 3) Переполнение контекста → разово подрезаем старую часть истории */
        if(!g.ctxTrimmed&&errKind==='context'&&activeHist.length>2){
          const trimmed=trimHistForContext(activeHist,g);
          if(trimmed){
            g.ctxTrimmed=true;activeHist=trimmed;g.hist=activeHist;
            trEv('retry',{seq:260+guard,operation:'trim_context',status:'retry',reason:'Переполнение контекста — сжатие истории и повтор'});
            if(!(await prepareWire(g.pdfConverted,true)))return;
            if(signal.aborted)return;
            if(cur===chat)toast('Часть старой переписки сжата под память модели');
            continue;
          }
        }
        /* 4) Режим «Авто»: при любом отказе модели сразу переключаемся на следующую добавленную, затем на системный API Worker (без повторных попыток к упавшей модели) */
        if(g.autoChain&&g.applyAutoCandidate){
          const blockedCloud=!!(e&&e.cloud&&(e.code==='no_credits'||e.code==='guardrail_blocked'||e.code==='pro_required'||e.code==='tier_required'||e.code==='image_edit_limit'));
          if(!blockedCloud){
            if(g.autoIdx+1>=g.autoChain.length&&g.needLazySysFallback){
              g.needLazySysFallback=false;
              const lazyBody=Object.assign(
                {text:lastText,fast_route:true},
                routerCtx?{router_context:{summary:routerCtx.summary,recent_messages:routerCtx.recent_messages}}:{},
                opts.voice?{fast_voice:true}:{},
                g.docGenMode?{force_intent:'generate_document'}:{}
              );
              const sysDec=await cloudJson('POST','/route/decide',lazyBody,g.traceId).catch(()=>null);
              if(signal.aborted)return;
              if(sysDec){
                const seenKeys=new Set(g.autoChain.map(x=>x.dedupKey));
                const extra=buildAutoTextCandidates(sysDec,g.slot||(g.docGenMode?'coding':'simple_chat')).filter(x=>x.source==='system'&&!seenKeys.has(x.dedupKey));
                if(extra.length)g.autoChain=g.autoChain.concat(extra);
              }
            }
            if(g.autoIdx+1<g.autoChain.length){
              const prevCand=g.autoChain[g.autoIdx];
              if(prevCand&&prevCand.dedupKey&&window._autoFailCool instanceof Map){
                window._autoFailCool.set(prevCand.dedupKey,Date.now());
              }
              g.autoIdx+=1;
              const nextCand=g.autoChain[g.autoIdx];
              const prevName=prevCand?((prevCand.proxyProv||prevCand.pid)+'|'+prevCand.model):model;
              g.applyAutoCandidate(nextCand);
              trEv('model_switch',{
                seq:255+guard,
                source_mode:useProxy?'managed':'byok',
                operation:nextCand.source==='system'?'auto_system_fallback':'auto_added_failover',
                provider:proxyProv||pid,
                model:model,
                status:'fallback',
                reason:'Отказ '+prevName+' ('+(e&&(e.status||errKind)||'err')+') → переключение на '+(nextCand.source==='system'?'системный API Worker':'следующую добавленную модель')
              });
              if(g.kinds.indexOf('pdf')>=0&&caps.pdf===false&&!g.pdfConverted){
                g.pdfConverted=true;
                if(!(await prepareWire(true,true)))return;
                if(signal.aborted)return;
              }
              continue;
            }
          }
        }
        /* 5) Совместимость OpenAI/Anthropic-прокси для ручного выбора модели (если альтернативной модели для переключения нет) */
        if(!g.noCacheControl&&errKind==='badreq'&&/cache_control|ephemeral|content.*string|invalid.*content|expected.*string|unexpected.*field/i.test(rawMsg)){
          g.noCacheControl=true;
          trEv('retry',{seq:260+guard,operation:'disable_cache_control',status:'retry',reason:'Провайдер отклонил cache_control — повтор без cache_control'});
          continue;
        }
        if(!g.compatTried&&p.type==='oai'&&errKind==='badreq'){
          if(p.usage&&!g.noStreamUsage&&/stream_options|include_usage|extra_forbidden|unrecognized|unknown field/i.test(rawMsg)){
            g.compatTried=true;g.noStreamUsage=true;
            trEv('retry',{seq:260+guard,operation:'remove_stream_options',status:'retry',reason:'Провайдер отклонил stream_options — повтор без stream_options'});
            continue;
          }
          if(sysPrompt()&&!g.foldSystem&&/system|developer|role/i.test(rawMsg)){
            g.compatTried=true;g.foldSystem=true;
            trEv('retry',{seq:260+guard,operation:'fold_system_role',status:'retry',reason:'Модель отклонила роль system — встраивание промпта в user и повтор'});
            continue;
          }
        }
        throw e;
      }
    }
  }catch(e){
    if(g.stopped||(e&&e.name==='AbortError')){/* остановлено пользователем */}
    else g.err=e;
  }finally{
    g.uIn=uIn;g.uOut=uOut;g.uCacheRead=uCacheRead;g.uCacheCreate=uCacheCreate;g.got=got;
    if(completed&&!g.err&&!g.stopped&&!msg.content&&!(msg.files&&msg.files.length||msg.docRef)){
      const er=new Error('empty');er.kind=filtered?'safety':'empty';g.err=er;   // пустой ответ — тоже ошибка, о которой надо сказать
    }
    if(completed&&!g.err&&g.kinds.length)capSet(pid,model,g.kinds,true);   // модель приняла файлы — запоминаем
    if(g.traceId&&!g.cancelled&&typeof sendAdminTraceEvents==='function'){
      const totalMs=Math.max(0,Date.now()-g.traceStart);
      const finProv=g.traceSummary.final_provider||proxyProv||pid||'';
      const finModel=g.traceSummary.final_model||model||'';
      const finStatus=g.stopped?'cancelled':(g.err?'error':'ok');
      const errReason=g.err?String((g.err&&(g.err.raw||g.err.message))||'Ошибка запроса').slice(0,240):(g.stopped?'Остановлено администратором':'');
      trEv('completed',{
        seq:900,
        operation:'finalize',
        provider:finProv,
        model:finModel,
        status:finStatus,
        duration_ms:totalMs,
        reason:errReason,
        meta:(uIn||uOut)?{prompt_tokens:uIn,completion_tokens:uOut}:{}
      });
      g.traceSummary.final_provider=finProv;
      g.traceSummary.final_model=finModel;
      g.traceSummary.status=finStatus;
      g.traceSummary.total_ms=totalMs;
      g.traceSummary.error_reason=g.err?errReason:'';
      sendAdminTraceEvents(g.traceId,g.traceSummary,g.traceEvents);
    }
    try{await Promise.all(g.saves)}catch(e){}
    g.streamDone=true;
    if(!g.done){
      save();
      // запрос закончился; в голосе завершаем сразу (чтобы мгновенно доозвучить хвост), в тексте — когда допечатается
      if(opts.voice||g.idx>=msg.content.length){g.idx=msg.content.length;finishGen(g);}
      else paint();
    }
  }
}

/* ---------- model picker (каскадное двухуровневое меню: Авто + провайдеры слева, модели справа) ---------- */
let popOpen=false,popSubPid='',popSubQ='';
function renderPopMain(){
  const a=avail();let h='';
  const curPm=splitM(cur.model);
  if(!a.length){
    h='<div class="pn2">Нет доступных моделей. Добавьте API ключ и отметьте галочками нужные модели в настройках.</div><button class="pi" data-go="set"><span>Открыть настройки</span></button>';
  }else{
    if(hasSystemAuto()){
      const v='managed|auto';
      h+='<div class="pg">Умная маршрутизация</div>'+
        '<div class="pi pi-m'+(v===cur.model?' sel':'')+'">'+
          '<button type="button" class="pi-pick" data-m="'+v+'" aria-selected="'+(v===cur.model)+'"><span>Авто</span></button>'+
        '</div>';
    }
    const provGroups=[];
    PROVIDERS.forEach(p=>{
      if(p.audioOnly||p.searchOnly)return;
      const ms=isAvail(p.id)?getModels(p.id):[];
      if(!ms.length)return;
      provGroups.push({p:p,ms:ms});
    });
    if(provGroups.length){
      h+='<div class="pg">Провайдеры</div>';
      provGroups.forEach(g=>{
        const pid=g.p.id,ms=g.ms;
        const isSel=curPm[0]===pid&&cur.model!=='managed|auto';
        const isAct=popSubPid===pid;
        h+='<button type="button" class="pi pi-prov'+(isSel?' sel':'')+(isAct?' sub-open':'')+'" data-pprov="'+esc(pid)+'" aria-expanded="'+isAct+'">'+
          '<span class="pi-prov-l"><b>'+esc(provName(pid))+'</b>'+(isSel&&curPm[1]?'<small>'+esc(curPm[1])+'</small>':'')+'</span>'+
          '<span class="pi-prov-r"><span class="pi-cnt">'+ms.length+'</span>'+ic('next',15)+'</span>'+
        '</button>';
      });
    }
  }
  const card=$('#pcard'),st=card.scrollTop;
  card.innerHTML=h;
  card.scrollTop=st;
}
function positionPopSub(pid){
  const pop=$('#pop'),main=$('#pcard'),sub=$('#pcardSub');
  if(!pop||!main||!sub||!pid)return;
  const btn=Array.from(main.querySelectorAll('[data-pprov]')).find(x=>x.dataset.pprov===pid);
  if(!btn){sub.style.top='';sub.style.maxHeight='';return}
  const popR=pop.getBoundingClientRect();
  const mainR=main.getBoundingClientRect();
  const btnR=btn.getBoundingClientRect();
  const minTop=Math.round(mainR.top-popR.top);
  const botSafe=typeof getBotSafePx==='function'?getBotSafePx():0;
  const bottomLimit=Math.round(popR.height-Math.max(16,botSafe));
  const baseMaxH=Math.max(200,Math.round(popR.height*0.64));
  let top=Math.max(minTop,Math.round(btnR.top-popR.top));
  let avail=bottomLimit-top;
  if(avail<220){
    const need=Math.min(baseMaxH,Math.max(220,sub.scrollHeight||260));
    top=Math.max(minTop,bottomLimit-need);
    avail=bottomLimit-top;
  }
  const maxH=Math.max(160,Math.min(baseMaxH,avail));
  sub.style.top=top+'px';
  sub.style.maxHeight=maxH+'px';
}
function renderPopSub(){
  const sub=$('#pcardSub');if(!sub)return;
  if(!popSubPid){sub.setAttribute('aria-hidden','true');return}
  const ms=isAvail(popSubPid)?getModels(popSubPid):[];
  const showSearch=ms.length>6;
  const qq=popSubQ.trim().toLowerCase();
  const list=qq?ms.filter(m=>m.toLowerCase().indexOf(qq)>=0):ms;
  const rows=list.length
    ?list.map(m=>{
      const v=popSubPid+'|'+m,sel=v===cur.model;
      return '<button type="button" class="pi pi-subm'+(sel?' sel':'')+'" data-m="'+esc(v)+'" aria-selected="'+sel+'">'+
        '<span>'+esc(m)+'</span>'+
      '</button>';
    }).join('')
    :'<div class="pn2" style="padding:12px 8px;font-size:13px;text-align:center">Не найдено</div>';
  const listBox=sub.querySelector('#popSubList');
  if(listBox&&sub.dataset.pid===popSubPid){
    listBox.innerHTML=rows;
    return;
  }
  sub.dataset.pid=popSubPid;
  sub.setAttribute('aria-hidden','false');
  sub.innerHTML=
    '<div class="psub-h">'+
      '<button type="button" class="psub-back" data-psub="close" aria-label="Свернуть">'+ic('back',16)+'</button>'+
      '<b>'+esc(provName(popSubPid))+'</b>'+
    '</div>'+
    (showSearch?'<label class="search psub-search"><span>'+ic('search',14)+'</span><input id="popSubSearch" value="'+esc(popSubQ)+'" placeholder="Поиск модели…" autocomplete="off"></label>':'')+
    '<div class="psub-list" id="popSubList">'+rows+'</div>';
}
function openPopSub(pid){
  if(!pid)return;
  const ms=isAvail(pid)?getModels(pid):[];
  if(!ms.length)return;
  const same=popSubPid===pid;
  if(same){closePopSub();return}
  const wasOpen=!!popSubPid;
  popSubPid=pid;
  popSubQ='';
  const sub=$('#pcardSub');
  if(sub)sub.dataset.pid='';
  renderPopMain();
  renderPopSub();
  positionPopSub(pid);
  if(!wasOpen&&sub)void sub.offsetHeight;
  $('#pop').classList.add('has-sub');
  const sIn=$('#popSubList');
  if(sIn)sIn.scrollTop=0;
}
function closePopSub(){
  if(!popSubPid)return;
  popSubPid='';
  popSubQ='';
  $('#pop').classList.remove('has-sub');
  const sub=$('#pcardSub');
  if(sub){sub.setAttribute('aria-hidden','true');sub.dataset.pid=''}
  renderPopMain();
}
function openPicker(){
  if(popOpen)return;popOpen=true;
  popSubPid='';popSubQ='';
  const pop=$('#pop'),sub=$('#pcardSub');
  pop.classList.remove('has-sub');
  if(sub){sub.innerHTML='';sub.setAttribute('aria-hidden','true');sub.dataset.pid='';sub.style.top='';sub.style.maxHeight=''}
  renderPopMain();
  pop.classList.add('on');
  pushLayer(popBack);
  if(Date.now()-cloudSyncTs>20000&&typeof pullCloudSync==='function'){
    pullCloudSync(false).catch(()=>{});
  }else if(isAvail('managed')&&Date.now()-managedSyncTs>30000){
    const before=JSON.stringify(S.providers.managed.models||[]);
    syncManaged().then(()=>{
      save();
      const after=JSON.stringify(S.providers.managed.models||[]);
      if(popOpen&&before!==after){renderPopMain();if(popSubPid){renderPopSub();positionPopSub(popSubPid)}}
    }).catch(()=>{});
  }
}
function popBack(){
  if(popSubPid){closePopSub();return}
  closePicker();
}
function closePicker(){
  if(!popOpen)return;
  popOpen=false;popSubPid='';popSubQ='';
  const pop=$('#pop'),sub=$('#pcardSub');
  pop.classList.remove('on','has-sub');
  if(sub){sub.innerHTML='';sub.setAttribute('aria-hidden','true');sub.dataset.pid='';sub.style.top='';sub.style.maxHeight=''}
  popLayer(popBack);
}
$('#pcard').addEventListener('scroll',()=>{if(popOpen&&popSubPid)positionPopSub(popSubPid)},{passive:true});
$('#btnModel').addEventListener('click',()=>popOpen?closePicker():openPicker());
$('#pop').addEventListener('input',e=>{
  if(e.target&&e.target.id==='popSubSearch'){
    popSubQ=e.target.value;
    renderPopSub();
  }
});
$('#pop').addEventListener('click',e=>{
  if(e.target.id==='pop'){closePicker();return}
  if(e.target.closest('[data-psub="close"]')){hap('light');closePopSub();return}
  const pr=e.target.closest('[data-pprov]');
  if(pr){
    hap('light');
    openPopSub(pr.dataset.pprov);
    return;
  }
  const wb=e.target.closest('[data-mweb]');
  if(wb){
    const v=wb.dataset.mweb,pm=splitM(v),ws=webSpec(pm[0],pm[1]);
    if(!ws){hap('light');toast('Эта модель не поддерживает веб-поиск');return}
    if(ws.tier==='native'){hap('light');toast('Поиск встроен в саму модель');return}
    const next=!isWebOn(pm[0],pm[1]);
    setWebOn(pm[0],pm[1],next);
    wb.classList.toggle('on',next);
    wb.setAttribute('aria-pressed',String(next));
    const lbl=next?'Выключить веб-поиск':'Включить веб-поиск';
    wb.setAttribute('aria-label',lbl);wb.title=lbl;
    wb.innerHTML=ic(next?'lang':'langoff',16);
    if(cur&&cur.model===v)syncWebBtn();
    hap();
    toast((next?'Веб-поиск включён':'Веб-поиск выключен')+' · '+modelLabel(v));
    return;
  }
  const b=e.target.closest('[data-m]');
  if(b){cur.model=b.dataset.m;S.lastModel=cur.model;save();closePicker();renderTop();hap();return}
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
       '<button class="btn cn-b" data-cn="claimbonus">🎁 Получить доступ · 50 000 токенов</button>'+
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
    else if(a==='claimbonus'){
      if(typeof submitWelcomeBonusRequest!=='function')return;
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
        b.disabled=false;b.textContent='🎁 Получить доступ · 50 000 токенов';
      }
    }
    else if(a==='sendreq'){
      const ta=$('#cnReqText'),text=ta?ta.value.trim():'';
      b.disabled=true;b.textContent='Отправка…';
      const ok=await submitCodeRequest(text);
      if(ok){
        openConn();
        await notice({icon:'ok',title:'Заявка отправлена',text:'Администратор получил вашу заявку. Когда доступ будет готов, бот пришлёт кнопку подключения прямо в чат Telegram.'});
      }else{
        b.disabled=false;b.textContent='Отправить заявку';
      }
    }
  };
}

/* ---------- drawer ---------- */
let dOpen=false;
let _drawerListKey='',_drawerSelId='',_drawerWalKey='',_drawerResetTm=0;
function walRingHtml(pct,valTxt,label,cls,compactLbl){
  const p=Math.max(0,Math.min(100,Number(pct)||0));
  const r=9,c=2*Math.PI*r,off=c*(1-p/100);
  const tone=cls||(p<=0||p<15?'low':(p<35?'mid':'ok'));
  const txtHtml=typeof valTxt==='string'&&valTxt.endsWith('%')
    ?esc(valTxt.slice(0,-1))+'<span class="dr-ring-pct">%</span>'
    :esc(valTxt);
  return '<span class="dr-ring '+tone+'">'+
    '<svg class="dr-ring-svg" width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">'+
      '<circle class="dr-ring-tr" cx="12" cy="12" r="'+r+'"/>'+
      '<circle class="dr-ring-val" cx="12" cy="12" r="'+r+'" stroke-dasharray="'+c.toFixed(2)+'" stroke-dashoffset="'+off.toFixed(2)+'"/>'+
    '</svg>'+
    '<span class="dr-ring-info"><b class="dr-ring-txt">'+txtHtml+'</b>'+(label?'<small class="dr-ring-lbl'+(compactLbl?' half':'')+'">'+esc(label)+'</small>':'')+'</span>'+
  '</span>';
}
function syncDrawerWal(force,skipComposer){
  if(!skipComposer&&typeof updateComposer==='function')updateComposer();
  const b=$('#btnDrawerWal');if(!b)return;
  const c=S.providers.managed,cr=(typeof WAL==='object'&&WAL&&WAL.data)||c.credits,show=!isAdmin&&(isAvail('managed')||!!(cr&&cr.enabled&&(cr.unlimited||Number(cr.balance)>0)));
  const topEl=b.querySelector('.dr-topup');
  const hasTopIc=!!(topEl&&topEl.firstChild);
  if(!show){
    const k='hidden';
    if(!force&&_drawerWalKey===k)return;
    _drawerWalKey=k;
    b.hidden=true;
    return;
  }
  const isInf=!!(cr&&cr.unlimited);
  const activeTier=normTier(isInf?'infinity':((cr&&cr.tier)||(typeof getActiveTier==='function'?getActiveTier():'basic')));
  const bal=Math.max(0,Number(cr&&cr.balance)||0);
  const freeActive=!isInf&&(!!(cr&&cr.free_active)||activeTier==='free'||bal<=0);
  let walKey='';
  let dPct=0,wPct=0,pct=0;
  if(isInf){
    walKey='inf|'+hasTopIc;
  }else if(freeActive){
    const dLim=Math.max(1,Number(cr&&cr.free_daily_limit)||FREE_DAILY_LIMIT);
    const wLim=Math.max(1,Number(cr&&cr.free_weekly_limit)||FREE_WEEKLY_LIMIT);
    const dRem=cr&&cr.free_daily_remaining!=null?Math.max(0,Number(cr.free_daily_remaining)||0):dLim;
    const wRem=cr&&cr.free_weekly_remaining!=null?Math.max(0,Number(cr.free_weekly_remaining)||0):wLim;
    dPct=Math.round(Math.min(100,Math.max(0,dRem/dLim*100)));
    wPct=Math.round(Math.min(100,Math.max(0,wRem/wLim*100)));
    walKey='free|'+activeTier+'|'+dPct+'|'+wPct+'|'+hasTopIc;
  }else{
    const gr=Math.max(bal,Number(cr&&cr.total_granted)||0);
    pct=gr>0?Math.round(Math.min(100,Math.max(0,bal/gr*100))):0;
    walKey='paid|'+activeTier+'|'+pct+'|'+hasTopIc;
  }
  if(!force&&walKey===_drawerWalKey)return;
  _drawerWalKey=walKey;
  b.hidden=false;
  const balEl=$('#drWalBal');
  if(balEl){
    if(isInf){
      balEl.innerHTML=walRingHtml(100,'∞','tok.','inf');
    }else if(freeActive){
      balEl.innerHTML='<span class="dr-ring-pair">'+
        walRingHtml(dPct,dPct+'%','D','',true)+
        walRingHtml(wPct,wPct+'%','W','',true)+
      '</span>';
    }else{
      balEl.innerHTML=walRingHtml(pct,pct+'%','tok.');
    }
  }
  if(topEl&&!hasTopIc)topEl.innerHTML=ic('wallet',16);
  const tierEl=$('#drWalTier');
  if(tierEl&&typeof tierBadgeHtml==='function'){
    tierEl.innerHTML=isInf?'':tierBadgeHtml(activeTier,'sz-sm');
    tierEl.hidden=isInf;
    b.classList.toggle('has-tier',!isInf);
    if(!isInf){
      const pad=activeTier==='ultra'?7:5;
      const setCut=()=>{
        const w=Math.ceil(tierEl.offsetWidth||0);
        if(w>0){
          if(topEl&&b.clientWidth>0){
            const topCenterR=b.clientWidth-(topEl.offsetLeft+topEl.offsetWidth/2);
            const r=Math.max(8,Math.round(topCenterR-w/2));
            b.style.setProperty('--tier-r',r+'px');
          }
          b.style.setProperty('--tier-w',w+'px');
          b.style.setProperty('--tier-pad',pad+'px');
        }
      };
      setCut();
      requestAnimationFrame(setCut);
    }else{
      b.style.removeProperty('--tier-r');
      b.style.removeProperty('--tier-w');
      b.style.removeProperty('--tier-pad');
    }
  }
  b.setAttribute('aria-label',isInf?'Кошелёк · Безлимит':'Кошелёк · Пополнить');
}
function syncDrawerSel(){
  const id=cur?String(cur.id):'';
  if(_drawerSelId===id)return;
  const listEl=$('#chatList');if(!listEl)return;
  const prev=listEl.querySelector('.ci.sel');
  if(prev)prev.classList.remove('sel');
  if(id){
    const next=listEl.querySelector('.ci[data-id="'+id.replace(/"/g,'\\"')+'"]');
    if(next)next.classList.add('sel');
  }
  _drawerSelId=id;
}
let _drSearchBlurT=0;
function expandDrawerSearch(){
  const wrap=$('#drSearch'),head=$('#drChatsHead'),qEl=$('#q');
  if(_drSearchBlurT){clearTimeout(_drSearchBlurT);_drSearchBlurT=0}
  if(wrap)wrap.classList.add('open');
  if(head)head.classList.add('searching');
  if(qEl){try{qEl.focus({preventScroll:true})}catch(e){try{qEl.focus()}catch(_){}}}
}
function collapseDrawerSearch(clearVal){
  const wrap=$('#drSearch'),head=$('#drChatsHead'),qEl=$('#q');
  if(_drSearchBlurT){clearTimeout(_drSearchBlurT);_drSearchBlurT=0}
  if(clearVal&&qEl&&qEl.value){qEl.value='';renderDrawer()}
  if(wrap)wrap.classList.remove('open');
  if(head)head.classList.remove('searching');
  if(qEl&&document.activeElement===qEl){try{qEl.blur()}catch(e){}}
}
let _drawerWarmed=false;
function warmDrawer(){
  if(_drawerWarmed)return;
  _drawerWarmed=true;
  try{
    if(typeof renderDrawerProjects==='function')renderDrawerProjects();
    renderDrawer();
    syncDrawerWal(false,true);
  }catch(e){}
  const dr=$('#drawer');
  if(!dr||dOpen)return;
  // Pre-paint inside visible viewport while #boot covers the screen so WebKit/Blink rasterizes the GPU layer ahead of time
  dr.style.transition='none';
  dr.style.opacity='0.001';
  dr.style.transform='translate3d(0,0,0)';
  requestAnimationFrame(()=>{
    requestAnimationFrame(()=>{
      dr.style.transform='';
      dr.style.opacity='';
      dr.style.transition='';
    });
  });
}
function openDrawer(){
  if(dOpen)return;
  dOpen=true;
  if(_drawerResetTm){clearTimeout(_drawerResetTm);_drawerResetTm=0}
  const qEl=$('#q'),sWrap=$('#drSearch');
  if((sWrap&&sWrap.classList.contains('open'))||(qEl&&qEl.value))collapseDrawerSearch(true);
  const dr=$('#drawer'),sc=$('#scrim');
  if(dr)dr.classList.add('open');
  if(sc)sc.classList.add('on');
  requestAnimationFrame(()=>{
    if(!dOpen)return;
    try{
      if(typeof renderDrawerProjects==='function')renderDrawerProjects();
      renderDrawer();
      syncDrawerWal(false,true);
    }catch(e){}
    pushLayer(closeDrawer);
    if(document.activeElement===inp)inp.blur();
    if(!busy&&Date.now()-cloudSyncTs>20000&&typeof pullCloudSync==='function')pullCloudSync(false).catch(()=>{});
  });
}
function closeDrawer(){
  if(!dOpen)return;
  dOpen=false;
  const dr=$('#drawer'),sc=$('#scrim');
  if(dr)dr.classList.remove('open');
  if(sc)sc.classList.remove('on');
  popLayer(closeDrawer);
  const qEl=$('#q');
  if(qEl&&qEl.value){
    if(_drawerResetTm)clearTimeout(_drawerResetTm);
    _drawerResetTm=setTimeout(()=>{
      _drawerResetTm=0;
      if(!dOpen)collapseDrawerSearch(true);
    },300);
  }else if($('#drSearch')&&$('#drSearch').classList.contains('open')){
    collapseDrawerSearch(false);
  }
}
$('#btnMenu').addEventListener('click',openDrawer);
$('#scrim').addEventListener('click',closeDrawer);
if($('#drSearchBtn'))$('#drSearchBtn').addEventListener('click',e=>{
  e.preventDefault();
  const wrap=$('#drSearch'),qEl=$('#q');
  if(wrap&&wrap.classList.contains('open')&&qEl&&document.activeElement!==qEl){
    try{qEl.focus({preventScroll:true})}catch(err){try{qEl.focus()}catch(_){}}
  }else{
    expandDrawerSearch();
  }
});
if($('#qClear'))$('#qClear').addEventListener('click',e=>{
  e.preventDefault();
  e.stopPropagation();
  const qEl=$('#q');
  if(qEl&&qEl.value){
    qEl.value='';
    renderDrawer();
    try{qEl.focus({preventScroll:true})}catch(err){try{qEl.focus()}catch(_){}}
  }else{
    collapseDrawerSearch(false);
  }
});
const grp=t=>{const d=new Date();d.setHours(0,0,0,0);const day=864e5;
  if(t>=d.getTime())return 'Сегодня';if(t>=d.getTime()-day)return 'Вчера';if(t>=d.getTime()-7*day)return 'Последние 7 дней';return 'Ранее'};
function renderDrawer(force){
  const qEl=$('#q');
  const q=qEl?qEl.value.trim().toLowerCase():'';
  const dayKey=new Date().toDateString();
  const projKey=(typeof S.projects!=='undefined'&&Array.isArray(S.projects))?S.projects.map(p=>p.id+':'+p.name+':'+p.color).join('|'):'';
  const listKey=dayKey+'\n'+q+'\n'+projKey+'\n'+S.chats.map(c=>c.id+'\t'+c.updated+'\t'+c.title+'\t'+(c.projectId||'')+(q?'\t'+c.messages.length:'')).join('\n');
  if(!force&&listKey===_drawerListKey){syncDrawerSel();return}
  _drawerListKey=listKey;
  _drawerSelId=cur?String(cur.id):'';
  const hasProj=c=>!!(c&&c.projectId&&typeof getProject==='function'&&getProject(c.projectId));
  const list=S.chats.filter(c=>{
    if(!q)return !hasProj(c);
    return (c.title||'').toLowerCase().indexOf(q)>=0||c.messages.some(m=>String(m.content||'').toLowerCase().indexOf(q)>=0);
  }).sort((a,b)=>b.updated-a.updated);
  if(!list.length){$('#chatList').innerHTML='<div class="noc">'+(q?'Ничего не найдено':'Пока нет чатов')+'</div>';return}
  let h='',g='';
  list.forEach(c=>{
    const gg=grp(c.updated);if(gg!==g){g=gg;h+='<div class="gl">'+g+'</div>'}
    let pTag='';
    if(q&&hasProj(c)){
      const p=getProject(c.projectId);
      const pBg=(typeof hexAlpha==='function')?hexAlpha(p.color,0.18):'rgba(59,130,246,.16)';
      pTag='<span class="ci-proj-tag" style="background:'+pBg+';color:'+esc(p.color)+'">'+esc(p.name)+'</span>';
    }
    h+='<div class="ci'+(c===cur?' sel':'')+'" data-id="'+c.id+'"><span class="t">'+esc(c.title)+'</span>'+pTag+'<button class="ib" data-more aria-label="Меню">'+ic('dots',20)+'</button></div>';
  });
  $('#chatList').innerHTML=h;
}
if($('#q')){
  $('#q').addEventListener('input',()=>renderDrawer());
  $('#q').addEventListener('blur',()=>{
    clearTimeout(_drSearchBlurT);
    _drSearchBlurT=setTimeout(()=>{
      _drSearchBlurT=0;
      const qEl=$('#q');
      if(qEl&&document.activeElement!==qEl&&!qEl.value.trim())collapseDrawerSearch(false);
    },160);
  });
  $('#q').addEventListener('keydown',e=>{
    if(e.key==='Escape')collapseDrawerSearch(true);
  });
}
function startNew(){stopGen();closeDrawer();newChat();hap()}
$('#btnNew2').addEventListener('click',startNew);
$('#chatList').addEventListener('click',async e=>{
  const it=e.target.closest('.ci');if(!it)return;
  const chat=S.chats.find(c=>c.id===it.dataset.id);if(!chat)return;
  if(e.target.closest('[data-more]')){
    const v=await menuSheet(chat,e.target.closest('[data-more]'));
    if(v==='ren'){const n=await dialog({title:'Переименовать чат',input:chat.title,ok:'Сохранить'});if(n){chat.title=n.slice(0,80);chat.updated=Date.now();save();if(typeof syncPushChat==='function')syncPushChat(chat);renderDrawer()}}
    else if(v==='proj'){if(typeof openMoveChatProjectModal==='function')openMoveChatProjectModal(chat)}
    else if(v==='unproj'){if(typeof assignChatToProject==='function')assignChatToProject(chat,'')}
    else if(v==='del'){const ok=await dialog({title:'Удалить чат?',text:'«'+chat.title+'» будет удалён без возможности восстановления.',ok:'Удалить',danger:true});
      if(ok){const delId=chat.id;fileDel(chatFileIds(chat));S.chats=S.chats.filter(c=>c!==chat);save();if(typeof syncDeleteChat==='function')syncDeleteChat(delId);if(cur===chat){stopGen();newChat()}renderDrawer();if(typeof renderDrawerProjects==='function')renderDrawerProjects()}}
    return;
  }
  stopGen();
  keepSpaceChat=null;cur=chat;errMsg='';syncDrawerSel();closeDrawer();renderAll();stick=true;
});
function menuSheet(chat,anchor){
  const inProj=!!(chat&&chat.projectId&&typeof getProject==='function'&&getProject(chat.projectId));
  return new Promise(res=>{
    const d=$('#dlg');
    d.innerHTML='<div class="dcard" style="padding:10px"><div class="pg" style="text-transform:none;letter-spacing:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+esc(chat.title)+'</div>'+
      '<button class="pi" data-r="ren">'+ic('edit',18)+'<span style="flex:1;margin-left:10px">Переименовать</span></button>'+
      '<button class="pi" data-r="proj">'+ic('folder',18)+'<span style="flex:1;margin-left:10px">'+(inProj?'Сменить проект':'В проект…')+'</span></button>'+
      (inProj?'<button class="pi" data-r="unproj">'+ic('x',18)+'<span style="flex:1;margin-left:10px">Убрать из проекта</span></button>':'')+
      '<button class="pi" data-r="del" style="color:#ff8a8a">'+ic('minus',18)+'<span style="flex:1;margin-left:10px">Удалить</span></button></div>';
    d.classList.add('context');
    d.classList.add('on');
    positionContextMenu(anchor);
    const done=v=>{d.classList.remove('on','context');d.innerHTML='';popLayer(cancel);res(v)};
    const cancel=()=>done(null);pushLayer(cancel);
    d.onclick=e=>{if(e.target===d)return done(null);const b=e.target.closest('[data-r]');if(b)done(b.dataset.r)};
  });
}
if($('#drAvBtn'))$('#drAvBtn').addEventListener('click',()=>{closeDrawer();openSettings()});
$('#btnSettings').addEventListener('click',()=>{closeDrawer();openSettings()});
$('#btnDrawerWal').addEventListener('click',()=>{closeDrawer();openWallet()});

/* ---------- Редактирование сгенерированных изображений и плавная анимация рисования ---------- */
function isImgRedoRequest(text){
  const t=String(text||'').trim();
  if(!t||t.length>320)return false;
  return /(передела|перерису|перегенерир|не\s+так|не\s+то\b|по[\s-]?другому|другой\s+вариант|другую\s+картинк|другое\s+изображен|ещ[её]\s+раз|попробуй\s+ещ[её]|заново|не\s+понравил|не\s+устроил|измени|поменяй|исправь|дорису|добавь|убери|удали|сделай\s+(е[её]|его|фон|цвет|ярче|темнее|светлее|реалистичн|мультяшн|красивее|крупнее|меньше|больше|в\s+другом|в\s+стиле|другим|другой|синим|красным|зел[её]ным|белым|ч[её]рным|ночью|дн[её]м|зимой|летом|по[\s-]?другому)|вместо\s+этого|regenerate|redraw|redo\b|edit\s+image)/i.test(t);
}
function buildImgContextPrompt(basePrompt,history,editInstruction){
  const base=String(basePrompt||'').trim();
  const edit=String(editInstruction||'').trim();
  const prevEdits=Array.isArray(history)?history.slice(1).filter(Boolean):[];
  const parts=[];
  if(base)parts.push('Исходный запрос изображения: '+base);
  if(prevEdits.length)parts.push('Предыдущие правки: '+prevEdits.slice(-6).join('; '));
  if(edit)parts.push('Новые изменения (обязательно применить, сохранив контекст и стиль): '+edit);
  return parts.join('\n').slice(0,3900)||edit||base;
}
function waitMinImgAnim(startTs,signal,minMs){
  const target=Number(minMs)||1900;
  const elapsed=Date.now()-(Number(startTs)||0);
  const rem=target-elapsed;
  if(rem<=0)return Promise.resolve();
  return new Promise(res=>{
    let done=false;
    const finish=()=>{if(done)return;done=true;clearTimeout(tm);if(signal&&onAb)signal.removeEventListener('abort',onAb);res()};
    const onAb=()=>finish();
    const tm=setTimeout(finish,rem);
    if(signal){
      if(signal.aborted){finish();return}
      signal.addEventListener('abort',onAb,{once:true});
    }
  });
}
async function prepareRefImage(attId){
  try{
    const blob=await fileGet(attId);
    if(!blob)return null;
    const mime=String(blob.type||'image/png').toLowerCase().split(';')[0].trim();
    if(blob.size<=1100000&&/^image\/(png|jpeg|webp)$/.test(mime)){
      const data=await b64(blob);
      return data?{mime:mime,data:data}:null;
    }
    const u=URL.createObjectURL(blob);
    try{
      const im=await new Promise((res,rej)=>{const x=new Image();x.onload=()=>res(x);x.onerror=rej;x.src=u});
      const maxD=1280;
      const sc=Math.min(1,maxD/Math.max(im.naturalWidth||1,im.naturalHeight||1));
      const w=Math.max(1,Math.round((im.naturalWidth||512)*sc));
      const h=Math.max(1,Math.round((im.naturalHeight||512)*sc));
      const cv=document.createElement('canvas');cv.width=w;cv.height=h;
      cv.getContext('2d').drawImage(im,0,0,w,h);
      const dataUrl=cv.toDataURL('image/jpeg',0.88);
      const idx=dataUrl.indexOf(',');
      return idx>0?{mime:'image/jpeg',data:dataUrl.slice(idx+1)}:null;
    }finally{URL.revokeObjectURL(u)}
  }catch(e){return null}
}
function isOpenRouterChatOnlyImgClient(mid){
  return /^openai\/gpt-5(?:\.\d+)?-image/i.test(String(mid||'').trim());
}
function isOpenRouterImagesOnlyClient(mid){
  const s=String(mid||'').trim();
  if(!s||isOpenRouterChatOnlyImgClient(s))return false;
  return /(?:^|\/)(?:muse-image|flux(?:\.|[-_ ]|\d|$)|seedream|riverflow|gpt-image-|imagen|qwen-image|hy-image|grok-imagine|minimax-[a-z0-9-]*image|mai-image|recraft|krea|ideogram|stable-diffusion|sdxl|dall-e)/i.test(s);
}
function resolveOpenRouterImgEndpointClient(mid){
  const s=String(mid||'').trim();
  if(isOpenRouterChatOnlyImgClient(s))return 'chat';
  if(isOpenRouterImagesOnlyClient(s)||/gemini-[\w.-]*image/i.test(s))return 'images';
  return 'chat';
}
async function resolveClientImageItem(item,signal){
  if(!item)return null;
  if(typeof item==='string'){
    const mm=/^data:([^;,]+);base64,(.+)$/i.exec(item.trim());
    if(mm)return {mime:mm[1].toLowerCase().trim()||'image/png',b64:mm[2].replace(/\s+/g,'')};
    if(/^https:\/\//i.test(item.trim()))item={url:item.trim()};
    else return null;
  }
  const rawMime=String(item.mime||item.media_type||item.mime_type||'').toLowerCase().split(';')[0].trim();
  const rawB64=typeof item.b64==='string'?item.b64:(typeof item.b64_json==='string'?item.b64_json:'');
  if(rawB64){
    return {mime:rawMime||'image/png',b64:rawB64.replace(/\s+/g,'')};
  }
  const u=String((item.image_url&&item.image_url.url)||item.url||'').trim();
  if(!u)return null;
  const dm=/^data:([^;,]+);base64,(.+)$/i.exec(u);
  if(dm)return {mime:dm[1].toLowerCase().trim()||rawMime||'image/png',b64:dm[2].replace(/\s+/g,'')};
  if(/^https:\/\//i.test(u)){
    const res=await fetch(u,{signal:signal});
    if(!res.ok)return null;
    const blob=await res.blob();
    const b64Str=await b64(blob);
    if(!b64Str)return null;
    const hdrMime=String(rawMime||blob.type||res.headers.get('content-type')||'image/png').toLowerCase().split(';')[0].trim();
    return {mime:hdrMime.startsWith('image/')?hdrMime:'image/png',b64:b64Str};
  }
  return null;
}
function isOrNeedsImagesApiErr(err){
  const t=String((err&&(err.raw||err.message))||'');
  return /(?:use|via)\s+(?:the\s+)?\/?api\/v1\/images|cannot be used with(?: the)?\s+chat\/completions|image generation model.*chat\/completions/i.test(t);
}
function isOrNeedsChatApiErr(err){
  const t=String((err&&(err.raw||err.message))||'');
  return /(?:use|via)\s+(?:the\s+)?\/?api\/v1\/chat\/completions|not supported on(?: the)?\s+\/?api\/v1\/images|does not support(?: the)?\s+images?\s+(?:api|endpoint)/i.test(t);
}
async function editImageViaByok(chosen,ctxPrompt,editText,refPayload,signal){
  const multimodalPrompt=refPayload
    ?('Отредактируй приложенное изображение строго по указанию пользователя, сохранив общую композицию и стиль.\nПравка: '+editText+'\nПолный контекст: '+ctxPrompt).slice(0,3900)
    :ctxPrompt;
  if(chosen.id==='openai'){
    const res=await fetch(chosen.base+'/images/generations',{
      method:'POST',signal:signal,
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+chosen.key},
      body:JSON.stringify({model:chosen.model,prompt:ctxPrompt,n:1,size:'1024x1024',response_format:'b64_json'})
    });
    if(!res.ok)throw await apiErr(res);
    const j=await res.json();
    const item=j&&Array.isArray(j.data)&&j.data[0];
    if(item&&item.b64_json)return {mime:'image/png',b64:item.b64_json,provider:'openai',model:chosen.model};
    throw new Error('Модель не вернула изображение');
  }
  if(chosen.id==='gemini'){
    const parts=refPayload
      ?[{inline_data:{mime_type:refPayload.mime,data:refPayload.data}},{text:multimodalPrompt}]
      :[{text:ctxPrompt}];
    const res=await fetch(chosen.base+'/models/'+encodeURIComponent(chosen.model)+':generateContent?key='+encodeURIComponent(chosen.key),{
      method:'POST',signal:signal,
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({contents:[{role:'user',parts:parts}],generationConfig:{responseModalities:['IMAGE','TEXT']}})
    });
    if(!res.ok)throw await apiErr(res);
    const j=await res.json();
    const pts=j&&j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts;
    if(Array.isArray(pts)){
      for(let i=0;i<pts.length;i++){
        const d=pts[i].inlineData||pts[i].inline_data;
        if(d&&d.data)return {mime:d.mimeType||d.mime_type||'image/png',b64:d.data,provider:'gemini',model:chosen.model};
      }
    }
    throw new Error('Модель Gemini не вернула изображение');
  }
  // OpenRouter: /images для image-generation моделей, /chat/completions для мультимодальных chat-only моделей
  const orBase=String(chosen.base||'').replace(/\/+$/,'');
  const orHeaders={'Content-Type':'application/json',Authorization:'Bearer '+chosen.key};
  const callOr=async targetEp=>{
    if(targetEp==='images'){
      const orBody={model:chosen.model,prompt:refPayload?multimodalPrompt:ctxPrompt};
      if(refPayload){
        orBody.input_references=[{type:'image_url',image_url:{url:'data:'+refPayload.mime+';base64,'+refPayload.data}}];
      }
      const res=await fetch(orBase+'/images',{
        method:'POST',signal:signal,headers:orHeaders,body:JSON.stringify(orBody)
      });
      if(!res.ok)throw await apiErr(res);
      const j=await res.json();
      const arr=(j&&Array.isArray(j.data))?j.data:[];
      for(let i=0;i<arr.length;i++){
        const resolved=await resolveClientImageItem(arr[i],signal);
        if(resolved&&resolved.b64)return {mime:resolved.mime||'image/png',b64:resolved.b64,provider:'openrouter',model:chosen.model};
      }
      throw new Error('Модель не вернула изображение');
    }
    const content=refPayload
      ?[{type:'image_url',image_url:{url:'data:'+refPayload.mime+';base64,'+refPayload.data}},{type:'text',text:multimodalPrompt}]
      :ctxPrompt;
    const res=await fetch(orBase+'/chat/completions',{
      method:'POST',signal:signal,headers:orHeaders,
      body:JSON.stringify({model:chosen.model,modalities:['image','text'],messages:[{role:'user',content:content}]})
    });
    if(!res.ok)throw await apiErr(res);
    const j=await res.json();
    const msg=j&&j.choices&&j.choices[0]&&j.choices[0].message;
    const imgs=(msg&&Array.isArray(msg.images))?msg.images:[];
    for(let i=0;i<imgs.length;i++){
      const resolved=await resolveClientImageItem(imgs[i],signal);
      if(resolved&&resolved.b64)return {mime:resolved.mime||'image/png',b64:resolved.b64,provider:'openrouter',model:chosen.model};
    }
    const mc=msg&&msg.content;
    if(Array.isArray(mc)){
      for(let i=0;i<mc.length;i++){
        const part=mc[i];
        if(part&&(part.type==='image_url'||part.type==='image'||part.image_url||part.url)){
          const resolved=await resolveClientImageItem(part,signal);
          if(resolved&&resolved.b64)return {mime:resolved.mime||'image/png',b64:resolved.b64,provider:'openrouter',model:chosen.model};
        }
      }
    }else if(typeof mc==='string'){
      const dm=/(data:image\/[^;\s)]+;base64,[A-Za-z0-9+/=]+)/i.exec(mc);
      if(dm){
        const resolved=await resolveClientImageItem(dm[1],signal);
        if(resolved&&resolved.b64)return {mime:resolved.mime||'image/png',b64:resolved.b64,provider:'openrouter',model:chosen.model};
      }
    }
    throw new Error('Модель не вернула изображение');
  };
  const primaryEp=resolveOpenRouterImgEndpointClient(chosen.model);
  try{
    return await callOr(primaryEp);
  }catch(err){
    if(signal&&signal.aborted)throw err;
    if(primaryEp==='chat'&&isOrNeedsImagesApiErr(err)){
      return await callOr('images');
    }
    if(primaryEp==='images'&&!isOpenRouterImagesOnlyClient(chosen.model)&&isOrNeedsChatApiErr(err)){
      return await callOr('chat');
    }
    throw err;
  }
}

const IMG_ED={open:false,busy:false,chat:null,msgIdx:-1,attId:'',thumbEl:null,abort:null,changed:false,editCount:0};
(function initImgEditor(){
  const ov=$('#imgEditor');if(!ov)return;
  const bg=$('#imgEdBg'),closeBtn=$('#imgEdClose'),frame=$('#imgEdFrame'),img=$('#imgEdImg');
  const paintEl=$('#imgEdPaint'),cap=$('#imgEdCap'),inpEl=$('#imgEdInp'),sendBtn=$('#imgEdSend'),badge=$('#imgEdBadge');
  if(closeBtn)closeBtn.innerHTML=ic('x',20);
  if(sendBtn)sendBtn.innerHTML=ic('up',20);

  const syncSend=()=>{
    if(!sendBtn||!inpEl)return;
    sendBtn.disabled=IMG_ED.busy||!inpEl.value.trim();
    inpEl.style.height='auto';
    inpEl.style.height=Math.min(inpEl.scrollHeight,110)+'px';
  };
  let edKbRaf=0;
  const applyEdKb=()=>{
    if(!IMG_ED.open){
      ov.classList.remove('kb-open');
      ov.style.removeProperty('--ed-kb');
      return;
    }
    if(window.scrollY)window.scrollTo(0,0);
    const v=window.visualViewport;
    const appEl=$('#app');
    const appH=appEl?appEl.getBoundingClientRect().height:window.innerHeight;
    const vh=v?v.height:appH;
    const vTop=v?Math.max(0,Math.round(v.offsetTop)):0;
    const kb=Math.max(0,Math.round(appH-vh-vTop));
    const focused=!!(inpEl&&document.activeElement===inpEl);
    ov.classList.toggle('kb-open',kb>20||focused);
    if(kb>20)ov.style.setProperty('--ed-kb',kb+'px');
    else ov.style.removeProperty('--ed-kb');
  };
  const syncEdKb=()=>{
    if(edKbRaf)return;
    edKbRaf=requestAnimationFrame(()=>{edKbRaf=0;applyEdKb()});
  };
  if(window.visualViewport){
    window.visualViewport.addEventListener('resize',syncEdKb);
    window.visualViewport.addEventListener('scroll',syncEdKb);
  }
  if(inpEl){
    inpEl.addEventListener('input',syncSend);
    inpEl.addEventListener('focus',()=>{
      syncEdKb();
      setTimeout(syncEdKb,120);
      setTimeout(syncEdKb,320);
    });
    inpEl.addEventListener('blur',()=>{
      setTimeout(syncEdKb,80);
      setTimeout(syncEdKb,280);
    });
    inpEl.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(!sendBtn.disabled)submitImgEdit()}
    });
  }
  if(sendBtn)sendBtn.addEventListener('click',()=>submitImgEdit());
  if(closeBtn)closeBtn.addEventListener('click',()=>closeImgEditor());
  const isImgEdInteractive=t=>!!(t&&t.closest&&t.closest('#imgEdFrame,#imgEdCap,#imgEdClose,#imgEdBadge'));
  let imgEdDownEmpty=false;
  ov.addEventListener('pointerdown',e=>{
    imgEdDownEmpty=IMG_ED.open&&!IMG_ED.busy&&!isImgEdInteractive(e.target);
  });
  ov.addEventListener('click',e=>{
    if(!IMG_ED.open||IMG_ED.busy)return;
    if(isImgEdInteractive(e.target)){imgEdDownEmpty=false;return}
    if(imgEdDownEmpty||e.detail===0){imgEdDownEmpty=false;closeImgEditor()}
  });

  window.closeImgEditor=function closeImgEditor(){
    if(!IMG_ED.open)return;
    if(IMG_ED.abort){try{IMG_ED.abort.abort()}catch(e){}IMG_ED.abort=null}
    IMG_ED.busy=false;
    IMG_ED.open=false;
    if(inpEl)inpEl.blur();
    if(paintEl)paintEl.hidden=true;
    if(frame)frame.classList.remove('painting','revealed');
    ov.classList.remove('open','kb-open');
    ov.style.removeProperty('--ed-kb');
    ov.setAttribute('aria-hidden','true');
    popLayer(closeImgEditor);
    const wasChanged=IMG_ED.changed;
    const targetChat=IMG_ED.chat;
    IMG_ED.changed=false;
    setTimeout(()=>{
      if(!IMG_ED.open&&img)img.removeAttribute('src');
      if(wasChanged&&cur===targetChat)renderMsgs();
    },260);
  };

  window.openImgEditor=async function openImgEditor(msgIdx,attId,thumbEl){
    if(busy||IMG_ED.open)return;
    const m=cur&&cur.messages&&cur.messages[msgIdx];
    if(!m||!Array.isArray(m.files))return;
    const fileObj=m.files.find(f=>f.id===attId);
    if(!fileObj)return;

    let u=urlCache.get(attId);
    if(!u){const b=await fileGet(attId);if(b)u=getUrl(attId,b)}
    if(!u){toast('Изображение недоступно');return}

    IMG_ED.open=true;IMG_ED.busy=false;IMG_ED.chat=cur;IMG_ED.msgIdx=msgIdx;
    IMG_ED.attId=attId;IMG_ED.thumbEl=thumbEl||null;IMG_ED.changed=false;
    const histLen=(m.imgMeta&&Array.isArray(m.imgMeta.history))?Math.max(0,m.imgMeta.history.length-1):0;
    IMG_ED.editCount=histLen;
    if(badge)badge.textContent=histLen?('Редактирование · правка '+histLen):'Редактирование';
    if(paintEl)paintEl.hidden=true;
    if(frame)frame.classList.remove('painting','revealed');
    if(inpEl){inpEl.value='';inpEl.disabled=false;syncSend()}
    if(img)img.src=u;

    // FLIP-эффект: стартовая позиция берётся от миниатюры в чате, затем плавно вылетает в центр
    let startTf='scale(.78) translate3d(0,18px,0)';
    if(thumbEl&&thumbEl.getBoundingClientRect){
      const r=thumbEl.getBoundingClientRect();
      if(r.width>20&&r.height>20){
        const cx=window.innerWidth/2;
        const cy=window.innerHeight*0.44;
        const dx=(r.left+r.width/2)-cx;
        const dy=(r.top+r.height/2)-cy;
        const targetW=Math.min(window.innerWidth*0.86,370);
        const sc=Math.max(0.35,Math.min(0.95,r.width/Math.max(1,targetW)));
        startTf='translate3d('+dx.toFixed(1)+'px,'+dy.toFixed(1)+'px,0) scale('+sc.toFixed(3)+')';
      }
    }
    ov.style.setProperty('--ed-from',startTf);
    ov.setAttribute('aria-hidden','false');
    ov.classList.remove('open');
    void ov.offsetWidth;
    ov.classList.add('open');
    pushLayer(closeImgEditor);
    hap('light');
  };

  async function submitImgEdit(){
    if(!IMG_ED.open||IMG_ED.busy||!inpEl)return;
    const editText=inpEl.value.trim();
    if(!editText)return;
    const chat=IMG_ED.chat;
    const m=chat&&chat.messages&&chat.messages[IMG_ED.msgIdx];
    if(!m||!Array.isArray(m.files))return;
    const fIdx=m.files.findIndex(f=>f.id===IMG_ED.attId);
    if(fIdx<0)return;

    const pm=splitM(chat.model||'');
    const useProxy=(pm[0]==='managed'||isAdminServerProv(pm[0])||isAdmin||(typeof getActiveTier==='function'&&/^(pro|ultra|infinity)$/.test(getActiveTier())));
    const canManaged=useProxy&&(isAdmin||(typeof getActiveTier==='function'&&/^(pro|ultra|infinity)$/.test(getActiveTier())));
    const prevMeta=m.imgMeta&&typeof m.imgMeta==='object'?m.imgMeta:null;
    const imgChain=buildAutoImageCandidates(prevMeta,canManaged);
    if(!imgChain.length){
      toast('Редактирование изображений доступно на Pro / Ultra или со своим API-ключом');
      return;
    }

    // Определяем исходный промпт и историю правок (не засоряя чат)
    let basePrompt=(prevMeta&&prevMeta.prompt)||'';
    if(!basePrompt&&IMG_ED.msgIdx>0){
      for(let k=IMG_ED.msgIdx-1;k>=0;k--){
        if(chat.messages[k]&&chat.messages[k].role==='user'&&chat.messages[k].content){
          basePrompt=String(chat.messages[k].content).trim();
          break;
        }
      }
    }
    const prevHist=(prevMeta&&Array.isArray(prevMeta.history)&&prevMeta.history.length)
      ?prevMeta.history.slice()
      :(basePrompt?[basePrompt]:[]);
    const ctxPrompt=buildImgContextPrompt(basePrompt,prevHist,editText);

    IMG_ED.busy=true;
    const ac=new AbortController();
    IMG_ED.abort=ac;
    inpEl.disabled=true;
    syncSend();
    if(paintEl)paintEl.hidden=false;
    if(frame){frame.classList.remove('revealed');frame.classList.add('painting')}
    hap('medium');

    const tStart=Date.now();
    try{
      const refPayload=await prepareRefImage(IMG_ED.attId);
      if(ac.signal.aborted)return;

      let outImg=null;
      let lastEditErr=null;
      const traceId=(isAdmin&&typeof genAdminTraceId==='function')?genAdminTraceId():'';
      for(let ci=0;ci<imgChain.length;ci++){
        const cand=imgChain[ci];
        if(ac.signal.aborted)return;
        try{
          if(cand.kind==='byok'){
            const r=await editImageViaByok(cand,ctxPrompt,editText,refPayload,ac.signal);
            if(ac.signal.aborted)return;
            outImg={mime:r.mime||'image/png',b64:r.b64,provider:r.provider||cand.id,model:r.model||cand.model,fromSystem:false};
            break;
          }else{
            const reqBody=Object.assign(
              {
                prompt:ctxPrompt,
                edit_prompt:editText.slice(0,2000),
                is_edit:true,
                turn_id:'ie_'+Date.now().toString(36)+'_'+Math.random().toString(36).slice(2,7),
                chat_id:String(chat.id||''),
                chat_title:String(chat.title||'').slice(0,80),
                slot:'image_edit'
              },
              (cand.provider&&cand.model)?{preferred_provider:cand.provider,preferred_model:cand.model}:{},
              refPayload?{reference_image:refPayload}:{}
            );
            const j=await cloudJson('POST','/images/generate',reqBody,traceId,{timeoutMs:120000,signal:ac.signal});
            if(ac.signal.aborted)return;
            const firstRaw=j&&Array.isArray(j.images)&&j.images.find(x=>x&&(x.b64||x.url));
            const first=firstRaw?await resolveClientImageItem(firstRaw,ac.signal):null;
            if(ac.signal.aborted)return;
            if(!first||!first.b64)throw new Error((j&&j.text)||'Модель не вернула отредактированное изображение');
            outImg={mime:first.mime||'image/png',b64:first.b64,provider:j.provider||'managed',model:j.model||cand.model||'',fromSystem:true};
            break;
          }
        }catch(err){
          if(ac.signal.aborted)return;
          lastEditErr=err;
          if(err&&err.cloud&&(err.code==='no_credits'||err.code==='guardrail_blocked'||err.code==='pro_required'||err.code==='tier_required'||err.code==='image_edit_limit'))break;
        }
      }
      if(!outImg)throw lastEditErr||new Error('Не удалось перерисовать изображение');

      // Минимальная длительность красивой анимации перерисовки
      await waitMinImgAnim(tStart,ac.signal,1900);
      if(ac.signal.aborted)return;

      const mime=String(outImg.mime||'image/png').toLowerCase();
      const ext=OUT_EXT[mime]||OUT_EXT[mime.split(';')[0].trim()]||'png';
      const newBlob=b64ToBlob(outImg.b64,mime);
      const newId=uid();
      await fileSave(newId,newBlob);
      const newUrl=getUrl(newId,newBlob);

      // Предзагружаем картинку, чтобы перерисовка прошла без мигания
      await new Promise(res=>{
        const pre=new Image();
        pre.onload=res;pre.onerror=res;
        pre.src=newUrl;
      });
      if(ac.signal.aborted)return;

      const oldId=IMG_ED.attId;
      const oldFile=m.files[fIdx];
      m.files[fIdx]={
        id:newId,
        name:(oldFile&&oldFile.name?oldFile.name.replace(/\.[^.]+$/,''):'image-1')+'.'+ext,
        type:mime,
        kind:'image',
        size:newBlob.size
      };
      if(outImg.model)m.model=(outImg.provider||'managed')+'|'+outImg.model;
      const nextHist=prevHist.concat([editText]).slice(-12);
      m.imgMeta={attId:newId,prompt:basePrompt||editText,history:nextHist,provider:outImg.provider||'',model:outImg.model||'',fromSystem:!!outImg.fromSystem};
      chat.updated=Date.now();
      save();
      if(typeof syncPushChat==='function')syncPushChat(chat);

      // Удаляем старый бинарник после успешной замены
      if(oldId&&oldId!==newId){
        fileDel([oldId]);
        const oldUrl=urlCache.get(oldId);
        if(oldUrl){try{URL.revokeObjectURL(oldUrl)}catch(e){}urlCache.delete(oldId)}
      }

      IMG_ED.attId=newId;
      IMG_ED.changed=true;
      IMG_ED.editCount+=1;
      if(badge)badge.textContent='Редактирование · правка '+IMG_ED.editCount;
      if(img)img.src=newUrl;

      // Обновляем миниатюру в чате сразу под оверлеем
      if(cur===chat){
        const row=box.querySelector('.m.a[data-i="'+IMG_ED.msgIdx+'"]');
        if(row){
          const oldIm=row.querySelector('img[data-att="'+oldId+'"]');
          if(oldIm){oldIm.dataset.att=newId;oldIm.src=newUrl}
          const oldBtn=row.querySelector('[data-imgedit="'+oldId+'"]');
          if(oldBtn)oldBtn.dataset.imgedit=newId;
        }
      }

      if(paintEl)paintEl.hidden=true;
      if(frame){
        frame.classList.remove('painting');
        frame.classList.add('revealed');
        setTimeout(()=>{if(frame)frame.classList.remove('revealed')},760);
      }
      inpEl.value='';
      hap('light');
      if(canManaged&&typeof loadWallet==='function'){WAL.ts=0;setTimeout(()=>{loadWallet(true).catch(()=>{})},450)}
    }catch(err){
      if(!ac.signal.aborted){
        if(paintEl)paintEl.hidden=true;
        if(frame)frame.classList.remove('painting');
        if(err&&err.cloud&&err.code==='image_edit_limit'){
          const canUltra=!Array.isArray(err.requiredTiers)||err.requiredTiers.indexOf('ultra')>=0;
          const act=await notice({
            icon:'lock',
            title:'Лимит редактирования на сегодня исчерпан',
            text:(err.raw||err.message||'Достигнут дневной лимит редактирования изображений.'),
            actions:canUltra
              ?[{id:'ultra',label:'Перейти на Ultra',kind:'pri'},{id:'wait',label:'Подождать сброса',kind:'ghost'}]
              :[{id:'wait',label:'Подождать сброса',kind:'pri'}],
            dismiss:'wait',
            keepActions:true
          });
          if(act==='ultra'){close();setTimeout(openWallet,60)}
        }else{
          const msgTxt=(err&&(err.raw||err.message))||'Не удалось перерисовать изображение';
          toast(msgTxt);
        }
      }
    }finally{
      if(IMG_ED.abort===ac)IMG_ED.abort=null;
      IMG_ED.busy=false;
      if(inpEl){inpEl.disabled=false;syncSend()}
    }
  }
})();

/* ---------- Полноэкранный просмотр, редактирование и экспорт документа (#docViewer) ---------- */
const DOC_FS={open:false,editing:false,chat:null,msgIdx:-1,fmt:'docx',docObj:null};
(function initDocViewer(){
  const sec=$('#docViewer');if(!sec)return;
  const backBtn=$('#docFsBack'),titleEl=$('#docFsTitle'),copyBtn=$('#docFsCopy'),editBtn=$('#docFsEditBtn');
  const bodyEl=$('#docFsBody'),fmtsEl=$('#docFsFmts'),dlBtn=$('#docFsDl'),botBtn=$('#docFsBot');
  if(backBtn)backBtn.innerHTML=ic('back',24);
  if(copyBtn)copyBtn.innerHTML=ic('copy',19);

  const getMsg=()=>(DOC_FS.chat&&DOC_FS.chat.messages&&DOC_FS.chat.messages[DOC_FS.msgIdx])||null;
  const getDocObj=()=>DOC_FS.docObj||(getMsg()&&getMsg().docData)||null;

  function renderFormatBar(){
    const fmts=['docx','pdf','txt','pages'];
    if(fmtsEl){
      fmtsEl.innerHTML=fmts.map(f=>
        '<button type="button" class="doc-fs-fmt'+(DOC_FS.fmt===f?' on':'')+'" data-doc-fmt="'+f+'" role="radio" aria-checked="'+(DOC_FS.fmt===f?'true':'false')+'">.'+f+'</button>'
      ).join('');
    }
    const ext=String(DOC_FS.fmt||'docx').toUpperCase();
    if(dlBtn)dlBtn.innerHTML=ic('download',16)+'<span>Скачать .'+esc(ext)+'</span>';
    if(botBtn){
      botBtn.hidden=false;
      botBtn.innerHTML=ic('send',15)+'<span>В бот</span>';
    }
  }

  function renderPaperHtml(doc){
    const d=(window.DocGen&&DocGen.generateDocFile)?doc:doc;
    const hr=Array.isArray(d.header_right)&&d.header_right.length
      ?'<div class="doc-p-head">'+d.header_right.map(l=>'<div>'+esc(l)+'</div>').join('')+'</div>'
      :'';
    const cd=(d.city||d.date)
      ?'<div class="doc-p-cd"><span>'+esc(d.city||'')+'</span><span>'+esc(d.date||'')+'</span></div>'
      :'';
    const secs=(Array.isArray(d.sections)?d.sections:[]).map(s=>{
      let h='';
      if(s.heading)h+='<div class="doc-p-h'+(/^(ПРОШУ|ТРЕБУЮ|ЗАЯВЛЯЮ):?$/i.test(s.heading)?' center':'')+'">'+esc(s.heading)+'</div>';
      if(Array.isArray(s.paragraphs)){
        h+=s.paragraphs.map(p=>'<p class="doc-p-para">'+esc(p)+'</p>').join('');
      }
      if(Array.isArray(s.bullets)&&s.bullets.length){
        h+='<div class="doc-p-list">'+s.bullets.map(b=>{
          const pref=/^\d+[.)]\s+/.test(b)?'':'• ';
          return '<div class="doc-p-li">'+esc(pref+b)+'</div>';
        }).join('')+'</div>';
      }
      return h;
    }).join('');
    const atts=Array.isArray(d.attachments)&&d.attachments.length
      ?'<div class="doc-p-h">Приложения:</div><div class="doc-p-list">'+d.attachments.map(a=>'<div class="doc-p-li">'+esc((/^\d+[.)]\s+/.test(a)?'':'• ')+a)+'</div>').join('')+'</div>'
      :'';
    const sig=d.signature&&(d.signature.role||d.signature.name||d.signature.date)
      ?'<div class="doc-p-sig"><span>'+esc([d.signature.date||d.date,d.signature.role].filter(Boolean).join(' · '))+'</span><span>'+esc(d.signature.name?('________ / '+d.signature.name+' /'):'________')+'</span></div>'
      :'';
    return '<article class="doc-paper">'+
      hr+cd+
      '<h1 class="doc-p-title">'+esc(d.title||'ДОКУМЕНТ')+'</h1>'+
      (d.subtitle?'<div class="doc-p-sub">'+esc(d.subtitle)+'</div>':'')+
      secs+atts+sig+
    '</article>';
  }

  function renderEditFormHtml(doc){
    const f=(window.DocGen&&typeof DocGen.docToEditFields==='function')
      ?DocGen.docToEditFields(doc)
      :{title:doc.title||'',subtitle:doc.subtitle||'',headerRight:(doc.header_right||[]).join('\n'),cityDate:[doc.city,doc.date].filter(Boolean).join(' — '),bodyText:'',sigRole:'',sigName:'',sigDate:''};
    return '<div class="doc-ed-form">'+
      '<label class="doc-ed-fld"><span>Заголовок</span><input id="docEdTitle" type="text" value="'+esc(f.title)+'"></label>'+
      '<label class="doc-ed-fld"><span>Подзаголовок (предмет)</span><input id="docEdSub" type="text" value="'+esc(f.subtitle)+'" placeholder="Необязательно"></label>'+
      '<label class="doc-ed-fld"><span>Шапка (Кому / От кого)</span><textarea id="docEdHead" rows="4" placeholder="Каждая строка с новой строки">'+esc(f.headerRight)+'</textarea></label>'+
      '<label class="doc-ed-fld"><span>Город и дата</span><input id="docEdCd" type="text" value="'+esc(f.cityDate)+'" placeholder="г. Москва — «___» _______ 202__ г."></label>'+
      '<label class="doc-ed-fld"><span>Основной текст документа</span><textarea id="docEdBody" rows="12">'+esc(f.bodyText)+'</textarea></label>'+
      '<div class="doc-ed-sig-grid">'+
        '<label class="doc-ed-fld"><span>Роль (подпись)</span><input id="docEdSigRole" type="text" value="'+esc(f.sigRole)+'" placeholder="Заявитель"></label>'+
        '<label class="doc-ed-fld"><span>ФИО</span><input id="docEdSigName" type="text" value="'+esc(f.sigName)+'" placeholder="[И.О. Фамилия]"></label>'+
      '</div>'+
      '<label class="doc-ed-fld"><span>Дата подписи</span><input id="docEdSigDate" type="text" value="'+esc(f.sigDate)+'" placeholder="«___» _______ 202__ г."></label>'+
    '</div>';
  }

  function renderDocFs(){
    const dObj=getDocObj();
    if(!dObj)return;
    if(titleEl)titleEl.textContent=dObj.title||'Документ';
    if(editBtn){
      editBtn.textContent=DOC_FS.editing?'Сохранить':'Редактировать';
      editBtn.classList.toggle('pri',DOC_FS.editing);
    }
    if(copyBtn)copyBtn.hidden=DOC_FS.editing;
    if(bodyEl){
      bodyEl.innerHTML=DOC_FS.editing?renderEditFormHtml(dObj):renderPaperHtml(dObj);
      bodyEl.scrollTop=0;
    }
    renderFormatBar();
  }

  async function saveDocEdits(){
    const m=getMsg();
    const curDoc=getDocObj();
    if(!m||!curDoc||!window.DocGen)return;
    const fields={
      title:($('#docEdTitle')&&$('#docEdTitle').value)||'',
      subtitle:($('#docEdSub')&&$('#docEdSub').value)||'',
      headerRight:($('#docEdHead')&&$('#docEdHead').value)||'',
      cityDate:($('#docEdCd')&&$('#docEdCd').value)||'',
      bodyText:($('#docEdBody')&&$('#docEdBody').value)||'',
      sigRole:($('#docEdSigRole')&&$('#docEdSigRole').value)||'',
      sigName:($('#docEdSigName')&&$('#docEdSigName').value)||'',
      sigDate:($('#docEdSigDate')&&$('#docEdSigDate').value)||''
    };
    const updated=typeof DocGen.applyEditsToDoc==='function'?DocGen.applyEditsToDoc(curDoc,fields):curDoc;
    DOC_FS.docObj=updated;
    const docId=(m.docRef&&m.docRef.id)||uid();
    let fileId=(m.docRef&&m.docRef.fileId)||'';
    let fileSize=(m.docRef&&Number(m.docRef.size))||0;
    try{
      const built=DocGen.generateDocFile(updated,'docx');
      const cleanTxt=(built&&built.readableText)||(typeof DocGen.buildReadableText==='function'?DocGen.buildReadableText(updated):'');
      if(built&&built.blob){
        const files=m.files||(m.files=[]);
        const docIdx=files.findIndex(f=>kindOf(f)!=='image');
        fileId=docIdx>=0?files[docIdx].id:(fileId||uid());
        fileSize=built.blob.size;
        const entry={id:fileId,name:built.name,type:built.mime,kind:'doc',size:fileSize};
        if(docIdx>=0)files[docIdx]=entry;
        else files.push(entry);
        await fileSave(fileId,built.blob);
        if(cleanTxt)await fileSaveText(fileId,cleanTxt);
      }
      if(typeof docSave==='function')await docSave(docId,updated,cleanTxt);
    }catch(e){}
    m.docRef={
      id:docId,
      title:String(updated.title||'Документ'),
      subtitle:String(updated.subtitle||''),
      ext:'docx',
      summary:String(updated.summary||(m.docRef&&m.docRef.summary)||m.content||'').slice(0,320),
      fileId:fileId,
      size:fileSize
    };
    delete m.docData;
    if(DOC_FS.chat){
      DOC_FS.chat.updated=Date.now();
      save();
      if(typeof syncPushChat==='function')syncPushChat(DOC_FS.chat);
      if(cur===DOC_FS.chat)renderMsgs();
    }
    DOC_FS.editing=false;
    renderDocFs();
    hap('light');
    toast('Документ обновлён');
  }

  function exportDocOnDemand(mode,anchor){
    const dObj=getDocObj();
    if(!dObj||!window.DocGen)return;
    const fmt=DOC_FS.fmt||'docx';
    try{
      const out=DocGen.generateDocFile(dObj,fmt);
      if(out&&out.blob)saveFlow(out.blob,out.name,anchor,mode);
      hap();
    }catch(err){
      toast('Не удалось экспортировать в .'+fmt.toUpperCase());
    }
  }

  window.closeDocViewer=function closeDocViewer(){
    if(!DOC_FS.open)return;
    DOC_FS.open=false;
    DOC_FS.editing=false;
    DOC_FS.docObj=null;
    sec.classList.remove('open');
    popLayer(closeDocViewer);
  };

  window.openDocViewer=async function openDocViewer(msgIdx){
    const m=cur&&cur.messages&&cur.messages[msgIdx];
    if(!m||(!m.docRef&&!m.docData))return;
    const dObj=typeof loadMsgDocData==='function'?await loadMsgDocData(m):(m.docData||null);
    if(!dObj){toast('Документ недоступен на этом устройстве');return}
    DOC_FS.open=true;
    DOC_FS.editing=false;
    DOC_FS.chat=cur;
    DOC_FS.msgIdx=msgIdx;
    DOC_FS.fmt='docx';
    DOC_FS.docObj=dObj;
    renderDocFs();
    if(!sec.classList.contains('open')){
      sec.classList.add('open');
      pushLayer(closeDocViewer);
    }
    hap('light');
  };

  if(backBtn)backBtn.addEventListener('click',()=>closeDocViewer());
  if(copyBtn)copyBtn.addEventListener('click',()=>{
    const dObj=getDocObj();
    if(!dObj||!window.DocGen)return;
    const txt=typeof DocGen.buildReadableText==='function'?DocGen.buildReadableText(dObj):'';
    if(txt){hap();copyText(txt)}
  });
  if(editBtn)editBtn.addEventListener('click',()=>{
    if(DOC_FS.editing){saveDocEdits()}
    else{DOC_FS.editing=true;hap('light');renderDocFs()}
  });
  if(fmtsEl)fmtsEl.addEventListener('click',e=>{
    const b=e.target.closest('[data-doc-fmt]');if(!b)return;
    DOC_FS.fmt=b.dataset.docFmt||'docx';
    hapSel();
    renderFormatBar();
  });
  if(dlBtn)dlBtn.addEventListener('click',()=>exportDocOnDemand('',dlBtn));
  if(botBtn)botBtn.addEventListener('click',()=>exportDocOnDemand('bot',botBtn));
})();



