/* Cars and people as meshes, posed every frame from the sim's bodies.
   Cars are procedural: no realistic open-licence car set fits our physics boxes, so the bodies are lofted from each
   type's own dimensions (the mesh is exactly what the collider is). People are CC0 rigged glTF (see ASSETS.md),
   cloned per ped and crossfaded between clips by sim state; knocked down, they hold the fall pose where the ragdoll lies. */
import * as THREE from 'three';
import { mergeGeometries } from './vendor/addons/BufferGeometryUtils.js';
import { GLTFLoader } from './vendor/addons/GLTFLoader.js';
import { clone as skeletonClone } from './vendor/addons/SkeletonUtils.js';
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
const KIT = ['Rogue', 'Barbarian', 'Mannequin_Medium'], HIDE = /Knife|Crossbow|Axe|Quiver|Shield/, HEIGHT = 1.8;
const kit = [];   // [{ scene, clips, k }] per look; the Mannequin has no clips of its own and borrows the first look's (same Rig_Medium)
const rig = new GLTFLoader();
const GUN = { pistol: [0.04, 0.12, 0.2], rifle: [0.06, 0.1, 0.8] };
const gunMat = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.5, metalness: 0.6 });
/* A box gun held in the hand slot: barrel built along +Y, turned to the hand slot's -X, which is where the aiming pose points. */
function gunMesh(kind) {
  const [w, h, l] = GUN[kind], g = new THREE.Group(), box = (x, y, z, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), gunMat); m.position.set(px, py, pz); m.castShadow = true; g.add(m); };
  box(w, l, h, 0, l / 2, 0); box(w * 0.9, h * 1.2, w * 1.3, 0, -h * 0.5, -w * 0.4);
  g.rotation.z = -Math.PI / 2;
  return g;
}

/* The mannequin has no handslotr bone: give it a child of its hand posed like the other characters' slot. */
function slotOn(handBone) {
  const ref = kit[0].scene.getObjectByName('handslotr'), slot = new THREE.Group();
  slot.position.copy(ref.position); slot.quaternion.copy(ref.quaternion); slot.scale.copy(ref.scale); handBone.add(slot);
  return slot;
}

function pedView(p, scene) {
  const r = mulberry(p.seed), look = kit[Math.floor(r() * kit.length)], model = skeletonClone(look.scene), mixer = new THREE.AnimationMixer(model);
  const tint = p.isPlayer ? new THREE.Color(1.5, 0.42, 0.4) : new THREE.Color().setHSL(r(), 0.35 * r(), 0.85 + 0.3 * r());
  model.traverse(o => {
    if (HIDE.test(o.name)) o.visible = false;
    if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; o.material = o.material.clone(); o.material.color.copy(tint); }
  });
  const root = new THREE.Group(), s = look.k * (0.95 + 0.1 * r());
  model.scale.setScalar(s); root.add(model); scene.add(root);
  const hand = model.getObjectByName('handslotr') || slotOn(model.getObjectByName('handr')), act = {};
  for (const c of look.clips) act[c.name] = mixer.clipAction(c);
  let gun = null, cur = null, key = '', lastStrike = null, wasRag = false, punches = 0, ph = r() * 6, lx = p.x, lz = p.z, sp = 0;
  const forward = new THREE.Vector3(), qT = new THREE.Quaternion();
  /* Crossfade to a clip. A once-clip runs `span` seconds (the sim's own timer) and holds its last frame; `tag` restarts it. */
  const play = (name, once = 0, tag = '', span = 0) => {
    const k = name + tag, a = act[name];
    if (k === key) return a;
    key = k; a.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = true;
    a.timeScale = span ? a.getClip().duration / span : 1; a.time = 0;
    if (cur) a.crossFadeFrom(cur, once && span < 0.6 ? 0.08 : 0.2, false);
    a.play(); cur = a; return a;
  };
  return (dt, cam) => {
    root.visible = p.state !== 'driving' && (p.isPlayer || Math.hypot(p.x - cam.x, p.z - cam.z) < 110);
    if (!root.visible) return;
    if (p.weapon !== (gun && gun.userData.kind)) {
      if (gun) hand.remove(gun);
      gun = p.weapon && hand ? gunMesh(p.weapon) : null;
      if (gun) { gun.userData.kind = p.weapon; gun.scale.setScalar(1 / s); hand.add(gun); }
    }
    sp += (Math.hypot(p.x - lx, p.z - lz) / Math.max(dt, 1e-3) - sp) * Math.min(1, dt * 10); lx = p.x; lz = p.z;
    if (p.rag) {
      if (!wasRag) { wasRag = true; play('Death_A', 1); }
      const t = p.rag[0].translation(), q = p.rag[0].rotation();
      forward.set(0, 1, 0).applyQuaternion(qT.set(q.x, q.y, q.z, q.w)); forward.y = 0;
      if (forward.lengthSq() > 0.09) root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, Math.atan2(forward.x, forward.z)); else root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.h);
      root.position.set(t.x, Math.max(p.y, t.y - 0.2), t.z);
    } else {
      wasRag = false; root.position.set(p.x, p.y, p.z); root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.h);
      const moving = sp > 0.3, aim = p.weapon && !moving ? (p.weapon === 'rifle' ? '2H_Ranged_Aiming' : '1H_Ranged_Aiming') : null;
      if (p.strike) {
        if (p.strike !== lastStrike) { lastStrike = p.strike; punches++; }
        const kick = p.strike.type === 'kick';
        play(kick ? 'Unarmed_Melee_Attack_Kick' : punches % 2 ? 'Unarmed_Melee_Attack_Punch_A' : 'Unarmed_Melee_Attack_Punch_B', 1, '#' + punches, kick ? 0.52 : 0.32);
      } else if (p.state === 'stagger') play('Hit_A', 1, '', 0.6);
      else if (p.state === 'getup') play('Lie_StandUp', 1, '', 1);
      else if (p.state === 'entering') play('Interact', 1, '', 0.6);
      else if (aim) play(aim);
      else if (p.state === 'fight' && !moving) play('Unarmed_Idle');
      else if (!moving) play('Idle');
      else if (sp < 3) play('Walking_A').timeScale = clamp(sp / 1.5, 0.6, 1.6);
      else play('Running_A').timeScale = clamp(sp / 4.5, 0.7, 1.5);
      if (!p.strike) lastStrike = null;
    }
    mixer.update(dt);
  };
}

export async function createActors(scene, sim, glow) {
  if (!kit.length) {
    const gltf = await Promise.all(KIT.map(n => rig.loadAsync(`./models/${n}.glb`)));
    gltf.forEach(g => { const box = new THREE.Box3().setFromObject(g.scene); kit.push({ scene: g.scene, clips: g.animations.length ? g.animations : gltf[0].animations, k: HEIGHT / (box.max.y - box.min.y) }); });
  }
  const views = [...sim.cars.map(c => carView(c, scene, glow)), ...[...sim.peds, sim.player].map(p => pedView(p, scene))];
  return (dt, cam) => { for (const v of views) v(dt, cam); };
}
