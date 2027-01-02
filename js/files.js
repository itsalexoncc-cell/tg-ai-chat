'use strict';
/* ---------- универсальный обработчик файлов и хранилище (IndexedDB) ----------
   • Изображения (медиа) остаются нативными (kind: 'image') и при необходимости сжимаются.
   • PDF остаётся нативным (kind: 'pdf') для моделей с поддержкой PDF, а если модель PDF не поддерживает
     (или вернула ошибку формата) — автоматически конвертируется в текст через лениво загружаемый pdf.js.
     Если PDF — скан без текстового слоя и модель умеет видеть фото, страницы рендерятся в JPEG.
   • Документы (docx, xlsx, pptx, odt, ods, odp, rtf, epub, fb2), текстовые файлы/код и zip-архивы с текстом
     конвертируются в чистый Markdown/текст прямо в браузере и работают с любой моделью.
   • В IndexedDB для конвертированных документов и PDF хранится оригинал под ключом id (чтобы «Скачать»
     отдавал исходный файл и работало переключение моделей), а извлечённый текст кешируется под id + ':txt'. */

const LIM={
  files:5,                 // файлов в одном сообщении
  img:30*MB,               // исходное фото (дальше всё равно сжимается)
  imgKeep:1.5*MB,          // фото меньше этого размера и разрешения не пересжимаем
  imgDim:2048,             // длинная сторона после сжатия
  imgOut:3*MB,             // целевой размер сжатого фото
  gif:2*MB,                // GIF больше этого превращаем в обычную картинку
  pdf:12*MB,               // исходный PDF
  doc:15*MB,               // исходный docx / xlsx / pptx / odt / epub / zip
  textRaw:5*MB,            // исходный текстовый/код файл до обрезки
  text:250*KB,             // извлечённый текст одного файла (≈ 60–75k токенов)
  histText:160*KB,         // суммарный бюджет текстов вложений из старых сообщений диалога
  total:12*MB,             // фото + PDF в одном сообщении (после сжатия)
  botSend:25*MB,           // файл, отправляемый через бота
  pdfMaxPages:200,         // максимум страниц PDF для текстового извлечения
  pdfScanPages:6,          // максимум страниц PDF-скана для рендера в JPEG
  zipMaxFiles:30           // максимум текстовых файлов из одного ZIP-архива
};

const IMG_MIME={jpg:'image/jpeg',jpeg:'image/jpeg',jpe:'image/jpeg',jfif:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',heic:'image/heic',heif:'image/heif',bmp:'image/bmp',avif:'image/avif',tif:'image/tiff',tiff:'image/tiff'};
const DIRECT_IMG=['image/jpeg','image/png','image/webp','image/gif'];
const OFFICE_EXT=new Set(['docx','xlsx','pptx']);
const ODF_EXT=new Set(['odt','ods','odp']);
const EBOOK_EXT=new Set(['epub','fb2']);
const IWORK_EXT=new Set(['pages','key']);
const LEGACY_EXT=new Set(['doc','xls','ppt','numbers','wps']);
const AV_EXT=new Set(['mp3','wav','ogg','oga','m4a','aac','flac','opus','amr','mp4','mov','avi','mkv','webm','m4v','3gp','wmv']);
const ARCH_EXT=new Set(['rar','7z','tar','gz','tgz','bz2','xz','apk','exe','dmg','iso','msi','jar']);
const SKIP_ZIP_DIR=/(^|\/)(__MACOSX|\.git|node_modules|\.svn|\.hg|\.DS_Store)(\/|$)/i;
const BIN_EXT=new Set(['png','jpg','jpeg','gif','webp','bmp','ico','heic','avif','tif','tiff','pdf','mp3','wav','ogg','mp4','mov','avi','mkv','webm','woff','woff2','ttf','otf','eot','exe','dll','so','dylib','bin','class','pyc','o','a','zip','rar','7z','gz','tar','dmg','iso','apk','ipa','wasm','sqlite','db']);

const fext=n=>{const m=/\.([a-z0-9]+)$/i.exec(n||'');return m?m[1].toLowerCase():''};
const isPdf=t=>t==='application/pdf';
const txtKey=id=>id+':txt';
const docKey=id=>'doc:'+id;
function estTokens(input){
  if(typeof input==='string'){
    if(window.ContextEngine&&typeof window.ContextEngine.estimateTextTokens==='function'){
      return Math.max(1,window.ContextEngine.estimateTextTokens(input));
    }
    let tok=0;
    for(let i=0;i<input.length;i++){
      const c=input.charCodeAt(i);
      if(c>=0x0400&&c<=0x052f)tok+=1/2.2;
      else if(c>0x2e7f)tok+=0.85;
      else if((c>=0x41&&c<=0x5a)||(c>=0x61&&c<=0x7a)||(c>=0x30&&c<=0x39))tok+=0.25;
      else if(c===0x20||c===0x09||c===0x0a||c===0x0d)tok+=0.22;
      else tok+=0.35;
    }
    return Math.max(1,Math.ceil(tok));
  }
  return Math.max(1,Math.ceil((input||0)/3));
}

const isBinaryDoc=a=>{
  if(!a)return false;
  const t=String(a.type||'').toLowerCase().split(';')[0].trim();
  const ext=fext(a.name||'');
  return t==='application/vnd.openxmlformats-officedocument.wordprocessingml.document'||
    t==='application/vnd.apple.pages'||
    ext==='docx'||ext==='pages';
};
/* вид вложения: image | pdf | doc | text (у старых сообщений поля kind нет — определяем по типу) */
function kindOf(a){
  if(a&&a.kind){
    if(a.kind==='text'&&isBinaryDoc(a)&&!a.from)return 'doc';
    return a.kind;
  }
  const t=(a&&a.type)||'';
  if(/^image\//.test(t))return 'image';
  if(isPdf(t))return 'pdf';
  if(isBinaryDoc(a)&&!(a&&a.from))return 'doc';
  return 'text';
}
class Rej extends Error{constructor(why,x){super(why);this.why=why;if(x)Object.assign(this,x)}}

const pending=[];            // вложения, ещё не отправленные: {id,name,state:'up'|'ok',kind,type,size,blob,textBlob,w,h,from}
const memFiles=new Map();    // копия в памяти, пока файл не записан в IndexedDB (или если она недоступна)
const urlCache=new Map();    // id -> object URL для превью
const pdfScanCache=new Map();// id -> {totalPages} если PDF уже проверен и оказался сканом без текстового слоя
const IDB_NAME=(IS_DEV?'dev.':'')+'tgai.files';
let dbP=null;
function idb(){
  if(dbP)return dbP;
  dbP=new Promise((res,rej)=>{
    try{
      const r=indexedDB.open(IDB_NAME,1);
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
async function fileSaveText(id,text){
  const blob=new Blob([String(text||'')],{type:'text/plain;charset=utf-8'});
  return fileSave(txtKey(id),blob);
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
async function fileGetTextBlob(a){
  if(!a||!a.id)return null;
  const cached=await fileGet(txtKey(a.id));
  if(cached)return cached;
  if(kindOf(a)==='text'&&!isBinaryDoc(a))return fileGet(a.id);
  return null;
}
/* Хранилище сгенерированных документов по ID (паттерн «Ссылки вместо контента») */
const _docMemCache=new Map();
async function docSave(docId,docObj,readableText){
  if(!docId||!docObj)return false;
  const key=docKey(docId);
  _docMemCache.set(docId,docObj);
  try{
    const jsonBlob=new Blob([JSON.stringify(docObj)],{type:'application/json;charset=utf-8'});
    const ok1=await fileSave(key,jsonBlob);
    if(typeof readableText==='string'&&readableText.trim()){
      await fileSaveText(key,readableText);
    }
    return ok1;
  }catch(e){return false}
}
async function docGet(docId){
  if(!docId)return null;
  if(_docMemCache.has(docId))return _docMemCache.get(docId);
  try{
    const b=await fileGet(docKey(docId));
    if(!b)return null;
    const obj=JSON.parse(await blobText(b));
    if(obj&&typeof obj==='object'){
      _docMemCache.set(docId,obj);
      return obj;
    }
  }catch(e){}
  return null;
}
async function docGetText(docId){
  if(!docId)return '';
  try{
    const tb=await fileGet(txtKey(docKey(docId)));
    if(tb)return await blobText(tb);
    const obj=await docGet(docId);
    if(obj&&window.DocGen&&typeof DocGen.buildReadableText==='function'){
      return DocGen.buildReadableText(obj)||'';
    }
  }catch(e){}
  return '';
}
async function docDel(docId){
  if(!docId)return;
  _docMemCache.delete(docId);
  return fileDel([docKey(docId)]);
}
async function loadMsgDocData(m){
  if(!m||typeof m!=='object')return null;
  if(m.docRef&&m.docRef.id){
    const loaded=await docGet(m.docRef.id);
    if(loaded)return loaded;
  }
  if(m.docData&&typeof m.docData==='object'){
    // Бесшовная ленивая миграция legacy docData -> IndexedDB + компактный docRef
    const docId=(m.docRef&&m.docRef.id)||m.docData.id||uid();
    const docObj=m.docData;
    const cleanTxt=(window.DocGen&&typeof DocGen.buildReadableText==='function')?DocGen.buildReadableText(docObj):'';
    const ok=await docSave(docId,docObj,cleanTxt);
    if(ok){
      const docFile=(m.files||[]).find(f=>kindOf(f)!=='image');
      m.docRef={
        id:docId,
        title:String(docObj.title||'Документ'),
        subtitle:String(docObj.subtitle||''),
        ext:String(docObj.format||(docFile&&docFile.name&&docFile.name.split('.').pop())||'docx'),
        summary:String(docObj.summary||m.content||'').slice(0,320),
        fileId:docFile?String(docFile.id||''):'',
        size:docFile?(Number(docFile.size)||0):0
      };
      delete m.docData;
      if(typeof saveLocalOnly==='function')saveLocalOnly();
    }
    return docObj;
  }
  return null;
}
async function migrateLegacyDocs(){
  try{
    let changed=false;
    const chats=Array.isArray(S&&S.chats)?S.chats:[];
    for(const ch of chats){
      const msgs=Array.isArray(ch&&ch.messages)?ch.messages:[];
      for(const m of msgs){
        if(!m||!m.docData||typeof m.docData!=='object')continue;
        await loadMsgDocData(m);
        if(!m.docData)changed=true;
      }
    }
    if(changed&&typeof saveLocalOnly==='function')saveLocalOnly();
  }catch(e){}
}
async function fileDel(ids){
  ids=(ids||[]).filter(Boolean);if(!ids.length)return;
  const all=[];
  ids.forEach(id=>{
    all.push(id);
    if(String(id).indexOf('doc:')===0)_docMemCache.delete(String(id).slice(4));
    if(!String(id).endsWith(':txt'))all.push(txtKey(id));
  });
  all.forEach(id=>{
    memFiles.delete(id);
    pdfScanCache.delete(id);
    const u=urlCache.get(id);if(u){try{URL.revokeObjectURL(u)}catch(e){}urlCache.delete(id)}
  });
  try{
    const db=await idb();
    await new Promise(res=>{const t=db.transaction('files','readwrite');const st=t.objectStore('files');all.forEach(id=>st.delete(id));t.oncomplete=res;t.onerror=res;t.onabort=res});
  }catch(e){}
}
const msgFileIds=m=>{
  const ids=[].concat((m.attachments||[]).map(a=>a.id),(m.files||[]).map(a=>a.id));
  if(m.docRef&&m.docRef.id)ids.push(docKey(m.docRef.id));
  if(m.docRef&&m.docRef.fileId)ids.push(m.docRef.fileId);
  return ids.filter(Boolean);
};
async function gcFiles(){   // удаляет файлы, не привязанные ни к одному сообщению (например, не отправленные)
  try{
    const used=new Set();
    S.chats.forEach(c=>(c.messages||[]).forEach(m=>msgFileIds(m).forEach(id=>{used.add(id);used.add(txtKey(id))})));
    (Array.isArray(S.projects)?S.projects:[]).forEach(p=>(p&&Array.isArray(p.files)?p.files:[]).forEach(f=>{if(f&&f.id){used.add(f.id);used.add(txtKey(f.id))}}));
    const db=await idb();
    const keys=await new Promise((res,rej)=>{const q=db.transaction('files').objectStore('files').getAllKeys();q.onsuccess=()=>res(q.result||[]);q.onerror=()=>rej(q.error)});
    await fileDel(keys.filter(k=>!used.has(k)));
  }catch(e){}
}
const chatFileIds=c=>{const r=[];(c.messages||[]).forEach(m=>msgFileIds(m).forEach(id=>r.push(id)));return r};
function getUrl(id,blob){let u=urlCache.get(id);if(!u){u=URL.createObjectURL(blob);urlCache.set(id,u)}return u}
function findAtt(id){
  const scan=c=>{for(const m of c.messages){for(const a of msgFiles(m))if(a.id===id)return a}return null};
  return (cur&&scan(cur))||S.chats.reduce((r,c)=>r||scan(c),null);
}
function findAttMsg(id){
  const scan=c=>{for(const m of c.messages){for(const a of msgFiles(m))if(a.id===id)return m}return null};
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
/* Дополнительное сжатие фото под оставшийся бюджет LIM.total, чтобы не отказывать при загрузке нескольких фото */
async function recompressImageToBudget(r,budget){
  if(!r||r.kind!=='image'||budget<64*KB)return null;
  let im;
  try{im=await decodeImg(r.blob)}catch(e){return null}
  const w=im.naturalWidth||im.width,h=im.naturalHeight||im.height,mx=Math.max(w,h);
  if(!w||!h){if(im.close)im.close();return null}
  let k=Math.min(1,1600/mx),q=.78,out=null;
  try{
    for(let i=0;i<4;i++){
      const cv=document.createElement('canvas');
      cv.width=Math.max(1,Math.round(w*k));cv.height=Math.max(1,Math.round(h*k));
      const cx=cv.getContext('2d');cx.fillStyle='#fff';cx.fillRect(0,0,cv.width,cv.height);cx.drawImage(im,0,0,cv.width,cv.height);
      out=await new Promise(res=>cv.toBlob(res,'image/jpeg',q));
      cv.width=cv.height=0;
      if(!out)break;
      if(out.size<=budget){
        if(im.close)im.close();
        return {kind:'image',type:'image/jpeg',blob:out,size:out.size,w:Math.round(w*k),h:Math.round(h*k)};
      }
      k*=.72;q=Math.max(.45,q-.1);
    }
  }catch(e){}
  if(im.close)im.close();
  return null;
}

/* ----- текст и общие утилиты ----- */
function looksBinary(u){
  const n=Math.min(u.length,8192);let ctl=0;
  for(let i=0;i<n;i++){const b=u[i];if(b===0)return true;if(b<9||(b>13&&b<32&&b!==27))ctl++}
  return n>0&&ctl/n>0.1;
}
const bomOf=u=>(u[0]===0xFF&&u[1]===0xFE)?'utf-16le':(u[0]===0xFE&&u[1]===0xFF)?'utf-16be':'';
function decodeText(buf){
  const u=buf instanceof Uint8Array?buf:new Uint8Array(buf),bom=bomOf(u);
  if(bom)return new TextDecoder(bom).decode(u);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(u)}catch(e){}
  try{return new TextDecoder('windows-1251').decode(u)}catch(e){}   // старые русские .txt и .csv
  return new TextDecoder('utf-8').decode(u);
}
function trimExtractedText(txt,label){
  txt=String(txt||'').replace(/\r\n?/g,'\n').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
  let warn='';
  if(txt.length>LIM.text){
    const cut=txt.lastIndexOf('\n',LIM.text);
    const pos=cut>LIM.text*0.8?cut:LIM.text;
    txt=txt.slice(0,pos).trimEnd()+'\n\n[…текст обрезан: '+(label||'документ')+' слишком большой, показаны первые ~'+fmtSize(pos)+' (~'+estTokens(pos).toLocaleString('ru-RU')+' токенов)]';
    warn='Файл очень большой: модель получит только начало (около '+fmtSize(LIM.text)+' текста).';
  }
  return {text:txt,warn:warn};
}
async function prepText(f){
  const head=new Uint8Array(await readBuf(f.slice(0,8192)));
  if(!bomOf(head)&&looksBinary(head))throw new Rej('type');
  if(f.size>LIM.textRaw)throw new Rej('size',{size:f.size,max:LIM.textRaw});
  const raw=decodeText(await readBuf(f));
  if(!raw.trim())throw new Rej('empty');
  const trimmed=trimExtractedText(raw,'файл');
  const blob=new Blob([trimmed.text],{type:'text/plain;charset=utf-8'});
  return {kind:'text',type:'text/plain',blob:blob,size:blob.size,warn:trimmed.warn};
}

/* ----- ZIP распаковка (для docx, xlsx, pptx, odt, ods, odp, epub и обычных .zip) ----- */
async function inflateRaw(u8){
  const ds=new DecompressionStream('deflate-raw'),w=ds.writable.getWriter();
  w.write(u8);w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}
async function gunzip(u8){
  const ds=new DecompressionStream('gzip'),w=ds.writable.getWriter();
  w.write(u8);w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}
async function unzip(buf,want,opts){
  opts=opts||{};
  const maxEntry=opts.maxEntry||40*MB,maxTotal=opts.maxTotal||80*MB,maxFiles=opts.maxFiles||500;
  const u8=buf instanceof Uint8Array?buf:new Uint8Array(buf);
  const dv=new DataView(u8.buffer,u8.byteOffset,u8.byteLength),out=new Map();
  let e=u8.length-22;const min=Math.max(0,u8.length-65557);
  for(;e>=min;e--)if(dv.getUint32(e,true)===0x06054b50)break;
  if(e<min)throw new Error('zip');
  const cnt=dv.getUint16(e+10,true);let p=dv.getUint32(e+16,true);
  const td=new TextDecoder();
  let total=0,extracted=0;
  for(let i=0;i<cnt;i++){
    if(p+46>u8.length||dv.getUint32(p,true)!==0x02014b50)throw new Error('zip');
    const flag=dv.getUint16(p+8,true),method=dv.getUint16(p+10,true),csize=dv.getUint32(p+20,true),usize=dv.getUint32(p+24,true);
    const nl=dv.getUint16(p+28,true),xl=dv.getUint16(p+30,true),cl=dv.getUint16(p+32,true),lho=dv.getUint32(p+42,true);
    const name=td.decode(u8.subarray(p+46,p+46+nl));
    p+=46+nl+xl+cl;
    if(!want(name,{usize:usize,csize:csize,encrypted:!!(flag&1),method:method}))continue;
    if(flag&1){if(opts.skipBad)continue;throw new Error('encrypted')}
    if(method!==0&&method!==8){if(opts.skipBad)continue;throw new Error('method')}
    if(usize>maxEntry||total+usize>maxTotal){if(opts.skipBad)continue;throw new Error('zip bomb')}
    if(extracted>=maxFiles)break;
    const start=lho+30+dv.getUint16(lho+26,true)+dv.getUint16(lho+28,true);
    if(start+csize>u8.length)throw new Error('zip');
    const data=u8.subarray(start,start+csize);
    const dec=method===0?data:await inflateRaw(data);
    total+=dec.byteLength;
    extracted++;
    out.set(name,dec);
  }
  return out;
}

/* ----- XML / Markdown помощники ----- */
const XENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
const xmlDec=s=>String(s||'').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(m,g)=>{
  if(g[0]==='#'){const c=g[1]==='x'||g[1]==='X'?parseInt(g.slice(2),16):parseInt(g.slice(1),10);try{return String.fromCodePoint(c)}catch(e){return ''}}
  return XENT[g.toLowerCase()]||m;
});
function parseXmlDom(xml){
  if(typeof DOMParser==='undefined')return null;
  try{
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    if(!doc||doc.getElementsByTagName('parsererror').length)return null;
    return doc;
  }catch(e){return null}
}
const mdCell=s=>String(s==null?'':s).replace(/\s*\n+\s*/g,' ').replace(/\|/g,'\\|').trim();
function formatTable(rows){
  rows=rows.filter(r=>r.some(c=>String(c||'').trim()));
  if(!rows.length)return '';
  const maxC=rows.reduce((m,r)=>Math.max(m,r.length),0);
  if(!maxC)return '';
  // Для широких или очень длинных таблиц TSV экономит токены; для обычных — Markdown-таблица
  if(maxC>16||rows.length>400){
    return rows.map(r=>r.map(c=>String(c==null?'':c).replace(/\s*\n+\s*/g,' ').trim()).join('\t').replace(/\t+$/,'')).join('\n');
  }
  const pad=r=>{const a=[];for(let i=0;i<maxC;i++)a.push(mdCell(r[i]));return '| '+a.join(' | ')+' |'};
  const sep='| '+Array(maxC).fill('---').join(' | ')+' |';
  const lines=[pad(rows[0]),sep];
  for(let i=1;i<rows.length;i++)lines.push(pad(rows[i]));
  return lines.join('\n');
}

/* ----- MS Office (docx, xlsx, pptx) → Markdown ----- */
function docxParaText(pNode){
  let out='';
  const walk=n=>{
    if(!n)return;
    if(n.nodeType===1){
      const ln=n.localName;
      if(ln==='t'||ln==='delText'){out+=n.textContent||'';return}
      if(ln==='tab'){out+='\t';return}
      if(ln==='br'||ln==='cr'){out+='\n';return}
      if(ln==='pPr'||ln==='rPr'||ln==='instrText'||ln==='del')return;
    }
    for(let c=n.firstChild;c;c=c.nextSibling)walk(c);
  };
  walk(pNode);
  return out;
}
function docxHeadingLevel(pNode){
  const pPr=Array.from(pNode.childNodes).find(c=>c.nodeType===1&&c.localName==='pPr');
  if(!pPr)return 0;
  const st=Array.from(pPr.childNodes).find(c=>c.nodeType===1&&c.localName==='pStyle');
  if(!st)return 0;
  const val=String(st.getAttribute('w:val')||st.getAttribute('val')||'');
  const m=/^(?:Heading|Заголовок|Title|TOC ?Heading)\s*([1-6])?$/i.exec(val)||/^([1-6])$/.exec(val);
  if(!m)return 0;
  if(/^Title$/i.test(val))return 1;
  return Math.min(6,Math.max(1,parseInt(m[1]||'1',10)));
}
function docxIsList(pNode){
  const pPr=Array.from(pNode.childNodes).find(c=>c.nodeType===1&&c.localName==='pPr');
  return !!(pPr&&Array.from(pPr.childNodes).some(c=>c.nodeType===1&&c.localName==='numPr'));
}
function docxBodyDom(doc){
  const body=doc.getElementsByTagNameNS('*','body')[0]||doc.documentElement;
  if(!body)return '';
  const blocks=[];
  const walkBlock=parent=>{
    for(let ch=parent.firstChild;ch;ch=ch.nextSibling){
      if(ch.nodeType!==1)continue;
      const ln=ch.localName;
      if(ln==='p'){
        const t=docxParaText(ch).trim();
        if(!t)continue;
        const h=docxHeadingLevel(ch);
        if(h)blocks.push('#'.repeat(h)+' '+t);
        else if(docxIsList(ch))blocks.push('- '+t);
        else blocks.push(t);
      }else if(ln==='tbl'){
        const rows=[];
        for(let tr=ch.firstChild;tr;tr=tr.nextSibling){
          if(tr.nodeType!==1||tr.localName!=='tr')continue;
          const row=[];
          for(let tc=tr.firstChild;tc;tc=tc.nextSibling){
            if(tc.nodeType!==1||tc.localName!=='tc')continue;
            const parts=[];
            for(let p=tc.firstChild;p;p=p.nextSibling){
              if(p.nodeType===1&&p.localName==='p'){
                const pt=docxParaText(p).trim();
                if(pt)parts.push(pt);
              }
            }
            row.push(parts.join(' '));
          }
          if(row.length)rows.push(row);
        }
        const tbl=formatTable(rows);
        if(tbl)blocks.push(tbl);
      }else if(ln==='sdt'){
        const content=Array.from(ch.childNodes).find(c=>c.nodeType===1&&c.localName==='sdtContent');
        if(content)walkBlock(content);
      }
    }
  };
  walkBlock(body);
  return blocks.join('\n\n');
}
function docxXmlFallback(xml){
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
function docxText(files){
  const td=new TextDecoder();
  const xml=td.decode(files.get('word/document.xml')||new Uint8Array());
  const dom=parseXmlDom(xml);
  let main=dom?docxBodyDom(dom):'';
  if(!main.trim())main=docxXmlFallback(xml);
  // Добавляем сноски, если они есть
  const fnRaw=files.get('word/footnotes.xml');
  if(fnRaw){
    const fnDom=parseXmlDom(td.decode(fnRaw));
    const notes=[];
    if(fnDom){
      const fns=fnDom.getElementsByTagNameNS('*','footnote');
      for(let i=0;i<fns.length;i++){
        const id=fns[i].getAttribute('w:id')||fns[i].getAttribute('id')||'';
        if(id==='-1'||id==='0')continue;
        const t=Array.from(fns[i].getElementsByTagNameNS('*','p')).map(p=>docxParaText(p).trim()).filter(Boolean).join(' ');
        if(t)notes.push('['+id+'] '+t);
      }
    }
    if(notes.length)main+='\n\n## Сноски\n'+notes.join('\n');
  }
  return main;
}
function pptxExtractXmlText(xml){
  const dom=parseXmlDom(xml);
  if(dom){
    const paras=dom.getElementsByTagNameNS('*','p');
    const lines=[];
    for(let i=0;i<paras.length;i++){
      let line='';
      const ts=paras[i].getElementsByTagNameNS('*','t');
      for(let j=0;j<ts.length;j++)line+=ts[j].textContent||'';
      if(line.trim())lines.push(line.trim());
    }
    return lines.join('\n');
  }
  let t='';const re=/<\/a:p>|<a:t(?:\s[^>]*)?>([^<]*)<\/a:t>/g;let m;
  while((m=re.exec(xml)))t+=m[1]!==undefined?xmlDec(m[1]):'\n';
  return t.replace(/\n{2,}/g,'\n').trim();
}
function pptxText(files){
  const td=new TextDecoder();
  const slides=Array.from(files.keys()).filter(n=>/^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a,b)=>parseInt(a.replace(/\D+/g,''))-parseInt(b.replace(/\D+/g,'')));
  return slides.map((n,i)=>{
    const num=parseInt(n.replace(/\D+/g,''),10)||(i+1);
    const body=pptxExtractXmlText(td.decode(files.get(n)));
    const noteFile=files.get('ppt/notesSlides/notesSlide'+num+'.xml');
    const notes=noteFile?pptxExtractXmlText(td.decode(noteFile)):'';
    let s='## Слайд '+(i+1)+'\n'+body;
    if(notes&&notes!==String(num))s+='\n\n> Заметки: '+notes.replace(/\n+/g,' ');
    return s.trim();
  }).filter(Boolean).join('\n\n');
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
    const rows=[];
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
      if(row.some(x=>x!=null&&String(x).trim()))rows.push(Array.from(row,x=>x==null?'':x));
    }
    const tbl=formatTable(rows);
    return tbl?'## Лист «'+sh.name+'»\n'+tbl:'';
  }).filter(Boolean).join('\n\n');
}

/* ----- OpenDocument / LibreOffice (odt, ods, odp) → Markdown ----- */
function odfNodeText(node){
  let out='';
  const walk=n=>{
    if(!n)return;
    if(n.nodeType===3){out+=n.nodeValue||'';return}
    if(n.nodeType===1){
      const ln=n.localName;
      if(ln==='s'){const c=Math.min(16,parseInt(n.getAttribute('text:c')||n.getAttribute('c')||'1',10)||1);out+=' '.repeat(c);return}
      if(ln==='tab'){out+='\t';return}
      if(ln==='line-break'){out+='\n';return}
      if(ln==='annotation'||ln==='note-citation')return;
    }
    for(let ch=n.firstChild;ch;ch=ch.nextSibling)walk(ch);
  };
  walk(node);
  return out;
}
function odfTableRows(tblNode){
  const rows=[];
  const trs=tblNode.getElementsByTagNameNS('*','table-row');
  for(let i=0;i<trs.length;i++){
    const row=[];
    for(let c=trs[i].firstChild;c;c=c.nextSibling){
      if(c.nodeType!==1||c.localName!=='table-cell')continue;
      const rep=Math.min(300,parseInt(c.getAttribute('table:number-columns-repeated')||c.getAttribute('number-columns-repeated')||'1',10)||1);
      const val=Array.from(c.getElementsByTagNameNS('*','p')).map(p=>odfNodeText(p).trim()).filter(Boolean).join(' ');
      if(!val&&!c.nextSibling)break;   // хвостовые пустые ячейки в Calc (часто 1024+) пропускаем
      for(let k=0;k<rep&&row.length<300;k++)row.push(val);
    }
    while(row.length&&!row[row.length-1])row.pop();
    if(row.length)rows.push(row);
  }
  return rows;
}
function odfText(files,ext){
  const xml=new TextDecoder().decode(files.get('content.xml')||new Uint8Array());
  const dom=parseXmlDom(xml);
  if(!dom){
    return xmlDec(xml.replace(/<\/(?:text:p|text:h|table:table-row)>/g,'\n').replace(/<[^>]+>/g,' ')).replace(/[ \t]+\n/g,'\n').trim();
  }
  if(ext==='ods'){
    const tables=dom.getElementsByTagNameNS('*','table');
    const out=[];
    for(let i=0;i<tables.length;i++){
      const name=tables[i].getAttribute('table:name')||tables[i].getAttribute('name')||('Лист '+(i+1));
      const tbl=formatTable(odfTableRows(tables[i]));
      if(tbl)out.push('## Лист «'+name+'»\n'+tbl);
    }
    return out.join('\n\n');
  }
  if(ext==='odp'){
    const pages=dom.getElementsByTagNameNS('*','page');
    const out=[];
    for(let i=0;i<pages.length;i++){
      const lines=Array.from(pages[i].getElementsByTagNameNS('*','p')).map(p=>odfNodeText(p).trim()).filter(Boolean);
      if(lines.length)out.push('## Слайд '+(i+1)+'\n'+lines.join('\n'));
    }
    return out.join('\n\n');
  }
  // ODT
  const body=dom.getElementsByTagNameNS('*','text')[0]||dom.documentElement;
  const blocks=[];
  const walk=parent=>{
    for(let ch=parent.firstChild;ch;ch=ch.nextSibling){
      if(ch.nodeType!==1)continue;
      const ln=ch.localName;
      if(ln==='h'){
        const lvl=Math.min(6,Math.max(1,parseInt(ch.getAttribute('text:outline-level')||ch.getAttribute('outline-level')||'1',10)||1));
        const t=odfNodeText(ch).trim();
        if(t)blocks.push('#'.repeat(lvl)+' '+t);
      }else if(ln==='p'){
        const t=odfNodeText(ch).trim();
        if(t)blocks.push(t);
      }else if(ln==='list'){
        const items=ch.getElementsByTagNameNS('*','list-item');
        for(let i=0;i<items.length;i++){
          const t=Array.from(items[i].getElementsByTagNameNS('*','p')).map(p=>odfNodeText(p).trim()).filter(Boolean).join(' ');
          if(t)blocks.push('- '+t);
        }
      }else if(ln==='table'){
        const tbl=formatTable(odfTableRows(ch));
        if(tbl)blocks.push(tbl);
      }else if(ln==='section'){
        walk(ch);
      }
    }
  };
  walk(body);
  return blocks.join('\n\n');
}

/* ----- RTF → текст (с поддержкой Unicode и Windows-1251) ----- */
const RTF_SKIP=new Set(['fonttbl','colortbl','stylesheet','info','pict','object','header','footer','headerl','headerr','headerf','footerl','footerr','footerf','listtable','listoverridetable','revtbl','rsidtbl','generator','datastore','themedata','colorschememapping','latentstyles','xmlnstbl','fldinst','mmathPr']);
const RTF_CP={1251:'windows-1251',1252:'windows-1252',1250:'windows-1250',1253:'windows-1253',1254:'windows-1254',1255:'windows-1255',1256:'windows-1256',1257:'windows-1257',1258:'windows-1258',866:'ibm866',20866:'koi8-r'};
function rtfText(buf){
  const s=decodeText(buf);
  const cpM=/\\ansicpg(\d+)/.exec(s);
  let cpName=(cpM&&RTF_CP[+cpM[1]])||(/\\fcharset204\b/.test(s)?'windows-1251':'windows-1251');
  let hexDec;
  try{hexDec=new TextDecoder(cpName)}catch(e){hexDec=new TextDecoder('windows-1252')}
  const stack=[];
  let uc=1,skip=false,out='',hexBuf=[];
  const flushHex=()=>{
    if(!hexBuf.length)return;
    out+=hexDec.decode(new Uint8Array(hexBuf));
    hexBuf=[];
  };
  const len=s.length;
  for(let i=0;i<len;i++){
    const ch=s[i];
    if(ch==='{'){
      flushHex();
      stack.push({uc:uc,skip:skip});
    }else if(ch==='}'){
      flushHex();
      const st=stack.pop();
      if(st){uc=st.uc;skip=st.skip}
    }else if(ch==='\\'){
      const nx=s[i+1];
      if(!nx)break;
      if(nx==='\\'||nx==='{'||nx==='}'){
        if(!skip){flushHex();out+=nx}
        i++;
      }else if(nx==='~'){
        if(!skip){flushHex();out+=' '}
        i++;
      }else if(nx==='_'){
        if(!skip){flushHex();out+='-'}
        i++;
      }else if(nx==='\r'||nx==='\n'){
        if(!skip){flushHex();out+='\n'}
        i++;
      }else if(nx==='*'){
        skip=true;i++;
      }else if(nx==="'"){
        const h=s.slice(i+2,i+4);
        if(/^[0-9a-fA-F]{2}$/.test(h)){
          if(!skip)hexBuf.push(parseInt(h,16));
          i+=3;
        }else i++;
      }else if(/[a-zA-Z]/.test(nx)){
        flushHex();
        let j=i+1;
        while(j<len&&/[a-zA-Z]/.test(s[j]))j++;
        const word=s.slice(i+1,j);
        let sign=1,hasNum=false,num=0;
        if(s[j]==='-'){sign=-1;j++}
        const nStart=j;
        while(j<len&&/[0-9]/.test(s[j]))j++;
        if(j>nStart){hasNum=true;num=sign*parseInt(s.slice(nStart,j),10)}
        if(s[j]===' ')j++;
        i=j-1;
        if(RTF_SKIP.has(word)){skip=true;continue}
        if(skip)continue;
        if(word==='uc'&&hasNum){uc=Math.max(0,num)}
        else if(word==='u'&&hasNum){
          const code=num<0?num+65536:num;
          out+=String.fromCharCode(code);
          // пропускаем uc запасных символов после \uN
          for(let k=0;k<uc&&i+1<len;k++){
            if(s[i+1]==='\\'&&s[i+2]==="'")i+=4;
            else if(s[i+1]==='{'||s[i+1]==='}')break;
            else i++;
          }
        }else if(word==='par'||word==='line'||word==='row')out+='\n';
        else if(word==='tab'||word==='cell')out+='\t';
        else if(word==='emdash')out+='—';
        else if(word==='endash')out+='–';
        else if(word==='lquote'||word==='rquote')out+="'";
        else if(word==='ldblquote'||word==='rdblquote')out+='"';
        else if(word==='bullet')out+='• ';
      }else{
        i++;
      }
    }else if(ch!=='\r'&&ch!=='\n'){
      if(!skip){flushHex();out+=ch}
    }
  }
  flushHex();
  return out;
}

/* ----- HTML фрагмент → Markdown (для EPUB) ----- */
function htmlToMd(html){
  if(typeof DOMParser!=='undefined'){
    try{
      const doc=new DOMParser().parseFromString(html,'text/html');
      const root=doc.body||doc.documentElement;
      if(root){
        root.querySelectorAll('script,style,noscript,nav,svg').forEach(el=>el.remove());
        const blocks=[];
        const walk=el=>{
          for(let ch=el.firstChild;ch;ch=ch.nextSibling){
            if(ch.nodeType===3){
              const t=(ch.nodeValue||'').replace(/\s+/g,' ');
              if(t.trim())blocks.push(t.trim());
            }else if(ch.nodeType===1){
              const tag=ch.tagName.toLowerCase();
              if(/^h[1-6]$/.test(tag)){
                const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
                if(t)blocks.push('#'.repeat(+tag[1])+' '+t);
              }else if(tag==='p'||tag==='blockquote'||tag==='pre'){
                const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
                if(t)blocks.push(tag==='blockquote'?('> '+t):t);
              }else if(tag==='li'){
                const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
                if(t)blocks.push('- '+t);
              }else if(tag==='table'){
                const rows=Array.from(ch.querySelectorAll('tr')).map(tr=>
                  Array.from(tr.querySelectorAll('th,td')).map(td=>(td.textContent||'').replace(/\s+/g,' ').trim())
                );
                const tbl=formatTable(rows);
                if(tbl)blocks.push(tbl);
              }else{
                walk(ch);
              }
            }
          }
        };
        walk(root);
        return blocks.join('\n\n');
      }
    }catch(e){}
  }
  return xmlDec(String(html||'').replace(/<(script|style)[\s\S]*?<\/\1>/gi,'').replace(/<\/(p|div|h[1-6]|li|tr|br)[^>]*>/gi,'\n').replace(/<[^>]+>/g,' '));
}

/* ----- Электронные книги (EPUB, FB2) → Markdown ----- */
function epubText(files){
  const td=new TextDecoder(),get=n=>files.has(n)?td.decode(files.get(n)):'';
  const cont=get('META-INF/container.xml');
  const opfM=/full-path="([^"]+)"/i.exec(cont);
  const opfPath=opfM?opfM[1]:Array.from(files.keys()).find(k=>/\.opf$/i.test(k))||'';
  const baseDir=opfPath.includes('/')?opfPath.slice(0,opfPath.lastIndexOf('/')+1):'';
  const opf=get(opfPath);
  const items={};
  for(const m of opf.matchAll(/<item\b[^>]*>/gi)){
    const id=/\bid="([^"]+)"/i.exec(m[0]),href=/\bhref="([^"]+)"/i.exec(m[0]);
    if(id&&href)items[id[1]]=decodeURIComponent(href[1]);
  }
  const order=[];
  for(const m of opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/gi)){
    const href=items[m[1]];
    if(href)order.push(baseDir+href);
  }
  const chapters=order.length?order:Array.from(files.keys()).filter(k=>/\.(x?html?|xml)$/i.test(k)&&!/container\.xml|toc\.ncx|\.opf$/i.test(k)).sort();
  const out=[];
  let chars=0;
  for(const ch of chapters){
    const raw=get(ch);if(!raw)continue;
    const t=htmlToMd(raw).trim();
    if(!t)continue;
    out.push(t);
    chars+=t.length;
    if(chars>LIM.text+10000)break;
  }
  return out.join('\n\n---\n\n');
}
function fb2Text(buf){
  const xml=decodeText(buf);
  const dom=parseXmlDom(xml);
  if(dom){
    const parts=[];
    const title=dom.getElementsByTagName('book-title')[0];
    if(title&&title.textContent.trim())parts.push('# '+title.textContent.trim());
    const bodies=dom.getElementsByTagName('body');
    for(let b=0;b<bodies.length;b++){
      const walk=el=>{
        for(let ch=el.firstChild;ch;ch=ch.nextSibling){
          if(ch.nodeType!==1)continue;
          const ln=ch.localName;
          if(ln==='title'){
            const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
            if(t)parts.push('## '+t);
          }else if(ln==='subtitle'){
            const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
            if(t)parts.push('### '+t);
          }else if(ln==='p'||ln==='v'){
            const t=(ch.textContent||'').replace(/\s+/g,' ').trim();
            if(t)parts.push(t);
          }else if(ln==='section'||ln==='epigraph'||ln==='poem'||ln==='stanza'||ln==='cite'){
            walk(ch);
          }
        }
      };
      walk(bodies[b]);
    }
    if(parts.length)return parts.join('\n\n');
  }
  return xmlDec(xml.replace(/<binary[\s\S]*?<\/binary>/gi,'').replace(/<\/(p|title|v|section)>/gi,'\n').replace(/<[^>]+>/g,' '));
}

/* ----- ZIP-архивы с кодом и текстовыми файлами ----- */
async function prepZip(f){
  if(f.size>LIM.doc)throw new Rej('size',{size:f.size,max:LIM.doc});
  if(typeof DecompressionStream==='undefined')throw new Rej('nodecomp');
  let files;
  try{
    files=await unzip(await readBuf(f),(name,meta)=>{
      if(!name||name.endsWith('/')||SKIP_ZIP_DIR.test(name))return false;
      const e=fext(name);
      if(BIN_EXT.has(e))return false;
      if(meta&&meta.usize>2*MB)return false;
      return true;
    },{maxEntry:2*MB,maxTotal:15*MB,maxFiles:LIM.zipMaxFiles*2,skipBad:true});
  }catch(err){throw new Rej('archive')}
  const entries=[];
  let skippedBin=0;
  for(const [name,u8] of files){
    if(entries.length>=LIM.zipMaxFiles)break;
    if(!u8.byteLength)continue;
    const head=u8.subarray(0,Math.min(u8.length,4096));
    if(!bomOf(head)&&looksBinary(head)){skippedBin++;continue}
    const text=decodeText(u8).trim();
    if(!text)continue;
    entries.push({name:name,ext:fext(name),text:text});
  }
  if(!entries.length)throw new Rej('zipEmpty');
  const tree='## Содержимое архива ('+entries.length+' файлов)\n'+entries.map(x=>'- '+x.name).join('\n');
  const body=entries.map(x=>'### '+x.name+'\n```'+(x.ext||'')+'\n'+x.text+'\n```').join('\n\n');
  const trimmed=trimExtractedText(tree+'\n\n'+body,'архив');
  let warn=trimmed.warn;
  if(!warn&&files.size>LIM.zipMaxFiles)warn='В архиве много файлов: извлечены первые '+LIM.zipMaxFiles+' текстовых файлов.';
  else if(!warn&&skippedBin)warn='Двоичные файлы внутри архива пропущены; извлечены только текстовые файлы ('+entries.length+').';
  const textBlob=new Blob([trimmed.text],{type:'text/plain;charset=utf-8'});
  return {kind:'text',type:f.type||'application/zip',blob:f,textBlob:textBlob,size:f.size,textSize:textBlob.size,from:'zip',warn:warn};
}

/* ----- Apple iWork (.pages, .key): Snappy + Protobuf (.iwa), Index.zip и iWork '09 (index.xml) ----- */
function snappyDecompress(src){
  let p=0,n=0,shift=0;
  while(p<src.length){
    const b=src[p++];
    n+=(b&0x7f)*Math.pow(2,shift);
    if(!(b&0x80))break;
    shift+=7;
    if(shift>35)throw new Error('snappy');
  }
  if(n<0||n>40*MB)throw new Error('snappy');
  const out=new Uint8Array(n);
  let op=0;
  while(p<src.length){
    const tag=src[p++],t=tag&3;
    if(t===0){
      let len=tag>>2;
      if(len>=60){
        const extra=len-59;
        if(p+extra>src.length)throw new Error('snappy');
        len=0;
        for(let k=0;k<extra;k++)len+=src[p+k]*Math.pow(2,8*k);
        p+=extra;
      }
      len+=1;
      if(p+len>src.length||op+len>n)throw new Error('snappy');
      out.set(src.subarray(p,p+len),op);
      p+=len;op+=len;
    }else{
      let len,off;
      if(t===1){
        if(p>=src.length)throw new Error('snappy');
        len=((tag>>2)&7)+4;
        off=((tag&0xe0)<<3)|src[p++];
      }else if(t===2){
        if(p+2>src.length)throw new Error('snappy');
        len=(tag>>2)+1;
        off=src[p]|(src[p+1]<<8);
        p+=2;
      }else{
        if(p+4>src.length)throw new Error('snappy');
        len=(tag>>2)+1;
        off=(src[p]|(src[p+1]<<8)|(src[p+2]<<16)|(src[p+3]<<24))>>>0;
        p+=4;
      }
      if(!off||off>op||op+len>n)throw new Error('snappy');
      for(let k=0;k<len;k++){out[op]=out[op-off];op++}
    }
  }
  if(op!==n)throw new Error('snappy');
  return out;
}
function unframeIwa(u8){
  const parts=[];
  let p=0,total=0;
  while(p+4<=u8.length){
    const type=u8[p],len=u8[p+1]|(u8[p+2]<<8)|(u8[p+3]<<16);
    p+=4;
    if(p+len>u8.length)throw new Error('iwa');
    const chunk=u8.subarray(p,p+len);
    p+=len;
    const dec=type===0?snappyDecompress(chunk):(type===1?chunk:null);
    if(!dec)throw new Error('iwa');
    total+=dec.byteLength;
    if(total>40*MB)throw new Error('iwa');
    parts.push(dec);
  }
  const res=new Uint8Array(total);
  let off=0;
  for(const part of parts){res.set(part,off);off+=part.byteLength}
  return res;
}
function pbVarint(u8,pos,end){
  let p=pos,v=0,mul=1;
  while(p<end){
    const b=u8[p++];
    v+=(b&0x7f)*mul;
    if(!(b&0x80))return {v:v,p:p};
    mul*=128;
    if(p-pos>10)return null;
  }
  return null;
}
function pbFields(u8,start,end){
  const out=[];
  let p=start;
  while(p<end){
    const tag=pbVarint(u8,p,end);
    if(!tag)break;
    p=tag.p;
    const field=Math.floor(tag.v/8),wire=tag.v&7;
    if(wire===0){
      const val=pbVarint(u8,p,end);if(!val)break;
      p=val.p;out.push({f:field,w:0,v:val.v});
    }else if(wire===1){
      if(p+8>end)break;
      p+=8;out.push({f:field,w:1});
    }else if(wire===2){
      const len=pbVarint(u8,p,end);if(!len||p+len.v>end)break;
      p=len.p;out.push({f:field,w:2,b:u8.subarray(p,p+len.v)});p+=len.v;
    }else if(wire===5){
      if(p+4>end)break;
      p+=4;out.push({f:field,w:5});
    }else break;
  }
  return out;
}
function cleanIworkStr(s){
  return String(s||'')
    .replace(/[\u2028\u2029\u000b\u0004-\u0007]/g,'\n')
    .replace(/\u000c/g,'\n\n')
    .replace(/\ufffc/g,'')
    .replace(/[\u0000-\u0008\u000e-\u001f]/g,'')
    .replace(/[ \t]+\n/g,'\n')
    .replace(/\n{3,}/g,'\n\n')
    .trim();
}
function extractIwaBlocks(raw){
  const td=new TextDecoder('utf-8');
  const storages=[],tableStrings=[];
  let p=0,end=raw.length;
  while(p<end){
    const al=pbVarint(raw,p,end);
    if(!al||al.v<=0||al.p+al.v>end)break;
    const aiBytes=raw.subarray(al.p,al.p+al.v);
    p=al.p+al.v;
    const mis=[];
    for(const f of pbFields(aiBytes,0,aiBytes.length)){
      if(f.f===2&&f.w===2){
        let type=0,len=0;
        for(const mf of pbFields(f.b,0,f.b.length)){
          if(mf.f===1&&mf.w===0)type=mf.v;
          else if(mf.f===3&&mf.w===0)len=mf.v;
        }
        mis.push({type:type,len:len});
      }
    }
    for(const mi of mis){
      if(p+mi.len>end){p=end;break}
      const payload=raw.subarray(p,p+mi.len);
      p+=mi.len;
      if(mi.type===2001){   // TSWP.StorageArchive — основной текст, сноски, текстовые блоки и слайды
        let kind=0;
        const parts=[];
        for(const pf of pbFields(payload,0,payload.length)){
          if(pf.f===1&&pf.w===0)kind=pf.v;
          else if(pf.f===3&&pf.w===2){
            const s=cleanIworkStr(td.decode(pf.b));
            if(s)parts.push(s);
          }
        }
        if(parts.length)storages.push({kind:kind,text:parts.join('\n')});
      }else if(mi.type===6005||mi.type===6218){   // TST.TableDataList — строковые ячейки таблиц
        let listType=0;
        const entries=[];
        for(const pf of pbFields(payload,0,payload.length)){
          if(pf.f===1&&pf.w===0)listType=pf.v;
          else if(pf.f===3&&pf.w===2){
            for(const ef of pbFields(pf.b,0,pf.b.length)){
              if(ef.f===3&&ef.w===2){
                const s=cleanIworkStr(td.decode(ef.b));
                if(s)entries.push(s);
              }
            }
          }
        }
        if(listType===1&&entries.length)tableStrings.push(entries);
      }
    }
  }
  return {storages:storages,tableStrings:tableStrings};
}
function iworkLegacyXmlText(xml){
  const dom=parseXmlDom(xml);
  if(dom){
    const ps=dom.getElementsByTagNameNS('*','p');
    const lines=[];
    for(let i=0;i<ps.length;i++){
      const t=cleanIworkStr(ps[i].textContent||'');
      if(t)lines.push(t);
    }
    if(lines.length)return lines.join('\n\n');
  }
  return cleanIworkStr(xmlDec(xml.replace(/<\/sf:p>|<sf:br[^>]*\/>|<sf:crbr[^>]*\/>/gi,'\n').replace(/<sf:tab[^>]*\/>/gi,'\t').replace(/<[^>]+>/g,'')));
}
async function iworkText(buf,ext){
  const outer=await unzip(buf,n=>/(^|\/)(Index\.zip|[^/]+\.iwa|Tables\/[^/]+\.iwa|index\.(xml|apxl)(\.gz)?|QuickLook\/Preview\.pdf)$/i.test(n),{skipBad:true});
  const iwaMap=new Map();
  for(const [k,v] of outer){
    if(/\.iwa$/i.test(k))iwaMap.set(k,v);
  }
  // В файлах из Pages for iCloud и части версий macOS файлы .iwa лежат внутри вложенного Index.zip
  for(const [k,v] of outer){
    if(/(^|\/)Index\.zip$/i.test(k)){
      try{
        const inner=await unzip(v,n=>/\.iwa$/i.test(n),{skipBad:true});
        for(const [ik,iv] of inner)iwaMap.set(ik,iv);
      }catch(e){}
    }
  }
  if(iwaMap.size){
    const seen=new Set();
    const pushUnique=(arr,s)=>{if(s&&!seen.has(s)){seen.add(s);arr.push(s)}};
    if(ext==='key'){
      const slideKeys=Array.from(iwaMap.keys()).filter(k=>/Slide[^/]*\.iwa$/i.test(k)&&!/MasterSlide/i.test(k))
        .sort((a,b)=>(parseInt(a.replace(/\D+/g,''),10)||0)-(parseInt(b.replace(/\D+/g,''),10)||0));
      const slides=[];
      for(let i=0;i<slideKeys.length;i++){
        try{
          const blk=extractIwaBlocks(unframeIwa(iwaMap.get(slideKeys[i])));
          const lines=[];
          blk.storages.forEach(st=>pushUnique(lines,st.text));
          if(lines.length)slides.push('## Слайд '+(i+1)+'\n'+lines.join('\n\n'));
        }catch(e){}
      }
      if(slides.length)return slides.join('\n\n');
    }
    const skipIwa=/(DocumentStylesheet|Metadata|ViewState|CalculationEngine|AnnotationAuthorStorage|MasterSlide)\.iwa$/i;
    const keys=Array.from(iwaMap.keys()).filter(k=>!skipIwa.test(k))
      .sort((a,b)=>(/Document\.iwa$/i.test(b)?1:0)-(/Document\.iwa$/i.test(a)?1:0));
    const body=[],extra=[],tables=[];
    for(const k of keys){
      try{
        const blk=extractIwaBlocks(unframeIwa(iwaMap.get(k)));
        blk.storages.forEach(st=>{
          if(st.kind===0)pushUnique(body,st.text);
          else pushUnique(extra,st.text);
        });
        blk.tableStrings.forEach(list=>{
          const line=list.filter(s=>!seen.has(s)).join(' | ');
          if(line){list.forEach(s=>seen.add(s));tables.push(line)}
        });
      }catch(e){}
    }
    const out=[];
    if(body.length)out.push(body.join('\n\n'));
    if(extra.length)out.push(extra.join('\n\n'));
    if(tables.length)out.push('## Таблицы\n'+tables.join('\n'));
    const joined=out.join('\n\n').trim();
    if(joined)return joined;
  }
  // Legacy iWork '09: index.xml / index.xml.gz / index.apxl
  for(const [k,v] of outer){
    if(/(^|\/)index\.(xml|apxl)(\.gz)?$/i.test(k)){
      const raw=/\.gz$/i.test(k)?await gunzip(v):v;
      const t=iworkLegacyXmlText(decodeText(raw));
      if(t)return t;
    }
  }
  // Запасной вариант: встроенный QuickLook/Preview.pdf (если сохранён внутри .pages)
  for(const [k,v] of outer){
    if(/(^|\/)QuickLook\/Preview\.pdf$/i.test(k)){
      const r=await extractPdfText(new Blob([v],{type:'application/pdf'}));
      if(r&&!r.isScan&&r.text)return r.text;
    }
  }
  return '';
}

/* ----- Документы Office / ODF / Apple iWork / EPUB / FB2 / RTF ----- */
async function prepDoc(f,e){
  if(f.size>LIM.doc)throw new Rej('size',{size:f.size,max:LIM.doc});
  const needZip=OFFICE_EXT.has(e)||ODF_EXT.has(e)||IWORK_EXT.has(e)||e==='epub';
  if(needZip&&typeof DecompressionStream==='undefined')throw new Rej('nodecomp');
  let txt='';
  try{
    const buf=await readBuf(f);
    if(e==='rtf'){
      txt=rtfText(buf);
    }else if(e==='fb2'){
      txt=fb2Text(buf);
    }else if(IWORK_EXT.has(e)){
      txt=await iworkText(buf,e);
    }else if(e==='epub'){
      const files=await unzip(buf,n=>/\.(xml|opf|x?html?)$/i.test(n),{skipBad:true});
      txt=epubText(files);
    }else if(ODF_EXT.has(e)){
      const files=await unzip(buf,n=>n==='content.xml');
      txt=odfText(files,e);
    }else{
      const want=e==='docx'?n=>n==='word/document.xml'||n==='word/footnotes.xml'
        :e==='xlsx'?n=>/^xl\/(sharedStrings\.xml|workbook\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(n)
        :n=>/^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/.test(n);
      const files=await unzip(buf,want);
      txt=e==='docx'?docxText(files):e==='xlsx'?xlsxText(files):pptxText(files);
    }
  }catch(err){throw new Rej('office')}
  const trimmed=trimExtractedText(txt,'документ');
  if(!trimmed.text)throw new Rej('officeEmpty');
  const textBlob=new Blob([trimmed.text],{type:'text/plain;charset=utf-8'});
  // Сохраняем оригинал в blob (id) для скачивания и извлечённый Markdown в textBlob (id:txt) для моделей
  return {kind:'text',type:f.type||'application/octet-stream',blob:f,textBlob:textBlob,size:f.size,textSize:textBlob.size,from:e,warn:trimmed.warn};
}
const prepOffice=prepDoc;   // псевдоним для совместимости

/* ----- Ленивая загрузка pdf.js и конвертация PDF → текст / JPEG-страницы (для сканов) ----- */
const PDFJS_VER='3.11.174';
const PDFJS_MIRRORS=[
  {script:'https://cdn.jsdelivr.net/npm/pdfjs-dist@'+PDFJS_VER+'/build/pdf.min.js',worker:'https://cdn.jsdelivr.net/npm/pdfjs-dist@'+PDFJS_VER+'/build/pdf.worker.min.js',cmaps:'https://cdn.jsdelivr.net/npm/pdfjs-dist@'+PDFJS_VER+'/cmaps/',fonts:'https://cdn.jsdelivr.net/npm/pdfjs-dist@'+PDFJS_VER+'/standard_fonts/'},
  {script:'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/'+PDFJS_VER+'/pdf.min.js',worker:'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/'+PDFJS_VER+'/pdf.worker.min.js',cmaps:'',fonts:''},
  {script:'https://unpkg.com/pdfjs-dist@'+PDFJS_VER+'/build/pdf.min.js',worker:'https://unpkg.com/pdfjs-dist@'+PDFJS_VER+'/build/pdf.worker.min.js',cmaps:'https://unpkg.com/pdfjs-dist@'+PDFJS_VER+'/cmaps/',fonts:'https://unpkg.com/pdfjs-dist@'+PDFJS_VER+'/standard_fonts/'}
];
let pdfLibP=null,pdfMirror=null,pdfWorkerOk=false;

function loadScriptUrl(src,ms){
  return new Promise((res,rej)=>{
    const s=document.createElement('script');
    let done=false;
    const t=setTimeout(()=>{if(!done){done=true;s.remove();rej(new Error('timeout'))}},ms||12000);
    s.src=src;s.async=true;s.crossOrigin='anonymous';
    s.onload=()=>{if(!done){done=true;clearTimeout(t);res()}};
    s.onerror=()=>{if(!done){done=true;clearTimeout(t);s.remove();rej(new Error('load'))}};
    document.head.appendChild(s);
  });
}
async function loadPdfJs(){
  if(window.pdfjsLib)return window.pdfjsLib;
  if(pdfLibP)return pdfLibP;
  pdfLibP=(async()=>{
    let lastErr=null;
    for(const m of PDFJS_MIRRORS){
      try{
        await loadScriptUrl(m.script,14000);
        if(window.pdfjsLib){pdfMirror=m;break}
      }catch(e){lastErr=e}
    }
    if(!window.pdfjsLib){pdfLibP=null;throw lastErr||new Error('pdfjs')}
    // Пробуем загрузить воркер в same-origin Blob URL (иначе cross-origin Worker заблокирован)
    try{
      const r=await fetch(pdfMirror.worker);
      if(r.ok){
        const code=await r.text();
        window.pdfjsLib.GlobalWorkerOptions.workerSrc=URL.createObjectURL(new Blob([code],{type:'application/javascript'}));
        pdfWorkerOk=true;
      }
    }catch(e){pdfWorkerOk=false}
    return window.pdfjsLib;
  })();
  return pdfLibP;
}
async function openPdfDoc(blob){
  const lib=await loadPdfJs();
  const data=new Uint8Array(await readBuf(blob));
  const opts={
    data:data,
    disableWorker:!pdfWorkerOk,
    isEvalSupported:false,
    useSystemFonts:true
  };
  if(pdfMirror&&pdfMirror.cmaps){
    opts.cMapUrl=pdfMirror.cmaps;
    opts.cMapPacked=true;
    opts.standardFontDataUrl=pdfMirror.fonts;
  }
  try{
    return await lib.getDocument(opts).promise;
  }catch(e){
    if(pdfWorkerOk){
      pdfWorkerOk=false;
      opts.data=new Uint8Array(await readBuf(blob));
      opts.disableWorker=true;
      return await lib.getDocument(opts).promise;
    }
    throw e;
  }
}
function pdfPageItemsToText(items){
  let out='',lastY=null,lastXEnd=null;
  for(let i=0;i<items.length;i++){
    const it=items[i];
    if(!it||typeof it.str!=='string')continue;
    const tr=it.transform;
    const y=tr?tr[5]:null,x=tr?tr[4]:null,h=tr?Math.abs(tr[3]||tr[0]||12):12;
    if(lastY!==null&&y!==null&&Math.abs(y-lastY)>Math.max(4,h*0.45)){
      out+=Math.abs(y-lastY)>h*1.8?'\n\n':'\n';
      lastXEnd=null;
    }else if(lastXEnd!==null&&x!==null&&x-lastXEnd>Math.max(2,h*0.2)&&out&&!/[\s\n]$/.test(out)&&!/^\s/.test(it.str)){
      out+=' ';
    }
    out+=it.str;
    if(it.hasEOL){out+='\n';lastY=null;lastXEnd=null}
    else{lastY=y;lastXEnd=x!==null?(x+(it.width||0)):null}
  }
  return out.replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
async function extractPdfText(blob){
  const pdf=await openPdfDoc(blob);
  const totalPages=pdf.numPages||0;
  const maxP=Math.min(totalPages,LIM.pdfMaxPages);
  const pages=[];
  let nonSpace=0,chars=0,truncated=false;
  try{
    for(let p=1;p<=maxP;p++){
      const page=await pdf.getPage(p);
      const content=await page.getTextContent();
      const t=pdfPageItemsToText(content.items||[]);
      if(t){
        const blk=(totalPages>1?('--- Страница '+p+' из '+totalPages+' ---\n'):'')+t;
        pages.push(blk);
        nonSpace+=t.replace(/\s+/g,'').length;
        chars+=blk.length+2;
      }
      if(page.cleanup)page.cleanup();
      if(chars>=LIM.text+4000){truncated=true;break}
    }
  }finally{
    try{await pdf.destroy()}catch(e){}
  }
  if(totalPages>maxP)truncated=true;
  const avgPerPage=maxP?nonSpace/maxP:0;
  const isScan=nonSpace===0||(nonSpace<100&&avgPerPage<20);
  if(isScan)return {text:'',pages:pages.length,totalPages:totalPages,isScan:true,truncated:false};
  let raw=pages.join('\n\n');
  if(truncated&&raw.length<=LIM.text){
    raw+='\n\n[…извлечены первые '+pages.length+' из '+totalPages+' стр.]';
  }
  const trimmed=trimExtractedText(raw,'PDF-документ');
  return {text:trimmed.text,pages:pages.length,totalPages:totalPages,isScan:false,truncated:truncated||!!trimmed.warn};
}
/* Возвращает кешированный текст PDF или извлекает и кеширует его на лету */
async function ensurePdfText(a,blob){
  const cached=await fileGet(txtKey(a.id));
  if(cached){
    const text=await blobText(cached);
    if(text.trim())return {text:text,isScan:false,cached:true};
  }
  if(pdfScanCache.has(a.id)){
    return {text:'',isScan:true,totalPages:pdfScanCache.get(a.id).totalPages,cached:true};
  }
  const src=blob||await fileGet(a.id);
  if(!src)return null;
  const res=await extractPdfText(src);
  if(res.isScan){
    pdfScanCache.set(a.id,{totalPages:res.totalPages});
  }else if(res.text){
    await fileSaveText(a.id,res.text);
  }
  return res;
}
/* Для PDF-скана без текстового слоя: рендерит первые страницы в JPEG (для моделей с vision) */
async function pdfScanToImages(a,blob,maxPages){
  const src=blob||await fileGet(a.id);
  if(!src)return {images:[],totalPages:0};
  const pdf=await openPdfDoc(src);
  const totalPages=pdf.numPages||0;
  const limit=Math.min(totalPages,maxPages||LIM.pdfScanPages);
  const images=[];
  try{
    for(let p=1;p<=limit;p++){
      const page=await pdf.getPage(p);
      const vp1=page.getViewport({scale:1});
      const scale=Math.min(2,1440/Math.max(vp1.width,vp1.height,1));
      const vp=page.getViewport({scale:scale});
      const cv=document.createElement('canvas');
      cv.width=Math.max(1,Math.round(vp.width));
      cv.height=Math.max(1,Math.round(vp.height));
      const cx=cv.getContext('2d');
      cx.fillStyle='#fff';cx.fillRect(0,0,cv.width,cv.height);
      await page.render({canvasContext:cx,viewport:vp}).promise;
      const imgBlob=await new Promise(r=>cv.toBlob(r,'image/jpeg',0.82));
      cv.width=cv.height=0;
      if(page.cleanup)page.cleanup();
      if(imgBlob){
        images.push({
          blob:imgBlob,
          type:'image/jpeg',
          kind:'image',
          name:(a.name||'document.pdf').replace(/\.pdf$/i,'')+'-p'+p+'.jpg'
        });
      }
    }
  }finally{
    try{await pdf.destroy()}catch(e){}
  }
  return {images:images,totalPages:totalPages};
}

/* ----- общий разбор файла при прикреплении ----- */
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
  if(OFFICE_EXT.has(e)||ODF_EXT.has(e)||EBOOK_EXT.has(e)||IWORK_EXT.has(e)||e==='rtf')return prepDoc(f,e);
  if(e==='zip'||t==='application/zip'||t==='application/x-zip-compressed')return prepZip(f);
  if(LEGACY_EXT.has(e))throw new Rej('legacy',{ext:e});
  if(/^(audio|video)\//.test(t)||AV_EXT.has(e))throw new Rej('media');
  if(ARCH_EXT.has(e)||/rar|7z|tar|gzip/.test(t))throw new Rej('archive');
  return prepText(f);
}

const REJ_TITLE={empty:'Файл пустой',size:'Файл слишком большой',count:'Слишком много файлов',total:'Слишком большой общий размер',legacy:'Этот формат не поддерживается',media:'Аудио и видео не поддерживаются',archive:'Архивы этого типа не поддерживаются',zipEmpty:'В архиве нет текстовых файлов',type:'Этот файл не поддерживается',badpdf:'Не удалось открыть PDF',decode:'Не удалось открыть фото',office:'Не удалось открыть документ',officeEmpty:'В документе нет текста',nodecomp:'Документ не открывается на этом устройстве',read:'Не удалось прочитать файл'};
function rejText(r){
  const n='«'+(r.name||'файл')+'»';
  switch(r.why){
    case 'empty':return n+' пустой или ещё не скачан на устройство. Если файл лежит в облаке (Google Диск, iCloud), сначала скачайте его на телефон.';
    case 'size':return n+' слишком большой: '+fmtSize(r.size)+', а можно до '+fmtSize(r.max)+'.';
    case 'count':return n+' не добавлен: к одному сообщению можно приложить не больше '+LIM.files+' файлов.';
    case 'total':return n+' не добавлен: фото и PDF в одном сообщении вместе могут весить не больше '+fmtSize(LIM.total)+'.';
    case 'legacy':return n+' — старый формат (.'+r.ext+'), его нельзя прочитать. Сохраните файл как .docx, .xlsx, .pptx, .rtf или PDF.';
    case 'media':return n+' — аудио и видео пока нельзя отправить модели.';
    case 'archive':return n+' — архив (RAR/7z/TAR). Распакуйте его или перепакуйте в .zip — текстовые файлы внутри .zip читаются автоматически.';
    case 'zipEmpty':return n+' — в ZIP-архиве не найдено читаемых текстовых файлов или кода (возможно, внутри только картинки, видео или бинарные файлы).';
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
    const unsupported=rej.some(r=>['type','media','archive','legacy','zipEmpty'].indexOf(r.why)>=0);
    const det=['Раздел: attach'].concat(rej.map(r=>'Файл: '+(r.name||'файл')+' · причина: '+r.why+(r.ext?' (.'+r.ext+')':'')+(r.size?' · размер: '+fmtSize(r.size):'')));
    det.push('Тип: file_attach · '+new Date().toLocaleString('ru-RU'));
    await notice({icon:'file',
      title:one?(REJ_TITLE[rej[0].why]||'Не удалось добавить файл'):'Не все файлы удалось добавить',
      text:one?rejText(rej[0]):'Эти файлы не добавлены:',
      list:one?null:rej.map(rejText),
      tips:[unsupported?'Подходят: фото (JPEG, PNG, WebP, GIF), PDF, Word/Excel/PowerPoint (.docx, .xlsx, .pptx), Apple Pages/Keynote (.pages, .key), LibreOffice (.odt, .ods, .odp), RTF, EPUB, FB2, ZIP с кодом/текстом, а также любые текстовые файлы.':null,
        rej.some(r=>r.why==='size'||r.why==='total')?'Сожмите файл или разделите его на части.':null,
        rej.some(r=>r.why==='count')?'Отправьте остальные файлы следующим сообщением.':null],
      details:det.join('\n'),
      errKind:'file_attach',
      isError:true,
      actions:[{id:'ok',label:'Понятно',kind:'pri'}]});
  }
  for(const w of warn)await infoBox('Файл добавлен с оговоркой','«'+w.name+'»: '+w.msg);
}
