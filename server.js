const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(express.static(path.join(__dirname, 'public')));

const ADMIN_EMAIL = 'duckhangt2@gmail.com';
const rooms = new Map();

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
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

function isAdmin(email) {
  return String(email || '').trim().toLowerCase() === ADMIN_EMAIL;
}

io.on('connection', (socket) => {
  socket.on('create_room', ({ name, email } = {}) => {
    const code = generateRoomCode();
    const room = {
      code,
      board: createInitialBoard(),
      turn: 'w',
      players: {
        w: { id: socket.id, name: name || 'Trắng', email: (email || '').toLowerCase() },
        b: null
      },
      spectators: [],
      history: []
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.role = 'w';
    socket.data.email = (email || '').toLowerCase();

    socket.emit('room_joined', { code, role: 'w', room });
  });

  socket.on('join_room', ({ code, name, email } = {}) => {
    const roomCode = (code || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      return socket.emit('error_msg', 'Không tìm thấy phòng ' + roomCode);
    }

    const cleanEmail = (email || '').toLowerCase();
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

    socket.emit('room_joined', { code: roomCode, role, room });
    io.to(roomCode).emit('room_update', room);
  });

  socket.on('make_move', ({ from, to, promotion } = {}) => {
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
      if (role !== pieceColor) {
        return socket.emit('error_msg', 'Không thể điều khiển quân của đối phương.');
      }
      if (room.turn !== role) {
        return socket.emit('error_msg', 'Chưa tới lượt của bạn.');
      }
    }

    room.board[to.r][to.c] = promotion ? pieceColor + promotion : piece;
    room.board[from.r][from.c] = null;
    room.turn = room.turn === 'w' ? 'b' : 'w';
    room.history.push({ from, to, piece, by: socket.data.email || role });

    io.to(code).emit('room_update', room);
  });

  socket.on('admin_spawn', ({ r, c, pieceCode, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    if (!isAdmin(email || socket.data.email)) {
      return socket.emit('error_msg', 'Chỉ admin duckhangt2@gmail.com mới có quyền này!');
    }
    if (r < 0 || r > 7 || c < 0 || c > 7) return;
    room.board[r][c] = pieceCode;
    io.to(code).emit('room_update', room);
  });

  socket.on('admin_remove', ({ r, c, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    if (!isAdmin(email || socket.data.email)) {
      return socket.emit('error_msg', 'Chỉ admin duckhangt2@gmail.com mới có quyền này!');
    }
    room.board[r][c] = null;
    io.to(code).emit('room_update', room);
  });

  socket.on('admin_set_turn', ({ turn, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !isAdmin(email || socket.data.email)) return;
    room.turn = turn;
    io.to(code).emit('room_update', room);
  });

  socket.on('reset_game', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;
    room.board = createInitialBoard();
    room.turn = 'w';
    room.history = [];
    io.to(code).emit('room_update', room);
  });

  socket.on('disconnect', () => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;

    if (room.players.w?.id === socket.id) room.players.w.id = null;
    else if (room.players.b?.id === socket.id) room.players.b.id = null;
    else room.spectators = room.spectators.filter((s) => s.id !== socket.id);

    io.to(code).emit('room_update', room);

    const wGone = !room.players.w || !room.players.w.id;
    const bGone = !room.players.b || !room.players.b.id;
    if (wGone && bGone && room.spectators.length === 0) {
      rooms.delete(code);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server đang chạy tại http://localhost:${PORT}`);
});
