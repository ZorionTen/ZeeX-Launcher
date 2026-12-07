# Repository Guidelines — ZeeX Launcher

## What this is

`ZLauncher.exe` — the pre-flight panel for the ZX build: an Electron app that writes the
engine's settings/launcher state and starts `ZX.exe`. It contains **no game files** and no
engine binaries; it only configures and launches them.

## Rule 0: a review after every touch

**After touching any file — renderer, main process, layout JSON, packaging config, README —
run the `reviewer` agent over the change before calling it done or committing to `main`.**
No exceptions for "small" edits: a one-word spawn flag shipped a launcher that started the
game with its window hidden, and a missing `latest.yml` broke self-update for a day.

- Review the **diff**, not the intent: give the reviewer the files and the claim.
- `FIX FIRST` means fix, then review again. Only `SHIP` counts as done.
- Review before committing.

## Never commit

- Game files, engine binaries (`ZX.exe`, `larp.exe`), or anything derived from the dump.
- Tokens (`gh-token.txt`), user paths, logs, screenshots of the game.
- Build output: `dist/`, `node_modules/` (already ignored).

## Hard rules for the app

- **Nothing blocks the first paint.** The window shows in ~0.25 s (installed) / ~1.7 s
  (portable); network and disk work happens after it is up.
- **Never spawn the engine with `windowsHide`** — the flag hides the title's own window.
  Spawn `detached`, and let the engine free its console (`DARNER_NO_CONSOLE`/`LARP_NO_CONSOLE`).
- **Only the player's clicks write the engine's settings**, and only rows that changed.
- **The launcher updates itself** (`electron-updater`, NSIS); every release must publish
  `latest.yml` next to the setup exe, or the check cannot see it.
- The portable does not self-update; its button opens the release page.
- Every engine switch the panel writes must exist in the engine tree — check before adding a
  row, and keep `layout.json` the single source of tabs, rows, labels and choices.

## Build and release

```
npm test          # unit tests
npm run dist      # NSIS setup + portable + latest.yml (Windows Node; NSIS needs Windows or wine)
```

Bump `version` in `package.json`; upload the setup, the portable, `latest.yml` and the
checksums to a GitHub release. Deploy the portable beside `ZX.exe` for the local machine.
