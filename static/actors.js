/* Cars and people as meshes, posed every frame from the sim's bodies.
   Why procedural: no realistic open-licence car or character set exists that fits our physics boxes, so the
   bodies are lofted from each type's own dimensions (the mesh is exactly what the collider is) and people are
   jointed capsule figures animated from their sim state; knocked down, they take the ragdoll's bone rotations. */
import * as THREE from 'three';
import { mergeGeometries } from './vendor/addons/BufferGeometryUtils.js';
import { CAR_TYPES, mulberry } from './sim.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const pw = (v, e) => Math.sign(v) * Math.abs(v) ** e;
const PAINT = { red: 0xa80f16, white: 0xdfe1e4, black: 0x0b0b0d, silver: 0x8d949b, blue: 0x12409a, yellow: 0xd9a60c, green: 0x195c33, orange: 0xd2581a, teal: 0x0f8080, purple: 0x52268f };
// rear = [how many metres the tail takes to round off, how much of its height the tail keeps]: an SUV ends square, a coupe tapers
const SHAPE = { sedan: { nose: 0.13, tail: 0.07, rake: [0.45, 0.4], rear: [0.3, 0.68] }, sport: { nose: 0.14, tail: 0.03, rake: [0.55, 0.72], rear: [0.35, 0.55] }, suv: { nose: 0.14, tail: 0.02, rake: [0.32, 0.12], rear: [0.16, 0.85] } };
const FACE = 0.76;   // half-width of the flat bumper face, as a share of the body's

/* The lower body: rings along the length, wheel arches cut into the sill line, ends closed to a rounded bumper. */
function bodyGeometry(T, S) {
  const N = 60, K = 20, pos = [], idx = [], [, , chz, zoff] = T.cabin, axle = T.r - T.clear - T.hy, ra = T.r + 0.085;
  for (let i = 0; i <= N; i++) {
    const z = T.hz * Math.sin((i / N - 0.5) * Math.PI), [rd, keep] = z > 0 ? [0.45, 0.5] : S.rear, round = Math.sqrt(1 - (1 - clamp((T.hz - Math.abs(z)) / rd, 0, 1)) ** 2);
    const w = T.hx * (0.8 + 0.2 * round) * (1 - 0.05 * (z / T.hz) ** 2);
    let top = T.hy - S.nose * ss(zoff + chz - 0.2, T.hz, z) - S.tail * ss(zoff - chz + 0.2, -T.hz, z), bot = -T.hy + 0.03;
    for (const zw of [T.wb, -T.wb]) if (Math.abs(z - zw) < ra) bot = Math.max(bot, axle + Math.sqrt(ra * ra - (z - zw) ** 2));
    top = Math.max(top, bot + 0.08);
    top = -0.05 + (top + 0.05) * (keep + (1 - keep) * round); bot = -0.05 + (bot + 0.05) * (0.55 + 0.45 * round);
    const mid = (top + bot) / 2;
    for (let k = 0; k < K; k++) { const a = k / K * Math.PI * 2, sn = Math.sin(a); pos.push(w * pw(Math.cos(a), 0.42), sn > 0 ? mid + (top - mid) * sn ** 0.5 : mid - (mid - bot) * (-sn) ** 0.3, z); }
  }
  for (let i = 0; i < N; i++) for (let k = 0; k < K; k++) { const a = i * K + k, b = i * K + (k + 1) % K, c = a + K, d = b + K; idx.push(a, b, c, b, d, c); }
  const cap = (ring, z, flip) => { const c = pos.length / 3; pos.push(0, -0.05, z); for (let k = 0; k < K; k++) idx.push(c, ring + (flip ? (k + 1) % K : k), ring + (flip ? k : (k + 1) % K)); };
  cap(N * K, T.hz, false); cap(0, -T.hz, true);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/* The greenhouse: rings going up, leaning in. Group 0 is glass; group 1 is paint: the sill, the four corner
   pillars and the roof, which is what makes it read as a car and not a glass dome. */
function cabinGeometry(T, S) {
  const K = 28, LV = [0, 0.05, 0.2, 0.4, 0.6, 0.78, 0.9, 0.97, 1], PILLAR = [3, 10, 17, 24], pos = [], glass = [], paint = [], [chx, chy, chz, zoff] = T.cabin, y0 = T.hy - 0.03;
  for (const v of LV) {
    const lean = v ** 1.4, w = chx * (1 - 0.17 * lean), zf = chz * (1 - S.rake[0] * lean), zr = chz * (1 - S.rake[1] * lean);
    for (let k = 0; k < K; k++) { const a = k / K * Math.PI * 2, sn = Math.sin(a); pos.push(w * pw(Math.cos(a), 0.3), y0 + (2 * chy + 0.03) * (1 - (1 - v) ** 1.6), zoff + (sn > 0 ? zf : zr) * pw(sn, 0.3)); }
  }
  const L = LV.length - 1;
  for (let j = 0; j < L; j++) for (let k = 0; k < K; k++) { const a = j * K + k, b = j * K + (k + 1) % K, c = a + K, d = b + K; (j >= 1 && j <= 4 && !PILLAR.includes(k) ? glass : paint).push(a, c, b, b, c, d); }
  const c = pos.length / 3; pos.push(0, y0 + 2 * chy + 0.05, zoff);
  for (let k = 0; k < K; k++) paint.push(c, L * K + (k + 1) % K, L * K + k);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex([...glass, ...paint]); g.computeVertexNormals();
  g.addGroup(0, glass.length, 0); g.addGroup(glass.length, paint.length, 1);
  return g;
}
function wheelGeometry(r) {
  const w = 0.115, tire = new THREE.LatheGeometry([[r - 0.11, -w], [r - 0.025, -w], [r, -w + 0.035], [r, w - 0.035], [r - 0.025, w], [r - 0.11, w]].map(p => new THREE.Vector2(...p)), 28);
  const rim = [new THREE.CylinderGeometry(r - 0.105, r - 0.105, 0.17, 24), new THREE.CylinderGeometry(0.06, 0.06, 0.25, 12)];
  for (let k = 0; k < 5; k++) rim.push(new THREE.BoxGeometry(0.055, 0.24, (r - 0.11) * 2).rotateY(k * Math.PI / 5));
  return mergeGeometries([tire, mergeGeometries(rim)], true).rotateZ(Math.PI / 2);
}

const MAT = {
  glass: new THREE.MeshPhysicalMaterial({ color: 0x05080b, roughness: 0.03, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.5 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x0a0a0b, roughness: 0.85, side: THREE.DoubleSide }),
  alloy: new THREE.MeshStandardMaterial({ color: 0x9ea3a8, roughness: 0.25, metalness: 1 }),
  dark: new THREE.MeshStandardMaterial({ color: 0x050506, roughness: 0.6, metalness: 0.3 }),
  head: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff1d8).multiplyScalar(7) }),
  headOff: new THREE.MeshStandardMaterial({ color: 0xb8c0c8, roughness: 0.1, metalness: 0.9 }),
  plate: new THREE.MeshStandardMaterial({ color: 0xd8d8d0, roughness: 0.5 }),
};
const GEO = {};
for (const [name, T] of Object.entries(CAR_TYPES)) GEO[name] = { body: bodyGeometry(T, SHAPE[name]), cabin: cabinGeometry(T, SHAPE[name]), wheel: wheelGeometry(T.r) };

function carView(c, scene, glow) {
  const T = c.T, G = GEO[c.type], S = SHAPE[c.type], g = new THREE.Group(), front = T.hy - S.nose, rear = T.hy - S.tail, fw = T.hx * FACE;
  const paint = new THREE.MeshPhysicalMaterial({ metalness: 0.6, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.0 });
  const tail = new THREE.MeshBasicMaterial({ color: 0xff1a12 });
  const add = (geo, mat, x = 0, y = 0, z = 0, shadow = false) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = shadow; g.add(m); return m; };
  const body = add(G.body.clone(), paint, 0, 0, 0, true), base = G.body.attributes.position.array;
  body.receiveShadow = true;
  add(G.cabin, [MAT.glass, paint], 0, 0, 0, true);
  add(new THREE.BoxGeometry(T.hx * 2 - 0.5, T.hy * 1.1, T.hz * 2 - 1.3), MAT.dark, 0, -T.hy * 0.4, 0);
  const lamps = [1, -1].map(s => add(new THREE.BoxGeometry(0.34, 0.07, 0.1), MAT.head, s * (fw - 0.2), front * 0.5 - 0.08, T.hz - 0.04));
  add(new THREE.BoxGeometry(fw * 2 - 0.06, 0.055, 0.08), tail, 0, (rear + 0.05) * S.rear[1] - 0.12, -T.hz + 0.03);
  add(new THREE.BoxGeometry(fw * 1.5, 0.15, 0.06), MAT.dark, 0, -T.hy * 0.42, T.hz - 0.02);
  add(new THREE.BoxGeometry(fw * 1.7, 0.13, 0.06), MAT.dark, 0, -T.hy * 0.62, -T.hz + 0.02);
  add(new THREE.BoxGeometry(0.46, 0.11, 0.03), MAT.plate, 0, -T.hy * 0.35, -T.hz + 0.02);
  for (const s of [1, -1]) add(new THREE.BoxGeometry(0.17, 0.1, 0.08), paint, s * (T.cabin[0] + 0.1), T.hy + 0.07, T.cabin[3] + T.cabin[2] * 0.66);
  const wheels = [[1, 1], [-1, 1], [1, -1], [-1, -1]].map(([sx, sz]) => { const m = add(G.wheel, [MAT.rubber, MAT.alloy], sx * T.track, 0, sz * T.wb, true); m.rotation.order = 'YXZ'; return m; });
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 11).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glow, color: new THREE.Color(0xfff0d0).multiplyScalar(0.55), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  beam.layers.set(1); scene.add(beam);
  scene.add(g);
  let gen = -1, dents = -1;
  return () => {
    g.position.set(c.x, c.y, c.z); g.quaternion.copy(c.q);
    if (gen !== c.gen) { gen = c.gen; dents = -1; paint.color.setHex(PAINT[c.color]); }
    if (dents !== c.dents.length) {   // crumple: every dent pulls the nearby skin towards the middle of the car
      dents = c.dents.length;
      const p = body.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        let x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
        for (const d of c.dents) {
          const k = 1 - Math.hypot(x - d.x, z - d.z) / 0.95; if (k <= 0) continue;
          const nx = (d.x / T.hx) ** 3, nz = (d.z / T.hz) ** 3, n = Math.hypot(nx, nz) || 1, push = d.depth * k * k * (0.8 + 0.4 * Math.sin(i * 12.9898));
          x -= nx / n * push; z -= nz / n * push; y -= push * 0.15 * Math.sin(i * 7.1);
        }
        p.setXYZ(i, x, y, z);
      }
      p.needsUpdate = true; body.geometry.computeVertexNormals();
    }
    const ang = -c.steer * T.steer / (1 + Math.abs(c.speed) * 0.05);
    wheels.forEach((w, i) => { w.position.y = c.connY - c.susp[i]; w.rotation.set(-c.spin[i], i < 2 ? ang : 0, 0); });
    const on = !!c.driver && c.damage < 1;
    lamps.forEach(l => { l.material = on ? MAT.head : MAT.headOff; });
    tail.color.setRGB(c.braking && on ? 9 : on ? 1.6 : 0.25, 0.05, 0.03);
    beam.visible = on && c.up > 0.7;
    if (on) { const s = Math.sin(c.h), k = Math.cos(c.h), d = T.hz + 5; beam.position.set(c.x + s * d, c.y - T.hy - T.clear + 0.04, c.z + k * d); beam.rotation.y = c.h; }
  };
}

// ---- people -------------------------------------------------------------------------------------------------
const cap = (r, len) => new THREE.CapsuleGeometry(r, len, 6, 12), ball = (r, x = 0, y = 0, z = 0) => new THREE.SphereGeometry(r, 14, 10).translate(x, y, z);
/* A limb segment hanging from its joint: tapered, with a ball at each end so a bent elbow or knee stays closed. */
const taper = (r1, r2, len) => mergeGeometries([new THREE.CylinderGeometry(r1, r2, len, 14, 1, true).translate(0, -len / 2, 0), ball(r1), ball(r2, 0, -len, 0)]);
const PG = {
  torso: new THREE.LatheGeometry([[0.118, 0], [0.108, 0.13], [0.128, 0.3], [0.142, 0.42], [0.1, 0.5], [0.046, 0.535]].map(p => new THREE.Vector2(...p)), 18).scale(1.3, 1, 0.8),
  pelvis: cap(0.13, 0.08).scale(1.2, 1, 0.85),
  head: mergeGeometries([new THREE.SphereGeometry(0.1, 20, 16).scale(0.92, 1.16, 1.02), ball(0.016, 0, -0.012, 0.098), ball(0.02, 0.093, 0, 0.005), ball(0.02, -0.093, 0, 0.005)]),
  eyes: mergeGeometries([ball(0.011, 0.034, 0.014, 0.089), ball(0.011, -0.034, 0.014, 0.089)]),
  hair: new THREE.SphereGeometry(0.106, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55).scale(0.95, 1.14, 1.06).rotateX(-0.3), long: cap(0.08, 0.12).scale(1.15, 1, 0.6),
  neck: new THREE.CylinderGeometry(0.042, 0.05, 0.1, 10), upper: taper(0.052, 0.042, 0.28), fore: taper(0.04, 0.03, 0.25),
  hand: new THREE.SphereGeometry(0.04, 10, 8).scale(0.75, 1.25, 1), thigh: taper(0.088, 0.06, 0.44), shin: taper(0.058, 0.042, 0.42),
  shoe: cap(0.05, 0.13).rotateX(Math.PI / 2).scale(1.05, 0.8, 1).translate(0, -0.43, 0.06),
};
const EYES = new THREE.MeshStandardMaterial({ color: 0x0c0a09, roughness: 0.3 });
const SKIN = [0xe8b998, 0xc98e66, 0x9a6541, 0x6b4428, 0xf0c8a8], HAIR = [0x1a1410, 0x3a2a1c, 0x0c0c0c, 0x6a4a2a, 0x8a8a88, 0xb89a5a];
const TOPS = [0x2a4a7a, 0x7a2a2a, 0xd8d8d2, 0x1c1c1e, 0x3a6a4a, 0xc8a23a, 0x5a3a7a, 0xd06a3a, 0x2a7a82, 0xe8e0d0], LEGS = [0x1a2233, 0x2a2a2c, 0x3a4a66, 0x4a3a2a, 0x15161a, 0x6a6a62];

function pedView(p, scene) {
  const r = mulberry(p.seed), pick = a => a[Math.floor(r() * a.length)], m = hex => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.85 });
  const skin = m(pick(SKIN)), top = m(p.isPlayer ? 0xb5202a : pick(TOPS)), leg = m(p.isPlayer ? 0x16181d : pick(LEGS)), hair = m(pick(HAIR)), shoe = m(p.isPlayer ? 0xe8e8e8 : 0x141414), sleeve = p.isPlayer || r() < 0.5 ? top : skin;
  const node = (parent, x, y, z) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };
  const mesh = (parent, geo, mat, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, mat); o.position.set(x, y, z); o.castShadow = true; parent.add(o); return o; };
  const root = new THREE.Group(), hips = node(root, 0, 0.95, 0), spine = node(hips, 0, 0.06, 0), head = node(spine, 0, 0.56, 0), build = 0.92 + r() * 0.2;
  root.scale.set(build, 0.96 + r() * 0.1, build);
  mesh(hips, PG.pelvis, leg, 0, 0.02, 0); mesh(spine, PG.torso, top, 0, -0.02, 0); mesh(spine, PG.neck, skin, 0, 0.53, 0);
  mesh(head, PG.head, skin, 0, 0.1, 0); mesh(head, PG.eyes, EYES, 0, 0.1, 0); mesh(head, PG.hair, hair, 0, 0.115, -0.012);
  if (!p.isPlayer && r() < 0.4) mesh(head, PG.long, hair, 0, 0.03, -0.075);
  const limb = (parent, x, y, g1, m1, len, g2, m2, end, endMat) => { const a = node(parent, x, y, 0), b = node(a, 0, -len, 0); mesh(a, g1, m1); mesh(b, g2, m2); mesh(b, end, endMat, 0, end === PG.hand ? -0.29 : 0, 0); return [a, b]; };
  const arms = [1, -1].map(s => limb(spine, s * 0.215, 0.44, PG.upper, top, 0.28, PG.fore, sleeve, PG.hand, skin));
  const legs = [1, -1].map(s => limb(hips, s * 0.095, 0, PG.thigh, leg, 0.44, PG.shin, leg, PG.shoe, shoe));
  scene.add(root);
  const qT = new THREE.Quaternion(), qP = new THREE.Quaternion(), off = new THREE.Vector3();
  let ph = r() * 6, lx = p.x, lz = p.z, sp = 0;
  const ragBones = [head, arms[0][0], legs[0][0], arms[1][0], legs[1][0]];
  return (dt, cam) => {
    root.visible = p.state !== 'driving' && (p.isPlayer || Math.hypot(p.x - cam.x, p.z - cam.z) < 110);
    if (!root.visible) return;
    for (const o of [spine, head, ...arms.flat(), ...legs.flat()]) o.rotation.set(0, 0, 0);
    hips.position.y = 0.95;
    if (p.rag) {
      const t = p.rag[0].translation(); qT.copy(p.rag[0].rotation());
      root.quaternion.copy(qT); root.position.copy(off.set(0, -1.2, 0).applyQuaternion(qT)).add(t);
      qT.invert();
      ragBones.forEach((b, i) => b.quaternion.copy(qP.copy(p.rag[i + 1].rotation()).premultiply(qT)));
      for (const [, low] of [...arms, ...legs]) low.rotation.x = 0;
      lx = p.x; lz = p.z; return;
    }
    sp += (Math.hypot(p.x - lx, p.z - lz) / Math.max(dt, 1e-3) - sp) * Math.min(1, dt * 10); lx = p.x; lz = p.z;
    root.position.set(p.x, p.y, p.z); root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.h);
    const run = ss(2.2, 4.5, sp), amp = Math.min(1, sp / 1.4) * (0.5 + 0.45 * run);
    ph += sp * dt * (Math.PI * 2 / (1.45 + 1.0 * run));
    const s = Math.sin(ph), c = Math.cos(ph);
    legs.forEach(([th, sh], i) => { const k = i ? -s : s, kc = i ? -c : c; th.rotation.x = -amp * k * 0.9 - 0.12 * run; sh.rotation.x = amp * (0.35 + 0.75 * Math.max(0, -kc)) * (1 + 0.8 * run); });
    arms.forEach(([up, lo], i) => { const k = i ? -s : s; up.rotation.x = amp * k * 0.8; up.rotation.z = (i ? -1 : 1) * 0.07; lo.rotation.x = -0.25 - amp * (0.35 + 0.9 * run); });
    hips.position.y = 0.95 - 0.035 * amp * Math.abs(c) - 0.02 * run; spine.rotation.x = 0.03 + 0.16 * run + 0.02 * amp; spine.rotation.y = -amp * s * 0.14;
    const guard = p.state === 'fight' || p.strike || (p.isPlayer && p.state === 'idle' && p.cd > 0);
    if (guard) {
      arms.forEach(([up, lo], i) => { up.rotation.x = -0.95; up.rotation.z = (i ? 1 : -1) * 0.25; lo.rotation.x = -1.75; });
      legs[0][0].rotation.x -= 0.2; legs[1][0].rotation.x += 0.15; legs[1][1].rotation.x += 0.2; spine.rotation.x += 0.1;
    }
    if (p.strike) {
      const kick = p.strike.type === 'kick', k = Math.sin(Math.PI * Math.min(1, p.strike.t / (kick ? 0.52 : 0.32)));
      if (kick) { legs[1][0].rotation.x = -1.55 * k; legs[1][1].rotation.x = 0.9 * (1 - k); spine.rotation.x = -0.3 * k; legs[0][1].rotation.x = 0.2 * k; }
      else { arms[1][0].rotation.x = -0.95 - 0.6 * k; arms[1][0].rotation.z = 0.25 * (1 - k); arms[1][1].rotation.x = -1.75 * (1 - k); spine.rotation.y = 0.5 * k; spine.rotation.x += 0.12 * k; }
    }
    if (p.state === 'stagger') { const k = Math.max(0, 1 - p.t * 1.6); spine.rotation.x = -0.45 * k; head.rotation.x = -0.4 * k; arms.forEach(([up], i) => { up.rotation.z = (i ? -1 : 1) * 0.9 * k; }); }
    if (p.state === 'getup') { const k = 1 - ss(0, 1, p.t); hips.position.y = 0.95 - 0.5 * k; spine.rotation.x = 1.1 * k; legs.forEach(([th, sh]) => { th.rotation.x = -1.3 * k; sh.rotation.x = 1.9 * k; }); arms.forEach(([up]) => { up.rotation.x = -0.9 * k; }); }
    if (p.state === 'entering') { arms[1][0].rotation.x = -1.2; arms[1][1].rotation.x = -0.4; spine.rotation.x = 0.2; }
  };
}

export function createActors(scene, sim, glow) {
  const views = [...sim.cars.map(c => carView(c, scene, glow)), ...[...sim.peds, sim.player].map(p => pedView(p, scene))];
  return (dt, cam) => { for (const v of views) v(dt, cam); };
}
