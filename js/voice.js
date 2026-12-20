'use strict';
/* ==========================================================================
   Live Voice Assistant (VAD + WAV STT + Streaming LLM + Chunked TTS)
   - STT: OpenRouter fish-audio/transcribe-2-pro:free (или Groq/OpenAI Whisper / Web Speech)
   - LLM: любая активная модель чата через существующий generate() и биллинг
   - TTS: OpenRouter fish-audio/s3-pro:free (или OpenAI TTS / системный speechSynthesis fallback)
   ========================================================================== */
(function(){
  const STT_FREE='fish-audio/transcribe-2-pro:free';
  const TTS_FREE='fish-audio/s3-pro:free';

  const V={
    open:false,
    state:'idle',      // idle | listening | transcribing | thinking | speaking | muted | error
    muted:false,
    stream:null,
    ctx:null,
    micSrc:null,
    inAnalyser:null,
    outAnalyser:null,
    proc:null,
    silentGain:null,
    raf:0,
    wakeLock:null,

    // VAD & PCM запись (16 kHz mono)
    sr:16000,
    preRoll:[],
    preRollSamples:0,
    recChunks:[],
    recSamples:0,
    speechActive:false,
    speechMs:0,
    silenceMs:0,
    noiseFloor:0.008,
    calibMs:0,
    calibSum:0,
    calibN:0,

    // Web Speech fallback (если нет ключа OpenRouter/Groq/OpenAI)
    srRec:null,
    srText:'',

    // Очередь TTS и текущий ход
    turnId:0,
    ttsAbort:null,
    ttsQueue:[],       // { text, promise, played }
    playing:false,
    curSource:null,
    genDone:false,
    textBuf:'',
    firstChunkSent:false,
    replyText:'',
    userText:'',
    sttCfg:null,
    ttsCfg:null,
    ttsFallbackNotice:false,

    // DOM
    el:null,
    orb:null,
    statusEl:null,
    subUser:null,
    subAi:null,
    modelEl:null,
    badgeEl:null,
    btnMute:null,
    btnAction:null,
    btnEnd:null
  };

  /* ---------- определение доступных STT / TTS провайдеров ---------- */
  function managedProv(){
    const m=S.providers.managed&&S.providers.managed.meta;
    return isAvail('managed')&&m?m.provider:'';
  }
  function pickStt(){
    const mp=managedProv();
    if(mp==='openrouter')return {kind:'managed-or',model:STT_FREE,label:'Transcribe 2 Pro'};
    const or=S.providers.openrouter;
    if(or&&or.key)return {kind:'direct-or',key:or.key,base:(or.base||PROV.openrouter.base).replace(/\/+$/,''),model:STT_FREE,label:'Transcribe 2 Pro'};
    if(mp==='groq')return {kind:'managed-oai',model:'whisper-large-v3-turbo',label:'Groq Whisper'};
    if(mp==='openai')return {kind:'managed-oai',model:'whisper-1',label:'OpenAI Whisper'};
    const gq=S.providers.groq;
    if(gq&&gq.key)return {kind:'direct-oai',key:gq.key,base:(gq.base||PROV.groq.base).replace(/\/+$/,''),model:'whisper-large-v3-turbo',label:'Groq Whisper'};
    const oa=S.providers.openai;
    if(oa&&oa.key)return {kind:'direct-oai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'whisper-1',label:'OpenAI Whisper'};
    const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
    if(SR)return {kind:'browser',label:'Диктовка'};
    return null;
  }
  function pickTts(){
    const mp=managedProv();
    if(mp==='openrouter')return {kind:'managed-or',model:TTS_FREE,label:'S3 Pro · Free'};
    const or=S.providers.openrouter;
    if(or&&or.key)return {kind:'direct-or',key:or.key,base:(or.base||PROV.openrouter.base).replace(/\/+$/,''),model:TTS_FREE,label:'S3 Pro · Free'};
    if(mp==='openai')return {kind:'managed-oai',model:'gpt-4o-mini-tts',label:'OpenAI Voice'};
    const oa=S.providers.openai;
    if(oa&&oa.key)return {kind:'direct-oai',key:oa.key,base:(oa.base||PROV.openai.base).replace(/\/+$/,''),model:'gpt-4o-mini-tts',label:'OpenAI Voice'};
    return {kind:'browser',label:'Голос системы'};
  }

  /* ---------- UI оверлея ---------- */
  function ensureDom(){
    if(V.el)return;
    const d=document.createElement('section');
    d.id='voiceOverlay';
    d.setAttribute('aria-label','Голосовой ассистент Live');
    d.innerHTML=
      '<div class="vo-top">'+
        '<div class="vo-meta">'+
          '<span class="vo-model" id="voModel"></span>'+
          '<span class="vo-badge" id="voBadge"></span>'+
        '</div>'+
        '<button class="ib vo-close" id="voClose" aria-label="Закрыть">'+ic('x',22)+'</button>'+
      '</div>'+
      '<div class="vo-center">'+
        '<button class="vo-orb-wrap" id="voOrb" type="button" aria-label="Голосовой ассистент">'+
          '<span class="vo-ring vo-r1"></span>'+
          '<span class="vo-ring vo-r2"></span>'+
          '<span class="vo-core"></span>'+
        '</button>'+
        '<div class="vo-status" id="voStatus">Подключение…</div>'+
        '<div class="vo-sub" id="voSub">'+
          '<div class="vo-sub-u" id="voSubU"></div>'+
          '<div class="vo-sub-a" id="voSubA"></div>'+
        '</div>'+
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
    V.subUser=$('#voSubU');
    V.subAi=$('#voSubA');
    V.modelEl=$('#voModel');
    V.badgeEl=$('#voBadge');
    V.btnMute=$('#voMute');
    V.btnAction=$('#voAct');
    V.btnEnd=$('#voEnd');

    $('#voClose').addEventListener('click',()=>closeVoice());
    V.btnEnd.addEventListener('click',()=>{hap('medium');closeVoice()});
    V.btnMute.addEventListener('click',()=>{hap();toggleMute()});
    V.btnAction.addEventListener('click',()=>{hap();onCenterAction()});
    V.orb.addEventListener('click',()=>{hap();onCenterAction()});
  }

  function setState(st,customStatus){
    V.state=st;
    if(!V.el)return;
    V.el.dataset.state=st;
    const labels={
      idle:'Готов',
      listening:V.speechActive?'Слышу вас…':'Слушаю…',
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
      }else if(st==='listening'&&V.speechActive){
        V.btnAction.innerHTML=ic('up',22)+'<span>Отправить</span>';
        V.btnAction.classList.add('on');
        V.btnAction.disabled=false;
      }else if(st==='muted'){
        V.btnAction.innerHTML=ic('mic',22)+'<span>Вкл. микрофон</span>';
        V.btnAction.classList.remove('on');
        V.btnAction.disabled=false;
      }else{
        V.btnAction.innerHTML=ic('wave',22)+'<span>Говорите…</span>';
        V.btnAction.classList.remove('on');
        V.btnAction.disabled=st==='transcribing';
      }
    }
  }

  function updateTranscripts(){
    if(!V.el)return;
    V.subUser.textContent=V.userText||'';
    V.subAi.textContent=V.replyText||'';
    const box=$('#voSub');
    if(box)box.scrollTop=box.scrollHeight;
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

  /* ---------- Downsample + WAV encoding ---------- */
  function downsample(input,inRate,outRate){
    if(inRate===outRate)return input;
    const ratio=inRate/outRate;
    const newLen=Math.round(input.length/ratio);
    const out=new Float32Array(newLen);
    let offsetResult=0,offsetBuffer=0;
    while(offsetResult<newLen){
      const nextOffsetBuffer=Math.round((offsetResult+1)*ratio);
      let accum=0,count=0;
      for(let i=offsetBuffer;i<nextOffsetBuffer&&i<input.length;i++){accum+=input[i];count++}
      out[offsetResult]=count?accum/count:0;
      offsetResult++;
      offsetBuffer=nextOffsetBuffer;
    }
    return out;
  }

  function encodeWav(chunks,totalSamples,sampleRate){
    const buf=new ArrayBuffer(44+totalSamples*2);
    const view=new DataView(buf);
    const writeStr=(off,s)=>{for(let i=0;i<s.length;i++)view.setUint8(off+i,s.charCodeAt(i))};
    writeStr(0,'RIFF');
    view.setUint32(4,36+totalSamples*2,true);
    writeStr(8,'WAVE');
    writeStr(12,'fmt ');
    view.setUint32(16,16,true);
    view.setUint16(20,1,true);
    view.setUint16(22,1,true);
    view.setUint32(24,sampleRate,true);
    view.setUint32(28,sampleRate*2,true);
    view.setUint16(32,2,true);
    view.setUint16(34,16,true);
    writeStr(36,'data');
    view.setUint32(40,totalSamples*2,true);
    let offset=44;
    for(let c=0;c<chunks.length;c++){
      const ch=chunks[c];
      for(let i=0;i<ch.length;i++){
        let s=Math.max(-1,Math.min(1,ch[i]));
        view.setInt16(offset,s<0?s*0x8000:s*0x7FFF,true);
        offset+=2;
      }
    }
    return buf;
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

  /* ---------- аудио-захват и VAD ---------- */
  function resetCapture(){
    V.preRoll=[];V.preRollSamples=0;
    V.recChunks=[];V.recSamples=0;
    V.speechActive=false;
    V.speechMs=0;V.silenceMs=0;
    V.calibMs=0;V.calibSum=0;V.calibN=0;
  }

  async function initAudioGraph(){
    const AC=window.AudioContext||window.webkitAudioContext;
    if(!V.ctx)V.ctx=new AC();
    if(V.ctx.state==='suspended')await V.ctx.resume();

    V.outAnalyser=V.ctx.createAnalyser();
    V.outAnalyser.fftSize=256;
    V.outAnalyser.smoothingTimeConstant=0.75;
    V.outAnalyser.connect(V.ctx.destination);

    if(V.sttCfg&&V.sttCfg.kind==='browser'){
      // для Web Speech не захватываем getUserMedia, чтобы не конфликтовать на мобильных
      return;
    }

    V.stream=await navigator.mediaDevices.getUserMedia({
      audio:{
        echoCancellation:true,
        noiseSuppression:true,
        autoGainControl:true,
        channelCount:1
      }
    });
    V.micSrc=V.ctx.createMediaStreamSource(V.stream);
    V.inAnalyser=V.ctx.createAnalyser();
    V.inAnalyser.fftSize=256;
    V.inAnalyser.smoothingTimeConstant=0.72;
    V.micSrc.connect(V.inAnalyser);

    const bufSize=2048;
    V.proc=V.ctx.createScriptProcessor(bufSize,1,1);
    V.silentGain=V.ctx.createGain();
    V.silentGain.gain.value=0;
    V.micSrc.connect(V.proc);
    V.proc.connect(V.silentGain);
    V.silentGain.connect(V.ctx.destination);

    const inRate=V.ctx.sampleRate||48000;
    const maxPreRoll=Math.round(V.sr*0.35);
    const maxUtterance=V.sr*28;

    V.proc.onaudioprocess=e=>{
      if(!V.open||V.state!=='listening'||V.muted)return;
      const raw=e.inputBuffer.getChannelData(0);
      const pcm=downsample(raw,inRate,V.sr);
      const chunkMs=(pcm.length/V.sr)*1000;

      // считаем RMS
      let sum=0;
      for(let i=0;i<pcm.length;i++)sum+=pcm[i]*pcm[i];
      const rms=Math.sqrt(sum/pcm.length);

      // быстрая калибровка фонового шума (первые 300мс)
      if(!V.speechActive&&V.calibMs<300){
        V.calibMs+=chunkMs;V.calibSum+=rms;V.calibN++;
        V.noiseFloor=Math.min(0.035,Math.max(0.005,(V.calibSum/V.calibN)*1.1));
      }

      const startThr=Math.max(0.017,V.noiseFloor*2.6);
      const keepThr=Math.max(0.011,V.noiseFloor*1.8);

      if(!V.speechActive){
        V.preRoll.push(pcm);
        V.preRollSamples+=pcm.length;
        while(V.preRollSamples>maxPreRoll&&V.preRoll.length>1){
          const drop=V.preRoll.shift();
          V.preRollSamples-=drop.length;
        }
        if(rms>=startThr){
          V.speechActive=true;
          V.speechMs=chunkMs;
          V.silenceMs=0;
          V.recChunks=V.preRoll.slice();
          V.recSamples=V.preRollSamples;
          V.preRoll=[];V.preRollSamples=0;
          setState('listening','Слышу вас…');
        }else if(V.calibMs>=300){
          // плавная адаптация шумового порога
          V.noiseFloor=V.noiseFloor*0.97+Math.min(rms,0.03)*0.03;
        }
      }else{
        V.recChunks.push(pcm);
        V.recSamples+=pcm.length;
        if(rms>=keepThr){
          V.speechMs+=chunkMs;
          V.silenceMs=0;
        }else{
          V.silenceMs+=chunkMs;
        }
        if((V.silenceMs>=1050&&V.speechMs>=320)||V.recSamples>=maxUtterance){
          commitUtterance();
        }
      }
    };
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
        updateTranscripts();
        if(!V.speechActive){V.speechActive=true;setState('listening','Слышу вас…')}
      }
    };
    r.onend=()=>{
      if(V.srRec!==r)return;
      V.srRec=null;
      if(!V.open||V.state!=='listening')return;
      const said=V.srText.trim();
      V.srText='';
      V.speechActive=false;
      if(said)handleUserText(said);
      else if(!V.muted)setTimeout(()=>{if(V.open&&V.state==='listening'&&!V.muted)startBrowserStt()},220);
    };
    r.onerror=()=>{
      if(V.srRec!==r)return;
      V.srRec=null;
      if(V.open&&V.state==='listening'&&!V.muted){
        setTimeout(()=>{if(V.open&&V.state==='listening'&&!V.muted)startBrowserStt()},500);
      }
    };
    try{r.start()}catch(e){}
  }
  function stopBrowserStt(){
    if(V.srRec){const r=V.srRec;V.srRec=null;try{r.abort()}catch(e){}}
  }

  /* ---------- отправка аудио в STT ---------- */
  async function commitUtterance(){
    if(!V.open||V.state!=='listening')return;
    const chunks=V.recChunks.slice();
    const total=V.recSamples;
    resetCapture();
    if(total<V.sr*0.28){
      setState('listening');
      return;
    }
    const myTurn=++V.turnId;
    setState('transcribing');
    try{
      const wavAb=encodeWav(chunks,total,V.sr);
      const text=await transcribeWav(wavAb);
      if(!V.open||myTurn!==V.turnId)return;
      const clean=String(text||'').trim();
      if(!clean||clean.length<2){
        startListening();
        return;
      }
      await handleUserText(clean);
    }catch(e){
      if(!V.open||myTurn!==V.turnId)return;
      toast('Не удалось распознать речь: '+(e&&e.message?e.message.slice(0,80):'ошибка'));
      startListening();
    }
  }

  async function transcribeWav(wavAb){
    const cfg=V.sttCfg;
    if(!cfg)throw new Error('STT не настроен');
    const b64=abToBase64(wavAb);
    let res;
    if(cfg.kind==='managed-or'||cfg.kind==='managed-oai'){
      const body=JSON.stringify({model:cfg.model,input_audio:{data:b64,format:'wav'},language:'ru'});
      res=await managedFetch('stt',cfg.model,body);
    }else if(cfg.kind==='direct-or'){
      res=await fetch(cfg.base+'/audio/transcriptions',{
        method:'POST',
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key},
        body:JSON.stringify({model:cfg.model,input_audio:{data:b64,format:'wav'}})
      });
    }else{
      const fd=new FormData();
      fd.append('file',new Blob([wavAb],{type:'audio/wav'}),'audio.wav');
      fd.append('model',cfg.model);
      fd.append('language','ru');
      res=await fetch(cfg.base+'/audio/transcriptions',{
        method:'POST',
        headers:{Authorization:'Bearer '+cfg.key},
        body:fd
      });
    }
    if(!res.ok){
      let msg='HTTP '+res.status;
      try{const j=await res.json();msg=(j.error&&(j.error.message||j.error))||j.message||msg}catch(e){}
      throw new Error(msg);
    }
    const j=await res.json();
    return (j&&typeof j.text==='string')?j.text:'';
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
    updateTranscripts();
    V.textBuf+=delta;

    // не режем внутри открытого блока кода ```
    const ticks=(V.textBuf.match(/```/g)||[]).length;
    if(ticks%2===1)return;

    const minFirst=38,minNext=110,maxLen=240;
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
    const cfg=V.ttsCfg;
    if(!cfg||cfg.kind==='browser')return {browser:true,text:text};
    const signal=V.ttsAbort?V.ttsAbort.signal:undefined;
    try{
      let res;
      if(cfg.kind==='managed-or'||cfg.kind==='managed-oai'){
        const body=JSON.stringify({model:cfg.model,input:text,response_format:'mp3'});
        res=await managedFetch('tts',cfg.model,body,signal);
      }else{
        res=await fetch(cfg.base+'/audio/speech',{
          method:'POST',
          signal:signal,
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+cfg.key},
          body:JSON.stringify({model:cfg.model,input:text,response_format:'mp3'})
        });
      }
      if(!res.ok){
        if(res.status===429&&!V.ttsFallbackNotice){
          V.ttsFallbackNotice=true;
          if(V.badgeEl)V.badgeEl.textContent='Голос системы (лимит)';
        }
        return {browser:true,text:text};
      }
      const ab=await res.arrayBuffer();
      if(!V.open||turnId!==V.turnId||!ab.byteLength)return null;
      if(V.ctx.state==='suspended')await V.ctx.resume();
      const audioBuf=await V.ctx.decodeAudioData(ab.slice(0));
      return {buffer:audioBuf};
    }catch(e){
      if(signal&&signal.aborted)return null;
      return {browser:true,text:text};
    }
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
      if(res.buffer){
        await playAudioBuffer(res.buffer,turnId);
      }else if(res.browser&&res.text){
        await playBrowserSpeech(res.text,turnId);
      }
    }
    V.playing=false;
    checkTurnFinished(turnId);
  }

  function playAudioBuffer(audioBuf,turnId){
    return new Promise(resolve=>{
      if(!V.open||turnId!==V.turnId||!V.ctx){resolve();return}
      const src=V.ctx.createBufferSource();
      src.buffer=audioBuf;
      src.connect(V.outAnalyser||V.ctx.destination);
      V.curSource=src;
      src.onended=()=>{
        if(V.curSource===src)V.curSource=null;
        resolve();
      };
      try{src.start(0)}catch(e){V.curSource=null;resolve()}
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
  async function handleUserText(text){
    if(!V.open)return;
    const myTurn=V.turnId;
    V.userText=text;
    V.replyText='';
    V.textBuf='';
    V.firstChunkSent=false;
    V.genDone=false;
    V.ttsAbort=new AbortController();
    updateTranscripts();
    setState('thinking');

    // записываем сообщение пользователя в текущий чат точно так же, как в send()
    const um={role:'user',content:text,timestamp:Date.now()};
    cur.messages.push(um);
    if(cur.messages.length===1)cur.title=text.replace(/\s+/g,' ').slice(0,42);
    if(S.chats.indexOf(cur)<0)S.chats.unshift(cur);
    cur.updated=Date.now();
    S.lastModel=cur.model;
    save();
    if(typeof syncPushChat==='function')syncPushChat(cur);

    // вызываем стандартный generate() — работают все провайдеры, биллинг, веб-поиск и история
    generate({
      checked:true,
      voice:true,
      onDelta:d=>feedTtsStream(d,myTurn),
      onDone:g=>{
        if(!V.open||myTurn!==V.turnId)return;
        if(g&&g.err&&!g.stopped){
          const em=(g.err&&(g.err.message||g.err.raw))||'Ошибка модели';
          V.replyText='Ошибка: '+em;
          updateTranscripts();
          setState('error','Не удалось получить ответ');
          setTimeout(()=>{if(V.open&&myTurn===V.turnId)startListening()},2200);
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
    resetCapture();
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
      resetCapture();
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
    }else if(V.state==='listening'&&V.speechActive){
      if(V.sttCfg&&V.sttCfg.kind==='browser'){
        if(V.srRec){try{V.srRec.stop()}catch(e){}}
      }else{
        commitUtterance();
      }
    }else if(V.state==='muted'){
      toggleMute();
    }
  }

  /* ---------- анимация сферы от уровня звука ---------- */
  function startAnim(){
    const buf=new Uint8Array(64);
    const loop=()=>{
      if(!V.open)return;
      let level=0;
      const an=V.state==='speaking'?V.outAnalyser:(V.state==='listening'&&!V.muted?V.inAnalyser:null);
      if(an){
        an.getByteTimeDomainData(buf);
        let sum=0;
        for(let i=0;i<buf.length;i++){
          const v=(buf[i]-128)/128;
          sum+=v*v;
        }
        level=Math.min(1,Math.sqrt(sum/buf.length)*4.2);
      }else if(V.state==='thinking'||V.state==='transcribing'){
        level=0.22+0.14*Math.sin(performance.now()/260);
      }
      if(V.orb)V.orb.style.setProperty('--lvl',level.toFixed(3));
      V.raf=requestAnimationFrame(loop);
    };
    V.raf=requestAnimationFrame(loop);
  }

  /* ---------- открытие и закрытие Live-режима ---------- */
  async function openVoice(){
    if(V.open)return;
    if(!cur.model||!avail().includes(cur.model)){await needModel();return}
    const sttCfg=pickStt();
    if(!sttCfg){
      infoBox('Голосовой режим недоступен','Подключите OpenRouter, OpenAI или Groq (или откройте приложение в браузере с поддержкой микрофона).');
      return;
    }
    const ttsCfg=pickTts();

    // синхронно разблокируем AudioContext внутри клика (обязательно для iOS WKWebView)
    try{
      const AC=window.AudioContext||window.webkitAudioContext;
      if(!V.ctx)V.ctx=new AC();
      if(V.ctx.state==='suspended')V.ctx.resume();
    }catch(e){}

    if(busy)stopGen();
    try{inp.blur()}catch(e){}

    ensureDom();
    V.open=true;
    voiceMode=true;
    V.muted=false;
    V.sttCfg=sttCfg;
    V.ttsCfg=ttsCfg;
    V.ttsFallbackNotice=false;
    V.userText='';
    V.replyText='';
    V.turnId++;
    V.modelEl.textContent=modelLabel(cur.model);
    V.badgeEl.textContent=ttsCfg.label;
    updateTranscripts();
    V.el.classList.add('on');
    pushLayer(closeVoice);
    setState('idle','Включаю микрофон…');
    hap('medium');

    try{
      await initAudioGraph();
      if(!V.open)return;
      acquireWakeLock();
      startAnim();
      startListening();
    }catch(e){
      closeVoice();
      warnBox('Нет доступа к микрофону','Разрешите доступ к микрофону в настройках Telegram или телефона, чтобы общаться голосом.');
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
    if(busy)stopGen();
    releaseWakeLock();

    if(V.proc){try{V.proc.disconnect();V.proc.onaudioprocess=null}catch(e){}V.proc=null}
    if(V.silentGain){try{V.silentGain.disconnect()}catch(e){}V.silentGain=null}
    if(V.micSrc){try{V.micSrc.disconnect()}catch(e){}V.micSrc=null}
    if(V.inAnalyser){try{V.inAnalyser.disconnect()}catch(e){}V.inAnalyser=null}
    if(V.outAnalyser){try{V.outAnalyser.disconnect()}catch(e){}V.outAnalyser=null}
    if(V.stream){try{V.stream.getTracks().forEach(t=>t.stop())}catch(e){}V.stream=null}

    if(V.el){V.el.classList.remove('on');V.el.dataset.state='idle'}
    popLayer(closeVoice);
    renderAll();
  }

  // глобальная точка входа и кнопка в композере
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
