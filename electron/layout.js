'use strict';

// Pure layout reader: src/layout.json decides the pages, the rows and the choices.
// Nothing here touches Electron, so `node --test` can drive it directly.

const fs = require('node:fs');
const { ENGINE_KEY } = require('./config');

function text(value) {
  if (value == null) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? '1' : '0';
  return String(value);
}

function node(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function list(value) {
  return Array.isArray(value) ? value : null;
}

function isKey(value) {
  return typeof value === 'string' && ENGINE_KEY.test(value);
}

// A row's `when` names another row's key and the value(s) that keep it on screen. Anything
// else is ignored: an unreadable condition never hides a row.
function readWhen(raw, key, notes) {
  const source = node(raw);
  if (!source) {
    notes.push(`row ${key} has a when that is not an object - shown always`);
    return null;
  }
  const controller = text(source.key);
  if (!controller || !isKey(controller)) {
    notes.push(`row ${key} has a when without a usable key - shown always`);
    return null;
  }
  const wanted = list(source.in);
  if (wanted) {
    const options = wanted.map((item) => text(item)).filter((item) => item != null);
    if (options.length === 0) {
      notes.push(`row ${key} has a when with an empty in - shown always`);
      return null;
    }
    return { key: controller, in: options };
  }
  const equals = text(source.equals);
  if (equals == null) {
    notes.push(`row ${key} has a when with neither equals nor in - shown always`);
    return null;
  }
  return { key: controller, equals };
}

// Whether a parsed condition holds for the current values. A condition that is absent or
// unreadable (null) always holds: it never hides a row.
function conditionHolds(when, values) {
  if (!when || !when.key) return true;
  const current = values ? values[when.key] : null;
  if (Array.isArray(when.in)) return when.in.includes(current);
  if (when.equals != null) return when.equals === current;
  return true;
}

// A row's `variants` swap its note while a condition holds; `note` is the fallback. A broken
// variant is dropped and named, never guessed at.
function readVariant(raw, key, notes) {
  const source = node(raw);
  if (!source) {
    notes.push(`row ${key} has a variant that is not an object - variant dropped`);
    return null;
  }
  const note = text(source.note);
  if (note == null) {
    notes.push(`row ${key} has a variant without a note - variant dropped`);
    return null;
  }
  const when = readWhen(source.when, key, notes);
  if (!when) {
    notes.push(`row ${key} has a variant without a usable when - variant dropped`);
    return null;
  }
  return { when, note };
}

function readRow(raw, notes, seenKeys) {
  const source = node(raw);
  if (!source) {
    notes.push('a row is not an object - row hidden');
    return null;
  }
  const key = text(source.key);
  if (!key) {
    notes.push('a row has no key - row hidden');
    return null;
  }
  if (!isKey(key)) {
    notes.push(`row ${key} has a key that is not a launcher key - row hidden`);
    return null;
  }
  const label = text(source.label);
  if (!label) {
    notes.push(`row ${key} has no label - row hidden`);
    return null;
  }
  if (seenKeys.has(key)) {
    notes.push(`duplicate row ${key} - later one hidden`);
    return null;
  }
  // A row is a select unless it says otherwise. `toggle` is a checkbox with two values, off
  // (`default`) and on (`on`). `component` is a select whose value the launcher itself acts on:
  // it names no variable, and the `component` id says which entry to install. Anything else is a
  // plain select, so the pair is written back as choices and unsaved-change tracking, the save
  // itself and Play's environment all read every row alike.
  const namedType = text(source.type);
  const type = namedType === 'toggle' ? 'toggle' : (namedType === 'component' ? 'component' : 'select');
  const row = {
    key,
    label,
    type,
    tooltip: text(source.tooltip) || '',
    note: text(source.note) || '',
    // The long explanation behind the note line: optional, and empty on rows that never had one,
    // so those rows draw exactly as before.
    info: text(source.info) || '',
    default: text(source.default) == null ? '' : text(source.default),
    when: source.when == null ? null : readWhen(source.when, key, notes),
    variants: [],
    choices: [],
  };
  // A component row without an id has nothing to install, so it is dropped like every other
  // unusable row rather than shown as a select that stores a value nothing reads.
  if (row.type === 'component') {
    const component = text(source.component);
    if (!component) {
      notes.push(`component row ${key} has no component id - row hidden`);
      return null;
    }
    row.component = component;
  }

  for (const rawVariant of list(source.variants) || []) {
    const variant = readVariant(rawVariant, key, notes);
    if (variant) row.variants.push(variant);
  }

  if (row.type === 'toggle') {
    const on = text(source.on);
    if (on == null || on === row.default) {
      notes.push(`toggle row ${key} has no distinct on value - row hidden`);
      return null;
    }
    row.choices.push({ value: row.default, text: 'Off' });
    row.choices.push({ value: on, text: 'On' });
  } else {
    for (const item of list(source.choices) || []) {
      const choiceNode = node(item);
      if (!choiceNode || !Object.prototype.hasOwnProperty.call(choiceNode, 'value')) continue;
      const value = text(choiceNode.value);
      const choice = {
        value: value == null ? '' : value,
        text: text(choiceNode.text) == null ? (value == null ? '' : value) : text(choiceNode.text),
      };
      // A choice that may break on a typical card carries `experimental: true`, and optionally
      // why. Both are copied only when asked for, so an unmarked choice stays the object it was
      // and an unmarked row is drawn exactly as before.
      if (choiceNode.experimental === true) {
        choice.experimental = true;
        const why = text(choiceNode.experimentalWhy);
        if (why) choice.experimentalWhy = why;
      }
      row.choices.push(choice);
    }
  }
  if (row.choices.length === 0) {
    notes.push(`row ${key} has no choices - row hidden`);
    return null;
  }

  seenKeys.add(key);
  return row;
}

function readConsole(raw, notes) {
  const source = node(raw);
  if (!source) {
    notes.push('a console control is not an object - control hidden');
    return null;
  }
  const key = text(source.key);
  if (!key || !isKey(key)) {
    notes.push('a console control has no usable key - control hidden');
    return null;
  }
  const options = [];
  for (const rawOption of list(source.options) || []) {
    const optionNode = node(rawOption);
    if (!optionNode) continue;
    const value = text(optionNode.value);
    const label = text(optionNode.label);
    if (value == null || !label) continue;
    options.push({ value, label, detail: text(optionNode.detail) || '' });
  }
  if (options.length < 2) {
    notes.push(`console control ${key} has fewer than two options - control hidden`);
    return null;
  }
  const named = text(source.default);
  const fallback = options.some((option) => option.value === named) ? named : options[0].value;
  return {
    type: 'console',
    key,
    title: text(source.title) || 'CONSOLE MODE',
    default: fallback,
    options,
  };
}

// `subtitles` is keyed by the console value; `subtitle` is the fallback.
function readSubtitles(raw) {
  const source = node(raw);
  if (!source) return null;
  const subtitles = {};
  for (const [value, line] of Object.entries(source)) {
    const textline = text(line);
    if (textline) subtitles[value] = textline;
  }
  return Object.keys(subtitles).length > 0 ? subtitles : null;
}

function readPage(raw, notes, seenKeys) {
  const source = node(raw);
  if (!source) return null;
  const title = text(source.title);
  if (!title) return null;
  let consoleControl = source.console == null ? null : readConsole(source.console, notes);
  // The console is not a row, but it may not share a key with one either.
  if (consoleControl) {
    if (seenKeys.has(consoleControl.key)) {
      notes.push(`duplicate console ${consoleControl.key} - control hidden`);
      consoleControl = null;
    } else {
      seenKeys.add(consoleControl.key);
    }
  }
  const sections = [];
  for (const rawSection of list(source.sections) || []) {
    const sectionNode = node(rawSection);
    if (!sectionNode) continue;
    const sectionTitle = text(sectionNode.title);
    if (!sectionTitle) continue;
    const rows = [];
    for (const rawRow of list(sectionNode.rows) || []) {
      const row = readRow(rawRow, notes, seenKeys);
      if (row) rows.push(row);
    }
    sections.push({ title: sectionTitle, hint: text(sectionNode.hint) || '', rows });
  }
  // Which sidebar group the page belongs to: the Save manager stands on its own, everything else
  // is settings. A page that names nothing is a settings page, so older layouts are unchanged.
  const group = text(source.group) === 'save' ? 'save' : 'settings';
  return {
    title,
    subtitle: text(source.subtitle) || '',
    subtitles: readSubtitles(source.subtitles),
    // A developer-only page: the panel offers it only while developer mode is on.
    dev: source.dev === true,
    // The Save manager: the renderer draws its own cards, and it holds no rows.
    saves: source.saves === true,
    group,
    console: consoleControl,
    sections,
  };
}

// The console control is tracked for unsaved changes like a row: same key, options and default.
function consoleRow(control) {
  return {
    key: control.key,
    label: control.title,
    note: '',
    info: '',
    default: control.default,
    when: null,
    variants: [],
    choices: control.options.map((option) => ({ value: option.value, text: option.label })),
  };
}

// Every row the panel can save, console controls included: the main process writes them all.
function allRows(pages) {
  const all = [];
  for (const page of pages) {
    if (page.console) all.push(consoleRow(page.console));
    for (const section of page.sections || []) {
      for (const row of section.rows || []) all.push(row);
    }
  }
  return all;
}

// A row with a `when` is shown only while its condition holds for the current values.
// The same test runs in the main process before anything is written.
function isRowVisible(row, values) {
  return conditionHolds(row && row.when, values);
}

// The note a row shows right now: the first variant whose condition holds, else its note.
function variantNote(row, values) {
  for (const variant of row.variants || []) {
    if (conditionHolds(variant.when, values)) return variant.note;
  }
  return null;
}

function rowNote(row, values) {
  const variant = variantNote(row, values);
  return variant != null ? variant : (row.note || '');
}

// Parses layout text. Never throws: a broken file comes back as `error`, empty pages and
// the warnings that name what was dropped.
function parseLayout(rawText) {
  const notes = [];
  let root;
  try {
    root = JSON.parse(rawText);
  } catch (error) {
    return { pages: [], error: `layout.json could not be read (${error.message})`, notes: [] };
  }
  const source = node(root);
  if (!source) {
    return { pages: [], error: 'layout.json could not be read (the file is not an object)', notes: [] };
  }
  const pages = [];
  const seenKeys = new Set();
  // `tabs` is accepted as the older name for `pages`.
  for (const rawPage of list(source.pages) || list(source.tabs) || []) {
    const page = readPage(rawPage, notes, seenKeys);
    if (page) pages.push(page);
  }
  if (pages.length === 0) notes.push('layout.json: no pages');
  return { pages, error: null, notes };
}

function loadLayout(file) {
  let rawText;
  try {
    rawText = fs.readFileSync(file, 'utf8');
  } catch (error) {
    return { pages: [], error: 'layout.json could not be read', notes: [], source: file };
  }
  const parsed = parseLayout(rawText);
  return { ...parsed, source: file };
}

module.exports = {
  allRows,
  conditionHolds,
  consoleRow,
  isRowVisible,
  loadLayout,
  parseLayout,
  readRow,
  rowNote,
  variantNote,
};
