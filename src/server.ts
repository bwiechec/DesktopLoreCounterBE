import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import type {
  BestOfFormat,
  ClientWsMessage,
  MatchState,
  Player,
  ServerWsMessage,
} from "./types.js";

interface RoomPlayerEntry {
  player: Player;
  socketId: string | null;
  disconnectTimer: ReturnType<typeof setTimeout> | null;
}

interface Room {
  code: string;
  maxPlayers: 2 | 3 | 4;
  players: Map<string, RoomPlayerEntry>;
  match: MatchState;
}

interface SocketMeta {
  socketId: string;
  playerId: string | null;
  roomCode: string | null;
}

const PORT = Number(process.env.PORT ?? process.env.WS_PORT ?? 8080);
const DISCONNECT_GRACE_MS = 5_000;

const rooms = new Map<string, Room>();
const socketsById = new Map<string, WebSocket>();
const socketMetaById = new Map<string, SocketMeta>();

function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function normalizeName(raw: string): string {
  return raw.trim().slice(0, 24) || "Gracz";
}

function winsNeeded(bestOf: BestOfFormat): number {
  return Math.ceil(bestOf / 2);
}

function send(socket: WebSocket, message: ServerWsMessage) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function getPlayersList(room: Room): Player[] {
  return Array.from(room.players.values()).map((entry) => ({
    ...entry.player,
    connected: entry.socketId !== null,
  }));
}

function broadcastRoomState(room: Room) {
  const payload: ServerWsMessage = {
    type: "ROOM_STATE",
    players: getPlayersList(room),
    match: {
      bestOf: room.match.bestOf,
      wins: { ...room.match.wins },
    },
  };

  for (const entry of room.players.values()) {
    if (!entry.socketId) continue;
    const socket = socketsById.get(entry.socketId);
    if (socket) {
      send(socket, payload);
    }
  }
}

function attachSocketToEntry(
  room: Room,
  entry: RoomPlayerEntry,
  socket: WebSocket,
  meta: SocketMeta,
  isCreate: boolean,
) {
  if (entry.disconnectTimer) {
    clearTimeout(entry.disconnectTimer);
    entry.disconnectTimer = null;
  }

  entry.socketId = meta.socketId;
  entry.player.connected = true;

  if (room.match.wins[entry.player.id] === undefined) {
    room.match.wins[entry.player.id] = 0;
  }

  meta.playerId = entry.player.id;
  meta.roomCode = room.code;

  send(socket, {
    type: isCreate ? "ROOM_JOINED" : "ROOM_JOINED",
    playerId: entry.player.id,
    players: getPlayersList(room),
    match: {
      bestOf: room.match.bestOf,
      wins: { ...room.match.wins },
    },
  });

  broadcastRoomState(room);
}

function findReusableDisconnectedSlot(
  room: Room,
  playerName: string,
): RoomPlayerEntry | undefined {
  for (const entry of room.players.values()) {
    if (entry.socketId === null && entry.player.name === playerName) {
      return entry;
    }
  }
  return Array.from(room.players.values()).find((e) => e.socketId === null);
}

function handleCreateRoom(
  socket: WebSocket,
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "CREATE_ROOM" }>,
) {
  const code = normalizeCode(msg.roomCode);
  const name = normalizeName(msg.playerName);
  const maxPlayers: 2 | 3 | 4 =
    msg.maxPlayers === 3 || msg.maxPlayers === 4 ? msg.maxPlayers : 2;

  let room = rooms.get(code);
  if (!room) {
    room = {
      code,
      maxPlayers,
      players: new Map(),
      match: { bestOf: 1, wins: {} },
    };
    rooms.set(code, room);
  }

  const reusable = findReusableDisconnectedSlot(room, name);
  if (reusable) {
    reusable.player.name = name;
    attachSocketToEntry(room, reusable, socket, meta, true);
    return;
  }

  if (room.players.size >= room.maxPlayers) {
    send(socket, { type: "ERROR", message: "Pokój jest już pełny." });
    return;
  }

  const playerId = randomUUID();
  const entry: RoomPlayerEntry = {
    player: { id: playerId, name, lore: 0, connected: true },
    socketId: meta.socketId,
    disconnectTimer: null,
  };
  room.players.set(playerId, entry);
  room.match.wins[playerId] = 0;

  attachSocketToEntry(room, entry, socket, meta, true);
}

function handleJoinRoom(
  socket: WebSocket,
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "JOIN_ROOM" }>,
) {
  const code = normalizeCode(msg.roomCode);
  const name = normalizeName(msg.playerName);
  const room = rooms.get(code);

  if (!room) {
    send(socket, { type: "ERROR", message: "Pokój nie istnieje." });
    return;
  }

  const reusable = findReusableDisconnectedSlot(room, name);
  if (reusable) {
    reusable.player.name = name;
    attachSocketToEntry(room, reusable, socket, meta, false);
    return;
  }

  if (room.players.size >= room.maxPlayers) {
    send(socket, { type: "ERROR", message: "Pokój jest już pełny." });
    return;
  }

  const playerId = randomUUID();
  const entry: RoomPlayerEntry = {
    player: { id: playerId, name, lore: 0, connected: true },
    socketId: meta.socketId,
    disconnectTimer: null,
  };
  room.players.set(playerId, entry);
  room.match.wins[playerId] = 0;

  attachSocketToEntry(room, entry, socket, meta, false);
}

function handleUpdateLore(
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "UPDATE_LORE" }>,
) {
  const code = normalizeCode(msg.roomCode || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room || !meta.playerId) return;

  const entry = room.players.get(meta.playerId);
  if (!entry) return;

  entry.player.lore = Math.max(0, Math.min(20, Math.round(msg.lore)));
  broadcastRoomState(room);
}

function handleResetGame(meta: SocketMeta, roomCodeRaw: string) {
  const code = normalizeCode(roomCodeRaw || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room) return;

  for (const entry of room.players.values()) {
    entry.player.lore = 0;
  }

  const nextWins: Record<string, number> = {};
  for (const playerId of room.players.keys()) {
    nextWins[playerId] = 0;
  }
  room.match.wins = nextWins;

  broadcastRoomState(room);
}

function handleFlipCoin(
  socket: WebSocket,
  meta: SocketMeta,
  roomCodeRaw: string,
) {
  const code = normalizeCode(roomCodeRaw || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room) return;

  const activePlayers = Array.from(room.players.values()).filter(
    (entry) => entry.socketId !== null,
  );

  if (activePlayers.length < 2) {
    send(socket, {
      type: "ERROR",
      message: "Rzut monetą jest dostępny dopiero, gdy dołączy przeciwnik.",
    });
    return;
  }

  const winnerEntry =
    activePlayers[Math.floor(Math.random() * activePlayers.length)];

  const message: ServerWsMessage = {
    type: "COIN_FLIPPED",
    result: {
      winnerId: winnerEntry.player.id,
      winnerName: winnerEntry.player.name,
      timestamp: Date.now(),
    },
  };

  for (const entry of room.players.values()) {
    if (!entry.socketId) continue;
    const targetSocket = socketsById.get(entry.socketId);
    if (targetSocket) {
      send(targetSocket, message);
    }
  }
}

function handleSetBestOf(
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "SET_BEST_OF" }>,
) {
  const code = normalizeCode(msg.roomCode || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room) return;
  if (msg.bestOf !== 1 && msg.bestOf !== 3 && msg.bestOf !== 5) return;

  const limit = winsNeeded(msg.bestOf);
  const nextWins: Record<string, number> = {};
  for (const playerId of room.players.keys()) {
    nextWins[playerId] = Math.min(room.match.wins[playerId] ?? 0, limit);
  }

  room.match = { bestOf: msg.bestOf, wins: nextWins };
  broadcastRoomState(room);
}

function handleToggleWin(
  socket: WebSocket,
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "TOGGLE_WIN" }>,
) {
  const code = normalizeCode(msg.roomCode || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room || !meta.playerId) return;

  if (meta.playerId !== msg.playerId) {
    send(socket, {
      type: "ERROR",
      message: "Możesz zaznaczać gwiazdki tylko dla swojego slotu.",
    });
    return;
  }

  const limit = winsNeeded(room.match.bestOf);
  const current = room.match.wins[msg.playerId] ?? 0;
  room.match.wins[msg.playerId] = current >= limit ? 0 : current + 1;

  broadcastRoomState(room);
}

const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size }));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

const wss = new WebSocketServer({ server });

wss.on("connection", (socket) => {
  const socketId = randomUUID();
  const meta: SocketMeta = { socketId, playerId: null, roomCode: null };

  socketsById.set(socketId, socket);
  socketMetaById.set(socketId, meta);

  socket.on("message", (raw) => {
    let data: ClientWsMessage;
    try {
      data = JSON.parse(raw.toString()) as ClientWsMessage;
    } catch {
      send(socket, { type: "ERROR", message: "Niepoprawny format JSON." });
      return;
    }

    switch (data.type) {
      case "CREATE_ROOM":
        handleCreateRoom(socket, meta, data);
        break;
      case "JOIN_ROOM":
        handleJoinRoom(socket, meta, data);
        break;
      case "UPDATE_LORE":
        handleUpdateLore(meta, data);
        break;
      case "RESET_GAME":
        handleResetGame(meta, data.roomCode);
        break;
      case "FLIP_COIN":
        handleFlipCoin(socket, meta, data.roomCode);
        break;
      case "SET_BEST_OF":
        handleSetBestOf(meta, data);
        break;
      case "TOGGLE_WIN":
        handleToggleWin(socket, meta, data);
        break;
    }
  });

  socket.on("close", () => {
    socketsById.delete(socketId);
    socketMetaById.delete(socketId);

    if (!meta.roomCode || !meta.playerId) return;
    const room = rooms.get(meta.roomCode);
    if (!room) return;

    const entry = room.players.get(meta.playerId);
    if (!entry || entry.socketId !== socketId) return;

    entry.socketId = null;
    entry.player.connected = false;
    broadcastRoomState(room);

    entry.disconnectTimer = setTimeout(() => {
      const currentRoom = rooms.get(meta.roomCode!);
      if (!currentRoom) return;
      const currentEntry = currentRoom.players.get(meta.playerId!);
      if (!currentEntry || currentEntry.socketId !== null) return;

      currentRoom.players.delete(meta.playerId!);
      delete currentRoom.match.wins[meta.playerId!];

      if (currentRoom.players.size === 0) {
        rooms.delete(currentRoom.code);
      } else {
        broadcastRoomState(currentRoom);
      }
    }, DISCONNECT_GRACE_MS);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Lorcana WS server listening on http://0.0.0.0:${PORT}`);
});
