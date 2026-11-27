/* Renderer: sky and light, the wet-road mirror pass, post-processing, particles, the chase camera.
   Decision: three.js on WebGL2 rather than WebGPU, because every pass needed here (GTAO, bloom, MSAA targets)
   is proven on WebGL2 on any laptop and the physics is already Rust (Rapier wasm); see README "Stack". */
import * as THREE from 'three';
import { RGBELoader } from './vendor/addons/RGBELoader.js';
import { EffectComposer } from './vendor/addons/postprocessing/EffectComposer.js';
import { RenderPass } from './vendor/addons/postprocessing/RenderPass.js';
import { ShaderPass } from './vendor/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from './vendor/addons/postprocessing/UnrealBloomPass.js';
import { GTAOPass } from './vendor/addons/postprocessing/GTAOPass.js';
import { OutputPass } from './vendor/addons/postprocessing/OutputPass.js';
import { mergeGeometries } from './vendor/addons/BufferGeometryUtils.js';
import { buildWorld } from './world.js';
import { CURB, groundH, ROAD_HW } from './sim.js';
import { createActors } from './actors.js';
import { toyViews } from './toysview.js';
import { specialViews } from './specialsview.js';

export const QUALITY = {   // scale = cap on device pixel ratio, mirror = wet-road pass size relative to the frame
  low: { scale: 0.75, shadow: 0, mirror: 0, ao: false, msaa: 0 },
  medium: { scale: 1, shadow: 1024, mirror: 0.4, ao: false, msaa: 2 },
  high: { scale: 1.25, shadow: 2048, mirror: 0.5, ao: true, msaa: 4 },
  ultra: { scale: 2, shadow: 4096, mirror: 0.75, ao: true, msaa: 4 },
};
const SUN = new THREE.Vector3(-0.45, 0.2, 0.87).normalize();   // low over the sea, south-west
const SKY_TURN = -1.385;                                       // turns the HDRI so its sun sits on SUN
const SKY_CAP = 2.2;                                          // sky radiance ceiling (scene units before backgroundIntensity)

const Grade = {
  uniforms: { tDiffuse: { value: null }, uTime: { value: 0 } },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: /* glsl */`uniform sampler2D tDiffuse; uniform float uTime; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main(){
      vec2 d = vUv - 0.5; float r2 = dot(d, d);
      vec3 c = vec3(texture2D(tDiffuse, vUv - d * r2 * 0.004).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + d * r2 * 0.004).b);
      c *= 1.0 - 0.75 * r2;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, 1.1) * mix(vec3(0.9, 1.0, 1.12), vec3(1.07, 1.0, 0.93), smoothstep(0.0, 0.7, l));
      c += (h(vUv * 911. + uTime) - 0.5) * 0.02 * (0.3 + l);
      gl_FragColor = vec4(max(c, 0.0), 1.0);
    }`,
};

function particles(scene, n, additive) {
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 4), size = new Float32Array(n), P = Array.from({ length: n }, () => ({ life: 0 }));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('aColor', new THREE.BufferAttribute(col, 4)); g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
  const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending, uniforms: { uScale: { value: 600 } },
    vertexShader: 'attribute vec4 aColor; attribute float aSize; uniform float uScale; varying vec4 vC; void main(){ vC = aColor; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = aSize * uScale / -mv.z; gl_Position = projectionMatrix * mv; }',
    fragmentShader: 'varying vec4 vC; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(vC.rgb, vC.a * smoothstep(1.0, 0.2, d)); }' });
  const pts = new THREE.Points(g, m); pts.frustumCulled = false; scene.add(pts);
  let next = 0;
  return {
    material: m,
    emit(o) { Object.assign(P[next], { grav: 0, grow: 0, drag: 0, ...o, age: 0 }); next = (next + 1) % n; },
    update(dt) {
      P.forEach((p, i) => {
        if (p.life <= 0) { size[i] = 0; return; }
        p.age += dt; if (p.age >= p.life) { p.life = 0; size[i] = 0; return; }
        const k = 1 - p.drag * dt; p.vx *= k; p.vz *= k; p.vy = p.vy * k - p.grav * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.y < 0.03 && p.grav) { p.y = 0.03; p.vy *= -0.35; }
        pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
        const f = p.age / p.life; size[i] = p.size + p.grow * p.age;
        col[i * 4] = p.r; col[i * 4 + 1] = p.g; col[i * 4 + 2] = p.b; col[i * 4 + 3] = p.a * (1 - f) * Math.min(1, f * 8);
      });
      for (const a of Object.values(g.attributes)) a.needsUpdate = true;
    },
  };
}

export async function createGfx(canvas, sim) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(58, 1, 0.3, 900), mirrorCam = new THREE.PerspectiveCamera();
  camera.layers.enable(1);
  const sky = await new RGBELoader().loadAsync('sky.hdr');
  sky.mapping = THREE.EquirectangularReflectionMapping;
  // The sky round the sun is far brighter than anything else: uncapped, bloom turns the whole view white when the camera
  // faces the sea. Scaled per pixel, not clipped per channel, so the capped sky keeps its sunset colour.
  for (let px = sky.image.data, H = THREE.DataUtils, i = 0; i < px.length; i += 4) {
    const r = H.fromHalfFloat(px[i]), g = H.fromHalfFloat(px[i + 1]), b = H.fromHalfFloat(px[i + 2]), k = SKY_CAP / Math.max(r, g, b);
    if (k < 1) { px[i] = H.toHalfFloat(r * k); px[i + 1] = H.toHalfFloat(g * k); px[i + 2] = H.toHalfFloat(b * k); }
  }
  scene.background = sky; scene.environment = sky;
  scene.backgroundRotation.y = scene.environmentRotation.y = SKY_TURN;
  // Dusk rather than full sunset light: the sky stays bright enough to read shapes, the neon and windows carry the street.
  scene.backgroundIntensity = 0.5; scene.environmentIntensity = 0.42;
  scene.fog = new THREE.FogExp2(0x3b2c44, 0.0036);
  const sun = new THREE.DirectionalLight(0xff9a5c, 2.0);
  sun.shadow.camera.left = sun.shadow.camera.bottom = -60; sun.shadow.camera.right = sun.shadow.camera.top = 60; sun.shadow.camera.near = 1; sun.shadow.camera.far = 400;
  sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.05;
  scene.add(sun, sun.target);
  const lampLights = [0, 1, 2, 3].map(() => { const l = new THREE.PointLight(0xffb46a, 90, 24, 2); scene.add(l); return l; });

  const U = { refl: { value: null }, reflM: { value: new THREE.Matrix4() }, wet: { value: 1 } };
  const world = buildWorld(scene, sim.map, U), actors = await createActors(scene, sim, world.glow), specials = specialViews(scene, sim, actors.handOf);
  const sparks = particles(scene, 500, true), smoke = particles(scene, 500, false), toys = toyViews(scene, sim, sparks, smoke);
  const debris = Array.from({ length: 12 }, () => {   // torn-off car parts, drawn only: they never block anything
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshPhysicalMaterial({ metalness: 0.6, roughness: 0.35, clearcoat: 1 }));
    m.castShadow = true; m.visible = false; m.age = 0; m.v = new THREE.Vector3(); m.w = new THREE.Vector3(); scene.add(m); return m;
  });

  let Q, name, composer, grade, mirror = null, time = 0, camH = sim.player.h, orbit = 0, free = 0, shake = 0, photo = false, kick = 0, lastSp = 0;
  const size = new THREE.Vector2(), focus = new THREE.Vector3(sim.player.x, 1, sim.player.z), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3();
  // Fuel barrels and grenades in flight: a handful of plain meshes, kept beside the explosion that ends them.
  const barrelGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.9, 16), barrelMat = new THREE.MeshStandardMaterial({ color: 0xd2281e, roughness: 0.4, metalness: 0.65 });
  const barrels = sim.barrels.map(() => { const m = new THREE.Mesh(barrelGeo, barrelMat); m.castShadow = true; scene.add(m); return m; });
  const bombGeo = new THREE.SphereGeometry(0.08, 10, 8), bombMat = new THREE.MeshStandardMaterial({ color: 0x2c3a22, roughness: 0.6, emissive: 0xff3010, emissiveIntensity: 0.6 });
  const bombs = Array.from({ length: 10 }, () => { const m = new THREE.Mesh(bombGeo, bombMat); scene.add(m); return m; });
  // Where a bomb let go now would land: a ring on the ground under the heli, from its velocity and free fall.
  const mark = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.3, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff4020, transparent: true, opacity: 0.75, depthWrite: false }));
  mark.visible = false; scene.add(mark);
  /* The police the player can see coming: a helicopter with a searchlight on its light point, spike strips, and a
     red-blue flash over the nearest police car on duty (one light, so a chase costs one light, not one per car). */
  const dark = new THREE.MeshStandardMaterial({ color: 0x1c2330, roughness: 0.5, metalness: 0.4 }), spikeMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ad, roughness: 0.4, metalness: 0.8 });
  const helis = sim.helis.map(() => {
    const g = new THREE.Group(), rotor = new THREE.Mesh(new THREE.BoxGeometry(9, 0.05, 0.3), dark);
    g.add(new THREE.Mesh(new THREE.CapsuleGeometry(0.9, 2.4, 4, 10).rotateX(Math.PI / 2), dark), new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.4, 4).translate(0, 0.2, -3.2), dark));
    rotor.position.y = 1.15; g.add(rotor);
    const light = new THREE.SpotLight(0xe8f0ff, 9000, 70, 0.2, 0.5, 1.6); g.add(light); scene.add(light.target, g); g.visible = false;
    return { g, rotor, light };
  });
  const spikes = Array.from({ length: 4 }, () => { const m = new THREE.Mesh(new THREE.BoxGeometry(ROAD_HW * 2 * 0.85, 0.06, 0.5), spikeMat); m.visible = false; scene.add(m); return m; });
  const siren = new THREE.PointLight(0xff2030, 0, 18, 2); scene.add(siren);
  // Breakables: a mesh per prop that still stands, a fixed pool for debris, a water column per hydrant. The sim owns all state.
  const wood = new THREE.MeshStandardMaterial({ color: 0x5a4029, roughness: 0.9 }), glassMat = new THREE.MeshStandardMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.9, side: THREE.DoubleSide, depthWrite: false });
  const hydrantMat = new THREE.MeshStandardMaterial({ color: 0xc8281e, roughness: 0.5, metalness: 0.4 }), poleMat = new THREE.MeshStandardMaterial({ color: 0x1c1d20, roughness: 0.45, metalness: 0.8 });
  const jetMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x9fe8ff).multiplyScalar(1.6), transparent: true, opacity: 0.35, depthWrite: false });
  const PROP = { glass: [new THREE.PlaneGeometry(1, 1), glassMat], crate: [new THREE.BoxGeometry(0.9, 0.9, 0.9), wood], fence: [new THREE.BoxGeometry(4, 1.1, 0.12), wood], hydrant: [new THREE.CylinderGeometry(0.2, 0.25, 0.8, 10).translate(0, 0.4, 0), hydrantMat],
    bench: [mergeGeometries([new THREE.BoxGeometry(1.8, 0.06, 0.46).translate(0, 0.45, 0), new THREE.BoxGeometry(1.8, 0.36, 0.05).translate(0, 0.72, -0.24).rotateX(-0.12),
      ...[-0.8, 0.8].map(x => new THREE.BoxGeometry(0.06, 0.45, 0.46).translate(x, 0.22, 0))]), wood] };
  const propViews = sim.props.filter(p => PROP[p.kind]).map(p => {
    const m = new THREE.Mesh(...PROP[p.kind]); m.castShadow = p.kind !== 'glass' && p.kind !== 'fence';
    if (p.kind === 'glass') { m.scale.set(p.w, p.h, 1); m.position.set(p.x, 1.7, p.z); }
    else if (p.kind !== 'crate') m.position.set(p.x, CURB + (p.kind === 'fence' ? 0.55 : 0), p.z);
    m.rotation.y = Math.atan2(-(p.tz || 0), p.tx || 1); scene.add(m);
    const jet = p.kind === 'hydrant' ? new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.4, 4.5, 10, 1, true).translate(0, 2.4, 0), jetMat) : null;
    jet && (jet.position.set(p.x, CURB, p.z), jet.visible = false, scene.add(jet));
    return { p, m, jet };
  });
  const debrisMat = { shard: glassMat, plank: wood, pole: poleMat }, debrisMesh = Array.from({ length: 64 }, () => { const m = new THREE.Mesh(PROP.crate[0], wood); m.visible = false; m.castShadow = true; scene.add(m); return m; });
  function propViewsStep() {
    for (const { p, m, jet } of propViews) {
      m.visible = !p.gone;
      if (p.kind === 'crate' && !p.gone) { m.position.copy(p.body.translation()); m.quaternion.copy(p.body.rotation()); }
      if (jet) { jet.visible = p.jet > 0; jet.scale.set(1 + Math.random() * 0.25, Math.min(1, p.jet * 2) * (0.85 + Math.random() * 0.3), 1 + Math.random() * 0.25); }
    }
    debrisMesh.forEach((m, i) => {
      const d = sim.debris[i]; m.visible = !!d;
      if (d) { m.material = debrisMat[d.kind]; m.scale.set(d.hx * 2, d.hy * 2, d.hz * 2); m.position.copy(d.body.translation()); m.quaternion.copy(d.body.rotation()); }
    });
  }
  const flash = new THREE.PointLight(0xff9a3c, 0, 70, 1.6); scene.add(flash);
  const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);

  function setQuality(q) {
    name = q; Q = QUALITY[q];
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, Q.scale));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    renderer.getDrawingBufferSize(size);
    camera.aspect = size.x / size.y; camera.updateProjectionMatrix();
    renderer.shadowMap.enabled = Q.shadow > 0; sun.castShadow = Q.shadow > 0;
    if (Q.shadow) { sun.shadow.map?.dispose(); sun.shadow.map = null; sun.shadow.mapSize.set(Q.shadow, Q.shadow); }
    mirror?.dispose(); mirror = Q.mirror ? new THREE.WebGLRenderTarget(size.x * Q.mirror, size.y * Q.mirror, { type: THREE.HalfFloatType }) : null;
    U.refl.value = mirror ? mirror.texture : null; U.wet.value = mirror ? 1 : 0.35;
    composer?.dispose();
    composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: Q.msaa }));
    composer.addPass(new RenderPass(scene, camera));
    if (Q.ao) { const ao = new GTAOPass(scene, camera, size.x, size.y); ao.blendIntensity = 0.85; ao.updateGtaoMaterial({ radius: 0.7, distanceExponent: 1.5, thickness: 1.2, scale: 1.1, samples: 12 }); composer.addPass(ao); }
    composer.addPass(new UnrealBloomPass(size.clone(), 0.34, 0.5, 1.15));
    composer.addPass(grade = new ShaderPass(Grade));
    composer.addPass(new OutputPass());
    composer.setSize(canvas.clientWidth, canvas.clientHeight);   // passes are sized here, in device pixels
    scene.traverse(o => { if (o.material) for (const m of [].concat(o.material)) m.needsUpdate = true; });
    sparks.material.uniforms.uScale.value = smoke.material.uniforms.uScale.value = size.y * 0.9;
  }

  const inBuilding = (x, z) => sim.map.buildings.some(b => Math.abs(x - b.x) < b.w / 2 + 0.4 && Math.abs(z - b.z) < b.d / 2 + 0.4);
  function moveCamera(dt) {
    if (photo) return;
    const P = sim.player, car = P.state === 'driving' ? P.car : null, human = sim.mode === 'human';
    const want = car ? car.h : P.h, turn = Math.atan2(Math.sin(want - camH), Math.cos(want - camH));
    free = Math.max(0, free - dt);
    if (car || !human) camH += turn * Math.min(1, dt * (car ? 2.4 : 0.6));   // slow on foot: the controller model's stick is in camera space and its answers are about a second old else if (!free) camH += turn * Math.min(1, dt * 0.8);
    if (car || !human) orbit *= Math.max(0, 1 - dt * (free ? 0 : 1.5));
    // In a car the camera trails on a spring: it swings late into a turn (a slide shows as the car turning across the
    // view), falls back and widens with speed, and kicks the field of view out further while the car is gaining speed.
    const h = camH + orbit, sp = car ? Math.abs(car.speed) : 0, dist = car ? (car.kind === 'heli' ? 13 : car.kind === 'bike' ? 5.2 : 6.6) + sp * 0.1 : 4.6, up = car ? (car.kind === 'heli' ? 4.5 : 2.4 + sp * 0.015) : 2.1, t = P.rag ? P.rag[0].translation() : P;
    kick += ((dt > 0 ? Math.max(0, (sp - lastSp) / dt) : 0) - kick) * Math.min(1, dt * 3); lastSp = sp;
    focus.lerp(v1.set(t.x, (P.rag ? t.y : P.y) + (car ? 1.0 : 1.5), t.z), Math.min(1, dt * 12));
    let d = dist; while (d > 1.6 && inBuilding(focus.x - Math.sin(h) * d, focus.z - Math.cos(h) * d)) d -= 0.4;
    v2.set(focus.x - Math.sin(h) * d, focus.y + up * (0.5 + 0.5 * d / dist), focus.z - Math.cos(h) * d);
    camera.position.lerp(v2, Math.min(1, dt * (car ? 4.5 : 9)));
    shake = Math.max(0, shake - dt * 2.5);
    camera.position.x += (Math.random() - 0.5) * shake * 0.25; camera.position.y += (Math.random() - 0.5) * shake * 0.2;
    camera.fov = 58 + Math.min(16, sp * 0.4) + Math.min(7, kick * 0.9); camera.updateProjectionMatrix();
    camera.lookAt(focus.x + Math.sin(h) * 3, focus.y + 0.2, focus.z + Math.cos(h) * 3);
  }

  function effects(dt) {
    for (const e of sim.events) {
      if (e.type === 'impact') {
        const n = Math.min(40, 6 + e.sev * 5);
        for (let i = 0; i < n; i++) sparks.emit({ x: e.x, y: e.y + 0.1, z: e.z, vx: (Math.random() - 0.5) * 9 + e.car.vx * 0.4, vy: 1 + Math.random() * 5, vz: (Math.random() - 0.5) * 9 + e.car.vz * 0.4, life: 0.35 + Math.random() * 0.6, size: 0.05 + Math.random() * 0.05, r: 9, g: 4.2, b: 1.1, a: 1, grav: 12 });
        for (let i = 0; i < 4; i++) smoke.emit({ x: e.x, y: e.y + 0.2, z: e.z, vx: (Math.random() - 0.5) * 2, vy: 0.8 + Math.random(), vz: (Math.random() - 0.5) * 2, life: 1.4, size: 0.5, grow: 1.4, r: 0.5, g: 0.48, b: 0.46, a: 0.3, drag: 1 });
        if (e.car === sim.player.car) shake = Math.min(1.8, shake + e.sev * 0.18);
        else shake = Math.min(1, shake + e.sev * 2 / (8 + Math.hypot(e.x - sim.player.x, e.z - sim.player.z)));
      } else if (e.type === 'part') {   // a bumper or a door in the car's paint, tumbling off and bouncing down the road
        const d = debris.find(m => !m.visible) || debris.reduce((a, b) => (a.age > b.age ? a : b));
        d.material.color.set(e.car.color); d.scale.set(...(e.part === 'door' ? [0.08, 0.9, 1.1] : [1.7, 0.35, 0.12]));
        d.position.set(e.x, e.y, e.z); d.visible = true; d.age = 0;
        d.v.set(e.vx + (Math.random() - 0.5) * 4, 3 + Math.random() * 3, e.vz + (Math.random() - 0.5) * 4); d.w.set(Math.random() * 12 - 6, Math.random() * 12 - 6, Math.random() * 12 - 6);
      } else if (e.type === 'hit') {
        for (let i = 0; i < 7; i++) sparks.emit({ x: e.x, y: e.y, z: e.z, vx: (Math.random() - 0.5) * 4, vy: Math.random() * 3, vz: (Math.random() - 0.5) * 4, life: 0.22, size: e.kick ? 0.11 : 0.08, r: 6, g: 5.4, b: 4, a: 1, grav: 6 });
        shake = Math.min(1, shake + 0.25);
      } else if (e.type === 'shot') {   // muzzle flash, a tracer of short-lived sparks along the line, sparks where it lands
        for (let i = 0; i < 5; i++) sparks.emit({ x: e.fx, y: e.fy, z: e.fz, vx: (Math.random() - 0.5) * 3, vy: Math.random() * 2, vz: (Math.random() - 0.5) * 3, life: 0.07, size: 0.16, r: 12, g: 9, b: 4, a: 1, grav: 0 });
        for (let i = 1; i < 10; i++) sparks.emit({ x: e.fx + (e.x - e.fx) * i / 10, y: e.fy + (e.y - e.fy) * i / 10, z: e.fz + (e.z - e.fz) * i / 10, vx: 0, vy: 0, vz: 0, life: 0.09, size: 0.05, r: 10, g: 8, b: 4, a: 1, grav: 0 });
        for (let i = 0; i < 9; i++) sparks.emit({ x: e.x, y: e.y, z: e.z, vx: (Math.random() - 0.5) * 5, vy: Math.random() * 3, vz: (Math.random() - 0.5) * 5, life: 0.25, size: 0.07, r: 7, g: 1.2, b: 0.8, a: 1, grav: 8 });
        shake = Math.min(1, shake + 0.15);
      } else if (e.type === 'smash') {   // glass flashes and tinkles, wood and hydrants throw dust, a lamp post throws sparks
        const rnd = Math.random, glass = e.kind === 'glass', lamp = e.kind === 'lamp';
        for (let i = 0; i < (glass ? 24 : lamp ? 14 : 6); i++) (glass || lamp ? sparks : smoke).emit({ x: e.x + (rnd() - 0.5), y: e.y + rnd() * 0.6, z: e.z + (rnd() - 0.5), vx: (rnd() - 0.5) * 6, vy: 1 + rnd() * 4, vz: (rnd() - 0.5) * 6, life: glass ? 0.5 : 0.9, size: glass ? 0.07 : 0.5, grow: glass ? 0 : 1, r: glass ? 6 : lamp ? 12 : 0.6, g: glass ? 9 : lamp ? 7 : 0.55, b: glass ? 12 : lamp ? 2 : 0.5, a: glass || lamp ? 1 : 0.5, grav: 9 });
        shake = Math.min(1, shake + 0.1);
      } else if (e.type === 'boom') {   // fireball, burning debris that arcs and falls, a column of black smoke, a flash that lights the street
        const s = e.size / 7, rnd = Math.random;
        for (let i = 0; i < 50; i++) { const a = rnd() * 6.28, u = rnd() * 8 * s; sparks.emit({ x: e.x, y: e.y + 0.4, z: e.z, vx: Math.cos(a) * u, vy: 1 + rnd() * 8 * s, vz: Math.sin(a) * u, life: 0.3 + rnd() * 0.55, size: (0.6 + rnd()) * s, grow: 2.2, r: 14, g: 5.2, b: 1.1, a: 0.85, drag: 3 }); }
        for (let i = 0; i < 44; i++) { const a = rnd() * 6.28, u = 4 + rnd() * 13 * s; sparks.emit({ x: e.x, y: e.y + 0.4, z: e.z, vx: Math.cos(a) * u, vy: 3 + rnd() * 11, vz: Math.sin(a) * u, life: 0.8 + rnd() * 1.1, size: 0.07 + rnd() * 0.09, r: 12, g: 4.5, b: 1, a: 1, grav: 12 }); }
        for (let i = 0; i < 30; i++) smoke.emit({ x: e.x + (rnd() - 0.5) * 2, y: e.y + 0.5 + rnd(), z: e.z + (rnd() - 0.5) * 2, vx: (rnd() - 0.5) * 4, vy: 1.5 + rnd() * 4, vz: (rnd() - 0.5) * 4, life: 2.5 + rnd() * 2, size: 1.3 * s, grow: 1.6, r: 0.07, g: 0.06, b: 0.06, a: 0.6, drag: 0.8 });
        flash.position.set(e.x, e.y + 1.5, e.z); flash.intensity = 2200 * s;
        shake = Math.min(2.5, shake + 20 / (6 + Math.hypot(e.x - sim.player.x, e.z - sim.player.z)));
      }
    }
    flash.intensity *= Math.exp(-dt * 8);
    barrels.forEach((m, i) => { const b = sim.barrels[i]; m.visible = !b.gone; if (!b.gone) { m.position.copy(b.body.translation()); m.quaternion.copy(b.body.rotation()); } });
    propViewsStep();
    bombs.forEach((m, i) => { const b = sim.bombs[i]; m.visible = !!b; if (b) { m.position.set(b.x, b.y, b.z); m.scale.setScalar(b.heli ? 2.5 : 1); } });
    const hc = sim.player.state === 'driving' && sim.player.car?.kind === 'heli' && sim.player.car;
    mark.visible = !!hc && hc.y - hc.T.hy - groundH(hc.x, hc.z) > 2;   // the mirror has no c.alt
    if (mark.visible) {
      const y0 = hc.y - hc.T.hy - 0.45, t = Math.sqrt(2 * Math.max(0.1, y0 - groundH(hc.x, hc.z)) / 9.81) + 0.1;   // ~1 m/s down at release
      const x = hc.x + hc.vx * t, z = hc.z + hc.vz * t;
      mark.position.set(x, groundH(x, z) + 0.08, z);
    }
    toys(dt, time);
    helis.forEach((v, i) => {
      const h = sim.helis[i]; v.g.visible = h.on;
      if (!h.on) { v.light.intensity = 0; return; }
      v.g.position.set(h.x, h.y, h.z); v.g.rotation.y = h.h; v.rotor.rotation.y += dt * 40;
      v.light.intensity = 9000; v.light.target.position.set(h.lx, 0, h.lz);
    });
    spikes.forEach((m, i) => { const s = sim.spikes[i]; m.visible = !!s; if (s) { m.position.set(s.x, 0.03, s.z); m.rotation.y = s.h; } });
    const cop = sim.cars.filter(c => c.police && !c.off && c.driver?.cop).sort((a, b) => Math.hypot(a.x - focus.x, a.z - focus.z) - Math.hypot(b.x - focus.x, b.z - focus.z))[0];
    siren.intensity = cop ? 220 : 0;
    if (cop) { siren.position.set(cop.x, cop.y + 1.6, cop.z); siren.color.setHex(Math.floor(time * 6) % 2 ? 0xff2030 : 0x2050ff); }
    for (const c of sim.cars) {
      const s = Math.sin(c.h), k = Math.cos(c.h), sp = Math.hypot(c.vx, c.vz);
      if (c.skid > 0.35 && sp > 4 && Math.random() < c.skid) for (const side of [1, -1])
        smoke.emit({ x: c.x - s * c.T.wb + k * side * c.T.track, y: c.y - c.T.hy, z: c.z - k * c.T.wb - s * side * c.T.track, vx: c.vx * 0.25, vy: 0.5, vz: c.vz * 0.25, life: 1.5, size: 0.5, grow: 1.6, r: 0.75, g: 0.74, b: 0.76, a: 0.2 * c.skid, drag: 1.2 });
      if (c.damage >= 1 && !c.blown) sparks.emit({ x: c.x + (Math.random() - 0.5) * 1.6, y: c.y + c.T.hy, z: c.z + (Math.random() - 0.5) * 1.6, vx: 0, vy: 2 + Math.random() * 2.5, vz: 0, life: 0.45, size: 0.55, grow: -0.6, r: 13, g: 4.6, b: 0.9, a: 0.8 });   // on fire: about to blow
      if (c.damage > 0.5 && Math.random() < dt * 30 * c.damage) { const dark = c.damage >= 1 ? 0.06 : 0.4;
        smoke.emit({ x: c.x + s * c.T.hz * 0.6, y: c.y + c.T.hy, z: c.z + k * c.T.hz * 0.6, vx: c.vx * 0.5 + Math.random() - 0.5, vy: 1.6 + Math.random(), vz: c.vz * 0.5 + Math.random() - 0.5, life: 2.2, size: 0.4, grow: 1.1, r: dark, g: dark, b: dark, a: 0.45, drag: 0.4 }); }
    }
    for (const d of debris) {
      if (!d.visible) continue;
      d.age += dt; d.v.y -= 9.81 * dt; d.position.addScaledVector(d.v, dt);
      d.rotation.x += d.w.x * dt; d.rotation.y += d.w.y * dt; d.rotation.z += d.w.z * dt;
      const floor = groundH(d.position.x, d.position.z) + 0.06;
      if (d.position.y < floor) { d.position.y = floor; d.v.set(d.v.x * 0.6, -d.v.y * 0.3, d.v.z * 0.6); d.w.multiplyScalar(0.5); }
      if (d.age > 25) d.visible = false;
    }
    sparks.update(dt); smoke.update(dt);
  }

  function render(dt) {
    time += dt;
    moveCamera(dt); specials.update(dt, camera.position); actors(dt, camera.position); specials.ropes(dt); effects(dt); world.update(time);
    const step = 120 / (Q.shadow || 1024);   // the shadow box moves in whole texels, or its edges shimmer
    sun.target.position.set(Math.round(focus.x / step) * step, 0, Math.round(focus.z / step) * step);
    sun.position.copy(sun.target.position).addScaledVector(SUN, 180);
    const near = world.lamps.filter(l => !l.src.dead).map(l => ({ l, d: (l.bx - focus.x) ** 2 + (l.bz - focus.z) ** 2 })).sort((a, b) => a.d - b.d);
    lampLights.forEach((L, i) => L.position.set(near[i].l.bx, 5.3, near[i].l.bz));
    renderer.shadowMap.needsUpdate = true;
    if (mirror) {   // the scene seen from below the road: what the wet asphalt reflects
      camera.updateMatrixWorld();
      mirrorCam.fov = camera.fov; mirrorCam.aspect = camera.aspect; mirrorCam.near = camera.near; mirrorCam.far = camera.far; mirrorCam.updateProjectionMatrix();
      mirrorCam.position.set(camera.position.x, -camera.position.y, camera.position.z);
      v1.set(0, 1, 0).applyQuaternion(camera.quaternion); mirrorCam.up.set(v1.x, -v1.y, v1.z);
      camera.getWorldDirection(v1).add(camera.position); mirrorCam.lookAt(v1.x, -v1.y, v1.z);
      mirrorCam.updateMatrixWorld();
      U.reflM.value.copy(bias).multiply(mirrorCam.projectionMatrix).multiply(mirrorCam.matrixWorldInverse);
      renderer.setRenderTarget(mirror); renderer.render(scene, mirrorCam); renderer.setRenderTarget(null);
    }
    grade.uniforms.uTime.value = time % 10;
    composer.render(dt);
  }

  setQuality('high'); moveCamera(10);
  return {
    render, setQuality, get quality() { return name; }, get camera() { return camera; }, get heading() { return camH + orbit; },
    orbit(dx) { if (sim.mode === 'human' && sim.player.state !== 'driving') camH -= dx; else orbit -= dx; free = 1.5; },
    resize() { setQuality(name); },
    /* A fixed camera for stills (the screenshot runner uses it); photo() hands the camera back to the chase. */
    photo(pos, look, fov = 45) { photo = !!pos; if (photo) { camera.position.set(...pos); focus.set(...look); camera.fov = fov; camera.updateProjectionMatrix(); camera.lookAt(focus); } },
    /* Where a world point lands on the canvas in CSS pixels, or null behind the camera (the crosshair sits on the shot line). */
    screen(x, y, z) { v3.set(x, y, z).project(camera); return v3.z < 1 ? [(v3.x + 1) / 2 * innerWidth, (1 - v3.y) / 2 * innerHeight] : null; },
    snap(ctx, w, h) { ctx.drawImage(canvas, 0, 0, w, h); },   // only valid right after render(): the buffer is not preserved
  };
}
