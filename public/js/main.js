// Client controller: socket wiring, UI state, math zone, shop, sabotage effects.
import { Arena } from './arena3d.js';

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
  lockTicker: null,
  shuffleTimer: null,
  fogTimer: null,
};

// Thai display info for shop items (stats come from the server)
const SHOP_UI = {
  drone:    { icon: '🛸', desc: 'เร็ว เลือดน้อย' },
  mech:     { icon: '🤖', desc: 'ช้า เลือดหนา (แทงก์)' },
  breaker:  { icon: '💥', desc: 'บอส! ดาเมจฐานมหาศาล' },
  turret:   { icon: '🔫', desc: 'ป้อมเลเซอร์ยิงศัตรู 15 วิ' },
  firewall: { icon: '🧱', desc: 'กำแพงกันฐาน มีเลือดของตัวเอง อยู่จนกว่าจะพัง' },
  repair:   { icon: '🔧', desc: 'ซ่อมฐานทันที +10%' },
  fog:      { icon: '🌫️', desc: 'เบลอโจทย์ศัตรู 6 วิ' },
  shuffle:  { icon: '🌀', desc: 'สลับปุ่มตอบของศัตรู 5 วิ' },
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
  hp_full: 'เลือดเต็มแล้ว ไม่ต้องซ่อม!',
};
const errMsg = (e) => ERRORS[e] || 'เกิดข้อผิดพลาด: ' + e;

// ---------- HOME ----------
bindTap($('btn-create'), () => {
  const name = $('name-input').value.trim();
  if (!name) return ($('home-error').textContent = 'กรุณาใส่ชื่อก่อน');
  socket.emit('room:create', { name }, (res) => {
    if (res.error) return ($('home-error').textContent = errMsg(res.error));
    state.you = res.you;
    showScreen('screen-lobby');
  });
});

bindTap($('btn-join'), () => {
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

socket.on('game:start', (g) => {
  state.mode = g.mode;
  state.shop = g.shop;
  state.coins = g.coins;
  state.teams = g.teams;
  state.alive = true;
  state.selectedLevel = null;
  state.currentQid = null;
  state.currentQuestionLevel = null;
  state.levelLocks = { 1: 0, 2: 0, 3: 0, type: 0 };
  state.players.clear();
  for (const p of g.players) state.players.set(p.id, { ...p });
  const me = state.players.get(state.you);
  state.yourTeam = me ? me.team : null;

  $('dead-overlay').classList.add('hidden');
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
  state.lockTicker = setInterval(tickLevelLocks, 300);

  if (g.mode === 'team') toast(`คุณอยู่ทีม ${state.yourTeam === 'A' ? '🔵 A' : '🟠 B'}`);
});

// ---------- HP BARS / LEADERBOARD ----------
function renderHpBars() {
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

// ---------- MATH ZONE ----------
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

function requestQuestion(level) {
  if (!state.alive) return;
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
      if (btnEl) btnEl.classList.add('correct');
      fb.textContent = `✅ ถูกต้อง! +${res.reward} เหรียญ`;
      fb.className = 'feedback good';
      updateCoins(res.coins);
    } else {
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

  const needsTarget = state.mode === 'solo' &&
    (OFFENSIVE.includes(itemId) || TARGETED_SABOTAGE.includes(itemId));
  if (needsTarget) return openTargetModal(itemId);
  buy(itemId);
}

function buy(itemId, targetId) {
  socket.emit('shop:buy', { item: itemId, targetId }, (res) => {
    if (res.error) return toast(errMsg(res.error));
    updateCoins(res.coins);
  });
}

// target picker (solo mode)
function openTargetModal(itemId) {
  const modal = $('modal-target');
  const list = $('target-list');
  $('target-title').textContent = `เลือกเป้าหมายสำหรับ ${state.shop[itemId].name}`;
  list.innerHTML = '';

  const enemies = [...state.players.values()]
    .filter((p) => p.alive && p.id !== state.you)
    .sort((a, b) => b.hp - a.hp);

  for (const p of enemies) {
    const btn = document.createElement('button');
    btn.className = 'btn target-btn';
    btn.innerHTML = `<span>${escapeHtml(p.name)}</span><small>❤️ ${Math.ceil(p.hp)}</small>`;
    bindTap(btn, () => { closeTargetModal(); buy(itemId, p.id); });
    list.appendChild(btn);
  }

  const randomBtn = $('btn-target-random');
  const newRandom = randomBtn.cloneNode(true); // clear old bindings
  randomBtn.replaceWith(newRandom);
  bindTap(newRandom, () => { closeTargetModal(); buy(itemId, 'random'); });

  modal.classList.remove('hidden');
}
function closeTargetModal() { $('modal-target').classList.add('hidden'); }
bindTap($('btn-target-cancel'), closeTargetModal);

// ---------- SERVER EVENTS ----------
socket.on('events', (events) => {
  for (const ev of events) {
    Arena.handleEvent(ev);
    switch (ev.t) {
      case 'base:hp': {
        if (state.mode === 'team') {
          if (state.teams[ev.defender]) state.teams[ev.defender].hp = ev.hp;
        } else {
          const p = state.players.get(ev.defender);
          if (p) p.hp = ev.hp;
        }
        renderHpBars();
        if (ev.heal) toast('🔧 ฐานได้รับการซ่อมแซม!');
        break;
      }
      case 'player:eliminated': {
        const p = state.players.get(ev.id);
        if (p) { p.alive = false; p.hp = 0; }
        renderHpBars();
        if (ev.id === state.you) {
          state.alive = false;
          $('dead-overlay').classList.remove('hidden');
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
      case 'wall:destroyed':
        toast(ev.defender === state.you || (state.mode === 'team' && ev.defender === state.yourTeam)
          ? '🧱 กำแพงของคุณถูกทำลายแล้ว!'
          : '🧱 กำแพงศัตรูถูกทำลายแล้ว!', 1500);
        break;
    }
  }
});

// sabotage effects hitting ME
socket.on('sabotage', ({ type, duration, from }) => {
  if (type === 'fog') {
    $('math-zone').classList.add('fogged');
    clearTimeout(state.fogTimer);
    state.fogTimer = setTimeout(() => $('math-zone').classList.remove('fogged'), duration * 1000);
    toast(`🌫️ ${from} ยิง DDoS Fog ใส่คุณ!`);
  } else if (type === 'shuffle') {
    toast(`🌀 ${from} ป่วนปุ่มตอบของคุณ!`);
    clearInterval(state.shuffleTimer);
    const until = Date.now() + duration * 1000;
    state.shuffleTimer = setInterval(() => {
      if (Date.now() > until) return clearInterval(state.shuffleTimer);
      const choices = $('choices');
      const btns = [...choices.children];
      if (btns.length > 1) {
        for (let i = btns.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [btns[i], btns[j]] = [btns[j], btns[i]];
        }
        btns.forEach((b) => choices.appendChild(b));
      }
    }, 650);
  }
});

// ---------- GAME OVER ----------
socket.on('game:over', (result) => {
  Arena.stop();
  clearInterval(state.lockTicker);
  clearInterval(state.shuffleTimer);

  let title, detail;
  if (result.type === 'team') {
    if (result.winner === 'draw') {
      title = '🤝 เสมอ!'; detail = 'ฐานทั้งสองทีมถูกทำลายพร้อมกัน';
    } else {
      const won = result.winner === state.yourTeam;
      title = won ? '🏆 ทีมของคุณชนะ!' : '💔 ทีมของคุณแพ้';
      detail = `ทีม ${result.winner} ทำลายฐานฝ่ายตรงข้ามสำเร็จ`;
    }
  } else {
    if (result.winner && result.winner.id === state.you) {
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
  showScreen('screen-end');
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
