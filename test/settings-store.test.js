'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const store = require('../electron/settings-store');
const { allRows, loadLayout, parseLayout, rowNote } = require('../electron/layout');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-test-'));
}

// The rows the shipped layout.json carries, in file order. The console control writes a game
// setting too, so it is a row here just as it is to the save path.
function shippedRows() {
  const shipped = loadLayout(path.join(__dirname, '..', 'src', 'layout.json'));
  return allRows(shipped.pages);
}

function visibleKeys(rows, values) {
  return rows.filter((row) => store.isRowVisible(row, values)).map((row) => row.key);
}

// One save the way the main process runs it: read, compose, write. Returns the text or null.
function saveOnce(file, rows) {
  const doc = store.SettingsDocument.read(file);
  const values = store.loadValues(doc, rows);
  const baseline = store.loadBaseline(doc, rows);
  const result = composeFor(doc, rows, values, baseline);
  if (!result) return null;
  store.writeFileAtomic(file, result.text);
  return result.text;
}

function row(overrides) {
  return {
    key: 'VICTORY_MENU_FPS',
    label: 'Frame rate cap',
    note: '',
    default: '30',
    emptyIs: null,
    kind: null,
    choices: [
      { value: '30', text: '30', set: {} },
      { value: '60', text: '60', set: {} },
    ],
    setKeys: [],
    ...overrides,
  };
}

const linkedRow = {
  key: 'VICTORY_MENU_S_RES',
  label: 'Resolution and DLSS',
  note: '',
  default: '720',
  emptyIs: null,
  kind: null,
  choices: [
    {
      value: '540',
      text: '540p',
      set: { VICTORY_MENU_S_RES: '540', VICTORY_MENU_DLSS: 'performance' },
    },
    {
      value: '720',
      text: '720p',
      set: { VICTORY_MENU_S_RES: '720', VICTORY_MENU_DLSS: 'quality' },
    },
  ],
  setKeys: ['VICTORY_MENU_S_RES', 'VICTORY_MENU_DLSS'],
};

const waitRow = {
  key: 'VICTORY_PIPELINE_WAIT_ALL',
  label: 'Wait for missing pipelines',
  note: '',
  default: '1',
  emptyIs: '1',
  kind: null,
  choices: [
    { value: '0', text: '0', set: {} },
    { value: '1', text: '1', set: {} },
  ],
  setKeys: [],
};

function composeFor(doc, rows, values, baseline, extra = {}) {
  return store.compose({
    doc,
    rows,
    values,
    baseline,
    gameDir: 'C:\\Games\\GTA6',
    victoryHome: 'C:\\Users\\player\\AppData\\Local\\victory',
    heldOwned: false,
    heldHash: '',
    ...extra,
  });
}

// ---------------------------------------------------------------------------------------
test('dirty tracking: a save with no edits writes nothing', () => {
  const doc = new store.SettingsDocument('# header\r\nVICTORY_MENU_FPS=60\r\n', true);
  const rows = [row()];
  const values = store.loadValues(doc, rows);
  assert.deepEqual(values, { VICTORY_MENU_FPS: '60' });
  const result = composeFor(doc, rows, values, { ...values });
  assert.equal(result, null);

  // And a save path that only writes when compose produced text leaves the file alone.
  const folder = tempDir();
  const file = path.join(folder, 'victory-settings.txt');
  store.writeFileAtomic(file, doc.rawText);
  const before = fs.readFileSync(file, 'utf8');
  const again = composeFor(store.SettingsDocument.read(file), rows, values, { ...values });
  assert.equal(again, null);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('dirty tracking: only the changed row is written', () => {
  const doc = new store.SettingsDocument('VICTORY_MENU_FPS=30\r\n', true);
  const rows = [row()];
  const values = { VICTORY_MENU_FPS: '60' };
  const result = composeFor(doc, rows, values, { VICTORY_MENU_FPS: '30' });
  assert.ok(result);
  assert.match(result.text, /^VICTORY_MENU_FPS=60\r\n$/);
});

// ---------------------------------------------------------------------------------------
test('save model: a fresh file gets every shown row, prompts atlas included', () => {
  const rows = shippedRows();
  const file = path.join(tempDir(), 'victory-settings.txt');
  const doc = store.SettingsDocument.read(file);
  const values = store.loadValues(doc, rows);
  const baseline = store.loadBaseline(doc, rows);

  // No line at all reads as null, not as the row default: the whole panel is unsaved.
  assert.ok(rows.every((row) => baseline[row.key] === null));
  assert.ok(rows.some((row) => values[row.key] !== baseline[row.key]));

  assert.ok(saveOnce(file, rows));
  const written = new store.SettingsDocument(fs.readFileSync(file, 'utf8'), true);
  assert.equal(written.get('VICTORY_REPLACE_STREAMS'),
    'data.rpf@293433344=' +
      path.join('C:\\Users\\player\\AppData\\Local\\victory', 'input_icons_kbm.gfx'));
  assert.equal(written.get('VICTORY_MENU_CONSOLE'), 'series-x');
  assert.equal(written.get('VICTORY_MENU_DLSS'), 'quality');
  assert.equal(written.get('VICTORY_MENU_RES'), '1440');
  // The hidden Series S row is not a row any more, but the Series X DLSS choice carries the
  // Series S scene height with it; the layer ignores it on Series X.
  assert.equal(written.get('VICTORY_MENU_S_RES'), '720');
  assert.equal(written.get('VICTORY_SHADER_OPT'), null); // unset writes no line
  assert.equal(written.get('VICTORY_SHADER_SAVE'), null); // dump off writes no line
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('# Saved by ZeeX'));
});

test('save model: a fresh Series S file writes the 1080p picture, not the output row', () => {
  const rows = shippedRows();
  const file = path.join(tempDir(), 'victory-settings.txt');
  store.writeFileAtomic(file, 'VICTORY_MENU_CONSOLE=series-s\r\n');
  assert.ok(saveOnce(file, rows));
  const written = new store.SettingsDocument(fs.readFileSync(file, 'utf8'), true);
  assert.equal(written.get('VICTORY_MENU_CONSOLE'), 'series-s');
  assert.equal(written.get('VICTORY_MENU_DLSS'), 'quality');
  assert.equal(written.get('VICTORY_MENU_S_RES'), '720');
  assert.equal(written.get('VICTORY_MENU_RES'), null); // the Series X-only row is hidden
});

test('save model: a second save writes nothing', () => {
  const rows = shippedRows();
  const file = path.join(tempDir(), 'victory-settings.txt');
  assert.ok(saveOnce(file, rows));
  const first = fs.readFileSync(file, 'utf8');
  assert.equal(saveOnce(file, rows), null);
  assert.equal(fs.readFileSync(file, 'utf8'), first);

  // The only rows still "different" are the ones that deliberately write no line.
  const doc = store.SettingsDocument.read(file);
  const values = store.loadValues(doc, rows);
  const baseline = store.loadBaseline(doc, rows);
  const shown = new Set(visibleKeys(rows, values));
  const unsaved = rows.filter((row) => shown.has(row.key) && values[row.key] !== baseline[row.key])
    .map((row) => row.key).sort();
  assert.deepEqual(unsaved, ['VICTORY_SHADER_OPT', 'VICTORY_SHADER_SAVE']);
});

test('button prompts: gamepad removes the line and the next save is a no-op', () => {
  const rows = shippedRows();
  const file = path.join(tempDir(), 'victory-settings.txt');
  saveOnce(file, rows);

  let doc = store.SettingsDocument.read(file);
  let values = store.loadValues(doc, rows);
  assert.equal(values.VICTORY_REPLACE_STREAMS, 'both');
  values.VICTORY_REPLACE_STREAMS = 'gamepad';
  let result = composeFor(doc, rows, values, store.loadBaseline(doc, rows));
  assert.ok(result);
  assert.equal(new store.SettingsDocument(result.text, true).get('VICTORY_REPLACE_STREAMS'), null);
  store.writeFileAtomic(file, result.text);

  // The save kept what the panel shows, so pressing Save again writes nothing at all.
  const once = fs.readFileSync(file, 'utf8');
  const after = store.SettingsDocument.read(file);
  const accepted = { ...store.loadBaseline(after, rows), VICTORY_REPLACE_STREAMS: 'gamepad' };
  assert.equal(composeFor(after, rows, values, accepted), null);
  assert.equal(fs.readFileSync(file, 'utf8'), once);
});

// ---------------------------------------------------------------------------------------
test('conditional rows: only the value the condition names shows a row', () => {
  const whenEquals = { key: 'VICTORY_MENU_CONSOLE', equals: 'series-s' };
  assert.equal(store.isRowVisible({ when: whenEquals }, { VICTORY_MENU_CONSOLE: 'series-s' }), true);
  assert.equal(store.isRowVisible({ when: whenEquals }, { VICTORY_MENU_CONSOLE: 'series-x' }), false);
  const whenIn = { key: 'VICTORY_MENU_CONSOLE', in: ['series-s', 'series-x'] };
  assert.equal(store.isRowVisible({ when: whenIn }, { VICTORY_MENU_CONSOLE: 'series-x' }), true);
  assert.equal(store.isRowVisible({ when: whenIn }, { VICTORY_MENU_CONSOLE: 'rog-ally' }), false);
  assert.equal(store.isRowVisible({}, {}), true);
  // A controller the values do not name yet leaves the row hidden, never guessed at.
  assert.equal(store.isRowVisible({ when: whenEquals }, {}), false);
});

test('conditional rows: only Output resolution follows the console', () => {
  const rows = shippedRows();
  const s = store.loadValues(
    new store.SettingsDocument('VICTORY_MENU_CONSOLE=series-s\r\n', true), rows);
  const x = store.loadValues(
    new store.SettingsDocument('VICTORY_MENU_CONSOLE=series-x\r\n', true), rows);
  const sKeys = visibleKeys(rows, s);
  const xKeys = visibleKeys(rows, x);
  // DLSS is on both consoles with the same six choices; only the output row is Series X.
  assert.ok(sKeys.includes('VICTORY_MENU_DLSS'));
  assert.ok(xKeys.includes('VICTORY_MENU_DLSS'));
  assert.equal(sKeys.includes('VICTORY_MENU_RES'), false);
  assert.ok(xKeys.includes('VICTORY_MENU_RES'));
  // The scene height is never a row of its own.
  assert.equal(sKeys.includes('VICTORY_MENU_S_RES'), false);
  assert.equal(xKeys.includes('VICTORY_MENU_S_RES'), false);
});

test('conditional rows: a hidden row is left out of the save', () => {
  const rows = shippedRows();
  const doc = new store.SettingsDocument(
    'VICTORY_MENU_CONSOLE=series-s\r\nVICTORY_MENU_S_RES=540\r\nVICTORY_MENU_DLSS=performance\r\n',
    true);
  const values = store.loadValues(doc, rows);
  const baseline = store.loadBaseline(doc, rows);
  assert.equal(values.VICTORY_MENU_DLSS, 'performance');

  // Switching the console hides the Series S picture and shows the output row; the save must
  // leave the scene-height line exactly as it was and write the row that just appeared.
  values.VICTORY_MENU_CONSOLE = 'series-x';
  const result = composeFor(doc, rows, values, baseline);
  assert.ok(result);
  const written = new store.SettingsDocument(result.text, true);
  assert.equal(written.get('VICTORY_MENU_CONSOLE'), 'series-x');
  assert.equal(written.get('VICTORY_MENU_S_RES'), '540');
  assert.equal(written.get('VICTORY_MENU_DLSS'), 'performance');
  assert.equal(written.get('VICTORY_MENU_RES'), '1440');
});

test('console selector: choosing a profile is saved like any other setting', () => {
  const rows = shippedRows();
  const doc = new store.SettingsDocument('VICTORY_MENU_CONSOLE=series-s\r\n', true);
  const values = store.loadValues(doc, rows);
  assert.equal(values.VICTORY_MENU_CONSOLE, 'series-s');

  values.VICTORY_MENU_CONSOLE = 'series-x';
  const result = composeFor(doc, rows, values, store.loadBaseline(doc, rows));
  assert.ok(result);
  assert.equal(new store.SettingsDocument(result.text, true).get('VICTORY_MENU_CONSOLE'), 'series-x');
});

test('variants: the DLSS note follows the console', () => {
  const shipped = loadLayout(path.join(__dirname, '..', 'src', 'layout.json'));
  const dlss = allRows(shipped.pages).find((row) => row.key === 'VICTORY_MENU_DLSS');
  assert.match(dlss.note, /1280×720/);
  assert.match(rowNote(dlss, { VICTORY_MENU_CONSOLE: 'series-s' }), /scales to 1080p/);
  assert.match(rowNote(dlss, { VICTORY_MENU_CONSOLE: 'series-x' }), /scales up to 1440p/);
  // No console value at all falls back to the base note.
  assert.equal(rowNote(dlss, {}), dlss.note);
  assert.equal(rowNote({ note: 'base', variants: [] }, {}), 'base');
});


// ---------------------------------------------------------------------------------------
test('linked row: the choice is the one whose set matches every key', () => {
  const doc = new store.SettingsDocument(
    'VICTORY_MENU_S_RES=540\r\nVICTORY_MENU_DLSS=performance\r\n', true);
  const values = store.loadValues(doc, [linkedRow]);
  assert.equal(values.VICTORY_MENU_S_RES, '540');
});

test('linked row: a combination none of its choices names is "keep what F1 saved"', () => {
  const doc = new store.SettingsDocument(
    'VICTORY_MENU_S_RES=626\r\nVICTORY_MENU_DLSS=balanced\r\n', true);
  const values = store.loadValues(doc, [linkedRow]);
  assert.ok(store.isKeep(values.VICTORY_MENU_S_RES));
  assert.equal(store.keepValue(values.VICTORY_MENU_S_RES), '626');

  // Saving the keep token writes nothing at all.
  const result = composeFor(doc, [linkedRow], values, { ...values });
  assert.equal(result, null);
});

test('linked row: picking a choice writes every key of its set', () => {
  const doc = new store.SettingsDocument(
    'VICTORY_MENU_S_RES=540\r\nVICTORY_MENU_DLSS=performance\r\n', true);
  const values = store.loadValues(doc, [linkedRow]);
  values.VICTORY_MENU_S_RES = '720';
  const result = composeFor(doc, [linkedRow], values, { ...values, VICTORY_MENU_S_RES: '540' });
  assert.ok(result);
  const written = new store.SettingsDocument(result.text, true);
  assert.equal(written.get('VICTORY_MENU_S_RES'), '720');
  assert.equal(written.get('VICTORY_MENU_DLSS'), 'quality');
});

test('linked row: a key that already holds the chosen value is not rewritten', () => {
  const doc = new store.SettingsDocument(
    'VICTORY_MENU_S_RES=720\r\nVICTORY_MENU_DLSS=performance\r\n', true);
  const values = store.loadValues(doc, [linkedRow]);
  assert.ok(store.isKeep(values.VICTORY_MENU_S_RES));
  values.VICTORY_MENU_S_RES = '720';
  const result = composeFor(doc, [linkedRow], values, { ...values, VICTORY_MENU_S_RES: store.keepToken('720') });
  assert.ok(result);
  assert.equal(result.text, 'VICTORY_MENU_S_RES=720\r\nVICTORY_MENU_DLSS=quality\r\n');
});

// ---------------------------------------------------------------------------------------
test('unknown keys, comments and blank lines are kept verbatim', () => {
  const original = '# the game wrote this\r\nSOME_OTHER_TOOL=1\r\n\r\nVICTORY_MENU_FPS=30\r\n' +
    '# tail comment\r\n';
  const doc = new store.SettingsDocument(original, true);
  const rows = [row()];
  const result = composeFor(doc, rows, { VICTORY_MENU_FPS: '60' }, { VICTORY_MENU_FPS: '30' });
  assert.ok(result);
  assert.equal(result.text,
    '# the game wrote this\r\nSOME_OTHER_TOOL=1\r\n\r\nVICTORY_MENU_FPS=60\r\n# tail comment\r\n');
});

test('a new key is appended after the existing lines', () => {
  const doc = new store.SettingsDocument('# header\r\nVICTORY_MENU_FPS=30\r\n', true);
  const rows = [row({ key: 'VICTORY_MENU_CONSOLE', choices: [{ value: 'series-s', text: 'S', set: {} }] })];
  const result = composeFor(doc, rows, { VICTORY_MENU_CONSOLE: 'series-s' }, { VICTORY_MENU_CONSOLE: 'series-x' });
  assert.ok(result);
  assert.equal(result.text, '# header\r\nVICTORY_MENU_FPS=30\r\nVICTORY_MENU_CONSOLE=series-s\r\n');
});

// ---------------------------------------------------------------------------------------
test('written text is CRLF with a trailing newline and no BOM', () => {
  const folder = tempDir();
  const file = path.join(folder, 'victory-settings.txt');
  const doc = new store.SettingsDocument('', false);
  const result = composeFor(doc, [row()], { VICTORY_MENU_FPS: '60' }, { VICTORY_MENU_FPS: '30' });
  store.writeFileAtomic(file, result.text);
  const bytes = fs.readFileSync(file);
  assert.notEqual(bytes[0], 0xef);
  const text = bytes.toString('utf8');
  assert.ok(text.endsWith('\r\n'));
  assert.equal(text.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(text.startsWith('# Saved by ZeeX'));
});

test('an existing LF file is rewritten as CRLF without losing its lines', () => {
  const doc = new store.SettingsDocument('# one\nVICTORY_MENU_FPS=30\n', true);
  const result = composeFor(doc, [row()], { VICTORY_MENU_FPS: '60' }, { VICTORY_MENU_FPS: '30' });
  assert.equal(result.text, '# one\r\nVICTORY_MENU_FPS=60\r\n');
});

// ---------------------------------------------------------------------------------------
test('held ownership: turning waits off writes 20000 and claims it', () => {
  const folder = tempDir();
  const file = path.join(folder, 'victory-settings.txt');
  store.writeFileAtomic(file, 'VICTORY_MENU_FPS=30\r\n');
  const doc = store.SettingsDocument.read(file);
  const values = { VICTORY_PIPELINE_WAIT_ALL: '0' };
  const result = composeFor(doc, [waitRow], values, { VICTORY_PIPELINE_WAIT_ALL: '1' });
  assert.ok(result);
  assert.equal(result.heldOwnedAfter, true);
  const written = new store.SettingsDocument(result.text, true);
  assert.equal(written.get('VICTORY_HELD_FRAME_MS'), '20000');
});

test('held ownership: owned and unchanged file → turning waits back on removes the line', () => {
  const first = 'VICTORY_PIPELINE_WAIT_ALL=0\r\nVICTORY_HELD_FRAME_MS=20000\r\n';
  const doc = new store.SettingsDocument(first, true);
  const result = composeFor(doc, [waitRow], { VICTORY_PIPELINE_WAIT_ALL: '1' },
    { VICTORY_PIPELINE_WAIT_ALL: '0' },
    { heldOwned: true, heldHash: store.sha256(first) });
  assert.ok(result);
  assert.equal(result.heldOwnedAfter, false);
  assert.equal(new store.SettingsDocument(result.text, true).get('VICTORY_HELD_FRAME_MS'), null);
});

test('held ownership: an externally edited file keeps its 20000 line', () => {
  const written = 'VICTORY_PIPELINE_WAIT_ALL=0\r\nVICTORY_HELD_FRAME_MS=20000\r\n';
  const edited = `${written}# edited by the F1 menu\r\n`;
  const doc = new store.SettingsDocument(edited, true);
  const result = composeFor(doc, [waitRow], { VICTORY_PIPELINE_WAIT_ALL: '1' },
    { VICTORY_PIPELINE_WAIT_ALL: '0' },
    { heldOwned: true, heldHash: store.sha256(written) });
  assert.ok(result);
  assert.equal(result.heldOwnedAfter, false);
  const after = new store.SettingsDocument(result.text, true);
  assert.equal(after.get('VICTORY_HELD_FRAME_MS'), '20000');
});

test('held ownership: a 20000 the file already held is not claimed', () => {
  const original = 'VICTORY_PIPELINE_WAIT_ALL=0\r\nVICTORY_HELD_FRAME_MS=20000\r\n';
  const doc = new store.SettingsDocument(original, true);
  const values = store.loadValues(doc, [waitRow]);
  assert.equal(values.VICTORY_PIPELINE_WAIT_ALL, '0');
  // Nothing changed in this save: no write, and no claim over the line either.
  const result = composeFor(doc, [waitRow], values, { ...values });
  assert.equal(result, null);
});

// ---------------------------------------------------------------------------------------
test('empty values and kinds map to the same tokens the F1 menu uses', () => {
  assert.equal(store.tokenFor(null, '0', ''), '0');
  assert.equal(store.tokenFor(null, null, ''), '');
  assert.equal(store.tokenFor('streams', null, ''), 'gamepad');
  assert.equal(store.tokenFor('streams', null, 'C:\\v\\input_icons_kbm.gfx'), 'both');
  assert.equal(store.tokenFor('streams', null, 'C:\\v\\input_icons_kbm.kbdonly.gfx'), 'keyboard');
  assert.equal(store.tokenFor('dump', null, ''), 'off');
  assert.equal(store.tokenFor('dump', null, 'C:\\Games\\shaders-dump'), 'on');
  assert.equal(store.tokenFor('dump', null, 'D:\\other'), 'D:\\other');

  assert.equal(store.writtenValue('streams', 'gamepad', 'C:\\Games', 'C:\\v'), null);
  assert.equal(store.writtenValue('streams', 'both', 'C:\\Games', 'C:\\v'),
    'data.rpf@293433344=' + path.join('C:\\v', 'input_icons_kbm.gfx'));
  assert.equal(store.writtenValue('streams', 'keyboard', 'C:\\Games', 'C:\\v'),
    'data.rpf@293433344=' + path.join('C:\\v', 'input_icons_kbm.kbdonly.gfx'));
  assert.equal(store.writtenValue('dump', 'off', 'C:\\Games', 'C:\\v'), null);
  assert.equal(store.writtenValue('dump', 'on', 'C:\\Games', 'C:\\v'),
    path.join('C:\\Games', 'shaders-dump'));
  assert.equal(store.writtenValue(null, '', 'C:\\Games', 'C:\\v'), null);
});

test('button prompts: no line shows the row default, the atlas lines map back', () => {
  const prompts = {
    key: 'VICTORY_REPLACE_STREAMS',
    label: 'Button prompts',
    note: '',
    default: 'both',
    emptyIs: null,
    kind: 'streams',
    choices: [
      { value: 'both', text: 'both', set: {} },
      { value: 'keyboard', text: 'keyboard', set: {} },
      { value: 'gamepad', text: 'gamepad', set: {} },
    ],
    setKeys: [],
  };
  // A file with no line shows what the row is for, and the first save writes that atlas.
  assert.equal(store.loadValues(new store.SettingsDocument('', false), [prompts])
    .VICTORY_REPLACE_STREAMS, 'both');
  assert.equal(store.loadValues(
    new store.SettingsDocument('VICTORY_REPLACE_STREAMS=\r\n', true),
    [prompts]).VICTORY_REPLACE_STREAMS, 'gamepad');
  assert.equal(store.loadValues(
    new store.SettingsDocument('VICTORY_REPLACE_STREAMS=data.rpf@1=C:\\v\\input_icons_kbm.kbdonly.gfx\r\n', true),
    [prompts]).VICTORY_REPLACE_STREAMS, 'keyboard');

  // Choosing gamepad removes the line.
  const doc = new store.SettingsDocument('VICTORY_REPLACE_STREAMS=data.rpf@1=C:\\v\\input_icons_kbm.gfx\r\n', true);
  const result = composeFor(doc, [prompts], { VICTORY_REPLACE_STREAMS: 'gamepad' },
    { VICTORY_REPLACE_STREAMS: 'both' });
  assert.equal(result.text, '');
});

// ---------------------------------------------------------------------------------------
test('layout: bad rows are dropped and named, good rows survive', () => {
  const layout = parseLayout(JSON.stringify({
    tabs: [
      {
        title: 'General',
        sections: [
          {
            title: 'Picture',
            rows: [
              { key: 'NOT_VICTORY', label: 'bad key', choices: [{ value: '1', text: '1' }] },
              { key: 'VICTORY_OK', label: 'ok', default: '1', choices: [{ value: '1', text: '1' }] },
              { key: 'VICTORY_OK', label: 'dupe', choices: [{ value: '1', text: '1' }] },
              { key: 'VICTORY_EMPTY', label: 'no choices', choices: [] },
              {
                key: 'VICTORY_LINKED',
                label: 'linked',
                choices: [
                  { value: 'a', text: 'a', set: { VICTORY_LINKED: 'a', VICTORY_MENU_DLSS: 'x' } },
                  { value: 'b', text: 'b', set: { VICTORY_LINKED: 'b' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  }));
  assert.equal(layout.pages.length, 1);
  const keys = layout.pages[0].sections[0].rows.map((item) => item.key);
  assert.deepEqual(keys, ['VICTORY_OK']);
  assert.equal(layout.notes.length, 4);
  assert.ok(layout.notes.some((note) => note.includes('NOT_VICTORY')));
  assert.ok(layout.notes.some((note) => note.includes('duplicate')));
  assert.ok(layout.notes.some((note) => note.includes('VICTORY_LINKED')));
});

test('layout: a when condition is parsed, and a broken one leaves the row shown', () => {
  const layout = parseLayout(JSON.stringify({
    pages: [{
      title: 'General',
      sections: [{
        title: 'Picture',
        rows: [
          {
            key: 'VICTORY_A', label: 'a', when: { key: 'VICTORY_CONSOLE', equals: 'series-x' },
            choices: [{ value: '1', text: '1' }],
          },
          {
            key: 'VICTORY_B', label: 'b', when: { key: 'VICTORY_CONSOLE', in: ['series-s', 'series-x'] },
            choices: [{ value: '1', text: '1' }],
          },
          {
            key: 'VICTORY_C', label: 'c', when: { equals: 'series-x' },
            choices: [{ value: '1', text: '1' }],
          },
        ],
      }],
    }],
  }));
  const rows = layout.pages[0].sections[0].rows;
  assert.deepEqual(rows[0].when, { key: 'VICTORY_CONSOLE', equals: 'series-x' });
  assert.deepEqual(rows[1].when, { key: 'VICTORY_CONSOLE', in: ['series-s', 'series-x'] });
  assert.equal(rows[2].when, null);
  assert.ok(layout.notes.some((note) => note.includes('VICTORY_C')));
});

test('layout: a console control and a variant note are parsed from the page', () => {
  const layout = parseLayout(JSON.stringify({
    pages: [{
      title: 'General',
      subtitle: 'fallback',
      subtitles: { 'series-s': 'one', 'series-x': 'two', broken: 7 },
      console: {
        type: 'console',
        key: 'VICTORY_MENU_CONSOLE',
        default: 'series-x',
        options: [
          { value: 'series-s', label: 'Series S', detail: 'small' },
          { value: 'series-x', label: 'Series X', detail: 'large' },
        ],
      },
      sections: [{
        title: 'Picture',
        rows: [{
          key: 'VICTORY_DLSS',
          label: 'DLSS',
          note: 'base note',
          variants: [
            { when: { key: 'VICTORY_MENU_CONSOLE', equals: 'series-x' }, note: 'big note' },
            { when: { key: 'VICTORY_MENU_CONSOLE', equals: 'series-s' } },
            'not an object',
          ],
          choices: [{ value: 'quality', text: 'quality' }],
        }],
      }],
    }],
  }));
  assert.equal(layout.error, null);
  const page = layout.pages[0];
  assert.equal(page.console.title, 'CONSOLE MODE');
  assert.equal(page.console.default, 'series-x');
  assert.deepEqual(page.console.options.map((option) => option.label), ['Series S', 'Series X']);
  assert.deepEqual(page.subtitles, { 'series-s': 'one', 'series-x': 'two', broken: '7' });

  const dlss = page.sections[0].rows[0];
  assert.equal(dlss.variants.length, 1);
  assert.equal(rowNote(dlss, { VICTORY_MENU_CONSOLE: 'series-x' }), 'big note');
  assert.equal(rowNote(dlss, { VICTORY_MENU_CONSOLE: 'series-s' }), 'base note');
  assert.equal(layout.notes.length, 2);
  assert.ok(layout.notes.some((note) => note.includes('variant without a note')));
  assert.ok(layout.notes.some((note) => note.includes('variant that is not an object')));
  assert.equal(allRows(layout.pages).length, 2);
});

test('layout: a broken console control is hidden and named', () => {
  const layout = parseLayout(JSON.stringify({
    pages: [{
      title: 'General',
      console: { key: 'NOT_VICTORY', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
      sections: [{ title: 'Picture', rows: [] }],
    }],
  }));
  assert.equal(layout.pages[0].console, null);
  assert.ok(layout.notes.some((note) => note.includes('console control')));
});

test('layout: a broken file is an error, never a throw', () => {
  const layout = parseLayout('{ not json');
  assert.equal(layout.pages.length, 0);
  assert.match(layout.error, /layout\.json could not be read/);
});

test('layout: the shipped file parses with every row', () => {
  const shipped = require('../electron/layout').loadLayout(path.join(__dirname, '..', 'src', 'layout.json'));
  assert.equal(shipped.error, null);
  assert.deepEqual(shipped.notes, []);
  assert.equal(shipped.pages.length, 2);
  const rows = shipped.pages.flatMap((page) => page.sections.flatMap((section) => section.rows));
  assert.equal(rows.length, 18);
  assert.equal(allRows(shipped.pages).length, 19); // the console control is a setting too

  const general = shipped.pages[0];
  assert.equal(general.console.key, 'VICTORY_MENU_CONSOLE');
  assert.deepEqual(general.console.options.map((option) => option.label), ['Series S', 'Series X']);
  assert.equal(general.console.default, 'series-x');
  assert.equal(general.subtitles['series-s'], 'The 1080p picture and how it moves.');
  assert.equal(general.subtitles['series-x'], 'The 1440p picture and how it moves.');

  const frameGen = rows.find((item) => item.key === 'VICTORY_MENU_FRAMEGEN');
  assert.deepEqual(frameGen.choices.map((choice) => choice.text), ['off', '2x', '3x', '4x']);
  const dlss = rows.find((item) => item.key === 'VICTORY_MENU_DLSS');
  assert.equal(dlss.label, 'DLSS');
  assert.deepEqual(dlss.choices.map((choice) => choice.value),
    ['off', 'dlaa', 'quality', 'balanced', 'performance', 'ultraperformance']);
  assert.deepEqual(dlss.choices.map((choice) => choice.set.VICTORY_MENU_S_RES),
    ['720', '720', '720', '626', '540', '360']);
  assert.equal(dlss.variants.length, 1);

  const shelf = rows.filter((item) => item.when);
  assert.deepEqual(shelf.map((item) => item.key), ['VICTORY_MENU_RES']);
  const prompts = rows.find((item) => item.key === 'VICTORY_REPLACE_STREAMS');
  assert.equal(prompts.default, 'both');
  assert.match(prompts.note, /keyboard-and-gamepad glyphs/);
});
