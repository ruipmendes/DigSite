# Digsite

A themeable chat game for **Twitch and Kick**. Viewers type a command, an animation fires
on your stream overlay, and the bot replies in chat with what they found — a full loop of
depth tiers, hazards, a loyalty **Chatter Level**, an upgrade economy, per-stream sessions,
and leaderboards. Skinnable: it ships with **Digging** and **Fishing** theme packs, and you
can create/edit your own in the backoffice.

## Install (Windows — double-click)

1. Make sure [Node.js 24+](https://nodejs.org) is installed.
2. Double-click **`setup.bat`** (checks Node, installs dependencies, creates a Desktop shortcut).
3. Double-click **`Digsite.bat`** (or the Desktop shortcut) to start. It opens the backoffice
   at `http://localhost:7374` — connect Twitch/Kick and pick a theme there. In OBS, add a
   **Browser Source** → `http://localhost:7373`.

Any OS / from a terminal: `npm run setup` then `npm run live`.

## Quick start for development (no Twitch needed)

```bash
npm install
npm run sim
```

Then type in the terminal:

```
!dig
alice: !dig
bob: !dig
```

Open the overlay to watch the animations: **http://localhost:7373**

Testing helpers (simulator):

- `npm run sim -- --no-cooldown` — hammer `!dig` as one user to race down the tiers
- `npm run sim -- --new-session` — force a fresh session at launch (reset depth + tools)
- `/burst 8` — fire 8 different diggers at once (tests the overlay stack / hybrid ticker)
- `/help` — list sim commands

In the simulator the default `tester` user counts as the broadcaster, so
`!newsession` works there.

## Go live on Twitch

1. `cp .env.example .env`, set `CHAT_ADAPTER=twitch` and `TWITCH_CHANNEL=your_channel`.
2. `npm run live` — the bot starts reading chat (overlay + console work immediately).
3. **Let the bot reply, via the Backoffice (official OAuth, no third-party token tools):**
   open **http://localhost:7374** and follow the Twitch card. One-time: register your
   own app at [dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps) (redirect
   URL exactly `http://localhost:7374/auth/twitch/callback`), paste the Client ID +
   Secret, and click **Connect Twitch**. Your token is minted by *your* app, stored
   locally in `data/connections.json`, and auto-refreshed. The bot upgrades to
   authenticated **live**, no restart. (The old `TWITCH_OAUTH` env var still works as a
   legacy manual fallback.)
4. In OBS: add a **Browser Source** → URL `http://localhost:7373`, 1920×1080,
   transparent background.

### Backoffice

A **local-only** admin panel (binds to `127.0.0.1`) at **http://localhost:7374**, started
with the app in live mode. It holds your app credentials + tokens, so it is never exposed
like the overlay is, and `data/connections.json` is git-ignored. Hosts the Twitch and Kick
connections; built as a shell for an item editor + dashboard next.

## Go live on Kick

Kick is optional and runs alongside Twitch. Set `KICK_CHANNEL` (or just the channel in the
backoffice). **Reading** chat needs nothing — Kick viewers can `!dig` immediately. **To let
the bot reply**, open the backoffice → Kick card → create your own app (Kick account
**Settings → Developer**, redirect `http://localhost:7374/auth/kick/callback`), paste
Client ID + Secret, and Connect (official OAuth 2.1 + PKCE).

Two caveats specific to Kick:
- **Reading is unofficial.** Kick's only official read path is webhooks (which need a public
  URL), so the game reads chat over Kick's live Pusher socket. It works from localhost with
  no tunnel, but it's unofficial and can break if Kick changes it (the socket app key can
  rotate — override with `KICK_APP_KEY` if needed).
- **Chatroom id:** reading needs your channel's chatroom id. It auto-resolves from the slug,
  but Kick sometimes blocks that lookup — if so, paste the id into the backoffice Kick card.

## Themes

Themes are drop-in packs in `config/themes/<id>.json` — each a full reskin (command,
unit, flavor text, rarities, tiers + loot, upgrades). Ships with **Digging** (`dig`) and
**Fishing** (`fishing`). `config/items.global.json` is a shared pool any theme can drop from.

Manage them in the backoffice **Themes** page (`http://localhost:7374/themes`): pick the
**active** theme, **create** new ones (clone an existing pack), **edit** any theme
(identity, messages, rarities, tiers/items, global pool), and delete. Each item can use
an **emoji or an uploaded image** (PNG/JPEG/GIF/WebP, ≤3 MB) — the overlay shows the image
if set, otherwise the emoji. Images are stored in `config/item-images/` and served at
`/img/<file>` by both the overlay and backoffice. The active theme is
stored in `data/active-theme.json`; switching **applies on restart**. Override at launch
with `THEME=<id>` (e.g. `THEME=fishing npm run sim`).

The hybrid model means switching themes keeps each theme's own depth/tools/collection,
while a viewer's currency and Chatter Level stay global across all themes.

## How theming works (pack format)

A theme pack is one JSON file in `config/themes/`. It defines the
command, cooldown, rarity tiers (label/color/weight) and the loot table. The
engine (`src/engine/`) is theme-agnostic. To make a new theme, copy the JSON,
rewrite the items, and point `THEME_FILE` at it.

## Architecture

Three pluggable seams so nothing is painted into a corner:

- **Chat platform** — `src/adapters/chat/*` (Twitch + a local simulator; Kick slots in behind the same contract).
- **Theme pack** — `config/*.json`.
- **Render** — `src/overlay/*` (OBS browser source over WebSocket).

Core: `src/engine/` (loot RNG + game rules), `src/db/` (SQLite via built-in
`node:sqlite` — no native build). Local-first, but the per-player state and the
adapter/DB boundaries are shaped so a hosted multi-streamer mode is an
extension, not a rewrite.

## Player commands

- `!dig` — dig (the core loop)
- `!shop` / `!buy <id>` — view upgrades / buy the next level
- `!bag` — your stats + collection: level, balance, current depth/tier, deepest, dig
  count, a rarity breakdown, and your best find
- `!top [balance|depth|level|digs]` — leaderboard (default balance)
- `!newsession` — broadcaster/mod only: start a fresh session

## Overlay modes

Set with `OVERLAY_MODE` (or `?mode=` on the browser-source URL):

- **stack** (default) — every find is a card; newest on top, capped at 5 so bursts never overflow.
- **hybrid** — common/junk/uncommon finds collapse into a compact bottom **ticker**; only
  **rare+** finds interrupt with the full spotlight card. Keeps a busy chat calm while big
  finds still get their moment. (Toggle on later when real traffic warrants it.)

## Roadmap

**Foundation:**
- ✅ Depth tiers + hazards (dig deeper = better loot, cave-in risk) — see below
- ✅ Chatter Level (loyalty hard-gates deep tiers; luck perk; presence XP) — see below
- ✅ Upgrade economy (spend earnings on tools/charms) — see below
- ✅ Sessions (per-stream reset of depth + tools) — see below
- ✅ `!bag` (your collection + stats) / `!top` (leaderboard)
- ✅ Kick adapter (read via Pusher, reply via official OAuth) — see below

**After the foundation is solid:**
- **Backoffice** — web UI to manage the diggable items (add / remove / edit loot,
  rarities, values) without hand-editing the theme JSON. Writes back to the theme pack.
- **Dashboard** — leaderboards, most active chatters, rarest finds, economy stats.

Done: overlay stack + cap, hybrid ticker mode (toggle), per-find player total,
depth tiers + hazards, Chatter Level, upgrade economy, OBS overlay.

## Depth & tiers

Each `!dig` descends your personal shaft a few meters (`mechanics.digReach`). Loot
comes from whichever **tier** your depth is in — 5 tiers in the dig pack, each richer
than the last (Topsoil → Clay & Roots → Bedrock → The Caverns → Magma Fringe). Shallow
tiers cap at low rarities; deep tiers hold the epics and mythics, worth far more.

Deeper tiers carry a rising **hazard** chance (`depths[].hazard`). A **cave-in** means
no loot and your shaft collapses back (`mechanics.caveIn.depthLossPct`). Because hazard
climbs with depth, players naturally **plateau** until better tools push them deeper —
that plateau is the soft gate for now; Chatter-Level hard-gates come next. Crossing into
a new tier fires a **breakthrough** moment. Deepest depth is tracked per player for the
future leaderboard. All numbers live in `config/theme.dig.json`.

## Chatter Level

XP comes from two places: **digging** (more for rarer finds) and **presence** — any chat
message grants a little XP, throttled per user (`leveling.presenceXp` /
`presenceCooldownSeconds`). So lurkers and talkers level up too, not just diggers; that's
what makes it a *Chatter* Level. It does two things:

- **Hard-gates deep tiers** — each tier has a `minLevel`. Below it, your shaft is capped at
  the top of your deepest unlocked tier (the overlay shows a `🔒 Reach Lv N` hint). Hitting
  the level fires an **unlock** celebration, and your next dig can break through.
- **Luck** — a per-level chance (`luckPerLevel`, capped at `luckMax`) to bump a find up one
  rarity. This is the "being loyal improves your odds" payoff.

Leveling uses a power curve (`leveling.xpCurve`: level L needs `xpBase * L^xpExponent`
total XP), so early levels come fast and deep ones are a long, multi-session grind —
you can't reach the deepest tier in a single stream. With the defaults (base 60, exp 2),
roughly: Lv2 ≈ 240 XP, Lv5 ≈ 1.5k, Lv9 ≈ 4.9k, Lv14 ≈ 11.8k. Tier gates: Topsoil 1 ·
Clay 2 · Bedrock 5 · Caverns 9 · Magma 14. (Set `xpPerLevel` instead for a flat curve.)

## Sessions

A **session** is roughly one stream. At the start of a new one, **depth resets to the
surface and tools are cleared** — but **currency and Chatter Level carry over**. So each
stream you re-spend your banked balance to gear up and re-descend, and no one can
permanently stack maxed tools. A new session starts when the app launches after an idle
gap (`SESSION_GAP_HOURS`, default 3) — a quick crash+restart just resumes — or when the
broadcaster/mod runs `!newsession`. Configurable in `theme.session`.

## Upgrade economy

`!shop` lists upgrades with your balance and the next cost; `!buy <id>` purchases the next
level. Costs grow geometrically (`baseCost * costGrowth^level`). Four tracks in the dig pack
(`shop.upgrades`), each feeding straight into the dig loop:

- **Dig Power** (`reach`) — +meters per dig; levels are named Shovel → Spade → … → Excavator
- **Support Beams** (`reinforce`) — cut cave-in chance (capped at `config.hazardReductionMax`)
- **Lucky Charm** (`charm`) — flat luck on top of Chatter-Level luck (combined cap `config.luckCombinedMax`)
- **Appraiser's Loupe** (`loupe`) — finds sell for more (doesn't inflate XP — leveling uses base value)

This is what lets players beat the hazard plateau: beams + power push the equilibrium depth
deeper, charms + loupe raise the payoff. Purchases fire a chat reply and an overlay toast.

## Support

If Digsite adds something to your stream, you can toss a coin in the tip jar:

<a href="https://ko-fi.com/skullbizarre" target="_blank">
  <img width="143" height="36" alt="Support me on Ko-fi" src="https://github.com/user-attachments/assets/0d3dad1e-1ca3-49ce-a780-181b041956a0" />
</a>
