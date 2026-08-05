// "OUTPOST BRAVO" — an extended coastal-jungle compound, lit at dusk.
//
// Everything here is static, so instead of one draw call per prop the whole map
// is baked into a handful of merged meshes keyed by material. That is what makes
// a map this size (and this much foliage) affordable: ~2900 props collapse into
// roughly 35 draws instead of 2900.

import { Mesh } from './gl.js';
import {
  boxGeom, planeGeom, cylinderGeom, sphereGeom,
  taperedCylGeom, mergeGeom,
} from './geometry.js';
import { mat4, v3, clamp } from './math.js';
import { ColliderGrid } from './collision.js';

// Half-extent of the playable area. The player is clamped just inside this and
// the perimeter berm sits on it.
export const MAP_HALF = 76;
const LAND_HALF = 100;   // where the sand plane stops and the sea takes over

// Deterministic PRNG so the compound is identical every session.
function mulberry(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// type: 0 asphalt 1 concrete 2 metal 3 wood 4 unlit 5 fabric
//       6 foliage 7 sand/dirt 8 water 9 bark 10 rock
export const MAT = {
  asphalt: { albedo: [0.115, 0.118, 0.128], rough: 0.85, metal: 0.0, emissive: [0, 0, 0], type: 0, detail: 1.0 },
  concrete: { albedo: [0.295, 0.288, 0.268], rough: 0.88, metal: 0.0, emissive: [0, 0, 0], type: 1, detail: 1.0 },
  concreteDark: { albedo: [0.185, 0.183, 0.175], rough: 0.9, metal: 0.0, emissive: [0, 0, 0], type: 1, detail: 1.0 },
  steel: { albedo: [0.46, 0.48, 0.51], rough: 0.34, metal: 0.95, emissive: [0, 0, 0], type: 2, detail: 1.0 },
  darkSteel: { albedo: [0.21, 0.22, 0.25], rough: 0.42, metal: 0.9, emissive: [0, 0, 0], type: 2, detail: 1.0 },
  rustSteel: { albedo: [0.30, 0.19, 0.12], rough: 0.72, metal: 0.45, emissive: [0, 0, 0], type: 2, detail: 1.3 },
  crate: { albedo: [0.30, 0.20, 0.105], rough: 0.82, metal: 0.0, emissive: [0, 0, 0], type: 3, detail: 1.0 },
  sandbag: { albedo: [0.285, 0.245, 0.165], rough: 0.95, metal: 0.0, emissive: [0, 0, 0], type: 5, detail: 1.4 },
  tarp: { albedo: [0.155, 0.170, 0.120], rough: 0.9, metal: 0.0, emissive: [0, 0, 0], type: 5, detail: 1.2 },

  // ground
  sand: { albedo: [0.400, 0.320, 0.215], rough: 0.94, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.7 },
  sandPale: { albedo: [0.455, 0.378, 0.262], rough: 0.93, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.65 , edge: 1},
  dirt: { albedo: [0.285, 0.205, 0.130], rough: 0.95, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.8 },
  // dirt is also the perimeter berm, which is solid geometry and must not be
  // alpha-tested; dirtPatch is the flat-quad dressing variant of it
  dirtPatch: { albedo: [0.285, 0.205, 0.130], rough: 0.95, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.8, edge: 1 },
  dirtDark: { albedo: [0.222, 0.166, 0.110], rough: 0.93, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.85 , edge: 1},
  road: { albedo: [0.330, 0.255, 0.170], rough: 0.90, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 0.95 },
  // tyre tracks: darker, packed and polished enough to catch the low sun
  tyre: { albedo: [0.235, 0.180, 0.124], rough: 0.62, metal: 0.0, emissive: [0, 0, 0], type: 7, detail: 1.05 , edge: 2},
  water: { albedo: [0.020, 0.038, 0.052], rough: 0.04, metal: 0.0, emissive: [0, 0, 0], type: 8, detail: 1.0 },
  // standing rainwater: shallow, so it keeps a little of the ground under it
  puddle: { albedo: [0.030, 0.034, 0.038], rough: 0.045, metal: 0.0, emissive: [0, 0, 0], type: 8, detail: 0.6 , edge: 1},
  rock: { albedo: [0.175, 0.166, 0.152], rough: 0.88, metal: 0.0, emissive: [0, 0, 0], type: 10, detail: 1.2 },
  rockDark: { albedo: [0.115, 0.110, 0.104], rough: 0.90, metal: 0.0, emissive: [0, 0, 0], type: 10, detail: 1.4 },
  gravel: { albedo: [0.215, 0.198, 0.172], rough: 0.93, metal: 0.0, emissive: [0, 0, 0], type: 10, detail: 1.1 , edge: 1},

  // Vegetation. `sway` is the wind amplitude in metres, applied in the vertex
  // shader (see GEOM_VS). Trunks stay put; only the foliage they carry moves.
  bark: { albedo: [0.115, 0.088, 0.062], rough: 0.92, metal: 0.0, emissive: [0, 0, 0], type: 9, detail: 1.3 },
  canopy: { albedo: [0.088, 0.150, 0.055], rough: 0.68, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.0, sway: 0.085 },
  canopyDeep: { albedo: [0.052, 0.098, 0.042], rough: 0.72, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.1, sway: 0.075 },
  canopyDry: { albedo: [0.150, 0.155, 0.058], rough: 0.70, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.0, sway: 0.090 },
  frond: { albedo: [0.105, 0.165, 0.060], rough: 0.66, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 0.9, sway: 0.130 },
  scrub: { albedo: [0.098, 0.128, 0.052], rough: 0.80, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.2, sway: 0.045 },
  grass: { albedo: [0.115, 0.140, 0.058], rough: 0.82, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.2, sway: 0.055 },
  grassDry: { albedo: [0.165, 0.152, 0.066], rough: 0.80, metal: 0.0, emissive: [0, 0, 0], type: 6, detail: 1.1, sway: 0.060 },

  // emissive
  glassLit: { albedo: [0.02, 0.02, 0.02], rough: 0.08, metal: 0.0, emissive: [1.7, 1.05, 0.46], type: 4, detail: 0 },
  neonCyan: { albedo: [0.02, 0.02, 0.02], rough: 0.2, metal: 0.0, emissive: [0.4, 3.2, 4.2], type: 4, detail: 0 },
  neonRed: { albedo: [0.02, 0.02, 0.02], rough: 0.2, metal: 0.0, emissive: [5.0, 0.35, 0.20], type: 4, detail: 0 },
  lampGlow: { albedo: [0.02, 0.02, 0.02], rough: 0.2, metal: 0.0, emissive: [5.2, 3.0, 1.1], type: 4, detail: 0 },
};

export function containerMat(rng) {
  const palette = [
    [0.30, 0.075, 0.055], [0.055, 0.13, 0.22], [0.06, 0.17, 0.10],
    [0.32, 0.24, 0.05], [0.16, 0.16, 0.18], [0.22, 0.11, 0.16],
  ];
  const c = palette[(rng() * palette.length) | 0];
  return { albedo: c, rough: 0.55, metal: 0.55, emissive: [0, 0, 0], type: 2, detail: 1.3 };
}

// Materials are compared by value, not identity, so procedurally-tinted props
// (shipping containers) still collapse into one batch per colour.
function matKey(m) {
  return `${m.type}|${m.albedo.map((v) => v.toFixed(3))}|${m.rough}|${m.metal}` +
         `|${m.emissive.map((v) => v.toFixed(2))}|${m.detail}|${m.sway ?? 0}|${m.edge ?? 0}`;
}

// Baking the compound is ~190k vertices of work, which is far too much to do
// between one frame and the next. The body is a generator: it yields a progress
// fraction at every section boundary and inside the long scatter loops, so the
// loader can spend a slice of each frame on it and leave the rest of the frame
// to the menu. buildLevel() below drives the same generator straight through
// for the callers that cannot wait (the context-restore rebuild).
export function* buildLevelSteps() {
  // Base primitives. These are only templates for merging — apart from `box`
  // and `sphere`, which dynamic props (pickups, grenades) still instance.
  const G = {
    box: boxGeom(),
    quad: planeGeom(1),
    cyl: cylinderGeom(14),
    cylLow: cylinderGeom(8),
    sphere: sphereGeom(10, 14),
    blob: sphereGeom(6, 9),
    trunk: taperedCylGeom(7, 0.52),
  };
  // Only the dynamic props (pickups, grenades) still instance a real mesh.
  const meshes = { box: new Mesh(G.box), sphere: new Mesh(G.sphere) };

  const batches = new Map();
  const colliders = [];
  const lights = [];
  const spawns = [];
  const keepOut = [];      // rectangles foliage/spawns must avoid
  const rng = mulberry(90210);

  function emit(geom, pos, scale, mat, opts = {}) {
    const shadow = opts.shadow !== false;
    const key = `${matKey(mat)}|${shadow ? 1 : 0}`;
    let b = batches.get(key);
    if (!b) { b = { mat, shadow, parts: [] }; batches.set(key, b); }
    b.parts.push({
      geom, t: pos, s: scale,
      rx: opts.rx || 0, ry: opts.ry || 0, rz: opts.rz || 0,
    });
  }

  function collide(x, y, z, w, h, d, ry = 0) {
    const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
    const ex = (w * c + d * s) / 2, ez = (w * s + d * c) / 2;
    colliders.push({ min: [x - ex, y - h / 2, z - ez], max: [x + ex, y + h / 2, z + ez] });
  }

  function addBox(x, y, z, w, h, d, mat, opts = {}) {
    emit(G.box, [x, y, z], [w, h, d], mat, opts);
    if (opts.collide !== false) collide(x, y, z, w, h, d, opts.ry || 0);
  }

  function addCyl(x, y, z, r, h, mat, opts = {}) {
    emit(opts.low ? G.cylLow : G.cyl, [x, y, z], [r * 2, h, r * 2], mat, opts);
    if (opts.collide) collide(x, y, z, r * 2, h, r * 2);
  }

  function noBuild(x, z, rx, rz) { keepOut.push({ x, z, rx, rz }); }
  function blocked(x, z, pad = 0) {
    for (const k of keepOut) {
      if (Math.abs(x - k.x) < k.rx + pad && Math.abs(z - k.z) < k.rz + pad) return true;
    }
    return false;
  }

  // ---- ground -------------------------------------------------------------
  emit(G.quad, [0, 0, 0], [LAND_HALF * 2, 1, LAND_HALF * 2], MAT.sand, { shadow: false });
  // The sea only ever reads through heavy haze, but it puts a bright strip of
  // reflected sun on the horizon which is exactly what sells the hour.
  emit(G.quad, [0, -2.2, 0], [1000, 1, 1000], MAT.water, { shadow: false });

  // main north-south haul road, with an east-west branch through the compound
  addBox(4, 0.045, 0, 11, 0.09, LAND_HALF * 2, MAT.road, { collide: false, shadow: false });
  addBox(0, 0.055, 30, LAND_HALF * 2, 0.11, 9, MAT.road, { collide: false, shadow: false });
  noBuild(4, 0, 7.5, LAND_HALF);
  noBuild(0, 30, LAND_HALF, 6.5);
  // hardstanding in the middle of the compound
  addBox(-4, 0.07, -6, 56, 0.14, 46, MAT.asphalt, { collide: false, shadow: false });

  // ---- perimeter berm + treeline wall -------------------------------------
  // An earth bank rather than a wall: it reads as terrain, blocks movement and
  // gives the treeline something to sit on.
  const R = MAP_HALF;
  for (let i = 0; i < 4; i++) {
    const ry = i * Math.PI / 2;
    const cx = Math.sin(ry) * R, cz = Math.cos(ry) * R;
    addBox(cx, 1.5, cz, R * 2 + 12, 3.0, 5.0, MAT.dirt, { ry, shadow: true });
    addBox(cx * 1.06, 2.4, cz * 1.06, R * 2 + 12, 2.4, 4.0, MAT.dirt, { ry, collide: false });
    noBuild(cx, cz, Math.abs(Math.cos(ry)) * (R + 8) + 5, Math.abs(Math.sin(ry)) * (R + 8) + 5);
  }
  yield 0.02;

  // ---- main warehouse -----------------------------------------------------
  const wh = { x: -22, z: -24, w: 30, h: 10.5, d: 20 };
  noBuild(wh.x, wh.z, wh.w / 2 + 4, wh.d / 2 + 5);
  addBox(wh.x, wh.h / 2, wh.z, wh.w, wh.h, wh.d, MAT.concrete);
  addBox(wh.x, wh.h + 0.35, wh.z, wh.w + 1.2, 0.7, wh.d + 1.2, MAT.concreteDark, { collide: false });
  for (let i = 0; i < 7; i++) {
    const wx = wh.x - wh.w / 2 + 2.6 + i * 4.2;
    for (const y of [3.6, 7.2]) {
      const on = rng() < 0.55;
      addBox(wx, y, wh.z + wh.d / 2 + 0.06, 2.2, 1.5, 0.1, on ? MAT.glassLit : MAT.darkSteel, { collide: false, shadow: false });
      if (on) lights.push({ pos: v3(wx, y, wh.z + wh.d / 2 + 1.2), color: [1.0, 0.74, 0.36], intensity: 5, radius: 8, flicker: 0 });
    }
  }
  for (let i = 0; i < 4; i++) {
    const wz = wh.z - wh.d / 2 + 2.8 + i * 4.6;
    addBox(wh.x + wh.w / 2 + 0.06, 5.4, wz, 0.1, 1.6, 2.4, rng() < 0.5 ? MAT.glassLit : MAT.darkSteel, { collide: false, shadow: false });
  }
  addBox(wh.x - 8, 12.0, wh.z - 3, 3.4, 2.4, 3.4, MAT.darkSteel, { collide: false });
  addBox(wh.x + 6, 11.6, wh.z + 2, 4.2, 1.5, 2.6, MAT.steel, { collide: false });
  addCyl(wh.x + 12, 15.0, wh.z - 7, 0.14, 9, MAT.darkSteel, { low: true });
  addBox(wh.x + 12, 19.6, wh.z - 7, 0.6, 0.1, 0.6, MAT.neonRed, { collide: false, shadow: false });
  addBox(wh.x - 3, 8.8, wh.z + wh.d / 2 + 0.12, 10.0, 1.2, 0.18, MAT.neonCyan, { collide: false, shadow: false });
  lights.push({ pos: v3(wh.x - 3, 8.2, wh.z + wh.d / 2 + 1.6), color: [0.20, 0.85, 1.0], intensity: 16, radius: 15, flicker: 0 });
  addBox(wh.x + wh.w / 2 + 0.12, 7.6, wh.z + 5, 0.18, 2.8, 0.7, MAT.neonRed, { collide: false, shadow: false });

  // loading dock + ramp
  addBox(wh.x + 5, 0.55, wh.z + wh.d / 2 + 2.6, 13, 1.1, 5.2, MAT.concreteDark);
  addBox(wh.x + 5, 1.2, wh.z + wh.d / 2 + 5.25, 13, 0.2, 0.2, MAT.steel, { collide: false });
  for (let i = 0; i < 6; i++) {
    addBox(wh.x - 4.5, 0.14 + i * 0.18, wh.z + wh.d / 2 + 5.6 + i * 0.42, 3.4, 0.2, 0.5, MAT.concreteDark);
  }
  yield 0.05;

  // ---- office block -------------------------------------------------------
  noBuild(26, 14, 12, 11);
  addBox(26, 6.5, 14, 18, 13, 15, MAT.concreteDark);
  addBox(26, 13.3, 14, 19, 0.6, 16, MAT.concrete, { collide: false });
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 3; j++) {
      const on = rng() < 0.45;
      addBox(26 - 6 + i * 3, 2.8 + j * 3.8, 14 - 7.5 - 0.06, 1.8, 1.9, 0.1,
        on ? MAT.glassLit : MAT.darkSteel, { collide: false, shadow: false });
    }
  }
  addBox(26, 14.2, 14, 2.6, 1.2, 2.6, MAT.darkSteel, { collide: false });

  // catwalk from the dock over to the offices
  for (let i = 0; i < 13; i++) {
    addBox(2 + i * 1.5, 4.6, 6, 1.4, 0.16, 2.6, MAT.darkSteel, { collide: i % 2 === 0 });
  }
  for (const zz of [4.75, 7.25]) {
    for (let i = 0; i < 7; i++) addBox(2.8 + i * 3, 5.3, zz, 0.1, 1.3, 0.1, MAT.darkSteel, { collide: false });
    addBox(11, 5.9, zz, 20, 0.1, 0.1, MAT.darkSteel, { collide: false });
  }
  for (let i = 0; i < 10; i++) {
    addBox(1.2, 0.3 + i * 0.46, 10 - i * 0.55, 2.2, 0.24, 0.62, MAT.darkSteel);
  }
  yield 0.08;

  // ---- comms mast ---------------------------------------------------------
  // The silhouette the reference leans on: an open lattice tower with panel
  // antennas and a beacon, catching the last light above the treeline.
  function addMast(mx, mz, height) {
    noBuild(mx, mz, 4, 4);
    const legs = [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]];
    for (const [ox, oz] of legs) {
      addCyl(mx + ox, height / 2, mz + oz, 0.13, height, MAT.darkSteel, { low: true, collide: true });
    }
    const levels = Math.floor(height / 2.9);
    for (let i = 0; i < levels; i++) {
      const y0 = 1.2 + i * 2.9;
      for (const [ax, az, ry] of [[0, -1.5, 0], [0, 1.5, 0], [-1.5, 0, Math.PI / 2], [1.5, 0, Math.PI / 2]]) {
        addBox(mx + ax, y0, mz + az, 3.0, 0.09, 0.09, MAT.darkSteel, { ry, collide: false });
        // diagonal brace across the same face
        const L = Math.hypot(3.0, 2.9);
        addBox(mx + ax, y0 + 1.45, mz + az, 0.08, 0.08, L, MAT.darkSteel, {
          rx: -Math.atan2(2.9, 3.0), ry: ry + Math.PI / 2, collide: false,
        });
      }
    }
    addBox(mx, height + 0.15, mz, 3.6, 0.16, 3.6, MAT.darkSteel, { collide: false });
    for (let i = 0; i < 3; i++) {
      const a = i * 2.09;
      addBox(mx + Math.cos(a) * 1.9, height - 1.6, mz + Math.sin(a) * 1.9,
        0.42, 1.5, 0.16, MAT.steel, { ry: -a, collide: false });
      addBox(mx + Math.cos(a) * 1.5, height - 4.4, mz + Math.sin(a) * 1.5,
        0.30, 0.9, 0.14, MAT.steel, { ry: -a, collide: false });
    }
    addCyl(mx, height + 1.5, mz, 0.07, 2.6, MAT.darkSteel, { low: true });
    addBox(mx, height + 2.9, mz, 0.34, 0.34, 0.34, MAT.neonRed, { collide: false, shadow: false });
    lights.push({ pos: v3(mx, height + 2.9, mz), color: [1.0, 0.16, 0.10], intensity: 26, radius: 16, flicker: 2 });
  }
  addMast(14, -50, 24);
  addMast(-56, 40, 17);
  yield 0.11;

  // ---- helipad + fuel farm (north) ---------------------------------------
  noBuild(-40, -58, 14, 14);
  addBox(-40, 0.13, -58, 22, 0.26, 22, MAT.concrete, { collide: false });
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI / 2;
    addBox(-40 + Math.cos(a) * 8.4, 0.29, -58 + Math.sin(a) * 8.4, 3.4, 0.06, 0.5, MAT.neonCyan,
      { ry: -a, collide: false, shadow: false });
  }
  addBox(-40, 0.30, -58, 5.5, 0.06, 1.1, MAT.neonCyan, { collide: false, shadow: false });
  addBox(-40, 0.30, -58, 1.1, 0.06, 5.5, MAT.neonCyan, { collide: false, shadow: false });
  lights.push({ pos: v3(-40, 1.6, -58), color: [0.25, 0.85, 1.0], intensity: 20, radius: 20, flicker: 0 });

  for (const [cx, cz] of [[-58, -46], [-58, -52], [-58, -58]]) {
    addCyl(cx, 2.2, cz, 2.4, 4.4, MAT.rustSteel, { collide: true });
    addBox(cx, 4.6, cz, 0.6, 0.5, 0.6, MAT.darkSteel, { collide: false });
    addBox(cx + 2.6, 1.0, cz, 0.3, 2.0, 0.3, MAT.darkSteel, { collide: false });
  }
  addBox(-58, 0.9, -40, 8, 1.8, 0.6, MAT.concrete, { ry: 0.1 });
  yield 0.13;

  // ---- coastal village (east) --------------------------------------------
  const huts = [
    [52, -18, 0.1], [58, -8, -0.3], [48, -2, 0.5], [60, 6, 0.15],
    [50, 14, -0.2], [58, 24, 0.35], [46, 30, 0.0], [56, 40, -0.4],
    [44, 44, 0.25], [62, -28, 0.2],
  ];
  for (const [hx, hz, hr] of huts) {
    noBuild(hx, hz, 5, 5);
    const w = 5.5 + rng() * 2.5, d = 4.5 + rng() * 2.0, h = 3.2 + rng() * 0.8;
    addBox(hx, h / 2, hz, w, h, d, rng() < 0.5 ? MAT.concrete : MAT.concreteDark, { ry: hr });
    // corrugated roof, kicked up on one side
    addBox(hx, h + 0.25, hz, w + 0.9, 0.16, d + 0.9, MAT.rustSteel, { ry: hr, rz: 0.09, collide: false });
    if (rng() < 0.6) {
      addBox(hx + Math.cos(hr) * (w / 2 + 1.4), 1.2, hz - Math.sin(hr) * (w / 2 + 1.4),
        2.6, 2.4, 0.12, MAT.tarp, { ry: hr, collide: false });
    }
    if (rng() < 0.45) {
      const on = rng() < 0.7;
      addBox(hx + Math.sin(hr) * (d / 2 + 0.07), 1.9, hz + Math.cos(hr) * (d / 2 + 0.07),
        1.1, 1.0, 0.1, on ? MAT.glassLit : MAT.darkSteel, { ry: hr, collide: false, shadow: false });
      if (on) lights.push({ pos: v3(hx, 2.0, hz + 1.6), color: [1.0, 0.66, 0.28], intensity: 6, radius: 7, flicker: rng() < 0.4 ? 1 : 0 });
    }
  }
  yield 0.15;

  // ---- shipping containers ------------------------------------------------
  const containerSpots = [
    [-46, 6, 0], [-46, 12.6, 0], [-46, 19.2, 0],
    [-38, 6, 0], [-38, 12.6, 0],
    [-49.5, 26, Math.PI / 2], [-42.5, 30, Math.PI / 2],
    [8, 44, 0], [8, 50.6, 0], [16, 45.5, 0.25],
    [40, -34, Math.PI / 2], [40, -42, Math.PI / 2], [33, -46, 0],
    [-10, -46, 0], [-2, -49, 0.15], [-20, -52, Math.PI / 2],
    [64, 50, 0.1], [-64, -14, Math.PI / 2], [-66, 58, 0], [30, 62, Math.PI / 2],
    [-24, 58, 0], [-16, 61, 0.2], [56, -54, 0], [64, -46, Math.PI / 2],
  ];
  for (const [cx, cz, ry] of containerSpots) {
    noBuild(cx, cz, 4.5, 4.5);
    const m = containerMat(rng);
    addBox(cx, 1.35, cz, 6.2, 2.7, 2.5, m, { ry });
    addBox(cx, 2.74, cz, 6.3, 0.1, 2.6, MAT.darkSteel, { ry, collide: false });
    if (rng() < 0.45) {
      const m2 = containerMat(rng);
      addBox(cx + Math.sin(ry) * 0.3, 4.15, cz + Math.cos(ry) * 0.3, 6.2, 2.7, 2.5, m2, { ry: ry + 0.06 });
    }
  }
  yield 0.17;

  // ---- crates, drums, cover ----------------------------------------------
  const crateClusters = [
    [-14, 26], [18, -14], [-52, -14], [38, 44], [-4, 50], [50, 8],
    [-30, -38], [24, -52], [-64, 26], [66, -12], [10, 66], [-46, 66],
  ];
  for (const [cx, cz] of crateClusters) {
    noBuild(cx, cz, 5, 5);
    const n = 3 + ((rng() * 4) | 0);
    for (let i = 0; i < n; i++) {
      const s = 0.9 + rng() * 0.7;
      const px = cx + (rng() - 0.5) * 4.5, pz = cz + (rng() - 0.5) * 4.5;
      addBox(px, s / 2, pz, s, s, s, MAT.crate, { ry: rng() * 3 });
      if (rng() < 0.35) {
        addBox(px + (rng() - 0.5) * 0.2, s * 1.5, pz + (rng() - 0.5) * 0.2, s * 0.9, s * 0.9, s * 0.9, MAT.crate, { ry: rng() * 3 });
      }
    }
    for (let i = 0; i < 2; i++) {
      addCyl(cx + (rng() - 0.5) * 6, 0.6, cz + (rng() - 0.5) * 6, 0.42, 1.2,
        rng() < 0.5 ? MAT.rustSteel : MAT.steel, { collide: true, low: true });
    }
  }

  // sandbag nests
  for (const [cx, cz] of [[0, 18], [-34, 4], [40, -4], [12, -34], [-58, 20], [26, 56], [-8, -66]]) {
    noBuild(cx, cz, 4, 4);
    for (let r = 0; r < 3; r++) {
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI + 0.2;
        addBox(cx + Math.cos(a) * 2.4, 0.22 + r * 0.42, cz + Math.sin(a) * 2.4,
          0.85, 0.42, 0.55, MAT.sandbag, { ry: a + Math.PI / 2, collide: r === 0 });
      }
    }
  }

  // jersey barriers lining the road
  for (let i = 0; i < 16; i++) {
    const z = -64 + i * 8.6;
    addBox(-3.2, 0.55, z, 0.7, 1.1, 3.2, MAT.concrete, { ry: 0.02 });
    if (i % 3 !== 0) addBox(11.2, 0.55, z + 2, 0.7, 1.1, 3.2, MAT.concrete, { ry: -0.02 });
  }

  // ---- chain-link fencing (posts and rails only; the mesh itself would be a
  // solid wall without alpha, and a solid wall is not what this should read as)
  function addFence(x0, z0, x1, z1) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.round(len / 3));
    const ry = Math.atan2(dx, dz);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      addCyl(x0 + dx * t, 1.25, z0 + dz * t, 0.06, 2.5, MAT.darkSteel, { low: true, collide: true });
    }
    for (const y of [0.35, 1.25, 2.32]) {
      addBox(x0 + dx / 2, y, z0 + dz / 2, 0.05, 0.05, len, MAT.darkSteel, { ry, collide: false });
    }
  }
  addFence(-6, -14, -6, 12);
  addFence(14, -12, 34, -12);
  addFence(34, -12, 34, 2);
  addFence(-30, 40, -8, 40);
  addFence(44, 52, 44, 68);

  // ---- lamps --------------------------------------------------------------
  function addLamp(x, z, ry = 0) {
    addCyl(x, 3.2, z, 0.10, 6.4, MAT.darkSteel, { collide: true, low: true });
    const ax = Math.cos(ry) * 0.7, az = Math.sin(ry) * 0.7;
    addBox(x + ax, 6.35, z + az, 1.6, 0.14, 0.22, MAT.darkSteel, { ry, collide: false });
    addBox(x + ax * 2.1, 6.12, z + az * 2.1, 0.7, 0.26, 0.42, MAT.darkSteel, { ry, collide: false });
    addBox(x + ax * 2.1, 5.96, z + az * 2.1, 0.56, 0.06, 0.32, MAT.lampGlow, { ry, collide: false, shadow: false });
    lights.push({
      pos: v3(x + ax * 2.1, 5.8, z + az * 2.1),
      // dimmer than a night map would need — at dusk these are accents, not key
      color: [1.0, 0.58, 0.22], intensity: 30, radius: 17, flicker: rng() < 0.3 ? 1 : 0,
    });
  }
  for (let i = 0; i < 7; i++) addLamp(-2, -60 + i * 20, -Math.PI / 2);
  addLamp(-26, 4, 0);
  addLamp(16, 26, Math.PI);
  addLamp(44, -40, Math.PI / 2);
  addLamp(-48, -34, 0);
  addLamp(-52, 52, Math.PI / 2);
  addLamp(52, 34, Math.PI);
  yield 0.21;

  // ---- rocks --------------------------------------------------------------
  function addRock(x, z, s, r) {
    const h = s * (0.55 + r() * 0.5);
    emit(G.blob, [x, h * 0.30, z], [s * (0.9 + r() * 0.5), h, s * (0.9 + r() * 0.5)], MAT.rock,
      { ry: r() * 6.28, rz: (r() - 0.5) * 0.4 });
    if (s > 1.6) collide(x, h * 0.3, z, s * 0.85, h, s * 0.85);
  }
  for (let i = 0; i < 130; i++) {
    const a = rng() * 6.283, rr = 22 + rng() * 56;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (blocked(x, z, 1.5)) continue;
    addRock(x, z, 0.7 + rng() * 2.4, rng);
  }
  yield 0.24;

  // ---- vegetation ---------------------------------------------------------
  // Broadleaf: tapered trunk plus overlapping canopy blobs. Cheap, but with the
  // translucency term in the lighting pass the clumps separate nicely.
  function addTree(x, z, scale) {
    const h = 6.0 * scale;
    emit(G.trunk, [x, h * 0.5, z], [0.62 * scale, h, 0.62 * scale], MAT.bark, { ry: rng() * 6.28 });
    collide(x, h * 0.35, z, 0.72 * scale, h * 0.7, 0.72 * scale);
    const blobs = 4 + ((rng() * 2) | 0);
    for (let i = 0; i < blobs; i++) {
      const a = (i / blobs) * 6.283 + rng();
      const rr = (0.9 + rng() * 1.5) * scale;
      const mat = rng() < 0.24 ? MAT.canopyDeep : (rng() < 0.14 ? MAT.canopyDry : MAT.canopy);
      emit(G.blob,
        [x + Math.cos(a) * rr, h * (0.86 + rng() * 0.30), z + Math.sin(a) * rr],
        [(3.0 + rng() * 2.0) * scale, (2.0 + rng() * 1.4) * scale, (3.0 + rng() * 2.0) * scale],
        mat, { ry: rng() * 6.28, rz: (rng() - 0.5) * 0.35 });
    }
  }

  // Palm: leaning trunk plus a radial crown of drooping fronds.
  function addPalm(x, z, scale) {
    const h = 8.5 * scale;
    const lean = (rng() - 0.5) * 0.30;
    const la = rng() * 6.283;
    // mergeGeom applies Z then X then Y, so a +Y trunk tilts toward
    // (sin(la), cos(la)) for rx = lean*cos(la), rz = -lean*sin(la).
    const tipX = x + Math.sin(la) * Math.sin(lean) * h;
    const tipZ = z + Math.cos(la) * Math.sin(lean) * h;
    emit(G.trunk, [(x + tipX) / 2, h * 0.5, (z + tipZ) / 2], [0.42 * scale, h, 0.42 * scale],
      MAT.bark, { rx: lean * Math.cos(la), rz: -lean * Math.sin(la) });
    collide(x, h * 0.4, z, 0.55 * scale, h * 0.8, 0.55 * scale);
    const fronds = 7 + ((rng() * 3) | 0);
    for (let i = 0; i < fronds; i++) {
      const a = (i / fronds) * 6.283 + rng() * 0.4;
      const droop = 0.30 + rng() * 0.55;
      const L = (3.0 + rng() * 1.6) * scale;
      emit(G.box,
        [tipX + Math.sin(a) * L * 0.42, h + 0.15 * scale - Math.sin(droop) * L * 0.42, tipZ + Math.cos(a) * L * 0.42],
        [0.55 * scale, 0.10 * scale, L],
        rng() < 0.18 ? MAT.canopyDry : MAT.frond,
        { rx: droop, ry: a });
    }
    emit(G.blob, [tipX, h + 0.1 * scale, tipZ], [1.0 * scale, 0.8 * scale, 1.0 * scale], MAT.canopyDeep, {});
  }

  function addBush(x, z, s) {
    const n = 2 + ((rng() * 3) | 0);
    for (let i = 0; i < n; i++) {
      emit(G.blob,
        [x + (rng() - 0.5) * s, s * (0.28 + rng() * 0.22), z + (rng() - 0.5) * s],
        [s * (0.9 + rng() * 0.7), s * (0.6 + rng() * 0.5), s * (0.9 + rng() * 0.7)],
        rng() < 0.35 ? MAT.canopyDeep : MAT.scrub,
        { ry: rng() * 6.28, rz: (rng() - 0.5) * 0.3, shadow: s > 1.2 });
    }
  }

  // Grass is deliberately shadow-free — hundreds of tiny casters buy nothing
  // and cost real fill in the shadow pass. Blades are crossed pairs rather than
  // single slabs so a tuft still reads as a tuft when you walk around it.
  function addGrass(x, z, scale = 1) {
    const n = 3 + ((rng() * 3) | 0);
    for (let i = 0; i < n; i++) {
      const bx = x + (rng() - 0.5) * 0.8, bz = z + (rng() - 0.5) * 0.8;
      const h = (0.34 + rng() * 0.40) * scale;
      const ry = rng() * 6.28;
      const mat = rng() < 0.28 ? MAT.grassDry : MAT.grass;
      emit(G.box, [bx, h * 0.5, bz], [0.075, h, 0.012], mat,
        { ry, rz: (rng() - 0.5) * 0.45, shadow: false });
      emit(G.box, [bx, h * 0.46, bz], [0.012, h * 0.9, 0.075], mat,
        { ry, rz: (rng() - 0.5) * 0.45, shadow: false });
    }
  }

  // dense ring of jungle just inside the berm, thinning toward the middle
  for (let i = 0; i < 300; i++) {
    const a = rng() * 6.283;
    const rr = 46 + rng() * rng() * 30;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (Math.abs(x) > R - 2 || Math.abs(z) > R - 2) continue;
    if (blocked(x, z, 3.5)) continue;
    if (rng() < 0.30) addPalm(x, z, 0.8 + rng() * 0.55);
    else addTree(x, z, 0.75 + rng() * 0.65);
    if (i % 50 === 49) yield 0.24 + (i / 300) * 0.10;
  }
  // scattered cover trees inside the compound
  for (let i = 0; i < 70; i++) {
    const x = (rng() - 0.5) * 96, z = (rng() - 0.5) * 96;
    if (blocked(x, z, 4.5)) continue;
    if (rng() < 0.35) addPalm(x, z, 0.75 + rng() * 0.4);
    else addTree(x, z, 0.7 + rng() * 0.5);
  }
  yield 0.36;
  // undergrowth
  for (let i = 0; i < 380; i++) {
    const a = rng() * 6.283, rr = 8 + rng() * (R - 10);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (blocked(x, z, 1.2)) continue;
    addBush(x, z, 0.7 + rng() * 1.5);
    if (i % 120 === 119) yield 0.36 + (i / 380) * 0.04;
  }
  // Grass, in two passes: an even scatter over the whole compound, then denser
  // clumps that follow the treeline and the untravelled edges. Clumping is what
  // makes ground cover look grown rather than sprinkled.
  for (let i = 0; i < 520; i++) {
    const a = rng() * 6.283, rr = 6 + rng() * (R - 6);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (blocked(x, z, 0.8)) continue;
    addGrass(x, z, 0.85 + rng() * 0.4);
    if (i % 150 === 149) yield 0.40 + (i / 520) * 0.04;
  }
  yield 0.44;
  for (let c = 0; c < 90; c++) {
    const a = rng() * 6.283, rr = 30 + rng() * (R - 32);
    const cx = Math.cos(a) * rr, cz = Math.sin(a) * rr;
    if (blocked(cx, cz, 2.5)) continue;
    const n = 4 + ((rng() * 6) | 0);
    for (let i = 0; i < n; i++) {
      const x = cx + (rng() - 0.5) * 5.5, z = cz + (rng() - 0.5) * 5.5;
      if (blocked(x, z, 0.8)) continue;
      addGrass(x, z, 1.0 + rng() * 0.5);
    }
    if (c % 30 === 29) yield 0.44 + (c / 90) * 0.03;
  }

  // Distant treeline: no colliders, no detail, purely a silhouette so the
  // horizon is jungle rather than a hard edge where the ground stops.
  for (let i = 0; i < 190; i++) {
    const a = (i / 190) * 6.283 + rng() * 0.03;
    const rr = 84 + rng() * 26;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const s = 1.6 + rng() * 1.4;
    emit(G.trunk, [x, 3.4 * s, z], [1.0 * s, 6.8 * s, 1.0 * s], MAT.bark, { shadow: false });
    for (let k = 0; k < 3; k++) {
      emit(G.blob,
        [x + (rng() - 0.5) * 3 * s, (6.0 + rng() * 2.4) * s, z + (rng() - 0.5) * 3 * s],
        [(4.4 + rng() * 2.6) * s, (3.0 + rng() * 1.8) * s, (4.4 + rng() * 2.6) * s],
        rng() < 0.4 ? MAT.canopyDeep : MAT.canopy, { shadow: false, ry: rng() * 6.28 });
    }
    if (i % 60 === 59) yield 0.47 + (i / 190) * 0.04;
  }
  yield 0.51;

  // ---- ground dressing ----------------------------------------------------
  // Flat quads laid just above the terrain. They cost almost nothing (no
  // colliders, no shadows, two triangles each) and they are what stops the
  // ground reading as one uninterrupted procedural field.
  //
  // The ground is not all at y=0 — the roads and the hardstanding are raised
  // slabs — so every piece of dressing has to be placed against the surface
  // actually underneath it or it either sinks into the slab or floats over the
  // sand. Each layer gets its own epsilon so overlapping dressing has a defined
  // draw order instead of z-fighting.
  function groundY(x, z) {
    let y = 0;
    if (x >= -32 && x <= 24 && z >= -29 && z <= 17) y = Math.max(y, 0.14);  // hardstanding
    if (x >= -1.5 && x <= 9.5) y = Math.max(y, 0.09);                        // haul road
    if (z >= 25.5 && z <= 34.5) y = Math.max(y, 0.11);                       // branch road
    return y;
  }
  const LAYER = { drift: 0.010, gravel: 0.014, dirt: 0.018, tyre: 0.022, damp: 0.026, water: 0.030 };

  // Tyre tracks, laid as short segments so each one sits on whatever surface is
  // under it rather than spearing through the raised slabs.
  function addTracks(x0, z0, x1, z1, gauge, width) {
    const dx = x1 - x0, dz = z1 - z0;
    const total = Math.hypot(dx, dz);
    const segs = Math.max(1, Math.round(total / 8));
    const ry = Math.atan2(dx, dz);
    const px = Math.cos(ry) * gauge * 0.5, pz = -Math.sin(ry) * gauge * 0.5;
    for (let i = 0; i < segs; i++) {
      const t = (i + 0.5) / segs;
      const cx = x0 + dx * t, cz = z0 + dz * t;
      const len = total / segs + 0.05;   // slight overlap hides the seams
      for (const s of [1, -1]) {
        const wx = cx + px * s, wz = cz + pz * s;
        emit(G.quad, [wx, groundY(wx, wz) + LAYER.tyre, wz],
          [width, 1, len], MAT.tyre, { ry, shadow: false });
      }
    }
  }
  addTracks(4, -92, 4, 92, 2.2, 0.75);
  addTracks(2.2, -92, 2.6, 92, 2.2, 0.62);
  addTracks(-92, 30, 92, 30, 2.2, 0.70);
  addTracks(-30, -6, 22, -10, 2.3, 0.68);
  addTracks(-40, -44, -40, -70, 2.4, 0.80);
  addTracks(18, 40, -20, 52, 2.2, 0.66);
  yield 0.53;

  // Scuffed dirt patches where traffic has worn the sand through.
  for (let i = 0; i < 90; i++) {
    const a = rng() * 6.283, rr = 6 + rng() * (R - 8);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const s = 2.5 + rng() * 7;
    emit(G.quad, [x, groundY(x, z) + LAYER.dirt, z], [s, 1, s * (0.6 + rng() * 0.8)],
      rng() < 0.45 ? MAT.dirtDark : MAT.dirtPatch, { ry: rng() * 6.28, shadow: false });
  }
  // Paler wind-blown sand drifts, at a different scale again.
  for (let i = 0; i < 55; i++) {
    const a = rng() * 6.283, rr = 10 + rng() * (R - 6);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    const s = 6 + rng() * 14;
    emit(G.quad, [x, groundY(x, z) + LAYER.drift, z], [s, 1, s * (0.5 + rng() * 0.7)],
      MAT.sandPale, { ry: rng() * 6.28, shadow: false });
  }
  // Gravel spill around the hardstanding edges.
  for (let i = 0; i < 40; i++) {
    const a = rng() * 6.283, rr = 26 + rng() * 22;
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr - 6;
    emit(G.quad, [x, groundY(x, z) + LAYER.gravel, z], [3 + rng() * 5, 1, 3 + rng() * 5],
      MAT.gravel, { ry: rng() * 6.28, shadow: false });
  }

  // Puddles. Sitting them in the wheel ruts and low spots is what makes them
  // look like drainage rather than randomly scattered mirrors, and a mirror at
  // dusk is the cheapest way to get the sky back down onto the ground.
  const puddleSpots = [
    [4, 18], [3, -22], [5.5, 48], [-1, 30], [9, 30], [-40, -52],
    [-22, -8], [26, -12], [-14, 34], [38, 20], [-52, 8], [16, -40],
    [-8, 62], [48, 44], [-60, 34], [30, 58],
  ];
  for (const [px, pz] of puddleSpots) {
    if (blocked(px, pz, 0.5)) continue;
    const w = 2.2 + rng() * 3.4, d = 1.4 + rng() * 2.6;
    const gy = groundY(px, pz);
    const ry = rng() * 6.28;
    // damp margin first, so the water does not just stop against dry sand
    emit(G.quad, [px, gy + LAYER.damp, pz], [w * 1.45, 1, d * 1.5], MAT.dirtDark,
      { ry, shadow: false });
    emit(G.quad, [px, gy + LAYER.water, pz], [w, 1, d], MAT.puddle, { ry, shadow: false });
  }
  yield 0.55;

  // ---- cables -------------------------------------------------------------
  // A catenary between two points, approximated with a few straight segments.
  // Overhead lines are the thing that most reads as "inhabited" in a compound
  // like this, and they are nearly free: a dozen thin boxes per run.
  function addCable(x0, y0, z0, x1, y1, z1, sag, segs = 7, thick = 0.045) {
    const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
    let px = x0, py = y0, pz = z0;
    for (let i = 1; i <= segs; i++) {
      const t = i / segs;
      const cx = x0 + dx * t, cz = z0 + dz * t;
      // parabolic approximation of the catenary
      const cy = y0 + dy * t - sag * 4 * t * (1 - t);
      const sx = cx - px, sy = cy - py, sz = cz - pz;
      const len = Math.hypot(sx, sy, sz);
      const ry = Math.atan2(sx, sz);
      const rx = -Math.asin(clamp(sy / (len || 1), -1, 1));
      emit(G.box, [(px + cx) / 2, (py + cy) / 2, (pz + cz) / 2],
        [thick, thick, len], MAT.darkSteel, { rx, ry, shadow: false });
      px = cx; py = cy; pz = cz;
    }
  }

  // Utility poles carrying the lines down the road, with a crossarm each.
  const poleLine = [];
  for (let i = 0; i < 9; i++) poleLine.push([13.5, -64 + i * 16]);
  for (const [px, pz] of poleLine) {
    noBuild(px, pz, 1.6, 1.6);
    addCyl(px, 3.9, pz, 0.13, 7.8, MAT.crate, { collide: true, low: true });
    addBox(px, 7.1, pz, 2.0, 0.11, 0.11, MAT.crate, { collide: false });
    addBox(px, 6.5, pz, 1.1, 0.09, 0.09, MAT.crate, { collide: false });
    // insulators
    for (const o of [-0.85, 0, 0.85]) {
      addBox(px + o, 7.26, pz, 0.09, 0.14, 0.09, MAT.concrete, { collide: false });
    }
  }
  for (let i = 0; i < poleLine.length - 1; i++) {
    const [ax, az] = poleLine[i], [bx, bz] = poleLine[i + 1];
    for (const o of [-0.85, 0, 0.85]) {
      addCable(ax + o, 7.3, az, bx + o, 7.3, bz, 0.55 + rng() * 0.25);
    }
  }
  // Service drops from the pole line into the compound structures.
  addCable(13.5, 7.0, 0, 26, 12.8, 6.6, 0.7, 6);
  addCable(13.5, 7.0, -32, -7.5, 9.8, -24, 1.1, 8);
  addCable(-7, 10.4, -14, -22, 10.2, -14, 0.6, 6);
  // Slack line between the two masts and the warehouse roof.
  addCable(14, 20, -50, -7, 10.6, -30, 2.4, 10, 0.05);
  addCable(-56, 14, 40, -40, 8.0, 20, 1.8, 9, 0.05);
  yield 0.57;

  // ---- debris -------------------------------------------------------------
  // Pallets, planks, tyres, oil drums and broken concrete, clustered near the
  // places that would generate them rather than sprinkled evenly.
  function addPallet(x, z, ry, tilt) {
    for (let i = 0; i < 4; i++) {
      emit(G.box, [x, 0.055, z], [1.15, 0.045, 0.14], MAT.crate,
        { ry, rz: tilt, shadow: true });
    }
    for (let i = 0; i < 4; i++) {
      const o = -0.42 + i * 0.28;
      emit(G.box, [x + Math.cos(ry) * o, 0.10, z - Math.sin(ry) * o],
        [0.20, 0.055, 1.15], MAT.crate, { ry, rz: tilt, shadow: true });
    }
  }
  function addTyre(x, z, ry, rz) {
    emit(G.cylLow, [x, 0.16, z], [0.72, 0.26, 0.72], MAT.darkSteel,
      { ry, rz: rz || 0, shadow: true });
    emit(G.cylLow, [x, 0.16, z], [0.34, 0.28, 0.34], MAT.concreteDark,
      { ry, rz: rz || 0, shadow: false });
  }
  function addPlank(x, z) {
    emit(G.box, [x, 0.045 + rng() * 0.05, z],
      [0.18 + rng() * 0.10, 0.05, 1.2 + rng() * 1.4], MAT.crate,
      { ry: rng() * 6.28, rz: (rng() - 0.5) * 0.14, shadow: true });
  }
  function addRubble(x, z, s) {
    const n = 3 + ((rng() * 4) | 0);
    for (let i = 0; i < n; i++) {
      emit(G.blob, [x + (rng() - 0.5) * s * 1.6, 0.06 + rng() * 0.16, z + (rng() - 0.5) * s * 1.6],
        [0.25 + rng() * s * 0.5, 0.20 + rng() * 0.30, 0.25 + rng() * s * 0.5],
        rng() < 0.5 ? MAT.concreteDark : MAT.rockDark,
        { ry: rng() * 6.28, rz: (rng() - 0.5) * 0.5, shadow: true });
    }
  }

  const debrisHubs = [
    [-22, -10], [-46, 16], [8, 47], [40, -38], [52, 6], [-58, -44],
    [26, 16], [-12, 40], [62, -20], [-64, 44], [18, -56], [-34, 60],
  ];
  for (const [hx, hz] of debrisHubs) {
    const n = 5 + ((rng() * 6) | 0);
    for (let i = 0; i < n; i++) {
      const x = hx + (rng() - 0.5) * 12, z = hz + (rng() - 0.5) * 12;
      if (blocked(x, z, 1.0)) continue;
      const r = rng();
      if (r < 0.22) addPallet(x, z, rng() * 6.28, (rng() - 0.5) * 0.2);
      else if (r < 0.42) addTyre(x, z, rng() * 6.28, rng() < 0.4 ? 1.5 : 0);
      else if (r < 0.68) addPlank(x, z);
      else addRubble(x, z, 0.8 + rng() * 0.9);
    }
  }
  // Loose planks and rubble scattered thinly everywhere else.
  for (let i = 0; i < 120; i++) {
    const a = rng() * 6.283, rr = 8 + rng() * (R - 10);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (blocked(x, z, 1.0)) continue;
    if (rng() < 0.45) addPlank(x, z);
    else addRubble(x, z, 0.5 + rng() * 0.6);
  }
  yield 0.60;

  // ---- more hard cover ----------------------------------------------------
  // Extra jersey barriers and a few concrete blocks off the main road, so the
  // open ground between landmarks has something to fight around.
  const barrierRuns = [
    [-30, 18, -30, 30], [22, -28, 34, -28], [-52, -22, -52, -10],
    [44, 22, 56, 22], [-16, -40, -4, -40], [30, 46, 30, 58],
  ];
  for (const [x0, z0, x1, z1] of barrierRuns) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.round(len / 3.4));
    const ry = Math.atan2(dx, dz);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const bx = x0 + dx * t, bz = z0 + dz * t;
      if (blocked(bx, bz, 0.5)) continue;
      addBox(bx, 0.55, bz, 0.7, 1.1, 3.2, MAT.concrete, { ry: ry + (rng() - 0.5) * 0.06 });
    }
  }
  for (let i = 0; i < 26; i++) {
    const a = rng() * 6.283, rr = 14 + rng() * (R - 20);
    const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
    if (blocked(x, z, 2.5)) continue;
    const w = 1.6 + rng() * 1.2;
    addBox(x, 0.45, z, w, 0.9, w * 0.7, rng() < 0.5 ? MAT.concreteDark : MAT.concrete,
      { ry: rng() * 6.28 });
  }

  // ---- spawn points -------------------------------------------------------
  const spawnSpots = [
    [-4, 66], [24, 68], [-34, 64], [56, 58], [66, 30], [68, -6],
    [58, -38], [30, -66], [-2, -68], [-32, -64], [-62, -50], [-68, -18],
    [-68, 22], [-58, 52], [-20, 44], [20, 40], [44, 6], [36, -22],
    [-13, -3], [8, -40], [-50, 14], [12, 12],
  ];
  for (const [x, z] of spawnSpots) spawns.push(v3(x, 0, z));

  // ---- bake ---------------------------------------------------------------
  const identity = mat4();
  const items = [];
  const all = [...batches.values()];
  let vertCount = 0;
  for (let i = 0; i < all.length; i++) {
    const b = all[i];
    const geom = mergeGeom(b.parts);
    vertCount += geom.position.length / 3;
    items.push({
      mesh: new Mesh(geom),
      model: identity, prevModel: identity,
      mat: b.mat, shadow: b.shadow,
    });
    yield 0.60 + ((i + 1) / all.length) * 0.39;
  }

  const grid = new ColliderGrid(colliders);
  yield 0.999;

  return {
    items,
    colliders: grid,
    lights,
    spawns,
    meshes,
    half: MAP_HALF,
    batchCount: items.length,
    propCount: all.reduce((n, b) => n + b.parts.length, 0),
    colliderCount: colliders.length,
    vertCount,
  };
}

// Runs the whole build in one blocking go. Used by the context-restore path,
// which has to hand back a world before the next frame either way.
export function buildLevel() {
  const it = buildLevelSteps();
  let r = it.next();
  while (!r.done) r = it.next();
  return r.value;
}
