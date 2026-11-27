/* The special people of specials.js drawn: bicycles, dogs and leashes, all built here from primitives (no asset files).
   Own file for the same reason as specials.js. gfx.js calls it every frame before the actors, because a rider's pose
   (actors.js) reaches for the saddle, pedals and grips placed here. It reads sim state only, so a mirror page draws the
   same from the wire's few numbers: crank, wheel spin, steering, every dog leg and the rope are worked out here from
   position, heading, speed and state. The dog walks on inverse kinematics: each paw is planted on the ground for its
   stance and swung to where the hip will be, with the footfall order of a real walk, trot or gallop. */
import * as THREE from 'three';
import { groundH } from './sim.js';
import { LEASH } from './specials.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z), UP = V(0, 1, 0), Y = V(0, 1, 0);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const mat = (color, roughness, metalness = 0) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const mesh = (geo, m, parent) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; parent.add(o); return o; };
/* A rod of radius r from a to b (both in the parent's frame), as a reusable unit cylinder. */
const ROD = new THREE.CylinderGeometry(1, 1, 1, 10);
function rod(m, parent, r, a = null, b = null) { const o = mesh(ROD, m, parent); o.scale.set(r, 1, r); if (a) place(o, a, b, r); return o; }
const tmp = new THREE.Vector3();
function place(o, a, b, r) { tmp.subVectors(b, a); o.position.copy(a).addScaledVector(tmp, 0.5); o.scale.set(r, tmp.length(), r); o.quaternion.setFromUnitVectors(Y, tmp.normalize()); }

// ---- bicycles -------------------------------------------------------------------------------------------------
/* A city bike in its own frame: +z forward, origin on the ground midway between the axles; 28" wheels. */
const WHEEL = 0.34, BASE = 1.04, GEAR = 2.7, CRANK = 0.17;
const P = { rear: V(0, WHEEL, -BASE / 2), front: V(0, WHEEL, BASE / 2), bb: V(0, 0.29, -0.02), seat: V(0, 0.83, -0.2), headT: V(0, 0.86, 0.33), headB: V(0, 0.68, 0.37), saddle: V(0, 0.95, -0.24), bars: V(0, 1.02, 0.29) };
const FRAMES = [0x1f4e79, 0x8a1c1c, 0x2d2d30, 0xd9d4c7, 0x2e5d3a, 0xb8860b];
const rubber = mat(0x111214, 0.9), steel = mat(0xc9ccd1, 0.28, 1), black = mat(0x1a1a1c, 0.6, 0.2), leather = mat(0x2a1d16, 0.7);
function wheel(parent, at) {
  const w = new THREE.Group(); w.position.copy(at); parent.add(w);
  const spin = new THREE.Group(); w.add(spin);
  mesh(new THREE.TorusGeometry(WHEEL - 0.018, 0.018, 8, 40).rotateY(Math.PI / 2), rubber, spin);
  mesh(new THREE.TorusGeometry(WHEEL - 0.04, 0.007, 6, 40).rotateY(Math.PI / 2), steel, spin);
  mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.1, 10).rotateZ(Math.PI / 2), steel, spin);
  const pts = [];
  for (let i = 0; i < 32; i++) { const a = i / 32 * Math.PI * 2, side = i % 2 ? 0.04 : -0.04, r = WHEEL - 0.045; pts.push(side, 0, 0, 0, Math.sin(a) * r, Math.cos(a) * r); }   // laced from both hub flanges
  spin.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)), new THREE.LineBasicMaterial({ color: 0xaab0b8 })));
  return spin;
}
function bikeView(b, scene) {
  const root = new THREE.Group(), seed = +b.id.slice(4), paint = new THREE.MeshPhysicalMaterial({ color: FRAMES[seed * 7 % FRAMES.length], roughness: 0.3, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.15 });
  scene.add(root);
  for (const [a, c, r] of [[P.bb, P.seat, 0.016], [P.bb, P.headB, 0.019], [P.seat, P.headT, 0.015], [P.bb, P.rear, 0.011], [P.seat, P.rear, 0.01], [P.headB, P.headT, 0.02]]) {
    rod(paint, root, r, a, c); if (a === P.bb && c === P.rear || a === P.seat && c === P.rear) rod(paint, root, r, a.clone().setX(0.05), c.clone().setX(0.05)).position.x = 0.05;   // stays come in pairs round the wheel
  }
  rod(steel, root, 0.013, P.seat, P.saddle);
  const saddle = mesh(new THREE.SphereGeometry(1, 16, 8), leather, root); saddle.scale.set(0.075, 0.028, 0.14); saddle.position.copy(P.saddle).add(V(0, 0.02, 0));
  const rear = wheel(root, P.rear);
  mesh(new THREE.TorusGeometry(WHEEL + 0.03, 0.012, 4, 24, Math.PI * 0.55).rotateY(Math.PI / 2).rotateX(Math.PI * 0.12), black, root).position.copy(P.rear);   // mudguard
  // the steering: head tube axis, fork, front wheel, stem and bars turn together
  const axis = P.headT.clone().sub(P.headB).normalize(), steer = new THREE.Group(); steer.position.copy(P.headB); root.add(steer);
  const loc = v => v.clone().sub(P.headB);
  for (const s of [-0.045, 0.045]) rod(paint, steer, 0.012, V(s, 0, 0), loc(P.front).setX(s));
  const front = wheel(steer, loc(P.front));
  rod(steel, steer, 0.014, loc(P.headT), loc(P.bars));
  rod(steel, steer, 0.012, loc(P.bars).setX(-0.24), loc(P.bars).setX(0.24));
  const grips = [-0.22, 0.22].map(x => { const g = mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.1, 8).rotateZ(Math.PI / 2), black, steer); g.position.copy(loc(P.bars)).setX(x * 1.02); return g; });
  // the crankset: chainring on the right, arms opposite, pedals kept level
  const crank = new THREE.Group(); crank.position.copy(P.bb); root.add(crank);
  mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.006, 32).rotateZ(Math.PI / 2), steel, crank).position.x = 0.06;
  const pedals = [-1, 1].map(side => {
    const arm = rod(steel, crank, 0.012, V(0.07 * side, 0, 0), V(0.08 * side, side * CRANK, 0));
    const pedal = mesh(new THREE.BoxGeometry(0.09, 0.02, 0.06), black, crank); pedal.position.set(0.12 * side, side * CRANK, 0);
    return { arm, pedal };
  });
  rod(steel, root, 0.004, P.bb.clone().add(V(0.06, 0.1, 0)), P.rear.clone().add(V(0.06, 0.04, 0)));   // chain, top run
  let spinA = 0, crankA = seed, lastH = b.h, steerA = 0, lastV = 0;
  const qY = new THREE.Quaternion(), qR = new THREE.Quaternion(), Z = V(0, 0, 1);
  b.pose = { saddle: V(0, 0, 0), pedals: [V(0, 0, 0), V(0, 0, 0)], grips: [V(0, 0, 0), V(0, 0, 0)], q: new THREE.Quaternion(), fwd: V(0, 0, 1) };
  return (dt, cam) => {
    root.visible = !b.gone && Math.hypot(b.x - cam.x, b.z - cam.z) < 110;
    if (!root.visible) return;
    const yaw = wrap(b.h - lastH) / Math.max(dt, 1e-3); lastH = b.h;
    root.position.set(b.x, groundH(b.x, b.z), b.z);
    root.quaternion.copy(qY.setFromAxisAngle(UP, b.h)).multiply(qR.setFromAxisAngle(Z, -b.lean));
    spinA += b.v / WHEEL * dt; rear.rotation.x = front.rotation.x = spinA;
    if (!b.down && b.v >= lastV - 0.02) crankA += b.v / WHEEL / GEAR * dt;   // pedals while holding speed, coasts while braking
    lastV = b.v; crank.rotation.x = crankA;
    for (const { pedal } of pedals) pedal.rotation.x = -crankA;
    steerA += ((b.down ? 0.5 : b.v > 0.5 ? clamp(Math.atan(BASE * yaw / b.v), -0.5, 0.5) : steerA) - steerA) * Math.min(1, dt * 8);
    steer.quaternion.setFromAxisAngle(axis, steerA);
    root.updateMatrixWorld(true);
    const ps = b.pose;
    root.localToWorld(ps.saddle.copy(P.saddle).add(V(0, 0.04, -0.02)));
    pedals.forEach(({ pedal }, i) => pedal.getWorldPosition(ps.pedals[i]));
    grips.forEach((g, i) => g.getWorldPosition(ps.grips[i]));
    ps.q.copy(root.quaternion); ps.fwd.set(0, 0, 1).applyQuaternion(root.quaternion);
  };
}

// ---- dogs -----------------------------------------------------------------------------------------------------
const COATS = [[0xc9a46a, 0xe2cfa6], [0x1d1a18, 0x2c2622], [0x6b4227, 0x8b5a36], [0xd8d2c6, 0xb59a74]];   // coat, belly/muzzle
/* Footfall order (phase offsets) per gait: legs LF, RF, LH, RH. Duty = the part of a stride a paw is on the ground. */
const GAITS = { walk: { off: [0.25, 0.75, 0, 0.5], duty: 0.64 }, trot: { off: [0, 0.5, 0.5, 0], duty: 0.48 }, gallop: { off: [0.55, 0.45, 0.0, 0.1], duty: 0.34 } };
function dogView(d, scene) {
  const s = d.size, coat = COATS[d.seed % COATS.length], fur = mat(coat[0], 0.92), pale = mat(coat[1], 0.92), dark = mat(0x0c0b0b, 0.4);
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body); scene.add(root); root.scale.setScalar(s);
  const H = 0.5;   // shoulder height of a size-1 dog, m (a labrador is 0.55-0.6)
  const torso = new THREE.CapsuleGeometry(0.13, 0.42, 6, 14).rotateX(Math.PI / 2), tp = torso.attributes.position;
  for (let i = 0; i < tp.count; i++) {   // deep chest, tucked waist, rounder rump
    const z = tp.getZ(i), y = tp.getY(i), k = z > 0.05 ? 1.25 : z > -0.15 ? 0.95 : 1.05;
    tp.setY(i, y * (y < 0 ? k : 1) + (z > 0.05 && y < 0 ? -0.02 : 0)); tp.setX(i, tp.getX(i) * (z > -0.15 && z < 0.05 ? 0.88 : 1));
  }
  torso.computeVertexNormals();
  const trunk = mesh(torso, fur, body); trunk.position.set(0, H, 0);
  const neck = new THREE.Group(); neck.position.set(0, H + 0.06, 0.26); body.add(neck);
  rod(fur, neck, 0.075, V(0, 0, 0), V(0, 0.16, 0.1));
  const head = new THREE.Group(); head.position.set(0, 0.18, 0.12); neck.add(head);
  const skull = mesh(new THREE.SphereGeometry(0.085, 16, 12), fur, head); skull.scale.set(0.95, 0.9, 1.1);
  const muzzle = mesh(new THREE.CapsuleGeometry(0.042, 0.08, 4, 10).rotateX(Math.PI / 2), pale, head); muzzle.position.set(0, -0.025, 0.1);
  mesh(new THREE.SphereGeometry(0.02, 10, 8), dark, head).position.set(0, -0.01, 0.165);
  const jaw = new THREE.Group(); jaw.position.set(0, -0.05, 0.05); head.add(jaw);
  const lower = mesh(new THREE.CapsuleGeometry(0.025, 0.07, 4, 8).rotateX(Math.PI / 2), pale, jaw); lower.position.set(0, -0.005, 0.06);
  for (const x of [-0.04, 0.04]) mesh(new THREE.SphereGeometry(0.011, 8, 6), dark, head).position.set(x, 0.02, 0.075);
  const pointy = d.seed % 4 === 1, ears = [-1, 1].map(side => {
    const e = new THREE.Group(); e.position.set(side * 0.06, 0.05, -0.01); head.add(e);
    const m = pointy ? mesh(new THREE.ConeGeometry(0.03, 0.09, 8).translate(0, 0.045, 0), fur, e) : mesh(new THREE.SphereGeometry(1, 10, 8), fur, e);
    if (!pointy) { m.scale.set(0.015, 0.06, 0.04); m.position.set(side * 0.015, -0.04, 0); }
    return e;
  });
  const collar = mesh(new THREE.TorusGeometry(0.078, 0.012, 6, 18).rotateX(Math.PI / 2 - 0.5), mat(0xb0261d, 0.5), neck); collar.position.set(0, 0.07, 0.04);
  const tail = []; let at = body;
  for (let i = 0; i < 5; i++) { const g = new THREE.Group(); g.position.set(0, i ? 0.06 : H + 0.04, i ? 0 : -0.33); at.add(g); rod(fur, g, 0.022 - i * 0.003, V(0, 0, 0), V(0, 0.065, 0)); tail.push(g); at = g; }
  /* Legs: hip (body frame), upper and lower bone; a front knee (elbow) bends back, a hind one (stifle) forward. */
  const legs = [[-0.075, 0.24, 1], [0.075, 0.24, 1], [-0.08, -0.25, -1], [0.08, -0.25, -1]].map(([x, z, front]) => {
    const l1 = (H - 0.02) * 0.52, l2 = (H - 0.02) * 0.52;
    return { hip: V(x, H - 0.02, z), front, l1, l2, up: rod(fur, root, 0.032), low: rod(fur, root, 0.02), paw: (() => { const p = mesh(new THREE.SphereGeometry(1, 10, 8), pale, root); p.scale.set(0.028, 0.018, 0.038); return p; })(), foot: null, from: null, stance: true };
  });
  let phase = 0, wagT = 0, open = 0, headDown = 0, tuck = 0, lastX = d.x, lastZ = d.z, sp = 0;
  const hipW = V(0, 0, 0), knee = V(0, 0, 0), tgt = V(0, 0, 0), dir = V(0, 0, 0), side = V(0, 0, 0), fwd = V(0, 0, 0), vel = V(0, 0, 0);
  d.collar = V(0, 0, 0);
  return (dt, cam) => {
    root.visible = Math.hypot(d.x - cam.x, d.z - cam.z) < 90;
    if (!root.visible) return;
    sp += (Math.hypot(d.x - lastX, d.z - lastZ) / Math.max(dt, 1e-3) - sp) * Math.min(1, dt * 8);
    vel.set(d.x - lastX, 0, d.z - lastZ).divideScalar(Math.max(dt, 1e-3)); lastX = d.x; lastZ = d.z;
    const g = groundH(d.x, d.z), gait = GAITS[sp < 1.3 ? 'walk' : sp < 4.2 ? 'trot' : 'gallop'], freq = clamp(1.1 + sp * 0.55, 1.1, 3.6) / Math.sqrt(s);
    root.position.set(d.x, g, d.z); root.rotation.set(0, d.h, 0);
    const settling = legs.some(l => l.foot && l.foot.distanceTo(tgt.copy(l.hip).setY(0).applyMatrix4(root.matrixWorld)) > 0.07 * s);
    if (sp > 0.12 || settling) phase = (phase + dt * (sp > 0.12 ? freq : 1.8)) % 1;
    const barking = d.barking ?? false;
    open += ((barking || d.act === 'bark' && Math.sin(performance.now() / 90) > 0.3 ? 0.55 : 0) - open) * Math.min(1, dt * 25);
    headDown += ((d.act === 'sniff' ? 1 : 0) - headDown) * Math.min(1, dt * 4);
    tuck += ((d.act === 'flee' ? 1 : 0) - tuck) * Math.min(1, dt * 5);
    body.position.y = -0.012 * Math.cos(phase * Math.PI * 4) * Math.min(1, sp) - 0.04 * tuck;
    body.rotation.x = gait === GAITS.gallop ? 0.08 * Math.sin(phase * Math.PI * 2) : 0;
    neck.rotation.x = 0.9 * headDown - (d.act === 'bark' || d.act === 'guard' ? 0.25 : 0) + 0.15 * tuck;
    head.rotation.x = 0.4 * headDown + 0.08 * Math.sin(performance.now() / 120) * headDown;   // the nose works along the ground
    jaw.rotation.x = open;
    for (const [i, e] of ears.entries()) e.rotation.set(-0.6 * tuck, 0, (i ? -1 : 1) * (pointy ? 0.15 : 0.3) + (i ? 1 : -1) * 0.5 * tuck);
    wagT += dt * (d.act === 'heel' || d.act === 'guard' ? 11 : d.act === 'sniff' ? 5 : 0);
    tail.forEach((t, i) => { t.rotation.x = i ? 0.25 + 0.5 * tuck : -0.6 - (d.act === 'bark' || d.act === 'chase' ? 0.5 : 0) + 2.1 * tuck; t.rotation.z = Math.sin(wagT - i * 0.6) * (0.35 - 0.3 * tuck); });
    root.updateMatrixWorld(true);
    fwd.set(Math.sin(d.h), 0, Math.cos(d.h)); side.set(Math.cos(d.h), 0, -Math.sin(d.h));
    const stride = gait.duty / freq;   // seconds a paw stays down: it lands half a stance ahead of its hip
    legs.forEach((l, i) => {
      body.localToWorld(hipW.copy(l.hip));
      const p = (phase + gait.off[i]) % 1, home = tgt.copy(l.hip).setY(0).applyMatrix4(root.matrixWorld).addScaledVector(vel, stride * 0.5);
      home.y = groundH(home.x, home.z);
      if (!l.foot) l.foot = home.clone();
      if (p < gait.duty) { if (!l.stance) { l.stance = true; l.foot.copy(l.next || home); } }   // planted: the paw stays where it landed
      else {
        if (l.stance) { l.stance = false; l.from = l.foot.clone(); }
        const u = (p - gait.duty) / (1 - gait.duty), k = u * u * (3 - 2 * u);
        l.next = home.clone();
        l.foot.lerpVectors(l.from, home, k); l.foot.y += Math.sin(Math.PI * u) * (0.05 + 0.02 * Math.min(sp, 5)) * s;
      }
      // two-bone IK in the dog's own sagittal plane; the knee goes back on a foreleg, forward on a hind leg
      const L1 = l.l1 * s, L2 = l.l2 * s;
      dir.subVectors(l.foot, hipW); const D = clamp(dir.length(), 0.05, (L1 + L2) * 0.999); dir.normalize();
      const a = Math.acos(clamp((L1 * L1 + D * D - L2 * L2) / (2 * L1 * D), -1, 1));
      knee.copy(dir).applyAxisAngle(side, l.front > 0 ? -a : a).multiplyScalar(L1).add(hipW);
      tgt.copy(hipW).addScaledVector(dir, D);
      for (const [m, A, B, r] of [[l.up, hipW, knee, 0.032], [l.low, knee, tgt, 0.02]]) { root.worldToLocal(m.position.copy(A)); const b = root.worldToLocal(B.clone()); place(m, m.position.clone(), b, r); }
      root.worldToLocal(l.paw.position.copy(tgt)); l.paw.position.y = Math.max(l.paw.position.y, 0.018); l.paw.position.z += 0.015;
    });
    collar.getWorldPosition(d.collar);
  };
}

// ---- leashes: a hanging rope between hand and collar (Verlet, ground contact) ---------------------------------
const N = 14, SEG = LEASH / (N - 1), ropeMat = mat(0x8a1f1a, 0.6);
function leashView(d, scene, handOf) {
  const pts = Array.from({ length: N }, () => V(d.x, 0.9, d.z)), old = pts.map(p => p.clone()), hand = V(0, 0, 0);
  let tube = null;
  return dt => {
    const o = d.owner, h = handOf(o);
    if (h) h.getWorldPosition(hand); else hand.set(o.x, o.y + 0.9, o.z);
    const near = Math.hypot(d.x - hand.x, d.z - hand.z) < 60;
    if (tube) tube.visible = near;
    if (!near || !d.collar) return;
    const step = Math.min(dt, 1 / 30);
    for (let i = 0; i < N; i++) {
      const p = pts[i], v = tmp.subVectors(p, old[i]).multiplyScalar(0.97);
      old[i].copy(p); p.add(v); p.y -= 9.8 * step * step;
    }
    for (let it = 0; it < 8; it++) {
      if (d.leash) pts[0].copy(hand);
      pts[N - 1].copy(d.collar);
      for (let i = 0; i < N - 1; i++) {
        const a = pts[i], b = pts[i + 1], dd = tmp.subVectors(b, a), l = dd.length() || 1e-6, k = (l - SEG) / l * 0.5;
        if (l < SEG) continue;   // a rope pulls, it never pushes
        const fa = i === 0 && d.leash ? 0 : i + 1 === N - 1 ? 2 : 1, fb = i + 1 === N - 1 ? 0 : i === 0 && d.leash ? 2 : 1;
        a.addScaledVector(dd, k * fa); b.addScaledVector(dd, -k * fb);
      }
      for (const p of pts) p.y = Math.max(p.y, groundH(p.x, p.z) + 0.01);
    }
    if (tube) tube.geometry.dispose(); else { tube = new THREE.Mesh(undefined, ropeMat); tube.castShadow = true; scene.add(tube); }
    tube.geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 28, 0.006, 4);
  };
}

export function specialViews(scene, sim, handOf) {
  const views = [...sim.bikes.map(b => bikeView(b, scene)), ...sim.dogs.map(d => dogView(d, scene))], ropes = sim.dogs.map(d => leashView(d, scene, handOf));
  return { update: (dt, cam) => { for (const v of views) v(dt, cam); }, ropes: dt => { for (const r of ropes) r(dt); } };
}
