// Client controller: socket wiring, UI state, math zone, shop, sabotage effects.
import { Arena } from './arena3d.js?v=2';
import { Audio } from './audio.js?v=2';

const socket = io();

// ---------- state ----------
const state = {
  you: null,
  isHost: false,
  mode: 'team',
  yourTeam: null,
  coins: 0,
  alive: true,
  shop: null,
  players: new Map(), // id -> { id, name, team, hp, maxHp, alive }
  teams: null,
  selectedLevel: null,
  currentQid: null,
  currentQuestionLevel: null,
  levelLocks: { 1: 0, 2: 0, 3: 0, type: 0 }, // per-level cooldown timestamps
  itemCooldowns: {}, // itemId -> expiry ms — per-player shop cooldown (repair/fog/shuffle)
  lockTicker: null,
  shuffleTimer: null,
  fogTimer: null,
};

// Thai display info for shop items (stats come from the server)
const SHOP_UI = {
  drone:    { icon: '🛸', desc: 'เร็ว เลือดน้อย' },
  mech:     { icon: '🤖', desc: 'ช้า เลือดหนา (แทงก์)' },
  breaker:  { icon: '💥', desc: 'บอส! ดาเมจฐานมหาศาล' },
  turret:   { icon: '🔫', desc: 'ป้อมเลเซอร์ยิงศัตรู 35 วิ' },
  turret2:  { icon: '🔫', desc: 'ป้อมเลเซอร์ Lv.2 แรงขึ้น 35 วิ' },
  turret3:  { icon: '🔫', desc: 'ป้อมเลเซอร์ Lv.3 แรงสุด 35 วิ' },
  firewall: { icon: '🛡️', desc: 'กำแพงป้องกันฐานทัพ 45 HP' },
  repair:   { icon: '🔧', desc: 'ซ่อมแซมฐานทัพ 10% (คูลดาวน์ 15 วิ)' },
  fog:      { icon: '🌫️', desc: 'เบลอโจทย์ศัตรู 1 คน 6 วิ (คูลดาวน์ 15 วิ)' },
  shuffle:  { icon: '🌀', desc: 'สลับปุ่มตอบศัตรู 1 คน 5 วิ (คูลดาวน์ 15 วิ)' },
};
const OFFENSIVE = ['drone', 'mech', 'breaker'];
const TARGETED_SABOTAGE = ['fog', 'shuffle'];

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);

// renders a LaTeX string to HTML via KaTeX; falls back to plain text if malformed.
function texHtml(tex, displayMode) {
  try {
    return katex.renderToString(tex, { throwOnError: false, displayMode });
  } catch {
    return tex;
  }
}

// We rely on CSS touch-action: manipulation to remove the 300ms delay.
function bindTap(el, fn) {
  el.addEventListener('click', fn);
}

function showScreen(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
  $(id).classList.add('active');
}

let toastTimer = null;
function toast(msg, ms = 2500) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

const ERRORS = {
  room_not_found: 'ไม่พบห้องนี้ ตรวจสอบรหัสอีกครั้ง',
  game_in_progress: 'เกมในห้องนี้เริ่มไปแล้ว',
  room_full: 'ห้องเต็มแล้ว (สูงสุด 46 คน)',
  not_enough_players: 'ต้องมีผู้เล่นอย่างน้อย 2 คน',
  not_enough_coins: 'เหรียญไม่พอ!',
  no_target: 'ไม่มีเป้าหมายให้โจมตี',
  locked: 'ยังติดโทษอยู่ รอสักครู่',
  wall_exists: 'กำแพงยังไม่พัง วางซ้ำไม่ได้ตอนนี้',
  wall_cooldown: 'กำแพงพังไปหยกๆ ต้องรอก่อน!',
  hp_full: 'เลือดเต็มแล้ว ไม่ต้องซ่อม!',
  turret_limit: 'ป้อมเลเซอร์ระดับนี้ครบ 5 แล้ว รอให้หมดเวลาก่อน',
  item_cooldown: 'ยังติดคูลดาวน์อยู่ รอสักครู่',
};
const errMsg = (e) => ERRORS[e] || 'เกิดข้อผิดพลาด: ' + e;

// ---------- SOUND ----------
function refreshMuteBtn() {
  $('btn-mute').textContent = Audio.isMuted() ? '🔇' : '🔊';
}
refreshMuteBtn();
bindTap($('btn-mute'), () => {
  Audio.unlock();
  Audio.toggleMute();
  refreshMuteBtn();
});

// ---------- HOME ----------
bindTap($('btn-create'), () => {
  Audio.unlock();
  const name = $('name-input').value.trim();
  if (!name) return ($('home-error').textContent = 'กรุณาใส่ชื่อก่อน');
  socket.emit('room:create', { name }, (res) => {
    if (res.error) return ($('home-error').textContent = errMsg(res.error));
    state.you = res.you;
    showScreen('screen-lobby');
  });
});

bindTap($('btn-join'), () => {
  Audio.unlock();
  const name = $('name-input').value.trim();
  const code = $('code-input').value.trim().toUpperCase();
  if (!name) return ($('home-error').textContent = 'กรุณาใส่ชื่อก่อน');
  if (!code) return ($('home-error').textContent = 'กรุณาใส่รหัสห้อง');
  socket.emit('room:join', { name, code }, (res) => {
    if (res.error) return ($('home-error').textContent = errMsg(res.error));
    state.you = res.you;
    showScreen('screen-lobby');
  });
});

bindTap($('btn-how-to-play'), () => {
  $('modal-tutorial').classList.remove('hidden');
});
bindTap($('btn-close-tutorial'), () => {
  $('modal-tutorial').classList.add('hidden');
});

// ---------- LOBBY ----------
socket.on('room:state', (room) => {
  state.isHost = room.hostId === state.you;
  state.mode = room.mode;
  $('lobby-code').textContent = room.code;
  $('player-count').textContent = room.players.length;

  const list = $('lobby-players');
  list.innerHTML = '';
  for (const p of room.players) {
    const chip = document.createElement('span');
    chip.className = 'player-chip' + (p.id === room.hostId ? ' host' : '');
    chip.textContent = p.name + (p.id === state.you ? ' (คุณ)' : '');
    list.appendChild(chip);
  }

  document.querySelectorAll('.mode-btn').forEach((b) =>
    b.classList.toggle('selected', b.dataset.mode === room.mode));
  $('mode-select').classList.toggle('locked', !state.isHost);
  $('btn-start').style.display = state.isHost ? '' : 'none';
  $('lobby-hint').textContent = state.isHost
    ? 'คุณเป็นหัวหน้าห้อง เลือกโหมดแล้วกดเริ่มเกมได้เลย'
    : 'รอหัวหน้าห้องเริ่มเกม...';
});

document.querySelectorAll('.mode-btn').forEach((b) =>
  bindTap(b, () => {
    if (!state.isHost) return;
    socket.emit('room:setMode', { mode: b.dataset.mode });
  }));

bindTap($('btn-start'), () => {
  socket.emit('room:start', {}, (res) => {
    if (res && res.error) $('lobby-hint').textContent = errMsg(res.error);
  });
});

// ---------- GAME START ----------
Arena.init($('arena'));

// expand/collapse the battle view (mobile portrait gives the arena only 25%)
function setArenaFullscreen(on) {
  $('arena-zone').classList.toggle('fs', on);
  $('btn-arena-fs').textContent = on ? '✕' : '⛶';
}
bindTap($('btn-arena-fs'), () => {
  setArenaFullscreen(!$('arena-zone').classList.contains('fs'));
});

// pre-game "3, 2, 1, ลุย!" countdown — purely visual, but timed to match the
// server's own countdown so the shop/math zones unlock right as it finishes.
let countdownTimer = null;
function runCountdown(totalMs, subtitle) {
  clearTimeout(countdownTimer);
  const overlay = $('countdown-overlay');
  const numEl = $('countdown-number');
  const subEl = $('countdown-sub');
  subEl.textContent = subtitle;
  overlay.classList.remove('hidden');

  let remaining = Math.max(1, Math.round((totalMs || 3000) / 1000));

  const popNumber = (text, isGo) => {
    numEl.textContent = text;
    numEl.classList.toggle('go', isGo);
    numEl.style.animation = 'none';
    void numEl.offsetWidth; // restart the pop animation
    numEl.style.animation = '';
  };

  const tick = () => {
    if (remaining > 0) {
      popNumber(remaining, false);
      remaining--;
      countdownTimer = setTimeout(tick, 1000);
    } else {
      popNumber('ลุย!', true);
      countdownTimer = setTimeout(() => overlay.classList.add('hidden'), 600);
    }
  };
  tick();
}

socket.on('game:go', () => {
  clearTimeout(countdownTimer);
  $('countdown-overlay').classList.add('hidden');
  Audio.play('go');
});

socket.on('game:start', (g) => {
  Audio.startMusic();
  state.mode = g.mode;
  state.shop = g.shop;
  state.coins = g.coins;
  state.teams = g.teams;
  state.alive = true;
  state.selectedLevel = null;
  state.currentQid = null;
  state.currentQuestionLevel = null;
  state.levelLocks = { 1: 0, 2: 0, 3: 0, type: 0 };
  state.itemCooldowns = {};
  state.players.clear();
  for (const p of g.players) state.players.set(p.id, { ...p });
  const me = state.players.get(state.you);
  state.yourTeam = me ? me.team : null;

  $('shop-zone').classList.remove('dead');
  $('practice-badge').classList.add('hidden');
  setArenaFullscreen(false);
  $('question').textContent = 'เลือกระดับความยากเพื่อรับโจทย์';
  $('choices').innerHTML = '';
  $('type-answer').classList.add('hidden');
  $('feedback').textContent = '';
  $('math-zone').classList.remove('fogged');
  document.querySelectorAll('.level-btn').forEach((b) => {
    b.classList.remove('selected', 'locked');
    b.querySelector('small').textContent = b.dataset.reward;
  });

  renderShop();
  renderHpBars();
  updateCoins(state.coins);
  Arena.startGame({ mode: g.mode, youId: state.you, yourTeam: state.yourTeam, arena: g.arena });
  showScreen('screen-game');

  clearInterval(state.lockTicker);
  state.lockTicker = setInterval(() => { tickLevelLocks(); tickShopCooldowns(); }, 300);

  const subtitle = g.mode === 'team'
    ? `ทีมของคุณ: ${state.yourTeam === 'A' ? '🔵 ทีม A' : '🟠 ทีม B'}`
    : 'โหมด Solo — ตัวใครตัวมัน!';
  runCountdown(g.countdownMs, subtitle);
});

// ---------- HP BARS / LEADERBOARD ----------
function renderHpBars() {
  updateLowHpVignette();
  const wrap = $('hp-bars');
  wrap.innerHTML = '';
  wrap.classList.toggle('solo', state.mode === 'solo');

  if (state.mode === 'team') {
    for (const t of ['A', 'B']) {
      const base = state.teams[t];
      const div = document.createElement('div');
      div.className = `team-bar team-${t}`;
      const pct = Math.round((base.hp / base.maxHp) * 100);
      div.innerHTML =
        `<div class="bar-label"><span>ทีม ${t}${state.yourTeam === t ? ' (คุณ)' : ''}</span>` +
        `<span>${Math.ceil(base.hp)}/${base.maxHp}</span></div>` +
        `<div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>`;
      wrap.appendChild(div);
    }
    return;
  }

  // solo: live leaderboard sorted by HP
  const sorted = [...state.players.values()].sort((a, b) => (b.alive - a.alive) || (b.hp - a.hp));
  for (const p of sorted) {
    const row = document.createElement('div');
    row.className = 'lb-row' + (p.id === state.you ? ' me' : '') + (p.alive ? '' : ' dead');
    const pct = p.maxHp ? Math.max(0, Math.round((p.hp / p.maxHp) * 100)) : 0;
    row.innerHTML =
      `<span class="lb-name">${escapeHtml(p.name)}${p.id === state.you ? ' ⭐' : ''}</span>` +
      `<div class="bar-track"><div class="bar-fill ${p.id === state.you ? '' : 'enemy'}" ` +
      `style="width:${pct}%;background:${p.id === state.you ? 'var(--success)' : 'var(--accent)'}"></div></div>`;
    wrap.appendChild(row);
  }
}

// red edge pulse while your own base is below 25% HP
function updateLowHpVignette() {
  let frac = 1;
  if (state.mode === 'team' && state.teams && state.yourTeam) {
    const b = state.teams[state.yourTeam];
    if (b && b.maxHp) frac = b.hp / b.maxHp;
  } else {
    const me = state.players.get(state.you);
    if (me && me.maxHp) frac = me.hp / me.maxHp;
  }
  $('low-hp-vignette').classList.toggle('hidden', !(state.alive && frac > 0 && frac < 0.25));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- COINS ----------
function updateCoins(coins) {
  state.coins = coins;
  $('coins').textContent = coins;
  const cd = $('coin-display');
  cd.classList.remove('flash');
  void cd.offsetWidth; // restart animation
  cd.classList.add('flash');
  refreshShopAffordability();
}

// floating "+N" that drifts up from the coin display
function spawnCoinPop(text) {
  const rect = $('coin-display').getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'coin-pop';
  el.textContent = text;
  el.style.left = `${rect.left + rect.width / 2 - 20}px`;
  el.style.top = `${rect.top - 6}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1200);
}

// ---------- DEV MODE (hidden) ----------
// Activated by tapping the coin display 20 times within 4 seconds.
// No UI hints exposed to other players.
(function initDevMode() {
  const DEV_TAPS    = 20;
  const DEV_WINDOW  = 4000; // ms
  // PIN is stored XOR-obfuscated — not plaintext in source
  // XOR key: 0x5A; digits: 0^0x5A, 3^0x5A, 8^0x5A, 2^0x5A, 1^0x5A
  const _k = 0x5A;
  const _p = [0x5A ^ 0x5A, 0x5A ^ 0x59, 0x5A ^ 0x52, 0x5A ^ 0x58, 0x5A ^ 0x5B];
  // _p decodes to ['0','3','8','2','1'] -> '03821'
  const DEV_PIN = _p.map((b) => String.fromCharCode(b + 48)).join('');

  let tapTimes = [];
  let devUnlocked = false;

  const coinEl = $('coin-display');
  coinEl.style.cursor = 'default';
  coinEl.style.userSelect = 'none';

  function openDevModal() {
    $('dev-pin-input').value = '';
    $('dev-pin-error').textContent = '';
    $('dev-step-pin').classList.remove('hidden');
    $('dev-step-coins').classList.add('hidden');
    $('modal-dev').classList.remove('hidden');
    setTimeout(() => $('dev-pin-input').focus(), 80);
  }

  function closeDevModal() {
    $('modal-dev').classList.add('hidden');
    tapTimes = [];
  }

  function showCoinStep() {
    $('dev-step-pin').classList.add('hidden');
    $('dev-coins-input').value = state.coins;
    $('dev-coins-error').textContent = '';
    $('dev-step-coins').classList.remove('hidden');
    setTimeout(() => { $('dev-coins-input').select(); }, 80);
  }

  coinEl.addEventListener('click', () => {
    const now = Date.now();
    tapTimes.push(now);
    tapTimes = tapTimes.filter((t) => now - t < DEV_WINDOW);
    if (tapTimes.length >= DEV_TAPS) {
      tapTimes = [];
      openDevModal();
    }
  });

  // PIN confirm
  function checkPin() {
    const val = $('dev-pin-input').value.trim();
    if (val === DEV_PIN) {
      $('dev-pin-error').textContent = '';
      devUnlocked = true;
      showCoinStep();
    } else {
      $('dev-pin-input').value = '';
      $('dev-pin-error').textContent = 'Access denied';
      $('dev-pin-input').focus();
    }
  }

  $('dev-pin-ok').addEventListener('click', checkPin);
  $('dev-pin-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') checkPin(); });
  $('dev-pin-cancel').addEventListener('click', closeDevModal);

  // Coin setter confirm
  function applyCoins() {
    const amt = parseInt($('dev-coins-input').value, 10);
    if (isNaN(amt) || amt < 1 || amt > 999999) {
      $('dev-coins-error').textContent = 'กรอกตัวเลข 1 - 999999';
      return;
    }
    socket.emit('dev:set-coins', { pin: DEV_PIN, amount: amt }, (res) => {
      if (res && res.ok) {
        updateCoins(res.coins);
        closeDevModal();
        // tiny visual cheer
        const el = $('coin-display');
        el.style.transform = 'scale(1.3)';
        setTimeout(() => (el.style.transform = ''), 300);
      } else {
        $('dev-coins-error').textContent = 'Server rejected request';
      }
    });
  }

  $('dev-coins-ok').addEventListener('click', applyCoins);
  $('dev-coins-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') applyCoins(); });
  $('dev-coins-cancel').addEventListener('click', closeDevModal);
})();


document.querySelectorAll('.level-btn').forEach((b) => {
  b.dataset.reward = b.querySelector('small').textContent; // remember original label for un-locking
  bindTap(b, () => requestQuestion(b.dataset.level));
});

// ticks all level buttons' cooldown badges — a locked level stays clickable-looking
// but shows a countdown; other levels are unaffected and can be played immediately.
function tickLevelLocks() {
  const now = Date.now();
  document.querySelectorAll('.level-btn').forEach((btn) => {
    const lvl = btn.dataset.level;
    const remain = (state.levelLocks[lvl] || 0) - now;
    const small = btn.querySelector('small');
    if (remain > 0) {
      btn.classList.add('locked');
      small.textContent = `🔒${Math.ceil(remain / 1000)}s`;
    } else if (btn.classList.contains('locked')) {
      btn.classList.remove('locked');
      small.textContent = btn.dataset.reward;
    }
  });
}

// paints a countdown badge on shop cards whose item is on its per-player cooldown
function tickShopCooldowns() {
  const now = Date.now();
  document.querySelectorAll('.shop-card').forEach((card) => {
    const id = card.dataset.item;
    const remain = (state.itemCooldowns[id] || 0) - now;
    let badge = card.querySelector('.cd-badge');
    if (remain > 0) {
      card.classList.add('cooldown');
      if (!badge) {
        badge = document.createElement('div');
        badge.className = 'cd-badge';
        card.appendChild(badge);
      }
      badge.textContent = `🔒${Math.ceil(remain / 1000)}s`;
    } else if (card.classList.contains('cooldown')) {
      card.classList.remove('cooldown');
      if (badge) badge.remove();
    }
  });
}

function requestQuestion(level) {
  // eliminated players (solo) may keep answering for free practice — see submitAnswer()
  const remain = (state.levelLocks[level] || 0) - Date.now();
  if (remain > 0) {
    toast(`Lv. นี้ยังติดคูลดาวน์อีก ${Math.ceil(remain / 1000)} วิ ลองระดับอื่นได้เลย!`);
    return;
  }
  socket.emit('question:request', { level }, (res) => {
    if (res.error) {
      if (res.error === 'locked') {
        state.levelLocks[level] = Date.now() + res.lockedMs;
        tickLevelLocks();
      } else toast(errMsg(res.error));
      return;
    }
    state.selectedLevel = level;
    document.querySelectorAll('.level-btn').forEach((b) =>
      b.classList.toggle('selected', b.dataset.level === String(level)));
    renderQuestion(res.question);
  });
}

function renderQuestion(q) {
  state.currentQid = q.qid;
  state.currentQuestionLevel = q.level;
  $('feedback').textContent = '';
  $('feedback').className = 'feedback';
  $('question').innerHTML = texHtml(`${q.tex} = \\,?`, true);

  const choices = $('choices');
  choices.innerHTML = '';

  if (q.level === 'type') {
    $('type-answer').classList.remove('hidden');
    $('answer-input').value = '';
    return;
  }
  $('type-answer').classList.add('hidden');

  q.choicesTex.forEach((tex, i) => {
    const btn = document.createElement('button');
    btn.className = 'btn choice-btn';
    btn.innerHTML = texHtml(tex, false);
    btn.dataset.index = i;
    bindTap(btn, () => submitAnswer(i, btn));
    choices.appendChild(btn);
  });
}

function submitAnswer(answer, btnEl) {
  if (!state.currentQid) return;
  const qid = state.currentQid;
  const level = state.currentQuestionLevel;
  state.currentQid = null;
  socket.emit('question:answer', { qid, answer }, (res) => {
    if (res.error) {
      if (res.error === 'locked') {
        state.levelLocks[level] = Date.now() + res.lockedMs;
        tickLevelLocks();
      }
      return;
    }
    state.levelLocks[level] = Date.now() + res.lockedMs;
    tickLevelLocks();

    const fb = $('feedback');
    if (res.correct) {
      Audio.play('correct');
      if (btnEl) btnEl.classList.add('correct');
      if (res.practice) {
        fb.textContent = '✅ ถูกต้อง! (ฝึกซ้อมเล่นๆ ไม่ได้เหรียญ)';
      } else {
        fb.textContent = `✅ ถูกต้อง! +${res.reward} เหรียญ`;
        spawnCoinPop(`+${res.reward}`);
      }
      fb.className = 'feedback good';
      updateCoins(res.coins);
    } else {
      Audio.play('wrong');
      if (btnEl) btnEl.classList.add('wrong');
      fb.innerHTML = res.correctAnswerTex !== undefined
        ? `❌ ผิด! คำตอบคือ ${texHtml(res.correctAnswerTex, false)}`
        : '❌ ผิด!';
      fb.className = 'feedback bad';
    }
    // the answered question/feedback stays on screen — the just-answered level
    // shows its cooldown badge, but the player can tap any other level immediately.
  });
}

bindTap($('btn-submit-answer'), () => {
  const v = $('answer-input').value.trim();
  if (v) submitAnswer(v);
});
$('answer-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const v = $('answer-input').value.trim();
    if (v) submitAnswer(v);
  }
});

// ---------- SHOP ----------
function renderShop() {
  const wrap = $('shop-items');
  wrap.innerHTML = '';
  for (const [id, item] of Object.entries(state.shop)) {
    const ui = SHOP_UI[id] || { icon: '❓', desc: '' };
    const card = document.createElement('div');
    card.className = 'shop-card';
    card.dataset.item = id;
    card.innerHTML =
      `<div class="icon">${ui.icon}</div>` +
      `<div class="name">${item.name}</div>` +
      `<div class="desc">${ui.desc}</div>` +
      `<div class="price">🪙 ${item.cost}</div>`;
    bindTap(card, () => onShopTap(id));
    wrap.appendChild(card);
  }
  refreshShopAffordability();
}

function refreshShopAffordability() {
  if (!state.shop) return;
  document.querySelectorAll('.shop-card').forEach((card) => {
    const item = state.shop[card.dataset.item];
    card.classList.toggle('unaffordable', item.cost > state.coins);
  });
}

function onShopTap(itemId) {
  if (!state.alive) return;
  const item = state.shop[itemId];
  if (item.cost > state.coins) return toast('เหรียญไม่พอ! ตอบโจทย์เพิ่มก่อน');

  // block while this item is still on its per-player cooldown
  const cdRemain = (state.itemCooldowns[itemId] || 0) - Date.now();
  if (cdRemain > 0) return toast(`${item.name} ยังติดคูลดาวน์อีก ${Math.ceil(cdRemain / 1000)} วิ`);

  // sabotage always needs a single target (solo + team); offensive units only in solo
  const needsTarget =
    (state.mode === 'solo' && (OFFENSIVE.includes(itemId) || TARGETED_SABOTAGE.includes(itemId))) ||
    (state.mode === 'team' && TARGETED_SABOTAGE.includes(itemId));
  if (needsTarget) return openTargetModal(itemId);
  buy(itemId);
}

function buy(itemId, targetId) {
  socket.emit('shop:buy', { item: itemId, targetId }, (res) => {
    if (res.error) {
      if (res.error === 'item_cooldown' && res.remainSec) {
        state.itemCooldowns[itemId] = Date.now() + res.remainSec * 1000; // sync from server
        tickShopCooldowns();
        return toast(`${state.shop[itemId].name} ยังติดคูลดาวน์อีก ${res.remainSec} วิ`);
      }
      const msg = res.error === 'wall_cooldown' && res.remainSec
        ? `กำแพงพังไปหยกๆ รอซื้อใหม่ได้ใน ${res.remainSec} วิ`
        : errMsg(res.error);
      return toast(msg);
    }
    Audio.play('buy');
    if (res.cooldownSec) {
      state.itemCooldowns[itemId] = Date.now() + res.cooldownSec * 1000;
      tickShopCooldowns();
    }
    updateCoins(res.coins);
  });
}

// target picker (solo mode) with live search
function openTargetModal(itemId) {
  const modal = $('modal-target');
  const list = $('target-list');
  const search = $('target-search');
  $('target-title').textContent = `เลือกเป้าหมายสำหรับ ${state.shop[itemId].name}`;
  list.innerHTML = '';
  search.value = '';

  const enemies = [...state.players.values()]
    .filter((p) => p.alive && p.id !== state.you &&
      (state.mode === 'team' ? p.team !== state.yourTeam : true))
    .sort((a, b) => b.hp - a.hp);

  function renderEnemies(filter) {
    list.innerHTML = '';
    const filtered = filter
      ? enemies.filter((p) => p.name.toLowerCase().includes(filter.toLowerCase()))
      : enemies;
    for (const p of filtered) {
      const btn = document.createElement('button');
      btn.className = 'btn target-btn';
      btn.innerHTML = `<span>${escapeHtml(p.name)}</span><small>❤️ ${Math.ceil(p.hp)}</small>`;
      bindTap(btn, () => { closeTargetModal(); buy(itemId, p.id); });
      list.appendChild(btn);
    }
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'ไม่พบผู้เล่นที่ตรงกัน';
      list.appendChild(empty);
    }
  }

  renderEnemies('');

  // live search filter
  search.oninput = () => renderEnemies(search.value.trim());

  const randomBtn = $('btn-target-random');
  const newRandom = randomBtn.cloneNode(true); // clear old bindings
  randomBtn.replaceWith(newRandom);
  bindTap(newRandom, () => { closeTargetModal(); buy(itemId, 'random'); });

  modal.classList.remove('hidden');
  // auto-focus search on desktop; skip on mobile to avoid unwanted keyboard popup
  if (window.innerWidth > 640) setTimeout(() => search.focus(), 80);
}
function closeTargetModal() {
  $('modal-target').classList.add('hidden');
  $('target-search').value = '';
}
bindTap($('btn-target-cancel'), closeTargetModal);

// ---------- SERVER EVENTS ----------
socket.on('events', (events) => {
  for (const ev of events) {
    Arena.handleEvent(ev);
    switch (ev.t) {
      case 'combat:start':
        Audio.play('hit');
        break;
      case 'unit:die':
        Audio.play('unitDeath');
        break;
      case 'base:hp': {
        if (state.mode === 'team') {
          if (state.teams[ev.defender]) state.teams[ev.defender].hp = ev.hp;
        } else {
          const p = state.players.get(ev.defender);
          if (p) p.hp = ev.hp;
        }
        renderHpBars();
        const isMyBase = ev.defender === state.you || (state.mode === 'team' && ev.defender === state.yourTeam);
        if (ev.heal) {
          if (isMyBase) { toast('🔧 ฐานได้รับการซ่อมแซม!'); Audio.play('baseHeal'); }
        } else if (isMyBase) {
          Audio.play('baseDamage');
        }
        break;
      }
      case 'player:eliminated': {
        const p = state.players.get(ev.id);
        if (p) { p.alive = false; p.hp = 0; }
        renderHpBars();
        if (ev.id === state.you) {
          state.alive = false;
          Audio.play('eliminate');
          $('shop-zone').classList.add('dead');
          $('practice-badge').classList.remove('hidden');
          toast('💀 คุณถูกกำจัดแล้ว! ดูเกมต่อได้ และยังฝึกทำโจทย์เล่นๆ ได้จนจบเกม', 4500);
        } else {
          toast(`💀 ${ev.name} ถูกกำจัดแล้ว!`);
        }
        break;
      }
      case 'player:left':
        toast(`${ev.name} ออกจากเกม`);
        break;
      case 'sabotage:sent':
        toast(`ส่ง ${state.shop[ev.type].name} ใส่ ${ev.victims.join(', ')} แล้ว!`);
        break;
      case 'wall:spawn':
        toast(`🧱 ${ev.ownerName} วางกำแพงป้องกัน! (${ev.hp} HP)`, 1500);
        break;
      case 'wall:destroyed': {
        const isMyBase = ev.defender === state.you || (state.mode === 'team' && ev.defender === state.yourTeam);
        if (isMyBase) Audio.play('wallBreak');
        toast(isMyBase ? '🧱 กำแพงของคุณถูกทำลายแล้ว!' : '🧱 กำแพงศัตรูถูกทำลายแล้ว!', 1500);
        break;
      }
    }
  }
});

// sabotage effects hitting ME
socket.on('sabotage', ({ type, duration, from }) => {
  Audio.play('sabotageAlert');
  if (type === 'fog') {
    $('math-zone').classList.add('fogged');
    clearTimeout(state.fogTimer);
    state.fogTimer = setTimeout(() => $('math-zone').classList.remove('fogged'), duration * 1000);
    toast(`🌫️ ${from} ยิง DDoS Fog ใส่คุณ!`);
  } else if (type === 'shuffle') {
    toast(`🌀 ${from} ป่วนปุ่มตอบของคุณ!`);
    clearInterval(state.shuffleTimer);
    const until = Date.now() + duration * 1000;
    const shuffleChoices = () => {
      const choices = $('choices');
      const btns = [...choices.children];
      if (btns.length > 1) {
        for (let i = btns.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [btns[i], btns[j]] = [btns[j], btns[i]];
        }
        btns.forEach((b) => choices.appendChild(b));
      }
    };
    
    // Shuffle immediately
    shuffleChoices();
    
    // And keep shuffling periodically
    state.shuffleTimer = setInterval(() => {
      if (Date.now() > until) return clearInterval(state.shuffleTimer);
      shuffleChoices();
    }, 650);
  }
});

// ---------- GAME OVER ----------
function celebrate() {
  const colors = ['#2563eb', '#f59e0b', '#16a34a', '#dc2626', '#7c3aed'];
  for (let i = 0; i < 80; i++) {
    const d = document.createElement('div');
    d.className = 'confetti';
    d.style.left = `${Math.random() * 100}vw`;
    d.style.background = colors[i % colors.length];
    d.style.animationDelay = `${Math.random() * 0.9}s`;
    d.style.animationDuration = `${2.2 + Math.random() * 1.6}s`;
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 5000);
  }
}

// leaderboard rows come pre-sorted from the server: solo by survival rank, team by MVP score
function renderLeaderboard(rows, winningTeam) {
  const wrap = $('end-leaderboard');
  wrap.innerHTML = '';
  rows.forEach((r, i) => {
    const isMe = r.id === state.you;
    const isWinTeam = state.mode === 'team' && winningTeam && r.team === winningTeam;
    const row = document.createElement('div');
    row.className = 'lb2-row' + (isMe ? ' me' : '') + (isWinTeam ? ' win' : '');
    const rankLabel = state.mode === 'solo'
      ? (r.rank === 1 ? '🏆' : `#${r.rank}`)
      : (i === 0 ? '🏆' : `#${i + 1}`);
    row.innerHTML =
      `<div class="lb2-rank">${rankLabel}</div>` +
      `<div class="lb2-name">${escapeHtml(r.name)}${isMe ? ' (คุณ)' : ''}</div>` +
      `<div class="lb2-stats"><span>🪙${r.coinsEarned}</span><span>✅${r.correct}</span><span>🪖${r.unitsSent}</span></div>`;
    wrap.appendChild(row);
  });
}

socket.on('game:over', (result) => {
  Arena.stop();
  Audio.stopMusic();
  setArenaFullscreen(false);
  clearInterval(state.lockTicker);
  clearInterval(state.shuffleTimer);

  let won = false;
  let title, detail;
  if (result.type === 'team') {
    if (result.winner === 'draw') {
      title = '🤝 เสมอ!'; detail = 'ฐานทั้งสองทีมถูกทำลายพร้อมกัน';
    } else {
      won = result.winner === state.yourTeam;
      title = won ? '🏆 ทีมของคุณชนะ!' : '💔 ทีมของคุณแพ้';
      detail = `ทีม ${result.winner} ทำลายฐานฝ่ายตรงข้ามสำเร็จ`;
    }
  } else {
    if (result.winner && result.winner.id === state.you) {
      won = true;
      title = '🏆 คุณคือผู้รอดชีวิตคนสุดท้าย!';
      detail = 'Last man standing — ยอดเยี่ยม!';
    } else if (result.winner) {
      title = 'จบเกม';
      detail = `🏆 ผู้ชนะคือ ${result.winner.name}`;
    } else {
      title = 'จบเกม';
      detail = 'ไม่มีผู้รอดชีวิต';
    }
  }
  $('end-title').textContent = title;
  $('end-detail').textContent = detail;
  const winningTeam = result.type === 'team' && result.winner !== 'draw' ? result.winner : null;
  renderLeaderboard(result.leaderboard || [], winningTeam);
  showScreen('screen-end');
  Audio.play(result.type === 'team' && result.winner === 'draw' ? 'draw' : (won ? 'win' : 'lose'));
  if (won) celebrate();
});

bindTap($('btn-home'), () => location.reload());

socket.on('disconnect', () => {
  if (document.querySelector('#screen-game.active') || document.querySelector('#screen-lobby.active')) {
    toast('การเชื่อมต่อไม่เสถียร กำลังพยายามเชื่อมต่อใหม่...', 3000);
  }
});

socket.on('connect', () => {
  // If we reconnected but the session was lost, reload if we were in game.
  if (state.you && !socket.recovered) {
    if (document.querySelector('#screen-game.active') || document.querySelector('#screen-lobby.active')) {
      toast('หมดเวลาเชื่อมต่อ กลับสู่หน้าแรก...', 1500);
      setTimeout(() => location.reload(), 1500);
    }
  }
});
