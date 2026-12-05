'use strict';

// Pure layout reader: src/layout.json decides the pages, the rows and the choices.
// Nothing here touches Electron, so `node --test` can drive it directly.

const fs = require('node:fs');
const { isSettingKey } = require('./settings-store');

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

// A row's `when` names another row's key and the value(s) that keep it on screen. Anything
// else is ignored: an unreadable condition never hides a row.
function readWhen(raw, key, notes) {
  const source = node(raw);
  if (!source) {
    notes.push(`row ${key} has a when that is not an object - shown always`);
    return null;
  }
  const controller = text(source.key);
  if (!controller || !isSettingKey(controller)) {
    notes.push(`row ${key} has a when without a DARNER_ key - shown always`);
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
  if (!isSettingKey(key)) {
    notes.push(`row ${key} has a key that is not DARNER_ - row hidden`);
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
  const kind = text(source.kind);
  const row = {
    key,
    label,
    note: text(source.note) || '',
    default: text(source.default) == null ? '' : text(source.default),
    emptyIs: text(source.emptyIs),
    kind: kind === 'streams' || kind === 'dump' ? kind : null,
    when: source.when == null ? null : readWhen(source.when, key, notes),
    variants: [],
    choices: [],
    setKeys: [],
  };

  for (const rawVariant of list(source.variants) || []) {
    const variant = readVariant(rawVariant, key, notes);
    if (variant) row.variants.push(variant);
  }

  const rawChoices = list(source.choices) || [];
  for (const item of rawChoices) {
    const choiceNode = node(item);
    if (!choiceNode || !Object.prototype.hasOwnProperty.call(choiceNode, 'value')) continue;
    const value = text(choiceNode.value);
    let sets = null;
    const rawSets = node(choiceNode.set);
    if (rawSets) {
      sets = {};
      for (const [setKey, setValue] of Object.entries(rawSets)) {
        const written = text(setValue);
        if (written != null && isSettingKey(setKey)) sets[setKey] = written;
      }
    }
    row.choices.push({
      value: value == null ? '' : value,
      text: text(choiceNode.text) == null ? (value == null ? '' : value) : text(choiceNode.text),
      set: sets || {},
    });
  }
  if (row.choices.length === 0) {
    notes.push(`row ${key} has no choices - row hidden`);
    return null;
  }

  // The union of what any choice writes, in first-seen order.
  for (const choice of row.choices) {
    for (const setKey of Object.keys(choice.set)) {
      if (!row.setKeys.includes(setKey)) row.setKeys.push(setKey);
    }
  }

  // A linked row is all or nothing: a choice that writes only some keys would leave the
  // rest at whatever the file held, which is not what its label promises.
  if (row.setKeys.length > 0) {
    for (const choice of row.choices) {
      for (const setKey of row.setKeys) {
        if (!Object.prototype.hasOwnProperty.call(choice.set, setKey)) {
          notes.push(`row ${key} has a choice that does not set ${setKey} - row hidden`);
          return null;
        }
      }
    }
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
  if (!key || !isSettingKey(key)) {
    notes.push('a console control has no DARNER_ key - control hidden');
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
  return {
    title,
    subtitle: text(source.subtitle) || '',
    subtitles: readSubtitles(source.subtitles),
    // A developer-only page: the panel offers it only while developer mode is on.
    dev: source.dev === true,
    console: consoleControl,
    sections,
  };
}

// The console control writes a game setting like a row does, so the save path can treat it as
// one: same key, same options, no linked keys of its own.
function consoleRow(control) {
  return {
    key: control.key,
    label: control.title,
    note: '',
    default: control.default,
    emptyIs: null,
    kind: null,
    when: null,
    variants: [],
    choices: control.options.map((option) => ({
      value: option.value,
      text: option.label,
      set: {},
    })),
    setKeys: [],
  };
}

// Every row the panel can write, console controls included: the main process saves them all.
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
  loadLayout,
  parseLayout,
  readRow,
  rowNote,
  variantNote,
};
