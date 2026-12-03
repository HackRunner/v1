// HackRunner topic network: six security topics as low-poly nodes, linked by
// thin lines, with a glowing "runner" packet hopping between them.
//
// Kept light because the GPU is shared with Ollama:
//  - one WebGL renderer for the whole page, moved between the landing page and
//    the student dashboard (only one WebGL context ever exists)
//  - about 2,000 triangles, pixel ratio capped at 1.5, at most 30 frames a second
//  - no rendering while the tab is hidden or the scene is off-screen
//  - prefers-reduced-motion: a still frame that re-renders only when dragged
// Without WebGL 2, createTopicScene() returns null and the SVG fallback stays.

import * as THREE from '/static/vendor/three-0.187.0/three.module.js';

const MAX_PIXEL_RATIO = 1.5;
const FRAME_MS = 1000 / 30;
const AUTO_SPIN = 0.12;          // radians per second
const HOP_SECONDS = 1.5;         // packet travel time per link
const TRAIL_LENGTH = 10;
const FIT_RADIUS = 1.85;         // world radius kept inside the view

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
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 50);
  camera.position.set(0, 0, 7);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xe8eef5, 2.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.5);
  sun.position.set(3, 4, 5);
  scene.add(sun);

  const world = new THREE.Group();
  world.rotation.x = 0.32;
  scene.add(world);

  const glow = glowTexture();

  // Nodes: icosahedrons with one subdivision (80 triangles each), flat shaded
  const nodeGeometry = new THREE.IcosahedronGeometry(0.3, 1);
  const nodes = topics.map((t, i) => {
    const mesh = new THREE.Mesh(
      nodeGeometry,
      new THREE.MeshPhongMaterial({ color: new THREE.Color(t.color), emissive: new THREE.Color(t.color).multiplyScalar(0.28), flatShading: true, shininess: 18 })
    );
    mesh.position.set(...t.pos);
    mesh.userData.index = i;
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: new THREE.Color(t.color), transparent: true, opacity: 0.7, depthWrite: false,
    }));
    halo.scale.setScalar(1.25);
    mesh.add(halo);
    world.add(mesh);
    return { mesh, halo, scale: 1, pulse: 0 };
  });
  const pickTargets = nodes.map(n => n.mesh);

  // Links
  const linePositions = [];
  links.forEach(([a, b]) => linePositions.push(...topics[a].pos, ...topics[b].pos));
  const lineGeometry = new THREE.BufferGeometry();
  lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(linePositions, 3));
  world.add(new THREE.LineSegments(lineGeometry, new THREE.LineBasicMaterial({ color: 0x8fa9c4, transparent: true, opacity: 0.6 })));

  const neighbours = topics.map(() => []);
  links.forEach(([a, b]) => { neighbours[a].push(b); neighbours[b].push(a); });

  // Runner packet with a short fading trail
  const packet = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 8), new THREE.MeshBasicMaterial({ color: 0x3b6ea8 }));
  const packetGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: 0x5b8fd0, transparent: true, opacity: 0.85, depthWrite: false }));
  packetGlow.scale.setScalar(0.8);
  packet.add(packetGlow);
  world.add(packet);
  const trail = Array.from({ length: TRAIL_LENGTH }, (_, i) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glow, color: 0x7aa6d6, transparent: true, depthWrite: false,
      opacity: 0.45 * (1 - i / TRAIL_LENGTH),
    }));
    s.scale.setScalar(0.4 * (1 - i / (TRAIL_LENGTH + 2)));
    world.add(s);
    return s;
  });
  const history = [];

  let hopFrom = 0;
  let hopTo = neighbours[0][0];
  let hopT = 0;
  const pFrom = new THREE.Vector3(), pTo = new THREE.Vector3(), pCtrl = new THREE.Vector3();
  const curve = new THREE.QuadraticBezierCurve3(pFrom, pCtrl, pTo);
  function setHop(from, to) {
    hopFrom = from; hopTo = to; hopT = 0;
    pFrom.set(...topics[from].pos);
    pTo.set(...topics[to].pos);
    pCtrl.addVectors(pFrom, pTo).multiplyScalar(0.5 * 1.3);   // bow the path outwards a little
  }
  setHop(0, neighbours[0][0]);
  packet.position.copy(pFrom);

  // ── State ──
  let container = null;
  let onPick = null;
  let tip = null;
  let visible = false;
  let rafId = 0;
  let last = 0;
  let spinVelocity = 0;     // extra spin from dragging (inertia)
  let hovered = -1;
  let drag = null;
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let reduced = reducedQuery.matches;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const tmp = new THREE.Vector3();

  function resize() {
    if (!container) return;
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const vHalf = THREE.MathUtils.degToRad(camera.fov / 2);
    const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
    camera.position.z = FIT_RADIUS / Math.sin(Math.min(vHalf, hHalf));
    camera.updateProjectionMatrix();
    requestRender();
  }

  function animating() {
    return !!container && visible && !document.hidden && (!reduced || drag !== null);
  }

  function update(dt) {
    if (!reduced) {
      world.rotation.y += (AUTO_SPIN + spinVelocity) * dt;
      spinVelocity *= Math.pow(0.04, dt);       // inertia fades out
      hopT += dt / HOP_SECONDS;
      if (hopT >= 1) {
        nodes[hopTo].pulse = 1;
        const options = neighbours[hopTo].filter(n => n !== hopFrom);
        setHop(hopTo, options[Math.floor(Math.random() * options.length)]);
      }
      const t = hopT < 0.5 ? 2 * hopT * hopT : 1 - Math.pow(-2 * hopT + 2, 2) / 2;   // ease in-out
      curve.getPoint(t, packet.position);
      history.unshift(packet.position.clone());
      if (history.length > TRAIL_LENGTH * 2) history.length = TRAIL_LENGTH * 2;
      trail.forEach((s, i) => {
        const p = history[i * 2 + 1];
        s.visible = !!p;
        if (p) s.position.copy(p);
      });
    } else {
      // Still version: packet parked halfway along a link, no trail
      curve.getPoint(0.5, packet.position);
      trail.forEach(s => { s.visible = false; });
    }
    nodes.forEach((n, i) => {
      const target = (i === hovered ? 1.3 : 1) + (reduced ? 0 : n.pulse * 0.18);
      n.scale = reduced ? target : n.scale + (target - n.scale) * Math.min(1, dt * 10);
      n.pulse = Math.max(0, n.pulse - dt * 1.6);
      n.mesh.scale.setScalar(n.scale);
    });
  }

  function placeTip() {
    if (!tip || hovered < 0) return;
    nodes[hovered].mesh.getWorldPosition(tmp).project(camera);
    const x = (tmp.x + 1) / 2 * container.clientWidth;
    const y = (1 - tmp.y) / 2 * container.clientHeight - 14;
    tip.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
  }

  function render() {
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

  function pickAt(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObjects(pickTargets, false)[0];
    return hit ? hit.object.userData.index : -1;
  }

  function setHovered(i) {
    if (i === hovered) return;
    hovered = i;
    canvas.classList.toggle('pointing', i >= 0 && !drag);
    if (tip) {
      if (i >= 0) tip.textContent = topics[i].name;
      tip.classList.toggle('show', i >= 0);
    }
    requestRender();
  }

  // ── Pointer input: drag to rotate, hover for names, click to pick ──
  canvas.addEventListener('pointerdown', e => {
    drag = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: 0, t: performance.now() };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
    start();
  });
  canvas.addEventListener('pointermove', e => {
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.x = e.clientX; drag.y = e.clientY;
      drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY));
      world.rotation.y += dx * 0.008;
      world.rotation.x = THREE.MathUtils.clamp(world.rotation.x + dy * 0.006, -0.9, 1.1);
      const now = performance.now();
      if (!reduced) spinVelocity = THREE.MathUtils.clamp((dx * 0.008) / Math.max((now - drag.t) / 1000, 0.008), -4, 4);
      drag.t = now;
      if (drag.moved > 6) setHovered(-1);
      requestRender();
    } else if (e.pointerType === 'mouse') {
      setHovered(pickAt(e.clientX, e.clientY));
    }
  });
  function endDrag(e, cancelled) {
    if (!drag) return;
    const wasClick = !cancelled && drag.moved < 6;
    drag = null;
    canvas.classList.remove('dragging');
    if (wasClick) {
      const i = pickAt(e.clientX, e.clientY);
      if (i >= 0) {
        setHovered(i);   // shows the name on touch screens too
        nodes[i].pulse = 1;
        if (onPick) onPick(topics[i].name);
      } else if (e.pointerType !== 'mouse') {
        setHovered(-1);
      }
    }
    requestRender();
  }
  canvas.addEventListener('pointerup', e => endDrag(e, false));
  canvas.addEventListener('pointercancel', e => endDrag(e, true));
  canvas.addEventListener('pointerleave', e => { if (!drag && e.pointerType === 'mouse') setHovered(-1); });

  // ── Visibility: pause when hidden or off-screen ──
  const io = new IntersectionObserver(entries => {
    visible = entries.some(en => en.isIntersecting);
    if (visible) { resize(); start(); }
  });
  const ro = new ResizeObserver(() => resize());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) start(); });
  reducedQuery.addEventListener('change', e => { reduced = e.matches; spinVelocity = 0; requestRender(); start(); });

  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault();
    if (container) container.classList.remove('webgl-on');   // show the SVG fallback
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    container = null;
  });

  return {
    // Move the single canvas into `el`; onPick(topicName) is called when a node is clicked.
    mount(el, options = {}) {
      if (!el) return;
      if (container && container !== el) {
        io.unobserve(container); ro.unobserve(container);
        container.classList.remove('webgl-on');
      }
      container = el;
      onPick = options.onPick || null;
      tip = el.querySelector('.scene-tip');
      hovered = -1;
      if (tip) tip.classList.remove('show');
      el.appendChild(canvas);
      el.classList.add('webgl-on');
      visible = false;
      io.observe(el); ro.observe(el);
      resize();
    },
  };
}
