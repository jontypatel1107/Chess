# ♛ KnightMare Chess — Deployment Guide

## What's Included

| File | Purpose |
|------|---------|
| `chess-app.html` | Complete frontend (works standalone with same-browser P2P) |
| `server.js` | Node.js + Socket.io backend for true cross-device multiplayer |
| `package.json` | Dependencies |

---

## 🚀 Option 1: Play Right Now (No Server Needed)

Open `chess-app.html` in a browser — it works immediately using `BroadcastChannel` for same-browser tab communication, or `localStorage` for cross-tab.

**Limitation:** Only works between tabs/windows in the same browser on the same device.

---

## 🌐 Option 2: Deploy for Cross-Device Online Multiplayer

### Step 1: Set up the project

```bash
mkdir knightmare-chess && cd knightmare-chess
# Copy server.js and package.json here
mkdir public
# Copy chess-app.html into public/index.html
cp chess-app.html public/index.html
npm install
```

### Step 2: Wire frontend to WebSocket backend

In `chess-app.html`, add Socket.io client before `</body>`:

```html
<script src="/socket.io/socket.io.js"></script>
<script>
  const socket = io();

  // Replace broadcastMsg with:
  function broadcastMsg(data) {
    switch(data.type) {
      case 'HOST_READY':
        socket.emit('create_room', { name: data.name }, (res) => {
          if(res.success) {
            roomId = res.roomId;
            myColor = 'w';
            document.getElementById('room-display').textContent = roomId;
          }
        });
        break;
      case 'GUEST_JOIN':
        socket.emit('join_room', { name: data.name, roomId: data.room }, (res) => {
          if(res.success) { myColor = 'b'; }
          else showToast(res.error, 'error');
        });
        break;
      case 'MOVE':
        socket.emit('make_move', { move: data.move });
        break;
      case 'CHAT':
        socket.emit('chat_message', { msg: data.msg });
        break;
      case 'OFFER_DRAW':
        socket.emit('offer_draw');
        break;
      case 'RESIGN':
        socket.emit('resign');
        break;
    }
  }

  // Receive events:
  socket.on('game_start', ({ players }) => {
    const opp = players.find(p => p.color !== myColor);
    updateOpponentName(opp.name);
    opponentConnected = true;
    updateStatusPill();
    startClocks();
    addChatMsg('Game started!', 'system');
  });

  socket.on('opponent_move', ({ move }) => receiveOpponentMove(move));

  socket.on('chat_message', ({ name, msg }) => {
    if(name !== document.getElementById('name-bottom').textContent)
      addChatMsg(name + ': ' + msg, 'them');
  });

  socket.on('draw_offered', ({ name }) => {
    if(confirm(name + ' offers a draw. Accept?')) {
      socket.emit('accept_draw');
      endGame('draw', 'Draw by agreement');
    } else {
      socket.emit('decline_draw');
    }
  });

  socket.on('game_ended', ({ result, winner, reason }) => {
    const myResult = winner
      ? (winner === myColor ? 'win' : 'lose')
      : (result === 'draw' ? 'draw' : 'lose');
    endGame(myResult, reason);
  });

  socket.on('opponent_disconnected', ({ name, reconnectWindow }) => {
    showToast(name + ' disconnected. Waiting ' + reconnectWindow + 's...', 'info');
  });
</script>
```

### Step 3: Deploy

#### Railway (Recommended — Free)
```bash
npm install -g @railway/cli
railway login
railway init
railway up
```
Your app is live at `https://your-app.railway.app`

#### Render (Free)
1. Push to GitHub
2. Go to render.com → New Web Service
3. Connect repo, set build: `npm install`, start: `npm start`
4. Done! Free SSL + WebSockets included.

#### Fly.io
```bash
npm install -g flyctl
fly auth login
fly launch
fly deploy
```

#### Heroku
```bash
heroku create knightmare-chess
git push heroku main
heroku open
```

---

## ⚡ Optional Enhancements

### Redis for scaling across multiple server instances
```bash
npm install socket.io-redis ioredis
```

```js
const { createAdapter } = require('@socket.io/redis-adapter');
const Redis = require('ioredis');
const pub = new Redis(process.env.REDIS_URL);
const sub = pub.duplicate();
io.adapter(createAdapter(pub, sub));
```

### PostgreSQL for game history
```bash
npm install pg
```
Store finished games with full PGN notation for replay.

### Authentication
```bash
npm install jsonwebtoken bcryptjs
```
Add user accounts so players can track their rating (ELO system).

---

## 🎮 Features Already Working

- ✅ Full legal chess (en passant, castling, promotion, check, checkmate, stalemate)
- ✅ Algebraic notation move history
- ✅ 10-minute clocks with low-time warning
- ✅ Captured pieces display
- ✅ In-game chat
- ✅ Draw offers & resign
- ✅ Play vs Bot (random/capture AI)
- ✅ Room codes for online play
- ✅ Reconnection handling (backend)
- ✅ Beautiful dark gold UI

---

## API Reference

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Server status |
| `/api/rooms` | GET | List open rooms |
| `/api/room/:id` | GET | Room details |

Socket events: `create_room`, `join_room`, `make_move`, `chat_message`, `offer_draw`, `accept_draw`, `resign`, `reconnect_to_room`
