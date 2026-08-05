// All GLSL ES 3.00 sources. Keep `#version` on character 0 of every string.

const COMMON = `
#define PI 3.14159265359
#define SAT(x) clamp(x,0.0,1.0)

float hash11(float p){ p=fract(p*0.1031); p*=p+33.33; p*=p+p; return fract(p); }
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*0.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float hash13(vec3 p3){ p3=fract(p3*0.1031); p3+=dot(p3,p3.zyx+31.32); return fract((p3.x+p3.y)*p3.z); }
vec3 hash33(vec3 p3){
  p3=fract(p3*vec3(0.1031,0.1030,0.0973));
  p3+=dot(p3,p3.yxz+33.33);
  return fract((p3.xxy+p3.yxx)*p3.zyx);
}

float noise3(vec3 x){
  vec3 i=floor(x), f=fract(x);
  f=f*f*(3.0-2.0*f);
  float n000=hash13(i+vec3(0,0,0)), n100=hash13(i+vec3(1,0,0));
  float n010=hash13(i+vec3(0,1,0)), n110=hash13(i+vec3(1,1,0));
  float n001=hash13(i+vec3(0,0,1)), n101=hash13(i+vec3(1,0,1));
  float n011=hash13(i+vec3(0,1,1)), n111=hash13(i+vec3(1,1,1));
  return mix(mix(mix(n000,n100,f.x),mix(n010,n110,f.x),f.y),
             mix(mix(n001,n101,f.x),mix(n011,n111,f.x),f.y),f.z);
}

float fbm(vec3 p){
  float s=0.0, a=0.5;
  for(int i=0;i<4;i++){ s+=a*noise3(p); p*=2.03; a*=0.5; }
  return s;
}

// Three octaves. The fourth carries under 7% of the amplitude but a quarter of
// the cost, and it is the octave that aliases worst. Used for the height fields,
// which are the hottest thing in the G-buffer pass.
float fbm3(vec3 p){
  float s=0.0, a=0.5;
  for(int i=0;i<3;i++){ s+=a*noise3(p); p*=2.03; a*=0.5; }
  return s*1.0714;
}

// Interleaved-gradient noise: cheap, temporally stable dither.
float ign(vec2 p){ return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715)))); }

// --- Dusk sky ---------------------------------------------------------------
// Golden hour: the sun sits just above the horizon, so the band around it is
// hot amber, the opposite horizon stays dusty rose, and the zenith has already
// gone deep indigo with the first stars showing through.
//
// skyBase is the gradient, the sun glow and the disc — no cloud decks, no stars.
//
// This split matters for performance more than anything else in the pipeline.
// The lighting pass looks the sky up four times per lit pixel (ambient up,
// ambient horizon, specular environment, fog inscatter), and the full version
// evaluates two 4-octave fbm cloud fields plus a star lookup every time. Only
// the pixels that actually SHOW the sky need that detail; the other three uses
// are broad irradiance terms where cloud noise is invisible at best and a
// source of shimmer at worst.
vec3 skyBase(vec3 d, vec3 sunDir, vec3 sunCol){
  float y = d.y;
  float up = SAT(y);

  // Kept below 1.0 everywhere except the disc itself. The sky is sampled as
  // ambient irradiance, as the fog inscatter colour and as the bloom source, so
  // a horizon band brighter than the bloom threshold turns into a screen-wide
  // glow that no amount of post-tuning can claw back.
  const vec3 ZENITH  = vec3(0.022, 0.042, 0.115);
  const vec3 UPPER   = vec3(0.062, 0.085, 0.190);
  const vec3 BAND    = vec3(0.215, 0.155, 0.212);
  const vec3 HORIZON = vec3(0.520, 0.268, 0.140);

  vec3 col = mix(BAND, UPPER, SAT(pow(up, 0.42)));
  col = mix(col, ZENITH, SAT(pow(up, 0.85)));
  // compress the warm band into the last few degrees above the horizon
  col = mix(HORIZON, col, SAT(pow(SAT(y*4.2+0.06), 0.55)));
  // below the horizon line the haze goes muddy and dark
  col = mix(col, vec3(0.058,0.044,0.048), SAT(-y*2.4));

  // The glow is anchored to the sun's azimuth, strongest right at the horizon.
  // Tighter exponents than a "pretty sky" would use: the falloff has to be steep
  // enough that the bright region stays a halo around the sun rather than a wash
  // over the western third of the frame.
  float m = max(dot(d, sunDir), 0.0);
  float lowBias = pow(SAT(1.0-abs(y)*1.9), 2.0);
  col += vec3(0.95,0.42,0.15) * pow(m, 3.5) * 0.24 * (0.35+0.65*lowBias);
  col += vec3(1.00,0.60,0.26) * pow(m, 26.0) * 0.55;
  col += sunCol * pow(m, 2200.0) * 2.6;    // the disc itself
  return col;
}

// Full sky: the base plus cloud decks and stars. Only for pixels that show it.
vec3 skyColor(vec3 d, vec3 sunDir, vec3 sunCol){
  float y = d.y;
  vec3 col = skyBase(d, sunDir, sunCol);
  float m = max(dot(d, sunDir), 0.0);

  if(y > -0.05){
    // two cloud decks: a low bank catching the sun from underneath and a
    // thinner, cooler layer higher up
    vec2 cp = d.xz/max(y+0.075, 0.11);
    float low = fbm(vec3(cp*0.30, 11.0));
    float lowMask = SAT((low-0.46)*2.4)*SAT((0.34-y)*3.4)*SAT(y*9.0+0.4);
    vec3 lowLit = mix(vec3(0.14,0.085,0.105), vec3(0.78,0.40,0.19), pow(m,1.6)*0.85+0.10);
    col = mix(col, lowLit, lowMask*0.80);

    float high = fbm(vec3(cp*0.85+31.0, 3.0));
    float highMask = SAT((high-0.56)*2.0)*SAT(y*2.2);
    col = mix(col, mix(vec3(0.09,0.095,0.155), vec3(0.50,0.31,0.28), pow(m,3.0)), highMask*0.45);

    // first stars, only where the sky has already gone dark
    vec3 sd = d*180.0;
    vec3 id = floor(sd);
    float hs = hash13(id);
    vec3 c = (hash33(id)-0.5)*0.6;
    float star = smoothstep(0.30,0.0,length(fract(sd)-0.5-c));
    star *= step(0.9885,hs)*(hs-0.9885)/0.0115;
    col += vec3(0.80,0.85,1.0)*star*0.85*SAT(y*2.6-0.35)*(1.0-SAT(m*1.4));
  }
  return col;
}

// --- PBR -------------------------------------------------------------------
float D_GGX(float NoH, float a){ float a2=a*a; float d=NoH*NoH*(a2-1.0)+1.0; return a2/max(PI*d*d,1e-7); }
float V_Smith(float NoV,float NoL,float a){
  float a2=a*a;
  float gv=NoL*sqrt(NoV*NoV*(1.0-a2)+a2);
  float gl=NoV*sqrt(NoL*NoL*(1.0-a2)+a2);
  return 0.5/max(gv+gl,1e-5);
}
vec3 F_Schlick(vec3 f0,float u){ return f0+(1.0-f0)*pow(1.0-u,5.0); }

vec3 shadeDirect(vec3 N,vec3 V,vec3 L,vec3 albedo,float rough,float metal,vec3 radiance){
  vec3 H=normalize(V+L);
  float NoL=SAT(dot(N,L));
  if(NoL<=0.0) return vec3(0.0);
  float NoV=SAT(dot(N,V))+1e-4;
  float NoH=SAT(dot(N,H));
  float VoH=SAT(dot(V,H));
  float a=max(rough*rough,0.002);
  vec3 f0=mix(vec3(0.04),albedo,metal);
  vec3 F=F_Schlick(f0,VoH);
  vec3 spec=D_GGX(NoH,a)*V_Smith(NoV,NoL,a)*F;
  vec3 kd=(1.0-F)*(1.0-metal);
  return (kd*albedo/PI + spec)*radiance*NoL;
}
`;

export const FS_QUAD_VS = `#version 300 es
precision highp float;
out vec2 vUV;
void main(){
  vec2 p = vec2(float((gl_VertexID<<1)&2), float(gl_VertexID&2));
  vUV = p;
  gl_Position = vec4(p*2.0-1.0, 0.0, 1.0);
}`;

// ---------------------------------------------------------------------------
// G-buffer
// ---------------------------------------------------------------------------
export const GEOM_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec2 aUV;

uniform mat4 uViewProj, uModel, uNormalMat, uPrevViewProj, uPrevModel;
uniform float uTime, uPrevTime;
// Per-material wind amplitude in metres. Zero for everything that is not
// vegetation, which is most of the map, so this costs those draws nothing.
uniform float uSway;

out vec3 vWorld;
out vec3 vNormal;
out vec2 vUV;
out vec4 vClip;
out vec4 vPrevClip;

// Three offset sine bands rather than noise: a slow bend, a gust on top of it
// and a fast flutter. Phase comes from world position so neighbouring plants
// move together instead of each one doing its own thing.
vec3 windOffset(vec3 wp, float t){
  float ph = wp.x*0.21 + wp.z*0.17;
  float g = sin(t*0.85 + ph)*0.60 + sin(t*2.20 + ph*1.7)*0.28 + sin(t*4.10 + ph*3.1)*0.12;
  float amp = uSway*(0.35 + 0.65*clamp(wp.y*0.30, 0.0, 1.0));
  return vec3(g*amp, -abs(g)*amp*0.18, g*amp*0.55);
}

void main(){
  vec4 wp = uModel*vec4(aPos,1.0);
  vec4 pwp = uPrevModel*vec4(aPos,1.0);
  if(uSway > 0.0001){
    // Displace both frames so the velocity buffer stays honest and foliage
    // does not smear under motion blur.
    wp.xyz += windOffset(wp.xyz, uTime);
    pwp.xyz += windOffset(pwp.xyz, uPrevTime);
  }
  vWorld = wp.xyz;
  vNormal = mat3(uNormalMat)*aNormal;
  vUV = aUV;
  vClip = uViewProj*wp;
  vPrevClip = uPrevViewProj*pwp;
  gl_Position = vClip;
}`;

export const GEOM_FS = `#version 300 es
precision highp float;
${COMMON}
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUV;
in vec4 vClip;
in vec4 vPrevClip;

layout(location=0) out vec4 oAlbedo;   // rgb albedo, a roughness
layout(location=1) out vec4 oNormal;   // rgb world normal, a metallic
layout(location=2) out vec4 oEmissive; // rgb emissive
layout(location=3) out vec2 oVelocity; // screen-space motion

uniform vec3 uAlbedo;
uniform vec3 uEmissive;
uniform float uRough, uMetal;
// 0 asphalt  1 concrete  2 metal  3 wood  4 flat/unlit  5 fabric
// 6 foliage  7 sand/dirt  8 water  9 bark  10 rock
uniform int uMatType;
uniform float uDetail;
uniform float uTime;
uniform vec3 uCamPos;
// 0 none, 1 noisy radial, 2 feather across the strip. Ground dressing is drawn
// as flat quads into the G-buffer, which has no alpha blending, so without this
// every dirt patch and puddle is a visible rectangle lying on the sand.
// Alpha-testing the edge with world-space noise is what turns those rectangles
// into organic patches.
uniform int uEdgeFade;

// Triplanar height field; also returns the gradient for normal perturbation.
float surfH(vec3 p, int type){
  if(type==0){ // wet asphalt: coarse aggregate
    return fbm3(p*3.0)*0.6 + fbm3(p*17.0)*0.4;
  } else if(type==1){ // concrete: pitted, panel seams
    float seam = smoothstep(0.02,0.0,abs(fract(p.x*0.5)-0.5)-0.47)
               + smoothstep(0.02,0.0,abs(fract(p.y*0.5)-0.5)-0.47);
    return fbm3(p*5.0)*0.7 + fbm3(p*23.0)*0.3 - seam*0.5;
  } else if(type==2){ // brushed / stamped metal
    return fbm3(vec3(p.x*13.0,p.y*2.0,p.z*13.0))*0.35 + noise3(p*5.0)*0.65;
  } else if(type==3){ // wood grain
    return fbm3(vec3(p.x*2.0,p.y*30.0,p.z*2.0))*0.8 + noise3(p*40.0)*0.2;
  } else if(type==5){ // fabric weave
    return sin(p.x*90.0)*0.25+sin(p.z*90.0)*0.25+fbm3(p*10.0)*0.5;
  } else if(type==6){ // foliage: leaf clumps over a broad canopy mass
    return fbm3(p*3.4)*0.45 + noise3(p*16.0)*0.35 + noise3(p*46.0)*0.20;
  } else if(type==7){ // sand / dirt: drifts, tyre ruts, fine grain
    // Weighted toward the low octaves. The ground is the largest, flattest and
    // most grazing-angle surface in the map, so its fine grain aliases harder
    // than anything else and has to be the quietest.
    return fbm3(p*1.3)*0.52 + fbm3(p*6.0)*0.32 + noise3(p*17.0)*0.16;
  } else if(type==8){ // water: two crossing swell directions
    float t = uTime*0.35;
    return fbm3(vec3(p.x*0.42+t, 0.0, p.z*0.38-t*0.6))*0.6
         + fbm3(vec3(p.x*1.35-t*0.8, 0.0, p.z*1.5+t*0.5))*0.4;
  } else if(type==9){ // bark: vertical fibres
    return fbm3(vec3(p.x*9.0, p.y*1.4, p.z*9.0))*0.7 + noise3(p*26.0)*0.3;
  } else if(type==10){ // rock: chunky facets
    return fbm3(p*1.8)*0.55 + fbm3(p*7.5)*0.3 + noise3(p*24.0)*0.15;
  }
  return 0.5;
}

void main(){
  if(uEdgeFade > 0){
    vec2 q = vUV*2.0 - 1.0;
    float m = (uEdgeFade == 2) ? 1.0 - abs(q.x) : 1.0 - length(q);
    m += (noise3(vWorld*2.3) - 0.5)*0.60;
    m += (noise3(vWorld*7.5) - 0.5)*0.22;
    if(m < 0.18) discard;
  }

  vec3 N = normalize(vNormal);
  vec3 albedo = uAlbedo;
  float rough = uRough;
  float metal = uMetal;
  vec3 emis = uEmissive;
  // packed into the emissive alpha; drives the wrapped/backlit term that makes
  // leaves glow when the low sun is behind them
  float translucency = 0.0;

  if(uMatType != 4){
    vec3 p = vWorld;

    // Distance fade for the fine detail. The high-frequency octaves in surfH
    // sit far below a pixel once a surface is 40 m out, so they stop reading as
    // texture and start reading as a uniform stipple crawling over everything —
    // which is what made the ground look tiled. Fading them out also skips the
    // four surfH evaluations entirely for distant pixels, which is the single
    // most expensive thing in this shader.
    vec3 toCam = uCamPos - p;
    float camDist = length(toCam);
    float detailFade = SAT(1.0 - (camDist - 6.0)/30.0);
    // Distance alone is not the right measure. A ground plane seen at a grazing
    // angle packs metres of surface into one pixel while still being "close",
    // which is precisely where the fine octaves turned into a crawling stipple.
    // Folding the view angle in targets that without softening surfaces the
    // player is looking straight at.
    float graze = SAT(dot(N, toCam/max(camDist, 1e-4)));
    detailFade *= mix(0.22, 1.0, sqrt(graze));
    float detail = uDetail*detailFade;

    // Macro variation, deliberately at a scale no single view can see repeat:
    // ~25 m patches of lighter and darker ground, plus a broad tint drift.
    float macro = fbm(p*0.040);
    float macro2 = fbm(p*0.011 + 19.0);
    albedo *= 0.74 + 0.52*macro;
    albedo = mix(albedo, albedo*vec3(1.10,1.02,0.88), SAT(macro2*1.6-0.35));

    float h = 0.5, mott = 0.5;
    if(detailFade > 0.02){
      float e = 0.035;
      h  = surfH(p, uMatType);
      float hx = surfH(p+vec3(e,0,0), uMatType);
      float hy = surfH(p+vec3(0,e,0), uMatType);
      float hz = surfH(p+vec3(0,0,e), uMatType);
      vec3 grad = vec3(hx-h, hy-h, hz-h)/e;
      grad -= N*dot(N,grad);             // keep the perturbation tangential
      N = normalize(N - grad*detail*0.06);

      // Albedo break-up is driven by its OWN mid-frequency fields, never by h.
      // h carries the fine octaves, and feeding those straight into albedo put
      // a per-pixel salt-and-pepper grain over the whole map that read as a
      // tiling artefact. Fine detail belongs in the normal, where the lighting
      // integrates it instead of aliasing it.
      mott = fbm(p*1.7);
      float grain = fbm(p*4.5);
      albedo *= mix(1.0, 0.80 + 0.40*mott, detailFade);
      albedo *= mix(1.0, 0.88 + 0.24*grain, detailFade);
      rough = SAT(rough + ((grain-0.5)*0.30 - (mott-0.5)*0.15)*detailFade);
    }

    // grime settles in creases and low areas
    float grime = SAT(fbm(p*0.6+7.0)*1.5-0.35);
    albedo = mix(albedo, albedo*vec3(0.55,0.52,0.46), grime*0.5);

    if(uMatType==0){
      // standing water: smooth, dark, flat-normal patches -> strong reflections
      float puddle = SAT((fbm(vec3(p.x*0.22, 0.0, p.z*0.22))-0.44)*7.0);
      puddle *= SAT(N.y*2.0-0.6);
      albedo = mix(albedo, albedo*0.35, puddle);
      rough = mix(rough, 0.045, puddle);
      N = normalize(mix(N, vec3(0,1,0), puddle*0.92));
    }
    if(uMatType==2){
      // rust blooms eat the metallic response
      float rust = SAT((fbm(p*1.1+13.0)-0.55)*3.4);
      albedo = mix(albedo, vec3(0.22,0.11,0.06), rust*0.7);
      metal = mix(metal, 0.0, rust*0.8);
      rough = mix(rough, 0.9, rust);
    }
    if(uMatType==6){
      // canopy: fresh growth on the outside, shaded olive deeper in, plus
      // patches of dry leaf that catch the warm light
      float clump = fbm(p*0.85+31.0);
      albedo *= 0.72 + 0.62*SAT(clump*1.5-0.20);
      float dry = SAT((fbm(p*2.6+55.0)-0.56)*3.2);
      albedo = mix(albedo, vec3(0.30,0.21,0.085), dry*0.55);
      // upward-facing leaves are sun-bleached, undersides stay dark
      albedo *= 0.78 + 0.44*SAT(N.y*0.5+0.5);
      rough = SAT(0.62 + (h-0.5)*0.30);
      metal = 0.0;
      translucency = 0.85 - dry*0.35;
    }
    if(uMatType==7){
      // wheel ruts polish the dirt and darken it where it stays damp
      float rut = SAT((fbm(vec3(p.x*0.30, 0.0, p.z*1.35))-0.50)*4.0);
      rut *= SAT(N.y*2.0-0.7);
      albedo = mix(albedo, albedo*vec3(0.62,0.58,0.52), rut*0.75);
      rough = mix(rough, 0.55, rut*0.6);
      // scattered pebbles
      albedo *= 0.88 + 0.30*SAT((noise3(p*22.0)-0.55)*4.0);
    }
    if(uMatType==8){
      // open water: mirror-flat apart from the swell, so it takes the whole
      // sunset gradient as a reflection
      rough = 0.035 + SAT(h-0.5)*0.05;
      metal = 0.0;
      N = normalize(mix(vec3(0,1,0), N, 0.22));
      albedo = uAlbedo;
    }
    if(uMatType==9){
      float moss = SAT((fbm(p*1.4+91.0)-0.52)*3.0)*SAT(N.y*0.6+0.4);
      albedo = mix(albedo, vec3(0.085,0.115,0.055), moss*0.55);
    }
  }

  vec2 cur  = vClip.xy/max(vClip.w,1e-5);
  vec2 prev = vPrevClip.xy/max(vPrevClip.w,1e-5);

  oAlbedo   = vec4(albedo, SAT(rough));
  oNormal   = vec4(normalize(N), SAT(metal));
  oEmissive = vec4(emis, SAT(translucency));
  oVelocity = (cur-prev)*0.5;
}`;

// ---------------------------------------------------------------------------
// Shadow map (depth only)
// ---------------------------------------------------------------------------
// Carries the same wind displacement as GEOM_VS. Without it a swaying canopy
// casts a stationary shadow, and at this sun angle that reads as a ~30 cm
// offset sliding around under every tree.
export const SHADOW_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj, uModel;
uniform float uTime, uSway;
void main(){
  vec4 wp = uModel*vec4(aPos,1.0);
  if(uSway > 0.0001){
    float ph = wp.x*0.21 + wp.z*0.17;
    float g = sin(uTime*0.85 + ph)*0.60 + sin(uTime*2.20 + ph*1.7)*0.28 + sin(uTime*4.10 + ph*3.1)*0.12;
    float amp = uSway*(0.35 + 0.65*clamp(wp.y*0.30, 0.0, 1.0));
    wp.xyz += vec3(g*amp, -abs(g)*amp*0.18, g*amp*0.55);
  }
  gl_Position = uViewProj*wp;
}`;

// Depth-only pass: no colour attachment, so nothing to write.
export const SHADOW_FS = `#version 300 es
precision highp float;
void main(){}`;

// ---------------------------------------------------------------------------
// SSAO
// ---------------------------------------------------------------------------
export const SSAO_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out float oAO;

uniform sampler2D uDepth, uNormal;
uniform mat4 uProj, uInvProj, uView;
uniform vec2 uRes;
uniform float uRadius, uTime;

vec3 viewPos(vec2 uv){
  float d = texture(uDepth, uv).r;
  vec4 c = uInvProj*vec4(uv*2.0-1.0, d*2.0-1.0, 1.0);
  return c.xyz/c.w;
}

void main(){
  float depth = texture(uDepth, vUV).r;
  if(depth >= 1.0){ oAO = 1.0; return; }

  vec3 P = viewPos(vUV);
  vec3 N = normalize(mat3(uView)*normalize(texture(uNormal, vUV).xyz));
  float ang = ign(vUV*uRes)*2.0*PI;
  vec3 rvec = vec3(cos(ang), sin(ang), 0.0);
  vec3 T = normalize(rvec - N*dot(rvec,N));
  vec3 B = cross(N,T);
  mat3 TBN = mat3(T,B,N);

  float occ = 0.0;
  const int SAMPLES = 16;
  for(int i=0;i<SAMPLES;i++){
    float fi = float(i);
    vec3 k = normalize(vec3(
      hash12(vec2(fi,1.7))*2.0-1.0,
      hash12(vec2(fi,7.3))*2.0-1.0,
      hash12(vec2(fi,3.1))*0.9+0.1));
    k *= mix(0.15,1.0, pow((fi+1.0)/float(SAMPLES),2.0));
    vec3 sp = P + TBN*k*uRadius;
    vec4 off = uProj*vec4(sp,1.0);
    off.xy /= off.w;
    vec2 suv = off.xy*0.5+0.5;
    if(suv.x<0.0||suv.x>1.0||suv.y<0.0||suv.y>1.0) continue;
    float sampleDepth = viewPos(suv).z;
    float rangeCheck = smoothstep(0.0,1.0, uRadius/max(abs(P.z-sampleDepth),1e-4));
    occ += (sampleDepth >= sp.z+0.022 ? 1.0 : 0.0)*rangeCheck;
  }
  oAO = pow(SAT(1.0 - occ/float(SAMPLES)), 1.6);
}`;

export const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out float oC;
uniform sampler2D uTex, uDepth;
uniform vec2 uDir;      // texel-sized step
uniform float uSharp;
void main(){
  float c0 = texture(uDepth, vUV).r;
  float sum = texture(uTex, vUV).r, wsum = 1.0;
  for(int i=1;i<=4;i++){
    float w = exp(-float(i*i)*0.18);
    for(int s=-1;s<=1;s+=2){
      vec2 uv = vUV + uDir*float(i*s);
      float d = texture(uDepth, uv).r;
      float dw = w*exp(-abs(d-c0)*uSharp);
      sum += texture(uTex, uv).r*dw;
      wsum += dw;
    }
  }
  oC = sum/wsum;
}`;

// ---------------------------------------------------------------------------
// Volumetric light (half res raymarch through the sun shadow map)
// ---------------------------------------------------------------------------
export const VOLUME_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out vec4 oC;

uniform sampler2D uDepth, uShadow;
uniform mat4 uInvViewProj, uShadowMat;
uniform vec3 uCamPos, uSunDir, uSunColor;
uniform vec2 uRes;
uniform float uTime, uFogDensity;
uniform int uNumLights;
uniform vec4 uLightPos[24];    // xyz pos, w radius
uniform vec4 uLightColor[24];  // rgb color, a intensity

vec3 worldFromDepth(vec2 uv, float d){
  vec4 c = uInvViewProj*vec4(uv*2.0-1.0, d*2.0-1.0, 1.0);
  return c.xyz/c.w;
}

float shadowAt(vec3 p){
  vec4 sc = uShadowMat*vec4(p,1.0);
  vec3 s = sc.xyz/sc.w*0.5+0.5;
  if(s.x<0.0||s.x>1.0||s.y<0.0||s.y>1.0||s.z>1.0) return 1.0;
  return texture(uShadow, s.xy).r < s.z-0.0045 ? 0.0 : 1.0;
}

float hg(float c, float g){
  float g2=g*g;
  return (1.0-g2)/(4.0*PI*pow(1.0+g2-2.0*g*c, 1.5));
}

void main(){
  float depth = texture(uDepth, vUV).r;
  vec3 wp = worldFromDepth(vUV, depth);
  vec3 ray = wp - uCamPos;
  float far = length(ray);
  vec3 dir = ray/max(far,1e-4);
  far = min(far, 95.0);

  const int STEPS = 24;
  float stepLen = far/float(STEPS);
  float jitter = ign(vUV*uRes + uTime*11.0);
  vec3 acc = vec3(0.0);
  float cosT = dot(dir, uSunDir);
  // Forward-scattering, but not the near-delta lobe this used to run: at g=0.76
  // the peak phase value is ~2.4, and multiplying that by another 1.9 put the
  // accumulated shaft radiance two orders of magnitude above the surfaces it was
  // supposed to sit behind. Looking at the sun simply clipped the frame to white.
  float phase = hg(cosT, 0.62)*0.90 + 0.02;
  // the shafts themselves are warmer than the sun's surface colour
  vec3 shaftCol = uSunColor*vec3(1.10,0.82,0.55);
  // scattering albedo: how much of the light meeting the medium comes back at
  // the eye. Without it the march integrates raw sun radiance over ~95 m.
  const float SCATTER = 0.055;

  for(int i=0;i<STEPS;i++){
    vec3 p = uCamPos + dir*((float(i)+jitter)*stepLen);
    // ground haze is denser low down and drifts
    float dens = uFogDensity*(0.30 + 1.15*exp(-max(p.y,0.0)*0.30));
    // One octave, not four: this runs at every step of the march, so it was
    // costing ~750 hash evaluations per pixel to jitter a density that only
    // needs to look uneven.
    dens *= 0.55 + 0.9*noise3(p*0.12 + vec3(uTime*0.06,0.0,uTime*0.03));
    if(dens < 0.0005) continue;

    acc += shaftCol*shadowAt(p)*phase*dens*stepLen*SCATTER;

    // Only the nearest few lights scatter (lights arrive sorted by distance).
    // This inner loop is the most expensive thing in the frame — every lane
    // walks it regardless of the early-out — so it stays short.
    for(int l=0;l<4;l++){
      if(l>=uNumLights) break;
      vec3 dl = uLightPos[l].xyz - p;
      float d2 = dot(dl,dl);
      float r = uLightPos[l].w;
      if(d2 > r*r) continue;
      float att = SAT(1.0 - d2/(r*r));
      att *= att/(1.0+d2);
      acc += uLightColor[l].rgb*uLightColor[l].a*att*dens*stepLen*0.035;
    }
  }
  oC = vec4(acc, 1.0);
}`;

// ---------------------------------------------------------------------------
// Deferred lighting
// ---------------------------------------------------------------------------
export const LIGHT_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out vec4 oC;

uniform sampler2D uAlbedo, uNormalTex, uEmissive, uDepth, uAO, uShadow, uVolume;
uniform mat4 uInvViewProj, uShadowMat;
uniform vec3 uCamPos, uSunDir, uSunColor;
uniform vec2 uRes;
uniform float uTime, uShadowTexel, uFogDensity;
uniform int uNumLights;
uniform vec4 uLightPos[24];
uniform vec4 uLightColor[24];

vec3 worldFromDepth(vec2 uv, float d){
  vec4 c = uInvViewProj*vec4(uv*2.0-1.0, d*2.0-1.0, 1.0);
  return c.xyz/c.w;
}

const vec2 POISSON[12] = vec2[12](
  vec2(-0.326,-0.406), vec2(-0.840,-0.074), vec2(-0.696, 0.457), vec2(-0.203, 0.621),
  vec2( 0.962,-0.195), vec2( 0.473,-0.480), vec2( 0.519, 0.767), vec2( 0.185,-0.893),
  vec2( 0.507, 0.064), vec2( 0.896, 0.412), vec2(-0.322,-0.933), vec2(-0.792,-0.598));

float sunShadow(vec3 p, vec3 N){
  // A grazing sun makes acne far worse, so the normal offset scales with how
  // edge-on the surface is to the light.
  float NoL = SAT(dot(N, uSunDir));
  vec3 off = N*(0.055 + 0.30*(1.0-NoL)) + uSunDir*0.05;
  vec4 sc = uShadowMat*vec4(p+off,1.0);
  vec3 s = sc.xyz/sc.w*0.5+0.5;
  if(s.x<0.001||s.x>0.999||s.y<0.001||s.y>0.999||s.z>1.0) return 1.0;
  float bias = 0.0009 + 0.0022*(1.0-NoL);
  float ang = ign(gl_FragCoord.xy)*2.0*PI;
  float ca=cos(ang), sa=sin(ang);
  mat2 rot = mat2(ca,-sa,sa,ca);
  float sum = 0.0;
  for(int i=0;i<12;i++){
    vec2 o = rot*POISSON[i]*uShadowTexel*1.6;
    sum += texture(uShadow, s.xy+o).r < s.z-bias ? 0.0 : 1.0;
  }
  return sum/12.0;
}

void main(){
  float depth = texture(uDepth, vUV).r;
  vec4 alb = texture(uAlbedo, vUV);
  vec3 wp = worldFromDepth(vUV, depth);
  vec3 V = normalize(uCamPos-wp);
  vec3 vol = texture(uVolume, vUV).rgb;

  if(depth >= 1.0){
    vec3 sky = skyColor(-V, uSunDir, uSunColor);
    oC = vec4(sky+vol, 1.0);
    return;
  }

  vec4 nrm = texture(uNormalTex, vUV);
  vec3 N = normalize(nrm.xyz);
  float rough = max(alb.a, 0.03);
  float metal = nrm.a;
  vec3 albedo = alb.rgb;
  float ao = texture(uAO, vUV).r;
  vec4 em = texture(uEmissive, vUV);
  float translucency = em.a;

  vec3 col = vec3(0.0);

  // key light: the low sun
  float sh = sunShadow(wp, N);
  col += shadeDirect(N,V,uSunDir,albedo,rough,metal,uSunColor)*sh;

  // Thin surfaces (leaves) scatter light straight through. With the sun this
  // low that turns every canopy edge-on to it into a warm lantern.
  if(translucency > 0.001){
    float back = pow(SAT(dot(-N, uSunDir)*0.55+0.45), 2.6);
    float wrapped = SAT(dot(N, uSunDir)*0.5+0.5);
    vec3 sss = albedo*vec3(1.15,0.86,0.42);
    col += sss*uSunColor*(back*0.42 + wrapped*0.16)*translucency*mix(0.35,1.0,sh);
  }

  // punctual lights
  for(int i=0;i<24;i++){
    if(i>=uNumLights) break;
    vec3 dl = uLightPos[i].xyz-wp;
    float d2 = dot(dl,dl);
    float r = uLightPos[i].w;
    if(d2 > r*r) continue;
    float dist = sqrt(d2);
    vec3 L = dl/max(dist,1e-4);
    float att = SAT(1.0-d2/(r*r)); att*=att;
    att /= (1.0+d2*0.35);
    col += shadeDirect(N,V,L,albedo,rough,metal,uLightColor[i].rgb*uLightColor[i].a)*att;
  }

  // Ambient. The whole dusk read depends on light and shadow being different
  // COLOURS, not just different brightnesses: the key is amber, and everything
  // it fails to reach falls back to the blue sky dome with only a thin warm
  // bounce off the lit ground. A warm ambient (which is what this used to have)
  // collapses that separation and the frame goes monochrome orange.
  vec3 skyUp = skyBase(vec3(0,1,0), uSunDir, uSunColor) + vec3(0.014,0.021,0.042);
  vec3 skyHz = skyBase(normalize(vec3(uSunDir.x,0.08,uSunDir.z)), uSunDir, uSunColor);
  vec3 bounce = vec3(0.040,0.029,0.020) + skyHz*0.055;
  vec3 irr = mix(bounce, skyUp, N.y*0.5+0.5);
  // narrow warm rim, only on faces actually turned toward the sun's azimuth
  float az = SAT(dot(N, normalize(vec3(uSunDir.x,0.0,uSunDir.z)))*0.5+0.5);
  irr += skyHz*0.11*az*az;
  col += albedo*irr*(1.0-metal)*1.85*ao;

  vec3 R = reflect(-V,N);
  vec3 env = skyBase(normalize(mix(R,N,rough*rough)), uSunDir, uSunColor);
  vec3 f0 = mix(vec3(0.04), albedo, metal);
  float NoV = SAT(dot(N,V));
  vec3 Fenv = f0 + (max(vec3(1.0-rough),f0)-f0)*pow(1.0-NoV,5.0);
  col += env*Fenv*(1.0-rough*0.85)*ao*1.00;

  col += em.rgb;

  // Exponential height fog. The extinction coefficient is the whole ballgame
  // here: the map is 156 m across, so anything much above ~0.008/m turns the
  // mid-ground into a flat wall of inscatter and the compound stops reading as
  // depth at all. Inscatter is the sky itself (which is what fog actually
  // scatters) rather than a hand-picked orange.
  float dist = length(wp-uCamPos);
  float hf = exp(-max(wp.y,0.0)*0.055);
  float fogAmt = 1.0 - exp(-dist*uFogDensity*hf);
  // Base rather than full sky: fog inscatter is a broad term, and sampling the
  // cloud field per pixel made the haze shimmer against the geometry behind it.
  vec3 fogCol = skyBase(-V, uSunDir, uSunColor)*0.90;
  // a little extra forward scatter looking into the sun, kept tight
  float sunAmt = pow(SAT(dot(-V, uSunDir)), 8.0);
  fogCol += vec3(0.30,0.17,0.08)*sunAmt;
  col = mix(col, fogCol, SAT(fogAmt));

  col += vol;

  oC = vec4(col, 1.0);
}`;

// ---------------------------------------------------------------------------
// Screen-space reflections
// ---------------------------------------------------------------------------
export const SSR_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out vec4 oC;

uniform sampler2D uColor, uDepth, uNormalTex, uAlbedo;
uniform mat4 uProj, uView, uInvProj;
uniform vec2 uRes;
uniform float uTime;

vec3 viewPos(vec2 uv, float d){
  vec4 c = uInvProj*vec4(uv*2.0-1.0, d*2.0-1.0, 1.0);
  return c.xyz/c.w;
}

void main(){
  vec3 base = texture(uColor, vUV).rgb;
  float depth = texture(uDepth, vUV).r;
  vec4 alb = texture(uAlbedo, vUV);
  float rough = alb.a;
  if(depth >= 1.0 || rough > 0.45){ oC = vec4(base,1.0); return; }

  vec3 P = viewPos(vUV, depth);
  vec3 N = normalize(mat3(uView)*normalize(texture(uNormalTex, vUV).xyz));
  vec3 V = normalize(P);
  vec3 R = reflect(V,N);
  if(R.z > 0.0 && P.z+R.z*0.1 > -0.05){ oC = vec4(base,1.0); return; }

  float jitter = ign(vUV*uRes + uTime*7.0);
  vec3 hitColor = vec3(0.0);
  float hit = 0.0;
  float stepSize = 0.28;
  vec3 pos = P + N*0.04;

  for(int i=0;i<38;i++){
    pos += R*stepSize*(1.0 + float(i)*0.09);
    if(i==0) pos += R*stepSize*jitter;
    vec4 clip = uProj*vec4(pos,1.0);
    if(clip.w <= 0.0) break;
    vec2 uv = clip.xy/clip.w*0.5+0.5;
    if(uv.x<0.0||uv.x>1.0||uv.y<0.0||uv.y>1.0) break;
    float sd = texture(uDepth, uv).r;
    if(sd >= 1.0) continue;
    vec3 sp = viewPos(uv, sd);
    float diff = sp.z - pos.z;
    if(diff > 0.0 && diff < stepSize*3.5 + 0.3){
      // refine with a short binary search for a crisper contact
      vec3 a = pos - R*stepSize, b = pos;
      for(int k=0;k<5;k++){
        vec3 m = (a+b)*0.5;
        vec4 mc = uProj*vec4(m,1.0);
        vec2 muv = mc.xy/mc.w*0.5+0.5;
        vec3 msp = viewPos(muv, texture(uDepth,muv).r);
        if(msp.z - m.z > 0.0) b = m; else a = m;
      }
      vec4 fc = uProj*vec4(b,1.0);
      vec2 fuv = fc.xy/fc.w*0.5+0.5;
      hitColor = texture(uColor, fuv).rgb;
      // fade at screen borders and against grazing/backward rays
      vec2 e = smoothstep(vec2(0.0), vec2(0.16), fuv)*smoothstep(vec2(0.0), vec2(0.16), 1.0-fuv);
      hit = e.x*e.y;
      break;
    }
  }

  float NoV = SAT(dot(N,-V));
  vec3 f0 = mix(vec3(0.04), alb.rgb, texture(uNormalTex,vUV).a);
  vec3 F = F_Schlick(f0, NoV);
  float strength = hit*(1.0-smoothstep(0.12,0.45,rough));
  oC = vec4(base + hitColor*F*strength*1.15, 1.0);
}`;

// ---------------------------------------------------------------------------
// Forward additive/blended layer (particles, tracers, flashes, decals)
// ---------------------------------------------------------------------------
export const SPRITE_VS = `#version 300 es
precision highp float;
layout(location=0) in vec3 aPos;
layout(location=1) in vec2 aUV;
layout(location=2) in vec4 aColor;
layout(location=3) in float aShape;
uniform mat4 uViewProj;
out vec2 vUV;
out vec4 vColor;
flat out int vShape;
void main(){
  vUV = aUV; vColor = aColor; vShape = int(aShape+0.5);
  gl_Position = uViewProj*vec4(aPos,1.0);
}`;

export const SPRITE_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV; in vec4 vColor; flat in int vShape;
out vec4 oC;
uniform sampler2D uDepth;
uniform vec2 uRes;
uniform mat4 uInvProj;

float linearZ(float d){
  vec4 c = uInvProj*vec4(0.0,0.0,d*2.0-1.0,1.0);
  return -c.z/c.w;
}

void main(){
  vec2 p = vUV*2.0-1.0;
  float r = length(p);
  float a;
  if(vShape==1){          // hard spark
    a = pow(SAT(1.0-r), 2.5);
  } else if(vShape==2){   // muzzle flash star
    float star = pow(SAT(1.0-abs(p.x)), 6.0)*0.55 + pow(SAT(1.0-abs(p.y)), 6.0)*0.35;
    a = pow(SAT(1.0-r), 2.0) + star*SAT(1.0-r*0.7);
  } else if(vShape==3){   // smoke
    float n = fbm(vec3(vUV*4.0, vColor.a*3.0));
    a = SAT(1.0-r)*SAT(1.0-r)*(0.45+0.75*n);
  } else if(vShape==4){   // beam / tracer: soft along U, sharp across V
    a = pow(SAT(1.0-abs(p.x)), 2.0)*SAT(1.0-pow(abs(p.y),4.0));
  } else {
    a = pow(SAT(1.0-r), 1.6);
  }
  if(a <= 0.003) discard;

  // soft depth fade so sprites don't slice through geometry
  vec2 suv = gl_FragCoord.xy/uRes;
  float sceneZ = linearZ(texture(uDepth,suv).r);
  float myZ = linearZ(gl_FragCoord.z);
  a *= SAT((sceneZ-myZ)*3.0);

  oC = vec4(vColor.rgb*a*vColor.a, a*vColor.a);
}`;

export const DECAL_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV; in vec4 vColor; flat in int vShape;
out vec4 oC;
void main(){
  vec2 p = vUV*2.0-1.0;
  float r = length(p);
  float n = fbm(vec3(vUV*9.0, vColor.r*17.0));
  float hole = SAT(1.0-smoothstep(0.15,0.42+n*0.16, r));
  float ring = SAT(1.0-smoothstep(0.30,0.95, r))*(0.35+0.5*n);
  float a = SAT(hole + ring*0.55)*vColor.a;
  if(a <= 0.004) discard;
  vec3 c = mix(vec3(0.14,0.12,0.11), vec3(0.02), hole);
  oC = vec4(c, a);
}`;

// ---------------------------------------------------------------------------
// Bloom (progressive down/upsample, COD-style)
// ---------------------------------------------------------------------------
export const BRIGHT_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex;
uniform float uThreshold, uSoft;
void main(){
  vec3 c = texture(uTex,vUV).rgb;
  float br = max(c.r,max(c.g,c.b));
  float knee = uThreshold*uSoft;
  float soft = clamp(br-uThreshold+knee, 0.0, 2.0*knee);
  soft = soft*soft/(4.0*knee+1e-5);
  float w = max(soft, br-uThreshold)/max(br,1e-5);
  oC = vec4(c*w, 1.0);
}`;

export const DOWN_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex;
uniform vec2 uTexel;
void main(){
  vec3 a = texture(uTex, vUV+uTexel*vec2(-1,-1)).rgb;
  vec3 b = texture(uTex, vUV+uTexel*vec2( 1,-1)).rgb;
  vec3 c = texture(uTex, vUV+uTexel*vec2(-1, 1)).rgb;
  vec3 d = texture(uTex, vUV+uTexel*vec2( 1, 1)).rgb;
  vec3 e = texture(uTex, vUV).rgb;
  oC = vec4((a+b+c+d)*0.125 + e*0.5, 1.0);
}`;

// The upsample BLENDS the coarser level into the finer one rather than adding
// it. Adding meant the chain accumulated all six mips — each roughly the
// magnitude of the bright pass — so the output was ~6x the thresholded image
// before uBloomAmount was even applied, and no threshold setting could rescue
// it. With a mix the weights fall 0.45 / 0.25 / 0.14 / ... and sum to 1, so the
// result stays energy-matched to the bright pass and still keeps a wide tail.
export const UP_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex, uPrev;
uniform vec2 uTexel;
uniform float uRadius, uBlend;
void main(){
  vec2 t = uTexel*uRadius;
  vec3 s = texture(uTex, vUV+vec2(-t.x, 0)).rgb*2.0;
  s += texture(uTex, vUV+vec2( t.x, 0)).rgb*2.0;
  s += texture(uTex, vUV+vec2( 0,-t.y)).rgb*2.0;
  s += texture(uTex, vUV+vec2( 0, t.y)).rgb*2.0;
  s += texture(uTex, vUV+vec2(-t.x,-t.y)).rgb;
  s += texture(uTex, vUV+vec2( t.x,-t.y)).rgb;
  s += texture(uTex, vUV+vec2(-t.x, t.y)).rgb;
  s += texture(uTex, vUV+vec2( t.x, t.y)).rgb;
  s += texture(uTex, vUV).rgb*4.0;
  oC = vec4(mix(texture(uPrev,vUV).rgb, s/16.0, uBlend), 1.0);
}`;

// ---------------------------------------------------------------------------
// Motion blur
// ---------------------------------------------------------------------------
export const MOTION_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex, uVelocity;
uniform vec2 uRes;
uniform float uScale;
void main(){
  vec2 v = texture(uVelocity, vUV).rg*uScale;
  float mag = length(v*uRes);
  if(mag < 1.0){ oC = texture(uTex,vUV); return; }
  v = v*min(1.0, 14.0/max(mag,1.0));
  const int TAPS = 9;
  float j = ign(vUV*uRes)-0.5;
  vec3 sum = vec3(0.0);
  for(int i=0;i<TAPS;i++){
    float t = (float(i)+j)/float(TAPS-1)-0.5;
    sum += texture(uTex, vUV + v*t).rgb;
  }
  oC = vec4(sum/float(TAPS), 1.0);
}`;

// ---------------------------------------------------------------------------
// Composite: exposure, ACES, grain, CA, vignette, damage
// ---------------------------------------------------------------------------
export const COMPOSITE_FS = `#version 300 es
precision highp float;
${COMMON}
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex, uBloom, uDepth;
uniform vec2 uRes, uNearFar;
uniform float uExposure, uTime, uBloomAmount, uDamage, uHitFlash, uAberration, uGrain, uFlashbang;

vec3 aces(vec3 x){
  const mat3 IN = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777);
  const mat3 OUT = mat3(1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602);
  vec3 v = IN*x;
  vec3 a = v*(v+0.0245786)-0.000090537;
  vec3 b = v*(0.983729*v+0.4329510)+0.238081;
  return SAT(OUT*(a/b));
}

// ACES hands back LINEAR display values. They have to be encoded before they
// go into an 8-bit buffer the compositor will read as sRGB — without this the
// midtones are crushed by roughly a 2.2 gamma, which is what forced the sun and
// ambient in here to be cranked far past the point where highlights survive.
vec3 encodeSRGB(vec3 c){
  c = max(c, vec3(0.0));
  return mix(c*12.92, 1.055*pow(c, vec3(1.0/2.4))-0.055, step(vec3(0.0031308), c));
}

float linearZ(float d){
  float n = uNearFar.x, f = uNearFar.y;
  return 2.0*n*f/(f+n-(d*2.0-1.0)*(f-n));
}

void main(){
  vec2 uv = vUV;

  // Heat haze: a sub-pixel vertical shimmer, masked to the mid/far ground so
  // near geometry and the sky both stay rock steady.
  float z = linearZ(texture(uDepth, uv).r);
  float haze = SAT((z-28.0)/70.0)*SAT(1.0-z/240.0);
  uv += vec2(sin(uv.y*150.0 + uTime*2.1)*0.6, sin(uv.x*127.0 - uTime*1.6))*haze*0.0011;

  vec2 c = uv-0.5;
  float r2 = dot(c,c);

  // barrel-ish chromatic aberration, stronger toward the edges
  float ca = uAberration*(0.0016+r2*0.010);
  vec3 col;
  col.r = texture(uTex, uv - c*ca).r;
  col.g = texture(uTex, uv).g;
  col.b = texture(uTex, uv + c*ca).b;

  col += texture(uBloom, uv).rgb*uBloomAmount;
  col *= uExposure;

  // lens dirt-ish streak on bright frames
  col += vec3(0.9,0.75,0.6)*uFlashbang;

  col = encodeSRGB(aces(col));

  // Dusk grade, in display space. The contrast curve runs on luma alone so
  // pushing it does not drag the hues around, and the split-tone is
  // multiplicative — the old additive shadow lift put a floor under every black
  // in the frame, which is most of why nothing had any bite.
  // The S-curve pivots at 0.45 rather than the usual 0.5. A dusk frame's whole
  // tonal mass sits below middle grey, so a 0.5-pivot curve does nothing but
  // crush it — the pivot has to sit near where the image actually lives.
  float lum = dot(col, vec3(0.2126,0.7152,0.0722));
  float t = SAT(lum/0.90);
  float sc = 0.90*mix(t, t*t*(3.0-2.0*t), 0.35);
  col *= sc/max(lum, 1e-4);
  col *= mix(vec3(0.80,0.90,1.12), vec3(1.07,1.00,0.93), SAT(lum*1.45));
  float l2 = dot(col, vec3(0.2126,0.7152,0.0722));
  col = mix(vec3(l2), col, 1.08);
  // film bleaches the very top end rather than clipping it to a hue
  col = mix(col, vec3(l2), SAT((l2-0.72)*2.2)*0.35);
  col = SAT(col);

  // filmic grain that respects luma
  float g = (hash12(uv*uRes + fract(uTime)*443.7)-0.5);
  col += g*uGrain*(0.35+0.9*(1.0-SAT(dot(col,vec3(0.33)))));

  // vignette
  col *= 1.0 - SAT(r2*1.15)*0.34;

  // damage state: desaturate + red pulse at the edges
  if(uDamage > 0.001){
    float lum = dot(col, vec3(0.299,0.587,0.114));
    col = mix(col, vec3(lum), uDamage*0.55);
    float edge = SAT(r2*3.0-0.15);
    col = mix(col, vec3(0.55,0.03,0.02), edge*uDamage*0.85);
  }
  col += vec3(0.60,0.06,0.04)*uHitFlash*(0.18+SAT(r2*2.6));

  // Ordered dither at the quantisation step. With the shadows finally sitting
  // in the readable part of the curve, the wide smooth sky gradient banded
  // visibly in 8 bits; this costs nothing and removes it.
  col += (ign(gl_FragCoord.xy)-0.5)/255.0;

  oC = vec4(col, 1.0);
}`;

export const FXAA_FS = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 oC;
uniform sampler2D uTex;
uniform vec2 uRes;

float luma(vec3 c){ return dot(c, vec3(0.299,0.587,0.114)); }

void main(){
  vec2 px = 1.0/uRes;
  vec3 rgbM = texture(uTex, vUV).rgb;
  float lM = luma(rgbM);
  float lNW = luma(texture(uTex, vUV+vec2(-1,-1)*px).rgb);
  float lNE = luma(texture(uTex, vUV+vec2( 1,-1)*px).rgb);
  float lSW = luma(texture(uTex, vUV+vec2(-1, 1)*px).rgb);
  float lSE = luma(texture(uTex, vUV+vec2( 1, 1)*px).rgb);
  float lMin = min(lM, min(min(lNW,lNE), min(lSW,lSE)));
  float lMax = max(lM, max(max(lNW,lNE), max(lSW,lSE)));
  if(lMax-lMin < max(0.035, lMax*0.115)){ oC = vec4(rgbM,1.0); return; }

  vec2 dir = vec2(-((lNW+lNE)-(lSW+lSE)), ((lNW+lSW)-(lNE+lSE)));
  float scale = 1.0/(min(abs(dir.x),abs(dir.y)) + max((lNW+lNE+lSW+lSE)*0.03125, 0.0078));
  dir = clamp(dir*scale, -8.0, 8.0)*px;

  vec3 a = 0.5*(texture(uTex, vUV+dir*(1.0/3.0-0.5)).rgb + texture(uTex, vUV+dir*(2.0/3.0-0.5)).rgb);
  vec3 b = a*0.5 + 0.25*(texture(uTex, vUV-dir*0.5).rgb + texture(uTex, vUV+dir*0.5).rgb);
  float lB = luma(b);
  oC = vec4((lB < lMin || lB > lMax) ? a : b, 1.0);
}`;
