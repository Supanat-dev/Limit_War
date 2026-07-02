// Room: in-memory, server-authoritative game state + coarse tick loop.
// The server decides OUTCOMES only (deaths, base hits, coins). Clients receive
// trigger events and animate everything locally — no per-frame position sync.

const { SHOP, GAME } = require('./constants');
const { generateQuestion, checkTypedAnswer } = require('./mathEngine');

let unitIdCounter = 1;

class Room {
  constructor(io, code, hostId) {
    this.io = io;
    this.code = code;
    this.hostId = hostId;
    this.mode = 'team'; // 'team' | 'solo'
    this.state = 'lobby'; // 'lobby' | 'playing' | 'ended'
    this.players = new Map(); // socketId -> player
    this.teams = null;
    this.units = new Map(); // unitId -> unit
    this.turrets = []; // { id, defender, dps, expiresAt }
    this.walls = new Map(); // defender -> { id, hp, maxHp } — blocks units from reaching the base until destroyed
    this.loop = null;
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
      question: null, // { public, secret }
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
    this.state = 'playing';

    const list = [...this.players.values()];
    if (this.mode === 'team') {
      // balanced random split into 2 teams
      const shuffled = list.slice().sort(() => Math.random() - 0.5);
      shuffled.forEach((p, i) => { p.team = i % 2 === 0 ? 'A' : 'B'; });
      this.teams = {
        A: { hp: GAME.TEAM_BASE_HP, maxHp: GAME.TEAM_BASE_HP },
        B: { hp: GAME.TEAM_BASE_HP, maxHp: GAME.TEAM_BASE_HP },
      };
    } else {
      for (const p of list) {
        p.baseHp = GAME.SOLO_BASE_HP;
        p.maxBaseHp = GAME.SOLO_BASE_HP;
      }
    }

    const publicPlayers = list.map((p) => ({
      id: p.id, name: p.name, team: p.team,
      hp: p.baseHp, maxHp: p.maxBaseHp, alive: true,
    }));

    for (const p of list) {
      this.io.to(p.id).emit('game:start', {
        mode: this.mode,
        shop: SHOP,
        you: p.id,
        coins: p.coins,
        players: publicPlayers,
        teams: this.teams,
      });
    }

    this.loop = setInterval(() => this.tick(), GAME.TICK_MS);
    return { ok: true };
  }

  // ---------- math ----------

  requestQuestion(playerId, level) {
    const p = this.players.get(playerId);
    if (!p || this.state !== 'playing' || !p.alive) return { error: 'invalid' };
    const lockedUntil = p.locks[level] || 0;
    if (Date.now() < lockedUntil) return { error: 'locked', level, lockedMs: lockedUntil - Date.now() };
    const q = generateQuestion(level);
    if (!q) return { error: 'bad_level' };
    p.question = q;
    return { ok: true, question: q.public };
  }

  answerQuestion(playerId, qid, answer) {
    const p = this.players.get(playerId);
    if (!p || this.state !== 'playing' || !p.alive) return { error: 'invalid' };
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
      p.coins += secret.reward;
      return {
        ok: true, correct: true, reward: secret.reward, coins: p.coins,
        level: pub.level, lockedMs: secret.penalty,
      };
    }
    return {
      ok: true, correct: false, level: pub.level, lockedMs: secret.penalty,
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

  buy(playerId, itemId, targetId) {
    const p = this.players.get(playerId);
    const item = SHOP[itemId];
    if (!p || !item || this.state !== 'playing' || !p.alive) return { error: 'invalid' };
    if (p.coins < item.cost) return { error: 'not_enough_coins' };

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
      const id = `u${unitIdCounter++}`;
      this.units.set(id, {
        id, type: itemId, ownerId: p.id, defender,
        hp: item.hp, dmg: item.dmg, travel: item.travel, progress: 0,
      });
      events.push({
        t: 'unit:spawn', id, type: itemId, ownerId: p.id, ownerName: p.name,
        team: p.team, defender, travel: item.travel, hp: item.hp,
      });
    } else if (itemId === 'turret') {
      const defender = this.mode === 'team' ? p.team : p.id;
      const id = `t${unitIdCounter++}`;
      this.turrets.push({ id, defender, dps: item.dps, expiresAt: Date.now() + item.duration * 1000 });
      events.push({ t: 'turret:spawn', id, defender, duration: item.duration, ownerName: p.name });
    } else if (itemId === 'firewall') {
      const defender = this.mode === 'team' ? p.team : p.id;
      if (this.walls.has(defender)) return { error: 'wall_exists' };
      const id = `w${unitIdCounter++}`;
      this.walls.set(defender, { id, hp: item.hp, maxHp: item.hp });
      events.push({ t: 'wall:spawn', id, defender, hp: item.hp, maxHp: item.hp, ownerName: p.name });
    } else if (itemId === 'repair') {
      if (this.mode === 'team') {
        const base = this.teams[p.team];
        base.hp = Math.min(base.maxHp, base.hp + base.maxHp * item.healPct);
        events.push({ t: 'base:hp', defender: p.team, hp: base.hp, maxHp: base.maxHp, heal: true });
      } else {
        p.baseHp = Math.min(p.maxBaseHp, p.baseHp + p.maxBaseHp * item.healPct);
        events.push({ t: 'base:hp', defender: p.id, hp: p.baseHp, maxHp: p.maxBaseHp, heal: true });
      }
    } else if (itemId === 'fog' || itemId === 'shuffle') {
      let victims;
      if (this.mode === 'solo') {
        const t = this.resolveTarget(p, targetId);
        if (!t) return { error: 'no_target' };
        victims = [t];
      } else {
        const enemies = this.enemiesOf(p).sort(() => Math.random() - 0.5);
        victims = enemies.slice(0, item.targets || 3);
        if (!victims.length) return { error: 'no_target' };
      }
      for (const v of victims) {
        this.io.to(v.id).emit('sabotage', { type: itemId, duration: item.duration, from: p.name });
      }
      events.push({
        t: 'sabotage:sent', type: itemId, from: p.name,
        victims: victims.map((v) => v.name),
      });
    }

    p.coins -= item.cost;
    if (events.length) this.io.to(this.code).emit('events', events);
    return { ok: true, coins: p.coins };
  }

  // ---------- tick loop ----------

  tick() {
    if (this.state !== 'playing') return;
    const now = Date.now();
    const dt = GAME.TICK_MS / 1000;
    const events = [];

    // turrets fire at the frontmost unit attacking their base
    this.turrets = this.turrets.filter((t) => {
      if (t.expiresAt <= now) {
        events.push({ t: 'turret:expire', id: t.id });
        return false;
      }
      let target = null;
      for (const u of this.units.values()) {
        if (u.defender === t.defender && (!target || u.progress > target.progress)) target = u;
      }
      if (target) {
        target.hp -= t.dps * dt;
        if (target.hp <= 0) {
          this.units.delete(target.id);
          events.push({ t: 'unit:die', id: target.id, by: t.id });
        }
      }
      return true;
    });

    // move units; on arrival a wall absorbs the hit (and is consumed) before the base can be hurt
    for (const u of [...this.units.values()]) {
      u.progress += dt / u.travel;
      if (u.progress >= 1) {
        this.units.delete(u.id);
        const wall = this.walls.get(u.defender);
        if (wall) {
          wall.hp -= u.dmg;
          if (wall.hp <= 0) {
            this.walls.delete(u.defender);
            events.push({ t: 'wall:destroyed', id: wall.id, unitId: u.id, defender: u.defender });
          } else {
            events.push({ t: 'wall:hit', id: wall.id, unitId: u.id, defender: u.defender, dmg: u.dmg, hp: wall.hp, maxHp: wall.maxHp });
          }
        } else {
          events.push({ t: 'unit:hit', id: u.id, dmg: u.dmg });
          this.damageBase(u.defender, u.dmg, events);
        }
      }
    }

    if (events.length) this.io.to(this.code).emit('events', events);
    this.checkGameOver();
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
    // clear units still marching toward the dead player
    for (const u of [...this.units.values()]) {
      if (u.defender === p.id) {
        this.units.delete(u.id);
        events.push({ t: 'unit:die', id: u.id });
      }
    }
    this.turrets = this.turrets.filter((t) => t.defender !== p.id);
    this.walls.delete(p.id);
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
    this.io.to(this.code).emit('game:over', result);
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
  }
}

module.exports = Room;
