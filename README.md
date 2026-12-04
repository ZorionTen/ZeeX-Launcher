# ZeeX — VI Launcher

A small Electron panel that edits the game's victory settings and starts it. Values are
written to the same `victory-settings.txt` the in-game F1 menu uses, so either place can
change them. The launcher itself ships as a portable `ZLauncher.exe`.

## Where it writes

Everything lives in `%LOCALAPPDATA%\victory\`:

| File | Purpose |
| --- | --- |
| `victory-settings.txt` | The game settings. |
| `launcher.json` | The launcher's own state: game folder, window bounds, update record, custom command, auto-update toggle. |
| `game-dir.txt` | The chosen game folder, shared with other tools. |
| `gh-token.txt` | Optional GitHub token for update checks. |
| `panel.ini` | Legacy settings panel; read once for `game_dir` and never written. |

## When things are saved

Game settings are written **only** by **Save** or **Save and play**. Editing a row changes the
panel, not the file, until one of those is pressed; the unsaved-changes marker shows when
the panel differs from the file.

Launcher settings apply **immediately**: the auto-update toggle is stored as soon as it is
flipped, and the custom command is stored on every keystroke (and on change/blur). Save and
play reads the command field at the moment of the click, so a value typed just before the
click is the one that launches.

The game folder is resolved in this order: `launcher.json` → `game-dir.txt` → legacy
`panel.ini` → nothing. With nothing found the header shows "Not chosen yet" and the Choose…
button. Choosing a folder writes both `launcher.json` and `game-dir.txt`.

## Launcher settings

- **Auto update** — checks GitHub for a newer `ZX.exe` on start and downloads it; the update
  installs on the next play. The repository is the `REPO` constant in `electron/updater.js`.
  An optional `gh-token.txt` (or a `ZEEx_GH_TOKEN` environment variable) raises the GitHub
  rate limit and reaches a private repository.
- **Custom launch command** — run a command or `.cmd`/`.ps1`/`.exe` path instead of
  `ZX.exe play`, with the game folder as the working directory. Leave the switch off to use
  the normal launch.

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
- `rows[]` — `key` (must be a `VICTORY_` key), `label`, `note`, `default`, optional
  `kind` (`streams` or `dump`, which shortens keep-values to a file name), optional `when`,
  optional `variants`, and `choices[]`.
- `console` — one radio-style control per page: `key`, `title`, `default`, and
  `options[]` of `{ value, label, detail }`. It writes a game setting like a row does.
- `when` — `{ "key": "VICTORY_…", "equals": "value" }` or `{ "in": ["a", "b"] }`. A row is
  shown only while the condition holds; the same test runs in the main process before saving.
- `variants[]` — `{ when, note }`; the first matching variant replaces the row's note.
  A variant without a usable `when` is dropped.
- `choices[]` — `{ value, text, set }`. `set` writes extra keys together with the choice, so
  a linked row (for example a DLSS choice also setting the internal render resolution) is
  all-or-nothing: every choice in that row must set the same keys or the row is hidden.
- There are no presets or saved profiles. Every game setting is a row; the file is the state.

## Build

```sh
npm i
npm start        # run the app
npm test         # unit tests (node --test)
npm run dist     # portable Windows build -> dist/ZLauncher.exe
```

`npm start -- --shots` captures the page screenshots used for review into `shots/`.

## Updates

The update check looks at the latest GitHub release and expects an asset named `ZX.exe`.
It downloads to `ZX.exe.new` in the game folder and the next play swaps it in, keeping the
previous build as `ZX.exe.bak`. A hand-staged `ZX-pending.exe` is installed the same way on
the next launch. The repository constant lives in `electron/updater.js`.
