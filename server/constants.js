// Game balance constants — single source of truth for the server.
// Clients receive a copy at game start so shop UI / animations stay in sync.

const SHOP = {
  // Offensive units (spawn in the 3D arena, march toward the enemy base)
  // speed = world-units/sec, dps = damage/sec vs units, detect = aggro radius
  drone:    { kind: 'unit',     name: 'Mini Drone',      cost: 30,  hp: 20,  dmg: 5,  speed: 30, dps: 8,  detect: 18 },
  mech:     { kind: 'unit',     name: 'Shield Mech',     cost: 100, hp: 120, dmg: 15, speed: 13, dps: 12, detect: 15 },
  breaker:  { kind: 'unit',     name: 'Limit Breaker',   cost: 300, hp: 260, dmg: 45, speed: 18, dps: 26, detect: 14 },
  // Defensive tactics
  // limit = max simultaneously-active turrets of this level a single player may keep up
  turret:   { kind: 'defense',  name: 'Laser Turret',    cost: 70,  duration: 35, dps: 22,  limit: 5 },
  turret2:  { kind: 'defense',  name: 'Laser Turret Lv.2', cost: 140, duration: 35, dps: 50,  limit: 5 },
  turret3:  { kind: 'defense',  name: 'Laser Turret Lv.3', cost: 250, duration: 35, dps: 100, limit: 5 },
  firewall: { kind: 'defense',  name: 'Firewall Barrier',cost: 75,  hp: 45, cooldown: 30 },
  repair:   { kind: 'defense',  name: 'Emergency Repair',cost: 200, healPct: 0.10, cooldown: 15 },
  // Hacker sabotage (attacks the enemy's math UI) — single target, per-player cooldown
  fog:      { kind: 'sabotage', name: 'DDoS Fog',        cost: 120, duration: 6, cooldown: 15 },
  shuffle:  { kind: 'sabotage', name: 'Glitch Shuffle',  cost: 180, duration: 5, cooldown: 15 },
};

const GAME = {
  TEAM_BASE_HP_PER_PLAYER: 60, // team base HP = this * players on that team
  SOLO_BASE_HP: 300,
  START_COINS: 50,
  TICK_MS: 250,
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 46,
  COUNTDOWN_MS: 3000, // pre-game "3, 2, 1" countdown before the tick loop starts
};

// 3D open arena — flat XZ plane centered at the origin (Y is up, client-side only).
const ARENA = {
  SIZE: 220,          // square battlefield, SIZE x SIZE
  TEAM_BASE_X: 90,    // team bases sit at (-X, 0) and (+X, 0)
  SOLO_RADIUS: 88,    // solo bases arranged evenly on this circle
  BASE_RADIUS: 10,    // a unit this close to a base center delivers its hit
  WALL_RADIUS: 20,    // firewall ring distance from its base center
  TURRET_RANGE: 60,   // turrets shoot attackers within this range of their base
  COMBAT_RADIUS: 5,   // two enemy units this close stop and fight
};

module.exports = { SHOP, GAME, ARENA };
