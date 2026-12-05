'use strict';

// Asking for the game: the player points at game_scarlett_master.exe, and the folder it is in
// becomes the game folder. A file with another name is refused by name and the picker opens
// again, so the panel never takes a folder that only looks like one.
//
// Everything here is given its dialogs from the main process, so the loop can be driven by a
// test without a window or a real file dialog.

const config = require('./config');

// `openFile()` resolves to a path, or '' when the player cancelled.
// `inform(message)` shows a refusal. Resolves to { ok, dir, cancelled, error }.
async function askForGame({ openFile, inform, validate = config.gameDirFromExe }) {
  for (;;) {
    let file = '';
    try {
      file = (await openFile()) || '';
    } catch (error) {
      return { ok: false, dir: '', cancelled: true, error: '' };
    }
    if (!file) return { ok: false, dir: '', cancelled: true, error: '' };
    const check = validate(file);
    if (check.ok) return { ok: true, dir: check.dir, cancelled: false, error: '' };
    await inform(check.error);
  }
}

module.exports = { askForGame };
