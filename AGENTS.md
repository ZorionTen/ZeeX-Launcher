# Repository Guidelines — ZeeX Launcher

## What this is

`ZLauncher.exe` — the pre-flight panel for the ZX build: an Electron app that keeps the launch
settings and starts `<game>\zx\ZX.exe`. It contains **no game files** and no engine binaries; it
only configures and launches them.

## Rule 0: a review after every touch

**After touching any file — renderer, main process, layout JSON, packaging config, README —
run the `reviewer` agent over the change before calling it done or committing to `main`.**
No exceptions for "small" edits: a one-word spawn flag shipped a launcher that started the
game with its window hidden, and a missing `latest.yml` broke self-update for a day.

- Review the **diff**, not the intent: give the reviewer the files and the claim.
- `FIX FIRST` means fix, then review again. Only `SHIP` counts as done.
- Review before committing.

## Never commit

- Game files, engine binaries (`zx\ZX.exe`, `larp.exe`), or anything derived from the dump.
- Tokens (`gh-token.txt`), user paths, logs, screenshots of the game.
- Build output: `dist/`, `node_modules/` (already ignored).

## Hard rules for the app

- **Nothing blocks the first paint.** The window shows in ~0.25 s (installed) / ~1.7 s
  (portable); network and disk work happens after it is up.
- **Never spawn the engine with `windowsHide`** — the flag hides the title's own window.
  Spawn `detached`, and let the engine free its console (`LARP_NO_CONSOLE=1`).
- **The panel's rows are launcher state**, kept in `launcher.json` and applied as the spawn
  environment. larp has no settings file the panel can write (its `data\<title>\settings.ini`
  belongs to the in-game menu). Save writes `launcher.json`; Play builds the `LARP_*`
  environment from the panel's current values.
- **Only the player's clicks change the rows**, and Save is off while nothing differs.
- **Every `LARP_*` name the panel sets must have a reader in the engine tree**
  (`apps/larp/src`, `crates/larp-*`). Check before adding a row; a name that nothing reads
  silently pins nothing. Keep `layout.json` the single source of tabs, rows, labels and choices.
- **The engine lives in `<game>\zx\`**, never beside the title: the game ships an old
  `msvcp140.dll` and Windows resolves a DLL from the executable's own folder first.
- **Never ask the player to run an admin command.** The launcher checks NVIDIA's shader-heap
  profile with the engine's non-elevated `nv-profile`, and runs the one elevated
  `nv-profile --mb 1024 …` itself through `Start-Process -Verb RunAs` (once per session;
  declining leaves Play working).
- **The launcher updates itself** (`electron-updater`, NSIS); every release must publish
  `latest.yml` next to the setup exe, or the check cannot see it.
- The portable does not self-update; its button opens the release page.

## Build and release

```
npm test          # unit tests
npm run dist      # NSIS setup + portable + latest.yml
```

`npm run dist` needs Windows for the NSIS target (on Linux electron-builder runs the generated
installer through wine; without wine, build only the portable). Bump `version` in
`package.json`; upload the setup, the portable, `latest.yml` and the checksums to a GitHub
release. Deploy the portable beside the game for the local machine.

## Pending for the next build

Things already in the tree that only take effect once a build ships. Clear a line when its build
is released, not when the code lands.

1.0.12: the **Frame generator** row (MVFG default), sharpness off by default, and the Play log
capture (`%LOCALAPPDATA%\larp\logs\launcher-play.log`) — built and deployed beside the game, not
yet on the release page.
1.0.13: the streamed engine download and the DETAILS card's **Engine update** row (percent,
`Updating…`, `Updated — installs on next play`) — pending its build.
1.0.14: the DETAILS area's **ENGINE** and **LAUNCHER** cards (install record, local timestamps,
per-card **Check again**) — pending its build.
