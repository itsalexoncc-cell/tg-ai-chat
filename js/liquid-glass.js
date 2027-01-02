/* =====================================================================
   LIQUID GLASS SHADER ENGINE
   - Part A (Chromium/Blink): Procedural SVG <feDisplacementMap> optical
     refraction filters using POWER_EXPONENT = 6.0 convex lens math +
     subtle RGB chromatic edge dispersion.
   - Part B (WebGL): Real GPU Liquid Glass fragment shader rendering an
     adaptive procedural liquid-aurora backdrop + live UI glass lenses
     with rb1/rb2/rb3 bevels, multi-tap optical blur, and directional
     iMouse specular lighting.
   - Completely dormant outside data-season="liquid-glass", inside Admin
     Panel (data-admin-open="1"), and on Android WebView (data-android="1").
   ===================================================================== */
(function(){
  'use strict';

  const SEASON_ID='liquid-glass';
  const SVG_ID='lgShaderSvg';
  const CANVAS_ID='lgShaderCanvas';
  const MAX_BOXES=6;
  const POWER_EXP=6.0;

  const root=document.documentElement;
  const ua=navigator.userAgent||'';
  const isSafariOnly=/AppleWebKit/i.test(ua)&&!/Chrome|Chromium|Edg|OPR|Android/i.test(ua);
  const isFirefox=/Firefox|FxiOS/i.test(ua);

  const mqMotion=window.matchMedia?window.matchMedia('(prefers-reduced-motion: reduce)'):null;
  const mqTrans=window.matchMedia?window.matchMedia('(prefers-reduced-transparency: reduce)'):null;

  function isAndroid(){return root.dataset.android==='1';}
  function isReducedMotion(){return !!(mqMotion&&mqMotion.matches);}
  function isReducedTrans(){return !!(mqTrans&&mqTrans.matches);}
  function isThemeActive(){
    return root.dataset.season===SEASON_ID&&root.dataset.adminOpen!=='1';
  }
  function isLight(){return root.dataset.theme==='light';}

  function supportsBackdropSvg(){
    if(isSafariOnly||isFirefox||isAndroid()||isReducedTrans())return false;
    try{
      return typeof CSS!=='undefined'&&typeof CSS.supports==='function'&&
        CSS.supports('backdrop-filter','url(#lg-pill)');
    }catch(_){return false;}
  }

  /* -------------------------------------------------------------------
     PART A: Procedural SVG Displacement Maps (POWER_EXPONENT = 6.0)
     Outward normal maps to < 128 so convex edge lensing pulls backdrop
     pixels INWARD toward the center of the glass element.
     ------------------------------------------------------------------- */
  let svgBuilt=false;
  const mapCache={};

  function clamp01(v){return v<0?0:(v>1?1:v);}
  function clamp255(v){return v<0?0:(v>255?255:v|0);}
  function smoothstep(e0,e1,x){
    const t=clamp01((x-e0)/(e1-e0));
    return t*t*(3-2*t);
  }

  function generateLensMap(kind,w,h){
    const key=kind+'_'+w+'x'+h;
    if(mapCache[key])return mapCache[key];
    const c=document.createElement('canvas');
    c.width=w;c.height=h;
    const ctx=c.getContext('2d');
    if(!ctx)return '';
    const img=ctx.createImageData(w,h);
    const d=img.data;

    const aspect=w/h;
    const minDim=Math.min(w,h);

    for(let py=0;py<h;py++){
      const v=(py+0.5)/h;
      const sy=(v-0.5)*2;
      for(let px=0;px<w;px++){
        const u=(px+0.5)/w;
        const sx=(u-0.5)*2;
        const idx=(py*w+px)*4;

        let nx=0,ny=0,edgeT=0,rb1=1;

        if(kind==='circle'){
          const r=Math.hypot(sx,sy);
          if(r>1e-5){nx=sx/r;ny=sy/r;}
          const edgeDist=1.0-r;
          edgeT=clamp01(1.0-edgeDist/0.52);
          rb1=smoothstep(0.0,0.06,edgeDist);
          if(r>=1.0){edgeT=0;rb1=0;}
        }else if(kind==='pill'){
          // Capsule SDF in pixel-normalized half-space (uniform bezel around arcs & flats)
          const hx=w*0.5;
          const hy=h*0.5;
          const rad=hy;
          const x=sx*hx;
          const y=sy*hy;
          const seg=Math.max(0,hx-rad);
          const qx=Math.max(-seg,Math.min(seg,x));
          const dx=x-qx;
          const dy=y;
          const dist=Math.hypot(dx,dy);
          if(dist>1e-5){nx=dx/dist;ny=dy/dist;}
          const sdf=dist-rad;
          const edgeDist=-sdf;
          const bezel=rad*0.62;
          edgeT=clamp01(1.0-edgeDist/bezel);
          rb1=smoothstep(0.0,Math.max(1.5,minDim*0.04),edgeDist);
          if(sdf>=0){edgeT=0;rb1=0;}
        }else{
          // Squircle / rounded-rect SDF blended with pow(6) curvature
          const hx=w*0.5;
          const hy=h*0.5;
          const rad=minDim*0.24;
          const x=sx*hx;
          const y=sy*hy;
          const qx=Math.abs(x)-(hx-rad);
          const qy=Math.abs(y)-(hy-rad);
          const outX=Math.max(qx,0);
          const outY=Math.max(qy,0);
          const outLen=Math.hypot(outX,outY);
          const inDist=Math.min(Math.max(qx,qy),0);
          const sdf=outLen+inDist-rad;
          const edgeDist=-sdf;
          if(outLen>1e-5){
            nx=(outX/outLen)*(x<0?-1:1);
            ny=(outY/outLen)*(y<0?-1:1);
          }else if(Math.abs(x)/(hx)>Math.abs(y)/(hy)){
            nx=x<0?-1:1;ny=0;
          }else{
            nx=0;ny=y<0?-1:1;
          }
          // Subtle squircle pow(6) blending for organic liquid-glass normal flow
          const ax=Math.abs(sx),ay=Math.abs(sy);
          const p6=Math.pow(ax*aspect,POWER_EXP)+Math.pow(ay,POWER_EXP);
          const bezel=minDim*0.30;
          edgeT=clamp01(1.0-edgeDist/bezel);
          // Slight superellipse influence near corners
          const cornerBoost=clamp01((p6-0.25)*0.22);
          edgeT=clamp01(edgeT*0.92+cornerBoost*0.08);
          rb1=smoothstep(0.0,Math.max(1.5,minDim*0.03),edgeDist);
          if(sdf>=0){edgeT=0;rb1=0;}
        }

        // Exact POWER_EXPONENT = 6.0 convex lensing magnitude curve
        const mag=Math.pow(edgeT,POWER_EXP)*rb1;
        // Taper very outer 1-2% rim smoothly to zero to avoid border tearing
        const rimTaper=kind==='circle'
          ?smoothstep(1.0,0.96,Math.hypot(sx,sy))
          :smoothstep(0.0,0.035,Math.min(u,1-u,v,1-v));
        const m=mag*rimTaper;

        // Convex inward refraction: outward normal maps to < 128
        d[idx]=clamp255(Math.round(128-nx*m*127));
        d[idx+1]=clamp255(Math.round(128-ny*m*127));
        d[idx+2]=128;
        d[idx+3]=255;
      }
    }
    ctx.putImageData(img,0,0);
    const url=c.toDataURL('image/png');
    mapCache[key]=url;
    return url;
  }

  function filterMarkup(id,href,scale,blurStd,satVal){
    return '<filter id="'+id+'" x="0%" y="0%" width="100%" height="100%" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">'+
      '<feGaussianBlur in="SourceGraphic" stdDeviation="'+blurStd+'" edgeMode="duplicate" result="blur"/>'+
      '<feImage href="'+href+'" x="0%" y="0%" width="100%" height="100%" preserveAspectRatio="none" result="dispMap"/>'+
      '<feDisplacementMap in="blur" in2="dispMap" scale="'+scale+'" xChannelSelector="R" yChannelSelector="G" result="disp"/>'+
      '<feColorMatrix in="disp" type="saturate" values="'+satVal+'" result="sat"/>'+
    '</filter>';
  }

  function mountSvgFilters(){
    if(document.getElementById(SVG_ID)){
      svgBuilt=true;
      root.dataset.lgSvg='1';
      return;
    }
    const pillUrl=generateLensMap('pill',200,72);
    const circleUrl=generateLensMap('circle',128,128);
    const cardUrl=generateLensMap('card',160,160);
    if(!pillUrl||!circleUrl||!cardUrl)return;

    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.id=SVG_ID;
    svg.setAttribute('aria-hidden','true');
    svg.style.cssText='position:fixed;width:0;height:0;pointer-events:none;overflow:hidden';
    svg.innerHTML='<defs>'+
      filterMarkup('lg-pill',pillUrl,18,1.2,1.42)+
      filterMarkup('lg-circle',circleUrl,16,1.2,1.42)+
      filterMarkup('lg-card',cardUrl,18,1.3,1.38)+
      filterMarkup('lg-frosted',cardUrl,12,4.5,1.50)+
    '</defs>';
    document.body.appendChild(svg);
    svgBuilt=true;
    root.dataset.lgSvg='1';
  }

  function unmountSvgFilters(){
    const el=document.getElementById(SVG_ID);
    if(el)el.remove();
    svgBuilt=false;
    delete root.dataset.lgSvg;
  }

  /* -------------------------------------------------------------------
     PART B: Real WebGL Liquid Glass Fragment Shader (#lgShaderCanvas)
     Faithful adaptation of the user's shader:
       - POWER_EXPONENT = 6.0
       - rb1 interior lens mask, rb2 crisp bevel ring, rb3 caustic rim
       - Multi-tap optical blur (SAMPLE_RANGE = 3.0, SAMPLE_OFFSET = 0.65)
       - Directional specular gradient + iMouse light response
     Renders an adaptive procedural aurora/ribbon wallpaper into iChannel0
     (zero external network dependencies) + up to 6 live UI glass windows.
     ------------------------------------------------------------------- */
  const VERT_SRC=[
    'attribute vec2 aPos;',
    'void main(){',
    '  gl_Position = vec4(aPos, 0.0, 1.0);',
    '}'
  ].join('\n');

  const FRAG_SRC=[
    'precision mediump float;',
    '',
    'uniform vec3 iResolution;',
    'uniform float iTime;',
    'uniform vec4 iMouse;',
    'uniform sampler2D iChannel0;',
    'uniform vec4 uBoxes['+MAX_BOXES+'];',
    'uniform float uRadii['+MAX_BOXES+'];',
    'uniform int uBoxCount;',
    'uniform vec2 uLight;',
    'uniform float uIsLight;',
    '',
    'const float NUM_ZERO = 0.0;',
    'const float NUM_ONE = 1.0;',
    'const float NUM_HALF = 0.5;',
    'const float NUM_TWO = 2.0;',
    'const float POWER_EXPONENT = 6.0;',
    'const float SAMPLE_RANGE = 3.0;',
    'const float SAMPLE_OFFSET = 0.65;',
    'const float GRADIENT_RANGE = 0.28;',
    'const float GRADIENT_OFFSET = 0.12;',
    'const float LIGHTING_INTENSITY = 0.32;',
    '',
    'float sdRoundBox(vec2 p, vec2 b, float r){',
    '  vec2 q = abs(p) - b + vec2(r);',
    '  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;',
    '}',
    '',
    'vec2 sdRoundBoxNormal(vec2 p, vec2 b, float r){',
    '  vec2 q = abs(p) - b + vec2(r);',
    '  vec2 sgn = vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);',
    '  if(q.x > 0.0 && q.y > 0.0){',
    '    return normalize(q) * sgn;',
    '  }',
    '  if(q.x > q.y) return vec2(sgn.x, 0.0);',
    '  return vec2(0.0, sgn.y);',
    '}',
    '',
    'void mainImage(out vec4 fragColor, in vec2 fragCoord){',
    '  vec2 res = max(iResolution.xy, vec2(1.0));',
    '  vec2 uv = fragCoord / res;',
    '  float aspect = res.x / res.y;',
    '  vec3 baseCol = texture2D(iChannel0, uv).rgb;',
    '  vec3 finalCol = baseCol;',
    '',
    '  float px = 1.5 / res.y;',
    '',
    '  for(int i = 0; i < '+MAX_BOXES+'; i++){',
    '    if(i >= uBoxCount) break;',
    '    vec4 box = uBoxes[i];',
    '    if(box.z <= 0.001 || box.w <= 0.001) continue;',
    '',
    '    vec2 p = (uv - box.xy) * vec2(aspect, NUM_ONE);',
    '    vec2 b = box.zw * vec2(aspect, NUM_ONE);',
    '    float r = min(uRadii[i], min(b.x, b.y));',
    '    float sdf = sdRoundBox(p, b, r);',
    '',
    '    float bevel = clamp(min(b.x, b.y) * 0.48, 0.012, 0.055);',
    '    if(sdf > bevel * 0.35) continue;',
    '',
    '    float edgeDist = -sdf;',
    '    float edgeT = clamp(NUM_ONE - edgeDist / bevel, NUM_ZERO, NUM_ONE);',
    '    float curved = pow(edgeT, POWER_EXPONENT);',
    '',
    '    // rb1: interior glass body mask (soft AA)',
    '    float rb1 = smoothstep(-px, px * 1.4, edgeDist);',
    '    // rb2: crisp outer specular bevel ring',
    '    float rb2 = smoothstep(bevel * 0.28, 0.001, abs(edgeDist - bevel * 0.04)) * smoothstep(-px * 1.6, px, edgeDist);',
    '    // rb3: secondary inner caustic rim',
    '    float rb3 = smoothstep(bevel * 0.65, bevel * 0.14, abs(edgeDist - bevel * 0.22)) * rb1;',
    '',
    '    float transition = smoothstep(NUM_ZERO, NUM_ONE, clamp(rb1 + rb2 * 0.9, 0.0, 1.0));',
    '    if(transition <= NUM_ZERO) continue;',
    '',
    '    vec2 nrm = sdRoundBoxNormal(p, b, r);',
    '    // Convex inward lensing near curved superellipse bevel',
    '    float lensMag = curved * bevel * 0.85;',
    '    vec2 lensDelta = -vec2(nrm.x / aspect, nrm.y) * lensMag;',
    '    vec2 lensUv = clamp(uv + lensDelta, 0.002, 0.998);',
    '    vec2 chromShift = vec2(nrm.x / aspect, nrm.y) * (curved * 0.0024);',
    '',
    '    // Subtle 7x7 optical blur (SAMPLE_RANGE = 3.0, SAMPLE_OFFSET = 0.65)',
    '    vec3 glass = vec3(NUM_ZERO);',
    '    float total = NUM_ZERO;',
    '    for(float x = -SAMPLE_RANGE; x <= SAMPLE_RANGE; x += 1.0){',
    '      for(float y = -SAMPLE_RANGE; y <= SAMPLE_RANGE; y += 1.0){',
    '        vec2 off = vec2(x, y) * SAMPLE_OFFSET / res;',
    '        vec2 sUv = clamp(lensUv + off, 0.001, 0.999);',
    '        float rr = texture2D(iChannel0, clamp(sUv + chromShift, 0.001, 0.999)).r;',
    '        float gg = texture2D(iChannel0, sUv).g;',
    '        float bb = texture2D(iChannel0, clamp(sUv - chromShift, 0.001, 0.999)).b;',
    '        glass += vec3(rr, gg, bb);',
    '        total += NUM_ONE;',
    '      }',
    '    }',
    '    glass /= total;',
    '',
    '    // Slight saturation lift for clear refractive crystal feel',
    '    float luma = dot(glass, vec3(0.299, 0.587, 0.114));',
    '    glass = clamp(mix(vec3(luma), glass, 1.32), 0.0, 1.0);',
    '',
    '    // Directional specular gradient matching shader m2.y + iMouse light',
    '    vec2 m2 = p / max(b, vec2(0.001));',
    '    vec2 lightDir = normalize((uLight - box.xy) * vec2(aspect, NUM_ONE) + vec2(0.0001, 0.35));',
    '    float dirDot = dot(nrm, lightDir);',
    '    float topGrad = clamp((clamp(m2.y, NUM_ZERO, GRADIENT_RANGE) + GRADIENT_OFFSET) / NUM_TWO, NUM_ZERO, NUM_ONE);',
    '    float botCaustic = clamp((clamp(-m2.y, -1.0, GRADIENT_RANGE) * rb3 + GRADIENT_OFFSET) / NUM_TWO, NUM_ZERO, NUM_ONE);',
    '    float lightSpec = smoothstep(0.15, 1.0, dirDot) * rb2;',
    '    float edgeSheen = curved * (0.20 + 0.35 * max(dirDot, 0.0));',
    '',
    '    float tintAmt = mix(0.11, 0.24, uIsLight);',
    '    vec3 tintCol = mix(vec3(0.84, 0.90, 1.0), vec3(1.0), uIsLight);',
    '    glass = mix(glass, tintCol, tintAmt * (0.45 + 0.55 * curved));',
    '',
    '    vec3 lit = glass',
    '      + vec3(rb1) * (topGrad * mix(0.42, 0.55, uIsLight) + botCaustic * 0.36)',
    '      + vec3(rb2) * LIGHTING_INTENSITY * (0.65 + 0.9 * max(dirDot, 0.0))',
    '      + vec3(0.75, 0.90, 1.0) * (lightSpec * 0.32 + edgeSheen * mix(0.16, 0.26, uIsLight));',
    '',
    '    // Soft outer contact shadow right outside glass edge',
    '    float shadow = smoothstep(bevel * 0.35, 0.0, sdf) * (1.0 - rb1) * mix(0.28, 0.10, uIsLight);',
    '    finalCol = mix(finalCol * (1.0 - shadow), clamp(lit, 0.0, 1.0), transition);',
    '  }',
    '',
    '  fragColor = vec4(finalCol, 1.0);',
    '}',
    '',
    'void main(){',
    '  mainImage(gl_FragColor, gl_FragCoord.xy);',
    '}'
  ].join('\n');

  const GL={
    active:false,
    canvas:null,
    gl:null,
    prog:null,
    buf:null,
    tex:null,
    texLight:null,
    loc:{},
    w:0,
    h:0,
    dpr:1,
    raf:0,
    animUntil:0,
    targetLight:[0.28,0.82],
    curLight:[0.28,0.82],
    boxes:new Float32Array(MAX_BOXES*4),
    radii:new Float32Array(MAX_BOXES),
    boxCount:0,
    bound:false,
    ro:null,
    mo:null,
    cssTimer:0
  };

  function buildWallpaperCanvas(w,h,light){
    const c=document.createElement('canvas');
    c.width=w;c.height=h;
    const ctx=c.getContext('2d');
    if(!ctx)return c;

    if(light){
      // Pearlescent silver-sky base with crisp pastel-prism waves
      const bg=ctx.createLinearGradient(0,0,w,h);
      bg.addColorStop(0,'#dbe3f3');
      bg.addColorStop(0.5,'#e8eef9');
      bg.addColorStop(1,'#edf2fc');
      ctx.fillStyle=bg;
      ctx.fillRect(0,0,w,h);

      const blobs=[
        {x:0.12,y:0.08,r:0.62,c:'rgba(10,132,255,0.28)'},
        {x:0.92,y:0.20,r:0.54,c:'rgba(94,92,230,0.24)'},
        {x:0.08,y:0.58,r:0.56,c:'rgba(50,215,255,0.26)'},
        {x:0.88,y:0.78,r:0.56,c:'rgba(191,90,242,0.20)'},
        {x:0.35,y:0.98,r:0.52,c:'rgba(255,179,64,0.22)'},
        {x:0.55,y:0.42,r:0.42,c:'rgba(255,255,255,0.55)'}
      ];
      blobs.forEach(b=>{
        const g=ctx.createRadialGradient(w*b.x,h*b.y,0,w*b.x,h*b.y,Math.max(w,h)*b.r);
        g.addColorStop(0,b.c);
        g.addColorStop(1,'rgba(255,255,255,0)');
        ctx.fillStyle=g;
        ctx.fillRect(0,0,w,h);
      });

      // Crisp diagonal glass-friendly aurora ribbons so refraction bends visibly
      ctx.save();
      const ribbons=[
        {y0:0.14,y1:0.36,amp:0.07,lw:w*0.24,c1:'rgba(10,132,255,0.16)',c2:'rgba(50,215,255,0.03)'},
        {y0:0.46,y1:0.26,amp:0.09,lw:w*0.18,c1:'rgba(191,90,242,0.14)',c2:'rgba(94,92,230,0.02)'},
        {y0:0.84,y1:0.62,amp:0.08,lw:w*0.26,c1:'rgba(50,215,255,0.20)',c2:'rgba(48,209,88,0.04)'},
        {y0:0.96,y1:0.78,amp:0.05,lw:w*0.11,c1:'rgba(255,255,255,0.62)',c2:'rgba(255,255,255,0.08)'}
      ];
      ribbons.forEach(rb=>{
        const g=ctx.createLinearGradient(0,h*rb.y0,w,h*rb.y1);
        g.addColorStop(0,rb.c1);
        g.addColorStop(0.55,rb.c2);
        g.addColorStop(1,rb.c1);
        ctx.strokeStyle=g;
        ctx.lineWidth=rb.lw;
        ctx.lineCap='round';
        ctx.beginPath();
        ctx.moveTo(-w*0.15,h*rb.y0);
        ctx.bezierCurveTo(w*0.28,h*(rb.y0-rb.amp),w*0.72,h*(rb.y1+rb.amp),w*1.15,h*rb.y1);
        ctx.stroke();
      });
      // Subtle specular caustic arcs
      ctx.strokeStyle='rgba(255,255,255,0.52)';
      ctx.lineWidth=Math.max(1.5,w*0.005);
      ctx.beginPath();
      ctx.moveTo(-w*0.1,h*0.30);
      ctx.quadraticCurveTo(w*0.45,h*0.16,w*1.1,h*0.34);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-w*0.1,h*0.88);
      ctx.quadraticCurveTo(w*0.52,h*0.70,w*1.1,h*0.84);
      ctx.stroke();
      ctx.restore();
    }else{
      // Deep obsidian base with luminous aurora ribbons & crisp diagonal light bands
      const bg=ctx.createLinearGradient(0,0,w*0.85,h);
      bg.addColorStop(0,'#090d1a');
      bg.addColorStop(0.5,'#0b0e18');
      bg.addColorStop(1,'#0d1220');
      ctx.fillStyle=bg;
      ctx.fillRect(0,0,w,h);

      const blobs=[
        {x:0.12,y:0.06,r:0.58,c:'rgba(94,92,230,0.44)'},
        {x:0.94,y:0.22,r:0.50,c:'rgba(10,132,255,0.36)'},
        {x:0.06,y:0.60,r:0.56,c:'rgba(191,90,242,0.28)'},
        {x:0.92,y:0.88,r:0.52,c:'rgba(48,209,88,0.22)'},
        {x:0.42,y:0.98,r:0.44,c:'rgba(50,215,255,0.26)'}
      ];
      blobs.forEach(b=>{
        const g=ctx.createRadialGradient(w*b.x,h*b.y,0,w*b.x,h*b.y,Math.max(w,h)*b.r);
        g.addColorStop(0,b.c);
        g.addColorStop(1,'rgba(0,0,0,0)');
        ctx.fillStyle=g;
        ctx.fillRect(0,0,w,h);
      });

      ctx.save();
      ctx.globalCompositeOperation='screen';
      const ribbons=[
        {y0:0.18,y1:0.04,amp:0.08,lw:w*0.20,c1:'rgba(10,132,255,0.24)',c2:'rgba(50,215,255,0.10)'},
        {y0:0.48,y1:0.26,amp:0.10,lw:w*0.16,c1:'rgba(94,92,230,0.22)',c2:'rgba(191,90,242,0.10)'},
        {y0:0.78,y1:0.58,amp:0.09,lw:w*0.18,c1:'rgba(50,215,255,0.20)',c2:'rgba(48,209,88,0.10)'},
        {y0:0.95,y1:0.82,amp:0.06,lw:w*0.22,c1:'rgba(10,132,255,0.22)',c2:'rgba(191,90,242,0.08)'}
      ];
      ribbons.forEach(rb=>{
        const g=ctx.createLinearGradient(0,h*rb.y0,w,h*rb.y1);
        g.addColorStop(0,'rgba(0,0,0,0)');
        g.addColorStop(0.28,rb.c1);
        g.addColorStop(0.65,rb.c2);
        g.addColorStop(1,'rgba(0,0,0,0)');
        ctx.strokeStyle=g;
        ctx.lineWidth=rb.lw;
        ctx.lineCap='round';
        ctx.beginPath();
        ctx.moveTo(-w*0.15,h*rb.y0);
        ctx.bezierCurveTo(w*0.25,h*(rb.y0+rb.amp),w*0.70,h*(rb.y1-rb.amp),w*1.15,h*rb.y1);
        ctx.stroke();
      });
      // Crisp thin luminous filaments so edge refraction reads unmistakably
      const fil=[
        {y0:0.15,y1:0.29,c:'rgba(100,210,255,0.32)'},
        {y0:0.86,y1:0.72,c:'rgba(140,180,255,0.28)'},
        {y0:0.94,y1:0.84,c:'rgba(94,234,212,0.24)'}
      ];
      fil.forEach(f=>{
        const g=ctx.createLinearGradient(0,h*f.y0,w,h*f.y1);
        g.addColorStop(0,'rgba(255,255,255,0)');
        g.addColorStop(0.5,f.c);
        g.addColorStop(1,'rgba(255,255,255,0)');
        ctx.strokeStyle=g;
        ctx.lineWidth=Math.max(1.5,w*0.0055);
        ctx.beginPath();
        ctx.moveTo(-w*0.08,h*f.y0);
        ctx.quadraticCurveTo(w*0.5,(h*f.y0+h*f.y1)*0.5-h*0.07,w*1.08,h*f.y1);
        ctx.stroke();
      });
      ctx.restore();
    }
    return c;
  }

  function compileShader(gl,type,src){
    const s=gl.createShader(type);
    if(!s)return null;
    gl.shaderSource(s,src);
    gl.compileShader(s);
    if(!gl.getShaderParameter(s,gl.COMPILE_STATUS)){
      try{console.warn('[LiquidGlass] Shader compile error:',gl.getShaderInfoLog(s));}catch(_){}
      gl.deleteShader(s);
      return null;
    }
    return s;
  }

  function initWebGL(cv){
    const opts={alpha:false,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:false,powerPreference:'low-power'};
    let gl=null;
    try{gl=cv.getContext('webgl',opts)||cv.getContext('experimental-webgl',opts);}catch(_){}
    if(!gl)return false;

    const vs=compileShader(gl,gl.VERTEX_SHADER,VERT_SRC);
    const fs=compileShader(gl,gl.FRAGMENT_SHADER,FRAG_SRC);
    if(!vs||!fs){if(vs)gl.deleteShader(vs);if(fs)gl.deleteShader(fs);return false;}

    const prog=gl.createProgram();
    gl.attachShader(prog,vs);
    gl.attachShader(prog,fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if(!gl.getProgramParameter(prog,gl.LINK_STATUS)){
      try{console.warn('[LiquidGlass] Program link error:',gl.getProgramInfoLog(prog));}catch(_){}
      gl.deleteProgram(prog);
      return false;
    }

    const buf=gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER,buf);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1, 1,-1, -1,1, 1,1]),gl.STATIC_DRAW);
    const aPos=gl.getAttribLocation(prog,'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos,2,gl.FLOAT,false,0,0);

    const tex=gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D,tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);

    GL.gl=gl;
    GL.prog=prog;
    GL.buf=buf;
    GL.tex=tex;
    GL.texLight=null;
    GL.loc={
      iResolution:gl.getUniformLocation(prog,'iResolution'),
      iTime:gl.getUniformLocation(prog,'iTime'),
      iMouse:gl.getUniformLocation(prog,'iMouse'),
      iChannel0:gl.getUniformLocation(prog,'iChannel0'),
      uBoxes:gl.getUniformLocation(prog,'uBoxes[0]'),
      uRadii:gl.getUniformLocation(prog,'uRadii[0]'),
      uBoxCount:gl.getUniformLocation(prog,'uBoxCount'),
      uLight:gl.getUniformLocation(prog,'uLight'),
      uIsLight:gl.getUniformLocation(prog,'uIsLight')
    };
    return true;
  }

  function uploadWallpaper(){
    if(!GL.gl||!GL.tex)return;
    const light=isLight();
    if(GL.texLight===light)return;
    const baseW=Math.max(320,Math.min(768,Math.round(GL.w||window.innerWidth||400)));
    const baseH=Math.max(480,Math.min(1024,Math.round(GL.h||window.innerHeight||800)));
    const wp=buildWallpaperCanvas(baseW,baseH,light);
    const gl=GL.gl;
    gl.bindTexture(gl.TEXTURE_2D,GL.tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,wp);
    GL.texLight=light;
  }

  function resizeCanvas(){
    if(!GL.canvas||!GL.gl)return;
    const app=document.getElementById('app');
    const r=app?app.getBoundingClientRect():{width:window.innerWidth,height:window.innerHeight};
    const w=Math.max(1,Math.round(r.width||window.innerWidth));
    const h=Math.max(1,Math.round(r.height||window.innerHeight));
    const dpr=Math.min(1.5,window.devicePixelRatio||1);
    const cw=Math.max(1,Math.round(w*dpr));
    const ch=Math.max(1,Math.round(h*dpr));
    if(GL.canvas.width!==cw||GL.canvas.height!==ch){
      GL.canvas.width=cw;
      GL.canvas.height=ch;
      GL.w=w;GL.h=h;GL.dpr=dpr;
      GL.gl.viewport(0,0,cw,ch);
    }
  }

  function collectBoxes(){
    const app=document.getElementById('app');
    const ar=app?app.getBoundingClientRect():{left:0,top:0,width:window.innerWidth,height:window.innerHeight};
    const W=ar.width||1;
    const H=ar.height||1;
    const candidates=[
      {el:document.getElementById('btnMenu'),rFallback:20},
      {el:document.querySelector('.composer'),rFallback:32},
      {el:document.getElementById('drawer'),openCheck:el=>el.classList.contains('open'),rFallback:32},
      {el:document.querySelector('#pop .pcard-main'),openCheck:()=>{const p=document.getElementById('pop');return !!(p&&p.classList.contains('on'));},rFallback:30},
      {el:document.querySelector('#pop .pcard-sub'),openCheck:()=>{const p=document.getElementById('pop');return !!(p&&p.classList.contains('on')&&p.classList.contains('has-sub'));},rFallback:30},
      {el:document.querySelector('#dlg .dcard'),openCheck:()=>{const d=document.getElementById('dlg');return !!(d&&d.classList.contains('on'));},rFallback:32}
    ];
    let n=0;
    for(let i=0;i<candidates.length&&n<MAX_BOXES;i++){
      const item=candidates[i];
      const el=item.el;
      if(!el)continue;
      if(item.openCheck&&!item.openCheck(el))continue;
      const br=el.getBoundingClientRect();
      if(br.width<8||br.height<8)continue;
      if(br.right<=ar.left||br.left>=ar.right||br.bottom<=ar.top||br.top>=ar.bottom)continue;

      const cx=(br.left-ar.left+br.width*0.5)/W;
      // Convert DOM top-down Y to WebGL bottom-up UV Y
      const cy=1.0-(br.top-ar.top+br.height*0.5)/H;
      const hx=(br.width*0.5)/W;
      const hy=(br.height*0.5)/H;

      let radPx=item.rFallback;
      try{
        const cs=window.getComputedStyle(el);
        const parsed=parseFloat(cs.borderTopLeftRadius||'');
        if(Number.isFinite(parsed)&&parsed>=0)radPx=parsed;
      }catch(_){}
      const radUv=Math.min(radPx/H,Math.min(br.width,br.height)*0.5/H);

      GL.boxes[n*4]=cx;
      GL.boxes[n*4+1]=cy;
      GL.boxes[n*4+2]=hx;
      GL.boxes[n*4+3]=hy;
      GL.radii[n]=radUv;
      n++;
    }
    GL.boxCount=n;
  }

  function renderFrame(){
    if(!GL.active||!GL.gl||!GL.prog||document.hidden)return;
    resizeCanvas();
    uploadWallpaper();
    collectBoxes();

    const gl=GL.gl;
    const cw=GL.canvas.width;
    const ch=GL.canvas.height;
    gl.useProgram(GL.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D,GL.tex);

    gl.uniform1i(GL.loc.iChannel0,0);
    gl.uniform3f(GL.loc.iResolution,cw,ch,1.0);
    gl.uniform1f(GL.loc.iTime,performance.now()*0.001);
    gl.uniform4f(GL.loc.iMouse,GL.curLight[0]*cw,GL.curLight[1]*ch,0.0,0.0);
    gl.uniform2f(GL.loc.uLight,GL.curLight[0],GL.curLight[1]);
    gl.uniform1f(GL.loc.uIsLight,isLight()?1.0:0.0);
    gl.uniform1i(GL.loc.uBoxCount,GL.boxCount);
    gl.uniform4fv(GL.loc.uBoxes,GL.boxes);
    gl.uniform1fv(GL.loc.uRadii,GL.radii);

    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
  }

  function updateCssLight(){
    const lx=(GL.curLight[0]*100).toFixed(1)+'%';
    const ly=((1.0-GL.curLight[1])*100).toFixed(1)+'%';
    root.style.setProperty('--lg-lx',lx);
    root.style.setProperty('--lg-ly',ly);
  }

  function tick(){
    GL.raf=0;
    if(!GL.active||document.hidden)return;
    // Ease light toward target pointer position
    GL.curLight[0]+=(GL.targetLight[0]-GL.curLight[0])*0.18;
    GL.curLight[1]+=(GL.targetLight[1]-GL.curLight[1])*0.18;
    updateCssLight();
    renderFrame();
    const dx=Math.abs(GL.targetLight[0]-GL.curLight[0]);
    const dy=Math.abs(GL.targetLight[1]-GL.curLight[1]);
    if(performance.now()<GL.animUntil||dx>0.002||dy>0.002){
      GL.raf=requestAnimationFrame(tick);
    }
  }

  function scheduleRender(durationMs){
    if(!GL.active||document.hidden)return;
    const until=performance.now()+(durationMs||0);
    if(until>GL.animUntil)GL.animUntil=until;
    if(!GL.raf)GL.raf=requestAnimationFrame(tick);
  }

  function onPointerMove(e){
    if(!GL.active)return;
    const app=document.getElementById('app');
    const r=app?app.getBoundingClientRect():{left:0,top:0,width:window.innerWidth,height:window.innerHeight};
    const nx=clamp01((e.clientX-r.left)/(r.width||1));
    const ny=clamp01(1.0-(e.clientY-r.top)/(r.height||1));
    GL.targetLight[0]=nx;
    GL.targetLight[1]=ny;
    scheduleRender(350);
  }
  function onResize(){
    if(!GL.active)return;
    GL.texLight=null;
    scheduleRender(80);
  }
  function onVis(){
    if(document.hidden){
      if(GL.raf){cancelAnimationFrame(GL.raf);GL.raf=0;}
    }else if(GL.active){
      scheduleRender(80);
    }
  }

  function bindEvents(){
    if(GL.bound)return;
    GL.bound=true;
    window.addEventListener('pointermove',onPointerMove,{passive:true});
    window.addEventListener('resize',onResize,{passive:true});
    document.addEventListener('visibilitychange',onVis);
    if(window.ResizeObserver){
      GL.ro=new ResizeObserver(()=>scheduleRender(80));
      const comp=document.querySelector('.composer');
      const app=document.getElementById('app');
      if(comp)GL.ro.observe(comp);
      if(app)GL.ro.observe(app);
    }
    if(window.MutationObserver){
      GL.mo=new MutationObserver(()=>scheduleRender(320));
      ['drawer','pop','dlg'].forEach(id=>{
        const el=document.getElementById(id);
        if(el)GL.mo.observe(el,{attributes:true,attributeFilter:['class']});
      });
    }
  }

  function unbindEvents(){
    if(!GL.bound)return;
    GL.bound=false;
    window.removeEventListener('pointermove',onPointerMove);
    window.removeEventListener('resize',onResize);
    document.removeEventListener('visibilitychange',onVis);
    if(GL.ro){GL.ro.disconnect();GL.ro=null;}
    if(GL.mo){GL.mo.disconnect();GL.mo=null;}
  }

  function activateWebGL(){
    const cv=document.getElementById(CANVAS_ID);
    if(!cv)return;
    GL.canvas=cv;
    if(!GL.gl){
      if(!initWebGL(cv)){
        delete root.dataset.lgGl;
        cv.hidden=true;
        return;
      }
    }
    GL.active=true;
    cv.hidden=false;
    root.dataset.lgGl='1';
    bindEvents();
    GL.texLight=null;
    updateCssLight();
    scheduleRender(120);
  }

  function deactivateWebGL(){
    GL.active=false;
    if(GL.raf){cancelAnimationFrame(GL.raf);GL.raf=0;}
    unbindEvents();
    const cv=GL.canvas||document.getElementById(CANVAS_ID);
    if(cv)cv.hidden=true;
    delete root.dataset.lgGl;
    root.style.removeProperty('--lg-lx');
    root.style.removeProperty('--lg-ly');
  }

  function sync(){
    const active=isThemeActive();
    if(!active){
      unmountSvgFilters();
      deactivateWebGL();
      return;
    }
    if(supportsBackdropSvg()){
      if(!svgBuilt||!document.getElementById(SVG_ID))mountSvgFilters();
    }else{
      unmountSvgFilters();
    }
    if(!isAndroid()&&!isReducedMotion()){
      activateWebGL();
    }else{
      deactivateWebGL();
    }
  }

  window.syncLiquidGlassShader=sync;

  // Observe root attributes so theme/mode/admin changes sync cleanly
  if(window.MutationObserver){
    const rootObs=new MutationObserver(sync);
    rootObs.observe(root,{attributes:true,attributeFilter:['data-season','data-theme','data-admin-open','data-android']});
  }
  if(mqMotion&&mqMotion.addEventListener)mqMotion.addEventListener('change',sync);
  if(mqTrans&&mqTrans.addEventListener)mqTrans.addEventListener('change',sync);

  // Sync immediately if DOM is ready, otherwise wait for DOMContentLoaded
  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',sync,{once:true});
  }else{
    sync();
  }
})();
