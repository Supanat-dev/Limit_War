// 3D open-arena renderer (Three.js). The server sends trigger events plus a
// coarse position sync each tick; this module simulates smooth movement,
// aggro chasing, combat stops, spawn/death FX and billboard HP bars locally.
import * as THREE from 'three';

const COLORS = {
  A: 0x2563eb, B: 0xf59e0b,
  me: 0x16a34a, enemy: 0xdc2626,
  laser: 0xef4444, firewall: 0x7c3aed,
  ground: 0xfafbfc, grid: 0xe5e9ef, gridCenter: 0xdfe4ea,
};

const UP = new THREE.Vector3(0, 1, 0);
const CORRECTION_SNAP = 10; // world units — beyond this we teleport instead of blending

// ---------- module state ----------
let renderer = null, scene = null, camera = null, canvas = null;
let running = false;
let lastFrame = 0;
let mode = 'team', youId = null, yourTeam = null;
let layout = null; // { size, baseRadius, wallRadius, combatRadius, bases: [...] }

const bases = new Map();   // defender -> { group, x, z, flash, coreMat }
const units = new Map();   // id -> unit render state (see spawnUnit)
const CAM_POS = new THREE.Vector3(160, 190, 160);
let camShake = 0;          // 0..1 — decays each frame, offsets the camera while > 0
const turrets = new Map(); // id -> { group, defender, x, z, laser, expiresAt }
const walls = new Map();   // defender -> { mesh, hp, maxHp }
let particles = [];        // death shards
let rings = [];            // expanding spawn/impact rings
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();

// ---------- scene setup ----------

function buildRenderer(el) {
  canvas = el;
  renderer = new THREE.WebGLRenderer({ canvas: el, antialias: true, alpha: false });
  renderer.setClearColor(0xffffff, 1);
  window.addEventListener('resize', resize);
}

function resize() {
  if (!renderer || !camera) return;
  const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  const aspect = w / h;
  // fit the whole arena square (with margin) whatever the aspect ratio
  const half = (layout ? layout.size : 220) * 0.56;
  if (aspect >= 1) {
    camera.top = half; camera.bottom = -half;
    camera.left = -half * aspect; camera.right = half * aspect;
  } else {
    camera.left = -half; camera.right = half;
    camera.top = half / aspect; camera.bottom = -half / aspect;
  }
  camera.updateProjectionMatrix();
}

function buildScene() {
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xffffff);

  camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 2000);
  camera.position.copy(CAM_POS); // isometric-style angle
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xdfe6ee, 1.15));
  const sun = new THREE.DirectionalLight(0xffffff, 1.3);
  sun.position.set(80, 160, 60);
  scene.add(sun);

  const size = layout.size;
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(size, size),
    new THREE.MeshStandardMaterial({ color: COLORS.ground, roughness: 1 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.05;
  scene.add(ground);

  const grid = new THREE.GridHelper(size, 22, COLORS.gridCenter, COLORS.grid);
  grid.position.y = 0;
  scene.add(grid);

  resize();
}

function disposeScene() {
  if (!scene) return;
  scene.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      mats.forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    }
  });
  scene = null;
}

// ---------- helpers ----------

function defenderColor(defender) {
  if (mode === 'team') return COLORS[defender] || COLORS.enemy;
  return defender === youId ? COLORS.me : COLORS.enemy;
}

function unitColor(u) {
  if (mode === 'team') return COLORS[u.team] || COLORS.enemy;
  return u.ownerId === youId ? COLORS.me : COLORS.enemy;
}

function makeNameSprite(text, isYou) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  const font = 'bold 26px system-ui, sans-serif';
  ctx.font = font;
  const w = Math.ceil(ctx.measureText(text).width) + 26;
  c.width = w; c.height = 42;
  ctx.font = font;
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.beginPath();
  ctx.roundRect(0, 0, w, 42, 12);
  ctx.fill();
  ctx.fillStyle = isYou ? '#16a34a' : '#334155';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, 22);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sp.scale.set(w / 2.1, 42 / 2.1, 1);
  return sp;
}

// ---------- bases ----------

function buildBases() {
  for (const b of layout.bases) addBase(b);
}

function addBase(b) {
  const color = defenderColor(b.defender);
  const group = new THREE.Group();
  const big = mode === 'team';
  const s = big ? 17 : 12;

  const bodyMat = new THREE.MeshStandardMaterial({
    color, flatShading: true, roughness: 0.55,
    emissive: color, emissiveIntensity: 0.12,
  });
  const body = new THREE.Mesh(new THREE.CylinderGeometry(s * 0.72, s, s * 1.3, 6), bodyMat);
  body.position.y = s * 0.65;
  group.add(body);

  const coreMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: color, emissiveIntensity: 0.9,
  });
  const core = new THREE.Mesh(new THREE.OctahedronGeometry(s * 0.42), coreMat);
  core.position.y = s * 1.75;
  group.add(core);

  if (b.name) {
    const label = makeNameSprite(b.defender === youId ? `${b.name} ⭐` : b.name, b.defender === youId);
    label.position.y = s * 2.9;
    group.add(label);
  }

  group.position.set(b.x, 0, b.z);
  scene.add(group);
  bases.set(b.defender, { group, x: b.x, z: b.z, flash: 0, coreMat, core, bodyMat, baseEmissive: 0.12 });
}

function removeBase(defender) {
  const b = bases.get(defender);
  if (!b) return;
  burstShards(b.x, 6, b.z, defenderColor(defender), 26);
  scene.remove(b.group);
  bases.delete(defender);
}

// ---------- units ----------

const UNIT_BUILDERS = {
  // Mini Drone — floating neon octahedron
  drone(color) {
    const m = new THREE.Mesh(
      new THREE.OctahedronGeometry(5),
      new THREE.MeshStandardMaterial({ color, flatShading: true, emissive: color, emissiveIntensity: 0.55, roughness: 0.4 })
    );
    m.position.y = 6;
    return { mesh: m, hover: true, barY: 13.5 };
  },
  // Shield Mech — heavy hexagonal prism
  mech(color) {
    const m = new THREE.Mesh(
      new THREE.CylinderGeometry(6.2, 7, 9, 6),
      new THREE.MeshStandardMaterial({ color, flatShading: true, emissive: color, emissiveIntensity: 0.18, roughness: 0.7 })
    );
    m.position.y = 4.5;
    return { mesh: m, hover: false, barY: 14 };
  },
  // Limit Breaker — massive floating monolith
  breaker(color) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(7, 18, 7),
      new THREE.MeshStandardMaterial({ color, flatShading: true, emissive: color, emissiveIntensity: 0.4, roughness: 0.35, metalness: 0.2 })
    );
    m.position.y = 12;
    return { mesh: m, hover: true, barY: 24 };
  },
};

function makeHpBar(width) {
  const group = new THREE.Group();
  const bg = new THREE.Mesh(
    new THREE.PlaneGeometry(width, 1.8),
    new THREE.MeshBasicMaterial({ color: 0x1f2937, transparent: true, opacity: 0.35, depthTest: false })
  );
  const fg = new THREE.Mesh(
    new THREE.PlaneGeometry(width, 1.8),
    new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false })
  );
  fg.position.z = 0.01;
  group.add(bg, fg);
  group.userData = { fg, width };
  return group;
}

function setHpBar(bar, frac) {
  const f = Math.max(0, Math.min(1, frac));
  const { fg, width } = bar.userData;
  fg.scale.x = Math.max(f, 0.001);
  fg.position.x = -width * (1 - f) / 2;
  fg.material.color.setHex(f > 0.5 ? 0x22c55e : f > 0.25 ? 0xf59e0b : 0xef4444);
}

function spawnUnit(ev) {
  const color = unitColor(ev);
  const built = UNIT_BUILDERS[ev.type] ? UNIT_BUILDERS[ev.type](color) : UNIT_BUILDERS.drone(color);
  const group = new THREE.Group();
  group.add(built.mesh);

  const bar = makeHpBar(12);
  bar.position.y = built.barY;
  group.add(bar);

  group.position.set(ev.x, 0, ev.z);
  group.scale.setScalar(0.001); // warp-in: grows to 1
  scene.add(group);

  units.set(ev.id, {
    id: ev.id, type: ev.type, ownerId: ev.ownerId, team: ev.team, defender: ev.defender,
    group, mesh: built.mesh, bar, hover: built.hover, hoverPhase: Math.random() * Math.PI * 2,
    x: ev.x, z: ev.z, sx: ev.x, sz: ev.z,
    speed: ev.speed, detect: ev.detect,
    hp: ev.hp, maxHp: ev.maxHp,
    state: 'MOVE', targetId: null,
    spawnT: 0, color,
  });

  spawnRing(ev.x, ev.z, color, 14);
}

function removeUnit(id, explodeAt) {
  const u = units.get(id);
  if (!u) return;
  if (explodeAt) burstShards(u.group.position.x, 4, u.group.position.z, u.color, 18);
  scene.remove(u.group);
  units.delete(id);
}

// ---------- turrets / walls ----------

function addTurret(ev) {
  const basePos = bases.get(ev.defender);
  if (!basePos) return;

  const colors = {
    1: 0xef4444, // Red
    2: 0xf59e0b, // Orange
    3: 0xa855f7  // Purple
  };
  const c = colors[ev.level] || colors[1];

  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x374151, flatShading: true, roughness: 0.6 });
  const stand = new THREE.Mesh(new THREE.CylinderGeometry(3, 4.2, 6, 6), mat);
  stand.position.y = 3;
  
  // Make higher level turrets slightly larger
  const scale = 1 + (ev.level - 1) * 0.15;
  group.scale.set(scale, scale, scale);

  const head = new THREE.Mesh(new THREE.SphereGeometry(2.8, 10, 8),
    new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.5 }));
  head.position.y = 7.5;
  group.add(stand, head);

  // sit next to the base, angled toward arena center
  const a = Math.atan2(-basePos.z, -basePos.x) + (Math.random() - 0.5) * 1.2;
  const x = basePos.x + Math.cos(a) * 14;
  const z = basePos.z + Math.sin(a) * 14;
  group.position.set(x, 0, z);
  scene.add(group);

  const laser = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
    new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 0.85 })
  );
  laser.visible = false;
  laser.frustumCulled = false;
  scene.add(laser);

  turrets.set(ev.id, { group, laser, defender: ev.defender, x, z, headY: 7.5 * scale });
}

function removeTurret(id) {
  const t = turrets.get(id);
  if (!t) return;
  scene.remove(t.group);
  scene.remove(t.laser);
  turrets.delete(id);
}

function addWall(ev) {
  const basePos = bases.get(ev.defender);
  if (!basePos) return;
  const r = layout.wallRadius;
  const mesh = new THREE.Mesh(
    new THREE.TorusGeometry(r, 2, 8, 40),
    new THREE.MeshStandardMaterial({
      color: COLORS.firewall, emissive: COLORS.firewall, emissiveIntensity: 0.5,
      transparent: true, opacity: 0.75, flatShading: true,
    })
  );
  mesh.rotation.x = Math.PI / 2;
  mesh.position.set(basePos.x, 1.2, basePos.z);
  scene.add(mesh);
  walls.set(ev.defender, { mesh, hp: ev.hp, maxHp: ev.maxHp });
}

function setWallHp(defender, hp) {
  const w = walls.get(defender);
  if (!w) return;
  w.hp = hp;
  w.mesh.material.opacity = 0.25 + 0.55 * (hp / w.maxHp);
}

function removeWall(defender, explode) {
  const w = walls.get(defender);
  if (!w) return;
  if (explode) burstShards(w.mesh.position.x, 2, w.mesh.position.z, COLORS.firewall, 24);
  scene.remove(w.mesh);
  walls.delete(defender);
}

// ---------- FX ----------

function burstShards(x, y, z, color, n = 16) {
  const geo = new THREE.TetrahedronGeometry(1.7);
  for (let i = 0; i < n; i++) {
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 }));
    m.position.set(x, y, z);
    const a = Math.random() * Math.PI * 2;
    const up = 6 + Math.random() * 16;
    const out = 8 + Math.random() * 22;
    particles.push({
      mesh: m, life: 0.8 + Math.random() * 0.4,
      vx: Math.cos(a) * out, vy: up, vz: Math.sin(a) * out,
      rx: (Math.random() - 0.5) * 10, rz: (Math.random() - 0.5) * 10,
    });
    scene.add(m);
  }
}

function spawnRing(x, z, color, maxR) {
  const mesh = new THREE.Mesh(
    new THREE.RingGeometry(0.6, 1.1, 40),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide })
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x, 0.15, z);
  scene.add(mesh);
  rings.push({ mesh, t: 0, maxR });
}

// ---------- per-frame simulation ----------

function unitDestination(u) {
  // aggro chase takes priority; otherwise march on the defender's base/wall
  if (u.targetId) {
    const t = units.get(u.targetId);
    if (t) return { x: t.x, z: t.z, stopAt: layout.combatRadius };
    u.targetId = null;
    u.state = 'MOVE';
  }
  const b = bases.get(u.defender);
  if (!b) return null;
  const stopAt = walls.has(u.defender) ? layout.wallRadius : layout.baseRadius;
  return { x: b.x, z: b.z, stopAt };
}

function stepUnit(u, dt, now) {
  // warp-in scale
  if (u.spawnT < 1) {
    u.spawnT = Math.min(1, u.spawnT + dt * 2.6);
    const s = 1 - Math.pow(1 - u.spawnT, 3); // ease-out cubic
    u.group.scale.setScalar(Math.max(s, 0.001));
  }

  // blend toward the latest server-synced position (drift correction)
  const errX = u.sx - u.x, errZ = u.sz - u.z;
  const err = Math.hypot(errX, errZ);
  if (err > CORRECTION_SNAP) { u.x = u.sx; u.z = u.sz; }
  else if (err > 0.01) { u.x += errX * Math.min(1, dt * 3); u.z += errZ * Math.min(1, dt * 3); }

  let moving = false;
  if (u.state !== 'ATTACK') {
    const dest = unitDestination(u);
    if (dest) {
      const dx = dest.x - u.x, dz = dest.z - u.z;
      const d = Math.hypot(dx, dz);
      if (d > dest.stopAt + 0.05) {
        const step = Math.min(u.speed * dt, d - dest.stopAt);
        u.x += (dx / d) * step;
        u.z += (dz / d) * step;
        moving = true;
        // smooth quaternion rotation to face the velocity vector
        tmpM.lookAt(tmpV.set(u.x, 0, u.z), new THREE.Vector3(dest.x, 0, dest.z), UP);
        tmpQ.setFromRotationMatrix(tmpM);
        u.group.quaternion.slerp(tmpQ, Math.min(1, dt * 8));
      }
    }
  }

  u.group.position.set(u.x, 0, u.z);

  // idle hover bob for floating meshes; attack pulse while fighting
  if (u.hover) {
    const baseY = u.type === 'breaker' ? 12 : 6;
    u.mesh.position.y = baseY + Math.sin(now / 320 + u.hoverPhase) * 0.7;
    u.mesh.rotation.y += dt * (moving ? 1.2 : 0.5);
  }
  if (u.state === 'ATTACK') {
    const p = 1 + Math.sin(now / 70) * 0.07;
    u.mesh.scale.setScalar(p);
    // clash sparks between the two fighters (throttled per unit)
    const foe = u.targetId ? units.get(u.targetId) : null;
    if (foe && Math.random() < dt * 4) {
      burstShards((u.x + foe.x) / 2, 4 + Math.random() * 3, (u.z + foe.z) / 2, u.color, 3);
    }
  } else if (u.mesh.scale.x !== 1) {
    u.mesh.scale.setScalar(1);
  }

  // billboard HP bar faces the (static) camera
  u.bar.quaternion.copy(camera.quaternion);
  setHpBar(u.bar, u.hp / u.maxHp);
}

function stepTurrets(now) {
  for (const t of turrets.values()) {
    // cosmetic laser: aim at the nearest unit attacking this base
    let best = Infinity, target = null;
    for (const u of units.values()) {
      if (u.defender !== t.defender) continue;
      const d = Math.hypot(u.x - t.x, u.z - t.z);
      if (d < best) { best = d; target = u; }
    }
    if (target && best < 75) {
      const pts = [new THREE.Vector3(t.x, t.headY, t.z), new THREE.Vector3(target.x, 5, target.z)];
      t.laser.geometry.setFromPoints(pts);
      t.laser.visible = true;
      t.laser.material.opacity = 0.35 + 0.5 * Math.abs(Math.sin(now / 90));
      t.group.lookAt(target.x, 0, target.z);
    } else {
      t.laser.visible = false;
    }
  }
}

function stepFx(dt) {
  particles = particles.filter((p) => {
    p.life -= dt;
    if (p.life <= 0) { scene.remove(p.mesh); p.mesh.material.dispose(); return false; }
    p.vy -= 40 * dt; // gravity
    p.mesh.position.x += p.vx * dt;
    p.mesh.position.y = Math.max(0.3, p.mesh.position.y + p.vy * dt);
    p.mesh.position.z += p.vz * dt;
    p.mesh.rotation.x += p.rx * dt;
    p.mesh.rotation.z += p.rz * dt;
    p.mesh.material.opacity = Math.min(1, p.life * 1.6);
    return true;
  });

  rings = rings.filter((r) => {
    r.t += dt * 2.2;
    if (r.t >= 1) { scene.remove(r.mesh); r.mesh.material.dispose(); return false; }
    const s = 1 + r.t * r.maxR;
    r.mesh.scale.setScalar(s);
    r.mesh.material.opacity = 0.9 * (1 - r.t);
    return true;
  });

  for (const b of bases.values()) {
    if (b.flash > 0) {
      b.flash = Math.max(0, b.flash - dt * 2.5);
      b.bodyMat.emissiveIntensity = b.baseEmissive + b.flash * 0.9;
      b.core.rotation.y += dt * 6;
    } else {
      b.core.rotation.y += dt * 0.8;
    }
  }
}

function frame(now) {
  if (!running) return;
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0);
  lastFrame = now;
  resize();
  for (const u of units.values()) stepUnit(u, dt, now);
  stepTurrets(now);
  stepFx(dt);
  // camera shake: random offset scaled by decaying intensity, snaps back when done
  if (camShake > 0) {
    camShake = Math.max(0, camShake - dt * 2.4);
    const s = camShake * camShake * 7;
    camera.position.set(
      CAM_POS.x + (Math.random() - 0.5) * s,
      CAM_POS.y + (Math.random() - 0.5) * s * 0.4,
      CAM_POS.z + (Math.random() - 0.5) * s
    );
    if (camShake === 0) camera.position.copy(CAM_POS);
  }
  renderer.render(scene, camera);
}

// ---------- public API ----------

export const Arena = {
  init(el) {
    buildRenderer(el);
  },

  startGame(opts) {
    mode = opts.mode;
    youId = opts.youId;
    yourTeam = opts.yourTeam;
    layout = opts.arena;

    this.stop();
    disposeScene();
    bases.clear(); units.clear(); turrets.clear(); walls.clear();
    particles = []; rings = [];
    camShake = 0;

    buildScene();
    buildBases();

    running = true;
    lastFrame = performance.now();
    requestAnimationFrame(frame);
  },

  stop() { running = false; },

  handleEvent(ev) {
    if (!scene) return;
    switch (ev.t) {
      case 'unit:spawn':
        spawnUnit(ev);
        break;

      case 'unit:aggro': {
        const u = units.get(ev.id);
        if (u) { u.targetId = ev.target; }
        break;
      }

      case 'combat:start': {
        const a = units.get(ev.a), b = units.get(ev.b);
        if (a) { a.state = 'ATTACK'; a.targetId = ev.b; }
        if (b && (!b.targetId || b.targetId === ev.a)) { b.state = 'ATTACK'; b.targetId = ev.a; }
        if (a && b) spawnRing((a.x + b.x) / 2, (a.z + b.z) / 2, 0xf59e0b, 6);
        break;
      }

      case 'unit:die': {
        const u = units.get(ev.id);
        if (u && ev.x !== undefined) { u.x = ev.x; u.z = ev.z; u.group.position.set(ev.x, 0, ev.z); }
        removeUnit(ev.id, true);
        // survivors that were fighting the dead unit resume marching
        for (const v of units.values()) {
          if (v.targetId === ev.id) { v.targetId = null; v.state = 'MOVE'; }
        }
        break;
      }

      case 'unit:hit': { // unit reached the base and delivered its damage
        const u = units.get(ev.id);
        if (u) {
          const b = bases.get(u.defender);
          if (b) { b.flash = 1; spawnRing(b.x, b.z, COLORS.enemy, 10); }
          burstShards(u.x, 3, u.z, u.color, 14);
          camShake = Math.min(1, camShake + (u.type === 'breaker' ? 0.9 : 0.4));
        }
        removeUnit(ev.id, false);
        break;
      }

      case 'sync': { // [numId, x, z, hp, numTargetId] — numeric IDs, prefix 'u' to match unit keys
        for (const [nid, x, z, hp, ntarget] of ev.units) {
          const u = units.get(`u${nid}`);
          if (!u) continue;
          u.sx = x; u.sz = z; u.hp = hp;
          u.targetId = ntarget ? `u${ntarget}` : null;
          if (!ntarget && u.state === 'ATTACK') u.state = 'MOVE';
        }
        break;
      }

      case 'turret:spawn':
        addTurret(ev);
        break;
      case 'turret:expire':
        removeTurret(ev.id);
        break;

      case 'wall:spawn':
        addWall(ev);
        break;
      case 'wall:hit':
        setWallHp(ev.defender, ev.hp);
        removeUnit(ev.unitId, true);
        break;
      case 'wall:destroyed':
        removeWall(ev.defender, true);
        removeUnit(ev.unitId, true);
        break;

      case 'base:hp': {
        const b = bases.get(ev.defender);
        if (b && !ev.heal) b.flash = 1;
        if (b && ev.heal) spawnRing(b.x, b.z, 0x22c55e, 12);
        break;
      }

      case 'player:eliminated': {
        removeBase(ev.id);
        for (const [id, u] of [...units]) {
          if (u.defender === ev.id) removeUnit(id, true);
        }
        for (const [id, t] of [...turrets]) {
          if (t.defender === ev.id) removeTurret(id);
        }
        removeWall(ev.id, false);
        break;
      }
    }
  },
};
