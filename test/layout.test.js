'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const layout = require('../electron/layout');

const SHIPPED = path.join(__dirname, '..', 'src', 'layout.json');
const keys = (pages) => layout.allRows(pages).map((row) => row.key);

test('the shipped layout parses with nothing dropped', () => {
  const parsed = layout.loadLayout(SHIPPED);
  assert.equal(parsed.error, null);
  assert.deepEqual(parsed.notes, []);
  assert.deepEqual(parsed.pages.map((page) => page.title),
    ['Save manager', 'Graphics', 'Advanced', 'Dev']);
  assert.equal(parsed.pages[3].dev, true);
  assert.equal(parsed.pages[1].dev, false);
  assert.equal(parsed.pages[2].dev, false);
});

test('the Save manager leads the sidebar as its own group, with no rows', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const saveManager = parsed.pages[0];
  assert.equal(saveManager.saves, true);
  assert.equal(saveManager.group, 'save');
  assert.deepEqual(saveManager.sections, []);
  assert.equal(saveManager.dev, false);
  // Every other page is settings, which is what the separator is drawn from.
  assert.equal(parsed.pages[1].group, 'settings');
  assert.equal(parsed.pages[2].group, 'settings');
  assert.equal(parsed.pages[3].group, 'settings');
  // A page that names no group is a settings page, so older layouts are unchanged.
  const plain = layout.parseLayout(JSON.stringify({ pages: [{ title: 'X' }] }));
  assert.equal(plain.pages[0].group, 'settings');
  assert.equal(plain.pages[0].saves, false);
});

test('Graphics is the picture page: console, picture and effects rows', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const graphics = parsed.pages[1];
  assert.equal(graphics.title, 'Graphics');
  assert.equal(graphics.console.key, 'console');
  assert.equal(graphics.console.default, 'series-s');
  assert.deepEqual(graphics.console.options.map((option) => option.value), ['series-s', 'series-x']);
  assert.deepEqual(keys([graphics]), [
    'console',
    'LARP_RESOLUTION',
    'LARP_DISPLAY_MODE',
    'LARP_DOF',
    'LARP_HEAT_HAZE',
    'LARP_VIGNETTE',
    'LARP_COLOR_FILTER',
  ]);
  assert.deepEqual(graphics.sections.map((section) => section.title), ['Picture', 'Effects']);
  assert.equal(graphics.sections[1].hint, 'Optional picture effects; each is applied at the next Play.');
});

test('Advanced is the upscaling and startup page', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const advanced = parsed.pages[2];
  assert.equal(advanced.title, 'Advanced');
  assert.equal(advanced.subtitle, 'Upscaling, frame generation, timing and startup settings.');
  assert.deepEqual(advanced.sections.map((section) => section.title), ['Picture', 'Startup']);
  assert.deepEqual(keys([advanced]), [
    'LARP_UPSCALER',
    'LARP_UPSCALER_SCALE',
    'upscaler_accel',
    'LARP_FRAME_GENERATION',
    'LARP_FRAME_GENERATOR',
    'LARP_FRAME_RATE',
    'LARP_SHARPENING',
    'LARP_SAFE_MODE',
  ]);
});

test('there is no button-prompts row: prompts follow the last device and are not a panel setting', () => {
  const parsed = layout.loadLayout(SHIPPED);
  assert.equal(layout.allRows(parsed.pages).some((item) => item.key === 'LARP_REPLACE_STREAMS'), false);
});

test('the accelerated upscaler is a component row: off by default, its on choice marked', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const row = layout.allRows([parsed.pages[2]]).find((item) => item.key === 'upscaler_accel');
  assert.equal(row.type, 'component');
  assert.equal(row.component, 'upscaler');
  assert.equal(row.label, 'Accelerated upscaler');
  assert.equal(row.default, 'off');
  assert.deepEqual(row.choices.map((choice) => choice.value), ['off', 'on']);
  const on = row.choices.find((choice) => choice.value === 'on');
  assert.equal(on.experimental, true);
  assert.ok(on.experimentalWhy.length > 0);
  assert.equal(row.choices.find((choice) => choice.value === 'off').experimental, undefined);
  // It sits directly after the scale row it accelerates.
  const keysInOrder = keys([parsed.pages[2]]);
  assert.equal(keysInOrder.indexOf('upscaler_accel'), keysInOrder.indexOf('LARP_UPSCALER_SCALE') + 1);
  // No upstream project is named anywhere the player can read it.
  const shown = [row.label, row.note, row.info, ...row.choices.map((choice) => `${choice.text} ${choice.experimentalWhy || ''}`)];
  for (const line of shown) assert.doesNotMatch(line, /optiscaler|dlss-swapper|dlsstweaks|github/i);
});

test('a component row without a component id is dropped and named', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{ title: 'X', sections: [{ title: 'S', rows: [
      {
        type: 'component',
        key: 'upscaler_accel',
        label: 'x',
        default: 'off',
        choices: [{ value: 'off' }, { value: 'on' }],
      },
    ] }] }],
  }));
  assert.deepEqual(parsed.pages[0].sections[0].rows, []);
  assert.match(parsed.notes.join(' '), /component row upscaler_accel has no component id/);
});

test('Dev is diagnostics only', () => {
  const parsed = layout.loadLayout(SHIPPED);
  assert.equal(parsed.pages[3].title, 'Dev');
  assert.equal(parsed.pages[3].subtitle, 'Diagnostics for support.');
  assert.deepEqual(keys([parsed.pages[3]]), [
    'LARP_LOG',
    'LARP_PERF_OVERLAY',
    'LARP_SHADER_SAVE',
    'LARP_D3D12_DEBUG',
    'LARP_CARD_TIMES',
    'LARP_NAME_OBJECTS',
    'LARP_SHOWS',
  ]);
});

test('the Diagnostics checkbox is a toggle: off by default, on is 1, and it says what it does', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const row = layout.allRows([parsed.pages[3]]).find((item) => item.key === 'LARP_SHOWS');
  assert.equal(row.type, 'toggle');
  assert.equal(row.label, 'Diagnostics');
  assert.equal(row.default, '');
  assert.deepEqual(row.choices.map((choice) => choice.value), ['', '1']);
  assert.match(row.tooltip, /streamed-texture/);
  assert.match(row.tooltip, /Slower; for support/);
  assert.match(row.tooltip, /log filter/);
});

test('the Safe mode checkbox is a toggle: off by default, on is 1, and it says what it does', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const row = layout.allRows([parsed.pages[2]]).find((item) => item.key === 'LARP_SAFE_MODE');
  assert.equal(row.type, 'toggle');
  assert.equal(row.label, 'Safe mode');
  assert.equal(row.default, '');
  assert.deepEqual(row.choices.map((choice) => choice.value), ['', '1']);
  assert.match(row.tooltip, /no mods/);
  assert.match(row.tooltip, /frame generation off/);
  assert.match(row.tooltip, /windowed/);
  assert.match(row.tooltip, /safe pipeline cache/);
  assert.match(row.tooltip, /turn it off for normal play/);
});

test('a toggle row needs a distinct on value, or it is dropped and named', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{ title: 'X', sections: [{ title: 'S', rows: [
      { key: 'LARP_X', type: 'toggle', label: 'x', default: '', on: '' },
    ] }] }],
  }));
  assert.deepEqual(parsed.pages[0].sections[0].rows, []);
  assert.match(parsed.notes.join(' '), /no distinct on value/);
});

test('every row has a default among its choices, and the engine-accepted spellings survive', () => {
  const parsed = layout.loadLayout(SHIPPED);
  for (const page of parsed.pages) {
    for (const section of page.sections) {
      for (const row of section.rows) {
        assert.ok(row.choices.some((choice) => choice.value === row.default),
          `${row.key} default ${JSON.stringify(row.default)} is not a choice`);
      }
    }
  }
  const rows = layout.allRows(parsed.pages);
  const scale = rows.find((row) => row.key === 'LARP_UPSCALER_SCALE');
  assert.deepEqual(scale.choices.map((choice) => choice.value),
    ['native', 'ultra quality', 'quality', 'balanced', 'performance', 'ultra performance']);
  const frameGen = rows.find((row) => row.key === 'LARP_FRAME_GENERATION');
  assert.deepEqual(frameGen.choices.map((choice) => choice.value),
    ['off', '2x', '3x', '4x', '5x', '6x']);
  assert.equal(frameGen.default, 'off');
  const generator = rows.find((row) => row.key === 'LARP_FRAME_GENERATOR');
  assert.equal(generator.label, 'Frame generator');
  assert.equal(generator.default, 'mvfg');
  assert.deepEqual(generator.choices.map((choice) => choice.value),
    ['dlss', 'fsr', 'mvfg', 'ditto']);
  assert.match(generator.info, /RTX 40 or newer/);
  assert.match(generator.info, /always available/);
  const sharpening = rows.find((row) => row.key === 'LARP_SHARPENING');
  assert.equal(sharpening.default, '0');
  const frameRate = rows.find((row) => row.key === 'LARP_FRAME_RATE');
  assert.deepEqual(frameRate.choices.map((choice) => choice.value), ['30', '40', '60']);
  const display = rows.find((row) => row.key === 'LARP_DISPLAY_MODE');
  assert.equal(display.default, 'borderless');
  assert.deepEqual(display.choices.map((choice) => choice.value), ['borderless', 'windowed']);
});

test('the display row defaults to borderless and offers only the two distinct modes', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const display = layout.allRows(parsed.pages).find((row) => row.key === 'LARP_DISPLAY_MODE');
  assert.equal(display.label, 'Display');
  assert.equal(display.default, 'borderless');
  // fullscreen/exclusive resolve to the same borderless mode in the engine, so they are not choices.
  assert.deepEqual(display.choices.map((choice) => choice.value), ['borderless', 'windowed']);
});

test('the console mode describes the render profile the title picks, not an output size', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const graphics = parsed.pages[1];
  const [s, x] = graphics.console.options;
  assert.equal(s.label, 'Series S');
  assert.equal(s.detail,
    'Lighter scene: lower render size, lighter density and effects. ' +
    'The matched partner for a 1080p output.');
  assert.equal(x.label, 'Series X');
  assert.equal(x.detail,
    'Stock level of detail: higher render size, heavier effects, and ~10 GB of title memory. ' +
    'Pairs with 1440p; on a 12 GB card it leaves little headroom.');
  // The old wording read as an output size, which made the Output resolution row look redundant.
  for (const option of graphics.console.options) assert.doesNotMatch(option.detail, /picture/);
  // One line each, saying the same thing, without repeating "1080p picture".
  assert.equal(graphics.subtitles['series-s'], 'The lighter render profile, matched to a 1080p output.');
  assert.equal(graphics.subtitles['series-x'], 'The stock render profile, matched to a 1440p output.');
  for (const line of Object.values(graphics.subtitles)) assert.doesNotMatch(line, /picture/);
});

test('the output resolution note says what it is and where the console mode and upscaler sit', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const resolution = layout.allRows(parsed.pages).find((row) => row.key === 'LARP_RESOLUTION');
  assert.equal(resolution.label, 'Output resolution');
  assert.match(resolution.note, /^The size the game is shown at/);
  assert.match(resolution.info, /^The size the game is shown at: window, back buffers and every/);
  assert.match(resolution.info, /The console mode decides what the title renders/);
  assert.match(resolution.info, /upscaler sits between the two/);
  // The hint about 4K and the ultrawides stays.
  assert.match(resolution.info, /4K and the ultrawide sizes need a card with the video memory/);
});

test('4K, the ultrawides, FSR, DittoSR and the accelerated upscaler are the only marked choices', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const rows = layout.allRows(parsed.pages);
  const marked = (key) => rows.find((row) => row.key === key)
    .choices.filter((choice) => choice.experimental === true)
    .map((choice) => choice.value);
  assert.deepEqual(marked('LARP_RESOLUTION'), ['3840x2160', '3440x1440', '5120x1440']);
  assert.deepEqual(marked('LARP_UPSCALER'), ['fsr']);
  assert.deepEqual(marked('LARP_FRAME_GENERATOR'), ['fsr', 'ditto']);
  // The component row is marked on its on choice only: off is the title's own path.
  assert.deepEqual(marked('upscaler_accel'), ['on']);
  const markedKeys = ['LARP_RESOLUTION', 'LARP_UPSCALER', 'LARP_FRAME_GENERATOR', 'upscaler_accel'];
  for (const row of rows) {
    if (markedKeys.includes(row.key)) continue;
    assert.deepEqual(row.choices.filter((choice) => choice.experimental === true), [],
      `${row.key} carries no marked choice`);
  }
});

test('a key that is not a launcher key drops the row and says so', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{
      title: 'X',
      sections: [{ title: 'S', rows: [
        { key: 'two words', label: 'bad', choices: [{ value: 'a' }] },
        { key: 'LARP_OK', label: 'good', default: 'a', choices: [{ value: 'a' }] },
      ] }],
    }],
  }));
  assert.deepEqual(parsed.pages[0].sections[0].rows.map((row) => row.key), ['LARP_OK']);
  assert.match(parsed.notes.join(' '), /not a launcher key/);
});

test('a when hides a row for the current values, and a variant swaps its note', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{
      title: 'X',
      sections: [{ title: 'S', rows: [
        { key: 'LARP_A', label: 'a', default: 'on', choices: [{ value: 'on' }, { value: 'off' }] },
        {
          key: 'LARP_B',
          label: 'b',
          note: 'base',
          default: '1',
          when: { key: 'LARP_A', equals: 'on' },
          variants: [{ when: { key: 'LARP_A', equals: 'on' }, note: 'swapped' }],
          choices: [{ value: '1' }],
        },
      ] }],
    }],
  }));
  const [a, b] = parsed.pages[0].sections[0].rows;
  assert.equal(layout.conditionHolds(b.when, { LARP_A: 'on' }), true);
  assert.equal(layout.conditionHolds(b.when, { LARP_A: 'off' }), false);
  assert.equal(layout.rowNote(b, { LARP_A: 'on' }), 'swapped');
  assert.equal(layout.rowNote(b, { LARP_A: 'off' }), 'base');
  assert.equal(a.key, 'LARP_A');
});

test('a file that is not JSON is an error, not a throw', () => {
  const parsed = layout.parseLayout('{ nope');
  assert.match(parsed.error, /could not be read/);
  assert.deepEqual(parsed.pages, []);
});

test("a row info is carried through with note's text normalisation, and absent info stays empty", () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{
      title: 'X',
      sections: [{ title: 'S', rows: [
        {
          key: 'LARP_A',
          label: 'a',
          note: 'short',
          info: 123,
          default: '1',
          choices: [{ value: '1' }],
        },
        {
          key: 'LARP_B',
          label: 'b',
          note: 'base',
          default: '1',
          when: { key: 'LARP_A', equals: '1' },
          variants: [{ when: { key: 'LARP_A', equals: '1' }, note: 'swapped' }],
          choices: [{ value: '1' }],
        },
      ] }],
    }],
  }));
  const [a, b] = parsed.pages[0].sections[0].rows;
  assert.equal(a.info, '123');
  assert.equal(b.info, '');
  assert.equal(layout.rowNote(b, { LARP_A: '1' }), 'swapped');
  assert.equal(layout.isRowVisible(b, { LARP_A: '1' }), true);
});

test('every Graphics and Advanced row has a one-line note and keeps its full paragraph in info', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const rows = layout.allRows([parsed.pages[1], parsed.pages[2]]);
  const phrases = {
    LARP_RESOLUTION: '4K and the ultrawide sizes need a card with the video memory',
    LARP_DISPLAY_MODE: 'borderless mode for fullscreen and exclusive',
    LARP_DOF: 'depth-of-field blur',
    LARP_HEAT_HAZE: 'heat-haze distortion',
    LARP_VIGNETTE: 'darkened corners',
    LARP_COLOR_FILTER: 'warm yellow-green tint',
    LARP_UPSCALER: 'two thirds of the output size',
    LARP_UPSCALER_SCALE: 'ultra performance 33%',
    upscaler_accel: 'R580',
    LARP_FRAME_GENERATION: 'Off is the honest frame rate',
    LARP_FRAME_GENERATOR: 'dittosr.ini',
    LARP_FRAME_RATE: '30, 40 or 60',
    LARP_SHARPENING: 'NVIDIA Image Scaling',
    LARP_SAFE_MODE: 'no mods',
  };
  for (const row of rows) {
    if (row.key === 'console') continue;
    assert.ok(row.note.length > 0 && row.note.length <= 90,
      `${row.key} note is one short line (${row.note.length} chars)`);
    assert.ok(row.info.length > row.note.length, `${row.key} has a longer info text`);
    assert.ok(phrases[row.key], `${row.key} has a distinctive phrase to check`);
    assert.ok(`${row.note} ${row.info}`.includes(phrases[row.key]),
      `${row.key} kept "${phrases[row.key]}"`);
    assert.match(row.note, /^[^.!?]+$/, `${row.key} note is a fragment, not a full sentence`);
  }
  // Text outside the rows (console detail and the 4K warning) keeps its own wording.
  const settingsText = JSON.stringify([parsed.pages[1], parsed.pages[2]]);
  for (const phrase of ['12 GB card', 'R580', 'dittosr.ini', 'NVIDIA Image Scaling']) {
    assert.ok(settingsText.includes(phrase), `Graphics and Advanced still mention ${phrase}`);
  }
});

test('the Effects rows are on/off selects with the four documented defaults', () => {
  const parsed = layout.loadLayout(SHIPPED);
  const effects = parsed.pages[1].sections[1].rows;
  assert.deepEqual(effects.map((row) => row.key),
    ['LARP_DOF', 'LARP_HEAT_HAZE', 'LARP_VIGNETTE', 'LARP_COLOR_FILTER']);
  assert.deepEqual(effects.map((row) => row.default), ['on', 'on', 'on', 'off']);
  for (const row of effects) {
    assert.equal(row.type, 'select');
    assert.deepEqual(row.choices.map((choice) => [choice.value, choice.text]),
      [['on', 'On'], ['off', 'Off']]);
  }
  assert.deepEqual(effects.map((row) => row.label),
    ['Depth of field', 'Heat haze', 'Vignette', 'Color filter']);
});

test('a row with no choices is dropped', () => {
  const parsed = layout.parseLayout(JSON.stringify({
    pages: [{ title: 'X', sections: [{ title: 'S', rows: [{ key: 'LARP_X', label: 'x' }] }] }],
  }));
  assert.deepEqual(parsed.pages[0].sections[0].rows, []);
  assert.match(parsed.notes.join(' '), /no choices/);
});

test('layout.json is readable from disk on a path that does not exist', () => {
  const parsed = layout.loadLayout(path.join(__dirname, 'nope.json'));
  assert.match(parsed.error, /could not be read/);
  assert.equal(fs.existsSync(path.join(__dirname, 'nope.json')), false);
});

test('the main process uses the same visibility test the page does', () => {
  assert.equal(typeof layout.isRowVisible, 'function');
  assert.equal(layout.isRowVisible({ when: { key: 'LARP_A', equals: 'on' } }, { LARP_A: 'on' }), true);
  assert.equal(layout.isRowVisible({ when: { key: 'LARP_A', equals: 'on' } }, { LARP_A: 'off' }), false);
  assert.equal(layout.isRowVisible({}, {}), true);
});
