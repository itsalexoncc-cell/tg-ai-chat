'use strict';
/* ==========================================================================
   Live Voice Assistant (Analyser VAD + MediaRecorder/WAV STT + LLM + TTS)
   - STT: OpenRouter fish-audio/transcribe-2-pro:free (или Groq/OpenAI Whisper / Web Speech)
   - LLM: любая активная текстовая модель чата через существующий generate() и биллинг
   - TTS: OpenRouter fish-audio/s3-pro:free (или OpenAI TTS / системный speechSynthesis fallback)
   ========================================================================== */
(function(){
  const STT_FREE='fish-audio/transcribe-2-pro:free';
  const TTS_FREE='fish-audio/s3-pro:free';
  const DEFAULT_FISH_VOICE='6d23d3209d6849e0b24ddae6f734afe9'; // Екатерина (постоянный русский голос Fish Audio)
  const SILENT_WAV='data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

  const V={
    open:false,
    state:'idle',      // idle | listening | transcribing | thinking | speaking | muted | error
    muted:false,
    stream:null,
    ctx:null,
    micSrc:null,
    inAnalyser:null,
    outAnalyser:null,
    audioEl:null,
    raf:0,
    wakeLock:null,

    // Запись через MediaRecorder + VAD через AnalyserNode (надёжно в Telegram iOS/Android)
    recorder:null,
    recMime:'',
    recFmt:'webm',
    recBlobs:[],
    recording:false,
    manualRec:false,
    speechMs:0,
    silenceMs:0,
    lastFrameTs:0,
    noiseFloor:0.006,
    calibMs:0,
    calibSum:0,
    calibN:0,

    // Web Speech fallback (если нет ключа OpenRouter/Groq/OpenAI)
    srRec:null,
    srText:'',

    // Очередь TTS и текущий ход
    turnId:0,
    billingTurn:'',
    ttsAbort:null,
    ttsQueue:[],
    playing:false,
    playingViaEl:false,
    curSource:null,
    genDone:false,
    textBuf:'',
    firstChunkSent:false,
    chunkIdx:0,
    flushTimer:null,
    replyText:'',
    userText:'',
    sttCfg:null,
    ttsCfg:null,
    ttsErrShown:false,

    // DOM
    el:null,
    orb:null,
    statusEl:null,
    btnMute:null,
    btnAction:null,
    btnEnd:null
  };

  /* ---------- определение доступных STT / TTS провайдеров ---------- */
  function managedProv(){
    const m=S.providers.managed&&S.providers.managed.meta;
    return isAvail('managed')&&m?m.provider:'';
  }
  function findCustomByHost(re){
    const ids=['custom','custom2','custom3','custom4'];
    for(let i=0;i<ids.length;i++){
      const c=S.providers[ids[i]];
      if(c&&c.key&&c.base&&re.test(c.base))return c;
    }
    return null;
  }
  function isSystemVoiceUser(){
    if(typeof isAdmin!=='undefined'&&isAdmin)return true;
    return isAvail('managed');
  }
  function buildSttChain(){
    const list=[],seen=new Set();
    const add=x=>{const k=x.kind+':'+(x.provider||'')+':'+(x.model||'');if(!seen.has(k)){seen.add(k);list.push(x)}};
    const isSys=isSystemVoiceUser();
    const curIsManaged=cur&&cur.model&&(cur.model.indexOf('managed|')===0||(isAdmin&&typeof isAdminServerProv==='function'&&isAdminServerProv(splitM(cur.model)[0])));

    // Если активна подписка / админ и текущий чат на системном ключе — сразу используем платные системные модели
    if(isSys&&curIsManaged&&typeof serverVoice==='object'&&serverVoice&&serverVoice.stt){
      add({kind:'server-voice',model:'server-stt',label:(serverVoice.stt_label||'Сервер STT')+(isAdmin?'':' · Credits')});
    }

    // 1. Готовые BYOK-адаптеры: автоматически перебираем все подключённые ключи пользователя (Deepgram, Groq, OpenRouter, OpenAI, Gemini)
    const dg=S.providers.deepgram;
    if(dg&&dg.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('deepgram'))){
      add({kind:'byok-dg',provider:'deepgram',key:dg.key,model:'nova-3',label:'Deepgram Nova-3'});
    }
    const gq=S.providers.groq||findCustomByHost(/api\.groq\.com/i);
    if(gq&&gq.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('groq'))){
      add({kind:'direct-oai',provider:'groq',key:gq.key,base:(gq.base||PROV.groq.base).replace(/\/+$/,''),model:'whisper-large-v3-turbo',label:'Groq Whisper'});
    }
    const or=S.providers.openrouter;
    if(or&&or.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('openrouter'))){
      add({kind:'direct-or',provider:'openrouter',key:or.key,base:(or.base||PROV.openrouter.base).replace(/\/+$/,''),model:STT_FREE,label:'Transcribe 2 Pro'});
    }
    const cor=findCustomByHost(/openrouter\.ai/i);
    if(cor)add({kind:'direct-or',provider:'openrouter',key:cor.key,base:cor.base.replace(/\/+$/,''),model:STT_FREE,label:'Transcribe 2 Pro'});
    const oa=S.providers.openai||findCustomByHost(/api\.openai\.com/i);
    if(oa&&oa.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('openai'))){
      add({kind:'direct-oai',provider:'openai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'whisper-1',label:'OpenAI Whisper'});
    }
    const gm=S.providers.gemini;
    if(gm&&gm.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('gemini'))){
      add({kind:'direct-gem',provider:'gemini',key:gm.key,base:(gm.base||PROV.gemini.base).replace(/\/+$/,''),model:'gemini-2.5-flash',label:'Gemini Audio STT'});
    }

    // 2. Серверный голос:
    //    - для подписчиков/админа: платные/настроенные системные модели
    //    - для BYOK без STT-провайдера: мягкий автоматический fallback на бесплатные (free-tier) системные модели
    if(isSys){
      if(typeof serverVoice==='object'&&serverVoice&&serverVoice.stt){
        add({kind:'server-voice',model:'server-stt',label:(serverVoice.stt_label||'Сервер STT')+(isAdmin?'':' · Credits')});
      }else if(typeof isAdminServerProv==='function'&&isAdminServerProv('openai')){
        add({kind:'managed-oai',provider:'openai',model:'whisper-1',label:'OpenAI Whisper'});
      }else{
        const mp=managedProv();
        if(mp==='groq')add({kind:'managed-oai',model:'whisper-large-v3-turbo',label:'Groq Whisper'});
        else if(mp==='openrouter')add({kind:'managed-or',model:STT_FREE,label:'Transcribe 2 Pro'});
        else if(mp==='openai')add({kind:'managed-oai',model:'whisper-1',label:'OpenAI Whisper'});
      }
    }else if(typeof serverVoice==='object'&&serverVoice&&(serverVoice.byok_free_stt||serverVoice.stt)){
      add({kind:'server-voice-free',model:'free-stt',label:'Free STT'});
    }

    // 3. Встроенная диктовка браузера как последний резерв
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(SR)add({kind:'browser',label:'Диктовка'});
    return list;
  }
  function buildTtsChain(){
    const list=[],seen=new Set();
    const add=x=>{const k=x.kind+':'+(x.provider||'')+':'+(x.model||'');if(!seen.has(k)){seen.add(k);list.push(x)}};
    const isSys=isSystemVoiceUser();
    const curIsManaged=cur&&cur.model&&(cur.model.indexOf('managed|')===0||(isAdmin&&typeof isAdminServerProv==='function'&&isAdminServerProv(splitM(cur.model)[0])));

    if(isSys&&curIsManaged&&typeof serverVoice==='object'&&serverVoice&&serverVoice.tts){
      add({kind:'server-voice',model:'server-tts',label:(serverVoice.tts_label||'S3 Pro')+(isAdmin?'':' · Credits')});
    }

    // 1. Готовые BYOK-адаптеры: Deepgram, OpenRouter, OpenAI, Google Gemini
    const dg=S.providers.deepgram;
    if(dg&&dg.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('deepgram'))){
      add({kind:'byok-dg',provider:'deepgram',key:dg.key,model:'flux-olga-ru',label:'Deepgram Flux'});
    }
    const or=S.providers.openrouter;
    if(or&&or.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('openrouter'))){
      add({kind:'direct-or',provider:'openrouter',key:or.key,base:(or.base||PROV.openrouter.base).replace(/\/+$/,''),model:TTS_FREE,label:'S3 Pro'});
    }
    const cor=findCustomByHost(/openrouter\.ai/i);
    if(cor)add({kind:'direct-or',provider:'openrouter',key:cor.key,base:cor.base.replace(/\/+$/,''),model:TTS_FREE,label:'S3 Pro'});
    const oa=S.providers.openai||findCustomByHost(/api\.openai\.com/i);
    if(oa&&oa.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('openai'))){
      add({kind:'direct-oai',provider:'openai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'gpt-4o-mini-tts',label:'OpenAI Voice'});
    }
    const gm=S.providers.gemini;
    if(gm&&gm.key&&!(typeof isAdminServerProv==='function'&&isAdminServerProv('gemini'))){
      add({kind:'direct-gem',provider:'gemini',key:gm.key,base:(gm.base||PROV.gemini.base).replace(/\/+$/,''),model:'gemini-2.5-flash-preview-tts',label:'Gemini TTS'});
    }

    // 2. Серверный голос (подписка/админ — платный/настроенный, BYOK — мягкий бесплатный free-tier fallback)
    if(isSys){
      if(typeof serverVoice==='object'&&serverVoice&&serverVoice.tts){
        add({kind:'server-voice',model:'server-tts',label:(serverVoice.tts_label||'S3 Pro')+(isAdmin?'':' · Credits')});
      }else if(typeof isAdminServerProv==='function'&&isAdminServerProv('openai')){
        add({kind:'managed-oai',provider:'openai',model:'gpt-4o-mini-tts',label:'OpenAI Voice'});
      }else{
        const mp=managedProv();
        if(mp==='openrouter')add({kind:'managed-or',model:TTS_FREE,label:'S3 Pro'});
        else if(mp==='openai')add({kind:'managed-oai',model:'gpt-4o-mini-tts',label:'OpenAI Voice'});
      }
    }else if(typeof serverVoice==='object'&&serverVoice&&(serverVoice.byok_free_tts||serverVoice.tts)){
      add({kind:'server-voice-free',model:'free-tts',label:'Free TTS'});
    }

    // 3. Встроенный голос устройства как последний резерв
    add({kind:'browser',label:'Голос устройства'});
    return list;
  }

  function pickRecorderMime(){
    if(typeof MediaRecorder==='undefined')return null;
    const list=[
      ['audio/webm;codecs=opus','webm'],
      ['audio/webm','webm'],
      ['audio/mp4','m4a'],
      ['audio/ogg;codecs=opus','ogg'],
      ['audio/ogg','ogg']
    ];
    for(let i=0;i<list.length;i++){
      try{if(MediaRecorder.isTypeSupported(list[i][0]))return {mime:list[i][0],fmt:list[i][1]}}catch(e){}
    }
    return {mime:'',fmt:'webm'};
  }

  /* ---------- UI оверлея ---------- */
  function ensureDom(){
    if(V.el)return;
    const d=document.createElement('section');
    d.id='voiceOverlay';
    d.setAttribute('aria-label','Голосовой ассистент Live');
    d.innerHTML=
      '<div class="vo-center">'+
        '<button class="vo-orb-wrap" id="voOrb" type="button" aria-label="Голосовой ассистент">'+
          '<span class="vo-cloud-aura" aria-hidden="true"></span>'+
          '<span class="vo-cloud-stage" aria-hidden="true">'+
            '<span class="vo-cloud-body">'+
              '<svg class="vo-cloud-svg" viewBox="0 0 260 184" fill="none" xmlns="http://www.w3.org/2000/svg">'+
                '<defs>'+
                  '<radialGradient id="vcBack" cx="38%" cy="24%" r="72%">'+
                    '<stop offset="0%" stop-color="var(--c-mid)"/>'+
                    '<stop offset="58%" stop-color="var(--c-lo)"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)"/>'+
                  '</radialGradient>'+
                  '<radialGradient id="vcCrown" cx="34%" cy="20%" r="74%">'+
                    '<stop offset="0%" stop-color="var(--c-hi)"/>'+
                    '<stop offset="44%" stop-color="var(--c-mid)"/>'+
                    '<stop offset="82%" stop-color="var(--c-lo)"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)"/>'+
                  '</radialGradient>'+
                  '<radialGradient id="vcPuffL" cx="32%" cy="22%" r="72%">'+
                    '<stop offset="0%" stop-color="var(--c-hi)"/>'+
                    '<stop offset="48%" stop-color="var(--c-mid)"/>'+
                    '<stop offset="84%" stop-color="var(--c-lo)"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)"/>'+
                  '</radialGradient>'+
                  '<radialGradient id="vcPuffR" cx="36%" cy="22%" r="74%">'+
                    '<stop offset="0%" stop-color="var(--c-hi)"/>'+
                    '<stop offset="45%" stop-color="var(--c-mid)"/>'+
                    '<stop offset="82%" stop-color="var(--c-lo)"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)"/>'+
                  '</radialGradient>'+
                  '<linearGradient id="vcBelly" x1="50%" y1="0%" x2="50%" y2="100%">'+
                    '<stop offset="0%" stop-color="var(--c-mid)"/>'+
                    '<stop offset="52%" stop-color="var(--c-lo)"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)"/>'+
                  '</linearGradient>'+
                  '<radialGradient id="vcSpec" cx="50%" cy="50%" r="50%">'+
                    '<stop offset="0%" stop-color="#ffffff" stop-opacity=".92"/>'+
                    '<stop offset="55%" stop-color="#ffffff" stop-opacity=".34"/>'+
                    '<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>'+
                  '</radialGradient>'+
                  '<radialGradient id="vcAo" cx="50%" cy="88%" r="58%">'+
                    '<stop offset="0%" stop-color="var(--c-ao)" stop-opacity=".55"/>'+
                    '<stop offset="62%" stop-color="var(--c-ao)" stop-opacity=".16"/>'+
                    '<stop offset="100%" stop-color="var(--c-ao)" stop-opacity="0"/>'+
                  '</radialGradient>'+
                  '<radialGradient id="vcRim" cx="50%" cy="100%" r="55%">'+
                    '<stop offset="0%" stop-color="var(--c-rim)" stop-opacity=".52"/>'+
                    '<stop offset="100%" stop-color="var(--c-rim)" stop-opacity="0"/>'+
                  '</radialGradient>'+
                  '<filter id="vcSoft" x="-18%" y="-18%" width="136%" height="136%">'+
                    '<feGaussianBlur stdDeviation="3.4"/>'+
                  '</filter>'+
                  '<filter id="vcSpecBlur" x="-30%" y="-30%" width="160%" height="160%">'+
                    '<feGaussianBlur stdDeviation="6"/>'+
                  '</filter>'+
                '</defs>'+
                /* Задний объёмный слой облака */
                '<g opacity=".95">'+
                  '<circle cx="88" cy="86" r="40" fill="url(#vcBack)"/>'+
                  '<circle cx="176" cy="84" r="39" fill="url(#vcBack)"/>'+
                  '<circle cx="132" cy="58" r="42" fill="url(#vcBack)"/>'+
                '</g>'+
                /* Основная мягкая база и нижняя часть */
                '<rect x="34" y="92" width="192" height="62" rx="31" fill="url(#vcBelly)"/>'+
                /* Передние 3D-клубы с индивидуальным сферическим освещением */
                '<circle cx="64" cy="116" r="34" fill="url(#vcPuffL)"/>'+
                '<circle cx="196" cy="116" r="33" fill="url(#vcPuffR)"/>'+
                '<circle cx="96" cy="94" r="40" fill="url(#vcPuffL)"/>'+
                '<circle cx="168" cy="96" r="38" fill="url(#vcPuffR)"/>'+
                '<circle cx="132" cy="76" r="47" fill="url(#vcCrown)"/>'+
                /* Нижние мягкие передние клубы */
                '<circle cx="104" cy="122" r="31" fill="url(#vcPuffL)"/>'+
                '<circle cx="156" cy="122" r="31" fill="url(#vcPuffR)"/>'+
                '<circle cx="130" cy="118" r="34" fill="url(#vcCrown)"/>'+
                /* Мягкое затенение снизу (ambient occlusion) */
                '<ellipse cx="130" cy="144" rx="84" ry="18" fill="url(#vcAo)" filter="url(#vcSoft)"/>'+
                /* Солнечные блики на верхних клубах */
                '<ellipse cx="118" cy="53" rx="28" ry="17" transform="rotate(-14 118 53)" fill="url(#vcSpec)" filter="url(#vcSpecBlur)"/>'+
                '<ellipse cx="83" cy="76" rx="18" ry="11" transform="rotate(-18 83 76)" fill="url(#vcSpec)" filter="url(#vcSpecBlur)"/>'+
                '<ellipse cx="163" cy="78" rx="17" ry="10" transform="rotate(14 163 78)" fill="url(#vcSpec)" filter="url(#vcSpecBlur)"/>'+
                '<ellipse cx="56" cy="103" rx="13" ry="8" transform="rotate(-16 56 103)" fill="url(#vcSpec)" filter="url(#vcSpecBlur)"/>'+
                /* Нежный контровой рефлекс снизу по контуру */
                '<ellipse cx="130" cy="151" rx="68" ry="8" fill="url(#vcRim)" filter="url(#vcSoft)"/>'+
              '</svg>'+
            '</span>'+
          '</span>'+
          '<span class="vo-cloud-shadow" aria-hidden="true"></span>'+
        '</button>'+
        '<div class="vo-status" id="voStatus">Подключение…</div>'+
      '</div>'+
      '<div class="vo-controls">'+
        '<button class="vo-btn" id="voMute" type="button" aria-label="Микрофон">'+ic('mic',24)+'</button>'+
        '<button class="vo-btn vo-act" id="voAct" type="button" aria-label="Действие"></button>'+
        '<button class="vo-btn vo-end" id="voEnd" type="button" aria-label="Завершить">'+ic('x',26)+'</button>'+
      '</div>';
    $('#app').appendChild(d);
    V.el=d;
    V.orb=$('#voOrb');
    V.statusEl=$('#voStatus');
    V.btnMute=$('#voMute');
    V.btnAction=$('#voAct');
    V.btnEnd=$('#voEnd');

    V.btnEnd.addEventListener('click',()=>{hap('medium');closeVoice()});
    V.btnMute.addEventListener('click',()=>{hap();toggleMute()});
    V.btnAction.addEventListener('click',()=>{hap();onCenterAction()});
    V.orb.addEventListener('click',()=>{hap();onCenterAction()});
  }

  function ensureAudioEl(){
    if(V.audioEl)return V.audioEl;
    const a=document.createElement('audio');
    a.setAttribute('playsinline','');
    a.setAttribute('webkit-playsinline','');
    a.preload='auto';
    V.audioEl=a;
    return a;
  }

  function setState(st,customStatus){
    V.state=st;
    if(!V.el)return;
    V.el.dataset.state=st;
    const labels={
      idle:'Готов',
      listening:V.recording?'Слышу вас…':'Слушаю…',
      transcribing:'Распознаю…',
      thinking:'Думаю…',
      speaking:'Говорю…',
      muted:'Микрофон выключен',
      error:'Ошибка'
    };
    V.statusEl.textContent=customStatus||labels[st]||'';
    if(V.btnMute){
      V.btnMute.innerHTML=V.muted?ic('micOff',24):ic('mic',24);
      V.btnMute.classList.toggle('off',V.muted);
    }
    if(V.btnAction){
      if(st==='speaking'||st==='thinking'){
        V.btnAction.innerHTML=ic('stop',22)+'<span>Перебить</span>';
        V.btnAction.classList.add('on');
        V.btnAction.disabled=false;
      }else if(st==='listening'&&V.recording){
        V.btnAction.innerHTML=ic('up',22)+'<span>Отправить</span>';
        V.btnAction.classList.add('on');
        V.btnAction.disabled=false;
      }else if(st==='muted'){
        V.btnAction.innerHTML=ic('mic',22)+'<span>Вкл. микрофон</span>';
        V.btnAction.classList.remove('on');
        V.btnAction.disabled=false;
      }else if(st==='listening'){
        V.btnAction.innerHTML=ic('mic',22)+'<span>Говорить</span>';
        V.btnAction.classList.remove('on');
        V.btnAction.disabled=false;
      }else{
        V.btnAction.innerHTML=ic('wave',22)+'<span>Подождите…</span>';
        V.btnAction.classList.remove('on');
        V.btnAction.disabled=true;
      }
    }
  }

  /* ---------- Wake Lock ---------- */
  async function acquireWakeLock(){
    try{
      if(navigator.wakeLock&&navigator.wakeLock.request){
        V.wakeLock=await navigator.wakeLock.request('screen');
      }
    }catch(e){}
  }
  function releaseWakeLock(){
    try{if(V.wakeLock){V.wakeLock.release();V.wakeLock=null}}catch(e){}
  }

  function abToBase64(ab){
    const bytes=new Uint8Array(ab);
    let bin='';
    const step=0x8000;
    for(let i=0;i<bytes.length;i+=step){
      bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+step));
    }
    return btoa(bin);
  }

  /* ---------- инициализация микрофона и AudioContext ---------- */
  async function initAudioGraph(){
    if(V.sttCfg&&V.sttCfg.kind==='browser'){
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!V.ctx)V.ctx=new AC();
      if(V.ctx.state==='suspended')await V.ctx.resume();
      V.outAnalyser=V.ctx.createAnalyser();
      V.outAnalyser.fftSize=256;
      V.outAnalyser.connect(V.ctx.destination);
      return;
    }

    if(!navigator.mediaDevices||!navigator.mediaDevices.getUserMedia){
      throw new Error('Браузер не поддерживает запись с микрофона');
    }

    V.stream=await navigator.mediaDevices.getUserMedia({
      audio:{
        echoCancellation:true,
        noiseSuppression:true,
        autoGainControl:true
      }
    });

    const AC=window.AudioContext||window.webkitAudioContext;
    if(!V.ctx)V.ctx=new AC();
    if(V.ctx.state!=='running'){
      try{await V.ctx.resume()}catch(e){}
    }

    V.micSrc=V.ctx.createMediaStreamSource(V.stream);
    V.inAnalyser=V.ctx.createAnalyser();
    V.inAnalyser.fftSize=512;
    V.inAnalyser.smoothingTimeConstant=0.7;
    V.micSrc.connect(V.inAnalyser);

    V.outAnalyser=V.ctx.createAnalyser();
    V.outAnalyser.fftSize=256;
    V.outAnalyser.smoothingTimeConstant=0.75;
    V.outAnalyser.connect(V.ctx.destination);

    const recCfg=pickRecorderMime();
    if(!recCfg)throw new Error('Запись аудио (MediaRecorder) не поддерживается в этом клиенте');
    V.recMime=recCfg.mime;
    V.recFmt=recCfg.fmt;
  }

  /* ---------- управление записью MediaRecorder ---------- */
  function resetVad(){
    V.recording=false;
    V.manualRec=false;
    V.speechMs=0;
    V.silenceMs=0;
    V.calibMs=0;
    V.calibSum=0;
    V.calibN=0;
    V.lastFrameTs=performance.now();
  }

  function startRecording(isManual){
    if(!V.open||V.recording||!V.stream||V.muted)return;
    V.recBlobs=[];
    V.recording=true;
    V.manualRec=!!isManual;
    V.speechMs=0;
    V.silenceMs=0;
    try{
      const opts=V.recMime?{mimeType:V.recMime}:undefined;
      const rec=new MediaRecorder(V.stream,opts);
      V.recorder=rec;
      rec.ondataavailable=e=>{if(e.data&&e.data.size>0)V.recBlobs.push(e.data)};
      rec.start(200);
      setState('listening',isManual?'Говорите… (нажмите чтобы отправить)':'Слышу вас…');
    }catch(e){
      V.recording=false;
      V.recorder=null;
      setState('error','Не удалось начать запись');
    }
  }

  function cancelRecording(){
    const rec=V.recorder;
    V.recorder=null;
    V.recording=false;
    V.manualRec=false;
    V.recBlobs=[];
    if(rec&&rec.state!=='inactive'){
      rec.onstop=null;
      try{rec.stop()}catch(e){}
    }
  }

  function stopAndTranscribe(){
    if(!V.open||!V.recording||!V.recorder)return;
    const rec=V.recorder;
    V.recorder=null;
    V.recording=false;
    V.manualRec=false;
    const myTurn=++V.turnId;
    setState('transcribing');

    const finalize=async()=>{
      if(!V.open||myTurn!==V.turnId)return;
      const mime=rec.mimeType||V.recMime||'audio/webm';
      const blob=new Blob(V.recBlobs,{type:mime});
      V.recBlobs=[];
      if(blob.size<900){
        startListening();
        return;
      }
      const fmt=/mp4|m4a/i.test(mime)?'m4a':(/ogg/i.test(mime)?'ogg':(/wav/i.test(mime)?'wav':'webm'));
      const turnKey='v'+Date.now().toString(36)+Math.random().toString(36).slice(2,7);
      V.billingTurn=turnKey;
      try{
        const ab=await blob.arrayBuffer();
        const text=await transcribeAudio(ab,fmt,mime,turnKey);
        if(!V.open||myTurn!==V.turnId)return;
        const clean=cleanSttText(text);
        if(!clean||clean.length<2){
          setState('listening','Не расслышал, повторите…');
          setTimeout(()=>{if(V.open&&V.state==='listening'&&!V.recording)setState('listening')},1400);
          return;
        }
        await handleUserText(clean,turnKey);
      }catch(e){
        if(!V.open||myTurn!==V.turnId)return;
        const em=(e&&e.message)?e.message:'ошибка распознавания';
        toast('Не удалось распознать речь: '+em.slice(0,95));
        setState('error','Ошибка распознавания');
        setTimeout(()=>{if(V.open&&myTurn===V.turnId)startListening()},2200);
      }
    };

    if(rec.state==='inactive'){
      finalize();
    }else{
      rec.onstop=finalize;
      try{rec.stop()}catch(e){finalize()}
    }
  }

  function cleanSttText(raw){
    return String(raw||'')
      .replace(/<\|[^|<>]{1,64}\|>/g,' ')
      .replace(/\s+/g,' ')
      .trim();
  }

  /* ---------- Web Speech fallback (если нет STT API-ключа) ---------- */
  function startBrowserStt(){
    stopBrowserStt();
    if(!V.open||V.muted)return;
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(!SR){setState('error','Нет доступа к распознаванию речи');return}
    const r=new SR();
    r.lang='ru-RU';
    r.interimResults=true;
    r.continuous=false;
    V.srRec=r;
    V.srText='';
    r.onresult=e=>{
      let t='';
      for(let i=0;i<e.results.length;i++)t+=e.results[i][0].transcript;
      V.srText=t.trim();
      if(V.srText){
        V.userText=V.srText;
        if(!V.recording){V.recording=true;setState('listening','Слышу вас…')}
      }
    };
    r.onend=()=>{
      if(V.srRec!==r)return;
      V.srRec=null;
      if(!V.open||V.state!=='listening')return;
      const said=cleanSttText(V.srText);
      V.srText='';
      V.recording=false;
      if(said)handleUserText(said);
      else if(!V.muted)setTimeout(()=>{if(V.open&&V.state==='listening'&&!V.muted)startBrowserStt()},250);
    };
    r.onerror=ev=>{
      if(V.srRec!==r)return;
      V.srRec=null;
      const err=ev&&ev.error;
      if(err==='not-allowed'||err==='service-not-allowed'){
        setState('error','Диктовка недоступна в этом клиенте — подключите OpenRouter, Groq или OpenAI');
        return;
      }
      if(V.open&&V.state==='listening'&&!V.muted){
        setTimeout(()=>{if(V.open&&V.state==='listening'&&!V.muted)startBrowserStt()},600);
      }
    };
    try{r.start()}catch(e){}
  }
  function stopBrowserStt(){
    if(V.srRec){const r=V.srRec;V.srRec=null;try{r.abort()}catch(e){}}
  }

  const VOICE_OVERLOAD_MSG='Голосовой режим сейчас перегружен, попробуйте чуть позже или подключите тариф';

  function b64ToBytes(b64){
    const bin=atob(b64),out=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
    return out;
  }
  function pcm16ToWav(pcmBytes,sampleRate){
    const rate=sampleRate||24000,numCh=1,bits=16;
    const byteRate=rate*numCh*(bits/8),blockAlign=numCh*(bits/8);
    const buf=new ArrayBuffer(44+pcmBytes.byteLength);
    const v=new DataView(buf);
    const str=(off,s)=>{for(let i=0;i<s.length;i++)v.setUint8(off+i,s.charCodeAt(i))};
    str(0,'RIFF');v.setUint32(4,36+pcmBytes.byteLength,true);str(8,'WAVE');
    str(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,numCh,true);
    v.setUint32(24,rate,true);v.setUint32(28,byteRate,true);v.setUint16(32,blockAlign,true);v.setUint16(34,bits,true);
    str(36,'data');v.setUint32(40,pcmBytes.byteLength,true);
    new Uint8Array(buf,44).set(pcmBytes);
    return buf;
  }

  /* ---------- отправка аудио в STT с авто-переключением при 402/401/403/429 ---------- */
  async function callSttBackend(cfg,ab,fmt,mime,turnKey){
    let res;
    if(cfg.kind==='server-voice'||cfg.kind==='server-voice-free'){
      const b64=abToBase64(ab);
      const qs=cfg.kind==='server-voice-free'?'?byok_fallback=1':'';
      const cid=(typeof cur==='object'&&cur&&cur.id)?String(cur.id):'';
      const ctitle=(typeof cur==='object'&&cur&&cur.title)?String(cur.title).slice(0,80):'';
      res=await voiceApiFetch('/voice/stt'+qs,JSON.stringify({input_audio:{data:b64,format:fmt},turn_id:turnKey||'',chat_id:cid,chat_title:ctitle}));
    }else if(cfg.kind==='byok-dg'){
      const b64=abToBase64(ab);
      res=await voiceApiFetch('/byok/voice/stt',JSON.stringify({provider:'deepgram',api_key:cfg.key||'',model:cfg.model||'nova-3',input_audio:{data:b64,format:fmt}}));
    }else if(cfg.kind==='direct-gem'){
      const b64=abToBase64(ab);
      const gmMime=mime||(fmt==='m4a'?'audio/mp4':fmt==='ogg'?'audio/ogg':fmt==='wav'?'audio/wav':'audio/webm');
      res=await fetch(cfg.base+'/models/'+encodeURIComponent(cfg.model)+':generateContent?key='+encodeURIComponent(cfg.key),{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          contents:[{role:'user',parts:[
            {inline_data:{mime_type:gmMime.split(';')[0],data:b64}},
            {text:'Transcribe the spoken audio verbatim in its original language. Output ONLY the transcript text, without quotes or commentary.'}
          ]}],
          generationConfig:{temperature:0,maxOutputTokens:512}
        })
      });
      if(!res.ok){
        let msg='HTTP '+res.status,code='';
        try{const j=await res.json();msg=(j.error&&(j.error.message||j.error))||j.message||msg;code=j.code||''}catch(e){}
        const err=new Error(msg);err.status=res.status;err.code=code;throw err;
      }
      const j=await res.json();
      const parts=j&&j.candidates&&j.candidates[0]&&j.candidates[0].content&&j.candidates[0].content.parts;
      return Array.isArray(parts)?parts.map(x=>(x&&x.text)||'').join(' ').trim():'';
    }else if(cfg.kind==='managed-or'||cfg.kind==='managed-oai'){
      const b64=abToBase64(ab);
      const body=JSON.stringify({model:cfg.model,input_audio:{data:b64,format:fmt},language:'ru'});
      res=await managedFetch('stt',cfg.model,body,undefined,'',cfg.provider||'');
    }else if(cfg.kind==='direct-or'){
      const b64=abToBase64(ab);
      res=await fetch(cfg.base+'/audio/transcriptions',{
        method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key},
        body:JSON.stringify({model:cfg.model,input_audio:{data:b64,format:fmt}})
      });
    }else{
      const fd=new FormData();
      fd.append('file',new Blob([ab],{type:mime||'audio/webm'}),'audio.'+fmt);
      fd.append('model',cfg.model);
      fd.append('language','ru');
      res=await fetch(cfg.base+'/audio/transcriptions',{
        method:'POST',
        headers:{Authorization:'Bearer '+cfg.key},
        body:fd
      });
    }
    if(!res.ok){
      let msg='HTTP '+res.status,code='';
      try{const j=await res.json();msg=(j.error&&(j.error.message||j.error))||j.message||msg;code=j.code||''}catch(e){}
      const err=new Error(msg);
      err.status=res.status;
      err.code=code;
      throw err;
    }
    if(cfg.kind==='server-voice'&&typeof loadWallet==='function'){
      try{if(typeof WAL==='object'&&WAL)WAL.ts=0;setTimeout(()=>loadWallet(true).catch(()=>{}),450)}catch(e){}
    }
    const j=await res.json();
    return (j&&typeof j.text==='string')?j.text:'';
  }

  async function transcribeAudio(ab,fmt,mime,turnKey){
    const chain=V.sttChain&&V.sttChain.length?V.sttChain:(V.sttCfg?[V.sttCfg]:[]);
    if(!chain.length)throw new Error('STT не настроен');
    let lastErr=null,overloaded=false;
    for(let i=0;i<chain.length;i++){
      const cfg=chain[i];
      if(cfg.kind==='browser'){
        if(overloaded)throw new Error(VOICE_OVERLOAD_MSG);
        V.sttCfg=cfg;
        V.sttChain=[cfg];
        toast('Переключено на встроенную диктовку');
        return '';
      }
      try{
        const text=await callSttBackend(cfg,ab,fmt,mime,turnKey);
        if(cfg!==V.sttCfg)V.sttCfg=cfg;
        return text;
      }catch(e){
        lastErr=e;
        if(e&&e.code==='voice_overloaded'){
          overloaded=true;
          throw new Error(VOICE_OVERLOAD_MSG);
        }
        // если закончились VEYRA Credits на серверном голосе — сразу сообщаем, не скрываем ошибку
        if(cfg.kind==='server-voice'&&e&&e.code==='no_credits')throw e;
        if(cfg.kind==='server-voice-free'&&e&&(e.status===429||e.code==='rate')){
          overloaded=true;
          throw new Error(VOICE_OVERLOAD_MSG);
        }
        const msg=String((e&&e.message)||'');
        if(e&&(e.status===402||e.status===401||e.status===403||e.status===429||e.status===400||e.status===404||e.status>=500||/no credits|insufficient|quota|billing|balance|not found|unsupported/i.test(msg))){
          chain.splice(i,1);i--;
          continue;
        }
        throw e;
      }
    }
    if(overloaded)throw new Error(VOICE_OVERLOAD_MSG);
    if(lastErr&&/0\.50|balance.*audio/i.test(lastErr.message||'')){
      throw new Error('OpenRouter требует минимум $0.50 на балансе для аудио (сами free-модели бесплатны). Пополните OpenRouter от $0.50 или добавьте бесплатный ключ Groq в настройках.');
    }
    throw lastErr||new Error('Не удалось распознать речь');
  }

  /* ---------- очистка markdown и нарезка предложений для TTS ---------- */
  function cleanForSpeech(raw){
    return String(raw||'')
      .replace(/```[\s\S]*?```/g,' код в чате. ')
      .replace(/`([^`]+)`/g,'$1')
      .replace(/!\[[^\]]*\]\([^)]+\)/g,'')
      .replace(/\[([^\]]+)\]\([^)]+\)/g,'$1')
      .replace(/https?:\/\/\S+/g,'')
      .replace(/^#{1,6}\s+/gm,'')
      .replace(/[*_~>|]/g,'')
      .replace(/^\s*[-•]\s+/gm,'')
      .replace(/\s+/g,' ')
      .trim();
  }

  function getTtsSpeed(){
    const raw=(typeof serverVoice==='object'&&serverVoice&&serverVoice.tts_speed!=null)?Number(serverVoice.tts_speed):1.15;
    if(!Number.isFinite(raw))return 1.15;
    return Math.min(1.6,Math.max(0.8,Math.round(raw*100)/100));
  }

  function clearFlushTimer(){
    if(V.flushTimer){clearTimeout(V.flushTimer);V.flushTimer=null}
  }

  function scheduleStallFlush(turnId){
    clearFlushTimer();
    if(!V.open||turnId!==V.turnId||V.genDone)return;
    const ticks=(V.textBuf.match(/```/g)||[]).length;
    if(ticks%2===1)return;
    if(V.textBuf.trim().length<16)return;
    // Если очередь пуста или заканчивается, а LLM долго не ставит точку — отправляем накопленный фрагмент без застревания
    const delay=V.ttsQueue.length===0?580:1150;
    V.flushTimer=setTimeout(()=>{
      V.flushTimer=null;
      if(!V.open||turnId!==V.turnId||V.genDone)return;
      if(V.ttsQueue.length>0)return;
      const t=(V.textBuf.match(/```/g)||[]).length;
      if(t%2===1)return;
      const buf=V.textBuf;
      if(buf.trim().length<14)return;
      const cutSpace=buf.lastIndexOf(' ');
      const cut=cutSpace>=12?cutSpace+1:buf.length;
      const piece=cleanForSpeech(buf.slice(0,cut));
      V.textBuf=buf.slice(cut);
      if(piece){
        V.firstChunkSent=true;
        V.chunkIdx++;
        enqueueTts(piece,turnId);
      }
    },delay);
  }

  function feedTtsStream(delta,turnId){
    if(!V.open||turnId!==V.turnId)return;
    V.replyText+=delta;
    V.textBuf+=delta;

    const ticks=(V.textBuf.match(/```/g)||[]).length;
    if(ticks%2===1)return;

    while(V.textBuf.length){
      let cut=-1;
      const ci=V.chunkIdx;
      if(ci===0){
        // 1-я фраза: быстро стартуем, но достаточно длинная (~14–60 симв.), чтобы успел подгрузиться 2-й чанк
        const sentRe=/[.!?…]+(?:\s+|\n|$)|\n+/g;
        let m;
        while((m=sentRe.exec(V.textBuf))!==null){
          const end=m.index+m[0].length;
          if(end>=14){cut=end;break}
        }
        if(cut<0&&V.textBuf.length>=32){
          const clauseRe=/[,;:—–]+(?:\s+|$)/g;
          while((m=clauseRe.exec(V.textBuf))!==null){
            const end=m.index+m[0].length;
            if(end>=26){cut=end;break}
          }
        }
        if(cut<0&&V.textBuf.length>=62){
          const space=V.textBuf.lastIndexOf(' ',62);
          cut=space>=28?space+1:62;
        }
      }else if(ci===1){
        // 2-я фраза: короткая, чтобы загрузиться ДО конца 1-й фразы и не создавать паузу
        const minC=28,maxC=82;
        const sentRe=/[.!?…]+(?:\s+|\n|$)|\n+/g;
        let m;
        while((m=sentRe.exec(V.textBuf))!==null){
          const end=m.index+m[0].length;
          if(end>=minC){cut=end;break}
        }
        if(cut<0&&V.textBuf.length>=48){
          const clauseRe=/[,;:—–]+(?:\s+|$)/g;
          while((m=clauseRe.exec(V.textBuf))!==null){
            const end=m.index+m[0].length;
            if(end>=40){cut=end;break}
          }
        }
        if(cut<0&&V.textBuf.length>=maxC){
          const space=V.textBuf.lastIndexOf(' ',maxC);
          cut=space>=minC?space+1:maxC;
        }
      }else{
        // 3-я и далее: плавно увеличиваем размер буфера (50..115, затем 75..150)
        const minNext=ci===2?48:75;
        const maxNext=ci===2?115:150;
        if(V.textBuf.length<minNext)break;
        const sentRe=/[.!?…]+(?:\s+|\n|$)|\n+/g;
        let m;
        while((m=sentRe.exec(V.textBuf))!==null){
          const end=m.index+m[0].length;
          if(end>=minNext){cut=end;break}
        }
        if(cut<0&&V.textBuf.length>=maxNext){
          const comma=V.textBuf.lastIndexOf(',',maxNext);
          const space=V.textBuf.lastIndexOf(' ',maxNext);
          cut=comma>=minNext?comma+1:(space>=minNext?space+1:maxNext);
        }
      }
      if(cut<0)break;
      const piece=cleanForSpeech(V.textBuf.slice(0,cut));
      V.textBuf=V.textBuf.slice(cut);
      if(piece){
        V.firstChunkSent=true;
        V.chunkIdx++;
        clearFlushTimer();
        enqueueTts(piece,turnId);
      }
    }
    if(V.textBuf.trim().length>=16)scheduleStallFlush(turnId);
  }

  function flushTtsStream(turnId){
    clearFlushTimer();
    if(!V.open||turnId!==V.turnId)return;
    const rest=cleanForSpeech(V.textBuf);
    V.textBuf='';
    if(rest){V.chunkIdx++;enqueueTts(rest,turnId)}
    V.genDone=true;
    checkTurnFinished(turnId);
  }

  /* ---------- TTS очередь + предзагрузка и преддекодирование следующего чанка ---------- */
  function enqueueTts(text,turnId){
    if(!V.open||turnId!==V.turnId||!text)return;
    const spd=getTtsSpeed();
    const promise=fetchTtsAudio(text,turnId).then(async res=>{
      if(!res||!res.ab||!V.open||turnId!==V.turnId)return res;
      if(Math.abs(spd-1)<0.01&&V.ctx){
        try{
          if(V.ctx.state!=='running')await V.ctx.resume();
          res.audioBuf=await V.ctx.decodeAudioData(res.ab.slice(0));
        }catch(e){}
      }
      return res;
    });
    const item={text:text,turnId:turnId,promise:promise};
    V.ttsQueue.push(item);
    if(!V.playing)drainTtsQueue(turnId);
  }

  async function fetchTtsAudio(text,turnId){
    const chain=V.ttsChain&&V.ttsChain.length?V.ttsChain:(V.ttsCfg?[V.ttsCfg]:[{kind:'browser',label:'Голос устройства'}]);
    const signal=V.ttsAbort?V.ttsAbort.signal:undefined;
    let lastErr='',lastLbl='',overloaded=false;
    for(let i=0;i<chain.length;i++){
      const cfg=chain[i];
      if(!cfg||cfg.kind==='browser'){
        V.ttsCfg=cfg||{kind:'browser',label:'Голос устройства'};
        if(overloaded&&!V.ttsErrShown){
          V.ttsErrShown=true;
          toast(VOICE_OVERLOAD_MSG);
        }else if(lastErr&&!V.ttsErrShown){
          V.ttsErrShown=true;
          toast('Озвучка ('+lastLbl+'): '+lastErr.slice(0,95));
        }
        return {browser:true,text:text};
      }
      const isFish=/fish-audio/i.test(cfg.model||'');
      const sendDirectOr=async(withVoice)=>{
        const p={model:cfg.model,input:text,response_format:'mp3'};
        if(withVoice&&isFish)p.voice=DEFAULT_FISH_VOICE;
        return fetch(cfg.base+'/audio/speech',{
          method:'POST',
          signal:signal,
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key},
          body:JSON.stringify(p)
        });
      };
      try{
        let res;
        if(cfg.kind==='server-voice'||cfg.kind==='server-voice-free'){
          const qs=cfg.kind==='server-voice-free'?'?byok_fallback=1':'';
          const cid=(typeof cur==='object'&&cur&&cur.id)?String(cur.id):'';
          const ctitle=(typeof cur==='object'&&cur&&cur.title)?String(cur.title).slice(0,80):'';
          res=await voiceApiFetch('/voice/tts'+qs,JSON.stringify({input:text,response_format:'mp3',turn_id:V.billingTurn||'',chat_id:cid,chat_title:ctitle}),signal);
        }else if(cfg.kind==='byok-dg'){
          res=await voiceApiFetch('/byok/voice/tts',JSON.stringify({provider:'deepgram',api_key:cfg.key||'',voice:cfg.model||'flux-olga-ru',input:text}),signal);
        }else if(cfg.kind==='direct-gem'){
          res=await fetch(cfg.base+'/models/'+encodeURIComponent(cfg.model)+':generateContent?key='+encodeURIComponent(cfg.key),{
            method:'POST',
            signal:signal,
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({
              contents:[{role:'user',parts:[{text:text}]}],
              generationConfig:{
                responseModalities:['AUDIO'],
                speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName:'Aoede'}}}
              }
            })
          });
          if(!res.ok){
            let errTxt='HTTP '+res.status;
            try{const j=await res.json();errTxt=(j.error&&(j.error.message||j.error))||errTxt}catch(e){}
            lastErr=errTxt;lastLbl=cfg.label||'Gemini TTS';
            chain.splice(i,1);i--;
            continue;
          }
          const gj=await res.json();
          const parts=gj&&gj.candidates&&gj.candidates[0]&&gj.candidates[0].content&&gj.candidates[0].content.parts;
          const aPart=Array.isArray(parts)?parts.find(x=>x&&(x.inlineData||x.inline_data)):null;
          const idata=aPart&&(aPart.inlineData||aPart.inline_data);
          if(!idata||!idata.data){chain.splice(i,1);i--;continue}
          const mt=String(idata.mimeType||idata.mime_type||'audio/L16;rate=24000');
          const bytes=b64ToBytes(idata.data);
          if(!V.open||turnId!==V.turnId||!bytes.byteLength)return null;
          if(cfg!==V.ttsCfg)V.ttsCfg=cfg;
          if(/pcm|l16/i.test(mt)){
            const rm=mt.match(/rate=(\d+)/i);
            return {ab:pcm16ToWav(bytes,rm?parseInt(rm[1],10):24000),mime:'audio/wav'};
          }
          return {ab:bytes.buffer,mime:mt};
        }else if(cfg.kind==='managed-or'||cfg.kind==='managed-oai'){
          const p={model:cfg.model,input:text,response_format:'mp3'};
          if(isFish)p.voice=DEFAULT_FISH_VOICE;
          res=await managedFetch('tts',cfg.model,JSON.stringify(p),signal,'',cfg.provider||'');
          if(res.status===400&&p.voice){
            delete p.voice;
            res=await managedFetch('tts',cfg.model,JSON.stringify(p),signal,'',cfg.provider||'');
          }
        }else{
          res=await sendDirectOr(true);
          if(res.status===400&&isFish)res=await sendDirectOr(false);
        }
        if(!res.ok){
          let errTxt='HTTP '+res.status,code='';
          try{const j=await res.json();errTxt=(j.error&&(j.error.message||j.error))||j.message||errTxt;code=j.code||''}catch(e){}
          lastErr=errTxt;lastLbl=cfg.label||'TTS';
          if(code==='voice_overloaded'||(cfg.kind==='server-voice-free'&&(res.status===429||code==='rate'))){
            overloaded=true;
            if(!V.ttsErrShown){
              V.ttsErrShown=true;
              toast(VOICE_OVERLOAD_MSG);
            }
            return {browser:true,text:text};
          }
          if(cfg.kind!=='server-voice'&&(res.status===401||res.status===402||res.status===403||res.status===429||res.status===400||res.status===404||res.status>=500||/no credits|insufficient|quota|billing|balance/i.test(errTxt))){
            chain.splice(i,1);i--;
            continue;
          }
          if(!V.ttsErrShown){
            V.ttsErrShown=true;
            toast('Озвучка ('+lastLbl+'): '+errTxt.slice(0,95));
          }
          return {browser:true,text:text};
        }
        if(cfg!==V.ttsCfg)V.ttsCfg=cfg;
        if(cfg.kind==='server-voice'&&typeof loadWallet==='function'){
          try{if(typeof WAL==='object'&&WAL)WAL.ts=0;setTimeout(()=>loadWallet(true).catch(()=>{}),450)}catch(e){}
        }
        const ct=res.headers.get('Content-Type')||'audio/mpeg';
        const ab=await res.arrayBuffer();
        if(!V.open||turnId!==V.turnId||!ab.byteLength)return null;
        return {ab:ab,mime:ct};
      }catch(e){
        if(signal&&signal.aborted)return null;
        lastErr=(e&&e.message)?e.message:'сеть';lastLbl=cfg.label||'TTS';
        if(cfg.kind!=='server-voice'&&i+1<chain.length){
          continue;
        }
        if(!V.ttsErrShown){
          V.ttsErrShown=true;
          toast('Озвучка недоступна: '+lastErr.slice(0,70));
        }
        return {browser:true,text:text};
      }
    }
    return {browser:true,text:text};
  }

  async function drainTtsQueue(turnId){
    if(V.playing)return;
    V.playing=true;
    while(V.open&&turnId===V.turnId&&V.ttsQueue.length){
      const item=V.ttsQueue.shift();
      let res=null;
      try{res=await item.promise}catch(e){res=null}
      if(!V.open||turnId!==V.turnId)break;
      if(!res)continue;
      if(V.state!=='speaking')setState('speaking');
      if(res.ab){
        await playAudioBytes(res.ab,res.mime,turnId,res.audioBuf||null);
      }else if(res.browser&&res.text){
        await playBrowserSpeech(res.text,turnId);
      }
    }
    V.playing=false;
    V.playingViaEl=false;
    checkTurnFinished(turnId);
  }

  async function playAudioBytes(ab,mime,turnId,preBuf){
    if(!V.open||turnId!==V.turnId)return;
    const speed=getTtsSpeed();
    // При скорости 1.0× используем WebAudio (с преддекодированным AudioBuffer и живым анализатором сферы)
    if(Math.abs(speed-1)<0.01&&V.ctx){
      try{
        if(V.ctx.state!=='running')await V.ctx.resume();
        const audioBuf=preBuf||await V.ctx.decodeAudioData(ab.slice(0));
        if(!V.open||turnId!==V.turnId)return;
        V.playingViaEl=false;
        await new Promise(resolve=>{
          const src=V.ctx.createBufferSource();
          src.buffer=audioBuf;
          src.connect(V.outAnalyser||V.ctx.destination);
          V.curSource=src;
          src.onended=()=>{if(V.curSource===src)V.curSource=null;resolve()};
          try{src.start(0)}catch(e){V.curSource=null;resolve()}
        });
        return;
      }catch(e){}
    }
    // При ускоренной/замедленной озвучке (или fallback на iOS) играем через <audio> с preservesPitch=true — без искажения тембра
    await new Promise(resolve=>{
      if(!V.open||turnId!==V.turnId){resolve();return}
      const a=ensureAudioEl();
      const url=URL.createObjectURL(new Blob([ab],{type:mime||'audio/mpeg'}));
      V.playingViaEl=true;
      const done=()=>{
        a.onended=null;a.onerror=null;
        V.playingViaEl=false;
        try{URL.revokeObjectURL(url)}catch(e){}
        resolve();
      };
      a.onended=done;
      a.onerror=done;
      a.src=url;
      try{a.preservesPitch=true;a.webkitPreservesPitch=true;a.mozPreservesPitch=true}catch(e){}
      try{a.defaultPlaybackRate=speed;a.playbackRate=speed}catch(e){}
      a.play().then(()=>{try{a.playbackRate=speed}catch(e){}}).catch(done);
    });
  }

  function playBrowserSpeech(text,turnId){
    return new Promise(resolve=>{
      if(!V.open||turnId!==V.turnId||!window.speechSynthesis){resolve();return}
      try{
        const u=new SpeechSynthesisUtterance(text);
        u.lang='ru-RU';
        u.rate=getTtsSpeed();
        u.onend=resolve;
        u.onerror=resolve;
        window.speechSynthesis.speak(u);
      }catch(e){resolve()}
    });
  }

  function stopPlayback(){
    clearFlushTimer();
    if(V.ttsAbort){try{V.ttsAbort.abort()}catch(e){}V.ttsAbort=null}
    V.ttsQueue.length=0;
    if(V.curSource){
      const s=V.curSource;V.curSource=null;
      try{s.onended=null;s.stop()}catch(e){}
    }
    if(V.audioEl){
      try{V.audioEl.pause();V.audioEl.currentTime=0;V.audioEl.onended=null;V.audioEl.onerror=null}catch(e){}
    }
    try{window.speechSynthesis&&window.speechSynthesis.cancel()}catch(e){}
    V.playing=false;
    V.playingViaEl=false;
  }

  function checkTurnFinished(turnId){
    if(!V.open||turnId!==V.turnId)return;
    if(V.genDone&&!V.playing&&V.ttsQueue.length===0){
      startListening();
    }
  }

  /* ---------- отправка распознанного текста в текущий чат + LLM ---------- */
  async function handleUserText(text,turnKey){
    if(!V.open)return;
    const myTurn=V.turnId;
    const bTurn=turnKey||('v'+Date.now().toString(36)+Math.random().toString(36).slice(2,7));
    V.billingTurn=bTurn;
    V.userText=text;
    V.replyText='';
    V.textBuf='';
    V.firstChunkSent=false;
    V.chunkIdx=0;
    clearFlushTimer();
    V.genDone=false;
    V.ttsAbort=new AbortController();
    setState('thinking');

    const um={role:'user',content:text,timestamp:Date.now()};
    cur.messages.push(um);
    if(cur.messages.length===1)cur.title=text.replace(/\s+/g,' ').slice(0,42);
    if(S.chats.indexOf(cur)<0)S.chats.unshift(cur);
    cur.updated=Date.now();
    S.lastModel=cur.model;
    save();
    if(typeof syncPushChat==='function')syncPushChat(cur);
    if(busy)stopGen();

    generate({
      checked:true,
      voice:true,
      voiceTurn:bTurn,
      onDelta:d=>feedTtsStream(d,myTurn),
      onDone:g=>{
        if(!V.open||myTurn!==V.turnId)return;
        if(g&&g.err&&!g.stopped){
          const em=(g.err&&(g.err.message||g.err.raw))||'Ошибка модели';
          toast(em.slice(0,95));
          setState('error','Не удалось получить ответ');
          setTimeout(()=>{if(V.open&&myTurn===V.turnId)startListening()},2400);
          return;
        }
        flushTtsStream(myTurn);
      }
    });
  }

  /* ---------- управление состояниями ---------- */
  function startListening(){
    if(!V.open)return;
    stopPlayback();
    cancelRecording();
    resetVad();
    if(V.muted){
      setState('muted');
      return;
    }
    setState('listening');
    if(V.sttCfg&&V.sttCfg.kind==='browser')startBrowserStt();
  }

  function interrupt(){
    if(!V.open)return;
    V.turnId++;
    stopPlayback();
    stopBrowserStt();
    cancelRecording();
    if(busy)stopGen();
    V.textBuf='';
    V.genDone=true;
    startListening();
  }

  function toggleMute(){
    if(!V.open)return;
    V.muted=!V.muted;
    if(V.muted){
      stopBrowserStt();
      cancelRecording();
      if(V.state==='listening')setState('muted');
      else setState(V.state);
    }else{
      if(V.state==='muted'||V.state==='listening')startListening();
      else setState(V.state);
    }
  }

  function onCenterAction(){
    if(!V.open)return;
    if(V.state==='speaking'||V.state==='thinking'){
      interrupt();
    }else if(V.state==='listening'){
      if(V.sttCfg&&V.sttCfg.kind==='browser'){
        if(V.recording&&V.srRec){try{V.srRec.stop()}catch(e){}}
        else startBrowserStt();
      }else if(V.recording){
        stopAndTranscribe();
      }else{
        startRecording(true);
      }
    }else if(V.state==='muted'){
      toggleMute();
    }else if(V.state==='error'){
      startListening();
    }
  }

  /* ---------- цикл анимации + VAD через AnalyserNode ---------- */
  function startLoop(){
    const inBuf=new Uint8Array(256);
    const outBuf=new Uint8Array(128);
    V.lastFrameTs=performance.now();

    const step=(now)=>{
      if(!V.open)return;
      const dt=Math.min(100,Math.max(8,now-V.lastFrameTs));
      V.lastFrameTs=now;

      let level=0;
      if(V.state==='speaking'&&V.outAnalyser&&!V.playingViaEl){
        V.outAnalyser.getByteTimeDomainData(outBuf);
        let sum=0;
        for(let i=0;i<outBuf.length;i++){const v=(outBuf[i]-128)/128;sum+=v*v}
        level=Math.min(1,Math.sqrt(sum/outBuf.length)*4.5);
      }else if(V.state==='speaking'){
        level=0.32+0.18*Math.sin(now/140);
      }else if(V.state==='listening'&&!V.muted&&V.inAnalyser){
        V.inAnalyser.getByteTimeDomainData(inBuf);
        let sum=0;
        for(let i=0;i<inBuf.length;i++){const v=(inBuf[i]-128)/128;sum+=v*v}
        const rms=Math.sqrt(sum/inBuf.length);
        level=Math.min(1,rms*6.5);

        if(V.sttCfg&&V.sttCfg.kind!=='browser'){
          if(!V.recording&&V.calibMs<320){
            V.calibMs+=dt;V.calibSum+=rms;V.calibN++;
            V.noiseFloor=Math.min(0.025,Math.max(0.003,(V.calibSum/V.calibN)*1.05));
          }
          const startThr=Math.max(0.009,V.noiseFloor*2.1);
          const keepThr=Math.max(0.006,V.noiseFloor*1.5);

          if(!V.recording){
            if(V.calibMs>=320){
              if(rms>=startThr){
                startRecording(false);
              }else{
                V.noiseFloor=V.noiseFloor*0.97+Math.min(rms,0.02)*0.03;
              }
            }
          }else{
            if(rms>=keepThr){
              V.speechMs+=dt;
              V.silenceMs=0;
            }else{
              V.silenceMs+=dt;
            }
            const silLimit=V.manualRec?2200:850;
            if((V.silenceMs>=silLimit&&V.speechMs>=280)||V.speechMs+V.silenceMs>=28000){
              stopAndTranscribe();
            }
          }
        }
      }else if(V.state==='thinking'||V.state==='transcribing'){
        level=0.22+0.14*Math.sin(now/260);
      }

      if(V.orb)V.orb.style.setProperty('--lvl',level.toFixed(3));
      V.raf=requestAnimationFrame(step);
    };
    V.raf=requestAnimationFrame(step);
  }

  /* ---------- открытие и закрытие Live-режима ---------- */
  async function openVoice(){
    if(V.open)return;
    if(!cur.model||!avail().includes(cur.model)){await needModel();return}

    // если пользователь выбрал аудио-модель (например, fish-audio/s3-pro:free) вместо текстовой LLM
    const pm=splitM(cur.model),mid=(pm[1]||'').toLowerCase();
    if(/fish-audio\/(s[123]|drama|transcribe)|(^|\/)(whisper|tts-1|gpt-4o-mini-tts)/i.test(mid)){
      infoBox('Выберите текстовую модель для диалога',
        'Модель «'+modelLabel(cur.model)+'» отвечает только за звук. Выберите вверху обычную чат-модель (например Gemini, GPT или DeepSeek) — а Fish Audio S3 Pro подключится для озвучки автоматически!');
      return;
    }

    const sttChain=buildSttChain();
    const sttCfg=sttChain[0]||null;
    if(!sttCfg){
      infoBox('Голосовой режим недоступен','Подключите OpenRouter, OpenAI или Groq (или откройте приложение в браузере с поддержкой микрофона).');
      return;
    }
    const ttsChain=buildTtsChain();
    const ttsCfg=ttsChain[0]||null;

    // синхронно разблокируем AudioContext и <audio> внутри клика (обязательно для iOS WKWebView)
    try{
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!V.ctx)V.ctx=new AC();
      if(V.ctx.state==='suspended')V.ctx.resume();
    }catch(e){}
    try{
      const a=ensureAudioEl();
      a.src=SILENT_WAV;
      a.play().then(()=>a.pause()).catch(()=>{});
    }catch(e){}

    if(busy)stopGen();
    try{inp.blur()}catch(e){}

    ensureDom();
    V.open=true;
    voiceMode=true;
    V.muted=false;
    V.sttChain=sttChain;
    V.sttCfg=sttCfg;
    V.ttsChain=ttsChain;
    V.ttsCfg=ttsCfg;
    V.ttsErrShown=false;
    V.userText='';
    V.replyText='';
    V.turnId++;
    V.el.classList.add('on');
    pushLayer(closeVoice);
    setState('idle','Включаю микрофон…');
    hap('medium');

    try{
      const hasAddedForAuto=cur&&cur.model==='managed|auto'&&typeof buildAutoTextCandidates==='function'&&buildAutoTextCandidates(null,'simple_chat').some(x=>x.source==='added');
      if(cur&&cur.model==='managed|auto'&&!hasAddedForAuto&&typeof cloudJson==='function'){
        const vKey=(typeof isAdmin!=='undefined'&&isAdmin)?'admin':(typeof getActiveTier==='function'?getActiveTier():'basic');
        if(!window._voiceAutoCache||window._voiceAutoCache.key!==vKey||(Date.now()-window._voiceAutoCache.ts>=180000)){
          cloudJson('POST','/route/decide',{text:'voice_warmup',fast_voice:true,warmup:true}).then(dec=>{
            if(dec&&dec.route&&dec.route.model)window._voiceAutoCache={key:vKey,ts:Date.now(),dec:dec};
          }).catch(()=>{});
        }
      }else{
        // Для добавленных моделей или вручную выбранной модели: прогреваем соединение с Worker без создания лишней записи в логах
        if(typeof CLOUD_API==='string'&&CLOUD_API){
          fetch(CLOUD_API+'/health',{method:'GET',cache:'no-store'}).catch(()=>{});
        }
        // Для прямой BYOK-модели заранее открываем DNS+TLS (preconnect) к хосту провайдера
        const mPid=pm[0];
        if(mPid&&mPid!=='managed'&&!(typeof isAdminServerProv==='function'&&isAdminServerProv(mPid))){
          const mp=typeof provOf==='function'?provOf(mPid):null;
          const mc=S.providers&&S.providers[mPid];
          const rawBase=(mc&&mc.base)||(mp&&mp.base)||'';
          if(/^https:\/\//i.test(rawBase)){
            const origin=new URL(rawBase).origin;
            if(!document.head.querySelector('link[rel="preconnect"][href="'+origin+'"]')){
              const l=document.createElement('link');
              l.rel='preconnect';l.href=origin;l.crossOrigin='anonymous';
              document.head.appendChild(l);
            }
          }
        }
      }
    }catch(e){}

    try{
      await initAudioGraph();
      if(!V.open)return;
      acquireWakeLock();
      startLoop();
      startListening();
    }catch(e){
      closeVoice();
      warnBox('Нет доступа к микрофону',(e&&e.message?e.message+'\n\n':'')+'Разрешите доступ к микрофону в настройках Telegram или телефона.');
    }
  }

  function closeVoice(){
    if(!V.open)return;
    V.open=false;
    voiceMode=false;
    V.turnId++;
    cancelAnimationFrame(V.raf);V.raf=0;
    stopPlayback();
    stopBrowserStt();
    cancelRecording();
    if(busy)stopGen();
    releaseWakeLock();

    if(V.micSrc){try{V.micSrc.disconnect()}catch(e){}V.micSrc=null}
    if(V.inAnalyser){try{V.inAnalyser.disconnect()}catch(e){}V.inAnalyser=null}
    if(V.outAnalyser){try{V.outAnalyser.disconnect()}catch(e){}V.outAnalyser=null}
    if(V.stream){try{V.stream.getTracks().forEach(t=>t.stop())}catch(e){}V.stream=null}

    if(V.el){V.el.classList.remove('on');V.el.dataset.state='idle'}
    popLayer(closeVoice);
    renderAll();
  }

  window.openVoice=openVoice;
  window.closeVoice=closeVoice;

  const btn=$('#btnLive');
  if(btn){
    btn.innerHTML=ic('wave',22);
    btn.addEventListener('click',()=>openVoice());
  }

  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&V.open)closeVoice();
  });
})();
