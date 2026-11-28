# SHAWARMOLY: Shawarma Wars — Israel 90s Edition

An Overcooked-inspired, cartoony 3D Shawarma-themed Monopoly battle built with **Three.js**, **TypeScript**, **Vite**, and **Bun**, supporting up to **8 online players** (plus AI chef bots) in an Israeli 90s nostalgia culinary empire showdown.

## Theme Highlights

- **40 Iconic Israeli Tiles**: Start at *Tahana Merkazit* (`₪200`), build your empire across *South TLV Classics* (*Dabush*, *Hakosem*), *Haifa Spit Wars* (*Emil*, *Hazan*, *Bambi*), *Shuk Machne Yehuda*, *Ramat Gan Titans*, *Galilee & North*, *Tel Aviv Food Icons*, *90s Israel Nostalgia*, and *Shawarma Empire Thrones* (*Golden Spit of HaTikva*).
- **Pita Bastas & Shipudiya Palaces**: Upgrade complete color districts with 1–4 **Pita Bastas** and top them off with a **Shipudiya Palace**.
- **Amba Rush & Savta's Secret**: Draw 90s Israeli twist cards featuring Channel 2, Teapacks, ICQ, HaChartzufim, and more. Scoop the **Free Amba & Chips Pot**, ride *Sherut Taxi #4* and *Egged Bus 480*, or survive a *Misrad HaBriut* Health Audit.
- **Doubles Wheel**: Roll doubles to spin automatically. A Pog Jackpot can pay out, a missed sherut can cost you, and a busy signal leaves your cash unchanged. Normal doubles rules still apply.
- **Shuk Countertop**: A shawarma wrap, produce, and cookware surround the board beside a Hebrew menu card. The six [CC0 model assets](client/three/assets/shuk/ATTRIBUTION.md) are bundled with the game.
- **8 Collectible Chef Tokens**: *Shani's Toque*, *HaTikva Spit*, *Mega Laffa*, *Amba Squeeze*, *Kadur Falafel*, *Wolt Scooter*, *Skhug Chili*, and *Mangal Tongs*.
- **Chef Names**: Color-coded name badges float above the corresponding tokens, including when chefs share a tile.
- **Real-Time Multiplayer & Serverless Fallback**: WebSocket rooms locally, with automatic HTTP `/api/*` fallback for Vercel serverless hosting.
- **Edge-to-Edge Mobile Board**: Portrait and landscape both keep the 3D board behind compact, non-scrolling turn controls. Round progress is always visible in the top bar. Find the roster and secondary tools in the table menu, and opt into fullscreen when the match begins.
- **Follow Camera**: The camera follows the active chef by default. Cycle camera views for an overview, or tap Center on mobile.
- **Drop-In Multiplayer**: Join an in-progress match through its room code or invite if a seat is free. New chefs start at GO and go after the existing turn order. Refresh the page or reopen the invite in the same browser profile to reclaim your seat.
- **Game History**: Scroll the activity feed on desktop or open **Table menu → Activity** on mobile. It keeps the latest 500 entries, including who paid or received cash, how much, and why.

## Match length and balance model

- The host chooses **1–24 rounds** when creating a room (default **12**) and can change the limit before starting. An opening seat gets one normal turn per complete round, with normal doubles and Fated Dash rules. Order is shuffled at the start. The last solvent chef wins immediately; otherwise closing is after the selected number of rounds or **60 minutes**, whichever comes first. On serverless hosting, the next request after the deadline settles the result.
  Late entrants join the current round, so they play fewer rounds.
- **Closing score** = cash + list price of owned properties + half the list cost of upgrades − mortgage principal − unpaid debt. Only non-bankrupt chefs qualify. Exact ties share victory. A mortgage moves principal from property equity to cash, so it cannot improve the score by itself.
- For starting cash $C$ and fully modified rent $r$, charges are linear up to $s=0.30C$. Above that, the charge is $s+(h-s)(r-s)/(h-s+r-s)$, rounded to shekels, with $h=\lfloor0.65C\rfloor$. At the default ₪1,500, this begins softening above ₪450 and never exceeds ₪975.
- Taxes split at most a quarter among siphoning boons; the Amba Pot holds at most ₪200. Royalties pay at most ₪60 per turn, and auction cashback refunds at most one fifth of the bid. Dice, decisions, and market position still affect results; the model bounds swings rather than promising identical win odds.
- The Doubles Wheel picks evenly among nine slices: four gains, four fees, and one neutral result. The posted amounts sum to ₪0 and no slice moves more than ₪45. A wheel fee collects only cash on hand and never creates debt.

## Quickstart with `mise`

This repo uses [`mise`](https://mise.jdx.dev/) to pin toolchains (`bun = 1.4.3`, `node = 22`), manage tasks, and install git hooks automatically.

```bash
mise trust
mise install
mise run setup
mise run dev
```

Open `http://localhost:5173` in your browser (Vite proxies `/ws` and `/api` to the Bun server on port `3001`).

### Common `mise` Tasks

| Command | Description |
| --- | --- |
| `mise run setup` | Run `bun install` and install git hooks |
| `mise run dev` | Start Bun WebSocket/API server and Vite client concurrently |
| `mise run check` | Run full quality gate (`lint`, `typecheck`, `check:esm`, `test`, `build`) |
| `mise run format` | Auto-format files and organize imports with Biome |
| `mise run test` | Run `bun test --coverage` (enforcing 100% line & function coverage) |
| `mise run lint` | Run Biome linter & formatter verification |
| `mise run typecheck` | Run strict `tsc --noEmit` |
| `mise run check:esm` | Verify `.js` extensions on relative imports in `shared/`, `server/`, `api/` |
| `mise run build` | Build production frontend bundle into `dist/` |
| `mise run start` | Start production server (`bun server/main.ts`) |

## Quality Gate & Git Hooks

`SHAWARMOLY` enforces strict quality gates via **Biome**, **TypeScript**, **ESM import validation**, and **100% line & function test coverage** (`bunfig.toml` across `shared/`, `server/`, and `api/`):

```bash
mise run check
```

Git hooks live in `.githooks/` and are configured automatically during `mise run setup` (or `mise run hooks:install`, which sets `git config core.hooksPath .githooks`):

- **`.githooks/pre-commit`**: Runs `mise run pre-commit` (`lint`, `typecheck`, `check:esm`, `test`).
- **`.githooks/pre-push`**: Runs `mise run pre-push` (full `mise run check` including `build`).

## Deploy to Vercel (Free Tier)

Shawarmoly supports zero-config deployment on Vercel's free tier:

```bash
mise run deploy
# or: bunx vercel --prod
```

- Static frontend assets build with `vite build` into `dist/`.
- All `/api/:route` requests rewrite cleanly to `/api/index?route=:route` (`vercel.json`).
- All relative imports in `shared/`, `server/`, and `api/` include `.js` extensions for Node.js ESM compatibility.
- For reliable cross-instance room persistence across serverless invocations, optionally configure Upstash / Vercel KV environment variables:
  - `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` (or `KV_REST_API_URL` and `KV_REST_API_TOKEN`).
