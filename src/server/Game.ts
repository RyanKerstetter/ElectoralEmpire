import { randomUUID } from 'crypto';
import { CANDIDATES_BY_ID, GROUPS, NATIONAL, NATIONAL_BY_ID, STATES, STATES_BY_ID, groupsOf } from './data';
import {
  PLAYER_COLORS,
  ballotStatus,
  claimerOf,
  groupControl,
  maxNewPoints,
  nationalEarner,
  planSpending,
  rankPlayers,
  withModifier,
  decidingStat,
  type RankStats,
  type Ballot,
  type Clash,
  type GameConfig,
  type GameView,
  type Income,
  type Phase,
  type SpendPlan,
  type StateChange,
  type TurnResult,
} from '../shared/types';

export const MAX_NAME_LENGTH = 20;

export interface Player {
  id: string;
  name: string;
  color: string;
  candidateId: string | null;
  socketId: string | null;
  connected: boolean;
  money: number;                // general cash, spendable anywhere
  funds: Map<string, number>;   // groupId -> bonus money, spendable only in that group's states
  pending: Map<string, number>; // stateId / national groupId -> points being added this turn
  done: boolean;
  eliminated: boolean;          // knocked out by a ballot, or left: spectating
  left: boolean;                // left the game (or stayed disconnected too long)
  removeTimer: NodeJS.Timeout | null;
}

export interface GameHooks {
  /** Something changed: push fresh views to every connected player. */
  changed(game: Game): void;
  /** The last player left a lobby. */
  empty(game: Game): void;
}

/** Thrown for anything a player did wrong; the message is shown to them. */
export class GameError extends Error {}

export class Game {
  phase: Phase = 'lobby';
  players: Player[] = [];
  hostId = '';
  owners = new Map<string, string>(); // stateId / national groupId -> playerId, once someone reaches the top
  investments = new Map<string, Map<string, number>>(); // stateId / national groupId -> playerId -> points held
  stakes = new Map<string, Set<string>>(); // id -> players who have ever invested there (even if cancelled)
  ballotTurn: number | null = null;        // a ballot is held when this turn ends
  lastBallotTurn = 0;                      // the turn the last ballot was held at
  turn = 0;
  turnEndsAt = 0;
  lastResult: TurnResult | null = null;
  winners: string[] = [];
  lastActivity = Date.now();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly code: string,
    readonly config: GameConfig,
    private readonly hooks: GameHooks,
  ) {}

  // ---------------------------------------------------------------- lobby

  addPlayer(rawName: string, socketId: string, candidateId: string): Player {
    if (this.phase !== 'lobby') throw new GameError('That game has already started.');
    if (this.players.length >= this.config.maxPlayers) throw new GameError(`That game is full (${this.config.maxPlayers} players max).`);
    const name = this.validateName(rawName, null);
    this.checkCandidate(candidateId, null);
    const usedColors = new Set(this.players.map((p) => p.color));
    const color = PLAYER_COLORS.find((c) => !usedColors.has(c)) ?? PLAYER_COLORS[this.players.length % PLAYER_COLORS.length];
    const player: Player = {
      id: randomUUID(),
      name,
      color,
      candidateId,
      socketId,
      connected: true,
      money: 0,
      funds: new Map(),
      pending: new Map(),
      done: false,
      eliminated: false,
      left: false,
      removeTimer: null,
    };
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    this.touch();
    return player;
  }

  selectCandidate(playerId: string, candidateId: string): void {
    const player = this.mustGet(playerId);
    if (this.phase !== 'lobby') throw new GameError('Candidates can only be picked in the lobby.');
    this.checkCandidate(candidateId, playerId);
    player.candidateId = candidateId;
    this.touch();
  }

  start(playerId: string): void {
    if (this.phase !== 'lobby') throw new GameError('The game has already started.');
    if (playerId !== this.hostId) throw new GameError('Only the host can start the game.');
    if (this.players.length < this.config.minPlayersToStart) {
      throw new GameError(`Need at least ${this.config.minPlayersToStart} players to start.`);
    }
    const unpicked = this.players.filter((p) => !p.candidateId);
    if (unpicked.length) throw new GameError(`Waiting on a candidate pick from: ${unpicked.map((p) => p.name).join(', ')}.`);

    this.phase = 'playing';
    for (const p of this.players) p.money = this.config.startingMoney;
    this.turn = 1;
    this.startTurn();
  }

  private checkCandidate(candidateId: string, selfId: string | null): void {
    const cand = CANDIDATES_BY_ID.get(candidateId);
    if (!cand) throw new GameError('Pick a candidate first.');
    if (this.config.uniqueCandidates) {
      const taker = this.players.find((p) => p.id !== selfId && p.candidateId === candidateId);
      if (taker) throw new GameError(`${taker.name} already picked ${cand.name} in this game. Pick another candidate.`);
    }
  }

  private validateName(raw: string, selfId: string | null): string {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw new GameError('Please enter a name.');
    if (name.length > MAX_NAME_LENGTH) throw new GameError(`Names can be at most ${MAX_NAME_LENGTH} characters.`);
    // A name someone else has gets the next free number: asd, asd1, asd2…
    const taken = new Set(this.players.filter((p) => p.id !== selfId).map((p) => p.name.toLowerCase()));
    for (let n = 0; ; n++) {
      const suffix = n ? String(n) : '';
      const candidate = name.slice(0, MAX_NAME_LENGTH - suffix.length) + suffix;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
  }

  // ---------------------------------------------------------------- connections

  attach(playerId: string, socketId: string): Player {
    const player = this.mustGet(playerId);
    if (player.removeTimer) clearTimeout(player.removeTimer);
    player.removeTimer = null;
    player.socketId = socketId;
    player.connected = true;
    this.touch();
    return player;
  }

  disconnect(playerId: string): void {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    player.connected = false;
    player.socketId = null;
    if (this.phase === 'lobby') {
      // Give them a moment to come back (page refresh) before freeing the seat.
      player.removeTimer = setTimeout(() => this.remove(playerId), this.config.lobbyDisconnectGraceSeconds * 1000);
      this.hooks.changed(this);
    } else {
      // In a game, staying away past the grace period counts as leaving.
      if (this.phase === 'playing' && !player.eliminated) {
        player.removeTimer = setTimeout(() => this.forfeit(playerId), this.config.gameDisconnectGraceSeconds * 1000);
      }
      this.hooks.changed(this);
      this.maybeResolveEarly();
    }
  }

  /** Explicit "leave". Lobby: seat freed now. In game: they're out, as if they lost a ballot. */
  leave(playerId: string): void {
    if (this.phase === 'lobby') this.remove(playerId);
    else {
      this.disconnect(playerId);
      this.forfeit(playerId);
    }
  }

  /** A player who left a running game: everything of theirs is cleared, like losing a ballot. */
  private forfeit(playerId: string): void {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    if (player.removeTimer) clearTimeout(player.removeTimer);
    player.removeTimer = null;
    if (this.phase !== 'playing' || player.eliminated) return;
    this.eliminate(playerId);
    player.left = true;
    const active = this.activePlayers();
    if (active.length <= 1) {
      this.clearTimer();
      this.finish(active.map((p) => p.id));
      this.hooks.changed(this);
      return;
    }
    this.hooks.changed(this);
    this.maybeResolveEarly();
  }

  private remove(playerId: string): void {
    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;
    const [player] = this.players.splice(idx, 1);
    if (player.removeTimer) clearTimeout(player.removeTimer);
    if (this.hostId === playerId) this.hostId = this.players[0]?.id ?? '';
    if (this.players.length === 0) {
      this.dispose();
      this.hooks.empty(this);
    } else {
      this.hooks.changed(this);
    }
  }

  get connectedCount(): number {
    return this.players.filter((p) => p.connected).length;
  }

  // ---------------------------------------------------------------- turns

  /** A state or national group: its name, price per point and the points that take it. */
  target(id: string): { name: string; cost: number; pointsToTake: number; national: boolean } | null {
    const state = STATES_BY_ID.get(id);
    if (state) return { name: state.name, cost: state.cost, pointsToTake: this.config.pointsToTake, national: false };
    const group = NATIONAL_BY_ID.get(id);
    if (group) return { name: group.name, cost: group.cost, pointsToTake: this.config.nationalPointsToTake, national: true };
    return null;
  }

  /** Set how many points this player is adding to a state or national group this turn (0 = none). */
  setInvestment(playerId: string, targetId: string, rawPoints: number): void {
    const player = this.mustPlay(playerId);
    const target = this.target(targetId);
    if (!target) throw new GameError('Unknown state or group.');
    const points = Math.floor(Number(rawPoints));
    if (!Number.isFinite(points) || points < 0) throw new GameError('Invalid number of points.');
    if (points === 0) {
      player.pending.delete(targetId);
      this.touch();
      return;
    }
    if (this.owners.has(targetId)) throw new GameError(`${target.name} has already been ${target.national ? 'locked' : 'taken'}.`);
    const held = this.ownPoints(targetId, playerId);
    const max = maxNewPoints(held, { pointsToTake: target.pointsToTake, firstInvestmentMax: this.config.firstInvestmentMax }, this.hasStake(targetId, playerId));
    if (points > max) {
      throw new GameError(held === 0
        ? `Your first investment in ${target.name} can be at most ${max} point${max === 1 ? '' : 's'}.`
        : `You can add at most ${max} more point${max === 1 ? '' : 's'} to ${target.name}.`);
    }
    if (!this.spendPlan(player, targetId, points).ok) {
      let affordable = points - 1;
      while (affordable > 0 && !this.spendPlan(player, targetId, affordable).ok) affordable--;
      throw new GameError(affordable > 0
        ? `Not enough money: you can afford at most ${affordable} point${affordable === 1 ? '' : 's'} in ${target.name} this turn.`
        : `Not enough money for a point in ${target.name} ($${target.cost.toLocaleString()}).`);
    }
    player.pending.set(targetId, points);
    this.touch();
  }

  /** How a player would pay for their investments this turn, optionally with one target's points replaced. */
  private spendPlan(player: Player, targetId?: string, points?: number): SpendPlan {
    const pending = new Map(player.pending);
    if (targetId !== undefined) pending.set(targetId, points ?? 0);
    // National groups have no state groups, so only general cash pays for them.
    const costs: [string, number][] = [...pending].map(([id, n]) => [id, n * this.target(id)!.cost]);
    return planSpending(costs, player.money, Object.fromEntries(player.funds), groupsOf);
  }

  endTurn(playerId: string): void {
    const player = this.mustPlay(playerId);
    player.done = true;
    this.touch();
    this.maybeResolveEarly();
  }

  hasStake(targetId: string, playerId: string): boolean {
    return this.stakes.get(targetId)?.has(playerId) ?? false;
  }

  activePlayers(): Player[] {
    return this.players.filter((p) => !p.eliminated);
  }

  /** Points a player already holds in a state or national group (from previous turns). */
  ownPoints(targetId: string, playerId: string): number {
    return this.investments.get(targetId)?.get(playerId) ?? 0;
  }

  private startTurn(): void {
    for (const p of this.players) {
      p.done = false;
      p.pending.clear();
    }
    const ms = this.config.turnDurationSeconds * 1000;
    this.turnEndsAt = Date.now() + ms;
    this.clearTimer();
    this.timer = setTimeout(() => this.resolveTurn(), ms);
    this.touch();
  }

  /** End the turn early once every connected player has pressed End Turn. */
  private maybeResolveEarly(): void {
    if (this.phase !== 'playing') return;
    const online = this.players.filter((p) => p.connected && !p.eliminated);
    if (online.length > 0 && online.every((p) => p.done)) this.resolveTurn();
  }

  private resolveTurn(): void {
    if (this.phase !== 'playing') return;
    this.clearTimer();

    // Group this turn's investments by state.
    const bids = new Map<string, { player: Player; points: number }[]>();
    for (const p of this.players) {
      for (const [stateId, points] of p.pending) {
        if (!bids.has(stateId)) bids.set(stateId, []);
        bids.get(stateId)!.push({ player: p, points });
      }
    }

    // Every player has their own track per state (and national group). Players who invested this
    // turn and end up on the same level cancel each other out: they go back to where they were (and
    // lose that money unless refunds are on). Reaching the top alone takes it.
    const result: TurnResult = { turn: this.turn, changes: [], income: {}, ballot: null, ev: {} };
    const claimedBefore = this.claimers();
    for (const p of this.activePlayers()) result.ev[p.id] = { before: this.electoralVotes(p.id, claimedBefore), after: 0 };
    const charges = new Map<Player, [string, number][]>(); // what each player pays, per state
    const charge = (p: Player, id: string, amount: number) => {
      if (!charges.has(p)) charges.set(p, []);
      charges.get(p)!.push([id, amount]);
    };
    const refunded = this.config.refundCancelledInvestments;

    for (const [id, targetBids] of bids) {
      const { cost: price, pointsToTake: N } = this.target(id)!;
      const held = this.investments.get(id) ?? new Map<string, number>();
      const before = new Map(held);
      const levelOf = (b: { player: Player; points: number }) => (held.get(b.player.id) ?? 0) + b.points;

      const byLevel = new Map<number, string[]>();
      for (const b of targetBids) byLevel.set(levelOf(b), [...(byLevel.get(levelOf(b)) ?? []), b.player.id]);
      const clashes: Clash[] = [...byLevel].filter(([, ids]) => ids.length > 1).map(([level, playerIds]) => ({ playerIds, level }));
      const cancelled = new Set(clashes.flatMap((c) => c.playerIds));
      const change: StateChange = { targetId: id, players: [], takenBy: null, clashes, refunded };

      if (!this.stakes.has(id)) this.stakes.set(id, new Set());
      let taker: Player | null = null;
      for (const b of targetBids) {
        this.stakes.get(id)!.add(b.player.id);
        if (cancelled.has(b.player.id)) {
          if (!refunded) charge(b.player, id, b.points * price);
          continue;
        }
        charge(b.player, id, b.points * price);
        held.set(b.player.id, levelOf(b));
        if (held.get(b.player.id)! >= N) taker = b.player;
      }
      this.investments.set(id, held);
      if (taker) {
        this.owners.set(id, taker.id);
        change.takenBy = taker.id;
      }
      for (const pid of new Set([...before.keys(), ...targetBids.map((b) => b.player.id)])) {
        const bid = targetBids.find((b) => b.player.id === pid);
        const lostPoints = bid && cancelled.has(pid) ? bid.points : 0;
        change.players.push({
          playerId: pid,
          before: before.get(pid) ?? 0,
          added: bid && !lostPoints ? bid.points : 0,
          cancelled: lostPoints,
          lost: refunded ? 0 : lostPoints * price,
        });
      }
      result.changes.push(change);
    }

    // Pay: group funds first (only in their own states), general cash for the rest.
    for (const [player, costs] of charges) {
      const plan = planSpending(costs, player.money, Object.fromEntries(player.funds), groupsOf);
      player.money -= plan.general;
      for (const [gid, amount] of Object.entries(plan.groups)) player.funds.set(gid, (player.funds.get(gid) ?? 0) - amount);
    }
    for (const p of this.players) p.pending.clear();
    this.lastResult = result;
    result.ballot = this.ballot();
    const claimedAfter = this.claimers();
    for (const [id, ev] of Object.entries(result.ev)) ev.after = this.electoralVotes(id, claimedAfter);

    const active = this.activePlayers();
    // Only a ballot (or being the last one left, or the turn limit) ends the game; a map with every
    // state taken still goes to a ballot.
    const outOfTurns = this.config.maxTurns > 0 && this.turn >= this.config.maxTurns;
    if (result.ballot?.winner || active.length <= 1 || outOfTurns) {
      this.finish(result.ballot?.winner ? [result.ballot.winner] : active.length <= 1 ? active.map((p) => p.id) : undefined);
      this.hooks.changed(this);
      return;
    }

    // Income: general cash for everyone, each owned state group's bonus into that group's fund,
    // and each national group's returns (as general cash) to whoever earns from it.
    const groupOwners = this.groupOwners();
    const earners = this.nationalEarners();
    // A candidate's modifiers raise (bonus) or lower (penalty) what each group pays them.
    for (const p of active) {
      const mods = CANDIDATES_BY_ID.get(p.candidateId ?? '')?.modifiers ?? {};
      const income: Income = { general: this.config.incomePerTurn, groups: {}, national: {} };
      p.money += income.general;
      for (const g of NATIONAL) {
        const amount = withModifier(g.returns, mods[g.id]);
        if (earners.get(g.id) !== p.id || amount <= 0) continue;
        p.money += amount;
        income.national[g.id] = amount;
      }
      for (const g of GROUPS) {
        const amount = withModifier(g.bonus, mods[g.id]);
        if (groupOwners.get(g.id) !== p.id || amount <= 0) continue;
        p.funds.set(g.id, (p.funds.get(g.id) ?? 0) + amount);
        income.groups[g.id] = amount;
      }
      result.income[p.id] = income;
    }
    this.turn += 1;
    this.startTurn();
  }

  /** groupId -> the player who owns the group right now. */
  groupOwners(): Map<string, string> {
    const owners = Object.fromEntries(this.owners);
    const investments = Object.fromEntries([...this.investments].map(([id, m]) => [id, Object.fromEntries(m)]));
    const out = new Map<string, string>();
    for (const g of GROUPS) {
      const owner = groupControl(g.id, STATES, owners, investments, this.config).owner;
      if (owner) out.set(g.id, owner);
    }
    return out;
  }

  /**
   * Ballots. Once every state is claimed and enough electoral votes are in taken states, a ballot is
   * announced for the end of the next turn. Then every active player's claimed electoral votes are
   * counted: reaching ballotWinVotes wins outright, otherwise the player with the fewest is eliminated
   * (nobody on a tie for fewest). Never two ballots in a row.
   */
  private ballot(): Ballot | null {
    const active = this.activePlayers();
    const owners = Object.fromEntries(this.owners);
    const investments = Object.fromEntries([...this.investments].map(([id, m]) => [id, Object.fromEntries(m)]));
    // A state nobody leads still counts as settled if it was campaigned in and conflicted out.
    const campaigned = (id: string) => (this.stakes.get(id)?.size ?? 0) > 0;
    const status = ballotStatus(STATES, owners, investments, active.map((p) => p.id), campaigned);

    // Last place first; ties on votes go to the tiebreakers.
    const stats = this.rankStats(active);
    const order = rankPlayers(stats).reverse();
    const decidedBy = order.length > 1 && stats[order[0]].votes === stats[order[1]].votes ? decidingStat(stats[order[0]], stats[order[1]]) : null;

    if (this.ballotTurn === this.turn) {
      this.ballotTurn = null;
      this.lastBallotTurn = this.turn;
      const best = order[order.length - 1];
      let winner: string | null = null;
      let eliminated: string | null = null;
      if (best && status.votes[best] >= this.config.ballotWinVotes) winner = best;
      else if (order.length > 1) {
        eliminated = order[0];
        this.eliminate(eliminated);
      }
      return { kind: 'held', votes: status.votes, order, decidedBy, eliminated, winner };
    }

    if (this.ballotTurn === null && this.lastBallotTurn !== this.turn && active.length > 1
      && status.allClaimed && status.lockedVotes >= this.config.ballotMinLockedVotes) {
      this.ballotTurn = this.turn + 1;
      return { kind: 'announced', votes: status.votes, order, decidedBy, eliminated: null, winner: null };
    }
    return null;
  }

  /** What players are ranked by when breaking ties (see rankPlayers). */
  rankStats(players: Player[]): Record<string, RankStats> {
    const claimers = this.claimers();
    const out: Record<string, RankStats> = {};
    for (const p of players) {
      let lockedVotes = 0, states = 0, points = 0;
      for (const s of STATES) {
        if (this.owners.get(s.id) === p.id) lockedVotes += s.electoralVotes;
        if (claimers.get(s.id) === p.id) states++;
        points += this.investments.get(s.id)?.get(p.id) ?? 0;
      }
      const cash = p.money + [...p.funds.values()].reduce((a, b) => a + b, 0);
      out[p.id] = { votes: this.electoralVotes(p.id, claimers), lockedVotes, states, points, cash };
    }
    return out;
  }

  /** Knock a player out: every point, stake and taken state of theirs is gone, so others can claim them. */
  private eliminate(playerId: string): void {
    const p = this.mustGet(playerId);
    p.eliminated = true;
    p.pending.clear();
    p.funds.clear();
    for (const m of this.investments.values()) m.delete(playerId);
    for (const [id, owner] of this.owners) if (owner === playerId) this.owners.delete(id);
    for (const set of this.stakes.values()) set.delete(playerId);
  }

  /** national groupId -> the player earning its returns right now. */
  nationalEarners(): Map<string, string> {
    const owners = Object.fromEntries(this.owners);
    const investments = Object.fromEntries([...this.investments].map(([id, m]) => [id, Object.fromEntries(m)]));
    const out = new Map<string, string>();
    for (const g of NATIONAL) {
      const earner = nationalEarner(g.id, owners, investments, this.config.nationalReturnMinPoints);
      if (earner) out.set(g.id, earner);
    }
    return out;
  }

  private finish(winners?: string[]): void {
    this.phase = 'ended';
    this.turnEndsAt = 0;
    this.ballotTurn = null;
    if (winners) {
      this.winners = winners;
      return;
    }
    // Most electoral votes wins; ties go to the tiebreakers.
    const best = rankPlayers(this.rankStats(this.activePlayers()))[0];
    this.winners = best ? [best] : [];
  }

  /** stateId -> the player it counts for: whoever took it, otherwise whoever leads it (even with 1 point). */
  claimers(): Map<string, string> {
    const owners = Object.fromEntries(this.owners);
    const out = new Map<string, string>();
    for (const s of STATES) {
      const who = claimerOf(s.id, owners, { [s.id]: Object.fromEntries(this.investments.get(s.id) ?? []) });
      if (who) out.set(s.id, who);
    }
    return out;
  }

  /** Electoral votes of every state a player has taken or leads. */
  electoralVotes(playerId: string, claimers = this.claimers()): number {
    let total = 0;
    for (const [id, who] of claimers) if (who === playerId) total += STATES_BY_ID.get(id)!.electoralVotes;
    return total;
  }

  // ---------------------------------------------------------------- views

  viewFor(playerId: string): GameView {
    const me = this.mustGet(playerId);
    const claimers = this.claimers();
    const stateCounts = new Map<string, number>();
    for (const who of claimers.values()) stateCounts.set(who, (stateCounts.get(who) ?? 0) + 1);
    return {
      code: this.code,
      phase: this.phase,
      you: playerId,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        candidateId: p.candidateId,
        isHost: p.id === this.hostId,
        connected: p.connected,
        money: p.money,
        groupFunds: Object.fromEntries([...p.funds].filter(([, n]) => n > 0)),
        electoralVotes: this.electoralVotes(p.id, claimers),
        stateCount: stateCounts.get(p.id) ?? 0,
        doneThisTurn: p.done,
        eliminated: p.eliminated,
        left: p.left,
      })),
      owners: Object.fromEntries(this.owners),
      investments: Object.fromEntries([...this.investments].map(([id, m]) => [id, Object.fromEntries(m)])),
      pending: Object.fromEntries(me.pending),
      stakes: Object.fromEntries([...this.stakes].map(([id, set]) => [id, [...set]])),
      ballotTurn: this.ballotTurn,
      ballotMinLockedVotes: this.config.ballotMinLockedVotes,
      ballotWinVotes: this.config.ballotWinVotes,
      pointsToTake: this.config.pointsToTake,
      firstInvestmentMax: this.config.firstInvestmentMax,
      groupMinPoints: this.config.groupMinPoints,
      groupControlPercent: this.config.groupControlPercent,
      nationalPointsToTake: this.config.nationalPointsToTake,
      nationalReturnMinPoints: this.config.nationalReturnMinPoints,
      timerWarningSeconds: this.config.timerWarningSeconds,
      timerTickSeconds: this.config.timerTickSeconds,
      incomePerTurn: this.config.incomePerTurn,
      refundCancelled: this.config.refundCancelledInvestments,
      turn: this.turn,
      turnRemainingMs: this.phase === 'playing' ? Math.max(0, this.turnEndsAt - Date.now()) : 0,
      turnDurationSeconds: this.config.turnDurationSeconds,
      maxPlayers: this.config.maxPlayers,
      minPlayersToStart: this.config.minPlayersToStart,
      maxTurns: this.config.maxTurns,
      uniqueCandidates: this.config.uniqueCandidates,
      lastResult: this.lastResult,
      winners: this.winners,
    };
  }

  // ---------------------------------------------------------------- helpers

  dispose(): void {
    this.clearTimer();
    for (const p of this.players) if (p.removeTimer) clearTimeout(p.removeTimer);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private touch(): void {
    this.lastActivity = Date.now();
    this.hooks.changed(this);
  }

  private mustGet(playerId: string): Player {
    const p = this.players.find((x) => x.id === playerId);
    if (!p) throw new GameError('You are not in this game.');
    return p;
  }

  private mustPlay(playerId: string): Player {
    const p = this.mustGet(playerId);
    if (this.phase !== 'playing') throw new GameError('The game is not in progress.');
    if (p.eliminated) throw new GameError('You were knocked out in a ballot.');
    if (p.done) throw new GameError('You already ended your turn.');
    return p;
  }
}
