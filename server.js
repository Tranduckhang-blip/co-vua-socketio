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
  // Tạo phòng mới
  socket.on('create_room', ({ name, email } = {}) => {
    const code = generateRoomCode();
    const room = {
      code,
      board: createInitialBoard(),
      turn: 'w',
      players: {
        w: { id: socket.id, name: name || 'Trắng', email: email || '' },
        b: null
      },
      spectators: [],
      history: []
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;
    socket.data.role = 'w';
    socket.data.email = email || '';

    socket.emit('room_joined', { code, role: 'w', room });
  });

  // Tham gia phòng
  socket.on('join_room', ({ code, name, email } = {}) => {
    const roomCode = (code || '').toUpperCase().trim();
    const room = rooms.get(roomCode);
    if (!room) {
      return socket.emit('error_msg', 'Không tìm thấy phòng ' + roomCode);
    }

    let role = 'spectator';
    if (!room.players.w) {
      role = 'w';
      room.players.w = { id: socket.id, name: name || 'Trắng', email: email || '' };
    } else if (!room.players.b) {
      role = 'b';
      room.players.b = { id: socket.id, name: name || 'Đen', email: email || '' };
    } else {
      room.spectators.push({ id: socket.id, name: name || 'Khán giả', email: email || '' });
    }

    socket.join(roomCode);
    socket.data.roomCode = roomCode;
    socket.data.role = role;
    socket.data.email = email || '';

    socket.emit('room_joined', { code: roomCode, role, room });
    io.to(roomCode).emit('room_update', room);
  });

  // Đi quân (đồng bộ nước đi + phong cấp + nhập thành đơn giản)
  socket.on('make_move', ({ from, to, promotion, nextTurn }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room) return;

    const piece = room.board[from.r][from.c];
    if (!piece) return;

    room.board[to.r][to.c] = promotion ? piece[0] + promotion : piece;
    room.board[from.r][from.c] = null;
    room.turn = nextTurn || (room.turn === 'w' ? 'b' : 'w');
    room.history.push({ from, to, piece });

    io.to(code).emit('room_update', room);
  });

  // Quyền Admin: Triệu hồi quân tùy chỉnh (Jotaro 'wJ'/'bJ', Mahoraga 'wM'/'bM', hoặc quân thường)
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

  // Quyền Admin: Xóa quân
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

  // Quyền Admin: Đổi lượt ép (Stop Time)
  socket.on('admin_set_turn', ({ turn, email }) => {
    const code = socket.data.roomCode;
    const room = rooms.get(code);
    if (!room || !isAdmin(email || socket.data.email)) return;
    room.turn = turn;
    io.to(code).emit('room_update', room);
  });

  // Reset bàn cờ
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

    if (room.players.w?.id === socket.id) room.players.w = null;
    else if (room.players.b?.id === socket.id) room.players.b = null;
    else room.spectators = room.spectators.filter((s) => s.id !== socket.id);

    io.to(code).emit('room_update', room);

    if (!room.players.w && !room.players.b && room.spectators.length === 0) {
      rooms.delete(code);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server đang chạy tại http://localhost:${PORT}`);
});
