/* The static scenery: ground, sea, buildings, lamps, palms, neon, pier. Built once from sim's map.
   Why shaders instead of textures: the ground and the facades are procedural in the fragment shader
   (asphalt, puddles, road paint, windows), so there is nothing to download and nothing tiles visibly.
   Layer 1 = things the wet-road mirror pass must not draw (the ground itself, the sea, ground decals). */
import * as THREE from 'three';
import { mergeGeometries } from './vendor/addons/BufferGeometryUtils.js';
import { ROAD_HW, CURB, RAIL_Z, EDGE_X, PIER, DANCE, NODES, PLACES, roadDist, groundH, mulberry } from './sim.js';

const NOISE = /* glsl */`
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p){ return vn(p) * .5 + vn(p * 2.03 + 7.) * .25 + vn(p * 4.01 + 13.) * .125 + vn(p * 8.1) * .0625; }
`;
const NAMES = ['LUNA', 'KOI', 'PAWN', 'TACOS', 'KARAOKE', 'LIQUOR', '24 HR', 'DINER', 'SURF CLUB', 'VINYL', 'TATTOO', 'LAUNDRY', 'MIRAGE', 'PIZZA', 'BARBER', 'MOTEL', 'OASIS', 'CINEMA'];
const NEON = [0xff2d95, 0x22e6ff, 0xffb020, 0x9d5cff, 0x3dff8a, 0xff4b3a];

/* A grid whose lines sit exactly on the curb edges, so the mesh is the same surface the physics heightfield has. */
function groundGeometry() {
  const lines = (lo, hi, crit) => [...new Set([...crit, ...Array.from({ length: (hi - lo) / 6 + 1 }, (_, i) => lo + i * 6)].filter(v => v >= lo && v <= hi).map(v => +v.toFixed(2)))].sort((a, b) => a - b);
  const edge = c => [c - ROAD_HW - 0.45, c - ROAD_HW, c + ROAD_HW, c + ROAD_HW + 0.45];
  const xs = lines(-132, 132, [...new Set(NODES.map(n => n[0]))].flatMap(edge)), zs = lines(-90, 90, [...[...new Set(NODES.map(n => n[1]))].flatMap(edge), RAIL_Z, RAIL_Z + 14.4]);
  const pos = [], idx = [], nz = zs.length;
  for (const x of xs) for (const z of zs) pos.push(x, groundH(x, z), z);
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < nz - 1; j++) {
    const a = i * nz + j, b = a + 1, c = a + nz, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}

function groundMaterial(U, park) {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.5, metalness: 0 });
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, { uRefl: U.refl, uReflM: U.reflM, uWet: U.wet });
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWp;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWp = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vWp; uniform sampler2D uRefl; uniform mat4 uReflM; uniform float uWet; float gPuddle, gMirror, gSandWet;${NOISE}`)
      .replace('#include <color_fragment>', /* glsl */`
      vec2 P = vWp.xz;
      float grain = vn(P * 38.0), blot = fbm(P * 0.35);
      float side = smoothstep(0.05, 0.11, vWp.y), sand = smoothstep(${(RAIL_Z + 0.3).toFixed(1)}, ${(RAIL_Z + 1.6).toFixed(1)}, P.y);
      vec3 col = vec3(0.05, 0.052, 0.058) * (0.7 + 0.6 * grain) * (0.75 + 0.5 * blot);
      float dH = min(abs(P.y - ${NODES[3][1].toFixed(1)}), abs(P.y + ${NODES[3][1].toFixed(1)})), dV = min(abs(P.x), min(abs(P.x - ${NODES[2][0].toFixed(1)}), abs(P.x + ${NODES[2][0].toFixed(1)})));
      bool inH = dH < 7.5 && abs(P.x) < 91.5, inV = dV < 7.5 && abs(P.y) < 55.5;
      float paint = 0.; vec3 pc = vec3(0.62);
      if (inH != inV) {
        float d = inH ? dH : dV, along = inH ? dV : dH;
        // wear: oil down the middle of each lane, sealed cracks in tar, a manhole cover every 23 m
        col *= 1. - 0.35 * (1. - smoothstep(0., 0.7, min(abs(d - 2.1), abs(d - 5.75)))) * smoothstep(0.35, 0.65, fbm(P * 1.3));
        float fc = fbm(P * 0.45) - 0.5;
        col *= 1. - 0.4 * (1. - smoothstep(0., fwidth(fc) * 1.5 + 0.003, abs(fc))) * smoothstep(0.5, 0.7, vn(P * 0.21));
        float mh = length(vec2(d - 2.1, mod(along, 23.) - 11.5));
        if (mh < 0.42 && along > 12.6) col = mix(vec3(0.06, 0.055, 0.05) * (0.7 + 0.6 * step(0.5, fract((P.x + P.y) * 5.))), vec3(0.025), step(0.36, mh));
        if (along > 12.6) {
          if (abs(d - 0.16) < 0.06) { paint = 1.; pc = vec3(0.7, 0.46, 0.05); }
          else if (abs(d - 4.0) < 0.06 && fract(along / 5.) < 0.5) paint = 1.;
        } else if (along > 8.4 && along < 11.4 && fract(d / 1.1) < 0.55 && d < 6.8) paint = 1.;
        else if (along > 11.9 && along < 12.3 && d < 6.9) paint = 1.;
      }
      col = mix(col, pc, paint * (0.45 + 0.55 * smoothstep(0.2, 0.6, vn(P * 3.))));
      vec2 tile = P / 1.5; float joint = max(step(fract(tile.x), 0.03), step(fract(tile.y), 0.03));
      vec3 pave = vec3(0.19, 0.18, 0.175) * (0.8 + 0.4 * h21(floor(tile))) * (0.85 + 0.3 * grain) * (1. - 0.45 * joint);
      pave = mix(vec3(0.33), pave, smoothstep(0.118, 0.128, vWp.y));
      col = mix(col, pave, side);
      float lawn = step(${park.x0}., P.x) * step(P.x, ${park.x1}.) * step(${park.z0}., P.y) * step(P.y, ${park.z1}.) * step(0.05, vWp.y);
      float path = max(step(abs(P.x - ${(park.x0 + park.x1) / 2}.), 1.3), step(abs(P.y), 1.3)) * step(abs(P.x - ${(park.x0 + park.x1) / 2}.) + abs(P.y), 40.);
      col = mix(col, vec3(0.04, 0.12, 0.05) * (0.6 + 0.8 * grain) * (0.7 + 0.6 * blot), lawn * (1. - path));
      // sand: wind ripples and soft drifts instead of per-metre grain (which read as carpet), dark and glossy where the sea wets it
      float ripple = 0.93 + 0.07 * sin(P.x * 2.1 + P.y * 0.6 + fbm(P * 0.3) * 9.);
      gSandWet = smoothstep(${(RAIL_Z + 8.5).toFixed(1)}, ${(RAIL_Z + 11.5).toFixed(1)}, P.y) * sand;
      vec3 sandC = vec3(0.55, 0.45, 0.32) * (0.92 + 0.08 * grain) * (0.8 + 0.3 * fbm(P * 0.45)) * ripple;
      col = mix(col, sandC * mix(1.0, 0.45, gSandWet), sand);
      gPuddle = smoothstep(0.50, 0.66, fbm(P * 0.17 + 3.)) * (1. - sand) * uWet;
      gMirror = (1. - sand) * mix(0.2, 1.0, gPuddle) * mix(1.0, 0.3, side) * uWet;   // damp asphalt glints, only puddles mirror
      diffuseColor.rgb = col * mix(1.0, 0.55, gPuddle);`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = mix(mix(0.42, 0.62, side), 0.06, gPuddle); roughnessFactor = mix(roughnessFactor, mix(0.95, 0.25, gSandWet), sand);`)
      .replace('#include <opaque_fragment>', /* glsl */`
      vec4 rc = uReflM * vec4(vWp.x, 0.0, vWp.z, 1.0);
      vec2 ruv = rc.xy / rc.w + (vec2(vn(vWp.xz * 31.), vn(vWp.xz * 31. + 5.)) - 0.5) * 0.014 * (1. - gPuddle);
      vec3 V = normalize(cameraPosition - vWp);
      float smear = mix(0.035, 0.004, gPuddle);   // rough wet asphalt stretches lights towards the viewer
      vec3 refl = vec3(0.);
      for (int i = 0; i < 6; i++) refl += texture2D(uRefl, ruv + vec2(0., (float(i) - 1.5) * smear)).rgb;
      outgoingLight += refl / 6. * gMirror * mix(0.05, 1.0, pow(1. - max(V.y, 0.), 4.));
      #include <opaque_fragment>`);
  };
  return m;
}

function facadeMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = s => {
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSeed; varying vec3 vFace, vWp, vNw; varying vec2 vDim; varying float vSeed;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
      vWp = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; vNw = normal;   // buildings are never rotated
      vec3 sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)), op = position * sc;
      bool xf = abs(normal.x) > 0.5;
      vFace = abs(normal.y) > 0.5 ? vec3(op.xz, 2.0) : vec3(xf ? op.z + sc.z * 0.5 : op.x + sc.x * 0.5, op.y, 0.0);
      vDim = vec2(xf ? sc.z : sc.x, sc.y); vSeed = aSeed + (xf ? 3.0 : 0.0) + normal.x + normal.z * 2.0 + 2.5;`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vFace, vWp, vNw; varying vec2 vDim; varying float vSeed; float gGlass; vec3 gEmis;${NOISE}
      float band(float x, float a, float b, float w){ return smoothstep(a - w, a + w, x) * (1. - smoothstep(b - w, b + w, x)); }
      // Interior mapping: the view ray continues into a box room behind the glass (cell w x h, depth in metres), so a window
      // shows a lit ceiling, side walls and a back wall with shelves that shift with the camera instead of a flat glowing card.
      float room(vec2 f, vec2 cell, float depth, float seed, float shelves){
        vec3 V = normalize(vWp - cameraPosition), N = normalize(vNw), T = abs(N.x) > 0.5 ? vec3(0., 0., 1.) : vec3(1., 0., 0.);
        vec3 d = vec3(dot(V, T) / cell.x, V.y / cell.y, max(dot(V, -N), 0.05) / depth), o = vec3(f, 0.);
        vec3 t3 = (step(0., d) - o) / d; float t = min(min(t3.x, t3.y), t3.z); vec3 h = o + d * t;
        float k = t == t3.z ? 0.55 + 0.2 * vn(h.xy * vec2(3., 1.) + seed) : t == t3.y ? (d.y > 0. ? 0.9 : 0.18 + 0.1 * vn(h.xz * 4.)) : 0.32;
        k *= 1. - shelves * 0.5 * step(fract(h.y * 3.2), 0.12) * step(0.3, h.y);
        // furniture or a person against the back wall: a dark block on the lower half of some rooms
        k *= 1. - 0.75 * step(0.55, h21(vec2(floor(h.x * 3.), seed))) * step(h.y, 0.42) * step(0.6, h.z);
        return k * (1.15 - 0.5 * h.z) * (0.75 + 0.45 * exp(-pow(h.x - 0.5, 2.) * 8.));
      }`)
      .replace('#include <color_fragment>', /* glsl */`#include <color_fragment>
      gGlass = 0.; gEmis = vec3(0.);
      if (vFace.z > 1.5) diffuseColor.rgb = vec3(0.05, 0.05, 0.055) * (0.7 + 0.6 * vn(vFace.xy * 2.));
      else {
        // The seed arrives interpolated; unrounded, its last bits flicker per pixel and the hashes turn to static.
        float seed = floor(vSeed + 0.25), style = floor(h21(vec2(floor((seed + 0.5) / 7.), 1.7)) * 3.), u = vFace.x, v = vFace.y;
        float bayW = style < 1. ? 2.6 : style < 2. ? 3.6 : 1.8, bw = vDim.x / max(1., floor(vDim.x / bayW));
        bool shop = v < 4.2;
        float fu = u / bw, fv = (v - 4.2) / 3.3;
        if (shop) { bw = vDim.x / max(1., floor(vDim.x / 5.5)); fu = u / bw; fv = v / 4.2; }
        vec2 id = vec2(floor(fu), floor(fv)), f = vec2(fract(fu), fract(fv));
        float wu = fwidth(fu), wv = fwidth(fv), r = h21(id + seed), tone = h21(id * 1.7 + seed);
        vec3 wall = diffuseColor.rgb * (0.8 + 0.3 * vn(vFace.xy * vec2(0.4, 1.3) + seed));
        if (shop) {
          gGlass = band(f.x, 0.04, 0.96, wu) * band(f.y, 0.1, 0.72, wv) * band(fract(f.x * 4.), 0.025, 0.975, wu * 4.);
          float inside = room(f, vec2(bw, 4.2), 6., seed + id.x, 1.);
          gEmis = mix(vec3(1.0, 0.72, 0.42), vec3(0.55, 0.82, 1.0), step(0.75, tone)) * step(0.3, r) * inside * 0.6;
          wall = mix(wall * 0.35, wall * 0.75, step(0.78, f.y));
        } else if (v < vDim.y - 1.1) {
          vec2 lo = style > 1.5 ? vec2(0.04, 0.08) : vec2(style < 1. ? 0.2 : 0.1, 0.24), hi = style > 1.5 ? vec2(0.96, 0.9) : vec2(style < 1. ? 0.8 : 0.9, 0.8), g = (f - lo) / (hi - lo);
          gGlass = band(f.x, lo.x, hi.x, wu) * band(f.y, lo.y, hi.y, wv);
          gGlass *= 1. - max(band(g.x, 0.485, 0.515, wu / (hi.x - lo.x)) * step(style, 1.5), band(g.y, 0.69, 0.72, wv / (hi.y - lo.y)));   // mullion and transom
          // the box is flat, so depth is drawn: the head and one jamb of every opening lie in shadow, a sill catches light
          float recess = 1. - 0.65 * max(smoothstep(0.86, 1.0, g.y), smoothstep(0.1, 0.0, g.x));
          float blind = mix(1.0, 0.45, smoothstep(0.5, 0.56, g.y) * step(0.45, tone));
          gEmis = mix(vec3(1.0, 0.66, 0.36), vec3(0.7, 0.85, 1.0), step(0.82, tone)) * step(0.7, r) * (0.2 + 0.8 * h21(id * 2.1 + seed)) * blind * recess * room(f, vec2(bw, 3.3), 4., seed + id.x * 3. + id.y, 0.);
          wall *= 1. + 0.5 * band(f.y, lo.y - 0.06, lo.y, wv) * band(f.x, lo.x - 0.03, hi.x + 0.03, wu);
          wall *= 1. - 0.4 * band(f.y, 0.955, 1.0, wv);
        } else wall *= 0.7;
        // weathering: rain streaks run down from every sill, soot gathers at street level
        wall *= 1. - 0.22 * smoothstep(0.5, 0.85, vn(vec2(u * 1.7 + seed, v * 0.12))) * smoothstep(0.3, 0.7, vn(vec2(u * 0.4, v * 0.6 + seed)));
        wall *= mix(0.72, 1.0, smoothstep(0.0, 2.5, v));
        gEmis *= gGlass;
        diffuseColor.rgb = mix(wall, vec3(0.012, 0.016, 0.022), gGlass);
      }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.12, gGlass);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = mix(0.0, 0.92, gGlass * step(dot(gEmis, vec3(1.)), 0.01));')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = gEmis * 1.6;');
  };
  return m;
}

function textTexture(text, vertical) {
  const c = document.createElement('canvas'), n = text.length;
  c.width = vertical ? 96 : Math.max(128, n * 62 + 60); c.height = vertical ? n * 84 + 40 : 128;
  const x = c.getContext('2d');
  x.font = '900 82px "Arial Black", Impact, "Helvetica Neue", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  // outlined letters with a halo read as bent neon tube; filled ones read as a printed board
  x.shadowColor = '#fff'; x.shadowBlur = 20; x.strokeStyle = '#fff'; x.lineWidth = 6; x.lineJoin = 'round';
  for (let k = 0; k < 2; k++) {
    if (vertical) [...text].forEach((ch, i) => x.strokeText(ch, 48, 62 + i * 84, 80));
    else x.strokeText(text, c.width / 2, 68, c.width - 40);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return { tex: t, aspect: c.width / c.height };
}
function glowTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.42)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
function frondTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 256;
  const x = c.getContext('2d'); x.strokeStyle = '#fff'; x.lineCap = 'round';
  x.lineWidth = 5; x.beginPath(); x.moveTo(32, 256); x.lineTo(32, 6); x.stroke();
  x.lineWidth = 5.5;   // leaflets thick enough to touch: hair-thin ones turn to moire a street away
  for (let y = 250; y > 8; y -= 7) { const w = 30 * Math.sin(Math.PI * Math.pow((256 - y) / 256, 0.6)) + 2; x.beginPath(); x.moveTo(32 - w, y - 8 - w * 0.25); x.lineTo(32, y); x.lineTo(32 + w, y - 8 - w * 0.25); x.stroke(); }
  return new THREE.CanvasTexture(c);
}

function leafTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d'), r = mulberry(17); x.fillStyle = '#fff';
  for (let i = 0; i < 70; i++) { x.beginPath(); x.ellipse(10 + r() * 108, 10 + r() * 108, 3 + r() * 3, 8 + r() * 5, r() * 6.28, 0, 6.28); x.fill(); }
  return new THREE.CanvasTexture(c);
}
function fallTexture() {   // falling water as an alpha map: bright vertical streaks that world.update scrolls downwards
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), r = mulberry(23); x.fillStyle = '#222'; x.fillRect(0, 0, 64, 64);
  for (let i = 0; i < 44; i++) { const u = r() * 64, v = r() * 64, w = 1 + r() * 2, h = 8 + r() * 28; x.fillStyle = `rgba(255,255,255,${0.35 + r() * 0.65})`; x.fillRect(u, v, w, h); x.fillRect(u, v - 64, w, h); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(5, 1); return t;
}
/* A tree crown as a cloud of leaf cards rather than one solid blob. Each card's normal points away from the crown's centre,
   so the light wraps the crown like a sphere while the cut-out edges stay ragged against the sky. */
function canopyGeometry(rnd) {
  const cards = [], C = new THREE.Vector3(0, 4.3, 0), n = new THREE.Vector3();
  for (let i = 0; i < 70; i++) {
    const a = rnd() * 6.28, y = rnd() * 2 - 1, r = Math.cbrt(rnd()) * Math.sqrt(1 - y * y);
    const g = new THREE.PlaneGeometry(1.4, 1.4).rotateX(rnd() * 6.28).rotateY(rnd() * 6.28).translate(C.x + Math.cos(a) * r * 2.1, C.y + y * 1.6, C.z + Math.sin(a) * r * 2.1);
    const p = g.attributes.position, nm = g.attributes.normal;
    for (let k = 0; k < p.count; k++) { n.set(p.getX(k), p.getY(k), p.getZ(k)).sub(C).normalize(); nm.setXYZ(k, n.x, n.y, n.z); }
    cards.push(g);
  }
  return mergeGeometries(cards);
}

export function buildWorld(scene, map, U) {
  const rnd = mulberry(4242), M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = (x, y, z) => new THREE.Vector3(x, y, z), Y = V(0, 1, 0);
  const inst = (geo, mat, items, { shadow = true, layer = 0 } = {}) => {   // items: [{p, ry, s, color}]
    const m = new THREE.InstancedMesh(geo, mat, items.length);
    items.forEach((it, i) => { m.setMatrixAt(i, M4.compose(it.p, Q.setFromAxisAngle(Y, it.ry || 0), it.s || V(1, 1, 1))); it.color !== undefined && m.setColorAt(i, new THREE.Color(it.color)); });
    m.castShadow = shadow; m.receiveShadow = shadow; m.layers.set(layer); m.frustumCulled = false; scene.add(m); return m;
  };

  const ground = new THREE.Mesh(groundGeometry(), groundMaterial(U, map.park));
  ground.receiveShadow = true; ground.layers.set(1); scene.add(ground);

  const seaN = (() => {   // ripples as a tiling normal map
    const n = 128, c = document.createElement('canvas'); c.width = c.height = n;
    const x = c.getContext('2d'), img = x.createImageData(n, n), hgt = (i, j) => Math.sin(i * 0.196 + Math.sin(j * 0.147) * 2) + Math.sin(j * 0.245 + i * 0.098) * 0.7 + Math.sin((i + j) * 0.393) * 0.4;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = (j * n + i) * 4; img.data[k] = 128 + 60 * (hgt(i + 1, j) - hgt(i - 1, j)); img.data[k + 1] = 128 + 60 * (hgt(i, j + 1) - hgt(i, j - 1)); img.data[k + 2] = 255; img.data[k + 3] = 255; }
    x.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(60, 40); return t;
  })();
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(900, 500).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x06141c, roughness: 0.16, metalness: 0.2, normalMap: seaN, normalScale: new THREE.Vector2(0.5, 0.5) }));
  sea.position.set(0, -0.95, RAIL_Z + 258); sea.layers.set(1); scene.add(sea);

  // ---- buildings: one instanced box, the facade is drawn in the shader ----
  const WALLS = [0xcbb9a2, 0x6f9491, 0xb98686, 0x5c6066, 0xd4ccc0, 0x7d6a62, 0x4f5a66, 0x8499ad];   // coast pastels between the greys
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), tower = box.clone();
  tower.setAttribute('aSeed', new THREE.InstancedBufferAttribute(new Float32Array(map.buildings.map(b => (b.seed % 1000) * 7)), 1));
  inst(tower, facadeMaterial(), map.buildings.map(b => ({ p: V(b.x, 0, b.z), s: V(b.w, b.h, b.d), color: WALLS[b.seed % WALLS.length] })));
  // A box reads as a box until its outline breaks: a cornice and parapet on top, a ledge over the shops, and a roof
  // that is used (stair house, AC units, a water tank on legs). Real geometry, so it catches the sun and casts shadows.
  const stone = new THREE.MeshStandardMaterial({ color: 0x9a948a, roughness: 0.75 }), roofMetal = new THREE.MeshStandardMaterial({ color: 0x8a8d92, roughness: 0.45, metalness: 0.7 });
  const trim = (b, k) => new THREE.Color(WALLS[b.seed % WALLS.length]).multiplyScalar(k).getHex();
  inst(box, stone, map.buildings.flatMap(b => [
    { p: V(b.x, b.h - 0.9, b.z), s: V(b.w + 0.5, 0.35, b.d + 0.5), color: trim(b, 0.75) },
    ...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([nx, nz]) => ({ p: V(b.x + nx * (b.w / 2 - 0.05), b.h - 0.55, b.z + nz * (b.d / 2 - 0.05)),
      s: V(nx ? 0.35 : b.w + 0.25, 1.55, nz ? 0.35 : b.d + 0.25), color: trim(b, 0.6) })),
    { p: V(b.x, 4.2, b.z), s: V(b.w + 0.7, 0.22, b.d + 0.7), color: 0x2b2a2c }]));
  const roofBits = [], acUnits = [], tanks = [];
  for (const b of map.buildings) {
    const at = (fx, fz) => V(b.x + fx * b.w * 0.35, b.h, b.z + fz * b.d * 0.35);
    roofBits.push({ p: at(rnd() - 0.5, rnd() - 0.5), s: V(3 + rnd() * 1.5, 2.6, 2.5 + rnd()) });
    for (let k = 0; k < 2 + Math.floor(rnd() * 4); k++) acUnits.push({ p: at(rnd() * 2 - 1, rnd() * 2 - 1), ry: rnd() < 0.5 ? 0 : Math.PI / 2, s: V(1.3, 0.9, 0.9) });
    if (b.h > 18 && rnd() < 0.6) tanks.push({ p: at(rnd() * 2 - 1, rnd() * 2 - 1), s: V(1, 0.9 + rnd() * 0.4, 1) });
  }
  inst(box, new THREE.MeshStandardMaterial({ color: 0x3a3b3f, roughness: 0.8 }), roofBits);
  inst(box, roofMetal, acUnits);
  const tank = mergeGeometries([new THREE.CylinderGeometry(1.3, 1.3, 2.6, 14).translate(0, 3.2, 0), new THREE.ConeGeometry(1.4, 0.7, 14).translate(0, 4.85, 0),
    ...[[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, c]) => new THREE.BoxGeometry(0.12, 1.9, 0.12).translate(a * 0.8, 0.95, c * 0.8))]);
  inst(tank, new THREE.MeshStandardMaterial({ color: 0x5b4434, roughness: 0.85 }), tanks);

  // ---- neon: a sign on every facade that looks onto a road, a soft pool of its colour on the pavement ----
  const glow = glowTexture(), pools = [];
  const sign = (text, color, x, y, z, ry, height, vertical) => {
    const { tex, aspect } = textTexture(text, vertical), h = vertical ? height * text.length * 0.8 : height, w = h * aspect;
    const board = new THREE.Mesh(new THREE.BoxGeometry(w + 0.3, h + 0.2, 0.12), new THREE.MeshStandardMaterial({ color: 0x08080a, roughness: 0.4 }));
    const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, color: new THREE.Color(color).multiplyScalar(3.6), side: THREE.DoubleSide }));
    face.position.z = 0.075; const back = face.clone(); back.position.z = -0.075; back.scale.x = -1;
    const g = new THREE.Group(); g.add(board, face); vertical && g.add(back);
    g.position.set(x, y, z); g.rotation.y = ry; scene.add(g);
    return w;
  };
  let nameAt = 0;
  for (const b of map.buildings) for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const half = nx ? b.w / 2 : b.d / 2, width = nx ? b.d : b.w, fx = b.x + nx * half, fz = b.z + nz * half;
    if (roadDist(fx + nx * 5, fz + nz * 5) > 1.5 || width < 9) continue;
    const place = PLACES.find(p => Math.abs((p.x - fx) * nx + (p.z - fz) * nz) < 4 && Math.abs((p.x - fx) * nz + (p.z - fz) * nx) < width / 2);
    if (!place && rnd() < 0.08) continue;
    const color = NEON[Math.floor(rnd() * NEON.length)], ry = Math.atan2(nx, nz), along = place ? (place.x - fx) * nz + (place.z - fz) * nx : (rnd() - 0.5) * (width - 9);
    const sx = fx + nz * along + nx * 0.1, sz = fz + nx * along + nz * 0.1;
    const w = sign(place ? place.label.toUpperCase() : NAMES[nameAt++ % NAMES.length], color, sx, 5.3, sz, ry, place ? 1.9 : 1.5);
    pools.push({ p: V(sx + nx * 2.4, groundH(sx + nx * 2.4, sz + nz * 2.4) + 0.03, sz + nz * 2.4), s: V(nx ? 9 : w + 6, 1, nx ? w + 6 : 9), color: new THREE.Color(color).multiplyScalar(0.7) });
    if (b.h > 22 && rnd() < 0.7) sign(NAMES[nameAt++ % NAMES.length], NEON[Math.floor(rnd() * NEON.length)], fx + nz * (width / 2 - 1.5) + nx * 0.7, 12, fz + nx * (width / 2 - 1.5) + nz * 0.7, ry + Math.PI / 2, 1.3, true);
  }

  // ---- street lamps ----
  const metal = new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.45, metalness: 0.8 });
  const lampAt = map.lamps.map(l => ({ ...l, src: l, bx: l.x + Math.sin(l.h) * 1.7, bz: l.z + Math.cos(l.h) * 1.7 }));
  const lampParts = [   // pole, arm, bulb: hidden for a lamp the sim has knocked over, its pole then lives on as debris
    inst(new THREE.CylinderGeometry(0.06, 0.1, 5.4, 8).translate(0, 2.7, 0), metal, lampAt.map(l => ({ p: V(l.x, CURB, l.z) }))),
    inst(new THREE.BoxGeometry(0.09, 0.07, 1.9).translate(0, 5.5, 0.85), metal, lampAt.map(l => ({ p: V(l.x, CURB, l.z), ry: l.h }))),
    inst(new THREE.BoxGeometry(0.3, 0.05, 0.6), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffc98a).multiplyScalar(6) }), lampAt.map(l => ({ p: V(l.bx, CURB + 5.44, l.bz), ry: l.h })), { shadow: false })];
  const poolBase = pools.length;
  for (const l of lampAt) pools.push({ p: V(l.bx, groundH(l.bx, l.bz) + 0.03, l.bz), s: V(13, 1, 13), color: new THREE.Color(0xffb46a).multiplyScalar(0.42) });
  const poolMesh = inst(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: glow, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }), pools, { shadow: false, layer: 1 });

  // ---- palms ----
  const trunk = new THREE.CylinderGeometry(0.13, 0.2, 6.2, 8, 8).translate(0, 3.1, 0), tp = trunk.attributes.position;
  for (let i = 0; i < tp.count; i++) tp.setX(i, tp.getX(i) + 0.035 * tp.getY(i) ** 2 * 0.5);
  trunk.computeVertexNormals();
  const fronds = [];
  for (let k = 0; k < 13; k++) {
    const g = new THREE.PlaneGeometry(1.1, 3.4, 2, 7).translate(0, 1.7, 0), p = g.attributes.position, droop = 0.55 + (k % 3) * 0.3;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i), x = p.getX(i); p.setXYZ(i, x, y * Math.cos(droop * y / 3.4 * 1.5) * 0.9 - Math.abs(x) * 0.5, y * Math.sin(droop * y / 3.4 * 1.5) + 0.2); }
    fronds.push(g.rotateX(0.25).rotateY(k * 2.4).translate(0.6, 6.15, 0));
  }
  const crown = mergeGeometries(fronds); crown.computeVertexNormals();
  const palms = map.palms.map(p => ({ p: V(p.x, CURB, p.z), ry: p.h, s: V(1, 0.9 + rnd() * 0.3, 1) }));
  inst(trunk, new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 0.95 }), palms);
  inst(crown, new THREE.MeshStandardMaterial({ color: 0x2f4a1f, roughness: 0.6, alphaMap: frondTexture(), alphaTest: 0.5, side: THREE.DoubleSide }), palms);

  // ---- park trees and the plaza fountain ----
  const bark = new THREE.CylinderGeometry(0.12, 0.2, 3.2, 7).translate(0, 1.6, 0), leaf = canopyGeometry(rnd);
  inst(bark, new THREE.MeshStandardMaterial({ color: 0x3b2d22, roughness: 0.95 }), map.trees.map(t => ({ p: V(t.x, CURB, t.z), s: V(t.s, t.s, t.s) })));
  inst(leaf, new THREE.MeshStandardMaterial({ color: 0x1f4a2a, roughness: 0.8, alphaMap: leafTexture(), alphaTest: 0.5, side: THREE.DoubleSide }), map.trees.map(t => ({ p: V(t.x, CURB, t.z), ry: t.h, s: V(t.s, t.s * 0.9, t.s), color: 0x1f4a2a + (Math.floor(t.h * 40) << 8) })));
  /* A fountain, not a drum: stone basin with a rim, a bowl on a column, a jet, and a sheet of water falling from the
     bowl's edge into the pool. The collider in sim.js stays the basin's box. */
  const fo = map.fountain, at = [{ p: V(fo.x, CURB, fo.z) }];
  const pool = new THREE.MeshStandardMaterial({ color: 0x2f7f96, roughness: 0.08, metalness: 0.2, emissive: 0x0b3442 }), fallN = fallTexture();
  const spray = new THREE.MeshBasicMaterial({ color: 0xd8f4ff, transparent: true, opacity: 0.55, alphaMap: fallN, side: THREE.DoubleSide, depthWrite: false });
  inst(new THREE.CylinderGeometry(fo.r, fo.r + 0.12, 0.6, 32).translate(0, 0.3, 0), stone, at);
  inst(new THREE.TorusGeometry(fo.r - 0.14, 0.16, 8, 40).rotateX(Math.PI / 2).translate(0, 0.62, 0), stone, at);
  inst(new THREE.CylinderGeometry(0.2, 0.34, 1.5, 12).translate(0, 1.35, 0), stone, at);
  inst(new THREE.CylinderGeometry(1.05, 0.3, 0.32, 24).translate(0, 2.26, 0), stone, at);
  inst(new THREE.CircleGeometry(fo.r - 0.2, 32).rotateX(-Math.PI / 2).translate(0, 0.64, 0), pool, at, { shadow: false });
  inst(new THREE.CircleGeometry(0.97, 24).rotateX(-Math.PI / 2).translate(0, 2.43, 0), pool, at, { shadow: false });
  inst(new THREE.CylinderGeometry(1.02, 1.3, 1.8, 24, 1, true).translate(0, 1.54, 0), spray, at, { shadow: false });
  inst(new THREE.CylinderGeometry(0.05, 0.13, 1, 8, 1, true).translate(0, 2.93, 0), spray, at, { shadow: false });

  // ---- promenade rail, pier and its wheel ----
  const posts = []; for (let x = -EDGE_X; x <= EDGE_X; x += 2.4) if (x < PIER.x0 || x > PIER.x1) posts.push({ p: V(x, CURB, RAIL_Z) });
  posts.push({ p: V(PIER.x0, CURB, RAIL_Z) }, { p: V(PIER.x1, CURB, RAIL_Z) });   // the rail opens onto the pier
  inst(new THREE.BoxGeometry(0.08, 1.1, 0.08).translate(0, 0.55, 0), metal, posts);
  inst(new THREE.BoxGeometry(1, 0.07, 0.12), metal, [[-EDGE_X, PIER.x0], [PIER.x1, EDGE_X]].flatMap(([a, b]) => [1.1, 0.55].map(y => ({ p: V((a + b) / 2, CURB + y, RAIL_Z), s: V(b - a, 1, 1) }))));
  const pier = PLACES.find(p => p.name === 'pier'), wood = new THREE.MeshStandardMaterial({ color: 0x3a2c22, roughness: 0.8 });
  inst(new THREE.BoxGeometry(10, 0.4, 44), wood, [{ p: V(pier.x, 0.05, RAIL_Z + 22.3) }]);
  const legs = []; for (let z = 4; z < 44; z += 6) for (const s of [-4.5, 4.5]) legs.push({ p: V(pier.x + s, -1.2, RAIL_Z + z) });
  inst(new THREE.CylinderGeometry(0.2, 0.2, 2.4, 8), wood, legs);
  const wheel = new THREE.Group(), R = 13, tube = c => new THREE.MeshBasicMaterial({ color: new THREE.Color(c).multiplyScalar(3.5) });
  wheel.add(new THREE.Mesh(new THREE.TorusGeometry(R, 0.14, 8, 72), tube(0xff2d95)), new THREE.Mesh(new THREE.TorusGeometry(R * 0.55, 0.08, 6, 48), tube(0x22e6ff)));
  for (let k = 0; k < 12; k++) {
    const a = k * Math.PI / 6, spoke = new THREE.Mesh(new THREE.BoxGeometry(0.09, R, 0.09), tube(k % 2 ? 0x9d5cff : 0xffb020));
    spoke.position.set(Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0); spoke.rotation.z = a - Math.PI / 2; wheel.add(spoke);
    const cab = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.2, 1.0), metal); cab.position.set(Math.cos(a) * R, Math.sin(a) * R - 0.9, 0); wheel.add(cab);
  }
  wheel.position.set(pier.x, R + 2.6, RAIL_Z + 34); wheel.rotation.y = 0.5; scene.add(wheel);
  for (const s of [-1, 1]) inst(new THREE.BoxGeometry(0.35, R + 2.6, 0.35).translate(0, (R + 2.6) / 2, 0), metal, [{ p: V(pier.x + s * 1.4, 0.2, RAIL_Z + 34 - s * 0.8) }]);
  sign('PIER', 0x22e6ff, pier.x, 5.6, RAIL_Z + 1.2, Math.PI, 1.8);
  for (const s of [-1, 1]) inst(new THREE.BoxGeometry(0.25, 6.6, 0.25).translate(0, 3.3, 0), metal, [{ p: V(pier.x + s * 4.2, CURB, RAIL_Z + 1.2) }]);

  // ---- the park's dance floor (sim.js DANCE): 8 x 8 lit tiles on a steel plinth, the pattern steps twice a second ----
  const N = 2 * DANCE.r, tiles = new THREE.InstancedMesh(new THREE.BoxGeometry(0.94, 0.06, 0.94), new THREE.MeshBasicMaterial(), N * N), tm = new THREE.Matrix4();
  for (let k = 0; k < N * N; k++) { tiles.setMatrixAt(k, tm.makeTranslation(DANCE.x - DANCE.r + 0.5 + k % N, CURB + 0.06, DANCE.z - DANCE.r + 0.5 + Math.floor(k / N))); tiles.setColorAt(k, new THREE.Color()); }
  scene.add(tiles);
  inst(new THREE.BoxGeometry(N + 0.4, 0.05, N + 0.4), metal, [{ p: V(DANCE.x, CURB + 0.01, DANCE.z) }]);
  const disco = [0xff2d95, 0x22e6ff, 0x9d5cff, 0xffb020].map(c => new THREE.Color(c).multiplyScalar(2.5)), unlit = new THREE.Color(0x15121c);
  let beat = -1;

  const gone = new THREE.Matrix4().makeScale(0, 0, 0), out = new Set();
  return { lamps: lampAt, glow, update(t) {
    lampAt.forEach((l, i) => { if (!l.src.dead || out.has(i)) return; out.add(i); for (const m of [...lampParts, poolMesh]) { m.setMatrixAt(m === poolMesh ? poolBase + i : i, gone); m.instanceMatrix.needsUpdate = true; } });
    if (Math.floor(t * 2) !== beat) { beat = Math.floor(t * 2); for (let k = 0; k < N * N; k++) { const i = k % N, j = Math.floor(k / N); tiles.setColorAt(k, (i + j + beat) % 3 ? unlit : disco[(i ^ j ^ beat) & 3]); } tiles.instanceColor.needsUpdate = true; }
    wheel.rotation.z = t * 0.12; seaN.offset.set(t * 0.012, t * 0.02); fallN.offset.y = t * 0.9; } };
}
