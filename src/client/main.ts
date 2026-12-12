import { io, type Socket } from 'socket.io-client';
import { feature } from 'topojson-client';
import { geoAlbersUsa, geoPath } from 'd3-geo';
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon } from 'geojson';
import type { Topology, GeometryCollection } from 'topojson-specification';
import { groupIcon } from './icons';
import {
  groupControl,
  maxNewPoints,
  PARTIES,
  nationalEarner,
  planSpending,
  withModifier,
  stateLeader,
  type Ballot,
  type Candidate,
  type ClientToServerEvents,
  type GameView,
  type GroupControl,
  type NationalGroup,
  type Party,
  type PublicPlayer,
  type ServerToClientEvents,
  type SpendPlan,
  type StateChange,
  type StateGroup,
  type StateInfo,
  type TurnResult,
} from '../shared/types';

// ===================================================================== setup

const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io();

let STATES: StateInfo[] = [];
const STATE_BY_ID = new Map<string, StateInfo>();
const STATE_BY_FIPS = new Map<string, StateInfo>();
let CANDIDATES: Candidate[] = [];
const CAND_BY_ID = new Map<string, Candidate>();
let GROUPS: StateGroup[] = [];
const GROUP_BY_ID = new Map<string, StateGroup>();
let NATIONAL: NationalGroup[] = [];
const NATIONAL_BY_ID = new Map<string, NationalGroup>();

let view: GameView | null = null;
let turnDeadline = 0;                      // local Date.now() when the turn ends
let selectedStateId: string | null = null; // the invest window is open for this state / national group
let selectedGroupId: string | null = null; // state group highlighted on the map
let selectedPlayerId: string | null = null; // player whose investments are highlighted on the map
let sidePanel: 'states' | 'national' | null = null; // which groups side panel is open
let bonusesOpen = false;
let resultsOpen = false;                   // the turn results window
let resultsIndex = 0;                      // results page: 0 = overview, then one per changed state
let ballotOpen = false;                    // the ballot window (in front of the results)
let lastResultTurn = 0;                    // newest turn result already shown (or skipped)
let endModalDismissed = false;

const SESSION_KEY = 'electoralEmpire.session'; // per-tab, survives reloads
const CANDIDATE_KEY = 'electoralEmpire.candidate';
let homeCandidateId = localStorage.getItem(CANDIDATE_KEY) ?? ''; // picked on the home screen before joining
let pickerParty: Party | null = null;      // which party's candidates the picker lists
interface Session { code: string; playerId: string; }

const SVG_NS = 'http://www.w3.org/2000/svg';
let UNOWNED_FILL = '#c9cfdb';
const PARTY_COLORS: Record<string, string> = {
  Democratic: '#2f6fde', Republican: '#d93a3a', Independent: '#e8892c',
};

// ===================================================================== theme

/**
 * Themes: light (off-white), dark (blue) and gray (neutral dark). The theme menu picks one, or
 * "System theme" to follow the browser / OS setting (light or dark blue).
 */
type Theme = 'light' | 'dark' | 'gray';
type ThemeChoice = Theme | 'system';
const THEME_KEY = 'electoralEmpire.theme';
const lightQuery = window.matchMedia('(prefers-color-scheme: light)');
const rawColors = new WeakMap<object, string>(); // the original color of each player / group object

function themeChoice(): ThemeChoice {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === 'light' || saved === 'dark' || saved === 'gray' ? saved : 'system';
}

function resolveTheme(choice: ThemeChoice): Theme {
  return choice === 'system' ? (lightQuery.matches ? 'light' : 'dark') : choice;
}

let theme: Theme = resolveTheme(themeChoice());

/** In the light theme, colors are toned down (grayer, a touch lighter) so they don't jump off the page. */
function tone(color: string): string {
  return theme === 'light' ? mix(mix(color, '#8c877d', 0.25), '#f4f2ed', 0.1) : color;
}

/**
 * Group colors (icons, group panels, funds) per theme. Light: the same toning as players. The dark
 * themes: washed out (grayer and a little darker) so the colored blocks don't glare on dark panels.
 */
function groupTone(color: string): string {
  if (theme === 'dark') return mix(mix(color, '#6f7a94', 0.38), '#1b2742', 0.16);
  if (theme === 'gray') return mix(mix(color, '#7a7a80', 0.38), '#2a2a2d', 0.16);
  return tone(color);
}

function toneAll(items: { color: string }[], toner: (color: string) => string = tone): void {
  for (const item of items) {
    const raw = rawColors.get(item) ?? item.color;
    rawColors.set(item, raw);
    item.color = toner(raw);
  }
}

/** Fill of a state nobody has points in, per theme. */
const UNOWNED_FILLS: Record<Theme, string> = { light: '#dcd8cf', dark: '#c9cfdb', gray: '#c6c6c9' };

function applyTheme(): void {
  document.documentElement.dataset.theme = theme;
  const choice = themeChoice();
  for (const sel of document.querySelectorAll<HTMLSelectElement>('.theme-select')) sel.value = choice;
  UNOWNED_FILL = UNOWNED_FILLS[theme];
  toneAll(GROUPS, groupTone);
  toneAll(NATIONAL, groupTone);
  if (view) toneAll(view.players);
}

function setTheme(choice: ThemeChoice): void {
  if (choice === 'system') localStorage.removeItem(THEME_KEY);
  else localStorage.setItem(THEME_KEY, choice);
  theme = resolveTheme(choice);
  applyTheme();
  render();
}

// "System theme" follows the OS setting live.
lightQuery.addEventListener('change', () => { if (themeChoice() === 'system') setTheme('system'); });
for (const sel of document.querySelectorAll<HTMLSelectElement>('.theme-select')) {
  sel.value = themeChoice();
  sel.addEventListener('change', () => { setTheme(sel.value as ThemeChoice); sel.blur(); });
}

// ===================================================================== helpers

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`#${id} missing`);
  return node as T;
}

function svgEl<T extends SVGElement = SVGGElement>(id: string): T {
  return document.getElementById(id) as unknown as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const money = (n: number) => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function initials(name: string): string {
  const parts = name.replace(/[^A-Za-z\s-]/g, '').split(/[\s-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function toast(message: string, kind: '' | 'good' | 'bad' = '', ms = 4000): void {
  const t = el('div', { className: `toast ${kind}`, textContent: message });
  $('toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

function me(): PublicPlayer | undefined {
  return view?.players.find((p) => p.id === view!.you);
}

function playerById(id: string): PublicPlayer | undefined {
  return view?.players.find((p) => p.id === id);
}

/** "You" for yourself, otherwise the player's name. */
function nameOf(id: string, lower = false): string {
  if (id === view?.you) return lower ? 'you' : 'You';
  return playerById(id)?.name ?? '?';
}

function colorOf(id: string): string {
  return playerById(id)?.color ?? '#888888';
}

function pointsToTake(): number {
  return view?.pointsToTake ?? 10;
}

function groupMinPoints(): number {
  return view?.groupMinPoints ?? 3;
}

function isNational(id: string): boolean {
  return NATIONAL_BY_ID.has(id);
}

/** Name of a state or national group. */
function targetName(id: string): string {
  return STATE_BY_ID.get(id)?.name ?? NATIONAL_BY_ID.get(id)?.name ?? id;
}

/** Price of one point in a state or national group. */
function priceOf(id: string): number {
  return STATE_BY_ID.get(id)?.cost ?? NATIONAL_BY_ID.get(id)?.cost ?? 0;
}

/** Points that take a state / lock a national group. */
function capOf(id: string): number {
  return isNational(id) ? view?.nationalPointsToTake ?? 10 : pointsToTake();
}

/** Where the line on a track goes: the group minimum for states, the returns minimum for national groups. */
function gateOf(id: string): number {
  return isNational(id) ? view?.nationalReturnMinPoints ?? 4 : groupMinPoints();
}

/** Whether a player has ever invested in a state / national group (no first-investment limit for them). */
function stakedIn(id: string, playerId: string): boolean {
  return view?.stakes[id]?.includes(playerId) ?? false;
}

/** Your candidate's bonus (+) or penalty (−) percent for a group, if any. */
function myModifier(groupId: string): number {
  const cid = me()?.candidateId;
  return (cid && CAND_BY_ID.get(cid)?.modifiers?.[groupId]) || 0;
}

/** Who earns a national group's returns right now. */
function earnerOf(id: string): string | null {
  return nationalEarner(id, view?.owners ?? {}, view?.investments ?? {}, view?.nationalReturnMinPoints ?? 4);
}

function groupsOf(stateId: string): string[] {
  return STATE_BY_ID.get(stateId)?.groups ?? [];
}

/** Points each player already holds in a state (from previous turns). */
function held(stateId: string): Record<string, number> {
  return view?.investments[stateId] ?? {};
}

/** The player holding the most points in an open state, or null if nobody / a tie. */
function leaderOf(stateId: string): { id: string; points: number } | null {
  return stateLeader(held(stateId));
}

function controlOf(groupId: string): GroupControl {
  return groupControl(groupId, STATES, view?.owners ?? {}, view?.investments ?? {}, {
    groupMinPoints: groupMinPoints(),
    groupControlPercent: view?.groupControlPercent ?? 50,
  });
}

/** Mix two #rrggbb colors; t=0 gives a, t=1 gives b. */
function mix(a: string, b: string, t: number): string {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * t).toString(16).padStart(2, '0')).join('');
}

/** Map color of an open state, tinted toward the leader the further ahead they are. */
function leaderTint(points: Record<string, number>): string {
  const lead = stateLeader(points);
  if (lead) return mix(UNOWNED_FILL, colorOf(lead.id), 0.2 + 0.45 * (lead.points / pointsToTake()));
  if (Object.values(points).some((n) => n > 0)) return mix(UNOWNED_FILL, '#6b7489', 0.35); // tied leaders
  return UNOWNED_FILL;
}

/** Keep the address bar on /join/CODE while in a game so it can be copied from there too. */
function syncUrl(): void {
  const want = view ? `/join/${view.code}` : '/';
  if (location.pathname !== want || location.search) history.replaceState(null, '', want);
}

function saveSession(s: Session | null): void {
  if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
  else sessionStorage.removeItem(SESSION_KEY);
}

function loadSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? 'null'); } catch { return null; }
}

/** Emit with an ack and surface errors. */
function call<E extends keyof ClientToServerEvents>(
  event: E,
  ...args: Parameters<ClientToServerEvents[E]> extends [...infer A, any] ? A : never
): Promise<{ ok: boolean; error?: string; [k: string]: unknown }> {
  return new Promise((resolve) => {
    (socket.emit as Function)(event, ...args, (res: { ok: boolean; error?: string }) => resolve(res));
  });
}

// ===================================================================== sound

const VOLUME_KEY = 'electoralEmpire.volume';
/** Sound volume from the options menu slider, 0–100 (0 = off). An old "muted" setting counts as 0. */
let volume = (() => {
  const saved = Number(localStorage.getItem(VOLUME_KEY));
  if (localStorage.getItem(VOLUME_KEY) !== null && Number.isFinite(saved)) return Math.min(100, Math.max(0, saved));
  return localStorage.getItem('electoralEmpire.muted') === '1' ? 0 : 100;
})();

/** How loud to play, 0–1. Squared so the slider feels even to the ear. */
function loudness(): number {
  return (volume / 100) ** 2;
}
let audioCtx: AudioContext | null = null;
let lastWarning = '';

/** Browsers only allow sound after the page has been clicked, so this is also called on every click. */
function audio(): AudioContext | null {
  try {
    audioCtx ??= new AudioContext();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    return audioCtx;
  } catch {
    return null;
  }
}

/** One low thump: a sine wave falling in pitch, like a muffled drum. */
function thump(level: number, delay = 0, from = 120, to = 50): void {
  const ctx = volume > 0 ? audio() : null;
  if (!ctx || ctx.state !== 'running') return;
  const peak = level * loudness();
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + 0.13);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.24);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + 0.3);
}

/** A short, quiet tone gliding from one pitch to another. */
function blip(from: number, to: number, opts: { volume?: number; length?: number; delay?: number; type?: OscillatorType } = {}): void {
  const ctx = volume > 0 ? audio() : null;
  if (!ctx || ctx.state !== 'running') return;
  const { length = 0.07, delay = 0, type = 'sine' } = opts;
  const peak = (opts.volume ?? 0.07) * loudness();
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + length);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(peak, t + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length + 0.05);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length + 0.08);
}

/** Small interface sounds. */
const sfx = {
  open: () => blip(620, 700, { volume: 0.05, length: 0.05, type: 'triangle' }),          // a state / group window opens
  close: () => blip(560, 480, { volume: 0.045, length: 0.05, type: 'triangle' }),        // a window closes
  add: () => { blip(520, 560, { length: 0.05 }); blip(780, 820, { length: 0.06, delay: 0.05 }); }, // a point added
  remove: () => { blip(700, 660, { length: 0.05 }); blip(460, 430, { length: 0.06, delay: 0.05 }); }, // a point taken off
  deny: () => blip(150, 120, { volume: 0.06, length: 0.12, type: 'square' }),               // nothing more to add / remove
};

/** "Lub-dub": a thump and a softer, lower one right after it. */
function heartbeat(volume: number): void {
  thump(volume);
  thump(volume * 0.7, 0.2, 100, 44);
}

/** Heartbeats as the turn timer runs low: one at the warning time, then one every second at the end, getting louder. */
function timerWarning(secondsLeft: number): void {
  if (!view || view.phase !== 'playing' || me()?.doneThisTurn || me()?.eliminated) return;
  const key = `${view.turn}:${secondsLeft}`;
  if (key === lastWarning) return;
  lastWarning = key;
  const ticks = view.timerTickSeconds;
  if (secondsLeft >= 1 && secondsLeft <= ticks) heartbeat(0.5 + 0.4 * (1 - (secondsLeft - 1) / Math.max(1, ticks)));
  else if (secondsLeft === view.timerWarningSeconds) heartbeat(0.5);
}

// ===================================================================== investment drafts
// Changes show instantly and are sent shortly after (rapid clicks are batched).
// End turn always waits for every change to reach the server first.

const drafts = new Map<string, number>();   // state / national group id -> points you want this turn (not yet confirmed)
const lastSent = new Map<string, number>(); // id -> value most recently sent
const inFlight = new Set<Promise<void>>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function myPending(stateId: string): number {
  return drafts.has(stateId) ? drafts.get(stateId)! : view?.pending[stateId] ?? 0;
}

function allPending(): [string, number][] {
  const out = new Map(Object.entries(view?.pending ?? {}));
  for (const [id, n] of drafts) out.set(id, n);
  return [...out].filter(([, n]) => n > 0);
}

function pendingCost(): number {
  return sum(allPending().map(([id, n]) => n * priceOf(id)));
}

/** How this turn's investments get paid for (optionally with one state's points replaced). */
function spendPlan(stateId?: string, points?: number): SpendPlan {
  const pending = new Map(allPending());
  if (stateId !== undefined) pending.set(stateId, points ?? 0);
  const costs = [...pending].map(([id, n]): [string, number] => [id, n * priceOf(id)]);
  const self = me();
  return planSpending(costs, self?.money ?? 0, self?.groupFunds ?? {}, groupsOf);
}

/** Most points (up to `upTo`) you can afford to add to a state this turn, with everything else you queued. */
function affordablePoints(stateId: string, upTo: number): number {
  for (let k = upTo; k > 0; k--) if (spendPlan(stateId, k).ok) return k;
  return 0;
}

function changeInvestment(stateId: string, points: number): void {
  const before = myPending(stateId);
  const next = Math.max(0, points);
  if (next > before) sfx.add();
  else if (next < before) sfx.remove();
  drafts.set(stateId, next);
  renderGame();
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { flushDrafts(); }, 300);
}

/** Send every unsent change; resolves once the server has answered all of them. */
function flushDrafts(): Promise<void> {
  clearTimeout(flushTimer);
  for (const [stateId, points] of drafts) {
    if (lastSent.get(stateId) === points) continue; // already on its way
    lastSent.set(stateId, points);
    const p: Promise<void> = call('setInvestment', { targetId: stateId, points }).then((res) => {
      inFlight.delete(p);
      if (drafts.get(stateId) === points) { drafts.delete(stateId); lastSent.delete(stateId); }
      if (!res.ok) toast(res.error ?? 'Could not invest', 'bad');
      if (view) renderGame();
    });
    inFlight.add(p);
  }
  return Promise.all([...inFlight]).then(() => {});
}

function clearDrafts(): void {
  clearTimeout(flushTimer);
  drafts.clear();
  lastSent.clear();
}

// ===================================================================== screens

function showScreen(name: 'home' | 'lobby' | 'game'): void {
  for (const s of ['home', 'lobby', 'game']) $(`screen-${s}`).classList.toggle('hidden', s !== name);
}

function render(): void {
  syncUrl();
  if (!view) {
    showScreen('home');
    renderPicker($('home-picker'), homeCandidateId, new Map(), (id) => {
      homeCandidateId = id;
      localStorage.setItem(CANDIDATE_KEY, id);
      $('home-error').textContent = '';
      render();
    });
    for (const id of ['modal-end', 'modal-state', 'modal-results', 'modal-ballot']) $(id).classList.add('hidden');
    return;
  }
  if (view.phase === 'lobby') {
    showScreen('lobby');
    renderLobby();
  } else {
    showScreen('game');
    renderGame();
  }
}

// ===================================================================== home

function initHome(): void {
  const nameInput = $<HTMLInputElement>('home-name');
  const codeInput = $<HTMLInputElement>('home-code');
  nameInput.value = localStorage.getItem('electoralEmpire.name') ?? '';

  // Invite links look like /join/ABCDE (?code=ABCDE also works).
  const invited = location.pathname.match(/^\/join\/([A-Za-z0-9]+)/)?.[1] ?? new URLSearchParams(location.search).get('code');
  if (invited) {
    codeInput.value = invited.toUpperCase();
    setTimeout(() => nameInput.focus(), 0);
  }
  // With a code entered, the only choice is to join it.
  const syncJoinMode = () => {
    const joining = !!codeInput.value.trim();
    $('home-create').classList.toggle('hidden', joining);
    $('btn-join').classList.toggle('btn-primary', joining);
  };
  syncJoinMode();

  const setError = (msg: string) => ($('home-error').textContent = msg);

  async function go(kind: 'create' | 'join'): Promise<void> {
    const name = nameInput.value.trim();
    if (!name) { setError('Enter a name first.'); nameInput.focus(); return; }
    const candidateId = homeCandidateId;
    if (!CAND_BY_ID.has(candidateId)) { setError('Pick a candidate first.'); return; }
    localStorage.setItem('electoralEmpire.name', name);
    setError('');
    const res = kind === 'create'
      ? await call('createGame', { name, candidateId })
      : await call('joinGame', { code: codeInput.value.trim().toUpperCase(), name, candidateId });
    if (!res.ok) { setError(res.error ?? 'Failed.'); return; }
    saveSession({ code: res.code as string, playerId: res.playerId as string });
  }

  $('btn-create').addEventListener('click', () => go('create'));
  $('btn-join').addEventListener('click', () => {
    if (!codeInput.value.trim()) { setError('Enter a lobby code to join.'); codeInput.focus(); return; }
    go('join');
  });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') (codeInput.value.trim() ? go('join') : go('create')); });
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-join').click(); });
  codeInput.addEventListener('input', () => { codeInput.value = codeInput.value.toUpperCase(); syncJoinMode(); });
}

// ===================================================================== lobby

function initLobby(): void {
  $('btn-leave-lobby').addEventListener('click', leaveGame);

  $('btn-start').addEventListener('click', async () => {
    const res = await call('startGame');
    if (!res.ok) $('lobby-error').textContent = res.error ?? '';
  });
}

function renderLobby(): void {
  if (!view) return;
  const self = me();
  $('lobby-code').textContent = view.code;
  $('lobby-count').textContent = `${view.players.length}/${view.maxPlayers}`;

  $('lobby-player-list').replaceChildren(...view.players.map((p) => {
    const cand = p.candidateId ? CAND_BY_ID.get(p.candidateId) : null;
    const li = el('li', {},
      el('div', { className: 'grow' },
        el('div', {},
          el('span', { className: 'pname', textContent: p.name }),
          p.id === view!.you ? el('span', { className: 'tag', textContent: 'You' }) : null,
          p.isHost ? el('span', { className: 'tag host', textContent: 'Host' }) : null,
          !p.connected ? el('span', { className: 'tag offline', textContent: 'Offline' }) : null,
        ),
        el('div', { className: 'pmeta' },
          cand ? el('span', {}, `${cand.name} `, el('span', { className: `party-badge party-${cand.party}`, textContent: cand.party })) : 'Choosing a candidate…',
        ),
      ),
    );
    li.style.setProperty('--pc', p.color);
    return li;
  }));

  // Candidates other players picked can't be chosen when candidates are unique.
  const taken = new Map<string, string>();
  if (view.uniqueCandidates) for (const p of view.players) if (p.id !== view.you && p.candidateId) taken.set(p.candidateId, p.name);
  renderPicker($('lobby-picker'), self?.candidateId ?? '', taken, async (id) => {
    const res = await call('selectCandidate', { candidateId: id });
    $('lobby-error').textContent = res.ok ? '' : res.error ?? '';
  });

  const isHost = !!self?.isHost;
  const startBtn = $<HTMLButtonElement>('btn-start');
  const unpicked = view.players.filter((p) => !p.candidateId);
  const enough = view.players.length >= view.minPlayersToStart;
  startBtn.classList.toggle('hidden', !isHost);
  startBtn.disabled = !enough || unpicked.length > 0;
  let hint: string;
  if (!enough) hint = `Need at least ${view.minPlayersToStart} players.`;
  else if (unpicked.length) hint = `Waiting for ${unpicked.map((p) => p.name).join(', ')} to pick a candidate.`;
  else hint = '';
  $('start-hint').textContent = hint;
  $('start-area').classList.toggle('hidden', !isHost && !hint);
}

// ===================================================================== candidate picker

/** Name of any group (state or national), or null if the game has no such group. */
function anyGroupName(id: string): string | null {
  return GROUP_BY_ID.get(id)?.name ?? NATIONAL_BY_ID.get(id)?.name ?? null;
}

/** A group's icon (state or national group), in its current (theme-toned) color. */
function iconFor(id: string): SVGSVGElement {
  const g = GROUP_BY_ID.get(id) ?? NATIONAL_BY_ID.get(id);
  return groupIcon(id, g?.color ?? '#888888', g?.name ?? id);
}

/** Party tabs, a scrolling list of that party's candidates, and the picked candidate's bonuses and penalties. */
function renderPicker(box: HTMLElement, selectedId: string, takenBy: Map<string, string>, onPick: (id: string) => void): void {
  const selected = CAND_BY_ID.get(selectedId);
  pickerParty ??= selected?.party ?? 'Republican';
  const listScroll = box.querySelector('.picker-list')?.scrollTop ?? 0;

  const tabs = el('div', { className: 'picker-tabs' }, ...PARTIES.map((party) => {
    const tab = el('button', { type: 'button', className: `picker-tab party-tab-${party}${pickerParty === party ? ' active' : ''}`, textContent: party });
    tab.addEventListener('click', () => { pickerParty = party; renderPicker(box, selectedId, takenBy, onPick); });
    return tab;
  }));

  const list = el('div', { className: 'picker-list' }, ...CANDIDATES.filter((c) => c.party === pickerParty).map((c) => {
    const taker = takenBy.get(c.id);
    const avatar = el('div', { className: 'avatar', textContent: initials(c.name) });
    avatar.style.background = tone(PARTY_COLORS[c.party]);
    const btn = el('button', { type: 'button', className: `pick${c.id === selectedId ? ' mine' : ''}`, disabled: !!taker },
      avatar,
      el('div', { className: 'pick-text' },
        el('div', { className: 'cname', textContent: c.name }),
        taker ? el('div', { className: 'cmeta', textContent: `Picked by ${taker}` }) : null,
      ),
    );
    btn.addEventListener('click', () => onPick(c.id));
    return btn;
  }));

  const detail = candidateDetail(selected);
  box.replaceChildren(tabs, el('div', { className: 'picker-body' }, list, detail));
  box.querySelector('.picker-list')!.scrollTop = listScroll;
}

/** A candidate's name and party, with their bonuses and penalties side by side. */
function candidateDetail(selected: Candidate | undefined, showParty = true): HTMLElement {
  const detail = el('div', { className: 'picker-detail' });
  if (selected) {
    const mods = Object.entries(selected.modifiers ?? {}).filter(([g]) => anyGroupName(g)); // groups the game doesn't have are ignored
    const column = (title: string, rows: [string, number][], kind: 'plus' | 'minus') => el('div', { className: `mods ${kind}` },
      el('div', { className: 'mods-title', textContent: title }),
      ...rows.sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).map(([g, pct]) =>
        el('div', { className: 'mod' }, el('b', { textContent: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%` }), iconFor(g), anyGroupName(g)!)),
    );
    detail.append(
      el('div', { className: 'picker-name' }, el('b', { textContent: selected.name }), showParty ? el('span', { className: `party-badge party-${selected.party}`, textContent: selected.party }) : null),
      el('div', { className: 'mods-wrap' },
        column('Bonus', mods.filter(([, p]) => p > 0), 'plus'),
        column('Penalty', mods.filter(([, p]) => p < 0), 'minus'),
      ),
    );
  } else {
    detail.classList.add('empty');
  }
  return detail;
}

function openBonuses(): void {
  sfx.open();
  bonusesOpen = true;
  const cid = me()?.candidateId;
  $('bonuses-body').replaceChildren(el('h2', { textContent: 'Bonuses' }), candidateDetail(cid ? CAND_BY_ID.get(cid) : undefined, false));
  $('modal-bonuses').classList.remove('hidden');
}

function closeBonuses(): void {
  if (bonusesOpen) sfx.close();
  bonusesOpen = false;
  $('modal-bonuses').classList.add('hidden');
}

// ===================================================================== map

type Pt = [number, number];
type Bounds = [Pt, Pt];

interface MapState {
  info: StateInfo;
  path: SVGPathElement;
  d: string;        // outline used for hover / selection / group highlight (includes the inset)
  shape: string;    // the state's own shape, for pictures of it
  bounds: Bounds;   // bounding box of `shape`
  anchor: Pt;       // where its label / point counts go (on the inset for tiny states)
  label?: SVGTextElement;
  inset?: SVGPathElement;
  insetLine?: SVGLineElement;
}
const mapStates = new Map<string, MapState>();

/** Labels go here instead of the centroid where the centroid looks off. */
const LABEL_NUDGE: Record<string, Pt> = { FL: [14, 6], LA: [-10, 2], ID: [0, 16], MI: [8, 12], KY: [4, 2], HI: [-4, -2] };
const LABEL_MIN_AREA = 330;     // px² — smaller states don't get a number inside
const SMALL_HIT_AREA = 160;     // px² — states smaller than this get a bigger invisible click target

/**
 * Tiny states drawn again, enlarged, out in the Atlantic, with a line to where they really are.
 * They're clicked and hovered only through the enlarged copy.
 */
const INSETS: Record<string, { at: Pt; scale: number }> = {
  RI: { at: [962, 226], scale: 3.2 },
  DE: { at: [968, 302], scale: 2.3 },
  DC: { at: [918, 324], scale: 13 },
};

/**
 * DC's real outline (longitude, latitude): the old ten-mile diamond with its south-west side
 * following the Potomac's Virginia shore. The atlas only has a 6-point sketch of it.
 */
const DC_OUTLINE: Pt[] = [
  [-77.0410, 38.9955], [-76.9094, 38.8929], [-77.0400, 38.7905], [-77.0386, 38.7980], [-77.0385, 38.8050],
  [-77.0405, 38.8150], [-77.0425, 38.8270], [-77.0390, 38.8400], [-77.0365, 38.8500], [-77.0400, 38.8600],
  [-77.0430, 38.8680], [-77.0480, 38.8750], [-77.0560, 38.8820], [-77.0620, 38.8890], [-77.0680, 38.8970],
  [-77.0730, 38.9020], [-77.0830, 38.9080], [-77.0950, 38.9160], [-77.1060, 38.9230], [-77.1170, 38.9300],
  [-77.1198, 38.9342], [-77.0410, 38.9955],
];
// The projection the us-atlas map was drawn with, so the DC outline lands in the right place.
const albers = geoAlbersUsa().scale(1300).translate([487.5, 305]);

function ringsOf(g: Geometry): Pt[][] {
  if (g.type === 'Polygon') return g.coordinates as Pt[][];
  if (g.type === 'MultiPolygon') return g.coordinates.flat() as Pt[][];
  return [];
}

function ringsPath(rings: Pt[][]): string {
  return rings.map((r) => 'M' + r.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join('L') + 'Z').join('');
}

function ringsBounds(rings: Pt[][]): Bounds {
  const pts = rings.flat();
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

async function buildMap(): Promise<void> {
  const topo = (await (await fetch('/map/states.json')).json()) as Topology<{ states: GeometryCollection<{ name: string }> }>;
  const fc = feature(topo, topo.objects.states) as FeatureCollection<Geometry, { name: string }>;
  const pathGen = geoPath(); // data is already projected to pixels

  const statesG = svgEl('map-states');
  const labelsG = svgEl('map-labels');
  const hitG = svgEl('map-hit');

  for (const f of fc.features) {
    const info = STATE_BY_FIPS.get(String(f.id));
    let rings = ringsOf(f.geometry);
    if (info?.id === 'DC') rings = [DC_OUTLINE.map((p) => albers(p) as Pt)];
    const d = info?.id === 'DC' ? ringsPath(rings) : pathGen(f) ?? '';
    const path = svg('path', { d, class: 'state-shape' });
    statesG.append(path);
    if (!info) {
      path.classList.add('inert');
      continue;
    }
    path.dataset.state = info.id;
    const main = largestPolygon(f);
    const area = pathGen.area(main);
    const [cx, cy] = pathGen.centroid(main);
    const [nx, ny] = LABEL_NUDGE[info.id] ?? [0, 0];
    const ms: MapState = { info, path, d, shape: d, bounds: ringsBounds(rings), anchor: [cx + nx, cy + ny] };
    mapStates.set(info.id, ms);
    const inset = INSETS[info.id];
    if (inset) path.classList.add('passive');
    else wireStateEvents(path, info.id);

    if (inset) {
      buildInset(ms, rings, [cx, cy], inset);
    } else if (area >= LABEL_MIN_AREA) {
      const text = svg('text', { x: (cx + nx).toFixed(1), y: (cy + ny).toFixed(1), class: 'ev-label dark' });
      text.textContent = String(info.electoralVotes);
      labelsG.append(text);
      ms.label = text;
    }
    if (area < SMALL_HIT_AREA && !inset) {
      const hit = svg('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: 7, class: 'hit' });
      hit.dataset.state = info.id;
      wireStateEvents(hit, info.id);
      hitG.append(hit);
    }
  }
}

/** Draws an enlarged copy of a small state at `cfg.at`, joined by a dashed line to its real spot. */
function buildInset(ms: MapState, rings: Pt[][], from: Pt, cfg: { at: Pt; scale: number }): void {
  const [[x0, y0], [x1, y1]] = ringsBounds(rings);
  const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
  const moved = rings.map((r) => r.map(([x, y]): Pt => [cfg.at[0] + (x - cx) * cfg.scale, cfg.at[1] + (y - cy) * cfg.scale]));
  const d = ringsPath(moved);
  const layer = svgEl('map-insets');

  const line = svg('line', { x1: from[0].toFixed(1), y1: from[1].toFixed(1), x2: cfg.at[0], y2: cfg.at[1], class: 'inset-line' });
  layer.prepend(line); // lines stay under every inset shape
  const shape = svg('path', { d, class: 'state-shape inset-shape' });
  shape.dataset.state = ms.info.id;
  wireStateEvents(shape, ms.info.id);
  layer.append(shape);

  // Label in the middle of the inset's biggest piece.
  const biggest = moved.reduce((a, b) => (Math.abs(ringArea(b)) > Math.abs(ringArea(a)) ? b : a));
  const [lx, ly] = geoPath().centroid({ type: 'Polygon', coordinates: [biggest] });
  const text = svg('text', { x: lx.toFixed(1), y: ly.toFixed(1), class: 'ev-label dark' });
  text.textContent = String(ms.info.electoralVotes);
  svgEl('map-labels').append(text);

  ms.inset = shape;
  ms.insetLine = line;
  ms.label = text;
  ms.anchor = [lx, ly];
  ms.d += d;
}

function ringArea(ring: Pt[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return a / 2;
}

function largestPolygon(f: Feature<Geometry>): Feature<Geometry> {
  if (f.geometry.type !== 'MultiPolygon') return f;
  const pathGen = geoPath();
  let best: Feature<Geometry> = f;
  let bestArea = -1;
  for (const coords of (f.geometry as MultiPolygon).coordinates) {
    const poly: Feature<Polygon> = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: coords } };
    const a = pathGen.area(poly);
    if (a > bestArea) { bestArea = a; best = poly; }
  }
  return best;
}

/** A small picture of a state's outline, scaled to fit its box. */
function outlineSvg(stateId: string, fill: string): SVGSVGElement {
  const ms = mapStates.get(stateId)!;
  const [[x0, y0], [x1, y1]] = ms.bounds;
  const pad = Math.max(x1 - x0, y1 - y0) * 0.05;
  const pic = svg('svg', {
    class: 'outline',
    viewBox: `${x0 - pad} ${y0 - pad} ${x1 - x0 + 2 * pad} ${y1 - y0 + 2 * pad}`,
    preserveAspectRatio: 'xMidYMid meet',
    'aria-hidden': 'true',
  });
  pic.append(svg('path', { d: ms.shape, fill }));
  return pic;
}

function wireStateEvents(node: SVGElement, id: string): void {
  node.addEventListener('mouseenter', (e) => hoverState(id, e as MouseEvent));
  node.addEventListener('mousemove', (e) => moveTooltip(e as MouseEvent));
  node.addEventListener('mouseleave', () => hoverState(null));
  node.addEventListener('click', () => selectState(id));
}

/** Players to show for a state: you first, then everyone else with points or a stake, most points first. */
function investors(stateId: string, includeMe: boolean): { id: string; points: number; staked: boolean }[] {
  const points = held(stateId);
  const ids = new Set([...Object.keys(points).filter((id) => points[id] > 0), ...(view?.stakes[stateId] ?? [])]);
  const row = (id: string) => ({ id, points: points[id] ?? 0, staked: stakedIn(stateId, id) });
  const rows: { id: string; points: number; staked: boolean }[] = [];
  if (view && (includeMe || ids.has(view.you))) rows.push(row(view.you));
  for (const id of [...ids].sort((a, b) => (points[b] ?? 0) - (points[a] ?? 0))) {
    if (id !== view?.you && !playerById(id)?.eliminated) rows.push(row(id));
  }
  return rows;
}

function hoverState(id: string | null, e?: MouseEvent): void {
  const outline = svgEl<SVGPathElement>('hover-outline');
  const tip = $('tooltip');
  if (!id || !view) {
    outline.setAttribute('d', '');
    tip.classList.add('hidden');
    return;
  }
  const ms = mapStates.get(id)!;
  outline.setAttribute('d', ms.d);
  const ownerId = view.owners[id];
  const pend = myPending(id);
  const lead = ownerId ? null : leaderOf(id);
  const parts: Node[] = [
    el('b', { textContent: ms.info.name }),
    el('div', { className: 'tip-sub', textContent: `${ms.info.electoralVotes} electoral votes · ${money(ms.info.cost)} per point` }),
  ];
  if (ownerId) parts.push(el('div', { textContent: `Taken by ${nameOf(ownerId, true)}` }));
  const rows = investors(id, pend > 0).map(({ id: pid, points }) => {
    const row = el('div', {},
      el('div', { className: 'tip-name' }, el('i'), nameOf(pid), lead?.id === pid ? el('span', { className: 'lead', textContent: 'Leading' }) : null),
      track(id, colorOf(pid), { filled: points, pending: pid === view!.you ? pend : 0 }, { mini: true }),
    );
    row.style.setProperty('--pc', colorOf(pid));
    return row;
  });
  if (rows.length) parts.push(el('div', { className: 'tip-tracks' }, ...rows));
  tip.replaceChildren(...parts);
  tip.classList.remove('hidden');
  if (e) moveTooltip(e);
}

function moveTooltip(e: MouseEvent): void {
  const tip = $('tooltip');
  const x = Math.min(e.clientX + 14, window.innerWidth - tip.offsetWidth - 8);
  const y = Math.min(e.clientY + 14, window.innerHeight - tip.offsetHeight - 8);
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

function selectState(id: string | null): void {
  if (id && id !== selectedStateId) sfx.open();
  else if (!id && selectedStateId) sfx.close();
  selectedStateId = id;
  if (id) {
    resultsOpen = false;
    hoverState(null);
  }
  renderMapSelection();
  renderGroupsPanel();
  renderStateModal();
  renderResultsModal();
  renderEndModal();
}

function renderMapSelection(): void {
  svgEl<SVGPathElement>('select-outline').setAttribute('d', selectedStateId ? mapStates.get(selectedStateId)?.d ?? '' : '');
}

function fillFor(stateId: string): string {
  if (!view) return UNOWNED_FILL;
  const ownerId = view.owners[stateId];
  if (ownerId) return colorOf(ownerId);
  if (selectedPlayerId) {
    // One player's view: how far along they are here, in their color.
    const pts = held(stateId)[selectedPlayerId] ?? 0;
    return pts > 0 ? mix(UNOWNED_FILL, colorOf(selectedPlayerId), 0.18 + 0.62 * (pts / pointsToTake())) : UNOWNED_FILL;
  }
  if (myPending(stateId) > 0) return 'url(#hatch)';
  return leaderTint(held(stateId));
}

function renderMapFills(): void {
  if (!view) return;
  const self = me();
  svgEl('hatch-stripe').setAttribute('fill', self?.color ?? '#888');
  document.documentElement.style.setProperty('--me', self?.color ?? '#888');
  for (const [id, ms] of mapStates) {
    const fill = fillFor(id);
    ms.path.setAttribute('fill', fill);
    ms.inset?.setAttribute('fill', fill);
    ms.label?.setAttribute('class', `ev-label ${view.owners[id] ? 'light' : 'dark'}`);
  }
}

/**
 * Highlight on the map: a state group's states, or the states a player owns or has invested in.
 * Everything else is dimmed and the highlighted states are outlined.
 */
function renderGroupHighlight(): void {
  const outlineG = svgEl('map-group-outline');
  outlineG.replaceChildren();
  const g = selectedGroupId ? GROUP_BY_ID.get(selectedGroupId) : null;
  const pid = selectedPlayerId;
  for (const ms of mapStates.values()) {
    const id = ms.info.id;
    const lit = g ? ms.info.groups.includes(g.id)
      : pid ? view?.owners[id] === pid || (held(id)[pid] ?? 0) > 0 || stakedIn(id, pid)
      : true;
    for (const node of [ms.path, ms.label, ms.inset, ms.insetLine]) node?.classList.toggle('dim', !lit);
    if ((g || pid) && lit) outlineG.append(svg('path', { d: ms.d, class: 'group-outline' }));
  }
  renderPlayerBadges();
}

/** Drawn badges, kept so zooming can keep them the same size on screen. */
let badges: { g: SVGGElement; at: Pt }[] = [];
const BADGE = 13; // px, one player's chip

/**
 * With a player selected: on each state they own or have points in, a chip per player there
 * (the selected player first, then most points) showing how many points each has.
 */
function renderPlayerBadges(): void {
  const layer = svgEl('map-badges');
  layer.replaceChildren();
  badges = [];
  for (const ms of mapStates.values()) ms.label?.classList.remove('covered');
  const pid = selectedPlayerId;
  if (!view || !pid) return;
  for (const ms of mapStates.values()) {
    const id = ms.info.id;
    const pts = held(id);
    if (view.owners[id] !== pid && !((pts[pid] ?? 0) > 0) && !stakedIn(id, pid)) continue;
    // Everyone in the state: points now, or invested before and lost them (shown as 0).
    const others = [...new Set([...Object.keys(pts).filter((o) => pts[o] > 0), ...(view.stakes[id] ?? [])])]
      .filter((o) => o !== pid && !playerById(o)?.eliminated)
      .sort((a, b) => (pts[b] ?? 0) - (pts[a] ?? 0));
    const ids = [pid, ...others];
    const g = svg('g', { class: 'badge' });
    const width = ids.length * BADGE + (ids.length - 1) * 2;
    ids.forEach((o, i) => {
      const x = -width / 2 + i * (BADGE + 2);
      g.append(svg('rect', { x, y: -BADGE / 2, width: BADGE, height: BADGE, rx: 2.5, fill: colorOf(o), class: o === pid ? 'sel' : '' }));
      const t = svg('text', { x: x + BADGE / 2, y: 0.5 });
      t.textContent = String(pts[o] ?? 0);
      g.append(t);
    });
    layer.append(g);
    badges.push({ g, at: ms.anchor });
    ms.label?.classList.add('covered');
  }
  placeBadges();
}

// ===================================================================== pan & zoom

const MAP_W = 1000;
const MAP_H = 615;
const MAX_ZOOM = 8;
const MIN_ZOOM = 0.8;  // a little room to zoom out past the default view
const PAN_SLACK = 0.12; // how far (share of the map) it can be dragged past its edges
const zoom = { k: 1, x: 0, y: 0 };

/** Size factor for labels and badges: they grow a little as you zoom in, not as fast as the map. */
function labelScale(): number {
  return 1 / Math.sqrt(zoom.k);
}

function placeBadges(): void {
  const s = labelScale();
  for (const { g, at } of badges) g.setAttribute('transform', `translate(${at[0].toFixed(1)},${at[1].toFixed(1)}) scale(${s.toFixed(4)})`);
}

function applyZoom(): void {
  zoom.k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom.k));
  const clamp = (v: number, size: number) => {
    const edge = size * (1 - zoom.k); // offset that lines the far edge up with the view
    const slack = size * PAN_SLACK;
    return Math.min(Math.max(edge, 0) + slack, Math.max(Math.min(edge, 0) - slack, v));
  };
  zoom.x = clamp(zoom.x, MAP_W);
  zoom.y = clamp(zoom.y, MAP_H);
  svgEl('map-view').setAttribute('transform', `translate(${zoom.x.toFixed(2)},${zoom.y.toFixed(2)}) scale(${zoom.k.toFixed(4)})`);
  $('map').style.setProperty('--lz', labelScale().toFixed(4));
  placeBadges();
}

/** A screen point in map units (before the zoom). */
function mapPoint(clientX: number, clientY: number): Pt {
  const m = svgEl<SVGSVGElement>('map').getScreenCTM()!;
  return [(clientX - m.e) / m.a, (clientY - m.f) / m.d];
}

/** Zooms to `k`, keeping the map point `p` where it is on screen. */
function zoomAt(p: Pt, k: number): void {
  const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, k));
  const r = next / zoom.k;
  zoom.x = p[0] - (p[0] - zoom.x) * r;
  zoom.y = p[1] - (p[1] - zoom.y) * r;
  zoom.k = next;
  applyZoom();
}

function resetZoom(): void {
  Object.assign(zoom, { k: 1, x: 0, y: 0 });
  applyZoom();
}

/** Scroll wheel or pinch to zoom, drag to pan. A drag doesn't count as a click on a state. */
function initMapZoom(): void {
  const map = svgEl<SVGSVGElement>('map');

  // Zoom and pan work anywhere over the map's area, and dragging the empty space beside the map
  // (around the side panels) pans it too.
  const area = document.querySelector<HTMLElement>('.map-wrap')!;
  const panArea = $('game-body');
  const NOT_PAN = '.panel, button, input, select, a, .end-area, .groups-panel, .tooltip';
  area.addEventListener('wheel', (e) => {
    e.preventDefault();
    zoomAt(mapPoint(e.clientX, e.clientY), zoom.k * Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
  }, { passive: false });

  const pointers = new Map<number, Pt>(); // screen positions of the pointers that are down
  let downAt: Pt = [0, 0];
  let dragging = false;
  let suppressClick = false;
  const midDist = () => {
    const [a, b] = [...pointers.values()];
    return { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Pt, dist: Math.hypot(a[0] - b[0], a[1] - b[1]) };
  };

  panArea.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as Element).closest(NOT_PAN)) return;
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (pointers.size === 1) { downAt = [e.clientX, e.clientY]; dragging = false; suppressClick = false; }
  });
  window.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    if (pointers.size === 2) {
      const before = midDist();
      pointers.set(e.pointerId, [e.clientX, e.clientY]);
      const after = midDist();
      const m = map.getScreenCTM()!;
      zoom.x += (after.mid[0] - before.mid[0]) / m.a;
      zoom.y += (after.mid[1] - before.mid[1]) / m.d;
      if (before.dist > 0) zoomAt(mapPoint(after.mid[0], after.mid[1]), zoom.k * (after.dist / before.dist));
      dragging = suppressClick = true;
      return;
    }
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (!dragging && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 5) return;
    if (!dragging) { dragging = suppressClick = true; document.body.classList.add('panning'); hoverState(null); }
    const m = map.getScreenCTM()!;
    zoom.x += (e.clientX - prev[0]) / m.a;
    zoom.y += (e.clientY - prev[1]) / m.d;
    applyZoom();
  });
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (!pointers.size) {
      dragging = false;
      document.body.classList.remove('panning');
      // Only the click that ends this drag is ignored (it fires right after pointerup).
      setTimeout(() => { suppressClick = false; }, 0);
    }
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  // The click that ends a drag shouldn't open a state.
  map.addEventListener('click', (e) => { if (suppressClick) { e.stopPropagation(); suppressClick = false; } }, true);
  applyZoom();
}

function selectPlayer(id: string | null): void {
  selectedPlayerId = selectedPlayerId === id ? null : id;
  if (selectedPlayerId) { selectedGroupId = null; if (sidePanel === 'states') sidePanel = null; }
  renderGame();
}

// ===================================================================== tracks

interface TrackFill { filled: number; added?: number; pending?: number; cancelled?: number; }

/**
 * One player's row of points in a state. Solid = held, white-edged = added this turn,
 * hatched = queued this turn, red = cancelled. The line marks the group minimum.
 */
function track(id: string, color: string, fill: TrackFill, opts: { mini?: boolean; onClick?: (i: number) => void; clickableUpTo?: number } = {}): HTMLElement {
  const N = capOf(id);
  const gate = gateOf(id);
  const bar = el('div', { className: `slots${opts.mini ? ' mini' : ''}` });
  bar.style.setProperty('--n', String(N));
  bar.style.setProperty('--pc', color);
  const a = fill.filled;
  const b = a + (fill.added ?? 0);
  const c = b + (fill.pending ?? 0);
  const d = c + (fill.cancelled ?? 0);
  for (let i = 0; i < N; i++) {
    const kind = i < a ? 'filled' : i < b ? 'added' : i < c ? 'pending' : i < d ? 'cancelled' : '';
    const clickable = !!opts.onClick && i >= a && i < (opts.clickableUpTo ?? 0);
    const slot = clickable ? el('button', { type: 'button' }) : el('span');
    slot.className = ['slot', kind, clickable ? 'clickable' : '', gate < N && i === gate - 1 ? 'gate' : ''].filter(Boolean).join(' ');
    if (clickable) slot.addEventListener('click', () => opts.onClick!(i));
    bar.append(slot);
  }
  return bar;
}

function trackHead(playerId: string, tags: (Node | null)[] = []): HTMLElement {
  const head = el('div', { className: 'track-head' }, el('i'), el('span', { className: 'grow', textContent: nameOf(playerId) }), ...tags);
  head.style.setProperty('--pc', colorOf(playerId));
  return head;
}

// ===================================================================== groups side panel

function selectGroup(id: string | null, keep = false): void {
  selectedGroupId = !keep && selectedGroupId === id ? null : id;
  if (selectedGroupId) { sidePanel = 'states'; selectedPlayerId = null; }
  renderGame();
}

function setSidePanel(panel: 'states' | 'national' | null): void {
  sidePanel = panel;
  if (panel !== 'states') selectedGroupId = null;
  if (panel === 'states') selectedPlayerId = null;
  renderGame();
}

/** A bar of players' shares, biggest first, with a line at the share needed to own the group. */
function shareBar(parts: { color: string; pct: number }[], threshold: number): HTMLElement {
  const bar = el('div', { className: 'share-bar' });
  for (const { color, pct } of parts) {
    if (pct <= 0) continue;
    const seg = el('span');
    seg.style.width = `${pct}%`;
    seg.style.setProperty('--pc', color);
    bar.append(seg);
  }
  const line = el('i', { className: 'threshold' });
  line.style.left = `${threshold}%`;
  bar.append(line);
  return bar;
}

/** One thin bar per player with points (most first), with a line at the returns minimum. */
function laneBars(id: string): HTMLElement {
  const N = capOf(id);
  const rows = Object.entries(held(id)).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const wrap = el('div', { className: 'lanes' });
  for (const [pid, n] of rows.length ? rows : [['', 0] as [string, number]]) {
    const fill = el('span');
    fill.style.width = `${(100 * n) / N}%`;
    fill.style.setProperty('--pc', pid ? colorOf(pid) : 'transparent');
    wrap.append(el('div', { className: 'lane' }, fill));
  }
  const line = el('i', { className: 'threshold' });
  line.style.left = `${(100 * gateOf(id)) / N}%`;
  wrap.append(line);
  return wrap;
}

/** A row in a groups panel: name and income on top, a bar below, and the owner's color down the right edge. */
function groupRow(id: string, name: string, color: string, base: number, owner: string | null, active: boolean, body: Node[]): HTMLButtonElement {
  // What it would pay you: the base amount after your candidate's bonus or penalty.
  const pct = myModifier(id);
  const income = withModifier(base, pct);
  const btn = el('button', { className: `group-row${active ? ' active' : ''}` },
    el('div', { className: 'group-main' },
      el('div', { className: 'group-top' },
        iconFor(id),
        el('span', { className: 'gname', textContent: name }),
        pct ? el('span', { className: `gmod ${pct > 0 ? 'plus' : 'minus'}`, textContent: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}%` }) : null,
        el('span', { className: 'gbonus', textContent: `+${money(income)}/turn` }),
      ),
      ...body,
    ),
    el('span', { className: 'owner-col', title: owner ? `Owned by ${nameOf(owner, true)}` : '' }),
  );
  btn.style.setProperty('--gc', color);
  if (owner) btn.style.setProperty('--oc', colorOf(owner));
  return btn;
}

function renderGroupsPanel(): void {
  $('game-body').classList.toggle('groups-open', !!sidePanel);
  $('groups-panel').classList.toggle('hidden', !sidePanel);
  $('btn-groups').setAttribute('aria-expanded', String(sidePanel === 'states'));
  $('btn-national').setAttribute('aria-expanded', String(sidePanel === 'national'));
  if (!sidePanel || !view) return;
  $('side-title').textContent = sidePanel === 'states' ? 'State groups' : 'National groups';
  $('btn-groups-close').setAttribute('aria-label', `Close ${$('side-title').textContent!.toLowerCase()}`);

  if (sidePanel === 'national') {
    $('group-list').replaceChildren(...NATIONAL.map((g) => {
      const btn = groupRow(g.id, g.name, g.color, g.returns, earnerOf(g.id), g.id === selectedStateId, [laneBars(g.id)]);
      btn.addEventListener('click', () => selectState(g.id));
      return el('li', {}, btn);
    }));
    return;
  }

  const need = view.groupControlPercent;
  $('group-list').replaceChildren(...GROUPS.map((g) => {
    const ctl = controlOf(g.id);
    const pctOf = (pid: string) => (ctl.total ? (100 * (ctl.byPlayer[pid] ?? 0)) / ctl.total : 0);
    const ranked = [...view!.players].sort((a, b) => pctOf(b.id) - pctOf(a.id)); // biggest share first
    const active = g.id === selectedGroupId;
    const body: Node[] = [shareBar(ranked.map((p) => ({ color: p.color, pct: pctOf(p.id) })), need)];
    if (active) {
      const detail = el('div', { className: 'group-detail' });
      for (const p of ranked) {
        const name = el('span', { className: 'dname', textContent: nameOf(p.id) });
        name.style.color = p.color;
        detail.append(name, shareBar([{ color: p.color, pct: pctOf(p.id) }], need), el('span', { className: 'dpct', textContent: `${Math.round(pctOf(p.id))}%` }));
      }
      body.push(detail);
    }
    const btn = groupRow(g.id, g.name, g.color, g.bonus, ctl.owner, active, body);
    btn.addEventListener('click', () => selectGroup(g.id));
    return el('li', {}, btn);
  }));
}

// ===================================================================== game

function initGame(): void {
  $('btn-end-turn').addEventListener('click', async () => {
    if (!view) return;
    if (view.phase === 'ended') {
      endModalDismissed = false;
      resultsOpen = false;
      renderResultsModal();
      renderEndModal();
      return;
    }
    const btn = $<HTMLButtonElement>('btn-end-turn');
    btn.disabled = true;
    btn.textContent = 'Saving…';
    await flushDrafts(); // make sure every change is on the server first
    const res = await call('endTurn');
    if (!res.ok) toast(res.error ?? 'Could not end turn', 'bad');
    renderGame();
  });
  $('btn-view-map').addEventListener('click', () => {
    endModalDismissed = true;
    $('modal-end').classList.add('hidden');
  });
  $('btn-back-menu').addEventListener('click', leaveGame);
  $('btn-groups').addEventListener('click', () => setSidePanel(sidePanel === 'states' ? null : 'states'));
  $('btn-national').addEventListener('click', () => setSidePanel(sidePanel === 'national' ? null : 'national'));
  $('btn-groups-close').addEventListener('click', () => setSidePanel(null));
  $('btn-results').addEventListener('click', () => (resultsOpen ? closeResults() : openResults()));
  $('btn-bonuses').addEventListener('click', () => (bonusesOpen ? closeBonuses() : openBonuses()));
  $('modal-bonuses').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeBonuses(); });
  initMapZoom();
  // Sound can only start after a click; keep the audio unlocked.
  document.addEventListener('pointerdown', () => { if (volume > 0) audio(); }, true);

  // Windows close with their ✕, by clicking the dimmed background, or with Escape.
  for (const btn of document.querySelectorAll<HTMLElement>('[data-close]')) {
    const which = btn.dataset.close;
    btn.addEventListener('click', () => (which === 'results' ? closeResults() : which === 'ballot' ? closeBallot() : which === 'bonuses' ? closeBonuses() : which === 'options' ? closeOptions() : selectState(null)));
  }
  $('modal-state').addEventListener('click', (e) => { if (e.target === e.currentTarget) selectState(null); });
  $('modal-results').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeResults(); });
  $('modal-ballot').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeBallot(); });
  document.addEventListener('keydown', (e) => {
    // Escape closes whatever is open, top first; with nothing open it opens the options menu.
    if (e.key === 'Escape') {
      if (optionsOpen) closeOptions();
      else if (!closeTopmost()) openOptions();
      return;
    }
    if (!view || view.phase === 'lobby' || optionsOpen) return;
    if (ballotOpen) return;
    else if (resultsOpen && e.key === 'ArrowRight') stepResults(1);
    else if (resultsOpen && e.key === 'ArrowLeft') stepResults(-1);
  });

  setInterval(() => {
    renderTimer();
    // Last-moment safety: push any unsent change before the timer runs out.
    if (drafts.size && view?.phase === 'playing' && turnDeadline - Date.now() < 1500) flushDrafts();
  }, 250);
}

/** Closes the topmost open window / selection in the game. False if there was nothing to close. */
function closeTopmost(): boolean {
  if (!view || view.phase === 'lobby') return false;
  if (ballotOpen) closeBallot();
  else if (bonusesOpen) closeBonuses();
  else if (resultsOpen) closeResults();
  else if (selectedStateId) selectState(null);
  else if (selectedPlayerId) selectPlayer(null);
  else if (selectedGroupId) selectGroup(null);
  else if (sidePanel) setSidePanel(null);
  else return false;
  return true;
}

// ===================================================================== options menu

let optionsOpen = false;

function openOptions(): void {
  sfx.open();
  optionsOpen = true;
  $<HTMLInputElement>('opt-sound').value = String(volume);
  renderVolume();
  for (const sel of document.querySelectorAll<HTMLSelectElement>('.theme-select')) sel.value = themeChoice();
  hoverState(null);
  $('modal-options').classList.remove('hidden');
}

function renderVolume(): void {
  $('opt-sound-value').textContent = volume ? `${volume}%` : 'Off';
  $('opt-sound').style.setProperty('--fill', `${volume}%`);
}

function closeOptions(): void {
  if (optionsOpen) sfx.close();
  optionsOpen = false;
  $('modal-options').classList.add('hidden');
}

/** Hover tips that show at once (native title tooltips wait about a second): any element with data-tip. */
function initQuickTips(): void {
  const tip = el('div', { className: 'quick-tip hidden' });
  document.body.append(tip);
  let current: Element | null = null;
  document.addEventListener('mouseover', (e) => {
    const target = (e.target as Element).closest?.('[data-tip]') ?? null;
    if (target === current) return;
    current = target;
    if (!target) { tip.classList.add('hidden'); return; }
    tip.textContent = (target as HTMLElement | SVGElement).dataset.tip ?? '';
    tip.classList.remove('hidden');
    const r = target.getBoundingClientRect();
    const x = Math.min(Math.max(r.left + r.width / 2 - tip.offsetWidth / 2, 6), window.innerWidth - tip.offsetWidth - 6);
    const above = r.top - tip.offsetHeight - 6;
    tip.style.left = `${x}px`;
    tip.style.top = `${above >= 4 ? above : r.bottom + 6}px`;
  });
  // Hide when the hovered element goes away (a window closing under the pointer).
  document.addEventListener('pointerdown', () => { current = null; tip.classList.add('hidden'); }, true);
}

function initOptions(): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>('.btn-options')) b.addEventListener('click', openOptions);
  $('modal-options').addEventListener('click', (e) => { if (e.target === e.currentTarget) closeOptions(); });
  const slider = $<HTMLInputElement>('opt-sound');
  slider.addEventListener('input', () => {
    volume = Number(slider.value);
    localStorage.setItem(VOLUME_KEY, String(volume));
    renderVolume();
  });
  slider.addEventListener('change', () => sfx.add()); // a sample at the new volume once you let go
}

function renderGame(): void {
  if (!view) return;
  const self = me();
  const playing = view.phase === 'playing';
  const plan = spendPlan();

  // Top bar
  $('bar-turn').replaceChildren(view.maxTurns > 0 ? `${view.turn} / ${view.maxTurns}` : String(view.turn));
  if (playing && view.ballotTurn === view.turn) $('bar-turn').append(el('span', { className: 'ballot-tag', textContent: 'Ballot' }));
  $<HTMLButtonElement>('btn-results').disabled = !view.lastResult;
  const endBtn = $<HTMLButtonElement>('btn-end-turn');
  if (!playing) {
    endBtn.textContent = 'Final standings';
    endBtn.disabled = false;
    endBtn.classList.remove('btn-done');
  } else if (self?.eliminated) {
    endBtn.textContent = 'Spectating';
    endBtn.disabled = true;
    endBtn.classList.add('btn-done');
  } else if (self?.doneThisTurn) {
    endBtn.textContent = 'Waiting for others…';
    endBtn.disabled = true;
    endBtn.classList.add('btn-done');
  } else if (endBtn.textContent !== 'Saving…') {
    endBtn.textContent = 'End turn';
    endBtn.disabled = false;
    endBtn.classList.remove('btn-done');
  }
  renderTimer();

  // EV share bar
  const totalEV = sum(STATES.map((s) => s.electoralVotes));
  $('ev-bar').replaceChildren(...view.players.filter((p) => p.electoralVotes > 0).map((p) => {
    const d = el('div', { title: `${p.name}: ${p.electoralVotes} EV` });
    d.style.width = `${(100 * p.electoralVotes) / totalEV}%`;
    d.style.background = p.color;
    return d;
  }));

  // Players
  $('game-player-list').replaceChildren(...[...view.players]
    .sort((a, b) => Number(a.eliminated) - Number(b.eliminated) || b.electoralVotes - a.electoralVotes)
    .map((p) => {
      const cand = p.candidateId ? CAND_BY_ID.get(p.candidateId) : null;
      const funds = sum(Object.values(p.groupFunds));
      let status: HTMLElement;
      if (view!.phase === 'ended' && view!.winners.includes(p.id)) status = el('span', { className: 'status winner', textContent: 'Winner' });
      else if (p.eliminated) status = el('span', { className: 'status out', textContent: p.left ? 'Left' : 'Out' });
      else if (view!.phase === 'ended') status = el('span');
      else if (!p.connected) status = el('span', { className: 'status offline', textContent: 'Offline' });
      else if (p.doneThisTurn) status = el('span', { className: 'status done', textContent: '✓ Done' });
      else status = el('span', { className: 'status thinking', textContent: 'Thinking' });
      const li = el('li', { className: [p.id === view!.you ? 'me' : '', p.id === selectedPlayerId ? 'picked' : '', p.eliminated ? 'out' : ''].join(' '), title: 'Show on the map' },
        el('div', { className: 'pev' }, el('b', { textContent: String(p.electoralVotes) }), el('span', { textContent: 'Electoral votes' })),
        el('div', { className: 'pname', textContent: p.name + (p.id === view!.you ? ' (you)' : '') }),
        status,
        el('div', { className: 'pcand', textContent: cand?.name ?? '' }),
        el('div', { className: 'pstats' },
          el('span', { title: funds ? `${money(p.money)} general + ${money(funds)} group funds` : 'General cash' }, el('b', { textContent: money(p.money + funds) })),
        ),
      );
      li.style.setProperty('--pc', p.color);
      li.addEventListener('click', () => selectPlayer(p.id));
      return li;
    }));

  renderFunds(plan);

  // This turn's investments
  const pl = $('pending-list');
  const pending = allPending();
  $('pending-total').textContent = pending.length ? `· ${money(pendingCost())}` : '';
  $('pending-panel').classList.toggle('hidden', !pending.length);
  {
    pl.replaceChildren(...pending.map(([id, n]) => {
      const name = el('span', { textContent: `${targetName(id)} · ${money(n * priceOf(id))}` });
      name.addEventListener('click', () => selectState(id));
      const rm = el('button', { className: 'btn btn-small btn-danger', textContent: 'Remove', disabled: !!self?.doneThisTurn });
      rm.addEventListener('click', () => changeInvestment(id, 0));
      return el('li', {}, name, rm);
    }));
  }

  renderMapFills();
  renderMapSelection();
  renderGroupHighlight();
  renderGroupsPanel();
  renderStateModal();
  renderResultsModal();
  renderBallotModal();
  renderEndModal();
}

/** Where your money is: general cash and each state group fund (after this turn's investments). */
function renderFunds(plan: SpendPlan): void {
  const self = me();
  if (!view || !self) return;
  const fund = (name: string, color: string, left: number, groupId?: string): HTMLElement => {
    const kids = [el('span', { className: 'fname' }, groupId ? iconFor(groupId) : null, name), el('span', { className: 'famt', textContent: money(left) })];
    // A group fund opens its state group, showing the states it can be spent in.
    const row = groupId
      ? el('button', { className: `fund clickable${selectedGroupId === groupId ? ' active' : ''}`, title: 'Show these states on the map' }, ...kids)
      : el('div', { className: 'fund' }, ...kids);
    if (groupId) row.addEventListener('click', () => selectGroup(groupId, selectedGroupId !== groupId));
    row.style.setProperty('--fc', color);
    return row;
  };
  const rows: HTMLElement[] = [fund('General cash', 'var(--ok)', self.money - plan.general)];
  for (const g of GROUPS) {
    const balance = self.groupFunds[g.id] ?? 0;
    if (balance > 0) rows.push(fund(`${g.name} fund`, g.color, balance - (plan.groups[g.id] ?? 0), g.id));
  }
  $('funds').replaceChildren(...rows);
}

function renderTimer(): void {
  if (!view || view.phase !== 'playing') {
    if (view) $('bar-timer').textContent = '—';
    return;
  }
  const s = Math.ceil(Math.max(0, turnDeadline - Date.now()) / 1000);
  const t = $('bar-timer');
  t.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const warnAt = Math.max(view.timerWarningSeconds, view.timerTickSeconds);
  t.classList.toggle('warn', s <= warnAt);
  if (s <= warnAt) timerWarning(s);
}

// ===================================================================== state window

/** A picture for a state (its outline) or a national group (a square in its color). */
function targetPicture(id: string, fill: string): Element {
  if (mapStates.has(id)) return outlineSvg(id, fill);
  const icon = iconFor(id);
  icon.classList.add('nat-icon');
  return icon;
}

function renderStateModal(): void {
  const modal = $('modal-state');
  if (!view || !selectedStateId || view.phase === 'lobby') {
    modal.classList.add('hidden');
    return;
  }
  const id = selectedStateId;
  const s = STATE_BY_ID.get(id);
  const nat = NATIONAL_BY_ID.get(id);
  const ownerId = view.owners[id];
  const self = me();
  const mine = held(id)[view.you] ?? 0;
  const pend = myPending(id);
  const price = priceOf(id);
  const canAct = view.phase === 'playing' && !ownerId && !self?.doneThisTurn && !self?.eliminated;
  const ruleMax = maxNewPoints(mine, { pointsToTake: capOf(id), firstInvestmentMax: view.firstInvestmentMax }, stakedIn(id, view.you));
  const cap = canAct ? affordablePoints(id, ruleMax) : 0; // most points you can add here this turn
  const lead = ownerId ? null : leaderOf(id);
  const parts: Node[] = [];

  const sub = s
    ? `${s.electoralVotes} electoral votes · ${money(price)} per point`
    : `${money(price)} per point · +${money(withModifier(nat?.returns ?? 0, myModifier(id)))}/turn`;
  parts.push(el('div', { className: 'state-head' },
    targetPicture(id, ownerId ? colorOf(ownerId) : leaderTint(held(id))),
    el('div', {},
      el('div', { className: 'state-title', textContent: targetName(id) }),
      el('div', { className: 'state-sub', textContent: sub }),
    ),
  ));

  const groups = el('div', { className: 'groups' });
  for (const gid of s?.groups ?? []) {
    const g = GROUP_BY_ID.get(gid);
    const chip = el('button', { className: 'group-chip' }, iconFor(gid));
    chip.setAttribute('aria-label', g?.name ?? gid);
    chip.addEventListener('click', () => { selectState(null); selectGroup(gid, true); });
    groups.append(chip);
  }
  if (groups.childElementCount) parts.push(groups);

  if (ownerId) {
    const banner = el('div', { className: 'banner', textContent: `${nat ? 'Locked' : 'Taken'} by ${nameOf(ownerId, true)}` });
    banner.style.setProperty('--pc', colorOf(ownerId));
    parts.push(banner);
  }

  // Tracks: yours on top, then everyone else's, all the same size.
  const rows = investors(id, !!self && (!ownerId || mine > 0));
  if (rows.length) {
    const list = el('div', { className: 'track-list' });
    for (const { id: pid, points } of rows) {
      const isMe = pid === view.you;
      const bar = track(id, colorOf(pid), { filled: points, pending: isMe ? pend : 0 }, isMe && canAct ? {
        clickableUpTo: mine + cap,
        // Click the last of your new points again to drop it.
        onClick: (i) => { const want = i - mine + 1; changeInvestment(id, want === pend ? want - 1 : want); },
      } : {});
      list.append(el('div', {}, trackHead(pid, [lead?.id === pid ? el('span', { className: 'lead', textContent: 'Leading' }) : null]), bar));
    }
    parts.push(list);
  }

  if (canAct) {
    // At a limit the buttons look disabled but still answer a click, with the "can't" sound.
    const minus = el('button', { className: `btn${pend <= 0 ? ' is-disabled' : ''}`, textContent: '−', title: 'Remove a point' });
    minus.setAttribute('aria-disabled', String(pend <= 0));
    minus.addEventListener('click', () => (pend <= 0 ? sfx.deny() : changeInvestment(id, pend - 1)));
    const plus = el('button', { className: `btn${pend >= cap ? ' is-disabled' : ''}`, textContent: '+', title: 'Add a point' });
    plus.setAttribute('aria-disabled', String(pend >= cap));
    plus.addEventListener('click', () => (pend >= cap ? sfx.deny() : changeInvestment(id, pend + 1)));
    const label = el('div', { className: 'stepper-label', textContent: money(pend * price) });
    const actions = el('div', { className: 'state-actions' }, el('div', { className: 'stepper' }, minus, label, plus));
    if (cap === 0 && ruleMax > 0) actions.append(el('p', { className: 'state-note', textContent: 'Not enough money for a point here.' }));
    parts.push(actions);
  } else if (!ownerId && view.phase === 'playing' && self?.doneThisTurn) {
    parts.push(el('p', { className: 'state-note', textContent: 'You already ended your turn.' }));
  }

  $('state-body').replaceChildren(...parts);
  modal.classList.remove('hidden');
}

// ===================================================================== results window

function openResults(): void {
  if (!view?.lastResult) return;
  sfx.open();
  resultsOpen = true;
  resultsIndex = 0;
  selectedStateId = null;
  hoverState(null);
  renderMapSelection();
  renderStateModal();
  renderResultsModal();
  renderEndModal();
}

function closeResults(): void {
  if (resultsOpen) sfx.close();
  resultsOpen = false;
  renderResultsModal();
  renderEndModal();
}

function stepResults(by: number): void {
  const count = view?.lastResult ? orderedChanges(view.lastResult).length + 1 : 0; // +1 for the overview
  const next = resultsIndex + by;
  if (next >= count) { closeResults(); return; }
  resultsIndex = Math.max(0, next);
  renderResultsModal();
}

/** States you were part of first, then the rest, biggest first. */
function orderedChanges(r: TurnResult): StateChange[] {
  const you = view?.you;
  const mine = (c: StateChange) => c.takenBy === you || c.players.some((p) => p.playerId === you && (p.added > 0 || p.cancelled > 0));
  const ev = (c: StateChange) => STATE_BY_ID.get(c.targetId)?.electoralVotes ?? 0;
  return [...r.changes].sort((a, b) => Number(mine(b)) - Number(mine(a)) || ev(b) - ev(a));
}

/** First results page: what each player gained and lost this turn. */
function resultsOverview(r: TurnResult): Node[] {
  const parts: Node[] = [];
  if (r.ballot) {
    const b = r.ballot;
    const text = b.kind === 'announced' ? 'A ballot is held at the end of next turn.'
      : b.winner ? `${nameOf(b.winner)} won the ballot with ${b.votes[b.winner]} electoral votes.`
      : b.eliminated ? `${nameOf(b.eliminated)} ${b.eliminated === view!.you ? 'were' : 'was'} knocked out in the ballot.`
      : 'Ballot: tie for fewest votes, nobody was knocked out.';
    const open = el('button', { className: 'btn btn-small', textContent: 'View ballot' });
    open.addEventListener('click', () => { ballotOpen = true; renderBallotModal(); renderEndModal(); });
    parts.push(el('div', { className: 'banner ballot-line' }, el('span', { className: 'grow', textContent: text }), open));
  }

  const players = view!.players
    .filter((p) => !p.eliminated || r.ballot?.eliminated === p.id || r.changes.some((c) => c.players.some((x) => x.playerId === p.id)))
    .sort((a, b) => Number(b.id === view!.you) - Number(a.id === view!.you));
  const line = (label: string, value: Node | string, cls = '') =>
    el('div', { className: `ov-line ${cls}` }, el('span', { className: 'ov-label', textContent: label }), typeof value === 'string' ? el('b', { textContent: value }) : value);
  const cards = players.map((p) => {
    let spent = 0, lost = 0;
    for (const c of r.changes) {
      const x = c.players.find((y) => y.playerId === p.id);
      if (x) { spent += x.added * priceOf(c.targetId); lost += x.lost; }
    }
    // Electoral votes come from states taken or led, so they move whenever a lead changes hands.
    const ev = r.ev?.[p.id] ?? { before: 0, after: 0 };
    const delta = ev.after - ev.before;
    const evValue = el('span', { className: 'ov-ev' },
      el('b', { textContent: String(ev.after) }),
      delta ? el('span', { className: `ov-delta ${delta > 0 ? 'good' : 'bad'}`, textContent: delta > 0 ? `+${delta}` : `−${-delta}` }) : null);

    // What they're paid for the coming turn: general cash, then national groups, then state groups.
    const inc = r.income[p.id];
    const items: { name: string; id: string | null; amount: number }[] = [];
    if (inc) {
      items.push({ name: 'General cash', id: null, amount: inc.general });
      for (const g of NATIONAL) if (inc.national?.[g.id]) items.push({ name: g.name, id: g.id, amount: inc.national[g.id] });
      for (const g of GROUPS) if (inc.groups[g.id]) items.push({ name: g.name, id: g.id, amount: inc.groups[g.id] });
    }
    const list = el('ul', { className: 'ov-items' }, ...items.map((it) =>
      el('li', {}, it.id ? iconFor(it.id) : el('i'), el('span', { className: 'grow', textContent: it.name }), el('b', { textContent: money(it.amount) }))));

    const head = el('div', { className: 'ov-head' }, el('i'), el('span', { textContent: nameOf(p.id) }));
    const card = el('div', { className: 'ov-card' },
      head,
      line('EV', evValue),
      line('Invested', spent ? money(spent) : '—', spent ? '' : 'zero'),
      line('Conflicts', lost ? `−${money(lost)}` : '—', lost ? 'bad' : 'zero'),
      line('Income', money(sum(items.map((it) => it.amount))), 'good'),
      el('div', { className: 'ov-label ov-items-title', textContent: 'Itemized bonuses' }),
      list,
    );
    card.style.setProperty('--pc', p.color);
    return card;
  });
  const grid = el('div', { className: 'ov-grid' }, ...cards);
  // A mouse wheel scrolls the row of cards sideways (unless it's over an itemized list that can scroll).
  grid.addEventListener('wheel', (e) => {
    if (grid.scrollWidth <= grid.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    const list = (e.target as HTMLElement).closest('.ov-items');
    if (list && list.scrollHeight > list.clientHeight) return;
    e.preventDefault();
    grid.scrollLeft += e.deltaY;
  }, { passive: false });
  parts.push(grid);
  return parts;
}

function renderResultsModal(): void {
  const modal = $('modal-results');
  const r = view?.lastResult;
  if (!view || !resultsOpen || !r) {
    modal.classList.add('hidden');
    return;
  }
  const changes = orderedChanges(r);
  const pages = changes.length + 1;
  resultsIndex = Math.min(resultsIndex, pages - 1);
  const parts: Node[] = [el('div', { className: 'results-head' },
    el('h2', { textContent: `Turn ${r.turn} results` }),
    pages > 1 ? el('span', { className: 'count', textContent: `${resultsIndex + 1} of ${pages}` }) : null,
  )];

  let nav: HTMLElement | null = null;
  if (pages > 1) {
    const prev = el('button', { className: 'btn', textContent: '‹ Previous', disabled: resultsIndex === 0 });
    prev.addEventListener('click', () => stepResults(-1));
    const last = resultsIndex >= pages - 1;
    const next = el('button', { className: `btn${last ? ' btn-primary' : ''}`, textContent: last ? 'Done' : 'Next ›' });
    next.addEventListener('click', () => stepResults(1));
    nav = el('div', { className: 'results-nav' }, prev, el('span', { className: 'grow' }), next);
  }

  // Fixed-size window, as tall as its tallest page: the page scrolls in the middle if the screen is
  // too short, and the buttons stay put from page to page.
  const scroll = el('div', { className: 'results-scroll' }, ...resultsBody(r, changes, resultsIndex));
  parts.push(scroll);
  if (nav) parts.push(nav);
  $('results-body').replaceChildren(...parts);
  modal.classList.remove('hidden');
  scroll.style.height = `${resultsHeight(r, changes, scroll)}px`;
}

/** The middle of one results page: the overview (page 0) or one state's changes. */
function resultsBody(r: TurnResult, changes: StateChange[], index: number): Node[] {
  const body: Node[] = [];
  if (index === 0) {
    body.push(...resultsOverview(r));
  } else {
    const c = changes[index - 1];
    const id = c.targetId;
    const s = STATE_BY_ID.get(id);
    const name = targetName(id);
    const after = Object.fromEntries(c.players.map((p) => [p.playerId, p.before + p.added]));
    const stage = el('div', { className: `results-stage${c.clashes.length ? ' conflict' : ''}`, title: 'Click for the next one' });
    stage.append(
      targetPicture(id, c.takenBy ? colorOf(c.takenBy) : leaderTint(after)),
      el('div', { className: 'results-title' }, el('b', { textContent: name }), el('span', { textContent: s ? `${s.electoralVotes} electoral votes` : 'National group' })),
    );
    if (c.takenBy) {
      const banner = el('div', { className: 'banner', textContent: `${nameOf(c.takenBy)} ${s ? 'took' : 'locked'} ${name}!` });
      banner.style.setProperty('--pc', colorOf(c.takenBy));
      stage.append(banner);
    }
    const players = [...c.players].sort((a, b) =>
      Number(b.playerId === view!.you) - Number(a.playerId === view!.you) || (b.before + b.added) - (a.before + a.added));
    const list = el('div', { className: 'track-list' });
    const lead = c.takenBy ? null : stateLeader(after);
    for (const p of players) {
      const lostTag = p.cancelled ? el('span', { className: 'lost-tag', textContent: p.lost ? `−${money(p.lost)}` : 'Refunded' }) : null;
      list.append(el('div', {},
        trackHead(p.playerId, [lead?.id === p.playerId ? el('span', { className: 'lead', textContent: 'Leading' }) : null, lostTag]),
        track(id, colorOf(p.playerId), { filled: p.before, added: p.added, cancelled: p.cancelled }),
      ));
    }
    stage.append(list);
    stage.addEventListener('click', () => stepResults(1));
    body.push(stage);
  }

  return body;
}

let resultsSized = { key: '', height: 0 };

/** Height of the tallest results page at the window's current width (measured once per turn). */
function resultsHeight(r: TurnResult, changes: StateChange[], scroll: HTMLElement): number {
  const key = `${r.turn}:${changes.length}:${scroll.clientWidth}`;
  if (resultsSized.key === key) return resultsSized.height;
  const probe = el('div', { className: 'results-scroll' });
  probe.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;width:${scroll.clientWidth}px;height:auto;overflow:visible`;
  scroll.parentElement!.append(probe);
  let height = 0;
  for (let i = 0; i <= changes.length; i++) {
    probe.replaceChildren(...resultsBody(r, changes, i));
    height = Math.max(height, probe.scrollHeight);
  }
  probe.remove();
  resultsSized = { key, height };
  return height;
}

// ===================================================================== ballot window

function closeBallot(): void {
  if (ballotOpen) sfx.close();
  ballotOpen = false;
  renderBallotModal();
  renderEndModal();
}

/** Every player's claimed electoral votes, fewest first, with a line at the votes that win outright. */
function ballotChart(b: Ballot): HTMLElement {
  const win = view?.ballotWinVotes ?? 270;
  const total = sum(STATES.map((s) => s.electoralVotes));
  const scale = Math.max(total, ...Object.values(b.votes));
  const chart = el('div', { className: 'ballot-chart' });
  const order = b.order?.length ? b.order : Object.keys(b.votes).sort((x, y) => b.votes[x] - b.votes[y]);
  for (const pid of order) {
    const votes = b.votes[pid] ?? 0;
    const bar = el('div', { className: 'ballot-bar' }, el('span'));
    (bar.firstChild as HTMLElement).style.width = `${(100 * votes) / scale}%`;
    const line = el('i', { className: 'threshold' });
    line.style.left = `${(100 * win) / scale}%`;
    bar.append(line);
    const row = el('div', { className: `ballot-row${pid === b.eliminated ? ' out' : ''}${pid === b.winner ? ' won' : ''}` },
      el('span', { className: 'bname', textContent: nameOf(pid) }), bar, el('b', { className: 'bvotes', textContent: String(votes) }));
    row.style.setProperty('--pc', colorOf(pid));
    chart.append(row);
  }
  return chart;
}

function renderBallotModal(): void {
  const modal = $('modal-ballot');
  const b = view?.lastResult?.ballot;
  if (!view || !ballotOpen || !b) {
    modal.classList.add('hidden');
    return;
  }
  const win = view.ballotWinVotes;
  const parts: Node[] = [];
  if (b.kind === 'announced') {
    parts.push(
      el('h2', { textContent: 'Ballot next turn' }),
      el('p', { className: 'ballot-sub', textContent: `When next turn ends, the fewest electoral votes is knocked out. ${win} wins outright.` }),
    );
  } else {
    parts.push(el('h2', { textContent: 'Ballot results' }));
    let text: string;
    let color = '';
    if (b.winner) { text = `${nameOf(b.winner)} ${b.winner === view.you ? 'win' : 'wins'} with ${b.votes[b.winner]} electoral votes!`; color = colorOf(b.winner); }
    else if (b.eliminated) { text = `${nameOf(b.eliminated)} ${b.eliminated === view.you ? 'are' : 'is'} knocked out.`; color = colorOf(b.eliminated); }
    else text = 'Tie for fewest votes: nobody is knocked out.';
    const banner = el('div', { className: 'banner', textContent: text });
    if (color) banner.style.setProperty('--pc', color);
    parts.push(banner);
  }
  parts.push(ballotChart(b));
  if (b.decidedBy && b.order.length > 1) {
    const what: Record<string, string> = {
      lockedVotes: 'locked electoral votes', states: 'states claimed', points: 'total investments', cash: 'cash', random: 'a random draw',
    };
    const [last, next] = b.order;
    parts.push(el('p', { className: 'ballot-sub', textContent: `${nameOf(last)} and ${nameOf(next, true)} tie on electoral votes. Last place goes by ${what[b.decidedBy] ?? b.decidedBy}.` }));
  }
  const ok = el('button', { className: 'btn btn-primary', textContent: 'Continue' });
  ok.addEventListener('click', closeBallot);
  parts.push(el('div', { className: 'modal-actions' }, ok));
  $('ballot-body').replaceChildren(...parts);
  modal.classList.remove('hidden');
}

// ===================================================================== end of game

function renderEndModal(): void {
  const modal = $('modal-end');
  if (!view || view.phase !== 'ended' || endModalDismissed || resultsOpen || ballotOpen) {
    modal.classList.add('hidden');
    return;
  }
  const winners = view.winners.map((id) => playerById(id)!).filter(Boolean);
  const iWon = view.winners.includes(view.you);
  $('end-title').textContent = winners.length > 1
    ? `It's a tie! ${winners.map((w) => w.name).join(' & ')}`
    : iWon ? 'You win the presidency!' : `${winners[0]?.name ?? 'Nobody'} wins!`;
  const ballotWin = view.lastResult?.ballot?.winner;
  $('end-subtitle').textContent = ballotWin ? `${view.ballotWinVotes} electoral votes reached in the ballot after ${view.turn} turns.`
    : view.players.filter((p) => !p.eliminated).length <= 1 ? `Last candidate standing after ${view.turn} turns.`
    : `The turn limit (${view.maxTurns}) was reached.`;
  $('end-standings').replaceChildren(...[...view.players]
    .sort((a, b) => b.electoralVotes - a.electoralVotes)
    .map((p) => {
      const cand = p.candidateId ? CAND_BY_ID.get(p.candidateId) : null;
      const li = el('li', { className: view!.winners.includes(p.id) ? 'winner' : '' },
        el('div', { className: 'grow' },
          el('b', { textContent: p.name }),
          el('div', { className: 'muted small', textContent: `${cand?.name ?? ''} · ${plural(p.stateCount, 'state')} · ${money(p.money + sum(Object.values(p.groupFunds)))} left` }),
        ),
        el('div', { className: 'ev', textContent: `${p.electoralVotes} EV` }),
      );
      li.style.setProperty('--pc', p.color);
      return li;
    }));
  modal.classList.remove('hidden');
}

// ===================================================================== session

function leaveGame(): void {
  socket.emit('leaveGame');
  saveSession(null);
  clearDrafts();
  view = null;
  selectedStateId = null;
  selectedGroupId = null;
  selectedPlayerId = null;
  sidePanel = null;
  resultsOpen = false;
  ballotOpen = false;
  closeBonuses();
  resetZoom();
  lastResultTurn = 0;
  endModalDismissed = false;
  render();
}

async function tryResume(): Promise<void> {
  const s = loadSession();
  if (!s) return;
  const res = await call('resume', s);
  if (!res.ok) {
    saveSession(null);
    view = null;
    render();
    toast(res.error ?? 'Could not rejoin game', 'bad');
  }
}

socket.on('gameState', (v) => {
  const prev = view;
  view = v;
  toneAll(v.players);
  saveSession({ code: v.code, playerId: v.you });
  turnDeadline = Date.now() + v.turnRemainingMs;
  if (prev && prev.turn !== v.turn) clearDrafts(); // a new turn starts empty
  const r = v.lastResult;
  if (r && r.turn > lastResultTurn) {
    lastResultTurn = r.turn;
    // A turn just ended: pop up what happened. (Not when rejoining a game already under way.)
    if (prev && prev.phase !== 'lobby') {
      resultsOpen = true;
      resultsIndex = 0;
      ballotOpen = !!r.ballot; // shown in front of the results
      selectedStateId = null;
      hoverState(null);
    }
  }
  render();
});

socket.on('kicked', (reason) => {
  saveSession(null);
  clearDrafts();
  view = null;
  render();
  toast(reason, 'bad', 8000);
});

socket.on('connect', () => { tryResume(); });

// ===================================================================== boot

async function boot(): Promise<void> {
  initHome();
  initLobby();
  initGame();
  initOptions();
  initQuickTips();
  const data = await (await fetch('/api/static')).json() as { states: StateInfo[]; groups: StateGroup[]; national: NationalGroup[]; candidates: Candidate[] };
  STATES = data.states;
  for (const s of STATES) { STATE_BY_ID.set(s.id, s); STATE_BY_FIPS.set(s.fips, s); }
  GROUPS = data.groups ?? [];
  for (const g of GROUPS) GROUP_BY_ID.set(g.id, g);
  NATIONAL = data.national ?? [];
  for (const g of NATIONAL) NATIONAL_BY_ID.set(g.id, g);
  CANDIDATES = data.candidates;
  for (const c of CANDIDATES) CAND_BY_ID.set(c.id, c);
  applyTheme();
  await buildMap();
  render(); // the socket 'connect' handler resumes any saved session
}

boot().catch((err) => {
  console.error(err);
  toast('Failed to load game data. Is the server running?', 'bad', 10000);
});
