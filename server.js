const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const ADMIN_EMAIL = 'duckhangt2@gmail.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin1234';
const USERS_FILE = path.join(__dirname, 'users.json');

const rooms = new Map();
const bans = new Map();

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}

function loadUsers() {
  try {
    if (!fs.existsSync(USERS_FILE)) return {};
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function saveUsers(users) {
  fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
}

function isAdmin(email) {
  return String(email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

// --- API ĐĂNG KÝ / ĐĂNG NHẬP TRÊN SERVER ---
app.post('/api/register', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const name = String(req.body?.name || '').trim() || email.split('@')[0];

  if (!email.includes('@') || password.length < 4) {
    return res.status(400).json({ error: 'Email không hợp lệ hoặc mật khẩu dưới 4 ký tự.' });
  }
  if (email === ADMIN_EMAIL) {
    return res.status(403).json({ error: 'Email admin được khóa, hãy dùng tab Đăng nhập.' });
  }

  const users = loadUsers();
  if (users[email]) {
    return res.status(409).json({ error: 'Email này đã có người đăng ký.' });
  }

  const salt = crypto.randomBytes(16).toString('hex');
  users[email] = {
    email,
    name,
    salt,
    hash: hashPassword(password, salt),
    elo: 1200,
    w: 0,
    d: 0,
    l: 0
  };
  saveUsers(users);

  const { salt: _s, hash: _h, ...safeUser } = users[email];
  return res.json({ user: { ...safeUser, isAdmin: false } });
});

app.post('/api/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');

  if (email === ADMIN_EMAIL) {
    if (password !== ADMIN_PASSWORD) {
      return res.status(401).json({ error: 'Sai mật khẩu Admin.' });
    }
    return res.json({
      user: {
        email: ADMIN_EMAIL,
        name: 'Admin',
        elo: 9999,
        w: 0,
        d: 0,
        l: 0,
        isAdmin: true
      }
    });
  }

  const users = loadUsers();
  const entry = users[email];
  if (!entry) {
    return res.status(401).json({ error: 'Sai email hoặc tài khoản chưa đăng ký.' });
  }

  const actual = Buffer.from(hashPassword(password, entry.salt), 'hex');
  const expected = Buffer.from(entry.hash, 'hex');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return res.status(401).json({ error: 'Sai email hoặc mật khẩu.' });
  }

  const { salt: _s, hash: _h, ...safeUser } = entry;
  return res.json({ user: { ...safeUser, isAdmin: false } });
});

// --- BAN / PHÒNG ---
function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return rooms.has(code) ? generateRoomCode() : code;
}

function createInitialBoard() {
  return [
    ['br', 'bn', 'bb', 'bq', 'bk', 'bb', 'bn', 'br'],
    ['bp', 'bp', 'bp', 'bp', 'bp', 'bp', 'bp', 'bp'],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    [null, null, null, null, null, null, null, null],
    ['wp', 'wp', 'wp', 'wp', 'wp', 'wp', 'wp', 'wp'],
    ['wr', 'wn', 'wb', 'wq', 'wk', 'wb', 'wn', 'wr']
  ];
}

function cleanupExpiredBans() {
  const now = Date.now();
  for (const [k, b] of bans.entries()) {
    if (b.until !== null && b.until <= now) bans.delete(k);
  }
}

function getActiveBan(email, socketId) {
  cleanupExpiredBans();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const keys = [];
  if (cleanEmail) keys.push(cleanEmail);
  if (socketId) keys.push('sock:' + socketId);

  const now = Date.now();
  for (const k of keys) {
    const b = bans.get(k);
    if (!b) continue;
    const remainingMin = b.until === null ? null : Math.max(1, Math.ceil((b.until - now) / 60000));
    return { ...b, key: k, remainingMin };
  }
  return null;
}

function serializeBans() {
  cleanupExpiredBans();
  const now = Date.now();
  return [...bans.entries()].map(([key, b]) => ({
    key,
    targetName: b.targetName || key,
    reason: b.reason || 'Vi phạm luật chơi',
    remainingMin: b.until === null ? null : Math.max(1, Math.ceil((b.until - now) / 60000))
  }));
}

function serializeRoom(room) {
  return {
    code: room.code,
    board: room.board,
    turn: room.turn,
    players: {
      w: room.players.w ? { id: room.players.w.id, name: room.players.w.name, email: room.players.w.email } : null,
      b: room.players.b ? { id: room.players.b.id, name: room.players.b.name, email: room.players.b.email } : null
    },
    spectatorsCount: room.spectators.length,
    reports: room.reports || []
  };
}

io.on('connection', (socket) => {
  const initialBan = getActiveBan('', socket.id);
  if (initialBan) socket.emit('banned_notice', initialBan);

  socket.on('create_room', ({ name, email } = {}) => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const ban = getActiveBan(cleanEmail, socket.id);
    if (ban) return socket.emit('banned_notice', ban);

    const code = generateRoomCode();
    const room = {
      code,
      board: createInitialBoard(),
      turn: 'w',
      players: { w: { id: socket.id, name: name || 'Trắng', email: cleanEmail }, b: null },
      spectators: [],
      history: [],
      reports: []
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.role = 'w';
    socket.data.email = cleanEmail;
    socket.data.name = name || 'Trắng';

    socket.emit('room_joined', { code, role: 'w', room: serializeRoom(room) });
    if (isAdmin(cleanEmail)) socket.emit('bans_update', serializeBans());
  });

  socket.on('join_room', ({ code, name, email } = {}) => {
    const cleanEmail = String(email || '').trim().toLowerCase();
    const ban = getActiveBan(cleanEmail, socket.id);
    if (ban) return socket.emit('banned_notice', ban);

    const roomCode = String(code || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) return socket.emit('error_msg', 'Không tìm thấy phòng ' + roomCode);

    let role = 'spectator';
    if (cleanEmail && room.players.w?.email === cleanEmail) {
      role = 'w';
      room.players.w.id = socket.id;
    } else if (cleanEmail && room.players.b?.email === cleanEmail) {
      role = 'b';
      room.players.b.id = socket.id;
    } else if (!room.players.w) {
      role = 'w';
      room.players.w = { id: socket.id, name: name || 'Trắng', email: cleanEmail };
    } else if (!room.players.b) {
      role = 'b';
      room.players.b = { id: socket.id, name: name || 'Đen', email: cleanEmail };
    } else {
      room.spectators.push({ id: socket.id, name: name || 'Khán giả', email: cleanEmail });
    }

    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.role = role;
    socket.data.email = cleanEmail;
    socket.data.name = name || 'Người chơi';

    socket.emit('room_joined', { code: roomCode, role, room: serializeRoom(room) });
    if (isAdmin(cleanEmail)) socket.emit('bans_update', serializeBans());
    io.to(roomCode).emit('room_update', serializeRoom(room));
  });

  socket.on('make_move', ({ from, to, promotion } = {}) => {
    const ban = getActiveBan(socket.data.email, socket.id);
    if (ban) return socket.emit('banned_notice', ban);

    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !from || !to) return;

    const role = socket.data.role;
    const admin = isAdmin(socket.data.email);

    if (role !== 'w' && role !== 'b' && !admin) {
      return socket.emit('error_msg', 'Khán giả không được điều khiển quân cờ.');
    }
    if (
      from.r < 0 || from.r > 7 || from.c < 0 || from.c > 7 ||
      to.r < 0 || to.r > 7 || to.c < 0 || to.c > 7
    ) return;

    const piece = room.board[from.r][from.c];
    if (!piece) return;
    const pieceColor = piece[0];

    if (!admin) {
      if (role !== pieceColor) return socket.emit('error_msg', 'Không thể điều khiển quân của đối phương.');
      if (room.turn !== role) return socket.emit('error_msg', 'Chưa tới lượt của bạn.');
    }

    room.board[to.r][to.c] = promotion ? pieceColor + promotion : piece;
    room.board[from.r][from.c] = null;
    room.turn = room.turn === 'w' ? 'b' : 'w';
    room.history.push({ from, to, piece, by: socket.data.email || role });

    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('report_player', ({ targetSide, reason, email } = {}) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return socket.emit('error_msg', 'Bạn chưa ở trong phòng nào.');

    const target = targetSide === 'b' ? room.players.b : room.players.w;
    if (!target) return socket.emit('error_msg', 'Ghế bị tố cáo hiện đang trống.');

    const report = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      roomCode: code,
      reporterEmail: String(email || socket.data.email || 'Khách').toLowerCase(),
      targetSide,
      targetName: target.name,
      targetEmail: target.email || '',
      targetSocketId: target.id || '',
      reason: String(reason || 'Vi phạm').slice(0, 120),
      createdAt: new Date().toISOString()
    };

    room.reports.unshift(report);
    if (room.reports.length > 50) room.reports.pop();

    socket.emit('error_msg', `Đã gửi tố cáo ${target.name} (${report.reason}).`);
    for (const [, s] of io.sockets.sockets) {
      if (s.rooms.has(code) && isAdmin(s.data.email)) s.emit('reports_update', room.reports);
    }
  });

  socket.on('admin_ban', ({ targetSide, targetEmail, minutes, reason, email } = {}) => {
    if (!isAdmin(email || socket.data.email)) {
      return socket.emit('error_msg', 'Chỉ admin duckhangt2@gmail.com mới có quyền ban.');
    }

    const code = socket.data.roomCode;
    const room = code ? rooms.get(code) : null;

    let resolvedEmail = String(targetEmail || '').trim().toLowerCase();
    let resolvedSocketId = '';
    let resolvedName = resolvedEmail || 'Người chơi';

    if (room && (targetSide === 'w' || targetSide === 'b')) {
      const p = room.players[targetSide];
      if (p) {
        resolvedEmail = resolvedEmail || String(p.email || '').toLowerCase();
        resolvedSocketId = p.id || '';
        resolvedName = p.name || resolvedEmail;
      }
    }

    if (!resolvedEmail && !resolvedSocketId) {
      return socket.emit('error_msg', 'Không tìm thấy mục tiêu để ban.');
    }
    if (resolvedEmail === ADMIN_EMAIL) {
      return socket.emit('error_msg', 'Không thể ban tài khoản admin.');
    }

    const mins = minutes === null || minutes === '' ? null : Math.max(1, Number(minutes) || 15);
    const until = mins === null ? null : Date.now() + mins * 60000;
    const record = {
      until,
      minutes: mins,
      reason: String(reason || 'Vi phạm luật chơi').slice(0, 120),
      by: ADMIN_EMAIL,
      targetName: resolvedName
    };

    if (resolvedEmail) bans.set(resolvedEmail, record);
    if (resolvedSocketId) bans.set('sock:' + resolvedSocketId, record);

    for (const [, s] of io.sockets.sockets) {
      const matchEmail = resolvedEmail && String(s.data.email || '').toLowerCase() === resolvedEmail;
      const matchSock = resolvedSocketId && s.id === resolvedSocketId;
      if (matchEmail || matchSock) {
        s.emit('banned_notice', { ...record, remainingMin: mins });
        if (s.data.roomCode) s.leave(s.data.roomCode);
      }
    }

    if (room) {
      if (room.players.w && ((resolvedEmail && room.players.w.email === resolvedEmail) || room.players.w.id === resolvedSocketId)) room.players.w = null;
      if (room.players.b && ((resolvedEmail && room.players.b.email === resolvedEmail) || room.players.b.id === resolvedSocketId)) room.players.b = null;
      io.to(code).emit('room_update', serializeRoom(room));
    }

    socket.emit('bans_update', serializeBans());
    socket.emit('error_msg', mins === null ? `Đã ban vĩnh viễn ${resolvedName}.` : `Đã ban ${resolvedName} trong ${mins} phút.`);
  });

  socket.on('admin_unban', ({ targetEmail, targetSocketId, email } = {}) => {
    if (!isAdmin(email || socket.data.email)) {
      return socket.emit('error_msg', 'Chỉ admin duckhangt2@gmail.com mới có quyền gỡ ban.');
    }

    const cleanEmail = String(targetEmail || '').trim().toLowerCase();
    const cleanSock = String(targetSocketId || '').trim();
    if (!cleanEmail && !cleanSock) {
      return socket.emit('error_msg', 'Nhập email hoặc socket ID cần gỡ ban.');
    }

    let removed = false;
    if (cleanEmail && bans.delete(cleanEmail)) removed = true;
    if (cleanSock) {
      const key = cleanSock.startsWith('sock:') ? cleanSock : 'sock:' + cleanSock;
      if (bans.delete(key)) removed = true;
    }

    socket.emit('bans_update', serializeBans());
    socket.emit('error_msg', removed ? `Đã gỡ ban cho ${cleanEmail || cleanSock}.` : 'Không tìm thấy mục ban đang hoạt động.');
  });

  socket.on('admin_bans_list', ({ email } = {}) => {
    if (!isAdmin(email || socket.data.email)) return;
    socket.emit('bans_update', serializeBans());
  });

  socket.on('admin_spawn', ({ r, c, pieceCode, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !isAdmin(email || socket.data.email)) return;
    if (r < 0 || r > 7 || c < 0 || c > 7) return;
    room.board[r][c] = pieceCode;
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('admin_remove', ({ r, c, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !isAdmin(email || socket.data.email)) return;
    room.board[r][c] = null;
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('admin_set_turn', ({ turn, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !isAdmin(email || socket.data.email)) return;
    room.turn = turn;
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('reset_game', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    room.board = createInitialBoard();
    room.turn = 'w';
    room.history = [];
    io.to(code).emit('room_update', serializeRoom(room));
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;

    if (room.players.w?.id === socket.id) room.players.w.id = null;
    else if (room.players.b?.id === socket.id) room.players.b.id = null;
    else room.spectators = room.spectators.filter((s) => s.id !== socket.id);

    io.to(code).emit('room_update', serializeRoom(room));

    const wGone = !room.players.w || !room.players.w.id;
    const bGone = !room.players.b || !room.players.b.id;
    if (wGone && bGone && room.spectators.length === 0) rooms.delete(code);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server chạy tại port ${PORT}`));
