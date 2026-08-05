// AABB world: swept box movement and ray queries, over a uniform XZ grid.

export function overlaps(min, max, b) {
  return min[0] < b.max[0] && max[0] > b.min[0] &&
    min[1] < b.max[1] && max[1] > b.min[1] &&
    min[2] < b.max[2] && max[2] > b.min[2];
}

// ---------------------------------------------------------------------------
// Broadphase. The map has several hundred colliders and every enemy runs a
// line-of-sight ray plus three swept-box moves per frame, so testing all of
// them every time is the single easiest thing to get wrong performance-wise.
// A flat uniform grid over XZ turns that into a handful of candidates.
const CELL = 8;

export class ColliderGrid {
  constructor(colliders) {
    this.all = colliders;
    this.cell = CELL;
    this._boxOut = [];
    this._rayOut = [];
    this._stamp = new Int32Array(colliders.length);
    this._tick = 0;
    this.nx = 0; this.nz = 0;
    if (!colliders.length) return;

    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const c of colliders) {
      if (c.min[0] < minX) minX = c.min[0];
      if (c.min[2] < minZ) minZ = c.min[2];
      if (c.max[0] > maxX) maxX = c.max[0];
      if (c.max[2] > maxZ) maxZ = c.max[2];
    }
    this.minX = minX; this.minZ = minZ; this.maxX = maxX; this.maxZ = maxZ;
    this.nx = Math.max(1, Math.ceil((maxX - minX) / CELL));
    this.nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL));
    this.cells = new Array(this.nx * this.nz);
    for (let i = 0; i < this.cells.length; i++) this.cells[i] = [];
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      const x0 = this.cx(c.min[0]), x1 = this.cx(c.max[0]);
      const z0 = this.cz(c.min[2]), z1 = this.cz(c.max[2]);
      for (let z = z0; z <= z1; z++) {
        const row = z * this.nx;
        for (let x = x0; x <= x1; x++) this.cells[row + x].push(i);
      }
    }
  }

  cx(x) { return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.minX) / this.cell))); }
  cz(z) { return Math.min(this.nz - 1, Math.max(0, Math.floor((z - this.minZ) / this.cell))); }

  // Colliders whose cells overlap the given AABB. The result array is reused,
  // so consume it before issuing another query of the same kind.
  queryBox(min, max) {
    const out = this._boxOut; out.length = 0;
    if (!this.nx) return out;
    if (max[0] < this.minX || min[0] > this.maxX || max[2] < this.minZ || min[2] > this.maxZ) return out;
    const stamp = this._stamp, tick = ++this._tick;
    const x0 = this.cx(min[0]), x1 = this.cx(max[0]);
    const z0 = this.cz(min[2]), z1 = this.cz(max[2]);
    for (let z = z0; z <= z1; z++) {
      const row = z * this.nx;
      for (let x = x0; x <= x1; x++) {
        const cell = this.cells[row + x];
        for (let k = 0; k < cell.length; k++) {
          const i = cell[k];
          if (stamp[i] === tick) continue;
          stamp[i] = tick;
          out.push(this.all[i]);
        }
      }
    }
    return out;
  }

  // Colliders in the cells a ray passes through, gathered by 2D DDA. This is
  // conservative: it never drops a collider the ray could hit, it just avoids
  // testing the far side of the map.
  queryRay(ro, rd, maxT) {
    const out = this._rayOut; out.length = 0;
    if (!this.nx) return out;
    const stamp = this._stamp, tick = ++this._tick;
    const dx = rd[0], dz = rd[2];

    // clip the ray against the grid's XZ bounds
    let t0 = 0, t1 = maxT;
    if (Math.abs(dx) < 1e-9) {
      if (ro[0] < this.minX || ro[0] > this.maxX) return out;
    } else {
      const inv = 1 / dx;
      let a = (this.minX - ro[0]) * inv, b = (this.maxX - ro[0]) * inv;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
    }
    if (Math.abs(dz) < 1e-9) {
      if (ro[2] < this.minZ || ro[2] > this.maxZ) return out;
    } else {
      const inv = 1 / dz;
      let a = (this.minZ - ro[2]) * inv, b = (this.maxZ - ro[2]) * inv;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
    }
    if (t0 > t1) return out;

    const cell = this.cell;
    const sx = ro[0] + dx * t0, sz = ro[2] + dz * t0;
    let ix = this.cx(sx), iz = this.cz(sz);
    // NaN-safe: the clamps in cx/cz pass NaN straight through, and a NaN index
    // reads undefined out of the cell array and throws in the walk below. One
    // comparison per query buys "this ray finds nothing" instead of a crash
    // that would end the run.
    if (!(ix >= 0) || !(iz >= 0)) return out;
    const stepX = dx > 1e-9 ? 1 : dx < -1e-9 ? -1 : 0;
    const stepZ = dz > 1e-9 ? 1 : dz < -1e-9 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(cell / dx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(cell / dz) : Infinity;
    let tMaxX = Infinity, tMaxZ = Infinity;
    if (stepX > 0) tMaxX = t0 + ((this.minX + (ix + 1) * cell) - sx) / dx;
    else if (stepX < 0) tMaxX = t0 + ((this.minX + ix * cell) - sx) / dx;
    if (stepZ > 0) tMaxZ = t0 + ((this.minZ + (iz + 1) * cell) - sz) / dz;
    else if (stepZ < 0) tMaxZ = t0 + ((this.minZ + iz * cell) - sz) / dz;

    for (;;) {
      const c = this.cells[iz * this.nx + ix];
      for (let k = 0; k < c.length; k++) {
        const i = c[k];
        if (stamp[i] === tick) continue;
        stamp[i] = tick;
        out.push(this.all[i]);
      }
      if (tMaxX <= tMaxZ) {
        if (tMaxX > t1 || stepX === 0) break;
        ix += stepX; tMaxX += tDeltaX;
        if (ix < 0 || ix >= this.nx) break;
      } else {
        if (tMaxZ > t1 || stepZ === 0) break;
        iz += stepZ; tMaxZ += tDeltaZ;
        if (iz < 0 || iz >= this.nz) break;
      }
    }
    return out;
  }
}

// Both a bare array and a ColliderGrid are accepted anywhere a "world" is
// asked for, so the level can hand over a grid without every call site caring.
function nearBox(world, min, max) {
  return world.queryBox ? world.queryBox(min, max) : world;
}
function nearRay(world, ro, rd, maxT) {
  return world.queryRay ? world.queryRay(ro, rd, maxT) : world;
}

// Moves an axis-aligned body one axis at a time and pushes it out of anything
// it ends up inside. Returns { grounded, hitCeiling, blocked }.
const _qmin = [0, 0, 0], _qmax = [0, 0, 0];
export function moveBody(body, world, dx, dy, dz) {
  const r = body.radius, hh = body.height;
  let grounded = false, hitCeiling = false, blocked = false;
  const min = [0, 0, 0], max = [0, 0, 0];

  const refresh = () => {
    min[0] = body.pos[0] - r; min[1] = body.pos[1]; min[2] = body.pos[2] - r;
    max[0] = body.pos[0] + r; max[1] = body.pos[1] + hh; max[2] = body.pos[2] + r;
  };

  const axis = (i, amount) => {
    if (amount === 0) return;
    body.pos[i] += amount;
    refresh();
    // Gather once from a padded swept box: resolution can shove the body a
    // little further than the raw move, and step-up can lift it onto a ledge.
    const pad = Math.abs(amount) + 0.8;
    _qmin[0] = min[0] - pad; _qmin[1] = min[1] - pad; _qmin[2] = min[2] - pad;
    _qmax[0] = max[0] + pad; _qmax[1] = max[1] + pad; _qmax[2] = max[2] + pad;
    const list = nearBox(world, _qmin, _qmax);
    for (let k = 0; k < list.length; k++) {
      const c = list[k];
      if (!overlaps(min, max, c)) continue;
      if (i === 1) {
        if (amount > 0) { body.pos[1] = c.min[1] - hh - 1e-4; hitCeiling = true; }
        else { body.pos[1] = c.max[1] + 1e-4; grounded = true; }
      } else {
        // step up over low ledges instead of hard-stopping
        const stepTop = c.max[1];
        if (stepTop - body.pos[1] <= 0.62 && stepTop - body.pos[1] > 0) {
          body.pos[1] = stepTop + 1e-4;
          grounded = true;
        } else if (amount > 0) {
          body.pos[i] = c.min[i] - r - 1e-4;
          blocked = true;
        } else {
          body.pos[i] = c.max[i] + r + 1e-4;
          blocked = true;
        }
      }
      refresh();
    }
  };

  axis(0, dx);
  axis(2, dz);
  axis(1, dy);

  if (body.pos[1] <= 0) { body.pos[1] = 0; grounded = true; }
  return { grounded, hitCeiling, blocked };
}

// Slab test. Returns hit distance along dir, or -1.
export function rayAABB(ro, rd, box, maxT) {
  let tmin = 0, tmax = maxT;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(rd[i]) < 1e-8) {
      if (ro[i] < box.min[i] || ro[i] > box.max[i]) return -1;
    } else {
      const inv = 1 / rd[i];
      let t1 = (box.min[i] - ro[i]) * inv;
      let t2 = (box.max[i] - ro[i]) * inv;
      if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
      if (t1 > tmin) tmin = t1;
      if (t2 < tmax) tmax = t2;
      if (tmin > tmax) return -1;
    }
  }
  return tmin;
}

const _n = [0, 0, 0];
export function boxNormal(box, p) {
  const cx = (box.min[0] + box.max[0]) / 2, cy = (box.min[1] + box.max[1]) / 2, cz = (box.min[2] + box.max[2]) / 2;
  const ex = (box.max[0] - box.min[0]) / 2, ey = (box.max[1] - box.min[1]) / 2, ez = (box.max[2] - box.min[2]) / 2;
  const dx = (p[0] - cx) / ex, dy = (p[1] - cy) / ey, dz = (p[2] - cz) / ez;
  const ax = Math.abs(dx), ay = Math.abs(dy), az = Math.abs(dz);
  _n[0] = _n[1] = _n[2] = 0;
  if (ax >= ay && ax >= az) _n[0] = Math.sign(dx);
  else if (ay >= az) _n[1] = Math.sign(dy);
  else _n[2] = Math.sign(dz);
  return _n;
}

// World raycast against static geometry plus the ground plane.
export function raycastWorld(ro, rd, world, maxT = 200) {
  let bestT = maxT, bestBox = null;
  const list = nearRay(world, ro, rd, maxT);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const t = rayAABB(ro, rd, c, bestT);
    if (t >= 0 && t < bestT) { bestT = t; bestBox = c; }
  }
  let normal = null;
  if (rd[1] < -1e-6) {
    const tg = -ro[1] / rd[1];
    if (tg >= 0 && tg < bestT) { bestT = tg; bestBox = null; normal = [0, 1, 0]; }
  }
  if (bestT >= maxT) return null;
  const point = [ro[0] + rd[0] * bestT, ro[1] + rd[1] * bestT, ro[2] + rd[2] * bestT];
  if (!normal) {
    const n = boxNormal(bestBox, point);
    normal = [n[0], n[1], n[2]];
  }
  return { t: bestT, point, normal, box: bestBox };
}

const _los = [0, 0, 0];
export function lineOfSight(a, b, world) {
  const d = _los;
  d[0] = b[0] - a[0]; d[1] = b[1] - a[1]; d[2] = b[2] - a[2];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (len < 1e-4) return true;
  d[0] /= len; d[1] /= len; d[2] /= len;
  const list = nearRay(world, a, d, len);
  for (let i = 0; i < list.length; i++) {
    const t = rayAABB(a, d, list[i], len);
    if (t >= 0 && t < len) return false;
  }
  return true;
}
