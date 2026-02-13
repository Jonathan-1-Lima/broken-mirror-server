const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);

const PORT = process.env.PORT || 3000;

// Libera geral pra teste (depois dá pra travar no seu domínio do GitHub Pages)
app.use(cors({ origin: true, credentials: true }));

app.get("/", (req, res) => {
  res.send("Broken Mirror Server is running ✅");
});

const io = new Server(server, {
  cors: { origin: true, credentials: true },
});

const players = {}; // { socketId: { id, name, room, x, y, dir, characterKey } }

function safeRoomName(room) {
  return String(room || "salaPrincipal")
    .replace(/[^\w-]/g, "")
    .slice(0, 40);
}

io.on("connection", (socket) => {
  // cria player padrão
  players[socket.id] = {
    id: socket.id,
    name: "player",
    room: "salaPrincipal",
    x: 200,
    y: 450,
    dir: "frente",
    characterKey: "manequim",
  };

  // entra na sala padrão
  socket.join(players[socket.id].room);

  // manda lista inicial pra quem conectou
  socket.emit(
    "players:list",
    Object.values(players).filter((p) => p.room === players[socket.id].room)
  );

  // avisa outros da sala
  socket.to(players[socket.id].room).emit("player:joined", players[socket.id]);

  // trocar de sala
  socket.on("room:join", (roomRaw) => {
    const room = safeRoomName(roomRaw);
    const me = players[socket.id];
    if (!me) return;

    const oldRoom = me.room;
    if (oldRoom === room) return;

    // sai da sala antiga e avisa que saiu
    socket.leave(oldRoom);
    socket.to(oldRoom).emit("player:left", socket.id);

    // entra na nova
    me.room = room;
    socket.join(room);

    // manda lista da sala nova
    socket.emit(
      "players:list",
      Object.values(players).filter((p) => p.room === room)
    );

    // avisa outros da sala nova
    socket.to(room).emit("player:joined", me);
  });

  // setar nome
  socket.on("player:setName", (name) => {
    const me = players[socket.id];
    if (!me) return;

    me.name = String(name || "player").slice(0, 16);

    socket.to(me.room).emit("player:update", me);
  });

  // receber estado (posição/direção/personagem)
  socket.on("player:state", (state) => {
    const me = players[socket.id];
    if (!me) return;

    if (typeof state.x === "number") me.x = state.x;
    if (typeof state.y === "number") me.y = state.y;
    if (typeof state.dir === "string") me.dir = state.dir;
    if (typeof state.characterKey === "string") me.characterKey = state.characterKey;

    socket.to(me.room).emit("player:moved", me);
  });

  // chat por sala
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

  socket.on("disconnect", () => {
    const me = players[socket.id];
    if (!me) return;

    socket.to(me.room).emit("player:left", socket.id);
    delete players[socket.id];
  });
});

server.listen(PORT, () => {
  console.log("Server running on port:", PORT);
});
