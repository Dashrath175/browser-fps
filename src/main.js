// BLACKOPS // BLACKOUT PROTOCOL — game bootstrap, loop and rules.
import { gl, initGL, contextLost, ContextLostError } from './gl.js';
import { Renderer } from './renderer.js';
import { buildLevel, buildLevelSteps } from './level.js';
import { Player } from './player.js';
import { Enemy, initEnemies, rebindEnemyMeshes } from './enemies.js';
import { Effects } from './effects.js';
import { Audio } from './audio.js';
import { HUD } from './hud.js';
import { raycastWorld, lineOfSight } from './collision.js';
import { DIFFICULTIES, loadDifficulty, saveDifficulty, loadBest, saveBest } from './difficulty.js';
import { runSliced, waitUntil, nextPaint } from './loader.js';
import * as M from './math.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// Every screen the game can be on, and the one place that decides which of them
// is up. Before this there were two booleans (`playing`, `paused`) and the
// death screen was a setTimeout; the states below are what make "quit to menu
// and start again" a transition the code can actually express rather than
// something only a page reload could do.
//
//   boot -> menu -> [loading] -> playing <-> paused
//                      ^            |
//                      |            v
//                      +------- gameover
//
// `loading` only appears if the player reaches Deploy before the compound has
// finished building in the background; normally menu goes straight to playing.
const S = {
  BOOT: 'boot',
  MENU: 'menu',
  LOADING: 'loading',
  PLAYING: 'playing',
  PAUSED: 'paused',
  GAMEOVER: 'gameover',
};

class Input {
  constructor(game) {
    this.mx = 0; this.mz = 0;
    this.fire = false; this.firePressed = false; this.ads = false;
    this.jump = false; this.sprint = false; this.crouch = false; this.reload = false;
    this.keys = new Set();
    this.game = game;
    this.sens = 0.0021;

    addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
      // Chrome swallows Escape to release pointer lock; pausing only (never
      // toggling) keeps the two paths from fighting each other.
      if (e.code === 'Escape') { game.pause(); return; }
      if (e.code === 'Tab') e.preventDefault();
      // Everything below is a gameplay action and must not fire while the
      // game is paused, on the menu or after the operator is down.
      if (!game.active) { this.sync(); return; }
      if (e.code === 'KeyR') this.reload = true;
      if (e.code === 'Space') { this.jump = true; e.preventDefault(); }
      if (e.code === 'KeyG') game.throwGrenade();
      if (e.code.startsWith('Digit')) {
        const n = +e.code.slice(5) - 1;
        if (n >= 0 && n < 4) game.player.switchTo(n, game);
      }
      this.sync();
    });
    addEventListener('keyup', (e) => { this.keys.delete(e.code); this.sync(); });
    addEventListener('blur', () => {
      this.keys.clear(); this.sync();
      this.fire = false; this.ads = false;
      this.clearEdges();
    });

    const canvas = game.canvas;
    canvas.addEventListener('mousedown', (e) => {
      if (!game.active) return;
      if (e.button === 0) { this.fire = true; this.firePressed = true; }
      if (e.button === 2) this.ads = true;
    });
    addEventListener('mouseup', (e) => {
      if (e.button === 0) this.fire = false;
      if (e.button === 2) this.ads = false;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('mousemove', (e) => {
      if (!game.active) return;
      // movementX/Y are populated on ordinary mousemove too, so the unlocked
      // fallback steers exactly the same way — it just stops at the window edge.
      if (document.pointerLockElement !== canvas && !game.noLockMode) return;
      game.player.look(e.movementX, e.movementY, this.sens);
    });
    addEventListener('wheel', (e) => {
      if (!game.active) return;
      const n = (game.player.current + (e.deltaY > 0 ? 1 : -1) + 4) % 4;
      game.player.switchTo(n, game);
    }, { passive: true });
  }

  // Edge-triggered flags do not survive a state change; otherwise a click made
  // while dead or paused fires the first shot of the next run.
  clearEdges() { this.firePressed = false; this.reload = false; this.jump = false; }

  // Everything the run was holding down, dropped. A session boundary has to
  // clear the held keys too, or W is still pressed when the next run starts.
  clearAll() {
    this.keys.clear();
    this.fire = false; this.ads = false;
    this.clearEdges();
    this.sync();
  }

  sync() {
    const k = this.keys;
    this.mz = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    this.mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    this.sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    this.crouch = k.has('ControlLeft') || k.has('ControlRight') || k.has('KeyC');
  }
}

class Game {
  constructor() {
    this.canvas = $('gl');
    initGL(this.canvas);
    // Constructing the renderer issues fifteen shader links and returns without
    // waiting for any of them; they compile on the driver's threads while the
    // level is being built. linkPrograms() collects them later.
    this.renderer = new Renderer(this.canvas);
    this.hud = new HUD($('hud'));
    this.audio = new Audio();
    this.fx = new Effects();
    this.difficulty = loadDifficulty();
    this.input = new Input(this);

    // ---- engine-lifetime state (survives every run) ----
    this.state = S.BOOT;
    this.level = null;
    this.assetsReady = false;
    this.loadProgress = 0;
    this.loadGen = 0;
    this.pendingStart = false;   // Deploy was pressed before loading finished
    this.frameTimes = [];
    this.gpuLost = false;
    this.restoreFailed = false;
    this.lockFailures = 0;
    this.lockRetry = 0;
    this.wantResume = false;
    this.qualityBound = false;
    this.pushedHistory = false;
    // Set when the browser will not give us the mouse at all (embedded in an
    // iframe without allow="pointer-lock", a policy block, a kiosk profile).
    // The game stays playable rather than sitting on the pause screen forever.
    this.noLockMode = false;

    // ---- per-run state (cleared by resetSession) ----
    this.player = null;
    this.enemies = [];
    this.grenades = [];
    this.pickups = [];
    this.dynamics = [];
    this.frameLights = [];
    this.resetSession();

    this.bindContextLoss();
    addEventListener('resize', () => this.resize());
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.canvas;
      if (locked) { if (this.wantResume) this.finishResume(); return; }
      if (this.state === S.PLAYING) this.pause();
    });
    document.addEventListener('pointerlockerror', () => {
      this.lockRetry = 0.45;
      this.onLockFailed();
    });
    // A tab that goes away mid-firefight comes back paused rather than to a
    // corpse, and stops making noise while it is gone.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        if (this.state === S.PLAYING) this.pause();
        this.audio.suspend();
      } else if (this.state === S.MENU) {
        this.audio.resume();
      }
    });
    // Back is the browser's own "leave what I am doing". Without an entry of
    // our own it leaves the page entirely, losing the run; with one it means
    // exactly what Main Menu means.
    addEventListener('popstate', () => {
      this.pushedHistory = false;
      if (this.state !== S.MENU && this.state !== S.BOOT) this.toMenu();
    });
    this.resize();
    this.bindUI();
  }

  // True only when the world should respond to gameplay input.
  get active() {
    return this.state === S.PLAYING && !!this.player && !this.player.dead && !this.gpuLost;
  }

  // Whether there is a world worth drawing. The menu deliberately does not
  // render: the screen over it is opaque, and the frame it would cost is the
  // frame the level build wants.
  get simulating() { return this.state === S.PLAYING || this.state === S.GAMEOVER; }

  // ---- loading ------------------------------------------------------------
  // Runs while the main menu is already up and interactive. By the time anyone
  // has read the controls and picked a threat level, Deploy is instant.
  async load() {
    // If the context is lost while this is running, rebuildGPU() builds a whole
    // new world synchronously and bumps the generation; the meshes this build is
    // part way through belong to a context that no longer exists, so it has to
    // drop them rather than overwrite the good ones on the way out.
    const gen = this.loadGen;
    const stale = () => gen !== this.loadGen;

    this.setLoadMessage('building the compound…');
    const level = await runSliced(buildLevelSteps(), {
      budget: 6,
      onProgress: (v) => this.setLoadProgress(v * 0.9),
    });
    if (stale()) return;
    this.level = level;

    this.setLoadMessage('compiling shaders…');
    await waitUntil(() => this.renderer.linkPrograms());
    if (stale()) return;
    this.setLoadProgress(0.95);

    initEnemies();
    this.warmUp();
    this.setLoadProgress(1);
    this.assetsReady = true;

    // Nothing waits on these two, so they go last: the sample generation is
    // pure CPU and the context itself cannot be created until a gesture.
    this.audio.prepare();
    if (this.pendingStart) this.beginRun();
  }

  // One frame through the whole pipeline before the player ever sees it. Some
  // drivers only specialise a program when it is first used to draw, so without
  // this the cost lands on the first frame of the run instead of on a menu
  // nobody is timing. Drawn behind the menu, which is opaque.
  warmUp() {
    if (contextLost() || !this.level) return;
    const r = this.renderer;
    const eye = this.spawnPoint();
    eye[1] += 1.6;
    const view = M.lookAt(M.mat4(), eye, [0, 1.6, 0], [0, 1, 0]);
    r.setCamera(eye, view, 1.31, this.canvas.width / this.canvas.height, 0.045, 480);
    r.setBillboardBasis([1, 0, 0], [0, 1, 0]);
    // Touch the two forward programs as well; they are only used when their
    // stream has something in it.
    r.sprite(eye[0], eye[1], eye[2] - 2, 0.02, 1, 1, 1, 0.01, 0);
    r.decal(0, 0.02, 0, 0, 1, 0, 0.05, 0.01, 0.5);
    r.render({ statics: this.level.items, dynamics: [], lights: this.level.lights }, 0, 0.016);
    r.resetHistory();
  }

  setLoadMessage(text) { $('loadmsg').textContent = text; }

  setLoadProgress(v) {
    this.loadProgress = v;
    $('loadfill').style.width = `${Math.round(M.clamp(v, 0, 1) * 100)}%`;
  }

  // ---- GPU context loss ---------------------------------------------------
  // Browsers throw the WebGL context away whenever they feel pressure: a
  // background tab, a driver reset, another tab wanting VRAM, Opera's battery
  // saver freezing the page. Without these two handlers the game simply dies —
  // every shader compile starts returning null and the loop throws forever on
  // a black screen. `preventDefault()` is what tells the browser we intend to
  // recover; skip it and `webglcontextrestored` is never delivered at all.
  bindContextLoss() {
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      this.gpuLost = true;
      this.input.fire = false;
      this.input.clearEdges();
      if (this.state === S.PLAYING) this.pause();
      $('gpu').classList.remove('hidden');
      $('gpumsg').textContent = 'The browser released the graphics context. Restoring…';
    });

    this.canvas.addEventListener('webglcontextrestored', () => {
      try {
        this.rebuildGPU();
        this.gpuLost = false;
        $('gpu').classList.add('hidden');
      } catch (err) {
        console.error('context restore failed', err);
        this.restoreFailed = true;
        $('gpumsg').textContent =
          'Could not rebuild the renderer. Reload the page to continue. (' +
          String(err && err.message ? err.message : err) + ')';
      }
    });
  }

  // Rebuilds every GPU-owned object against the new context. The level is
  // generated from a fixed seed, so rebuilding it reproduces the same world and
  // the same colliders — positions, waves and score all survive the loss.
  rebuildGPU() {
    this.loadGen++;               // abandons a background build mid-flight
    initGL(this.canvas);
    this.renderer = new Renderer(this.canvas);
    // A restore has to hand back a playable world before the next frame, so
    // this is the one path that builds the level in a single blocking go.
    this.level = buildLevel();
    initEnemies(true);
    rebindEnemyMeshes(this.enemies);
    if (this.player) this.player.rebuildModels();
    for (const g of this.grenades) g.mesh = this.level.meshes.sphere;
    for (const k of this.pickups) k.mesh = this.level.meshes.box;
    this.fx.reset();              // decals and particles live in GL streams
    this.resize();
    this.renderer.resetHistory();
    this.bindQualityToggles();    // the checkboxes drive the new renderer now
    // The context can be lost before the first load ever finished, in which
    // case the world above is the one the loader was still working toward.
    this.assetsReady = true;
    if (this.pendingStart) this.beginRun();
  }

  bindUI() {
    $('start').onclick = () => this.startRun();
    $('retry').onclick = () => this.startRun();
    $('to-menu').onclick = () => this.toMenu();
    $('pause-menu').onclick = () => this.toMenu();
    $('resume').onclick = () => this.unpause();
    $('pause').addEventListener('click', (e) => { if (e.target.id === 'pause') this.unpause(); });

    for (const id of Object.keys(DIFFICULTIES)) {
      const el = $(`diff-${id}`);
      if (!el) continue;
      el.onclick = () => this.setDifficulty(id);
    }
    this.setDifficulty(this.difficulty.id);
    this.bindQualityToggles();
    $('q-mute').onchange = (e) => { this.audio.setMuted(e.target.checked); e.target.blur(); };

    // An AudioContext may only be created from a gesture. Taking the first one
    // that lands on the menu — a difficulty click, a keypress — means the cost
    // is not sitting on the Deploy button.
    const wake = () => this.audio.start();
    addEventListener('pointerdown', wake, { once: true });
    addEventListener('keydown', wake, { once: true });
  }

  // Re-pointed after a context restore, when `this.renderer` is a new object;
  // the checkbox states carry the player's choices onto it.
  //
  // The direction matters. On the very first bind the renderer has just picked
  // a quality tier from the detected GPU, so the checkboxes have to be brought
  // into line with it — reading them instead would hand a weak machine the
  // all-enabled defaults and throw the detection away. Afterwards the
  // checkboxes are the player's choice and they win.
  bindQualityToggles() {
    const q = this.renderer.quality;
    const first = !this.qualityBound;
    const bind = (id, key) => {
      const el = $(id);
      if (first) el.checked = q[key];
      else q[key] = el.checked;
      el.onchange = () => { q[key] = el.checked; el.blur(); };
    };
    bind('q-ssao', 'ssao'); bind('q-ssr', 'ssr'); bind('q-vol', 'volumetrics');
    bind('q-mb', 'motionBlur'); bind('q-sh', 'shadows');
    this.qualityBound = true;
  }

  setDifficulty(id) {
    this.difficulty = DIFFICULTIES[id] || DIFFICULTIES.normal;
    saveDifficulty(this.difficulty.id);
    for (const key of Object.keys(DIFFICULTIES)) {
      const el = $(`diff-${key}`);
      if (el) el.classList.toggle('sel', key === this.difficulty.id);
    }
    const note = $('diff-note');
    if (note) note.textContent = this.difficulty.blurb;
    const best = $('best');
    if (best) {
      const b = loadBest(this.difficulty.id);
      best.textContent = b ? `${this.difficulty.label} best  ${b.toLocaleString()}` : '';
    }
  }

  resize() {
    this.renderer.resize();
    this.renderer.resetHistory();
    this.hud.resize();
    if (!this.simulating) this.hud.clear();
  }

  // A spawn well away from the perimeter, used for the player's insertion.
  spawnPoint() {
    return [-6, 0, 52];
  }

  // ---- state machine ------------------------------------------------------
  // The only place a screen is shown or hidden. Every transition goes through
  // here, so there is no combination of overlays the game can get stuck in.
  setState(next) {
    this.state = next;
    const show = (id, on) => $(id).classList.toggle('hidden', !on);
    show('loading', next === S.LOADING);
    show('menu', next === S.MENU);
    show('pause', next === S.PAUSED);
    show('dead', next === S.GAMEOVER && this.deathReveal <= 0);
    // Quality and mute belong to the player, not to a run: reachable from the
    // menu as well as in-game, and out of the way while the game is loading.
    show('settings', next !== S.BOOT && next !== S.LOADING);
    if (next !== S.PLAYING) $('fps').textContent = '';
  }

  // Drops everything the finished run owned. The engine — context, renderer,
  // baked level, HUD canvas, audio graph — is deliberately untouched: it is
  // what makes going back to the menu a transition rather than a reload.
  resetSession() {
    this.enemies.length = 0;
    this.grenades.length = 0;
    this.pickups.length = 0;
    this.dynamics.length = 0;
    this.frameLights.length = 0;
    this.player = null;
    this.fx.reset();
    this.hud.reset();
    this.input.clearAll();
    this.audio.endSession();

    this.time = 0;
    this.wave = 0;
    this.score = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.pendingSpawns = 0;
    this.spawnTimer = 0;
    this.intermission = 3.0;
    this.deathReveal = 0;
    this.unlockedT = 0;
    this.wantResume = false;
    this.lockRetry = 0;
    this.frameTimes.length = 0;
  }

  // Deploy / Redeploy. Both start a run on the currently selected difficulty;
  // the only difference is which screen you pressed it from.
  startRun() {
    this.audio.start();
    this.audio.resume();
    if (!this.assetsReady) {
      // Beat the loader to it. Show what it is doing and start the moment the
      // compound is finished.
      this.pendingStart = true;
      this.setState(S.LOADING);
      return;
    }
    this.beginRun();
  }

  beginRun() {
    this.pendingStart = false;
    this.resetSession();

    const D = this.difficulty;
    this.player = new Player(this.spawnPoint());
    this.player.grenades = D.startGrenades;
    this.renderer.resetHistory();
    this.setState(S.PLAYING);
    this.pushRunHistory();
    this.requestLock();
    this.hud.showBanner('BLACKOUT PROTOCOL', `${D.label.toUpperCase()}  ·  HOSTILE FORCES INBOUND`, 3.0);
  }

  // Back out to the title screen. Nothing is torn down that a new run cannot
  // rebuild, and nothing from the old run is left pointing at anything.
  toMenu() {
    this.pendingStart = false;
    this.resetSession();
    if (document.pointerLockElement) document.exitPointerLock();
    this.setState(S.MENU);
    this.setDifficulty(this.difficulty.id);   // refresh the best-score line
    this.clearScreen();
    this.popRunHistory();
  }

  // Wipes the last frame of the finished run out of the drawing buffer, so the
  // menu is not sitting on top of a corpse.
  clearScreen() {
    if (contextLost()) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0.02, 0.027, 0.04, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  }

  // A run gets one history entry, so Back means Main Menu exactly once and the
  // second Back leaves the page as the player expects.
  pushRunHistory() {
    if (this.pushedHistory) return;
    try { history.pushState({ blackops: 'run' }, ''); this.pushedHistory = true; } catch { /* sandboxed */ }
  }

  popRunHistory() {
    if (!this.pushedHistory) return;
    this.pushedHistory = false;
    try { history.back(); } catch { /* sandboxed */ }
  }

  // ---- pause / pointer lock ----------------------------------------------
  // Browsers refuse a re-lock for about a second after the user presses Escape.
  // The old code cleared `paused` regardless, so the game resumed with no mouse
  // capture: the camera stopped responding and there was no way back in.
  requestLock() {
    if (this.noLockMode || document.pointerLockElement === this.canvas) return;
    try {
      const r = this.canvas.requestPointerLock();
      if (r && typeof r.catch === 'function') {
        r.catch(() => { this.lockRetry = 0.45; this.onLockFailed(); });
      }
    } catch { this.lockRetry = 0.45; this.onLockFailed(); }
  }

  // A couple of refusals are normal — browsers rate-limit re-locking for about
  // a second after Escape. Past that it is not a cooldown, the browser is never
  // going to grant it, and continuing to ask just strands the player.
  onLockFailed() {
    if (this.noLockMode) return;
    if (++this.lockFailures < 4) return;
    this.noLockMode = true;
    $('nolock').classList.remove('hidden');
    if (this.state === S.PAUSED) this.finishResume();
  }

  pause() {
    if (this.state !== S.PLAYING) return;
    this.wantResume = false;
    this.input.fire = false;
    this.input.clearEdges();
    this.setState(S.PAUSED);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  unpause() {
    if (this.state !== S.PAUSED) return;
    if (this.gpuLost) return;   // nothing to resume to until the GPU is back
    if (this.noLockMode || document.pointerLockElement === this.canvas) {
      this.finishResume();
      return;
    }
    this.wantResume = true;
    this.lockRetry = 0.45;
    this.requestLock();
  }

  finishResume() {
    if (this.state !== S.PAUSED) return;
    this.wantResume = false;
    this.unlockedT = 0;
    this.setState(S.PLAYING);
    this.audio.resume();
  }

  // Runs while paused so a denied lock request can be retried.
  tickPaused(dt) {
    if (!this.wantResume) return;
    this.lockRetry -= dt;
    if (this.lockRetry <= 0) { this.lockRetry = 0.5; this.requestLock(); }
  }

  onPlayerDeath() {
    this.fx.shakes = 1.6;
    saveBest(this.difficulty.id, this.score);
    $('d-score').textContent = this.score.toLocaleString();
    $('d-wave').textContent = this.wave;
    $('d-kills').textContent = this.player.kills;
    const acc = this.player.shotsFired ? Math.round((this.player.shotsHit / this.player.shotsFired) * 100) : 0;
    $('d-acc').textContent = acc + '%';
    $('d-diff').textContent = this.difficulty.label;
    // The panel is held back so the death animation reads, but the countdown
    // lives in the frame loop rather than in a timer: a timer would still be
    // out there if the player left for the menu in the meantime.
    this.deathReveal = 1.4;
    this.setState(S.GAMEOVER);
  }

  // ---- combat -------------------------------------------------------------
  raycastStatic(ro, rd, maxT) {
    return raycastWorld(ro, rd, this.level.colliders, maxT);
  }

  shootRay(origin, dir, def, muzzle, primary) {
    let bestT = def.range, hitEnemy = null, head = false;
    for (const e of this.enemies) {
      if (e.dead) continue;
      const h = e.hitTest(origin, dir, bestT);
      if (h && h.t < bestT) { bestT = h.t; hitEnemy = e; head = h.head; }
    }
    const wall = raycastWorld(origin, dir, this.level.colliders, bestT);
    let endPoint;

    if (wall) {
      endPoint = wall.point;
      this.fx.impact(wall.point[0], wall.point[1], wall.point[2], wall.normal[0], wall.normal[1], wall.normal[2], 'hard');
      this.audio.impact(1);
    } else if (hitEnemy) {
      endPoint = [origin[0] + dir[0] * bestT, origin[1] + dir[1] * bestT, origin[2] + dir[2] * bestT];
      const falloff = M.clamp(1 - Math.max(0, bestT - def.range * 0.35) / (def.range * 0.9), 0.35, 1);
      const dmg = def.damage * (head ? def.headMult : 1) * falloff;
      this.player.shotsHit++;
      this.fx.impact(endPoint[0], endPoint[1], endPoint[2], -dir[0], -dir[1], -dir[2], 'flesh');
      this.audio.flesh();
      const killed = hitEnemy.damageAt(dmg, head, dir[0], dir[2], this);
      if (killed) this.onKill(hitEnemy, head);
      else this.hud.hit(false);
      this.audio.hitmarker(!!killed);
    } else {
      endPoint = [origin[0] + dir[0] * def.range, origin[1] + dir[1] * def.range, origin[2] + dir[2] * def.range];
    }

    if (def.tracerEvery > 0 && primary && this.player.shotsFired % def.tracerEvery === 0) {
      this.fx.tracer(muzzle, endPoint, 1.0, 0.72, 0.30, 340);
    } else if (def.pellets > 1 && Math.random() < 0.35) {
      this.fx.tracer(muzzle, endPoint, 1.0, 0.6, 0.24, 300);
    }
  }

  onKill(enemy, head) {
    this.player.kills++;
    this.combo++;
    this.comboTimer = 4.0;
    const base = enemy.elite ? 300 : 100;
    const bonus = head ? 75 : 0;
    const gain = Math.round((base + bonus) * (1 + (this.combo - 1) * 0.12) * this.difficulty.scoreMult);
    this.score += gain;
    this.hud.hit(true);
    this.hud.kill(head ? 'HEADSHOT' : (enemy.elite ? 'ELITE DOWN' : 'HOSTILE DOWN'),
      `+${gain}${this.combo > 1 ? `  x${this.combo}` : ''}`);
    this.hud.popup(`+${gain}`, head ? '#ffcf4d' : '#7dd6ff');
    this.fx.impact(enemy.pos[0], enemy.pos[1] + 1.2, enemy.pos[2], 0, 1, 0, 'flesh');

    const r = Math.random();
    if (r < 0.20) this.spawnPickup(enemy.pos, 'ammo');
    else if (r < 0.34 && this.player.hp < 75) this.spawnPickup(enemy.pos, 'health');
  }

  spawnPickup(pos, kind) {
    this.pickups.push({
      pos: M.v3(pos[0], 0.45, pos[2]), kind, spin: Math.random() * 6, life: 30,
      model: M.mat4(), prevModel: M.mat4(),
      mesh: this.level.meshes.box,
      mat: kind === 'ammo'
        ? { albedo: [0.02, 0.03, 0.04], rough: 0.3, metal: 0, emissive: [0.15, 1.6, 2.2], type: 4, detail: 0 }
        : { albedo: [0.02, 0.04, 0.02], rough: 0.3, metal: 0, emissive: [0.25, 2.2, 0.6], type: 4, detail: 0 },
      shadow: false,
    });
  }

  throwGrenade() {
    const p = this.player;
    if (!this.active || p.grenades <= 0 || p.switching > 0) return;
    p.grenades--;
    const o = p.viewToWorld(0.16, -0.10, -0.45);
    this.grenades.push({
      pos: M.v3(o[0], o[1], o[2]),
      vel: M.v3(p.forward[0] * 19 + p.vel[0], p.forward[1] * 19 + 3.4, p.forward[2] * 19 + p.vel[2]),
      fuse: 2.3, spin: 0,
      model: M.mat4(), prevModel: M.mat4(),
      mesh: this.level.meshes.sphere,
      mat: { albedo: [0.05, 0.06, 0.05], rough: 0.5, metal: 0.4, emissive: [0.6, 0.05, 0.02], type: 2, detail: 1 },
      shadow: true,
    });
    this.audio.click(520, 0.05, 0.09);
  }

  explode(pos) {
    this.fx.explosion(pos[0], pos[1], pos[2]);
    this.audio.explosion();
    this.renderer.flashbang = Math.min(0.55, this.renderer.flashbang + 0.35);
    const R = 8.5;
    for (const e of this.enemies) {
      if (e.dead) continue;
      const d = M.dist3(pos, [e.pos[0], e.pos[1] + 0.9, e.pos[2]]);
      if (d > R) continue;
      if (!lineOfSight(pos, [e.pos[0], e.pos[1] + 0.9, e.pos[2]], this.level.colliders)) continue;
      const dmg = 240 * (1 - d / R);
      const dx = (e.pos[0] - pos[0]) / (d || 1), dz = (e.pos[2] - pos[2]) / (d || 1);
      if (e.damageAt(dmg, false, dx, dz, this)) this.onKill(e, false);
    }
    // Cover protects the player from a blast exactly as it protects hostiles.
    const head = [this.player.pos[0], this.player.pos[1] + 1.0, this.player.pos[2]];
    const dp = M.dist3(pos, head);
    if (dp < R && lineOfSight(pos, head, this.level.colliders)) {
      this.player.takeDamage(70 * (1 - dp / R), pos, this);
    }
  }

  // ---- waves --------------------------------------------------------------
  updateWaves(dt) {
    const D = this.difficulty;
    if (this.intermission > 0) {
      this.intermission -= dt;
      if (this.intermission <= 0) this.startWave();
      return;
    }
    if (this.pendingSpawns > 0) {
      this.spawnTimer -= dt;
      const alive = this.enemies.reduce((n, e) => n + (e.dead ? 0 : 1), 0);
      if (this.spawnTimer <= 0 && alive < D.aliveCap) {
        this.spawnEnemy();
        this.pendingSpawns--;
        this.spawnTimer = M.rand(D.spawnGapMin, D.spawnGapMax);
      }
    } else if (this.wave > 0 && this.enemies.every((e) => e.dead)) {
      // `wave > 0` guards the empty-board case: with no wave started and no
      // hostiles alive, `every()` on an empty array is true and this would
      // award a phantom "WAVE 0 CLEARED" bonus.
      this.intermission = D.intermission;
      const bonus = Math.round(250 * this.wave * D.scoreMult);
      this.score += bonus;
      this.hud.showBanner(`WAVE ${this.wave} CLEARED`, `+${bonus} BONUS  ·  RESUPPLY INBOUND`, 3.4);
      for (const w of this.player.weapons) {
        w.reserve = Math.min(w.def.reserve, w.reserve + Math.ceil(w.def.reserve * D.resupplyFrac));
      }
      this.player.grenades = Math.min(6, this.player.grenades + D.waveGrenades);
      for (let i = 0; i < 3; i++) {
        const s = this.level.spawns[(Math.random() * this.level.spawns.length) | 0];
        this.spawnPickup([s[0] + M.rand(-2, 2), 0, s[2] + M.rand(-2, 2)], i === 0 ? 'health' : 'ammo');
      }
    }
  }

  startWave() {
    const D = this.difficulty;
    this.wave++;
    this.pendingSpawns = Math.min(D.waveMax, Math.round(D.waveBase + this.wave * D.wavePerWave));
    this.spawnTimer = 0;
    this.audio.waveHorn();
    this.hud.showBanner(`WAVE ${this.wave}`, this.wave % 5 === 0 ? 'ELITE SQUAD DETECTED' : 'HOSTILES INBOUND', 2.6);
  }

  // Picks a spawn that is a fight away from the player rather than on top of
  // them — the window widened with the map.
  pickSpawn(minDist = 24, idealDist = 46) {
    const spawns = this.level.spawns;
    let best = null, bestScore = -Infinity;
    for (let i = 0; i < 6; i++) {
      const s = spawns[(Math.random() * spawns.length) | 0];
      const d = M.dist3(s, this.player.pos);
      const score = d > minDist ? 100 - Math.abs(d - idealDist) : -1000 + d;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best || spawns[0];
  }

  spawnEnemy() {
    const D = this.difficulty;
    const best = this.pickSpawn();
    const elite = this.wave >= D.eliteFromWave &&
      Math.random() < Math.min(D.eliteChanceMax, D.eliteChance * this.wave);
    this.enemies.push(new Enemy(
      [best[0] + M.rand(-2.5, 2.5), 0, best[2] + M.rand(-2.5, 2.5)], this.wave, elite, D));
  }

  // ---- frame --------------------------------------------------------------
  update(dt) {
    this.time += dt;
    const p = this.player;

    if (this.state === S.PLAYING) {
      // Safety net: if pointer lock is lost without a pointerlockchange we can
      // act on (denied re-lock, browser UI stealing focus), fall back to pause
      // rather than running the game with a camera nobody can steer.
      if (document.pointerLockElement !== this.canvas && !this.noLockMode) {
        this.unlockedT += dt;
        if (this.unlockedT > 0.5 && !p.dead) { this.pause(); return; }
      } else {
        this.unlockedT = 0;
      }

      this.updateWaves(dt);
      p.update(dt, this.input, this);

      for (const e of this.enemies) {
        e.update(dt, this);
        if (e.needsRelocate) {
          e.needsRelocate = false;
          const s = this.pickSpawn(18, 34);
          e.pos[0] = s[0] + M.rand(-2, 2);
          e.pos[2] = s[2] + M.rand(-2, 2);
          e.pos[1] = 0;
          e.stuckT = 0; e.unstickT = 0;
        }
      }
      for (let i = this.enemies.length - 1; i >= 0; i--) {
        if (this.enemies[i].dead && this.enemies[i].deathT > 12) this.enemies.splice(i, 1);
      }

      // grenades
      for (let i = this.grenades.length - 1; i >= 0; i--) {
        const g = this.grenades[i];
        g.fuse -= dt;
        g.spin += dt * 9;
        g.vel[1] -= 22 * dt;
        const step = [g.vel[0] * dt, g.vel[1] * dt, g.vel[2] * dt];
        const len = Math.hypot(step[0], step[1], step[2]);
        if (len > 1e-5) {
          const dir = [step[0] / len, step[1] / len, step[2] / len];
          const hit = raycastWorld(g.pos, dir, this.level.colliders, len + 0.12);
          if (hit) {
            const n = hit.normal;
            const dot = g.vel[0] * n[0] + g.vel[1] * n[1] + g.vel[2] * n[2];
            g.vel[0] = (g.vel[0] - 2 * dot * n[0]) * 0.42;
            g.vel[1] = (g.vel[1] - 2 * dot * n[1]) * 0.42;
            g.vel[2] = (g.vel[2] - 2 * dot * n[2]) * 0.42;
            g.pos[0] = hit.point[0] + n[0] * 0.09;
            g.pos[1] = hit.point[1] + n[1] * 0.09;
            g.pos[2] = hit.point[2] + n[2] * 0.09;
            if (Math.abs(dot) > 2.5) this.audio.impact(0.4);
          } else {
            g.pos[0] += step[0]; g.pos[1] += step[1]; g.pos[2] += step[2];
          }
        }
        g.prevModel.set(g.model);
        M.compose(g.model, g.pos, g.spin, g.spin * 0.7, 0, 0.16, 0.16, 0.16);
        g.mat.emissive[0] = 0.4 + 3.5 * (Math.sin(this.time * 26) * 0.5 + 0.5) * (g.fuse < 1 ? 1 : 0.35);
        if (g.fuse <= 0) {
          this.explode(g.pos);
          this.grenades.splice(i, 1);
        }
      }

      // pickups
      const D = this.difficulty;
      for (let i = this.pickups.length - 1; i >= 0; i--) {
        const k = this.pickups[i];
        k.life -= dt;
        k.spin += dt * 2.2;
        k.pos[1] = 0.45 + Math.sin(this.time * 2.4 + k.spin) * 0.08;
        k.prevModel.set(k.model);
        M.compose(k.model, k.pos, 0.35, k.spin, 0.2, 0.34, 0.34, 0.34);
        if (M.dist3(k.pos, [p.pos[0], p.pos[1] + 0.5, p.pos[2]]) < 1.5) {
          if (k.kind === 'ammo') {
            for (const w of p.weapons) w.reserve = Math.min(w.def.reserve, w.reserve + Math.ceil(w.def.mag * 1.6));
            this.hud.popup('AMMO RESUPPLY', '#7dd6ff');
          } else {
            p.hp = Math.min(p.maxHp, p.hp + D.medkitHeal);
            this.hud.popup('MEDKIT', '#6effc4');
          }
          this.audio.click(1300, 0.09, 0.14);
          this.pickups.splice(i, 1);
          continue;
        }
        if (k.life <= 0) this.pickups.splice(i, 1);
      }

      this.comboTimer -= dt;
      if (this.comboTimer <= 0) this.combo = 0;
    } else {
      p.updateCamera(dt, this);
      if (this.deathReveal > 0) {
        this.deathReveal -= dt;
        if (this.deathReveal <= 0) {
          this.setState(S.GAMEOVER);   // re-evaluates: the panel is due now
          if (document.pointerLockElement) document.exitPointerLock();
        }
      }
    }

    this.fx.update(dt);
    this.fx.updateDust(dt, p.camPos, this.time);
    this.hud.update(dt);
  }

  buildScene() {
    const p = this.player;
    this.dynamics.length = 0;
    this.frameLights.length = 0;

    for (const l of this.level.lights) {
      if (l.flicker === 2) {
        // slow aviation beacon on the masts
        const b = Math.pow(Math.max(0, Math.sin(this.time * 1.6)), 6);
        this.frameLights.push({ pos: l.pos, color: l.color, intensity: l.intensity * b, radius: l.radius });
      } else if (l.flicker) {
        const f = 0.72 + 0.28 * Math.sin(this.time * 31 + l.pos[0] * 7) * Math.sin(this.time * 7.3 + l.pos[2]);
        this.frameLights.push({ pos: l.pos, color: l.color, intensity: l.intensity * (f > 0.55 ? f : 0.18), radius: l.radius });
      } else {
        this.frameLights.push(l);
      }
    }
    for (const e of this.enemies) e.submit(this.dynamics, this.frameLights);
    for (const g of this.grenades) {
      this.dynamics.push(g);
      this.frameLights.push({ pos: g.pos, color: [1.0, 0.2, 0.1], intensity: g.mat.emissive[0] * 2.5, radius: 4.5 });
    }
    for (const k of this.pickups) {
      this.dynamics.push(k);
      this.frameLights.push({
        pos: k.pos, color: k.kind === 'ammo' ? [0.2, 0.8, 1.0] : [0.3, 1.0, 0.4],
        intensity: 14, radius: 7,
      });
    }
    p.submitViewModel(this.dynamics, this.time);
    // Small rig light so the weapon reads against the shaded side of the world.
    // Kept dim and wide: sitting ~0.4 m off a low-roughness metal, a tight
    // bright one put a blown specular streak down the whole receiver.
    this.frameLights.push({
      pos: [p.camPos[0] + p.forward[0] * 0.3 + p.up[0] * 0.45,
            p.camPos[1] + p.forward[1] * 0.3 + p.up[1] * 0.45,
            p.camPos[2] + p.forward[2] * 0.3 + p.up[2] * 0.45],
      color: [1.0, 0.80, 0.60], intensity: 1.0, radius: 6.5,
    });
    this.fx.collectLights(this.frameLights);

    return { statics: this.level.items, dynamics: this.dynamics, lights: this.frameLights };
  }

  render(dt) {
    const p = this.player;
    const r = this.renderer;
    const aspect = this.canvas.width / this.canvas.height;
    const fov = p.fov();
    // Far plane follows the map: the treeline and the sea sit well past the
    // old 260 and were being clipped away rather than fogged out.
    r.setCamera(p.camPos, p.view, fov, aspect, 0.045, 480);
    r.setBillboardBasis(p.right, p.up);

    r.damage = M.clamp(1 - p.hp / 45, 0, 1) * (p.dead ? 1 : 0.85);
    r.hitFlash = Math.max(0, r.hitFlash - dt * 5.5);
    r.flashbang = Math.max(0, r.flashbang - dt * 1.2);
    r.exposure = M.lerp(1.45, 1.30, p.ads);
    r.aberration = 1 + this.fx.shakes * 2.2 + (p.dead ? 3 : 0);
    r.grain = 0.026 + this.fx.shakes * 0.045;
    r.motionScale = 0.8;

    const scene = this.buildScene();
    this.fx.submit(r, p.camPos);
    r.render(scene, this.time, dt);
    this.hud.draw(this);
  }

  // Trades internal resolution to hold the frame budget.
  adapt(ms) {
    this.frameTimes.push(ms);
    if (this.frameTimes.length < 30) return;
    this.frameTimes.sort((a, b) => a - b);
    const median = this.frameTimes[this.frameTimes.length >> 1];
    this.frameTimes.length = 0;
    let s = this.renderer.quality.scale;
    if (median > 19 && s > 0.55) s -= 0.07;
    else if (median < 11 && s < 1.0) s += 0.05;
    else return;
    this.renderer.quality.scale = M.clamp(s, 0.55, 1.0);
    this.renderer.resize();
  }
}

// ---------------------------------------------------------------------------
// Boot. The order here is the whole point of the startup work: the engine comes
// up, the menu goes live, and only then does the compound get built — in slices
// on a menu that stays responsive throughout, so Deploy is a state change
// rather than a wait.
const fatal = (err) => {
  console.error(err);
  for (const id of ['loading', 'menu', 'pause', 'dead']) $(id).classList.add('hidden');
  $('error').classList.remove('hidden');
  $('errmsg').textContent = String(err && err.message ? err.message : err);
};

function startLoop(game) {
  let last = performance.now();
  let fpsAcc = 0, fpsCount = 0;

  const loop = (now) => {
    requestAnimationFrame(loop);
    const raw = (now - last) / 1000;
    last = now;

    // While the context is gone there is nothing to draw and no GL call that
    // would succeed. Keep the loop alive so we are still here to notice the
    // restore, but do not touch the GPU.
    if (game.gpuLost || contextLost()) { fpsAcc = 0; fpsCount = 0; return; }
    if (game.state === S.PAUSED) { game.tickPaused(Math.min(raw, 0.25)); return; }
    // Nothing to simulate on the menu or the loading screen, and the frame is
    // better spent on the level build.
    if (!game.simulating) { fpsAcc = 0; fpsCount = 0; return; }

    // A tab that was backgrounded comes back with a huge `raw`; clamping the
    // simulation step keeps enemies from teleporting through walls on return.
    const dt = Math.min(raw, 0.05);

    const t0 = performance.now();
    try {
      game.update(dt);
      // update() can end the run (death reveal, a pause); re-check before
      // drawing a world that may no longer have a player in it.
      if (game.simulating && game.player) game.render(dt);
    } catch (err) {
      // Losing the context mid-frame is expected and recoverable; the
      // webglcontextlost handler has already put us into the waiting state.
      if (err instanceof ContextLostError || contextLost()) {
        game.gpuLost = true;
        return;
      }
      fatal(err);
      return;
    }
    const ms = performance.now() - t0;
    game.adapt(ms);

    fpsAcc += raw; fpsCount++;
    if (fpsAcc > 0.5) {
      $('fps').textContent =
        `${Math.round(fpsCount / fpsAcc)} FPS  ·  ${(game.renderer.quality.scale * 100) | 0}% RES  ` +
        `·  ${game.renderer.width}x${game.renderer.height}  ·  ${game.level.batchCount} batches`;
      fpsAcc = 0; fpsCount = 0;
    }
  };
  requestAnimationFrame(loop);
}

async function boot() {
  // One frame so the loading screen in the markup is actually on the glass
  // before the context creation blocks the thread.
  await nextPaint();

  let game;
  try {
    game = new Game();
  } catch (err) {
    fatal(err);
    return;
  }
  window.__game = game;   // handy for debugging from the console

  game.setState(S.MENU);
  startLoop(game);
  // No wait before loading: the first slice is scheduled through the event
  // loop, so the menu gets painted between it and this frame either way.
  game.load().catch((err) => {
    // Losing the context part way through the build is recoverable — the
    // restore handler rebuilds the world itself — so it must not land on the
    // fatal screen the way a real shader error should.
    if (err instanceof ContextLostError || contextLost()) return;
    fatal(err);
  });
}

boot();
