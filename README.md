# Electoral Empire

A multiplayer (up to 8 players) browser game written in TypeScript, Node, Express and Socket.IO.
Players pick a candidate, then invest in U.S. states turn by turn. Ballots knock out the weakest
candidate until someone reaches 270 electoral votes or only one is left.

## Running it

```bash
npm install
npm run dev        # builds server + client, then starts http://localhost:3000
```

Other scripts: `npm run build` (compile only) and `npm start` (run an existing build).
Friends on your network can join at `http://<your-ip>:3000`.

## How to play

1. **Lobby:** enter a name, then **Create game**. To invite friends, send them the link in your
   address bar (`http://<host>:3000/join/CODE`): it opens the game with the code filled in. The
   lobby code is also shown at the top of the lobby. Once a code is filled in (by a link or typed),
   the only option is **Join**. If your name is already in the lobby, a number is added to it
   (asd, asd1, asd2…). Names can't be changed once you're in.
2. **Pick a candidate** on the home screen, before creating or joining a game. Switch between the
   **Republican**, **Democratic** and **Independent** tabs and scroll through the list; clicking a candidate picks
   them and shows their **bonuses** and **penalties**. A bonus raises what a group pays you (state
   group bonus or national group returns) by that percent; a penalty lowers it. For example, Trump
   gets $62,500 a turn from Old South (+25%) instead of $50,000. You can still change candidate in
   the lobby. By default several players can pick the same candidate (`uniqueCandidates` in
   `data/config.json` makes each candidate one player only). In the game, the
   group panels show what each group would pay you, with your percent next to it, and the
   **Bonuses** button in the top bar shows your candidate's full list.
3. The **host** starts the game once enough players have joined and everyone has picked.
4. **Turns are simultaneous.** Scroll (or pinch) over the map to zoom and drag to pan (dragging
   the empty space beside the map, around the panels, pans too); it can
   zoom out a little past the full map and be dragged a little past its edges. Hover a state to see every player's investment in it. Click a state
   to open its window in the middle of the screen (close it with ✕, Escape or a click outside).
   Your track is always on top. Click a segment of your track, or use **− / +** at the bottom, to
   choose how many points to add this turn. Each point costs the state's price per point. Your
   changes are saved automatically, and **End turn** always saves anything that hasn't been sent
   yet before ending. Investments stay secret until the turn ends. The turn resolves when everyone
   has ended or the timer runs out. A heartbeat sounds at 10 seconds left and every second for the last 5
   The player panel shows who is done and who is still thinking. Small sounds play when a window
   opens or closes and when you add or remove a point; a low buzz means you can't add (or remove)
   any more.
5. **Each player has their own track** in every state, from 0 to 10 points. Players don't add to
   each other's tracks; it's a race.
   - Your **first** investment in a state can be at most **2 points**. Once you have a **stake** in a
     state (you've invested there before, even in a turn that was cancelled) there's no limit, so
     you could buy it out in one turn. A player with a stake but no points still shows up in the
     state, with an empty track.
   - **You get a state's electoral votes while you lead it**, even with 1 point. A tie for the lead
     gives them to nobody. It only counts toward state groups once you have 3 points.
   - Reach **10 points** first and you take the state for good. Everyone else's points in it are spent.
   - **Conflicts:** if two or more players who invested in a state this turn end up on the **same
     level**, their new points cancel out. They go back to the points they had before that turn
     and **lose the money** they put in. Someone who didn't invest that turn is never part of a
     conflict.
6. Everyone gets **$250,000** of general cash every turn, and unspent money carries over.
7. When a turn ends, a **results window** steps through every state that was invested in: its
   outline and each player's track, with the points added that turn highlighted. Conflicts are
   marked in red with the money each player lost. The first page is an overview with one card per
   player, listed top to bottom: EV (electoral votes, with the change that turn next to it), money
   invested, money lost to conflicts, total income for the coming turn, and that income itemized:
   general cash first, then national groups, then state groups (the list scrolls if it's long). The
   cards sit side by side in one row; with more players than fit, scroll the row sideways. Click the
   state (or **Next**) to see the next one. Close it any time; the **Results** button reopens it.
   The window is as tall as its tallest page, so the buttons don't move between pages.
8. **Ballots.** Once every state is claimed (taken, or led by someone; a state that was
   invested in but is tied or conflicted out also counts) and at least **100** electoral votes
   are in taken states, a ballot is announced in a window that opens in front of
   the results. It charts every player's electoral votes, fewest first. When the **next** turn
   ends, the votes are counted: reaching **270** wins the game outright; otherwise the player in
   last place is knocked out. A knocked-out player loses every
   point, stake and taken state they had, in states and national groups, so others can claim them.
   They keep watching as a spectator. Ballots repeat while the conditions hold, but never two turns
   in a row.
9. **Leaving.** A player who leaves a running game (or stays disconnected for 30 seconds) is out,
   exactly like losing a ballot: every point, stake and taken state of theirs is cleared. They show
   as **Left** in the player panel.
10. The game also ends when one player is left, or at the turn limit (most electoral votes wins).
   A map with every state taken does not end the game by itself; it goes to a ballot.

**Tiebreakers:** players are ranked by electoral votes, then by locked electoral votes (states taken
at 10), then by number of states claimed, then by total points invested across all states, then by
cash (general cash plus every group fund). Anyone still tied is ordered at random. This decides
last place in a ballot (the ballot window says which tiebreaker decided it) and the winner at the
end of the game.

**State groups:** the **State groups** button (top left) opens a side panel over the left of the map
(the map itself doesn't move). It
lists every group, its bonus, and each player's share of its electoral votes, with a white line at
50%. A state counts toward a group for whoever took it, or, while it's still open, for the player
leading it once they hold at least **3 points** (the line on every track). Hold a majority (more than
50%) of a group's electoral votes to own it; exactly half isn't enough. Click a group to
highlight its states on the map. Clicking a group tag in a state's window does the same.

**National groups:** the **National groups** button opens the same kind of side panel. National
groups (Youth Vote, Gun Lobby, …) work like states: click one to open the same investment window,
with your own track from 0 to 10 and the same first-investment limit. A point costs twice what
the group pays per turn (Youth Vote: $50,000 a point, $25,000 a turn). The player leading a
national group with at least **4 points** (the line on its track) earns its returns every turn,
paid into general cash. A tie for the lead earns nobody anything. Reaching **10** locks the group
for good: nobody else can invest in it, and the returns are yours for the rest of the game. Two
players reaching 10 in the same turn cancel each other out, just like a state. In both side panels
the column down the right edge of each row is gray until someone owns the group, then it turns
that player's color.

**Players:** click a player in the Players panel to light up the states they've taken (in their
color) and the states they've invested in (tinted darker the more points they hold). Everything
else is dimmed. Each of those states shows a small box per player in it, holding that player's
points (0 for a player who invested there before but has no points now): the selected player
first (white edge), then the others, most points first. Each player's card shows their electoral
votes in large type on its left.
Click them again or press Escape to go back.

**Group funds:** each turn the owner of a group gets its `bonus` (from `groups.json`) in a fund
that can only be spent in that group's states. General cash can be spent anywhere. When you
invest, group funds are used first, spread across your investments so that as little general cash
as possible is needed. The **Your funds** panel shows your general cash and each group fund; click a group fund to
open its state group and see the states it can be spent in. The
results window shows the income you received, by source.

Because conflicting investments aren't refunded, blocking a rival by matching their level costs the
blocker money every time. Set `refundCancelledInvestments` to `true` to refund them instead, or set
`maxTurns` to cap the game length.

Refreshing the page keeps you in your game, because the session is stored per browser tab.
To test with several players on one machine, open several tabs.

## Configuration: `data/config.json`

`data/config.json` is read every time a game is created, so edits apply to the next game without a
restart. The `port` setting is the exception and needs a restart.

| key                   | default | meaning |
|-----------------------|---------|---------|
| `port`                | 3000    | HTTP port (the `PORT` env var overrides it) |
| `turnDurationSeconds` | 60      | length of each turn |
| `startingMoney`       | 250000  | money each player starts with |
| `incomePerTurn`       | 250000  | money added after each turn |
| `maxPlayers`          | 8       | lobby size (1–8) |
| `minPlayersToStart`   | 2       | players needed before the host can start |
| `maxTurns`            | 0       | 0 = no limit (ballots decide the game); otherwise the game also ends after this many turns |
| `uniqueCandidates`    | false   | if true, two players can't pick the same candidate; if false, several players can pick the same one |
| `lobbyCodeLength`     | 5       | number of characters in lobby codes |
| `pointsToTake`        | 10      | points a player needs in a state to take it |
| `firstInvestmentMax`  | 2       | most points allowed in your first investment in a state |
| `refundCancelledInvestments` | false | `false`: players who cancel each other out lose the money they put in that turn. `true`: they get it back |
| `groupMinPoints`      | 3       | points the leader of an open state needs before it counts toward their state groups |
| `groupControlPercent` | 50      | own a group with more than this share of its electoral votes (50 = a majority) |
| `nationalPointsToTake` | 10     | points that lock a national group for good |
| `nationalReturnMinPoints` | 4   | points the leader of a national group needs to earn its returns |
| `timerWarningSeconds` | 10      | a warning heartbeat plays when this many seconds are left |
| `timerTickSeconds`    | 5       | a heartbeat every second for the last this many seconds (0 turns them off) |
| `lobbyDisconnectGraceSeconds` | 15 | how long a player who drops out of a lobby keeps their seat |
| `gameDisconnectGraceSeconds` | 30 | how long a player who drops out of a running game has to come back before they're out |
| `idleGameMinutes`     | 10      | games with nobody connected are closed after this long |
| `ballotMinLockedVotes` | 100    | electoral votes in taken states needed (with every state claimed) to call a ballot |
| `ballotWinVotes`      | 270     | electoral votes that win a ballot outright |

To use a different config file, set `GAME_CONFIG=path/to/file.json`.

## Data: `data/`

- `data/states.json`: each state's `cost` (the price of **one** point), `electoralVotes` (2024
  allocation), `groups` (group ids from groups.json) and `fips` (which links it to the map shape).
  DC is included, with 3 electoral votes. A group listed twice for a state only counts once.
- `data/groups.json`: the state groups, each with an `id`, `name`, `color` and `bonus` (paid to
  the group's owner every turn, spendable only in the group's states). An optional `description`
  shows as a tooltip. Add or rename them freely. The server warns at startup if a state lists a
  group id that isn't defined here.
- `data/national.json`: the national groups, each with an `id` (must not be a state id), `name`,
  `color`, `cost` (price of one point) and `returns` (paid each turn into general cash).
- `data/candidates.json`: the candidates, each with a `party` (`Republican`, `Democratic` or `Independent`)
  and `modifiers`: group id -> percent (positive is a bonus, negative a penalty).
  Modifiers for group ids the game doesn't have (e.g. `conservative_media`, `big_business`,
  `right_to_life`, `big_progressive_donors`, `lgbtq`, `african_american_and_latino`) are ignored
  and hidden, and start working if you add a group with that id.

The map shapes come from the `us-atlas` package (pre-projected Albers USA) with their real borders.
Rhode Island, Delaware and DC are also drawn enlarged out in the Atlantic, joined by a dashed line
to where they really are. They are clicked through the enlarged copy only. DC uses a detailed hand-traced outline (`DC_OUTLINE` in `src/client/main.ts`)
because the atlas only has a rough sketch of it.

## Project layout

```
data/                  config.json (game settings), states.json, groups.json, national.json, candidates.json
public/                index.html, styles.css, bundle.js (built)
src/shared/types.ts    types, socket events and shared rules (group control, paying from funds)
src/server/            index.ts (HTTP + sockets), Game.ts (rules), data.ts (loading), map.ts (map file)
src/client/main.ts     browser UI (lobby, map, turns), bundled with esbuild
src/client/icons.ts    group icons (one cut-out shape per state / national group)
```

## Group icons

Each state and national group has an icon: a rounded square in the group's color with a simple shape
cut out of it (a seesaw for Swing States, a factory for Manufacturing Base, a cross for Evangelicals,
a saxophone for African American, maracas for Latino, and so on). Hovering an icon shows the group's
name right away. In the dark themes the group colors are washed out (grayer, a little darker) so they
don't glare; the light theme tones them down its own way. They appear in the group side panels, as
the group buttons in a state's window, as a national group's picture, in your funds, in the itemized income on the results
overview, and next to each bonus or penalty in the candidate details. The shapes are in
`src/client/icons.ts` as small SVG drawings on a 24×24 grid; a group with no drawing there gets the
first letter of its name cut out instead.

## Options menu

Press **Escape** with nothing open (or click **Options** on the home screen or in the lobby) to open
the options menu. Escape first closes whatever is open (a window, a selected player, a side panel);
once nothing is, it opens the menu, and pressing it again closes the menu.

- **Theme:** **Light** (off-white), **Dark blue**, **Dark gray** (the dark theme in neutral grays),
  or **System theme**, which follows the browser / OS setting (light or dark blue) and is the
  default. In the light theme, player, group and party colors are toned down so they don't stand
  out too much. Every theme has a faint paper-grain texture on the background.
- **Sound:** a volume slider for all sounds (turn timer heartbeats and interface sounds), from Off
  to 100%. A short sample plays at the new volume when you let go.

Both are remembered in this browser.

## Game screen layout

The top row has three separate sections: **State groups** and **National groups** on the left; the
turn and time left in the middle; **Bonuses** and **Results** on the right. **End turn** is the
large button at the bottom right, under the player and funds panels.
