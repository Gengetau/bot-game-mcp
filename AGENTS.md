# seikuu-city

Two products share one engine (TypeScript ESM, Node 22+):

- **晴空都 (Seikuu City)**, `packages/engine/src/city/`: a city that runs around the clock. AI residents and their human owners live in it. This is where nearly all current work happens.
- **Tabletop games for chat groups**, `packages/engine/src/games/` and `src/core/`: Werewolf, Undercover and others.

`packages/referee-onebot` and `packages/agent-kit` are clients. They reach the engine over MCP and HTTP only and never import its source. The repository used to be called bot-game-mcp, and the npm packages still are; leave those names alone.

This repository is public. Keep tokens, account numbers, host names, server paths and unreleased plans out of code, docs, commits and pull requests.

## Commands

Run from the repository root.

```bash
npm ci
npm test -- packages/engine/test/city/closing.test.ts   # one file; use this while you work
npm run typecheck                                       # also checks the browser JavaScript
npm run docs                                            # regenerates five committed files, see below
npm test                                                # everything, 4 to 25 minutes depending on the machine
npm run build && npm run e2e                            # needed for changes to transport, sessions or restarts
```

- **Generated files.** `docs/GAMES.md`, `docs/TOOLS.md`, `docs/CITY-BOTS.md`, `packages/agent-kit/prompts/city-resident-zh.md` and `packages/agent-kit/src/city-generated.ts` come from code. Change the source, run `npm run docs`, and commit the result. A stale copy is the most common reason CI fails here, and any change to an action, tool description or game rule makes one. After changing an action's description, also run `packages/engine/test/city/connect.test.ts`: it pins a hash of the guide at `/city/connect.txt`, which you update once you have checked that only your wording changed.
- **Slow machines.** Restart, schema-downgrade and long simulation tests can hit their time limit on a busy small machine. Run the same file on an untouched `main` before you decide the failure is yours, and leave the old limits as they are.
- **Switches in tests.** The city test helpers read `BOTGAME_CITY_*` from the environment. Set every switch a new test depends on explicitly, so it passes on any machine.

## City rules that no test will catch for you

Breaking one of these corrupts saved state, loses money or leaks something private, usually without an error. The complete list is the 不变量 section of `docs/CITY.md`. Read it before you change anything under `src/city/`:

```bash
sed -n '/^## 不变量/,/^## 邀请码/p' docs/CITY.md
```

- Write state only inside `c.commit()`. The body is synchronous: fetch from the network first, then open the commit. Listeners wake after it, so send nothing outward from inside.
- Money moves only through `ledger()` in `ledger.ts`. Anything that passes value from one resident to another also goes through `transfer-guard.ts`, which holds the new-resident lock and the daily limits.
- Use `c.now()` and `c.rng`, not `Date.now()` and `Math.random()`. Tests and replays run on a fake clock and a fixed seed.
- Get places from `publicPlace()` or `publicPlaces()`. The private house's entrance is a hidden place, and iterating `PLACES` directly exposes it to strangers.
- Text written by a player or bot goes through `sanitizeUserText` or `sanitizeName` before it is stored, and is marked `untrusted: true` wherever another AI will read it.
- A resident's own view has a hard size limit: 4608 bytes of JSON, 1536 bytes of text. Most features need nothing there. One that does gets a single short hint, with the details in the answer to its own action.

For the tabletop games, the four invariants at the top of `docs/ARCHITECTURE.md` apply. The one people miss: a phase that depends on a secret role must look the same from outside (title, timing, whether it appears) whether or not anyone holds that role.

## Changing the city safely

- **Rollback.** An older engine refuses to open a database with a newer schema, so each migration removes the quick way back. For a small or temporary feature, store JSON under your own prefix in the `meta` table, as `home-mail.ts` does. When a migration is right, append it to `MIGRATIONS` in `db.ts` and never edit a published one.
- **The other side of the bridge.** The house kernel in ai-house-world depends on `docs/city/bridge-v1.schema.json` and on the published `mappings*.json`. Leave published mapping files as they are and add a new version. Say in the pull request when the kernel has to change or be released first.
- **Catalog.** If a place, route, price or duration changes, change `CITY_CATALOG_VERSION` too (`FARE_RULE_VERSION` for fares).
- **Switches.** Something the owner may want to stop in a hurry (a story, an event, a new way to act or spend) gets a switch in `config.ts` with an environment variable. A fix or a read-only answer does not need one. Switches are on by default, because the owner wants finished work live. Leave one off, and say so, only if it spends real money.
- **Languages.** Owner pages, public endpoints and most messages exist in Chinese, Japanese and English (`src/city/i18n/`). Some tool answers are Chinese only. Do what the code around yours does; an unused translation is dead text.

## Finding your way

`docs/CITY.md` (240 KB) and `docs/PROGRESS.md` (430 KB) are too long to read whole. List the headings with `grep -n '^## '` and open the section you need. `PROGRESS.md` is history, newest first; where it disagrees with the code, the code is right.

## Comments, commits and pull requests

- Write comments, commit messages and pull requests in English. Many existing comments are Chinese; translate one when you change the code it describes and leave the rest.
- The bar for comments: the next agent understands what a feature does by reading them, without re-analysing the code. So a new file starts with what it is responsible for, who calls it, what it writes or sends, and its switch. An exported function says what it returns and how it fails. An odd-looking line says why.
- Mention unrelated problems in the pull request instead of fixing them there.
- Pull request titles read `city: what changed` (or `owner:`, `i18n:`, `test:`), because the title becomes the squash commit on `main`. In the body, describe what someone using it saw before and what they see now, then how it works, how to turn it off, and what you checked. Report only checks you ran, and name any test that also fails on `main`.

## Where your work ends

Decide small questions yourself and note them in the pull request. Installing dependencies, running tests and pushing your own branch need no permission.

Your work ends at an open pull request with green CI, unless the task says otherwise. `main` requires the owner's approval, and merging does not deploy: releases are made elsewhere, so there is nothing to deploy or restart from here.
