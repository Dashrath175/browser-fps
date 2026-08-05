// Procedural mesh builders. All unit-sized and centered so instances just scale.
//
// Every builder returns typed arrays. They are written into ordinary arrays
// first — that is far more readable for geometry this fiddly — and packed on the
// way out, so mergeGeom() and Mesh() can both read them without a copy. The
// builders themselves run a handful of times; the merge runs over every vertex
// of every prop on the map, and that is where the packing pays for itself.
function pack(position, normal, uv, index) {
  return {
    position: new Float32Array(position),
    normal: new Float32Array(normal),
    uv: new Float32Array(uv),
    index: new Uint32Array(index),
  };
}

export function boxGeom(w = 1, h = 1, d = 1) {
  const position = [], normal = [], uv = [], index = [];
  const hx = w / 2, hy = h / 2, hz = d / 2;
  const faces = [
    { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0], o: [0, 0, hz], su: hx, sv: hy },
    { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0], o: [0, 0, -hz], su: hx, sv: hy },
    { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0], o: [hx, 0, 0], su: hz, sv: hy },
    { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0], o: [-hx, 0, 0], su: hz, sv: hy },
    { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1], o: [0, hy, 0], su: hx, sv: hz },
    { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1], o: [0, -hy, 0], su: hx, sv: hz },
  ];
  for (const f of faces) {
    const base = position.length / 3;
    for (const [su, sv, tu, tv] of [[-1, -1, 0, 0], [1, -1, 1, 0], [1, 1, 1, 1], [-1, 1, 0, 1]]) {
      position.push(
        f.o[0] + f.u[0] * su * f.su + f.v[0] * sv * f.sv,
        f.o[1] + f.u[1] * su * f.su + f.v[1] * sv * f.sv,
        f.o[2] + f.u[2] * su * f.su + f.v[2] * sv * f.sv);
      normal.push(f.n[0], f.n[1], f.n[2]);
      uv.push(tu, tv);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return pack(position, normal, uv, index);
}

export function planeGeom(seg = 1) {
  const position = [], normal = [], uv = [], index = [];
  for (let z = 0; z <= seg; z++) {
    for (let x = 0; x <= seg; x++) {
      position.push(x / seg - 0.5, 0, z / seg - 0.5);
      normal.push(0, 1, 0);
      uv.push(x / seg, z / seg);
    }
  }
  for (let z = 0; z < seg; z++) {
    for (let x = 0; x < seg; x++) {
      const a = z * (seg + 1) + x, b = a + 1, c = a + seg + 1, d = c + 1;
      index.push(a, c, b, b, c, d);
    }
  }
  return pack(position, normal, uv, index);
}

export function cylinderGeom(seg = 16, capped = true) {
  const position = [], normal = [], uv = [], index = [];
  for (let i = 0; i <= seg; i++) {
    const t = i / seg, a = t * Math.PI * 2;
    const x = Math.cos(a) * 0.5, z = Math.sin(a) * 0.5;
    position.push(x, -0.5, z); normal.push(x * 2, 0, z * 2); uv.push(t, 0);
    position.push(x, 0.5, z); normal.push(x * 2, 0, z * 2); uv.push(t, 1);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  if (capped) {
    for (const sy of [0.5, -0.5]) {
      const center = position.length / 3;
      position.push(0, sy, 0); normal.push(0, Math.sign(sy), 0); uv.push(0.5, 0.5);
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2;
        position.push(Math.cos(a) * 0.5, sy, Math.sin(a) * 0.5);
        normal.push(0, Math.sign(sy), 0);
        uv.push(Math.cos(a) * 0.5 + 0.5, Math.sin(a) * 0.5 + 0.5);
      }
      for (let i = 0; i < seg; i++) {
        if (sy > 0) index.push(center, center + i + 1, center + i + 2);
        else index.push(center, center + i + 2, center + i + 1);
      }
    }
  }
  return pack(position, normal, uv, index);
}

// Cylinder that narrows toward the top — tree trunks, tapered posts.
export function taperedCylGeom(seg = 8, topScale = 0.55) {
  const position = [], normal = [], uv = [], index = [];
  const slope = (0.5 - 0.5 * topScale);
  for (let i = 0; i <= seg; i++) {
    const t = i / seg, a = t * Math.PI * 2;
    const cx = Math.cos(a), cz = Math.sin(a);
    // normal tilts outward-and-up by the taper so lighting reads as a cone
    const nl = Math.hypot(1, slope) || 1;
    position.push(cx * 0.5, -0.5, cz * 0.5);
    normal.push(cx / nl, slope / nl, cz / nl);
    uv.push(t, 0);
    position.push(cx * 0.5 * topScale, 0.5, cz * 0.5 * topScale);
    normal.push(cx / nl, slope / nl, cz / nl);
    uv.push(t, 1);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
  }
  // single cap on top; the base is always buried in the ground
  const center = position.length / 3;
  position.push(0, 0.5, 0); normal.push(0, 1, 0); uv.push(0.5, 0.5);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    position.push(Math.cos(a) * 0.5 * topScale, 0.5, Math.sin(a) * 0.5 * topScale);
    normal.push(0, 1, 0);
    uv.push(Math.cos(a) * 0.5 + 0.5, Math.sin(a) * 0.5 + 0.5);
  }
  for (let i = 0; i < seg; i++) index.push(center, center + i + 1, center + i + 2);
  return pack(position, normal, uv, index);
}

// Cone: palm crowns, conifers, rubble piles.
export function coneGeom(seg = 8) {
  const position = [], normal = [], uv = [], index = [];
  const nl = Math.hypot(1, 0.5) || 1;
  for (let i = 0; i <= seg; i++) {
    const t = i / seg, a = t * Math.PI * 2;
    const cx = Math.cos(a), cz = Math.sin(a);
    position.push(cx * 0.5, -0.5, cz * 0.5);
    normal.push(cx / nl, 0.5 / nl, cz / nl);
    uv.push(t, 0);
    position.push(0, 0.5, 0);
    normal.push(cx / nl, 0.5 / nl, cz / nl);
    uv.push(t, 1);
  }
  for (let i = 0; i < seg; i++) {
    const a = i * 2;
    index.push(a, a + 1, a + 2);
  }
  const center = position.length / 3;
  position.push(0, -0.5, 0); normal.push(0, -1, 0); uv.push(0.5, 0.5);
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * Math.PI * 2;
    position.push(Math.cos(a) * 0.5, -0.5, Math.sin(a) * 0.5);
    normal.push(0, -1, 0);
    uv.push(Math.cos(a) * 0.5 + 0.5, Math.sin(a) * 0.5 + 0.5);
  }
  for (let i = 0; i < seg; i++) index.push(center, center + i + 2, center + i + 1);
  return pack(position, normal, uv, index);
}

export function sphereGeom(rings = 14, seg = 20) {
  const position = [], normal = [], uv = [], index = [];
  for (let y = 0; y <= rings; y++) {
    const v = y / rings, phi = v * Math.PI;
    for (let x = 0; x <= seg; x++) {
      const u = x / seg, theta = u * Math.PI * 2;
      const nx = Math.sin(phi) * Math.cos(theta);
      const ny = Math.cos(phi);
      const nz = Math.sin(phi) * Math.sin(theta);
      position.push(nx * 0.5, ny * 0.5, nz * 0.5);
      normal.push(nx, ny, nz);
      uv.push(u, v);
    }
  }
  for (let y = 0; y < rings; y++) {
    for (let x = 0; x < seg; x++) {
      const a = y * (seg + 1) + x, b = a + seg + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  return pack(position, normal, uv, index);
}

// Merge geometries with per-part transforms into one mesh (used for props/weapons).
//
// This is the hottest function in the whole load: the compound bakes ~5700 props
// down to ~190k vertices through here, so it is written for the machine rather
// than for looks. Three things matter, and they were all being paid per vertex
// before:
//
//   * the output was four unbounded JS arrays grown by push(), which reallocate
//     and then have to be copied again into typed arrays for the GPU. Sizing the
//     buffers up front and writing into them directly removes both.
//   * the rotation was a closure returning a fresh [x,y,z] — two array
//     allocations per vertex, ~380k of them, all immediately garbage.
//   * most props are axis-aligned or uniformly scaled, and neither case needs
//     the general path at all.
const ZERO3 = [0, 0, 0];
const ONE3 = [1, 1, 1];

export function mergeGeom(parts) {
  let nv = 0, ni = 0;
  for (let k = 0; k < parts.length; k++) {
    nv += parts[k].geom.position.length;
    ni += parts[k].geom.index.length;
  }
  const position = new Float32Array(nv);
  const normal = new Float32Array(nv);
  const uv = new Float32Array((nv / 3) * 2);
  const index = new Uint32Array(ni);

  let vo = 0, uo = 0, io = 0, base = 0;
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    const g = p.geom;
    const gp = g.position, gn = g.normal, gu = g.uv, gi = g.index;
    const n = gp.length;
    const t = p.t || ZERO3, s = p.s || ONE3;
    const tx = t[0], ty = t[1], tz = t[2];
    const s0 = s[0], s1 = s[1], s2 = s[2];
    const rx = p.rx || 0, ry = p.ry || 0, rz = p.rz || 0;
    // Under a uniform scale the inverse-scaled normal is just the source normal
    // shortened by 1/s, so normalising it hands back the source normal
    // unchanged — every builder above emits unit normals. Rotation preserves
    // length, so the whole inverse-scale-and-normalise step drops out.
    const uniform = s0 === s1 && s1 === s2;
    const i0 = 1 / s0, i1 = 1 / s1, i2 = 1 / s2;

    if (rx === 0 && ry === 0 && rz === 0) {
      for (let i = 0; i < n; i += 3) {
        position[vo + i] = gp[i] * s0 + tx;
        position[vo + i + 1] = gp[i + 1] * s1 + ty;
        position[vo + i + 2] = gp[i + 2] * s2 + tz;
        if (uniform) {
          normal[vo + i] = gn[i]; normal[vo + i + 1] = gn[i + 1]; normal[vo + i + 2] = gn[i + 2];
        } else {
          const nx = gn[i] * i0, ny = gn[i + 1] * i1, nz = gn[i + 2] * i2;
          const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          normal[vo + i] = nx / l; normal[vo + i + 1] = ny / l; normal[vo + i + 2] = nz / l;
        }
      }
    } else {
      // Z, then X, then Y — the order the whole level was authored against.
      const cy = Math.cos(ry), sy = Math.sin(ry);
      const cx = Math.cos(rx), sx = Math.sin(rx);
      const cz = Math.cos(rz), sz = Math.sin(rz);
      for (let i = 0; i < n; i += 3) {
        let x = gp[i] * s0, y = gp[i + 1] * s1, z = gp[i + 2] * s2;
        let a = x * cz - y * sz, b = x * sz + y * cz;
        let e = b * cx - z * sx, f = b * sx + z * cx;
        position[vo + i] = a * cy + f * sy + tx;
        position[vo + i + 1] = e + ty;
        position[vo + i + 2] = -a * sy + f * cy + tz;

        if (uniform) {
          x = gn[i]; y = gn[i + 1]; z = gn[i + 2];
        } else {
          x = gn[i] * i0; y = gn[i + 1] * i1; z = gn[i + 2] * i2;
          const l = Math.sqrt(x * x + y * y + z * z) || 1;
          x /= l; y /= l; z /= l;
        }
        a = x * cz - y * sz; b = x * sz + y * cz;
        e = b * cx - z * sx; f = b * sx + z * cx;
        normal[vo + i] = a * cy + f * sy;
        normal[vo + i + 1] = e;
        normal[vo + i + 2] = -a * sy + f * cy;
      }
    }

    uv.set(gu, uo);
    for (let i = 0; i < gi.length; i++) index[io + i] = gi[i] + base;
    vo += n; uo += gu.length; io += gi.length; base += n / 3;
  }
  // Already exactly the buffers the GPU wants — handing them back untouched is
  // the point of sizing them up front.
  return { position, normal, uv, index };
}
