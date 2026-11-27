/* Cars and people as meshes, posed every frame from the sim's bodies.
   Sedans, SUVs and police cars are Kenney's CC0 Car Kit glTF, each fitted to its type's collider and repainted per car;
   the sports car is Khronos's CC-BY Car Concept (see ASSETS.md). Wheels are the models' own, placed and spun by the
   sim's vehicle controller. People are CC0 rigged glTF humans (see ASSETS.md), cloned per ped and crossfaded between
   clips by sim state; knocked down, they hold the fall pose where the ragdoll lies. */
import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from './vendor/addons/BufferGeometryUtils.js';
import { GLTFLoader } from './vendor/addons/GLTFLoader.js';
import { clone as skeletonClone } from './vendor/addons/SkeletonUtils.js';
import { CAR_TYPES, DANCE, groundH, mulberry } from './sim.js';
import { vehicleView } from './vehicles.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PAINT = { red: 0xa80f16, white: 0xdfe1e4, black: 0x0b0b0d, silver: 0x8d949b, blue: 0x12409a, yellow: 0xd9a60c, green: 0x195c33, orange: 0xd2581a, teal: 0x0f8080, purple: 0x52268f };
const CAR_GLB = { sedan: 'sedan', sport: 'carconcept', suv: 'suv', truck: 'truck', police: 'police' };
const isPolice = c => c.police === 'patrol';   // the armored units are black SUVs
const CREASE = 0.7;   // rad: the Kit's facets meet at under ~40 deg on its rounded parts, so shading smooths across them and keeps real edges
/* Material slots of both kinds of model, then each model's own; each car gets its own paint, lamps and plate. */
const PAINT_SLOT = 0, GLASS = 1, HEAD = 2, TAIL = 3;

/* Triangles regrouped by role so one mesh draws with one material per role (group index = material slot). */
function byRole(geo, role, n) {
  const src = geo.index ? geo.toNonIndexed() : geo, names = Object.keys(src.attributes), lists = Array.from({ length: n }, () => []);
  const A = names.map(k => src.attributes[k]);
  for (let t = 0; t < A[0].count; t += 3) lists[role(t)].push(t);
  const out = new THREE.BufferGeometry(), data = A.map(() => []);
  let start = 0;
  lists.forEach((list, m) => {
    for (const t of list) for (let i = t; i < t + 3; i++) A.forEach((a, k) => { for (let c = 0; c < a.itemSize; c++) data[k].push(a.getComponent(i, c)); });
    out.addGroup(start, list.length * 3, m); start += list.length * 3;
  });
  names.forEach((k, j) => out.setAttribute(k, new THREE.Float32BufferAttribute(data[j], A[j].itemSize)));
  return out;
}
/* The Kit paints every face from one cell of a shared colour atlas (16 columns x 4 rows of UV), so a face's cell says
   what it is: row 1 is the body colour, which we repaint per car; the rest keep the atlas except glass and lamps. */
function kitRole(u, v, z, hz) {
  const col = Math.floor(u * 16), row = Math.floor(v * 4);
  if (row === 1) return PAINT_SLOT;
  if (row === 3 && col === 1) return GLASS;
  if (row === 3 && col === 3) return HEAD;
  if (row === 3 && col === 5 && z < -0.8 * hz) return TAIL;   // the police light bar uses the same red; only the rear face is a brake light
  return 4;
}
/* One Kit model fitted to a sim type: the body stretched to the collider's length and width and to the cabin's
   roof height, sat a little lower over its wheels than the Kit's toy stance, wheels scaled to the physics radius and
   split into tyre and rim by distance from the hub. The sill and arches get darker vertex colour: road grime and the
   occlusion the flat atlas lacks. */
function fitCar(gltf, T) {
  const root = gltf.scene, parts = [], wheels = {};
  root.updateMatrixWorld(true);
  root.traverse(o => {
    if (!o.isMesh) return;
    if (/^wheel-/.test(o.name)) wheels[o.name] = o;
    else parts.push(o.geometry.clone().applyMatrix4(o.matrixWorld));
  });
  const body = mergeGeometries(parts.map(g => g.toNonIndexed())), box = new THREE.Box3().setFromBufferAttribute(body.attributes.position);
  const fl = wheels['wheel-front-left'], wy = fl.getWorldPosition(new THREE.Vector3()).y;
  const sx = T.hx / box.max.x, sz = 2 * T.hz / (box.max.z - box.min.z), sy = (T.clear + 2 * T.hy + 2 * T.cabin[1]) / box.max.y;
  const k = T.r / wy, hub = T.r - T.clear - T.hy, y0 = hub - wy * sy - 0.05;
  body.translate(0, 0, -(box.max.z + box.min.z) / 2).scale(sx, sy, sz).translate(0, y0, 0);
  const pos = body.attributes.position, uv = body.attributes.uv, mid = (a, t, c) => (a.getComponent(t, c) + a.getComponent(t + 1, c) + a.getComponent(t + 2, c)) / 3;
  const geo = byRole(body, t => kitRole(mid(uv, t, 0), mid(uv, t, 1), mid(pos, t, 2), T.hz), 5);
  toCreasedNormals(geo, CREASE);
  const p = geo.attributes.position, grime = [], floor = -T.clear - T.hy;
  for (let i = 0; i < p.count; i++) {
    const up = clamp((p.getY(i) - floor - 0.1) / 0.45, 0, 1), arch = Math.min(...[1, -1].map(s => Math.abs(p.getZ(i) - s * T.wb))) < T.r * 1.3 && p.getY(i) < hub + T.r * 1.2 ? 0.8 : 1;
    const g = (0.55 + 0.45 * up) * arch; grime.push(g, g * 0.97, g * 0.93);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(grime, 3));
  // sim wheel order: (+x,+z) (-x,+z) (+x,-z) (-x,-z); the Kit's left is +x and its nose +z, like ours
  const wheel = ['front-left', 'front-right', 'back-left', 'back-right'].map(n => {
    const w = wheels['wheel-' + n], q = w.getWorldPosition(new THREE.Vector3()), g = w.geometry.clone().scale(k, k, k), a = g.index ? g.toNonIndexed() : g;
    const P = a.attributes.position, geo = byRole(a, t => Math.hypot(mid(P, t, 1), mid(P, t, 2)) < T.r * 0.66 ? 1 : 0, 2);   // the axle is x
    toCreasedNormals(geo, CREASE);
    return { geo, mats: [MAT.tyre, MAT.chrome], x: q.x * sx, z: (q.z - (box.max.z + box.min.z) / 2) * sz };
  });
  const trim = new THREE.MeshPhysicalMaterial({ map: fl.material.map, color: 0x8c8c8c, vertexColors: true, roughness: 0.45, metalness: 0.2, clearcoat: 0.6, clearcoatRoughness: 0.1 });
  const paint = new THREE.MeshPhysicalMaterial({ vertexColors: true, metalness: 0.5, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.0 });
  return { body: geo, mats: [paint, MAT.glass, MAT.head, null, trim], wheel, plate: [T.hz, hub] };
}
/* Car Concept (Khronos glTF sample, CC-BY 4.0): nose on +z and left on +x like the Kit, a few dozen named parts with real
   PBR paint (clearcoat over a flake normal map), tyres with sidewalls, rims and brake discs. Its parts are merged by
   material into one body and four wheels; scaled uniformly to the collider's length and set on the physics wheels. */
const CONCEPT_WHEELS = ['WheelFrontL', 'WheelFrontR', 'WheelRearL', 'WheelRearR'];
const flat = g => {   // gltfpack quantises: back to plain floats with the same three attributes, so parts merge
  const out = new THREE.BufferGeometry(), a = g.index ? g.toNonIndexed() : g;
  for (const [k, n] of [['position', 3], ['normal', 3], ['uv', 2]]) {
    const s = a.attributes[k], arr = new Float32Array(a.attributes.position.count * n);
    if (s) for (let i = 0; i < s.count; i++) for (let c = 0; c < n; c++) arr[i * n + c] = s.getComponent(i, c);
    out.setAttribute(k, new THREE.BufferAttribute(arr, n));
  }
  return out;
};
function fitConcept(gltf, T) {
  const root = gltf.scene; root.updateMatrixWorld(true);
  const body = new Map(), wheels = CONCEPT_WHEELS.map(() => new Map()), slotOf = m => /^Paint 1/.test(m.name) ? PAINT_SLOT : m.name === 'Glass' ? GLASS : m.name === 'Headlight' ? HEAD : m.name === 'Brakelight' ? TAIL : -1;
  const add = (map, m, g) => { if (!map.has(m)) map.set(m, []); map.get(m).push(g); };
  root.traverse(o => {
    if (!o.isMesh) return;
    let w = -1; for (let p = o; p && w < 0; p = p.parent) w = CONCEPT_WHEELS.indexOf(p.name);
    add(w < 0 ? body : wheels[w], o.material, flat(o.geometry).applyMatrix4(o.matrixWorld));
  });
  const merge = map => {   // one geometry, one group per material
    const mats = [...map.keys()], geo = mergeGeometries(mats.map(m => mergeGeometries(map.get(m))), true);
    return { geo, mats };
  };
  const B = merge(body), box = new THREE.Box3().setFromBufferAttribute(B.geo.attributes.position);
  const W = wheels.map(merge), wb = W.map(w => new THREE.Box3().setFromBufferAttribute(w.geo.attributes.position));
  const s = 2 * T.hz / (box.max.z - box.min.z), cz = (box.max.z + box.min.z) / 2, hub = T.r - T.clear - T.hy, wy = wb[0].getCenter(new THREE.Vector3()).y;
  B.geo.translate(0, -wy, -cz).scale(s, s, s).translate(0, hub, 0);
  const mats = [null, MAT.glass, MAT.head, null], slot = new Map();
  for (const m of B.mats) {
    const k = slotOf(m);
    if (k === PAINT_SLOT) mats[k] ||= m;
    slot.set(m, k >= 0 ? k : mats.push(m) - 1);
  }
  B.geo.groups.forEach((g, i) => { g.materialIndex = slot.get(B.mats[i]); });
  const wheel = W.map(({ geo, mats }, i) => {
    const c = wb[i].getCenter(new THREE.Vector3()), r = (wb[i].max.y - wb[i].min.y) / 2;
    geo.translate(-c.x, -c.y, -c.z).scale(T.r / r, T.r / r, T.r / r);
    return { geo, mats, x: c.x * s, z: (c.z - cz) * s };
  });
  return { body: B.geo, mats, wheel, plateSlot: mats.findIndex(m => m?.name === 'License') };
}

/* A licence plate per car: white EU-style plate, its letters from the car id so a car keeps its plate. */
function plateTexture(id) {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
  const x = cv.getContext('2d'), r = mulberry(+id.slice(3) * 7919 + 17), L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  x.fillStyle = '#f2f2ee'; x.fillRect(0, 0, 512, 128); x.fillStyle = '#1d3f9e'; x.fillRect(0, 0, 58, 128);
  x.strokeStyle = '#111'; x.lineWidth = 6; x.strokeRect(3, 3, 506, 122);
  x.fillStyle = '#111'; x.font = 'bold 92px Arial, sans-serif'; x.textBaseline = 'middle'; x.textAlign = 'center';
  x.fillText(`${[0, 0, 0].map(() => L[Math.floor(r() * L.length)]).join('')} ${String(Math.floor(r() * 900) + 100)}`, 285, 68);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

const MAT = {
  glass: new THREE.MeshPhysicalMaterial({ color: 0x030507, roughness: 0.03, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.6, transparent: true, opacity: 0.93 }),
  head: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff1d8).multiplyScalar(7) }),
  headOff: new THREE.MeshStandardMaterial({ color: 0xb8c0c8, roughness: 0.1, metalness: 0.9 }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x17171a, roughness: 0.88 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xd4d8dc, roughness: 0.18, metalness: 1 }),
  burnt: new THREE.MeshStandardMaterial({ color: 0x120e0c, roughness: 0.95 }),
};
const CARS = {};   // model name -> fitted parts, filled once by createActors; police is fitted to the sedan's collider

function carView(c, scene, glow) {
  const T = c.T, G = CARS[isPolice(c) ? 'police' : c.type], g = new THREE.Group();
  const paint = G.mats[PAINT_SLOT].clone(), tail = new THREE.MeshBasicMaterial({ color: 0xff1a12 }), plate = plateTexture(c.id);
  const mats = G.mats.slice(); mats[PAINT_SLOT] = paint; mats[TAIL] = tail;
  if (G.plateSlot >= 0) {   // the model's own plate: glTF texture conventions (no flip, its UV transform)
    const src = G.mats[G.plateSlot], t = plate.clone(); t.flipY = false; t.offset.copy(src.map.offset); t.repeat.copy(src.map.repeat); t.needsUpdate = true;
    mats[G.plateSlot] = src.clone(); mats[G.plateSlot].map = t;
  }
  const body = new THREE.Mesh(G.body.clone(), mats), base = G.body.attributes.position.array, BURNT = mats.map(m => m === MAT.glass ? m : MAT.burnt);
  body.castShadow = body.receiveShadow = true; g.add(body);
  if (G.plate) for (const s of [1, -1]) {   // the Kit has no plates: one on each bumper
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.13), new THREE.MeshStandardMaterial({ map: plate, roughness: 0.4, metalness: 0.1 }));
    m.position.set(0, G.plate[1], s * (G.plate[0] + 0.01)); if (s < 0) m.rotation.y = Math.PI; g.add(m);
  }
  const wheels = G.wheel.map(w => { const m = new THREE.Mesh(w.geo, w.mats); m.position.set(w.x, 0, w.z); m.castShadow = true; m.rotation.order = 'YXZ'; g.add(m); return m; });
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 11).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glow, color: new THREE.Color(0xfff0d0).multiplyScalar(0.55), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  beam.layers.set(1); scene.add(beam);
  scene.add(g);
  const bar = c.medic && [0xff2020, 0x2a5cff].map((hex, i) => {   // the ambulance's roof lights: dark until the siren is on, then they alternate
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.1, 0.2), new THREE.MeshBasicMaterial({ color: 0x222222 }));
    m.position.set((i ? -1 : 1) * 0.24, T.hy + T.cabin[1] * 2 - 0.03, T.cabin[3]); m.userData.hex = hex; g.add(m); return m;
  });
  let gen = -1, dents = -1, wrecked = null;
  return () => {
    g.position.set(c.x, c.y, c.z); g.quaternion.copy(c.q);
    if (bar) { const on = c.siren && c.damage < 1, k = Math.floor(performance.now() / 180) & 1; bar.forEach((m, i) => m.material.color.setHex(on && k === i ? m.userData.hex : 0x222222)); }
    if (gen !== c.gen) { gen = c.gen; dents = -1; paint.color.setHex(PAINT[c.color]); }
    if (wrecked !== c.damage >= 1) {   // burnt out: everything but the glass goes to soot
      wrecked = c.damage >= 1;
      body.material = wrecked ? BURNT : mats;
      wheels.forEach((w, i) => { w.material = wrecked ? MAT.burnt : G.wheel[i].mats; });
    }
    if (dents !== c.dents.length) {   // crumple: every dent pulls the nearby skin towards the middle of the car
      dents = c.dents.length;
      const p = body.geometry.attributes.position;
      for (let i = 0; i < p.count; i++) {
        let x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
        const jitter = Math.sin(x * 127.1 + y * 311.7 + z * 74.7);   // from the position, so the split corners of a face move together
        for (const d of c.dents) {
          const k = 1 - Math.hypot(x - d.x, z - d.z) / 0.95; if (k <= 0) continue;
          const nx = (d.x / T.hx) ** 3, nz = (d.z / T.hz) ** 3, n = Math.hypot(nx, nz) || 1, push = d.depth * k * k * (0.8 + 0.4 * jitter);
          x -= nx / n * push; z -= nz / n * push; y -= push * 0.15 * jitter;
        }
        p.setXYZ(i, x, y, z);
      }
      p.needsUpdate = true; if (c.dents.length) toCreasedNormals(body.geometry, CREASE);
    }
    const ang = -c.steer * T.steer / (1 + Math.abs(c.speed) * 0.05);
    wheels.forEach((w, i) => { w.position.y = c.connY - c.susp[i]; w.rotation.set(-c.spin[i], i < 2 ? ang : 0, 0); });
    const on = !!c.driver && c.damage < 1;
    mats[HEAD] = on ? MAT.head : MAT.headOff;
    tail.color.setRGB(c.braking && on ? 9 : on ? 1.6 : 0.25, 0.05, 0.03);
    beam.visible = on && c.up > 0.7;
    if (on) { const s = Math.sin(c.h), k = Math.cos(c.h), d = T.hz + 5; beam.position.set(c.x + s * d, c.y - T.hy - T.clear + 0.04, c.z + k * d); beam.rotation.y = c.h; }
  };
}

// ---- people -------------------------------------------------------------------------------------------------
/* Quaternius Universal Base Characters (adult proportions, skin, faces, hair) animated by the Universal Animation
   Library's clips. The two packs share one rig under different bone names, so a clip is retargeted by renaming its
   tracks. The bodies come in underwear: clothes are painted in the shader over the skin by which bone owns a vertex
   (torso and upper arms = top, forearms = sleeves, hips and legs = trousers, feet = shoes). */
const PEOPLE = './models/people/', BODIES = ['male', 'female'], HAIRS = ['Buzzed', 'SimpleParted', 'Long', 'Buns', 'Beard'];
const CAST = { male: [['Buzzed'], ['SimpleParted'], ['Buzzed', 'Beard'], ['SimpleParted', 'Beard'], []], female: [['Long'], ['Buns'], ['SimpleParted'], ['Long']] };
const HAIR_TINT = [0x2a1d14, 0x0e0c0b, 0x5a3a22, 0x8a6a3c, 0x6b6b6e, 0x7a2d16], SHOES = [0x15161a, 0xe8e6e1, 0x4a3324, 0x2a2d36];
const TOPS = [0xe9e6df, 0x1c1d21, 0x9a1f24, 0x1f3f7a, 0x2f5d3a, 0xc9a227, 0x6d6f76, 0x5b2a6e, 0xd0683a, 0x2b6f78], LEGS = [0x2a3a5e, 0x1b1d24, 0x4a5a7a, 0x6a6254, 0x33343a, 0x7a684a];
const kit = {};   // 'male' | 'female' -> { scene, clips, skins: [dark, light] }
const rig = new GLTFLoader();
const GUN = { pistol: [0.19, 0.036], rifle: [0.78, 0.05], shotgun: [0.7, 0.055], smg: [0.34, 0.06], rocket: [1.05, 0.13] };   // barrel length, height
const gunMat = new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.5, metalness: 0.6 });
/* A box gun gripped in the right hand, fixed to the hand bone: the bone's +Y runs out along the fingers (the barrel), -Z is the
   little-finger side (the grip), -X the palm. It moves only as the hand moves; the arms are what aim it (the Aim_Top layer in pedView). */
function gunMesh(kind) {
  const [l, h] = GUN[kind], g = new THREE.Group(), box = (x, y, z, px, py, pz) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), gunMat); m.position.set(px, py, pz); m.castShadow = true; g.add(m); };
  box(0.03, l, h, 0, l / 2 - 0.05, 0.045);   // slide and barrel, over the fist
  box(0.028, 0.045, 0.11, 0, 0, -0.02);      // grip, through the fist
  if (kind === 'shotgun') box(0.034, 0.26, 0.08, 0, -0.18, 0.03);   // stock
  if (kind === 'smg') box(0.026, 0.05, 0.16, 0, 0.1, -0.05);   // long magazine
  if (kind === 'rocket') box(0.05, 0.12, 0.07, 0, 0.2, -0.06);   // front grip under the tube
  if (kind === 'rifle') { box(0.03, 0.24, 0.07, 0, -0.17, 0.035); box(0.026, 0.05, 0.14, 0, 0.17, -0.035); }   // stock, magazine
  g.position.set(-0.03, 0.075, 0);
  return g;
}

/* Animation Library bone name (as GLTFLoader sanitises it) -> Base Characters bone name; null for bones the bodies lack. */
function boneOf(def) {
  const m = /^DEF-(?:f_)?([a-z_]+?)(\d+)?([LR])?$/.exec(def);
  if (!m) return def === 'root' ? def : null;
  const [, base, n, side] = m, s = side ? '_' + side.toLowerCase() : '';
  if (base === 'spine') return 'spine_0' + +n;
  if (n) return `${base}_${n}${s}`;
  return ({ hips: 'pelvis', neck: 'neck_01', head: 'Head', shoulder: 'clavicle', upper_arm: 'upperarm', forearm: 'lowerarm', shin: 'calf', toe: 'ball' }[base] || base) + s;
}
/* Rotations carry over as they are; of the positions only the hips', scaled to this body's leg length, so limbs keep their own proportions. */
function retarget(clip, k) {
  const tracks = [];
  for (const t of clip.tracks) {
    const at = t.name.lastIndexOf('.'), bone = boneOf(t.name.slice(0, at)), prop = t.name.slice(at + 1);
    if (!bone || prop === 'scale' || (prop === 'position' && bone !== 'pelvis')) continue;
    const c = t.clone(); c.name = bone + '.' + prop;
    if (prop === 'position') c.values = c.values.map(v => v * k);
    tracks.push(c);
  }
  return new THREE.AnimationClip(clip.name, clip.duration, tracks);
}
/* Which garment covers each vertex of a body, from the bone that owns it most: (top, sleeve, legs, shoes). */
function clothAttr(mesh) {
  const g = mesh.geometry, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, out = new Float32Array(si.count * 4);
  const part = mesh.skeleton.bones.map(b => /^(spine|clavicle|upperarm)/.test(b.name) ? 0 : /^lowerarm/.test(b.name) ? 1 : /^(pelvis|thigh|calf)/.test(b.name) ? 2 : /^(foot|ball)/.test(b.name) ? 3 : -1);
  for (let i = 0; i < si.count; i++) {
    let best = 0;
    for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, best)) best = j;
    const c = part[si.getComponent(i, best)];
    if (c >= 0) out[i * 4 + c] = 1;
  }
  g.setAttribute('cloth', new THREE.BufferAttribute(out, 4));
}
function dressed(skin, look) {
  const m = skin.clone();
  m.map = look.skin; m.roughness = 0.75; m.metalness = 0;
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, { uTop: { value: new THREE.Color(look.top) }, uLegs: { value: new THREE.Color(look.legs) }, uShoes: { value: new THREE.Color(look.shoes) }, uSleeve: { value: look.sleeves ? 1 : 0 } });
    sh.vertexShader = sh.vertexShader.replace('#include <common>', 'attribute vec4 cloth;\nvarying vec4 vCloth;\n#include <common>').replace('#include <begin_vertex>', '#include <begin_vertex>\nvCloth = cloth;');
    // a little of the body's painted shading stays under the cloth colour, so it reads as fabric on a body
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', 'varying vec4 vCloth;\nuniform vec3 uTop, uLegs, uShoes;\nuniform float uSleeve;\n#include <common>').replace('#include <map_fragment>', `#include <map_fragment>
      vec4 w = smoothstep(0.4, 0.6, vCloth); float lit = 0.8 + 0.35 * dot(diffuseColor.rgb, vec3(0.333));
      diffuseColor.rgb = mix(diffuseColor.rgb, uTop * lit, max(w.x, w.y * uSleeve));
      diffuseColor.rgb = mix(diffuseColor.rgb, uLegs * lit, w.z);
      diffuseColor.rgb = mix(diffuseColor.rgb, uShoes, w.w);`);
  };
  return m;
}
/* Who a ped is, from its seed. A player is always the same man, so he is found at a glance: you in a red jacket, the
   others in the shared city each in the colour of their slot. */
const JACKETS = [0x22e6ff, 0xff2d95, 0xf0c020, 0x30c060, 0xf08030, 0x9050e0, 0xf0f0f0, 0x3a6ae0];
const jacket = (p, me) => me ? 0xb01218 : JACKETS[p.slot % JACKETS.length];
function casting(p, me) {
  const r = mulberry(p.seed), pick = a => a[Math.floor(r() * a.length)];
  if (p.isPlayer) return { body: 'male', tone: 1, hair: ['SimpleParted'], tint: 0x0e0c0b, top: jacket(p, me), legs: 0x16171b, shoes: 0xe8e6e1, sleeves: true, size: 1 };
  const body = pick(BODIES);
  return { body, tone: r() < 0.5 ? 0 : 1, hair: pick(CAST[body]), tint: pick(HAIR_TINT), top: pick(TOPS), legs: pick(LEGS), shoes: pick(SHOES), sleeves: r() < 0.5, size: 0.95 + 0.08 * r() };
}

/* What sets a player apart from the crowd (Jonas 22:41 "Make the players distinguishable from npcs / And color match"):
   a ring on the ground and a name over the head, both in the jacket's colour; a model at the controls reads "AI". */
function playerMark(q, me, scene) {
  const col = new THREE.Color(jacket(q, me)), ring = new THREE.Mesh(new THREE.RingGeometry(0.45, 0.6, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.8, depthWrite: false }));
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const tex = new THREE.CanvasTexture(cv), tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  tag.scale.set(1.6, 0.4, 1); tag.renderOrder = 10; scene.add(ring, tag);
  let text = '';
  return {
    step() {
      const t = me ? 'you' : `${q.name}${q.ai ? ' · AI' : ''}`, c = q.state === 'driving' && q.car, o = c || (q.rag ? q.rag[0].translation() : q);
      if (t !== text) {
        text = t; const g = cv.getContext('2d'); g.clearRect(0, 0, 256, 64); g.font = 'bold 34px system-ui, sans-serif'; g.textAlign = 'center';
        g.fillStyle = 'rgba(7,8,12,0.7)'; g.fillRect(128 - g.measureText(t).width / 2 - 12, 8, g.measureText(t).width + 24, 48);
        g.fillStyle = `#${col.getHexString()}`; g.fillText(t, 128, 45); tex.needsUpdate = true;
      }
      ring.visible = !c; ring.position.set(o.x, groundH(o.x, o.z) + 0.05, o.z);
      tag.position.set(o.x, o.y + (c ? c.T.hy + 1.2 : 2.2), o.z);
    },
    remove() { scene.remove(ring, tag); tex.dispose(); },
  };
}

/* The heavy build as a morph target of the body itself (Jonas 27 Nov "fat"): every vertex moves out along its normal by
   how much torso, thigh, upper arm or neck owns it, plus a belly forward round the navel, love handles at the waist and
   a fuller seat, so the rig, the clothes and the clips all stay as they are. Sizes are fractions of body height. */
function heavyMorph(mesh) {
  const g = mesh.geometry, pos = g.attributes.position, nrm = g.attributes.normal, si = g.attributes.skinIndex, sw = g.attributes.skinWeight;
  g.computeBoundingBox();
  const { min, max } = g.boundingBox, H = max.y - min.y;
  if (H < max.x - min.x || H < max.z - min.z) return;   // not a standing Y-up body: leave it as it is
  let toe = 0;   // which way the body faces: toes reach further forward than heels
  for (let i = 0; i < pos.count; i++) if (pos.getY(i) - min.y < 0.04 * H && Math.abs(pos.getZ(i)) > Math.abs(toe)) toe = pos.getZ(i);
  const F = Math.sign(toe) || 1, own = mesh.skeleton.bones.map(b => /^(spine|pelvis)/.test(b.name) ? [0.024, 1] : /^thigh/.test(b.name) ? [0.02, 0.5] : /^upperarm/.test(b.name) ? [0.013, 0] : /^neck/.test(b.name) ? [0.014, 0] : /^calf/.test(b.name) ? [0.006, 0] : /^Head/.test(b.name) ? [0.004, 0] : [0, 0]);
  const out = new Float32Array(pos.count * 3), bell = (h, c, w) => Math.exp(-(((h - c) / w) ** 2));
  for (let i = 0; i < pos.count; i++) {
    let grow = 0, trunk = 0;
    for (let j = 0; j < 4; j++) { const [a, t] = own[si.getComponent(i, j)], w = sw.getComponent(i, j); grow += a * w; trunk += t * w; }
    const h = (pos.getY(i) - min.y) / H, nx = nrm.getX(i), ny = nrm.getY(i), nz = nrm.getZ(i), front = Math.max(0, nz * F), back = Math.max(0, -nz * F);
    const fz = F * H * trunk * (0.08 * bell(h, 0.56, 0.075) * front - 0.035 * bell(h, 0.5, 0.06) * back);
    out[i * 3] = H * (grow * nx + 0.03 * trunk * bell(h, 0.58, 0.06) * nx);
    out[i * 3 + 1] = H * grow * ny;
    out[i * 3 + 2] = H * grow * nz + fz;
  }
  g.morphAttributes.position = [new THREE.BufferAttribute(out, 3)]; g.morphTargetsRelative = true;
}
/* Riding: the sitting clip, the trunk leant over the bars, then two-bone IK puts the hips on the saddle, the feet on the
   pedals (knees forward) and the hands on the grips (elbows out) of the bike specialsview.js placed this frame. */
const qA = new THREE.Quaternion(), qB = new THREE.Quaternion(), vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vD = new THREE.Vector3();
function turnWorld(bone, q) { bone.parent.getWorldQuaternion(qA); bone.quaternion.premultiply(qB.copy(qA).invert().multiply(q).multiply(qA)); bone.updateMatrixWorld(true); }
function aimBone(bone, child, at) {
  bone.getWorldPosition(vA); child.getWorldPosition(vB);
  turnWorld(bone, new THREE.Quaternion().setFromUnitVectors(vB.sub(vA).normalize(), vC.copy(at).sub(vA).normalize()));
}
function reach([a, b, c], target, pole) {
  a.getWorldPosition(vA); b.getWorldPosition(vB); c.getWorldPosition(vC);
  const L1 = vA.distanceTo(vB), L2 = vB.distanceTo(vC), dir = vD.copy(target).sub(vA), D = clamp(dir.length(), 0.05, (L1 + L2) * 0.999); dir.normalize();
  const cos = clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1), bend = pole.clone().sub(vA), knee = new THREE.Vector3();
  bend.addScaledVector(dir, -bend.dot(dir)).normalize();
  knee.copy(vA).addScaledVector(dir, L1 * cos).addScaledVector(bend, L1 * Math.sqrt(1 - cos * cos));
  aimBone(a, b, knee); aimBone(b, c, target);
}
const IDLE = { sit: 'Sitting_Idle_Loop', chat: 'Idle_Talking_Loop', call: 'Idle_Talking_Loop', ride: 'Sitting_Idle_Loop' };
function pedView(p, scene, me = false) {
  const look = casting(p, me), K = kit[look.body], model = skeletonClone(K.scene), mixer = new THREE.AnimationMixer(model);
  look.skin = K.skins[look.tone];
  const hairMat = new THREE.MeshStandardMaterial({ color: look.tint, roughness: 0.8 });
  model.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true; o.frustumCulled = false;
    if (o.userData.hair) { o.visible = look.hair.includes(o.userData.hair); o.material = hairMat; }
    else if (o.userData.body) { o.material = dressed(o.material, look); if (o.geometry.morphAttributes.position) { o.updateMorphTargets(); o.morphTargetInfluences[0] = p.heavy ? 1 : 0; } }
    else if (o.userData.brows) o.material = hairMat;
  });
  const root = new THREE.Group(), s = look.size;
  model.scale.setScalar(s); root.add(model); scene.add(root);
  const hand = model.getObjectByName('hand_r'), lhand = model.getObjectByName('hand_l'), act = {};
  const limbs = (a, b, c) => ['l', 'r'].map(x => [a, b, c].map(n => model.getObjectByName(n + x)));
  const legBones = limbs('thigh_', 'calf_', 'foot_'), armBones = limbs('upperarm_', 'lowerarm_', 'hand_'), spine = model.getObjectByName('spine_02');
  const ride = ps => {   // after the clip: lean, sit, reach
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(ps.q);
    turnWorld(spine, new THREE.Quaternion().setFromAxisAngle(side, 0.5));
    pelvis.getWorldPosition(vW); root.position.add(vW.subVectors(ps.saddle, vW)); root.updateMatrixWorld(true);
    legBones.forEach((l, i) => reach(l, ps.pedals[i], l[0].getWorldPosition(new THREE.Vector3()).addScaledVector(ps.fwd, 1).add(new THREE.Vector3(0, 0.4, 0))));
    armBones.forEach((l, i) => reach(l, ps.grips[i], l[0].getWorldPosition(new THREE.Vector3()).addScaledVector(ps.fwd, -0.4).addScaledVector(side, i ? 0.5 : -0.5).add(new THREE.Vector3(0, -0.3, 0))));
  };
  for (const c of K.clips) act[c.name] = mixer.clipAction(c);
  let gun = null, cur = null, key = '', lastStrike = null, wasRag = false, punches = 0, lx = p.x, lz = p.z, sp = 0, aimW = 0;
  const forward = new THREE.Vector3(), qT = new THREE.Quaternion(), qW = new THREE.Quaternion(), vW = new THREE.Vector3(), seatAt = new THREE.Vector3();
  /* Down: every bone the sim names takes its body's rotation times the offset it had to that body when the fall began
     (`p.rag.rest`: standing at those feet with that heading, every body upright, the pelvis body `hip` above the feet),
     parents first, so the mesh lies exactly as the physics does; the mixer is paused, hands and the lower spine hold
     the pose they fell in. Back up: that lying pose, rebased on the new root, slerps into a crouch, then to standing. */
  const bones = [], pelvis = model.getObjectByName('pelvis');
  model.traverse(o => o.isBone && bones.push(o));
  let rig = null, from = null, fromAt = null, upT = 0;   // upT: the renderer's own get-up clock (a mirror's p.t is not sent)
  const follow = () => {
    const s = p.rag.rest;
    if (!rig) { root.position.set(s.x, s.y, s.z); root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, s.h); root.updateMatrixWorld(true); }
    rig ||= p.rag.names.map(n => {
      const bone = model.getObjectByName(n), inv = new THREE.Quaternion().setFromAxisAngle(THREE.Object3D.DEFAULT_UP, -s.h);
      return { bone, q: inv.clone().multiply(bone.getWorldQuaternion(new THREE.Quaternion())), at: bone.getWorldPosition(new THREE.Vector3()).sub(vW.set(s.x, s.y + s.hip, s.z)).applyQuaternion(inv) };
    });
    root.position.set(p.x, p.y, p.z); root.updateMatrixWorld(true);
    rig.forEach(({ bone, q, at }, i) => {
      const r = p.rag[i].rotation(), t = p.rag[i].translation();
      qT.set(r.x, r.y, r.z, r.w); bone.parent.getWorldQuaternion(qW);
      if (bone === pelvis) bone.position.copy(bone.parent.worldToLocal(vW.copy(at).applyQuaternion(qT).add(forward.set(t.x, t.y, t.z))));
      bone.quaternion.copy(qW.invert().multiply(qT.multiply(q)));
    });
  };
  let rideState = '', rideT = 0;
  act.Aim_Top.play().setEffectiveWeight(0);   // arms and chest of the aim pose, laid over the legs-only gaits while armed and moving
  /* Crossfade to a clip. A once-clip runs `span` seconds (the sim's own timer; negative = played backwards) and holds its last frame; `tag` restarts it. */
  const play = (name, once = 0, tag = '', span = 0) => {
    const k = name + tag, a = act[name];
    if (k === key) return a;
    key = k; a.reset().setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = true;
    a.timeScale = span ? a.getClip().duration / span : 1; a.time = span < 0 ? a.getClip().duration : 0;
    if (cur) a.crossFadeFrom(cur, once && Math.abs(span) < 0.6 ? 0.08 : 0.2, false);
    a.play(); cur = a; return a;
  };
  return Object.assign((dt, cam) => {
    const veh = p.car?.seat && ['entering', 'driving', 'leaving'].includes(p.state) ? p.car : null;   // on a bike or in the boat the rider shows
    root.visible = (p.state !== 'driving' || !!veh) && (p.isPlayer || Math.hypot(p.x - cam.x, p.z - cam.z) < 110);
    if (!root.visible) return;
    if (p.weapon !== (gun && gun.userData.kind)) {
      if (gun) hand.remove(gun);
      gun = p.weapon ? gunMesh(p.weapon) : null;
      if (gun) { gun.userData.kind = p.weapon; gun.scale.setScalar(1 / s); hand.add(gun); }
    }
    sp += (Math.hypot(p.x - lx, p.z - lz) / Math.max(dt, 1e-3) - sp) * Math.min(1, dt * 10); lx = p.x; lz = p.z;
    if (p.rag) {
      if (!wasRag) { wasRag = true; rig = null; from = null; }
      return follow();
    } else if (veh) {   // get on: sit down onto the seat from where you stand; ride; get off: stand up out of it
      wasRag = false; veh.seat.getWorldPosition(seatAt); veh.seat.getWorldQuaternion(root.quaternion);
      rideT = rideState === p.state ? rideT + dt : 0; rideState = p.state;   // own clock: a mirrored person has no sim timer
      if (p.state === 'entering') { root.position.set(p.x, p.y, p.z).lerp(seatAt, clamp(rideT / 0.65, 0, 1)); play('Sitting_Enter', 1, '', 0.65); }
      else { root.position.copy(seatAt); if (p.state === 'leaving') play('Sitting_Exit', 1, '', 0.45); else play('Driving_Loop'); }
    } else {
      if (wasRag) {
        wasRag = false; pelvis.getWorldPosition(vW); pelvis.getWorldQuaternion(qW);
        root.position.set(p.x, p.y, p.z); root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.h); root.updateMatrixWorld(true);
        from = bones.map(b => b.quaternion.clone());
        from[bones.indexOf(pelvis)] = pelvis.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qW);
        fromAt = pelvis.parent.worldToLocal(vW.clone()); upT = 0;
      }
      root.position.set(p.x, p.y, p.z); root.quaternion.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, p.h);
      const riding = p.state === 'ride' && p.bike && p.bike.pose && !p.bike.down;
      if (riding) { root.quaternion.copy(p.bike.pose.q); play('Sitting_Idle_Loop'); mixer.update(dt); return ride(p.bike.pose); }
      const moving = sp > 0.3, legs = p.weapon ? '_Legs' : '';
      if (p.strike) {
        if (p.strike !== lastStrike) { lastStrike = p.strike; punches++; }
        play(p.strike.type === 'kick' || punches % 2 ? 'Punch_Cross' : 'Punch_Jab', 1, '#' + punches, p.strike.type === 'kick' ? 0.52 : 0.32);   // the library has no kick clip
      } else if (p.state === 'stagger') play('Hit_Chest', 1, '', 0.6);
      else if (p.state === 'getup') play(upT < 0.45 ? 'Crouch_Idle_Loop' : 'Idle_Loop');   // no get-up clip: the lying pose blends into a crouch, then stands
      else if (p.state === 'entering') play('Interact', 1, '', 0.6);
      else if (!moving && (p.state === 'idle' || p.state === 'walk') && Math.max(Math.abs(p.x - DANCE.x), Math.abs(p.z - DANCE.z)) < DANCE.r) play('Dance_Loop');   // the dance floor: position is on the wire, so every screen agrees
      else if (p.weapon && !moving) play('Pistol_Aim_Neutral');
      else if (p.state === 'fight' && !moving) play('Punch_Enter', 1);
      else if (!moving) play(IDLE[p.state] || 'Idle_Loop');
      else if (sp < 3) play('Walk_Loop' + legs).timeScale = clamp(sp / (p.heavy ? 1.6 : 1.4), 0.6, 1.6);   // heavy: longer, slower steps
      else play((sp < 5.5 ? 'Jog_Fwd_Loop' : 'Sprint_Loop') + legs).timeScale = clamp(sp / (sp < 5.5 ? 3.6 : 6.5), 0.7, 1.4);
      if (!p.strike) lastStrike = null;
    }
    aimW += ((cur && cur.getClip().name.endsWith('_Legs') ? 1 : 0) - aimW) * Math.min(1, dt * 12);
    act.Aim_Top.setEffectiveWeight(aimW);
    mixer.update(dt);
    if (p.heavy && cur && cur.getClip().name.startsWith('Walk')) root.rotateZ(0.05 * Math.sin(cur.time / cur.getClip().duration * Math.PI * 4));   // and a side to side roll with each step
    if (from) {
      upT += dt; const w = Math.min(1, upT / 0.5), k = w * w * (3 - 2 * w);
      bones.forEach((b, i) => b.quaternion.slerpQuaternions(from[i], qW.copy(b.quaternion), k));
      pelvis.position.lerpVectors(fromAt, vW.copy(pelvis.position), k);
      if (w >= 1) from = null;
    }
  }, { root, lhand });
}

const TOP = /^(spine_0[2-9]|clavicle|upperarm|lowerarm|hand|thumb|index|middle|ring|pinky|neck|Head)/;   // the bones that carry a gun; the rest walk
/* One body ready to clone: its own meshes plus every hairstyle bound to its skeleton (a ped shows the ones it was cast with). */
async function loadBody(name, hairs, anims) {
  const tex = new THREE.TextureLoader(), g = await rig.loadAsync(`${PEOPLE}${name}.gltf`), meshes = [];
  g.scene.traverse(o => { if (o.isSkinnedMesh) meshes.push(o); });
  const body = meshes.reduce((a, b) => b.geometry.attributes.position.count > a.geometry.attributes.position.count ? b : a);
  for (const m of meshes) m.userData[m === body ? 'body' : /brow|^Face$/i.test(m.name) ? 'brows' : 'eyes'] = true;
  clothAttr(body); heavyMorph(body);
  hairs.forEach((h, i) => h.scene.traverse(o => {
    if (!o.isSkinnedMesh) return;
    const m = new THREE.SkinnedMesh(o.geometry, o.material); m.userData.hair = HAIRS[i]; m.bind(body.skeleton, body.bindMatrix); body.parent.add(m);
  }));
  const light = await tex.loadAsync(`${PEOPLE}skin_${name}_light.jpg`);
  light.flipY = false; light.colorSpace = THREE.SRGBColorSpace;
  const k = g.scene.getObjectByName('pelvis').position.length() / anims.scene.getObjectByName('DEF-hips').position.length();
  const clips = anims.animations.map(c => retarget(c, k)), top = t => TOP.test(t.name), part = (n, as, keep) => { const c = clips.find(c => c.name === n); return new THREE.AnimationClip(as, c.duration, c.tracks.filter(keep)); };
  clips.push(part('Pistol_Aim_Neutral', 'Aim_Top', top), ...['Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop'].map(n => part(n, n + '_Legs', t => !top(t))));
  kit[name] = { scene: g.scene, clips, skins: [body.material.map, light] };
}

export async function createActors(scene, sim, glow) {
  if (!kit.male) {
    const [anims, ...hairs] = await Promise.all([rig.loadAsync(PEOPLE + 'anims.glb'), ...HAIRS.map(h => rig.loadAsync(`${PEOPLE}Hair_${h}.gltf`))]);
    await Promise.all(BODIES.map(b => loadBody(b, hairs, anims)));
  }
  if (!CARS.sedan) {
    const gltf = await Promise.all(Object.values(CAR_GLB).map(n => rig.loadAsync(`./models/cars/${n}.glb`)));
    Object.keys(CAR_GLB).forEach((t, i) => { CARS[t] = (t === 'sport' ? fitConcept : fitCar)(gltf[i], CAR_TYPES[t === 'police' ? 'sedan' : t]); });
  }
  const people = new Map(sim.peds.map(p => [p, pedView(p, scene)])), views = [...sim.cars.map(c => c.kind === 'car' ? carView(c, scene, glow) : vehicleView(c, scene, glow, PAINT[c.color])), ...people.values()], mine = new Map();   // player -> view: in the shared city players come and go
  return Object.assign((dt, cam) => {
    for (const q of sim.players) if (!mine.has(q)) mine.set(q, Object.assign(pedView(q, scene, q === sim.player), { mark: playerMark(q, q === sim.player, scene) }));
    for (const [q, v] of mine) if (!sim.players.includes(q)) { scene.remove(v.root); v.mark.remove(); mine.delete(q); }
    for (const v of views) v(dt, cam);
    for (const v of mine.values()) { v(dt, cam); v.mark.step(); }
  }, { handOf: p => people.get(p)?.lhand });   // a dog walker's leash hand (specialsview.js)
}
