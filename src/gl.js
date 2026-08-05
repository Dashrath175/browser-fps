// Thin WebGL2 wrapper: programs, meshes, render targets.
//
// `gl` is a live binding: initGL() reassigns it, and every module that does
// `import { gl }` sees the new context. That is what makes it possible to
// rebuild the whole pipeline after a context loss without reloading the page.

export let gl = null;

// The browser hands out a *new* context object after a loss, so anything
// holding GL object handles has to be rebuilt. Bumping a generation counter
// lets owners cheaply tell whether their handles are still from this context.
export let glGeneration = 0;

// KHR_parallel_shader_compile, re-fetched per context. See Program.
let parallel = null;

export function initGL(canvas) {
  const ctx = canvas.getContext('webgl2', {
    antialias: false,
    alpha: false,
    depth: true,
    stencil: false,
    powerPreference: 'high-performance',
    preserveDrawingBuffer: false,
    // Without this the browser may silently refuse to restore a context it
    // dropped under memory pressure, which is the common case on laptops.
    failIfMajorPerformanceCaveat: false,
  });
  if (!ctx) {
    throw new Error(
      'WebGL 2 is not available. Enable hardware acceleration in your browser ' +
      'settings (Opera: Settings → System → "Use hardware acceleration when available") ' +
      'and restart the browser.');
  }
  gl = ctx;
  glGeneration++;
  const cbf = gl.getExtension('EXT_color_buffer_float');
  if (!cbf) throw new Error('EXT_color_buffer_float is required for the HDR pipeline.');
  gl.getExtension('OES_texture_float_linear');
  gl.getExtension('EXT_float_blend');
  // Lets us ask whether a link has finished instead of blocking on the answer;
  // see Program below. Absent on some drivers, in which case every program
  // simply reports itself ready and the status query blocks as it always did.
  parallel = gl.getExtension('KHR_parallel_shader_compile');
  return gl;
}

// True while the GPU context is gone. Every GL call is a no-op in this state
// and every `create*` returns null, so callers must bail rather than push on
// and throw somewhere far from the cause.
export function contextLost() {
  return !gl || gl.isContextLost();
}

// Distinguishes "the GPU went away" from "this code is wrong" at the catch
// site, so the loop can wait for a restore instead of showing a fatal error.
export class ContextLostError extends Error {
  constructor() { super('WebGL context lost'); this.name = 'ContextLostError'; }
}

function compile(type, src, name) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  return s;
}

// Reports a failed compile with the source numbered, so a GLSL error points at
// a line you can actually find.
function shaderError(shader, src, name) {
  const log = gl.getShaderInfoLog(shader);
  const lines = src.split('\n').map((l, i) => `${String(i + 1).padStart(4)}| ${l}`).join('\n');
  console.error(`[${name}] shader compile failed:\n${log}\n${lines}`);
  return new Error(`Shader "${name}" failed: ${log}`);
}

// Compiling and linking a program is the single most expensive thing the boot
// does after the level build — and asking for COMPILE_STATUS or LINK_STATUS is
// what makes it expensive, because the query has to block until the driver has
// finished. So the constructor only *issues* the work: fifteen programs are in
// flight on the driver's own threads in about two milliseconds, and the status
// queries happen later, once the level has been built and the answers are
// already sitting there. `ready()` says whether that is the case yet.
export class Program {
  constructor(vs, fs, name = 'program') {
    this.name = name;
    this.vsSrc = vs; this.fsSrc = fs;
    this.vs = compile(gl.VERTEX_SHADER, vs, name + '.vert');
    this.fs = compile(gl.FRAGMENT_SHADER, fs, name + '.frag');
    this.id = gl.createProgram();
    gl.attachShader(this.id, this.vs);
    gl.attachShader(this.id, this.fs);
    gl.linkProgram(this.id);
    this.linked = false;
    this.loc = new Map();
    this._unit = 0;
  }

  // True once the driver has finished, so link() will not block. Without the
  // extension there is no way to ask, and the honest answer is "just link".
  ready() {
    if (this.linked) return true;
    if (!parallel) return true;
    if (gl.isContextLost()) return true;
    return !!gl.getProgramParameter(this.id, parallel.COMPLETION_STATUS_KHR);
  }

  // Validates the link and frees the shader objects. Throws on a genuine GLSL
  // error; a lost context fails every compile with a null info log, and
  // reporting that as a shader bug sends you hunting through GLSL that is fine.
  link() {
    if (this.linked) return this;
    if (gl.isContextLost()) throw new ContextLostError();
    if (!gl.getProgramParameter(this.id, gl.LINK_STATUS)) {
      if (gl.isContextLost()) throw new ContextLostError();
      if (!gl.getShaderParameter(this.vs, gl.COMPILE_STATUS)) throw shaderError(this.vs, this.vsSrc, this.name + '.vert');
      if (!gl.getShaderParameter(this.fs, gl.COMPILE_STATUS)) throw shaderError(this.fs, this.fsSrc, this.name + '.frag');
      throw new Error(`Link failed (${this.name}): ${gl.getProgramInfoLog(this.id)}`);
    }
    gl.deleteShader(this.vs); gl.deleteShader(this.fs);
    this.vs = this.fs = null;
    this.vsSrc = this.fsSrc = null;
    this.linked = true;
    return this;
  }

  // The lazy link here is the safety net: nothing can bind a program whose link
  // was never checked, however it got called.
  use() {
    if (!this.linked) this.link();
    gl.useProgram(this.id);
    this._unit = 0;
    return this;
  }

  u(name) {
    let l = this.loc.get(name);
    if (l === undefined) {
      l = gl.getUniformLocation(this.id, name);
      this.loc.set(name, l);
    }
    return l;
  }

  f(n, v) { gl.uniform1f(this.u(n), v); return this; }
  i(n, v) { gl.uniform1i(this.u(n), v); return this; }
  v2(n, x, y) { gl.uniform2f(this.u(n), x, y); return this; }
  v3(n, a, b, c) {
    if (b === undefined) gl.uniform3fv(this.u(n), a);
    else gl.uniform3f(this.u(n), a, b, c);
    return this;
  }
  v4(n, a, b, c, d) { gl.uniform4f(this.u(n), a, b, c, d); return this; }
  m4(n, m) { gl.uniformMatrix4fv(this.u(n), false, m); return this; }
  fv(n, arr) { gl.uniform1fv(this.u(n), arr); return this; }
  v3v(n, arr) { gl.uniform3fv(this.u(n), arr); return this; }
  v4v(n, arr) { gl.uniform4fv(this.u(n), arr); return this; }

  // Binds a texture to the next free unit for this draw.
  tex(n, texture, target = gl.TEXTURE_2D) {
    const unit = this._unit++;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(target, texture);
    gl.uniform1i(this.u(n), unit);
    return this;
  }
}

export class Mesh {
  // data: { position:[], normal:[], uv:[], index:[] }
  constructor(data) {
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buffers = [];

    const attach = (loc, arr, size) => {
      if (!arr) return;
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, arr instanceof Float32Array ? arr : new Float32Array(arr), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      this.buffers.push(b);
    };

    attach(0, data.position, 3);
    attach(1, data.normal, 3);
    attach(2, data.uv, 2);

    const idx = data.index instanceof Uint32Array ? data.index : new Uint32Array(data.index);
    const ib = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    this.buffers.push(ib);
    this.count = idx.length;

    gl.bindVertexArray(null);
  }

  draw() {
    gl.bindVertexArray(this.vao);
    gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_INT, 0);
  }
}

// Dynamic vertex stream for particles / tracers / decals.
export class Stream {
  constructor(floatsPerVertex, attribs, maxVerts) {
    this.stride = floatsPerVertex * 4;
    this.data = new Float32Array(floatsPerVertex * maxVerts);
    this.head = 0;
    this.fpv = floatsPerVertex;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    let off = 0;
    for (let i = 0; i < attribs.length; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, attribs[i], gl.FLOAT, false, this.stride, off);
      off += attribs[i] * 4;
    }
    gl.bindVertexArray(null);
  }

  reset() { this.head = 0; }
  get full() { return this.head + this.fpv * 6 > this.data.length; }
  push(...vals) {
    for (let i = 0; i < vals.length; i++) this.data[this.head++] = vals[i];
  }

  flush(mode = gl.TRIANGLES) {
    if (this.head === 0) return;
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.data, 0, this.head);
    gl.drawArrays(mode, 0, this.head / this.fpv);
  }
}

export function makeTex(w, h, internalFormat, format, type, filter = gl.LINEAR, wrap = gl.CLAMP_TO_EDGE) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  return t;
}

// specs: [{internalFormat, format, type, filter}], depth: 'texture' | 'none'
export class Target {
  constructor(w, h, specs, depth = 'none') {
    this.w = w; this.h = h; this.specs = specs; this.depthMode = depth;
    this.fbo = gl.createFramebuffer();
    this.textures = [];
    this.resize(w, h);
  }

  resize(w, h) {
    this.w = Math.max(1, w | 0); this.h = Math.max(1, h | 0);
    for (const t of this.textures) gl.deleteTexture(t);
    if (this.depth) gl.deleteTexture(this.depth);
    this.textures = [];
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    const bufs = [];
    this.specs.forEach((s, i) => {
      const t = makeTex(this.w, this.h, s.internalFormat, s.format, s.type, s.filter ?? gl.LINEAR, s.wrap ?? gl.CLAMP_TO_EDGE);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
      this.textures.push(t);
      bufs.push(gl.COLOR_ATTACHMENT0 + i);
    });
    // A depth-only target (the shadow map) must explicitly say it draws and
    // reads no colour, or the FBO is incomplete.
    if (bufs.length === 0) { gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE); }
    else if (bufs.length > 1) gl.drawBuffers(bufs);
    if (this.depthMode === 'texture') {
      this.depth = makeTex(this.w, this.h, gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, gl.NEAREST);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.depth, 0);
    } else if (this.sharedDepth) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.sharedDepth, 0);
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) console.warn('Incomplete FBO', status.toString(16));
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // Reuse another target's depth buffer (forward passes drawn over a G-buffer).
  shareDepth(tex) {
    this.sharedDepth = tex;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return this;
  }

  bind(clear = true) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, this.w, this.h);
    if (clear) gl.clear(gl.COLOR_BUFFER_BIT | (this.depthMode === 'texture' ? gl.DEPTH_BUFFER_BIT : 0));
  }

  get tex() { return this.textures[0]; }
}

export function bindScreen(w, h) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, w, h);
}
