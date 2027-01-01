'use strict';
/* ---------- Управление обновлениями (только администратор) ---------- */
const UP={built:false,media:[],token:null,running:null,stop:false,cur:null,users:null,items:[],sel:{field:'uText',start:0,end:0},range:null,draftTimer:null,draftLoaded:false,draftStatus:'',draftKey:'veyra_bc_draft_v1'};
const CE={
  setName:'ruvchat',
  open:false,
  loading:false,
  importing:false,
  loaded:false,
  autoTried:false,
  query:'',
  filter:'all',
  set:null,
  items:[],
  byId:{},
  newIds:new Set(),
  error:null,
  limits:{max_entities:100,caption_max:1024,text_max:4000}
};
const CE_LOTTIE_CACHE=new Map();
const CE_LOTTIE_INSTS=new WeakMap();
const CE_LOTTIE_CDNS=[
  'https://cdn.jsdelivr.net/npm/lottie-web@5.12.2/build/player/lottie_light.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/lottie-web/5.12.2/lottie_light.min.js',
  'https://unpkg.com/lottie-web@5.12.2/build/player/lottie_light.min.js'
];
let CE_LOTTIE_PROMISE=null;
let CE_OBSERVER=null;
const CE_CAN_WEBM=(()=>{
  try{
    const v=document.createElement('video');
    return !!(v.canPlayType&&(v.canPlayType('video/webm; codecs="vp9"')||v.canPlayType('video/webm')));
  }catch(_){return true}
})();

const CE_TOKEN_RE=/\{\{([^|{}\n]{0,32})\|(-?\d{1,30})\}\}|!\[([^\]\n]{0,32})\]\(tg:\/\/emoji\?id=(-?\d{1,30})\)|<tg-emoji\s+emoji-id=["'](-?\d{1,30})["']>([^<\n]{0,32})<\/tg-emoji>/g;
const CE_KW={
  '🔥':'огонь пожар хит тренд fire hot flame','🚀':'ракета старт запуск релиз rocket launch',
  '⭐':'звезда топ избранное star','🌟':'звезда блеск супер glow sparkle',
  '✨':'блестки искра магия новинка sparkle magic','❤️':'сердце любовь лайк heart love',
  '❤':'сердце любовь лайк heart love','💖':'сердце любовь pink heart',
  '💎':'алмаз бриллиант премиум diamond gem premium','👑':'корона лидер vip король crown',
  '🎉':'праздник салют ура party confetti','🥳':'праздник вечеринка celebrate',
  '⚡':'молния быстро скорость lightning fast flash','💡':'идея совет лайфхак idea tip',
  '✅':'галочка готово ок успех check done ok','❌':'крестик ошибка нет отмена cross error',
  '⚠':'внимание важно предупреждение warning alert','⚠️':'внимание важно предупреждение warning alert',
  '📌':'булавка закреп важно pin','📍':'точка локация место location pin',
  '📢':'рупор объявление новость анонс announce','📣':'мегафон анонс рассылка megaphone',
  '🔔':'колокольчик уведомление bell notify','💬':'чат сообщение коммент chat message',
  '🤖':'бот робот ии ai bot robot','🧠':'мозг ум интеллект brain ai',
  '🎁':'подарок бонус акция gift bonus','💰':'деньги оплата цена money',
  '💸':'деньги трата оплата cash','🎯':'цель фокус точно target',
  '🔒':'замок безопасность private lock','🔓':'открыто доступ unlock',
  '🛠':'инструменты правки настройка tools fix','⚙':'настройки шестеренка settings gear',
  '⚙️':'настройки шестеренка settings gear','📈':'рост график статистика chart up',
  '📉':'падение график chart down','🔗':'ссылка линк link url',
  '📎':'скрепка файл вложение clip attach','📸':'фото камера photo camera',
  '🎥':'видео съемка video','🎬':'видео кино ролик video',
  '🎵':'музыка звук music','🔊':'звук громко audio sound',
  '😎':'крутой очки cool','😍':'восторг любовь love','😂':'смех лол laugh',
  '🤝':'рукопожатие сделка партнер deal','👍':'лайк ок хорошо thumbs up',
  '👎':'дизлайк плохо thumbs down','🙏':'спасибо просьба thanks pray',
  '🆕':'новый новинка new','🔝':'топ верх top','💯':'сто процентов 100',
  '⏳':'время ожидание timer wait','🕒':'время часы time clock',
  '👉':'стрелка сюда right pointer','👇':'стрелка вниз down pointer'
};
const sleepMs=ms=>new Promise(r=>setTimeout(r,ms));

function ceNormMatch(m){
  if(m[2])return {emoji:(m[1]||'').trim()||'⭐',id:m[2]};
  if(m[4])return {emoji:(m[3]||'').trim()||'⭐',id:m[4]};
  return {emoji:(m[6]||'').trim()||'⭐',id:m[5]};
}
function ceMatchAt(src,pos){
  const re=new RegExp(CE_TOKEN_RE.source,'y');
  re.lastIndex=pos;
  const m=re.exec(src);
  if(!m)return null;
  const info=ceNormMatch(m);
  return {len:m[0].length,emoji:info.emoji,id:info.id};
}
function ceStripTokens(src){
  return String(src||'').replace(new RegExp(CE_TOKEN_RE.source,'g'),function(){
    return ceNormMatch(arguments).emoji;
  });
}
function ceMatchLinkAt(src,pos){
  let j=pos+1;
  while(j<src.length){
    const ch=src[j];
    if(ch==='\n')return null;
    if(ch==='!'||ch==='{'||ch==='<'){const ce=ceMatchAt(src,j);if(ce){j+=ce.len;continue}}
    if(ch===']'){
      if(src[j+1]!=='(')return null;
      const uStart=j+2;
      const uMatch=/^(https?:\/\/[^)\s]+)\)/.exec(src.slice(uStart));
      if(!uMatch)return null;
      const label=src.slice(pos+1,j);
      if(!label)return null;
      return {label:label,url:uMatch[1],len:uStart+uMatch[0].length-pos};
    }
    j++;
  }
  return null;
}
function ceFindBoldEnd(src,start){
  let j=start,inItalic=false;
  while(j<src.length){
    const ch=src[j];
    if(ch==='\n')return -1;
    if(ch==='{'||ch==='!'||ch==='<'){const ce=ceMatchAt(src,j);if(ce){j+=ce.len;continue}}
    if(ch==='*'&&src[j+1]==='*'){if(inItalic&&src[j+2]==='*')j++;return j}
    if(ch==='*')inItalic=!inItalic;
    j++;
  }
  return -1;
}
function ceFindItalicEnd(src,start){
  let j=start;
  while(j<src.length){
    const ch=src[j];
    if(ch==='\n')return -1;
    if(ch==='{'||ch==='!'||ch==='<'){const ce=ceMatchAt(src,j);if(ce){j+=ce.len;continue}}
    if(ch==='*'){if(src[j+1]==='*'){j+=2;continue}return j}
    j++;
  }
  return -1;
}
function ceFindUnderEnd(src,start){
  let j=start;
  while(j<src.length){
    const ch=src[j];
    if(ch==='\n')return -1;
    if(ch==='{'||ch==='!'||ch==='<'){const ce=ceMatchAt(src,j);if(ce){j+=ce.len;continue}}
    if(ch==='_'&&src[j+1]==='_'){if(src[j+2]==='_'){j++;continue}return j}
    j++;
  }
  return -1;
}
function ceParseSegs(src,opts){
  const allowUnder=!!opts.underline;
  const entities=[];let out='',i=0,justClosed=false,len=src.length;
  while(i<len){
    const ch=src[i];
    if(ch==='{'||ch==='!'||ch==='<'){
      const ce=ceMatchAt(src,i);
      if(ce){
        const offset=out.length;out+=ce.emoji;
        entities.push({type:'custom_emoji',offset:offset,length:ce.emoji.length,custom_emoji_id:ce.id});
        i+=ce.len;justClosed=true;continue;
      }
    }
    if(opts.code&&ch==='`'){
      const close=src.indexOf('`',i+1),nl=src.indexOf('\n',i+1);
      if(close>i+1&&(nl===-1||close<nl)){
        const codeTxt=src.slice(i+1,close),offset=out.length;out+=codeTxt;
        entities.push({type:'code',offset:offset,length:codeTxt.length});
        i=close+1;justClosed=true;continue;
      }
    }
    if(opts.link&&ch==='['){
      const lm=ceMatchLinkAt(src,i);
      if(lm){
        const inner=ceParseSegs(lm.label,{bold:opts.bold,italic:opts.italic,underline:allowUnder,link:false,code:false});
        if(inner.text.length>0){
          const offset=out.length;out+=inner.text;
          entities.push({type:'text_link',offset:offset,length:inner.text.length,url:lm.url});
          inner.entities.forEach(e=>entities.push(Object.assign({},e,{offset:e.offset+offset})));
          i+=lm.len;justClosed=true;continue;
        }
      }
    }
    if(opts.bold&&ch==='*'&&src[i+1]==='*'){
      const close=ceFindBoldEnd(src,i+2);
      if(close>i+2){
        const inner=ceParseSegs(src.slice(i+2,close),{bold:false,italic:opts.italic,underline:allowUnder,link:opts.link,code:false});
        if(inner.text.length>0){
          const offset=out.length;out+=inner.text;
          entities.push({type:'bold',offset:offset,length:inner.text.length});
          inner.entities.forEach(e=>entities.push(Object.assign({},e,{offset:e.offset+offset})));
          i=close+2;justClosed=true;continue;
        }
      }
    }
    if(opts.italic&&ch==='*'&&src[i+1]!=='*'){
      const prev=!justClosed&&i>0?src[i-1]:'';
      if(!prev||!/[*\w]/.test(prev)){
        const close=ceFindItalicEnd(src,i+1);
        if(close>i+1){
          const inner=ceParseSegs(src.slice(i+1,close),{bold:opts.bold,italic:false,underline:allowUnder,link:opts.link,code:false});
          if(inner.text.length>0){
            const offset=out.length;out+=inner.text;
            entities.push({type:'italic',offset:offset,length:inner.text.length});
            inner.entities.forEach(e=>entities.push(Object.assign({},e,{offset:e.offset+offset})));
            i=close+1;justClosed=true;continue;
          }
        }
      }
    }
    if(allowUnder&&ch==='_'&&src[i+1]==='_'){
      const prev=!justClosed&&i>0?src[i-1]:'';
      if(!prev||!/[_\w]/.test(prev)){
        const close=ceFindUnderEnd(src,i+2);
        if(close>i+2){
          const inner=ceParseSegs(src.slice(i+2,close),{bold:opts.bold,italic:opts.italic,underline:false,link:opts.link,code:false});
          if(inner.text.length>0){
            const offset=out.length;out+=inner.text;
            entities.push({type:'underline',offset:offset,length:inner.text.length});
            inner.entities.forEach(e=>entities.push(Object.assign({},e,{offset:e.offset+offset})));
            i=close+2;justClosed=true;continue;
          }
        }
      }
    }
    out+=ch;justClosed=false;i++;
  }
  return {text:out,entities:entities};
}
/* Зеркальная копия серверного Worker/src/core/html.js:composeTelegramMessage — байт-в-байт одинаковые UTF-16 offset/length */
function composeTgMsg(title,text){
  const tTrim=String(title||'').trim(),bTrim=String(text||'').trim();
  const titleRes=tTrim?ceParseSegs(tTrim,{bold:false,italic:false,underline:false,link:false,code:false}):{text:'',entities:[]};
  const titleEnts=titleRes.text?[{type:'bold',offset:0,length:titleRes.text.length}].concat(titleRes.entities):[];
  const bodyRes=bTrim?ceParseSegs(bTrim,{bold:true,italic:true,underline:true,link:true,code:true}):{text:'',entities:[]};
  let plainText='';const entities=[];
  if(titleRes.text&&bodyRes.text){
    plainText=titleRes.text+'\n\n'+bodyRes.text;
    const shift=titleRes.text.length+2;
    titleEnts.forEach(e=>entities.push(e));
    bodyRes.entities.forEach(e=>entities.push(Object.assign({},e,{offset:e.offset+shift})));
  }else if(titleRes.text){
    plainText=titleRes.text;titleEnts.forEach(e=>entities.push(e));
  }else if(bodyRes.text){
    plainText=bodyRes.text;bodyRes.entities.forEach(e=>entities.push(e));
  }
  const clean=entities.filter(e=>e&&e.offset>=0&&e.length>0&&e.offset+e.length<=plainText.length)
    .sort((a,b)=>a.offset-b.offset||b.length-a.length);
  return {
    text:plainText,
    entities:clean,
    titlePlain:titleRes.text,
    customEmojiCount:clean.filter(e=>e.type==='custom_emoji').length
  };
}
function ceAssetUrl(id,opts){
  const sid=String(id||'');
  let u=CLOUD_API+'/custom-emojis/asset/'+encodeURIComponent(sid);
  const q=[];
  if(opts&&opts.thumb)q.push('thumb=1');
  if(opts&&opts.lottie)q.push('format=lottie');
  const known=CE.byId[sid];
  const ver=(opts&&opts.v)||(known&&known.file_unique_id)||'';
  if(ver)q.push('v='+encodeURIComponent(String(ver)));
  return q.length?u+'?'+q.join('&'):u;
}
function ceMediaHtml(it,inPreview){
  const id=String(it&&it.custom_emoji_id||'');
  const em=esc(String((it&&it.emoji)||'⭐'));
  const rp=it&&it.needs_repainting?' ce-repaint':'';
  const cls=inPreview?'tg-ce'+rp:'ce-media'+rp;
  if(!id)return em;
  const known=CE.byId[id]||it;
  if(!known||(!known.file_id&&!CE.byId[id])){
    return '<span class="'+cls+' ce-fb" title="Custom Emoji '+esc(id)+'">'+em+'</span>';
  }
  if(known.is_video){
    if(!CE_CAN_WEBM){
      if(known.thumbnail_file_id){
        return '<span class="'+cls+' is-img" data-ce-id="'+esc(id)+'" data-emoji="'+em+'">'+
          '<img alt="'+em+'" src="'+esc(ceAssetUrl(id,{thumb:true}))+'" loading="lazy" decoding="async">'+
          '<span class="ce-fb-txt">'+em+'</span></span>';
      }
      return '<span class="'+cls+' ce-fb" data-ce-id="'+esc(id)+'" data-emoji="'+em+'">'+em+'</span>';
    }
    const poster=known.thumbnail_file_id?' poster="'+esc(ceAssetUrl(id,{thumb:true}))+'"':'';
    return '<span class="'+cls+' is-vid" data-ce-id="'+esc(id)+'" data-emoji="'+em+'">'+
      '<video src="'+esc(ceAssetUrl(id))+'"'+poster+' autoplay loop muted playsinline preload="metadata"></video>'+
      '<span class="ce-fb-txt">'+em+'</span></span>';
  }
  if(known.is_animated){
    const thumb=known.thumbnail_file_id
      ?'<img class="ce-thumb" alt="'+em+'" src="'+esc(ceAssetUrl(id,{thumb:true}))+'" loading="lazy" decoding="async">'
      :'';
    return '<span class="'+cls+' is-tgs" data-ce-tgs="'+esc(id)+'" data-emoji="'+em+'">'+
      '<span class="ce-lottie"></span>'+thumb+'<span class="ce-fb-txt">'+em+'</span></span>';
  }
  return '<span class="'+cls+' is-img" data-ce-id="'+esc(id)+'" data-emoji="'+em+'">'+
    '<img alt="'+em+'" src="'+esc(ceAssetUrl(id))+'" loading="lazy" decoding="async">'+
    '<span class="ce-fb-txt">'+em+'</span></span>';
}
/* Безопасный рендерер предпросмотра напрямую из { plainText, entities } */
function renderTgPreviewHtml(plainText,entities){
  const text=String(plainText||'');
  if(!text)return '';
  const ents=Array.isArray(entities)?entities:[];
  const opens={},closes={},ceByPos={};
  const order={text_link:1,bold:2,italic:3,underline:4,code:5};
  ents.forEach(e=>{
    if(!e||e.offset<0||e.length<=0||e.offset+e.length>text.length)return;
    if(e.type==='custom_emoji'){
      if(!ceByPos[e.offset])ceByPos[e.offset]=e;
      return;
    }
    if(e.type==='bold'||e.type==='italic'||e.type==='underline'||e.type==='code'||e.type==='text_link'){
      const end=e.offset+e.length;
      (opens[e.offset]=opens[e.offset]||[]).push(e);
      (closes[end]=closes[end]||[]).push(e);
    }
  });
  const openTag=e=>e.type==='bold'?'<b>':e.type==='italic'?'<i>':e.type==='underline'?'<u>':e.type==='code'?'<code>':'<a href="'+esc(e.url)+'">';
  const closeTag=e=>e.type==='bold'?'</b>':e.type==='italic'?'</i>':e.type==='underline'?'</u>':e.type==='code'?'</code>':'</a>';
  let html='',i=0;
  while(i<=text.length){
    if(closes[i]){
      closes[i].sort((a,b)=>a.offset-b.offset||(order[b.type]||9)-(order[a.type]||9));
      closes[i].forEach(e=>{html+=closeTag(e)});
    }
    if(i===text.length)break;
    if(opens[i]){
      opens[i].sort((a,b)=>b.length-a.length||(order[a.type]||9)-(order[b.type]||9));
      opens[i].forEach(e=>{html+=openTag(e)});
    }
    const ce=ceByPos[i];
    if(ce){
      const fallback=text.slice(i,i+ce.length);
      const known=CE.byId[ce.custom_emoji_id]||{custom_emoji_id:ce.custom_emoji_id,emoji:fallback};
      html+=ceMediaHtml(known,true);
      i+=ce.length;continue;
    }
    html+=esc(text[i]);
    i++;
  }
  return html;
}
function tgHtml(title,text){
  const m=composeTgMsg(title,text);
  return renderTgPreviewHtml(m.text,m.entities);
}
function ceLoadLottie(){
  if(window.lottie&&typeof window.lottie.loadAnimation==='function')return Promise.resolve(window.lottie);
  if(CE_LOTTIE_PROMISE)return CE_LOTTIE_PROMISE;
  CE_LOTTIE_PROMISE=(async()=>{
    for(const src of CE_LOTTIE_CDNS){
      try{
        await new Promise((res,rej)=>{
          const s=document.createElement('script');
          s.src=src;s.async=true;
          s.onload=()=>res();s.onerror=()=>rej(new Error('cdn'));
          document.head.appendChild(s);
        });
        if(window.lottie&&typeof window.lottie.loadAnimation==='function')return window.lottie;
      }catch(_){}
    }
    CE_LOTTIE_PROMISE=null;
    return null;
  })();
  return CE_LOTTIE_PROMISE;
}
async function ceMountTgs(el){
  if(!el||el.dataset.ceMounted==='1'||el.dataset.ceMounted==='loading')return;
  const id=el.dataset.ceTgs;if(!id)return;
  el.dataset.ceMounted='loading';
  const box=el.querySelector('.ce-lottie');
  if(!box){el.dataset.ceMounted='err';return}
  try{
    const lottie=await ceLoadLottie();
    if(!lottie){el.dataset.ceMounted='err';return}
    let data=CE_LOTTIE_CACHE.get(id);
    if(!data){
      const r=await fetch(ceAssetUrl(id,{lottie:true}));
      if(!r.ok)throw new Error('http');
      data=await r.json();
      CE_LOTTIE_CACHE.set(id,data);
    }
    if(!el.isConnected){el.dataset.ceMounted='';return}
    box.innerHTML='';
    const anim=lottie.loadAnimation({
      container:box,
      renderer:'svg',
      loop:true,
      autoplay:true,
      animationData:JSON.parse(JSON.stringify(data))
    });
    CE_LOTTIE_INSTS.set(el,anim);
    el.classList.add('lottie-ready');
    el.dataset.ceMounted='1';
  }catch(_){
    el.dataset.ceMounted='err';
    el.classList.add('lottie-err');
  }
}
function ceObserveTgs(root){
  if(!root)return;
  const nodes=root.querySelectorAll('[data-ce-tgs]');
  if(!nodes.length)return;
  if(!('IntersectionObserver' in window)){
    nodes.forEach(n=>{ceMountTgs(n)});return;
  }
  if(!CE_OBSERVER){
    CE_OBSERVER=new IntersectionObserver(entries=>{
      entries.forEach(en=>{
        if(en.isIntersecting){
          CE_OBSERVER.unobserve(en.target);
          ceMountTgs(en.target);
        }
      });
    },{rootMargin:'80px'});
  }
  nodes.forEach(n=>{if(!n.dataset.ceMounted)CE_OBSERVER.observe(n)});
}
function ceBindMediaFallback(root){
  if(!root)return;
  root.querySelectorAll('.ce-media img, .tg-ce img').forEach(img=>{
    if(img.dataset.ceErrBound)return;
    img.dataset.ceErrBound='1';
    img.addEventListener('error',()=>{const p=img.closest('.ce-media,.tg-ce');if(p)p.classList.add('img-err')});
    img.addEventListener('load',()=>{const p=img.closest('.ce-media,.tg-ce');if(p)p.classList.add('img-ok')});
  });
  root.querySelectorAll('.ce-media video, .tg-ce video').forEach(vid=>{
    if(vid.dataset.ceErrBound)return;
    vid.dataset.ceErrBound='1';
    vid.addEventListener('error',()=>{const p=vid.closest('.ce-media,.tg-ce');if(p)p.classList.add('img-err')});
    vid.addEventListener('loadeddata',()=>{const p=vid.closest('.ce-media,.tg-ce');if(p)p.classList.add('vid-ready')});
  });
  ceObserveTgs(root);
}
function ceApplyState(j){
  if(!j)return;
  if(j.set)CE.set=j.set;
  if(Array.isArray(j.items)){
    CE.items=j.items;
    CE.byId={};
    j.items.forEach(it=>{if(it&&it.custom_emoji_id)CE.byId[it.custom_emoji_id]=it});
  }
  if(j.limits)CE.limits=Object.assign({},CE.limits,j.limits);
  CE.loaded=true;
}
async function ceLoad(silent){
  if(CE.loading)return;
  CE.loading=true;
  ceRenderPanel();
  try{
    const j=await upApi('GET','/admin/custom-emojis?set='+encodeURIComponent(CE.setName));
    ceApplyState(j);
    CE.error=null;
    const needAuto=(!CE.items.length)&&(!CE.set||CE.set.status==='idle')&&!CE.autoTried;
    CE.loading=false;
    upRefreshEditorEmojis();
    ceRenderPanel();
    if(REL.built)upPrev();
    if(needAuto){
      CE.autoTried=true;
      await ceImport(false);
    }
  }catch(e){
    CE.loading=false;
    CE.error={error:(e&&e.message)||'Не удалось загрузить статус набора',reason:'',alternative:''};
    ceRenderPanel();
    if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить набор эмодзи'});
  }
}
async function ceImport(manual){
  if(CE.importing)return;
  CE.importing=true;
  CE.error=null;
  if(manual){
    CE.query='';
    CE.filter='all';
    const si=$('#uCeSearch');if(si)si.value='';
  }
  ceRenderPanel();
  let scrollNew=false;
  try{
    const j=await upApi('POST','/admin/custom-emojis/import',{set_name:CE.setName});
    ceApplyState(j);
    CE.error=null;
    if(manual){
      const added=Array.isArray(j.added_ids)?j.added_ids:[];
      CE.newIds=new Set(added);
      const addCnt=Number(j.added_count)||added.length;
      const remCnt=Number(j.removed_count)||0;
      if(addCnt>0){
        scrollNew=true;
        toast('+'+addCnt+' новых (всего '+CE.items.length+')');
      }else if(remCnt>0){
        toast('Обновлено: '+CE.items.length);
      }else{
        toast('Обновлено: '+CE.items.length);
      }
    }else{
      CE.newIds=new Set();
    }
  }catch(e){
    const d=(e&&e.data)||{};
    if(d.state)ceApplyState(d.state);
    CE.error={
      error:d.error||(e&&e.message)||'Не удалось импортировать набор',
      reason:d.reason||'',
      alternative:d.alternative||''
    };
    if(manual)hap('error');
  }
  CE.importing=false;
  upRefreshEditorEmojis();
  ceRenderPanel();
  if(REL.built)upPrev();
  if(scrollNew){
    const grid=$('#uCeGrid');
    if(grid)requestAnimationFrame(()=>{
      const first=grid.querySelector('.ce-tile.is-new');
      if(first)first.scrollIntoView({behavior:'smooth',block:'nearest'});
      else grid.scrollTop=grid.scrollHeight;
    });
  }
}
function ceFormatSummary(s){
  if(!s)return '';
  const parts=[];
  if(s.animated_count)parts.push('аним: '+s.animated_count);
  if(s.video_count)parts.push('видео: '+s.video_count);
  if(s.static_count)parts.push('стат: '+s.static_count);
  return parts.join(' · ');
}
function ceMatchesQuery(it,q){
  if(!q)return true;
  if(it.emoji&&it.emoji.indexOf(q)>=0)return true;
  if(String(it.custom_emoji_id||'').indexOf(q)>=0)return true;
  const kw=(String(it.keywords||'')+' '+(CE_KW[it.emoji]||'')).toLowerCase();
  if(kw.indexOf(q)>=0)return true;
  const fmt=it.is_animated?'анимация анимированный tgs lottie animated':it.is_video?'видео webm video':'статика статичный webp static';
  return fmt.indexOf(q)>=0;
}
function ceRenderGrid(){
  const grid=$('#uCeGrid');if(!grid)return;
  if(CE.importing&&!CE.items.length){
    grid.innerHTML='<div class="ce-empty">Загрузка…</div>';return;
  }
  if(!CE.items.length){
    grid.innerHTML='<div class="ce-empty">Нажмите обновить</div>';return;
  }
  const q=CE.query.trim().toLowerCase();
  const list=CE.items.filter(it=>ceMatchesQuery(it,q));
  if(!list.length){
    grid.innerHTML='<div class="ce-empty">Ничего не найдено</div>';return;
  }
  grid.innerHTML=list.map(it=>{
    const isNew=CE.newIds&&CE.newIds.has(it.custom_emoji_id);
    return '<button type="button" class="ce-tile'+(isNew?' is-new':'')+'" data-ce="pick" data-id="'+esc(it.custom_emoji_id)+'" data-emoji="'+esc(it.emoji)+'" title="'+esc(it.emoji)+'" aria-label="Вставить эмодзи '+esc(it.emoji)+'">'+
      ceMediaHtml(it,false)+'</button>';
  }).join('');
  ceBindMediaFallback(grid);
}
function ceRenderPanel(){
  const btn=$('#uCeBtn');
  if(btn){
    btn.classList.toggle('on',CE.open);
    btn.setAttribute('aria-expanded',CE.open?'true':'false');
  }
  const panel=$('#uCePanel');if(!panel)return;
  panel.hidden=!CE.open;
  if(!CE.open)return;

  const ref=$('#uCeRef');
  if(ref){
    ref.disabled=CE.importing;
    ref.classList.toggle('spin',CE.importing||CE.loading);
  }
  const st=CE.set;
  const isErr=(st&&st.status==='error')||!!CE.error;
  const errBox=$('#uCeErr');
  if(errBox){
    const msg=CE.error?CE.error.error:(isErr&&st&&st.last_error?st.last_error:'');
    if(msg){
      errBox.hidden=false;
      errBox.textContent=msg;
    }else{
      errBox.hidden=true;errBox.textContent='';
    }
  }
  ceRenderGrid();
  if(CE.open){
    ceUpdateCaretVisual();
    cePositionPanel();
  }
}
function ceSetEditMode(isOpen){
  ['uTitle','uText'].forEach(id=>{
    const el=$('#'+id);if(!el)return;
    if(isOpen){
      if(document.activeElement===el){try{el.blur()}catch(_){}}
      el.setAttribute('contenteditable','false');
      el.setAttribute('inputmode','none');
      el.classList.add('ce-pick-mode');
    }else{
      el.setAttribute('contenteditable','true');
      el.removeAttribute('inputmode');
      el.classList.remove('ce-pick-mode');
    }
  });
  const caret=$('#uCeCaret');
  if(caret&&!isOpen)caret.hidden=true;
}
function ceClose(){
  if(!CE.open)return;
  CE.open=false;
  ceSetEditMode(false);
  ceRenderPanel();
}
function ceToggle(){
  if(!CE.open){
    edSaveRange();
    CE.open=true;
    ceSetEditMode(true);
    hap();
    ceRenderPanel();
    if(!CE.loaded&&!CE.loading)ceLoad(true);
    requestAnimationFrame(()=>{ceUpdateCaretVisual();cePositionPanel()});
  }else{
    hap();
    ceClose();
  }
}
function ceUpdateCaretVisual(){
  const caret=$('#uCeCaret');if(!caret)return;
  if(!CE.open){caret.hidden=true;return}
  const targetId=UP.sel&&UP.sel.field==='uTitle'?'uTitle':'uText';
  const host=$('#'+targetId);
  if(!host){caret.hidden=true;return}
  const r=edRestoreRange(host);
  const rect=edGetCaretRect(r,host);
  const hostRect=host.getBoundingClientRect();
  if(!rect||rect.top<hostRect.top-4||rect.bottom>hostRect.bottom+4||hostRect.height<=0){
    caret.hidden=true;return;
  }
  caret.style.left=Math.round(rect.left)+'px';
  caret.style.top=Math.round(rect.top)+'px';
  caret.style.height=Math.max(18,Math.round(rect.height||22))+'px';
  caret.hidden=false;
}
function cePositionPanel(){
  const panel=$('#uCePanel');if(!panel||!CE.open)return;
  const targetId=UP.sel&&UP.sel.field==='uTitle'?'uTitle':'uText';
  const host=$('#'+targetId);
  const r=host?edRestoreRange(host):null;
  const anchor=(host&&edGetCaretRect(r,host))||($('#uCeBtn')&&$('#uCeBtn').getBoundingClientRect());
  if(!anchor)return;

  const vv=window.visualViewport;
  const vw=(vv&&vv.width)||window.innerWidth||360;
  const vh=(vv&&vv.height)||window.innerHeight||640;
  const offTop=(vv&&vv.offsetTop)||0;
  const offLeft=(vv&&vv.offsetLeft)||0;
  const panelW=panel.offsetWidth||Math.min(296,vw-24);
  const panelH=panel.offsetHeight||224;
  const topSafe=offTop+Math.max(12,parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sat'))||0);
  const maxTop=Math.max(topSafe,offTop+vh-panelH-12);

  let left=anchor.left-panelW/2;
  left=Math.max(offLeft+12,Math.min(offLeft+vw-panelW-12,left));

  let top=anchor.bottom+10;
  if(top+panelH>offTop+vh-12){
    const above=anchor.top-panelH-10;
    if(above>=topSafe)top=above;
    else top=maxTop;
  }
  top=Math.max(topSafe,Math.min(maxTop,top));

  panel.style.left=Math.round(left)+'px';
  panel.style.top=Math.round(top)+'px';
}

/* ---------- Визуальный inline-редактор Custom Emoji (#uTitle / #uText contenteditable) ---------- */
function edMakeTokenHtml(id,emoji){
  const sid=String(id||'');
  const em=String(emoji||'').trim()||'⭐';
  const known=CE.byId[sid]||{custom_emoji_id:sid,emoji:em};
  const inner=ceMediaHtml(known,true);
  return '<span class="ce-ed-tok" contenteditable="false" data-ce-id="'+esc(sid)+'" data-ce-emoji="'+esc(em)+'">'+inner+'</span>';
}
let _edMutating=false,_edLastMarkup='',_edMutRaf=0;
function edRichToHtml(src,opts){
  const allowUnder=!!opts.underline;
  let out='',i=0,justClosed=false,len=src.length;
  while(i<len){
    const ch=src[i];
    if(ch==='\n'){out+='<br>';justClosed=false;i++;continue}
    if(ch==='{'||ch==='!'||ch==='<'){
      const ce=ceMatchAt(src,i);
      if(ce){out+=edMakeTokenHtml(ce.id,ce.emoji);i+=ce.len;justClosed=true;continue}
    }
    if(opts.code&&ch==='`'){
      const close=src.indexOf('`',i+1),nl=src.indexOf('\n',i+1);
      if(close>i+1&&(nl===-1||close<nl)){
        out+=esc(src.slice(i,close+1));
        i=close+1;justClosed=true;continue;
      }
    }
    if(opts.link&&ch==='['){
      const lm=ceMatchLinkAt(src,i);
      if(lm){
        out+='['+edRichToHtml(lm.label,{bold:opts.bold,italic:opts.italic,underline:allowUnder,link:false,code:false})+']('+esc(lm.url)+')';
        i+=lm.len;justClosed=true;continue;
      }
    }
    if(opts.bold&&ch==='*'&&src[i+1]==='*'){
      const close=ceFindBoldEnd(src,i+2);
      if(close>i+2){
        out+='<b>'+edRichToHtml(src.slice(i+2,close),{bold:false,italic:opts.italic,underline:allowUnder,link:opts.link,code:false})+'</b>';
        i=close+2;justClosed=true;continue;
      }
    }
    if(opts.italic&&ch==='*'&&src[i+1]!=='*'){
      const prev=!justClosed&&i>0?src[i-1]:'';
      if(!prev||!/[*\w]/.test(prev)){
        const close=ceFindItalicEnd(src,i+1);
        if(close>i+1){
          out+='<i>'+edRichToHtml(src.slice(i+1,close),{bold:opts.bold,italic:false,underline:allowUnder,link:opts.link,code:false})+'</i>';
          i=close+1;justClosed=true;continue;
        }
      }
    }
    if(allowUnder&&ch==='_'&&src[i+1]==='_'){
      const prev=!justClosed&&i>0?src[i-1]:'';
      if(!prev||!/[_\w]/.test(prev)){
        const close=ceFindUnderEnd(src,i+2);
        if(close>i+2){
          out+='<u>'+edRichToHtml(src.slice(i+2,close),{bold:opts.bold,italic:opts.italic,underline:false,link:opts.link,code:false})+'</u>';
          i=close+2;justClosed=true;continue;
        }
      }
    }
    out+=esc(ch);justClosed=false;i++;
  }
  return out;
}
function markupToEdHtml(str,singleLine){
  const s=String(str||'');
  if(!s)return '';
  if(!singleLine){
    return edRichToHtml(s.replace(/\r\n?/g,'\n'),{bold:true,italic:true,underline:true,link:true,code:true});
  }
  const re=new RegExp(CE_TOKEN_RE.source,'g');
  let out='',last=0,m;
  while((m=re.exec(s))!==null){
    if(m.index>last){
      out+=esc(s.slice(last,m.index).replace(/[\r\n]+/g,' '));
    }
    const info=ceNormMatch(m);
    out+=edMakeTokenHtml(info.id,info.emoji);
    last=m.index+m[0].length;
  }
  if(last<s.length){
    out+=esc(s.slice(last).replace(/[\r\n]+/g,' '));
  }
  return out;
}
function isBlockPrevNewline(prev){
  if(!prev)return true;
  if(prev.nodeType===1){
    const t=prev.tagName.toLowerCase();
    if(t==='br')return true;
    if(t==='div'||t==='p'||t==='li'||t==='blockquote')return false;
  }
  return false;
}
function edApplyFmtStyle(node,inherited){
  const st={b:inherited.b,i:inherited.i,u:inherited.u};
  const tag=node.tagName.toLowerCase();
  if(tag==='b'||tag==='strong')st.b=true;
  if(tag==='i'||tag==='em')st.i=true;
  if(tag==='u'||tag==='ins')st.u=true;
  const css=(node.getAttribute&&node.getAttribute('style'))||'';
  if(css){
    css.split(';').forEach(decl=>{
      const colon=decl.indexOf(':');
      if(colon<0)return;
      const prop=decl.slice(0,colon).trim().toLowerCase();
      const val=decl.slice(colon+1).trim().toLowerCase();
      if(prop==='font-weight'){
        if(/^(bold|bolder|[6-9]00)$/.test(val))st.b=true;
        else if(/^(normal|lighter|[1-5]00)$/.test(val))st.b=false;
      }else if(prop==='font-style'){
        if(/^(italic|oblique)\b/.test(val))st.i=true;
        else if(/^normal\b/.test(val))st.i=false;
      }else if(prop==='text-decoration'||prop==='text-decoration-line'){
        if(/\bunderline\b/.test(val))st.u=true;
        else if(/\bnone\b/.test(val))st.u=false;
      }
    });
  }
  return st;
}
function edCollectRuns(node,state,lines,plain){
  if(!node)return;
  if(node.nodeType===3){
    const raw=(node.nodeValue||'').replace(/\u00a0/g,' ').replace(/\r\n?/g,'\n');
    if(!raw)return;
    const parts=raw.split('\n');
    for(let k=0;k<parts.length;k++){
      if(k>0)lines.push([]);
      if(parts[k])lines[lines.length-1].push({text:parts[k],b:state.b,i:state.i,u:state.u});
    }
    return;
  }
  if(node.nodeType===11){
    for(let c=node.firstChild;c;c=c.nextSibling)edCollectRuns(c,state,lines,plain);
    return;
  }
  if(node.nodeType!==1)return;
  const tag=node.tagName.toLowerCase();
  if(tag==='br'){lines.push([]);return}
  const ceId=node.getAttribute&&node.getAttribute('data-ce-id');
  const isTok=ceId&&((node.classList&&node.classList.contains('ce-ed-tok'))||node.getAttribute('contenteditable')==='false');
  if(isTok){
    const em=node.getAttribute('data-ce-emoji')||'⭐';
    lines[lines.length-1].push({text:'{{'+em+'|'+ceId+'}}',b:state.b,i:state.i,u:state.u});
    return;
  }
  if(tag==='tg-emoji'){
    const eid=(node.getAttribute('emoji-id')||'').trim();
    const alt=(node.textContent||'').trim()||'⭐';
    const tok=/^-?\d{1,30}$/.test(eid)?'{{'+alt+'|'+eid+'}}':alt;
    lines[lines.length-1].push({text:tok,b:state.b,i:state.i,u:state.u});
    return;
  }
  const nextState=plain?state:edApplyFmtStyle(node,state);
  const isBlock=tag==='div'||tag==='p'||tag==='li'||tag==='h1'||tag==='h2'||tag==='h3'||tag==='h4'||tag==='h5'||tag==='h6'||tag==='blockquote';
  if(isBlock){
    // Chrome/WebKit кладёт пустую строку как <div><br></div>
    const fc=node.firstChild;
    const isEmptyBr=fc&&!fc.nextSibling&&fc.nodeType===1&&fc.tagName.toLowerCase()==='br';
    if(isEmptyBr){lines.push([]);return}
    if(node.previousSibling&&!isBlockPrevNewline(node.previousSibling))lines.push([]);
  }
  for(let c=node.firstChild;c;c=c.nextSibling)edCollectRuns(c,nextState,lines,plain);
}
function edSerializeLines(lines,plain){
  return lines.map(rawRuns=>{
    if(!rawRuns.length)return '';
    const merged=[];
    for(let k=0;k<rawRuns.length;k++){
      const r=rawRuns[k];
      const prev=merged.length?merged[merged.length-1]:null;
      if(prev&&prev.b===r.b&&prev.i===r.i&&prev.u===r.u)prev.text+=r.text;
      else merged.push({text:r.text,b:r.b,i:r.i,u:r.u});
    }
    return merged.map(r=>{
      if(plain||(!r.b&&!r.i&&!r.u))return r.text;
      const m=r.text.match(/^([ \t]*)([\s\S]*?)([ \t]*)$/);
      let core=m[2];
      if(!core)return r.text;
      if(r.u&&!(core.length>4&&core.startsWith('__')&&core.endsWith('__')))core='__'+core+'__';
      if(r.i&&!(core.length>2&&core.startsWith('*')&&core.endsWith('*')&&!core.startsWith('**')))core='*'+core+'*';
      if(r.b&&!(core.length>4&&core.startsWith('**')&&core.endsWith('**')))core='**'+core+'**';
      return m[1]+core+m[3];
    }).join('');
  }).join('\n');
}
function edToMarkup(root,opts){
  if(!root)return '';
  if(typeof root.value==='string')return root.value;
  const plain=!!(opts&&opts.plain);
  const lines=[[]];
  const base={b:false,i:false,u:false};
  for(let c=root.firstChild;c;c=c.nextSibling)edCollectRuns(c,base,lines,plain);
  const out=edSerializeLines(lines,plain);
  if(out==='\n')return '';
  return out;
}
function upGetTitle(){
  const el=$('#uTitle');if(!el)return '';
  return edToMarkup(el,{plain:true}).replace(/[\r\n]+/g,' ');
}
function upGetText(){
  const el=$('#uText');if(!el)return '';
  return edToMarkup(el);
}
function upSetTitle(val){
  const el=$('#uTitle');if(!el)return;
  if(typeof el.value==='string'){el.value=val||'';return}
  el.innerHTML=markupToEdHtml(val||'',true);
  ceBindMediaFallback(el);
}
function upSetText(val){
  const el=$('#uText');if(!el)return;
  if(typeof el.value==='string'){el.value=val||'';return}
  _edMutating=true;
  try{
    el.innerHTML=markupToEdHtml(val||'',false);
    ceBindMediaFallback(el);
    _edLastMarkup=upGetText();
  }finally{_edMutating=false}
}
function upRefreshEditorEmojis(){
  _edMutating=true;
  try{
    ['uTitle','uText'].forEach(id=>{
      const el=$('#'+id);if(!el)return;
      el.querySelectorAll('.ce-ed-tok[data-ce-id]').forEach(tok=>{
        const ceId=tok.getAttribute('data-ce-id');
        const em=tok.getAttribute('data-ce-emoji')||'⭐';
        const known=CE.byId[ceId];
        if(!known)return;
        if(tok.dataset.ceHydrated==='1'&&tok.dataset.ceVer===(known.file_unique_id||known.file_id))return;
        tok.innerHTML=ceMediaHtml(known,true);
        tok.dataset.ceHydrated='1';
        tok.dataset.ceVer=known.file_unique_id||known.file_id||'';
      });
      ceBindMediaFallback(el);
    });
  }finally{_edMutating=false}
}
function edCleanEmpty(el){
  if(!el||typeof el.value==='string')return;
  if(!el.textContent&&!el.querySelector('.ce-ed-tok')){
    const brs=el.querySelectorAll('br');
    if(brs.length<=1&&el.childNodes.length<=1)el.innerHTML='';
  }
}
function edSaveRange(){
  try{
    const sel=window.getSelection();
    if(!sel||!sel.rangeCount)return;
    const r=sel.getRangeAt(0);
    const ti=$('#uTitle'),te=$('#uText');
    const host=(ti&&ti.contains(r.commonAncestorContainer))?ti:(te&&te.contains(r.commonAncestorContainer))?te:null;
    if(!host)return;
    UP.sel={field:host.id,start:0,end:0};
    UP.range=r.cloneRange();
  }catch(_){}
}
function edRestoreRange(el){
  if(!el)return null;
  let r=null;
  if(UP.range&&el.contains(UP.range.commonAncestorContainer)){
    r=UP.range.cloneRange();
  }else{
    r=document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
  }
  return r;
}
function edExactRangeFromPoint(el,clientX,clientY){
  const fallbackEnd=()=>{
    const r=document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    return r;
  };
  const fallbackStart=()=>{
    const r=document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    return r;
  };
  if(!el||!el.childNodes||!el.childNodes.length)return fallbackStart();

  // Прямое попадание в inline-эмодзи
  try{
    const hit=document.elementFromPoint(clientX,clientY);
    const tok=hit&&hit.closest&&hit.closest('.ce-ed-tok');
    if(tok&&el.contains(tok)){
      const tr=tok.getBoundingClientRect();
      const r=document.createRange();
      if(clientX<tr.left+tr.width/2)r.setStartBefore(tok);
      else r.setStartAfter(tok);
      r.collapse(true);
      return r;
    }
  }catch(_){}

  // Собираем все визуальные сегменты строк (текстовые фрагменты, inline-эмодзи, <br>)
  const segs=[];
  const walk=node=>{
    if(!node)return;
    if(node.nodeType===3){
      const val=node.nodeValue||'';
      if(!val.length)return;
      const tr=document.createRange();
      tr.selectNodeContents(node);
      const rects=tr.getClientRects();
      for(let i=0;i<rects.length;i++){
        const rc=rects[i];
        if(rc.height>0||rc.width>0)segs.push({kind:'text',node:node,left:rc.left,right:rc.right,top:rc.top,bottom:rc.bottom});
      }
      return;
    }
    if(node.nodeType!==1)return;
    if(node.classList&&node.classList.contains('ce-ed-tok')){
      const rc=node.getBoundingClientRect();
      if(rc.height>0||rc.width>0)segs.push({kind:'tok',node:node,left:rc.left,right:rc.right,top:rc.top,bottom:rc.bottom});
      return;
    }
    if(node.tagName==='BR'){
      const rc=node.getBoundingClientRect();
      if(rc.height>0)segs.push({kind:'br',node:node,left:rc.left,right:rc.right,top:rc.top,bottom:rc.bottom});
      return;
    }
    for(let c=node.firstChild;c;c=c.nextSibling)walk(c);
  };
  walk(el);

  if(segs.length){
    let maxBottom=-Infinity;
    for(let i=0;i<segs.length;i++)if(segs[i].bottom>maxBottom)maxBottom=segs[i].bottom;
    if(clientY>maxBottom+6)return fallbackEnd();

    // Находим визуальную строку, ближайшую по Y к точке тапа
    let targetMid=null,bestDist=Infinity;
    for(let i=0;i<segs.length;i++){
      const s=segs[i];
      const d=(clientY>=s.top&&clientY<=s.bottom)?0:Math.min(Math.abs(clientY-s.top),Math.abs(clientY-s.bottom));
      if(d<bestDist){bestDist=d;targetMid=(s.top+s.bottom)/2}
    }
    const line=segs.filter(s=>Math.abs((s.top+s.bottom)/2-targetMid)<=Math.max(8,(s.bottom-s.top)*0.55));
    if(line.length){
      line.sort((a,b)=>a.left-b.left);
      const first=line[0],last=line[line.length-1];
      const rangeAtSegStart=s=>{
        const r=document.createRange();
        if(s.kind==='text')r.setStart(s.node,0);
        else r.setStartBefore(s.node);
        r.collapse(true);
        return r;
      };
      const rangeAtSegEnd=s=>{
        const r=document.createRange();
        if(s.kind==='text')r.setStart(s.node,s.node.nodeValue.length);
        else if(s.kind==='br')r.setStartBefore(s.node);
        else r.setStartAfter(s.node);
        r.collapse(true);
        return r;
      };
      if(clientX<=first.left+1)return rangeAtSegStart(first);
      if(clientX>=last.right-1)return rangeAtSegEnd(last);

      // Ищем сегмент, содержащий или ближайший по X
      let picked=null,minX=Infinity;
      for(let i=0;i<line.length;i++){
        const s=line[i];
        if(clientX>=s.left&&clientX<=s.right){picked=s;break}
        const dx=Math.min(Math.abs(clientX-s.left),Math.abs(clientX-s.right));
        if(dx<minX){minX=dx;picked=s}
      }
      if(picked){
        if(picked.kind==='tok'){
          const r=document.createRange();
          if(clientX<picked.left+(picked.right-picked.left)/2)r.setStartBefore(picked.node);
          else r.setStartAfter(picked.node);
          r.collapse(true);
          return r;
        }
        if(picked.kind==='br')return rangeAtSegStart(picked);
        // Точный бинарный поиск символа внутри текстового узла (с учётом переносов строк)
        const val=picked.node.nodeValue||'';
        const lineTop=picked.top-2,lineBottom=picked.bottom+2;
        const charRect=idx=>{
          const cr=document.createRange();
          cr.setStart(picked.node,idx);
          cr.setEnd(picked.node,Math.min(val.length,idx+1));
          const list=cr.getClientRects();
          for(let k=0;k<list.length;k++){
            if(list[k].height>0||list[k].width>0)return list[k];
          }
          return cr.getBoundingClientRect();
        };
        let lo=0,hi=val.length;
        // Ограничиваем диапазон символами именно на этой визуальной строке
        const chars=[];
        for(let idx=0;idx<val.length;idx++){
          const rc=charRect(idx);
          if((rc.height>0||rc.width>0)&&rc.bottom>=lineTop&&rc.top<=lineBottom){
            chars.push({idx:idx,left:rc.left,right:rc.right,mid:(rc.left+rc.right)/2});
          }
        }
        if(chars.length){
          let bestIdx=chars[0].idx;
          if(clientX<=chars[0].mid){
            bestIdx=chars[0].idx;
          }else if(clientX>=chars[chars.length-1].mid){
            bestIdx=chars[chars.length-1].idx+1;
          }else{
            lo=0;hi=chars.length-1;
            while(lo<=hi){
              const mid=(lo+hi)>>1;
              if(clientX<chars[mid].mid){bestIdx=chars[mid].idx;hi=mid-1}
              else{bestIdx=chars[mid].idx+1;lo=mid+1}
            }
          }
          // Не разрываем суррогатные пары
          if(bestIdx>0&&bestIdx<val.length){
            const prev=val.charCodeAt(bestIdx-1),cur=val.charCodeAt(bestIdx);
            if(prev>=0xD800&&prev<=0xDBFF&&cur>=0xDC00&&cur<=0xDFFF)bestIdx++;
          }
          const r=document.createRange();
          r.setStart(picked.node,Math.max(0,Math.min(val.length,bestIdx)));
          r.collapse(true);
          return r;
        }
      }
    }
  }

  // Fallback через браузерный caretPositionFromPoint / caretRangeFromPoint
  try{
    if(document.caretPositionFromPoint){
      const cp=document.caretPositionFromPoint(clientX,clientY);
      if(cp&&cp.offsetNode&&el.contains(cp.offsetNode)){
        const r=document.createRange();
        r.setStart(cp.offsetNode,cp.offset);
        r.collapse(true);
        return r;
      }
    }else if(document.caretRangeFromPoint){
      const cr=document.caretRangeFromPoint(clientX,clientY);
      if(cr&&el.contains(cr.startContainer)){cr.collapse(true);return cr}
    }
  }catch(_){}
  return fallbackEnd();
}
function edGetCaretRect(range,hostEl){
  if(!hostEl)return null;
  if(range){
    try{
      const rects=range.getClientRects();
      for(let i=0;i<rects.length;i++){
        if(rects[i].height>0)return {left:rects[i].left,top:rects[i].top,bottom:rects[i].bottom,height:rects[i].height};
      }
    }catch(_){}
    // Fallback для collapsed Range в Safari / WebKit
    try{
      const sc=range.startContainer,so=range.startOffset;
      if(sc&&sc.nodeType===3&&sc.nodeValue&&sc.nodeValue.length>0){
        if(so>0){
          const r1=document.createRange();
          r1.setStart(sc,so-1);r1.setEnd(sc,so);
          const ls=r1.getClientRects();
          const rc=ls.length?ls[ls.length-1]:r1.getBoundingClientRect();
          if(rc.height>0)return {left:rc.right,top:rc.top,bottom:rc.bottom,height:rc.height};
        }
        if(so<sc.nodeValue.length){
          const r2=document.createRange();
          r2.setStart(sc,so);r2.setEnd(sc,so+1);
          const ls=r2.getClientRects();
          const rc=ls.length?ls[0]:r2.getBoundingClientRect();
          if(rc.height>0)return {left:rc.left,top:rc.top,bottom:rc.bottom,height:rc.height};
        }
      }else if(sc&&sc.nodeType===1){
        const prev=so>0?sc.childNodes[so-1]:null;
        const next=sc.childNodes[so]||null;
        if(prev&&prev.nodeType===1&&prev.tagName!=='BR'){
          const rc=prev.getBoundingClientRect();
          if(rc.height>0)return {left:rc.right,top:rc.top,bottom:rc.bottom,height:rc.height};
        }
        if(next&&next.nodeType===1&&next.tagName!=='BR'){
          const rc=next.getBoundingClientRect();
          if(rc.height>0)return {left:rc.left,top:rc.top,bottom:rc.bottom,height:rc.height};
        }
        if(prev&&prev.nodeType===1&&prev.tagName==='BR'){
          const rc=prev.getBoundingClientRect();
          const hr=hostEl.getBoundingClientRect();
          if(rc.height>0)return {left:hr.left+16,top:rc.bottom,bottom:rc.bottom+rc.height,height:rc.height};
        }
        if(prev&&prev.nodeType===3&&prev.nodeValue&&prev.nodeValue.length>0){
          const r1=document.createRange();
          r1.setStart(prev,prev.nodeValue.length-1);r1.setEnd(prev,prev.nodeValue.length);
          const ls=r1.getClientRects();
          const rc=ls.length?ls[ls.length-1]:r1.getBoundingClientRect();
          if(rc.height>0)return {left:rc.right,top:rc.top,bottom:rc.bottom,height:rc.height};
        }
      }
    }catch(_){}
  }
  const hr=hostEl.getBoundingClientRect();
  return {left:hr.left+16,top:hr.top+12,bottom:hr.top+34,height:22};
}
function edSetCaretAfter(node,el){
  try{
    const r=document.createRange();
    r.setStartAfter(node);
    r.collapse(true);
    if(!CE.open){
      const sel=window.getSelection();
      if(sel){sel.removeAllRanges();sel.addRange(r)}
    }
    UP.range=r.cloneRange();
    if(el)UP.sel={field:el.id,start:0,end:0};
  }catch(_){}
}
function edInsertMarkup(el,markup,caretBack){
  if(!el)return;
  const single=el.id==='uTitle';
  const r=edRestoreRange(el);
  if(!r)return;
  _edMutating=true;
  try{
    r.deleteContents();
    const tmp=document.createElement('span');
    tmp.innerHTML=markupToEdHtml(markup,single);
    const frag=document.createDocumentFragment();
    let lastNode=null;
    while(tmp.firstChild){
      lastNode=tmp.firstChild;
      frag.appendChild(lastNode);
    }
    r.insertNode(frag);
    ceBindMediaFallback(el);
    if(lastNode){
      if(caretBack&&lastNode.nodeType===3&&lastNode.nodeValue.length>=caretBack){
        try{
          const sel=window.getSelection();
          const nr=document.createRange();
          nr.setStart(lastNode,lastNode.nodeValue.length-caretBack);
          nr.collapse(true);
          if(!CE.open&&sel){sel.removeAllRanges();sel.addRange(nr)}
          UP.range=nr.cloneRange();
        }catch(_){edSetCaretAfter(lastNode,el)}
      }else{
        edSetCaretAfter(lastNode,el);
      }
    }
    if(el.id==='uText')_edLastMarkup=upGetText();
  }finally{_edMutating=false}
  UP.token=null;
  if(!CE.open)el.focus();
  upPrev();
  upSaveDraftDebounced();
  if(CE.open){ceUpdateCaretVisual();cePositionPanel()}
}
function ceInsertEmoji(id,emoji){
  const targetId=UP.sel&&UP.sel.field==='uTitle'?'uTitle':'uText';
  const el=$('#'+targetId);
  if(!el)return;
  const r=edRestoreRange(el);
  if(!r)return;
  _edMutating=true;
  try{
    r.deleteContents();
    const tmp=document.createElement('span');
    tmp.innerHTML=edMakeTokenHtml(id,emoji);
    const tok=tmp.firstChild;
    if(!tok)return;
    r.insertNode(tok);
    ceBindMediaFallback(tok);
    edSetCaretAfter(tok,el);
    if(el.id==='uText')_edLastMarkup=upGetText();
  }finally{_edMutating=false}
  UP.token=null;
  hap();
  upPrev();
  upSaveDraftDebounced();
  if(CE.open){
    requestAnimationFrame(()=>{ceUpdateCaretVisual();cePositionPanel()});
  }
}
function upTrackSel(el){
  if(!el||(el.id!=='uTitle'&&el.id!=='uText'))return;
  UP.sel.field=el.id;
  edSaveRange();
}
function upSaveDraftLocal(title,text){
  try{
    if(!title&&!text)localStorage.removeItem(UP.draftKey);
    else localStorage.setItem(UP.draftKey,JSON.stringify({title:title,text:text,ts:Date.now()}));
  }catch(_){}
}
function upSaveDraftDebounced(){
  if(!$('#uTitle')||!$('#uText'))return;
  const title=upGetTitle(),text=upGetText();
  upSaveDraftLocal(title,text);
  UP.draftStatus=title.trim()||text.trim()?'Сохранение черновика…':'';
  upRenderMeta();
  clearTimeout(UP.draftTimer);
  UP.draftTimer=setTimeout(async()=>{
    try{
      if(!title.trim()&&!text.trim())await upApi('DELETE','/admin/broadcasts/draft');
      else await upApi('PUT','/admin/broadcasts/draft',{title:title,text:text});
      UP.draftStatus=title.trim()||text.trim()?'Черновик сохранён':'';
    }catch(_){
      UP.draftStatus=title.trim()||text.trim()?'Локальный черновик':'';
    }
    upRenderMeta();
  },1500);
}
async function upRestoreDraft(){
  if(UP.draftLoaded)return;
  UP.draftLoaded=true;
  if(!$('#uTitle')||!$('#uText'))return;
  if(upGetTitle().trim()||upGetText().trim())return;
  let restored=null;
  try{
    const j=await upApi('GET','/admin/broadcasts/draft');
    if(j&&j.draft&&(j.draft.title||j.draft.text))restored=j.draft;
  }catch(_){}
  if(!restored){
    try{
      const raw=localStorage.getItem(UP.draftKey);
      if(raw){const p=JSON.parse(raw);if(p&&(p.title||p.text))restored=p}
    }catch(_){}
  }
  if(restored&&!upGetTitle().trim()&&!upGetText().trim()){
    upSetTitle(restored.title||'');
    upSetText(restored.text||'');
    UP.draftStatus='Черновик восстановлен';
    upPrev();
  }
}
async function upClearDraft(){
  clearTimeout(UP.draftTimer);
  UP.draftStatus='';
  upSaveDraftLocal('','');
  try{await upApi('DELETE','/admin/broadcasts/draft')}catch(_){}
}
async function upApi(method,path,body){
  if(!tg||!tg.initData)throw needTg();
  const h={'X-Telegram-Init-Data':tg.initData};
  if(body)h['Content-Type']='application/json';
  const r=await fetchRetry(CLOUD_API+path,{method:method,headers:h,cache:'no-store',body:body?JSON.stringify(body):undefined},{timeoutMs:25000});
  let j={};try{j=await r.json()}catch(e){}
  if(!r.ok){const er=cloudErr(r,j);er.data=j;throw er}
  return j;
}
async function prepTgImage(f){   // Telegram надёжно принимает JPEG/PNG; остальное конвертируем в JPEG
  if(f.type==='image/jpeg'||f.type==='image/png'){const r=await prepImageFile(f,f.type);return r.blob}
  const img=await loadImg(f),w=img.naturalWidth,h=img.naturalHeight,k=Math.min(1,2048/Math.max(w,h));
  const cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(w*k));cv.height=Math.max(1,Math.round(h*k));
  const cx=cv.getContext('2d');cx.fillStyle='#fff';cx.fillRect(0,0,cv.width,cv.height);cx.drawImage(img,0,0,cv.width,cv.height);
  const b=await new Promise(r=>cv.toBlob(r,'image/jpeg',.9));
  if(!b)throw new Error('img');
  return b;
}
function statLine(s){
  return 'Доставлено <em>'+s.sent+'</em> из '+s.total+' · Заблокировали бота: '+s.blocked+' · Ошибки: '+s.failed;
}
function upAtts(){
  const el=$('#uAtts');if(!el)return;
  el.innerHTML=UP.media.map(m=>'<div class="att'+(m.state==='up'?' up':'')+(m.state==='err'?' er':'')+'">'+
    (m.type==='video'
      ?'<video src="'+m.url+'#t=0.1" muted playsinline preload="metadata" style="width:64px;height:64px;object-fit:cover;display:block"></video>'
      :'<img alt="" src="'+m.url+'">')+
    '<button class="x" data-urm="'+m.uid+'" aria-label="Убрать">'+ic('x',12)+'</button></div>').join('');
}
function upRenderMeta(compiled){
  const el=$('#uMeta');if(!el)return;
  const title=upGetTitle(),text=upGetText();
  const m=compiled||composeTgMsg(title,text);
  const parts=[];
  const maxTxt=CE.limits.text_max||4000;
  const maxCap=CE.limits.caption_max||1024;
  parts.push(m.text.length+'/'+maxTxt);
  if(m.customEmojiCount)parts.push('✨ '+m.customEmojiCount);
  if(UP.media.length&&m.text.length>maxCap)parts.push('текст отправится 2-м сообщением (>'+maxCap+')');
  if(UP.draftStatus)parts.push(UP.draftStatus);
  const hasContent=!!(title.trim()||text.trim()||UP.media.length);
  el.innerHTML='<span class="u-meta-txt'+(m.text.length>maxTxt?' over':'')+'">'+esc(parts.join(' · '))+'</span>'+
    (hasContent?'<button type="button" class="u-meta-clr" data-u="uclr">Очистить</button>':'');
}
function upPrev(){
  const el=$('#uPrev');if(!el)return;
  const compiled=composeTgMsg(upGetTitle(),upGetText());
  const html=renderTgPreviewHtml(compiled.text,compiled.entities),m=UP.media;
  upRenderMeta(compiled);
  if(!html&&!m.length){el.innerHTML='<div class="hint">Начните вводить текст — здесь появится предпросмотр.</div>';return}
  const time=new Date().toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
  const mh=m.length?'<div class="tgm n'+Math.min(m.length,4)+'">'+m.map(x=>x.type==='video'
    ?'<video src="'+x.url+'#t=0.1" muted playsinline preload="metadata"></video>'
    :'<img alt="" src="'+x.url+'">').join('')+'</div>':'';
  el.innerHTML='<div class="tgp"><div class="tgb">'+mh+(html?'<div class="tgt">'+html+'</div>':'')+'<div class="tgs">'+time+'</div></div></div>';
  ceBindMediaFallback(el);
}
function upCount(){
  const el=$('#uCount');if(!el)return;
  const u=UP.users;
  el.innerHTML=u?'Получателей: <b>'+(u.total-u.blocked)+'</b> (всего в базе '+u.total+', заблокировали бота '+u.blocked+')':'';
}
function upProgress(){
  const el=$('#uProg');if(!el)return;
  const s=UP.cur;if(!s){el.innerHTML='';return}
  const done=s.sent+s.failed+s.blocked,pc=s.total?Math.min(100,done/s.total*100):100,fin=s.status!=='sending';
  const title=fin?(s.status==='done'?'Рассылка завершена':'Рассылка отменена'):(UP.running?'Идёт рассылка…':'Рассылка на паузе');
  el.innerHTML='<div class="uc"><div class="uh"><b>'+title+'</b></div><div class="ul">'+statLine(s)+'</div>'+
    '<div class="bar"><i style="width:'+pc.toFixed(1)+'%"></i></div>'+
    (s.last_error&&s.failed?'<div class="ul sub">Последняя ошибка: '+esc(s.last_error)+'</div>':'')+
    (!fin?'<div class="btns">'+(UP.running?'<button class="btn" data-u="pause">Пауза</button>':'<button class="btn pri" data-u="resume" data-id="'+esc(s.id)+'">Продолжить</button>')+'</div>':'')+'</div>';
}
function upHist(){
  const el=$('#uHist');if(!el)return;
  const clr=$('#uHistClear');
  if(clr)clr.hidden=!UP.items.some(x=>x.status!=='sending');
  if(!UP.items.length){el.innerHTML='<div class="hint">Рассылок пока не было.</div>';return}
  const lbl={sending:'Не завершена',done:'Завершена',cancelled:'Отменена'};
  el.innerHTML=UP.items.map(s=>{
    const name=(s.title||s.preview||(s.media?'Медиа-сообщение':'Без заголовка')).replace(/\s+/g,' ').slice(0,60);
    const d=new Date(s.created_at).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
    const ceTag=s.custom_emoji_count?' · ✨ '+s.custom_emoji_count:'';
    const act=(s.status==='sending'&&!UP.running)?'<button class="btn pri sm" data-u="resume" data-id="'+esc(s.id)+'">Продолжить</button><button class="btn dan sm" data-u="cancel" data-id="'+esc(s.id)+'">Отменить</button>':'';
    const loadBtn=(s.raw_title||s.text)?'<button class="btn sm" data-u="bload" data-id="'+esc(s.id)+'">Открыть</button>':'';
    const btns=(act||loadBtn)?'<div class="btns">'+loadBtn+act+'</div>':'';
    const del=s.status!=='sending'?'<button class="btn dan sm" data-u="bdel" data-id="'+esc(s.id)+'" aria-label="Удалить из истории" style="flex:none;padding:0;width:32px;height:32px;display:grid;place-items:center">'+ic('minus',16)+'</button>':'';
    return '<div class="uc"><div class="uh"><b>'+esc(name)+'</b>'+del+'</div><div class="ul sub">'+d+' · '+(lbl[s.status]||s.status)+(s.media?' · вложений: '+s.media:'')+ceTag+'</div><div class="ul">'+statLine(s)+'</div>'+btns+'</div>';
  }).join('');
}
async function upLoad(silent){
  if(UP.inflight)return UP.inflight;
  const run=upLoadRun(silent);
  UP.inflight=run;
  try{await run}finally{UP.inflight=null}
}
async function upLoadRun(silent){
  try{
    const j=await upApi('GET','/admin/broadcasts');
    UP.items=j.items||[];UP.users=j.users||null;UP.ts=Date.now();
    if(REL.built){upHist();upCount()}
  }catch(e){if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить историю рассылок'})}
}
function upContent(){
  const title=upGetTitle().trim(),text=upGetText().trim();
  if(UP.media.some(m=>m.state==='up')){infoBox('Файлы ещё загружаются','Подождите, пока фото и видео загрузятся на сервер, и попробуйте снова.');return null}
  if(UP.media.some(m=>m.state==='err')){warnBox('Часть файлов не загрузилась','Уберите файлы с красной рамкой (крестик на превью) или добавьте их заново.');return null}
  if(!title&&!text&&!UP.media.length){infoBox('Сообщение пустое','Добавьте текст, заголовок или хотя бы одно фото или видео.');return null}
  const compiled=composeTgMsg(title,text);
  const maxTxt=CE.limits.text_max||4000,maxEnt=CE.limits.max_entities||100;
  if(compiled.titlePlain.length>200){warnBox('Заголовок слишком длинный','Готовый заголовок не должен превышать 200 символов UTF-16.');return null}
  if(compiled.text.length>maxTxt){warnBox('Текст слишком длинный','Максимум '+maxTxt+' символов UTF-16 (сейчас '+compiled.text.length+').');return null}
  if(compiled.entities.length>maxEnt){warnBox('Слишком много форматирования','Telegram допускает не более '+maxEnt+' entities/Custom Emoji на сообщение (сейчас '+compiled.entities.length+').');return null}
  return {
    title:title,
    text:text,
    plain_text:compiled.text,
    entities:compiled.entities,
    media:UP.media.map(m=>({id:m.fileId,type:m.type}))
  };
}
async function upAdd(files){
  for(const f of files){
    const fn='«'+(f.name||'файл')+'»';
    if(UP.media.length>=10){infoBox('Слишком много вложений','В одном уведомлении может быть не больше 10 фото и видео.');break}
    const isV=/^video\//.test(f.type),isI=/^image\//.test(f.type);
    if(!isV&&!isI){warnBox('Этот формат не подходит',fn+': в уведомление можно добавить фото (JPEG, PNG, WebP, GIF) и видео MP4.');continue}
    if(isV&&f.type!=='video/mp4'){warnBox('Видео нужно в формате MP4',fn+' в другом формате. Сохраните видео как MP4 и добавьте снова.');continue}
    if(isV&&f.size>45*1024*1024){warnBox('Видео слишком большое',fn+' весит '+fmtSize(f.size)+', а можно до 45 МБ.');continue}
    let blob=f;
    if(isI){try{blob=await prepTgImage(f)}catch(e){warnBox('Не удалось открыть фото',fn+' повреждён или имеет неподдерживаемый формат. Попробуйте JPEG или PNG.');continue}}
    const it={uid:uid(),type:isV?'video':'photo',name:f.name||(isV?'video.mp4':'photo.jpg'),url:URL.createObjectURL(blob),state:'up',fileId:''};
    UP.media.push(it);UP.token=null;upAtts();upPrev();
    (async()=>{
      try{
        const fd=new FormData();fd.append('file',blob,it.name);
        const r=await fetch(CLOUD_API+'/admin/media',{method:'POST',headers:{'X-Telegram-Init-Data':tg.initData},body:fd});
        const j=await r.json().catch(()=>({}));
        if(!r.ok)throw cloudErr(r,j);
        it.fileId=j.id;it.type=j.type||it.type;it.state='ok';
      }catch(e){it.state='err';showError(e,{where:'cloud',title:'Файл не загрузился'})}
      upAtts();
    })();
  }
}
function upReset(){
  UP.media.forEach(m=>{try{URL.revokeObjectURL(m.url)}catch(e){}});
  UP.media=[];UP.token=null;
  upSetTitle('');upSetText('');
  UP.sel={field:'uText',start:0,end:0};
  UP.range=null;
  upClearDraft();
  upAtts();upPrev();
}
async function upTest(){
  const c=upContent();if(!c)return;
  try{
    const j=await upApi('POST','/admin/broadcasts/test',c);
    if(j&&j.warning){
      warnBox('Тест отправлен с ограничениями',j.warning);
    }else if(j&&j.custom_emoji_requested>0){
      toast('Тест отправлен (Custom Emoji: '+j.custom_emoji_delivered+'/'+j.custom_emoji_requested+')');
    }else{
      toast('Тест отправлен вам в чат с ботом');
    }
  }catch(e){showError(e,{where:'cloud',title:'Не удалось отправить тест'})}
}
async function upSend(){
  const c=upContent();if(!c)return;
  if(UP.running){infoBox('Рассылка уже идёт','Дождитесь её завершения или поставьте на паузу.');return}
  const n=UP.users?UP.users.total-UP.users.blocked:null;
  const ok=await dialog({title:'Разослать всем?',text:'Сообщение получат '+(n!=null?n+' пользователей':'все пользователи')+'. После запуска уже доставленные сообщения вернуть нельзя.',ok:'Разослать',danger:true});
  if(!ok)return;
  if(!UP.token)UP.token=uid();
  try{
    const s=await upApi('POST','/admin/broadcasts',Object.assign({token:UP.token},c));
    UP.token=null;UP.cur=s;
    if(!s.duplicate)upReset();
    upProgress();
    const p=$('#uProg');if(p)p.scrollIntoView({behavior:'smooth',block:'center'});
    upRun(s.id);
  }catch(e){showError(e,{where:'cloud',title:'Не удалось запустить рассылку'})}
}
async function upRun(id){
  if(UP.running)return;
  UP.running=id;UP.stop=false;upProgress();upHist();
  try{
    for(;;){
      const st=await upApi('POST','/admin/broadcasts/'+id+'/run');
      UP.cur=st;upProgress();
      if(st.status!=='sending'||UP.stop)break;
      if(st.retry_after)await sleepMs(st.retry_after*1000);
      else if(st.busy)await sleepMs(1500);
    }
  }catch(e){showError(e,{where:'cloud',title:'Рассылка приостановлена'})}
  UP.running=null;UP.stop=false;upProgress();
  await upLoad();
  if(UP.cur&&UP.cur.status==='done'){hap('medium');toast('Рассылка завершена')}
}
/* ---------- быстрая настройка (генератор кодов) ---------- */
let Q_TARGET=null;
const Q_CODE_TARGET={};
let Q_USERS=[];
const Q_CODES={items:[],loading:false,loaded:false,built:false};
const userLabel=u=>{
  const name=(u.first_name||'').trim(),un=u.username?'@'+String(u.username).replace(/^@/,''):'';
  return [name,un].filter(Boolean).join(' ')||('ID '+u.user_id);
};
function qTargetRender(){
  const el=$('#qTarget');if(!el)return;
  if(!Q_TARGET){el.innerHTML='';return}
  const sub=[Q_TARGET.username?'@'+String(Q_TARGET.username).replace(/^@/,''):'','ID '+Q_TARGET.user_id].filter(Boolean).join(' · ');
  el.innerHTML='<div class="qtarget"><div style="min-width:0;flex:1"><b>Для: '+esc(Q_TARGET.first_name||('ID '+Q_TARGET.user_id))+'</b><small>'+esc(sub)+'</small></div>'+
    '<button class="ib" data-u="qclearTarget" aria-label="Убрать получателя">'+ic('x',16)+'</button></div>';
}
function buildQSection(){
  if(Q_CODES.built)return;
  const host=$('#qSection');if(!host)return;
  Q_CODES.built=true;
  host.innerHTML=
    '<h3 id="qBox">Быстрая настройка</h3><div class="gb">'+
    '<div id="qTarget"></div>'+
    '<label>Провайдер</label><select id="qProv">'+VISIBLE.map(p=>'<option value="'+p.id+'">'+esc(p.name)+'</option>').join('')+'</select>'+
    '<label>API ключ</label><input id="qKey" autocomplete="off" autocapitalize="off" spellcheck="false">'+
    '<label>Начальный баланс (токены)</label><input id="qLimit" inputmode="numeric" maxlength="10" placeholder="200000 (0 — безлимит)">'+
    '<label>Base URL (обязательно для своего endpoint)</label><input id="qBase" autocapitalize="off" spellcheck="false" placeholder="https://…/v1">'+
    '<div id="qModels"></div>'+
    '<label>Заметка (для кого)</label><input id="qNote" maxlength="60" autocomplete="off">'+
    '<p class="hint" style="margin:8px 2px 0;font-size:12px;line-height:1.35">Одноразовая ссылка подключения на 7 дней · можно отозвать до активации.</p>'+
    '<div class="btns one"><button class="btn pri" data-u="qgen">Сформировать</button></div>'+
    '<div id="qRes"></div></div>';
  qModelsRender();qTargetRender();
}
async function qLoad(silent){
  if(Q_CODES.inflight)return Q_CODES.inflight;
  const run=qLoadRun(silent);
  Q_CODES.inflight=run;
  try{await run}finally{Q_CODES.inflight=null}
}
async function qLoadRun(silent){
  Q_CODES.loading=true;
  try{
    const j=await upApi('GET','/admin/setup-codes');
    Q_CODES.items=Array.isArray(j.items)?j.items:[];
    Q_CODES.loaded=true;Q_CODES.ts=Date.now();
  }catch(e){
    if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить выданные ссылки'});
  }
  Q_CODES.loading=false;
  fbRender();
}
async function qGen(){
  const tgt=Q_TARGET?Object.assign({},Q_TARGET):null;
  const initCr=Math.max(0,parseInt($('#qLimit').value)||0);
  const body={provider:$('#qProv').value,key:$('#qKey').value.trim(),base:$('#qBase').value.trim(),
    limit:initCr,initial_credits:initCr,models:QM.all.filter(m=>QM.on.has(m)),note:$('#qNote').value.trim()};
  if(tgt&&tgt.user_id)body.target_user_id=String(tgt.user_id);
  if(tgt&&tgt.request_id)body.request_id=String(tgt.request_id);
  const j=await upApi('POST','/admin/setup-codes',body);
  const link=APP_LINK+'?startapp='+j.code;
  if(tgt)Q_CODE_TARGET[j.code]=tgt;
  const sendLbl=tgt?'Отправить в бот ('+userLabel(tgt)+')':'Отправить пользователю в бот';
  $('#qRes').innerHTML='<div class="qlink">'+esc(link)+'</div>'+
    '<div class="btns one"><button class="btn" data-u="qcopy" data-t="'+esc(link)+'">Копировать ссылку</button></div>'+
    '<div class="btns" style="margin-top:8px"><button class="btn pri" data-u="qsend" data-code="'+esc(j.code)+'" style="width:100%;display:flex;align-items:center;justify-content:center;gap:8px">'+ic('send',16)+'<span>'+esc(sendLbl)+'</span></button></div>';
  ['qKey','qLimit','qBase','qNote'].forEach(id=>{const e=$('#'+id);if(e)e.value=''});
  QM.all=[];QM.on=new Set();qModelsRender();
  qLoad(true);
}
function buildSendUserList(){
  const map=new Map();
  FB.items.forEach(x=>{
    if(x.type!=='code'||!x.user_id)return;
    const id=String(x.user_id);
    if(!map.has(id))map.set(id,{user_id:id,first_name:x.first_name||'',username:x.username||'',req:true,request_id:String(x.id),unread:x.status!=='read'});
  });
  Q_USERS.forEach(u=>{
    if(!u||!u.user_id)return;
    const id=String(u.user_id);
    if(!map.has(id))map.set(id,{user_id:id,first_name:u.first_name||'',username:u.username||'',req:false,request_id:''});
    else{
      const ex=map.get(id);
      if(!ex.first_name&&u.first_name)ex.first_name=u.first_name;
      if(!ex.username&&u.username)ex.username=u.username;
    }
  });
  return Array.from(map.values());
}
async function openSendCodeDialog(code,preHint){
  const d=$('#dlg');
  if(d.classList.contains('on'))return;
  const codeObj=Q_CODES.items.find(x=>x.code===code)||null;
  const pre=preHint||Q_CODE_TARGET[code]||(codeObj&&codeObj.target_user_id?{user_id:String(codeObj.target_user_id),request_id:String(codeObj.request_id||'')}:null)||Q_TARGET||null;
  let selId=pre&&pre.user_id?String(pre.user_id):'';
  let selReqId=pre&&pre.request_id?String(pre.request_id):'';
  if(selId&&!selReqId){
    const m=FB.items.find(x=>x.type==='code'&&String(x.user_id)===selId);
    if(m)selReqId=String(m.id);
  }
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>Отправить доступ в бот</h4><button class="ib" data-qs="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<p class="hint" style="margin:6px 4px 10px;text-align:center">В бот пользователю придёт кнопка «Вставить API» для подключения в 1 тап.</p>'+
      '<input id="qsUid" value="'+esc(selId)+'" placeholder="Telegram ID или поиск по имени / @username" autocomplete="off" autocapitalize="off" spellcheck="false" style="margin-bottom:6px">'+
      '<div class="qs-list" id="qsUsers"><div class="qs-empty">Загрузка пользователей…</div></div>'+
      '<input id="qsMsg" maxlength="500" placeholder="Комментарий к сообщению (необязательно)" autocomplete="off" style="margin-bottom:12px">'+
      '<button class="btn pri cn-b" id="qsSendBtn" data-qs="send" style="display:flex;align-items:center;justify-content:center;gap:8px">'+ic('send',16)+'<span>Отправить в бот</span></button>'+
    '</div>';
  d.classList.add('on');
  const close=()=>{d.classList.remove('on');d.innerHTML='';d.onclick=null;d.style.paddingBottom='';popLayer(close)};
  pushLayer(close);
  const uidIn=$('#qsUid'),listEl=$('#qsUsers');
  const renderUsers=()=>{
    const q=(uidIn.value||'').trim().toLowerCase();
    const all=buildSendUserList();
    const filt=all.filter(u=>{
      if(!q)return true;
      return String(u.user_id).toLowerCase().indexOf(q)>=0||
        String(u.first_name||'').toLowerCase().indexOf(q)>=0||
        String(u.username||'').toLowerCase().indexOf(q)>=0;
    });
    if(!filt.length){
      listEl.innerHTML='<div class="qs-empty">'+(all.length?'Совпадений нет — можно ввести числовой Telegram ID вручную':'Введите числовой Telegram ID пользователя вручную')+'</div>';
      return;
    }
    listEl.innerHTML=filt.slice(0,30).map(u=>{
      const on=selId&&String(u.user_id)===String(selId);
      const sub=[u.username?'@'+String(u.username).replace(/^@/,''):'','ID '+u.user_id].filter(Boolean).join(' · ');
      return '<button class="qs-u'+(on?' sel':'')+'" data-qsu="'+esc(u.user_id)+'" data-qsreq="'+esc(u.request_id||'')+'">'+
        '<span class="qu-n"><b>'+esc(u.first_name||('Пользователь '+u.user_id))+'</b><small>'+esc(sub)+'</small></span>'+
        (u.req?'<span class="qu-tag">'+(u.unread?'Новая заявка':'Заявка')+'</span>':'')+'</button>';
    }).join('');
  };
  uidIn.addEventListener('input',()=>{
    const v=uidIn.value.trim();
    if(/^\d{3,20}$/.test(v)){
      selId=v;
      const m=buildSendUserList().find(u=>String(u.user_id)===v);
      selReqId=m&&m.request_id?m.request_id:'';
    }else{selId='';selReqId=''}
    renderUsers();
  });
  renderUsers();
  upApi('GET','/admin/users').then(j=>{Q_USERS=Array.isArray(j.items)?j.items:[];if(listEl.isConnected)renderUsers()}).catch(()=>{if(listEl.isConnected)renderUsers()});
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const ub=e.target.closest('[data-qsu]');
    if(ub){
      selId=ub.dataset.qsu;selReqId=ub.dataset.qsreq||'';
      uidIn.value=selId;
      renderUsers();hap();return;
    }
    const b=e.target.closest('[data-qs]');if(!b)return;
    if(b.dataset.qs==='close'){close();return}
    if(b.dataset.qs==='send'){
      const v=(selId||uidIn.value.trim()).trim();
      if(!/^\d{3,20}$/.test(v)){infoBox('Выберите получателя','Выберите пользователя из списка или введите его числовой Telegram ID.');return}
      const msg=($('#qsMsg')&&$('#qsMsg').value.trim())||'';
      b.disabled=true;
      const sp=b.querySelector('span');if(sp)sp.textContent='Отправка…';
      try{
        await upApi('POST','/admin/setup-codes/'+encodeURIComponent(code)+'/send',{user_id:v,mode:'button',message:msg,request_id:selReqId});
        const co=Q_CODES.items.find(x=>x.code===code);
        if(co){co.target_user_id=v;if(selReqId)co.request_id=selReqId}
        FB.items.forEach(x=>{
          if(x.type==='code'&&((selReqId&&String(x.id)===String(selReqId))||String(x.user_id)===String(v)))x.status='read';
        });
        if(Q_TARGET&&String(Q_TARGET.user_id)===String(v)){Q_TARGET=null;qTargetRender()}
        delete Q_CODE_TARGET[code];
        const qr=$('#qRes');if(qr&&qr.textContent.indexOf(code)>=0)qr.innerHTML='';
        fbRender();
        close();hap('medium');toast('Доступ отправлен пользователю в бот');
      }catch(err){
        b.disabled=false;if(sp)sp.textContent='Отправить в бот';
        showError(err,{where:'cloud',title:'Не удалось отправить доступ',noNav:true});
      }
    }
  };
}
/* модели в генераторе: тот же вид, что в настройках у «Свой endpoint» */
const QM={all:[],on:new Set()};
function qModelsRender(){
  const el=$('#qModels');if(!el)return;
  const rows=QM.all.map(m=>'<div class="mrow'+(QM.on.has(m)?' on':'')+'" data-u="qmtog" data-m="'+esc(m)+'" role="checkbox" aria-checked="'+QM.on.has(m)+'">'+
    '<span class="cb">'+ic('check',14)+'</span><span class="mt">'+esc(m)+'</span>'+
    '<button class="mx" data-u="qmdel" data-m="'+esc(m)+'" aria-label="Убрать из списка">'+ic('x',14)+'</button></div>').join('');
  el.innerHTML='<div class="mbox">'+
    '<div class="mtop"><button class="btn mload" data-u="qload" aria-label="Загрузить список моделей">'+ic('download',18)+'</button>'+
      '<input id="qNew" placeholder="Своя модель" autocapitalize="off" autocomplete="off" spellcheck="false">'+
      '<button class="btn plus" data-u="qmadd" aria-label="Добавить модель">'+ic('plus',20)+'</button></div>'+
    (QM.all.length
      ?'<div class="mfilter">'+ic('filter',16)+'<input id="qFilter" size="6" placeholder="Фильтр" autocapitalize="off" autocomplete="off" spellcheck="false"></div><div class="mlist">'+rows+'</div>'
      :'<div class="mempty">Список пуст. Введите ключ и нажмите «Модели», чтобы загрузить, или добавьте свою. Если оставить пустым, у друга подставится список по умолчанию.</div>')+
    '</div>';
}
function qModelAdd(){
  const ni=$('#qNew'),v=ni?ni.value.trim():'';if(!v)return;
  if(QM.all.indexOf(v)<0)QM.all.push(v);
  QM.on.add(v);qModelsRender();toast('Модель добавлена');
}
async function qLoadModels(){
  const pid=$('#qProv').value,p=PROV[pid],key=$('#qKey').value.trim();
  const useAdminSec=!key&&isAdminServerProv(pid);
  const base=($('#qBase').value.trim()||p.base).replace(/\/+$/,'');
  if(!useAdminSec&&!base){infoBox('Сначала укажите адрес','Заполните поле Base URL, а затем загрузите список моделей.');return}
  if(!useAdminSec&&!key&&!p.custom){infoBox('Сначала введите ключ','Вставьте API-ключ, а затем загрузите список моделей.');return}
  try{
    let list=[];
    if(useAdminSec){
      const r=await managedFetch('models','',undefined,undefined,'',pid);
      if(!r.ok)throw await apiErr(r);const j=await r.json();
      list=p.type==='gemini'
        ?(j.models||[]).filter(m=>(m.supportedGenerationMethods||[]).indexOf('generateContent')>=0).map(m=>m.name.replace(/^models\//,''))
        :(j.data||[]).map(m=>m.id);
    }else if(p.type==='oai'){
      const r=await fetch(base+'/models',{headers:key?{Authorization:'Bearer '+key}:{}});
      if(!r.ok)throw await apiErr(r);const j=await r.json();list=(j.data||[]).map(m=>m.id);
    }else if(p.type==='anthropic'){
      const r=await fetch(base+'/v1/models?limit=100',{headers:{'x-api-key':key,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true'}});
      if(!r.ok)throw await apiErr(r);const j=await r.json();list=(j.data||[]).map(m=>m.id);
    }else{
      const r=await fetch(base+'/models?pageSize=200&key='+encodeURIComponent(key));
      if(!r.ok)throw await apiErr(r);const j=await r.json();
      list=(j.models||[]).filter(m=>(m.supportedGenerationMethods||[]).indexOf('generateContent')>=0).map(m=>m.name.replace(/^models\//,''));
    }
    list=Array.from(new Set(list.filter(Boolean))).sort();
    if(!list.length){infoBox('Список моделей пуст','Сервис не вернул ни одной модели. Проверьте ключ и адрес сервиса или добавьте модель вручную кнопкой «+».');return}
    const prev=new Set(QM.on),extra=Array.from(prev).filter(m=>list.indexOf(m)<0);
    QM.all=list.concat(extra).sort();QM.on=prev;
    toast('Загружено моделей: '+list.length+'. Отметьте нужные галочками');
  }catch(e){showError(e,{where:'models',provider:p.name,title:'Не удалось загрузить список моделей',noNav:true})}
}
/* ---------- отдельная страница «Пользователи» (3 вкладки: Балансы, Заявки и Отзывы) ---------- */
const FB={items:[],tab:'users',arch:false,loading:false,loaded:false,notReady:false};
const FB_LBL={review:'Отзыв',idea:'Предложение',bug:'Ошибка',code:'Заявка на доступ'};
function syncFbBadges(){
  const n=unreadFeedback>0?String(unreadFeedback):'';
  ['#adminFbBadge','#fbBadge','#fbPageBadge'].forEach(sel=>{
    const el=$(sel);if(!el)return;
    el.textContent=n;el.hidden=!n;
  });
}
function fbWho(x){
  if(x.anonymous)return 'Анонимно';
  const parts=[];
  if(x.first_name)parts.push(x.first_name);
  if(x.username)parts.push('@'+String(x.username).replace(/^@/,''));
  if(x.user_id)parts.push('ID '+x.user_id);
  return parts.length?parts.join(' · '):'Пользователь';
}
function fbDate(ts){
  return ts?new Date(ts).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
}
const DEF_REQ_TEXT='Заявка на получение кода быстрой настройки';
const isCodeDead=(x,now)=>!!(x.revoked||x.uses>=x.max_uses||x.expires_at<now);
const codeStatusLbl=(x,now)=>x.revoked?'отозвана':x.uses>=x.max_uses?'использована':x.expires_at<now?'истекла':'активна';
function fbShortDate(ts){
  return ts?new Date(ts).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
}
/* Объединяет заявки пользователей и выданные им ссылки доступа в единые компактные карточки */
function buildUnifiedEntries(reqs,codes,now){
  const list=[],byUid=new Map(),byReq=new Map();
  const knownUsers=new Map();
  const finList=(typeof FIN==='object'&&FIN&&Array.isArray(FIN.users))?FIN.users:[];
  finList.concat(Array.isArray(Q_USERS)?Q_USERS:[]).forEach(u=>{
    if(!u||!u.user_id)return;
    const id=String(u.user_id);
    const prev=knownUsers.get(id)||{first_name:'',username:''};
    knownUsers.set(id,{
      first_name:prev.first_name||String(u.first_name||'').trim(),
      username:prev.username||String(u.username||'').trim()
    });
  });
  const hydrateUser=e=>{
    if(!e||!e.user_id)return;
    const ku=knownUsers.get(String(e.user_id));
    if(!ku)return;
    if(!e.first_name&&ku.first_name)e.first_name=ku.first_name;
    if(!e.username&&ku.username)e.username=ku.username;
  };
  reqs.forEach(r=>{
    const uid=r.user_id?String(r.user_id):'';
    let e=uid?byUid.get(uid):null;
    if(!e){
      e={user_id:uid,first_name:r.first_name||'',username:r.username||'',reqs:[],codes:[],unread:false,ts:Number(r.created_at)||0};
      list.push(e);
      if(uid)byUid.set(uid,e);
    }
    e.reqs.push(r);
    byReq.set(String(r.id),e);
    if(!e.first_name&&r.first_name)e.first_name=r.first_name;
    if(!e.username&&r.username)e.username=r.username;
    hydrateUser(e);
    if(r.status!=='read')e.unread=true;
    if((Number(r.created_at)||0)>e.ts)e.ts=Number(r.created_at)||0;
  });
  const matchNote=(note,e)=>{
    const n=String(note||'').trim().toLowerCase();
    if(!n)return false;
    const lbl=userLabel(e).trim().toLowerCase();
    if(lbl&&n===lbl)return true;
    const un=e.username?'@'+String(e.username).replace(/^@/,'').toLowerCase():'';
    if(un&&n.indexOf(un)>=0)return true;
    if(e.user_id&&n.indexOf(String(e.user_id))>=0)return true;
    const fn=(e.first_name||'').trim().toLowerCase();
    if(fn.length>=2&&n===fn)return true;
    return false;
  };
  codes.forEach(c=>{
    const qt=Q_CODE_TARGET[c.code]||null;
    let e=null;
    const rid=c.request_id||(qt&&qt.request_id)||'';
    if(rid&&byReq.has(String(rid)))e=byReq.get(String(rid));
    const tuid=c.target_user_id||(qt&&qt.user_id)||'';
    if(!e&&tuid&&byUid.has(String(tuid)))e=byUid.get(String(tuid));
    if(!e&&c.note)e=list.find(x=>x.reqs.length&&matchNote(c.note,x))||null;
    if(!e&&tuid){
      const ku=knownUsers.get(String(tuid))||qt||{};
      e={user_id:String(tuid),first_name:c.target_first_name||ku.first_name||'',username:c.target_username||ku.username||'',reqs:[],codes:[],unread:false,ts:Number(c.created_at)||0};
      list.push(e);
      byUid.set(String(tuid),e);
    }
    if(!e){
      e={user_id:'',first_name:c.target_first_name||'',username:c.target_username||'',reqs:[],codes:[],unread:false,ts:Number(c.created_at)||0};
      list.push(e);
    }
    if(!e.first_name&&c.target_first_name)e.first_name=c.target_first_name;
    if(!e.username&&c.target_username)e.username=c.target_username;
    hydrateUser(e);
    e.codes.push(c);
    const cts=Number(c.created_at)||0;
    if(cts>e.ts)e.ts=cts;
  });
  list.forEach(e=>{
    hydrateUser(e);
    e.codes.sort((a,b)=>{
      const da=isCodeDead(a,now)?1:0,db=isCodeDead(b,now)?1:0;
      if(da!==db)return da-db;
      return (Number(b.created_at)||Number(b.expires_at)||0)-(Number(a.created_at)||Number(a.expires_at)||0);
    });
  });
  const rank=e=>{
    const hasLive=e.codes.some(c=>!isCodeDead(c,now));
    if(e.unread&&!hasLive)return 0;
    if(e.unread&&hasLive)return 1;
    if(hasLive)return 2;
    return 3;
  };
  return list.sort((a,b)=>(rank(a)-rank(b))||(b.ts-a.ts));
}
function fbEntryCard(e,now){
  const primary=e.codes[0]||null;
  const extras=e.codes.slice(1);
  const live=!!(primary&&!isCodeDead(primary,now));
  const firstName=(e.first_name||'').trim();
  const un=e.username?'@'+String(e.username).replace(/^@/,''):'';
  const title=firstName||un||(primary&&primary.note)||(e.user_id?'ID '+e.user_id:'Ссылка доступа');
  const subParts=[];
  if(un&&title!==un)subParts.push(un);
  if(e.user_id&&title!=='ID '+e.user_id)subParts.push('ID '+e.user_id);
  const dStr=fbShortDate(e.ts||(e.reqs[0]&&e.reqs[0].created_at)||(primary&&primary.created_at));
  if(dStr)subParts.push(dStr);
  const customReq=e.reqs.find(r=>r.text&&r.text.trim()&&r.text.trim()!==DEF_REQ_TEXT);
  let tagCls='muted',tagTxt='Обработана';
  if(e.unread&&!live){tagCls='code';tagTxt='Заявка'}
  else if(live){tagCls='active';tagTxt='Активна'}
  else if(primary){tagCls=primary.revoked?'bug':'muted';tagTxt=codeStatusLbl(primary,now);tagTxt=tagTxt[0].toUpperCase()+tagTxt.slice(1)}
  const reqIds=e.reqs.map(r=>String(r.id)).join(',');
  const codeIds=e.codes.map(c=>c.code).join(',');
  const firstReqId=e.reqs[0]?String(e.reqs[0].id):'';
  const delBtn='<button class="btn dan sm rc-del" data-fba="delentry" data-reqids="'+esc(reqIds)+'" data-codes="'+esc(codeIds)+'" aria-label="Удалить">'+ic('minus',15)+'</button>';
  const hasActs=live||!!e.user_id||e.unread;
  let actsHtml='';
  if(live){
    actsHtml='<div class="rc-acts">'+
      '<button class="btn pri sm" data-u="qsend" data-code="'+esc(primary.code)+'" data-uid="'+esc(e.user_id)+'" data-reqid="'+esc(firstReqId)+'">В бот</button>'+
      '<button class="btn sm" data-u="qcopy" data-t="'+esc(APP_LINK+'?startapp='+primary.code)+'">Ссылка</button>'+
      '<button class="btn dan sm" data-u="qrev" data-id="'+esc(primary.code)+'">Отозвать</button>'+
      delBtn+'</div>';
  }else if(hasActs){
    actsHtml='<div class="rc-acts">'+
      (e.user_id?'<button class="btn pri sm" data-fba="mkcode" data-uid="'+esc(e.user_id)+'" data-fn="'+esc(e.first_name||'')+'" data-un="'+esc(e.username||'')+'" data-reqid="'+esc(firstReqId)+'">'+(primary?'Новая ссылка':'Выдать доступ')+'</button>':'')+
      (e.unread?'<button class="btn sm" data-fba="readentry" data-reqids="'+esc(reqIds)+'">Прочитано</button>':'')+
      delBtn+'</div>';
  }
  const pCr=primary?Math.max(0,Number(primary.initial_credits)||0):0;
  const codeBar=primary
    ?'<div class="rc-codebar"><b>Ссылка доступа</b><small>'+esc(primary.provider)+(pCr?' · '+fmt(pCr)+' tok.':'')+' · '+primary.uses+'/'+primary.max_uses+'</small>'+
      (!hasActs?'<button class="btn dan sm rc-tr" data-fba="delentry" data-reqids="'+esc(reqIds)+'" data-codes="'+esc(codeIds)+'" aria-label="Удалить">'+ic('minus',14)+'</button>':'')+'</div>'
    :'';
  const extrasHtml=extras.map(c=>
    '<div class="rc-old"><span><b>Ссылка</b> · '+esc(c.provider)+' · '+codeStatusLbl(c,now)+'</span>'+
    '<button class="rc-ox" data-u="qdel" data-id="'+esc(c.code)+'" aria-label="Удалить ссылку">'+ic('x',13)+'</button></div>'
  ).join('');
  return '<div class="uc fb-card req-card'+(e.unread?' unread':'')+'">'+
    '<div class="rc-top"><div class="rc-who">'+esc(title)+'</div><span class="fb-tag '+tagCls+'">'+(e.unread?'<span class="fb-dot"></span>':'')+esc(tagTxt)+'</span></div>'+
    (subParts.length?'<div class="rc-sub">'+esc(subParts.join(' · '))+'</div>':'')+
    (customReq?'<div class="rc-msg">'+esc(customReq.text.trim())+'</div>':'')+
    codeBar+extrasHtml+actsHtml+'</div>';
}
function fbRender(){
  const tabsEl=$('#fbTabs'),balPane=$('#fbBalPane'),reqPane=$('#fbReqPane'),revPane=$('#fbRevPane');
  const reqList=$('#fbReqList'),revList=$('#fbRevList');
  const reqAllBtn=$('#fbReqReadAll'),revAllBtn=$('#fbRevReadAll');
  const unread=FB.loaded?FB.items.filter(x=>x.status!=='read').length:unreadFeedback;
  if(FB.loaded)unreadFeedback=unread;
  syncFbBadges();
  if(!tabsEl||!reqList||!revList)return;
  const reqs=FB.items.filter(x=>x.type==='code');
  const revs=FB.items.filter(x=>x.type!=='code');
  const reqUnread=reqs.filter(x=>x.status!=='read').length;
  const revUnread=revs.filter(x=>x.status!=='read').length;
  /* вкладки создаём один раз и дальше меняем только класс и счётчик: кнопки не пересоздаются и не мигают */
  if(!tabsEl.firstChild)tabsEl.innerHTML=
    '<button class="fb-tab" data-fba="tab" data-tab="users"><span>Балансы</span></button>'+
    '<button class="fb-tab" data-fba="tab" data-tab="req"><span>Заявки</span><span class="fb-tbadge" hidden></span></button>'+
    '<button class="fb-tab" data-fba="tab" data-tab="rev"><span>Отзывы</span><span class="fb-tbadge" hidden></span></button>';
  [['users',0],['req',reqUnread],['rev',revUnread]].forEach(t=>{
    const b=tabsEl.querySelector('[data-tab="'+t[0]+'"]');if(!b)return;
    b.classList.toggle('on',FB.tab===t[0]);
    const bd=b.querySelector('.fb-tbadge');
    if(bd){const v=t[1]?String(t[1]):'';if(bd.textContent!==v)bd.textContent=v;bd.hidden=!v}
  });
  const paneChanged=tabsEl.__tab!==FB.tab||tabsEl.__arch!==FB.arch;tabsEl.__tab=FB.tab;tabsEl.__arch=FB.arch;
  if(balPane)balPane.hidden=FB.tab!=='users';
  if(reqPane)reqPane.hidden=FB.tab!=='req';
  if(revPane)revPane.hidden=FB.tab!=='rev';
  if(reqAllBtn)reqAllBtn.hidden=FB.arch||!reqUnread;
  if(revAllBtn)revAllBtn.hidden=!revUnread;
  if(typeof renderFinUsers==='function')renderFinUsers(paneChanged&&FB.tab==='users');

  // Вкладка «Заявки»: активные заявки и ссылки отдельно, использованные/неактивные — в «Архив»
  const now=Date.now();
  const entries=buildUnifiedEntries(reqs,Q_CODES.items,now);
  const activeEntries=[],archEntries=[];
  entries.forEach(e=>{
    const liveCodes=e.codes.filter(c=>!isCodeDead(c,now));
    const deadCodes=e.codes.filter(c=>isCodeDead(c,now));
    const keepActive=e.unread||liveCodes.length>0||deadCodes.length===0;
    if(keepActive)activeEntries.push(Object.assign({},e,{codes:liveCodes}));
    if(deadCodes.length>0)archEntries.push(Object.assign({},e,{unread:false,reqs:keepActive?[]:e.reqs,codes:deadCodes}));
  });
  const archCnt=archEntries.reduce((s,e)=>s+e.codes.length,0);
  const reqTitle=$('#fbReqTitle'),archBtn=$('#fbArchBtn'),qSec=$('#qSection');
  if(reqTitle)reqTitle.textContent=FB.arch?'Архив ссылок':'Заявки и ссылки';
  if(archBtn){
    archBtn.textContent=FB.arch?'Заявки и ссылки':(archCnt?'Архив ('+archCnt+')':'Архив');
    archBtn.classList.toggle('on',FB.arch);
  }
  if(qSec)qSec.hidden=FB.arch;

  const fadeMode=paneChanged?'force':true;
  if((FB.loading||Q_CODES.loading)&&!FB.loaded&&!Q_CODES.loaded){
    setSkel(reqList,[112,112]);
  }else if(FB.arch){
    setHtml(reqList,archEntries.length?archEntries.map(e=>fbEntryCard(e,now)).join(''):'<div class="fb-empty" style="padding:26px 16px">Использованных ссылок в архиве пока нет.</div>',fadeMode);
  }else{
    setHtml(reqList,activeEntries.length?activeEntries.map(e=>fbEntryCard(e,now)).join(''):'<div class="fb-empty" style="padding:22px 16px">Активных заявок и ссылок пока нет.</div>',fadeMode);
  }

  // Вкладка «Отзывы»: единый список без подвкладок, тип (Отзыв / Предложение / Ошибка) указан в каждой карточке
  if(FB.loading&&!FB.loaded&&!FB.notReady){
    setSkel(revList,[128,128]);
  }else if(FB.notReady){
    setHtml(revList,'<div class="fb-empty">На сервере ещё не добавлены маршруты отзывов. Обновите Cloudflare Worker, чтобы получать сообщения пользователей.</div>');
  }else if(!revs.length){
    setHtml(revList,'<div class="fb-empty">Отзывов и сообщений об ошибках пока нет.</div>',fadeMode);
  }else{
    setHtml(revList,revs.map(x=>{
      const isNew=x.status!=='read';
      const t=(x.type==='idea'||x.type==='bug'||x.type==='review')?x.type:'review';
      return '<div class="uc fb-card'+(isNew?' unread':'')+'">'+
        '<div class="uh"><span class="fb-tag '+t+'">'+(isNew?'<span class="fb-dot"></span>':'')+FB_LBL[t]+'</span><span class="fb-date">'+esc(fbDate(x.created_at))+'</span></div>'+
        '<div class="fb-msg">'+esc(x.text||'')+'</div>'+
        '<div class="ul sub">'+esc(fbWho(x))+'</div>'+
        '<div class="btns">'+
          (isNew?'<button class="btn sm" data-fba="read" data-id="'+esc(x.id)+'">Прочитано</button>':'')+
          '<button class="btn sm" data-fba="copy" data-id="'+esc(x.id)+'">Копировать</button>'+
          '<button class="btn dan sm" data-fba="del" data-id="'+esc(x.id)+'" aria-label="Удалить обращение" style="margin-left:auto;padding:0;width:32px;height:32px;display:grid;place-items:center">'+ic('minus',16)+'</button>'+
        '</div></div>';
    }).join(''),fadeMode);
  }
}
async function fbLoad(silent){
  if(FB.inflight)return FB.inflight;
  const run=fbLoadRun(silent);
  FB.inflight=run;
  try{await run}finally{FB.inflight=null}
}
async function fbLoadRun(silent){
  FB.loading=true;FB.notReady=false;
  if(!FB.loaded)fbRender();   // если данные уже есть — экран не трогаем до прихода свежих
  try{
    const j=await upApi('GET','/admin/feedback');
    FB.items=Array.isArray(j.items)?j.items:[];
    FB.loaded=true;FB.ts=Date.now();
  }catch(e){
    if(e&&e.status===404){FB.notReady=true;FB.items=[];FB.loaded=false}
    else if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить обращения'});
  }
  FB.loading=false;fbRender();
}
function openFbPage(tab){
  if(!isAdmin)return;
  if(tab==='users'||tab==='req'||tab==='rev')FB.tab=tab;
  FB.arch=false;
  if($('#fbPage').classList.contains('open')){
    fbRender();
    if(FB.tab==='users'&&typeof loadFin==='function'&&(!FIN.ts.users||Date.now()-FIN.ts.users>FIN_TTL))loadFin(!!FIN.ts.users,'users');
    return;
  }
  buildQSection();
  $('#fbPage').classList.add('open');pushLayer(closeFbPage);
  syncNotifySw();fbRender();
  if(typeof loadFin==='function'&&(!FIN.ts.users||Date.now()-FIN.ts.users>FIN_TTL))loadFin(!!FIN.ts.users,'users');
  if(!FB.loaded||Date.now()-(FB.ts||0)>30000)fbLoad(true);
  if(!Q_CODES.loaded||Date.now()-(Q_CODES.ts||0)>30000)qLoad(true);
}
function closeFbPage(){
  if(!$('#fbPage').classList.contains('open'))return;
  if(FB.tab==='req'&&FB.arch){
    FB.arch=false;fbRender();hap();
    const bd=$('#fbPageBody');if(bd)bd.scrollTop=0;
    return;
  }
  FB.arch=false;
  $('#fbPage').classList.remove('open');popLayer(closeFbPage);
}
$('#fbBack').innerHTML=ic('back',24);
$('#fbBack').addEventListener('click',closeFbPage);
$('#fbRefresh').innerHTML=ic('refresh',20);
$('#fbRefresh').addEventListener('click',()=>{hap();if(typeof loadFin==='function')loadFin(false,'users');fbLoad(false);qLoad(false)});
$('#fbPageBody').addEventListener('input',e=>{
  if(e.target.id==='finSearch'&&typeof FIN!=='undefined'){
    FIN.q=e.target.value;
    if(typeof renderFinUsers==='function')renderFinUsers();
    const s=$('#finSearch');if(s){s.focus();s.setSelectionRange(s.value.length,s.value.length)}
    return;
  }
  if(e.target.id!=='qFilter')return;
  const t=e.target,q=t.value.trim().toLowerCase();
  t.size=Math.max(6,t.value.length+1);
  document.querySelectorAll('#qModels .mrow').forEach(r=>{r.hidden=!!q&&r.dataset.m.toLowerCase().indexOf(q)<0});
});
$('#fbPageBody').addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.id==='qNew'){e.preventDefault();qModelAdd()}});
$('#fbPageBody').addEventListener('change',e=>{if(e.target.id==='qProv'){QM.all=[];QM.on=new Set();qModelsRender()}});
$('#fbPage').addEventListener('click',async e=>{
  const fbFin=e.target.closest('[data-fin]');
  if(fbFin){
    if(typeof finSwipeJustDragged==='function'&&finSwipeJustDragged())return;
    const fa=fbFin.dataset.fin;
    if(fa==='usettings'&&typeof openUserAdminPage==='function')openUserAdminPage(fbFin.dataset.uid,fbFin.dataset.nm);
    else if(fa==='adj')openAdjustDialog(fbFin.dataset.uid,fbFin.dataset.nm,+fbFin.dataset.dir,fbFin.dataset.inf==='1');
    else if(fa==='adjbyid')openAdjustDialog('','Пользователь по ID',1,false);
    else if(fa==='utx')openUserTxModal(fbFin.dataset.uid,fbFin.dataset.nm);
    else if(fa==='umodels')openUserModelsModal(fbFin.dataset.uid,fbFin.dataset.nm);
    else if(fa==='udel'&&typeof deleteFinUser==='function')deleteFinUser(fbFin.dataset.uid,fbFin.dataset.nm,fbFin);
    return;
  }
  const ub=e.target.closest('[data-u]');
  if(ub){
    const ua=ub.dataset.u;
    if(ua==='qload'){ub.disabled=true;ub.innerHTML=ic('refresh',18);ub.classList.add('spin');await qLoadModels();qModelsRender()}
    else if(ua==='qmtog'){const m=ub.dataset.m;if(QM.on.has(m))QM.on.delete(m);else QM.on.add(m);ub.classList.toggle('on',QM.on.has(m));ub.setAttribute('aria-checked',String(QM.on.has(m)));hap()}
    else if(ua==='qmdel'){const m=ub.dataset.m;QM.all=QM.all.filter(x=>x!==m);QM.on.delete(m);const row=ub.closest('.mrow');if(row)row.remove()}
    else if(ua==='qmadd')qModelAdd();
    else if(ua==='qgen'){ub.disabled=true;try{await qGen()}catch(err){showError(err,{where:'cloud',title:'Не удалось создать код'})}ub.disabled=false}
    else if(ua==='qcopy'){copyText(ub.dataset.t)}
    else if(ua==='qsend'){
      const hint=ub.dataset.uid?{user_id:ub.dataset.uid,request_id:ub.dataset.reqid||''}:null;
      openSendCodeDialog(ub.dataset.code,hint);
    }
    else if(ua==='qclearTarget'){Q_TARGET=null;qTargetRender();hap()}
    else if(ua==='qdel'){
      const ok=await dialog({title:'Удалить запись о ссылке?',text:'Запись о ссылке доступа будет удалена из списка. Системное подключение и баланс пользователя не затронутся.',ok:'Удалить',danger:true});
      if(!ok)return;
      try{await upApi('DELETE','/admin/setup-codes/'+ub.dataset.id+'?purge=1');qLoad(true)}catch(err){showError(err,{where:'cloud',title:'Не удалось удалить ссылку'})}
    }
    else if(ua==='qrev'){try{await upApi('DELETE','/admin/setup-codes/'+ub.dataset.id);qLoad(true)}catch(err){showError(err,{where:'cloud',title:'Не удалось отозвать ссылку'})}}
    else if(ua==='ntftog'){
      const k=ub.dataset.k;if(k!=='req'&&k!=='rev')return;
      const prev=Object.assign({},adminNotify);
      adminNotify[k]=!adminNotify[k];
      syncNotifySw();hap();ub.disabled=true;
      try{
        const j=await upApi('PUT','/admin/notify',adminNotify);
        if(j&&j.admin_notify)adminNotify={req:j.admin_notify.req!==false,rev:j.admin_notify.rev!==false};
        syncNotifySw();
        toast(adminNotify[k]?(k==='req'?'Уведомления о заявках включены':'Уведомления об отзывах включены'):(k==='req'?'Уведомления о заявках выключены':'Уведомления об отзывах выключены'));
      }catch(err){
        adminNotify=prev;syncNotifySw();
        showError(err,{where:'cloud',title:'Не удалось сохранить настройки уведомлений',noNav:true});
      }
      ub.disabled=false;
    }
    return;
  }
  const b=e.target.closest('[data-fba]');if(!b)return;
  const a=b.dataset.fba;
  if(a==='tab'){
    FB.tab=b.dataset.tab==='rev'?'rev':b.dataset.tab==='req'?'req':'users';
    if(FB.tab==='req')FB.arch=false;
    fbRender();hap();
    if(FB.tab==='users'&&typeof loadFin==='function'){
      if(!FIN.ts.users)loadFin(false,'users');
      else if(Date.now()-FIN.ts.users>FIN_TTL)loadFin(true,'users');
    }
  }
  else if(a==='arch'){FB.arch=!FB.arch;fbRender();hap()}
  else if(a==='read'){
    const id=b.dataset.id;b.disabled=true;
    try{
      await upApi('POST','/admin/feedback/'+encodeURIComponent(id)+'/read');
      const it=FB.items.find(x=>String(x.id)===String(id));if(it)it.status='read';
      fbRender();hap();
    }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось обновить статус'})}
  }
  else if(a==='readentry'){
    const ids=(b.dataset.reqids||'').split(',').filter(Boolean);
    const targets=FB.items.filter(x=>ids.indexOf(String(x.id))>=0&&x.status!=='read');
    if(!targets.length)return;
    b.disabled=true;
    try{
      await Promise.all(targets.map(x=>upApi('POST','/admin/feedback/'+encodeURIComponent(x.id)+'/read')));
      targets.forEach(x=>{x.status='read'});
      fbRender();hap();
    }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось обновить статус'})}
  }
  else if(a==='readall'){
    const sc=b.dataset.scope;
    const targets=FB.items.filter(x=>x.status!=='read'&&(sc==='req'?x.type==='code':sc==='rev'?x.type!=='code':true));
    if(!targets.length)return;
    b.disabled=true;
    try{
      for(let i=0;i<targets.length;i+=5){
        await Promise.all(targets.slice(i,i+5).map(x=>upApi('POST','/admin/feedback/'+encodeURIComponent(x.id)+'/read')));
      }
      targets.forEach(x=>{x.status='read'});
      b.disabled=false;
      fbRender();toast(sc==='req'?'Все заявки отмечены прочитанными':'Все отзывы отмечены прочитанными');
    }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось обновить статусы'})}
  }
  else if(a==='copy'){
    const it=FB.items.find(x=>String(x.id)===String(b.dataset.id));
    if(it){
      const t=FB_LBL[it.type]||'Отзыв';
      const who=fbWho(it);
      copyText('['+t+'] '+(who?who+'\n':'')+(it.text||''));
      hap();
    }
  }
  else if(a==='mkcode'){
    const uid=b.dataset.uid||'';
    if(!uid)return;
    if(FB.arch){FB.arch=false;fbRender()}
    Q_TARGET={user_id:uid,first_name:b.dataset.fn||'',username:b.dataset.un||'',request_id:b.dataset.reqid||''};
    buildQSection();
    qTargetRender();
    const qn=$('#qNote');
    if(qn)qn.value=userLabel(Q_TARGET).slice(0,60);
    const ql=$('#qLimit');
    if(ql&&!ql.value.trim())ql.value='200000';
    const qb=$('#qBox');
    if(qb)setTimeout(()=>qb.scrollIntoView({behavior:'smooth',block:'start'}),60);
    hap();
  }
  else if(a==='delentry'){
    const rids=(b.dataset.reqids||'').split(',').filter(Boolean);
    const cids=(b.dataset.codes||'').split(',').filter(Boolean);
    const title=rids.length&&cids.length?'Удалить заявку и ссылку?':cids.length?'Удалить ссылку?':'Удалить заявку?';
    const text=cids.length
      ?(rids.length?'Заявка и запись о ссылке доступа будут удалены. Системное подключение и баланс пользователя не затронутся.':'Запись о ссылке доступа будет удалена из списка. Системное подключение и баланс пользователя не затронутся.')
      :'Заявка будет удалена из панели управления без возможности восстановления.';
    const ok=await dialog({title:title,text:text,ok:'Удалить',danger:true});
    if(!ok)return;
    b.disabled=true;
    try{
      await Promise.all([
        ...cids.map(c=>upApi('DELETE','/admin/setup-codes/'+encodeURIComponent(c)+'?purge=1')),
        ...rids.map(id=>upApi('DELETE','/admin/feedback/'+encodeURIComponent(id)))
      ]);
      if(cids.length)Q_CODES.items=Q_CODES.items.filter(x=>cids.indexOf(x.code)<0);
      if(rids.length)FB.items=FB.items.filter(x=>rids.indexOf(String(x.id))<0);
      fbRender();toast('Удалено');
    }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось удалить запись'})}
  }
  else if(a==='del'){
    const id=b.dataset.id;
    const ok=await dialog({title:'Удалить обращение?',text:'Сообщение будет удалено из панели управления без возможности восстановления.',ok:'Удалить',danger:true});
    if(!ok)return;
    try{
      await upApi('DELETE','/admin/feedback/'+encodeURIComponent(id));
      FB.items=FB.items.filter(x=>String(x.id)!==String(id));
      fbRender();toast('Удалено');
    }catch(err){showError(err,{where:'cloud',title:'Не удалось удалить обращение'})}
  }
});
function syncNotifySw(){
  const r=$('#ntfReq'),v=$('#ntfRev');
  if(r){r.classList.toggle('on',!!adminNotify.req);r.setAttribute('aria-checked',String(!!adminNotify.req))}
  if(v){v.classList.toggle('on',!!adminNotify.rev);v.setAttribute('aria-checked',String(!!adminNotify.rev))}
}

/* ---------- Сезонное оформление (автоподхват theme-*.css из корня GitHub) ---------- */
const TH={items:[],loaded:false,loading:false,ts:0,repo:'',stale:false,inflight:null};
const TH_ICON_BY_EFF={
  snow:'th_snow',
  petals:'th_petals',
  easter:'th_easter',
  solstice:'th_solstice',
  leaves:'th_leaves',
  halloween:'th_halloween',
  stars:'th_stars',
  rain:'th_rain'
};
const TH_SEASON_BY_EFF={
  snow:'Зима',
  petals:'Весна',
  easter:'Весна',
  solstice:'Лето',
  leaves:'Осень',
  halloween:'Осень'
};
const TH_SHORT_DESC={
  snow:'Морозное стекло, иней, снег',
  petals:'Лепестки сакуры, перламутр, роса',
  easter:'Пастельная глазурь, ушки, конфетти',
  solstice:'Закат, каустика, светлячки, блики',
  leaves:'Янтарное стекло, дождь, листья',
  halloween:'Паутина, тыквенный неон, мыши'
};
const TH_SEASONS_RE=/^(зима|весна|лето|осень)$/i;
function cleanThemeName(raw){
  let s=String(raw||'').replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0E\uFE0F]/gu,'').replace(/\s+/g,' ').trim();
  s=s.replace(/^(?:зима|весна|лето|осень)\s*[:—–-]\s*/i,'').trim();
  return s;
}
function themeSeasonLabel(t){
  const d=String((t&&t.dates)||'').trim();
  if(TH_SEASONS_RE.test(d))return d.charAt(0).toUpperCase()+d.slice(1).toLowerCase();
  const eff=String((t&&t.effect)||'').toLowerCase();
  if(TH_SEASON_BY_EFF[eff])return TH_SEASON_BY_EFF[eff];
  const f=String((t&&t.file)||'').toLowerCase();
  if(/winter|snow/.test(f))return 'Зима';
  if(/spring|sakura|easter/.test(f))return 'Весна';
  if(/summer|solstice/.test(f))return 'Лето';
  if(/autumn|fall|halloween/.test(f))return 'Осень';
  return d;
}
function cleanThemeDesc(t){
  let s=String((t&&t.desc)||'').replace(/^[^·]*·\s*/,'').trim();
  const words=s?s.split(/\s+/).filter(Boolean):[];
  if(!words.length||words.length>4){
    const eff=String((t&&t.effect)||'').toLowerCase();
    if(TH_SHORT_DESC[eff])return TH_SHORT_DESC[eff];
    if(words.length>4)return words.slice(0,4).join(' ').replace(/[,:;.\-–—]+$/,'');
  }
  return s||(t&&t.file)||'';
}
function themeIconKey(t){
  const eff=String((t&&t.effect)||'').toLowerCase();
  if(TH_ICON_BY_EFF[eff])return TH_ICON_BY_EFF[eff];
  const f=String((t&&t.file)||'').toLowerCase();
  if(/liquid|glass/.test(f))return 'th_glass';
  if(/default-v2|v2/.test(f))return 'th_v2';
  if(/winter|snow/.test(f))return 'th_snow';
  if(/sakura|petal/.test(f))return 'th_petals';
  if(/easter/.test(f))return 'th_easter';
  if(/solstice|summer/.test(f))return 'th_solstice';
  if(/autumn|fall|leaf/.test(f))return 'th_leaves';
  if(/halloween/.test(f))return 'th_halloween';
  return 'th_stars';
}

function sortThemesList(list){
  const ord=t=>(t&&t.order!==''&&t.order!=null&&Number.isFinite(Number(t.order)))?Number(t.order):99;
  return (list||[]).slice().sort((a,b)=>(ord(a)-ord(b))||String(a.name||'').localeCompare(String(b.name||''),'ru'));
}
function syncThemesAccHead(){
  const curEl=$('#thAccCur'),cntEl=$('#thAccCnt');
  if(curEl)curEl.textContent=activeSeason&&activeSeason.name?(cleanThemeName(activeSeason.name)||activeSeason.name):'Обычное';
  if(cntEl)cntEl.textContent=TH.loaded?('Доступно тем: '+TH.items.length):'Загрузка…';
}
function renderThemesAdmin(){
  syncThemesAccHead();
  const el=$('#uThemes');if(!el)return;
  if(TH.loading&&!TH.loaded){
    setSkel(el,[64,64]);
    return;
  }
  const activeFile=activeSeason?activeSeason.file:'';
  const defCard=
    '<button class="th-item'+(!activeFile?' on':'')+'" data-u="thset" data-file="">'+
      '<span class="th-dot">'+ic('th_v2',16)+'</span>'+
      '<span class="th-info"><b><span>Обычное оформление</span><span class="th-date">Всегда</span></b><small>Чёткий минимализм, контраст, акценты</small></span>'+
      (!activeFile?'<span class="th-badge">Активна</span>':'')+
    '</button>';
  const itemsHtml=sortThemesList(TH.items).map(t=>{
    const isOn=activeFile===t.file;
    const title=cleanThemeName(t.name)||t.name||t.file;
    const season=themeSeasonLabel(t);
    const dt=season?'<span class="th-date">'+esc(season)+'</span>':'';
    const desc=cleanThemeDesc(t);
    const dotStyle=t.accent?' style="background:'+esc(t.accent)+'"':'';
    return '<button class="th-item'+(isOn?' on':'')+'" data-u="thset" data-file="'+esc(t.file)+'">'+
      '<span class="th-dot'+(t.accent?' swatch':'')+'"'+dotStyle+'>'+ic(themeIconKey(t),16)+'</span>'+
      '<span class="th-info"><b><span>'+esc(title)+'</span>'+dt+'</b><small>'+esc(desc)+'</small></span>'+
      (isOn?'<span class="th-badge">Активна</span>':'')+
    '</button>';
  }).join('');
  const emptyNote=!TH.items.length
    ?'<p class="hint" style="margin:6px 4px 2px">В папке <code>themes/</code> на GitHub пока нет файлов тем. Загрузите туда, например, <code>theme-winter.css</code> и нажмите «Обновить».</p>'
    :'';
  setHtml(el,'<div class="th-list th-unified">'+defCard+itemsHtml+'</div>'+emptyNote);
}
const TH_DEF_REPO='itsalexoncc-cell/tg-ai-chat';
const TH_DEF_BRANCH=IS_DEV?'dev':'main';
function parseThemeMetaClient(file,cssText,sha){
  const head=String(cssText||'').slice(0,2000);
  const pick=k=>{const m=head.match(new RegExp('@theme-'+k+'\\s*:\\s*([^\\r\\n*]+)','i'));return m?m[1].trim():''};
  const base=String(file||'').replace(/^themes\//i,'');
  const fb=base.replace(/^theme-/i,'').replace(/\.css$/i,'').replace(/[-_]+/g,' ');
  const name=(pick('name')||(fb.charAt(0).toUpperCase()+fb.slice(1))).slice(0,60);
  const desc=pick('desc').slice(0,140);
  const dates=pick('dates').slice(0,48);
  const rawOrder=parseInt(pick('order'),10);
  const order=Number.isFinite(rawOrder)?rawOrder:(/^(?:theme-)?winter\.css$/i.test(base)?1:99);
  const rawEff=pick('effect').toLowerCase();
  const effect=TH_ICON_BY_EFF[rawEff]?rawEff:'none';
  const rawAcc=pick('accent');
  const accent=/^#[0-9a-f]{3,8}$/i.test(rawAcc)?rawAcc:'';
  return {file:file,name:name,desc:desc,dates:dates,order:order,effect:effect,accent:accent,sha:String(sha||'').slice(0,10)};
}
async function fetchThemesFromBrowser(repo,branch){
  const rp=repo||TH_DEF_REPO,br=branch||(rp==='itsalexoncc-cell/tg-ai-chat-dev'?'main':TH_DEF_BRANCH);
  const refQ=br?('?ref='+encodeURIComponent(br)):'',hdr={Accept:'application/vnd.github+json'};
  let list=[];
  const rd=await fetch('https://api.github.com/repos/'+rp+'/contents/themes'+refQ,{headers:hdr});
  if(rd.ok){
    const fd=await rd.json();
    list=(Array.isArray(fd)?fd:[]).filter(f=>f&&f.type==='file'&&/^[a-z0-9_-]{1,50}\.css$/i.test(f.name)).slice(0,20).map(f=>({path:f.path||('themes/'+f.name),sha:f.sha,download_url:f.download_url}));
  }
  if(!list.length){
    const r=await fetch('https://api.github.com/repos/'+rp+'/contents'+refQ,{headers:hdr});
    if(!r.ok)throw new Error('GitHub API: '+r.status);
    const files=await r.json();
    list=(Array.isArray(files)?files:[]).filter(f=>f&&f.type==='file'&&SEASON_FILE_RE.test(f.name)).slice(0,20).map(f=>({path:f.name,sha:f.sha,download_url:f.download_url}));
  }
  const items=await Promise.all(list.map(async f=>{
    let txt='';
    const encPath=f.path.split('/').map(encodeURIComponent).join('/');
    try{
      const cr=await fetch('./'+encPath+'?t='+Date.now());
      if(cr.ok)txt=await cr.text();
    }catch(_){}
    if(!txt&&f.download_url){
      try{const dr=await fetch(f.download_url);if(dr.ok)txt=await dr.text()}catch(_){}
    }
    return parseThemeMetaClient(f.path,txt,f.sha);
  }));
  return sortThemesList(items);
}
async function loadThemesAdmin(force,silent){
  if(TH.inflight&&!force)return TH.inflight;
  const run=(async()=>{
    TH.loading=true;
    const rb=$('#uThRefresh');
    if(rb)rb.classList.add('spin');
    if(!TH.loaded)renderThemesAdmin();
    try{
      let j=null,workerErr=null;
      try{
        j=await upApi('GET','/admin/themes'+(force?'?refresh=1':''));
      }catch(e){workerErr=e}
      let items=(j&&Array.isArray(j.items))?j.items:[];
      const repo=(j&&j.repo)||TH.repo||TH_DEF_REPO;
      const branch=(j&&j.branch)||TH.branch||TH_DEF_BRANCH;
      if(j&&'active' in j)applySeasonalTheme(j.active||null,true);
      // Если сервер не смог достучаться до GitHub API (лимит общих IP Cloudflare), подгружаем список напрямую с устройства
      if(!items.length&&(workerErr||(j&&j.github_error))){
        try{
          items=await fetchThemesFromBrowser(repo,branch);
          workerErr=null;
        }catch(be){
          if(!workerErr)workerErr=be;
        }
      }
      if(workerErr&&!items.length)throw workerErr;
      TH.items=sortThemesList(items);
      TH.repo=repo;
      TH.branch=branch;
      TH.stale=!!(j&&j.stale);
      TH.loaded=true;TH.ts=Date.now();
      if(force&&!silent)toast(TH.items.length?'Найдено тем в GitHub: '+TH.items.length:'Файлы тем в папке themes/ на GitHub не найдены');
    }catch(e){
      if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить темы из GitHub',noNav:true});
    }finally{
      TH.loading=false;TH.inflight=null;
      if(rb)rb.classList.remove('spin');
      renderThemesAdmin();
    }
  })();
  TH.inflight=run;
  return run;
}
async function setSeasonalThemeAdmin(file,btn){
  const curFile=activeSeason?activeSeason.file:'';
  if(curFile===file)return;
  const item=file?TH.items.find(x=>x.file===file):null;
  if(btn)btn.disabled=true;
  try{
    const payload=item?{file:item.file,name:cleanThemeName(item.name)||item.name,desc:cleanThemeDesc(item),effect:item.effect,accent:item.accent,sha:item.sha}:{file:''};
    const j=await upApi('PUT','/admin/themes',payload);
    applySeasonalTheme(j.seasonal_theme||null,true);
    hap('medium');
    toast(j.seasonal_theme?('Тема «'+(cleanThemeName(j.seasonal_theme.name)||j.seasonal_theme.name)+'» включена для всех'):'Включено обычное оформление для всех');
  }catch(err){
    showError(err,{where:'cloud',title:'Не удалось применить тему',noNav:true});
  }finally{
    if(btn)btn.disabled=false;
    renderThemesAdmin();
  }
}

let thAccOpen=false;
function toggleThemesAcc(){
  const acc=$('#thAcc'),panel=$('#thPanel'),btn=acc&&acc.querySelector('.pvh');
  if(!acc||!panel)return;
  thAccOpen=!thAccOpen;
  acc.classList.toggle('open',thAccOpen);
  if(btn)btn.setAttribute('aria-expanded',String(thAccOpen));
  panel.setAttribute('aria-hidden',String(!thAccOpen));
  panel.inert=!thAccOpen;
  if(thAccOpen){
    void panel.offsetHeight;
    requestAnimationFrame(()=>{if(thAccOpen)panel.classList.add('on')});
    if(!TH.loaded||Date.now()-TH.ts>60000)loadThemesAdmin(false,true);
  }else{
    panel.classList.remove('on');
  }
  hap();
}

/* ---------- Раздел «Коэффициенты» и динамический каталог системных моделей ---------- */
const VA={
  loaded:false,loading:false,syncing:false,
  cfg:null,
  keys:{},
  models:[],
  warnings:{bySlot:{},issues:[]},
  sync:{last_sync_at:0,counts:{},providers:{}},
  lastSlot:{},
  dirty:false,
  saving:false,
  catOpen:false,
  catType:'all',
  catQuery:'',
  catShowAll:false
};
function markVaDirty(){VA.dirty=true}
const VA_DEF_VOICE='6d23d3209d6849e0b24ddae6f734afe9';
const VA_DEF_DG_VOICE='flux-olga-ru';
const VA_MULTS=[0,0.5,1,1.5,2,3];
const CF_SLOTS=[
  {id:'simple_chat',   label:'Простой чат',              types:['text'],             hint:'Повседневные вопросы и быстрые ответы'},
  {id:'coding',        label:'Код и разработка',         types:['text'],             hint:'Программирование, рефакторинг, отладка'},
  {id:'deep_reasoning',label:'Глубокое рассуждение',     types:['text'],             hint:'Сложная логика, анализ, математика'},
  {id:'decisions',     label:'Decisions (маршрутизация)',types:['decision','text'],  hint:'Классификация и выбор слота в режиме «Авто»'},
  {id:'image',         label:'Генерация изображений',    types:['image'],            hint:'Текст → Изобр. · выбор самой дешёвой модели'},
  {id:'image_edit',    label:'Редактирование изображений',types:['image'],editOnly:true,hint:'Текст + Изобр. → Изобр. · отдельный биллинг и лимит'},
  {id:'stt',           label:'Распознавание речи (STT)', types:['stt'],              hint:'Расшифровка голоса в текст'},
  {id:'tts',           label:'Озвучка речи (TTS)',       types:['tts'],              hint:'Синтез голоса из текста'}
];
const CF_TEXT_IDS=['simple_chat','coding','deep_reasoning'];
const CF_TEXT_SLOTS=CF_SLOTS.filter(s=>CF_TEXT_IDS.indexOf(s.id)>=0);
const CF_MAIN_SLOTS=CF_SLOTS.filter(s=>s.id!=='stt'&&s.id!=='tts');
const CF_VOICE_SLOTS=CF_SLOTS.filter(s=>s.id==='stt'||s.id==='tts');
const CF_TYPES=[
  {id:'all',     label:'Все'},
  {id:'text',    label:'Текст'},
  {id:'stt',     label:'STT'},
  {id:'tts',     label:'TTS'},
  {id:'image',   label:'Изобр.'},
  {id:'decision',label:'Decisions'},
  {id:'search',  label:'Поиск'}
];
const CF_TYPE_LBL={text:'Текст',stt:'STT',tts:'TTS',image:'Изобр.',decision:'Decisions',search:'Поиск'};
const CF_UNIT_LBL={'1m_tokens':'/ 1M ток.','1k_chars':'/ 1k симв.','per_min':'/ мин.','per_image':'/ изобр.','per_req':'/ запр.'};
const CF_PROV_OPTS=['openrouter','gemini','groq','deepgram','openai','anthropic','deepseek','xai','mistral','tavily','brave','exa','serper','perplexity'];
const VA_DG_VOICES=[
  {id:'flux-olga-ru',name:'Ольга',sub:'Женский · тёплый'},
  {id:'flux-natalia-ru',name:'Наталья',sub:'Женский · мягкий'},
  {id:'flux-andrei-ru',name:'Андрей',sub:'Мужской · чёткий'},
  {id:'flux-maxim-ru',name:'Максим',sub:'Мужской · живой'},
  {id:'flux-kirill-ru',name:'Кирилл',sub:'Мужской · спокойный'},
  {id:'flux-mikhail-ru',name:'Михаил',sub:'Мужской · глубокий'}
];
const VA_FISH_VOICES=[
  {id:'6d23d3209d6849e0b24ddae6f734afe9',name:'Екатерина',sub:'Женский · чёткий'},
  {id:'cde09f575c314ecaa801614c94a738af',name:'Алина',sub:'Женский · энергичный'},
  {id:'106d277b9bbd4fcda0f833d1033e5297',name:'Полина',sub:'Женский · мягкий'},
  {id:'de9a2c99fcee4dfbbaec90327eab36d8',name:'Егор',sub:'Мужской · спокойный'},
  {id:'e2e94a830c6143f3a2ab60e1b0d16aec',name:'Максим',sub:'Мужской · дружелюбный'},
  {id:'3e18ecf10d624b01a936dcc3308e8dfa',name:'Алексей',sub:'Мужской · живой'}
];

const CF_MOD_LBL={text:'Текст',image:'Изобр.',audio:'Аудио',video:'Видео',file:'Файлы',speech:'Речь',transcription:'Транскр.',decisions:'Decisions',embeddings:'Эмбеддинги'};
function cfFmtPriceNum(n){
  const v=Number(n);
  if(!Number.isFinite(v)||v===0)return '0';
  const abs=Math.abs(v);
  let dec=6;
  if(abs>=100)dec=2;
  else if(abs>=1)dec=4;
  else if(abs>=0.001)dec=6;
  else dec=Math.min(10,Math.max(6,Math.ceil(-Math.log10(abs))+2));
  return Number(v.toFixed(dec)).toFixed(dec).replace(/\.?0+$/,'')||'0';
}
function cfFormatPrice(m){
  if(!m)return '—';
  const pi=Number(m.price_input)||0,po=Number(m.price_output)||0;
  if(pi<0||po<0||(m.meta&&m.meta.dynamic_price))return 'Динамическая';
  if(m.is_free)return 'Бесплатно';
  if(pi===0&&po===0)return 'Цена не задана';
  if(m.type==='image'&&m.price_unit==='per_image'&&!m.price_manual&&pi>0&&pi<0.001){
    return '$'+cfFmtPriceNum(pi*1e6)+' / 1M ток.';
  }
  const u=CF_UNIT_LBL[m.price_unit]||'';
  if(m.price_unit==='1m_tokens'){
    if(pi>0&&po>0)return '$'+cfFmtPriceNum(pi)+' / $'+cfFmtPriceNum(po)+' '+u;
    if(pi>0)return '$'+cfFmtPriceNum(pi)+' '+u;
    if(m.type==='image')return '$'+cfFmtPriceNum(po)+' '+u;
    return '$0 / $'+cfFmtPriceNum(po)+' '+u;
  }
  const single=pi>0?pi:po;
  return '$'+cfFmtPriceNum(single)+' '+u;
}
function cfIsImageEditCapable(m){
  if(!m)return false;
  const meta=(m.meta&&typeof m.meta==='object')?m.meta:{};
  if(typeof meta.supports_input_references==='boolean')return meta.supports_input_references;
  if(Array.isArray(meta.input_modalities)&&meta.input_modalities.length){
    return meta.input_modalities.map(x=>String(x||'').trim().toLowerCase()).indexOf('image')>=0;
  }
  if(typeof meta.modality==='string'&&meta.modality.indexOf('->')>=0){
    return meta.modality.split('->')[0].toLowerCase().indexOf('image')>=0;
  }
  const prov=String(m.provider||'').toLowerCase();
  if(prov==='gemini')return true;
  if(prov==='openai')return !/^dall-e-3/i.test(String(m.id||''));
  return false;
}
function cfParseModSide(str,side){
  const parts=String(str||'').split('->');
  const raw=side==='in'?parts[0]:(parts[1]||'');
  return raw.split(/[+,/\s]+/).map(x=>x.trim().toLowerCase()).filter(Boolean);
}
function cfGetModalities(m){
  const meta=(m&&m.meta&&typeof m.meta==='object')?m.meta:{};
  const inp=Array.from(new Set(
    (Array.isArray(meta.input_modalities)&&meta.input_modalities.length
      ?meta.input_modalities.map(x=>String(x).trim().toLowerCase())
      :cfParseModSide(meta.modality,'in')
    ).filter(Boolean)
  ));
  const out=Array.from(new Set(
    (Array.isArray(meta.output_modalities)&&meta.output_modalities.length
      ?meta.output_modalities.map(x=>String(x).trim().toLowerCase())
      :cfParseModSide(meta.modality,'out')
    ).filter(Boolean)
  ));
  return {inp,out};
}
function cfModKey(k){
  return String(k||'').replace(/[^a-z0-9_-]/g,'');
}
function cfModalitiesHtml(m){
  const {inp,out}=cfGetModalities(m);
  if(!inp.length&&!out.length)return '';
  const pill=(k,isOut)=>{
    const cls=cfModKey(k);
    const lbl=CF_MOD_LBL[k]||k;
    return '<span class="cf-mod-pill'+(isOut?' out':'')+(cls?' mod-'+cls:'')+'">'+esc(lbl)+'</span>';
  };
  let h='<div class="cf-mods">';
  if(inp.length){
    h+='<span class="cf-mod-dir">Вход:</span>'+inp.map(k=>pill(k,false)).join('');
  }
  if(out.length){
    if(inp.length)h+='<span class="cf-mod-arrow" aria-hidden="true">→</span>';
    h+=out.map(k=>pill(k,true)).join('');
  }
  return h+'</div>';
}
function cfModalitiesSearchText(m){
  const {inp,out}=cfGetModalities(m);
  const all=inp.concat(out);
  if(!all.length)return '';
  return all.map(k=>k+' '+(CF_MOD_LBL[k]||'')).join(' ').toLowerCase();
}
function cfModelMap(){
  const map=new Map();
  (VA.models||[]).forEach(m=>map.set(m.id,m));
  return map;
}
function cfComputeWarnings(){
  const map=cfModelMap(),c=VA.cfg;
  const bySlot={},issues=[];
  if(!c)return {bySlot,issues};
  const chk=(slotId,slotLabel,field,mid)=>{
    if(!mid||mid==='auto')return null;
    const hit=map.get(mid);
    if(!hit){
      const w={slot:slotId,label:slotLabel,field:field,code:'missing',model:mid,message:'Модель отсутствует в каталоге API'};
      issues.push(w);return w;
    }
    if(hit.status==='deprecated'){
      const w={slot:slotId,label:slotLabel,field:field,code:'deprecated',model:mid,message:'Модель устарела или пропала из API'};
      issues.push(w);return w;
    }
    return null;
  };
  CF_SLOTS.forEach(def=>{
    const sl=(c.slots&&c.slots[def.id])||{mode:'auto',model:'auto',fallback:''};
    const mw=sl.mode==='manual'?chk(def.id,def.label,'model',sl.model):null;
    const fw=chk(def.id,def.label,'fallback',sl.fallback);
    if(mw||fw)bySlot[def.id]={model:mw,fallback:fw};
  });
  if(c.search&&c.search.enabled){
    const sw=c.search.provider!=='auto'?chk('search','Поиск','model',c.search.provider):null;
    const sfw=chk('search','Поиск','fallback',c.search.fallback);
    if(sw||sfw)bySlot.search={model:sw,fallback:sfw};
  }
  VA.warnings={bySlot,issues};
  return VA.warnings;
}
function syncVoiceUpdBadge(){
  const curEl=$('#vaUpdCur');
  if(!curEl)return;
  if(!VA.cfg){curEl.textContent='';curEl.classList.remove('warn');return}
  const iss=(VA.warnings&&VA.warnings.issues)||[];
  if(iss.length){
    curEl.textContent='⚠ '+iss.length;
    curEl.classList.add('warn');
  }else{
    curEl.classList.remove('warn');
    curEl.textContent='';
  }
}

function cfPickBtnHtml(slotId,field,mid,isAuto,warnObj,emptyLbl){
  const map=cfModelMap();
  const m=(!isAuto&&mid&&mid!=='auto')?map.get(mid):null;
  const isWarn=!!warnObj;
  const title=isAuto?'Режим «Авто»':(m?m.name:(mid||emptyLbl||'Не выбрана'));
  const sub=isAuto
    ?'Автовыбор по доступным ключам и цене'
    :(m
      ?(m.provider+' · '+m.id)
      :(mid?'Нет в каталоге API':'Нажмите, чтобы выбрать из каталога'));
  const priceTag=isAuto
    ?'<span class="cf-ptag auto">Авто</span>'
    :(m
      ?'<span class="cf-ptag'+(m.is_free?' free':'')+(m.status==='deprecated'?' dep':'')+'">'+(m.status==='deprecated'?'Устарела':esc(cfFormatPrice(m)))+'</span>'
      :(mid?'<span class="cf-ptag dep">Нет в API</span>':''));
  if(m){
    return '<button type="button" class="cf-pick has-model'+(isWarn?' warn':'')+'" data-cf="'+(field==='fallback'?'pickfb':'pick')+'" data-slot="'+esc(slotId)+'">'+
      '<div class="cf-pick-l"><b>'+esc(title)+'</b><small>'+esc(sub)+'</small><div class="cf-pick-meta">'+priceTag+'</div></div>'+
      '<div class="cf-pick-r">'+ic('chev',15)+'</div>'+
    '</button>'+
    (isWarn?'<div class="cf-warn-line">⚠ '+esc(warnObj.message)+': <code>'+esc(warnObj.model)+'</code></div>':'');
  }
  return '<button type="button" class="cf-pick'+(isWarn?' warn':'')+'" data-cf="'+(field==='fallback'?'pickfb':'pick')+'" data-slot="'+esc(slotId)+'">'+
    '<div class="cf-pick-l"><b>'+esc(title)+'</b><small>'+esc(sub)+'</small></div>'+
    '<div class="cf-pick-r">'+priceTag+ic('chev',15)+'</div>'+
  '</button>'+
  (isWarn?'<div class="cf-warn-line">⚠ '+esc(warnObj.message)+': <code>'+esc(warnObj.model)+'</code></div>':'');
}

function cfSlotInnerHtml(def){
  const c=VA.cfg,sl=(c&&c.slots)||{},ib=(c&&c.image_billing)||{},ieb=(c&&c.image_edit_billing)||{},db=(c&&c.decisions_billing)||{base_credits:10,multiplier:1},v=(c&&c.voice)||{},k=VA.keys||{};
  const s=sl[def.id]||{mode:'auto',model:'auto',fallback:''};
  const isAuto=s.mode==='auto'||s.model==='auto';
  const sw=(VA.warnings&&VA.warnings.bySlot&&VA.warnings.bySlot[def.id])||{};
  const addVoiceBtn=(def.id==='stt'||def.id==='tts')
    ?'<button type="button" class="btn sm cf-add-mini" data-cf="addmodel" data-type="'+def.id+'">+ '+def.id.toUpperCase()+'</button>'
    :'';
  const imgFin=ib.multiplier&&ib.base_credits?Math.max(1,Math.round(ib.base_credits*ib.multiplier)):0;
  const imgEditBase=ieb.base_credits!=null?ieb.base_credits:750;
  const imgEditMult=ieb.multiplier!=null?ieb.multiplier:1;
  const imgEditFin=imgEditMult&&imgEditBase?Math.max(1,Math.round(imgEditBase*imgEditMult)):0;
  const imgEditLimPro=ieb.pro_daily_limit!=null?ieb.pro_daily_limit:4;
  const imgEditLimUltra=ieb.ultra_daily_limit!=null?ieb.ultra_daily_limit:20;
  const imgFields=def.id==='image'
    ?'<div class="cf-inline-bar cols-2" style="margin-top:8px">'+
       '<div class="cf-inline-pair"><span>База (ток.)</span><input type="number" inputmode="numeric" min="0" max="1000000" step="10" id="cfImgBase" class="cf-num-in md" value="'+(ib.base_credits!=null?ib.base_credits:500)+'"></div>'+
       '<div class="cf-inline-pair"><span>Коэфф.</span><div class="cf-num-wrap"><em>×</em><input type="number" inputmode="decimal" min="0" max="100" step="0.1" id="cfImgMult" class="cf-num-in sm" value="'+(ib.multiplier!=null?ib.multiplier:1)+'"></div></div>'+
     '</div>'+
     '<div class="cf-inline-note" id="cfImgPrev">Списание за 1 генерацию: <b>'+fmtCr(imgFin)+' ток.</b></div>'
    :(def.id==='image_edit'
      ?'<div class="cf-inline-bar cols-2" style="margin-top:8px">'+
         '<div class="cf-inline-pair"><span>База (ток.)</span><input type="number" inputmode="numeric" min="0" max="1000000" step="10" id="cfImgEditBase" class="cf-num-in md" value="'+imgEditBase+'"></div>'+
         '<div class="cf-inline-pair"><span>Коэфф.</span><div class="cf-num-wrap"><em>×</em><input type="number" inputmode="decimal" min="0" max="100" step="0.1" id="cfImgEditMult" class="cf-num-in sm" value="'+imgEditMult+'"></div></div>'+
       '</div>'+
       '<div class="cf-inline-note" id="cfImgEditPrev">Списание за 1 редактирование: <b>'+fmtCr(imgEditFin)+' ток.</b></div>'+
       '<div class="cf-inline-bar cols-2" style="margin-top:6px">'+
         '<div class="cf-inline-pair"><span>Pro / Беск. (/день)</span><input type="number" inputmode="numeric" min="0" max="1000" step="1" id="cfImgEditLimPro" class="cf-num-in sm" value="'+imgEditLimPro+'"></div>'+
         '<div class="cf-inline-pair"><span>Ultra (/день)</span><input type="number" inputmode="numeric" min="0" max="1000" step="1" id="cfImgEditLimUltra" class="cf-num-in sm" value="'+imgEditLimUltra+'"></div>'+
       '</div>'+
       '<div class="cf-inline-note">Без ограничений — только у админа (0 = без лимита для тарифа).</div>'
      :'');
  const decBase=db.base_credits!=null?db.base_credits:10;
  const decMult=db.multiplier!=null?db.multiplier:1;
  const decFin=decMult&&decBase?Math.max(1,Math.round(decBase*decMult)):0;
  const decFields=def.id==='decisions'
    ?'<div class="cf-inline-bar cols-2" style="margin-top:8px">'+
       '<div class="cf-inline-pair"><span>База (ток.)</span><input type="number" inputmode="numeric" min="0" max="100000" step="1" id="cfDecBase" class="cf-num-in md" value="'+decBase+'"></div>'+
       '<div class="cf-inline-pair"><span>Коэфф.</span><div class="cf-num-wrap"><em>×</em><input type="number" inputmode="decimal" min="0" max="100" step="0.1" id="cfDecMult" class="cf-num-in sm" value="'+decMult+'"></div></div>'+
     '</div>'+
     '<div class="cf-inline-note" id="cfDecPrev">Списание за 1 запрос Decisions: <b>'+fmtCr(decFin)+' ток.</b></div>'
    :'';
  const vid=typeof v.voice_id==='string'?v.voice_id:VA_DEF_VOICE;
  const dgV=v.dg_voice||VA_DEF_DG_VOICE;
  const ttsSlot=sl.tts||{mode:'auto',model:'auto',fallback:''};
  const ttsIsDg=(ttsSlot.mode==='manual'&&String(ttsSlot.model||'').indexOf('deepgram:')===0)||(ttsSlot.mode==='auto'&&k.deepgram);
  const ttsVoicesHtml=def.id==='tts'
    ?(ttsIsDg
      ?'<div class="va-lbl">Русский голос Deepgram Flux</div>'+
       '<div class="va-opts">'+
         VA_DG_VOICES.map(gv=>'<button type="button" class="va-opt'+(dgV===gv.id?' on':'')+'" data-va="dgv" data-v="'+esc(gv.id)+'"><b>'+gv.name+'</b><small>'+gv.sub+'</small></button>').join('')+
       '</div>'
      :'<div class="va-lbl">Русский голос Fish Audio</div>'+
       '<div class="va-opts">'+
         VA_FISH_VOICES.map(gv=>'<button type="button" class="va-opt'+(vid===gv.id?' on':'')+'" data-va="fishv" data-v="'+esc(gv.id)+'"><b>'+gv.name+'</b><small>'+gv.sub+'</small></button>').join('')+
       '</div>'+
       '<div class="va-lbl">Свой ID голоса с fish.audio <span style="opacity:.65;font-weight:400">(необязательно)</span></div>'+
       '<div class="va-inrow">'+
         '<input type="text" id="vaVoiceId" value="'+esc(vid)+'" placeholder="ID голоса с fish.audio" autocomplete="off" autocapitalize="off" spellcheck="false">'+
         '<button type="button" class="btn sm" data-va="defvoice">Сброс</button>'+
       '</div>')
    :'';
  const hasMaxPrice=def.id==='simple_chat'||def.id==='coding'||def.id==='deep_reasoning'||def.id==='decisions'||def.id==='image'||def.id==='image_edit';
  const mpVal=(s.max_price!=null&&Number(s.max_price)>0)?String(s.max_price):'';
  const mpUnit=(def.id==='image'||def.id==='image_edit')?'$ / 1 изобр.':'$ / 1M ток.';
  const maxPriceHtml=hasMaxPrice
    ?'<div class="cf-maxp-row">'+
       '<div class="cf-maxp-lbl"><b>Макс. цена в «Авто»</b><small>'+mpUnit+' · пусто = без лимита</small></div>'+
       '<input type="number" inputmode="decimal" min="0" max="1000" step="0.01" class="cf-maxp-in" data-cfmaxp="'+def.id+'" value="'+esc(mpVal)+'" placeholder="∞">'+
     '</div>'
    :'';
  return '<div class="cf-slot-top">'+
      '<div class="cf-slot-title"><b>'+esc(def.label)+'</b><small>'+esc(def.hint)+'</small></div>'+
      '<button type="button" class="va-auto" data-cf="slotauto" data-slot="'+def.id+'" role="switch" aria-checked="'+isAuto+'"><span>Авто</span><span class="ntf-sw'+(isAuto?' on':'')+'"><i></i></span></button>'+
    '</div>'+
    '<div class="cf-field-lbl"><span>Основная модель</span>'+addVoiceBtn+'</div>'+
    cfPickBtnHtml(def.id,'model',s.model,isAuto,sw.model,'Выбрать модель')+
    '<div class="cf-field-lbl"><span>Резервная модель (fallback)</span></div>'+
    cfPickBtnHtml(def.id,'fallback',s.fallback,false,sw.fallback,'Не задана')+
    maxPriceHtml+
    imgFields+
    decFields+
    ttsVoicesHtml;
}
function cfSlotCardHtml(def){
  const sw=(VA.warnings&&VA.warnings.bySlot&&VA.warnings.bySlot[def.id])||{};
  const hasWarn=!!(sw.model||sw.fallback);
  return '<div class="gb va-card cf-slot'+(hasWarn?' warn':'')+'">'+cfSlotInnerHtml(def)+'</div>';
}
function bindMaxPriceInputs(scope){
  if(!scope)return;
  scope.querySelectorAll('[data-cfmaxp]').forEach(inp=>{
    inp.addEventListener('input',()=>{
      if(!VA.cfg||!VA.cfg.slots)return;
      const sid=inp.dataset.cfmaxp;
      const slObj=VA.cfg.slots[sid]||(VA.cfg.slots[sid]={mode:'auto',model:'auto',fallback:'',max_price:null});
      const raw=inp.value.trim();
      if(!raw){slObj.max_price=null;markVaDirty();return}
      const n=Number(raw);
      slObj.max_price=(Number.isFinite(n)&&n>0)?Math.min(1000,n):null;
      markVaDirty();
    });
  });
}

function renderVoiceAdmin(){
  cfComputeWarnings();
  syncVoiceUpdBadge();
  const box=$('#voicePageBody');
  if(!box)return;
  if(!VA.cfg){
    box.innerHTML='<div class="gb"><p class="hint" style="margin:6px 2px">'+(VA.loading?'Загрузка настроек…':'Не удалось загрузить настройки. Нажмите «Обновить» сверху.')+'</p></div>';
    return;
  }
  const c=VA.cfg,v=c.voice||{},tm=c.tier_multipliers||{},sr=c.search||{},k=VA.keys||{};
  const actCnt=(VA.models||[]).filter(m=>m.status!=='deprecated').length;
  const depCnt=(VA.models||[]).filter(m=>m.status==='deprecated').length;
  const mainIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>it.slot!=='stt'&&it.slot!=='tts');
  const voiceIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>it.slot==='stt'||it.slot==='tts');
  const textIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>CF_TEXT_IDS.indexOf(it.slot)>=0);
  const imgIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>it.slot==='image'||it.slot==='image_edit');
  const voiceBadge=voiceIssues.length
    ?('⚠ '+voiceIssues.length)
    :(v.enabled===false?'Выкл':('Вкл · ×'+(v.multiplier!=null?v.multiplier:1)));
  const textBadge=textIssues.length?('⚠ '+textIssues.length):'3 слота';
  const imgBadge=imgIssues.length?('⚠ '+imgIssues.length):'2 слота';
  const catBadge=depCnt?(actCnt+' · ⚠ '+depCnt):(actCnt+' акт.');

  const warnBanner=mainIssues.length
    ?'<div class="cf-alert">'+
       '<b>⚠ Требуется проверка моделей ('+mainIssues.length+')</b>'+
       '<ul>'+mainIssues.map(it=>'<li><b>'+esc(it.label)+'</b> ('+(it.field==='fallback'?'резерв':'основная')+'): <code>'+esc(it.model)+'</code></li>').join('')+'</ul>'+
     '</div>'
    :'';

  const decDef=CF_SLOTS.find(s=>s.id==='decisions');
  const decWarn=(VA.warnings&&VA.warnings.bySlot&&VA.warnings.bySlot.decisions)||{};
  const searchWarn=(VA.warnings&&VA.warnings.bySlot&&VA.warnings.bySlot.search)||{};
  const rt=c.routing||{classifier_mode:'hybrid'};
  const gr=c.guardrails||{enabled:false,max_chars:32000,blocked_patterns:''};

  box.innerHTML=
    warnBanner+
    '<h3>Коэффициенты за текст</h3>'+
    '<div class="gb va-card cf-tier-card">'+
      '<div class="cf-inline-bar cols-5">'+
        ALL_TIERS.map(t=>{
          const val=tm[t.id]!=null?tm[t.id]:(t.id==='infinity'?0:1);
          return '<div class="cf-inline-cell">'+
            '<div class="cf-inline-lbl">'+(typeof tierBadgeHtml==='function'?tierBadgeHtml(t.id,'sz-sm'):esc(t.title))+'</div>'+
            '<input type="number" inputmode="decimal" min="0" max="100" step="0.1" class="cf-num-in sm" data-cftier="'+t.id+'" value="'+val+'">'+
          '</div>';
        }).join('')+
      '</div>'+
      '<p class="hint" style="margin:4px 2px 0">1.0 = базовый расчёт (1:1 по токенам). ×1.5 увеличивает списание на 50%.</p>'+
    '</div>'+

    '<h3>Разделы</h3>'+
    '<div class="cf-nav-list">'+
      '<button type="button" class="manbtn cf-nav-btn" data-cf="openroutingtext">'+
        '<span>Настройка текста</span>'+
        '<span class="mright"><span class="th-acc-cur'+(textIssues.length?' warn':'')+'">'+esc(textBadge)+'</span><span class="chev">'+ic('next',18)+'</span></span>'+
      '</button>'+
      '<button type="button" class="manbtn cf-nav-btn" data-cf="openimagecfg">'+
        '<span>Изображения</span>'+
        '<span class="mright"><span class="th-acc-cur'+(imgIssues.length?' warn':'')+'">'+esc(imgBadge)+'</span><span class="chev">'+ic('next',18)+'</span></span>'+
      '</button>'+
      '<button type="button" class="manbtn cf-nav-btn" data-cf="openvoicecfg">'+
        '<span>Голосовой чат</span>'+
        '<span class="mright"><span class="th-acc-cur'+(voiceIssues.length?' warn':'')+'">'+esc(voiceBadge)+'</span><span class="chev">'+ic('next',18)+'</span></span>'+
      '</button>'+
      '<button type="button" class="manbtn cf-nav-btn" data-cf="opencatalog">'+
        '<span>Каталог моделей</span>'+
        '<span class="mright"><span class="th-acc-cur'+(depCnt?' warn':'')+'">'+esc(catBadge)+'</span><span class="chev">'+ic('next',18)+'</span></span>'+
      '</button>'+
    '</div>'+

    '<h3>Веб-поиск</h3>'+
    '<div class="gb va-card cf-slot'+(searchWarn.model||searchWarn.fallback?' warn':'')+'">'+
      '<div class="ntf-row va-tog">'+
        '<div class="ntf-lbl"><b>Единый поисковый шлюз</b><small>Exa, Tavily, Brave, Serper · каскад при сбое/429</small></div>'+
        '<button type="button" class="ntf-sw'+(sr.enabled?' on':'')+'" data-cf="searchtog" role="switch" aria-checked="'+!!sr.enabled+'"><i></i></button>'+
      '</div>'+
      '<div class="va-keys" style="margin-top:4px">'+
        [['serper','Serper'],['tavily','Tavily'],['brave','Brave'],['exa','Exa'],['openrouter','OpenRouter'],['gemini','Gemini'],['openai','OpenAI'],['perplexity','Perplexity']].map(x=>'<span class="va-kchip'+(k[x[0]]?' on':'')+'"><i></i>'+x[1]+': '+(k[x[0]]?'активен':'нет ключа')+'</span>').join('')+
      '</div>'+
      '<div class="cf-field-lbl"><span>Основной провайдер</span></div>'+
      cfPickBtnHtml('search','model',sr.provider||'auto',!sr.provider||sr.provider==='auto',searchWarn.model,'Авто')+
      '<div class="cf-field-lbl"><span>Резервный провайдер</span></div>'+
      cfPickBtnHtml('search','fallback',sr.fallback||'',false,searchWarn.fallback,'Не задан')+
      '<div class="cf-inline-bar cols-4" style="margin-top:8px">'+
        '<div class="cf-inline-cell"><span>База (ток.)</span><input type="number" inputmode="numeric" min="0" max="100000" step="10" id="cfSrBase" class="cf-num-in" value="'+(sr.base_credits!=null?sr.base_credits:400)+'"></div>'+
        '<div class="cf-inline-cell"><span>Коэфф.</span><input type="number" inputmode="decimal" min="0" max="100" step="0.1" id="cfSrMult" class="cf-num-in" value="'+(sr.multiplier!=null?sr.multiplier:1)+'"></div>'+
        '<div class="cf-inline-cell"><span>Рез.</span><input type="number" inputmode="numeric" min="1" max="15" step="1" id="cfSrMax" class="cf-num-in" value="'+(sr.max_results!=null?sr.max_results:6)+'"></div>'+
        '<div class="cf-inline-cell"><span>Токены</span><input type="number" inputmode="numeric" min="400" max="12000" step="200" id="cfSrMaxTok" class="cf-num-in" value="'+(sr.max_tokens!=null?sr.max_tokens:2400)+'"></div>'+
      '</div>'+
    '</div>'+

    '<h3>Decisions и защита</h3>'+
    '<div class="gb va-card cf-slot'+(decWarn.model||decWarn.fallback?' warn':'')+'">'+
      (decDef?cfSlotInnerHtml(decDef):'')+
      '<div class="cf-sec-sep"></div>'+
      '<div class="cf-field-lbl"><span>Классификатор Decisions</span></div>'+
      '<div class="va-opts">'+
        '<button type="button" class="va-opt'+(rt.classifier_mode!=='local'?' on':'')+'" data-cf="classmode" data-v="hybrid"><b>Облачная Decisions</b><small>Лёгкая модель + локальный резерв</small></button>'+
        '<button type="button" class="va-opt'+(rt.classifier_mode==='local'?' on':'')+'" data-cf="classmode" data-v="local"><b>Локальный (0 ток.)</b><small>Мгновенно без вызова API</small></button>'+
      '</div>'+
      '<div class="ntf-row va-tog" style="border-top:1px solid var(--line);padding-top:10px">'+
        '<div class="ntf-lbl"><b>Бесплатный fallback (openrouter/free)</b><small>Если платные модели дороже «Макс. цены»</small></div>'+
        '<button type="button" class="ntf-sw'+(rt.allow_free_fallback!==false?' on':'')+'" data-cf="freefbtog" role="switch" aria-checked="'+(rt.allow_free_fallback!==false)+'"><i></i></button>'+
      '</div>'+
      '<div class="ntf-row va-tog" style="border-top:1px solid var(--line);padding-top:10px">'+
        '<div class="ntf-lbl"><b>Pre-flight Guardrails</b><small>Защита мастер-ключей от спама и абьюза</small></div>'+
        '<button type="button" class="ntf-sw'+(gr.enabled?' on':'')+'" data-cf="guardtog" role="switch" aria-checked="'+!!gr.enabled+'"><i></i></button>'+
      '</div>'+
      (gr.enabled
        ?'<div class="cf-compact-list" style="margin-top:4px">'+
           '<div class="cf-compact-row"><span>Макс. символов</span><input type="number" inputmode="numeric" min="2000" max="200000" step="1000" id="cfGuardMax" class="cf-num-in lg" value="'+(gr.max_chars||32000)+'"></div>'+
           '<div class="cf-compact-row"><span>Стоп-фразы</span><input type="text" id="cfGuardPat" class="cf-txt-in" value="'+esc(gr.blocked_patterns||'')+'" placeholder="через запятую" autocomplete="off"></div>'+
         '</div>'
        :'')+
    '</div>';

  box.querySelectorAll('[data-cftier]').forEach(inp=>{
    inp.addEventListener('input',()=>{
      if(!VA.cfg)return;
      VA.cfg.tier_multipliers[inp.dataset.cftier]=Math.max(0,Number(inp.value)||0);
      markVaDirty();
    });
  });
  bindMaxPriceInputs(box);
  const syncDecFields=()=>{
    if(!VA.cfg)return;
    VA.cfg.decisions_billing=VA.cfg.decisions_billing||{base_credits:10,multiplier:1};
    const b=Math.max(0,Math.round(Number($('#cfDecBase').value)||0));
    const m=Math.max(0,Number($('#cfDecMult').value)||0);
    VA.cfg.decisions_billing.base_credits=b;VA.cfg.decisions_billing.multiplier=m;
    markVaDirty();
    const p=$('#cfDecPrev');
    if(p)p.innerHTML='Списание за 1 запрос Decisions: <b>'+fmtCr(m&&b?Math.max(1,Math.round(b*m)):0)+' ток.</b>';
  };
  ['#cfDecBase','#cfDecMult'].forEach(sel=>{const el=$(sel);if(el)el.addEventListener('input',syncDecFields)});
  ['#cfSrBase','#cfSrMult','#cfSrMax','#cfSrMaxTok'].forEach(sel=>{
    const el=$(sel);if(!el)return;
    el.addEventListener('input',()=>{
      if(!VA.cfg)return;
      if(sel==='#cfSrBase')VA.cfg.search.base_credits=Math.max(0,Math.round(Number(el.value)||0));
      else if(sel==='#cfSrMult')VA.cfg.search.multiplier=Math.max(0,Number(el.value)||0);
      else if(sel==='#cfSrMaxTok')VA.cfg.search.max_tokens=Math.max(400,Math.min(12000,Math.round(Number(el.value)||2400)));
      else VA.cfg.search.max_results=Math.max(1,Math.min(15,Math.round(Number(el.value)||6)));
      markVaDirty();
    });
  });
  ['#cfGuardMax','#cfGuardPat'].forEach(sel=>{
    const el=$(sel);if(!el)return;
    el.addEventListener('input',()=>{
      if(!VA.cfg)return;
      VA.cfg.guardrails=VA.cfg.guardrails||{enabled:false,max_chars:32000,blocked_patterns:''};
      if(sel==='#cfGuardMax')VA.cfg.guardrails.max_chars=Math.max(2000,Math.min(200000,Math.round(Number(el.value)||32000)));
      else VA.cfg.guardrails.blocked_patterns=el.value.trim();
      markVaDirty();
    });
  });
}

function renderRoutingTextPage(){
  cfComputeWarnings();
  const box=$('#routingTextBody');
  if(!box)return;
  if(!VA.cfg){
    box.innerHTML='<div class="gb"><p class="hint" style="margin:6px 2px">'+(VA.loading?'Загрузка настроек…':'Не удалось загрузить настройки. Нажмите «Обновить» сверху.')+'</p></div>';
    return;
  }
  const textIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>CF_TEXT_IDS.indexOf(it.slot)>=0);
  const warnBanner=textIssues.length
    ?'<div class="cf-alert">'+
       '<b>⚠ Проблема с текстовыми слотами ('+textIssues.length+')</b>'+
       '<ul>'+textIssues.map(it=>'<li><b>'+esc(it.label)+'</b> ('+(it.field==='fallback'?'резерв':'основная')+'): <code>'+esc(it.model)+'</code></li>').join('')+'</ul>'+
     '</div>'
    :'';
  box.innerHTML=warnBanner+'<h3>Текстовые слоты</h3>'+CF_TEXT_SLOTS.map(cfSlotCardHtml).join('');
  bindMaxPriceInputs(box);
}

function renderImageCfgPage(){
  cfComputeWarnings();
  const box=$('#imageCfgBody');
  if(!box)return;
  if(!VA.cfg){
    box.innerHTML='<div class="gb"><p class="hint" style="margin:6px 2px">'+(VA.loading?'Загрузка настроек…':'Не удалось загрузить настройки. Нажмите «Обновить» сверху.')+'</p></div>';
    return;
  }
  const imgIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>it.slot==='image'||it.slot==='image_edit');
  const warnBanner=imgIssues.length
    ?'<div class="cf-alert">'+
       '<b>⚠ Проблема с моделями изображений ('+imgIssues.length+')</b>'+
       '<ul>'+imgIssues.map(it=>'<li><b>'+esc(it.label)+'</b> ('+(it.field==='fallback'?'резерв':'основная')+'): <code>'+esc(it.model)+'</code></li>').join('')+'</ul>'+
     '</div>'
    :'';
  const imgDef=CF_SLOTS.find(s=>s.id==='image');
  const imgEditDef=CF_SLOTS.find(s=>s.id==='image_edit');
  box.innerHTML=
    warnBanner+
    '<h3>Изображения</h3>'+
    (imgDef?cfSlotCardHtml(imgDef):'')+
    (imgEditDef?cfSlotCardHtml(imgEditDef):'');
  bindMaxPriceInputs(box);
  const syncImgFields=()=>{
    if(!VA.cfg)return;
    VA.cfg.image_billing=VA.cfg.image_billing||{base_credits:500,multiplier:1};
    const b=Math.max(0,Math.round(Number($('#cfImgBase').value)||0));
    const m=Math.max(0,Number($('#cfImgMult').value)||0);
    VA.cfg.image_billing.base_credits=b;VA.cfg.image_billing.multiplier=m;
    markVaDirty();
    const p=$('#cfImgPrev');
    if(p)p.innerHTML='Списание за 1 генерацию: <b>'+fmtCr(m&&b?Math.max(1,Math.round(b*m)):0)+' ток.</b>';
  };
  ['#cfImgBase','#cfImgMult'].forEach(sel=>{const el=$(sel);if(el)el.addEventListener('input',syncImgFields)});
  const syncImgEditFields=()=>{
    if(!VA.cfg)return;
    VA.cfg.image_edit_billing=VA.cfg.image_edit_billing||{base_credits:750,multiplier:1,pro_daily_limit:4,ultra_daily_limit:20};
    if($('#cfImgEditBase'))VA.cfg.image_edit_billing.base_credits=Math.max(0,Math.round(Number($('#cfImgEditBase').value)||0));
    if($('#cfImgEditMult'))VA.cfg.image_edit_billing.multiplier=Math.max(0,Number($('#cfImgEditMult').value)||0);
    if($('#cfImgEditLimPro'))VA.cfg.image_edit_billing.pro_daily_limit=Math.max(0,Math.min(1000,Math.round(Number($('#cfImgEditLimPro').value)||0)));
    if($('#cfImgEditLimUltra'))VA.cfg.image_edit_billing.ultra_daily_limit=Math.max(0,Math.min(1000,Math.round(Number($('#cfImgEditLimUltra').value)||0)));
    markVaDirty();
    const b=VA.cfg.image_edit_billing.base_credits,m=VA.cfg.image_edit_billing.multiplier;
    const p=$('#cfImgEditPrev');
    if(p)p.innerHTML='Списание за 1 редактирование: <b>'+fmtCr(m&&b?Math.max(1,Math.round(b*m)):0)+' ток.</b>';
  };
  ['#cfImgEditBase','#cfImgEditMult','#cfImgEditLimPro','#cfImgEditLimUltra'].forEach(sel=>{const el=$(sel);if(el)el.addEventListener('input',syncImgEditFields)});
}

function renderVoiceCfgPage(){
  cfComputeWarnings();
  const box=$('#voiceCfgBody');
  if(!box)return;
  if(!VA.cfg){
    box.innerHTML='<div class="gb"><p class="hint" style="margin:6px 2px">'+(VA.loading?'Загрузка настроек голоса…':'Не удалось загрузить настройки. Нажмите «Обновить» сверху.')+'</p></div>';
    return;
  }
  const c=VA.cfg,v=c.voice||{},k=VA.keys||{};
  const sttFin=v.multiplier&&v.stt_base?Math.max(1,Math.round(v.stt_base*v.multiplier)):0;
  const ttsFin=v.multiplier&&v.tts_per_100?Math.max(1,Math.round(v.tts_per_100*v.multiplier)):0;
  const curSpd=v.tts_speed!=null?Number(v.tts_speed):1.15;
  const spdOpts=[1,1.15,1.25,1.35,1.5];
  const voiceKeys=[['deepgram','Deepgram'],['groq','Groq'],['openrouter','OpenRouter'],['gemini','Gemini'],['openai','OpenAI']];
  const voiceIssues=((VA.warnings&&VA.warnings.issues)||[]).filter(it=>it.slot==='stt'||it.slot==='tts');
  const warnBanner=voiceIssues.length
    ?'<div class="cf-alert">'+
       '<b>⚠ Проблема с голосовыми моделями ('+voiceIssues.length+')</b>'+
       '<ul>'+voiceIssues.map(it=>'<li><b>'+esc(it.label)+'</b> ('+(it.field==='fallback'?'резерв':'основная')+'): <code>'+esc(it.model)+'</code></li>').join('')+'</ul>'+
     '</div>'
    :'';

  box.innerHTML=
    warnBanner+
    '<h3>Серверные ключи</h3>'+
    '<div class="gb va-card">'+
      '<div class="va-keys">'+
        voiceKeys.map(x=>'<span class="va-kchip'+(k[x[0]]?' on':'')+'"><i></i>'+x[1]+': '+(k[x[0]]?'активен':'нет ключа')+'</span>').join('')+
      '</div>'+
    '</div>'+

    '<h3>Биллинг голоса</h3>'+
    '<div class="gb va-card">'+
      '<div class="ntf-row va-tog">'+
        '<div class="ntf-lbl"><b>Серверный голос</b><small>Для пользователей без своих API-ключей</small></div>'+
        '<button type="button" class="ntf-sw'+(v.enabled?' on':'')+'" id="vaEnabled" data-va="tog" role="switch" aria-checked="'+!!v.enabled+'"><i></i></button>'+
      '</div>'+
      '<div class="va-chips">'+
        VA_MULTS.map(m=>'<button type="button" class="va-chip'+(Number(v.multiplier)===m?' on':'')+'" data-va="mult" data-v="'+m+'">×'+m+'</button>').join('')+
      '</div>'+
      '<div class="cf-inline-bar cols-3">'+
        '<div class="cf-inline-cell"><span>STT / фраза</span><input type="number" inputmode="numeric" min="0" max="100000" step="1" id="vaSttBase" class="cf-num-in" value="'+(v.stt_base!=null?v.stt_base:50)+'"></div>'+
        '<div class="cf-inline-cell"><span>TTS / 100</span><input type="number" inputmode="numeric" min="0" max="100000" step="1" id="vaTtsBase" class="cf-num-in" value="'+(v.tts_per_100!=null?v.tts_per_100:50)+'"></div>'+
        '<div class="cf-inline-cell"><span>Коэфф.</span><input type="number" inputmode="decimal" min="0" max="100" step="0.1" id="vaMult" class="cf-num-in" value="'+(v.multiplier!=null?v.multiplier:1)+'"></div>'+
      '</div>'+
      '<div class="va-summary" id="vaPreview">'+
        '<div><small>Распознавание (1 фраза)</small><b>'+sttFin+' ток.</b></div>'+
        '<div><small>Озвучка (100 симв.)</small><b>'+ttsFin+' ток.</b></div>'+
      '</div>'+
      '<div class="va-lbl" style="margin-top:8px">Скорость озвучки (тембр сохраняется)</div>'+
      '<div class="va-chips">'+
        spdOpts.map(sp=>'<button type="button" class="va-chip'+(Math.abs(curSpd-sp)<0.02?' on':'')+'" data-va="speed" data-v="'+sp+'">'+sp+'×</button>').join('')+
      '</div>'+
    '</div>'+

    '<h3>Модели STT и TTS</h3>'+
    CF_VOICE_SLOTS.map(cfSlotCardHtml).join('');

  const syncVoiceFields=()=>{
    if(!VA.cfg)return;
    const sb=Math.max(0,Math.round(Number($('#vaSttBase').value)||0));
    const tb=Math.max(0,Math.round(Number($('#vaTtsBase').value)||0));
    const m=Math.max(0,Number($('#vaMult').value)||0);
    VA.cfg.voice.stt_base=sb;VA.cfg.voice.tts_per_100=tb;VA.cfg.voice.multiplier=m;
    const sF=m&&sb?Math.max(1,Math.round(sb*m)):0;
    const tF=m&&tb?Math.max(1,Math.round(tb*m)):0;
    const p=$('#vaPreview');
    if(p)p.innerHTML='<div><small>Распознавание (1 фраза)</small><b>'+sF+' ток.</b></div><div><small>Озвучка (100 симв.)</small><b>'+tF+' ток.</b></div>';
    box.querySelectorAll('.va-chip').forEach(ch=>ch.classList.toggle('on',Number(ch.dataset.v)===m));
    syncVoiceUpdBadge();
  };
  ['#vaSttBase','#vaTtsBase','#vaMult'].forEach(sel=>{const el=$(sel);if(el)el.addEventListener('input',syncVoiceFields)});
  const vEl=$('#vaVoiceId');
  if(vEl)vEl.addEventListener('input',()=>{
    if(!VA.cfg)return;
    const val=vEl.value.trim();
    VA.cfg.voice.voice_id=val;
    box.querySelectorAll('[data-va="fishv"]').forEach(el=>el.classList.toggle('on',el.dataset.v===val));
  });
}

function renderCatalogPage(){
  const box=$('#catBody');
  if(!box)return;
  const k=VA.keys||{};
  const mainKeys=[['openrouter','OpenRouter'],['gemini','Gemini'],['groq','Groq'],['deepgram','Deepgram'],['openai','OpenAI']];
  const extraSearchKeys=[['tavily','Tavily'],['brave','Brave'],['exa','Exa'],['serper','Serper'],['perplexity','Perplexity']].filter(x=>k[x[0]]);
  const actCnt=(VA.models||[]).filter(m=>m.status!=='deprecated').length;
  const depCnt=(VA.models||[]).filter(m=>m.status==='deprecated'&&m.source==='manual').length;
  const lastSyncTxt=(VA.sync&&VA.sync.last_sync_at)?fbDate(VA.sync.last_sync_at):'базовый каталог';

  const cq=(VA.catQuery||'').trim().toLowerCase();
  const catList=(VA.models||[]).filter(m=>{
    if(m.status==='deprecated'&&m.source!=='manual')return false;
    if(VA.catType!=='all'&&m.type!==VA.catType)return false;
    if(cq&&m.id.toLowerCase().indexOf(cq)<0&&String(m.name||'').toLowerCase().indexOf(cq)<0&&String(m.provider||'').toLowerCase().indexOf(cq)<0&&cfModalitiesSearchText(m).indexOf(cq)<0)return false;
    return true;
  });
  const catLimit=VA.catShowAll?catList.length:40;
  const catRows=catList.slice(0,catLimit).map(m=>
    '<div class="cf-mrow'+(m.status==='deprecated'?' dep':'')+'">'+
      '<div class="cf-mrow-head">'+
        '<div class="cf-mrow-l">'+
          '<div class="cf-mrow-t"><b>'+esc(m.name||m.id)+'</b><span class="cf-type-pill">'+esc(CF_TYPE_LBL[m.type]||m.type)+'</span>'+(m.status==='deprecated'?'<span class="cf-type-pill dep">Устарела</span>':'')+'</div>'+
          '<small>'+esc(m.provider)+' · '+esc(m.id)+(m.price_manual?' · ручн.':'')+'</small>'+
        '</div>'+
        '<button type="button" class="btn sm cf-edit-btn" data-cf="editmodel" data-mid="'+esc(m.id)+'" aria-label="Редактировать цену">'+ic('set',13)+'</button>'+
      '</div>'+
      '<div class="cf-mrow-foot">'+
        cfModalitiesHtml(m)+
        '<span class="cf-ptag'+(m.is_free?' free':'')+'">'+esc(cfFormatPrice(m))+'</span>'+
      '</div>'+
    '</div>'
  ).join('');

  box.innerHTML=
    '<h3>Состояние и ключи</h3>'+
    '<div class="gb va-card">'+
      '<div class="va-keys">'+
        mainKeys.concat(extraSearchKeys).map(x=>'<span class="va-kchip'+(k[x[0]]?' on':'')+'"><i></i>'+x[1]+': '+(k[x[0]]?'активен':'нет ключа')+'</span>').join('')+
      '</div>'+
      '<div class="cf-sync-row">'+
        '<div class="cf-sync-info"><b>В БД: '+actCnt+' акт.'+(depCnt?' · '+depCnt+' устар.':'')+'</b><small>Обновлён: '+esc(lastSyncTxt)+' · авто раз в сутки</small></div>'+
        '<button type="button" class="btn sm pri cf-sync-btn" data-cf="sync"'+(VA.syncing?' disabled':'')+'>'+ic('refresh',14)+'<span>'+(VA.syncing?'Синк…':'Обновить')+'</span></button>'+
      '</div>'+
    '</div>'+
    '<h3>Модели ('+catList.length+')</h3>'+
    '<div class="gb va-card">'+
      '<div class="cf-cat-bar">'+
        '<div class="cf-type-tabs">'+
          CF_TYPES.map(t=>'<button type="button" class="fb-chip'+(VA.catType===t.id?' on':'')+'" data-cf="cattype" data-t="'+t.id+'">'+t.label+'</button>').join('')+
        '</div>'+
        '<label class="search cf-search"><span>'+ic('search',15)+'</span><input id="cfCatSearch" value="'+esc(VA.catQuery)+'" placeholder="Поиск модели или провайдера…" autocomplete="off"></label>'+
      '</div>'+
      '<div class="cf-mlist" id="cfCatList">'+(catRows||'<div class="hint" style="text-align:center">Модели не найдены.</div>')+'</div>'+
      (catList.length>catLimit?'<button type="button" class="btn sm" data-cf="catmore">Показать все ('+catList.length+')</button>':'')+
    '</div>';

  const cs=$('#cfCatSearch');
  if(cs)cs.addEventListener('input',()=>{
    VA.catQuery=cs.value;
    VA.catShowAll=false;
    renderCatalogPage();
    const s=$('#cfCatSearch');if(s){s.focus();s.setSelectionRange(s.value.length,s.value.length)}
  });
}

function renderCfAll(){
  renderVoiceAdmin();
  if($('#routingTextPage')&&$('#routingTextPage').classList.contains('open'))renderRoutingTextPage();
  if($('#imageCfgPage')&&$('#imageCfgPage').classList.contains('open'))renderImageCfgPage();
  if($('#voiceCfgPage')&&$('#voiceCfgPage').classList.contains('open'))renderVoiceCfgPage();
  if($('#catalogPage')&&$('#catalogPage').classList.contains('open'))renderCatalogPage();
}

function openModelPickerModal(slotId,field){
  const d=$('#dlg');if(!d||d.classList.contains('on')||!VA.cfg)return;
  const isSearch=slotId==='search';
  const def=isSearch?{id:'search',label:'Поиск',types:['search']}:CF_SLOTS.find(x=>x.id===slotId);
  if(!def)return;
  const isFb=field==='fallback';
  const curVal=isSearch
    ?(isFb?(VA.cfg.search.fallback||''):(VA.cfg.search.provider||'auto'))
    :(isFb?((VA.cfg.slots[slotId]&&VA.cfg.slots[slotId].fallback)||''):((VA.cfg.slots[slotId]&&VA.cfg.slots[slotId].mode==='manual')?VA.cfg.slots[slotId].model:'auto'));

  const st={q:'',filter:'all',sortAsc:true};
  const baseList=(VA.models||[]).filter(m=>m.status!=='deprecated'&&def.types.indexOf(m.type)>=0&&(slotId!=='image_edit'||cfIsImageEditCapable(m)));

  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb fin-user-dialog fin-dialog cf-picker-dlg" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>'+esc(def.label)+(isFb?' · Резерв':'')+'</h4><button type="button" class="ib" data-mp="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      '<div class="cf-mp-tools">'+
        '<label class="search"><span>'+ic('search',15)+'</span><input id="mpSearch" placeholder="Поиск модели или провайдера…" autocomplete="off"></label>'+
        '<div class="cf-mp-chips">'+
          '<button type="button" class="fb-chip on" data-mp="flt" data-v="all">Все</button>'+
          '<button type="button" class="fb-chip" data-mp="flt" data-v="free">Бесплатные</button>'+
          '<button type="button" class="fb-chip" data-mp="flt" data-v="paid">Платные</button>'+
          '<button type="button" class="fb-chip" data-mp="sort" id="mpSortBtn">Цена ↑</button>'+
        '</div>'+
      '</div>'+
      '<div id="mpList" class="fin-dialog-content cf-mp-list"></div>'+
    '</div>';
  d.classList.add('finance-dialog','on');
  if(typeof kbFix==='function')kbFix(true);
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.oninput=null;d.style.paddingBottom='';d.style.paddingTop='';d.style.alignItems='';popLayer(close)};
  pushLayer(close);

  const renderList=()=>{
    const host=$('#mpList');if(!host)return;
    const q=st.q.trim().toLowerCase();
    let list=baseList.filter(m=>{
      if(st.filter==='free'&&!m.is_free)return false;
      if(st.filter==='paid'&&m.is_free)return false;
      if(q&&m.id.toLowerCase().indexOf(q)<0&&String(m.name||'').toLowerCase().indexOf(q)<0&&String(m.provider||'').toLowerCase().indexOf(q)<0&&cfModalitiesSearchText(m).indexOf(q)<0)return false;
      return true;
    }).slice();
    list.sort((a,b)=>{
      const depA=a.status==='deprecated'?1:0,depB=b.status==='deprecated'?1:0;
      if(depA!==depB)return depA-depB;
      const diff=(Number(a.price_sort)||0)-(Number(b.price_sort)||0);
      if(diff!==0)return st.sortAsc?diff:-diff;
      return a.id.localeCompare(b.id);
    });
    const topOpt=!isFb
      ?'<button type="button" class="cf-mp-row cf-mp-opt'+(curVal==='auto'?' on':'')+'" data-mp="sel" data-id="auto">'+
         '<div class="cf-mp-l"><b>Режим «Авто»</b><small>Автовыбор по доступным ключам и стоимости</small></div>'+
         '<span class="cf-ptag auto">Авто</span>'+
       '</button>'
      :'<button type="button" class="cf-mp-row cf-mp-opt'+(!curVal?' on':'')+'" data-mp="sel" data-id="">'+
         '<div class="cf-mp-l"><b>Без резервной модели</b><small>Не использовать fallback</small></div>'+
       '</button>';
    const rows=list.slice(0,150).map(m=>
      '<button type="button" class="cf-mp-row'+(curVal===m.id?' on':'')+(m.status==='deprecated'?' dep':'')+'" data-mp="sel" data-id="'+esc(m.id)+'">'+
        '<div class="cf-mp-l"><b>'+esc(m.name||m.id)+'</b><small>'+esc(m.provider)+' · '+esc(m.id)+(m.status==='deprecated'?' · устарела':'')+'</small></div>'+
        '<div class="cf-mrow-foot">'+
          cfModalitiesHtml(m)+
          '<span class="cf-ptag'+(m.is_free?' free':'')+(m.status==='deprecated'?' dep':'')+'">'+esc(cfFormatPrice(m))+'</span>'+
        '</div>'+
      '</button>'
    ).join('');
    host.innerHTML=topOpt+(rows||'<div class="hint" style="text-align:center;padding:14px 4px">Подходящих моделей не найдено.</div>')+
      '<button type="button" class="btn sm" style="width:100%;margin-top:8px" data-mp="add">+ Добавить модель вручную ('+esc(def.types[0].toUpperCase())+')</button>';
  };

  renderList();
  d.oninput=e=>{if(e.target.id==='mpSearch'){st.q=e.target.value;renderList()}};
  d.onclick=e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-mp]');if(!b)return;
    const a=b.dataset.mp;
    if(a==='close'){close();return}
    if(a==='flt'){
      st.filter=b.dataset.v||'all';
      d.querySelectorAll('[data-mp="flt"]').forEach(x=>x.classList.toggle('on',x===b));
      renderList();hap();return;
    }
    if(a==='sort'){
      st.sortAsc=!st.sortAsc;
      b.textContent=st.sortAsc?'Цена ↑':'Цена ↓';
      renderList();hap();return;
    }
    if(a==='add'){
      close();
      openCatalogModelModal(null,def.types[0],created=>{
        if(!created||!VA.cfg)return;
        if(isSearch){
          if(isFb)VA.cfg.search.fallback=created.id;else VA.cfg.search.provider=created.id;
        }else{
          const slObj=VA.cfg.slots[slotId]||(VA.cfg.slots[slotId]={mode:'auto',model:'auto',fallback:''});
          if(isFb)slObj.fallback=created.id;
          else{slObj.mode='manual';slObj.model=created.id;VA.lastSlot[slotId]=created.id}
        }
        renderCfAll();
      });
      return;
    }
    if(a==='sel'){
      const id=b.dataset.id||'';
      if(isSearch){
        if(isFb)VA.cfg.search.fallback=id;
        else{
          VA.cfg.search.provider=id||'auto';
          VA.cfg.search.mode=(!id||id==='auto')?'auto':'manual';
        }
      }else{
        const slObj=VA.cfg.slots[slotId]||(VA.cfg.slots[slotId]={mode:'auto',model:'auto',fallback:'',max_price:null});
        if(isFb){
          slObj.fallback=id;
        }else if(!id||id==='auto'){
          slObj.mode='auto';slObj.model='auto';
        }else{
          slObj.mode='manual';slObj.model=id;VA.lastSlot[slotId]=id;
        }
      }
      markVaDirty();
      close();hap();renderCfAll();
    }
  };
}

function openCatalogModelModal(modelObj,defType,onSaved){
  const d=$('#dlg');if(!d||d.classList.contains('on'))return;
  const isEdit=!!modelObj;
  const m=isEdit?Object.assign({},modelObj):{
    id:'',provider:defType==='stt'?'deepgram':(defType==='tts'?'openrouter':'openrouter'),
    type:defType||'stt',name:'',price_input:0,price_output:0,
    price_unit:defType==='image'?'per_image':(defType==='stt'?'per_min':(defType==='tts'?'1k_chars':(defType==='search'?'per_req':'1m_tokens'))),
    is_free:false,status:'active',source:'manual'
  };
  d.classList.remove('context');
  d.innerHTML=
    '<div class="dcard fb fin-dialog" role="dialog" aria-modal="true">'+
      '<div class="fb-h"><h4>'+(isEdit?'Цена и статус модели':'Новая модель в каталоге')+'</h4><button type="button" class="ib" data-cm="close" aria-label="Закрыть">'+ic('x',20)+'</button></div>'+
      (isEdit
        ?'<p class="hint" style="margin:6px 2px 6px"><code>'+esc(m.id)+'</code> · '+esc(m.provider)+' · '+esc(CF_TYPE_LBL[m.type]||m.type)+'</p>'+cfModalitiesHtml(m)
        :'<label class="um-lbl">ID модели</label><input id="cmId" value="'+esc(m.id)+'" placeholder="Например: deepgram:nova-3 или fish-audio/s3-pro" autocomplete="off" autocapitalize="off" spellcheck="false">'+
         '<div class="um-grid2">'+
           '<div><label class="um-lbl">Провайдер</label><select id="cmProv">'+CF_PROV_OPTS.map(p=>'<option value="'+p+'"'+(p===m.provider?' selected':'')+'>'+p+'</option>').join('')+'</select></div>'+
           '<div><label class="um-lbl">Тип</label><select id="cmType">'+Object.keys(CF_TYPE_LBL).map(t=>'<option value="'+t+'"'+(t===m.type?' selected':'')+'>'+CF_TYPE_LBL[t]+'</option>').join('')+'</select></div>'+
         '</div>')+
      '<label class="um-lbl">Название</label>'+
      '<input id="cmName" value="'+esc(m.name)+'" placeholder="Понятное название модели" maxlength="120" autocomplete="off">'+
      '<label class="fb-anon" style="margin:4px 2px 10px;font-size:13.5px;color:var(--muted)"><input type="checkbox" id="cmFree"'+(m.is_free?' checked':'')+'><span>Бесплатная модель</span></label>'+
      '<div id="cmPriceWrap"'+(m.is_free?' hidden':'')+'>'+
        '<label class="um-lbl">Единица стоимости</label>'+
        '<select id="cmUnit">'+Object.keys(CF_UNIT_LBL).map(u=>'<option value="'+u+'"'+(u===m.price_unit?' selected':'')+'>'+CF_UNIT_LBL[u]+'</option>').join('')+'</select>'+
        '<div class="um-grid2">'+
          '<div><label class="um-lbl">Цена (вход / ед., $)</label><input id="cmPin" type="number" inputmode="decimal" min="0" step="any" value="'+esc(cfFmtPriceNum(m.price_input))+'"></div>'+
          '<div><label class="um-lbl">Цена (выход, $)</label><input id="cmPout" type="number" inputmode="decimal" min="0" step="any" value="'+esc(cfFmtPriceNum(m.price_output))+'"></div>'+
        '</div>'+
      '</div>'+
      (isEdit
        ?'<label class="um-lbl">Статус</label><select id="cmStatus"><option value="active"'+(m.status!=='deprecated'?' selected':'')+'>Активна</option><option value="deprecated"'+(m.status==='deprecated'?' selected':'')+'>Устарела (deprecated)</option></select>'
        :'')+
      '<div class="ua-bal-acts" style="margin-top:12px">'+
        '<button type="button" class="btn pri" data-cm="save" style="'+(isEdit&&m.source==='manual'?'':'grid-column:1 / -1')+'">Сохранить</button>'+
        (isEdit&&m.source==='manual'?'<button type="button" class="btn dan" data-cm="del">Удалить</button>':'')+
      '</div>'+
    '</div>';
  d.classList.add('finance-dialog','on');
  if(typeof kbFix==='function')kbFix(true);
  const close=()=>{d.classList.remove('finance-dialog','on');d.innerHTML='';d.onclick=null;d.onchange=null;d.style.paddingBottom='';d.style.paddingTop='';d.style.alignItems='';popLayer(close)};
  pushLayer(close);
  d.onchange=e=>{
    if(e.target.id==='cmFree'){const w=$('#cmPriceWrap');if(w)w.hidden=!!e.target.checked}
    if(e.target.id==='cmType'){
      const t=e.target.value,u=$('#cmUnit');
      if(u)u.value=t==='image'?'per_image':(t==='stt'?'per_min':(t==='tts'?'1k_chars':(t==='search'?'per_req':'1m_tokens')));
    }
  };
  d.onclick=async e=>{
    if(e.target===d){close();return}
    const b=e.target.closest('[data-cm]');if(!b)return;
    const a=b.dataset.cm;
    if(a==='close'){close();return}
    if(a==='del'&&isEdit){
      const ok=await dialog({title:'Удалить модель из каталога?',text:'Модель «'+m.id+'» будет удалена из БД.',ok:'Удалить',danger:true});
      if(!ok)return;
      b.disabled=true;
      try{
        const j=await upApi('DELETE','/admin/catalog/models?id='+encodeURIComponent(m.id));
        if(Array.isArray(j.models))VA.models=j.models;
        close();hap('medium');toast('Модель удалена');renderCfAll();
      }catch(err){b.disabled=false;showError(err,{where:'cloud',title:'Не удалось удалить модель',noNav:true})}
      return;
    }
    if(a==='save'){
      const isFree=!!($('#cmFree')&&$('#cmFree').checked);
      const payload={
        name:($('#cmName')&&$('#cmName').value.trim())||'',
        is_free:isFree,
        price_unit:($('#cmUnit')&&$('#cmUnit').value)||m.price_unit,
        price_input:isFree?0:Math.max(0,parseFloat(String(($('#cmPin')&&$('#cmPin').value)||'0').replace(',','.'))||0),
        price_output:isFree?0:Math.max(0,parseFloat(String(($('#cmPout')&&$('#cmPout').value)||'0').replace(',','.'))||0)
      };
      if(isEdit){
        payload.id=m.id;
        payload.status=($('#cmStatus')&&$('#cmStatus').value)||m.status;
      }else{
        payload.id=($('#cmId')&&$('#cmId').value.trim())||'';
        payload.provider=($('#cmProv')&&$('#cmProv').value)||'openrouter';
        payload.type=($('#cmType')&&$('#cmType').value)||'stt';
        if(!payload.id){infoBox('Укажите ID модели','Введите идентификатор модели, например whisper-large-v3-turbo или deepgram:nova-3.');return}
      }
      b.disabled=true;b.textContent='Сохранение…';
      try{
        const j=isEdit
          ?await upApi('PUT','/admin/catalog/models?id='+encodeURIComponent(m.id),payload)
          :await upApi('POST','/admin/catalog/models',payload);
        if(Array.isArray(j.models))VA.models=j.models;
        close();hap('medium');toast(isEdit?'Модель обновлена':'Модель добавлена в каталог');
        if(typeof onSaved==='function')onSaved(j.item);
        else renderCfAll();
      }catch(err){b.disabled=false;b.textContent='Сохранить';showError(err,{where:'cloud',title:'Не удалось сохранить модель',noNav:true})}
    }
  };
}

async function syncCatalogAdmin(btn){
  if(!isAdmin||VA.syncing)return;
  VA.syncing=true;
  const syncIc=$('#catSyncBtn');
  if(syncIc)syncIc.classList.add('spin');
  if(btn){btn.disabled=true;btn.classList.add('spin')}
  renderCfAll();
  try{
    const j=await upApi('POST','/admin/catalog/sync',{});
    if(Array.isArray(j.models))VA.models=j.models;
    if(j.sync)VA.sync=j.sync;
    if(j.keys)VA.keys=j.keys;
    hap('medium');
    const c=(j.sync&&j.sync.counts)||{};
    toast('Каталог обновлён: '+(c.active||VA.models.length)+' активных');
  }catch(e){
    showError(e,{where:'cloud',title:'Не удалось обновить каталог моделей',noNav:true});
  }finally{
    VA.syncing=false;
    if(syncIc)syncIc.classList.remove('spin');
    renderCfAll();
  }
}

async function loadVoiceAdmin(silent,force){
  if(!isAdmin||VA.loading||VA.saving)return;
  if(VA.dirty&&!force)return;
  VA.loading=true;
  const rf=$('#voiceRefresh'),rf2=$('#voiceCfgRefresh'),rf3=$('#routingTextRefresh'),rf4=$('#imageCfgRefresh');
  if(rf)rf.classList.add('spin');
  if(rf2)rf2.classList.add('spin');
  if(rf3)rf3.classList.add('spin');
  if(rf4)rf4.classList.add('spin');
  if(!VA.cfg)renderCfAll();
  try{
    const j=await upApi('GET','/admin/coefficients');
    // Не перезаписываем локальные несохранённые правки пользователя, если они появились пока шёл запрос
    if(!VA.dirty||force){
      VA.cfg=j.config||null;
      VA.dirty=false;
    }
    VA.keys=j.keys||{};
    VA.models=Array.isArray(j.models)?j.models:[];
    VA.sync=j.sync||{last_sync_at:0,counts:{},providers:{}};
    if(VA.cfg&&VA.cfg.slots){
      Object.keys(VA.cfg.slots).forEach(k=>{
        const sl=VA.cfg.slots[k];
        if(sl&&sl.mode==='manual'&&sl.model&&sl.model!=='auto')VA.lastSlot[k]=sl.model;
      });
    }
    VA.loaded=true;
  }catch(e){
    if(!silent)toast('Не удалось загрузить коэффициенты');
  }finally{
    VA.loading=false;
    if(rf)rf.classList.remove('spin');
    if(rf2)rf2.classList.remove('spin');
    if(rf3)rf3.classList.remove('spin');
    if(rf4)rf4.classList.remove('spin');
    renderCfAll();
  }
}

async function saveVoiceAdmin(btn){
  if(!VA.cfg||VA.saving)return;
  VA.saving=true;
  const payload=JSON.parse(JSON.stringify(VA.cfg));
  payload.tier_multipliers=payload.tier_multipliers||{};
  document.querySelectorAll('#voicePageBody [data-cftier]').forEach(inp=>{
    const v=Number(inp.value);
    if(Number.isFinite(v)&&v>=0)payload.tier_multipliers[inp.dataset.cftier]=v;
  });
  payload.slots=payload.slots||{};
  document.querySelectorAll('#voicePageBody [data-cfmaxp],#routingTextBody [data-cfmaxp],#imageCfgBody [data-cfmaxp]').forEach(inp=>{
    const sid=inp.dataset.cfmaxp;
    const slObj=payload.slots[sid]||(payload.slots[sid]={mode:'auto',model:'auto',fallback:'',max_price:null});
    const raw=inp.value.trim();
    if(!raw){slObj.max_price=null}
    else{const n=Number(raw);slObj.max_price=(Number.isFinite(n)&&n>0)?Math.min(1000,n):null}
  });
  if($('#vaSttBase'))payload.voice.stt_base=Math.max(0,Math.round(Number($('#vaSttBase').value)||0));
  if($('#vaTtsBase'))payload.voice.tts_per_100=Math.max(0,Math.round(Number($('#vaTtsBase').value)||0));
  if($('#vaMult'))payload.voice.multiplier=Math.max(0,Number($('#vaMult').value)||0);
  if($('#vaVoiceId'))payload.voice.voice_id=$('#vaVoiceId').value.trim();
  if($('#cfImgBase'))payload.image_billing.base_credits=Math.max(0,Math.round(Number($('#cfImgBase').value)||0));
  if($('#cfImgMult'))payload.image_billing.multiplier=Math.max(0,Number($('#cfImgMult').value)||0);
  payload.image_edit_billing=payload.image_edit_billing||{base_credits:750,multiplier:1,pro_daily_limit:4,ultra_daily_limit:20};
  if($('#cfImgEditBase'))payload.image_edit_billing.base_credits=Math.max(0,Math.round(Number($('#cfImgEditBase').value)||0));
  if($('#cfImgEditMult'))payload.image_edit_billing.multiplier=Math.max(0,Number($('#cfImgEditMult').value)||0);
  if($('#cfImgEditLimPro'))payload.image_edit_billing.pro_daily_limit=Math.max(0,Math.min(1000,Math.round(Number($('#cfImgEditLimPro').value)||0)));
  if($('#cfImgEditLimUltra'))payload.image_edit_billing.ultra_daily_limit=Math.max(0,Math.min(1000,Math.round(Number($('#cfImgEditLimUltra').value)||0)));
  payload.decisions_billing=payload.decisions_billing||{base_credits:10,multiplier:1};
  if($('#cfDecBase'))payload.decisions_billing.base_credits=Math.max(0,Math.round(Number($('#cfDecBase').value)||0));
  if($('#cfDecMult'))payload.decisions_billing.multiplier=Math.max(0,Number($('#cfDecMult').value)||0);
  payload.search=payload.search||{};
  payload.search.mode=(!payload.search.provider||payload.search.provider==='auto')?'auto':'manual';
  if($('#cfSrBase'))payload.search.base_credits=Math.max(0,Math.round(Number($('#cfSrBase').value)||0));
  if($('#cfSrMult'))payload.search.multiplier=Math.max(0,Number($('#cfSrMult').value)||0);
  if($('#cfSrMax'))payload.search.max_results=Math.max(1,Math.min(15,Math.round(Number($('#cfSrMax').value)||6)));
  if($('#cfSrMaxTok'))payload.search.max_tokens=Math.max(400,Math.min(12000,Math.round(Number($('#cfSrMaxTok').value)||2400)));
  payload.guardrails=payload.guardrails||{enabled:false,max_chars:32000,blocked_patterns:''};
  if($('#cfGuardMax'))payload.guardrails.max_chars=Math.max(2000,Math.min(200000,Math.round(Number($('#cfGuardMax').value)||32000)));
  if($('#cfGuardPat'))payload.guardrails.blocked_patterns=$('#cfGuardPat').value.trim();
  const btns=[$('#voiceSave'),$('#voiceCfgSave'),$('#routingTextSave'),$('#imageCfgSave')].filter(Boolean);
  if(btn&&btns.indexOf(btn)<0)btns.push(btn);
  btns.forEach(b=>{b.disabled=true;b.textContent='Сохранение…'});
  try{
    const j=await upApi('PUT','/admin/coefficients',payload);
    VA.cfg=j.config||payload;
    VA.keys=j.keys||VA.keys;
    VA.dirty=false;
    VA.loaded=true;
    if(typeof serverVoice==='object'&&serverVoice&&VA.cfg.voice){
      const vc=VA.cfg.voice;
      serverVoice.enabled=vc.enabled;
      serverVoice.stt=vc.enabled&&(VA.keys.deepgram||VA.keys.groq||VA.keys.openrouter);
      serverVoice.tts=vc.enabled&&(VA.keys.deepgram||VA.keys.openrouter);
      serverVoice.tts_speed=vc.tts_speed!=null?vc.tts_speed:1.15;
      serverVoice.stt_credits=vc.multiplier&&vc.stt_base?Math.max(1,Math.round(vc.stt_base*vc.multiplier)):0;
      serverVoice.tts_per_100_credits=vc.multiplier&&vc.tts_per_100?Math.max(1,Math.round(vc.tts_per_100*vc.multiplier)):0;
    }
    hap('medium');
    toast('Сохранено');
    renderCfAll();
  }catch(e){
    toast('Ошибка сохранения: '+(e&&e.message?e.message:'сбой'));
  }finally{
    VA.saving=false;
    btns.forEach(b=>{b.disabled=false;b.textContent='Сохранить'});
  }
}

function openVoicePage(){
  if(!isAdmin)return;
  const pg=$('#voicePage');if(!pg)return;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeVoicePage);
  }
  try{renderVoiceAdmin()}catch(e){console.error(e)}
  if(!VA.loaded)loadVoiceAdmin(false,false);
}
function closeVoicePage(){
  const pg=$('#voicePage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeVoicePage);
}
function openRoutingTextPage(){
  if(!isAdmin)return;
  const pg=$('#routingTextPage');if(!pg)return;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeRoutingTextPage);
  }
  try{renderRoutingTextPage()}catch(e){console.error(e)}
  if(!VA.loaded)loadVoiceAdmin(false,false);
}
function closeRoutingTextPage(){
  const pg=$('#routingTextPage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeRoutingTextPage);
}
function openImageCfgPage(){
  if(!isAdmin)return;
  const pg=$('#imageCfgPage');if(!pg)return;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeImageCfgPage);
  }
  try{renderImageCfgPage()}catch(e){console.error(e)}
  if(!VA.loaded)loadVoiceAdmin(false,false);
}
function closeImageCfgPage(){
  const pg=$('#imageCfgPage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeImageCfgPage);
}
function openVoiceCfgPage(){
  if(!isAdmin)return;
  const pg=$('#voiceCfgPage');if(!pg)return;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeVoiceCfgPage);
  }
  try{renderVoiceCfgPage()}catch(e){console.error(e)}
  if(!VA.loaded)loadVoiceAdmin(false,false);
}
function closeVoiceCfgPage(){
  const pg=$('#voiceCfgPage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeVoiceCfgPage);
}
function openCatalogPage(){
  if(!isAdmin)return;
  const pg=$('#catalogPage');if(!pg)return;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeCatalogPage);
  }
  try{renderCatalogPage()}catch(e){console.error(e)}
  if(!VA.loaded)loadVoiceAdmin(false,false);
}
function closeCatalogPage(){
  const pg=$('#catalogPage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeCatalogPage);
}

const _vBack=$('#voiceBack');
if(_vBack){_vBack.innerHTML=ic('back',24);_vBack.addEventListener('click',closeVoicePage)}
const _vRef=$('#voiceRefresh');
if(_vRef){_vRef.innerHTML=ic('refresh',20);_vRef.addEventListener('click',()=>{hap();loadVoiceAdmin(false,true)})}
const _vSave=$('#voiceSave');
if(_vSave){_vSave.addEventListener('click',()=>{hap();saveVoiceAdmin(_vSave)})}

const _rtBack=$('#routingTextBack');
if(_rtBack){_rtBack.innerHTML=ic('back',24);_rtBack.addEventListener('click',closeRoutingTextPage)}
const _rtRef=$('#routingTextRefresh');
if(_rtRef){_rtRef.innerHTML=ic('refresh',20);_rtRef.addEventListener('click',()=>{hap();loadVoiceAdmin(false,true)})}
const _rtSave=$('#routingTextSave');
if(_rtSave){_rtSave.addEventListener('click',()=>{hap();saveVoiceAdmin(_rtSave)})}

const _icBack=$('#imageCfgBack');
if(_icBack){_icBack.innerHTML=ic('back',24);_icBack.addEventListener('click',closeImageCfgPage)}
const _icRef=$('#imageCfgRefresh');
if(_icRef){_icRef.innerHTML=ic('refresh',20);_icRef.addEventListener('click',()=>{hap();loadVoiceAdmin(false,true)})}
const _icSave=$('#imageCfgSave');
if(_icSave){_icSave.addEventListener('click',()=>{hap();saveVoiceAdmin(_icSave)})}

const _vcBack=$('#voiceCfgBack');
if(_vcBack){_vcBack.innerHTML=ic('back',24);_vcBack.addEventListener('click',closeVoiceCfgPage)}
const _vcRef=$('#voiceCfgRefresh');
if(_vcRef){_vcRef.innerHTML=ic('refresh',20);_vcRef.addEventListener('click',()=>{hap();loadVoiceAdmin(false,true)})}
const _vcSave=$('#voiceCfgSave');
if(_vcSave){_vcSave.addEventListener('click',()=>{hap();saveVoiceAdmin(_vcSave)})}

const _cBack=$('#catBack');
if(_cBack){_cBack.innerHTML=ic('back',24);_cBack.addEventListener('click',closeCatalogPage)}
const _cSync=$('#catSyncBtn');
if(_cSync){_cSync.innerHTML=ic('refresh',20);_cSync.addEventListener('click',()=>{hap();syncCatalogAdmin(_cSync)})}
const _cAdd=$('#catAddBtn');
if(_cAdd){_cAdd.addEventListener('click',()=>{hap();openCatalogModelModal(null,VA.catType!=='all'?VA.catType:'text')})}

function handleCfClick(e){
  const cf=e.target.closest('[data-cf]');
  if(cf&&VA.cfg){
    const act=cf.dataset.cf;
    if(act==='openroutingtext'){hap();openRoutingTextPage();return}
    if(act==='openimagecfg'){hap();openImageCfgPage();return}
    if(act==='openvoicecfg'){hap();openVoiceCfgPage();return}
    if(act==='opencatalog'){hap();openCatalogPage();return}
    if(act==='sync'){hap();syncCatalogAdmin(cf);return}
    if(act==='classmode'){
      VA.cfg.routing=VA.cfg.routing||{};
      VA.cfg.routing.classifier_mode=cf.dataset.v==='local'?'local':'hybrid';
      markVaDirty();hap();renderCfAll();return;
    }
    if(act==='freefbtog'){
      VA.cfg.routing=VA.cfg.routing||{};
      VA.cfg.routing.allow_free_fallback=VA.cfg.routing.allow_free_fallback===false;
      markVaDirty();hap();renderCfAll();return;
    }
    if(act==='guardtog'){
      VA.cfg.guardrails=VA.cfg.guardrails||{enabled:false,max_chars:32000,blocked_patterns:''};
      VA.cfg.guardrails.enabled=!VA.cfg.guardrails.enabled;
      markVaDirty();hap();renderCfAll();return;
    }
    if(act==='slotauto'){
      const sid=cf.dataset.slot;
      const slObj=VA.cfg.slots[sid]||(VA.cfg.slots[sid]={mode:'auto',model:'auto',fallback:'',max_price:null});
      if(slObj.mode==='auto'||slObj.model==='auto'){
        const def=CF_SLOTS.find(x=>x.id===sid);
        const pick=VA.lastSlot[sid]||slObj.fallback||((VA.models||[]).find(m=>def&&def.types.indexOf(m.type)>=0&&m.status!=='deprecated')||{}).id||'';
        if(pick){slObj.mode='manual';slObj.model=pick;VA.lastSlot[sid]=pick;markVaDirty();hap();renderCfAll()}
        else{openModelPickerModal(sid,'model')}
      }else{
        VA.lastSlot[sid]=slObj.model;
        slObj.mode='auto';slObj.model='auto';
        markVaDirty();hap();renderCfAll();
      }
      return;
    }
    if(act==='pick'){hap();openModelPickerModal(cf.dataset.slot,'model');return}
    if(act==='pickfb'){hap();openModelPickerModal(cf.dataset.slot,'fallback');return}
    if(act==='searchtog'){VA.cfg.search.enabled=!VA.cfg.search.enabled;markVaDirty();hap();renderCfAll();return}
    if(act==='cattype'){VA.catType=cf.dataset.t||'all';VA.catShowAll=false;hap();renderCatalogPage();return}
    if(act==='catmore'){VA.catShowAll=true;hap();renderCatalogPage();return}
    if(act==='addmodel'){hap();openCatalogModelModal(null,cf.dataset.type||'stt');return}
    if(act==='editmodel'){
      const m=(VA.models||[]).find(x=>x.id===cf.dataset.mid);
      if(m){hap();openCatalogModelModal(m)}
      return;
    }
  }
  const b=e.target.closest('[data-va]');if(!b)return;
  const a=b.dataset.va;
  if(a==='tog'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.enabled=!VA.cfg.voice.enabled;markVaDirty();hap();renderCfAll()}}
  else if(a==='mult'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.multiplier=Number(b.dataset.v)||0;markVaDirty();hap();renderCfAll()}}
  else if(a==='speed'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.tts_speed=Number(b.dataset.v)||1.15;markVaDirty();hap();renderCfAll()}}
  else if(a==='dgv'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.dg_voice=b.dataset.v||VA_DEF_DG_VOICE;markVaDirty();hap();renderCfAll()}}
  else if(a==='fishv'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.voice_id=b.dataset.v||VA_DEF_VOICE;markVaDirty();hap();renderCfAll()}}
  else if(a==='defvoice'){if(VA.cfg&&VA.cfg.voice){VA.cfg.voice.voice_id=VA_DEF_VOICE;markVaDirty();hap();renderCfAll()}}
  else if(a==='save'){hap();saveVoiceAdmin(b)}
}
['#voicePageBody','#routingTextBody','#imageCfgBody','#voiceCfgBody','#catBody'].forEach(sel=>{
  const el=$(sel);
  if(el)el.addEventListener('click',handleCfClick);
});

function buildUpd(){
  if(UP.built)return;UP.built=true;
  $('#updBody').innerHTML=
   '<h3>Монетизация</h3><button class="manbtn" data-u="openfinpage"><span>Финансы</span><span class="chev" id="finUpdChev"></span></button>'+
   '<h3>Коэффициенты</h3><button class="manbtn" data-u="openvoicepage"><span>Коэффициенты и модели</span><span class="mright"><span class="th-acc-cur" id="vaUpdCur"></span><span class="chev" id="vaUpdChev"></span></span></button>'+
   '<h3>Пользователи</h3><button class="manbtn" data-u="openfbpage"><span>Пользователи</span><span class="mright"><span class="fb-badge" id="fbBadge" hidden></span><span class="chev" id="fbUpdChev"></span></span></button>'+
   '<h3>Обновления</h3><button class="manbtn" data-u="openrelpage"><span>Обновления</span><span class="chev" id="relUpdChev"></span></button>'+
   '<h3>Оформление</h3>'+
   '<div class="pv th-acc'+(thAccOpen?' open':'')+'" id="thAcc">'+
     '<button class="pvh" data-u="thtog" aria-expanded="'+thAccOpen+'" aria-controls="thPanel">'+
       '<span class="th-acc-t">Сезонное оформление</span>'+
       '<span class="th-acc-cur" id="thAccCur">Обычное</span>'+
       '<span class="chev">'+ic('chev',18)+'</span>'+
     '</button>'+
     '<div class="pvw'+(thAccOpen?' on':'')+'" id="thPanel"'+(thAccOpen?'':' inert aria-hidden="true"')+'><div class="pvx">'+
       '<div class="th-acc-bar"><span class="th-acc-cnt" id="thAccCnt">Загрузка…</span><button class="btn sm" id="uThRefresh" data-u="thref" style="display:inline-flex;align-items:center;gap:6px">'+ic('refresh',14)+'<span>Обновить</span></button></div>'+
       '<div id="uThemes"></div>'+
     '</div></div>'+
   '</div>'+
   '<button type="button" class="upd-logs-link" data-u="opentracepage">Логи</button>';
  const fc=$('#fbUpdChev');if(fc)fc.innerHTML=ic('next',18);
  const fnc=$('#finUpdChev');if(fnc)fnc.innerHTML=ic('next',18);
  const vac=$('#vaUpdChev');if(vac)vac.innerHTML=ic('next',18);
  const rlc=$('#relUpdChev');if(rlc)rlc.innerHTML=ic('next',18);
  syncFbBadges();renderThemesAdmin();syncVoiceUpdBadge();
}
function openUpd(){
  if(!isAdmin||$('#upd').classList.contains('open'))return;
  buildUpd();
  syncNotifySw();$('#upd').classList.add('open');pushLayer(closeUpd);
  if(!FB.loaded||Date.now()-(FB.ts||0)>30000)fbLoad(true);
  if(!TH.loaded||Date.now()-TH.ts>60000)loadThemesAdmin(false,true);
  if(!VA.loaded)loadVoiceAdmin(true);
}
function closeUpd(){
  if(!$('#upd').classList.contains('open'))return;
  $('#upd').classList.remove('open');popLayer(closeUpd);
}
$('#updBack').innerHTML=ic('back',24);
$('#updBack').addEventListener('click',closeUpd);
$('#updBody').addEventListener('click',async e=>{
  const b=e.target.closest('[data-u]');if(!b)return;
  const a=b.dataset.u;
  if(a==='openfbpage')openFbPage();
  else if(a==='openfinpage')openFinPage();
  else if(a==='openvoicepage')openVoicePage();
  else if(a==='opentracepage')openTracePage();
  else if(a==='openrelpage')openRelPage('cast');
  else if(a==='thtog')toggleThemesAcc();
  else if(a==='thref'){hap();loadThemesAdmin(true,false)}
  else if(a==='thset'){setSeasonalThemeAdmin(b.dataset.file||'',b)}
});

/* ---------- Отдельная страница «Обновления» (#relPage: Рассылка + Патчи GitHub) ---------- */
const REL={built:false,tab:'cast'};
const PT={items:[],configured:false,repo:'',branch:'main',loaded:false,loading:false,ts:0,preview:null,previewRaw:'',busy:false};
const PATCH_SAMPLE=JSON.stringify({
  message:'fix: пример патча',
  bumpCache:true,
  ops:[
    {
      file:'js/core.js',
      action:'replace',
      find:'const FRAME_MS=12;',
      replace:'const FRAME_MS=12;'
    }
  ]
},null,2);

function buildRelPage(){
  if(REL.built)return;REL.built=true;
  const cast=$('#relCastPane'),patch=$('#relPatchPane');
  if(cast){
    cast.innerHTML=
      '<h3>Новое уведомление</h3><div class="gb">'+
      '<button class="attach-btn" data-u="attach">'+ic('plus',18)+'<span>Фото или видео</span><small>до 10</small></button>'+
      '<div class="atts" id="uAtts"></div>'+
      '<label>Заголовок</label><div id="uTitle" class="ce-ed ce-ed-title" contenteditable="true" role="textbox" aria-label="Заголовок" data-placeholder="🚀 Вышло новое обновление!" spellcheck="true"></div>'+
      '<label>Текст</label>'+
      '<div class="ce-ed-wrap">'+
        '<div id="uText" class="ce-ed ce-ed-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Текст" data-placeholder="Версия 1.5&#10;&#10;Что нового:&#10;• Добавлена новая функция&#10;• Улучшена скорость работы&#10;• Исправлены ошибки&#10;&#10;Спасибо, что пользуетесь нашим ботом! ❤️" spellcheck="true"></div>'+
        '<div class="ce-ed-acts">'+
          '<button type="button" class="ce-fab" data-fmt="code" aria-label="Код" title="Код"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg></button>'+
          '<button type="button" class="ce-fab" data-fmt="link" aria-label="Вставить ссылку" title="Ссылка"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg></button>'+
          '<button type="button" class="ce-fab" id="uCeBtn" data-ce="toggle" aria-expanded="false" aria-controls="uCePanel" aria-label="Эмодзи"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M8.5 14.5a4.2 4.2 0 0 0 7 0"/><circle cx="9" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="15" cy="10" r="1" fill="currentColor" stroke="none"/></svg></button>'+
        '</div>'+
      '</div>'+
      '<div class="u-meta" id="uMeta"></div>'+
      '<p class="hint" style="margin:6px 0 0">Выделите текст для жирного, курсива или подчёркивания · в углу: код, ссылка и эмодзи</p></div>'+
      '<h3>Предпросмотр</h3><div id="uPrev"></div>'+
      '<p class="hint" id="uCount"></p>'+
      '<div class="btns one"><button class="btn" data-u="test">Тест себе</button><button class="btn pri" data-u="send">Разослать всем</button></div>'+
      '<div id="uProg" style="margin-top:14px"></div>'+
      '<div class="uh-row"><h3>История рассылок</h3><button class="btn dan sm" id="uHistClear" data-u="bclear" hidden>Очистить</button></div><div id="uHist"></div>';
    const te=$('#uText');
    if(te&&typeof MutationObserver==='function'&&!te._ceFmtObs){
      _edLastMarkup=upGetText();
      const obs=new MutationObserver(()=>{
        if(_edMutating||_edMutRaf)return;
        _edMutRaf=requestAnimationFrame(()=>{
          _edMutRaf=0;
          if(_edMutating)return;
          const cur=upGetText();
          if(cur!==_edLastMarkup){
            _edLastMarkup=cur;
            edCleanEmpty(te);
            UP.token=null;
            upPrev();
            upSaveDraftDebounced();
          }
        });
      });
      obs.observe(te,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['style']});
      te._ceFmtObs=obs;
    }
  }
  const relHost=$('#relPage');
  if(relHost&&!$('#uCeCaret')){
    const caret=document.createElement('div');
    caret.id='uCeCaret';caret.className='ce-fake-caret';caret.hidden=true;
    relHost.appendChild(caret);
  }
  if(relHost&&!$('#uCePanel')){
    const panel=document.createElement('div');
    panel.id='uCePanel';panel.className='ce-panel';panel.hidden=true;
    panel.innerHTML=
      '<div class="ce-bar">'+
        '<input type="search" id="uCeSearch" class="ce-search" placeholder="Поиск" autocomplete="off">'+
        '<button type="button" class="ce-ref-btn" id="uCeRef" data-ce="import" aria-label="Обновить" title="Обновить">'+ic('refresh',16)+'</button>'+
      '</div>'+
      '<div class="ce-err" id="uCeErr" hidden></div>'+
      '<div class="ce-grid" id="uCeGrid"></div>';
    relHost.appendChild(panel);
  }
  if(patch){
    patch.innerHTML=
      '<h3>Базовый промпт</h3><div class="gb"><label>Для всех пользователей</label>'+
      '<textarea rows="4" id="adminSys" placeholder="Пусто — без базового промпта"></textarea>'+
      '<p class="hint" style="margin:6px 0 0">Применяется ко всем пользователям и скрыт от них.</p>'+
      '<div class="btns one"><button class="btn pri" data-u="syssave">Сохранить</button><button class="btn" data-u="sysreset">Восстановить</button></div></div>'+
      '<div class="uh-row"><h3>Патчи GitHub</h3><button class="btn sm" id="ptRefresh" data-pt="refresh" style="display:inline-flex;align-items:center;gap:6px">'+ic('refresh',14)+'<span>Статус</span></button></div>'+
      '<div class="gb">'+
        '<div id="ptStatus"></div>'+
        '<div class="pt-tools"><label style="margin:0">JSON-патч</label><div style="display:flex;gap:6px"><button class="btn sm" data-pt="sample">Пример</button><button class="btn sm" data-pt="clear">Очистить</button></div></div>'+
        '<textarea rows="9" id="patchInput" class="pt-ta" placeholder=\'{"message":"fix: ...","bumpCache":true,"ops":[...]}\' autocomplete="off" autocapitalize="off" spellcheck="false"></textarea>'+
        '<p class="hint" style="margin:6px 0 0">Перед коммитом проверяется синтаксис JS/CSS/SVG/HTML, уникальность якорей и автосброс кэша <code>?v=</code> в <code>index.html</code>.</p>'+
        '<div class="btns one"><button class="btn" id="ptCheckBtn" data-pt="preview">Проверить</button><button class="btn pri" id="ptApplyBtn" data-pt="apply" disabled>Применить</button></div>'+
        '<div id="patchPrev" class="pt-prev"></div>'+
      '</div>'+
      '<h3>История патчей</h3><div id="patchHist"></div>';
  }
  upPrev();upProgress();upHist();upCount();renderRelTabs();renderPatchUi();ceRenderPanel();
}
function renderRelTabs(){
  const tabsEl=$('#relTabs'),cast=$('#relCastPane'),patch=$('#relPatchPane');
  if(!tabsEl)return;
  if(!tabsEl.firstChild){
    tabsEl.innerHTML=
      '<button class="fb-tab" data-rel="tab" data-tab="cast"><span>Рассылка</span></button>'+
      '<button class="fb-tab" data-rel="tab" data-tab="patch"><span>Патчи</span></button>';
  }
  tabsEl.querySelectorAll('[data-rel="tab"]').forEach(b=>b.classList.toggle('on',b.dataset.tab===REL.tab));
  if(cast)cast.hidden=REL.tab!=='cast';
  if(patch)patch.hidden=REL.tab!=='patch';
}
function renderPatchUi(){
  const stEl=$('#ptStatus'),prevEl=$('#patchPrev'),histEl=$('#patchHist'),applyBtn=$('#ptApplyBtn');
  if(stEl){
    const repoLbl=(PT.repo||TH_DEF_REPO)+' · '+(PT.branch||TH_DEF_BRANCH);
    const ok=PT.configured;
    stEl.innerHTML='<div class="pt-st"><div class="pt-st-l"><span class="pt-dot'+(ok?' ok':'')+'"></span><div style="min-width:0"><b>'+esc(repoLbl)+'</b><small>'+(PT.loading&&!PT.loaded?'Проверка подключения…':ok?'Токен GitHub подключён · автокоммит активен':(PT.loaded&&!PT.branch?'Задайте переменную GITHUB_BRANCH в Cloudflare Worker':'Добавьте секрет GITHUB_TOKEN в Cloudflare Worker для применения'))+'</small></div></div></div>';
  }
  const curRaw=$('#patchInput')?$('#patchInput').value.trim():'';
  const canApply=!!(PT.preview&&PT.preview.ok&&curRaw&&curRaw===PT.previewRaw&&!PT.busy);
  if(applyBtn)applyBtn.disabled=!canApply;

  if(prevEl){
    const pr=PT.preview;
    if(!pr){
      prevEl.innerHTML='';
    }else if(!pr.ok){
      const errs=(pr.errors||['Ошибка проверки патча']).map(x=>'<li>'+esc(x)+'</li>').join('');
      prevEl.innerHTML='<div class="pt-err-banner"><b>Проверка не пройдена</b><ul class="pt-errs">'+errs+'</ul></div>';
    }else{
      const tagMap={create:['add','Создан'],overwrite:['mod','Заменён'],replace:['mod','Изменён'],modify:['mod','Изменён'],delete:['del','Удалён'],cache:['cache','Кэш ?v=']};
      const filesHtml=(pr.files||[]).map(f=>{
        const tgInfo=tagMap[f.action]||['mod','Изменён'];
        const warnHtml=(f.warnings&&f.warnings.length)?'<div class="ul sub" style="color:#f5b942">'+f.warnings.map(esc).join(' · ')+'</div>':'';
        const diffHtml=f.diff?'<details class="pt-diff"><summary>Показать изменения</summary><pre>'+esc(f.diff)+'</pre></details>':'';
        return '<div class="pt-f"><div class="pt-fh"><b>'+esc(f.path)+'</b><span class="pt-tag '+tgInfo[0]+'">'+tgInfo[1]+'</span></div>'+
          '<div class="pt-fmeta"><span class="padd">+'+(f.added||0)+'</span><span class="pdel">−'+(f.removed||0)+'</span><span>'+esc(f.note||'')+'</span></div>'+
          warnHtml+diffHtml+'</div>';
      }).join('');
      prevEl.innerHTML='<div class="pt-ok-banner"><b>Проверка пройдена · '+esc(pr.message||'Патч готов')+'</b><br>Файлов к коммиту: '+(pr.files||[]).length+'</div><div class="pt-flist">'+filesHtml+'</div>';
    }
  }

  if(histEl){
    if(PT.loading&&!PT.loaded){
      setSkel(histEl,[74,74]);
    }else if(!PT.items.length){
      setHtml(histEl,'<div class="hint">Применённых патчей пока нет.</div>');
    }else{
      const lbl={applied:'Применён',reverted:'Откачен',revert:'Откат'};
      setHtml(histEl,PT.items.map((x,idx)=>{
        let files=[];try{files=JSON.parse(x.files||'[]')}catch(_){}
        const d=x.created_at?new Date(x.created_at).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
        const sha=x.commit_sha?'<span class="pt-sha">'+esc(String(x.commit_sha).slice(0,7))+'</span>':'';
        const canRev=idx===0&&x.status==='applied'&&x.parent_sha&&PT.configured;
        const revBtn=canRev?'<div class="btns"><button class="btn dan sm" data-pt="revert" data-id="'+esc(x.id)+'">Откатить коммит</button></div>':'';
        return '<div class="uc"><div class="uh"><b>'+esc(x.message||'Патч')+'</b>'+sha+'</div>'+
          '<div class="ul sub">'+esc(d)+' · '+(lbl[x.status]||x.status)+(files.length?' · '+esc(files.join(', ')):'')+'</div>'+revBtn+'</div>';
      }).join(''));
    }
  }
}
async function loadPatches(silent){
  if(PT.inflight)return PT.inflight;
  const run=(async()=>{
    PT.loading=true;
    const rb=$('#ptRefresh');if(rb)rb.classList.add('spin');
    if(!PT.loaded)renderPatchUi();
    try{
      const j=await upApi('GET','/admin/patches');
      PT.configured=!!j.configured;
      PT.repo=j.repo||'';
      PT.branch=j.branch||'main';
      PT.items=Array.isArray(j.items)?j.items:[];
      PT.loaded=true;PT.ts=Date.now();
    }catch(e){
      if(!silent)showError(e,{where:'cloud',title:'Не удалось загрузить статус патчера',noNav:true});
    }finally{
      PT.loading=false;PT.inflight=null;
      if(rb)rb.classList.remove('spin');
      renderPatchUi();
    }
  })();
  PT.inflight=run;
  return run;
}
async function runPatchPreview(){
  const ta=$('#patchInput'),raw=ta?ta.value.trim():'';
  if(!raw){infoBox('Вставьте патч','Вставьте JSON-патч в поле выше, затем нажмите «Проверить».');return}
  PT.busy=true;PT.preview=null;renderPatchUi();
  const cb=$('#ptCheckBtn');if(cb){cb.disabled=true;cb.textContent='Проверка…'}
  try{
    const j=await upApi('POST','/admin/patches/preview',{patch:raw});
    PT.preview=j;PT.previewRaw=raw;
    if(j.ok)hap('light');
  }catch(e){
    const d=e&&e.data;
    if(d&&Array.isArray(d.errors)){PT.preview={ok:false,errors:d.errors};PT.previewRaw=raw}
    else showError(e,{where:'cloud',title:'Не удалось проверить патч',noNav:true});
  }finally{
    PT.busy=false;
    if(cb){cb.disabled=false;cb.textContent='Проверить'}
    renderPatchUi();
  }
}
async function runPatchApply(){
  const ta=$('#patchInput'),raw=ta?ta.value.trim():'';
  if(!PT.preview||!PT.preview.ok||raw!==PT.previewRaw){
    infoBox('Сначала проверьте патч','Нажмите «Проверить», чтобы убедиться, что патч проходит валидацию.');return;
  }
  if(!PT.configured){
    infoBox('Нужен GITHUB_TOKEN','Добавьте секрет GITHUB_TOKEN (Personal Access Token с правом Contents: Read & Write для репозитория) в настройках Cloudflare Worker → Variables and Secrets.');return;
  }
  const fcnt=(PT.preview.files||[]).length;
  const ok=await dialog({
    title:'Применить патч на GitHub?',
    text:'Будет создан 1 атомарный коммит («'+(PT.preview.message||'Патч')+'», файлов: '+fcnt+') в ветку '+(PT.branch||'main')+'. Откатить можно в 1 нажатие.',
    ok:'Применить'
  });
  if(!ok)return;
  PT.busy=true;renderPatchUi();
  const ab=$('#ptApplyBtn');if(ab){ab.disabled=true;ab.textContent='Коммит…'}
  try{
    const j=await upApi('POST','/admin/patches/apply',{patch:raw});
    PT.preview=null;PT.previewRaw='';
    if(ta)ta.value='';
    hap('medium');
    toast('Патч применён ('+String(j.commit_sha||'').slice(0,7)+')');
    await loadPatches(true);
    if(j.themes_touched)loadThemesAdmin(true,true);
  }catch(e){
    const d=e&&e.data;
    if(d&&Array.isArray(d.errors)){PT.preview={ok:false,errors:d.errors};renderPatchUi()}
    else showError(e,{where:'cloud',title:'Не удалось применить патч',noNav:true});
  }finally{
    PT.busy=false;
    if(ab)ab.textContent='Применить';
    renderPatchUi();
  }
}
async function runPatchRevert(id,btn){
  const ok=await dialog({
    title:'Откатить патч?',
    text:'На GitHub будет создан новый коммит, который вернёт файлы к состоянию до этого патча.',
    ok:'Откатить',danger:true
  });
  if(!ok)return;
  if(btn)btn.disabled=true;
  try{
    const j=await upApi('POST','/admin/patches/revert',{id:id});
    hap('medium');
    toast('Откат выполнен ('+String(j.commit_sha||'').slice(0,7)+')');
    await loadPatches(true);
    loadThemesAdmin(true,true);
  }catch(e){
    if(btn)btn.disabled=false;
    showError(e,{where:'cloud',title:'Не удалось откатить патч',noNav:true});
  }
}
function openRelPage(tab){
  if(!isAdmin)return;
  if(tab==='cast'||tab==='patch')REL.tab=tab;
  buildRelPage();
  const as=$('#adminSys');if(as)as.value=remoteSystem!==null?remoteSystem:DEFAULT_SYSTEM;
  renderRelTabs();
  if(!$('#relPage').classList.contains('open')){
    $('#relPage').classList.add('open');pushLayer(closeRelPage);
  }
  if(!UP.ts||Date.now()-UP.ts>30000)upLoad(true);
  if(!CE.loaded&&!CE.loading)ceLoad(true);
  upRestoreDraft();
  if(REL.tab==='patch'&&(!PT.loaded||Date.now()-PT.ts>30000))loadPatches(true);
}
function closeRelPage(){
  ceClose();
  if(!$('#relPage').classList.contains('open'))return;
  $('#relPage').classList.remove('open');popLayer(closeRelPage);
}
$('#relBack').innerHTML=ic('back',24);
$('#relBack').addEventListener('click',closeRelPage);
$('#upFile').addEventListener('change',e=>{
  const list=Array.prototype.slice.call(e.target.files||[]);e.target.value='';
  if(list.length)upAdd(list);
});
/* Вставка форматированного текста: HTML из буфера (ссылки, жирный, курсив, код, tg-emoji) → мини-разметка */
function htmlToMd(html){
  const doc=new DOMParser().parseFromString(html,'text/html');
  const wrap=(t,m)=>{const r=t.match(/^(\s*)([\s\S]*?)(\s*)$/);return r[2]?r[1]+m+r[2]+m+r[3]:t};
  const walk=n=>{
    if(n.nodeType===3)return n.nodeValue.replace(/\s+/g,' ');
    if(n.nodeType!==1)return '';
    const tag=n.tagName.toLowerCase();
    if(tag==='script'||tag==='style'||tag==='head'||tag==='meta')return '';
    if(tag==='br')return '\n';
    if(tag==='tg-emoji'){
      const eid=(n.getAttribute('emoji-id')||'').trim();
      const alt=(n.textContent||'').trim()||'⭐';
      if(/^-?\d{1,30}$/.test(eid))return '{{'+alt+'|'+eid+'}}';
      return alt;
    }
    let t=Array.prototype.map.call(n.childNodes,walk).join('');
    const st=(n.getAttribute&&n.getAttribute('style'))||'';
    const bold=tag==='b'||tag==='strong'||/^h[1-6]$/.test(tag)||/font-weight:\s*(bold|[6-9]00)/i.test(st);
    const ital=tag==='i'||tag==='em'||/font-style:\s*italic/i.test(st);
    const under=(tag==='u'||tag==='ins'||/text-decoration(?:-line)?:\s*[^;]*\bunderline\b/i.test(st))&&!/text-decoration(?:-line)?:\s*none\b/i.test(st);
    if(tag==='a'){
      const href=(n.getAttribute('href')||'').trim();
      const label=t.replace(/\s+/g,' ').replace(/[\[\]]/g,'').trim();
      if(/^https?:\/\//i.test(href)&&label)t=' '.repeat(/^\s/.test(t)?1:0)+'['+label+']('+href.replace(/\s/g,'%20').replace(/\)/g,'%29')+')'+' '.repeat(/\s$/.test(t)?1:0);
      return t;
    }
    if(tag==='code'||tag==='kbd'||tag==='tt'){const c=t.trim();return c&&c.indexOf('`')<0?'`'+c+'`':t}
    if(under)t=wrap(t,'__');
    if(ital)t=wrap(t,'*');
    if(bold&&!/font-weight:\s*(normal|400)/i.test(st))t=wrap(t,'**');
    if(tag==='li')return '• '+t.trim()+'\n';
    if(tag==='p'||/^h[1-6]$/.test(tag))return t.trim()+'\n\n';
    if(tag==='div'||tag==='tr'||tag==='ul'||tag==='ol'||tag==='blockquote')return t.replace(/^\s+|\s+$/g,'')+'\n';
    return t;
  };
  return walk(doc.body).replace(/[ \t]*\n[ \t]*/g,'\n').replace(/\n{3,}/g,'\n\n').replace(/\*\*\*\*/g,'').trim();
}
function edGetSelMarkup(el){
  const r=edRestoreRange(el);
  if(!r||r.collapsed)return '';
  const frag=r.cloneContents();
  return edToMarkup(frag);
}
function edMarkupToClipHtml(markup){
  const s=String(markup||'');
  const re=new RegExp(CE_TOKEN_RE.source,'g');
  let out='',last=0,m;
  while((m=re.exec(s))!==null){
    if(m.index>last)out+=esc(s.slice(last,m.index)).replace(/\n/g,'<br>');
    const info=ceNormMatch(m);
    out+='<tg-emoji emoji-id="'+esc(info.id)+'">'+esc(info.emoji)+'</tg-emoji>';
    last=m.index+m[0].length;
  }
  if(last<s.length)out+=esc(s.slice(last)).replace(/\n/g,'<br>');
  return out;
}
function edHandleCopy(e,isCut){
  const target=e.target;
  const ti=$('#uTitle'),te=$('#uText');
  const el=(ti&&ti.contains(target))?ti:(te&&te.contains(target))?te:null;
  if(!el||!e.clipboardData)return;
  const sel=window.getSelection();
  if(!sel||!sel.rangeCount||sel.isCollapsed)return;
  const r=sel.getRangeAt(0);
  const frag=r.cloneContents();
  if(!frag.querySelector||!frag.querySelector('.ce-ed-tok'))return;
  const markup=edToMarkup(frag);
  e.preventDefault();
  e.clipboardData.setData('text/plain',markup);
  e.clipboardData.setData('text/html',edMarkupToClipHtml(markup));
  if(isCut){
    r.deleteContents();
    edCleanEmpty(el);
    UP.range=r.cloneRange();
    UP.token=null;
    upPrev();
    upSaveDraftDebounced();
  }
}
let _ceTap=null;
function _edHostOf(target){
  if(!target)return null;
  if(target.id==='uTitle'||target.id==='uText')return target;
  return target.closest?target.closest('#uTitle,#uText'):null;
}
function _edApplyTapRange(el,x,y,exact){
  if(!el||!exact||CE.open)return;
  try{
    const sel=window.getSelection();
    if(sel&&sel.rangeCount&&!sel.isCollapsed)return; // пользователь выделил текст — не мешаем
    const cur=(sel&&sel.rangeCount&&el.contains(sel.getRangeAt(0).commonAncestorContainer))?sel.getRangeAt(0):null;
    const curRect=cur?edGetCaretRect(cur,el):null;
    const snapped=!cur||!curRect||Math.abs(curRect.left-x)>14||Math.abs(curRect.top-y)>22;
    if(snapped){
      if(sel){sel.removeAllRanges();sel.addRange(exact)}
      UP.sel.field=el.id;
      UP.range=exact.cloneRange();
    }else{
      UP.sel.field=el.id;
      UP.range=cur.cloneRange();
    }
  }catch(_){}
}
document.addEventListener('selectionchange',()=>{
  if(!$('#relPage').classList.contains('open')||CE.open)return;
  edSaveRange();
});
$('#relPage').addEventListener('pointerdown',e=>{
  if(e.target.closest&&e.target.closest('[data-fmt]')){
    edSaveRange();
    e.preventDefault();
    return;
  }
  const el=_edHostOf(e.target);
  if(!el)return;
  _ceTap={x:e.clientX,y:e.clientY,t:Date.now(),el:el,pid:e.pointerId,moved:false};
  if(CE.open){
    const sr=$('#uCeSearch');
    if(sr&&document.activeElement===sr){try{sr.blur()}catch(_){}}
    UP.sel.field=el.id;
    UP.range=edExactRangeFromPoint(el,e.clientX,e.clientY);
    ceUpdateCaretVisual();
    cePositionPanel();
  }
});
$('#relPage').addEventListener('pointermove',e=>{
  if(!_ceTap||e.pointerId!==_ceTap.pid)return;
  const dist=Math.hypot(e.clientX-_ceTap.x,e.clientY-_ceTap.y);
  if(dist>8)_ceTap.moved=true;
  if(CE.open&&_ceTap.el){
    if(e.pointerType==='mouse'&&e.buttons!==1)return;
    UP.sel.field=_ceTap.el.id;
    UP.range=edExactRangeFromPoint(_ceTap.el,e.clientX,e.clientY);
    ceUpdateCaretVisual();
    cePositionPanel();
  }
});
$('#relPage').addEventListener('pointerup',e=>{
  const tap=_ceTap;_ceTap=null;
  if(!tap||!tap.el)return;
  if(CE.open){
    UP.sel.field=tap.el.id;
    UP.range=edExactRangeFromPoint(tap.el,e.clientX,e.clientY);
    ceUpdateCaretVisual();
    cePositionPanel();
    return;
  }
  const dt=Date.now()-tap.t;
  const dist=Math.hypot(e.clientX-tap.x,e.clientY-tap.y);
  if(dist<8&&dt<450){
    const el=tap.el,x=e.clientX,y=e.clientY;
    const exact=edExactRangeFromPoint(el,x,y);
    requestAnimationFrame(()=>{
      _edApplyTapRange(el,x,y,exact);
      setTimeout(()=>_edApplyTapRange(el,x,y,exact),40);
    });
  }
});
$('#relPage').addEventListener('pointercancel',()=>{_ceTap=null});
(function(){
  const bd=$('#relPageBody');
  const repos=()=>{if(CE.open){ceUpdateCaretVisual();cePositionPanel()}};
  if(bd)bd.addEventListener('scroll',repos,{passive:true});
  window.addEventListener('resize',repos,{passive:true});
  if(window.visualViewport)window.visualViewport.addEventListener('resize',repos,{passive:true});
  if(window.visualViewport)window.visualViewport.addEventListener('scroll',repos,{passive:true});
})();
$('#relPage').addEventListener('focusin',e=>{if(!CE.open)upTrackSel(e.target)});
$('#relPage').addEventListener('keyup',e=>{if(!CE.open)upTrackSel(e.target)});
$('#relPage').addEventListener('mouseup',e=>{if(!CE.open)upTrackSel(e.target)});
$('#relPage').addEventListener('keydown',e=>{
  if(e.target&&e.target.id==='uTitle'&&e.key==='Enter'){
    e.preventDefault();
    const te=$('#uText');if(te)te.focus();
  }
});
$('#relPage').addEventListener('copy',e=>edHandleCopy(e,false));
$('#relPage').addEventListener('cut',e=>edHandleCopy(e,true));
$('#relPage').addEventListener('paste',e=>{
  const target=e.target;
  const el=target&&(target.id==='uTitle'||target.id==='uText'?target:target.closest&&target.closest('#uTitle,#uText'));
  if(!el)return;
  const cd=e.clipboardData;if(!cd)return;
  e.preventDefault();
  upTrackSel(el);
  const html=cd.getData('text/html'),plain=cd.getData('text/plain')||'';
  if(el.id==='uTitle'){
    const src=html&&/<tg-emoji\b/i.test(html)?htmlToMd(html):plain;
    edInsertMarkup(el,src.replace(/[\r\n]+/g,' '));
    return;
  }
  const selTxt=edGetSelMarkup(el);
  const trimmedPlain=plain.trim();
  /* ссылка поверх выделенного текста → [выделенное](ссылка) */
  if(selTxt&&/^https?:\/\/\S+$/i.test(trimmedPlain)){
    edInsertMarkup(el,'['+selTxt.replace(/[\[\]]/g,'')+']('+trimmedPlain+')');
    return;
  }
  if(html&&/<(a|b|strong|i|em|u|ins|code|li|tg-emoji)\b|font-weight|font-style|text-decoration/i.test(html)){
    const md=htmlToMd(html);
    if(md){edInsertMarkup(el,md);return}
  }
  edInsertMarkup(el,plain.replace(/\r\n?/g,'\n'));
});
$('#relPage').addEventListener('click',async e=>{
  if(CE.open&&!e.target.closest('#uCePanel,#uCeBtn,#uTitle,#uText')){
    ceClose();
  }
  const ceb=e.target.closest('[data-ce]');
  if(ceb){
    e.preventDefault();e.stopPropagation();
    const act=ceb.dataset.ce;
    if(act==='toggle')ceToggle();
    else if(act==='import'){hap();await ceImport(true)}
    else if(act==='filter'){CE.filter=ceb.dataset.f||'all';hap();ceRenderPanel()}
    else if(act==='pick'){ceInsertEmoji(ceb.dataset.id,ceb.dataset.emoji)}
    return;
  }
  const fb=e.target.closest('[data-fmt]');if(!fb)return;
  e.preventDefault();e.stopPropagation();
  const ta=$('#uText');if(!ta)return;
  const f=fb.dataset.fmt;
  const savedRange=UP.range&&ta.contains(UP.range.commonAncestorContainer)?UP.range.cloneRange():null;
  const sel=savedRange&&!savedRange.collapsed?edToMarkup(savedRange.cloneContents()):'';
  hap();
  if(f==='b'||f==='i'||f==='code'){
    const m=f==='b'?'**':f==='i'?'*':'`';
    const body=sel||'текст';
    if(savedRange)UP.range=savedRange;
    edInsertMarkup(ta,m+body+m,sel?0:m.length);
    return;
  }
  const url=await dialog({title:'Вставить ссылку',text:sel?'Адрес для выделенного текста «'+ceStripTokens(sel)+'»':'Введите адрес ссылки (https://…)',input:'https://',ok:'Вставить'});
  if(!url||typeof url!=='string')return;
  if(!/^https?:\/\/\S+$/i.test(url)){infoBox('Некорректная ссылка','Ссылка должна начинаться с http:// или https://');return}
  if(savedRange)UP.range=savedRange;
  const label=(sel||url).replace(/[\[\]]/g,'');
  edInsertMarkup(ta,'['+label+']('+url.replace(/\)/g,'%29')+')');
},true);
$('#relPage').addEventListener('input',e=>{
  const edHost=_edHostOf(e.target);
  if(edHost){
    edCleanEmpty(edHost);
    upTrackSel(edHost);
    if(edHost.id==='uText')_edLastMarkup=upGetText();
    UP.token=null;
    upPrev();
    upSaveDraftDebounced();
  }else if(e.target.id==='uCeSearch'){
    CE.query=e.target.value||'';
    ceRenderGrid();
  }else if(e.target.id==='patchInput'){renderPatchUi()}
});
$('#relPage').addEventListener('click',async e=>{
  const tb=e.target.closest('[data-rel="tab"]');
  if(tb){
    REL.tab=tb.dataset.tab==='patch'?'patch':'cast';
    if(REL.tab!=='cast')ceClose();
    renderRelTabs();hap();
    const bd=$('#relPageBody');if(bd)bd.scrollTop=0;
    if(REL.tab==='patch'&&(!PT.loaded||Date.now()-PT.ts>30000))loadPatches(true);
    return;
  }
  const pb=e.target.closest('[data-pt]');
  if(pb){
    const pa=pb.dataset.pt;
    if(pa==='refresh'){hap();loadPatches(false)}
    else if(pa==='sample'){const ta=$('#patchInput');if(ta){ta.value=PATCH_SAMPLE;PT.preview=null;renderPatchUi();hap()}}
    else if(pa==='clear'){const ta=$('#patchInput');if(ta)ta.value='';PT.preview=null;PT.previewRaw='';renderPatchUi();hap()}
    else if(pa==='preview'){runPatchPreview()}
    else if(pa==='apply'){runPatchApply()}
    else if(pa==='revert'){runPatchRevert(pb.dataset.id,pb)}
    return;
  }
  const rm=e.target.closest('[data-urm]');
  if(rm){
    const i=UP.media.findIndex(m=>m.uid===rm.dataset.urm);
    if(i>=0){try{URL.revokeObjectURL(UP.media[i].url)}catch(_){}UP.media.splice(i,1);UP.token=null;upAtts();upPrev();hap()}
    return;
  }
  const b=e.target.closest('[data-u]');if(!b)return;
  const a=b.dataset.u;
  if(a==='attach')$('#upFile').click();
  else if(a==='uclr'){
    const ok=await dialog({title:'Очистить редактор?',text:'Заголовок, текст, черновик и прикреплённые файлы будут удалены.',ok:'Очистить',danger:true});
    if(ok){upReset();hap()}
  }
  else if(a==='bload'){
    const item=UP.items.find(x=>String(x.id)===String(b.dataset.id));
    if(!item)return;
    upSetTitle(item.raw_title||item.title||'');
    upSetText(item.text||'');
    UP.token=null;
    UP.range=null;
    UP.draftStatus='Загружено из истории';
    upPrev();
    upSaveDraftDebounced();
    const bd=$('#relPageBody');if(bd)bd.scrollTo({top:0,behavior:'smooth'});
    hap();
    toast('Публикация загружена в редактор');
  }
  else if(a==='test'){b.disabled=true;await upTest();b.disabled=false}
  else if(a==='send'){b.disabled=true;await upSend();b.disabled=false}
  else if(a==='pause'){UP.stop=true;b.disabled=true}
  else if(a==='resume')upRun(b.dataset.id);
  else if(a==='syssave'||a==='sysreset'){
    if(!isAdmin||!tg||!tg.initData)return;
    b.disabled=true;
    try{
      if(a==='syssave'){const t=$('#adminSys').value.trim();await adminRequest('PUT',t);remoteSystem=t;toast('Промпт сохранён для всех')}
      else{await adminRequest('DELETE');remoteSystem=null;$('#adminSys').value='';toast('Промпт очищен')}
    }catch(err){showError(err,{where:'cloud',title:'Не удалось сохранить промпт'})}
    b.disabled=false;
  }
  else if(a==='cancel'){
    const ok=await dialog({title:'Отменить рассылку?',text:'Недоставленные сообщения отправлены не будут.',ok:'Отменить рассылку',danger:true});
    if(!ok)return;
    try{await upApi('POST','/admin/broadcasts/'+b.dataset.id+'/cancel');if(UP.cur&&UP.cur.id===b.dataset.id)UP.cur=null;upProgress();await upLoad()}
    catch(err){showError(err,{where:'cloud',title:'Не удалось отменить рассылку'})}
  }
  else if(a==='bdel'){
    const id=b.dataset.id;
    const ok=await dialog({title:'Удалить рассылку?',text:'Запись пропадёт из истории. Уже отправленные сообщения в Telegram останутся у пользователей.',ok:'Удалить',danger:true});
    if(!ok)return;
    try{
      await upApi('DELETE','/admin/broadcasts/'+encodeURIComponent(id));
      UP.items=UP.items.filter(x=>String(x.id)!==String(id));
      if(UP.cur&&String(UP.cur.id)===String(id)){UP.cur=null;upProgress()}
      upHist();toast('Удалено из истории');
    }catch(err){showError(err,{where:'cloud',title:'Не удалось удалить запись'})}
  }
  else if(a==='bclear'){
    const cnt=UP.items.filter(x=>x.status!=='sending').length;
    if(!cnt)return;
    const ok=await dialog({title:'Очистить историю рассылок?',text:'Будут удалены завершённые и отменённые рассылки ('+cnt+' шт.). Активные рассылки затронуты не будут.',ok:'Очистить',danger:true});
    if(!ok)return;
    try{
      await upApi('DELETE','/admin/broadcasts');
      UP.items=UP.items.filter(x=>x.status==='sending');
      if(UP.cur&&UP.cur.status!=='sending'){UP.cur=null;upProgress()}
      upHist();toast('История рассылок очищена');
    }catch(err){showError(err,{where:'cloud',title:'Не удалось очистить историю'})}
  }
});

/* ---------- Общие настройки: «Промт и Чаты» как одна цельная раздвигающаяся карточка ---------- */
(function(){
  if(typeof renderSettings!=='function')return;
  const origRender=renderSettings;
  renderSettings=function(){
    origRender.apply(this,arguments);
    const tog=$('#setBody .general-toggle'),panel=$('#generalPanel');
    if(!tog||!panel||tog.parentElement.classList.contains('general-card'))return;
    const card=document.createElement('div');
    card.className='pv general-card'+(tog.classList.contains('open')?' open':'');
    tog.parentNode.insertBefore(card,tog);
    card.appendChild(tog);
    card.appendChild(panel);
  };
  if(typeof toggleSettingsGeneral==='function'){
    const origToggle=toggleSettingsGeneral;
    toggleSettingsGeneral=function(btn){
      origToggle.apply(this,arguments);
      const card=btn&&btn.closest('.general-card');
      if(card)card.classList.toggle('open',btn.classList.contains('open'));
    };
  }
})();

/* ---------- История маршрутизации AI-запросов (СТРОГО ТОЛЬКО АДМИН, #tracePage) ---------- */
const TR={
  loaded:false,
  loading:false,
  loggingEnabled:true,
  togglingLog:false,
  items:[],
  facets:{providers:[],models:[]},
  stats:{total:0,managed:0,byok:0,errors:0,fallbacks:0},
  eventsCache:{},
  eventsLoading:{},
  q:'',
  sourceMode:'all',
  routingType:'all',
  status:'all',
  provider:'all',
  model:'all',
  searchT:0
};

const TR_ROUTING_LABELS={
  system_auto:'Системный Авто',
  byok_auto:'BYOK Smart Auto',
  manual:'Ручной выбор',
  explicit_tool:'Явный инструмент',
  voice:'Голосовой Live'
};
const TR_ENGINE_LABELS={
  cloud_decisions:'Cloud Decisions API',
  cloud:'Cloud LLM Decisions',
  'byok-dispatcher':'BYOK Диспетчер',
  local:'Локальный fallback',
  local_intents:'Локальные интенты',
  precomputed:'Из /route/decide',
  explicit:'Явный инструмент',
  skipped:'Не запускался',
  none:'Не запускался'
};
const TR_STAGE_LABELS={
  request_received:'Получение запроса',
  route_decide_received:'Вызов /route/decide',
  classification_start:'Запуск классификатора',
  classification_done:'Результат классификации',
  classification_error:'Ошибка классификации',
  classification_skipped:'Классификатор пропущен',
  search_route:'Маршрут веб-поиска',
  guardrails_blocked:'Блокировка Guardrails',
  model_selected:'Выбор провайдера и модели',
  provider_request:'Отправка запроса провайдеру',
  provider_response:'Ответ провайдера',
  provider_error:'Ошибка провайдера',
  retry:'Повторная попытка (Retry)',
  fallback:'Fallback маршрута',
  model_switch:'Переключение модели',
  context_built:'Сборка контекста',
  bg_summarize:'Фоновое сжатие истории',
  completed:'Завершение запроса'
};
const TR_STATUS_LABELS={
  ok:'Успешно',
  error:'Ошибка',
  fallback:'Fallback',
  retry:'Повтор',
  skipped:'Пропущен',
  cancelled:'Отменён',
  in_progress:'В работе'
};

function fmtTraceMs(ms){
  const n=Number(ms)||0;
  if(n<=0)return '0 мс';
  if(n<1000)return Math.round(n)+' мс';
  return (n/1000).toFixed(2).replace('.',',')+' с';
}
function fmtTraceTime(ts){
  if(!ts)return '—';
  try{
    return new Date(Number(ts)).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  }catch(e){return '—'}
}
function trPluralSteps(n){
  const v=Math.abs(Number(n)||0);
  const m10=v%10,m100=v%100;
  if(m10===1&&m100!==11)return v+' этап';
  if(m10>=2&&m10<=4&&(m100<12||m100>14))return v+' этапа';
  return v+' этапов';
}

function openTracePage(){
  if(!isAdmin)return;
  const pg=$('#tracePage');if(!pg)return;
  if(typeof adminTracesEnabled==='boolean')TR.loggingEnabled=adminTracesEnabled;
  if(!pg.classList.contains('open')){
    pg.classList.add('open');
    pushLayer(closeTracePage);
  }
  renderTracePage();
  loadAdminTraces(false);
}
function closeTracePage(){
  const pg=$('#tracePage');if(!pg||!pg.classList.contains('open'))return;
  pg.classList.remove('open');
  popLayer(closeTracePage);
}

const _trBack=$('#traceBack');
if(_trBack){_trBack.innerHTML=ic('back',24);_trBack.addEventListener('click',closeTracePage)}
const _trRef=$('#traceRefresh');
if(_trRef){_trRef.innerHTML=ic('refresh',20);_trRef.addEventListener('click',()=>{hap();TR.eventsCache={};loadAdminTraces(true)})}
const _trClr=$('#traceClearBtn');
if(_trClr){
  _trClr.addEventListener('click',async()=>{
    if(!isAdmin||!TR.stats.total)return;
    hap();
    const ok=await dialog({
      title:'Очистить историю маршрутов?',
      text:'Все сохранённые трассировки ваших запросов ('+TR.stats.total+' шт.) будут удалены из базы данных.',
      ok:'Очистить',
      danger:true
    });
    if(!ok)return;
    try{
      await upApi('DELETE','/admin/traces');
      TR.items=[];TR.eventsCache={};TR.stats={total:0,managed:0,byok:0,errors:0,fallbacks:0};
      renderTracePage();
      toast('История маршрутизации очищена');
    }catch(e){showError(e,{where:'cloud',title:'Не удалось очистить трассировки'})}
  });
}

async function loadAdminTraces(showSpin){
  if(!isAdmin)return;
  TR.loading=true;
  if(showSpin&&_trRef)_trRef.classList.add('spin');
  if(!TR.loaded)renderTracePage();
  try{
    const qs=new URLSearchParams();
    if(TR.q.trim())qs.set('q',TR.q.trim());
    if(TR.sourceMode!=='all')qs.set('source_mode',TR.sourceMode);
    if(TR.routingType!=='all')qs.set('routing_type',TR.routingType);
    if(TR.status!=='all')qs.set('status',TR.status);
    if(TR.provider!=='all')qs.set('provider',TR.provider);
    if(TR.model!=='all')qs.set('model',TR.model);
    qs.set('limit','80');
    const j=await upApi('GET','/admin/traces?'+qs.toString());
    TR.items=Array.isArray(j.items)?j.items:[];
    TR.facets=j.facets||{providers:[],models:[]};
    TR.stats=j.stats||{total:0,managed:0,byok:0,errors:0,fallbacks:0};
    if(typeof j.logging_enabled==='boolean'){
      TR.loggingEnabled=j.logging_enabled;
      adminTracesEnabled=j.logging_enabled;
    }
    TR.loaded=true;
    const badge=$('#trUpdCur');
    if(badge)badge.textContent=TR.stats.total?('Записей: '+TR.stats.total):'Только админ';
  }catch(e){
    showError(e,{where:'cloud',title:'Не удалось загрузить историю маршрутизации'});
  }finally{
    TR.loading=false;
    if(_trRef)_trRef.classList.remove('spin');
    if($('#tracePage')&&$('#tracePage').classList.contains('open'))renderTraceListOnly();
  }
}

function renderTraceDropdownBody(it,detail){
  const qText=String((detail&&detail.trace&&detail.trace.query_preview)||it.query_preview||'').trim();
  const qBubbleHtml=qText
    ?'<div class="tr-q-chat"><div class="tr-q-bubble">'+esc(qText)+'</div></div>'
    :'';
  const idRowHtml=
    '<div class="tr-id-row">'+
      '<code>'+esc(it.trace_id)+'</code>'+
      '<button type="button" class="tr-copy-btn" data-tr="copy-id" data-id="'+esc(it.trace_id)+'" aria-label="Копировать ID">'+ic('copy',13)+'<span>Копировать</span></button>'+
    '</div>';
  if(!detail){
    return qBubbleHtml+idRowHtml+'<div class="sk" style="height:54px;margin-top:8px;border-radius:12px"></div>';
  }
  if(detail.error){
    return qBubbleHtml+idRowHtml+'<div class="hint" style="margin-top:8px;color:var(--danger)">Не удалось загрузить последовательность событий.</div>';
  }
  const evs=Array.isArray(detail.events)?detail.events:[];
  const stepsHtml=evs.length?evs.map((ev,idx)=>{
    const evSt=ev.status||'ok';
    const evCls=evSt==='error'?'err':((evSt==='fallback'||evSt==='retry')?'warn':(evSt==='skipped'?'skip':'ok'));
    const stageTitle=TR_STAGE_LABELS[ev.stage]||ev.stage||'Этап';
    const pm=[ev.provider,ev.model].filter(Boolean).join(' · ');
    const tStr=ev.created_at?new Date(ev.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'';
    return '<div class="tr-cstep '+evCls+'">'+
      '<span class="tr-cstep-dot">'+(idx+1)+'</span>'+
      '<div class="tr-cstep-body">'+
        '<div class="tr-cstep-h">'+
          '<b>'+esc(stageTitle)+'</b>'+
          '<span class="tr-cstep-r">'+(ev.duration_ms?esc(fmtTraceMs(ev.duration_ms)):'')+(tStr?' · '+esc(tStr):'')+'</span>'+
        '</div>'+
        ((ev.operation||pm)?'<div class="tr-cstep-sub">'+(ev.operation?'<code>'+esc(ev.operation)+'</code>':'')+(pm?'<span>'+esc(pm)+'</span>':'')+'</div>':'')+
        (ev.reason?'<div class="tr-cstep-reason">'+esc(ev.reason)+'</div>':'')+
      '</div>'+
    '</div>';
  }).join(''):'<div class="hint" style="margin-top:6px">События не найдены.</div>';

  return qBubbleHtml+idRowHtml+
    '<div class="tr-tl-cap">Последовательность событий ('+evs.length+')</div>'+
    '<div class="tr-tl-compact">'+stepsHtml+'</div>';
}

function renderTraceCard(it){
  const isByok=it.source_mode==='byok';
  const st=it.status||'in_progress';
  const stCls=st==='error'?'err':(st==='ok'?(it.has_fallback?'warn':'ok'):'info');
  const stTxt=st==='ok'&&it.has_fallback?'Успешно · Fallback':(TR_STATUS_LABELS[st]||st);
  const stepsCnt=Number(it.event_count)||0;
  const rtLbl=TR_ROUTING_LABELS[it.routing_type]||it.routing_type||'—';
  const engLbl=TR_ENGINE_LABELS[it.classifier_engine]||it.classifier_engine||'—';
  const slotOp=String(it.slot_operation||'').trim();
  const isAuxFinal=it.final_model==='open-meteo'||it.final_provider==='open-meteo';
  const primProv=it.slot_provider||it.initial_provider||(!isAuxFinal?it.final_provider:'')||it.final_provider||'—';
  const primModel=it.slot_model||it.initial_model||(!isAuxFinal?it.final_model:'')||it.final_model||'—';
  const finProv=isAuxFinal?primProv:(it.final_provider||primProv);
  const finModel=isAuxFinal?primModel:(it.final_model||primModel);
  const provMdl=[primProv,primModel].filter(Boolean).join(' · ');
  const finMdl=[finProv,finModel].filter(Boolean).join(' · ');
  const cmpInit=it.slot_model||it.initial_model||'';
  const switched=(cmpInit&&it.final_model&&!isAuxFinal&&cmpInit!==it.final_model)
    ?('Переключено: '+cmpInit+' → '+it.final_model)
    :'';

  // slot:xxx перенесён в доп. операции и отображается серыми бейджами сразу под MANAGED + статус + этапы
  const rawAux=String(it.aux_ops||'').split(',').map(s=>s.trim()).filter(Boolean);
  const auxBadges=[];
  if(slotOp)auxBadges.push(slotOp);
  rawAux.forEach(op=>{if(auxBadges.indexOf(op)<0)auxBadges.push(op)});
  const auxRowHtml=auxBadges.length
    ?'<div class="tr-aux-row">'+auxBadges.map(op=>'<span class="tr-op-chip">'+esc(op)+'</span>').join('')+'</div>'
    :'';

  const routeArrow=(slotOp?(slotOp+' → '):'')+(finMdl||provMdl);
  const subMetaText=rtLbl+' · '+engLbl+(routeArrow?(' · '+routeArrow):'');
  const cachedDetail=TR.eventsCache[it.trace_id]||null;

  return '<div class="tr-swipe" data-tr-id="'+esc(it.trace_id)+'">'+
    '<div class="tr-back">'+
      '<button type="button" class="tr-delact" data-tr="del" data-id="'+esc(it.trace_id)+'" aria-label="Удалить запись">'+ic('minus',18)+'</button>'+
    '</div>'+
    '<div class="tr-card">'+
      '<div class="tr-top">'+
        '<div class="tr-badges">'+
          '<span class="tr-mode '+(isByok?'byok':'mg')+'">'+(isByok?'BYOK':'Managed')+'</span>'+
          '<span class="tr-st '+stCls+'">'+esc(stTxt)+'</span>'+
          '<span class="tr-steps-badge">'+esc(trPluralSteps(stepsCnt))+'</span>'+
        '</div>'+
      '</div>'+
      auxRowHtml+
      '<div class="tr-mdl">'+esc(provMdl)+'</div>'+
      '<div class="tr-sub-meta">'+esc(subMetaText)+'</div>'+
      (switched?'<div class="tr-note warn">'+esc(switched)+'</div>':'')+
      (it.classifier_skip_reason&&it.classifier_engine==='skipped'?'<div class="tr-note">'+esc(it.classifier_skip_reason)+'</div>':'')+
      (it.error_reason?'<div class="tr-note err">'+esc(it.error_reason)+'</div>':'')+
      '<details class="tr-ops-drop" data-tr-det="'+esc(it.trace_id)+'">'+
        '<summary class="tr-drop-sum"><span class="tr-drop-lbl">Детали запроса</span><span class="tr-time">'+esc(fmtTraceTime(it.created_at))+' · '+esc(fmtTraceMs(it.total_ms))+'</span></summary>'+
        '<div class="tr-det-body" data-tr-body="'+esc(it.trace_id)+'">'+renderTraceDropdownBody(it,cachedDetail)+'</div>'+
      '</details>'+
    '</div>'+
  '</div>';
}

function renderTraceListHtml(){
  if(TR.loading&&!TR.loaded){
    return '<div class="sk" style="height:96px;margin-bottom:10px"></div><div class="sk" style="height:96px"></div>';
  }
  if(!TR.items.length){
    const hasFlt=TR.q.trim()||TR.sourceMode!=='all'||TR.routingType!=='all'||TR.status!=='all'||TR.provider!=='all'||TR.model!=='all';
    return '<div class="gb"><p class="hint" style="margin:8px 0;text-align:center">'+
      (hasFlt?'По выбранным фильтрам трассировок не найдено.':(TR.loggingEnabled?'Трассировок пока нет. Отправьте любой AI-запрос из своего аккаунта администратора — здесь появится его реальный маршрут.':'Запись логов отключена. Включите переключатель выше, чтобы снова сохранять маршруты запросов.'))+
      '</p></div>';
  }
  if(TR.sourceMode==='all'){
    const mgList=TR.items.filter(x=>x.source_mode!=='byok');
    const byokList=TR.items.filter(x=>x.source_mode==='byok');
    let html='';
    if(mgList.length){
      html+='<h3>Managed · Системные ключи ('+mgList.length+')</h3><div class="tr-list">'+mgList.map(renderTraceCard).join('')+'</div>';
    }
    if(byokList.length){
      html+='<h3>BYOK · Личные ключи ('+byokList.length+')</h3><div class="tr-list">'+byokList.map(renderTraceCard).join('')+'</div>';
    }
    return html;
  }
  return '<div class="tr-list">'+TR.items.map(renderTraceCard).join('')+'</div>';
}

function syncTraceLogSwitch(){
  const sw=$('#trLogSw');
  if(sw){
    sw.setAttribute('aria-checked',TR.loggingEnabled?'true':'false');
    sw.disabled=!!TR.togglingLog;
  }
  const sub=$('#trLogSub');
  if(sub){
    sub.textContent=TR.loggingEnabled
      ?'Включена — сохраняются маршруты ваших запросов'
      :'Отключена — новые запросы не записываются в базу';
  }
}

function renderTraceListOnly(){
  if(_trClr)_trClr.hidden=!TR.stats.total;
  syncTraceLogSwitch();
  const stEl=$('#trStatsLine');
  if(stEl){
    stEl.textContent='Записываются только ваши запросы (ADMIN_ID). Всего: '+TR.stats.total+' · Managed: '+TR.stats.managed+' · BYOK: '+TR.stats.byok+' · Fallback: '+TR.stats.fallbacks+' · Ошибки: '+TR.stats.errors;
  }
  const pSel=$('#trFltProv');
  if(pSel){
    const provs=TR.facets.providers||[];
    pSel.innerHTML='<option value="all">Провайдер: все</option>'+provs.map(p=>'<option value="'+esc(p)+'"'+(TR.provider===p?' selected':'')+'>'+esc(p)+'</option>').join('');
  }
  const mSel=$('#trFltModel');
  if(mSel){
    const mdls=TR.facets.models||[];
    mSel.innerHTML='<option value="all">Модель: все</option>'+mdls.map(m=>'<option value="'+esc(m)+'"'+(TR.model===m?' selected':'')+'>'+esc(m)+'</option>').join('');
  }
  const host=$('#trListHost');
  if(host)host.innerHTML=renderTraceListHtml();
}

function renderTracePage(){
  const box=$('#traceBody');if(!box)return;
  if(_trClr)_trClr.hidden=!TR.stats.total;
  const provs=TR.facets.providers||[];
  const mdls=TR.facets.models||[];
  box.innerHTML=
    '<div class="gb ntf-box tr-log-box">'+
      '<div class="ntf-row">'+
        '<div class="ntf-lbl"><b>Запись логов</b><small id="trLogSub">'+(TR.loggingEnabled?'Включена — сохраняются маршруты ваших запросов':'Отключена — новые запросы не записываются в базу')+'</small></div>'+
        '<button type="button" class="ntf-sw" id="trLogSw" data-tr="logtog" role="switch" aria-checked="'+(TR.loggingEnabled?'true':'false')+'" aria-label="Запись логов"><i></i></button>'+
      '</div>'+
    '</div>'+
    '<div class="gb tr-flt-box">'+
      '<p class="hint" id="trStatsLine" style="margin:6px 2px 10px">Записываются только ваши запросы (ADMIN_ID). Всего: '+TR.stats.total+' · Managed: '+TR.stats.managed+' · BYOK: '+TR.stats.byok+' · Fallback: '+TR.stats.fallbacks+' · Ошибки: '+TR.stats.errors+'</p>'+
      '<label class="search" style="width:100%;box-sizing:border-box"><span>'+ic('search',15)+'</span><input id="trSearchInp" placeholder="Поиск по trace_id, модели или тексту…" value="'+esc(TR.q)+'" autocomplete="off"></label>'+
      '<div class="cf-mp-chips tr-mode-tabs" style="margin-top:10px">'+
        '<button type="button" class="fb-chip'+(TR.sourceMode==='all'?' on':'')+'" data-tr="src" data-v="all">Все</button>'+
        '<button type="button" class="fb-chip'+(TR.sourceMode==='managed'?' on':'')+'" data-tr="src" data-v="managed">Managed</button>'+
        '<button type="button" class="fb-chip'+(TR.sourceMode==='byok'?' on':'')+'" data-tr="src" data-v="byok">BYOK</button>'+
      '</div>'+
      '<div class="tr-selects">'+
        '<select id="trFltStatus">'+
          '<option value="all"'+(TR.status==='all'?' selected':'')+'>Статус: все</option>'+
          '<option value="ok"'+(TR.status==='ok'?' selected':'')+'>Успешно</option>'+
          '<option value="fallback"'+(TR.status==='fallback'?' selected':'')+'>С fallback / повтором</option>'+
          '<option value="error"'+(TR.status==='error'?' selected':'')+'>С ошибкой</option>'+
          '<option value="cancelled"'+(TR.status==='cancelled'?' selected':'')+'>Отменённые</option>'+
          '<option value="in_progress"'+(TR.status==='in_progress'?' selected':'')+'>В работе</option>'+
        '</select>'+
        '<select id="trFltRoute">'+
          '<option value="all"'+(TR.routingType==='all'?' selected':'')+'>Маршрут: все типы</option>'+
          '<option value="system_auto"'+(TR.routingType==='system_auto'?' selected':'')+'>Системный Авто</option>'+
          '<option value="byok_auto"'+(TR.routingType==='byok_auto'?' selected':'')+'>BYOK Smart Auto</option>'+
          '<option value="manual"'+(TR.routingType==='manual'?' selected':'')+'>Ручной выбор</option>'+
          '<option value="explicit_tool"'+(TR.routingType==='explicit_tool'?' selected':'')+'>Явный инструмент</option>'+
          '<option value="voice"'+(TR.routingType==='voice'?' selected':'')+'>Голосовой Live</option>'+
        '</select>'+
        '<select id="trFltProv">'+
          '<option value="all">Провайдер: все</option>'+
          provs.map(p=>'<option value="'+esc(p)+'"'+(TR.provider===p?' selected':'')+'>'+esc(p)+'</option>').join('')+
        '</select>'+
        '<select id="trFltModel">'+
          '<option value="all">Модель: все</option>'+
          mdls.map(m=>'<option value="'+esc(m)+'"'+(TR.model===m?' selected':'')+'>'+esc(m)+'</option>').join('')+
        '</select>'+
      '</div>'+
    '</div>'+
    '<div id="trListHost" style="margin-top:12px">'+renderTraceListHtml()+'</div>';
}

async function ensureTraceDetailsLoaded(traceId){
  if(!traceId||TR.eventsCache[traceId]||TR.eventsLoading[traceId])return;
  TR.eventsLoading[traceId]=true;
  try{
    const j=await upApi('GET','/admin/traces/'+encodeURIComponent(traceId));
    TR.eventsCache[traceId]={trace:j.trace||{},events:Array.isArray(j.events)?j.events:[]};
  }catch(e){
    TR.eventsCache[traceId]={error:true};
  }finally{
    delete TR.eventsLoading[traceId];
    const it=TR.items.find(x=>x.trace_id===traceId);
    const bodyEl=_trBody&&_trBody.querySelector('[data-tr-body="'+traceId.replace(/"/g,'')+'"]');
    if(bodyEl&&it)bodyEl.innerHTML=renderTraceDropdownBody(it,TR.eventsCache[traceId]);
  }
}

const _trBody=$('#traceBody');
if(_trBody){
  let _trJustSwiped=0;
  _trBody.addEventListener('click',async e=>{
    const b=e.target.closest('[data-tr]');
    if(!b){
      if(Date.now()-_trJustSwiped<280)return;
      if(e.target.closest('summary,.tr-det-body,.tr-delact'))return;
      const card=e.target.closest('.tr-card');
      if(card){
        const sw=card.closest('.tr-swipe');
        if(sw&&sw.classList.contains('sw-open'))return;
        const det=card.querySelector('details.tr-ops-drop');
        if(det){det.open=!det.open;hap('light')}
      }
      return;
    }
    const act=b.dataset.tr;
    if(act==='src'){
      TR.sourceMode=b.dataset.v||'all';
      _trBody.querySelectorAll('[data-tr="src"]').forEach(x=>x.classList.toggle('on',x===b));
      hap();loadAdminTraces(true);return;
    }
    if(act==='logtog'){
      if(TR.togglingLog)return;
      const prev=TR.loggingEnabled;
      const next=!prev;
      TR.loggingEnabled=next;
      adminTracesEnabled=next;
      TR.togglingLog=true;
      syncTraceLogSwitch();
      hap();
      try{
        const res=await upApi('PUT','/admin/traces/config',{enabled:next});
        if(res&&typeof res.logging_enabled==='boolean'){
          TR.loggingEnabled=res.logging_enabled;
          adminTracesEnabled=res.logging_enabled;
        }
        toast(TR.loggingEnabled?'Запись логов включена':'Запись логов отключена');
      }catch(err){
        TR.loggingEnabled=prev;
        adminTracesEnabled=prev;
        showError(err,{where:'cloud',title:'Не удалось изменить настройку логов'});
      }finally{
        TR.togglingLog=false;
        syncTraceLogSwitch();
      }
      return;
    }
    if(act==='copy-id'){
      e.stopPropagation();
      hap();
      copyText(b.dataset.id||'');
      return;
    }
    if(act==='del'){
      e.stopPropagation();
      const traceId=b.dataset.id||'';
      if(!traceId)return;
      b.disabled=true;
      hap();
      try{
        await upApi('DELETE','/admin/traces/'+encodeURIComponent(traceId));
        const rem=TR.items.find(x=>x.trace_id===traceId);
        TR.items=TR.items.filter(x=>x.trace_id!==traceId);
        delete TR.eventsCache[traceId];
        if(TR.stats.total>0)TR.stats.total-=1;
        if(rem){
          if(rem.source_mode==='byok'&&TR.stats.byok>0)TR.stats.byok-=1;
          else if(rem.source_mode!=='byok'&&TR.stats.managed>0)TR.stats.managed-=1;
          if(rem.status==='error'&&TR.stats.errors>0)TR.stats.errors-=1;
          if(rem.has_fallback&&TR.stats.fallbacks>0)TR.stats.fallbacks-=1;
        }
        const badge=$('#trUpdCur');
        if(badge)badge.textContent=TR.stats.total?('Записей: '+TR.stats.total):'Только админ';
        renderTraceListOnly();
        toast('Запись удалена');
      }catch(err){
        b.disabled=false;
        showError(err,{where:'cloud',title:'Не удалось удалить трассировку'});
      }
    }
  });

  // Ленивая подгрузка цепочки событий при раскрытии выпадающего списка в карточке
  _trBody.addEventListener('toggle',e=>{
    const det=e.target;
    if(!det||!det.matches||!det.matches('details.tr-ops-drop[data-tr-det]'))return;
    if(det.open){
      const id=det.dataset.trDet||'';
      if(id)ensureTraceDetailsLoaded(id);
    }
  },true);

  _trBody.addEventListener('input',e=>{
    if(e.target.id==='trSearchInp'){
      TR.q=e.target.value;
      clearTimeout(TR.searchT);
      TR.searchT=setTimeout(()=>loadAdminTraces(false),280);
    }
  });
  _trBody.addEventListener('change',e=>{
    const id=e.target.id;
    if(id==='trFltStatus'){TR.status=e.target.value;loadAdminTraces(true)}
    else if(id==='trFltRoute'){TR.routingType=e.target.value;loadAdminTraces(true)}
    else if(id==='trFltProv'){TR.provider=e.target.value;loadAdminTraces(true)}
    else if(id==='trFltModel'){TR.model=e.target.value;loadAdminTraces(true)}
  });

  // Свайп влево по карточке лога открывает круглую кнопку удаления с минусом под карточкой
  const TR_SW={el:null,fg:null,w:56,pid:null,sx:0,sy:0,base:0,tx:0,drag:false,locked:false};
  const trCloseAll=except=>{
    _trBody.querySelectorAll('.tr-swipe.sw-open').forEach(el=>{
      if(el===except)return;
      el.classList.remove('sw-open');
      const f=el.querySelector(':scope > .tr-card');
      if(f)f.style.transform='';
    });
  };
  const trReset=()=>{
    if(TR_SW.el)TR_SW.el.classList.remove('sw-drag');
    TR_SW.el=null;TR_SW.fg=null;TR_SW.pid=null;TR_SW.drag=false;TR_SW.locked=false;
  };
  _trBody.addEventListener('pointerdown',e=>{
    if(e.pointerType==='mouse'&&e.button!==0)return;
    if(e.target.closest('.tr-delact')||e.target.closest('[data-tr="copy-id"]'))return;
    const sw=e.target.closest('.tr-swipe');
    if(!sw){trCloseAll();return}
    const fg=sw.querySelector(':scope > .tr-card');if(!fg)return;
    TR_SW.el=sw;TR_SW.fg=fg;TR_SW.w=56;
    TR_SW.pid=e.pointerId;TR_SW.sx=e.clientX;TR_SW.sy=e.clientY;
    TR_SW.base=sw.classList.contains('sw-open')?-TR_SW.w:0;
    TR_SW.tx=TR_SW.base;TR_SW.drag=false;TR_SW.locked=false;
  });
  _trBody.addEventListener('pointermove',e=>{
    if(!TR_SW.el||e.pointerId!==TR_SW.pid)return;
    const dx=e.clientX-TR_SW.sx,dy=e.clientY-TR_SW.sy;
    if(!TR_SW.locked){
      if(Math.abs(dx)<8&&Math.abs(dy)<8)return;
      if(Math.abs(dx)>Math.abs(dy)*1.15){
        TR_SW.locked=true;TR_SW.drag=true;
        trCloseAll(TR_SW.el);
        TR_SW.el.classList.add('sw-drag');
        try{_trBody.setPointerCapture(e.pointerId)}catch(_){}
      }else{
        trReset();return;
      }
    }
    if(!TR_SW.drag)return;
    let nx=TR_SW.base+dx;
    if(nx>0)nx=0;
    if(nx<-TR_SW.w)nx=-TR_SW.w+(nx+TR_SW.w)*0.25;
    TR_SW.tx=nx;
    TR_SW.fg.style.transform='translate3d('+nx.toFixed(1)+'px,0,0)';
  });
  const trFinish=e=>{
    if(!TR_SW.el||e.pointerId!==TR_SW.pid)return;
    const sw=TR_SW.el,fg=TR_SW.fg,wasDrag=TR_SW.drag,tx=TR_SW.tx,w=TR_SW.w;
    try{if(_trBody.hasPointerCapture&&_trBody.hasPointerCapture(e.pointerId))_trBody.releasePointerCapture(e.pointerId)}catch(_){}
    sw.classList.remove('sw-drag');
    fg.style.transform='';
    if(wasDrag){
      _trJustSwiped=Date.now();
      const open=tx<-w*0.4;
      sw.classList.toggle('sw-open',open);
      if(open)hap();
    }else if(sw.classList.contains('sw-open')&&!e.target.closest('.tr-delact')){
      _trJustSwiped=Date.now();
      sw.classList.remove('sw-open');
    }
    trReset();
  };
  _trBody.addEventListener('pointerup',trFinish);
  _trBody.addEventListener('pointercancel',trFinish);
}


