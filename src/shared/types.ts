// Types and rules shared by the server and the browser client.

export type Party = 'Republican' | 'Democratic' | 'Independent';
export const PARTIES: Party[] = ['Republican', 'Democratic', 'Independent'];

export interface Candidate {
  id: string;
  name: string;
  party: Party;
  /**
   * groupId (state or national group) -> percent. Positive is a bonus, negative a penalty: the
   * group's bonus or returns are paid at (100 + percent)% to this candidate. Unknown ids are ignored.
   */
  modifiers: Record<string, number>;
}

/** A group's bonus or returns after a candidate's modifier (never below zero). */
export function withModifier(amount: number, percent: number | undefined): number {
  return Math.max(0, Math.round((amount * (100 + (percent ?? 0))) / 100));
}

export interface StateGroup {
  id: string;
  name: string;
  color: string;
  /** Paid to the group's owner every turn. It can only be spent in the group's states. */
  bonus: number;
  description?: string;
}

/** A nationwide group you invest in directly, like a state. It pays its returns into general cash. */
export interface NationalGroup {
  id: string;
  name: string;
  color: string;
  cost: number;    // price of ONE point
  returns: number; // paid every turn to the player earning from it
  description?: string;
}

export interface StateInfo {
  id: string;          // postal abbreviation, e.g. "CA"
  name: string;
  fips: string;        // matches the us-atlas map feature id
  electoralVotes: number;
  cost: number;        // price of ONE point in this state
  groups: string[];    // StateGroup ids
}

export interface GameConfig {
  port: number;
  turnDurationSeconds: number;
  startingMoney: number;
  incomePerTurn: number;
  maxPlayers: number;
  minPlayersToStart: number;
  maxTurns: number;          // 0 = no limit (ballots decide the game)
  uniqueCandidates: boolean; // true = two players cannot pick the same candidate
  lobbyCodeLength: number;
  pointsToTake: number;       // points a player needs in a state to take it
  firstInvestmentMax: number; // most points allowed in your first investment in a state (until you have a stake in it)
  refundCancelledInvestments: boolean; // money back when investments cancel out
  groupMinPoints: number;      // points the leader of an open state needs before it counts toward their groups
  groupControlPercent: number; // own a group with MORE than this share of its electoral votes (50 = a majority)
  nationalPointsToTake: number;    // points that lock a national group for good
  nationalReturnMinPoints: number; // points the leader of a national group needs to earn its returns
  timerWarningSeconds: number;     // a warning heartbeat plays when this many seconds are left
  timerTickSeconds: number;        // a heartbeat every second for the last this-many seconds
  lobbyDisconnectGraceSeconds: number; // a player who drops out of a lobby keeps their seat this long
  gameDisconnectGraceSeconds: number;  // a player who drops out of a running game has this long to come back before they're out
  idleGameMinutes: number;         // games with nobody connected are closed after this long
  ballotMinLockedVotes: number;    // electoral votes in taken states needed (with every state claimed) to call a ballot
  ballotWinVotes: number;          // claimed electoral votes that win a ballot outright
}

export type Phase = 'lobby' | 'playing' | 'ended';

export interface PublicPlayer {
  id: string;
  name: string;
  color: string;
  candidateId: string | null;
  isHost: boolean;
  connected: boolean;
  money: number;                      // general cash: spendable in any state
  groupFunds: Record<string, number>; // groupId -> bonus money, spendable only in that group's states
  electoralVotes: number;             // from states taken or led (even with 1 point)
  stateCount: number;                 // states taken or led
  doneThisTurn: boolean;
  eliminated: boolean;                // knocked out by a ballot, or left the game
  left: boolean;                      // left the game (also eliminated)
}

/** One player's track in one state or national group, as changed by a turn. */
export interface PlayerChange {
  playerId: string;
  before: number;    // points held before the turn
  added: number;     // points added this turn (0 if cancelled)
  cancelled: number; // points that were undone because of a conflict
  lost: number;      // money lost to that conflict (0 when refunded)
}

/** Players who invested this turn and ended up on the same level: their new points cancel out. */
export interface Clash {
  playerIds: string[];
  level: number;
}

/** What happened in one state or national group during a turn. */
export interface StateChange {
  targetId: string; // a state id or a national group id
  players: PlayerChange[];
  takenBy: string | null;
  clashes: Clash[];
  refunded: boolean; // whether money in conflicts was given back
}

/** A ballot: announced at the end of one turn, held at the end of the next. */
export interface Ballot {
  kind: 'announced' | 'held';
  votes: Record<string, number>; // playerId -> claimed electoral votes (active players only)
  order: string[];               // active players from last place to first, ties broken by the tiebreakers
  decidedBy: Tiebreaker | null;  // what separated last place from the next player, if they tied on votes
  eliminated: string | null;     // held: last place
  winner: string | null;         // held: a player who reached ballotWinVotes
}

/** What players are ranked by, in order. Ties after all of them are decided at random. */
export const TIEBREAKERS = ['votes', 'lockedVotes', 'states', 'points', 'cash'] as const;
export type Tiebreaker = (typeof TIEBREAKERS)[number] | 'random';
export type RankStats = Record<(typeof TIEBREAKERS)[number], number>;

/**
 * Ranks players best first: electoral votes, then locked electoral votes (states taken at 10), then
 * states claimed, then points invested across all states, then cash (general plus every fund).
 * Anyone still tied is ordered at random.
 */
export function rankPlayers(stats: Record<string, RankStats>, random: () => number = Math.random): string[] {
  const ids = Object.keys(stats);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  return ids.sort((a, b) => {
    for (const k of TIEBREAKERS) if (stats[a][k] !== stats[b][k]) return stats[b][k] - stats[a][k];
    return 0;
  });
}

/** The first stat that differs between two players, or 'random' if none does. */
export function decidingStat(a: RankStats, b: RankStats): Tiebreaker {
  return TIEBREAKERS.find((k) => a[k] !== b[k]) ?? 'random';
}

/** Money a player received at the end of a turn. */
export interface Income {
  general: number;
  groups: Record<string, number>;   // state groupId -> bonus (into that group's fund)
  national: Record<string, number>; // national groupId -> returns (into general cash)
}

export interface TurnResult {
  turn: number;
  changes: StateChange[];
  /** playerId -> money received after the turn (empty when the game ended that turn). */
  income: Record<string, Income>;
  ballot: Ballot | null;
  /** playerId -> electoral votes before and after the turn (taken or led states). */
  ev: Record<string, { before: number; after: number }>;
}

/** stateId or national groupId -> playerId -> points held */
export type Investments = Record<string, Record<string, number>>;

export interface GameView {
  code: string;
  phase: Phase;
  you: string;                      // your player id
  players: PublicPlayer[];
  owners: Record<string, string>;   // stateId / national groupId -> playerId (taken or locked)
  investments: Investments;         // committed points, visible to everyone
  pending: Record<string, number>;  // YOUR points queued this turn, by state / national group (hidden from others)
  stakes: Record<string, string[]>; // id -> players who have ever invested there (no first-investment limit for them)
  ballotTurn: number | null;        // a ballot is held when this turn ends
  pointsToTake: number;
  firstInvestmentMax: number;
  groupMinPoints: number;
  groupControlPercent: number;
  nationalPointsToTake: number;
  nationalReturnMinPoints: number;
  timerWarningSeconds: number;
  timerTickSeconds: number;
  ballotMinLockedVotes: number;
  ballotWinVotes: number;
  incomePerTurn: number;
  refundCancelled: boolean;
  turn: number;
  turnRemainingMs: number;          // ms left in the current turn when this view was sent
  turnDurationSeconds: number;
  maxPlayers: number;
  minPlayersToStart: number;
  maxTurns: number;
  uniqueCandidates: boolean;
  lastResult: TurnResult | null;
  winners: string[];                // player ids (more than one on a tie)
}

export type Ack<T = {}> = (res: ({ ok: true } & T) | { ok: false; error: string }) => void;

export interface ClientToServerEvents {
  createGame: (data: { name: string; candidateId: string }, ack: Ack<{ code: string; playerId: string }>) => void;
  joinGame: (data: { code: string; name: string; candidateId: string }, ack: Ack<{ code: string; playerId: string }>) => void;
  resume: (data: { code: string; playerId: string }, ack: Ack) => void;
  selectCandidate: (data: { candidateId: string }, ack: Ack) => void;
  startGame: (ack: Ack) => void;
  /** Set how many points you are adding to a state or national group this turn (0 removes it). */
  setInvestment: (data: { targetId: string; points: number }, ack: Ack) => void;
  endTurn: (ack: Ack) => void;
  leaveGame: () => void;
}

export interface ServerToClientEvents {
  gameState: (view: GameView) => void;
  kicked: (reason: string) => void;
}

export const PLAYER_COLORS = [
  '#e6194b', // red
  '#3c78d8', // blue
  '#2ca02c', // green
  '#f39c12', // orange
  '#8e44ad', // purple
  '#17becf', // teal
  '#e377c2', // pink
  '#8c564b', // brown
];

/**
 * Most points a player may add to a state this turn, given what they hold there. The first-investment
 * limit only applies to a player with no stake: one who has never invested there, even in a cancelled turn.
 */
export function maxNewPoints(held: number, cfg: { pointsToTake: number; firstInvestmentMax: number }, staked = false): number {
  const remaining = Math.max(0, cfg.pointsToTake - held);
  return held === 0 && !staked ? Math.min(cfg.firstInvestmentMax, remaining) : remaining;
}

/**
 * Who has claimed a state: its owner, otherwise its leader (a tie at the top means nobody).
 */
export function claimerOf(stateId: string, owners: Record<string, string>, investments: Investments): string | null {
  return owners[stateId] ?? stateLeader(investments[stateId])?.id ?? null;
}

/**
 * Ballot numbers: each player's claimed electoral votes, whether every state is settled, and the
 * electoral votes in taken states. A state is settled once someone claims it, or if nobody can
 * because it was campaigned in but conflicted out (`campaigned`: someone has invested there).
 */
export function ballotStatus(
  states: StateInfo[],
  owners: Record<string, string>,
  investments: Investments,
  playerIds: string[],
  campaigned: (stateId: string) => boolean = () => false,
): { votes: Record<string, number>; allClaimed: boolean; lockedVotes: number } {
  const votes: Record<string, number> = Object.fromEntries(playerIds.map((id) => [id, 0]));
  let allClaimed = true;
  let lockedVotes = 0;
  for (const s of states) {
    const who = claimerOf(s.id, owners, investments);
    if (!who && !campaigned(s.id)) allClaimed = false;
    else if (who && who in votes) votes[who] += s.electoralVotes;
    if (owners[s.id]) lockedVotes += s.electoralVotes;
  }
  return { votes, allClaimed, lockedVotes };
}

/** The player holding the most points in a state, or null if nobody has any or the lead is tied. */
export function stateLeader(points: Record<string, number> | undefined): { id: string; points: number } | null {
  let best: { id: string; points: number } | null = null;
  let tied = false;
  for (const [id, n] of Object.entries(points ?? {})) {
    if (n <= 0) continue;
    if (!best || n > best.points) { best = { id, points: n }; tied = false; }
    else if (n === best.points) tied = true;
  }
  return tied ? null : best;
}

/**
 * Who earns a national group's returns: whoever locked it, otherwise its leader once they hold
 * at least `minPoints` (a tie at the top means nobody does).
 */
export function nationalEarner(
  groupId: string,
  owners: Record<string, string>,
  investments: Investments,
  minPoints: number,
): string | null {
  if (owners[groupId]) return owners[groupId];
  const lead = stateLeader(investments[groupId]);
  return lead && lead.points >= minPoints ? lead.id : null;
}

export interface GroupControl {
  total: number;                    // the group's electoral votes
  byPlayer: Record<string, number>; // playerId -> electoral votes counting toward them
  owner: string | null;             // player holding more than groupControlPercent, if any
}

/**
 * Who controls a state group. A taken state counts for its owner. An open state counts for its
 * leader once they hold at least groupMinPoints. The owner is whoever holds more than
 * groupControlPercent of the group's electoral votes (50 = a majority; exactly half isn't enough).
 */
export function groupControl(
  groupId: string,
  states: StateInfo[],
  owners: Record<string, string>,
  investments: Investments,
  rules: { groupMinPoints: number; groupControlPercent: number },
): GroupControl {
  let total = 0;
  const byPlayer: Record<string, number> = {};
  for (const s of states) {
    if (!s.groups.includes(groupId)) continue;
    total += s.electoralVotes;
    let holder: string | null = owners[s.id] ?? null;
    if (!holder) {
      const lead = stateLeader(investments[s.id]);
      if (lead && lead.points >= rules.groupMinPoints) holder = lead.id;
    }
    if (holder) byPlayer[holder] = (byPlayer[holder] ?? 0) + s.electoralVotes;
  }
  const need = (total * rules.groupControlPercent) / 100;
  const ranked = Object.entries(byPlayer).filter(([, ev]) => ev > 0 && ev > need).sort((a, b) => b[1] - a[1]);
  const owner = ranked.length && !(ranked[1] && ranked[1][1] === ranked[0][1]) ? ranked[0][0] : null;
  return { total, byPlayer, owner };
}

export interface SpendPlan {
  ok: boolean;                    // false when there isn't enough money
  total: number;
  general: number;                // drawn from general cash
  groups: Record<string, number>; // drawn from each group fund
}

/**
 * Works out how a player pays for a set of investments (stateId -> amount). Group funds are used
 * first, each only in its own group's states, and spread over the states so that as little general
 * cash as possible is needed (a max-flow over funds -> states). General cash pays the rest.
 */
export function planSpending(
  costs: [string, number][],
  generalCash: number,
  funds: Record<string, number>,
  groupsOf: (stateId: string) => string[],
): SpendPlan {
  const items = costs.filter(([, amount]) => amount > 0);
  const total = items.reduce((sum, [, amount]) => sum + amount, 0);
  const gids = Object.keys(funds).filter((g) => funds[g] > 0 && items.some(([s]) => groupsOf(s).includes(g)));
  const groups: Record<string, number> = {};
  let fromFunds = 0;

  if (gids.length) {
    // Nodes: 0 = source, 1..G = funds, G+1..G+S = states, last = sink.
    const G = gids.length;
    const n = G + items.length + 2;
    const sink = n - 1;
    const cap: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    gids.forEach((g, i) => { cap[0][1 + i] = funds[g]; });
    items.forEach(([stateId, amount], j) => {
      cap[1 + G + j][sink] = amount;
      const sg = groupsOf(stateId);
      gids.forEach((g, i) => { if (sg.includes(g)) cap[1 + i][1 + G + j] = Infinity; });
    });
    for (;;) {
      const prev = new Array<number>(n).fill(-1);
      prev[0] = 0;
      const queue = [0];
      while (queue.length && prev[sink] === -1) {
        const u = queue.shift()!;
        for (let v = 0; v < n; v++) if (prev[v] === -1 && cap[u][v] > 0) { prev[v] = u; queue.push(v); }
      }
      if (prev[sink] === -1) break;
      let push = Infinity;
      for (let v = sink; v !== 0; v = prev[v]) push = Math.min(push, cap[prev[v]][v]);
      for (let v = sink; v !== 0; v = prev[v]) { cap[prev[v]][v] -= push; cap[v][prev[v]] += push; }
      fromFunds += push;
    }
    gids.forEach((g, i) => {
      const used = funds[g] - cap[0][1 + i];
      if (used > 0) groups[g] = used;
    });
  }
  const general = total - fromFunds;
  return { ok: general <= generalCash, total, general, groups };
}
