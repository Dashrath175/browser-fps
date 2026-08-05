// Difficulty presets. Every knob the AI and the wave director read lives here
// so a mode is one object rather than scattered magic numbers.

export const DIFFICULTIES = {
  easy: {
    id: 'easy', label: 'Recruit', color: 'rgba(110,255,196,0.9)',
    blurb: 'Forgiving. Slower hostiles, fast regeneration, generous resupply.',

    // hostiles
    hpScale: 0.70,          // multiplies base + per-wave health
    damageScale: 0.55,      // multiplies per-shot damage
    speedScale: 0.85,
    accuracyBase: 0.20,     // baseline hit chance before wave scaling
    accuracyGain: 0.020,    // added per wave
    accuracyMax: 0.58,
    fireRate: 0.78,         // <1 means longer gaps between bursts
    sightRange: 38,
    eliteFromWave: 5,
    eliteChance: 0.035,     // per wave, capped below
    eliteChanceMax: 0.16,

    // wave director
    waveBase: 4, wavePerWave: 1.6, waveMax: 24,
    aliveCap: 9,
    spawnGapMin: 0.7, spawnGapMax: 1.7,
    intermission: 8.0,

    // player
    regenDelay: 3.0, regenRate: 40,
    startGrenades: 5, waveGrenades: 3,
    medkitHeal: 60, resupplyFrac: 0.60,
    scoreMult: 0.7,
  },

  normal: {
    id: 'normal', label: 'Operator', color: 'rgba(255,196,90,0.9)',
    blurb: 'The intended fight. Steady pressure, real consequences for mistakes.',

    hpScale: 1.0,
    damageScale: 1.0,
    speedScale: 1.0,
    accuracyBase: 0.32,
    accuracyGain: 0.035,
    accuracyMax: 0.78,
    fireRate: 1.0,
    sightRange: 48,
    eliteFromWave: 3,
    eliteChance: 0.06,
    eliteChanceMax: 0.30,

    waveBase: 5, wavePerWave: 2.2, waveMax: 34,
    aliveCap: 14,
    spawnGapMin: 0.35, spawnGapMax: 1.1,
    intermission: 6.5,

    regenDelay: 4.2, regenRate: 26,
    startGrenades: 4, waveGrenades: 2,
    medkitHeal: 45, resupplyFrac: 0.40,
    scoreMult: 1.0,
  },

  hard: {
    id: 'hard', label: 'Blackout', color: 'rgba(255,90,72,0.95)',
    blurb: 'Relentless. Elites early, accurate fire, almost no time to breathe.',

    hpScale: 1.45,
    damageScale: 1.60,
    speedScale: 1.15,
    accuracyBase: 0.46,
    accuracyGain: 0.045,
    accuracyMax: 0.92,
    fireRate: 1.35,
    sightRange: 60,
    eliteFromWave: 2,
    eliteChance: 0.10,
    eliteChanceMax: 0.45,

    waveBase: 7, wavePerWave: 3.0, waveMax: 46,
    aliveCap: 20,
    spawnGapMin: 0.18, spawnGapMax: 0.62,
    intermission: 4.5,

    regenDelay: 6.5, regenRate: 16,
    startGrenades: 3, waveGrenades: 1,
    medkitHeal: 35, resupplyFrac: 0.28,
    scoreMult: 1.6,
  },
};

export const DEFAULT_DIFFICULTY = 'normal';
const STORE_KEY = 'blackops.difficulty';

export function loadDifficulty() {
  try {
    const id = localStorage.getItem(STORE_KEY);
    if (id && DIFFICULTIES[id]) return DIFFICULTIES[id];
  } catch { /* storage can be unavailable; the default is fine */ }
  return DIFFICULTIES[DEFAULT_DIFFICULTY];
}

export function saveDifficulty(id) {
  try { localStorage.setItem(STORE_KEY, id); } catch { /* non-fatal */ }
}

// Best score is tracked per difficulty — a Recruit run and a Blackout run are
// not the same achievement.
export function loadBest(id) {
  try { return +localStorage.getItem(`blackops.best.${id}`) || 0; } catch { return 0; }
}

export function saveBest(id, score) {
  try {
    if (score > loadBest(id)) localStorage.setItem(`blackops.best.${id}`, String(score));
  } catch { /* non-fatal */ }
}
