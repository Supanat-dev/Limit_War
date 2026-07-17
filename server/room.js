// Room: in-memory, server-authoritative game state + coarse tick loop.
// Units live on a flat XZ plane. The server simulates movement, aggro chasing
// and unit-vs-unit combat at TICK_MS resolution and broadcasts trigger events
// (spawn / aggro / combat / death / base hits) plus a compact position sync
// each tick. Clients animate smoothly in between — no per-frame streaming.

const { SHOP, GAME, ARENA } = require('./constants');
const { generateQuestion, checkTypedAnswer } = require('./mathEngine');

let unitIdCounter = 1;

function dist2d(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

class Room {
  constructor(io, code, hostId) {
    this.io = io;
    this.code = code;
    this.hostId = hostId;
    this.mode = 'team'; // 'team' | 'solo'
    this.state = 'lobby'; // 'lobby' | 'playing' | 'ended'
    this.players = new Map(); // socketId -> player
    this.teams = null;
    this.units = new Map(); // unitId -> unit (positional, see spawnUnit)
    this.turrets = []; // { id, defender, dps, expiresAt }
    this.walls = new Map(); // defender -> { id, hp, maxHp } — ring blocking the base until destroyed
    this.wallCooldowns = new Map(); // defender -> timestamp (ms) — when the next purchase is allowed
    this.basePos = new Map(); // defender ('A'|'B'|playerId) -> { x, z }
    this.loop = null;
    this.countdownTimer = null;
    this.eliminationOrder = []; // solo mode — ids in the order players were knocked out
  }

  // ---------- lobby ----------

  addPlayer(id, name) {
    this.players.set(id, {
      id,
      name,
      team: null,
      coins: GAME.START_COINS,
      baseHp: 0,
      maxBaseHp: 0,
      alive: true,
      locks: { 1: 0, 2: 0, 3: 0, type: 0 }, // per-level cooldown — locking one level leaves others playable
      itemCooldowns: {}, // itemId -> expiry ms — per-player shop cooldown (repair/fog/shuffle)
      question: null, // { public, secret }
      stats: { correct: 0, wrong: 0, coinsEarned: 0, unitsSent: 0 },
    });
  }

  lobbyState() {
    return {
      code: this.code,
      hostId: this.hostId,
      mode: this.mode,
      state: this.state,
      players: [...this.players.values()].map((p) => ({ id: p.id, name: p.name })),
    };
  }

  broadcastLobby() {
    this.io.to(this.code).emit('room:state', this.lobbyState());
  }

  // ---------- game start ----------

  start() {
    if (this.state !== 'lobby') return { error: 'already_started' };
    if (this.players.size < GAME.MIN_PLAYERS) return { error: 'not_enough_players' };
    this.state = 'countdown'; // ticks/buying/answers stay locked out until the countdown ends

    const list = [...this.players.values()];
    if (this.mode === 'team') {
      // balanced random split into 2 teams
      const shuffled = list.slice().sort(() => Math.random() - 0.5);
      shuffled.forEach((p, i) => { p.team = i % 2 === 0 ? 'A' : 'B'; });
      const sizeA = shuffled.filter((p) => p.team === 'A').length;
      const sizeB = shuffled.filter((p) => p.team === 'B').length;
      const hpA = GAME.TEAM_BASE_HP_PER_PLAYER * sizeA;
      const hpB = GAME.TEAM_BASE_HP_PER_PLAYER * sizeB;
      this.teams = {
        A: { hp: hpA, maxHp: hpA },
        B: { hp: hpB, maxHp: hpB },
      };
      this.basePos.set('A', { x: -ARENA.TEAM_BASE_X, z: 0 });
      this.basePos.set('B', { x: ARENA.TEAM_BASE_X, z: 0 });
    } else {
      // solo: bases evenly spaced on a circle — scale radius so bases never overlap
      // Each base needs ~45 units of arc length to avoid visual overlap
      // (baseRadius 10 + wallRadius 20 + margin on each side)
      const minSpacing = 45;
      const dynamicRadius = Math.max(ARENA.SOLO_RADIUS, (list.length * minSpacing) / (2 * Math.PI));
      this.soloRadius = dynamicRadius;
      list.forEach((p, i) => {
        p.baseHp = GAME.SOLO_BASE_HP;
        p.maxBaseHp = GAME.SOLO_BASE_HP;
        const a = (i / list.length) * Math.PI * 2;
        this.basePos.set(p.id, {
          x: Math.round(Math.cos(a) * dynamicRadius * 100) / 100,
          z: Math.round(Math.sin(a) * dynamicRadius * 100) / 100,
        });
      });
    }

    const publicPlayers = list.map((p) => ({
      id: p.id, name: p.name, team: p.team,
      hp: p.baseHp, maxHp: p.maxBaseHp, alive: true,
    }));

    // dynamic arena size: expand when solo radius grows beyond the default
    const arenaSize = this.mode === 'solo' && this.soloRadius
      ? Math.max(ARENA.SIZE, this.soloRadius * 2 + 40)
      : ARENA.SIZE;

    const arena = {
      size: arenaSize,
      baseRadius: ARENA.BASE_RADIUS,
      wallRadius: ARENA.WALL_RADIUS,
      combatRadius: ARENA.COMBAT_RADIUS,
      bases: [...this.basePos.entries()].map(([defender, pos]) => ({
        defender, x: pos.x, z: pos.z,
        name: this.players.has(defender) ? this.players.get(defender).name : null,
      })),
    };

    for (const p of list) {
      this.io.to(p.id).emit('game:start', {
        mode: this.mode,
        shop: SHOP,
        arena,
        you: p.id,
        coins: p.coins,
        players: publicPlayers,
        teams: this.teams,
        countdownMs: GAME.COUNTDOWN_MS,
      });
    }

    this.countdownTimer = setTimeout(() => {
      this.countdownTimer = null;
      this.state = 'playing';
      this.io.to(this.code).emit('game:go');
      this.loop = setInterval(() => {
        try {
          this.tick();
        } catch (err) {
          console.error(`[room ${this.code}] tick error`, err);
        }
      }, GAME.TICK_MS);
    }, GAME.COUNTDOWN_MS);
    return { ok: true };
  }

  // ---------- math ----------

  requestQuestion(playerId, level) {
    const p = this.players.get(playerId);
    // eliminated solo players may keep answering for practice (no reward) — see answerQuestion()
    if (!p || this.state !== 'playing') return { error: 'invalid' };
    const lockedUntil = p.locks[level] || 0;
    if (Date.now() < lockedUntil) return { error: 'locked', level, lockedMs: lockedUntil - Date.now() };
    const q = generateQuestion(level);
    if (!q) return { error: 'bad_level' };
    p.question = q;
    return { ok: true, question: q.public };
  }

  answerQuestion(playerId, qid, answer) {
    const p = this.players.get(playerId);
    if (!p || this.state !== 'playing') return { error: 'invalid' };
    if (!p.question || p.question.public.qid !== qid) return { error: 'no_question' };

    const { public: pub, secret } = p.question;
    p.question = null;

    const lockedUntil = p.locks[pub.level] || 0;
    if (Date.now() < lockedUntil) return { error: 'locked', level: pub.level, lockedMs: lockedUntil - Date.now() };

    let correct;
    if (pub.level === 'type') {
      correct = checkTypedAnswer(secret, answer);
    } else {
      correct = Number(answer) === secret.correctIndex;
    }

    p.locks[pub.level] = Date.now() + secret.penalty;

    if (correct) {
      // eliminated players (solo) practice for free — no base left to spend coins on
      const reward = p.alive ? secret.reward : 0;
      p.coins += reward;
      p.stats.correct++;
      p.stats.coinsEarned += reward;
      return {
        ok: true, correct: true, reward, coins: p.coins,
        level: pub.level, lockedMs: secret.penalty, practice: !p.alive,
      };
    }
    p.stats.wrong++;
    return {
      ok: true, correct: false, level: pub.level, lockedMs: secret.penalty,
      practice: !p.alive,
      correctAnswer: pub.level === 'type' ? undefined : pub.choices[secret.correctIndex],
      correctAnswerTex: pub.level === 'type' ? undefined : pub.choicesTex[secret.correctIndex],
    };
  }

  // ---------- shop ----------

  enemiesOf(p) {
    return [...this.players.values()].filter((e) =>
      e.alive && e.id !== p.id && (this.mode === 'team' ? e.team !== p.team : true)
    );
  }

  resolveTarget(p, targetId) {
    // Solo offensive purchases need an explicit target or 'random'.
    const enemies = this.enemiesOf(p);
    if (!enemies.length) return null;
    if (targetId && targetId !== 'random') {
      const t = enemies.find((e) => e.id === targetId);
      return t || null;
    }
    return enemies[Math.floor(Math.random() * enemies.length)];
  }

  spawnUnit(p, itemId, item, defender, events) {
    const home = this.mode === 'team' ? this.basePos.get(p.team) : this.basePos.get(p.id);
    const goal = this.basePos.get(defender);
    if (!home || !goal) return;
    // spawn just outside own base, nudged toward the target with lateral jitter
    const d = dist2d(home.x, home.z, goal.x, goal.z) || 1;
    const nx = (goal.x - home.x) / d, nz = (goal.z - home.z) / d;
    const jitter = (Math.random() - 0.5) * 12;
    const id = `u${unitIdCounter++}`;
    const u = {
      id, type: itemId, ownerId: p.id, ownerName: p.name, team: p.team, defender,
      x: home.x + nx * (ARENA.BASE_RADIUS + 4) - nz * jitter,
      z: home.z + nz * (ARENA.BASE_RADIUS + 4) + nx * jitter,
      hp: item.hp, maxHp: item.hp, dmg: item.dmg, dps: item.dps,
      speed: item.speed, detect: item.detect,
      state: 'MOVE', targetId: null,
    };
    this.units.set(id, u);
    events.push({
      t: 'unit:spawn', id, type: itemId, ownerId: p.id, ownerName: p.name,
      team: p.team, defender, x: u.x, z: u.z,
      hp: u.hp, maxHp: u.maxHp, speed: u.speed, detect: u.detect,
    });
  }

  buy(playerId, itemId, targetId) {
    const p = this.players.get(playerId);
    const item = SHOP[itemId];
    if (!p || !item || this.state !== 'playing' || !p.alive) return { error: 'invalid' };
    if (p.coins < item.cost) return { error: 'not_enough_coins' };

    // per-player use cooldown (repair/fog/shuffle) — tracked on the player, never team-wide.
    // firewall keeps its own separate cooldown mechanic (post-destruction), so it's excluded here.
    if (item.cooldown && itemId !== 'firewall') {
      const until = p.itemCooldowns[itemId] || 0;
      if (Date.now() < until) return { error: 'item_cooldown', itemId, remainSec: Math.ceil((until - Date.now()) / 1000) };
    }

    const events = [];

    if (item.kind === 'unit') {
      let defender; // which base the unit attacks
      if (this.mode === 'team') {
        defender = p.team === 'A' ? 'B' : 'A';
      } else {
        const t = this.resolveTarget(p, targetId);
        if (!t) return { error: 'no_target' };
        defender = t.id;
      }
      this.spawnUnit(p, itemId, item, defender, events);
    } else if (itemId.startsWith('turret')) {
      const defender = this.mode === 'team' ? p.team : p.id;
      // per-player cap: at most `item.limit` active turrets of this level owned by this player
      const now = Date.now();
      const active = this.turrets.filter(
        (t) => t.ownerId === p.id && t.type === itemId && t.expiresAt > now
      ).length;
      if (item.limit && active >= item.limit) return { error: 'turret_limit', limit: item.limit };
      const id = `t${unitIdCounter++}`;
      this.turrets.push({ id, ownerId: p.id, type: itemId, defender, dps: item.dps, expiresAt: now + item.duration * 1000 });
      const level = itemId === 'turret3' ? 3 : (itemId === 'turret2' ? 2 : 1);
      events.push({ t: 'turret:spawn', id, defender, duration: item.duration, ownerName: p.name, level });
    } else if (itemId === 'firewall') {
      const defender = this.mode === 'team' ? p.team : p.id;
      if (this.walls.has(defender)) return { error: 'wall_exists' };
      const cdUntil = this.wallCooldowns.get(defender) || 0;
      if (Date.now() < cdUntil) return { error: 'wall_cooldown', remainSec: Math.ceil((cdUntil - Date.now()) / 1000) };
      const id = `w${unitIdCounter++}`;
      this.walls.set(defender, { id, hp: item.hp, maxHp: item.hp });
      events.push({ t: 'wall:spawn', id, defender, hp: item.hp, maxHp: item.hp, ownerName: p.name });
    } else if (itemId === 'repair') {
      if (this.mode === 'team') {
        const base = this.teams[p.team];
        if (base.hp >= base.maxHp) return { error: 'hp_full' };
        base.hp = Math.min(base.maxHp, base.hp + base.maxHp * item.healPct);
        events.push({ t: 'base:hp', defender: p.team, hp: base.hp, maxHp: base.maxHp, heal: true });
      } else {
        if (p.baseHp >= p.maxBaseHp) return { error: 'hp_full' };
        p.baseHp = Math.min(p.maxBaseHp, p.baseHp + p.maxBaseHp * item.healPct);
        events.push({ t: 'base:hp', defender: p.id, hp: p.baseHp, maxHp: p.maxBaseHp, heal: true });
      }
    } else if (itemId === 'fog' || itemId === 'shuffle') {
      // single target in both modes — buyer chose a specific enemy or 'random'.
      // In team mode resolveTarget()/enemiesOf() already restrict to the opposing team,
      // so only that one player is hit, never the whole team.
      const t = this.resolveTarget(p, targetId);
      if (!t) return { error: 'no_target' };
      const victims = [t];
      for (const v of victims) {
        this.io.to(v.id).emit('sabotage', { type: itemId, duration: item.duration, from: p.name });
      }
      events.push({
        t: 'sabotage:sent', type: itemId, from: p.name,
        victims: victims.map((v) => v.name),
      });
    }

    if (item.kind === 'unit') p.stats.unitsSent++;
    p.coins -= item.cost;
    // arm the per-player use cooldown now that the purchase went through
    if (item.cooldown && itemId !== 'firewall') {
      p.itemCooldowns[itemId] = Date.now() + item.cooldown * 1000;
    }
    if (events.length) this.io.to(this.code).emit('events', events);
    return { ok: true, coins: p.coins, cooldownSec: (item.cooldown && itemId !== 'firewall') ? item.cooldown : 0 };
  }

  // ---------- tick loop (positional simulation) ----------

  areEnemies(a, b) {
    return this.mode === 'team' ? a.team !== b.team : a.ownerId !== b.ownerId;
  }

  tick() {
    if (this.state !== 'playing') return;
    const now = Date.now();
    const dt = GAME.TICK_MS / 1000;
    const events = [];
    const dead = new Set();

    // --- turrets: zap the nearest unit attacking their base ---
    this.turrets = this.turrets.filter((t) => {
      if (t.expiresAt <= now) {
        events.push({ t: 'turret:expire', id: t.id });
        return false;
      }
      const base = this.basePos.get(t.defender);
      if (!base) return false;
      let target = null, best = Infinity;
      for (const u of this.units.values()) {
        if (u.defender !== t.defender || dead.has(u.id)) continue;
        const d = dist2d(u.x, u.z, base.x, base.z);
        if (d <= ARENA.TURRET_RANGE && d < best) { best = d; target = u; }
      }
      if (target) {
        target.hp -= t.dps * dt;
        if (target.hp <= 0) dead.add(target.id);
      }
      return true;
    });

    // --- units: aggro scan, chase/march, fight, arrive ---
    for (const u of this.units.values()) {
      if (dead.has(u.id)) continue;

      // validate / acquire aggro target
      let target = u.targetId ? this.units.get(u.targetId) : null;
      if (!target || dead.has(target.id)) { target = null; u.targetId = null; if (u.state === 'ATTACK') u.state = 'MOVE'; }
      if (!target && u.state === 'MOVE') {
        let best = u.detect;
        for (const v of this.units.values()) {
          if (v.id === u.id || dead.has(v.id) || !this.areEnemies(u, v)) continue;
          const d = dist2d(u.x, u.z, v.x, v.z);
          if (d <= best) { best = d; target = v; }
        }
        if (target) {
          u.targetId = target.id;
          events.push({ t: 'unit:aggro', id: u.id, target: target.id });
        }
      }

      if (target) {
        const d = dist2d(u.x, u.z, target.x, target.z);
        if (d <= ARENA.COMBAT_RADIUS + 0.5) {
          // collide → both lock in and trade damage over time
          if (u.state !== 'ATTACK') {
            u.state = 'ATTACK';
            if (target.state === 'MOVE' && (!target.targetId || target.targetId === u.id)) {
              target.targetId = u.id;
              target.state = 'ATTACK';
            }
            events.push({ t: 'combat:start', a: u.id, b: target.id });
          }
          target.hp -= u.dps * dt;
          if (target.hp <= 0) dead.add(target.id);
        } else {
          // steer toward the moving enemy
          u.state = 'MOVE';
          this.moveToward(u, target.x, target.z, ARENA.COMBAT_RADIUS, dt);
        }
        continue;
      }

      // no aggro → march on the defender's base (a standing wall blocks the way)
      const goal = this.basePos.get(u.defender);
      if (!goal) { dead.add(u.id); continue; }
      const stopAt = this.walls.has(u.defender) ? ARENA.WALL_RADIUS : ARENA.BASE_RADIUS;
      const arrived = this.moveToward(u, goal.x, goal.z, stopAt, dt);
      if (arrived) {
        dead.add(u.id); // the unit delivers its payload and is consumed
        const wall = this.walls.get(u.defender);
        if (wall) {
          wall.hp -= u.dmg;
          if (wall.hp <= 0) {
            this.walls.delete(u.defender);
            const cdSec = SHOP.firewall.cooldown || 30;
            this.wallCooldowns.set(u.defender, Date.now() + cdSec * 1000);
            events.push({ t: 'wall:destroyed', id: wall.id, unitId: u.id, defender: u.defender, cooldownSec: cdSec });
          } else {
            events.push({ t: 'wall:hit', id: wall.id, unitId: u.id, defender: u.defender, dmg: u.dmg, hp: wall.hp, maxHp: wall.maxHp });
          }
        } else {
          events.push({ t: 'unit:hit', id: u.id, dmg: u.dmg });
          this.damageBase(u.defender, u.dmg, events);
        }
      }
    }

    // --- flush deaths; survivors re-path automatically next tick ---
    for (const id of dead) {
      const u = this.units.get(id);
      if (!u) continue;
      this.units.delete(id);
      events.push({ t: 'unit:die', id, x: Math.round(u.x * 10) / 10, z: Math.round(u.z * 10) / 10 });
    }
    for (const u of this.units.values()) {
      if (u.targetId && !this.units.has(u.targetId)) { u.targetId = null; u.state = 'MOVE'; }
    }

    // --- compact position sync — send numeric IDs (strip 'u' prefix) to reduce payload ~25% ---
    if (this.units.size) {
      const snap = [];
      for (const u of this.units.values()) {
        snap.push([
          parseInt(u.id.slice(1), 10),
          Math.round(u.x * 10) / 10,
          Math.round(u.z * 10) / 10,
          Math.round(u.hp),
          u.targetId ? parseInt(u.targetId.slice(1), 10) : 0,
        ]);
      }
      events.push({ t: 'sync', units: snap });
    }

    if (events.length) this.io.to(this.code).emit('events', events);
    this.checkGameOver();
  }

  // Moves u toward (tx, tz), stopping `stopAt` away. Returns true when it gets there.
  moveToward(u, tx, tz, stopAt, dt) {
    const dx = tx - u.x, dz = tz - u.z;
    const d = Math.hypot(dx, dz);
    if (d <= stopAt + 0.001) return true;
    const step = Math.min(u.speed * dt, d - stopAt);
    u.x += (dx / d) * step;
    u.z += (dz / d) * step;
    return d - step <= stopAt + 0.001;
  }

  damageBase(defender, dmg, events) {
    if (this.mode === 'team') {
      const base = this.teams[defender];
      if (!base) return;
      base.hp = Math.max(0, base.hp - dmg);
      events.push({ t: 'base:hp', defender, hp: base.hp, maxHp: base.maxHp });
    } else {
      const p = this.players.get(defender);
      if (!p || !p.alive) return;
      p.baseHp = Math.max(0, p.baseHp - dmg);
      events.push({ t: 'base:hp', defender, hp: p.baseHp, maxHp: p.maxBaseHp });
      if (p.baseHp <= 0) this.eliminate(p, events);
    }
  }

  eliminate(p, events) {
    p.alive = false;
    this.eliminationOrder.push(p.id);
    // clear units still marching toward the dead player
    for (const u of [...this.units.values()]) {
      if (u.defender === p.id) {
        this.units.delete(u.id);
        events.push({ t: 'unit:die', id: u.id, x: Math.round(u.x * 10) / 10, z: Math.round(u.z * 10) / 10 });
      }
    }
    this.turrets = this.turrets.filter((t) => t.defender !== p.id);
    this.walls.delete(p.id);
    this.basePos.delete(p.id);
    events.push({ t: 'player:eliminated', id: p.id, name: p.name });
  }

  checkGameOver() {
    if (this.state !== 'playing') return;
    if (this.mode === 'team') {
      const aDead = this.teams.A.hp <= 0;
      const bDead = this.teams.B.hp <= 0;
      if (aDead || bDead) {
        const winner = aDead && bDead ? 'draw' : (aDead ? 'B' : 'A');
        this.endGame({ type: 'team', winner });
      }
    } else {
      const alive = [...this.players.values()].filter((p) => p.alive);
      if (alive.length <= 1) {
        this.endGame({
          type: 'solo',
          winner: alive[0] ? { id: alive[0].id, name: alive[0].name } : null,
        });
      }
    }
  }

  endGame(result) {
    this.state = 'ended';
    if (this.loop) { clearInterval(this.loop); this.loop = null; }
    result.leaderboard = this.buildLeaderboard();
    this.io.to(this.code).emit('game:over', result);
  }

  // Post-game standings. Solo: ranked by survival order (last eliminated = better).
  // Team: ranked by a simple MVP score (coins earned + units sent) so contribution shows.
  buildLeaderboard() {
    const list = [...this.players.values()];
    if (this.mode === 'solo') {
      const eliminatedLatestFirst = [...this.eliminationOrder].reverse();
      return list
        .map((p) => ({
          id: p.id, name: p.name, team: p.team, alive: p.alive,
          coinsEarned: p.stats.coinsEarned, correct: p.stats.correct, unitsSent: p.stats.unitsSent,
          rank: p.alive ? 1 : eliminatedLatestFirst.indexOf(p.id) + 2,
        }))
        .sort((a, b) => a.rank - b.rank);
    }
    return list
      .map((p) => ({
        id: p.id, name: p.name, team: p.team, alive: true,
        coinsEarned: p.stats.coinsEarned, correct: p.stats.correct, unitsSent: p.stats.unitsSent,
        score: p.stats.coinsEarned + p.stats.unitsSent * 10,
      }))
      .sort((a, b) => b.score - a.score);
  }

  // ---------- leave / cleanup ----------

  removePlayer(id) {
    const p = this.players.get(id);
    if (!p) return;
    this.players.delete(id);

    if (this.state === 'playing') {
      if (this.mode === 'solo' && p.alive) {
        const events = [];
        this.eliminate(p, events);
        if (events.length) this.io.to(this.code).emit('events', events);
        this.checkGameOver();
      } else if (this.mode === 'team') {
        this.io.to(this.code).emit('events', [{ t: 'player:left', id, name: p.name }]);
        // if a whole team emptied out, the other team wins
        const remaining = [...this.players.values()];
        if (remaining.length && this.state === 'playing') {
          const hasA = remaining.some((x) => x.team === 'A');
          const hasB = remaining.some((x) => x.team === 'B');
          if (!hasA || !hasB) this.endGame({ type: 'team', winner: hasA ? 'A' : 'B' });
        }
      }
    }

    if (id === this.hostId && this.players.size) {
      this.hostId = this.players.keys().next().value;
    }
    if (this.state === 'lobby') this.broadcastLobby();
  }

  destroy() {
    if (this.loop) { clearInterval(this.loop); this.loop = null; }
    if (this.countdownTimer) { clearTimeout(this.countdownTimer); this.countdownTimer = null; }
  }
}

module.exports = Room;
