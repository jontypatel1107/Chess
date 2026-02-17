// ═══════════════════════════════════════════════════════
//  KnightMare Chess — Production Backend
//  Node.js + Express + Socket.io + Redis (optional)
//
//  Deploy to: Railway / Render / Fly.io / Heroku
// ═══════════════════════════════════════════════════════

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  pingTimeout: 60000,
  pingInterval: 25000
});

// ── In-memory room store (replace with Redis for scaling) ──
const rooms = new Map();
// room structure:
// {
//   id: string,
//   players: [{socketId, name, color}],
//   board: string (JSON),
//   turn: 'w'|'b',
//   castlingRights: object,
//   enPassant: null | [r,c],
//   status: 'waiting'|'active'|'finished',
//   createdAt: Date,
//   drawOffer: null | socketId
// }

// ── Online players tracker ──
const onlinePlayers = new Map(); // socketId -> { name, roomId }

// ── Serve the frontend ──
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

// REST API endpoints
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    rooms: rooms.size, 
    players: onlinePlayers.size,
    uptime: process.uptime()
  });
});

app.get('/api/rooms', (req, res) => {
  const publicRooms = [];
  for(const [id, room] of rooms) {
    if(room.status === 'waiting') {
      publicRooms.push({
        id,
        players: room.players.length,
        createdAt: room.createdAt
      });
    }
  }
  res.json({ rooms: publicRooms });
});

app.get('/api/room/:id', (req, res) => {
  const room = rooms.get(req.params.id.toUpperCase());
  if(!room) return res.status(404).json({ error: 'Room not found' });
  res.json({
    id: room.id,
    players: room.players.map(p => ({ name: p.name, color: p.color })),
    status: room.status,
    turn: room.turn
  });
});

// ── Socket.io Connection Handler ──
io.on('connection', (socket) => {
  console.log(`[CONNECT] ${socket.id}`);

  // ── CREATE ROOM ──
  socket.on('create_room', ({ name, timeControl = 600 }, callback) => {
    const roomId = crypto.randomBytes(3).toString('hex').toUpperCase();
    
    const room = {
      id: roomId,
      players: [{
        socketId: socket.id,
        name: sanitize(name),
        color: 'w'
      }],
      board: null, // initialized when game starts
      turn: 'w',
      castlingRights: { wK: true, wQ: true, bK: true, bQ: true },
      enPassant: null,
      clocks: { w: timeControl, b: timeControl },
      status: 'waiting',
      createdAt: new Date(),
      drawOffer: null,
      moveHistory: []
    };

    rooms.set(roomId, room);
    socket.join(roomId);
    socket.data = { name: sanitize(name), roomId, color: 'w' };
    onlinePlayers.set(socket.id, { name: sanitize(name), roomId });

    console.log(`[ROOM CREATED] ${roomId} by ${name}`);

    callback?.({ 
      success: true, 
      roomId, 
      color: 'w',
      message: `Room ${roomId} created. Share the code!`
    });

    // Broadcast updated room count
    io.emit('lobby_update', { rooms: getWaitingRooms() });
  });

  // ── JOIN ROOM ──
  socket.on('join_room', ({ name, roomId }, callback) => {
    const code = roomId?.toUpperCase();
    const room = rooms.get(code);

    if(!room) {
      return callback?.({ success: false, error: 'Room not found' });
    }
    if(room.status !== 'waiting') {
      return callback?.({ success: false, error: 'Game already in progress' });
    }
    if(room.players.length >= 2) {
      return callback?.({ success: false, error: 'Room is full' });
    }

    const playerColor = 'b';
    room.players.push({
      socketId: socket.id,
      name: sanitize(name),
      color: playerColor
    });
    room.status = 'active';

    socket.join(code);
    socket.data = { name: sanitize(name), roomId: code, color: playerColor };
    onlinePlayers.set(socket.id, { name: sanitize(name), roomId: code });

    console.log(`[JOIN] ${name} joined room ${code}`);

    callback?.({ 
      success: true, 
      roomId: code, 
      color: playerColor 
    });

    // Notify host that guest joined
    const host = room.players[0];
    io.to(code).emit('game_start', {
      players: room.players.map(p => ({ name: p.name, color: p.color })),
      timeControl: room.clocks
    });

    // Update lobby
    io.emit('lobby_update', { rooms: getWaitingRooms() });
  });

  // ── GAME MOVE ──
  socket.on('make_move', ({ move }) => {
    const { roomId, color } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room || room.status !== 'active') return;
    if(room.turn !== color) return; // Not your turn

    // Validate basic move structure
    if(!isValidMoveStructure(move)) return;

    // Apply move server-side (optional: full chess engine validation)
    room.turn = color === 'w' ? 'b' : 'w';
    room.moveHistory.push({ move, color, timestamp: Date.now() });
    room.drawOffer = null; // Reset draw offer on move

    // Broadcast move to opponent
    socket.to(roomId).emit('opponent_move', { move, turn: room.turn });

    // Echo back to mover for confirmation
    socket.emit('move_confirmed', { move, turn: room.turn });

    console.log(`[MOVE] Room ${roomId} ${color}: ${JSON.stringify(move.from)}->${JSON.stringify(move.to)}`);
  });

  // ── CLOCK SYNC ──
  socket.on('clock_sync', ({ clocks }) => {
    const { roomId, color } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room) return;

    // Host sends clock updates
    if(room.players[0]?.socketId === socket.id) {
      room.clocks = clocks;
      socket.to(roomId).emit('clock_update', { clocks });
    }
  });

  // ── CHAT ──
  socket.on('chat_message', ({ msg }) => {
    const { roomId, name } = socket.data;
    if(!roomId || !msg?.trim()) return;

    const clean = sanitize(msg).substring(0, 120);
    io.to(roomId).emit('chat_message', { 
      name, 
      msg: clean, 
      timestamp: Date.now() 
    });
  });

  // ── OFFER DRAW ──
  socket.on('offer_draw', () => {
    const { roomId, name } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room || room.status !== 'active') return;
    if(room.drawOffer === socket.id) return; // Already offered

    room.drawOffer = socket.id;
    socket.to(roomId).emit('draw_offered', { name });
  });

  socket.on('accept_draw', () => {
    const { roomId } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room || !room.drawOffer || room.drawOffer === socket.id) return;

    room.status = 'finished';
    io.to(roomId).emit('game_ended', { result: 'draw', reason: 'Draw by agreement' });
    cleanupRoom(roomId, 60000);
  });

  socket.on('decline_draw', () => {
    const { roomId } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(room) room.drawOffer = null;
    socket.to(roomId).emit('draw_declined');
  });

  // ── RESIGN ──
  socket.on('resign', () => {
    const { roomId, name, color } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room || room.status !== 'active') return;

    room.status = 'finished';
    const winner = color === 'w' ? 'b' : 'w';

    io.to(roomId).emit('game_ended', { 
      result: 'resign', 
      winner,
      reason: `${name} resigned` 
    });

    console.log(`[RESIGN] ${name} in room ${roomId}`);
    cleanupRoom(roomId, 60000);
  });

  // ── GAME ENDED (checkmate, stalemate, time) ──
  socket.on('report_game_end', ({ result, reason }) => {
    const { roomId } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room || room.status === 'finished') return;

    room.status = 'finished';
    io.to(roomId).emit('game_ended', { result, reason });
    cleanupRoom(roomId, 120000);
  });

  // ── REMATCH ──
  socket.on('request_rematch', () => {
    const { roomId, name } = socket.data;
    if(!roomId) return;
    socket.to(roomId).emit('rematch_offered', { name });
  });

  socket.on('accept_rematch', () => {
    const { roomId } = socket.data;
    if(!roomId) return;

    const room = rooms.get(roomId);
    if(!room) return;

    // Swap colors
    room.players = room.players.map(p => ({
      ...p,
      color: p.color === 'w' ? 'b' : 'w'
    }));
    room.turn = 'w';
    room.status = 'active';
    room.moveHistory = [];
    room.drawOffer = null;
    room.castlingRights = { wK: true, wQ: true, bK: true, bQ: true };
    room.enPassant = null;

    // Update socket data for each player
    for(const p of room.players) {
      io.sockets.sockets.get(p.socketId)?.data && 
        (io.sockets.sockets.get(p.socketId).data.color = p.color);
    }

    io.to(roomId).emit('rematch_start', {
      players: room.players.map(p => ({ name: p.name, color: p.color }))
    });
  });

  // ── DISCONNECT ──
  socket.on('disconnect', (reason) => {
    const { roomId, name, color } = socket.data || {};
    console.log(`[DISCONNECT] ${name || socket.id} (${reason})`);

    onlinePlayers.delete(socket.id);

    if(roomId) {
      const room = rooms.get(roomId);
      if(room && room.status === 'active') {
        socket.to(roomId).emit('opponent_disconnected', { 
          name,
          reconnectWindow: 30
        });

        // Give 30 seconds to reconnect
        setTimeout(() => {
          const r = rooms.get(roomId);
          if(r && !r.players.find(p => p.socketId === socket.id && p.reconnected)) {
            r.status = 'finished';
            socket.to(roomId).emit('game_ended', { 
              result: 'disconnect', 
              reason: `${name} disconnected` 
            });
            cleanupRoom(roomId, 60000);
          }
        }, 30000);
      } else if(room && room.status === 'waiting') {
        // Host left before anyone joined
        rooms.delete(roomId);
        io.emit('lobby_update', { rooms: getWaitingRooms() });
      }
    }

    io.emit('lobby_update', { rooms: getWaitingRooms() });
  });

  // ── RECONNECT ──
  socket.on('reconnect_to_room', ({ roomId, name }, callback) => {
    const code = roomId?.toUpperCase();
    const room = rooms.get(code);

    if(!room) return callback?.({ success: false, error: 'Room expired' });

    const player = room.players.find(p => p.name === sanitize(name));
    if(!player) return callback?.({ success: false, error: 'Player not found in room' });

    // Update socket ID
    player.socketId = socket.id;
    player.reconnected = true;
    socket.join(code);
    socket.data = { name: player.name, roomId: code, color: player.color };
    onlinePlayers.set(socket.id, { name: player.name, roomId: code });

    // Notify opponent
    socket.to(code).emit('opponent_reconnected', { name: player.name });

    callback?.({
      success: true,
      color: player.color,
      turn: room.turn,
      moveHistory: room.moveHistory,
      clocks: room.clocks,
      status: room.status
    });
  });
});

// ── HELPERS ──
function sanitize(str) {
  if(!str) return 'Anonymous';
  return String(str).replace(/[<>&"']/g, '').trim().substring(0, 20);
}

function isValidMoveStructure(move) {
  if(!move) return false;
  const { from, to } = move;
  if(!Array.isArray(from) || !Array.isArray(to)) return false;
  if(from.length !== 2 || to.length !== 2) return false;
  return from.concat(to).every(v => typeof v === 'number' && v >= 0 && v < 8);
}

function getWaitingRooms() {
  const list = [];
  for(const [id, room] of rooms) {
    if(room.status === 'waiting') {
      list.push({
        id,
        host: room.players[0]?.name,
        createdAt: room.createdAt
      });
    }
  }
  return list;
}

function cleanupRoom(roomId, delayMs) {
  setTimeout(() => {
    const room = rooms.get(roomId);
    if(room && (room.status === 'finished' || Date.now() - room.createdAt > 7200000)) {
      rooms.delete(roomId);
      console.log(`[CLEANUP] Room ${roomId} deleted`);
    }
  }, delayMs);
}

// ── Cleanup stale rooms every 10 minutes ──
setInterval(() => {
  const now = Date.now();
  for(const [id, room] of rooms) {
    if(room.status === 'waiting' && now - room.createdAt > 1800000) {
      rooms.delete(id);
    }
    if(room.status === 'active' && now - room.createdAt > 7200000) {
      io.to(id).emit('game_ended', { result: 'timeout', reason: 'Session expired' });
      rooms.delete(id);
    }
  }
}, 600000);

// ── Start server ──
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`
  ♛ KnightMare Chess Server
  ─────────────────────────
  Running on port ${PORT}
  Environment: ${process.env.NODE_ENV || 'development'}
  `);
});

module.exports = { app, server };
