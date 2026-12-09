# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Run from the `storage` repository root with Node.js 22 LTS or 24 LTS. This is an npm workspaces monorepo.

```sh
npm ci
npm run dev           # Vite dev server; the web predev script builds game-core
npm run build         # Builds game-core first, then the web app into apps/web/dist
npm run typecheck     # Checks both workspaces; build game-core first on a clean checkout
npm test              # Runs both workspaces' Vitest suites
npm run format:check  # Prettier check (no separate lint script)
npm run format        # Prettier write
```

Run a single test file in its workspace (append `-t 'test name'` after the file path to narrow it further):

```sh
npm test -w @storage/game-core -- src/__tests__/park-day.test.ts
npm test -w @storage/web -- src/persistence/__tests__/parkStorageAdapter.test.ts
```

Web Vitest aliases `@storage/game-core` to `packages/game-core/src/index.ts`; Vite and the web typecheck use the package's built `dist` exports. Rebuild the core with `npm run build -w @storage/game-core` after editing it if the dev server is already running.

## Architecture

- **Current product:** a browser-only warehouse management game. The player runs warehouse A (`player`); deterministic AI runs B (`rival-b`), competing for rush orders and trading stock or forklift capacity. The web app starts the two-warehouse park with `createParkState(seed, options)`. `createInitialState(seed)` still supports the classic single-warehouse simulation. Both use `GameState.warehouses` keyed by warehouse ID; park-specific state lives in `GameState.park`. The server and database described in the architecture spec are future work, not local dependencies.
- **Simulation and command protocol:** `packages/game-core/src/index.ts` is the public API. `core/engine.ts` routes `GameAction`s to classic rules or park rules. Successful `dispatchAction` calls return a new state and domain events, advance `version`, and append a sequenced `actionLog` entry; rejected actions return a typed error code without advancing state. Keep the core free of React, browser APIs, and Node I/O; use the seeded PRNG in `core/rng.ts`, so the seed, neighbor personality, and command sequence reproduce the session.
- **Park lifecycle:** `core/park/rules.ts` gates actions by `morning → bidding → dispatch → evening`. A rush bid or pass opens dispatch; `SETTLE_EVENING` closes operations and generates both warehouses' daily accounts. Standard procurement happens after settlement, and `SLEEP_NEXT_DAY` advances the day, delivering due purchases and resetting daily capacity and negotiations. Park modules extend the shared purchase, storage, and outbound rules; `core/park/evaluation.ts` handles seasonal scoring, the same-seed baseline, and reconstructing trade details from commands.
- **Web boundary:** `apps/web/src/App.tsx` owns session state, sends actions to the core, and autosaves successful changes. `stations/` contains the interaction modals and dispatch clipboard; `scene/` handles movement, collision, world coordinates, fleet animation, and Beijing-time lighting. Scene movement is presentation, not the billed warehouse route: use core previews and rule results for path steps, fees, shelf life, and other business values rather than recalculating them in React.
- **Save compatibility:** `apps/web/src/persistence/parkStorageAdapter.ts` stores version-2 park saves in localStorage. Imports validate actions, replay them from the original setup, and verify the saved snapshot against the replay. When changing an action payload or replay-sensitive rule, check the adapter and its regression tests. `legacyEconomyThroughSeq` preserves old park accounting during save and ledger replay while applying the new economy to subsequent commands. Version-1 single-warehouse saves can be backed up but not imported as park progress.

## Repository rules and specs

`AGENTS.md` defines repository conventions. `docs/ARCHITECTURE.md` is authoritative for formulas, layouts, action semantics, and error codes; update it before changing a business rule. `README.md` explains the playable workflow and gives worked accounting examples. Use `docs/ROADMAP.md` for milestone scope and acceptance criteria, and don't treat drafts in `docs/plans/` as current rules.

Validate untrusted data at the boundary. In the core, reject invalid operations with their specified error codes rather than clamping input, silently redirecting an action, or returning false success. For core rule changes, cover normal behavior, hand-calculated examples, and rejection codes in Vitest. Before marking a core milestone complete, run `npm run typecheck`, `npm test`, and `npm run build`. When committing, use the Conventional Commits prefixes in `AGENTS.md`.
