import http from 'http';
import path from 'path';
import express from 'express';
import { Server, type Socket } from 'socket.io';
import { CANDIDATES, GROUPS, NATIONAL, PUBLIC_DIR, STATES, loadConfig } from './data';
import { Game, GameError, type GameHooks } from './Game';
import { mapJson } from './map';
import type { Ack, ClientToServerEvents, ServerToClientEvents } from '../shared/types';

interface SocketData {
  code?: string;
  playerId?: string;
}
type GameSocket = Socket<ClientToServerEvents, ServerToClientEvents, {}, SocketData>;

const app = express();
const server = http.createServer(app);
const io = new Server<ClientToServerEvents, ServerToClientEvents, {}, SocketData>(server);

app.use(express.static(PUBLIC_DIR));
// Pre-projected (Albers USA, 975x610) TopoJSON of the 50 states + DC, unmodified borders.
app.get('/map/states.json', (_req, res) => {
  res.type('application/json').send(mapJson());
});
app.get('/api/static', (_req, res) => {
  res.json({ states: STATES, groups: GROUPS, national: NATIONAL, candidates: CANDIDATES });
});
// Invite links: /join/ABCDE opens the app with the code filled in.
app.get('/join/:code', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ------------------------------------------------------------------ games

const games = new Map<string, Game>();
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I/O/0/1 to avoid confusion

function makeCode(length: number): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < length; i++) code += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    if (!games.has(code)) return code;
  }
}

const hooks: GameHooks = {
  changed(game) {
    for (const p of game.players) {
      if (p.connected && p.socketId) io.to(p.socketId).emit('gameState', game.viewFor(p.id));
    }
  },
  empty(game) {
    games.delete(game.code);
    console.log(`[game ${game.code}] closed (empty)`);
  },
};

const roomOf = (code: string) => `game:${code}`;

// Drop games where nobody has been connected for a while.
setInterval(() => {
  const now = Date.now();
  for (const [code, game] of games) {
    if (game.connectedCount === 0 && now - game.lastActivity > game.config.idleGameMinutes * 60_000) {
      game.dispose();
      games.delete(code);
      console.log(`[game ${code}] closed (idle)`);
    }
  }
}, 60_000).unref();

// ------------------------------------------------------------------ sockets

/** Runs a handler, turning GameErrors into { ok:false } acks. */
function handle<T extends object>(ack: Ack<T> | undefined, fn: () => T | void): void {
  const reply = typeof ack === 'function' ? ack : () => {};
  try {
    const out = fn();
    reply({ ok: true, ...((out ?? {}) as T) });
  } catch (err) {
    if (err instanceof GameError) reply({ ok: false, error: err.message });
    else {
      console.error(err);
      reply({ ok: false, error: 'Something went wrong on the server.' });
    }
  }
}

function currentGame(socket: GameSocket): { game: Game; playerId: string } {
  const { code, playerId } = socket.data;
  const game = code ? games.get(code) : undefined;
  if (!game || !playerId) throw new GameError('You are not in a game.');
  return { game, playerId };
}

function detach(socket: GameSocket): void {
  const { code, playerId } = socket.data;
  if (code) socket.leave(roomOf(code));
  socket.data.code = undefined;
  socket.data.playerId = undefined;
  const game = code ? games.get(code) : undefined;
  if (game && playerId) {
    const player = game.players.find((p) => p.id === playerId);
    // Only disconnect the player if this socket is still the one driving them.
    if (player && player.socketId === socket.id) game.disconnect(playerId);
  }
}

function enter(socket: GameSocket, game: Game, playerId: string): void {
  socket.data.code = game.code;
  socket.data.playerId = playerId;
  socket.join(roomOf(game.code));
}

io.on('connection', (socket: GameSocket) => {
  socket.on('createGame', ({ name, candidateId }, ack) =>
    handle(ack, () => {
      detach(socket);
      const config = loadConfig(); // fresh read so config.json edits apply to new games
      const code = makeCode(config.lobbyCodeLength);
      const game = new Game(code, config, hooks);
      const player = game.addPlayer(name, socket.id, String(candidateId ?? '')); // throws on a bad name/candidate before the game is registered
      games.set(code, game);
      enter(socket, game, player.id);
      console.log(`[game ${code}] created by ${player.name}`);
      return { code, playerId: player.id };
    }),
  );

  socket.on('joinGame', ({ code, name, candidateId }, ack) =>
    handle(ack, () => {
      const game = games.get(String(code ?? '').trim().toUpperCase());
      if (!game) throw new GameError('No game found with that code.');
      detach(socket);
      const player = game.addPlayer(name, socket.id, String(candidateId ?? ''));
      enter(socket, game, player.id);
      return { code: game.code, playerId: player.id };
    }),
  );

  socket.on('resume', ({ code, playerId }, ack) =>
    handle(ack, () => {
      const game = games.get(String(code ?? '').toUpperCase());
      const player = game?.players.find((p) => p.id === playerId);
      if (!game || !player) throw new GameError('That game is no longer available.');
      if (socket.data.playerId !== player.id) detach(socket);
      // If another tab was driving this player, take over from it.
      if (player.socketId && player.socketId !== socket.id) {
        const old = io.sockets.sockets.get(player.socketId);
        if (old) {
          old.emit('kicked', 'You opened this game in another tab.');
          old.data.code = undefined;
          old.data.playerId = undefined;
          old.leave(roomOf(game.code));
        }
      }
      enter(socket, game, player.id);
      game.attach(player.id, socket.id);
    }),
  );

  socket.on('rename', ({ name }, ack) =>
    handle(ack, () => {
      const { game, playerId } = currentGame(socket);
      game.rename(playerId, name);
    }),
  );

  socket.on('selectCandidate', ({ candidateId }, ack) =>
    handle(ack, () => {
      const { game, playerId } = currentGame(socket);
      game.selectCandidate(playerId, candidateId);
    }),
  );

  socket.on('startGame', (ack) =>
    handle(ack, () => {
      const { game, playerId } = currentGame(socket);
      game.start(playerId);
      console.log(`[game ${game.code}] started with ${game.players.length} players`);
    }),
  );

  socket.on('setInvestment', ({ targetId, points }, ack) =>
    handle(ack, () => {
      const { game, playerId } = currentGame(socket);
      game.setInvestment(playerId, String(targetId ?? ''), points);
    }),
  );

  socket.on('endTurn', (ack) =>
    handle(ack, () => {
      const { game, playerId } = currentGame(socket);
      game.endTurn(playerId);
    }),
  );

  socket.on('leaveGame', () => {
    const { code, playerId } = socket.data;
    const game = code ? games.get(code) : undefined;
    if (code) socket.leave(roomOf(code));
    socket.data.code = undefined;
    socket.data.playerId = undefined;
    if (game && playerId) game.leave(playerId);
  });

  socket.on('disconnect', () => detach(socket));
});

const port = Number(process.env.PORT) || loadConfig().port;
server.listen(port, () => {
  console.log(`Political game server running at http://localhost:${port}`);
});
