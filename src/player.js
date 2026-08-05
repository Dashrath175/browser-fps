// First-person controller: movement, stances, weapon handling, view model.
import * as M from './math.js';
import { moveBody } from './collision.js';
import { WEAPONS, buildWeaponModels } from './weapons.js';

const GRAVITY = 22;
const EYE_STAND = 1.62;
const EYE_CROUCH = 1.02;
const VIEWMODEL_SCALE = 0.44;

// Hip-fire field of view. Aiming narrows it toward `def.zoom`, which is what
// magnifies the world — see fov() and the compensation in submitViewModel().
export const BASE_FOV = 1.31;
const TAN_BASE = Math.tan(BASE_FOV / 2);

export class Player {
  constructor(spawn) {
    this.pos = spawn ? M.v3(spawn[0], 0, spawn[2]) : M.v3(-6, 0, 52);
    this.vel = M.v3();
    this.radius = 0.34;
    this.height = 1.76;
    this.yaw = Math.PI;
    this.pitch = 0;
    this.eyeH = EYE_STAND;
    this.grounded = true;
    this.crouch = 0;
    this.sprint = 0;

    this.hp = 100;
    this.maxHp = 100;
    this.lastHit = 99;
    this.dead = false;
    this.damageDirs = [];

    this.models = buildWeaponModels();
    this.weapons = WEAPONS.map((w) => ({
      def: w, ammo: w.mag, reserve: w.reserve,
    }));
    this.current = 0;
    this.switching = 0;
    this.fireTimer = 0;
    this.reloading = 0;
    this.ads = 0;
    this.bloom = 0;
    this.recoilPitch = 0;
    this.recoilYaw = 0;
    this.recoilVelP = 0;
    this.recoilVelY = 0;
    this.kick = 0;
    this.idleT = 0;
    // Index within the current burst, and the window after a shot in which the
    // burst is still considered live. Drives the recoil pattern.
    this.burst = 0;
    this.burstCool = 0;
    this.heat = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.bob = 0;
    this.bobAmt = 0;
    this.stepDist = 0;
    this.landDip = 0;
    this.jumpBuffer = 0;
    this.grenades = 4;
    this.grenadeCharge = 0;
    this.kills = 0;
    this.shotsFired = 0;
    this.shotsHit = 0;

    this.box = { min: [0, 0, 0], max: [0, 0, 0] };
    this.camPos = M.v3();
    this.forward = M.v3();
    this.right = M.v3();
    this.up = M.v3();
    this.camToWorld = M.mat4();
    this.view = M.mat4();
    this._local = M.mat4();

    // Seed the camera basis. updateWeapon() runs before updateCamera() in the
    // frame, so a shot fired on the very first tick would otherwise normalise a
    // zero-length `forward` into NaN — which propagates into the collider grid's
    // cell index and throws deep inside the broadphase.
    M.set3(this.forward, Math.sin(this.yaw), 0, Math.cos(this.yaw));
    M.set3(this.right, -Math.cos(this.yaw), 0, Math.sin(this.yaw));
    M.set3(this.up, 0, 1, 0);
    M.set3(this.camPos, this.pos[0], this.pos[1] + this.eyeH, this.pos[2]);
    const c = this.camToWorld;
    c[0] = this.right[0]; c[1] = this.right[1]; c[2] = this.right[2]; c[3] = 0;
    c[4] = this.up[0]; c[5] = this.up[1]; c[6] = this.up[2]; c[7] = 0;
    c[8] = -this.forward[0]; c[9] = -this.forward[1]; c[10] = -this.forward[2]; c[11] = 0;
    c[12] = this.camPos[0]; c[13] = this.camPos[1]; c[14] = this.camPos[2]; c[15] = 1;
    M.invert(this.view, c);
  }

  get weapon() { return this.weapons[this.current]; }
  get def() { return this.weapons[this.current].def; }

  // Single source of truth for the camera FOV. submitViewModel() reads it back
  // to cancel the ADS magnification out of the weapon, so the two must not be
  // allowed to drift apart.
  fov() { return M.lerp(BASE_FOV, BASE_FOV * this.def.zoom, this.ads); }

  // The view models are GPU meshes; a context restore invalidates them while
  // the ammo counts and weapon state around them stay perfectly valid.
  rebuildModels() { this.models = buildWeaponModels(); }

  // Kept the same width as the collision radius; when the hitbox was wider
  // than the body, enemies could tag the player a few cm around a corner.
  updateBox() {
    const r = this.radius;
    this.box.min[0] = this.pos[0] - r; this.box.max[0] = this.pos[0] + r;
    this.box.min[1] = this.pos[1]; this.box.max[1] = this.pos[1] + this.height * (1 - this.crouch * 0.38);
    this.box.min[2] = this.pos[2] - r; this.box.max[2] = this.pos[2] + r;
  }

  look(dx, dy, sens) {
    const scale = M.lerp(1, this.def.zoom * 1.2, this.ads);
    this.yaw -= dx * sens * scale;
    this.pitch = M.clamp(this.pitch - dy * sens * scale, -1.5, 1.5);
    this.swayX = M.clamp(this.swayX + dx * 0.02, -1.4, 1.4);
    this.swayY = M.clamp(this.swayY + dy * 0.02, -1.4, 1.4);
  }

  update(dt, input, game) {
    if (this.dead) {
      this.updateCamera(dt, game);
      return;
    }

    // ---- stance ----
    const wantCrouch = input.crouch ? 1 : 0;
    this.crouch = M.smooth(this.crouch, wantCrouch, 12, dt);
    const moving = input.mx !== 0 || input.mz !== 0;
    const wantSprint = input.sprint && moving && input.mz > 0 && !input.ads && this.crouch < 0.4 ? 1 : 0;
    if (wantSprint && this.reloading <= 0) this.sprint = M.smooth(this.sprint, 1, 8, dt);
    else this.sprint = M.smooth(this.sprint, 0, 14, dt);

    // ---- movement ----
    const sp = M.lerp(M.lerp(4.7, 7.6, this.sprint), 2.3, this.crouch);
    // strafe axis matches the camera's right vector (-cos, 0, sin)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    let wx = fx * input.mz - fz * input.mx;
    let wz = fz * input.mz + fx * input.mx;
    const wl = Math.hypot(wx, wz);
    if (wl > 0.001) { wx /= wl; wz /= wl; }

    const accel = this.grounded ? 60 : 14;
    this.vel[0] = M.smooth(this.vel[0], wx * sp, accel / (this.grounded ? 6 : 22), dt);
    this.vel[2] = M.smooth(this.vel[2], wz * sp, accel / (this.grounded ? 6 : 22), dt);

    // Jump is edge-triggered and consumed immediately; a short buffer keeps the
    // "pressed just before landing" case working without the input staying
    // latched forever and firing off an unrequested hop on the next landing.
    if (input.jump) { this.jumpBuffer = 0.12; input.jump = false; }
    this.jumpBuffer = Math.max(0, this.jumpBuffer - dt);
    if (this.jumpBuffer > 0 && this.grounded) {
      this.vel[1] = 7.1;
      this.grounded = false;
      this.jumpBuffer = 0;
    }
    this.vel[1] -= GRAVITY * dt;

    const wasAir = !this.grounded;
    const res = moveBody(this, game.level.colliders,
      this.vel[0] * dt, this.vel[1] * dt, this.vel[2] * dt);
    if (res.grounded) {
      if (wasAir && this.vel[1] < -6) {
        this.landDip = M.clamp(-this.vel[1] * 0.035, 0, 0.5);
        game.audio.step(1);
      }
      this.vel[1] = 0;
    }
    if (res.hitCeiling) this.vel[1] = Math.min(0, this.vel[1]);
    this.grounded = res.grounded;

    // keep the player inside the compound (bounds come from the level so the
    // clamp cannot drift out of sync with the perimeter)
    const lim = (game.level.half || 40) - 3.5;
    this.pos[0] = M.clamp(this.pos[0], -lim, lim);
    this.pos[2] = M.clamp(this.pos[2], -lim, lim);

    // footsteps
    const speed = Math.hypot(this.vel[0], this.vel[2]);
    if (this.grounded) {
      this.stepDist += speed * dt;
      const stride = M.lerp(2.05, 2.75, this.sprint);
      if (this.stepDist > stride) {
        this.stepDist = 0;
        game.audio.step(0.25 + this.sprint * 0.6);
      }
    }
    this.bobAmt = M.smooth(this.bobAmt, this.grounded ? Math.min(speed / 5.2, 1.35) : 0, 8, dt);
    this.bob += dt * speed * 1.75;

    // ---- weapon ----
    this.updateWeapon(dt, input, game);
    this.updateCamera(dt, game);

    // ---- health ----
    const D = game.difficulty;
    this.lastHit += dt;
    if (this.lastHit > D.regenDelay && this.hp < this.maxHp) {
      this.hp = Math.min(this.maxHp, this.hp + D.regenRate * dt);
    }
    for (let i = this.damageDirs.length - 1; i >= 0; i--) {
      this.damageDirs[i].life -= dt;
      if (this.damageDirs[i].life <= 0) this.damageDirs.splice(i, 1);
    }
    this.updateBox();
  }

  updateWeapon(dt, input, game) {
    const def = this.def;
    const w = this.weapon;

    // Edge-triggered inputs are consumed unconditionally, before any of the
    // early returns below. Leaving them latched meant a semi-auto weapon fired
    // by itself the instant a reload or weapon switch finished, and a reload
    // requested on a full magazine went off as soon as one round was spent.
    const firePressed = input.firePressed;
    const reloadPressed = input.reload;
    input.firePressed = false;
    input.reload = false;

    this.fireTimer -= dt;
    this.idleT += dt;
    this.landDip = M.smooth(this.landDip, 0, 8, dt);
    this.swayX = M.smooth(this.swayX, 0, 9, dt);
    this.swayY = M.smooth(this.swayY, 0, 9, dt);
    this.bloom = Math.max(0, this.bloom - dt * 0.07);

    // Let go of the trigger for a moment and the recoil pattern starts over.
    this.burstCool -= dt;
    if (this.burstCool <= 0) this.burst = 0;

    // Barrel heat: builds while firing, and wisps smoke off as it bleeds away.
    this.heat = Math.max(0, this.heat - dt * 0.32);
    if (this.heat > 0.45 && Math.random() < dt * 14 * this.heat) {
      const mz = this.muzzleWorld();
      game.fx.barrelSmoke(mz[0], mz[1], mz[2], this.heat);
    }

    // view kick recovery (spring)
    this.recoilVelP += (-this.recoilPitch * 130 - this.recoilVelP * 17) * dt;
    this.recoilPitch += this.recoilVelP * dt;
    this.recoilVelY += (-this.recoilYaw * 130 - this.recoilVelY * 17) * dt;
    this.recoilYaw += this.recoilVelY * dt;
    this.kick = M.smooth(this.kick, 0, 13, dt);

    if (this.switching > 0) {
      this.switching -= dt;
      return;
    }

    const wantAds = input.ads && this.reloading <= 0 && this.sprint < 0.4;
    this.ads = M.smooth(this.ads, wantAds ? 1 : 0, def.adsSpeed, dt);

    if (this.reloading > 0) {
      this.reloading -= dt;
      if (this.reloading <= 0) {
        const need = def.mag - w.ammo;
        const take = Math.min(need, w.reserve);
        w.ammo += take;
        w.reserve -= take;
      }
      return;
    }

    if (reloadPressed && w.ammo < def.mag && w.reserve > 0) {
      this.reloading = def.reload;
      game.audio.reload();
      return;
    }

    const canFire = this.fireTimer <= 0 && this.sprint < 0.5;
    const wantFire = def.auto ? input.fire : firePressed;
    if (wantFire && canFire) {
      if (w.ammo <= 0) {
        game.audio.click(220, 0.04, 0.1);
        this.fireTimer = 0.25;
        if (w.reserve > 0) { this.reloading = def.reload; game.audio.reload(); }
      } else {
        this.fire(game);
      }
    }
  }

  fire(game) {
    const def = this.def, w = this.weapon;
    w.ammo--;
    this.fireTimer = def.interval;
    this.shotsFired++;

    const moving = Math.hypot(this.vel[0], this.vel[2]) > 1.2;
    let spread = M.lerp(def.spread, def.spreadAds, this.ads);
    if (moving) spread = M.lerp(spread, def.spreadMove, 0.7 * (1 - this.ads * 0.6));
    if (!this.grounded) spread *= 1.8;
    spread += this.bloom;
    this.bloom = Math.min(def.bloomMax, this.bloom + def.bloom);

    const origin = [this.camPos[0], this.camPos[1], this.camPos[2]];
    const mz = this.muzzleWorld();

    for (let p = 0; p < def.pellets; p++) {
      const dir = [
        this.forward[0] + this.right[0] * M.rand(-spread, spread) + this.up[0] * M.rand(-spread, spread),
        this.forward[1] + this.right[1] * M.rand(-spread, spread) + this.up[1] * M.rand(-spread, spread),
        this.forward[2] + this.right[2] * M.rand(-spread, spread) + this.up[2] * M.rand(-spread, spread),
      ];
      // `|| 1` rather than a bare divide: a degenerate direction here would
      // produce NaN, and a NaN ray silently corrupts the collider broadphase.
      const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
      dir[0] /= l; dir[1] /= l; dir[2] /= l;
      game.shootRay(origin, dir, def, mz, p === 0);
    }

    // Recoil. The horizontal component used to be pure noise per shot, which
    // makes a spray impossible to learn. Instead the muzzle climbs hard on the
    // first rounds and then wanders to a side that holds for several shots, so
    // a burst has a shape the player can read and counter.
    const adsScale = M.lerp(1, 0.62, this.ads);
    const climb = 1 / (1 + this.burst * 0.055);
    const drift = Math.sin(this.burst * 0.72) * 0.62 + M.rand(-0.32, 0.32);
    this.recoilVelP += def.recoil * 0.030 * adsScale * 60 * climb;
    this.recoilVelY += drift * def.recoilH * 0.018 * adsScale * 60;
    this.kick = Math.min(1.6, this.kick + 0.35 + def.recoil * 0.09);
    this.burst++;
    this.burstCool = Math.max(0.26, def.interval * 2.2);
    this.heat = Math.min(1.6, this.heat + (def.auto ? 0.085 : 0.20));

    game.fx.muzzle(mz[0], mz[1], mz[2], this.forward[0], this.forward[1], this.forward[2],
      def.id === 'shotgun' ? 1.5 : def.id === 'sniper' ? 1.35 : 1);
    game.fx.shell(
      mz[0] - this.forward[0] * 0.5 + this.right[0] * 0.1,
      mz[1] - this.forward[1] * 0.5 + this.right[1] * 0.1 + 0.02,
      mz[2] - this.forward[2] * 0.5 + this.right[2] * 0.1,
      this.forward[0], this.forward[1], this.forward[2],
      this.right[0], this.right[1], this.right[2]);
    game.audio.shot(def.sound);
    game.fx.shakes = Math.max(game.fx.shakes, def.recoil * 0.08);
  }

  switchTo(i, game) {
    if (i === this.current || i < 0 || i >= this.weapons.length) return;
    if (this.switching > 0) return;
    this.current = i;
    this.switching = 0.45;
    this.reloading = 0;
    this.ads = 0;
    game.audio.click(420, 0.05, 0.1);
  }

  takeDamage(amount, fromPos, game) {
    if (this.dead) return;
    this.hp -= amount;
    this.lastHit = 0;
    game.audio.hurt();
    game.fx.shakes = Math.max(game.fx.shakes, 0.55);
    game.renderer.hitFlash = Math.min(0.30, game.renderer.hitFlash + 0.07 + amount * 0.009);
    const ang = Math.atan2(fromPos[0] - this.pos[0], fromPos[2] - this.pos[2]);
    this.damageDirs.push({ ang, life: 1.4 });
    if (this.hp <= 0) {
      this.hp = 0;
      this.dead = true;
      game.onPlayerDeath();
    }
  }

  // ---- camera & view model ------------------------------------------------
  updateCamera(dt, game) {
    const eyeTarget = M.lerp(EYE_STAND, EYE_CROUCH, this.crouch);
    this.eyeH = M.smooth(this.eyeH, eyeTarget, 14, dt);

    const shake = game.fx.shakes;
    const t = game.time;
    const sh = shake * shake * 0.055;
    const pitch = this.pitch + this.recoilPitch + Math.sin(t * 47) * sh;
    const yaw = this.yaw + this.recoilYaw + Math.cos(t * 39) * sh;

    const bobX = Math.cos(this.bob) * 0.035 * this.bobAmt * (1 - this.ads * 0.85);
    const bobY = Math.abs(Math.sin(this.bob)) * 0.030 * this.bobAmt * (1 - this.ads * 0.85);
    const roll = Math.cos(this.bob) * 0.012 * this.bobAmt + this.recoilYaw * 0.35;

    const cp = Math.cos(pitch), spp = Math.sin(pitch);
    M.set3(this.forward, Math.sin(yaw) * cp, spp, Math.cos(yaw) * cp);
    M.norm3(this.forward, this.forward);
    // right-handed camera frame: right = normalize(forward x worldUp)
    M.set3(this.right, -Math.cos(yaw), 0, Math.sin(yaw));
    // up = right x forward, then roll tilts the up/right pair
    const upx = this.right[1] * this.forward[2] - this.right[2] * this.forward[1];
    const upy = this.right[2] * this.forward[0] - this.right[0] * this.forward[2];
    const upz = this.right[0] * this.forward[1] - this.right[1] * this.forward[0];
    const cr = Math.cos(roll), sr = Math.sin(roll);
    const rx = this.right[0] * cr + upx * sr, ry = this.right[1] * cr + upy * sr, rz = this.right[2] * cr + upz * sr;
    const ux = upx * cr - this.right[0] * sr, uy = upy * cr - this.right[1] * sr, uz = upz * cr - this.right[2] * sr;
    M.set3(this.right, rx, ry, rz);
    M.set3(this.up, ux, uy, uz);

    M.set3(this.camPos,
      this.pos[0] + this.right[0] * bobX,
      this.pos[1] + this.eyeH + bobY - this.landDip - (this.dead ? 1.1 : 0),
      this.pos[2] + this.right[2] * bobX);

    // camera-to-world basis (columns: right, up, -forward, pos)
    const c = this.camToWorld;
    c[0] = this.right[0]; c[1] = this.right[1]; c[2] = this.right[2]; c[3] = 0;
    c[4] = this.up[0]; c[5] = this.up[1]; c[6] = this.up[2]; c[7] = 0;
    c[8] = -this.forward[0]; c[9] = -this.forward[1]; c[10] = -this.forward[2]; c[11] = 0;
    c[12] = this.camPos[0]; c[13] = this.camPos[1]; c[14] = this.camPos[2]; c[15] = 1;
    M.invert(this.view, c);
  }

  // Muzzle tip in world space: gun-local -> view -> world.
  muzzleWorld() {
    const m = this.models[this.def.id].muzzle;
    const l = this._local;
    const x = l[0] * m[0] + l[4] * m[1] + l[8] * m[2] + l[12];
    const y = l[1] * m[0] + l[5] * m[1] + l[9] * m[2] + l[13];
    const z = l[2] * m[0] + l[6] * m[1] + l[10] * m[2] + l[14];
    return this.viewToWorld(x, y, z);
  }

  viewToWorld(x, y, z) {
    const c = this.camToWorld;
    return [
      c[0] * x + c[4] * y + c[8] * z + c[12],
      c[1] * x + c[5] * y + c[9] * z + c[13],
      c[2] * x + c[6] * y + c[10] * z + c[14],
    ];
  }

  // Places the current weapon in front of the camera and returns its parts.
  submitViewModel(dynamics, time) {
    if (this.dead) return;
    const def = this.def;
    // Once a magnified optic's HUD shroud is fully opaque the weapon can only
    // obstruct: the scope tube would otherwise be drawn inside its own eyepiece
    // circle. The HUD sight picture reaches full strength at ads 0.85.
    if (def.optic.shroud > 0 && this.ads > 0.88) return;
    const model = this.models[def.id];
    const g = def.grip;

    const ads = this.ads;
    const sprint = this.sprint;
    // Aiming plants the weapon: free-hand sway and muzzle climb are handed off
    // to the camera (recoilPitch/recoilYaw) so the reticle stays on the sight
    // line instead of drifting off the centre of the screen.
    const sway = 0.9 * (1 - ads * 0.93);
    const hold = 1 - ads * 0.92;
    const bobX = Math.cos(this.bob) * 0.020 * this.bobAmt * (1 - ads * 0.9);
    const bobY = Math.sin(this.bob * 2) * 0.014 * this.bobAmt * (1 - ads * 0.9);

    // reload dip
    const rl = this.reloading > 0 ? Math.sin(M.clamp(1 - this.reloading / def.reload, 0, 1) * Math.PI) : 0;
    const sw = this.switching > 0 ? Math.sin(M.clamp(this.switching / 0.45, 0, 1) * Math.PI) : 0;

    // The view model shares the world projection, so narrowing the FOV to aim
    // magnifies the weapon by exactly the same factor it magnifies the world —
    // 1.7x on the rifle, 6.2x through the sniper's 8x optic, which is what put
    // the sight housing across the whole screen. Shrinking the model by that
    // factor holds its apparent size constant while the world zooms past it,
    // which is what a dedicated view-model FOV would do.
    const k = Math.tan(this.fov() / 2) / TAN_BASE;
    const s = VIEWMODEL_SCALE * k;

    // Idle hold: the operator is breathing. Purely cosmetic — the shot goes
    // down `forward`, so this never fights the player's aim. It fades out
    // almost entirely under ADS, both because you steady a shouldered weapon
    // and because a drifting 3D dot next to the HUD's centred one reads as a
    // double image.
    const idle = (1 - ads * 0.94) * (1 - sprint * 0.5);
    const idleX = Math.sin(this.idleT * 0.87) * 0.0042 * idle;
    const idleY = Math.sin(this.idleT * 1.43 + 1.1) * 0.0034 * idle;

    // ADS brings the optic's reticle onto the screen centre. The offset comes
    // from the optic itself, so changing a sight's geometry cannot silently
    // leave the sight picture misaligned. It scales with the model: the reticle
    // sits at model-space y, so cancelling it needs the same factor.
    const adsPos = def.optic.ads;
    const x = M.lerp(g[0], adsPos[0] * k, ads) - this.swayX * 0.045 * sway + bobX + idleX;
    const y = M.lerp(g[1], adsPos[1] * k, ads) - this.swayY * 0.035 * sway + bobY + idleY
      - rl * 0.22 - sw * 0.30 - sprint * 0.10 + this.landDip * 0.4;
    const z = M.lerp(g[2], adsPos[2], ads) + this.kick * 0.10 + rl * 0.06 + sw * 0.12;

    const rotX = (this.swayY * 0.10 * sway + this.kick * 0.16) * hold + rl * 0.55 + sw * 0.7;
    const rotY = (-this.swayX * 0.16 * sway) * hold + sprint * 0.55 + rl * 0.25;
    const rotZ = (this.swayX * 0.09 * sway) * hold - sprint * 0.35 - rl * 0.3
      + Math.sin(this.idleT * 0.63) * 0.010 * idle;

    M.compose(this._local, [x, y, z], rotX, rotY, rotZ, s, s, s);
    for (const p of model.parts) {
      p.prevModel.set(p.model);
      M.mul(p.model, this.camToWorld, this._local);
      dynamics.push(p);
    }
  }
}
