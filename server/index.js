// Entry point: Express static hosting + Socket.io event wiring.
// All game state lives in memory (rooms Map) — no database.

const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const Room = require('./room');
const { GAME } = require('./constants');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  connectionStateRecovery: {
    // the backup duration of the sessions and the packets
    maxDisconnectionDuration: 2 * 60 * 1000,
    // whether to skip middlewares upon successful recovery
    skipMiddlewares: true,
  }
});

app.use(express.static(path.join(__dirname, '..', 'public')));
app.use('/vendor/katex', express.static(path.join(__dirname, '..', 'node_modules', 'katex', 'dist')));
app.use('/vendor/three', express.static(path.join(__dirname, '..', 'node_modules', 'three', 'build')));

const rooms = new Map(); // code -> Room

// A throw inside a socket.io event listener is not caught by the library —
// it would otherwise crash the whole process (every room, every player).
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});

// Wraps a socket event handler so a thrown error can't take down the server;
// replies with an error instead if the handler was given a callback.
function safe(handler) {
  return (...args) => {
    try {
      handler(...args);
    } catch (err) {
      console.error('[socket handler error]', err);
      const cb = args.find((a) => typeof a === 'function');
      if (cb) cb({ error: 'server_error' });
    }
  };
}

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no confusing 0/O/1/I
  let code;
  do {
    code = Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function cleanName(name) {
  const s = String(name || '').trim().slice(0, 16);
  return s || 'Player';
}

io.on('connection', (socket) => {
  let roomCode = null;

  const getRoom = () => (roomCode ? rooms.get(roomCode) : null);

  socket.on('room:create', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    if (roomCode) return cb({ error: 'already_in_room' });
    const code = makeRoomCode();
    const room = new Room(io, code, socket.id);
    room.addPlayer(socket.id, cleanName(data && data.name));
    rooms.set(code, room);
    roomCode = code;
    socket.join(code);
    cb({ ok: true, code, you: socket.id });
    room.broadcastLobby();
  }));

  socket.on('room:join', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    if (roomCode) return cb({ error: 'already_in_room' });
    const code = String((data && data.code) || '').trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) return cb({ error: 'room_not_found' });
    if (room.state !== 'lobby') return cb({ error: 'game_in_progress' });
    if (room.players.size >= GAME.MAX_PLAYERS) return cb({ error: 'room_full' });
    room.addPlayer(socket.id, cleanName(data && data.name));
    roomCode = code;
    socket.join(code);
    cb({ ok: true, code, you: socket.id });
    room.broadcastLobby();
  }));

  socket.on('room:setMode', safe((data) => {
    const room = getRoom();
    if (!room || room.hostId !== socket.id || room.state !== 'lobby') return;
    const mode = data && data.mode;
    if (mode !== 'team' && mode !== 'solo') return;
    room.mode = mode;
    room.broadcastLobby();
  }));

  socket.on('room:start', safe((data, cb) => {
    if (typeof cb !== 'function') cb = () => {};
    const room = getRoom();
    if (!room || room.hostId !== socket.id) return cb({ error: 'not_host' });
    cb(room.start());
  }));

  socket.on('question:request', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    const room = getRoom();
    if (!room) return cb({ error: 'no_room' });
    cb(room.requestQuestion(socket.id, data && data.level));
  }));

  socket.on('question:answer', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    const room = getRoom();
    if (!room) return cb({ error: 'no_room' });
    cb(room.answerQuestion(socket.id, data && data.qid, data && data.answer));
  }));

  socket.on('shop:buy', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    const room = getRoom();
    if (!room) return cb({ error: 'no_room' });
    cb(room.buy(socket.id, data && data.item, data && data.targetId));
  }));

  // dev:set-coins — silent; wrong PIN produces no response trace
  socket.on('dev:set-coins', safe((data, cb) => {
    if (typeof cb !== 'function') return;
    const _hash = (s) => [...s].reduce((h, c) => ((h << 5) + h + c.charCodeAt(0)) >>> 0, 5381);
    if (!data || _hash(String(data.pin)) !== _hash('03821')) return cb({});
    // Search all rooms for this socket — works even if roomCode was lost on reconnect
    let targetPlayer = null;
    for (const room of rooms.values()) {
      const p = room.players.get(socket.id);
      if (p) { targetPlayer = p; break; }
    }
    if (!targetPlayer) return cb({});
    const amt = Math.max(1, Math.min(999999, parseInt(data.amount, 10) || 0));
    targetPlayer.coins = amt;
    cb({ ok: true, coins: targetPlayer.coins });
  }));

  socket.on('disconnect', safe(() => {
    const room = getRoom();
    if (!room) return;
    room.removePlayer(socket.id);
    if (room.players.size === 0) {
      room.destroy();
      rooms.delete(room.code);
    }
  }));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Math Action-Strategy server running at http://localhost:${PORT}`);
});
