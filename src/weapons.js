// Weapon stats, optics and procedurally-built view models.
import { Mesh, glGeneration } from './gl.js';
import { boxGeom, cylinderGeom, mergeGeom } from './geometry.js';

// A service weapon is a dark object. The old values — 0.42 albedo at roughness
// 0.24, fully metallic — mirrored the bright horizon straight back and read as
// a pale grey slab across the corner of the screen. Parkerised steel and
// polymer furniture are both far darker and rougher than that.
export const GUN_MAT = {
  poly: { albedo: [0.052, 0.055, 0.062], rough: 0.62, metal: 0.0, emissive: [0, 0, 0], type: 2, detail: 0.5 },
  metal: { albedo: [0.155, 0.160, 0.172], rough: 0.46, metal: 1.0, emissive: [0, 0, 0], type: 2, detail: 0.7 },
  // barrel/suppressor steel: darker still, and rough enough to stay matte
  steel: { albedo: [0.105, 0.108, 0.115], rough: 0.48, metal: 1.0, emissive: [0, 0, 0], type: 2, detail: 0.9 },
  wood: { albedo: [0.180, 0.095, 0.042], rough: 0.48, metal: 0.0, emissive: [0, 0, 0], type: 3, detail: 0.8 },
  // the reticle: hot enough to bloom a little, not so hot the hue clips away
  accent: { albedo: [0.01, 0.01, 0.01], rough: 0.2, metal: 0.0, emissive: [3.2, 0.30, 0.14], type: 4, detail: 0 },
  glass: { albedo: [0.02, 0.03, 0.04], rough: 0.04, metal: 0.0, emissive: [0.04, 0.20, 0.24], type: 4, detail: 0 },
};

const BOX = boxGeom();
const CYL = cylinderGeom(12);

// part: [material, x,y,z, sx,sy,sz, rx?, cylinder?]
function build(parts) {
  const groups = {};
  for (const p of parts) {
    const [m, x, y, z, sx, sy, sz, rx = 0, cyl = false] = p;
    (groups[m] ||= []).push({ geom: cyl ? CYL : BOX, t: [x, y, z], s: [sx, sy, sz], rx });
  }
  const out = [];
  for (const key of Object.keys(groups)) {
    out.push({ mesh: new Mesh(mergeGeom(groups[key])), mat: GUN_MAT[key] });
  }
  return out;
}

// Barrels are modelled as cylinders lying along Z (rx = 90 degrees).
const HALF_PI = Math.PI / 2;

// The three non-magnified optics all have to be genuinely OPEN. Geometry in
// here goes through the deferred G-buffer, which has no alpha blending, so a
// "glass" pane is a solid wall and a plate across either end of the housing
// closes the sight into a box. Both of those used to be here, and between them
// they made aiming through a red dot black out the middle of the screen.
// Everything below is therefore built as a frame around an empty aperture, and
// the lens tint is left to the HUD's sight picture, which can actually blend.
//
// The emissive dot sits at exactly local y so that the optic's `ads` offset
// (-y * VIEWMODEL_SCALE) lands it dead centre.
function reflexSight(y, z, s = 1) {
  return [
    // mount and body, entirely below the sight line
    ['metal', 0, y - 0.038 * s, z, 0.046 * s, 0.020 * s, 0.096 * s],
    // side rails
    ['metal', 0.021 * s, y - 0.004 * s, z, 0.005 * s, 0.040 * s, 0.092 * s],
    ['metal', -0.021 * s, y - 0.004 * s, z, 0.005 * s, 0.040 * s, 0.092 * s],
    // thin hood across the top
    ['metal', 0, y + 0.019 * s, z, 0.046 * s, 0.005 * s, 0.096 * s],
    // front and rear lips, kept to the extreme edges so the aperture stays clear
    ['metal', 0, y + 0.016 * s, z + 0.047 * s, 0.044 * s, 0.005 * s, 0.007 * s],
    ['metal', 0, y - 0.025 * s, z + 0.047 * s, 0.044 * s, 0.005 * s, 0.007 * s],
    ['metal', 0, y + 0.016 * s, z - 0.047 * s, 0.044 * s, 0.005 * s, 0.007 * s],
    ['metal', 0, y - 0.025 * s, z - 0.047 * s, 0.044 * s, 0.005 * s, 0.007 * s],
    ['accent', 0, y, z - 0.028 * s, 0.005 * s, 0.005 * s, 0.003 * s],
  ];
}

// Holographic sight: an open rectangular tube with the emitter hooded on top.
function holoSight(y, z, s = 1) {
  return [
    ['poly', 0, y - 0.040 * s, z, 0.050 * s, 0.022 * s, 0.124 * s],
    ['poly', 0.023 * s, y - 0.002 * s, z - 0.008 * s, 0.005 * s, 0.048 * s, 0.100 * s],
    ['poly', -0.023 * s, y - 0.002 * s, z - 0.008 * s, 0.005 * s, 0.048 * s, 0.100 * s],
    ['poly', 0, y + 0.024 * s, z - 0.008 * s, 0.050 * s, 0.005 * s, 0.100 * s],
    // emitter hood: sits above and behind the aperture, never across it
    ['poly', 0, y + 0.030 * s, z + 0.056 * s, 0.046 * s, 0.018 * s, 0.024 * s],
    ['accent', 0, y, z - 0.038 * s, 0.007 * s, 0.007 * s, 0.003 * s],
    ['accent', 0, y + 0.030 * s, z + 0.042 * s, 0.008 * s, 0.004 * s, 0.004 * s],
  ];
}

// Ghost ring: a wide aperture ring built from four segments, plus a front bead.
// The bead sits exactly on the sight line (local y), not a couple of mm above
// it — the ADS offset cancels that y, so anything off-axis lands off-centre.
function ghostRing(y, zRear, zFront, s = 1) {
  return [
    ['metal', 0, y + 0.030 * s, zRear, 0.050 * s, 0.008 * s, 0.010 * s],
    ['metal', 0, y - 0.030 * s, zRear, 0.050 * s, 0.008 * s, 0.010 * s],
    ['metal', 0.024 * s, y, zRear, 0.008 * s, 0.052 * s, 0.010 * s],
    ['metal', -0.024 * s, y, zRear, 0.008 * s, 0.052 * s, 0.010 * s],
    ['metal', 0, y - 0.028 * s, zRear + 0.016 * s, 0.046 * s, 0.022 * s, 0.028 * s],
    ['metal', 0, y - 0.016 * s, zFront, 0.008 * s, 0.030 * s, 0.008 * s],
    ['accent', 0, y, zFront, 0.008 * s, 0.008 * s, 0.008 * s],
  ];
}

const MODELS = {
  rifle: () => build([
    ['poly', 0, 0, 0, 0.072, 0.105, 0.40],
    ['metal', 0, 0.045, -0.05, 0.05, 0.02, 0.34],
    ['poly', 0, -0.005, -0.34, 0.062, 0.075, 0.30],
    ['metal', 0, 0.055, -0.34, 0.030, 0.025, 0.30],
    ['steel', 0, 0.006, -0.60, 0.028, 0.028, 0.30, HALF_PI, true],
    ['steel', 0, 0.006, -0.78, 0.042, 0.042, 0.09],
    ['poly', 0, -0.02, 0.30, 0.055, 0.095, 0.28],
    ['poly', 0, 0.03, 0.17, 0.05, 0.05, 0.10],
    ['poly', 0.0, -0.13, 0.085, 0.048, 0.16, 0.06, 0.28],
    ['poly', 0, -0.145, -0.085, 0.052, 0.20, 0.085, -0.10],
    ['poly', 0, -0.06, -0.30, 0.042, 0.075, 0.05, -0.35],
    ['metal', 0.045, 0.045, 0.08, 0.03, 0.022, 0.07],
    // folded backup irons, left standing behind the optic
    ['metal', 0, 0.078, -0.52, 0.016, 0.030, 0.008],
    ...reflexSight(0.126, -0.02),
  ]),
  smg: () => build([
    ['poly', 0, 0, 0, 0.068, 0.10, 0.30],
    ['poly', 0, -0.005, -0.24, 0.055, 0.062, 0.20],
    ['steel', 0, 0.004, -0.42, 0.024, 0.024, 0.22, HALF_PI, true],
    ['steel', 0, 0.004, -0.55, 0.036, 0.036, 0.07],
    ['metal', 0, 0.05, -0.03, 0.026, 0.018, 0.26],
    ['poly', 0, -0.02, 0.20, 0.04, 0.07, 0.20],
    ['poly', 0, -0.125, 0.06, 0.046, 0.15, 0.055, 0.30],
    ['poly', 0, -0.15, -0.12, 0.048, 0.22, 0.07, -0.06],
    ...holoSight(0.118, -0.02),
  ]),
  shotgun: () => build([
    ['poly', 0, 0, 0.02, 0.075, 0.12, 0.34],
    ['steel', 0, 0.02, -0.42, 0.046, 0.046, 0.56, HALF_PI, true],
    ['steel', 0, -0.045, -0.40, 0.038, 0.038, 0.50, HALF_PI, true],
    ['wood', 0, -0.035, -0.30, 0.070, 0.070, 0.26],
    ['wood', 0, -0.02, 0.28, 0.062, 0.115, 0.30],
    ['poly', 0, -0.135, 0.10, 0.05, 0.16, 0.06, 0.30],
    ['metal', 0, 0.075, -0.05, 0.03, 0.018, 0.22],
    ...ghostRing(0.105, 0.02, -0.60),
  ]),
  sniper: () => build([
    ['poly', 0, 0, 0.04, 0.070, 0.11, 0.46],
    ['steel', 0, 0.008, -0.60, 0.030, 0.030, 0.72, HALF_PI, true],
    ['steel', 0, 0.008, -0.98, 0.046, 0.046, 0.10],
    ['poly', 0, -0.02, 0.36, 0.058, 0.12, 0.34],
    ['poly', 0, -0.135, 0.12, 0.05, 0.17, 0.06, 0.30],
    ['poly', 0, -0.15, -0.10, 0.05, 0.16, 0.08, -0.05],
    ['metal', 0.04, -0.09, -0.55, 0.02, 0.14, 0.02, 0.4],
    // scope: tube, objective bell, turrets, rings, eyepiece and lens
    ['metal', 0, 0.10, -0.02, 0.048, 0.048, 0.46, HALF_PI, true],
    ['metal', 0, 0.10, -0.26, 0.076, 0.076, 0.10, HALF_PI, true],
    ['metal', 0, 0.10, 0.18, 0.064, 0.064, 0.07, HALF_PI, true],
    ['metal', 0, 0.145, -0.05, 0.030, 0.030, 0.030, 0, true],
    ['metal', 0.042, 0.10, -0.05, 0.030, 0.030, 0.030],
    ['metal', 0, 0.062, -0.10, 0.025, 0.03, 0.05],
    ['metal', 0, 0.062, 0.10, 0.025, 0.03, 0.05],
    ['glass', 0, 0.10, 0.213, 0.056, 0.056, 0.008, HALF_PI, true],
    ['glass', 0, 0.10, -0.308, 0.068, 0.068, 0.008, HALF_PI, true],
  ]),
};

// Optics. `ads` is the view-space offset that puts the sight line on the screen
// centre. `ads[1]` is not a taste value: it must be exactly
// -(reticle's model-space y) * VIEWMODEL_SCALE, or the sight picture sits off
// centre. player.js rescales it by the ADS FOV compensation factor, which
// leaves the relationship intact.
//
//   VIEWMODEL_SCALE = 0.44
//   reflex  reticle y 0.126 -> -0.05544
//   holo    reticle y 0.118 -> -0.05192
//   ghost   reticle y 0.105 -> -0.04620
//   scope   reticle y 0.100 -> -0.04400
export const OPTICS = {
  reflex: {
    kind: 'reflex', name: 'RDS-2 REFLEX', mag: '1x',
    reticle: 'dot', color: [255, 92, 60], shroud: 0.0,
    ads: [0, -0.05544, -0.132],
  },
  holo: {
    kind: 'holo', name: 'EO-9 HOLO', mag: '1x',
    reticle: 'circledot', color: [255, 74, 52], shroud: 0.0,
    ads: [0, -0.05192, -0.131],
  },
  ghost: {
    kind: 'ghost', name: 'GHOST RING', mag: '1x',
    reticle: 'ring', color: [120, 255, 205], shroud: 0.0,
    ads: [0, -0.04620, -0.132],
  },
  scope: {
    // The eyepiece sits at model z +0.213; at -0.060 that put the back of the
    // scope behind the near plane and sheared the model open while aiming.
    kind: 'scope', name: 'TX-8 TELESCOPIC', mag: '8x',
    reticle: 'mildot', color: [130, 255, 205], shroud: 1.0,
    ads: [0, -0.04400, -0.150],
  },
};

export const WEAPONS = [
  {
    id: 'rifle', name: 'RK-74 SPECTRE', model: 'rifle', optic: OPTICS.reflex,
    damage: 32, headMult: 2.4, interval: 0.092, mag: 30, reserve: 240, auto: true,
    spread: 0.021, spreadAds: 0.0035, spreadMove: 0.028, bloom: 0.0075, bloomMax: 0.05,
    recoil: 1.35, recoilH: 0.55, reload: 2.05, zoom: 0.60, adsSpeed: 11,
    pellets: 1, range: 180, tracerEvery: 3,
    sound: { body: 1.0, bright: 1.0, punch: 1.0, tail: 1.0, gain: 1.0 },
    grip: [0.140, -0.144, -0.40],
  },
  {
    id: 'smg', name: 'V9 WRAITH', model: 'smg', optic: OPTICS.holo,
    damage: 21, headMult: 2.0, interval: 0.058, mag: 40, reserve: 320, auto: true,
    spread: 0.030, spreadAds: 0.0090, spreadMove: 0.040, bloom: 0.009, bloomMax: 0.07,
    recoil: 0.95, recoilH: 0.75, reload: 1.75, zoom: 0.70, adsSpeed: 14,
    pellets: 1, range: 110, tracerEvery: 2,
    sound: { body: 0.75, bright: 1.25, punch: 0.7, tail: 0.7, gain: 0.85 },
    grip: [0.135, -0.138, -0.36],
  },
  {
    id: 'shotgun', name: 'M9 BREACHER', model: 'shotgun', optic: OPTICS.ghost,
    damage: 17, headMult: 1.6, interval: 0.72, mag: 8, reserve: 64, auto: false,
    spread: 0.075, spreadAds: 0.048, spreadMove: 0.085, bloom: 0.0, bloomMax: 0.0,
    recoil: 4.2, recoilH: 1.2, reload: 2.6, zoom: 0.88, adsSpeed: 9,
    pellets: 10, range: 46, tracerEvery: 0,
    sound: { body: 1.5, bright: 0.85, punch: 1.7, tail: 1.4, gain: 1.15 },
    grip: [0.152, -0.154, -0.34],
  },
  {
    id: 'sniper', name: 'AX-50 REAPER', model: 'sniper', optic: OPTICS.scope,
    damage: 155, headMult: 2.0, interval: 1.15, mag: 5, reserve: 40, auto: false,
    spread: 0.055, spreadAds: 0.0004, spreadMove: 0.09, bloom: 0.0, bloomMax: 0.0,
    recoil: 6.5, recoilH: 1.0, reload: 3.0, zoom: 0.16, adsSpeed: 7,
    pellets: 1, range: 400, tracerEvery: 1,
    sound: { body: 1.7, bright: 1.1, punch: 1.9, tail: 1.9, gain: 1.3 },
    grip: [0.138, -0.142, -0.44],
  },
];

// Built once and shared. Rebuilding these per Player leaked a VAO and several
// GL buffers on every respawn.
//
// The cache is keyed on the GL generation: a context loss invalidates every VAO
// and buffer in here, and handing the stale ones back made all five view-model
// draws fail with INVALID_OPERATION — the weapon simply vanished for the rest
// of the session, which is exactly the case the restore path exists to survive.
let MODEL_CACHE = null;
let MODEL_CACHE_GEN = -1;

export function buildWeaponModels() {
  if (MODEL_CACHE && MODEL_CACHE_GEN === glGeneration) return MODEL_CACHE;
  MODEL_CACHE_GEN = glGeneration;
  MODEL_CACHE = {};
  for (const w of WEAPONS) {
    const parts = MODELS[w.model]();
    for (const p of parts) {
      p.model = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      p.prevModel = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      p.shadow = false;   // view models never cast into the sun shadow map
    }
    MODEL_CACHE[w.id] = { parts, muzzle: muzzleFor(w.model) };
  }
  return MODEL_CACHE;
}

function muzzleFor(model) {
  switch (model) {
    case 'smg': return [0, 0.004, -0.60];
    case 'shotgun': return [0, 0.02, -0.72];
    case 'sniper': return [0, 0.008, -1.05];
    default: return [0, 0.006, -0.84];
  }
}
