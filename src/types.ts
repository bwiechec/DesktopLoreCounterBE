export interface Player {
  id: string;
  name: string;
  lore: number;
}

export interface RoomPlayerEntry {
  player: Player;
  socketId: string | null;
  disconnectTimer?: NodeJS.Timeout;
}

export interface Room {
  code: string;
  maxPlayers: number;
  players: Map<string, RoomPlayerEntry>;
}

export type ClientWsMessage =
  | {
      type: "CREATE_ROOM";
      roomCode: string;
      playerName: string;
      maxPlayers: number;
    }
  | { type: "JOIN_ROOM"; roomCode: string; playerName: string }
  | { type: "UPDATE_LORE"; roomCode: string; lore: number }
  | { type: "RESET_GAME"; roomCode: string };

export type ServerWsMessage =
  | { type: "ROOM_JOINED"; playerId: string; players: Player[] }
  | { type: "ROOM_STATE"; players: Player[] }
  | { type: "ERROR"; message: string };
