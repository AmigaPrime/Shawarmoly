# AGENTS.md — SHAWARMOLY AI Coding Agent Guide

Guide for AI coding agents working on **SHAWARMOLY: Shawarma Wars — Israel 90s Edition**.

## Single Source of Verification

Run the full quality gate before finishing any task:

```bash
mise run check
```

(`mise run check` executes `lint` → `typecheck` → `check:esm` → `test` with coverage → `build`.)

Fast auto-fix for formatting and import sorting:

```bash
mise run format
```

## Publishing Changes

After verification, commit the changes for the completed task and push to the branch's configured upstream. Leave unrelated changes out of the commit. Do not force-push.

## Architecture Map

| Path | Purpose |
| --- | --- |
| `shared/` | Pure domain types, Israeli Shawarma Wars board/card data (`boardData.ts`), and constants (`constants.ts`, `types.ts`) shared across client & server |
| `server/` | Authoritative game engine (`gameEngine.ts`), WebSocket/room lifecycle (`roomManager.ts`), HTTP/serverless API (`httpApi.ts`), room persistence (`store.ts`), local server (`index.ts`), and CLI entrypoint (`main.ts`) |
| `api/` | Vercel Node.js serverless entrypoint (`api/index.ts`) routing `/api/*` requests to `server/httpApi.ts` |
| `client/three/` | Three.js 3D board, procedural materials/textures, chef tokens, dice, and scene orchestration |
| `client/ui/` | Lobby, HUD, and interactive modal components |
| `tests/` | Bun unit & integration tests enforcing 100% coverage on core logic |
| `scripts/` | Repo tooling & static checks (`check-esm-imports.ts`) |

## Strict Invariants (Non-Negotiable)

1. **100% Test Coverage (`bunfig.toml`)**:
   - `bun test --coverage` enforces `line = 1.0` and `function = 1.0` across `shared/`, `server/`, and `api/` (ignoring only `server/main.ts`, `scripts/**`, and `client/**`).
   - Every new branch, helper, or error guard in `shared/`, `server/`, or `api/` must have genuine unit/integration tests.
2. **Vercel Node.js ESM `.js` Relative Imports (`scripts/check-esm-imports.ts`)**:
   - Every relative static or dynamic import in `shared/`, `server/`, and `api/` (`from './...'`, `from '../...'`, `import('./...')`) **must** end with `.js` (e.g. `import { getTile } from '../shared/boardData.js'`).
3. **Strict Biome Linting & Formatting (`biome.json`)**:
   - 2-space indentation, `lineWidth: 100`, single quotes, semicolons always, trailing commas everywhere, organized imports.
   - Zero `any` (`noExplicitAny: "error"`), zero unused variables/imports, `useConst: "error"`, `noVar: "error"`.
4. **Strict TypeScript (`tsconfig.json`)**:
   - `strict`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`, and `noFallthroughCasesInSwitch` are all enabled.
5. **Runtime & Entrypoint**:
   - `server/main.ts` is the local server entrypoint (`bun --watch server/main.ts` / `bun server/main.ts`), keeping `server/index.ts` side-effect free for testing.
6. **Schema Versioning (`GAME_SCHEMA_VERSION` in `shared/constants.ts`)**:
   - Always bump `GAME_SCHEMA_VERSION` when changing `GameState`, `PlayerState`, `PropertyState`, or core game logic so active games in Redis and browser sessions cleanly reset instead of failing on stale schemas.
