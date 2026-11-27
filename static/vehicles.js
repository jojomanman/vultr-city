/* The bike, the speedboat and the helicopter as meshes, posed every frame from the sim's bodies.
   Built from primitives here rather than glTF: no CC0 bike, boat or helicopter fits the sim's colliders and the city's
   look without the same amount of fitting, and these three need moving parts the sim drives anyway (wheels, rotors,
   wake). The sim keeps all three upright; the lean into a turn, the bow rise and the nose-down tilt are drawn here
   from speed and turn rate. `c.seat` is where a rider sits: actors.js puts the person there. */
import * as THREE from 'three';
import { WATER_Y, RAIL_Z, groundH } from './sim.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const M = {
  metal: new THREE.MeshStandardMaterial({ color: 0x2a2c30, roughness: 0.35, metalness: 0.85 }),
  chrome: new THREE.MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.12, metalness: 1 }),
  rubber: new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 0.9 }),
  leather: new THREE.MeshStandardMaterial({ color: 0x18140f, roughness: 0.6 }),
  glass: new THREE.MeshPhysicalMaterial({ color: 0x0c1418, roughness: 0.05, metalness: 0.1, transmission: 0, transparent: true, opacity: 0.72, clearcoat: 1 }),
  hull: new THREE.MeshPhysicalMaterial({ color: 0xf1f2f0, roughness: 0.25, clearcoat: 0.8 }),
  teak: new THREE.MeshStandardMaterial({ color: 0x8a6238, roughness: 0.7 }),
  head: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xfff2d8).multiplyScalar(3) }),
  tail: new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff1a12).multiplyScalar(2) }),
  green: new THREE.MeshBasicMaterial({ color: new THREE.Color(0x20ff40).multiplyScalar(2) }),
  burnt: new THREE.MeshStandardMaterial({ color: 0x151312, roughness: 1 }),
};
const paintMat = hex => new THREE.MeshPhysicalMaterial({ color: hex, metalness: 0.55, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.06 });
/* A part: geometry, material, position, optional rotation, added to `to`. */
function part(to, geo, mat, x, y, z, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = true; to.add(m); return m;
}
const rod = (to, mat, r, a, b) => {   // a cylinder from point a to point b
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), m = part(to, new THREE.CylinderGeometry(r, r, A.distanceTo(B), 10), mat, 0, 0, 0);
  m.position.copy(A).add(B).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.sub(A).normalize()); return m;
};

function bike(g, paint) {   // origin on the ground under the middle; +z forward
  const wheels = [0.72, -0.72].map(z => {
    const w = new THREE.Group(); w.position.set(0, 0.32, z); g.add(w);
    part(w, new THREE.TorusGeometry(0.255, 0.068, 12, 32), M.rubber, 0, 0, 0, 0, Math.PI / 2);
    part(w, new THREE.CylinderGeometry(0.19, 0.19, 0.06, 24), M.metal, 0, 0, 0, 0, 0, Math.PI / 2);
    part(w, new THREE.CylinderGeometry(0.13, 0.13, 0.09, 20), M.chrome, 0, 0, 0, 0, 0, Math.PI / 2);
    return w;
  });
  part(g, new THREE.CapsuleGeometry(0.12, 0.3, 6, 14), paint, 0, 0.93, 0.18, Math.PI / 2 - 0.2, 0, 0).scale.set(1.35, 1, 0.9);   // tank
  part(g, new THREE.CylinderGeometry(0.3, 0.3, 0.12, 20, 1, true, -1.1, 2.2), paint, 0, 0.34, 0.72, 0, 0, Math.PI / 2).material.side = THREE.DoubleSide;   // front mudguard
  part(g, new THREE.BoxGeometry(0.3, 0.1, 0.62), M.leather, 0, 0.86, -0.28, 0.08);   // seat
  part(g, new THREE.BoxGeometry(0.3, 0.12, 0.42), paint, 0, 0.8, -0.62, -0.25);   // tail
  part(g, new THREE.BoxGeometry(0.26, 0.3, 0.4), M.metal, 0, 0.48, 0.05);   // engine
  for (const s of [-1, 1]) part(g, new THREE.CylinderGeometry(0.075, 0.075, 0.16, 14), M.chrome, s * 0.19, 0.6, 0.12, 0, 0, Math.PI / 2);   // the twin's cylinder heads
  rod(g, M.chrome, 0.045, [-0.16, 0.4, 0.05], [-0.18, 0.42, -0.85]);   // exhaust
  for (const x of [-0.09, 0.09]) rod(g, M.chrome, 0.025, [x, 0.32, 0.72], [x, 1.02, 0.52]);   // fork
  rod(g, M.metal, 0.03, [0, 0.95, 0.4], [0, 0.45, -0.72]);   // frame
  rod(g, M.metal, 0.018, [-0.36, 1.06, 0.48], [0.36, 1.06, 0.48]);   // handlebar
  part(g, new THREE.SphereGeometry(0.08, 14, 10), M.head, 0, 0.94, 0.62);
  part(g, new THREE.BoxGeometry(0.12, 0.04, 0.03), M.tail, 0, 0.84, -0.84);
  const seat = new THREE.Object3D(); seat.position.set(0, 0.36, -0.2); g.add(seat);
  return { wheels, seat };
}

function boat(g, paint) {   // origin at the body centre: hull bottom -0.45, waterline -0.10
  const top = new THREE.Shape([[-1.1, 3], [1.1, 3], [1.1, -0.8], [0.55, -2.4], [0, -3.05], [-0.55, -2.4], [-1.1, -0.8]].map(([x, y]) => new THREE.Vector2(x, y)));
  const hull = new THREE.ExtrudeGeometry(top, { depth: 0.9, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(0, -0.45, 0);
  part(g, hull, [M.teak, paint], 0, 0, 0);   // extrude groups: 0 = the caps (deck), 1 = the sides
  part(g, new THREE.BoxGeometry(1.0, 0.75, 0.55), M.hull, 0, 0.82, 0.35);   // console
  part(g, new THREE.BoxGeometry(1.1, 0.42, 0.04), M.glass, 0, 1.33, 0.55, -0.45);
  part(g, new THREE.BoxGeometry(1.4, 0.42, 0.55), M.leather, 0, 0.66, -0.55);   // bench
  part(g, new THREE.BoxGeometry(0.34, 0.85, 0.42), M.metal, 0, 0.15, -3.18);   // outboard
  part(g, new THREE.BoxGeometry(0.42, 0.42, 0.55), paint, 0, 0.58, -3.2);
  const seat = new THREE.Object3D(); seat.position.set(0, 0.42, -0.62); g.add(seat);
  return { seat };
}

function heli(g, paint) {   // origin at the body centre; skids at -0.8
  part(g, new THREE.SphereGeometry(1, 28, 18), paint, 0, 0.1, 0.3).scale.set(1.0, 0.82, 1.85);
  part(g, new THREE.SphereGeometry(1, 28, 18, 0, Math.PI * 2, 0, Math.PI * 0.55), M.glass, 0, 0.18, 1.0, Math.PI / 2 - 0.35).scale.set(0.92, 1.1, 0.72);
  part(g, new THREE.CylinderGeometry(0.1, 0.24, 3.8, 14), paint, 0, 0.35, -2.9, Math.PI / 2);
  part(g, new THREE.BoxGeometry(0.07, 0.95, 0.65), paint, 0, 0.85, -4.6, -0.3);
  part(g, new THREE.BoxGeometry(1.3, 0.05, 0.32), paint, 0, 0.38, -3.9);
  for (const x of [-0.85, 0.85]) {
    rod(g, M.chrome, 0.045, [x, -0.78, -1.3], [x, -0.78, 1.7]);
    for (const z of [-0.7, 0.8]) rod(g, M.metal, 0.035, [x, -0.78, z], [x * 0.55, -0.3, z]);
  }
  part(g, new THREE.CylinderGeometry(0.09, 0.12, 0.5, 12), M.metal, 0, 0.95, 0.15);
  const rotor = new THREE.Group(); rotor.position.set(0, 1.22, 0.15); g.add(rotor);
  for (const a of [0, Math.PI / 2]) part(rotor, new THREE.BoxGeometry(10.4, 0.035, 0.26), M.metal, 0, 0, 0, 0, a);
  const blur = part(rotor, new THREE.CircleGeometry(5.2, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x1a1c20, transparent: true, opacity: 0, depthWrite: false }), 0, 0, 0);
  const tail = new THREE.Group(); tail.position.set(0.14, 0.95, -4.65); g.add(tail);
  for (const a of [0, Math.PI / 2]) part(tail, new THREE.BoxGeometry(0.03, 1.3, 0.12), M.metal, 0, 0, 0, a);
  part(g, new THREE.SphereGeometry(0.05, 8, 6), M.tail, -0.95, -0.05, 0.5);
  part(g, new THREE.SphereGeometry(0.05, 8, 6), M.green, 0.95, -0.05, 0.5);
  const strobe = part(g, new THREE.SphereGeometry(0.06, 8, 6), M.head, 0, 1.3, -4.6);
  return { rotor, blur, tail, strobe };
}

/* One vehicle's view. `ground` is the flat glow decal under it: the headlight pool for the bike, the wake for the
   boat, the rotor wash for the helicopter. */
export function vehicleView(c, scene, glow, paintHex) {
  const T = c.T, g = new THREE.Group(), body = new THREE.Group(), paint = paintMat(paintHex);
  g.add(body); scene.add(g);
  const P = (c.kind === 'bike' ? bike : c.kind === 'boat' ? boat : heli)(body, paint);
  if (c.kind === 'bike') body.position.y = -(T.clear + T.hy);
  c.seat = P.seat;
  const decal = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3 }));
  decal.layers.set(1); scene.add(decal);
  const wake = c.kind === 'boat' ? [1, -1].map(side => { const m = decal.clone(); m.material = decal.material.clone(); m.userData.side = side; scene.add(m); return m; }) : [];
  let lastH = c.h, lean = 0, pitch = 0, t = 0, wrecked = false, rpm = 0;
  return (dt) => {
    t += dt;
    g.position.set(c.x, c.y, c.z); g.rotation.set(0, c.h, 0);
    const turn = wrap(c.h - lastH) / Math.max(dt, 1e-3); lastH = c.h;
    const fwd = c.vx * Math.sin(c.h) + c.vz * Math.cos(c.h), sp = Math.abs(fwd);
    if (wrecked !== c.damage >= 1) { wrecked = c.damage >= 1; paint.color.setHex(wrecked ? 0x151312 : paintHex); paint.clearcoat = wrecked ? 0 : 1; }
    const on = !!c.driver && !wrecked;
    if (c.kind === 'bike') {
      lean += (clamp(-turn * fwd / 9.81, -0.75, 0.75) - lean) * Math.min(1, dt * 8);   // the angle a rider balances at: tan = v * yaw rate / g
      body.rotation.z = lean;
      const ang = -c.steer * T.steer / (1 + sp * 0.05);
      P.wheels.forEach((w, i) => { w.rotation.x = c.spin[i * 2]; w.position.y = c.connY - c.susp[i * 2] + T.clear + T.hy; if (i === 0) w.rotation.y = ang; });
      decal.visible = on; decal.scale.set(3.2, 1, 9); decal.material.color.setRGB(0.45, 0.42, 0.36);
      decal.position.set(c.x + Math.sin(c.h) * 6, groundH(c.x, c.z) + 0.04, c.z + Math.cos(c.h) * 6); decal.rotation.y = c.h;
    } else if (c.kind === 'boat') {
      pitch += (-clamp(sp * 0.007, 0, 0.13) - pitch) * Math.min(1, dt * 2);   // the bow rises with speed and settles when it planes
      body.rotation.set(pitch + Math.sin(t * 1.7) * 0.012, 0, Math.sin(t * 1.1) * 0.025 + clamp(-turn * 0.05, -0.12, 0.12));
      body.position.y = Math.sin(t * 1.3) * 0.04;
      const k = clamp(sp / 14, 0, 1), s = Math.sin(c.h), co = Math.cos(c.h);
      decal.visible = k > 0.05; decal.scale.set(2.6 + k * 2, 1, 4 + k * 10); decal.material.color.setRGB(0.5 * k, 0.55 * k, 0.6 * k);
      decal.position.set(c.x - s * (T.hz + 1 + k * 4), WATER_Y + 0.03, c.z - co * (T.hz + 1 + k * 4)); decal.rotation.y = c.h;
      for (const w of wake) {   // the two arms of the V spread at about 20 degrees behind the stern
        const a = c.h + Math.PI + w.userData.side * 0.34, L = 6 + k * 22;
        w.visible = k > 0.15; w.scale.set(1.2, 1, L); w.material.color.setRGB(0.35 * k, 0.38 * k, 0.42 * k); w.rotation.y = a;
        w.position.set(c.x - s * T.hz + Math.sin(a) * L / 2, WATER_Y + 0.025, c.z - co * T.hz + Math.cos(a) * L / 2);
      }
    } else {
      pitch += (clamp(fwd / T.top, -1, 1) * 0.2 - pitch) * Math.min(1, dt * 3);   // nose down to fly forward
      lean += (clamp(-turn * sp / 30, -0.3, 0.3) - lean) * Math.min(1, dt * 3);
      body.rotation.set(pitch, 0, lean);
      rpm = clamp(rpm + (on ? dt / 2.5 : -dt / 5), 0, 1);   // the sim's spin-up, redone here: rpm is not in a multiplayer snapshot
      P.rotor.rotation.y += rpm * dt * 42; P.tail.rotation.x += rpm * dt * 90;
      P.blur.material.opacity = clamp((rpm - 0.4) * 0.45, 0, 0.3);
      P.strobe.visible = on && (t % 1.2) < 0.08;
      const alt = c.y - T.hy - groundH(c.x, c.z), near = clamp(1 - alt / 12, 0, 1) * rpm, sea = groundH(c.x, c.z) < WATER_Y && c.z > RAIL_Z;
      decal.visible = near > 0.05; decal.scale.set(9 + alt, 1, 9 + alt); decal.rotation.y = t * 0.6;
      decal.material.color.setRGB(...(sea ? [0.5, 0.55, 0.6] : [0.42, 0.36, 0.26]).map(v => v * near));
      decal.position.set(c.x, (sea ? WATER_Y : groundH(c.x, c.z)) + 0.05, c.z);
    }
  };
}
