# SHAWARMOLY: Shawarma Wars — Israel 90s Edition

An Overcooked-inspired, cartoony 3D Shawarma-themed Monopoly battle built with **Three.js**, **TypeScript**, **Vite**, and **Bun**, supporting up to **8 online players** (plus AI chef bots) in an Israeli 90s nostalgia culinary empire showdown.

## Theme Highlights

- **40 Iconic Israeli Tiles**: Start at *Tahana Merkazit* (`₪200`), build your empire across *South TLV Classics* (*Dabush*, *Hakosem*), *Haifa Spit Wars* (*Emil*, *Hazan*, *Bambi*), *Shuk Machne Yehuda*, *Ramat Gan Titans*, *Galilee & North*, *Tel Aviv Food Icons*, *90s Israel Nostalgia*, and *Shawarma Empire Thrones* (*Golden Spit of HaTikva*).
- **Pita Bastas & Shipudiya Palaces**: Upgrade complete color districts with 1–4 **Pita Bastas** and top them off with a **Shipudiya Palace**.
- **Amba Rush & Savta's Secret**: Draw classic 90s Israeli twist cards, scoop the **Free Amba & Chips Pot**, ride *Sherut Taxi #4* and *Egged Bus 480*, or survive a *Misrad HaBriut* Health Audit (unless you hold a *Clean Audit Pass*!).
- **Shawarma Showdowns**: When a chef lands on or passes an active rival, movement pauses for a randomly selected duel: Spit Carve Frenzy, Laffa Order Rush, Precision Amba Pour, or Falling Bamba Catch. The winner earns cash, ties pay both chefs, and the turn resumes where it stopped. Hosts can disable Showdowns in the lobby.
- **8 Collectible Chef Tokens**: *Shani's Toque*, *HaTikva Spit*, *Mega Laffa*, *Amba Squeeze*, *Kadur Falafel*, *Wolt Scooter*, *Skhug Chili*, and *Mangal Tongs*.
- **Real-Time Multiplayer & Serverless Fallback**: WebSocket rooms locally, with automatic HTTP `/api/*` fallback for Vercel serverless hosting.
- **Edge-to-Edge Mobile Board**: Portrait and landscape both keep the 3D board behind compact, non-scrolling turn controls. Find the roster and secondary tools in the table menu, and opt into fullscreen when the match begins.
- **Drop-In Multiplayer**: Join an in-progress match through its room code or invite if a seat is free. New chefs start at GO and go after the existing turn order. Refresh the page or reopen the invite in the same browser profile to reclaim your seat.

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
