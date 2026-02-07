const express = require("express");
const http = require("http");
const cors = require("cors");
const { Server } = require("socket.io");

const app = express();

// ============================
// CONFIG
// ============================
const PORT = process.env.PORT || 3000;

// Se quiser travar por domínio depois, você coloca o domínio do GitHub Pages aqui.
// Por enquanto, liberado pra facilitar teste.
app.use(cors({ origin: true, credentials: true }));

app.get("/", (req, res) => {
  res.send("Broken Mirror Server is running ✅");
});

const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: true, credentials: true }
});

// ============================
// HELPERS
// ============================
function sanitizeText(str) {
  // remove < > pra evitar HTML no chat
  return String(str || "")
    .replace(/</g, "")
    .replace(/>/g, "")
    .slice(0, 280);
}

function safeRoomName(room) {
  // só deixa letras, números, _ e -
  return String(room || "salaPrincipal").replace(/[^\w-]/g, "").slice(0, 40);
}

// ============================
// SOCKET.IO
// ============================
io.on("connection", (socket) => {
  // estado do cliente
  socket.data.playerName = "player";
  socket.data.room = "salaPrincipal";

  // entra na sala padrão
  socket.join(socket.data.room);

  socket.emit("server:hello", {
    id: socket.id,
    room: socket.data.room
  });

  // --------------------------
  // SET NAME
  // --------------------------
  socket.on("player:setName", (name) => {
    socket.data.playerName = sanitizeText(name).slice(0, 16) || "player";
    socket.emit("player:nameOk", socket.data.playerName);
  });

  // --------------------------
  // JOIN ROOM (troca de sala)
  // --------------------------
  socket.on("room:join", (roomRaw) => {
    const newRoom = safeRoomName(roomRaw);

    if (newRoom === socket.data.room) return;

    // sai da sala antiga
    socket.leave(socket.data.room);

    // entra na nova
    socket.data.room = newRoom;
    socket.join(newRoom);

    socket.emit("room:joined", { room: newRoom });

    // avisa sala nova (útil pro voice)
    socket.to(newRoom).emit("room:playerJoined", {
      id: socket.id,
      name: socket.data.playerName
    });
  });

  // --------------------------
  // CHAT MESSAGE
  // --------------------------
  socket.on("chat:send", (payload) => {
    const msg = sanitizeText(payload?.msg);
    if (!msg) return;

    const room = socket.data.room;

    io.to(room).emit("chat:msg", {
      id: socket.id,
      name: socket.data.playerName,
      msg,
      ts: Date.now(),
      room
    });
  });

  // ==========================
  // VOICE SIGNALING (WebRTC)
  // ==========================
  // O Socket.IO aqui só "conecta" as pessoas da mesma sala:
  // - offer/answer/ice pra criar P2P entre players
  // Depois a mídia vai direto (WebRTC).

  socket.on("webrtc:offer", ({ to, offer }) => {
    io.to(to).emit("webrtc:offer", {
      from: socket.id,
      name: socket.data.playerName,
      offer
    });
  });

  socket.on("webrtc:answer", ({ to, answer }) => {
    io.to(to).emit("webrtc:answer", {
      from: socket.id,
      answer
    });
  });

  socket.on("webrtc:ice", ({ to, candidate }) => {
    io.to(to).emit("webrtc:ice", {
      from: socket.id,
      candidate
    });
  });

  // lista de players na sala (para iniciar chamadas)
  socket.on("room:peers", () => {
    const room = socket.data.room;
    const clients = io.sockets.adapter.rooms.get(room);
    const ids = clients ? Array.from(clients) : [];

    // remove ele mesmo
    const peers = ids.filter((id) => id !== socket.id);

    socket.emit("room:peersList", {
      room,
      peers
    });
  });

  // --------------------------
  // DISCONNECT
  // --------------------------
  socket.on("disconnect", () => {
    const room = socket.data.room;
    socket.to(room).emit("room:playerLeft", { id: socket.id });
  });
});

// ============================
// START
// ============================
server.listen(PORT, () => {
  console.log("Server running on port:", PORT);
});
