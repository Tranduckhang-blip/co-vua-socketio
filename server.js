const express = require("express");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static("public"));

const ADMIN_KEY = process.env.ADMIN_KEY || "admin123";
const rooms = new Map();

const INITIAL_BOARD = () => {
  const backRank = ["r", "n", "b", "q", "k", "b", "n", "r"];
  const board = Array.from({ length: 8 }, () => Array(8).fill(null));
  for (let c = 0; c < 8; c++) {
    board[0][c] = { color: "b", type: backRank[c] };
    board[1][c] = { color: "b", type: "p" };
    board[6][c] = { color: "w", type: "p" };
    board[7][c] = { color: "w", type: backRank[c] };
  }
  return board;
};

function genCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(chars.length)];
  }
  return code;
}

function serializeRoom(room) {
  return {
    code: room.code,
    turn: room.turn,
    board: room.board,
    players: room.players.map((p) => ({ name: p.name, color: p.color })),
    spectatorsCount: room.spectators.length,
    lastEvent: room.lastEvent,
  };
}

io.on("connection", (socket) => {
  socket.on("create_room", ({ name } = {}) => {
    let code = genCode();
    while (rooms.has(code)) code = genCode();

    const room = {
      code,
      turn: "w",
      board: INITIAL_BOARD(),
      players: [{ id: socket.id, name: (name || "Host").slice(0, 24), color: "w" }],
      spectators: [],
      lastEvent: "Phòng được tạo",
    };
    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    socket.emit("room_state", { role: "w", room: serializeRoom(room) });
  });

  socket.on("join_room", ({ code, name } = {}) => {
    const cleanCode = String(code || "").trim().toUpperCase();
    const room = rooms.get(cleanCode);
    if (!room) {
      return socket.emit("room_error", "Không tìm thấy phòng 6 ký tự này.");
    }

    socket.leave(socket.data.roomCode || "");
    socket.join(cleanCode);
    socket.data.roomCode = cleanCode;

    const cleanName = (name || "Guest").slice(0, 24);
    let role = "spectator";

    const existing = room.players.find((p) => p.id === socket.id);
    if (existing) {
      role = existing.color;
    } else if (room.players.length < 2) {
      role = room.players[0].color === "w" ? "b" : "w";
      room.players.push({ id: socket.id, name: cleanName, color: role });
    } else {
      room.spectators.push({ id: socket.id, name: cleanName });
    }

    room.lastEvent = `${cleanName} vào phòng (${role})`;
    io.to(cleanCode).emit("room_state", { room: serializeRoom(room) });
    socket.emit("role_assigned", { role, code: cleanCode });
  });

  socket.on("make_move", ({ code, from, to } = {}) => {
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || !from || !to) return;

    const player = room.players.find((p) => p.id === socket.id);
    if (!player || player.color !== room.turn) {
      return socket.emit("room_error", "Chưa tới lượt bạn hoặc bạn đang là khán giả.");
    }

    const piece = room.board[from.r]?.[from.c];
    if (!piece || piece.color !== player.color) {
      return socket.emit("room_error", "Quân cờ không hợp lệ.");
    }

    room.board[to.r][to.c] = piece;
    room.board[from.r][from.c] = null;
    room.turn = room.turn === "w" ? "b" : "w";
    room.lastEvent = `${player.name}: (${from.r},${from.c}) -> (${to.r},${to.c})`;

    io.to(room.code).emit("room_state", { room: serializeRoom(room) });
  });

  socket.on("admin_spawn", ({ code, adminKey, r, c, color, type } = {}) => {
    if (adminKey !== ADMIN_KEY) {
      return socket.emit("room_error", "Sai admin key.");
    }
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room) return socket.emit("room_error", "Phòng không tồn tại.");
    if (r < 0 || r > 7 || c < 0 || c > 7) return;

    const allowed = new Set(["p", "r", "n", "b", "q", "k", "jotaro", "mahoraga"]);
    const pieceType = allowed.has(type) ? type : "jotaro";
    const pieceColor = color === "b" ? "b" : "w";

    room.board[r][c] = {
      color: pieceColor,
      type: pieceType,
      custom: ["jotaro", "mahoraga"].includes(pieceType),
    };
    room.lastEvent = `ADMIN spawn ${pieceColor.toUpperCase()} ${pieceType} tại (${r},${c})`;

    io.to(room.code).emit("room_state", { room: serializeRoom(room) });
  });

  socket.on("admin_remove", ({ code, adminKey, r, c } = {}) => {
    if (adminKey !== ADMIN_KEY) {
      return socket.emit("room_error", "Sai admin key.");
    }
    const room = rooms.get(String(code || "").toUpperCase());
    if (!room || !room.board[r]?.[c]) return;

    room.board[r][c] = null;
    room.lastEvent = `ADMIN xóa quân tại (${r},${c})`;
    io.to(room.code).emit("room_state", { room: serializeRoom(room) });
  });

  socket.on("disconnect", () => {
    const code = socket.data.roomCode;
    if (!code || !rooms.has(code)) return;
    const room = rooms.get(code);
    room.players = room.players.filter((p) => p.id !== socket.id);
    room.spectators = room.spectators.filter((s) => s.id !== socket.id);
    if (room.players.length === 0 && room.spectators.length === 0) {
      rooms.delete(code);
    } else {
      io.to(code).emit("room_state", { room: serializeRoom(room) });
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Cờ Vua Socket.IO chạy tại http://localhost:${PORT} (ADMIN_KEY=${ADMIN_KEY})`);
});
