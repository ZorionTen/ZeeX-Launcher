# ZeeX — VI Launcher

A small Electron panel that keeps the ZeeX engine's launch settings and starts the game. The
rows are **launcher state** in `launcher.json`, applied as `LARP_*` environment variables when
**Play** starts the engine; larp has no settings file the panel can write (its
`data\<title>\settings.ini` is the in-game menu's).

## Download

| Build | What it is | Time to appear |
| --- | --- | --- |
| `ZeeX-Launcher-Setup-1.0.10.exe` | **Installer (recommended).** Installs for the current user (folder is chosen during setup), with desktop and Start-menu shortcuts; uninstall from Apps & features. | **~0.25 s** (measured: 215 ms to visible, 273 ms to painted) |
| `ZLauncher.exe` | Portable: no install, runs from anywhere. Unpacks itself to `%TEMP%` on every start; shipped uncompressed (`compression: store`) so that unpack is a copy, not a decompression. | **~1.7 s** (measured: 1.4 s unpacking, 1.65–1.74 s to visible, 2.05–2.45 s to painted) |

Both write the same file — `<home>\launcher.json` — and neither keeps anything beside the
executable. A `layout.json` next to `ZLauncher.exe` overrides the panel shipped inside the app;
the installed build uses the embedded copy (its install folder has no `layout.json`).

The portable is much bigger than the installer (300 MB against 96 MB): the unpack is what costs
time, and an uncompressed payload is copied rather than decompressed. Extracting the unpacked
folder once by hand (and launching from there) is the fastest no-install route (~0.25 s), but it
is not shipped as a download.

## Where it writes

The launcher's own folder is `%LOCALAPPDATA%\darner\` (or `ZEEX_HOME`, if set). The name is kept
from earlier versions so the game folder and the window position carry over. The engine's
folders are its own and are never moved or written by the launcher:

| File / folder | Owner | Purpose |
| --- | --- | --- |
| `%LOCALAPPDATA%\darner\launcher.json` | launcher | Game folder, window bounds, the panel's rows, update record, custom command, toggles. |
| `%LOCALAPPDATA%\darner\game-dir.txt` | launcher | The chosen game folder, shared with other tools. |
| `%LOCALAPPDATA%\darner\gh-token.txt` | launcher | Optional GitHub token for the engine release check. |
| `%LOCALAPPDATA%\victory\` | engine | NVIDIA models (`nvidia-sdk\Streamline\bin\x64`). |
| `%LOCALAPPDATA%\victory\save-safe\` | launcher + `zx-save-safe.sh` | The save store: snapshots of the live saves, `manifest.txt` per snapshot, and the shared `.lock`. |
| `%LOCALAPPDATA%\larp\` | engine | Its own data, saves, settings and logs. |
| `<game>\cache\` | engine | Derived cache: shaders, pipelines, images and the dstorage store (`LARP_CACHE_DIR` points here, keeping it on the game's drive). |
| `%LOCALAPPDATA%\larp\logs\launcher-play.log` | launcher | The engine's stdout and stderr from the last Play, truncated at each launch, with the launcher's own first line (time, command, build, game folder). The log it replaces is kept as `launcher-play-previous.log`. |
| `<game>\zx\` | engine | `ZX.exe` and the staged updates. |

The game folder is read from `launcher.json`, then `game-dir.txt`, then the folder the earlier
build kept (%LOCALAPPDATA%\victory), then its old `panel.ini`; with nothing found the first-run
picker asks for `game_scarlett_master.exe`.

## First run: the game executable

The first start asks **where the game is**: point at `game_scarlett_master.exe` in your own dump,
and the folder it is in becomes the game folder. The panel stays behind a modal until that is
answered or put aside; the header's **Choose game…** link opens the same picker. A file of
another name is refused ("That is not the game executable — the engine runs
`game_scarlett_master.exe`") and the picker opens again. Cancelling leaves the panel open with
"Not chosen yet" and Play off.

`zx\ZX.exe` is not required in that folder: choosing a folder without it starts the update check
at once, downloads the engine into `zx\` and installs it there ("Downloading the engine…", then
"The engine was installed; Save and play starts it."), so Play works without a restart. If the
download cannot be made — no network, a failed digest — Play stays off and the status says why;
a staged `zx\ZX.exe.new` from an earlier run is installed at the next start.

## When things are saved

The panel's rows are written **only** by **Save** or **Save and play**, into `launcher.json`.
Editing a row changes the panel, not the file, until one of those is pressed; the
unsaved-changes marker and the disabled/enabled Save button follow exactly that difference.

Launcher settings apply **immediately**: the auto-update and developer toggles are stored as soon
as they are flipped, and the custom command is stored on every keystroke (and on change/blur).
Save and play reads the command field at the moment of the click, so a value typed just before
the click is the one that launches.

**Play** applies the panel's current rows (saved or not) as the child's environment, so a preset
can be tried without saving it.

## Save manager

The sidebar's first page is the **Save manager**, with a **SETTINGS** label and line under it
separating it from the settings pages (Graphics, Advanced, Dev when developer mode is on, and
Launcher). It reads the live saves when
the page opens — never during the window's first paint — and draws two cards:

- **Active saves** — one row per save container the game is writing
  (`%LOCALAPPDATA%\larp\data\<title id>\saves\<xuid>\<config>\<container>~<hash>\v<N>`): the title
  from the container's `ASAV` header, slot name and slot number, newest version, completion %,
  saved time (the header's `0x020` Unix time, never the directory mtime) and size. Saved time is
  relative while recent — `N minutes ago`, `N hours and M minutes ago`, `Yesterday at HH:MM:SS`,
  `2 days ago` — and exact local `YYYY-MM-DD HH:MM:SS` after that. Date-time and completion figures
  use the second accent colour (GTA pink). Only manual
  saves and the autosave (`SARC*`) are listed; the title's `Player` and settings containers stay
  in the tree and in any snapshot, but are not saves. Rows have no buttons: the card header has
  one **Backup**, which prompts for a name (prefilled with the latest active save's title and
  local saved date-time, editable, non-empty) and copies the **whole saves tree** into the store.
- **Backed up saves** — one row per snapshot in the store, showing its title (or `(untitled)`
  for a snapshot with no `title:` line), number of saves in the snapshot, the highest save
  completion (`max <P>%`, omitted when none), file count, size and timestamp (the same relative
  save-row wording as active saves). Legacy
  per-container snapshots from the previous build are listed the same way and stay restorable.
  **Restore** opens a warning that names the backup, the active saves being replaced and the
  `<name>-prerestore` safety copy in the store, with **Cancel** / **Replace all saves** (Enter on
  Cancel, Escape cancels); an invalid snapshot is listed with its reason and has no Restore.

**Restore** replaces the saves root with a snapshot of the full tree (the shell tool's own or a
launcher backup); a legacy single-container snapshot still goes back in place in the container it
came from, and one whose container is no longer in the live tree is refused. Before anything is
replaced, the live copy is snapshotted first (`<name>-prerestore`), so a restore can itself be
undone; the status line names that copy, and names the tree the restore replaced.

Every action refuses while the game runs (the title writes its saves as it plays), refuses a
flattened tree, and refuses a store that is, contains or sits inside the saves root.

### The store

`%LOCALAPPDATA%\victory\save-safe\<UTC stamp>\` — the same store `ZeeX\scripts\zx-save-safe.sh`
writes, and the two tools read each other's snapshots:

| Path | Meaning |
| --- | --- |
| `manifest.txt` | `source:`, `created:`, `files:`, `bytes:`, optional `title:` (launcher backup name, sanitised to 120 chars), then one `<sha256>  <relative path>` line per file, sorted. Written last, so a half-written snapshot never appears. |
| `scope: container=<dir>` | Legacy only: snapshots made by the previous launcher build hold one container. The shell tool refuses to restore one; the launcher restores it in place only. **No scope line means the whole saves tree.** |
| `.lock/` | One writer at a time, across both tools: the directory exists while a backup or restore runs, `pid` inside names the holder, and a lock older than ten minutes is stale — it is broken, with a line saying so. |

`restore` verifies the counts **and every hash** before it writes, builds the new tree in a
dot-named sibling of its target and swaps it in by rename, and puts the old tree back if that
rename fails. The tree a restore replaced is kept (`restore-old-<stamp>`, in the store or beside
the saves when the store is on another filesystem) and its exact path is in the status line.

## What it starts

**Save and play** runs, with the game folder as the working directory:

```
zx\ZX.exe run "<game>\game_scarlett_master.exe" --execute --console series-s
```

(or `--console series-x`, from the console card). The engine lives in `zx\` because the game
ships an old `msvcp140.dll` and Windows resolves a DLL from the executable's own folder first;
the title path is still the one in the game folder, so its data files are found from there.

The child's environment is exactly the panel, with every `LARP_*` in the launcher's own
environment removed first. Always set:

| Variable | Value | Why |
| --- | --- | --- |
| `LARP_NO_CONSOLE` | `1` | The engine closes the console window a detached start gives it before it makes any window of its own. |
| `LARP_SHADER_REPLACE` | `<game>\shader-replace` | Mandatory: the engine refuses to start without a replacement shaders folder. |
| `LARP_DLSS_PATH` | `%LOCALAPPDATA%\victory\nvidia-sdk\Streamline\bin\x64` | Where larp loads the NVIDIA models from. |
| `LARP_CACHE_DIR` | `<game>\cache` | Where larp keeps derived data (shaders, pipelines, dstorage), beside the game instead of the system drive. |
| `LARP_PROMPTS` | `auto` | Dynamic button prompts following the last device used (keyboard/mouse or pad); the custom prompt atlas is off. |

And from the rows (Graphics):

| Variable | Values | Notes |
| --- | --- | --- |
| `LARP_RESOLUTION` | `3840x2160`, `5120x1440`, `3440x1440`, `2560x1440`, `1920x1080`, `1664x936`, `1280x720` | Output size: window, back buffers and the targets sized from it. |
| `LARP_DISPLAY_MODE` | `borderless`, `windowed` | Borderless fullscreen (the engine queues the same mode for `fullscreen`/`exclusive`) or a movable window. Unset is windowed; the panel always sets it. |
| `LARP_DOF` | `on`, `off` | The title's depth-of-field blur on objects outside the camera's focus. Default `on`; `off` removes the blur. Game build 1.0.2.1 only. |
| `LARP_HEAT_HAZE` | `on`, `off` | The title's heat-haze distortion over hot air and exhaust. Default `on`; `off` removes it. Game build 1.0.2.1 only. |
| `LARP_VIGNETTE` | `on`, `off` | The darkened corners and edges of the picture, also when aiming or moving fast. Default `on`; `off` removes them. Game build 1.0.2.1 only. |
| `LARP_COLOR_FILTER` | `on`, `off` | Layer-side natural-light color correction to the scene (not the HUD), removing the title's warm yellow-green tint. Default `off`; `off` leaves the title's own picture untouched. |

And from the rows (Advanced):

| Variable | Values | Notes |
| --- | --- | --- |
| `LARP_UPSCALER` | `off`, `dlss`, `fsr` | The tree also accepts `dittosr`, which needs its own folder and ini; the panel does not offer it. |
| `LARP_UPSCALER_SCALE` | `native`, `ultra quality`, `quality`, `balanced`, `performance`, `ultra performance` | The spaces are part of the accepted names. |
| `LARP_FRAME_GENERATION` | `off`, `2x`, `3x`, `4x`, `5x`, `6x` | Needs an upscaler. `2x` is one generated picture per title frame, `6x` is five. |
| `LARP_FRAME_GENERATOR` | `dlss`, `fsr`, `mvfg`, `ditto` | The panel's default is `mvfg`, the layer's own: DLSS needs an RTX 40 or newer, FSR needs AMD's frame-generation runtime, DittoSR needs its ini. |
| `LARP_FRAME_RATE` | `30`, `40`, `60` | The engine has no "none" choice in its menu; leaving it unset is the only uncapped state, and the panel always pins one. |
| `LARP_SHARPENING` | `0`…`1` (a float) | 0 is off, and is the panel's default (the bench launchers' value). |
| `LARP_SAFE_MODE` | `1` | Checkbox, off by default: starts with no mods, frame generation off, windowed, a separate safe pipeline cache and conservative budgets. |

A **component** row is the one exception: it sets no variable. **Play** installs or removes its
files beside the engine instead — the list lives in `electron/component.js`, the receipt it writes
is `<game>\zx\.zeex-upscaler.json`, and a copy that cannot be made is a status line, never a
failed launch (the game then runs unaccelerated).

The game is started detached, with `windowsHide` **off**: a hidden start
(`STARTF_USESHOWWINDOW`/`SW_HIDE`) is inherited by the game's own top-level window, which then
never appears. Detached also keeps the game out of the launcher's process group, so closing the
launcher does not close it.

A custom launch command (developer mode) runs `cmd.exe /c <text>` in the game folder instead of
the `zx\ZX.exe` line, with the same environment.

The engine's stdout and stderr are captured to
`%LOCALAPPDATA%\larp\logs\launcher-play.log`, truncated at each launch (the folder is made if it
is missing). Before it is truncated, the log already there is renamed to
`launcher-play-previous.log`, so the session before a launch is never erased by it — one previous
run is kept, and the rename is one `fs.renameSync` that a failed launch does not depend on. The
launcher opens the file, writes its own first line (time, command, build, game
folder) and hands the same descriptor to the child as both streams: no pipe to drain, nothing
added to the launch, and the detached start is unchanged. A log that cannot be written never
stops a launch.

## GPU setup (NVIDIA)

NVIDIA's driver keeps each application's compiled pipelines in a 512 MiB shader heap by default;
the title can exhaust it and lose the GPU with `0x887A0005` after a few minutes. The fix is the
per-application profile **Larp (shader heap)** at 1024 MiB. The profile is keyed by executable
**name**, and the engine's name changes (`larp.exe`, `ZX-larp.exe`, `ZX.exe`), so the launcher
checks and repairs it — the player is never asked to run an admin command.

- **Check (no admin):** on each start, and after an engine install or update, the launcher runs
  `<game>\zx\ZX.exe nv-profile` and reads the `ZX.exe` line. It looks for
  `profile "Larp (shader heap)", shader heap 1024 MiB` (or larger, e.g. 2048).
- **Fix (one UAC prompt):** when `ZX.exe` is not covered at 1024 MiB, the launcher runs once
  `<game>\zx\ZX.exe nv-profile --mb 1024 --exe larp.exe --exe ZX-larp.exe` elevated via
  PowerShell `Start-Process -Verb RunAs`, then re-runs the query to confirm. The engine adds its
  own current name (`ZX.exe`) to the profile, so the check covers all three names.
- **Declining** the prompt is not an error: the launcher says **“GPU setup skipped — the game may
  crash after a few minutes”** and Play still works. The automatic elevation happens at most once
  per session; the **Set up** button retries on the player's press. Play never waits for the
  prompt: the check/fix runs in the background, the DETAILS row reads “waiting for the admin
  prompt…”, and the launch goes ahead.
- **Where it shows:** the **DETAILS** card has a **GPU shader heap** row — `1024 MiB (set)`,
  `not set — Set up`, or `skipped`. On a non-Windows system or a PC without an NVIDIA driver it
  reads `not needed` and nothing is queried or elevated.

## The rows

Graphics is the picture page:

| Row | Variable | What it sets |
| --- | --- | --- |
| Console mode | `--console` | The render profile the title picks: Series S (lighter scene, lower render size and effects; the matched partner for a 1080p output) or Series X (stock level of detail, heavier effects, ~10 GB of title memory; pairs with 1440p and leaves little headroom on a 12 GB card). |
| Output resolution | `LARP_RESOLUTION` | 1080p, 1440p, 4K, the ultrawide sizes, 936p or 720p. |
| Display | `LARP_DISPLAY_MODE` | Fullscreen (borderless) or windowed. `fullscreen`/`exclusive` resolve to the same borderless mode and are not offered separately. |
| Depth of field | `LARP_DOF` | On (default) or off: the title's depth-of-field blur on objects outside the camera's focus. Game build 1.0.2.1 only. |
| Heat haze | `LARP_HEAT_HAZE` | On (default) or off: the shimmering distortion over hot air and exhaust. Game build 1.0.2.1 only. |
| Vignette | `LARP_VIGNETTE` | On (default) or off: the darkened corners and edges of the picture, also when aiming or moving fast. Game build 1.0.2.1 only. |
| Color filter | `LARP_COLOR_FILTER` | Off (default) or on: a layer-side natural-light color correction to the scene (not the HUD), removing the title's warm yellow-green tint. |

Advanced carries the upscaling, frame-generation, timing and startup settings:

| Row | Variable | What it sets |
| --- | --- | --- |
| Upscaler | `LARP_UPSCALER` | The title's own (off), DLSS or FSR. |
| Upscaler scale | `LARP_UPSCALER_SCALE` | native, ultra quality, quality, balanced, performance, ultra performance. |
| Accelerated upscaler | — (component) | Faster upscaler kernels at the same render size, installed into `zx\` at Play and removed when off. Off is the default; RTX 20 or 30 series with driver R580 or newer, elsewhere it does nothing. |
| Frame generation | `LARP_FRAME_GENERATION` | off, 2x–6x (one to five generated pictures per title frame). |
| Frame generator | `LARP_FRAME_GENERATOR` | MVFG (the layer's own, default), DLSS (RTX 40 or newer), FSR (its runtime), DittoSR (its ini). |
| Frame rate | `LARP_FRAME_RATE` | 30, 40 or 60. |
| Sharpness | `LARP_SHARPENING` | 0 (off, the default) to 1 after the upscale. |
| Safe mode | `LARP_SAFE_MODE` | Checkbox, off by default: starts the game with optional pieces off (no mods, frame generation off, windowed, separate safe pipeline cache, conservative budgets). |

A choice that may break on a typical card carries a small amber **EXPERIMENTAL** badge, and the
badge's tooltip says why: 4K and the two ultrawides (video memory), FSR as the upscaler and FSR
or DittoSR as the frame generator (a runtime that may not be installed). The badge only ever
labels a choice: nothing is blocked, and a row with no marked choice keeps the plain dropdown.

Developer mode adds **Dev**, with the diagnostics that have a reader in this tree:

| Row | Variable | What it does |
| --- | --- | --- |
| Log filter | `LARP_LOG` | `info` (default, unset), `debug`, `warn`, `error`. Debug/trace only show in a diagnostics build. |
| Performance overlay | `LARP_PERF_OVERLAY` | Off, small (`mini`) or medium (`1`). |
| Shaders dumped to disk | `LARP_SHADER_SAVE` | Writes each shader and its translation to `<game>\shaders-dump`. |
| D3D12 debug layer | `LARP_D3D12_DEBUG` | Validation layer where the SDK has it. |
| Card times | `LARP_CARD_TIMES` | Per-frame card time by what ran, at exit. |
| Name GPU objects | `LARP_NAME_OBJECTS` | Names objects so a crash report or capture says which one failed. |
| Diagnostics | `LARP_SHOWS` | The engine's descriptor and streamed-texture checks, written to the play log. A checkbox, off by default: set to `1` only while ticked, absent when off. While ticked it also sets `LARP_LOG` to `larp_gpu::descriptor=debug,larp_gpu::finals=debug,larp_gpu::mips=debug,info` (unless the log filter row or the player's environment already sets one). Slower; for support. |

Rows of the old Darner panel that were replaced: the DLSS mode and its fixed internal heights
(now the engine computes the render size from the upscaler and scale), the output resolution,
frame generation, frame rate, and sharpness.

Rows that were dropped: texture detail, texture memory share, wait-for-missing-pipelines (and
the held-frame limit it wrote), the shader optimiser mask, pre-render ahead, fullscreen, mouse and
keyboard, vehicle auto-centre and the on-screen stats line.
Most have no reader in this tree (texture room, waits, the bisect-only shader mask, sweep-ahead);
the rest (`LARP_TEXTURE_DETAIL`, `LARP_CONTROLS`, `LARP_VEHICLE_AUTO_CENTER`,
`LARP_DISPLAY_MODE`) exist but are not part of the requested panel, and the stats line is replaced
by the layer's own performance overlay.

## Updates

The launcher updates itself (installed build only): a few seconds after the window appears it
asks GitHub for the newest release of `ZorionTen/ZeeX-Launcher`, never blocking the window. The
**Launcher** item in the sidebar keeps the running version right-aligned (`v1.0.10`); when an
update exists, a second line appears under the label — **`Update available`** in accent
`#22B8FF` at 8pt — and the item grows taller. Once the download is done the second line reads
`Restart to update`. The version stays on the first line throughout, and the label ellipsizes
before either of them would. The **DETAILS** card on that page shows the running version, the
newest one, and an **Update** button. The download starts only when that button is pressed;
**Restart to update** (or closing the launcher) installs it and starts the new version. **Check
again** asks on demand.

The **portable** build has no installer to run, so it does not update itself: the same card asks
the GitHub API what the newest tag is and its button opens the release page. Download the new
portable by hand.

The version shown in the card (`ZeeX Launcher 1.0.10`) is `app.getVersion()`, so a stale install
is visible at a glance. The engine's own check is separate.

The engine check looks at the latest release of `ZorionTen/ZeeX` and expects an asset named
`ZX.exe`. It downloads to `<game>\zx\ZX.exe.new`; the next play swaps it in, keeping the previous
build as `zx\ZX.exe.bak`. A hand-staged `zx\ZX-pending.exe` is installed the same way on the next
launch. The repository constant lives in `electron/updater.js`. `ZorionTen/ZeeX` is public, so
no token is required; one can still be given in `gh-token.txt` or `ZEEx_GH_TOKEN` for a
rate-limited network.

The download is streamed, so the **DETAILS** card is never silent while it runs: an **Engine
update** row appears with the whole percent (`42 %`), or `Updating…` when the server sends no
`content-length`. It becomes `Updated — installs on next play` once the bytes are verified, or the
check's own failure line (in the same warm red as the footer) when the transfer or the check
fails; either way the row goes away when the next check starts, and the card is untouched while
nothing is downloading. Progress is pushed at most four times a second, and nothing about it
blocks **Save and play**.

The Launcher page also carries an **ENGINE** card and a **LAUNCHER** card beside **DETAILS**.
Neither invents a value. `zx\ZX.exe` has no version resource, so the ENGINE card names the build
from the `update` record the check writes into `launcher.json` (the release tag, its sha256, and
when it was downloaded), shows the newest release the last check found, the file's size, and — when
there is no record — the file's own modified time, with the tooltip saying that is what it is. A
value nobody recorded reads `unknown`. The LAUNCHER card shows `app.getVersion()`, the newest
release the self-update check found (reported even when it is the same build), and `never` for its
install date: the NSIS installer and the portable record none, and the tooltip says so rather than
guessing from a file time. Each card has its own **Check again** — the same engine check and the
same self-update check the startup already runs, never a second implementation — disabled and
reading `Checking…` while that check is in flight. Card dates are local `YYYY-MM-DD HH:MM`, not
relative wording (the Save manager rows use the relative save-row form above).

**One-time step:** a launcher older than 1.0.4 has no self-updater. Install a 1.0.4-or-newer
setup by hand once; from then on the card keeps it current. Each release must publish
`latest.yml` next to the setup exe (`npm run dist` writes it) — without it the updater cannot see
the version.

## Developer mode

The Launcher page's **STARTUP** card has a **Developer mode** switch, off by default and saved in
`launcher.json` the moment it is flipped (no restart). It only decides what the panel shows; it
never changes the engine's files.

- **Off** the sidebar is **Save manager**, the **SETTINGS** label and line, then **Graphics**,
  **Advanced** and **Launcher**; Graphics and Advanced carry the settings rows above. The custom
  launch command is hidden too.
- **On** the **Dev** page appears (the diagnostics above) with a note that it is for support,
  and the custom launch command appears under **CUSTOM LAUNCH** on the Launcher page.

Rows of a hidden page are not applied: Play builds the environment from the rows on screen, so a
diagnostic the player did not see is not injected.

## Launcher settings

- **Auto update** — checks GitHub for a newer engine `ZX.exe` on start and downloads it into
  `zx\`; the update installs on the next play.
- **Custom launch command** — run a command or `.cmd`/`.ps1`/`.exe` path instead of the
  `zx\ZX.exe run` line, with the game folder as the working directory. Leave the switch off to
  use the normal launch.

## layout.json

The panel is data-driven: `src/layout.json` decides the pages, sections, rows and choices.
`electron/layout.js` parses it and never throws — a broken file shows an error banner, and
individual bad rows are dropped and named in the banner while the rest still work.

A `layout.json` placed **beside** `ZLauncher.exe` overrides the copy embedded in the app, so the
panel can be adjusted without rebuilding. If no file is beside the exe, the embedded
`src/layout.json` is used as the fallback (this is also what happens in `npm start`).

Schema:

- `pages[]` — `title`, `subtitle`, optional `subtitles` (a map from console value to subtitle),
  optional `console`, optional `group`, `saves` and `dev` (developer-mode-only page), and
  `sections[]`.
- `group` — `"save"` or `"settings"` (the default). The sidebar draws the **SETTINGS** label and
  line where the group changes, so the Save manager stands alone above the settings pages.
- `saves: true` — the page is the **Save manager**: the renderer draws its two cards (active saves
  and backed-up saves) instead of rows, and the page holds no `sections`.
- `sections[]` — `title`, optional `hint`, and `rows[]`.
- `rows[]` — `key` (the `LARP_*` variable the row sets, a component row's own launcher key, or
  `console` for the console card), `label`, `note`, `default`, optional `when`, optional
  `variants`, `choices[]`, and optional `type` (`select`, the default, `toggle` or `component`),
  `tooltip` and `on`.
- `type: "toggle"` — the row is a checkbox instead of a select: `default` is the off value
  (usually `""`, which leaves the variable unset) and `on` is what ticking it stores. Its two
  values become choices (`off`, then `on`), so it saves and launches like every other row.
  A toggle without a distinct `on` is dropped. `tooltip` becomes the row's hover text.
- `type: "component"` — a select whose value is **launcher state, not a `LARP_*` variable**: the
  key may be any launcher key (`upscaler_accel`), `component` names the entry in
  `electron/component.js` (`upscaler`), and **Play** installs that entry's files into `<game>\zx\`
  when the value is on and removes them when it is off. Its `choices[]` are read like a select's
  (including `experimental`), a row without a `component` id is dropped, and nothing about it is
  written to the child's environment. Off is the default so a measured, third-party path is never
  on by accident.
- `console` — one radio-style control per page: `key`, `title`, `default`, and `options[]` of
  `{ value, label, detail }`. It becomes the `--console` switch, not an environment variable.
- `when` — `{ "key": "LARP_…", "equals": "value" }` or `{ "in": ["a", "b"] }`. A row is shown only
  while the condition holds; the same test runs in the main process before Play builds the
  environment.
- `variants[]` — `{ when, note }`; the first matching variant replaces the row's note. A variant
  without a usable `when` is dropped.
- `choices[]` — `{ value, text }`. Every choice's `value` is what the row stores and what Play
  sends, so the accepted spellings above are the values.

## Build

```sh
npm i
npm start        # run the app
npm test         # unit tests (node --test)
npm run dist     # Windows builds -> dist/ZeeX-Launcher-Setup-<version>.exe and dist/ZLauncher.exe
```

The NSIS installer needs Windows (or wine on Linux/macOS: electron-builder runs the generated
installer once to extract its uninstaller). Without wine, build just the portable with
`npx electron-builder --win portable`.

Every start writes `startup.json` beside `launcher.json`: the times from process start to
`whenReady`, window creation, `did-finish-load`, `ready-to-show`, `show()` and the first paint.
`--measure` closes the launcher shortly after that frame, so the numbers can be taken without
touching the window. The window is opened before the game folder, `launcher.json` and any update
check are looked at, and shows only once its first frame is painted, on the app's own `#04070B`
background.

`--play-once` is a verification hook: it saves the panel, starts Play once, writes
`play-once.json` beside `launcher.json` (game folder, engine path, result) and quits; the game is
detached and stays up. It is used to prove a build starts `zx\ZX.exe` with the right environment.

`npm start -- --shots` captures the page screenshots used for review into `shots/`.
