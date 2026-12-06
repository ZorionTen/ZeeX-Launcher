# ZeeX — VI Launcher

A small Electron panel that edits the ZeeX engine's settings and starts the game. Values are
written to the same `darner-settings.txt` the in-game F1 menu uses, so either place can change
them.

## Download

| Build | What it is | Time to appear |
| --- | --- | --- |
| `ZeeX-Launcher-Setup-1.0.3.exe` | **Installer (recommended).** Installs for the current user (folder is chosen during setup), with desktop and Start-menu shortcuts; uninstall from Apps & features. | **~0.25 s** (measured: 215 ms to visible, 273 ms to painted) |
| `ZLauncher.exe` | Portable: no install, runs from anywhere. Unpacks itself to `%TEMP%` on every start; shipped uncompressed (`compression: store`) so that unpack is a copy, not a decompression. | **~1.7 s** (measured: 1.4 s unpacking, 1.65–1.74 s to visible, 2.05–2.45 s to painted) |

Both write the same files — `<home>\launcher.json` and the engine's `darner-settings.txt` — and
neither keeps anything beside the executable. A `layout.json` next to `ZLauncher.exe` overrides
the embedded panel for the portable build; the installed build uses the copy inside its `app.asar`
(its install folder has no `layout.json`).

The portable is much bigger than the installer (300 MB against 96 MB): the unpack is what costs
time, and an uncompressed payload is copied rather than decompressed. Extracting the unpacked
folder once by hand (and launching from there) is the fastest no-install route (~0.25 s), but it
is not shipped as a download.

## Where it writes

Everything lives in the engine's home, `%LOCALAPPDATA%\darner\` — unless the player has set
`DARNER_HOME`, which the launcher follows like the engine does. The launcher never sets it: a
`DARNER_HOME` the launcher chose itself would read as "the player picked this folder" to the
engine, and the engine would skip carrying the earlier build's settings over:

| File | Purpose |
| --- | --- |
| `darner-settings.txt` | The engine settings. |
| `launcher.json` | The launcher's own state: game folder, window bounds, update record, custom command, auto-update toggle. |
| `game-dir.txt` | The chosen game folder, shared with other tools. |
| `gh-token.txt` | Optional GitHub token for update checks (only needed if GitHub starts rate-limiting anonymous calls). |
| `nvidia-sdk\` | Where the engine finds NVIDIA's Streamline, DLSS and frame generation files. |

The earlier build kept its files in `%LOCALAPPDATA%\victory\`. On the first start — before
anything is written — the launcher does what the engine's own first start does: that folder is
**moved whole** to `%LOCALAPPDATA%\darner` and left behind as a junction, so the old path still
reaches the saves, cache, NVIDIA files and token. Nothing is created when the folder cannot be
moved (the game is running): the window then says "close the game, then reopen the launcher"
instead of leaving an empty folder that would make the engine skip its own carry-over. A folder
named in `DARNER_HOME` is the player's own and is never moved into.

The game folder is read from the old folder once, when the new folder does not name one yet (its
`launcher.json`, its `game-dir.txt`, then its legacy `panel.ini`).

On a first run — no `darner-settings.txt` yet, but a `victory-settings.txt` in that folder — the
panel shows the old file's values, keys renamed (`VICTORY_` → `DARNER_`, same values), and writes
nothing. Save writes them into `darner-settings.txt`, so a player who saves before the engine's
own carry-over has run keeps their picture settings. The values are shown, not saved: the panel
says there are unsaved changes until Save is pressed, which is exactly true.

## First run: the game executable

The first start asks **where the game is**: point at `game_scarlett_master.exe` in your own dump,
and the folder it is in becomes the game folder. The panel stays behind a modal until that is
answered or put aside; the header's **Choose game…** link opens the same picker. A file of
another name is refused ("That is not the game executable — the engine runs
`game_scarlett_master.exe`") and the picker opens again. Cancelling leaves the panel open with
"Not chosen yet" and Save and play off.

`ZX.exe` is not required in that folder: choosing a folder without it starts the update check at
once, downloads the engine and installs it there ("Downloading the engine…", then "The engine was
installed; Save and play starts it."), so Play works without a restart. If the download cannot be
made — no network, a failed digest — Play stays off and the
status says why; a staged `ZX.exe.new` from an earlier run is installed at the next start.

## When things are saved

Game settings are written **only** by **Save** or **Save and play**. Editing a row changes the
panel, not the file, until one of those is pressed; the unsaved-changes marker shows when
the panel differs from the file.

Launcher settings apply **immediately**: the auto-update toggle is stored as soon as it is
flipped, and the custom command is stored on every keystroke (and on change/blur). Save and
play reads the command field at the moment of the click, so a value typed just before the
click is the one that launches.

The game folder is resolved in this order: `launcher.json` → `game-dir.txt` → the folder the
earlier build kept → nothing. With nothing found the header shows "Not chosen yet" and the
Choose… button. Choosing a folder writes both `launcher.json` and `game-dir.txt`.

A save also writes `DARNER_MENU_SETTINGS_VERSION=2` beside its rows: without that line the
engine reads the file as an older format and asks, at the next start, whether it may drop the
engine switches so its own defaults apply — the very switches this panel sets.

## What it starts

**Save and play** runs, in the game folder:

```
ZX.exe play --set DARNER_PIPELINE_WORKERS=2
```

with one variable added to the child's environment:

| Variable | Value | Why |
| --- | --- | --- |
| `DARNER_UPDATE_CHECK` | `0` | The engine's own release check stays off; the launcher's check is the one update path. |

Nothing else is set. The engine uses `%LOCALAPPDATA%\darner` for its settings, saves and logs,
finds its own `nvidia-sdk`, and carries the earlier build's `%LOCALAPPDATA%\victory` over on its
own — a `DARNER_HOME` in the environment would tell it the folder was chosen and skip that. A
`DARNER_HOME` the player set is passed on untouched (the launcher reads it too).

`DARNER_PIPELINE_WORKERS=2` keeps two shader builds running at a time: the engine's default
(eight) reset the graphics driver once.

The game is started detached, with `DARNER_NO_CONSOLE=1` in its environment: the engine closes the
console window that a detached start gives it before it makes any window of its own, so the player
sees the game, and closing the launcher does not close it. The launcher must not spawn the game
hidden: a hidden start (`windowsHide`) passes the hidden state on to the game's own window, which
then never appears.

## Updates

The launcher updates itself (installed build only): a few seconds after the window appears it
asks GitHub for the newest release of `ZorionTen/ZeeX-Launcher`, never blocking the window. When
one is newer, the **Launcher** item in the sidebar shows a small `UPDATE` badge and the
**DETAILS** card on that page shows the running version, the newest one, and an **Update**
button. The download starts only when that button is pressed; once it is done the badge reads
`RESTART`, and **Restart to update** (or closing the launcher) installs it and starts the new
version. **Check again** asks on demand.

The **portable** build has no installer to run, so it does not update itself: the same card asks
the GitHub API what the newest tag is and its button opens the release page. Download the new
portable by hand.

The version shown in the card (`ZeeX Launcher 1.0.4`) is `app.getVersion()`, so a stale install is
visible at a glance. The engine's own check (`ZX.exe`) is separate and unchanged.

**One-time step:** a launcher older than 1.0.4 has no self-updater. Install
`ZeeX-Launcher-Setup-1.0.4.exe` by hand once; from then on the card keeps it current. Each
release must publish `latest.yml` next to the setup exe (`npm run dist` writes it) — without it
the updater cannot see the version.

## Developer mode

The Launcher page's **STARTUP** card has a **Developer mode** switch, off by default and saved in
`launcher.json` the moment it is flipped (no restart). It only decides what the panel shows; it
never writes to `darner-settings.txt`.

- **Off** the sidebar is **General** and **Launcher**, and General carries the player's rows:
  console profile, DLSS, output resolution, frame generation and its technology, frame rate cap,
  fullscreen, and sharpness. The custom launch command is hidden too.
- **On** the **Advanced** page appears (performance, prompts and input, diagnostics) with a note
  that it is for support, and the custom launch command appears under **CUSTOM LAUNCH** on the
  Launcher page.

Rows of a hidden page are never loaded, so Save cannot write a tuning setting the player did not
see; and a hidden row's line in the file is left exactly as it is.

## Launcher settings

- **Auto update** — checks GitHub for a newer `ZX.exe` on start and downloads it; the update
  installs on the next play. The repository is the `REPO` constant in `electron/updater.js`
  (`ZorionTen/StarX`); the repository is public, so the check needs no token — one can still
  be given in `gh-token.txt` or `ZEEx_GH_TOKEN` for a rate-limited network. Without one GitHub answers
  "not found" and the check is skipped.
- **Custom launch command** — run a command or `.cmd`/`.ps1`/`.exe` path instead of the
  `ZX.exe play` line above, with the game folder as the working directory. Leave the switch
  off to use the normal launch.

## layout.json

The panel is data-driven: `src/layout.json` decides the pages, sections, rows and choices.
`electron/layout.js` parses it and never throws — a broken file shows an error banner, and
individual bad rows are dropped and named in the banner while the rest still work.

A `layout.json` placed **beside** `ZLauncher.exe` overrides the copy embedded in the app, so
the panel can be adjusted without rebuilding. If no file is beside the exe, the embedded
`src/layout.json` is used as the fallback (this is also what happens in `npm start`).

Schema:

- `pages[]` — `title`, `subtitle`, optional `subtitles` (a map from console value to subtitle),
  optional `console`, and `sections[]`.
- `sections[]` — `title`, optional `hint`, and `rows[]`.
- `rows[]` — `key` (must be a `DARNER_` key), `label`, `note`, `default`, optional
  `kind` (`streams` or `dump`, which shortens keep-values to a file name), optional `when`,
  optional `variants`, and `choices[]`.
- `console` — one radio-style control per page: `key`, `title`, `default`, and
  `options[]` of `{ value, label, detail }`. It writes a game setting like a row does.
- `when` — `{ "key": "DARNER_…", "equals": "value" }` or `{ "in": ["a", "b"] }`. A row is
  shown only while the condition holds; the same test runs in the main process before saving.
- `variants[]` — `{ when, note }`; the first matching variant replaces the row's note.
  A variant without a usable `when` is dropped.
- `choices[]` — `{ value, text, set }`. `set` writes extra keys together with the choice, so
  a linked row (for example a DLSS choice also setting the internal render resolution) is
  all-or-nothing: every choice in that row must set the same keys or the row is hidden.
- There are no presets or saved profiles. Every game setting is a row; the file is the state.

### The rows

A page can carry `"dev": true`: it is shown only in developer mode. The player's page is General
and nothing else.

| Row key | What it sets | Page |
| --- | --- | --- |
| `DARNER_MENU_CONSOLE` | Console profile: Series S (1080p) or Series X (1440p). | General |
| `DARNER_MENU_DLSS` | DLSS mode, with `DARNER_MENU_S_RES` (the scene height) written alongside. | General |
| `DARNER_MENU_RES` | Output resolution (Series X only). | General |
| `DARNER_MENU_FRAMEGEN` | Frames shown per one drawn: off, 2x, 3x, 4x. | General |
| `DARNER_MENU_FG_TYPE` | Frame generation technology: FSR 3 or DLSS. | General |
| `DARNER_MENU_FPS` | Frame rate cap; unset is the engine's own, no cap. | General |
| `DARNER_FULLSCREEN` | Borderless fullscreen. | General |
| `DARNER_SHARPEN` | Sharpness after the upscale, 0 to 2 (only with DLSS). | General |
| `DARNER_TEXTURE_QUALITY` | Texture detail: full, high, medium — large textures' host copies made without their top level. | Advanced |
| `DARNER_TEXTURE_ROOM_PERCENT` | Share of the card's memory the texture queue may use. | Advanced |
| `DARNER_PIPELINE_WAIT_ALL` | Wait for each shader instead of dropping the draw. | Advanced |
| `DARNER_SHADER_OPT` | Which clean-up passes run over each translated shader. | Advanced |
| `DARNER_SWEEP_AHEAD` | The memory sweep runs while card work is in flight. | Advanced |
| `DARNER_REPLACE_STREAMS` | Prompt atlas served over the game's own (a file in the settings folder). | Advanced |
| `DARNER_MNK` | Mouse and keyboard input. | Advanced |
| `DARNER_VEHICLE_AUTO_CENTER` | Vehicle camera swings back behind the car (off by default). | Advanced |
| `DARNER_SHADER_SAVE` | Dump every shader and its translation beside the game. | Advanced |
| `DARNER_FPS_LINE` | The frame rate line at the top of the screen. | Advanced |

Rows the engine has no switch for are not offered: the give-up time for a slow shader compile
(`VICTORY_PIPELINE_GIVE_UP_MS`), the texture size cap (`VICTORY_TEXTURE_MAX_DIM`) and the
command trace (`VICTORY_LIST_TRACE`) of the older build.

## Build

```sh
npm i
npm start        # run the app
npm test         # unit tests (node --test)
npm run dist     # Windows builds -> dist/ZeeX-Launcher-Setup-<version>.exe and dist/ZLauncher.exe
```

The NSIS installer needs the build to run on Windows (or wine on Linux/macOS: electron-builder
runs the generated installer once to extract its uninstaller). Without wine, build just the
portable with `npx electron-builder --win portable`.

Every start writes `startup.json` beside the settings: the times from process start to
`whenReady`, window creation, `did-finish-load`, `ready-to-show`, `show()` and the first paint.
`--measure` closes the launcher shortly after that frame, so the numbers can be taken without
touching the window. The window is opened before the game folder, the settings file and any
update check are looked at, and shows only once its first frame is painted, on the app's own
`#04070B` background.

`npm start -- --shots` captures the page screenshots used for review into `shots/`: with
developer mode off `player-general.png` (plus `general-s.png`/`general-x.png` for the profile that
sandbox home names) and `launcher.png`; with it on `dev-advanced.png` and `dev-launcher.png`.

## Updates

The update check looks at the latest GitHub release and expects an asset named `ZX.exe`. It
downloads to `ZX.exe.new` in the game folder and the next play swaps it in, keeping the
previous build as `ZX.exe.bak`. A hand-staged `ZX-pending.exe` is installed the same way on
the next launch. The repository constant lives in `electron/updater.js`.

The latest release, `v2026.12.05.01-zeex`, publishes `ZX.exe` with the SHA-256
`99bd4d6f41f366e695dba060a9653a54cc8596e07298f5d09fa39b254e5526b6`. The check compares the
release's asset and its digest with the record in `launcher.json` and the size of the local
`ZX.exe`, and rejects a download that is not a program, is the wrong size, or does not match
the digest. `ZorionTen/StarX` is public, so no token is required (see above).
