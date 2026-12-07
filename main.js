/* =========================================================
   NEGROCIOUS NEDU — Episode 19
   Three.js (WebGL scene) + GSAP ScrollTrigger + Lenis
   ========================================================= */
import * as THREE from 'three';

gsap.registerPlugin(ScrollTrigger);
history.scrollRestoration = 'manual';
window.scrollTo(0, 0);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ss = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const isMobile = () => window.innerWidth <= 820;
const icon = (name, cls = '') => `<svg class="i ${cls}"><use href="#i-${name}"/></svg>`;
// same maple leaf as the SVG icon (24×24 box) — used for the 3D leaves and confetti
const MAPLE_PATH = 'M12 1.2L13.7 4.7L15.6 3.9L14.8 8.6L17.5 5.7L18.2 7.5L21.3 6.9L20.2 10.1L21.6 10.9L17.1 14.7L17.7 16.4L12.7 15.5L12.9 22H11.1L11.3 15.5L6.3 16.4L6.9 14.7L2.4 10.9L3.8 10.1L2.7 6.9L5.8 7.5L6.5 5.7L9.2 8.6L8.4 3.9L10.3 4.7Z';
const finePointer = window.matchMedia('(pointer: fine)').matches;

const hasGL = (() => {
  try { const c = document.createElement('canvas'); return !!c.getContext('webgl2'); }
  catch { return false; }
})();

/* ---------------------------------------------------------
   Smooth scroll
   --------------------------------------------------------- */
const lenis = new Lenis({ lerp: 0.075, wheelMultiplier: 0.85, touchMultiplier: 1.3 });
lenis.on('scroll', ScrollTrigger.update);
gsap.ticker.add((t) => lenis.raf(t * 1000));
gsap.ticker.lagSmoothing(0);
lenis.stop();

/* ---------------------------------------------------------
   Collect photo names from the DOM
   --------------------------------------------------------- */
const photoSections = $$('[data-photos]');
const PHOTO_NAMES = [...new Set(photoSections.flatMap((s) => s.dataset.photos.split(',')))];

/* =========================================================
   WEBGL SCENE
   ========================================================= */
let renderer, scene, camera, leaves, dust;
const textures = {};
const items = [];
const PAD = 0.12;            // shadow margin around each photo (in photo-heights)
const UNITS_PER_VH = 5;      // how far the camera travels per viewport of scroll
const AHEAD = 9;             // distance at which a chapter photo is "in focus"
let L = 100, maxScroll = 1;
let introZ = 14;             // camera pull-in on enter
let bend = 0, mouseX = 0, mouseY = 0, camX = 0, camY = 0;
let leafBurst = 0, dfMix = 0, dfApplied = -1;
let devfestRange = [2, 2];

const photoVert = /* glsl */`
  uniform float uBend;
  uniform float uTime;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vec3 p = position;
    p.z += sin(uv.x * 3.14159) * uBend;
    p.z += sin(uv.y * 5.0 + uTime * 1.3) * 0.025;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;
const photoFrag = /* glsl */`
  uniform sampler2D uTex;
  uniform float uAlpha;
  uniform float uGray;
  uniform float uRadius;
  uniform float uPad;
  uniform float uPulse;
  uniform vec2 uSize;
  varying vec2 vUv;

  float sdRound(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  }

  void main() {
    vec2 full = uSize + 2.0 * uPad;
    vec2 p = (vUv - 0.5) * full;
    float d = sdRound(p, uSize * 0.5, uRadius);
    float aa = fwidth(d) * 1.2;
    float inside = 1.0 - smoothstep(-aa, aa, d);

    float ds = sdRound(p + vec2(0.0, 0.05), uSize * 0.5, uRadius);
    float shadow = (1.0 - smoothstep(-0.03, uPad, ds)) * 0.6;

    vec2 iuv = clamp(p / uSize + 0.5, 0.0, 1.0);
    vec3 c = texture2D(uTex, iuv).rgb;
    float g = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(c, vec3(g) * vec3(1.06, 0.97, 0.86), uGray);
    c *= 1.0 - uGray * 0.4;
    float vig = smoothstep(0.85, 0.25, length(iuv - 0.5));
    c *= mix(0.8, 1.0, vig);
    c *= 1.0 + uPulse * 0.14;
    c += smoothstep(aa * 2.5, 0.0, abs(d + 0.006)) * (0.18 + uPulse * 0.5);   // rim light, flashes on the beat

    float a = max(inside, shadow * (1.0 - inside));
    gl_FragColor = vec4(c * inside, a * uAlpha);
    #include <colorspace_fragment>
  }
`;

/* ---------- post-processing: chromatic aberration + lens warp on scroll speed / beat ---------- */
let rt, postScene, postCam, postMat;
const drawSize = new THREE.Vector2();
function initPost() {
  renderer.getDrawingBufferSize(drawSize);
  rt = new THREE.WebGLRenderTarget(drawSize.x, drawSize.y, {
    samples: isMobile() ? 0 : 4,
    type: THREE.HalfFloatType,
  });
  postScene = new THREE.Scene();
  postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  postMat = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: rt.texture }, uAb: { value: 0 }, uWarp: { value: 0 }, uFlash: { value: 0 } },
    vertexShader: /* glsl */`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tDiffuse; uniform float uAb; uniform float uWarp; uniform float uFlash;
      varying vec2 vUv;
      void main() {
        vec2 c = vUv - 0.5;
        float r2 = dot(c, c);
        vec2 uv = 0.5 + c * (1.0 - uWarp * r2);
        vec2 dir = c * uAb * (0.6 + r2 * 2.0);
        float r = texture2D(tDiffuse, uv + dir).r;
        vec4 g = texture2D(tDiffuse, uv);
        float b = texture2D(tDiffuse, uv - dir).b;
        vec3 col = vec3(r, g.g, b);
        // the half-float target can hold NaN/Inf or >1 values (additive flame + halo, hot cake lighting);
        // left alone, pow() turns those into undefined pixels that some GPUs show as a white flash
        if (any(isnan(col)) || any(isinf(col))) col = vec3(0.0);
        col = clamp(col, 0.0, 1.0);
        col = pow(col, vec3(0.98, 1.0, 1.05));            // warm grade
        col += vec3(1.0, 0.55, 0.25) * uFlash * 0.06;     // beat flash
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
    depthTest: false, depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat);
  quad.frustumCulled = false;
  postScene.add(quad);
}

/* ---------- audio analyser: drives the scene with the music ---------- */
let actx, analyser, freq, bass = 0, bassAvg = 0.2, beat = 0, lastBeat = 0, lastBeatCss = -1;
function initAudioGraph() {
  try {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      const src = actx.createMediaElementSource($('#bgm'));
      analyser = actx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      src.connect(analyser);
      analyser.connect(actx.destination);
      freq = new Uint8Array(analyser.frequencyBinCount);
    }
    if (actx.state === 'suspended') actx.resume();
  } catch (e) { console.warn('audio graph unavailable', e); }
}
function sampleAudio(t) {
  const a = $('#bgm');
  if (!analyser || a.paused) { bass *= 0.9; beat *= 0.85; return; }
  analyser.getByteFrequencyData(freq);
  let s = 0;
  for (let i = 1; i < 9; i++) s += freq[i];
  const raw = s / 8 / 255;
  bass = Math.max(raw, bass * 0.9);
  bassAvg = lerp(bassAvg, raw, 0.015);
  if (raw > bassAvg * 1.18 && raw > 0.45 && t - lastBeat > 0.26) { beat = 1; lastBeat = t; }
  beat *= 0.88;
}

let sharedPlane;
function makePhoto(name) {
  const tex = textures[name];
  const aspect = tex.image ? tex.image.width / tex.image.height : 0.75;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTex: { value: tex },
      uAlpha: { value: 0 },
      uGray: { value: 1 },
      uBend: { value: 0 },
      uTime: { value: 0 },
      uRadius: { value: 0.045 },
      uPad: { value: PAD },
      uPulse: { value: 0 },
      uSize: { value: new THREE.Vector2(aspect, 1) },
    },
    vertexShader: photoVert,
    fragmentShader: photoFrag,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(sharedPlane, mat);
  mesh.userData.aspect = aspect;
  return mesh;
}

/* ---------- maple leaf geometry ---------- */
function mapleShape() {
  // parse the SVG maple outline (M/L/H/Z only) into a centred THREE.Shape
  const s = new THREE.Shape();
  const tokens = MAPLE_PATH.match(/[MLHZ]|-?\d*\.?\d+/g);
  let cmd = '', x = 0, y = 0, first = true;
  const put = () => {
    const px = (x - 12) / 10.5, py = -(y - 11.6) / 10.5;   // centre + flip y
    if (first) { s.moveTo(px, py); first = false; } else s.lineTo(px, py);
  };
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (/[MLHZ]/.test(tk)) { cmd = tk; if (tk === 'Z') s.closePath(); continue; }
    if (cmd === 'H') { x = +tk; put(); }
    else { x = +tk; y = +tokens[++i]; put(); }
  }
  return s;
}

const LEAF_WARM = ['#ff6a2b', '#e63b2e', '#ffc56b', '#c2410c', '#ff8f4d', '#b91c1c'].map((c) => new THREE.Color(c));
const LEAF_GOOG = ['#4285f4', '#ea4335', '#fbbc04', '#34a853', '#4285f4', '#ea4335'].map((c) => new THREE.Color(c));
const leafData = [];
const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();

function initScene() {
  renderer = new THREE.WebGLRenderer({ canvas: $('#gl'), antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, isMobile() ? 1.5 : 1.75));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.setClearColor(0x07060a, 1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x07060a, 10, 44);
  camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 150);
  camera.position.set(0, 0, introZ);

  sharedPlane = new THREE.PlaneGeometry(1, 1, 24, 24);

  /* leaves */
  const geo = new THREE.ShapeGeometry(mapleShape(), 4);
  geo.scale(0.17, 0.17, 0.17);
  const count = isMobile() ? 80 : 170;
  leaves = new THREE.InstancedMesh(
    geo,
    new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, transparent: true, opacity: 0.92 }),
    count
  );
  leaves.frustumCulled = false;
  for (let i = 0; i < count; i++) {
    leafData.push({
      x: (Math.random() - 0.5) * 20, y: (Math.random() - 0.5) * 13, z: -Math.random() * 45 + introZ,
      rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
      sx: (Math.random() - 0.5) * 1.6, sy: (Math.random() - 0.5) * 1.6, sz: (Math.random() - 0.5) * 1.2,
      fall: 0.35 + Math.random() * 0.6, phase: Math.random() * 10, s: 0.6 + Math.random() * 0.9,
      ci: Math.floor(Math.random() * LEAF_WARM.length),
    });
    leaves.setColorAt(i, LEAF_WARM[leafData[i].ci]);
  }
  scene.add(leaves);

  /* dust */
  const dCount = isMobile() ? 600 : 1300;
  const pos = new Float32Array(dCount * 3);
  const rnd = new Float32Array(dCount);
  for (let i = 0; i < dCount; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 30;
    pos[i * 3 + 1] = (Math.random() - 0.5) * 18;
    pos[i * 3 + 2] = -Math.random() * 60;
    rnd[i] = Math.random();
  }
  const dGeo = new THREE.BufferGeometry();
  dGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  dGeo.setAttribute('aRand', new THREE.BufferAttribute(rnd, 1));
  dust = new THREE.Points(dGeo, new THREE.ShaderMaterial({
    uniforms: { uCamZ: { value: 0 }, uPR: { value: renderer.getPixelRatio() }, uTime: { value: 0 }, uPulse: { value: 0 } },
    vertexShader: /* glsl */`
      uniform float uCamZ; uniform float uPR; uniform float uTime; uniform float uPulse;
      attribute float aRand; varying float vA;
      void main() {
        vec3 p = position;
        p.z = uCamZ + 1.0 - mod(uCamZ + 1.0 - p.z, 60.0);
        p.y += sin(uTime * 0.3 + aRand * 20.0) * 0.15;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        float d = -mv.z;
        gl_PointSize = uPR * (1.2 + aRand * 2.6) * (14.0 / max(d, 0.5)) * (1.0 + uPulse * 1.2);
        vA = smoothstep(58.0, 12.0, d) * smoothstep(0.5, 3.0, d) * (0.3 + aRand * 0.7) * (1.0 + uPulse * 1.5);
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main() {
        float a = smoothstep(0.5, 0.0, length(gl_PointCoord - 0.5)) * vA;
        gl_FragColor = vec4(vec3(1.0, 0.85, 0.68) * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  dust.frustumCulled = false;
  scene.add(dust);

  initPost();
  buildCake();
  document.body.classList.add('gl');

  /* photos */
  photoSections.forEach((sec) => {
    const names = sec.dataset.photos.split(',');
    const mode = sec.dataset.mode || 'side';
    names.forEach((name, k) => {
      const mesh = makePhoto(name);
      scene.add(mesh);
      items.push({
        mesh, mode, sec, k, n: names.length,
        side: sec.dataset.side === 'left' ? -1 : 1,
        rand: Math.random(),
        isHero: sec.classList.contains('hero'),
        dimMobile: sec.classList.contains('campus'),
      });
    });
  });

  // compile every shader now (cake + its lights included) so the finale doesn't
  // stall on its first frame compiling them mid-scroll
  cakeRoot.visible = true;
  renderer.compile(scene, camera);
  cakeRoot.visible = false;

  window.addEventListener('pointermove', (e) => {
    mouseX = (e.clientX / window.innerWidth - 0.5) * 2;
    mouseY = (e.clientY / window.innerHeight - 0.5) * 2;
  });
}

/* =========================================================
   3D BIRTHDAY CAKE
   Lives inside the main scene (no extra WebGL context), parented to the camera,
   and follows the #cake-stage box in the DOM so it's fully responsive.
   ~2k triangles, only rendered while the finale is on screen.
   ========================================================= */
let cakeRoot, cakeSpin, flame, halo, flameLight, smokePuffs = [];
let cakeLit = 1, cakeLitTarget = 1, cakeSpinBoost = 0, cakeBounce = 0, smokeT = -1;
const cakeStage = $('#cake-stage');
const cakeWrapEl = $('.cake');

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function buildCake() {
  const seg = isMobile() ? 40 : 56;
  const mat = (color, roughness = 0.55, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, ...extra });
  const choc = mat('#4a2418', 0.62);
  const cream = mat('#f7eddb', 0.42);
  const orange = mat('#ff6a2b', 0.38);
  const plateM = mat('#ece6dc', 0.22, { metalness: 0.15 });

  cakeRoot = new THREE.Group();
  cakeSpin = new THREE.Group();
  cakeSpin.position.y = -1.22;            // centre the cake on the stage
  cakeRoot.add(cakeSpin);
  camera.add(cakeRoot);
  scene.add(camera);

  // lights (only affect the cake — everything else is unlit)
  cakeRoot.add(new THREE.HemisphereLight('#fff3e2', '#3a2016', 1.9));
  const key = new THREE.DirectionalLight('#fff8ee', 2.6);
  key.position.set(2, 3, 4);
  cakeRoot.add(key);

  const add = (geo, m, y, x = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); cakeSpin.add(o); return o; };

  // plate + tiers
  add(new THREE.CylinderGeometry(1.45, 1.36, 0.08, seg), plateM, 0.04);
  add(new THREE.CylinderGeometry(1.1, 1.1, 0.78, seg), choc, 0.47);
  add(new THREE.CylinderGeometry(1.115, 1.115, 0.07, seg), orange, 0.36);           // jam stripe
  add(new THREE.CylinderGeometry(1.13, 1.13, 0.1, seg), cream, 0.86);                // icing cap
  add(new THREE.CylinderGeometry(0.72, 0.72, 0.56, seg), cream, 1.19);               // top tier
  add(new THREE.CylinderGeometry(0.735, 0.735, 0.1, seg), orange, 0.97);             // ribbon
  const pipeTop = add(new THREE.TorusGeometry(0.7, 0.045, 8, seg), cream, 1.47);
  pipeTop.rotation.x = Math.PI / 2;

  // icing drips down the chocolate tier
  const dripCount = 20;
  const drips = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.07, 1, 3, 8), cream, dripCount);
  const d = new THREE.Object3D();
  for (let i = 0; i < dripCount; i++) {
    const a = (i / dripCount) * Math.PI * 2 + Math.sin(i * 7.1) * 0.08;
    const nearText = Math.min(Math.abs(Math.atan2(Math.sin(a), Math.cos(a))), Math.abs(Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI)))) < 0.62;
    const len = nearText ? 0.04 : 0.1 + ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1 * 0.3;
    d.position.set(Math.sin(a) * 1.1, 0.86 - len / 2, Math.cos(a) * 1.1);
    d.scale.set(1, len, 1);
    d.rotation.set(0, 0, 0);
    d.updateMatrix();
    drips.setMatrixAt(i, d.matrix);
  }
  cakeSpin.add(drips);

  // piping beads around the bottom tier's top edge
  const beadCount = isMobile() ? 22 : 30;
  const beads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.075, 10, 8), cream, beadCount);
  for (let i = 0; i < beadCount; i++) {
    const a = (i / beadCount) * Math.PI * 2;
    d.position.set(Math.sin(a) * 1.05, 0.93, Math.cos(a) * 1.05);
    d.scale.setScalar(1);
    d.updateMatrix();
    beads.setMatrixAt(i, d.matrix);
  }
  cakeSpin.add(beads);

  // sprinkles (google colours) on the exposed top surfaces
  const sprCount = isMobile() ? 50 : 90;
  const sprinkles = new THREE.InstancedMesh(new THREE.CapsuleGeometry(0.014, 0.06, 2, 4), mat('#ffffff', 0.5), sprCount);
  const sprColors = ['#4285f4', '#ea4335', '#fbbc04', '#34a853', '#ff6a2b', '#f4ead8'].map((c) => new THREE.Color(c));
  for (let i = 0; i < sprCount; i++) {
    const onTop = i % 3 === 0;
    const r = onTop ? Math.sqrt(Math.random()) * 0.6 : 0.78 + Math.random() * 0.22;
    const a = Math.random() * Math.PI * 2;
    d.position.set(Math.sin(a) * r, onTop ? 1.475 : 0.915, Math.cos(a) * r);
    d.rotation.set(Math.PI / 2, 0, Math.random() * Math.PI);
    d.updateMatrix();
    sprinkles.setMatrixAt(i, d.matrix);
    sprinkles.setColorAt(i, sprColors[i % sprColors.length]);
  }
  cakeSpin.add(sprinkles);

  // little maple leaves on the top tier
  const leafGeo = new THREE.ShapeGeometry(mapleShape(), 2);
  leafGeo.scale(0.13, 0.13, 0.13);
  const leafM = mat('#ff6a2b', 0.4, { side: THREE.DoubleSide });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
    const leaf = new THREE.Mesh(leafGeo, leafM);
    leaf.position.set(Math.sin(a) * 0.725, 1.24, Math.cos(a) * 0.725);
    leaf.rotation.y = a;
    cakeSpin.add(leaf);
  }

  // curved icing decals: "19" on the front, "NEDU" on the back
  const decal = (text, size, thetaCenter) => {
    const tex = canvasTex(512, 256, (g, w, h) => {
      g.font = `${size}px Anton, Impact, sans-serif`;
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = 14; g.strokeStyle = '#f7eddb'; g.lineJoin = 'round';
      g.strokeText(text, w / 2, h / 2 + 6);
      g.fillStyle = '#ff6a2b';
      g.fillText(text, w / 2, h / 2 + 6);
    });
    const span = 1.15;
    const geo = new THREE.CylinderGeometry(1.104, 1.104, 0.42, 24, 1, true, thetaCenter - span / 2, span);
    const m = new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.45, depthWrite: false });
    add(geo, m, 0.615);
  };
  decal('19', 210, 0);
  decal('NEDU', 150, Math.PI);

  // candle (striped)
  const stripes = canvasTex(64, 256, (g, w, h) => {
    g.fillStyle = '#f7eddb'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#ff6a2b';
    for (let y = -w; y < h + w; y += 44) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y - 28); g.lineTo(w, y - 6); g.lineTo(0, y + 22); g.fill(); }
  });
  add(new THREE.CylinderGeometry(0.065, 0.065, 0.62, 16), mat('#ffffff', 0.4, { map: stripes }), 1.78);
  add(new THREE.CylinderGeometry(0.012, 0.012, 0.08, 6), mat('#1b1210', 0.9), 2.13);

  // flame: two additive sprites + a warm point light that lights the cake
  const flameTex = canvasTex(128, 192, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h * 0.68, 2, w / 2, h * 0.6, w * 0.5);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.25, 'rgba(255,230,160,1)');
    grd.addColorStop(0.55, 'rgba(255,140,50,.85)');
    grd.addColorStop(1, 'rgba(255,90,30,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.moveTo(w / 2, 4);
    g.bezierCurveTo(w * 0.95, h * 0.5, w * 0.9, h * 0.95, w / 2, h * 0.97);
    g.bezierCurveTo(w * 0.1, h * 0.95, w * 0.05, h * 0.5, w / 2, 4);
    g.fill();
  });
  const haloTex = canvasTex(128, 128, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(255,170,80,.35)');
    grd.addColorStop(1, 'rgba(255,120,40,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  });
  const spriteMat = (map) => new THREE.SpriteMaterial({ map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  flame = new THREE.Sprite(spriteMat(flameTex));
  flame.position.set(0, 2.33, 0);
  flame.center.set(0.5, 0.2);
  cakeSpin.add(flame);
  halo = new THREE.Sprite(spriteMat(haloTex));
  halo.position.set(0, 2.3, 0);
  halo.scale.setScalar(0.75);
  cakeSpin.add(halo);
  flameLight = new THREE.PointLight('#ffb36b', 3, 5, 1.6);
  flameLight.position.set(0, 2.35, 0.2);
  cakeSpin.add(flameLight);

  // smoke puffs (shown after blowing out)
  const smokeTex = canvasTex(64, 64, (g, w, h) => {
    const grd = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
    grd.addColorStop(0, 'rgba(230,225,215,.6)'); grd.addColorStop(1, 'rgba(230,225,215,0)');
    g.fillStyle = grd; g.fillRect(0, 0, w, h);
  });
  for (let i = 0; i < 7; i++) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTex, transparent: true, depthWrite: false, opacity: 0, fog: false }));
    s.visible = false;
    cakeSpin.add(s);
    smokePuffs.push(s);
  }

  cakeRoot.visible = false;
}

function cakeBlowOut() {
  cakeLitTarget = 0;
  cakeSpinBoost = 7;
  cakeBounce = 1;
  smokeT = 0;
}
function cakeRelight() {
  cakeLitTarget = 1;
  cakeBounce = 0.6;
}

const easeOutBack = (x) => { const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
function updateCake(t, dt) {
  if (!cakeRoot) return;
  const rect = cakeStage.getBoundingClientRect();
  const op = +gsap.getProperty(cakeWrapEl, 'opacity');
  const onScreen = rect.bottom > 0 && rect.top < window.innerHeight && op > 0.01 && rect.width > 0;
  cakeRoot.visible = onScreen;
  if (!onScreen) return;

  // place the cake exactly over the DOM stage, at a fixed depth in front of the camera
  const D = 7;
  const halfH = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * D;
  const halfW = halfH * camera.aspect;
  const cx = ((rect.left + rect.width / 2) / window.innerWidth) * 2 - 1;
  const cy = -(((rect.top + rect.height / 2) / window.innerHeight) * 2 - 1);
  cakeRoot.position.set(cx * halfW, cy * halfH, -D);
  const worldH = (rect.height / window.innerHeight) * 2 * halfH;
  cakeBounce = Math.max(0, cakeBounce - dt * 2.2);
  const s = (worldH / 2.75) * easeOutBack(clamp(op, 0, 1)) * (1 + Math.sin(cakeBounce * Math.PI * 3) * cakeBounce * 0.06);
  cakeRoot.scale.setScalar(s);

  // gentle tilt toward the pointer, slow spin (+ a whirl when blown out)
  cakeRoot.rotation.x = lerp(cakeRoot.rotation.x, 0.34 + mouseY * 0.08, 0.06);
  cakeRoot.rotation.z = lerp(cakeRoot.rotation.z, -mouseX * 0.05, 0.06);
  cakeSpinBoost = Math.max(0, cakeSpinBoost - dt * 4);
  cakeSpin.rotation.y += dt * (0.45 + cakeSpinBoost + beat * 1.2);

  // flame flicker / fade
  cakeLit = lerp(cakeLit, cakeLitTarget, cakeLitTarget ? 0.08 : 0.25);
  const flick = 1 + Math.sin(t * 31) * 0.05 + Math.sin(t * 17.3) * 0.04;
  flame.scale.set(0.2 * cakeLit * (2 - flick), 0.36 * cakeLit * flick, 1);
  flame.material.rotation = Math.sin(t * 9) * 0.06;
  halo.material.opacity = cakeLit * (0.85 + Math.sin(t * 23) * 0.15) * (1 + beat * 0.5);
  flameLight.intensity = cakeLit * (2.8 + Math.sin(t * 27) * 0.35);
  flame.visible = halo.visible = cakeLit > 0.01;

  // smoke
  if (smokeT >= 0) {
    smokeT += dt;
    smokePuffs.forEach((p, i) => {
      const lt = smokeT - i * 0.12;
      p.visible = lt > 0 && lt < 2.2;
      if (!p.visible) return;
      p.position.set(Math.sin(lt * 3 + i) * 0.08 * lt, 2.2 + lt * 0.75, 0);
      p.scale.setScalar(0.15 + lt * 0.35);
      p.material.opacity = 0.55 * (1 - lt / 2.2);
    });
    if (smokeT > 3.2) smokeT = -1;
  }
}

/* ---------- position everything relative to scroll ---------- */
function visH(d) { return 2 * d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); }

function layout() {
  if (!renderer) return;
  const vh = window.innerHeight;
  maxScroll = Math.max(1, document.documentElement.scrollHeight - vh);
  L = (maxScroll / vh) * UNITS_PER_VH;
  const aspect = window.innerWidth / vh;
  const mob = isMobile();

  const df = $('.devfest');
  const dfTop = df.getBoundingClientRect().top + window.scrollY;
  devfestRange = [dfTop / maxScroll, (dfTop + df.offsetHeight - vh) / maxScroll];

  items.forEach((it) => {
    const top = it.sec.getBoundingClientRect().top + window.scrollY;
    const start = top / maxScroll;
    const end = Math.min(1, (top + it.sec.offsetHeight - vh) / maxScroll);
    const asp = it.mesh.userData.aspect;

    if (it.mode === 'side') {
      const pk = start + (end - start) * ((it.k + 0.5) / it.n);
      it.z = -pk * L - AHEAD;
      const halfH = visH(AHEAD) / 2;
      const halfW = halfH * aspect;
      if (mob) {
        it.h = Math.min(2.3, (halfW * 2 * 0.6) / asp);
        it.x = it.n > 1 ? (it.k % 2 ? 0.3 : -0.3) : 0;
        it.y = it.dimMobile ? 0.6 : halfH - it.h / 2 - 0.75;
      } else {
        it.h = 3.7;
        it.x = it.side * Math.min(halfW * 0.46, 3.6);
        it.y = it.n > 1 ? [0.25, -0.2, 0.15][it.k % 3] : 0.05;
      }
    } else if (it.mode === 'tunnel') {
      const pk = start + (end - start) * ((it.k + 0.9) / (it.n + 1));
      it.z = -pk * L - AHEAD * 0.75;
      it.angle = it.k * 2.25 + 0.5;
      const R = mob ? 1.15 : 3.0;
      it.x = Math.cos(it.angle) * R * (mob ? 1 : 1.3);
      it.y = Math.sin(it.angle) * R * 0.62;
      it.h = mob ? 1.9 : 3.1;
    } else { // ring
      const dist = 14;
      const pc = it.isHero ? 0 : end;
      it.z = -pc * L - dist;
      it.angle0 = (it.k / it.n) * Math.PI * 2;
      const hh = visH(dist) / 2;
      it.rx = Math.min(hh * aspect * 0.86, 7.2);
      it.ry = hh * (mob ? 0.78 : 0.66);
      it.h = mob ? 1.35 : 1.95;
    }
    it.mesh.scale.set(it.h * (asp + 2 * PAD), it.h * (1 + 2 * PAD), 1);
  });
}

function onResize() {
  if (!renderer) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.getDrawingBufferSize(drawSize);
  rt.setSize(drawSize.x, drawSize.y);
}

/* ---------- per-frame ---------- */
let lastT = 0;
const hudBar = $('#hud-bar');
function frame(time) {
  if (!renderer) return;
  const t = time;
  const dt = Math.min(0.05, t - lastT || 0.016);
  lastT = t;
  const mob = isMobile();

  sampleAudio(t);
  const pulse = Math.max(beat, bass * 0.35);
  const fov = 45 - beat * 1.4;
  if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
  const beatCss = Math.round(pulse * 50) / 50;
  if (beatCss !== lastBeatCss) { document.documentElement.style.setProperty('--beat', beatCss); lastBeatCss = beatCss; }

  const p = clamp(lenis.scroll / maxScroll, 0, 1);
  const targetZ = -p * L + introZ;
  camera.position.z = lerp(camera.position.z, targetZ, 0.2);

  camX = lerp(camX, Math.sin(p * Math.PI * 7) * 0.22 + mouseX * 0.35, 0.05);
  camY = lerp(camY, Math.cos(p * Math.PI * 5) * 0.12 - mouseY * 0.22, 0.05);
  camera.position.x = camX;
  camera.position.y = camY;

  // DevFest: barrel roll through the tunnel + google-coloured leaves
  const [ds, de] = devfestRange;
  const local = clamp((p - ds) / (de - ds), 0, 1);
  const inDf = p > ds - 0.01 && p < de + 0.01;
  camera.rotation.z = lerp(camera.rotation.z, inDf ? Math.sin(local * Math.PI) * 0.22 : 0, 0.06);
  camera.rotation.x = -camY * 0.02;
  camera.rotation.y = -camX * 0.025;
  dfMix = lerp(dfMix, inDf ? 1 : 0, 0.04);

  const vel = lenis.velocity || 0;
  bend = lerp(bend, clamp(vel * 0.012, -0.55, 0.55), 0.1);

  for (const it of items) {
    const m = it.mesh;
    const u = m.material.uniforms;
    if (it.mode === 'ring') {
      const a = it.angle0 + t * 0.06 * (it.isHero ? 1 : -1);
      m.position.set(Math.cos(a) * it.rx, Math.sin(a) * it.ry, it.z + Math.sin(a * 2 + t * 0.4) * 0.6);
      m.rotation.set(0, -Math.cos(a) * 0.25, 0);
    } else {
      m.position.set(it.x, it.y + Math.sin(t * 0.6 + it.rand * 6) * 0.07, it.z);
      if (it.mode === 'side') m.rotation.set(0, mob ? 0 : -it.side * 0.2, 0);
      else m.rotation.set(it.y * 0.06, -it.x * 0.07, 0);
    }
    const dz = camera.position.z - m.position.z;
    let alpha = it.mode === 'ring' ? (it.isHero ? ss(48, 26, dz) : ss(24, 17, dz)) * ss(0.8, 3.4, dz)
      : it.mode === 'tunnel' ? ss(30, 19, dz) * ss(0.8, 3.0, dz)
      : ss(26, 16, dz) * ss(1.2, 4.0, dz);
    let gray = ss(8, 22, dz);
    if (it.mode === 'ring') { gray = 0.1; alpha *= it.isHero ? 0.9 : 0.55; }
    if (mob && it.mode !== 'ring') alpha *= ss(3.5, 6.5, dz);   // don't let photos fill a phone screen
    if (mob && it.dimMobile) alpha *= 0.22;
    u.uAlpha.value = alpha;
    u.uGray.value = gray;
    u.uBend.value = bend;
    u.uTime.value = t;
    u.uPulse.value = pulse;
    m.visible = alpha > 0.002;
  }

  // leaves
  const cz = camera.position.z;
  leafBurst = Math.max(0, leafBurst - dt * 0.8);
  const speed = 1 + leafBurst * 4 + bass * 1.3 + beat * 1.5;
  for (let i = 0; i < leafData.length; i++) {
    const l = leafData[i];
    l.y -= l.fall * dt * speed;
    l.x += Math.sin(t * 0.7 + l.phase) * 0.006 * speed;
    l.rx += l.sx * dt * speed; l.ry += l.sy * dt * speed; l.rz += l.sz * dt;
    if (l.y < -7) { l.y = 7; l.x = (Math.random() - 0.5) * 20; }
    if (l.z > cz - 2.2) l.z -= 44;
    else if (l.z < cz - 46.2) l.z += 44;
    dummy.position.set(l.x, l.y, l.z);
    dummy.rotation.set(l.rx, l.ry, l.rz);
    dummy.scale.setScalar(l.s);
    dummy.updateMatrix();
    leaves.setMatrixAt(i, dummy.matrix);
  }
  leaves.instanceMatrix.needsUpdate = true;
  if (Math.abs(dfMix - dfApplied) > 0.01) {
    for (let i = 0; i < leafData.length; i++) {
      tmpColor.copy(LEAF_WARM[leafData[i].ci]).lerp(LEAF_GOOG[leafData[i].ci], dfMix);
      leaves.setColorAt(i, tmpColor);
    }
    leaves.instanceColor.needsUpdate = true;
    dfApplied = dfMix;
  }

  dust.material.uniforms.uCamZ.value = cz;
  dust.material.uniforms.uTime.value = t;
  dust.material.uniforms.uPulse.value = pulse;
  updateCake(t, dt);

  const sp = Math.abs(vel);
  postMat.uniforms.uAb.value = lerp(postMat.uniforms.uAb.value, clamp(sp * 0.00045, 0, 0.022) + beat * 0.006, 0.15);
  postMat.uniforms.uWarp.value = lerp(postMat.uniforms.uWarp.value, clamp(sp * 0.004, 0, 0.22), 0.1);
  postMat.uniforms.uFlash.value = beat;

  renderer.setRenderTarget(rt);
  renderer.render(scene, camera);
  renderer.setRenderTarget(null);
  renderer.render(postScene, postCam);
  hudBar.style.width = `${p * 100}%`;
}

/* =========================================================
   LOADER
   ========================================================= */
const LOADER_LINES = [
  "loading nedu's ego…",
  'calculating soda debt…',
  'applying lightskin filter…',
  'wiping rice & fish grease off the lens…',
  'convincing him he is not white…',
  'ready. try not to cry.',
];
let lineIdx = 0;
const lineTimer = setInterval(() => {
  lineIdx = Math.min(lineIdx + 1, LOADER_LINES.length - 2);
  $('#loader-text').textContent = LOADER_LINES[lineIdx];
}, 900);

function setProgress(f) {
  const pct = Math.round(f * 100);
  $('#loader-fill').style.width = `${pct}%`;
  $('#loader-pct').textContent = `${pct}%`;
}

function loadAssets() {
  return new Promise((resolve) => {
    if (!hasGL) { setProgress(1); resolve(); return; }
    const manager = new THREE.LoadingManager();
    manager.onProgress = (_u, loaded, total) => setProgress(loaded / total);
    manager.onLoad = resolve;
    manager.onError = (u) => console.warn('failed to load', u);
    const loader = new THREE.TextureLoader(manager);
    PHOTO_NAMES.forEach((n) => {
      textures[n] = loader.load(`assets/photos/${n}.jpg`, (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 4;
      });
    });
  });
}

const minTime = new Promise((r) => setTimeout(r, 2600));
Promise.all([loadAssets(), document.fonts.ready, minTime]).then(() => {
  clearInterval(lineTimer);
  $('#loader-text').textContent = LOADER_LINES[LOADER_LINES.length - 1];
  setProgress(1);
  if (hasGL) { initScene(); layout(); gsap.ticker.add(frame); }
  else setupFallback();
  buildTimelines();
  $('#loader-actions').classList.add('ready');
});

/* ---------- music ---------- */
const audio = $('#bgm');
const musicBtn = $('#music-btn');
let musicOK = false;
audio.addEventListener('canplay', () => { musicOK = true; });
audio.addEventListener('error', () => { musicOK = false; musicBtn.hidden = true; });
musicBtn.addEventListener('click', () => {
  if (audio.paused) { initAudioGraph(); audio.play().catch(() => {}); musicBtn.classList.remove('muted'); }
  else { audio.pause(); musicBtn.classList.add('muted'); }
});

function enter(withSound) {
  if (withSound) {
    initAudioGraph();
    audio.volume = 0;
    audio.play().then(() => {
      musicBtn.hidden = false;
      gsap.to(audio, { volume: 0.55, duration: 4, ease: 'sine.inOut' });
    }).catch(() => {});
  } else if (musicOK) {
    musicBtn.hidden = false;
    musicBtn.classList.add('muted');
  }
  gsap.to('#loader', {
    autoAlpha: 0, duration: 1.1, ease: 'power2.inOut',
    onComplete: () => $('#loader').remove(),
  });
  document.body.classList.remove('is-loading');
  document.body.classList.add('cinema');
  lenis.start();
  ScrollTrigger.refresh();
  playIntro();
}
$('#enter-sound').addEventListener('click', () => enter(true));
$('#enter-mute').addEventListener('click', () => enter(false));

/* =========================================================
   TEXT / SCROLL CHOREOGRAPHY
   ========================================================= */
function splitChars(el) {
  const text = el.textContent;
  el.textContent = '';
  [...text].forEach((ch) => {
    const s = document.createElement('span');
    s.className = 'char';
    s.textContent = ch;
    el.appendChild(s);
  });
  return $$('.char', el);
}
const heroChars = $$('[data-split]').flatMap(splitChars);
gsap.set(heroChars, { yPercent: 115 });
gsap.set('[data-hero]', { autoAlpha: 0, y: 20 });

function playIntro() {
  const tl = gsap.timeline({ delay: 0.5 });
  tl.add(() => gsap.to({ v: introZ }, {
      v: 0, duration: 3.2, ease: 'expo.out',
      onUpdate() { introZ = this.targets()[0].v; },
    }), 0)
    .to(heroChars, { yPercent: 0, duration: 1.3, ease: 'expo.out', stagger: 0.045 }, 0.3)
    .to('[data-hero]', { autoAlpha: 1, y: 0, duration: 1, ease: 'power3.out', stagger: 0.12 }, 1.0)
    .add(startAnagram, 2.2);
}

function startAnagram() {
  const L = {};
  $$('.ana-l').forEach((el) => { L[el.textContent] = el; gsap.set(el, { '--x': +el.dataset.i }); });
  const tl = gsap.timeline({ repeat: -1, repeatDelay: 1.6, yoyo: true, delay: 0.4 });
  tl.to(L.E, { y: -22, duration: 0.3, ease: 'power2.out' }, 0)
    .to(L.U, { y: 22, duration: 0.3, ease: 'power2.out' }, 0)
    .to(L.E, { '--x': 3, duration: 0.6, ease: 'expo.inOut' }, 0.25)
    .to(L.U, { '--x': 1, duration: 0.6, ease: 'expo.inOut' }, 0.25)
    .to([L.E, L.U], { y: 0, duration: 0.35, ease: 'back.out(3)' }, 0.85)
    .fromTo(L.S, { y: -40, opacity: 0 }, { y: 0, opacity: 1, duration: 0.5, ease: 'bounce.out' }, 1.0)
    .to({}, { duration: 1.4 });
}

function buildTimelines() {
  const mob = isMobile();
  const blurOn = !mob;
  const hidden = blurOn ? { autoAlpha: 0, y: 50, filter: 'blur(10px)' } : { autoAlpha: 0, y: 40 };
  const shown = blurOn ? { autoAlpha: 1, y: 0, filter: 'blur(0px)' } : { autoAlpha: 1, y: 0 };

  // hero scroll-out
  gsap.to('.hero-inner', {
    yPercent: -30, autoAlpha: 0, scale: 0.92, ease: 'none',
    scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
  });
  gsap.to('.scroll-cue', {
    autoAlpha: 0, ease: 'none',
    scrollTrigger: { trigger: '.hero', start: 'top top', end: '20% top', scrub: true },
  });

  // generic sticky sections
  $$('.sticky-sec').forEach((sec) => {
    if (sec.classList.contains('devfest')) { devfestTimeline(sec); return; }
    if (sec.classList.contains('credits')) { creditsTimeline(sec); return; }
    const isFinale = sec.classList.contains('finale');
    const isStatement = sec.classList.contains('statement');
    const els = $$('[data-r]', sec);
    gsap.set(els, hidden);

    const tl = gsap.timeline({
      scrollTrigger: {
        trigger: sec,
        start: isFinale ? 'top 75%' : 'top 40%',
        end: isFinale ? 'top top' : 'bottom bottom',
        scrub: 0.8, invalidateOnRefresh: true,
      },
    });
    els.forEach((el, i) => tl.to(el, { ...shown, duration: 1, ease: 'power3.out' }, i * 0.55));
    let cursor = els.length * 0.55 + 0.6;

    // campus chat replay
    if (sec.classList.contains('campus')) {
      const list = $('#chat-list');
      const win = list.parentElement;
      const bubbles = $$('[data-b]', sec);
      gsap.set(bubbles, { autoAlpha: 0, y: 18, scale: 0.96 });
      bubbles.forEach((b, i) => {
        const at = cursor + i * 0.55;
        tl.to(b, { autoAlpha: 1, y: 0, scale: 1, duration: 0.45, ease: 'back.out(1.6)' }, at);
        tl.to(list, {
          y: () => -Math.max(0, b.offsetTop + b.offsetHeight + 18 - win.clientHeight),
          duration: 0.45, ease: 'power2.out',
        }, at);
      });
      cursor += bubbles.length * 0.55;
    }

    tl.to({}, { duration: isStatement ? 4 : Math.max(1.8, els.length * 0.35) }, cursor);
    if (!isFinale) {
      const out = blurOn ? { autoAlpha: 0, y: -70, filter: 'blur(10px)' } : { autoAlpha: 0, y: -60 };
      tl.to($$('.sticky > *', sec), { ...out, duration: 1.2, ease: 'power2.in' });
    }
  });

  // chapter HUD
  $$('[data-hud]').forEach((sec) => {
    ScrollTrigger.create({
      trigger: sec, start: 'top 50%', end: 'bottom 50%',
      onToggle: (self) => { if (self.isActive) $('#hud-text').textContent = sec.dataset.hud; },
    });
  });

  // stats counters
  ScrollTrigger.create({
    trigger: '.stats', start: 'top 20%', once: true,
    onEnter: () => {
      $$('[data-count]').forEach((el, i) => {
        const o = { v: 0 };
        gsap.to(o, {
          v: +el.dataset.count, duration: 2.2, delay: i * 0.12, ease: 'expo.out',
          onUpdate: () => { el.textContent = Math.round(o.v).toLocaleString('en-US'); },
        });
      });
    },
  });
  startDebtTicker();

  // statement self-destruct
  let destroyed = false;
  ScrollTrigger.create({
    trigger: '.statement', start: 'top top', end: 'bottom bottom',
    onUpdate: (self) => {
      if (!destroyed && self.progress > 0.66) { destroyed = true; selfDestruct(); }
      else if (destroyed && self.progress < 0.5) { destroyed = false; restoreStatement(); }
    },
  });

  // finale auto-celebration
  ScrollTrigger.create({
    trigger: '.finale', start: 'top 10%', once: true,
    onEnter: () => setTimeout(() => celebrate(0.6), 900),
  });

  setupDemands();
  setupCandle();
  setupEasterEggs();
  setupCursor();
  ScrollTrigger.addEventListener('refresh', layout);
  ScrollTrigger.refresh();
}

function devfestTimeline(sec) {
  const title = $('[data-df-title]', sec);
  const letters = $$('.df-big span', sec);
  const subs = $$('[data-sub]', sec);
  gsap.set(title, { autoAlpha: 0, scale: 1.25 });
  gsap.set(letters, { yPercent: 60, autoAlpha: 0 });
  gsap.set(subs, { autoAlpha: 0, y: 24 });

  const tl = gsap.timeline({
    scrollTrigger: { trigger: sec, start: 'top 40%', end: 'bottom bottom', scrub: 0.8 },
  });
  tl.to(title, { autoAlpha: 1, scale: 1, duration: 1.2, ease: 'power3.out' }, 0)
    .to(letters, { yPercent: 0, autoAlpha: 1, duration: 0.8, stagger: 0.08, ease: 'back.out(2)' }, 0.1)
    .to({}, { duration: 1 })
    .to(title, { scale: 2.6, autoAlpha: 0, duration: 1.4, ease: 'power2.in' });
  subs.forEach((s) => {
    tl.to(s, { autoAlpha: 1, y: 0, duration: 0.5, ease: 'power3.out' })
      .to({}, { duration: 1.2 })
      .to(s, { autoAlpha: 0, y: -18, duration: 0.45, ease: 'power2.in' });
  });
  tl.to({}, { duration: 0.6 });
}

/* ---------- end credits ---------- */
function creditsTimeline(sec) {
  const roll = $('#credits-roll', sec);
  const end = $('.cr-end', sec);
  gsap.fromTo(roll,
    { y: () => window.innerHeight * 0.9 },
    {
      // finish with the "Episode 20" card centred on screen
      y: () => -(end.offsetTop + end.offsetHeight / 2 - window.innerHeight / 2),
      ease: 'none',
      scrollTrigger: { trigger: sec, start: 'top top', end: 'bottom bottom', scrub: 0.6, invalidateOnRefresh: true },
    });
  $('#replay-btn').addEventListener('click', () => {
    lenis.scrollTo(0, { duration: 9, easing: (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2) });
  });
}

/* ---------- soda debt ---------- */
function startDebtTicker() {
  const el = $('#debt');
  const since = new Date('2026-07-01T10:35:35+01:00').getTime();
  const fmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const tick = () => {
    const days = (Date.now() - since) / 86400000;
    el.textContent = fmt.format(500 * Math.pow(1.05, Math.max(0, days)));
  };
  tick();
  setInterval(tick, 80);
}

/* ---------- statement scramble ---------- */
const GLYPHS = '!<>-_\\/[]{}—=+*^?#░▒▓█';
const originals = new Map();
function selfDestruct() {
  const memo = $('.memo');
  gsap.fromTo(memo, { x: -6 }, { x: 6, duration: 0.05, repeat: 9, yoyo: true, ease: 'none', clearProps: 'x' });
  $('#sd').innerHTML = icon('zap');
  $$('[data-scramble]').forEach((el) => {
    if (!originals.has(el)) originals.set(el, el.textContent);
    const src = originals.get(el);
    const o = { p: 0 };
    gsap.to(o, {
      p: 1, duration: 0.9, ease: 'power1.in',
      onUpdate: () => {
        el.textContent = [...src].map((c, i) => (c === ' ' ? ' ' : (i / src.length < o.p ? '█' : (Math.random() < o.p + 0.2 ? GLYPHS[(Math.random() * GLYPHS.length) | 0] : c)))).join('');
      },
      onComplete: () => { el.classList.add('scrambled'); },
    });
  });
  setTimeout(() => {
    const foot = $('.memo-foot');
    foot.dataset.orig = foot.dataset.orig || foot.innerHTML;
    foot.innerHTML = 'statement destroyed. you saw nothing.';
  }, 950);
}
function restoreStatement() {
  originals.forEach((txt, el) => { el.textContent = txt; el.classList.remove('scrambled'); });
  const foot = $('.memo-foot');
  if (foot.dataset.orig) foot.innerHTML = foot.dataset.orig;
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg, ms = 3600, iconName = null, tone = '') {
  const el = $('#toast');
  el.textContent = msg;
  if (iconName) el.insertAdjacentHTML('afterbegin', icon(iconName, tone));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/* ---------- confetti ---------- */
let leafShape = null;
function celebrate(power = 1) {
  if (typeof confetti !== 'function') return;
  if (!leafShape && confetti.shapeFromPath) leafShape = confetti.shapeFromPath({ path: MAPLE_PATH });
  const colors = ['#ff6a2b', '#e63b2e', '#ffc56b', '#f4ead8', '#4285f4', '#34a853', '#fbbc04'];
  const base = { colors, zIndex: 80, disableForReducedMotion: true };
  confetti({ ...base, particleCount: Math.round(120 * power), spread: 100, startVelocity: 55, origin: { x: 0.5, y: 0.7 } });
  confetti({ ...base, particleCount: Math.round(60 * power), angle: 60, spread: 70, origin: { x: 0, y: 0.8 } });
  confetti({ ...base, particleCount: Math.round(60 * power), angle: 120, spread: 70, origin: { x: 1, y: 0.8 } });
  if (leafShape) {
    confetti({ ...base, shapes: [leafShape], scalar: 2.2, particleCount: Math.round(30 * power), spread: 160, startVelocity: 40, gravity: 0.6, origin: { x: 0.5, y: 0.4 } });
  }
  leafBurst = 1.5 * power;
}

/* ---------- demands: runaway 5k button ---------- */
function setupDemands() {
  const btn = $('#pay-btn');
  const area = $('#demands');
  const lines = ['nah', 'you thought', 'too slow', 'bro is broke', '35 minutes…', 'ok fine…'];
  let dodges = 0, tx = 0, ty = 0;

  const dodge = (e) => {
    if (dodges >= lines.length) return;
    if (e.cancelable) e.preventDefault();
    const a = area.getBoundingClientRect();
    const b = btn.getBoundingClientRect();
    const baseL = b.left - tx, baseT = b.top - ty;
    const nl = a.left + Math.random() * Math.max(0, a.width - b.width);
    const nt = a.top + Math.random() * Math.max(0, a.height - b.height);
    tx = nl - baseL; ty = nt - baseT;
    btn.style.transform = `translate(${tx}px, ${ty}px) rotate(${(Math.random() - 0.5) * 16}deg)`;
    btn.textContent = lines[dodges];
    buzz(25);
    dodges++;
    if (dodges === lines.length) {
      setTimeout(() => {
        tx = 0; ty = 0;
        btn.style.transform = '';
        btn.innerHTML = `${icon('banknote')} Send ₦5,000 (final answer)`;
      }, 700);
    }
  };
  btn.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') dodge(e); });
  btn.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'mouse') dodge(e); });
  btn.addEventListener('click', () => {
    if (dodges < lines.length) return;
    rain('naira', 14);
    buzz([40, 60, 40]);
    toast('Transaction failed: insufficient vibes. Nedu, do the right thing. Opay is open.', 3600, 'x', 'bad');
  });

  $('#date-btn').addEventListener('click', () => {
    celebrate(0.45);
    toast('Date confirmed. Venue: anywhere with rice & fish. Dress code: alphabet shirt. He\'s paying.', 4800, 'check', 'ok');
  });
}

/* ---------- candle ---------- */
function setupCandle() {
  const candle = $('#candle');
  const hint = $('#cake-hint');
  const micBtn = $('#mic-btn');
  let out = false;

  const blowOut = (viaMic) => {
    if (out) return;
    out = true;
    candle.classList.add('out');
    hint.innerHTML = viaMic ? `${icon('wind')} actual lung power. wish granted (5k still pending)` : `${icon('maple')} wish granted (the 5k is still pending)`;
    buzz([60, 40, 120]);
    cakeBlowOut();
    celebrate(1.2);
    setTimeout(() => celebrate(0.7), 450);
    micBtn.hidden = true;
  };
  const relight = () => {
    out = false;
    candle.classList.remove('out');
    cakeRelight();
    hint.textContent = 'relit. go again, birthday boy.';
    if (micOK) micBtn.hidden = false;
  };
  // the whole stage is the hit area (3D cake), and the CSS candle sits inside it for the fallback
  $('#cake-stage').addEventListener('click', () => (out ? relight() : blowOut(false)));
  $('#cake-stage').addEventListener('pointerenter', () => { cakeSpinBoost = Math.max(cakeSpinBoost, 1.5); });

  // blow into the mic for real (needs https or localhost)
  const micOK = !!(window.isSecureContext && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  micBtn.hidden = !micOK;
  let listening = false;
  micBtn.addEventListener('click', async () => {
    if (listening || out) return;
    let stream;
    try {
      initAudioGraph();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch {
      hint.textContent = 'no mic? coward. just tap the flame.';
      return;
    }
    listening = true;
    micBtn.classList.add('listening');
    micBtn.innerHTML = `${icon('wind')} listening… blow!`;
    const src = actx.createMediaStreamSource(stream);
    const an = actx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);                     // never connected to speakers, so no feedback
    const buf = new Float32Array(an.fftSize);
    const started = performance.now();
    let hot = 0;
    const stop = () => {
      listening = false;
      stream.getTracks().forEach((tr) => tr.stop());
      src.disconnect();
      micBtn.classList.remove('listening');
      micBtn.innerHTML = `${icon('mic')} or blow on it for real`;
    };
    const loop = () => {
      an.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const rms = Math.sqrt(s / buf.length);
      hot = rms > 0.16 ? hot + 1 : Math.max(0, hot - 1);
      if (hot > 7) { stop(); blowOut(true); return; }
      if (performance.now() - started > 12000) { stop(); hint.textContent = 'weak lungs. try again or just tap.'; return; }
      requestAnimationFrame(loop);
    };
    loop();
  });
}

/* ---------- haptics ---------- */
function buzz(pattern) { try { navigator.vibrate && navigator.vibrate(pattern); } catch { /* not supported */ } }

/* ---------- icon rain (vector shapes, no emojis) ---------- */
// solid soda cup with lid + straw
const SODA_PATH = 'M6 8h12l-1.6 13a1.6 1.6 0 0 1-1.6 1.4H9.2a1.6 1.6 0 0 1-1.6-1.4Z M5 5.6h14v1.8H5Z M12.4 5.6l1.3-4.6h2.6v1.3h-1.6l-0.9 3.3Z';
const rainShapes = {};
const RAIN = {
  soda: { colors: ['#e63b2e', '#ff6a2b', '#f4ead8'], make: () => confetti.shapeFromPath({ path: SODA_PATH }) },
  naira: { colors: ['#34a853'], make: () => confetti.shapeFromText({ text: '₦', scalar: 2.6, color: '#34a853', fontFamily: 'Anton, Impact, sans-serif' }) },
};
function rain(kind, bursts = 12) {
  if (typeof confetti !== 'function' || !confetti.shapeFromPath) return;
  const cfg = RAIN[kind];
  rainShapes[kind] = rainShapes[kind] || cfg.make();
  let n = 0;
  const iv = setInterval(() => {
    confetti({
      shapes: [rainShapes[kind]], colors: cfg.colors, scalar: 2.6, particleCount: 4, zIndex: 80,
      angle: 270, spread: 40, startVelocity: 8, gravity: 0.9, ticks: 320, flat: true,
      origin: { x: Math.random(), y: -0.05 },
    });
    if (++n >= bursts) clearInterval(iv);
  }, 170);
}

/* ---------- easter eggs: type "soda", or tap the maple leaf five times ---------- */
function setupEasterEggs() {
  const sodaTime = () => {
    rain('soda', 16);
    buzz([30, 50, 30, 50, 30]);
    toast('Soda debt detected. Interest compounding. Nedu, the time is now.', 4200, 'soda', 'soda');
  };
  let typed = '';
  window.addEventListener('keydown', (e) => {
    if (e.key.length !== 1) return;
    typed = (typed + e.key.toLowerCase()).slice(-4);
    if (typed === 'soda') { typed = ''; sodaTime(); }
  });
  let taps = 0, tapTimer;
  $('.leaf-mark').addEventListener('click', () => {
    taps++;
    clearTimeout(tapTimer);
    tapTimer = setTimeout(() => { taps = 0; }, 1500);
    gsap.fromTo('.leaf-mark', { scale: 1.5 }, { scale: 1, duration: 0.4, ease: 'back.out(3)' });
    if (taps >= 5) { taps = 0; sodaTime(); }
  });
}

/* ---------- custom cursor (desktop) ---------- */
function setupCursor() {
  if (!finePointer) return;
  const wrap = $('.cursor');
  const dot = $('.cursor-dot');
  const ring = $('.cursor-ring');
  let x = innerWidth / 2, y = innerHeight / 2, rx = x, ry = y;
  window.addEventListener('pointermove', (e) => { x = e.clientX; y = e.clientY; });
  gsap.ticker.add(() => {
    rx = lerp(rx, x, 0.18); ry = lerp(ry, y, 0.18);
    dot.style.transform = `translate(${x}px, ${y}px)`;
    ring.style.transform = `translate(${rx}px, ${ry}px) scale(${1 + beat * 0.35})`;
  });
  document.addEventListener('pointerover', (e) => {
    wrap.classList.toggle('hover', !!e.target.closest('button, a, .leaf-mark, .cake-stage'));
  });
}

/* ---------- no-webgl fallback ---------- */
function setupFallback() {
  document.body.classList.add('no-gl');
  $$('.chapter[data-photos]').forEach((sec) => {
    if (sec.dataset.mode === 'tunnel') return;
    const sticky = $('.sticky', sec);
    const img = document.createElement('img');
    img.className = 'fallback-photo';
    img.alt = 'Nedu';
    img.src = `assets/photos/${sec.dataset.photos.split(',')[0]}.jpg`;
    sticky.prepend(img);
  });
}

let lastW = window.innerWidth, resizeTimer;
window.addEventListener('resize', () => {
  onResize();
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    // ignore mobile address-bar height jitter; only re-layout on real width changes
    if (Math.abs(window.innerWidth - lastW) > 2 || finePointer) {
      lastW = window.innerWidth;
      ScrollTrigger.refresh();
    }
  }, 200);
});
