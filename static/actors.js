/* Cars and people as meshes, posed every frame from the sim's bodies.
   Cars are Kenney's CC0 Car Kit glTF (see ASSETS.md), each fitted to its type's collider and repainted per car; the
   wheels are the Kit's own, placed and spun by the sim's vehicle controller. People are CC0 rigged glTF (see ASSETS.md),
   cloned per ped and crossfaded between clips by sim state; knocked down, they hold the fall pose where the ragdoll lies. */
import * as THREE from 'three';
import { mergeGeometries } from './vendor/addons/BufferGeometryUtils.js';
import { GLTFLoader } from './vendor/addons/GLTFLoader.js';
import { clone as skeletonClone } from './vendor/addons/SkeletonUtils.js';
import { CAR_TYPES, mulberry } from './sim.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PAINT = { red: 0xa80f16, white: 0xdfe1e4, black: 0x0b0b0d, silver: 0x8d949b, blue: 0x12409a, yellow: 0xd9a60c, green: 0x195c33, orange: 0xd2581a, teal: 0x0f8080, purple: 0x52268f };
const CAR_GLB = { sedan: 'sedan', sport: 'sedan-sports', suv: 'suv', police: 'police' };
const isPolice = c => c.type === 'sedan' && +c.id.slice(3) % 4 === 0;

/* The Kit paints every face from one cell of a shared colour atlas (16 columns x 4 rows of UV), so a face's cell says
   what it is: row 1 is the body colour, which we repaint per car; the rest keep the atlas except glass and lamps.
   Group order = material slot: 0 paint, 1 glass, 2 head lamp, 3 tail lamp, 4 atlas trim. */
function roleOf(u, v, z, hz) {
  const col = Math.floor(u * 16), row = Math.floor(v * 4);
  if (row === 1) return 0;
  if (row === 3 && col === 1) return 1;
  if (row === 3 && col === 3) return 2;
  if (row === 3 && col === 5 && z < -0.8 * hz) return 3;   // the police light bar uses the same red; only the rear face is a brake light
  return 4;
}
/* One Kit model fitted to a sim type: the body stretched to the collider's length and width and to the cabin's
   roof height, its wheel arches wherever that puts them, wheels scaled to the physics radius. */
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
  const k = T.r / wy, y0 = T.r - T.clear - T.hy - wy * sy;
  body.translate(0, 0, -(box.max.z + box.min.z) / 2).scale(sx, sy, sz).translate(0, y0, 0);
  const pos = body.attributes.position, uv = body.attributes.uv, tris = [[], [], [], [], []];
  for (let t = 0; t < pos.count; t += 3) {
    const u = (uv.getX(t) + uv.getX(t + 1) + uv.getX(t + 2)) / 3, v = (uv.getY(t) + uv.getY(t + 1) + uv.getY(t + 2)) / 3;
    tris[roleOf(u, v, (pos.getZ(t) + pos.getZ(t + 1) + pos.getZ(t + 2)) / 3, T.hz)].push(t);
  }
  const P = [], UV = [], geo = new THREE.BufferGeometry();
  let start = 0;
  tris.forEach((list, m) => {
    for (const t of list) for (let i = t; i < t + 3; i++) { P.push(pos.getX(i), pos.getY(i), pos.getZ(i)); UV.push(uv.getX(i), uv.getY(i)); }
    geo.addGroup(start, list.length * 3, m); start += list.length * 3;
  });
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(UV, 2)); geo.computeVertexNormals();
  // sim wheel order: (+x,+z) (-x,+z) (+x,-z) (-x,-z); the Kit's left is +x and its nose +z, like ours
  const wheel = ['front-left', 'front-right', 'back-left', 'back-right'].map(n => {
    const w = wheels['wheel-' + n], p = w.getWorldPosition(new THREE.Vector3());
    return { geo: w.geometry.clone().scale(k, k, k), x: p.x * sx, z: (p.z - (box.max.z + box.min.z) / 2) * sz };
  });
  return { body: geo, wheel, atlas: fl.material.map };
}

const MAT = {
  glass: new THREE.MeshPhysicalMaterial({ color: 0x05080b, roughness: 0.03, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 1.5, transparent: true, opacity: 0.9 }),
  head: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff1d8).multiplyScalar(7) }),
  headOff: new THREE.MeshStandardMaterial({ color: 0xb8c0c8, roughness: 0.1, metalness: 0.9 }),
  burnt: new THREE.MeshStandardMaterial({ color: 0x120e0c, roughness: 0.95 }),
};
const BURNT = [MAT.burnt, MAT.glass, MAT.burnt, MAT.burnt, MAT.burnt];
const CARS = {};   // model name -> fitted parts, filled once by createActors; police is fitted to the sedan's collider

function carView(c, scene, glow) {
  const T = c.T, G = CARS[isPolice(c) ? 'police' : c.type], g = new THREE.Group();
  const paint = new THREE.MeshPhysicalMaterial({ metalness: 0.6, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 1.0 });
  const tail = new THREE.MeshBasicMaterial({ color: 0xff1a12 });
  const trim = new THREE.MeshPhysicalMaterial({ map: G.atlas, color: 0x8c8c8c, roughness: 0.45, metalness: 0.2, clearcoat: 0.6, clearcoatRoughness: 0.1 });
  const rubber = new THREE.MeshStandardMaterial({ map: G.atlas, roughness: 0.8 });
  const mats = [paint, MAT.glass, MAT.head, tail, trim], body = new THREE.Mesh(G.body.clone(), mats), base = G.body.attributes.position.array;
  body.castShadow = body.receiveShadow = true; g.add(body);
  const wheels = G.wheel.map(w => { const m = new THREE.Mesh(w.geo, rubber); m.position.set(w.x, 0, w.z); m.castShadow = true; m.rotation.order = 'YXZ'; g.add(m); return m; });
  const beam = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 11).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glow, color: new THREE.Color(0xfff0d0).multiplyScalar(0.55), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  beam.layers.set(1); scene.add(beam);
  scene.add(g);
  let gen = -1, dents = -1, wrecked = null;
  return () => {
    g.position.set(c.x, c.y, c.z); g.quaternion.copy(c.q);
    if (gen !== c.gen) { gen = c.gen; dents = -1; paint.color.setHex(PAINT[c.color]); }
    if (wrecked !== c.damage >= 1) {   // burnt out: everything but the glass goes to soot
      wrecked = c.damage >= 1;
      body.material = wrecked ? BURNT : mats;
      for (const w of wheels) w.material = wrecked ? MAT.burnt : rubber;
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
      p.needsUpdate = true; body.geometry.computeVertexNormals();
    }
    const ang = -c.steer * T.steer / (1 + Math.abs(c.speed) * 0.05);
    wheels.forEach((w, i) => { w.position.y = c.connY - c.susp[i]; w.rotation.set(-c.spin[i], i < 2 ? ang : 0, 0); });
    const on = !!c.driver && c.damage < 1;
    mats[2] = on ? MAT.head : MAT.headOff;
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
  if (!CARS.sedan) {
    const gltf = await Promise.all(Object.values(CAR_GLB).map(n => rig.loadAsync(`./models/cars/${n}.glb`)));
    Object.keys(CAR_GLB).forEach((t, i) => { CARS[t] = fitCar(gltf[i], CAR_TYPES[t === 'police' ? 'sedan' : t]); });
  }
  const views = [...sim.cars.map(c => carView(c, scene, glow)), ...[...sim.peds, sim.player].map(p => pedView(p, scene))];
  return (dt, cam) => { for (const v of views) v(dt, cam); };
}
