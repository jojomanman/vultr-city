/* The toys of toys.js drawn: steel kickers, launch pads, weapon stands, rockets in flight, sticky bombs, the rocket car's
   exhaust. Own file for the same reason as toys.js (parallel branches on gfx.js); gfx.js makes it and calls update each
   frame with its two particle pools. Reads sim state only. */
import * as THREE from 'three';
import { RAMPS, PADS } from './toys.js';

function hazard() {   // diamond-plate grey with yellow and black chevrons on the lip, the way a stunt kicker is painted
  const c = document.createElement('canvas'); c.width = 128; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#5d6166'; g.fillRect(0, 0, 128, 512);
  g.fillStyle = '#6f747a'; for (let y = 0; y < 512; y += 16) for (let x = (y / 16 % 2) * 8; x < 128; x += 16) g.fillRect(x, y, 8, 3);
  for (let i = -2; i < 10; i++) { g.fillStyle = i % 2 ? '#111' : '#e8b417'; g.beginPath(); g.moveTo(i * 16, 448); g.lineTo(i * 16 + 16, 448); g.lineTo(i * 16 + 80, 512); g.lineTo(i * 16 + 64, 512); g.fill(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}
const STAND_COLOR = { shotgun: 0xff7a2a, smg: 0x38d0ff, rocket: 0xff3355, sticky: 0x9dff4a };
const STAND_SIZE = { shotgun: [0.9, 0.12, 0.14], smg: [0.5, 0.16, 0.12], rocket: [1.1, 0.16, 0.16], sticky: [0.22, 0.12, 0.22] };

export function toyViews(scene, sim, sparks, smoke) {
  const steel = new THREE.MeshStandardMaterial({ map: hazard(), roughness: 0.55, metalness: 0.8 });
  for (const r of RAMPS) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(r.w, 0.3, r.len), steel);
    m.position.set(r.cx, r.rise / 2 - 0.15 * Math.cos(r.rad), r.cz);
    m.quaternion.setFromEuler(new THREE.Euler(-r.rad, r.h, 0, 'YXZ'));
    m.castShadow = m.receiveShadow = true; scene.add(m);
  }
  const rubber = new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.95 }), rim = new THREE.MeshStandardMaterial({ color: 0x223, emissive: 0x29b6ff, emissiveIntensity: 2.2 });
  for (const p of PADS) {
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(p.r, p.r, 0.12, 32), rubber), ring = new THREE.Mesh(new THREE.TorusGeometry(p.r, 0.06, 8, 48), rim);
    disc.position.set(p.x, 0.2, p.z); ring.position.set(p.x, 0.27, p.z); ring.rotation.x = Math.PI / 2; disc.receiveShadow = true;
    scene.add(disc, ring);
  }
  const stands = sim.stands.map(s => {   // a lit ring on the pavement and the weapon turning above it, gone while it respawns
    const col = STAND_COLOR[s.kind], g = new THREE.Group(), [x, y, z] = STAND_SIZE[s.kind];
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.7, 0.04, 8, 40), new THREE.MeshStandardMaterial({ color: 0x111, emissive: col, emissiveIntensity: 2.5 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.2;
    const gun = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), new THREE.MeshStandardMaterial({ color: 0x1b1c1f, roughness: 0.45, metalness: 0.7, emissive: col, emissiveIntensity: 0.35 }));
    gun.position.y = 1.1; g.add(ring, gun); g.position.set(s.x, 0, s.z); scene.add(g);
    return { g, gun };
  });
  const rocketGeo = new THREE.CylinderGeometry(0.05, 0.05, 0.5, 8).rotateX(Math.PI / 2), rocketMat = new THREE.MeshStandardMaterial({ color: 0x4a4d40, metalness: 0.6, roughness: 0.4 });
  const rockets = Array.from({ length: 8 }, () => { const m = new THREE.Mesh(rocketGeo, rocketMat); m.visible = false; scene.add(m); return m; });
  const stickyMat = new THREE.MeshStandardMaterial({ color: 0x30382a, roughness: 0.7, emissive: 0xff1a10, emissiveIntensity: 0 });
  const stickies = Array.from({ length: 12 }, () => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.14), stickyMat); m.visible = false; scene.add(m); return m; });
  const rnd = Math.random;
  return function update(dt, time) {
    sim.stands.forEach((s, i) => { const v = stands[i]; v.g.visible = s.back <= 0; v.gun.rotation.y = time * 1.6; v.gun.position.y = 1.1 + Math.sin(time * 2 + i) * 0.08; });
    rockets.forEach((m, i) => {
      const r = sim.rockets[i]; m.visible = !!r;
      if (!r) return;
      m.position.set(r.x, r.y, r.z); m.rotation.y = Math.atan2(r.vx, r.vz);
      const bx = r.x - r.vx * 0.012, bz = r.z - r.vz * 0.012;
      sparks.emit({ x: bx, y: r.y, z: bz, vx: (rnd() - 0.5), vy: rnd() * 0.5, vz: (rnd() - 0.5), life: 0.12, size: 0.14, r: 10, g: 5, b: 1.5, a: 1 });
      smoke.emit({ x: bx, y: r.y, z: bz, vx: (rnd() - 0.5) * 0.6, vy: 0.4, vz: (rnd() - 0.5) * 0.6, life: 1.6, size: 0.25, grow: 1.5, r: 0.55, g: 0.55, b: 0.55, a: 0.5 });
    });
    stickyMat.emissiveIntensity = Math.sin(time * 9) > 0 ? 3 : 0;   // the blink that says "armed"
    stickies.forEach((m, i) => { const s = sim.stickies[i]; m.visible = !!s; if (s) m.position.set(s.x, s.y, s.z); });
    for (const c of sim.cars) if (c.boost > 0) {   // exhaust out of the tail, opposite the nose
      const s = Math.sin(c.h), k = Math.cos(c.h);
      for (const side of [0.35, -0.35]) sparks.emit({ x: c.x - s * c.T.hz + k * side, y: c.y, z: c.z - k * c.T.hz - s * side, vx: c.vx - s * 9 + (rnd() - 0.5), vy: rnd(), vz: c.vz - k * 9 + (rnd() - 0.5), life: 0.18, size: 0.2, r: 4, g: 6, b: 12, a: 1 });
    }
    for (const e of sim.events) if (e.type === 'launch' && e.kind !== 'rocket') for (let i = 0; i < 16; i++) {
      const a = rnd() * 6.28;
      smoke.emit({ x: e.x, y: e.y + 0.1, z: e.z, vx: Math.cos(a) * 3, vy: 0.3 + rnd(), vz: Math.sin(a) * 3, life: 0.9, size: 0.35, grow: 1.4, r: 0.5, g: 0.48, b: 0.45, a: 0.45 });
    }
  };
}
