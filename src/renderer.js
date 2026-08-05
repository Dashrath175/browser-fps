// Render graph:
//   shadow -> G-buffer -> SSAO -> volumetrics -> deferred lighting -> SSR
//   -> forward decals/sprites -> bloom -> motion blur -> tonemap -> FXAA
import { gl, Program, Target, Stream, bindScreen, makeTex, contextLost } from './gl.js';
import * as S from './shaders.js';
import * as M from './math.js';

const MAX_LIGHTS = 24;
const SHADOW_SIZE = 2048;
// The sun sits low at dusk, so shadows are long and the ortho box has to be
// wide enough to still contain them near the edges of the covered area.
const SHADOW_EXTENT = 62;

// Picks a starting quality tier from the reported GPU. adapt() still walks the
// render scale up or down from here, but a software rasteriser or a low-end
// integrated part cannot afford SSR and a volumetric march at all, and starting
// them enabled means the first few seconds are a slideshow before the adaptive
// scaler catches up.
function guessQuality() {
  let name = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
  } catch { /* renderer string is optional; fall through to the safe default */ }

  // No hardware behind the context at all.
  if (/SwiftShader|llvmpipe|Software|Microsoft Basic/i.test(name)) {
    return { scale: 0.55, ssao: false, ssr: false, volumetrics: false, motionBlur: false, shadows: true };
  }
  // Older integrated parts: keep AO and shadows, drop the two screen-space
  // passes that scale worst with fill rate.
  if (/Intel.*(HD|UHD) Graphics|Mali-[GT]|Adreno \(TM\) [45]/i.test(name)) {
    return { scale: 0.62, ssao: true, ssr: false, volumetrics: false, motionBlur: false, shadows: true };
  }
  // Modern integrated (Iris Xe, Apple, recent Adreno): everything on, lower res.
  if (/Intel|Iris|Mali|Adreno|Apple GPU/i.test(name)) {
    return { scale: 0.72, ssao: true, ssr: false, volumetrics: true, motionBlur: true, shadows: true };
  }
  return { scale: 0.85, ssao: true, ssr: true, volumetrics: true, motionBlur: true, shadows: true };
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    // Start conservative on integrated GPUs; adapt() walks the scale back up.
    this.quality = guessQuality();

    this.view = M.mat4();
    this.proj = M.mat4();
    this.viewProj = M.mat4();
    this.prevViewProj = M.mat4();
    this.invViewProj = M.mat4();
    this.invProj = M.mat4();
    this.shadowMat = M.mat4();
    this._m = M.mat4();
    this._n = M.mat4();

    this.lightPos = new Float32Array(MAX_LIGHTS * 4);
    this.lightColor = new Float32Array(MAX_LIGHTS * 4);
    this.numLights = 0;

    // Dusk key light: ~17 degrees above the horizon in the west, so shadows
    // rake across the map and every vertical surface gets a warm edge.
    // Radiance is roughly 40% of what it was: the pipeline now encodes to sRGB
    // on the way out, so it no longer needs to overdrive the key just to get
    // midtones onto the screen.
    this.sunDir = M.norm3(M.v3(), M.v3(-0.78, 0.30, -0.55));
    this.sunColor = M.v3(3.90, 2.42, 1.38);
    this.fogDensity = 0.0072;
    this.exposure = 1.45;
    this.bloomAmount = 0.075;
    this.damage = 0;
    this.hitFlash = 0;
    this.flashbang = 0;
    this.grain = 0.055;
    this.aberration = 1.0;
    this.motionScale = 1.0;

    this.createGPUResources();
  }

  // Everything here is a handle owned by the GL context, so all of it has to be
  // recreated from scratch when the context is lost and restored.
  createGPUResources() {
    this.progGeom = new Program(S.GEOM_VS, S.GEOM_FS, 'geom');
    this.progShadow = new Program(S.SHADOW_VS, S.SHADOW_FS, 'shadow');
    this.progSSAO = new Program(S.FS_QUAD_VS, S.SSAO_FS, 'ssao');
    this.progBlur = new Program(S.FS_QUAD_VS, S.BLUR_FS, 'blur');
    this.progVolume = new Program(S.FS_QUAD_VS, S.VOLUME_FS, 'volume');
    this.progLight = new Program(S.FS_QUAD_VS, S.LIGHT_FS, 'light');
    this.progSSR = new Program(S.FS_QUAD_VS, S.SSR_FS, 'ssr');
    this.progSprite = new Program(S.SPRITE_VS, S.SPRITE_FS, 'sprite');
    this.progDecal = new Program(S.SPRITE_VS, S.DECAL_FS, 'decal');
    this.progBright = new Program(S.FS_QUAD_VS, S.BRIGHT_FS, 'bright');
    this.progDown = new Program(S.FS_QUAD_VS, S.DOWN_FS, 'down');
    this.progUp = new Program(S.FS_QUAD_VS, S.UP_FS, 'up');
    this.progMotion = new Program(S.FS_QUAD_VS, S.MOTION_FS, 'motion');
    this.progComposite = new Program(S.FS_QUAD_VS, S.COMPOSITE_FS, 'composite');
    this.progFXAA = new Program(S.FS_QUAD_VS, S.FXAA_FS, 'fxaa');
    // Built up front rather than on first use: creating a program mid-render
    // is a stall, and it put shader compilation on the one code path that has
    // to stay safe when the context is in a bad state.
    this.progUpBlit = new Program(S.FS_QUAD_VS, `#version 300 es
precision highp float;
in vec2 vUV; out vec4 oC; uniform sampler2D uTex;
void main(){ oC = texture(uTex, vUV); }`, 'blit');

    // Every program above is now in flight on the driver's threads rather than
    // compiled; this is the list the loader walks to find out when they land.
    this.programs = [
      this.progGeom, this.progShadow, this.progSSAO, this.progBlur, this.progVolume,
      this.progLight, this.progSSR, this.progSprite, this.progDecal, this.progBright,
      this.progDown, this.progUp, this.progMotion, this.progComposite, this.progFXAA,
      this.progUpBlit,
    ];

    this.emptyVAO = gl.createVertexArray();

    // sprite streams: pos(3) uv(2) color(4) shape(1)
    this.additive = new Stream(10, [3, 2, 4, 1], 6 * 3000);
    this.decals = new Stream(10, [3, 2, 4, 1], 6 * 900);

    // Depth only. Nothing samples a colour attachment here — the shadow lookups
    // all read `.depth` — so the R8 buffer this used to carry was 4 MB of VRAM
    // and a full-target colour write per frame for nothing.
    this.shadowTarget = new Target(SHADOW_SIZE, SHADOW_SIZE, [], 'texture');

    // Dropping the old handles forces resize() to allocate a fresh set rather
    // than call resize() on Targets belonging to a dead context.
    this.gbuffer = null;
    this.historyValid = false;
    this.width = 1; this.height = 1;
    this.resize();
  }

  resize() {
    if (contextLost()) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let cw = Math.max(320, Math.floor(this.canvas.clientWidth * dpr));
    let ch = Math.max(240, Math.floor(this.canvas.clientHeight * dpr));

    // This pipeline keeps ~20 full-screen render targets alive, most of them
    // RGBA16F, so drawing-buffer area translates almost directly into VRAM
    // (roughly 80 bytes per pixel). A 4K or HiDPI window at dpr 2 asks for
    // over half a gigabyte, which is what gets the context evicted on laptop
    // and integrated GPUs. Cap the area instead of trusting the display.
    const MAX_PIXELS = 2560 * 1440;
    if (cw * ch > MAX_PIXELS) {
      const k = Math.sqrt(MAX_PIXELS / (cw * ch));
      cw = Math.max(320, Math.floor(cw * k));
      ch = Math.max(240, Math.floor(ch * k));
    }
    this.canvas.width = cw;
    this.canvas.height = ch;
    const w = Math.max(320, Math.floor(cw * this.quality.scale));
    const h = Math.max(240, Math.floor(ch * this.quality.scale));
    if (w === this.width && h === this.height && this.gbuffer) return;
    this.width = w; this.height = h;
    const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);

    const F16 = (n = 4) => ({
      internalFormat: n === 2 ? gl.RG16F : gl.RGBA16F,
      format: n === 2 ? gl.RG : gl.RGBA,
      type: gl.HALF_FLOAT, filter: gl.LINEAR,
    });

    if (!this.gbuffer) {
      this.gbuffer = new Target(w, h, [
        { internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR },
        F16(4), F16(4), F16(2),
      ], 'texture');
      // Passes that render into a target holding the G-buffer depth cannot
      // sample that same texture, so they read this copy instead.
      this.depthCopy = new Target(w, h, [{ internalFormat: gl.R32F, format: gl.RED, type: gl.FLOAT, filter: gl.NEAREST }]);
      this.hdr = new Target(w, h, [F16(4)]);
      this.hdr2 = new Target(w, h, [F16(4)]);
      this.hdr3 = new Target(w, h, [F16(4)]);
      this.ldr = new Target(w, h, [{ internalFormat: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE, filter: gl.LINEAR }]);
      this.aoA = new Target(hw, hh, [{ internalFormat: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, filter: gl.LINEAR }]);
      this.aoB = new Target(hw, hh, [{ internalFormat: gl.R16F, format: gl.RED, type: gl.HALF_FLOAT, filter: gl.LINEAR }]);
      this.volume = new Target(hw, hh, [F16(4)]);
      this.bloom = [];
      for (let i = 0; i < 6; i++) {
        this.bloom.push(new Target(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)), [F16(4)]));
      }
      this.bloomUp = [];
      for (let i = 0; i < 6; i++) {
        this.bloomUp.push(new Target(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)), [F16(4)]));
      }
      this.white = makeTex(1, 1, gl.R16F, gl.RED, gl.HALF_FLOAT, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, this.white);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 1, 1, 0, gl.RED, gl.FLOAT, new Float32Array([1]));
      this.black = makeTex(1, 1, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, this.black);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array([0, 0, 0, 1]));
    } else {
      this.hdr2.sharedDepth = null;   // stale handle; re-shared below
      this.gbuffer.resize(w, h);
      this.depthCopy.resize(w, h);
      this.hdr.resize(w, h); this.hdr2.resize(w, h); this.hdr3.resize(w, h); this.ldr.resize(w, h);
      this.aoA.resize(hw, hh); this.aoB.resize(hw, hh); this.volume.resize(hw, hh);
      for (let i = 0; i < 6; i++) {
        this.bloom[i].resize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)));
        this.bloomUp[i].resize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1)));
      }
    }
    this.hdr2.shareDepth(this.gbuffer.depth);
  }

  // True once every program has been linked and validated. Called from the
  // loader once a frame: it returns as soon as one program is still compiling,
  // so the wait costs nothing and the shaders come up alongside the level build
  // rather than after it. Throws on a genuine shader error, same as before.
  linkPrograms() {
    for (const p of this.programs) {
      if (p.linked) continue;
      if (!p.ready()) return false;
      p.link();
    }
    return true;
  }

  fsQuad() {
    gl.bindVertexArray(this.emptyVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  setCamera(pos, view, fov, aspect, near, far) {
    this.camPos = pos;
    this.near = near; this.far = far;
    this.view.set(view);
    M.perspective(this.proj, fov, aspect, near, far);
    this.prevViewProj.set(this.viewProj);
    M.mul(this.viewProj, this.proj, this.view);
    if (!this.historyValid) { this.prevViewProj.set(this.viewProj); this.historyValid = true; }
    M.invert(this.invViewProj, this.viewProj);
    M.invert(this.invProj, this.proj);
  }

  // Drops motion-blur history so teleports/respawns don't smear the frame.
  resetHistory() { this.historyValid = false; }

  updateLights(list, camPos) {
    const scored = [];
    for (const l of list) {
      const d = M.dist3(l.pos, camPos) - (l.radius || 10);
      scored.push({ l, d });
    }
    scored.sort((a, b) => a.d - b.d);
    const n = Math.min(MAX_LIGHTS, scored.length);
    for (let i = 0; i < n; i++) {
      const l = scored[i].l;
      this.lightPos[i * 4] = l.pos[0];
      this.lightPos[i * 4 + 1] = l.pos[1];
      this.lightPos[i * 4 + 2] = l.pos[2];
      this.lightPos[i * 4 + 3] = l.radius;
      this.lightColor[i * 4] = l.color[0];
      this.lightColor[i * 4 + 1] = l.color[1];
      this.lightColor[i * 4 + 2] = l.color[2];
      this.lightColor[i * 4 + 3] = l.intensity;
    }
    this.numLights = n;
  }

  computeShadowMatrix(center) {
    const S_EXT = SHADOW_EXTENT;
    const texelWorld = (S_EXT * 2) / SHADOW_SIZE;
    const cx = Math.round(center[0] / texelWorld) * texelWorld;
    const cz = Math.round(center[2] / texelWorld) * texelWorld;
    // A low sun means the eye has to sit far back along the light direction or
    // tall casters fall outside the near plane.
    const D = 150;
    const eye = M.v3(cx + this.sunDir[0] * D, this.sunDir[1] * D, cz + this.sunDir[2] * D);
    const v = M.lookAt(M.mat4(), eye, M.v3(cx, 0, cz), M.v3(0, 1, 0));
    const p = M.ortho(M.mat4(), -S_EXT, S_EXT, -S_EXT, S_EXT, 1, D * 2.2);
    M.mul(this.shadowMat, p, v);
  }

  drawItems(prog, items, forShadow) {
    for (const it of items) {
      if (forShadow && it.shadow === false) continue;
      prog.m4('uModel', it.model);
      if (forShadow) prog.f('uSway', it.mat.sway ?? 0);
      if (!forShadow) {
        M.normalMatrix(this._n, it.model);
        prog.m4('uNormalMat', this._n);
        prog.m4('uPrevModel', it.prevModel || it.model);
        const m = it.mat;
        prog.v3('uAlbedo', m.albedo[0], m.albedo[1], m.albedo[2]);
        prog.v3('uEmissive', m.emissive[0], m.emissive[1], m.emissive[2]);
        prog.f('uRough', m.rough).f('uMetal', m.metal);
        prog.i('uMatType', m.type).f('uDetail', m.detail ?? 1);
        prog.f('uSway', m.sway ?? 0).i('uEdgeFade', m.edge ?? 0);
      }
      it.mesh.draw();
    }
  }

  render(scene, time, dt) {
    // Issuing a frame against a dead context throws deep inside a pass; the
    // loop is what decides to wait for the restore, so just do nothing here.
    if (contextLost() || !this.gbuffer) return;
    const { statics, dynamics, lights } = scene;
    const w = this.width, h = this.height;

    this.updateLights(lights, this.camPos);
    this.computeShadowMatrix(this.camPos);

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    // ---- shadow map -------------------------------------------------------
    this.shadowTarget.bind(false);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    if (this.quality.shadows) {
      const p = this.progShadow.use();
      p.m4('uViewProj', this.shadowMat).f('uTime', time);
      gl.cullFace(gl.FRONT);
      this.drawItems(p, statics, true);
      this.drawItems(p, dynamics, true);
      gl.cullFace(gl.BACK);
    }

    // ---- G-buffer ---------------------------------------------------------
    this.gbuffer.bind(false);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    {
      const p = this.progGeom.use();
      p.m4('uViewProj', this.viewProj);
      p.m4('uPrevViewProj', this.prevViewProj);
      p.f('uTime', time).f('uPrevTime', time - dt).v3('uCamPos', this.camPos);
      this.drawItems(p, statics, false);
      this.drawItems(p, dynamics, false);
    }

    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);

    // ---- depth copy (readable while the depth buffer stays attached) ------
    this.depthCopy.bind(false);
    this.blit(this.gbuffer.depth);

    // ---- SSAO -------------------------------------------------------------
    if (this.quality.ssao) {
      this.aoA.bind(false);
      {
        const p = this.progSSAO.use();
        p.tex('uDepth', this.gbuffer.depth).tex('uNormal', this.gbuffer.textures[1]);
        p.m4('uProj', this.proj).m4('uInvProj', this.invProj).m4('uView', this.view);
        p.v2('uRes', this.aoA.w, this.aoA.h).f('uRadius', 0.75).f('uTime', time);
        this.fsQuad();
      }
      for (const [src, dst, dx, dy] of [[this.aoA, this.aoB, 1, 0], [this.aoB, this.aoA, 0, 1]]) {
        dst.bind(false);
        const p = this.progBlur.use();
        p.tex('uTex', src.tex).tex('uDepth', this.gbuffer.depth);
        p.v2('uDir', dx / dst.w, dy / dst.h).f('uSharp', 900.0);
        this.fsQuad();
      }
    }

    // ---- volumetrics ------------------------------------------------------
    if (this.quality.volumetrics) {
      this.volume.bind(false);
      const p = this.progVolume.use();
      p.tex('uDepth', this.gbuffer.depth).tex('uShadow', this.shadowTarget.depth);
      p.m4('uInvViewProj', this.invViewProj).m4('uShadowMat', this.shadowMat);
      p.v3('uCamPos', this.camPos).v3('uSunDir', this.sunDir).v3('uSunColor', this.sunColor);
      p.v2('uRes', this.volume.w, this.volume.h).f('uTime', time).f('uFogDensity', this.fogDensity);
      p.i('uNumLights', this.numLights);
      p.v4v('uLightPos', this.lightPos).v4v('uLightColor', this.lightColor);
      this.fsQuad();
    }

    // ---- deferred lighting ------------------------------------------------
    this.hdr.bind(false);
    {
      const p = this.progLight.use();
      p.tex('uAlbedo', this.gbuffer.textures[0])
        .tex('uNormalTex', this.gbuffer.textures[1])
        .tex('uEmissive', this.gbuffer.textures[2])
        .tex('uDepth', this.gbuffer.depth)
        .tex('uAO', this.quality.ssao ? this.aoA.tex : this.white)
        .tex('uShadow', this.shadowTarget.depth)
        .tex('uVolume', this.quality.volumetrics ? this.volume.tex : this.black);
      p.m4('uInvViewProj', this.invViewProj).m4('uShadowMat', this.shadowMat);
      p.v3('uCamPos', this.camPos).v3('uSunDir', this.sunDir).v3('uSunColor', this.sunColor);
      p.v2('uRes', w, h).f('uTime', time).f('uShadowTexel', 1 / SHADOW_SIZE)
        .f('uFogDensity', this.fogDensity);
      p.i('uNumLights', this.numLights);
      p.v4v('uLightPos', this.lightPos).v4v('uLightColor', this.lightColor);
      this.fsQuad();
    }

    // ---- SSR --------------------------------------------------------------
    this.hdr2.bind(false);
    if (this.quality.ssr) {
      const p = this.progSSR.use();
      p.tex('uColor', this.hdr.tex).tex('uDepth', this.depthCopy.tex)
        .tex('uNormalTex', this.gbuffer.textures[1]).tex('uAlbedo', this.gbuffer.textures[0]);
      p.m4('uProj', this.proj).m4('uView', this.view).m4('uInvProj', this.invProj);
      p.v2('uRes', w, h).f('uTime', time);
      this.fsQuad();
    } else {
      this.blit(this.hdr.tex);
    }

    // ---- forward layer ----------------------------------------------------
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.disable(gl.CULL_FACE);

    if (this.decals.head > 0) {
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const p = this.progDecal.use();
      p.m4('uViewProj', this.viewProj);
      this.decals.flush();
    }
    if (this.additive.head > 0) {
      gl.blendFunc(gl.ONE, gl.ONE);
      const p = this.progSprite.use();
      p.m4('uViewProj', this.viewProj).m4('uInvProj', this.invProj);
      p.tex('uDepth', this.depthCopy.tex).v2('uRes', w, h);
      this.additive.flush();
    }
    this.additive.reset();
    this.decals.reset();

    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);

    // ---- bloom ------------------------------------------------------------
    this.bloom[0].bind(false);
    {
      const p = this.progBright.use();
      p.tex('uTex', this.hdr2.tex).f('uThreshold', 1.15).f('uSoft', 0.60);
      this.fsQuad();
    }
    for (let i = 1; i < this.bloom.length; i++) {
      this.bloom[i].bind(false);
      const p = this.progDown.use();
      p.tex('uTex', this.bloom[i - 1].tex);
      p.v2('uTexel', 1 / this.bloom[i - 1].w, 1 / this.bloom[i - 1].h);
      this.fsQuad();
    }
    const last = this.bloom.length - 1;
    this.bloomUp[last].bind(false);
    this.blit(this.bloom[last].tex);
    for (let i = last - 1; i >= 0; i--) {
      this.bloomUp[i].bind(false);
      const p = this.progUp.use();
      p.tex('uTex', this.bloomUp[i + 1].tex).tex('uPrev', this.bloom[i].tex);
      p.v2('uTexel', 1 / this.bloomUp[i + 1].w, 1 / this.bloomUp[i + 1].h)
        .f('uRadius', 1.0).f('uBlend', 0.55);
      this.fsQuad();
    }

    // ---- motion blur ------------------------------------------------------
    this.hdr3.bind(false);
    if (this.quality.motionBlur) {
      const p = this.progMotion.use();
      p.tex('uTex', this.hdr2.tex).tex('uVelocity', this.gbuffer.textures[3]);
      p.v2('uRes', w, h).f('uScale', this.motionScale);
      this.fsQuad();
    } else {
      this.blit(this.hdr2.tex);
    }

    // ---- tonemap + grade --------------------------------------------------
    this.ldr.bind(false);
    {
      const p = this.progComposite.use();
      p.tex('uTex', this.hdr3.tex).tex('uBloom', this.bloomUp[0].tex)
        .tex('uDepth', this.depthCopy.tex);
      p.v2('uNearFar', this.near, this.far);
      p.v2('uRes', w, h).f('uExposure', this.exposure).f('uTime', time)
        .f('uBloomAmount', this.bloomAmount).f('uDamage', this.damage)
        .f('uHitFlash', this.hitFlash).f('uAberration', this.aberration)
        .f('uGrain', this.grain).f('uFlashbang', this.flashbang);
      this.fsQuad();
    }

    // ---- FXAA to screen ---------------------------------------------------
    bindScreen(this.canvas.width, this.canvas.height);
    {
      const p = this.progFXAA.use();
      p.tex('uTex', this.ldr.tex).v2('uRes', w, h);
      this.fsQuad();
    }
  }

  blit(tex) {
    this.progUpBlit.use().tex('uTex', tex);
    this.fsQuad();
  }

  // --- sprite helpers (world-space billboards built on the CPU) ------------
  // Camera basis for billboarding, refreshed once per frame.
  setBillboardBasis(right, up) { this._right = right; this._up = up; }

  sprite(x, y, z, size, r, g, b, a, shape = 0) {
    const s = this.additive;
    if (s.full) return;
    const R = this._right, U = this._up;
    const rx = R[0] * size, ry = R[1] * size, rz = R[2] * size;
    const ux = U[0] * size, uy = U[1] * size, uz = U[2] * size;
    const c = [
      [x - rx - ux, y - ry - uy, z - rz - uz, 0, 0],
      [x + rx - ux, y + ry - uy, z + rz - uz, 1, 0],
      [x + rx + ux, y + ry + uy, z + rz + uz, 1, 1],
      [x - rx + ux, y - ry + uy, z - rz + uz, 0, 1],
    ];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      s.push(c[i][0], c[i][1], c[i][2], c[i][3], c[i][4], r, g, b, a, shape);
    }
  }

  // Camera-facing ribbon between two points (tracers, beams).
  beam(p0, p1, width, r, g, b, a, camPos, shape = 4) {
    const s = this.additive;
    if (s.full) return;
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const mx = (p0[0] + p1[0]) / 2 - camPos[0];
    const my = (p0[1] + p1[1]) / 2 - camPos[1];
    const mz = (p0[2] + p1[2]) / 2 - camPos[2];
    let sx = dy * mz - dz * my, sy = dz * mx - dx * mz, sz = dx * my - dy * mx;
    const l = Math.hypot(sx, sy, sz) || 1;
    sx = sx / l * width; sy = sy / l * width; sz = sz / l * width;
    const c = [
      [p0[0] - sx, p0[1] - sy, p0[2] - sz, 0, 0],
      [p1[0] - sx, p1[1] - sy, p1[2] - sz, 1, 0],
      [p1[0] + sx, p1[1] + sy, p1[2] + sz, 1, 1],
      [p0[0] + sx, p0[1] + sy, p0[2] + sz, 0, 1],
    ];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      s.push(c[i][0], c[i][1], c[i][2], c[i][3], c[i][4], r, g, b, a, shape);
    }
  }

  decal(x, y, z, nx, ny, nz, size, alpha, seed) {
    const s = this.decals;
    if (s.full) return;
    // tangent frame around the surface normal
    let ux = 0, uy = 1, uz = 0;
    if (Math.abs(ny) > 0.9) { ux = 1; uy = 0; }
    let tx = uy * nz - uz * ny, ty = uz * nx - ux * nz, tz = ux * ny - uy * nx;
    const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
    const bx = ny * tz - nz * ty, by = nz * tx - nx * tz, bz = nx * ty - ny * tx;
    const ca = Math.cos(seed * 6.28), sa = Math.sin(seed * 6.28);
    const r1x = (tx * ca + bx * sa) * size, r1y = (ty * ca + by * sa) * size, r1z = (tz * ca + bz * sa) * size;
    const r2x = (-tx * sa + bx * ca) * size, r2y = (-ty * sa + by * ca) * size, r2z = (-tz * sa + bz * ca) * size;
    const ox = x + nx * 0.02, oy = y + ny * 0.02, oz = z + nz * 0.02;
    const c = [
      [ox - r1x - r2x, oy - r1y - r2y, oz - r1z - r2z, 0, 0],
      [ox + r1x - r2x, oy + r1y - r2y, oz + r1z - r2z, 1, 0],
      [ox + r1x + r2x, oy + r1y + r2y, oz + r1z + r2z, 1, 1],
      [ox - r1x + r2x, oy - r1y + r2y, oz - r1z + r2z, 0, 1],
    ];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      s.push(c[i][0], c[i][1], c[i][2], c[i][3], c[i][4], seed, 0, 0, alpha, 0);
    }
  }
}
