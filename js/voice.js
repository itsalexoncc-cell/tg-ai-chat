'use strict';
/* ==========================================================================
   Live Voice Assistant (Analyser VAD + MediaRecorder/WAV STT + LLM + TTS)
   - STT: свой ключ Groq/OpenAI напрямую, иначе серверный шлюз (свой ключ / подписка / бесплатная модель)
   - LLM: любая активная текстовая модель чата через существующий generate() и биллинг
   - TTS: свой ключ OpenAI напрямую, иначе серверный шлюз, иначе системный speechSynthesis
   ========================================================================== */
(function(){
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
    curSource:null,
    genDone:false,
    textBuf:'',
    firstChunkSent:false,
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
  function buildSttChain(){
    const list=[],seen=new Set();
    const add=x=>{const k=x.kind+':'+(x.model||'');if(!seen.has(k)){seen.add(k);list.push(x)}};
    // 1. Свои API-ключи пользователя (работают через его личный аккаунт, без списания Credits)
    const gq=S.providers.groq||findCustomByHost(/api\.groq\.com/i);
    if(gq&&gq.key)add({kind:'direct-oai',key:gq.key,base:(gq.base||PROV.groq.base).replace(/\/+$/,''),model:'whisper-large-v3-turbo',label:'Groq Whisper'});
    const oa=S.providers.openai||findCustomByHost(/api\.openai\.com/i);
    if(oa&&oa.key)add({kind:'direct-oai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'whisper-1',label:'OpenAI Whisper'});
    // 2. Серверный шлюз: свой ключ (в т.ч. Gemini) → подписка → бесплатная модель
    const sttSrc=typeof mediaSourceOf==='function'?mediaSourceOf('stt'):'';
    const sttServerOk=sttSrc?sttSrc!=='none':!!(typeof serverVoice==='object'&&serverVoice&&serverVoice.stt);
    if(sttServerOk){
      const lbl=sttSrc==='free'?'Бесплатная версия':(sttSrc==='own'?'Ваш API-ключ':((serverVoice.stt_label||'Сервер STT')+' · Credits'));
      add({kind:'server-voice',model:'server-stt',label:lbl});
    }else{
      const mp=managedProv();
      if(mp==='groq')add({kind:'managed-oai',model:'whisper-large-v3-turbo',label:'Groq Whisper'});
      else if(mp==='openai')add({kind:'managed-oai',model:'whisper-1',label:'OpenAI Whisper'});
    }
    // 3. Встроенная диктовка браузера как последний резерв
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(SR)add({kind:'browser',label:'Диктовка'});
    return list;
  }
  function buildTtsChain(){
    const list=[],seen=new Set();
    const add=x=>{const k=x.kind+':'+(x.model||'');if(!seen.has(k)){seen.add(k);list.push(x)}};
    // 1. Свои API-ключи пользователя (личный аккаунт)
    const oa=S.providers.openai||findCustomByHost(/api\.openai\.com/i);
    if(oa&&oa.key)add({kind:'direct-oai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'gpt-4o-mini-tts',label:'OpenAI Voice'});
    // 2. Серверный шлюз: свой ключ → подписка → бесплатная модель
    const ttsSrc=typeof mediaSourceOf==='function'?mediaSourceOf('tts'):'';
    const ttsServerOk=ttsSrc?ttsSrc!=='none':!!(typeof serverVoice==='object'&&serverVoice&&serverVoice.tts);
    if(ttsServerOk){
      const lbl=ttsSrc==='free'?'Бесплатная версия':(ttsSrc==='own'?'Ваш API-ключ':((serverVoice.tts_label||'Сервер TTS')+' · Credits'));
      add({kind:'server-voice',model:'server-tts',label:lbl});
    }else{
      const mp=managedProv();
      if(mp==='openai')add({kind:'managed-oai',model:'gpt-4o-mini-tts',label:'OpenAI Voice'});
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
          '<span class="vo-ring vo-r1"></span>'+
          '<span class="vo-ring vo-r2"></span>'+
          '<span class="vo-core"></span>'+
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

  /* ---------- приведение записи к WAV 16 кГц ----------
     OpenRouter принимает во input_audio только wav/mp3, а MediaRecorder пишет webm/opus,
     поэтому перед распознаванием декодируем запись и отдаём WAV — его понимают все провайдеры. */
  async function toWav16k(ab){
    try{
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!AC)return null;
      const ctx=V.ctx||new AC();
      const buf=await ctx.decodeAudioData(ab.slice(0));
      const rate=16000,n=Math.max(1,Math.round(buf.length*rate/buf.sampleRate));
      const chans=buf.numberOfChannels,mono=new Float32Array(n);
      const src=[];
      for(let c=0;c<chans;c++)src.push(buf.getChannelData(c));
      const step=buf.sampleRate/rate;
      for(let i=0;i<n;i++){
        const pos=i*step,idx=Math.floor(pos),frac=pos-idx;
        let v=0;
        for(let c=0;c<chans;c++){
          const d=src[c],a=d[idx]||0,b=d[idx+1]!=null?d[idx+1]:a;
          v+=a+(b-a)*frac;
        }
        mono[i]=v/chans;
      }
      const out=new ArrayBuffer(44+n*2),v=new DataView(out);
      const str=(o,t)=>{for(let i=0;i<t.length;i++)v.setUint8(o+i,t.charCodeAt(i))};
      str(0,'RIFF');v.setUint32(4,36+n*2,true);str(8,'WAVE');str(12,'fmt ');
      v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);
      v.setUint32(24,rate,true);v.setUint32(28,rate*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);
      str(36,'data');v.setUint32(40,n*2,true);
      for(let i=0;i<n;i++){
        const x=Math.max(-1,Math.min(1,mono[i]));
        v.setInt16(44+i*2,x<0?x*0x8000:x*0x7fff,true);
      }
      return out;
    }catch(e){return null}
  }

  /* ---------- отправка аудио в STT с авто-переключением при 402/401/403 ---------- */
  async function callSttBackend(cfg,ab,fmt,mime,turnKey){
    let res;
    if(cfg.kind==='server-voice'){
      const b64=abToBase64(ab);
      res=await voiceApiFetch('/voice/stt',JSON.stringify({input_audio:{data:b64,format:fmt},turn_id:turnKey||''}));
    }else if(cfg.kind==='managed-oai'){
      const b64=abToBase64(ab);
      const body=JSON.stringify({model:cfg.model,input_audio:{data:b64,format:fmt},language:'ru'});
      res=await managedFetch('stt',cfg.model,body);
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
    if(cfg.kind==='server-voice'&&typeof mediaFallbackNotice==='function')mediaFallbackNotice('stt',j&&j.source);
    return (j&&typeof j.text==='string')?j.text:'';
  }

  async function transcribeAudio(ab,fmt,mime,turnKey){
    if(fmt!=='wav'){
      const wav=await toWav16k(ab);
      if(wav){ab=wav;fmt='wav';mime='audio/wav'}
    }
    // копия: неудачные источники убираем только для этого запроса, конфиг не портим
    const chain=V.sttChain&&V.sttChain.length?V.sttChain.slice():(V.sttCfg?[V.sttCfg]:[]);
    if(!chain.length)throw new Error('STT не настроен');
    let lastErr=null;
    for(let i=0;i<chain.length;i++){
      const cfg=chain[i];
      if(cfg.kind==='browser'){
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
        // если закончились VEYRA Credits на серверном голосе — сразу сообщаем, не скрываем ошибку
        if(cfg.kind==='server-voice'&&e&&e.code==='no_credits')throw e;
        // функция недоступна на сервере — сообщаем и пробуем следующий вариант (диктовка браузера)
        if(cfg.kind==='server-voice'&&e&&e.code==='no_media'){
          if(typeof toast==='function')toast(String(e.message||'').slice(0,120));
          chain.splice(i,1);i--;continue;
        }
        const msg=String((e&&e.message)||'');
        const badReq=e&&(e.status===400||e.status===404||e.status===415||e.status===422);
        if(cfg.kind==='server-voice'&&badReq&&chain.length>1){
          chain.splice(i,1);i--;continue;   // источник не подошёл (модель/формат) — пробуем следующий
        }
        if(e&&(e.status===402||e.status===401||e.status===403||e.status===429||/no credits|insufficient|quota|billing|balance/i.test(msg))){
          chain.splice(i,1);i--;
          continue;
        }
        throw e;
      }
    }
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

  function feedTtsStream(delta,turnId){
    if(!V.open||turnId!==V.turnId)return;
    V.replyText+=delta;
    V.textBuf+=delta;

    const ticks=(V.textBuf.match(/```/g)||[]).length;
    if(ticks%2===1)return;

    const minFirst=45,minNext=120,maxLen=220;
    const minNeed=V.firstChunkSent?minNext:minFirst;

    while(V.textBuf.length>=minNeed){
      let cut=-1;
      const re=/[.!?…]+(?:\s+|\n|$)|\n+/g;
      let m;
      while((m=re.exec(V.textBuf))!==null){
        const end=m.index+m[0].length;
        if(end>=minNeed){cut=end;break}
      }
      if(cut<0&&V.textBuf.length>=maxLen){
        const comma=V.textBuf.lastIndexOf(',',maxLen);
        const space=V.textBuf.lastIndexOf(' ',maxLen);
        cut=comma>=minNeed?comma+1:(space>=minNeed?space+1:maxLen);
      }
      if(cut<0)break;
      const piece=cleanForSpeech(V.textBuf.slice(0,cut));
      V.textBuf=V.textBuf.slice(cut);
      if(piece){
        V.firstChunkSent=true;
        enqueueTts(piece,turnId);
      }
    }
  }

  function flushTtsStream(turnId){
    if(!V.open||turnId!==V.turnId)return;
    const rest=cleanForSpeech(V.textBuf);
    V.textBuf='';
    if(rest)enqueueTts(rest,turnId);
    V.genDone=true;
    checkTurnFinished(turnId);
  }

  /* ---------- TTS очередь + предзагрузка следующего чанка ---------- */
  function enqueueTts(text,turnId){
    if(!V.open||turnId!==V.turnId||!text)return;
    const item={
      text:text,
      turnId:turnId,
      promise:fetchTtsAudio(text,turnId)
    };
    V.ttsQueue.push(item);
    if(!V.playing)drainTtsQueue(turnId);
  }

  async function fetchTtsAudio(text,turnId){
    const chain=V.ttsChain&&V.ttsChain.length?V.ttsChain:(V.ttsCfg?[V.ttsCfg]:[{kind:'browser',label:'Голос устройства'}]);
    const signal=V.ttsAbort?V.ttsAbort.signal:undefined;
    let lastErr='',lastLbl='';
    for(let i=0;i<chain.length;i++){
      const cfg=chain[i];
      if(!cfg||cfg.kind==='browser'){
        V.ttsCfg=cfg||{kind:'browser',label:'Голос устройства'};
        if(lastErr&&!V.ttsErrShown){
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
        if(cfg.kind==='server-voice'){
          res=await voiceApiFetch('/voice/tts',JSON.stringify({input:text,response_format:'mp3',turn_id:V.billingTurn||''}),signal);
        }else if(cfg.kind==='managed-oai'){
          const p={model:cfg.model,input:text,response_format:'mp3'};
          if(isFish)p.voice=DEFAULT_FISH_VOICE;
          res=await managedFetch('tts',cfg.model,JSON.stringify(p),signal);
          if(res.status===400&&p.voice){
            delete p.voice;
            res=await managedFetch('tts',cfg.model,JSON.stringify(p),signal);
          }
        }else{
          res=await sendDirectOr(true);
          if(res.status===400&&isFish)res=await sendDirectOr(false);
        }
        if(!res.ok){
          let errTxt='HTTP '+res.status,code='';
          try{const j=await res.json();errTxt=(j.error&&(j.error.message||j.error))||j.message||errTxt;code=j.code||''}catch(e){}
          lastErr=errTxt;lastLbl=cfg.label||'TTS';
          if(cfg.kind!=='server-voice'&&(res.status===401||res.status===402||res.status===403||res.status===429||/no credits|insufficient|quota|billing|balance/i.test(errTxt))){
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
        if(cfg.kind==='server-voice'&&typeof mediaFallbackNotice==='function'){
          try{mediaFallbackNotice('tts',res.headers.get('X-Media-Source')||'')}catch(e){}
        }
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
        await playAudioBytes(res.ab,res.mime,turnId);
      }else if(res.browser&&res.text){
        await playBrowserSpeech(res.text,turnId);
      }
    }
    V.playing=false;
    checkTurnFinished(turnId);
  }

  async function playAudioBytes(ab,mime,turnId){
    if(!V.open||turnId!==V.turnId)return;
    // 1) Пробуем через AudioContext (даёт анимацию сферы и плавный стык чанков)
    if(V.ctx){
      try{
        if(V.ctx.state!=='running')await V.ctx.resume();
        const audioBuf=await V.ctx.decodeAudioData(ab.slice(0));
        if(!V.open||turnId!==V.turnId)return;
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
    // 2) Fallback: нативный <audio> элемент (надёжен на iOS WKWebView)
    await new Promise(resolve=>{
      if(!V.open||turnId!==V.turnId){resolve();return}
      const a=ensureAudioEl();
      const url=URL.createObjectURL(new Blob([ab],{type:mime||'audio/mpeg'}));
      const done=()=>{
        a.onended=null;a.onerror=null;
        try{URL.revokeObjectURL(url)}catch(e){}
        resolve();
      };
      a.onended=done;
      a.onerror=done;
      a.src=url;
      a.play().catch(done);
    });
  }

  function playBrowserSpeech(text,turnId){
    return new Promise(resolve=>{
      if(!V.open||turnId!==V.turnId||!window.speechSynthesis){resolve();return}
      try{
        const u=new SpeechSynthesisUtterance(text);
        u.lang='ru-RU';
        u.rate=1.05;
        u.onend=resolve;
        u.onerror=resolve;
        window.speechSynthesis.speak(u);
      }catch(e){resolve()}
    });
  }

  function stopPlayback(){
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
      if(V.state==='speaking'&&V.outAnalyser){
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

    // заранее сообщаем, что для части функций включилась бесплатная версия
    if(typeof mediaSourceOf==='function'&&typeof _mediaNoticeShown==='object'){
      const freeFns=['stt','tts'].filter(fn=>mediaSourceOf(fn)==='free');
      if(freeFns.length&&!_mediaNoticeShown['voice-all']){
        _mediaNoticeShown['voice-all']=1;
        freeFns.forEach(fn=>{_mediaNoticeShown[fn]=1});
        toast('Ваш API не поддерживает '+freeFns.map(fn=>MEDIA_WHAT[fn]).join(' и ')+' — используется бесплатная версия');
      }
    }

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
