export type BestOfFormat = 1 | 3 | 5;

export interface Player {
  id: string;
  name: string;
  lore: number;
  connected?: boolean;
}

export type ConnectionStatus = "CONNECTING" | "CONNECTED" | "DISCONNECTED";

export interface CoinFlipResult {
  winnerId: string;
  winnerName: string;
  timestamp: number;
}

export interface MatchState {
  bestOf: BestOfFormat;
  wins: Record<string, number>;
}

export type ClientWsMessage =
  | {
      type: "CREATE_ROOM";
      roomCode: string;
      playerName: string;
      maxPlayers?: 2 | 3 | 4;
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
    }
  | {
      type: "FLIP_COIN";
      roomCode: string;
    }
  | {
      type: "SET_BEST_OF";
      roomCode: string;
      bestOf: BestOfFormat;
    }
  | {
      type: "TOGGLE_WIN";
      roomCode: string;
      playerId: string;
    };

export type ServerWsMessage =
  | {
      type: "ROOM_JOINED";
      playerId: string;
      players: Player[];
      match: MatchState;
    }
  | {
      type: "ROOM_STATE";
      players: Player[];
      match: MatchState;
    }
  | {
      type: "COIN_FLIPPED";
      result: CoinFlipResult;
    }
  | {
      type: "ERROR";
      message: string;
    };
