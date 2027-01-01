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

  function isAndroidVoice(){
    return (typeof IS_ANDROID!=='undefined'&&IS_ANDROID)||/Android/i.test(navigator.userAgent||'');
  }

  const V={
    open:false,
    state:'idle',      // idle | listening | transcribing | thinking | speaking | muted | error
    muted:false,
    requestingMic:false,
    stream:null,
    ctx:null,
    micSrc:null,
    inAnalyser:null,
    inSink:null,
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
    srFailCount:0,

    // Очередь TTS и текущий ход
    turnId:0,
    billingTurn:'',
    ttsAbort:null,
    ttsQueue:[],
    playing:false,
    playingViaEl:false,
    elEnv:null,
    browserSpeaking:false,
    spkLvl:0,
    micLvl:0,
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
      add({kind:'server-voice',model:'server-stt',label:(serverVoice.stt_label||'Сервер STT')+(isAdmin?'':' · tok.')});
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
        add({kind:'server-voice',model:'server-stt',label:(serverVoice.stt_label||'Сервер STT')+(isAdmin?'':' · tok.')});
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

    // 3. Встроенная диктовка браузера — только если нет ни одного API/серверного STT
    if(!list.length){
      const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
      if(SR)add({kind:'browser',label:'Диктовка'});
    }
    return list;
  }
  function buildTtsChain(){
    const list=[],seen=new Set();
    const add=x=>{const k=x.kind+':'+(x.provider||'')+':'+(x.model||'');if(!seen.has(k)){seen.add(k);list.push(x)}};
    const isSys=isSystemVoiceUser();
    const curIsManaged=cur&&cur.model&&(cur.model.indexOf('managed|')===0||(isAdmin&&typeof isAdminServerProv==='function'&&isAdminServerProv(splitM(cur.model)[0])));

    if(isSys&&curIsManaged&&typeof serverVoice==='object'&&serverVoice&&serverVoice.tts){
      add({kind:'server-voice',model:'server-tts',label:(serverVoice.tts_label||'S3 Pro')+(isAdmin?'':' · tok.')});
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
        add({kind:'server-voice',model:'server-tts',label:(serverVoice.tts_label||'S3 Pro')+(isAdmin?'':' · tok.')});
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
  const CLOUD_FRAME_COUNT=6;
  const CLOUD_FRAME_VER='2';
  let cloudPreloaded=false;

  function resolveCloudFrameUrl(idx,ver){
    const v=ver||CLOUD_FRAME_VER;
    try{
      const link=document.querySelector('link[href*="components.css"]');
      if(link&&link.href){
        return new URL('voice-cloud/frame-'+idx+'.webp?v='+v,link.href).href;
      }
    }catch(e){}
    try{
      const base=window.location.href;
      const safeBase=/\/$/.test(base)||/\.html?(?:[?#]|$)/i.test(base)?base:(base.replace(/([?#].*)?$/,'/')+((base.match(/[?#].*$/)||[''])[0]));
      return new URL('css/voice-cloud/frame-'+idx+'.webp?v='+v,safeBase).href;
    }catch(e){}
    return 'css/voice-cloud/frame-'+idx+'.webp?v='+v;
  }

  function preloadVoiceCloud(){
    if(cloudPreloaded)return;
    try{
      if(navigator.connection&&navigator.connection.saveData)return;
    }catch(e){}
    cloudPreloaded=true;
    for(let i=0;i<CLOUD_FRAME_COUNT;i++){
      try{
        const im=new Image();
        im.decoding=i===0?'sync':'async';
        im.src=resolveCloudFrameUrl(i);
      }catch(e){}
    }
  }

  const CLOUD_FALLBACK_SVG=
    '<svg viewBox="0 0 276 194" width="276" height="194" xmlns="http://www.w3.org/2000/svg" focusable="false">'+
      '<defs>'+
        '<radialGradient id="voClTop" cx="46%" cy="32%" r="64%">'+
          '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.98"/>'+
          '<stop offset="62%" stop-color="#eef4ff" stop-opacity="0.92"/>'+
          '<stop offset="100%" stop-color="#cbd8ef" stop-opacity="0.72"/>'+
        '</radialGradient>'+
        '<radialGradient id="voClGlow" cx="50%" cy="62%" r="52%">'+
          '<stop offset="0%" stop-color="#d8e6ff" stop-opacity="0.86"/>'+
          '<stop offset="100%" stop-color="#9cb6e0" stop-opacity="0"/>'+
        '</radialGradient>'+
      '</defs>'+
      '<ellipse cx="138" cy="126" rx="92" ry="30" fill="url(#voClGlow)"/>'+
      '<path d="M76 142c-22 0-38-12-38-28 0-14 12-25 28-27 4-20 22-35 44-35 10 0 20 3 28 9 9-12 24-19 41-19 28 0 51 20 53 46 15 4 26 15 26 28 0 15-15 26-34 26H76z" fill="url(#voClTop)"/>'+
      '<ellipse cx="118" cy="84" rx="34" ry="22" fill="#fff" opacity="0.62"/>'+
      '<ellipse cx="176" cy="78" rx="38" ry="24" fill="#fff" opacity="0.48"/>'+
      '<ellipse cx="146" cy="106" rx="64" ry="24" fill="#f7faff" opacity="0.5"/>'+
    '</svg>';

  function ensureDom(){
    if(V.el)return;
    const d=document.createElement('section');
    d.id='voiceOverlay';
    d.setAttribute('aria-label','Голосовой ассистент Live');
    let framesHtml='';
    for(let i=0;i<CLOUD_FRAME_COUNT;i++){
      const src=resolveCloudFrameUrl(i);
      const dec=i===0?' decoding="sync" fetchpriority="high"':' decoding="async"';
      framesHtml+='<img class="vo-cf vo-cf-'+i+'" data-idx="'+i+'" src="'+src+'" loading="eager" alt="" draggable="false"'+dec+'>';
    }
    d.innerHTML=
      '<div class="vo-center">'+
        '<button class="vo-orb-wrap" id="voOrb" type="button" aria-label="Голосовой ассистент">'+
          '<span class="vo-cloud-aura" aria-hidden="true"></span>'+
          '<span class="vo-cloud-depth" aria-hidden="true">'+
            '<span class="vo-cloud-fallback" aria-hidden="true">'+CLOUD_FALLBACK_SVG+'</span>'+
            '<span class="vo-cloud-frames">'+framesHtml+'</span>'+
          '</span>'+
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

    const depth=d.querySelector('.vo-cloud-depth');
    const imgs=d.querySelectorAll('.vo-cf');
    const markReady=img=>{
      img.classList.add('loaded');
      if(depth)depth.classList.add('ready');
    };
    imgs.forEach(img=>{
      img.addEventListener('load',()=>{
        if(img.naturalWidth>0)markReady(img);
      });
      img.addEventListener('error',()=>{
        if(!img.dataset.retried){
          img.dataset.retried='1';
          const idx=Number(img.dataset.idx)||0;
          img.src=resolveCloudFrameUrl(idx,String(Date.now()));
          return;
        }
        img.hidden=true;
        if(depth&&!d.querySelector('.vo-cf.loaded'))depth.classList.remove('ready');
      });
      if(img.complete&&img.naturalWidth>0)markReady(img);
    });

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

  function releaseMicStream(){
    if(V.micSrc){try{V.micSrc.disconnect()}catch(e){}V.micSrc=null}
    if(V.inAnalyser){try{V.inAnalyser.disconnect()}catch(e){}V.inAnalyser=null}
    if(V.inSink){try{V.inSink.disconnect()}catch(e){}V.inSink=null}
    if(V.stream){try{V.stream.getTracks().forEach(t=>t.stop())}catch(e){}V.stream=null}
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

    V.requestingMic=true;
    let stream;
    try{
      try{
        stream=await navigator.mediaDevices.getUserMedia({
          audio:{
            echoCancellation:true,
            noiseSuppression:true,
            autoGainControl:true
          }
        });
      }catch(e){
        const nm=e&&e.name;
        if(nm==='OverconstrainedError'||nm==='NotReadableError'||nm==='TypeError'){
          stream=await navigator.mediaDevices.getUserMedia({audio:true});
        }else{
          throw e;
        }
      }
    }finally{
      V.requestingMic=false;
    }
    if(!V.open){
      try{stream.getTracks().forEach(t=>t.stop())}catch(e){}
      return;
    }
    V.stream=stream;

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
    if(isAndroidVoice()){
      try{
        const sink=V.ctx.createGain();
        sink.gain.value=0;
        V.inAnalyser.connect(sink);
        sink.connect(V.ctx.destination);
        V.inSink=sink;
      }catch(e){}
    }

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
      let rec;
      const opts=V.recMime?{mimeType:V.recMime}:undefined;
      try{
        rec=new MediaRecorder(V.stream,opts);
      }catch(e){
        rec=new MediaRecorder(V.stream);
      }
      V.recorder=rec;
      rec.ondataavailable=e=>{if(e.data&&e.data.size>0)V.recBlobs.push(e.data)};
      if(isAndroidVoice())rec.start();
      else rec.start(200);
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
        const rawAb=await blob.arrayBuffer();
        const norm=await normalizeSttAudio(rawAb,fmt,mime);
        if(!V.open||myTurn!==V.turnId)return;
        const text=await transcribeAudio(norm.ab,norm.fmt,norm.mime,turnKey);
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
      V.srFailCount=0;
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
      V.srFailCount=(V.srFailCount||0)+1;
      if(V.srFailCount>=3){
        setState('error','Встроенная диктовка недоступна — подключите ключ STT или нажмите, чтобы повторить');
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
  function audioBufferToWav16k(audioBuf){
    const srcRate=audioBuf.sampleRate;
    const srcLen=audioBuf.length;
    const numCh=audioBuf.numberOfChannels||1;
    const dstRate=16000;
    const dstLen=Math.max(1,Math.round(srcLen*dstRate/srcRate));
    const ratio=srcRate/dstRate;
    const channels=[];
    for(let c=0;c<numCh;c++)channels.push(audioBuf.getChannelData(c));
    const pcm=new Uint8Array(dstLen*2);
    const dv=new DataView(pcm.buffer);
    for(let i=0;i<dstLen;i++){
      const pos=i*ratio;
      const i0=Math.floor(pos);
      const i1=Math.min(srcLen-1,i0+1);
      const frac=pos-i0;
      let sample=0;
      for(let c=0;c<numCh;c++){
        const ch=channels[c];
        sample+=ch[i0]+(ch[i1]-ch[i0])*frac;
      }
      sample/=numCh;
      if(sample>1)sample=1;
      else if(sample<-1)sample=-1;
      dv.setInt16(i*2,sample<0?sample*0x8000:sample*0x7fff,true);
    }
    return pcm16ToWav(pcm,dstRate);
  }
  async function normalizeSttAudio(ab,fmt,mime){
    if(fmt==='m4a'||fmt==='wav'||fmt==='mp3'){
      return {ab:ab,fmt:fmt,mime:mime};
    }
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!AC)return {ab:ab,fmt:fmt,mime:mime};
    let tmpCtx=null;
    const ctx=V.ctx||(tmpCtx=new AC());
    try{
      const decoded=await ctx.decodeAudioData(ab.slice(0));
      const wavBuf=audioBufferToWav16k(decoded);
      return {ab:wavBuf,fmt:'wav',mime:'audio/wav'};
    }catch(e){
      return {ab:ab,fmt:fmt,mime:mime};
    }finally{
      if(tmpCtx){try{tmpCtx.close()}catch(e){}}
    }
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
        if(lastErr||overloaded)break;
        V.sttCfg=cfg;
        V.sttChain=[cfg];
        V.srFailCount=0;
        releaseMicStream();
        toast('Переключено на встроенную диктовку');
        startBrowserStt();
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
        const isServer=cfg.kind==='server-voice'||cfg.kind==='server-voice-free';
        const isPermFail=e&&(e.status===402||e.status===401||e.status===403||e.status===404||/no credits|insufficient|quota|billing|balance|not found|unsupported/i.test(msg));
        const isRetryable=e&&(e.status===400||e.status===429||e.status>=500||isPermFail);
        if(isRetryable){
          if(!isServer&&isPermFail){
            chain.splice(i,1);i--;
          }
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

  /* ---------- TTS очередь + предзагрузка, преддекодирование и огибающая громкости для всех скоростей ---------- */
  function buildAudioEnvelope(audioBuf){
    if(!audioBuf||typeof audioBuf.getChannelData!=='function'||!audioBuf.sampleRate||!audioBuf.length)return null;
    const data=audioBuf.getChannelData(0);
    const stepSec=0.02;
    const win=Math.max(1,Math.floor(audioBuf.sampleRate*stepSec));
    const n=Math.ceil(data.length/win);
    if(!n)return null;
    const raw=new Float32Array(n);
    const nonZero=[];
    for(let i=0;i<n;i++){
      const start=i*win;
      const end=Math.min(data.length,start+win);
      let sum=0;
      for(let j=start;j<end;j++){const s=data[j];sum+=s*s}
      const rms=Math.sqrt(sum/Math.max(1,end-start));
      raw[i]=rms;
      if(rms>0.008)nonZero.push(rms);
    }
    let p95=0.12;
    if(nonZero.length){
      nonZero.sort();
      p95=nonZero[Math.min(nonZero.length-1,Math.floor(nonZero.length*0.95))];
    }
    const gate=0.012;
    const ref=Math.max(0.055,p95);
    const denom=Math.max(0.001,ref-gate);
    const env=new Float32Array(n);
    for(let i=0;i<n;i++){
      const above=raw[i]-gate;
      if(above<=0){env[i]=0;continue}
      const norm=Math.min(1,above/denom);
      env[i]=Math.pow(norm,0.85);
    }
    return {env:env,stepSec:stepSec,duration:audioBuf.duration||(n*stepSec)};
  }

  function enqueueTts(text,turnId){
    if(!V.open||turnId!==V.turnId||!text)return;
    const promise=fetchTtsAudio(text,turnId).then(async res=>{
      if(!res||!res.ab||!V.open||turnId!==V.turnId)return res;
      if(V.ctx){
        try{
          if(V.ctx.state!=='running')await V.ctx.resume();
          const audioBuf=await V.ctx.decodeAudioData(res.ab.slice(0));
          res.audioBuf=audioBuf;
          res.audioEnv=buildAudioEnvelope(audioBuf);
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
        await playAudioBytes(res.ab,res.mime,turnId,res.audioBuf||null,res.audioEnv||null);
      }else if(res.browser&&res.text){
        await playBrowserSpeech(res.text,turnId);
      }
    }
    V.playing=false;
    V.playingViaEl=false;
    V.elEnv=null;
    V.browserSpeaking=false;
    checkTurnFinished(turnId);
  }

  async function playAudioBytes(ab,mime,turnId,preBuf,preEnv){
    if(!V.open||turnId!==V.turnId)return;
    const speed=getTtsSpeed();
    // При скорости 1.0× используем WebAudio (с преддекодированным AudioBuffer и живым анализатором сферы)
    if(Math.abs(speed-1)<0.01&&V.ctx){
      try{
        if(V.ctx.state!=='running')await V.ctx.resume();
        const audioBuf=preBuf||await V.ctx.decodeAudioData(ab.slice(0));
        if(!V.open||turnId!==V.turnId)return;
        V.playingViaEl=false;
        V.elEnv=null;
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
      let active=true;
      V.playingViaEl=true;
      V.elEnv=preEnv||(preBuf?buildAudioEnvelope(preBuf):null);
      if(!V.elEnv&&V.ctx){
        V.ctx.decodeAudioData(ab.slice(0)).then(buf=>{
          if(active&&V.open&&turnId===V.turnId&&V.playingViaEl){
            V.elEnv=buildAudioEnvelope(buf);
          }
        }).catch(()=>{});
      }
      const done=()=>{
        active=false;
        a.onended=null;a.onerror=null;
        V.playingViaEl=false;
        V.elEnv=null;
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
        u.onstart=()=>{if(V.open&&turnId===V.turnId)V.browserSpeaking=true};
        u.onend=()=>{V.browserSpeaking=false;resolve()};
        u.onerror=()=>{V.browserSpeaking=false;resolve()};
        V.browserSpeaking=true;
        window.speechSynthesis.speak(u);
      }catch(e){V.browserSpeaking=false;resolve()}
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
    V.elEnv=null;
    V.browserSpeaking=false;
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
    V.spkLvl=0;
    V.micLvl=0;
    let lastCssTs=0,lastLvl='',lastSpk='',lastPulse='';
    const cssMinMs=isAndroidVoice()?33:0;

    const step=(now)=>{
      if(!V.open)return;
      const dt=Math.min(100,Math.max(8,now-V.lastFrameTs));
      V.lastFrameTs=now;

      let level=0;
      let spkRaw=0;
      let micRaw=0;
      if(V.state==='speaking'){
        if(!V.playingViaEl&&V.curSource&&V.outAnalyser){
          V.outAnalyser.getByteTimeDomainData(outBuf);
          let sum=0;
          for(let i=0;i<outBuf.length;i++){const v=(outBuf[i]-128)/128;sum+=v*v}
          const rms=Math.sqrt(sum/outBuf.length);
          spkRaw=rms>0.015?Math.min(1,Math.pow((rms-0.015)*6.5,0.88)):0;
          level=spkRaw;
        }else if(V.playingViaEl&&V.audioEl&&!V.audioEl.paused&&!V.audioEl.ended&&V.audioEl.readyState>=2){
          const eo=V.elEnv;
          if(eo&&eo.env&&eo.env.length){
            const pos=(V.audioEl.currentTime||0)/eo.stepSec;
            const i0=Math.floor(pos);
            if(i0>=0&&i0<eo.env.length){
              const i1=Math.min(eo.env.length-1,i0+1);
              const frac=pos-i0;
              spkRaw=eo.env[i0]*(1-frac)+eo.env[i1]*frac;
            }else{
              spkRaw=0;
            }
          }else{
            const t=now*0.001;
            spkRaw=Math.max(0,Math.min(1,0.08+0.42*Math.pow(Math.abs(Math.sin(t*5.4)),2.2)+0.24*Math.pow(Math.max(0,Math.sin(t*10.8+0.5)),2.0)));
          }
          level=spkRaw;
        }else if(V.browserSpeaking){
          const t=now*0.001;
          spkRaw=Math.max(0,Math.min(1,0.08+0.42*Math.pow(Math.abs(Math.sin(t*5.4)),2.2)+0.24*Math.pow(Math.max(0,Math.sin(t*10.8+0.5)),2.0)));
          level=spkRaw;
        }else{
          spkRaw=0;
          level=0;
        }
      }else if(V.state==='listening'&&!V.muted&&V.inAnalyser){
        V.inAnalyser.getByteTimeDomainData(inBuf);
        let sum=0;
        for(let i=0;i<inBuf.length;i++){const v=(inBuf[i]-128)/128;sum+=v*v}
        const rms=Math.sqrt(sum/inBuf.length);
        const micGate=Math.max(0.005,V.noiseFloor*1.35);
        const micAbove=Math.max(0,rms-micGate);
        micRaw=micAbove>0?Math.min(1,Math.pow(micAbove*10.5,0.85)):0;
        level=micRaw;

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

      if(V.state==='speaking'){
        V.spkLvl=spkRaw>V.spkLvl?(V.spkLvl+(spkRaw-V.spkLvl)*0.78):(V.spkLvl+(spkRaw-V.spkLvl)*0.36);
        if(V.spkLvl<0.005)V.spkLvl=0;
      }else{
        V.spkLvl*=0.72;
        if(V.spkLvl<0.005)V.spkLvl=0;
      }

      if(V.state==='listening'&&!V.muted){
        V.micLvl=micRaw>V.micLvl?(V.micLvl+(micRaw-V.micLvl)*0.72):(V.micLvl+(micRaw-V.micLvl)*0.34);
        if(V.micLvl<0.005)V.micLvl=0;
      }else{
        V.micLvl*=0.72;
        if(V.micLvl<0.005)V.micLvl=0;
      }

      const pulse=V.state==='speaking'?V.spkLvl:(V.state==='listening'&&!V.muted?V.micLvl:0);

      if(V.orb&&(!cssMinMs||now-lastCssTs>=cssMinMs)){
        lastCssTs=now;
        const lv=level.toFixed(3),sp=V.spkLvl.toFixed(3),pl=pulse.toFixed(3);
        if(lv!==lastLvl){lastLvl=lv;V.orb.style.setProperty('--lvl',lv)}
        if(sp!==lastSpk){lastSpk=sp;V.orb.style.setProperty('--spk',sp)}
        if(pl!==lastPulse){lastPulse=pl;V.orb.style.setProperty('--pulse',pl)}
      }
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

    releaseMicStream();
    if(V.outAnalyser){try{V.outAnalyser.disconnect()}catch(e){}V.outAnalyser=null}

    if(V.el){V.el.classList.remove('on');V.el.dataset.state='idle'}
    popLayer(closeVoice);
    renderAll();
  }

  window.openVoice=openVoice;
  window.closeVoice=closeVoice;

  const btn=$('#btnLive');
  if(btn){
    btn.innerHTML=ic('wave',22);
    btn.addEventListener('pointerdown',preloadVoiceCloud,{once:true,passive:true});
    btn.addEventListener('touchstart',preloadVoiceCloud,{once:true,passive:true});
    btn.addEventListener('click',()=>openVoice());
  }
  setTimeout(preloadVoiceCloud,2500);

  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&V.open&&!V.requestingMic)closeVoice();
  });
})();
