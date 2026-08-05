// Hostile soldiers: procedural body, steering AI, hitboxes, death animation.
import { Mesh } from './gl.js';
import { boxGeom, mergeGeom, cylinderGeom } from './geometry.js';
import { mat4, compose, v3, dist3, clamp, rand, lerp } from './math.js';
import { moveBody, lineOfSight, rayAABB } from './collision.js';

const BOX = boxGeom();

// Jungle kit rather than urban black — at dusk, against foliage, the old flat
// dark grey read as a silhouette pasted on the scene.
const SKIN = {
  fatigue: { albedo: [0.125, 0.130, 0.088], rough: 0.88, metal: 0.0, emissive: [0, 0, 0], type: 5, detail: 1.2 },
  armor: { albedo: [0.078, 0.082, 0.070], rough: 0.50, metal: 0.15, emissive: [0, 0, 0], type: 2, detail: 0.9 },
  gun: { albedo: [0.090, 0.092, 0.100], rough: 0.40, metal: 0.5, emissive: [0, 0, 0], type: 2, detail: 0.7 },
  visor: { albedo: [0.01, 0.01, 0.01], rough: 0.1, metal: 0.0, emissive: [3.8, 0.32, 0.16], type: 4, detail: 0 },
  visorElite: { albedo: [0.01, 0.01, 0.01], rough: 0.1, metal: 0.0, emissive: [0.25, 2.8, 3.6], type: 4, detail: 0 },
};

// Shared meshes; every soldier reuses them with per-part matrices.
export function buildSoldierMeshes() {
  const part = (parts) => new Mesh(mergeGeom(parts));
  return {
    torso: part([
      { geom: BOX, t: [0, 0, 0], s: [0.46, 0.56, 0.26] },          // chest
      { geom: BOX, t: [0, -0.36, 0], s: [0.40, 0.24, 0.24] },      // waist
      { geom: BOX, t: [0, 0.04, -0.17], s: [0.34, 0.40, 0.16] },   // pack
      { geom: BOX, t: [0, 0.08, 0.15], s: [0.40, 0.34, 0.06] },    // plate
      { geom: BOX, t: [0.13, -0.10, 0.16], s: [0.10, 0.14, 0.05] },// pouch
      { geom: BOX, t: [-0.13, -0.10, 0.16], s: [0.10, 0.14, 0.05] },
      { geom: BOX, t: [0.27, 0.20, 0], s: [0.14, 0.16, 0.24] },    // shoulders
      { geom: BOX, t: [-0.27, 0.20, 0], s: [0.14, 0.16, 0.24] },
    ]),
    head: part([
      { geom: BOX, t: [0, 0, 0], s: [0.21, 0.24, 0.23] },
      { geom: BOX, t: [0, 0.10, 0], s: [0.25, 0.14, 0.27] },       // helmet
      { geom: BOX, t: [0, 0.14, -0.02], s: [0.22, 0.08, 0.24] },
      { geom: BOX, t: [0, 0.02, 0.13], s: [0.14, 0.08, 0.06] },    // nvg mount
    ]),
    visor: part([{ geom: BOX, t: [0, 0.02, 0.155], s: [0.155, 0.045, 0.02] }]),
    // Soldiers face +Z (compose() maps the +Z basis onto the facing direction).
    arms: part([
      { geom: BOX, t: [0.26, -0.02, 0.02], s: [0.13, 0.34, 0.13], rx: 0.6 },
      { geom: BOX, t: [-0.26, -0.02, 0.02], s: [0.13, 0.34, 0.13], rx: 0.6 },
      { geom: BOX, t: [0.20, -0.16, 0.24], s: [0.11, 0.11, 0.34], rx: 0 },
      { geom: BOX, t: [-0.20, -0.16, 0.24], s: [0.11, 0.11, 0.34], rx: 0 },
    ]),
    rifle: part([
      { geom: BOX, t: [0.05, -0.18, 0.40], s: [0.07, 0.11, 0.44] },
      { geom: BOX, t: [0.05, -0.15, 0.72], s: [0.045, 0.045, 0.30] },
      { geom: BOX, t: [0.05, -0.28, 0.34], s: [0.05, 0.18, 0.08] },
      { geom: BOX, t: [0.05, -0.11, 0.36], s: [0.04, 0.05, 0.16] },
    ]),
    leg: part([
      { geom: BOX, t: [0, -0.24, 0], s: [0.17, 0.50, 0.19] },
      { geom: BOX, t: [0, -0.60, 0.02], s: [0.15, 0.30, 0.17] },
      { geom: BOX, t: [0, -0.76, 0.05], s: [0.16, 0.09, 0.26] },
    ]),
  };
}

let SOLDIER = null;

export class Enemy {
  constructor(pos, wave, elite, D) {
    this.pos = v3(pos[0], 0, pos[2]);
    this.vel = v3();
    this.radius = 0.34;
    this.height = 1.78;
    this.yaw = rand(0, 6.28);
    this.aimYaw = this.yaw;
    this.diff = D;
    this.hp = this.maxHp = (elite ? 260 + wave * 26 : 100 + wave * 12) * D.hpScale;
    this.elite = elite;
    this.speed = (elite ? 3.5 : (2.5 + Math.min(wave * 0.10, 1.4)) * rand(0.9, 1.12)) * D.speedScale;
    this.state = 'hunt';
    this.fireTimer = rand(0.5, 2.2);
    this.burst = 0;
    this.dead = false;
    this.deathT = 0;
    this.fall = 0;
    this.legPhase = rand(0, 6.28);
    this.strafe = Math.random() < 0.5 ? 1 : -1;
    this.strafeTimer = rand(1, 3);
    this.recoil = 0;
    this.hitFlash = 0;
    this.accuracy = clamp(D.accuracyBase + wave * D.accuracyGain, D.accuracyBase, D.accuracyMax);
    this.damage = (elite ? 16 : 9) * D.damageScale;

    // stuck recovery: a hostile wedged on cover used to keep a wave alive
    // forever, because a wave only ends when every spawned enemy is dead
    this.stuckT = 0;
    this.lastX = this.pos[0];
    this.lastZ = this.pos[2];
    this.unstickT = 0;
    this.unstickDir = 0;
    this.stuckFails = 0;
    this.needsRelocate = false;

    this.parts = [];
    const mkPart = (mesh, mat) => {
      const p = { mesh, mat, model: mat4(), prevModel: mat4(), shadow: true };
      this.parts.push(p);
      return p;
    };
    this.pTorso = mkPart(SOLDIER.torso, elite ? SKIN.armor : SKIN.fatigue);
    this.pHead = mkPart(SOLDIER.head, SKIN.armor);
    this.pVisor = mkPart(SOLDIER.visor, elite ? SKIN.visorElite : SKIN.visor);
    this.pVisor.shadow = false;
    this.pArms = mkPart(SOLDIER.arms, elite ? SKIN.armor : SKIN.fatigue);
    this.pRifle = mkPart(SOLDIER.rifle, SKIN.gun);
    this.pLegL = mkPart(SOLDIER.leg, elite ? SKIN.armor : SKIN.fatigue);
    this.pLegR = mkPart(SOLDIER.leg, elite ? SKIN.armor : SKIN.fatigue);

    this.headBox = { min: [0, 0, 0], max: [0, 0, 0] };
    this.bodyBox = { min: [0, 0, 0], max: [0, 0, 0] };
  }

  get eye() { return [this.pos[0], this.pos[1] + 1.5, this.pos[2]]; }

  updateBoxes() {
    const r = this.radius, y = this.pos[1], sink = this.dead ? Math.min(this.fall, 1) : 0;
    const hy = lerp(1.52, 0.35, sink);
    this.headBox.min[0] = this.pos[0] - 0.16; this.headBox.max[0] = this.pos[0] + 0.16;
    this.headBox.min[1] = y + hy; this.headBox.max[1] = y + hy + 0.36;
    this.headBox.min[2] = this.pos[2] - 0.16; this.headBox.max[2] = this.pos[2] + 0.16;
    this.bodyBox.min[0] = this.pos[0] - r; this.bodyBox.max[0] = this.pos[0] + r;
    this.bodyBox.min[1] = y; this.bodyBox.max[1] = y + lerp(1.55, 0.55, sink);
    this.bodyBox.min[2] = this.pos[2] - r; this.bodyBox.max[2] = this.pos[2] + r;
  }

  hitTest(ro, rd, maxT) {
    const th = rayAABB(ro, rd, this.headBox, maxT);
    const tb = rayAABB(ro, rd, this.bodyBox, maxT);
    if (th >= 0 && (tb < 0 || th <= tb)) return { t: th, head: true };
    if (tb >= 0) return { t: tb, head: false };
    return null;
  }

  update(dt, game) {
    const player = game.player;
    this.hitFlash = Math.max(0, this.hitFlash - dt * 5);
    this.recoil = Math.max(0, this.recoil - dt * 6);

    if (this.dead) {
      this.deathT += dt;
      this.fall = Math.min(1, this.fall + dt * 3.4);
      this.vel[0] *= Math.exp(-6 * dt);
      this.vel[2] *= Math.exp(-6 * dt);
      this.pos[0] += this.vel[0] * dt;
      this.pos[2] += this.vel[2] * dt;
      this.updateBoxes();
      this.pose(dt, game);
      return;
    }

    const toP = [player.pos[0] - this.pos[0], 0, player.pos[2] - this.pos[2]];
    const d = Math.hypot(toP[0], toP[2]) || 1;
    const dir = [toP[0] / d, 0, toP[2] / d];
    const canSee = lineOfSight(this.eye, [player.pos[0], player.pos[1] + 1.3, player.pos[2]], game.level.colliders);

    // face the player once aware, otherwise face travel direction
    const wantYaw = Math.atan2(dir[0], dir[2]);
    let dy = wantYaw - this.aimYaw;
    while (dy > Math.PI) dy -= 6.28318;
    while (dy < -Math.PI) dy += 6.28318;
    this.aimYaw += dy * Math.min(1, dt * (canSee ? 7 : 2.5));
    this.yaw = this.aimYaw;

    // press the attack, then hold a strafing fighting distance
    const idealRange = this.elite ? 5.5 : 8;
    let mx = 0, mz = 0;
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) { this.strafe *= -1; this.strafeTimer = rand(1.4, 3.4); }

    if (!canSee || d > idealRange + 1.5) {
      mx = dir[0]; mz = dir[2];
    } else if (d < idealRange - 3) {
      mx = -dir[0] * 0.7; mz = -dir[2] * 0.7;
    }
    if (canSee) {
      mx += -dir[2] * this.strafe * 0.8;
      mz += dir[0] * this.strafe * 0.8;
    }

    // While unsticking, walk along the obstacle instead of into it.
    if (this.unstickT > 0) {
      this.unstickT -= dt;
      mx = Math.sin(this.unstickDir);
      mz = Math.cos(this.unstickDir);
    }

    // separation from squadmates
    for (const o of game.enemies) {
      if (o === this || o.dead) continue;
      const ox = this.pos[0] - o.pos[0], oz = this.pos[2] - o.pos[2];
      const od = Math.hypot(ox, oz);
      if (od < 1.6 && od > 0.001) { mx += (ox / od) * (1.6 - od) * 1.4; mz += (oz / od) * (1.6 - od) * 1.4; }
    }

    const ml = Math.hypot(mx, mz);
    if (ml > 0.001) { mx /= ml; mz /= ml; }
    const spd = this.speed * (canSee && d < idealRange + 1.5 ? 0.75 : 1.15);

    this.vel[1] -= 22 * dt;
    const res = moveBody(this, game.level.colliders, mx * spd * dt, this.vel[1] * dt, mz * spd * dt);
    if (res.grounded) this.vel[1] = 0;

    this.stuckCheck(dt, ml, dir);

    this.legPhase += dt * ml * spd * 2.4;
    this.updateBoxes();

    // shooting
    const D = this.diff;
    this.fireTimer -= dt;
    if (canSee && d < D.sightRange && this.fireTimer <= 0) {
      if (this.burst <= 0) {
        this.burst = this.elite ? 6 : 3 + ((Math.random() * 3) | 0);
        this.fireTimer = 0.1;
      } else {
        this.shoot(game, player);
        this.burst--;
        const gap = this.burst > 0
          ? (this.elite ? 0.10 : 0.14)
          : rand(0.9, 2.0) / (this.elite ? 1.8 : 1);
        this.fireTimer = gap / D.fireRate;
      }
    }
    this.pose(dt, game);
  }

  // A hostile that stops making progress toward the player, while still trying
  // to move, is wedged on geometry. Give it a sidestep; if that fails for long
  // enough, relocate it to a clear spot so the wave can still be finished.
  stuckCheck(dt, moveWanted, dir) {
    const moved = Math.hypot(this.pos[0] - this.lastX, this.pos[2] - this.lastZ);
    this.lastX = this.pos[0]; this.lastZ = this.pos[2];

    if (moveWanted > 0.05 && moved < 0.012) {
      this.stuckT += dt;
    } else {
      this.stuckT = Math.max(0, this.stuckT - dt * 2);
      // moving freely again, so forgive earlier failures — otherwise a
      // long-lived hostile accumulates them all match and gets relocated
      // out of a fight it was winning
      if (moved > 0.03) this.stuckFails = Math.max(0, this.stuckFails - dt * 0.5);
    }

    if (this.stuckT > 0.55 && this.unstickT <= 0) {
      // slide perpendicular to the direction it wanted to go
      const want = Math.atan2(dir[0], dir[2]);
      this.unstickDir = want + (Math.random() < 0.5 ? 1 : -1) * (1.1 + Math.random() * 0.7);
      this.unstickT = 0.7 + Math.random() * 0.5;
      this.stuckT = 0;
      this.stuckFails += 1;
    }
    if (this.stuckFails >= 6) {
      this.stuckFails = 0;
      this.needsRelocate = true;
    }
  }

  shoot(game, player) {
    const mz = [
      this.pos[0] + Math.sin(this.yaw) * 0.55 - Math.cos(this.yaw) * 0.18,
      this.pos[1] + 1.42,
      this.pos[2] + Math.cos(this.yaw) * 0.55 + Math.sin(this.yaw) * 0.18,
    ];
    const target = [player.pos[0], player.pos[1] + 1.1, player.pos[2]];
    const tx = target[0] - mz[0], ty = target[1] - mz[1], tz = target[2] - mz[2];
    const dist = Math.hypot(tx, ty, tz) || 1;

    // Angular spread, not a fixed world-space offset. The old version added a
    // constant miss distance at the target, which made hostiles *more* accurate
    // the further away they were.
    const ang = (1 - this.accuracy) * 0.085;
    const dir = [
      tx / dist + rand(-ang, ang),
      ty / dist + rand(-ang, ang) * 0.7,
      tz / dist + rand(-ang, ang),
    ];
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1;
    dir[0] /= l; dir[1] /= l; dir[2] /= l;

    this.recoil = 1;
    const reach = this.diff.sightRange + 20;
    game.fx.muzzle(mz[0], mz[1], mz[2], dir[0], dir[1], dir[2], 0.8);
    const end = [mz[0] + dir[0] * reach, mz[1] + dir[1] * reach, mz[2] + dir[2] * reach];
    game.fx.tracer(mz, end, 1.0, 0.42, 0.14, 300);
    game.audio.distantShot();

    // does the shot reach the player before hitting cover?
    const hitPlayer = rayAABB(mz, dir, player.box, reach);
    if (hitPlayer >= 0) {
      const wall = game.raycastStatic(mz, dir, hitPlayer);
      if (!wall) {
        const falloff = clamp(1 - (dist - 12) / 70, 0.40, 1);
        player.takeDamage(this.damage * falloff, this.pos, game);
      }
    }
  }

  damageAt(amount, head, dirX, dirZ, game) {
    if (this.dead) return 0;
    this.hp -= amount;
    this.hitFlash = 1;
    if (this.hp <= 0) {
      this.dead = true;
      this.vel[0] = dirX * 2.6;
      this.vel[2] = dirZ * 2.6;
      return head ? 2 : 1;
    }
    return 0;
  }

  pose(dt, game) {
    for (const p of this.parts) p.prevModel.set(p.model);

    const x = this.pos[0], y = this.pos[1], z = this.pos[2];
    const walk = Math.sin(this.legPhase);
    const walk2 = Math.sin(this.legPhase * 2);
    const dead = this.fall;
    const tip = dead * Math.PI * 0.48;
    const sink = dead * 0.62;

    // Rotating the whole soldier around its feet as it falls.
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw);
    const drop = Math.sin(tip) * 0.75;
    const bx = x + fx * drop * 0.35, bz = z + fz * drop * 0.35;
    const bodyY = y + 1.18 - sink * 0.62 + Math.abs(walk2) * 0.03 * (1 - dead);
    const lean = -tip;

    compose(this.pTorso.model, [bx, bodyY - Math.cos(tip) * 0 + (dead ? -0.55 * dead : 0), bz],
      lean, this.yaw, 0, 1, 1, 1);
    compose(this.pHead.model, [bx + fx * dead * 0.35, bodyY + 0.52 * (1 - dead * 0.55) - dead * 0.5, bz + fz * dead * 0.35],
      lean * 1.1, this.yaw, 0, 1, 1, 1);
    this.pVisor.model.set(this.pHead.model);

    const recoilKick = this.recoil * 0.14;
    compose(this.pArms.model, [bx, bodyY + 0.06 - dead * 0.55, bz], lean, this.yaw, 0, 1, 1, 1);
    compose(this.pRifle.model, [
      bx + fx * recoilKick, bodyY + 0.06 - dead * 0.55 + recoilKick * 0.2, bz + fz * recoilKick],
      lean + this.recoil * 0.12, this.yaw, 0, 1, 1, 1);

    const legSwing = (1 - dead) * walk * 0.55;
    const hipY = y + 0.92 - sink * 0.5;
    const sx = Math.cos(this.yaw) * 0.16, sz = -Math.sin(this.yaw) * 0.16;
    compose(this.pLegL.model, [bx + sx, hipY - dead * 0.45, bz + sz], legSwing + lean * 0.6, this.yaw, 0, 1, 1, 1);
    compose(this.pLegR.model, [bx - sx, hipY - dead * 0.45, bz - sz], -legSwing + lean * 0.6, this.yaw, 0, 1, 1, 1);
  }

  submit(dynamics, lights) {
    if (this.dead && this.deathT > 8) return;
    for (const p of this.parts) dynamics.push(p);
    // visor glow doubles as a small light so soldiers read in the dark
    const glow = this.dead ? Math.max(0, 1 - this.deathT * 0.6) : 1;
    if (glow > 0.01) {
      lights.push({
        pos: [this.pos[0], this.pos[1] + (this.dead ? 0.5 : 1.62), this.pos[2]],
        color: this.elite ? [0.2, 0.9, 1.0] : [1.0, 0.25, 0.12],
        intensity: 4.5 * glow, radius: 3.4,
      });
    }
  }
}

export function initEnemies(force = false) {
  if (!SOLDIER || force) SOLDIER = buildSoldierMeshes();
}

// After a context restore the shared meshes are new objects; soldiers already
// on the map still point at the dead ones and would draw nothing.
export function rebindEnemyMeshes(enemies) {
  for (const e of enemies) {
    e.pTorso.mesh = SOLDIER.torso;
    e.pHead.mesh = SOLDIER.head;
    e.pVisor.mesh = SOLDIER.visor;
    e.pArms.mesh = SOLDIER.arms;
    e.pRifle.mesh = SOLDIER.rifle;
    e.pLegL.mesh = SOLDIER.leg;
    e.pLegR.mesh = SOLDIER.leg;
  }
}
