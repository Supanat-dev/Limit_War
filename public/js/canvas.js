// Arena renderer — all movement is simulated locally from trigger events.
// The server only tells us WHEN things spawn/die/arrive; we animate in between.
const Arena = (() => {
  let canvas, ctx;
  let mode = 'team';
  let youId = null;
  let yourTeam = null;

  const units = new Map();    // id -> { type, defender, ownerId, team, travel, progress, lane }
  const turrets = new Map();  // id -> { defender, expiresAt, lane }
  const walls = new Map();    // defender -> { hp, maxHp } — blocks arrivals until destroyed
  let particles = [];
  let baseFlash = { left: 0, right: 0 };
  let lastFrame = 0;
  let running = false;

  const COLORS = {
    A: '#2563eb', B: '#f59e0b',
    me: '#16a34a', enemy: '#dc2626',
    laser: '#ef4444', firewall: '#7c3aed',
  };

  const UNIT_STYLE = {
    drone:   { r: 7,  shape: 'circle'  },
    mech:    { r: 12, shape: 'square'  },
    breaker: { r: 16, shape: 'diamond' },
  };

  function laneOf(id) {
    let h = 0;
    for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return h % 5; // 5 lanes
  }

  function resize() {
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function laneY(lane) {
    const h = canvas.clientHeight;
    const top = h * 0.3, bottom = h * 0.92;
    return top + ((bottom - top) * (lane + 0.5)) / 5;
  }

  // Screen-space endpoints for a unit's journey (depends on mode + perspective).
  // If the defender still has a wall up, the unit stops there instead of reaching the base.
  function unitPath(u) {
    const w = canvas.clientWidth;
    const L = w * 0.06, R = w * 0.94;
    let path;
    if (mode === 'team') {
      // attacking base B (right side) → move left-to-right; attacking A → opposite
      path = u.defender === 'B' ? { x0: L, x1: R } : { x0: R, x1: L };
    } else if (u.defender === youId) {
      // solo: things attacking YOU come from the right toward your base (left)
      path = { x0: R, x1: L };
    } else {
      // your outgoing units march off to the right
      path = { x0: L, x1: R };
    }
    if (walls.has(u.defender)) path.x1 = wallX(u.defender);
    return path;
  }

  function unitVisible(u) {
    if (mode === 'team') return true;
    return u.defender === youId || u.ownerId === youId;
  }

  function unitColor(u) {
    if (mode === 'team') return COLORS[u.team] || COLORS.enemy;
    return u.ownerId === youId ? COLORS.me : COLORS.enemy;
  }

  function unitPos(u) {
    const { x0, x1 } = unitPath(u);
    const p = Math.min(1, u.progress);
    return { x: x0 + (x1 - x0) * p, y: laneY(u.lane) };
  }

  function spawnParticles(x, y, color, n = 12) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 40 + Math.random() * 90;
      particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5, color });
    }
  }

  // ---------- drawing ----------

  function drawBase(x, isLeft, color, flash) {
    const h = canvas.clientHeight;
    const bw = 14, bh = h * 0.55;
    ctx.save();
    if (flash > 0) {
      ctx.shadowColor = COLORS.enemy;
      ctx.shadowBlur = 20 * flash;
    }
    ctx.fillStyle = color;
    ctx.beginPath();
    const bx = isLeft ? x - bw / 2 : x - bw / 2;
    ctx.roundRect(bx, h * 0.28, bw, bh, 4);
    ctx.fill();
    // small "core"
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, h * 0.28 + bh / 2, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawUnit(u) {
    const { x, y } = unitPos(u);
    const st = UNIT_STYLE[u.type] || UNIT_STYLE.drone;
    const c = unitColor(u);
    ctx.save();
    ctx.fillStyle = c;
    ctx.strokeStyle = c;
    if (st.shape === 'circle') {
      ctx.beginPath();
      ctx.arc(x, y, st.r, 0, Math.PI * 2);
      ctx.fill();
    } else if (st.shape === 'square') {
      ctx.beginPath();
      ctx.roundRect(x - st.r, y - st.r, st.r * 2, st.r * 2, 3);
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.moveTo(x, y - st.r);
      ctx.lineTo(x + st.r, y);
      ctx.lineTo(x, y + st.r);
      ctx.lineTo(x - st.r, y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return { x, y };
  }

  function defenderSide(defender) {
    // which screen side does this defender's base sit on?
    if (mode === 'team') return defender === 'A' ? 'left' : 'right';
    return defender === youId ? 'left' : 'right';
  }

  function drawTurret(t) {
    const w = canvas.clientWidth;
    const side = defenderSide(t.defender);
    if (mode === 'solo' && t.defender !== youId) return null; // only render your own defenses
    const x = side === 'left' ? w * 0.12 : w * 0.88;
    const y = laneY(t.lane);
    ctx.save();
    ctx.fillStyle = '#374151';
    ctx.beginPath();
    ctx.roundRect(x - 6, y - 6, 12, 12, 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y - 8, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return { x, y: y - 8 };
  }

  function wallX(defender) {
    const w = canvas.clientWidth;
    const side = defenderSide(defender);
    return side === 'left' ? w * 0.16 : w * 0.84;
  }

  function drawWall(defender, wall) {
    if (mode === 'solo' && defender !== youId) return; // only render your own defenses
    const h = canvas.clientHeight;
    const x = wallX(defender);
    const frac = Math.max(0, wall.hp / wall.maxHp);
    ctx.save();
    ctx.strokeStyle = frac > 0.4 ? COLORS.firewall : COLORS.enemy;
    ctx.lineWidth = 4;
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(x, h * 0.26);
    ctx.lineTo(x, h * 0.95);
    ctx.stroke();
    // HP-proportional solid segment on top of the faint full-height guide
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 5;
    const top = h * 0.95 - (h * 0.95 - h * 0.26) * frac;
    ctx.beginPath();
    ctx.moveTo(x, top);
    ctx.lineTo(x, h * 0.95);
    ctx.stroke();
    ctx.restore();
  }

  // ---------- main loop ----------

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - lastFrame) / 1000 || 0);
    lastFrame = now;
    resize();
    const w = canvas.clientWidth, h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);

    // lane guides
    ctx.save();
    ctx.strokeStyle = '#eceff3';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i++) {
      const y = laneY(i);
      ctx.beginPath();
      ctx.moveTo(w * 0.06, y);
      ctx.lineTo(w * 0.94, y);
      ctx.stroke();
    }
    ctx.restore();

    // bases
    baseFlash.left = Math.max(0, baseFlash.left - dt * 2);
    baseFlash.right = Math.max(0, baseFlash.right - dt * 2);
    if (mode === 'team') {
      drawBase(w * 0.06, true, COLORS.A, baseFlash.left);
      drawBase(w * 0.94, false, COLORS.B, baseFlash.right);
    } else {
      drawBase(w * 0.06, true, COLORS.me, baseFlash.left);
    }

    // walls
    for (const [defender, wall] of walls) drawWall(defender, wall);

    // advance + draw units; remember frontmost per defender for laser targeting
    const frontmost = new Map();
    for (const u of units.values()) {
      u.progress += dt / u.travel;
      if (!unitVisible(u)) continue;
      const pos = drawUnit(u);
      const f = frontmost.get(u.defender);
      if (!f || u.progress > f.progress) frontmost.set(u.defender, { progress: u.progress, pos });
    }

    // turrets + lasers
    const nowMs = Date.now();
    for (const t of turrets.values()) {
      if (t.expiresAt <= nowMs) continue;
      const muzzle = drawTurret(t);
      if (!muzzle) continue;
      const target = frontmost.get(t.defender);
      if (target) {
        ctx.save();
        ctx.strokeStyle = COLORS.laser;
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(performance.now() / 60);
        ctx.beginPath();
        ctx.moveTo(muzzle.x, muzzle.y);
        ctx.lineTo(target.pos.x, target.pos.y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // particles
    particles = particles.filter((p) => {
      p.life -= dt;
      if (p.life <= 0) return false;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life * 2);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
      ctx.restore();
      return true;
    });

    requestAnimationFrame(frame);
  }

  // ---------- public API ----------

  return {
    init(el) {
      canvas = el;
      ctx = canvas.getContext('2d');
      window.addEventListener('resize', resize);
    },
    startGame(opts) {
      mode = opts.mode;
      youId = opts.youId;
      yourTeam = opts.yourTeam;
      units.clear();
      turrets.clear();
      walls.clear();
      particles = [];
      baseFlash = { left: 0, right: 0 };
      running = true;
      lastFrame = performance.now();
      requestAnimationFrame(frame);
    },
    stop() { running = false; },
    handleEvent(ev) {
      switch (ev.t) {
        case 'unit:spawn':
          units.set(ev.id, {
            id: ev.id, type: ev.type, defender: ev.defender,
            ownerId: ev.ownerId, team: ev.team,
            travel: ev.travel, progress: 0, lane: laneOf(ev.id),
          });
          break;
        case 'unit:die': {
          const u = units.get(ev.id);
          if (u && unitVisible(u)) {
            const { x, y } = unitPos(u);
            spawnParticles(x, y, unitColor(u));
          }
          units.delete(ev.id);
          break;
        }
        case 'unit:hit': {
          const u = units.get(ev.id);
          if (u && unitVisible(u)) {
            const side = defenderSide(u.defender);
            baseFlash[side] = 1;
            const { y } = unitPos(u);
            const w = canvas.clientWidth;
            spawnParticles(side === 'left' ? w * 0.06 : w * 0.94, y, COLORS.enemy, 16);
          }
          units.delete(ev.id);
          break;
        }
        case 'turret:spawn':
          turrets.set(ev.id, {
            defender: ev.defender,
            expiresAt: Date.now() + ev.duration * 1000,
            lane: laneOf(ev.id),
          });
          break;
        case 'turret:expire':
          turrets.delete(ev.id);
          break;
        case 'wall:spawn':
          walls.set(ev.defender, { hp: ev.hp, maxHp: ev.maxHp });
          break;
        case 'wall:hit': {
          const wall = walls.get(ev.defender);
          if (wall) wall.hp = ev.hp;
          const u = units.get(ev.unitId);
          const y = laneY(u ? u.lane : laneOf(ev.id));
          units.delete(ev.unitId);
          if (mode !== 'solo' || ev.defender === youId) spawnParticles(wallX(ev.defender), y, COLORS.firewall, 10);
          break;
        }
        case 'wall:destroyed': {
          const u = units.get(ev.unitId);
          const y = laneY(u ? u.lane : laneOf(ev.id));
          units.delete(ev.unitId);
          walls.delete(ev.defender);
          if (mode !== 'solo' || ev.defender === youId) spawnParticles(wallX(ev.defender), y, COLORS.enemy, 22);
          break;
        }
        case 'player:eliminated':
          // drop everything attacking or defending the dead player
          for (const [id, u] of units) {
            if (u.defender === ev.id) units.delete(id);
          }
          for (const [id, t] of turrets) {
            if (t.defender === ev.id) turrets.delete(id);
          }
          walls.delete(ev.id);
          break;
      }
    },
  };
})();
