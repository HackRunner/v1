// HackRunner topic network: a glowing HackRunner shield at the core, six
// security topics around it, links with data particles flowing along them, an
// aqua runner packet, and an optional "Defend the network" mini-game.
//
// Kept light because the GPU is shared with Ollama:
//  - one WebGL renderer for the whole page, moved between the landing page and
//    the student dashboard (only one WebGL context ever exists)
//  - low-poly meshes (about 3,000 triangles), particles and trail drawn as
//    instanced meshes (one draw call each), pixel ratio capped at 1.5, at most
//    30 frames a second
//  - no rendering while the tab is hidden or the scene is off-screen
//  - prefers-reduced-motion: a still frame (no game) that re-renders only on input
// Without WebGL 2, createTopicScene() returns null and the SVG fallback stays.

import * as THREE from '/static/vendor/three-0.187.0/three.module.js';

const MAX_PIXEL_RATIO = 1.5;
const FRAME_MS = 1000 / 30;
const AUTO_SPIN = 0.1;              // radians per second
const HOP_SECONDS = 1.3;            // runner travel time per link
const TRAIL_LENGTH = 12;
const FIT_RADIUS = 2.05;            // world radius kept inside the view
const PARTICLES_PER_LINK = 3;
const THREAT_GAP = [4.5, 8];        // seconds between threats
const THREAT_SECONDS = 7;           // drift time before a missed threat fades
const MAX_THREATS = 2;
const ZOOM_MIN = 0.8, ZOOM_MAX = 1.45;
const FOCUS_ZOOM = 1.3, FLY_SECONDS = 0.8, FOCUS_HOLD = 3.5;
const MASTERY_ACCURACY = 70, MASTERY_ATTEMPTS = 3;

const AQUA = 0x5CE1E6;
const CORAL = 0xFF7F6B;
const LINK = 0x4FAFA6;
const SPARK = 0x8EF0E2;
const MASTERY = 0x6EE7B7;
const CORE = 0x1E6F9F;

function hasWebGL2() {
  try {
    const canvas = document.createElement('canvas');
    return !!(window.WebGL2RenderingContext && canvas.getContext('webgl2'));
  } catch (e) {
    return false;
  }
}

function glowTexture() {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function labelTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 512; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = () => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = "700 60px 'Space Grotesk', 'Inter', system-ui, sans-serif";
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.strokeText(text, 256, 64);
    ctx.fillStyle = '#0F3B4C';
    ctx.fillText(text, 256, 64);
    tex.needsUpdate = true;
  };
  draw();
  return { tex, redraw: draw };
}

function shieldGeometry() {
  const s = new THREE.Shape();
  s.moveTo(0, 0.44);
  s.quadraticCurveTo(0.2, 0.38, 0.36, 0.36);
  s.lineTo(0.35, 0.04);
  s.quadraticCurveTo(0.32, -0.28, 0, -0.46);
  s.quadraticCurveTo(-0.32, -0.28, -0.35, 0.04);
  s.lineTo(-0.36, 0.36);
  s.quadraticCurveTo(-0.2, 0.38, 0, 0.44);
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.1, curveSegments: 5, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1,
  });
  g.center();
  return g;
}

const ease = t => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const rand = ([a, b]) => a + Math.random() * (b - a);

// topics: [{ name, color, pos: [x, y, z], tips: [...] }]
// links:  [[a, b], ...] where index topics.length is the core
export function createTopicScene(topics, links) {
  if (!hasWebGL2()) return null;

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  } catch (e) {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true');

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 60);
  let baseDistance = 7;
  let zoom = 1, zoomTarget = 1;
  const lookAt = new THREE.Vector3();        // where the camera points; moves to the focused node
  const lookWant = new THREE.Vector3();
  let focusIndex = -1;

  scene.add(new THREE.HemisphereLight(0xffffff, 0xd3eee8, 2.0));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(3, 4, 5);
  scene.add(sun);

  const rig = new THREE.Group();          // follows the mouse with a slight tilt
  scene.add(rig);
  const world = new THREE.Group();        // the spinning network
  world.rotation.x = 0.42;
  rig.add(world);

  const glow = glowTexture();
  const sprite = (color, opacity, scale) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color, transparent: true, opacity, depthWrite: false }));
    s.scale.setScalar(scale);
    return s;
  };

  const CORE_INDEX = topics.length;
  const points = topics.map(t => new THREE.Vector3(...t.pos)).concat([new THREE.Vector3(0, 0, 0)]);

  // ── Core: the HackRunner shield (faces the viewer, doesn't spin with the network) ──
  const core = new THREE.Group();
  rig.add(core);
  const shieldGeo = shieldGeometry();
  const shield = new THREE.Mesh(shieldGeo, new THREE.MeshPhongMaterial({ color: CORE, emissive: 0x0c3a55, flatShading: true, shininess: 40 }));
  const plate = new THREE.Mesh(shieldGeo, new THREE.MeshPhongMaterial({ color: 0x5CC8C0, emissive: 0x1b5e58, flatShading: true, shininess: 40 }));
  plate.scale.setScalar(0.62);
  plate.position.z = 0.07;
  const coreGlow = sprite(AQUA, 0.7, 1.9);
  coreGlow.position.z = -0.15;
  core.add(coreGlow, shield, plate);
  const label = labelTexture('HackRunner');
  const labelSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: label.tex, transparent: true, depthWrite: false, depthTest: false }));
  labelSprite.scale.set(1.25, 0.31, 1);
  labelSprite.position.set(0, -0.66, 0.3);
  labelSprite.renderOrder = 10;
  core.add(labelSprite);
  if (document.fonts && document.fonts.load) {
    document.fonts.load("700 60px 'Space Grotesk'").then(() => { label.redraw(); requestRender(); }).catch(() => {});
  }

  // ── Topic nodes: icosahedrons with one subdivision (80 triangles each), flat shaded ──
  const nodeGeometry = new THREE.IcosahedronGeometry(0.26, 1);
  const ringGeometry = new THREE.TorusGeometry(0.42, 0.022, 4, 28);
  const nodes = topics.map((t, i) => {
    const color = new THREE.Color(t.color);
    const mesh = new THREE.Mesh(nodeGeometry, new THREE.MeshPhongMaterial({
      color, emissive: color.clone().multiplyScalar(0.3), flatShading: true, shininess: 24,
    }));
    mesh.position.copy(points[i]);
    mesh.userData.index = i;
    const halo = sprite(color, 0.6, 1.15);
    mesh.add(halo);
    // Mastery: a glowing shield ring, turned to face the viewer every frame
    const mastery = new THREE.Group();
    const ring = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color: MASTERY, transparent: true, opacity: 0.95, depthWrite: false }));
    mastery.add(ring);
    mastery.visible = false;
    const ringGlow = sprite(MASTERY, 0.45, 1.5);
    ringGlow.visible = false;
    mesh.add(mastery, ringGlow);
    world.add(mesh);
    return { mesh, halo, mastery, ringGlow, scale: 1, pulse: 0, state: 'none' };
  });
  const pickTargets = nodes.map(n => n.mesh);

  // ── Links and the data particles flowing along them ──
  const linePositions = [];
  links.forEach(([a, b]) => linePositions.push(...points[a].toArray(), ...points[b].toArray()));
  const lineGeometry = new THREE.BufferGeometry();
  lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
  world.add(new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({ color: LINK, transparent: true, opacity: 0.55 })));

  const neighbours = points.map(() => []);
  links.forEach(([a, b]) => { neighbours[a].push(b); neighbours[b].push(a); });

  const m4 = new THREE.Matrix4();
  const q0 = new THREE.Quaternion();
  const s3 = new THREE.Vector3();
  const v3 = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const qa = new THREE.Quaternion();

  const particleCount = links.length * PARTICLES_PER_LINK;
  const particles = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.03, 0), new THREE.MeshBasicMaterial({ color: SPARK }), particleCount);
  particles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  particles.frustumCulled = false;
  world.add(particles);
  const particleState = Array.from({ length: particleCount }, (_, k) => ({
    link: Math.floor(k / PARTICLES_PER_LINK),
    t: (k % PARTICLES_PER_LINK) / PARTICLES_PER_LINK + Math.random() * 0.15,
    speed: 0.16 + Math.random() * 0.12,
    forward: Math.random() < 0.5,
  }));
  function updateParticles(dt) {
    particleState.forEach((p, k) => {
      p.t = (p.t + dt * p.speed) % 1;
      const [a, b] = links[p.link];
      v3.lerpVectors(points[a], points[b], p.forward ? p.t : 1 - p.t);
      s3.setScalar(0.35 + 0.65 * Math.sin(Math.PI * p.t));     // small near the ends
      particles.setMatrixAt(k, m4.compose(v3, q0, s3));
    });
    particles.instanceMatrix.needsUpdate = true;
  }

  // ── Runner: an aqua packet with a short light trail ──
  const packet = new THREE.Mesh(new THREE.IcosahedronGeometry(0.085, 1), new THREE.MeshBasicMaterial({ color: AQUA }));
  packet.add(sprite(AQUA, 0.95, 0.75));
  world.add(packet);
  const trail = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(0.055, 0),
    new THREE.MeshBasicMaterial({ color: AQUA, transparent: true, opacity: 0.45, depthWrite: false }),
    TRAIL_LENGTH,
  );
  trail.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  trail.frustumCulled = false;
  world.add(trail);
  const history = Array.from({ length: TRAIL_LENGTH * 2 }, () => new THREE.Vector3());

  let hopFrom = 0, hopTo = 1, hopT = 0;
  function setHop(from, to) { hopFrom = from; hopTo = to; hopT = 0; }
  setHop(0, neighbours[0][0]);
  packet.position.copy(points[0]);
  history.forEach(h => h.copy(packet.position));

  function updateRunner(dt) {
    hopT += dt / HOP_SECONDS;
    if (hopT >= 1) {
      if (hopTo < CORE_INDEX) nodes[hopTo].pulse = 1;
      else corePulse = 1;
      const options = neighbours[hopTo].filter(n => n !== hopFrom);
      setHop(hopTo, options.length ? options[Math.floor(Math.random() * options.length)] : hopFrom);
    }
    packet.position.lerpVectors(points[hopFrom], points[hopTo], ease(hopT));
    const oldest = history.pop();
    history.unshift(oldest.copy(packet.position));
    for (let i = 0; i < TRAIL_LENGTH; i++) {
      s3.setScalar(1 - i / (TRAIL_LENGTH + 1));
      trail.setMatrixAt(i, m4.compose(history[i * 2 + 1], q0, s3));
    }
    trail.instanceMatrix.needsUpdate = true;
  }

  // ── "Defend the network": coral threat orbs drift in; click one to block it ──
  const threatGeometry = new THREE.IcosahedronGeometry(0.075, 0);
  const hitGeometry = new THREE.SphereGeometry(0.26, 8, 6);       // generous, invisible click target
  const hitMaterial = new THREE.MeshBasicMaterial({ visible: false });
  const threats = Array.from({ length: MAX_THREATS }, (_, i) => {
    const mesh = new THREE.Mesh(threatGeometry, new THREE.MeshBasicMaterial({ color: CORAL, transparent: true, opacity: 0 }));
    const halo = sprite(CORAL, 0, 0.75);
    const hit = new THREE.Mesh(hitGeometry, hitMaterial);
    hit.userData.threat = i;
    mesh.add(halo, hit);
    mesh.visible = false;
    world.add(mesh);
    return { mesh, halo, hit, active: false, t: 0, target: 0, from: new THREE.Vector3(), to: new THREE.Vector3() };
  });
  const threatTargets = threats.map(t => t.hit);
  const UP = new THREE.Vector3(0, 1, 0);

  const ripples = Array.from({ length: 3 }, () => {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.15, 0.2, 32),
      new THREE.MeshBasicMaterial({ color: MASTERY, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }),
    );
    mesh.visible = false;
    scene.add(mesh);
    return { mesh, t: 1 };
  });

  let score = 0;
  let gameOn = true;
  try { gameOn = localStorage.getItem('hr-defend') !== 'off'; } catch (e) { /* storage blocked: default on */ }
  let spawnIn = 3;

  function spawnThreat() {
    const th = threats.find(x => !x.active);
    if (!th) return;
    th.target = Math.floor(Math.random() * topics.length);
    th.t = 0;
    th.active = true;
    th.to.copy(points[th.target]);
    th.from.set(points[th.target].x, 0, points[th.target].z).normalize().multiplyScalar(2.9)
      .applyAxisAngle(UP, (Math.random() - 0.5) * 0.9);
    th.from.y = points[th.target].y + (Math.random() - 0.5) * 1.4;
    th.mesh.position.copy(th.from);
    th.mesh.visible = true;
  }

  function clearThreats() {
    threats.forEach(th => { th.active = false; th.mesh.visible = false; });
  }

  function updateThreats(dt) {
    if (!gameOn) return;
    spawnIn -= dt;
    if (spawnIn <= 0) { spawnThreat(); spawnIn = rand(THREAT_GAP); }
    threats.forEach(th => {
      if (!th.active) return;
      th.t += dt / THREAT_SECONDS;
      const k = Math.min(th.t, 1);
      th.mesh.position.lerpVectors(th.from, th.to, (1 - Math.pow(1 - k, 2)) * 0.8);   // slows, stops short of the node
      th.mesh.rotation.x += dt * 1.4;
      th.mesh.rotation.y += dt;
      const alpha = Math.min(1, th.t / 0.12) * (th.t > 0.82 ? Math.max(0, (1 - th.t) / 0.18) : 1);
      th.mesh.material.opacity = alpha;
      th.halo.material.opacity = 0.75 * alpha;
      if (th.t >= 1) { th.active = false; th.mesh.visible = false; }   // missed: it just fades
    });
  }

  function updateRipples(dt) {
    ripples.forEach(r => {
      if (r.t >= 1) return;
      r.t = Math.min(1, r.t + dt / 0.7);
      r.mesh.scale.setScalar(1 + 3.4 * (1 - Math.pow(1 - r.t, 3)));
      r.mesh.material.opacity = 0.9 * (1 - r.t);
      r.mesh.quaternion.copy(camera.quaternion);
      if (r.t >= 1) r.mesh.visible = false;
    });
  }

  // ── DOM bits inside the current container: tooltip, score, game toggle, tip line ──
  let container = null;
  let onPick = null;
  let tip = null;
  let hud = null;
  let tipTimer = 0;

  function updateHud() {
    if (!hud) return;
    hud.root.hidden = reduced;
    container.classList.toggle('game-on', !reduced);   // the page hint mentions threats only when they exist
    hud.score.textContent = String(score);
    hud.button.textContent = gameOn ? 'Pause game' : 'Play: defend the network';
    hud.button.setAttribute('aria-pressed', String(gameOn));
  }

  function showTipLine(text) {
    if (!hud || !hud.line) return;
    hud.line.textContent = text;
    hud.line.classList.add('show');
    clearTimeout(tipTimer);
    tipTimer = setTimeout(() => hud && hud.line && hud.line.classList.remove('show'), 6000);
  }

  function blockThreat(th) {
    th.mesh.getWorldPosition(tmp);
    const r = ripples.find(x => x.t >= 1) || ripples[0];
    r.t = 0;
    r.mesh.position.copy(tmp);
    r.mesh.visible = true;
    th.active = false;
    th.mesh.visible = false;
    score += 1;
    nodes[th.target].pulse = 1;
    updateHud();
    const t = topics[th.target];
    const tips = t.tips || [];
    if (tips.length) showTipLine(`${t.name}: ${tips[Math.floor(Math.random() * tips.length)]}`);
  }

  // ── Real progress (logged-in student): mastery rings and gentle pulses ──
  let progress = null;
  function nodeLabel(i) {
    const name = topics[i].name;
    const p = progress && progress[name];
    if (!p) return name;
    return `${name} · ${p.unseen} question${p.unseen === 1 ? '' : 's'} available`;
  }

  // ── State ──
  let visible = false;
  let rafId = 0;
  let last = 0;
  let clock = 0;
  let corePulse = 0;
  let spinVelocity = 0;     // extra spin from dragging (inertia)
  let hovered = -1;
  let drag = null;
  let fly = null;           // camera flight towards a clicked node
  let focusHold = 0;
  const tilt = new THREE.Vector2(), tiltTarget = new THREE.Vector2();
  const pointers = new Map();
  let pinch = null;
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedQuery.matches;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  function resize() {
    if (!container) return;
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
    const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
    baseDistance = FIT_RADIUS / Math.sin(Math.min(vHalf, hHalf));
    camera.position.set(lookAt.x, lookAt.y, lookAt.z + baseDistance / zoom);
    camera.lookAt(lookAt);
    camera.updateProjectionMatrix();
    requestRender();
  }

  function animating() {
    return !!container && visible && !document.hidden && (!reduced || drag !== null);
  }

  function update(dt) {
    clock += dt;
    if (fly) {
      fly.t = reduced ? 1 : fly.t + dt / FLY_SECONDS;
      const e = ease(Math.min(fly.t, 1));
      world.rotation.y = fly.from + (fly.to - fly.from) * e;
      if (!reduced) zoomTarget = fly.zoomFrom + (FOCUS_ZOOM - fly.zoomFrom) * e;
      if (fly.t >= 1) {
        const i = fly.index;
        fly = null;
        focusHold = FOCUS_HOLD;
        if (tip) tip.classList.remove('show');   // the name stays visible in the Practice field
        if (onPick) onPick(topics[i].name);
      }
    } else if (!reduced) {
      if (focusHold > 0) {
        focusHold -= dt;
        if (focusHold <= 0) { zoomTarget = 1; focusIndex = -1; }
      } else {
        world.rotation.y += (AUTO_SPIN + spinVelocity) * dt;
      }
      spinVelocity *= Math.pow(0.04, dt);       // momentum fades out
    }

    zoom = reduced ? zoomTarget : zoom + (zoomTarget - zoom) * Math.min(1, dt * 6);
    // While a node is focused, aim at it so it is centred instead of cut off at the edge
    if (focusIndex >= 0) nodes[focusIndex].mesh.getWorldPosition(lookWant).multiplyScalar(0.8);
    else lookWant.set(0, 0, 0);
    if (reduced) lookAt.copy(lookWant); else lookAt.lerp(lookWant, Math.min(1, dt * 4));
    camera.position.set(lookAt.x, lookAt.y, lookAt.z + baseDistance / zoom);
    camera.lookAt(lookAt);

    if (!reduced) {
      tilt.lerp(tiltTarget, Math.min(1, dt * 4));
      rig.rotation.x = tilt.y;
      rig.rotation.y = tilt.x;
      updateParticles(dt);
      updateRunner(dt);
      updateThreats(dt);
      updateRipples(dt);
      core.rotation.y = Math.sin(clock * 0.6) * 0.35;
      corePulse = Math.max(0, corePulse - dt * 1.6);
      core.scale.setScalar(1 + corePulse * 0.08);
      coreGlow.material.opacity = 0.6 + 0.15 * Math.sin(clock * 1.7);
      trail.visible = true;
    } else {
      // Still version: particles spread along the links, runner parked mid-link, no trail, no game
      updateParticles(0);
      packet.position.lerpVectors(points[hopFrom], points[hopTo], 0.5);
      trail.visible = false;
      clearThreats();
    }

    nodes.forEach((n, i) => {
      const weakPulse = n.state === 'practise' && !reduced ? 0.06 * (0.5 + 0.5 * Math.sin(clock * 2.4 + i)) : 0;
      const target = (i === hovered ? 1.3 : 1) + (reduced ? 0 : n.pulse * 0.18) + weakPulse;
      n.scale = reduced ? target : n.scale + (target - n.scale) * Math.min(1, dt * 10);
      n.pulse = Math.max(0, n.pulse - dt * 1.6);
      n.mesh.scale.setScalar(n.scale);
      n.halo.material.opacity = n.state === 'practise' && !reduced ? 0.45 + 0.3 * (0.5 + 0.5 * Math.sin(clock * 2.4 + i)) : 0.6;
      if (n.state === 'mastered') n.ringGlow.material.opacity = reduced ? 0.45 : 0.35 + 0.15 * Math.sin(clock * 1.5 + i);
    });
  }

  function placeTip() {
    if (!tip || hovered < 0) return;
    nodes[hovered].mesh.getWorldPosition(tmp).project(camera);
    const x = (tmp.x + 1) / 2 * container.clientWidth;
    const y = (1 - tmp.y) / 2 * container.clientHeight - 14;
    tip.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  let frameCount = 0;     // rendered frames, for checking the frame cap and pausing
  function render() {
    frameCount++;
    // Mastery rings face the viewer whatever the network's rotation
    nodes.forEach(n => {
      if (!n.mastery.visible) return;
      n.mesh.getWorldQuaternion(qa);
      n.mastery.quaternion.copy(qa.invert().multiply(camera.quaternion));
    });
    renderer.render(scene, camera);
    placeTip();
  }

  function frame(now) {
    rafId = 0;
    if (!animating()) return;
    rafId = requestAnimationFrame(frame);
    if (now - last < FRAME_MS) return;
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    update(dt);
    render();
  }

  function start() {
    if (rafId || !animating()) return;
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  }

  let renderQueued = false;
  function requestRender() {
    if (animating()) { start(); return; }
    if (renderQueued || !container) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      if (!container) return;
      update(0);
      render();
    });
  }

  function setNdc(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
  }

  function pickNode(clientX, clientY) {
    setNdc(clientX, clientY);
    const hit = raycaster.intersectObjects(pickTargets, false)[0];
    return hit ? hit.object.userData.index : -1;
  }

  function pickThreat(clientX, clientY) {
    if (!gameOn || reduced) return null;
    setNdc(clientX, clientY);
    const hit = raycaster.intersectObjects(threatTargets, false).find(h => threats[h.object.userData.threat].active);
    return hit ? threats[hit.object.userData.threat] : null;
  }

  function setHovered(i) {
    if (i === hovered) return;
    hovered = i;
    if (tip) {
      if (i >= 0) tip.textContent = nodeLabel(i);
      tip.classList.toggle('show', i >= 0);
    }
    requestRender();
  }

  function flyTo(i) {
    const p = points[i];
    const cur = world.rotation.y;
    const want = Math.atan2(-p.x, p.z);                     // turns node i to face the camera
    const to = cur + Math.atan2(Math.sin(want - cur), Math.cos(want - cur));
    fly = { from: cur, to, t: 0, zoomFrom: zoomTarget, index: i };
    focusIndex = i;
    spinVelocity = 0;
    focusHold = 0;
    requestRender();
    start();
  }

  function setZoom(z) {
    zoomTarget = THREE.MathUtils.clamp(z, ZOOM_MIN, ZOOM_MAX);
    focusHold = 0;
    focusIndex = -1;
    requestRender();
  }

  // ── Pointer input: drag to rotate, hover for names, click to pick, pinch / ctrl+wheel to zoom ──
  canvas.addEventListener('pointerdown', e => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: zoomTarget };
      drag = null;
      canvas.classList.remove('dragging');
      return;
    }
    drag = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: 0, t: performance.now() };
    canvas.classList.add('dragging');
    start();
  });

  canvas.addEventListener('pointermove', e => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      setZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      return;
    }
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY));
      if (drag.moved > 6) {
        fly = null;
        if (focusHold > 0) { focusHold = 0; zoomTarget = 1; focusIndex = -1; }
        world.rotation.y += dx * 0.008;
        world.rotation.x = THREE.MathUtils.clamp(world.rotation.x + dy * 0.006, -0.6, 1.1);
        const now = performance.now();
        if (!reduced) spinVelocity = THREE.MathUtils.clamp((dx * 0.008) / Math.max((now - drag.t) / 1000, 0.008), -4, 4);
        drag.t = now;
        setHovered(-1);
      }
      requestRender();
    } else if (e.pointerType === 'mouse') {
      const rect = canvas.getBoundingClientRect();
      if (!reduced) tiltTarget.set(((e.clientX - rect.left) / rect.width - 0.5) * 0.3, ((e.clientY - rect.top) / rect.height - 0.5) * 0.18);
      const overThreat = !!pickThreat(e.clientX, e.clientY);
      const i = overThreat ? -1 : pickNode(e.clientX, e.clientY);
      setHovered(i);
      canvas.classList.toggle('pointing', overThreat || i >= 0);
    }
  });

  function endPointer(e, cancelled) {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) pinch = null;
      return;
    }
    if (!drag) return;
    const wasClick = !cancelled && drag.moved < 6;
    drag = null;
    canvas.classList.remove('dragging');
    if (wasClick) {
      const th = pickThreat(e.clientX, e.clientY);
      if (th) {
        blockThreat(th);
      } else {
        const i = pickNode(e.clientX, e.clientY);
        if (i >= 0) {
          setHovered(i);   // shows the name on touch screens too
          nodes[i].pulse = 1;
          flyTo(i);
        } else if (e.pointerType !== 'mouse') {
          setHovered(-1);
        }
      }
    }
    requestRender();
  }
  canvas.addEventListener('pointerup', e => endPointer(e, false));
  canvas.addEventListener('pointercancel', e => endPointer(e, true));
  canvas.addEventListener('pointerleave', e => {
    if (!drag && e.pointerType === 'mouse') {
      setHovered(-1);
      tiltTarget.set(0, 0);
      canvas.classList.remove('pointing');
    }
  });
  // Zoom only with ctrl + wheel (also a trackpad pinch), so normal scrolling still scrolls the page
  canvas.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoomTarget * Math.exp(-e.deltaY * 0.002));
  }, { passive: false });

  // ── Visibility: pause when hidden or off-screen ──
  const io = new IntersectionObserver(entries => {
    visible = entries.some(en => en.isIntersecting);
    if (visible) { resize(); start(); }
  });
  const ro = new ResizeObserver(() => resize());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
  reducedQuery.addEventListener('change', e => {
    reduced = e.matches;
    spinVelocity = 0;
    tiltTarget.set(0, 0); tilt.set(0, 0);
    rig.rotation.set(0, 0, 0);
    updateHud();
    requestRender();
    start();
  });

  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    if (container) container.classList.remove('webgl-on', 'game-on');   // show the SVG fallback
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    container = null;
  });

  function onGameButton() {
    gameOn = !gameOn;
    try { localStorage.setItem('hr-defend', gameOn ? 'on' : 'off'); } catch (e) { /* ignore */ }
    if (!gameOn) clearThreats();
    spawnIn = 2;
    updateHud();
    requestRender();
  }

  return {
    // Move the single canvas into `el`; onPick(topicName) is called after the camera flies to a clicked node.
    mount(el, options = {}) {
      if (!el) return;
      if (container && container !== el) {
        io.unobserve(container); ro.unobserve(container);
        container.classList.remove('webgl-on', 'game-on');
      }
      container = el;
      onPick = options.onPick || null;
      tip = el.querySelector('.scene-tip');
      const root = el.querySelector('.scene-hud');
      hud = root ? { root, score: root.querySelector('.scene-score b'), button: root.querySelector('.scene-game-btn'), line: el.querySelector('.scene-tipline') } : null;
      if (hud && !hud.button.dataset.bound) {
        hud.button.dataset.bound = '1';
        hud.button.addEventListener('click', onGameButton);
      }
      hovered = -1;
      fly = null;
      focusIndex = -1;
      focusHold = 0;
      zoomTarget = zoom = 1;
      if (tip) tip.classList.remove('show');
      el.appendChild(canvas);
      el.classList.add('webgl-on');
      updateHud();
      visible = false;
      io.observe(el); ro.observe(el);
      resize();
    },

    // progress: { [topicName]: { unseen, attempts, accuracy } } for the logged-in student, or null (logged out)
    setProgress(p) {
      progress = p;
      nodes.forEach((n, i) => {
        const s = p && p[topics[i].name];
        n.state = !p ? 'none'
          : s && s.attempts >= MASTERY_ATTEMPTS && s.accuracy >= MASTERY_ACCURACY ? 'mastered' : 'practise';
        n.mastery.visible = n.ringGlow.visible = n.state === 'mastered';
      });
      if (hovered >= 0 && tip) tip.textContent = nodeLabel(hovered);
      requestRender();
    },

    // For checks: what the scene is doing right now (threat and node positions in page pixels)
    debug() {
      const rect = canvas.getBoundingClientRect();
      const toPage = obj => {
        obj.getWorldPosition(tmp).project(camera);
        return { x: Math.round(rect.left + (tmp.x + 1) / 2 * rect.width), y: Math.round(rect.top + (1 - tmp.y) / 2 * rect.height) };
      };
      return {
        score, gameOn, reduced, frames: frameCount,
        threats: threats.filter(t => t.active).map(t => ({ ...toPage(t.mesh), target: topics[t.target].name, t: Math.round(t.t * 100) / 100 })),
        nodes: nodes.map((n, i) => ({ name: topics[i].name, ...toPage(n.mesh) })),
        states: nodes.map(n => n.state),
        pixelRatio: renderer.getPixelRatio(),
        triangles: renderer.info.render.triangles,
        calls: renderer.info.render.calls,
      };
    },
  };
}
