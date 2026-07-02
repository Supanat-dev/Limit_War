// Game balance constants — single source of truth for the server.
// Clients receive a copy at game start so shop UI / animations stay in sync.

const SHOP = {
  // Offensive units (spawn on canvas, march toward the enemy base)
  drone:    { kind: 'unit',     name: 'Mini Drone',      cost: 30,  hp: 20,  dmg: 5,  travel: 6  },
  mech:     { kind: 'unit',     name: 'Shield Mech',     cost: 100, hp: 120, dmg: 15, travel: 14 },
  breaker:  { kind: 'unit',     name: 'Limit Breaker',   cost: 350, hp: 250, dmg: 40, travel: 10 },
  // Defensive tactics
  turret:   { kind: 'defense',  name: 'Laser Turret',    cost: 60,  duration: 15, dps: 15 },
  firewall: { kind: 'defense',  name: 'Firewall Barrier',cost: 90,  hp: 80 },
  repair:   { kind: 'defense',  name: 'Emergency Repair',cost: 200, healPct: 0.10 },
  // Hacker sabotage (attacks the enemy's math UI)
  fog:      { kind: 'sabotage', name: 'DDoS Fog',        cost: 120, duration: 6, targets: 3 },
  shuffle:  { kind: 'sabotage', name: 'Glitch Shuffle',  cost: 180, duration: 5 },
};

const GAME = {
  TEAM_BASE_HP: 1000,
  SOLO_BASE_HP: 300,
  START_COINS: 50,
  TICK_MS: 250,
  MIN_PLAYERS: 2,
  MAX_PLAYERS: 46,
};

module.exports = { SHOP, GAME };
