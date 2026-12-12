import fs from 'fs';
import path from 'path';
import { PARTIES, type Candidate, type GameConfig, type NationalGroup, type StateGroup, type StateInfo } from '../shared/types';

// dist/server/data.js -> project root is two levels up (same for src/server when run via ts tools)
export const ROOT_DIR = path.resolve(__dirname, '..', '..');
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
// Set GAME_CONFIG=/path/to/other.json to use a different config file.
const CONFIG_PATH = process.env.GAME_CONFIG ? path.resolve(process.env.GAME_CONFIG) : path.join(DATA_DIR, 'config.json');

const DEFAULT_CONFIG: GameConfig = {
  port: 3000,
  turnDurationSeconds: 60,
  startingMoney: 250000,
  incomePerTurn: 250000,
  maxPlayers: 8,
  minPlayersToStart: 2,
  maxTurns: 0,
  uniqueCandidates: false,
  lobbyCodeLength: 5,
  pointsToTake: 10,
  firstInvestmentMax: 2,
  refundCancelledInvestments: false,
  groupMinPoints: 3,
  groupControlPercent: 50,
  nationalPointsToTake: 10,
  nationalReturnMinPoints: 4,
  timerWarningSeconds: 10,
  timerTickSeconds: 5,
  lobbyDisconnectGraceSeconds: 15,
  gameDisconnectGraceSeconds: 30,
  idleGameMinutes: 10,
  ballotMinLockedVotes: 100,
  ballotWinVotes: 270,
};

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/**
 * Reads data/config.json fresh every call so edits apply to the next game created
 * without restarting the server (except `port`, which is read once at startup).
 */
export function loadConfig(): GameConfig {
  let raw: Partial<GameConfig> = {};
  try {
    raw = readJson<Partial<GameConfig>>(CONFIG_PATH);
  } catch (err) {
    console.warn(`[config] Could not read ${CONFIG_PATH}, using defaults:`, (err as Error).message);
  }
  const cfg: GameConfig = { ...DEFAULT_CONFIG, ...raw };
  cfg.maxPlayers = clampInt(cfg.maxPlayers, 1, 8);
  cfg.minPlayersToStart = clampInt(cfg.minPlayersToStart, 1, cfg.maxPlayers);
  cfg.turnDurationSeconds = clampInt(cfg.turnDurationSeconds, 5, 3600);
  cfg.lobbyCodeLength = clampInt(cfg.lobbyCodeLength, 4, 10);
  cfg.maxTurns = Math.max(0, Math.floor(cfg.maxTurns));
  cfg.pointsToTake = clampInt(cfg.pointsToTake, 1, 50);
  cfg.firstInvestmentMax = clampInt(cfg.firstInvestmentMax, 1, cfg.pointsToTake);
  cfg.refundCancelledInvestments = Boolean(cfg.refundCancelledInvestments);
  cfg.groupMinPoints = clampInt(cfg.groupMinPoints, 1, cfg.pointsToTake);
  cfg.groupControlPercent = clampInt(cfg.groupControlPercent, 1, 100);
  cfg.nationalPointsToTake = clampInt(cfg.nationalPointsToTake, 1, 50);
  cfg.nationalReturnMinPoints = clampInt(cfg.nationalReturnMinPoints, 1, cfg.nationalPointsToTake);
  cfg.timerWarningSeconds = clampInt(cfg.timerWarningSeconds, 0, cfg.turnDurationSeconds);
  cfg.timerTickSeconds = clampInt(cfg.timerTickSeconds, 0, cfg.turnDurationSeconds);
  cfg.lobbyDisconnectGraceSeconds = clampInt(cfg.lobbyDisconnectGraceSeconds, 0, 3600);
  cfg.gameDisconnectGraceSeconds = clampInt(cfg.gameDisconnectGraceSeconds, 0, 3600);
  cfg.idleGameMinutes = clampInt(cfg.idleGameMinutes, 1, 24 * 60);
  cfg.ballotMinLockedVotes = clampInt(cfg.ballotMinLockedVotes, 0, 1000);
  cfg.ballotWinVotes = clampInt(cfg.ballotWinVotes, 1, 1000);
  return cfg;
}

function clampInt(v: number, min: number, max: number): number {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

export const STATES: StateInfo[] = readJson<{ states: StateInfo[] }>(path.join(DATA_DIR, 'states.json')).states
  .map((s) => ({ ...s, cost: Math.max(0, Math.round(Number(s.cost) || 0)), groups: [...new Set(s.groups ?? [])] }));
export const GROUPS: StateGroup[] = readJson<{ groups: StateGroup[] }>(path.join(DATA_DIR, 'groups.json')).groups
  .map((g) => ({ ...g, bonus: Math.max(0, Math.round(Number(g.bonus) || 0)) }));
{
  const known = new Set(GROUPS.map((g) => g.id));
  for (const s of STATES) for (const g of s.groups) {
    if (!known.has(g)) console.warn(`[data] ${s.id} lists unknown group "${g}" (not in groups.json)`);
  }
}
export const STATES_BY_ID = new Map(STATES.map((s) => [s.id, s]));
export const GROUPS_BY_ID = new Map(GROUPS.map((g) => [g.id, g]));
export const groupsOf = (stateId: string): string[] => STATES_BY_ID.get(stateId)?.groups ?? [];

export const NATIONAL: NationalGroup[] = readJson<{ groups: NationalGroup[] }>(path.join(DATA_DIR, 'national.json')).groups
  .map((g) => ({
    ...g,
    cost: Math.max(0, Math.round(Number(g.cost) || 0)),
    returns: Math.max(0, Math.round(Number(g.returns) || 0)),
  }));
for (const g of NATIONAL) {
  if (STATES_BY_ID.has(g.id)) throw new Error(`[data] national group id "${g.id}" is also a state id`);
}
export const NATIONAL_BY_ID = new Map(NATIONAL.map((g) => [g.id, g]));

export const CANDIDATES: Candidate[] = readJson<{ candidates: Candidate[] }>(path.join(DATA_DIR, 'candidates.json')).candidates
  .map((c) => ({
    ...c,
    party: PARTIES.includes(c.party) ? c.party : 'Independent',
    modifiers: Object.fromEntries(Object.entries(c.modifiers ?? {})
      .map(([g, pct]) => [g, Math.max(-100, Math.min(1000, Math.round(Number(pct) || 0)))])
      .filter(([, pct]) => pct !== 0)),
  }));
export const CANDIDATES_BY_ID = new Map(CANDIDATES.map((c) => [c.id, c]));
