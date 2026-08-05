// Pooled particles, tracers, decals and short-lived dynamic lights.
import { rand } from './math.js';

const MAX_PARTICLES = 2200;
const MAX_DECALS = 420;
// Ambient dust: a fixed set of motes that wrap around the player rather than
// spawning and dying, so the effect is permanent but costs nothing to sustain.
const DUST_COUNT = 190;
const DUST_R = 16;

export class Effects {
  constructor() {
    this.pool = [];
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.pool.push({
        alive: false, p: [0, 0, 0], v: [0, 0, 0], life: 0, max: 1, size: 0.1, grow: 0,
        r: 1, g: 1, b: 1, i: 1, drag: 1, grav: 0, shape: 0, fade: 1,
        // tumble > 0 makes the particle flash as it spins, which is what sells
        // a shell casing catching the light on its way out of the ejection port
        tumble: 0, tumbleRate: 0,
      });
    }
    this.cursor = 0;
    this.tracers = [];
    this.decals = [];
    this.lights = [];
    this.tracerPool = [];
    this.lightPool = [];
    this.decalCursor = 0;
    this.shakes = 0;
  }

  // Wipes the world state without touching the pools. Starting a run used to
  // build a whole new Effects — 2200 fresh particle objects, plus everything the
  // old one held, handed to the GC on the one frame that can least afford it.
  // The ambient dust is deliberately kept: it is camera-relative and identical
  // between runs.
  reset() {
    for (const p of this.pool) p.alive = false;
    this.cursor = 0;
    for (const t of this.tracers) this.tracerPool.push(t);
    this.tracers.length = 0;
    for (const l of this.lights) this.lightPool.push(l);
    this.lights.length = 0;
    this.decals.length = 0;
    this.decalCursor = 0;
    this.shakes = 0;
  }

  spawn(opts) {
    // ring buffer: the oldest particle is recycled when we run out
    for (let n = 0; n < 8; n++) {
      const p = this.pool[this.cursor];
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;
      if (!p.alive || n === 7) {
        p.alive = true;
        p.p[0] = opts.x; p.p[1] = opts.y; p.p[2] = opts.z;
        p.v[0] = opts.vx || 0; p.v[1] = opts.vy || 0; p.v[2] = opts.vz || 0;
        p.max = p.life = opts.life;
        p.size = opts.size;
        p.grow = opts.grow || 0;
        p.r = opts.r; p.g = opts.g; p.b = opts.b;
        p.i = opts.i ?? 1;
        p.drag = opts.drag ?? 2;
        p.grav = opts.grav ?? 0;
        p.shape = opts.shape ?? 0;
        p.fade = opts.fade ?? 1;
        p.tumbleRate = opts.tumble ?? 0;
        p.tumble = Math.random() * 6.28;
        return p;
      }
    }
  }

  // Lights, tracers and decals are all short-lived and spawned in bursts during
  // a firefight. They used to allocate a fresh object (and two or three arrays)
  // per event and be removed with splice(), which is O(n) and leaves the GC
  // collecting hundreds of small objects a second. All three now recycle from a
  // free list and compact in place instead.
  light(x, y, z, r, g, b, intensity, radius, life) {
    const l = this.lightPool.pop() || { pos: [0, 0, 0], color: [0, 0, 0], intensity: 0, radius: 0, life: 0, max: 0 };
    l.pos[0] = x; l.pos[1] = y; l.pos[2] = z;
    l.color[0] = r; l.color[1] = g; l.color[2] = b;
    l.intensity = intensity; l.radius = radius; l.life = l.max = life;
    this.lights.push(l);
  }

  tracer(p0, p1, r, g, b, speed = 260) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    const t = this.tracerPool.pop() || { p0: [0, 0, 0], dir: [0, 0, 0], len: 0, travel: 0, speed: 0, r: 0, g: 0, b: 0, life: 0 };
    t.p0[0] = p0[0]; t.p0[1] = p0[1]; t.p0[2] = p0[2];
    t.dir[0] = dx / len; t.dir[1] = dy / len; t.dir[2] = dz / len;
    t.len = len; t.travel = 0; t.speed = speed;
    t.r = r; t.g = g; t.b = b; t.life = len / speed + 0.06;
    this.tracers.push(t);
  }

  decal(x, y, z, nx, ny, nz, size) {
    // Ring buffer rather than shift(): the old code moved the whole array down
    // one slot for every bullet hole once the cap was reached.
    const d = this.decals.length < MAX_DECALS
      ? (this.decals[this.decals.length] = {})
      : this.decals[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_DECALS;
    d.x = x; d.y = y; d.z = z;
    d.nx = nx; d.ny = ny; d.nz = nz;
    d.size = size; d.seed = Math.random(); d.life = 26;
  }

  // --- canned effects ------------------------------------------------------
  // A muzzle flash is a very short, very bright event: a white-hot core for a
  // frame or two, a dimmer amber envelope behind it, sparks, then the smoke it
  // leaves hanging. Layering those instead of drawing one big sprite is what
  // stops it reading as an orange blob stuck to the barrel.
  muzzle(x, y, z, dx, dy, dz, scale = 1) {
    this.light(x + dx * 0.9, y + dy * 0.9, z + dz * 0.9, 1.0, 0.74, 0.38, 30 * scale, 12 * scale, 0.05);
    // hot core
    this.spawn({
      x: x + dx * 0.10, y: y + dy * 0.10, z: z + dz * 0.10,
      life: 0.030, size: 0.085 * scale, grow: 1.2,
      r: 1.0, g: 0.90, b: 0.72, i: 9.0, shape: 2, drag: 6,
    });
    // amber envelope, a touch further out and slightly longer lived
    this.spawn({
      x: x + dx * 0.20, y: y + dy * 0.20, z: z + dz * 0.20,
      life: 0.055, size: 0.155 * scale, grow: 2.2,
      r: 1.0, g: 0.62, b: 0.24, i: 3.4, shape: 2, drag: 7,
    });
    for (let i = 0; i < 5; i++) {
      const s = 3.4 * scale;
      this.spawn({
        x, y, z, life: rand(0.12, 0.3), size: 0.02, grow: 0.2,
        vx: dx * rand(4, 11) + rand(-s, s) * 0.35, vy: dy * rand(4, 11) + rand(-s, s) * 0.35, vz: dz * rand(4, 11) + rand(-s, s) * 0.35,
        r: 1.0, g: 0.55, b: 0.18, i: 6, shape: 1, drag: 4, grav: -5,
      });
    }
    this.spawn({
      x: x + dx * 0.5, y: y + dy * 0.5, z: z + dz * 0.5, life: rand(0.5, 0.9), size: 0.18, grow: 1.1,
      vx: dx * 1.6 + rand(-0.3, 0.3), vy: dy * 1.6 + 0.5, vz: dz * 1.6 + rand(-0.3, 0.3),
      r: 0.32, g: 0.33, b: 0.36, i: 0.30, shape: 3, drag: 1.4,
    });
  }

  // Smoke curling off a hot barrel between bursts.
  barrelSmoke(x, y, z, heat) {
    this.spawn({
      x: x + rand(-0.02, 0.02), y, z: z + rand(-0.02, 0.02),
      life: rand(0.8, 1.5), size: 0.045, grow: 0.30,
      vx: rand(-0.12, 0.12), vy: rand(0.28, 0.55), vz: rand(-0.12, 0.12),
      r: 0.34, g: 0.34, b: 0.36, i: 0.11 * Math.min(1, heat), shape: 3, drag: 0.8, fade: 1.6,
    });
  }

  impact(x, y, z, nx, ny, nz, kind = 'hard') {
    if (kind === 'flesh') {
      for (let i = 0; i < 12; i++) {
        this.spawn({
          x, y, z, life: rand(0.25, 0.6), size: rand(0.03, 0.07), grow: 0.4,
          vx: nx * rand(1, 4) + rand(-2, 2), vy: ny * rand(1, 4) + rand(-1, 3), vz: nz * rand(1, 4) + rand(-2, 2),
          r: 0.75, g: 0.05, b: 0.06, i: 1.1, shape: 0, drag: 2.5, grav: -9,
        });
      }
      this.spawn({ x, y, z, life: 0.5, size: 0.28, grow: 1.4, r: 0.4, g: 0.03, b: 0.04, i: 0.7, shape: 3, drag: 2 });
      return;
    }
    this.light(x + nx * 0.3, y + ny * 0.3, z + nz * 0.3, 1.0, 0.65, 0.3, 22, 4.5, 0.07);
    for (let i = 0; i < 9; i++) {
      this.spawn({
        x, y, z, life: rand(0.18, 0.5), size: rand(0.012, 0.03), grow: 0,
        vx: nx * rand(1.5, 6) + rand(-2.4, 2.4), vy: ny * rand(1.5, 6) + rand(-1, 3.5), vz: nz * rand(1.5, 6) + rand(-2.4, 2.4),
        r: 1.0, g: 0.62, b: 0.22, i: 5, shape: 1, drag: 1.6, grav: -14,
      });
    }
    this.spawn({
      x: x + nx * 0.05, y: y + ny * 0.05, z: z + nz * 0.05, life: rand(0.6, 1.1), size: 0.13, grow: 1.5,
      vx: nx * 1.4, vy: ny * 1.4 + 0.4, vz: nz * 1.4, r: 0.30, g: 0.29, b: 0.27, i: 0.22, shape: 3, drag: 1.6,
    });
    this.decal(x, y, z, nx, ny, nz, rand(0.09, 0.16));
  }

  explosion(x, y, z) {
    this.light(x, y + 0.6, z, 1.0, 0.62, 0.25, 900, 30, 0.55);
    this.spawn({ x, y: y + 0.4, z, life: 0.35, size: 1.1, grow: 5.5, r: 1.0, g: 0.72, b: 0.34, i: 16, shape: 2, drag: 4 });
    for (let i = 0; i < 46; i++) {
      const a = rand(0, Math.PI * 2), e = rand(-0.25, 1.0);
      const s = rand(6, 22);
      this.spawn({
        x, y: y + 0.3, z, life: rand(0.3, 0.9), size: rand(0.03, 0.09), grow: 0.3,
        vx: Math.cos(a) * s, vy: e * s * 0.8, vz: Math.sin(a) * s,
        r: 1.0, g: rand(0.4, 0.7), b: 0.16, i: 7, shape: 1, drag: 1.4, grav: -16,
      });
    }
    for (let i = 0; i < 16; i++) {
      const a = rand(0, Math.PI * 2);
      this.spawn({
        x, y: y + 0.4, z, life: rand(0.9, 1.8), size: rand(0.5, 1.1), grow: 2.4,
        vx: Math.cos(a) * rand(1, 5), vy: rand(0.6, 3.2), vz: Math.sin(a) * rand(1, 5),
        r: 0.34, g: 0.31, b: 0.30, i: 0.5, shape: 3, drag: 1.2,
      });
    }
    this.decal(x, 0.01, z, 0, 1, 0, 1.6);
    this.shakes = Math.max(this.shakes, 1.4);
  }

  // Brass out of the ejection port: thrown right and slightly up, tumbling so
  // it winks as it falls, then bouncing off the ground (handled in update()).
  shell(x, y, z, dx, dy, dz, rx, ry, rz) {
    this.spawn({
      x, y, z, life: rand(1.4, 2.1), size: 0.022, grow: 0,
      vx: rx * 2.9 + dx * 0.5 + rand(-0.4, 0.4),
      vy: rand(1.5, 2.7),
      vz: rz * 2.9 + dz * 0.5 + rand(-0.4, 0.4),
      r: 1.0, g: 0.70, b: 0.30, i: 0.62, shape: 1, drag: 0.35, grav: -17,
      fade: 0.35, tumble: rand(15, 26),
    });
  }

  // Airborne dust kept in a small ring that follows the camera. These are not
  // pooled particles: they never die, they just wrap around the player, so a
  // permanent atmospheric effect costs no allocation and no spawn churn.
  updateDust(dt, camPos, time) {
    if (!this.dust) {
      this.dust = [];
      for (let i = 0; i < DUST_COUNT; i++) {
        this.dust.push({
          x: rand(-DUST_R, DUST_R), y: rand(0.2, 5.0), z: rand(-DUST_R, DUST_R),
          ph: rand(0, 6.28), sp: rand(0.25, 0.85), size: rand(0.010, 0.028),
        });
      }
    }
    for (const d of this.dust) {
      // drift with the same wind direction the foliage uses, plus a slow bob
      d.x += (0.30 + Math.sin(time * 0.4 + d.ph) * 0.22) * d.sp * dt;
      d.z += (0.16 + Math.cos(time * 0.31 + d.ph) * 0.18) * d.sp * dt;
      d.y += Math.sin(time * 0.7 + d.ph * 2.0) * 0.10 * dt;
      // wrap into the box centred on the camera
      const rx = d.x - camPos[0], rz = d.z - camPos[2];
      if (rx > DUST_R) d.x -= DUST_R * 2; else if (rx < -DUST_R) d.x += DUST_R * 2;
      if (rz > DUST_R) d.z -= DUST_R * 2; else if (rz < -DUST_R) d.z += DUST_R * 2;
      if (d.y > 5.5) d.y = 0.2; else if (d.y < 0.15) d.y = 5.0;
    }
  }

  submitDust(renderer, camPos) {
    if (!this.dust) return;
    for (const d of this.dust) {
      // Fade out the ones nearly on top of the camera: a mote 20 cm from the
      // eye is a bright blob, not atmosphere.
      const dx = d.x - camPos[0], dy = d.y - camPos[1], dz = d.z - camPos[2];
      const dist = Math.hypot(dx, dy, dz);
      if (dist < 0.5) continue;
      const a = Math.min(1, (dist - 0.5) / 1.5) * (1 - Math.min(1, dist / DUST_R));
      if (a <= 0.01) continue;
      renderer.sprite(d.x, d.y, d.z, d.size, 1.0, 0.86, 0.68, a * 0.30, 0);
    }
  }

  update(dt) {
    for (const p of this.pool) {
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; continue; }
      const d = Math.exp(-p.drag * dt);
      p.v[0] *= d; p.v[2] *= d;
      p.v[1] = p.v[1] * d + p.grav * dt;
      p.p[0] += p.v[0] * dt; p.p[1] += p.v[1] * dt; p.p[2] += p.v[2] * dt;
      if (p.p[1] < 0.02 && p.v[1] < 0) {
        p.p[1] = 0.02;
        p.v[1] *= -0.28;
        p.v[0] *= 0.55; p.v[2] *= 0.55;
        p.tumbleRate *= 0.5;
      }
      p.size += p.grow * dt;
      if (p.tumbleRate > 0) p.tumble += p.tumbleRate * dt;
    }
    // Compact in place and recycle, rather than splicing out of the middle.
    let w = 0;
    for (let i = 0; i < this.tracers.length; i++) {
      const t = this.tracers[i];
      t.travel += t.speed * dt;
      t.life -= dt;
      if (t.life > 0) this.tracers[w++] = t;
      else this.tracerPool.push(t);
    }
    this.tracers.length = w;

    w = 0;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      l.life -= dt;
      if (l.life > 0) this.lights[w++] = l;
      else this.lightPool.push(l);
    }
    this.lights.length = w;

    // Decals live in a fixed ring, so expired ones are skipped at submit time
    // rather than removed — removing would shift every later slot and break the
    // cursor that decides which decal gets overwritten next.
    for (let i = 0; i < this.decals.length; i++) {
      if (this.decals[i].life > 0) this.decals[i].life -= dt;
    }
    this.shakes = Math.max(0, this.shakes - dt * 2.2);
  }

  submit(renderer, camPos) {
    for (const p of this.pool) {
      if (!p.alive) continue;
      const k = p.life / p.max;
      let a = Math.pow(k, p.fade) * p.i;
      // a tumbling casing only catches the light on part of its rotation
      if (p.tumbleRate > 0) a *= 0.35 + 0.65 * Math.abs(Math.sin(p.tumble));
      renderer.sprite(p.p[0], p.p[1], p.p[2], p.size, p.r, p.g, p.b, a, p.shape);
    }
    for (const t of this.tracers) {
      const head = Math.min(t.travel, t.len);
      const tail = Math.max(0, head - 7.5);
      if (head - tail < 0.02) continue;
      const p0 = [t.p0[0] + t.dir[0] * tail, t.p0[1] + t.dir[1] * tail, t.p0[2] + t.dir[2] * tail];
      const p1 = [t.p0[0] + t.dir[0] * head, t.p0[1] + t.dir[1] * head, t.p0[2] + t.dir[2] * head];
      const fade = Math.min(1, t.life * 6);
      renderer.beam(p0, p1, 0.035, t.r, t.g, t.b, 2.4 * fade, camPos, 4);
    }
    for (const d of this.decals) {
      if (d.life <= 0) continue;
      renderer.decal(d.x, d.y, d.z, d.nx, d.ny, d.nz, d.size, Math.min(1, d.life / 3) * 0.9, d.seed);
    }
    this.submitDust(renderer, camPos);
  }

  collectLights(out) {
    for (const l of this.lights) {
      const k = l.life / l.max;
      out.push({ pos: l.pos, color: l.color, intensity: l.intensity * k * k, radius: l.radius });
    }
  }
}
