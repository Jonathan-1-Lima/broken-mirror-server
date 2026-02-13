const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

app.use(cors({ origin: true, credentials: true }));

app.get("/", (req, res) => {
  res.send("Broken Mirror Server is running ✅");
});

const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

const players = {}; // { socketId: { id, name, room, x, y, dir, characterKey } }

// ✅ Mesa por sala
const tablesByRoom = {}; 
function getTable(room) {
  if (!tablesByRoom[room]) {
    tablesByRoom[room] = {
      locked: false,
      turnSeat: null,
      seats: { GM: null, P1: null, P2: null, P3: null, P4: null, P5: null, P6: null, P7: null }
    };
  }
  return tablesByRoom[room];
}

function safeRoomName(room) {
  return String(room || "salaPrincipal").replace(/[^\w-]/g, "").slice(0, 40);
}

function broadcastTable(room) {
  io.to(room).emit("table:state", getTable(room));
}

function clearPlayerFromTable(room, socketId) {
  const table = getTable(room);

  let changed = false;
  for (const seat of Object.keys(table.seats)) {
    if (table.seats[seat] === socketId) {
      table.seats[seat] = null;
      changed = true;
    }
  }
  if (table.turnSeat && table.seats[table.turnSeat] == null) {
    table.turnSeat = null;
    changed = true;
  }
  if (changed) broadcastTable(room);
}

function findMySeat(room, socketId) {
  const table = getTable(room);
  for (const [seat, occ] of Object.entries(table.seats)) {
    if (occ === socketId) return seat;
  }
  return null;
}

function isGM(room, socketId) {
  const table = getTable(room);
  return table.seats.GM === socketId;
}

io.on("connection", (socket) => {
  players[socket.id] = {
    id: socket.id,
    name: "player",
    room: "salaPrincipal",
    x: 200,
    y: 450,
    dir: "frente",
    characterKey: "manequim",
  };

  socket.join(players[socket.id].room);

  socket.emit(
    "players:list",
    Object.values(players).filter((p) => p.room === players[socket.id].room)
  );

  socket.to(players[socket.id].room).emit("player:joined", players[socket.id]);

  // ✅ manda o estado da mesa da sala assim que conecta
  socket.emit("table:state", getTable(players[socket.id].room));

  socket.on("room:join", (roomRaw) => {
    const room = safeRoomName(roomRaw);
    const me = players[socket.id];
    if (!me) return;

    const oldRoom = me.room;
    if (oldRoom === room) return;

    // ✅ remove o player da mesa da sala antiga ao trocar de sala
    clearPlayerFromTable(oldRoom, socket.id);

    socket.leave(oldRoom);
    socket.to(oldRoom).emit("player:left", socket.id);

    me.room = room;
    socket.join(room);

    socket.emit(
      "players:list",
      Object.values(players).filter((p) => p.room === room)
    );

    socket.to(room).emit("player:joined", me);

    // ✅ manda estado da mesa da sala nova
    socket.emit("table:state", getTable(room));
  });

  socket.on("player:setName", (name) => {
    const me = players[socket.id];
    if (!me) return;

    me.name = String(name || "player").slice(0, 16);
    socket.to(me.room).emit("player:update", me);
  });

  socket.on("player:state", (state) => {
    const me = players[socket.id];
    if (!me) return;

    if (typeof state.x === "number") me.x = state.x;
    if (typeof state.y === "number") me.y = state.y;
    if (typeof state.dir === "string") me.dir = state.dir;
    if (typeof state.characterKey === "string") me.characterKey = state.characterKey;

    socket.to(me.room).emit("player:moved", me);
  });

  socket.on("chat:send", (payload) => {
    const me = players[socket.id];
    if (!me) return;

    const msg = String(payload?.msg || "").trim().slice(0, 280);
    if (!msg) return;

    io.to(me.room).emit("chat:msg", {
      id: socket.id,
      name: me.name,
      msg,
      ts: Date.now(),
      room: me.room,
    });
  });

  // ======================================================
  // ✅ MESA ONLINE (Socket.IO)
  // ======================================================

  // client pede sync manual (se quiser)
  socket.on("table:sync", ({ room } = {}) => {
    const me = players[socket.id];
    const r = safeRoomName(room || me?.room);
    socket.emit("table:state", getTable(r));
  });

  // sentar
  socket.on("table:seat", ({ seatId, room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    const table = getTable(r);
    const seat = String(seatId || "").toUpperCase();

    if (!table.seats.hasOwnProperty(seat)) return;

    // não deixa sentar se já está sentado em outro lugar
    const mySeat = findMySeat(r, socket.id);
    if (mySeat && mySeat !== seat) {
      // opcional: poderia emitir erro pro client
      return;
    }

    // se o assento está ocupado, não deixa (exceto GM kickar via comando)
    if (table.seats[seat] && table.seats[seat] !== socket.id) return;

    table.seats[seat] = socket.id;
    broadcastTable(r);

    socket.emit("table:youSat", { seatId: seat });
  });

  // levantar
  socket.on("table:leave", ({ room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    const table = getTable(r);

    const mySeat = findMySeat(r, socket.id);
    if (!mySeat) return;

    // se travado, só GM libera (mas o GM consegue levantar)
    if (table.locked && !isGM(r, socket.id)) return;

    table.seats[mySeat] = null;
    if (table.turnSeat === mySeat) table.turnSeat = null;

    broadcastTable(r);
    socket.emit("table:youStood");
  });

  // GM trava/destrava
  socket.on("table:lock", ({ room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    if (!isGM(r, socket.id)) return;

    const table = getTable(r);
    table.locked = true;
    broadcastTable(r);
  });

  socket.on("table:unlock", ({ room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    if (!isGM(r, socket.id)) return;

    const table = getTable(r);
    table.locked = false;
    broadcastTable(r);
  });

  // GM define turno
  socket.on("table:turn", ({ seatId, room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    if (!isGM(r, socket.id)) return;

    const table = getTable(r);
    const seat = String(seatId || "").toUpperCase();
    if (!table.seats.hasOwnProperty(seat)) return;
    if (!table.seats[seat]) return; // precisa ter alguém sentado

    table.turnSeat = seat;
    broadcastTable(r);
  });

  // GM remove alguém
  socket.on("table:kick", ({ seatId, room } = {}) => {
    const me = players[socket.id];
    if (!me) return;

    const r = safeRoomName(room || me.room);
    if (!isGM(r, socket.id)) return;

    const table = getTable(r);
    const seat = String(seatId || "").toUpperCase();
    if (!table.seats.hasOwnProperty(seat)) return;

    const kickedSocketId = table.seats[seat];
    if (!kickedSocketId) return;

    table.seats[seat] = null;
    if (table.turnSeat === seat) table.turnSeat = null;

    broadcastTable(r);

    // avisa o jogador que ele foi levantado
    io.to(kickedSocketId).emit("table:youStood");
  });

  socket.on("disconnect", () => {
    const me = players[socket.id];
    if (!me) return;

    // ✅ tira o player da mesa ao desconectar
    clearPlayerFromTable(me.room, socket.id);

    socket.to(me.room).emit("player:left", socket.id);
    delete players[socket.id];
  });
});

server.listen(PORT, () => {
  console.log("Server running on port:", PORT);
});
