import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import { randomUUID } from "crypto";

interface Player {
  id: string;
  name: string;
  lore: number;
  connected?: boolean;
}

interface RoomPlayerEntry {
  player: Player;
  socketId: string | null;
  disconnectTimer?: NodeJS.Timeout;
}

interface Room {
  code: string;
  maxPlayers: number;
  players: Map<string, RoomPlayerEntry>;
}

interface SocketMeta {
  socketId: string;
  roomCode: string | null;
  playerId: string | null;
}

type ClientWsMessage =
  | {
      type: "CREATE_ROOM";
      roomCode: string;
      playerName: string;
      maxPlayers?: number;
    }
  | {
      type: "JOIN_ROOM";
      roomCode: string;
      playerName: string;
    }
  | {
      type: "UPDATE_LORE";
      roomCode: string;
      lore: number;
    }
  | {
      type: "RESET_GAME";
      roomCode: string;
    };

type ServerWsMessage =
  | {
      type: "ROOM_JOINED";
      playerId: string;
      players: Player[];
    }
  | {
      type: "ROOM_STATE";
      players: Player[];
    }
  | {
      type: "ERROR";
      message: string;
    };

const PORT = Number(process.env.PORT ?? process.env.WS_PORT ?? 8080);
const DISCONNECT_GRACE_MS = 5_000;

// Serwer HTTP dla healthchecków Rendera
const server = http.createServer((req, res) => {
  if (req.url === "/health" || req.url === "/") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", rooms: rooms.size }));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

// Podpinamy WebSocketServer do tego samego serwera HTTP
const wss = new WebSocketServer({ server });
const rooms = new Map<string, Room>();
const socketsById = new Map<string, WebSocket>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();

function send(ws: WebSocket, message: ServerWsMessage) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(message));
  }
}

function getRoomPlayers(room: Room): Player[] {
  return Array.from(room.players.values()).map((entry) => ({
    ...entry.player,
    connected: entry.socketId !== null,
  }));
}

function broadcastRoomState(room: Room) {
  const players = getRoomPlayers(room);
  for (const entry of room.players.values()) {
    if (!entry.socketId) continue;

    const socket = socketsById.get(entry.socketId);
    if (socket) {
      send(socket, { type: "ROOM_STATE", players });
    }
  }
}

function clearDisconnectTimer(entry: RoomPlayerEntry) {
  if (entry.disconnectTimer) {
    clearTimeout(entry.disconnectTimer);
    entry.disconnectTimer = undefined;
  }
}

function normalizeCode(code: string): string {
  return code.trim().toUpperCase();
}

function normalizeMaxPlayers(value?: number): 2 | 3 | 4 {
  if (value === 2 || value === 3 || value === 4) {
    return value;
  }
  return 2;
}

function clampLore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(20, Math.round(value)));
}

function handleCreateRoom(
  ws: WebSocket,
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "CREATE_ROOM" }>,
) {
  const code = normalizeCode(msg.roomCode);
  const name = msg.playerName.trim();
  const maxPlayers = normalizeMaxPlayers(msg.maxPlayers);

  if (!code || !name) {
    send(ws, { type: "ERROR", message: "Nieprawidłowy kod pokoju lub nazwa." });
    return;
  }

  const existingRoom = rooms.get(code);
  if (existingRoom) {
    const hasActiveSocket = Array.from(existingRoom.players.values()).some(
      (entry) => entry.socketId !== null,
    );

    if (hasActiveSocket) {
      send(ws, { type: "ERROR", message: `Pokój ${code} już istnieje.` });
      return;
    }

    for (const entry of existingRoom.players.values()) {
      clearDisconnectTimer(entry);
    }
    rooms.delete(code);
  }

  const playerId = randomUUID();
  const room: Room = {
    code,
    maxPlayers,
    players: new Map(),
  };

  room.players.set(playerId, {
    player: { id: playerId, name, lore: 0 },
    socketId: meta.socketId,
  });

  rooms.set(code, room);
  meta.roomCode = code;
  meta.playerId = playerId;

  const players = getRoomPlayers(room);
  send(ws, { type: "ROOM_JOINED", playerId, players });
  broadcastRoomState(room);
}

function handleJoinRoom(
  ws: WebSocket,
  meta: SocketMeta,
  msg: Extract<ClientWsMessage, { type: "JOIN_ROOM" }>,
) {
  const code = normalizeCode(msg.roomCode);
  const name = msg.playerName.trim();

  if (!code || !name) {
    send(ws, { type: "ERROR", message: "Nieprawidłowy kod pokoju lub nazwa." });
    return;
  }

  const room = rooms.get(code);
  if (!room) {
    send(ws, { type: "ERROR", message: `Pokój ${code} nie istnieje.` });
    return;
  }

  // Przejmij rozłączony slot (StrictMode / szybkie F5) zamiast tworzyć duplikat
  const existingDisconnected = Array.from(room.players.entries()).find(
    ([, entry]) =>
      entry.socketId === null &&
      entry.player.name.toLowerCase() === name.toLowerCase(),
  );

  if (existingDisconnected) {
    const [existingPlayerId, entry] = existingDisconnected;
    clearDisconnectTimer(entry);

    entry.socketId = meta.socketId;
    meta.roomCode = code;
    meta.playerId = existingPlayerId;

    const players = getRoomPlayers(room);
    send(ws, { type: "ROOM_JOINED", playerId: existingPlayerId, players });
    broadcastRoomState(room);
    return;
  }

  if (room.players.size >= room.maxPlayers) {
    send(ws, { type: "ERROR", message: `Pokój ${code} jest już pełny.` });
    return;
  }

  const playerId = randomUUID();
  room.players.set(playerId, {
    player: { id: playerId, name, lore: 0 },
    socketId: meta.socketId,
  });

  meta.roomCode = code;
  meta.playerId = playerId;

  const players = getRoomPlayers(room);
  send(ws, { type: "ROOM_JOINED", playerId, players });
  broadcastRoomState(room);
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

  entry.player.lore = clampLore(msg.lore);
  broadcastRoomState(room);
}

function handleResetGame(meta: SocketMeta, roomCodeRaw: string) {
  const code = normalizeCode(roomCodeRaw || meta.roomCode || "");
  const room = rooms.get(code);
  if (!room) return;

  for (const entry of room.players.values()) {
    entry.player.lore = 0;
  }
  broadcastRoomState(room);
}

wss.on("connection", (ws: WebSocket) => {
  const socketId = randomUUID();
  const meta: SocketMeta = {
    socketId,
    roomCode: null,
    playerId: null,
  };

  socketsById.set(socketId, ws);
  socketMeta.set(ws, meta);

  ws.on("message", (raw) => {
    let data: ClientWsMessage;
    try {
      data = JSON.parse(raw.toString()) as ClientWsMessage;
    } catch {
      send(ws, { type: "ERROR", message: "Niepoprawny format JSON." });
      return;
    }

    switch (data.type) {
      case "CREATE_ROOM":
        handleCreateRoom(ws, meta, data);
        break;
      case "JOIN_ROOM":
        handleJoinRoom(ws, meta, data);
        break;
      case "UPDATE_LORE":
        handleUpdateLore(meta, data);
        break;
      case "RESET_GAME":
        handleResetGame(meta, data.roomCode);
        break;
      default:
        send(ws, { type: "ERROR", message: "Nieznany typ wiadomości." });
        break;
    }
  });

  ws.on("close", () => {
    socketsById.delete(socketId);

    const { roomCode, playerId } = meta;
    if (!roomCode || !playerId) return;

    const room = rooms.get(roomCode);
    const entry = room?.players.get(playerId);
    if (!room || !entry) return;

    // Ignoruj zamknięcie starego gniazda, jeśli gracz ma już nowe połączenie
    if (entry.socketId !== socketId) return;

    entry.socketId = null;
    clearDisconnectTimer(entry);

    entry.disconnectTimer = setTimeout(() => {
      const currentRoom = rooms.get(roomCode);
      const currentEntry = currentRoom?.players.get(playerId);
      if (!currentRoom || !currentEntry) return;

      if (currentEntry.socketId === null) {
        currentRoom.players.delete(playerId);
        if (currentRoom.players.size === 0) {
          rooms.delete(roomCode);
        } else {
          broadcastRoomState(currentRoom);
        }
      }
    }, DISCONNECT_GRACE_MS);

    broadcastRoomState(room);
  });

  ws.on("error", (err) => {
    console.error(`[WS ERROR] ${socketId}:`, err);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Lorcana WS server listening on http://localhost:${PORT}`);
});
