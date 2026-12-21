'use strict';

// Renderer: builds every page from layout.json, keeps the chosen values locally, and
// asks the main process to keep the launch settings. No framework, no bundler.

import { hasUnsavedChanges } from './dirty.mjs';
import { navMeta } from './nav-meta.mjs';
import { engineUpdateRow } from './engine-update.mjs';
import {
  detailsKey,
  engineDetails,
  formatLocalSeconds,
  formatStampLocal,
  formatStampWhen,
  formatWhen,
  launcherDetails,
} from './details-card.mjs';
import { experimentalBadge, hasExperimentalChoice } from './picker.mjs';
import { activeSaveContainers, defaultBackupTitle, latestActiveSave } from './save-list.mjs';

const api = window.zeex;

const icons = {
  saves:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 2.5h8.1l2.8 2.8v8.2H2.8z"/><path d="M5.2 2.5v3.4h5.2V2.5"/><path d="M4.8 9.4h6.4v4.1H4.8z"/></svg>',
  general:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4h5M10.5 4h3M2.5 8h3M8.5 8h5M2.5 12h6.5M12 12h1.5"/><circle cx="9" cy="4" r="1.6"/><circle cx="7" cy="8" r="1.6"/><circle cx="10.5" cy="12" r="1.6"/></svg>',
  advanced:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.6 2.2a3.4 3.4 0 0 0-3.9 4.6l-4.2 4.2a1.3 1.3 0 0 0 0 1.9l.6.6a1.3 1.3 0 0 0 1.9 0l4.2-4.2a3.4 3.4 0 0 0 4.6-3.9l-2 2-1.7-.3-.3-1.7z"/></svg>',
  launcher:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.6v1.9M8 12.5v1.9M1.6 8h1.9M12.5 8h1.9M3.5 3.5l1.3 1.3M11.2 11.2l1.3 1.3M12.5 3.5l-1.3 1.3M4.8 11.2l-1.3 1.3"/></svg>',
  folder:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1.8 4.2a1 1 0 0 1 1-1h3.1l1.5 1.6h5.8a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z"/></svg>',
  trash:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.8 4.6h10.4M6.1 4.6V3.1h3.8v1.5M4.2 4.6l.6 8.2a1 1 0 0 0 1 .9h4.4a1 1 0 0 0 1-.9l.6-8.2M6.7 7.2v4M9.3 7.2v4"/></svg>',
  menu:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 4.2h11M2.5 8h11M2.5 11.8h11"/></svg>',
  rename:
    '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.8 2.8l2.4 2.4M2.8 13.2l.7-2.9 7-7a1.3 1.3 0 0 1 1.8 0l.5.5a1.3 1.3 0 0 1 0 1.8l-7 7z"/></svg>',
};

const el = {
  frame: document.getElementById('frame'),
  titlebarDrag: document.getElementById('titlebarDrag'),
  minimize: document.getElementById('minimizeButton'),
  close: document.getElementById('closeButton'),
  nav: document.getElementById('nav'),
  title: document.getElementById('pageTitle'),
  subtitle: document.getElementById('pageSubtitle'),
  folderPath: document.getElementById('folderPath'),
  chooseFolder: document.getElementById('chooseFolder'),
  content: document.getElementById('content'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  dirtyText: document.getElementById('dirtyText'),
  save: document.getElementById('saveButton'),
  play: document.getElementById('playButton'),
  pick: document.getElementById('pickLayer'),
  pickError: document.getElementById('pickError'),
  pickOpen: document.getElementById('pickOpen'),
  pickLater: document.getElementById('pickLater'),
  modal: document.getElementById('modalLayer'),
  modalError: document.getElementById('modalError'),
  modalCancel: document.getElementById('modalCancel'),
  modalDiscard: document.getElementById('modalDiscard'),
  modalSave: document.getElementById('modalSave'),
  confirm: document.getElementById('confirmLayer'),
  confirmTitle: document.getElementById('confirmTitle'),
  confirmBody: document.getElementById('confirmBody'),
  confirmOk: document.getElementById('confirmOk'),
  confirmCancel: document.getElementById('confirmCancel'),
  backupLayer: document.getElementById('backupLayer'),
  backupTitle: document.getElementById('backupTitle'),
  backupBody: document.getElementById('backupBody'),
  backupName: document.getElementById('backupName'),
  backupError: document.getElementById('backupError'),
  backupCancel: document.getElementById('backupCancel'),
  backupConfirm: document.getElementById('backupConfirm'),
};

let state = null;
let values = {};
let pageIndex = 0;
let commandInput = null;
let pickDismissed = false;
let lastSelfKey = '';

function rowRows() {
  const all = [];
  for (const page of state.pages) {
    for (const section of page.sections || []) {
      for (const row of section.rows || []) all.push(row);
    }
  }
  return all;
}

// The console control is tracked for unsaved changes like a row: same key, options and default.
// The main process carries the same row.
function consoleRow(page) {
  const control = page && page.console;
  if (!control) return null;
  return {
    key: control.key,
    label: control.title,
    note: '',
    default: control.default,
    when: null,
    variants: [],
    choices: (control.options || []).map((option) => ({
      value: option.value,
      text: option.label,
    })),
  };
}

function trackedRows() {
  const all = rowRows();
  for (const page of state.pages) {
    const consoleRowForPage = consoleRow(page);
    if (consoleRowForPage) all.push(consoleRowForPage);
  }
  return all;
}

// `subtitles` is keyed by the console value; `subtitle` is the fallback.
function pageSubtitle(page) {
  const control = page.console;
  const map = page.subtitles;
  if (control && map && typeof map === 'object') {
    const chosen = map[values[control.key]];
    if (typeof chosen === 'string' && chosen) return chosen;
  }
  return page.subtitle || '';
}

// The note a row shows right now: the first variant whose condition holds, else its note.
function conditionHolds(when) {
  if (!when || !when.key) return true;
  const current = values[when.key];
  if (Array.isArray(when.in)) return when.in.includes(current);
  if (when.equals != null) return when.equals === current;
  return true;
}

function rowNote(row) {
  for (const variant of row.variants || []) {
    if (conditionHolds(variant.when)) return variant.note;
  }
  return row.note || '';
}

function shownLabel(row, token) {
  const choice = row.choices.find((item) => item.value === token);
  if (choice) return choice.text;
  return String(token || '(empty)');
}

// A row with a `when` is shown only while its condition holds for the current values.
// The same test runs in the main process before anything is written.
function isRowVisible(row) {
  const when = row.when;
  if (!when || !when.key) return true;
  const current = values[when.key];
  if (Array.isArray(when.in)) return when.in.includes(current);
  if (when.equals != null) return when.equals === current;
  return true;
}

function visibleKeys() {
  const keys = new Set();
  for (const row of rowRows()) if (isRowVisible(row)) keys.add(row.key);
  return keys;
}

// The Save button follows exactly what a save would write: off while the panel matches the stored
// values, on while anything visible differs, and off again once a save has written it.
function updateDirty() {
  const changed = hasUnsavedChanges(trackedRows(), values, state.baseline || {}, isRowVisible);
  el.dirtyText.hidden = !changed;
  el.save.disabled = !changed;
}

function setStatus(status) {
  if (!status) return;
  el.statusText.textContent = status.text || '';
  el.statusDot.classList.toggle('error', !!status.error);
}

function updateFolder() {
  const full = state.gameDir || '';
  let shown = 'Not chosen yet';
  if (full) {
    const leaf = full.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || full;
    shown = leaf.length <= 34 ? leaf : `…${leaf.slice(-33)}`;
  }
  el.folderPath.textContent = shown;
  el.folderPath.title = full || 'ZX.exe was not found in a known folder';
}

// The engine (ZX.exe) has to be in the game folder before anything can start; the folder alone
// is not enough, and Play never turns itself on while the download is still pending.
function updatePlay() {
  el.play.disabled = !!state.running || !state.engineInstalled;
}

// The first-run modal: the game executable is asked for before the panel is used. It stays
// until a game folder is chosen or the player puts it aside.
function showPick() {
  el.pick.hidden = false;
  el.pickOpen.focus();
}

function hidePick() {
  el.pick.hidden = true;
}

function updatePickError() {
  const message = state.pickError || '';
  el.pickError.textContent = message;
  el.pickError.hidden = !message;
}

async function chooseGame() {
  el.pickOpen.disabled = true;
  el.pickLater.disabled = true;
  // The modal has been answered: a state push that arrives while the picker is open must not put
  // it back. Success hides it through the game folder; a cancel leaves the panel usable, with no
  // game folder and Play off.
  pickDismissed = true;
  try {
    const result = await api.chooseGame();
    hidePick();
    if (result && result.ok) state.gameFound = true;
    updatePickError();
    updateFolder();
    updatePlay();
  } finally {
    el.pickOpen.disabled = false;
    el.pickLater.disabled = false;
  }
}

// ---------------------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------------------
// The Save manager stands alone at the top of the sidebar; every other page is settings. The
// separator is drawn where the group changes, so adding a settings page needs nothing here.
function pageIcon(page) {
  if (page.launcher) return icons.launcher;
  if (page.saves) return icons.saves;
  return page.dev ? icons.advanced : icons.general;
}

function navSeparator(label = '') {
  const line = document.createElement('div');
  line.className = 'nav-separator';
  line.setAttribute('role', 'presentation');
  if (label) line.textContent = label;
  return line;
}

function renderNav() {
  el.nav.textContent = '';
  let lastGroup = null;
  state.pages.forEach((page, index) => {
    const group = page.group || 'settings';
    if (lastGroup !== null && group !== lastGroup) {
      el.nav.appendChild(navSeparator(group === 'settings' ? 'SETTINGS' : ''));
    }
    lastGroup = group;
    if (page.launcher) {
      const spacer = document.createElement('div');
      spacer.className = 'nav-spacer';
      el.nav.appendChild(spacer);
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'nav-item';
    button.dataset.index = String(index);
    button.innerHTML = pageIcon(page);
    const label = document.createElement('span');
    label.className = 'nav-label';
    label.textContent = page.title;
    button.appendChild(label);
    if (page.launcher) button.appendChild(navMetaElement());
    button.addEventListener('click', () => showPage(index));
    el.nav.appendChild(button);
  });
  if (!state.pages.some((page) => page.launcher)) {
    if (lastGroup !== null && lastGroup !== 'settings') el.nav.appendChild(navSeparator('SETTINGS'));
    const spacer = document.createElement('div');
    spacer.className = 'nav-spacer';
    el.nav.appendChild(spacer);
    const launcher = document.createElement('button');
    launcher.type = 'button';
    launcher.className = 'nav-item';
    launcher.dataset.index = String(state.pages.length);
    launcher.innerHTML = icons.launcher;
    const fallbackLabel = document.createElement('span');
    fallbackLabel.className = 'nav-label';
    fallbackLabel.textContent = 'Launcher';
    launcher.appendChild(fallbackLabel);
    launcher.appendChild(navMetaElement());
    el.nav.appendChild(launcher);
  }
  updateNavMeta();
}

// The right-hand text on the Launcher item: the running version on line 1, and an update's
// second line ("Update available" / "Restart to update") under the label. The label may
// ellipsize if a font ever needs it; the version and the second line never do.
function navMetaElement() {
  const meta = document.createElement('span');
  meta.dataset.navMeta = 'launcher';
  renderMetaLine(meta, navMeta(state && state.selfUpdate));
  return meta;
}

function renderMetaLine(meta, info) {
  meta.className = `nav-meta ${info.kind}`;
  meta.title = info.title || '';
  meta.textContent = '';
  for (const segment of info.segments) {
    const piece = document.createElement('span');
    piece.className = segment.tone === 'accent' ? 'nav-accent' : 'nav-version';
    piece.textContent = segment.text;
    meta.appendChild(piece);
  }
}

function applyNavMeta(meta, info) {
  renderMetaLine(meta, info);
  const item = meta.closest('.nav-item');
  if (!item) return;
  item.classList.toggle('has-sub', !!info.sub);
  let sub = item.querySelector('.nav-sub');
  if (!sub) {
    sub = document.createElement('span');
    sub.className = 'nav-sub';
    item.appendChild(sub);
  }
  sub.textContent = info.sub || '';
  sub.hidden = !info.sub;
}

function updateNavMeta() {
  const info = navMeta(state && state.selfUpdate);
  for (const meta of el.nav.querySelectorAll('[data-nav-meta="launcher"]')) {
    applyNavMeta(meta, info);
  }
}

function markActive() {
  for (const button of el.nav.querySelectorAll('.nav-item')) {
    button.classList.toggle('active', Number(button.dataset.index) === pageIndex);
  }
}

function showPage(index) {
  const page = state.pages[index];
  if (!page) return;
  pageIndex = index;
  markActive();
  el.title.textContent = page.title;
  renderPage();
  el.content.scrollTop = 0;
  updateDirty();
}

// Rebuilds the current page in place: a change to a controlling row shows or hides rows
// without a save, keeps the scroll where the user left it, and swaps the subtitle.
function renderPage() {
  const page = state.pages[pageIndex];
  if (!page) return;
  closePicker();
  closeSavesMenu(false);
  const top = el.content.scrollTop;
  el.subtitle.textContent = pageSubtitle(page);
  el.content.textContent = '';
  const banner = layoutBanner();
  if (banner) el.content.appendChild(banner);
  if (page.dev) el.content.appendChild(devBanner());
  if (page.launcher) renderLauncherPage();
  else if (page.saves) renderSavesPage();
  else {
    if (page.console) el.content.appendChild(consoleBlock(page));
    renderSettingsPage(page);
  }
  el.content.scrollTop = top;
}

// A developer-only page says what it is: the tuning below is for support, not for playing.
function devBanner() {
  const banner = document.createElement('div');
  banner.className = 'dev-banner';
  banner.textContent = 'Advanced is for support and diagnostics: engine tuning that is not ' +
    'needed to play. Turn Developer mode off on the Launcher page to hide it.';
  return banner;
}

function layoutBanner() {
  if (!state.layoutError && (!state.layoutNotes || state.layoutNotes.length === 0)) return null;
  const banner = document.createElement('div');
  banner.className = 'banner';
  const title = document.createElement('div');
  title.className = 'banner-title';
  title.textContent = state.layoutError || 'layout.json: some rows were dropped';
  banner.appendChild(title);
  const notes = state.layoutNotes || [];
  if (notes.length > 0) {
    const list = document.createElement('ul');
    for (const note of notes) {
      const item = document.createElement('li');
      item.textContent = note;
      list.appendChild(item);
    }
    banner.appendChild(list);
  }
  return banner;
}

// ---------------------------------------------------------------------------------------
// Settings pages
// ---------------------------------------------------------------------------------------
function card(title, hint, action = null) {
  const section = document.createElement('section');
  section.className = 'card';
  const head = document.createElement('div');
  head.className = 'card-head';
  const heading = document.createElement('h2');
  heading.className = 'card-title';
  heading.textContent = title;
  head.appendChild(heading);
  if (action) head.appendChild(action);
  section.appendChild(head);
  const accent = document.createElement('div');
  accent.className = 'card-accent';
  section.appendChild(accent);
  if (hint) {
    const note = document.createElement('p');
    note.className = 'card-hint';
    note.textContent = hint;
    section.appendChild(note);
  }
  const rowsBox = document.createElement('div');
  rowsBox.className = 'card-rows';
  section.appendChild(rowsBox);
  return { section, rowsBox };
}

function rowText(row) {
  const text = document.createElement('div');
  text.className = 'row-text';
  const label = document.createElement('div');
  label.className = 'row-label';
  // The info sits inside the label line, so a row without it keeps the exact markup it had.
  if (row.info) {
    label.appendChild(document.createTextNode(row.label));
    const info = document.createElement('span');
    info.className = 'row-info';
    info.tabIndex = 0;
    info.setAttribute('role', 'note');
    info.setAttribute('aria-label', `More information about ${row.label}`);
    info.dataset.info = row.info;
    info.textContent = 'i';
    label.appendChild(info);
  } else {
    label.textContent = row.label;
  }
  text.appendChild(label);
  const noteLine = rowNote(row);
  if (noteLine) {
    const note = document.createElement('div');
    note.className = 'row-note';
    note.textContent = noteLine;
    text.appendChild(note);
  }
  return text;
}

function buildSelect(row) {
  // A choice that may break on a typical card carries a badge, and a native <select> can only
  // hold text in its options, so those rows get the launcher's own list. Every other row keeps
  // the native control and is drawn exactly as it was.
  if (hasExperimentalChoice(row)) return buildPicker(row);
  const wrap = document.createElement('div');
  wrap.className = 'select-wrap';
  const select = document.createElement('select');
  select.className = 'select';
  select.setAttribute('aria-label', row.label);
  const current = values[row.key];
  const known = row.choices.some((choice) => choice.value === current);
  for (const choice of row.choices) {
    const option = document.createElement('option');
    option.value = choice.value;
    option.textContent = choice.text;
    select.appendChild(option);
  }
  if (!known) {
    const option = document.createElement('option');
    option.value = current;
    option.textContent = shownLabel(row, current);
    select.appendChild(option);
  }
  select.value = current;
  select.addEventListener('change', () => applyChange(row, select.value));
  wrap.appendChild(select);
  return wrap;
}

// The badge on a choice: a small amber pill, and the reason as its tooltip.
function choiceBadge(choice) {
  const badge = experimentalBadge(choice);
  if (!badge) return null;
  const pill = document.createElement('span');
  pill.className = 'badge';
  pill.textContent = badge.text;
  pill.title = badge.title;
  return pill;
}

// At most one list is open, so a second picker, a click elsewhere or a re-render always closes the
// last one instead of leaving it behind.
let openPicker = null;

function closePicker() {
  if (openPicker) openPicker();
}

// The same closed box as a select, with the launcher's own list under it: each choice is its text
// and, when marked, the badge. Choosing is still applyChange, so saving and the row's environment
// are the row's, not the control's.
function buildPicker(row) {
  const current = values[row.key];
  const choices = row.choices.slice();
  if (!choices.some((choice) => choice.value === current)) {
    choices.push({ value: current, text: shownLabel(row, current) });
  }
  const chosen = choices.find((choice) => choice.value === current) || null;
  const wrap = document.createElement('div');
  wrap.className = 'select-wrap picker';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'select picker-button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-label', row.label);
  const value = document.createElement('span');
  value.className = 'picker-value';
  value.textContent = chosen ? chosen.text : String(current || '(empty)');
  button.appendChild(value);
  const chosenBadge = chosen ? choiceBadge(chosen) : null;
  if (chosenBadge) button.appendChild(chosenBadge);

  const list = document.createElement('div');
  list.className = 'picker-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', row.label);
  list.hidden = true;
  const options = [];
  for (const choice of choices) {
    const isChosen = choice.value === current;
    const option = document.createElement('button');
    option.type = 'button';
    option.className = isChosen ? 'picker-option selected' : 'picker-option';
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', isChosen ? 'true' : 'false');
    option.tabIndex = -1;
    const text = document.createElement('span');
    text.className = 'picker-option-text';
    text.textContent = choice.text;
    option.appendChild(text);
    const pill = choiceBadge(choice);
    if (pill) option.appendChild(pill);
    option.addEventListener('click', () => {
      hide();
      if (isChosen) return;
      if (!applyChange(row, choice.value)) renderPage();
    });
    list.appendChild(option);
    options.push(option);
  }

  function hide(focusBack) {
    if (list.hidden) return;
    list.hidden = true;
    wrap.classList.remove('open', 'up');
    button.setAttribute('aria-expanded', 'false');
    if (openPicker === hide) openPicker = null;
    if (focusBack) button.focus();
  }

  function show() {
    closePicker();
    list.hidden = false;
    wrap.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    // The list hangs under the control, or over it when the page has more room above.
    const control = button.getBoundingClientRect();
    const view = el.content.getBoundingClientRect();
    const below = view.bottom - control.bottom;
    const above = control.top - view.top;
    wrap.classList.toggle('up', list.offsetHeight + 8 > below && above > below);
    openPicker = hide;
    const start = options.find((option) => option.getAttribute('aria-selected') === 'true') ||
      options[0];
    if (start) start.focus();
  }

  button.addEventListener('click', () => {
    if (list.hidden) show();
    else hide();
  });
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    show();
  });
  list.addEventListener('keydown', (event) => {
    const at = options.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      hide(true);
      return;
    }
    if (event.key === 'Tab') {
      hide(false);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (options.length === 0) return;
    const from = at < 0 ? 0 : at;
    const step = event.key === 'ArrowDown' ? 1 : options.length - 1;
    options[(from + step) % options.length].focus();
  });

  wrap.appendChild(button);
  wrap.appendChild(list);
  return wrap;
}

// A row that just came into view shows what was loaded, not an earlier edit of it.
function applyChange(row, value) {
  const before = visibleKeys();
  values[row.key] = value;
  api.setValue(row.key, value);
  let appeared = false;
  for (const key of visibleKeys()) {
    if (before.has(key)) continue;
    values[key] = state.initial[key];
    api.setValue(key, state.initial[key]);
    appeared = true;
  }
  updateDirty();
  const rerender = appeared ||
    rowRows().some((item) => item.when && item.when.key === row.key);
  if (rerender) renderPage();
  return rerender;
}

// A row is a select unless layout.json calls it a toggle: then it is the same switch the
// Launcher page uses, and its two values are the row's choices (off first, then on).
function normalRow(row) {
  const element = document.createElement('div');
  element.className = 'row';
  if (row.tooltip) element.title = row.tooltip;
  element.appendChild(rowText(row));
  const control = document.createElement('div');
  control.className = 'row-control';
  if (row.type === 'toggle') {
    const off = row.default;
    const on = row.choices.find((choice) => choice.value !== off);
    const onValue = on ? on.value : '1';
    control.appendChild(switchControl(
      values[row.key] !== off,
      (input) => applyChange(row, input.checked ? onValue : off),
      row.label,
    ).wrapper);
  } else {
    control.appendChild(buildSelect(row));
  }
  element.appendChild(control);
  return element;
}

// The console control sits above the cards on its page: a section-title line and one large
// card per profile. Choosing one changes the rows and the note below immediately, and Save
// writes it like any other game setting.
function consoleBlock(page) {
  const control = page.console;
  const row = consoleRow(page);
  const block = document.createElement('section');
  block.className = 'console-block';
  const heading = document.createElement('div');
  heading.className = 'console-title';
  heading.textContent = control.title || 'CONSOLE MODE';
  block.appendChild(heading);
  const grid = document.createElement('div');
  grid.className = 'console-grid';
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', control.title || 'Console mode');
  for (const option of control.options) {
    const selected = values[control.key] === option.value;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = selected ? 'console-card selected' : 'console-card';
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', selected ? 'true' : 'false');
    card.dataset.value = option.value;
    const name = document.createElement('span');
    name.className = 'console-name';
    name.textContent = option.label;
    card.appendChild(name);
    if (option.detail) {
      const detail = document.createElement('span');
      detail.className = 'console-detail';
      detail.textContent = option.detail;
      card.appendChild(detail);
    }
    card.addEventListener('click', () => {
      if (values[control.key] === option.value) return;
      if (!applyChange(row, option.value)) renderPage();
    });
    grid.appendChild(card);
  }
  block.appendChild(grid);
  return block;
}

function renderSettingsPage(page) {
  for (const section of page.sections || []) {
    const built = card(section.title, section.hint);
    for (const row of section.rows || []) {
      if (!isRowVisible(row)) continue;
      built.rowsBox.appendChild(normalRow(row));
    }
    el.content.appendChild(built.section);
  }
}

// ---------------------------------------------------------------------------------------
// Launcher page
// ---------------------------------------------------------------------------------------
function switchControl(checked, onChange, label) {
  const wrapper = document.createElement('label');
  wrapper.className = 'switch';
  wrapper.setAttribute('aria-label', label);
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.role = 'switch';
  input.checked = !!checked;
  const track = document.createElement('span');
  track.className = 'track';
  input.addEventListener('change', () => onChange(input));
  wrapper.appendChild(input);
  wrapper.appendChild(track);
  return { wrapper, input };
}

function toggleRow(row, checked, onChange) {
  const element = document.createElement('div');
  element.className = 'row';
  element.appendChild(rowText(row));
  const control = document.createElement('div');
  control.className = 'row-control';
  control.appendChild(switchControl(checked, onChange, row.label).wrapper);
  element.appendChild(control);
  return element;
}

function renderLauncherPage() {
  const built = card('STARTUP');
  built.rowsBox.appendChild(toggleRow(
    {
      label: 'Auto update',
      note: 'On each start, check GitHub for a newer ZX.exe and download it; it installs on the next play.',
    },
    state.launcher.autoUpdate,
    async (input) => {
      el.statusText.textContent = 'Saving launcher setting…';
      const result = await api.setAutoUpdate(input.checked);
      if (!result || !result.ok) input.checked = !input.checked;
    },
  ));

  built.rowsBox.appendChild(toggleRow(
    {
      label: 'Developer mode',
      note: 'Shows engine tuning and diagnostics. Not needed to play.',
    },
    state.launcher.developer,
    async (input) => {
      el.statusText.textContent = 'Saving launcher setting…';
      const result = await api.setDeveloper(input.checked);
      if (!result || !result.ok) input.checked = !input.checked;
    },
  ));

  el.content.appendChild(built.section);
  renderDetailsCard();
  renderEngineCard();
  renderLauncherCard();
  // The custom launch command is a developer affordance: nothing on a player's panel runs a
  // command line in place of ZX.exe.
  if (state.launcher.developer) renderCommandCard();
  else commandInput = null;
  renderLinks();
}

// The card key is the pure module's: the Launcher page re-renders when anything the cards draw
// has changed -- a check that starts or finishes, a new release, a new install record, a newer
// file -- and not for an ordinary value change elsewhere.

// The GPU row: NVIDIA's per-application shader heap. "Set up" is the only way the player ever
// sees an admin prompt, and declining it leaves Play working.
function gpuText(gpu) {
  switch (gpu.phase) {
    case 'set': return `${gpu.mb || 1024} MiB (set)`;
    case 'not-needed': return 'not needed';
    case 'checking': return 'checking…';
    case 'setting': return 'waiting for the admin prompt…';
    case 'skipped': return 'skipped — the game may crash after a few minutes';
    case 'missing': return 'not set —';
    case 'error': return gpu.detail ? `not set — ${gpu.detail}` : 'not set —';
    default: return gpu.detail || '—';
  }
}

function gpuRow(gpu) {
  const info = gpu || {};
  const row = document.createElement('div');
  row.className = 'row';
  row.appendChild(rowText({ label: 'GPU shader heap', note: '' }));
  const control = document.createElement('div');
  control.className = 'row-control';
  const wrap = document.createElement('div');
  wrap.className = 'gpu-value';
  const value = document.createElement('span');
  value.className = 'version-value';
  value.id = 'gpuHeapValue';
  value.textContent = gpuText(info);
  wrap.appendChild(value);
  if (info.canSetup && info.phase !== 'setting') {
    const button = detailButton('Set up', 'outline', async () => {
      el.statusText.textContent = 'Waiting for the admin prompt…';
      const result = await api.setupGpu();
      if (result && !result.ok) {
        el.statusText.textContent = result.state && result.state.phase === 'skipped'
          ? 'GPU setup skipped — the game may crash after a few minutes.'
          : 'GPU setup did not complete.';
      }
    });
    wrap.appendChild(button);
  }
  control.appendChild(wrap);
  row.appendChild(control);
  return row;
}

// The engine's download, when there is one: "42 %" while the bytes arrive, "Updating…" when the
// server sends no size, and one short line once it is done or has failed. Nothing is drawn while
// idle, so the card looks exactly as it did before this row existed.
function engineRow(info) {
  const row = document.createElement('div');
  row.className = 'row';
  row.appendChild(rowText({ label: info.label, note: '' }));
  const control = document.createElement('div');
  control.className = 'row-control';
  const value = document.createElement('span');
  value.className = `version-value${info.tone === 'error' ? ' error' : ''}`;
  value.id = 'engineUpdateValue';
  value.textContent = info.value;
  control.appendChild(value);
  row.appendChild(control);
  return row;
}

// The launcher's own version and update, beside the engine's (which is what STARTUP and Play
// are about). A stale install is visible at a glance here.
function renderDetailsCard() {
  const self = state.selfUpdate || {
    version: '', latest: '', phase: 'idle', error: '', portable: false, canSelfUpdate: false,
  };
  const built = card('DETAILS');
  const versionRow = document.createElement('div');
  versionRow.className = 'row';
  versionRow.appendChild(rowText({ label: 'ZeeX Launcher', note: '' }));
  const versionValue = document.createElement('div');
  versionValue.className = 'row-control';
  const versionText = document.createElement('span');
  versionText.className = 'version-value';
  versionText.id = 'launcherVersion';
  versionText.textContent = self.version || '—';
  versionValue.appendChild(versionText);
  versionRow.appendChild(versionValue);
  built.rowsBox.appendChild(versionRow);

  const latestRow = document.createElement('div');
  latestRow.className = 'row';
  latestRow.appendChild(rowText({ label: 'Latest', note: '' }));
  const latestValue = document.createElement('div');
  latestValue.className = 'row-control';
  const latestText = document.createElement('span');
  latestText.className = 'version-value';
  latestText.id = 'latestVersion';
  latestText.textContent = self.phase === 'checking' ? 'checking…'
    : self.latest ? (self.phase === 'available' || self.phase === 'downloaded' ? self.latest : 'up to date')
      : '—';
  latestValue.appendChild(latestText);
  latestRow.appendChild(latestValue);
  built.rowsBox.appendChild(latestRow);

  built.rowsBox.appendChild(gpuRow(state.gpu));

  const engineLine = engineUpdateRow(state.engineUpdate);
  if (engineLine) built.rowsBox.appendChild(engineRow(engineLine));

  const statusRow = document.createElement('div');
  statusRow.className = 'row stack';
  const statusText = document.createElement('div');
  statusText.className = 'row-note details-status';
  statusText.id = 'selfUpdateStatus';
  statusText.textContent = selfUpdateLine(self);
  statusRow.appendChild(statusText);
  built.rowsBox.appendChild(statusRow);

  const actions = document.createElement('div');
  actions.className = 'details-actions';
  if (self.canSelfUpdate && self.phase === 'downloaded') {
    actions.appendChild(detailButton('Restart to update', 'primary', () => api.installSelfUpdate()));
  } else if (self.canSelfUpdate && self.phase === 'available') {
    actions.appendChild(detailButton('Update', 'primary', () => api.downloadSelfUpdate()));
  } else if (!self.canSelfUpdate && self.phase === 'available') {
    actions.appendChild(detailButton('Download update', 'primary', () => api.openReleasePage()));
  }
  const again = document.createElement('button');
  again.type = 'button';
  again.className = 'link-button';
  again.textContent = 'Check again';
  again.addEventListener('click', () => api.checkSelfUpdate());
  actions.appendChild(again);
  built.rowsBox.appendChild(actions);

  el.content.appendChild(built.section);
}

function detailButton(label, style, onClick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `btn compact ${style}`;
  button.textContent = label;
  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await onClick();
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

// A snapshot row's hamburger: a 28x28 icon-only button with its label in aria-label and the
// tooltip, because the face is only the glyph. The menu itself is a fixed popover on
// document.body, like the row-info tooltip, so the scrolling card cannot clip it.
let openSavesMenu = null;

function closeSavesMenu(refocus = false) {
  if (!openSavesMenu) return;
  const { menu, button } = openSavesMenu;
  openSavesMenu = null;
  menu.remove();
  button.setAttribute('aria-expanded', 'false');
  if (refocus) button.focus();
}

function showSavesMenu(button, label, items) {
  const menu = document.createElement('div');
  menu.className = 'saves-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', label);
  const entries = [];
  for (const item of items) {
    const entry = document.createElement('button');
    entry.type = 'button';
    entry.className = item.danger ? 'saves-menu-item danger' : 'saves-menu-item';
    entry.setAttribute('role', 'menuitem');
    entry.tabIndex = -1;
    const glyph = document.createElement('span');
    glyph.className = 'saves-menu-icon';
    glyph.innerHTML = item.icon;
    entry.appendChild(glyph);
    const text = document.createElement('span');
    text.textContent = item.label;
    entry.appendChild(text);
    entry.addEventListener('click', async () => {
      closeSavesMenu(false);
      // Close the menu first, then disable the hamburger while the action runs: without this a
      // second click (or reopening the menu) can fire Rename/Delete again before the first settles.
      if (button.disabled) return;
      button.disabled = true;
      try {
        await item.onSelect();
      } finally {
        button.disabled = false;
      }
    });
    menu.appendChild(entry);
    entries.push(entry);
  }
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      const at = entries.indexOf(document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : entries.length - 1;
      const from = at < 0 ? 0 : at;
      entries[(from + step) % entries.length].focus();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      const current = entries.includes(document.activeElement) ? document.activeElement : entries[0];
      if (current) current.click();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSavesMenu(true);
      return;
    }
    if (event.key === 'Tab') {
      event.stopPropagation();
      closeSavesMenu(false);
    }
  });
  document.body.appendChild(menu);
  button.setAttribute('aria-expanded', 'true');
  openSavesMenu = { menu, button };
  // Measured while visible, then placed under the button, over it when there is no room below,
  // and clamped into the viewport when neither side has room.
  const rect = button.getBoundingClientRect();
  const gap = 6;
  const margin = 8;
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  let left = rect.right - width;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
  let top = rect.bottom + gap;
  if (top + height > window.innerHeight - margin) {
    const above = rect.top - gap - height;
    top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin);
  }
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  if (entries[0]) entries[0].focus();
}

function menuButton(label, items) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn compact ghost saves-icon';
  button.innerHTML = icons.menu;
  button.setAttribute('aria-label', label);
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  button.title = label;
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (openSavesMenu && openSavesMenu.button === button) {
      closeSavesMenu(false);
      return;
    }
    closeSavesMenu(false);
    showSavesMenu(button, label, items);
  });
  return button;
}

// A read-only row for the ENGINE and LAUNCHER cards: label on the left, a monospace value on the
// right, and the explanation as the whole row's tooltip (a value nobody can act on still says
// where it came from).
function valueRow(info) {
  const element = document.createElement('div');
  element.className = 'row';
  if (info.title) element.title = info.title;
  element.appendChild(rowText({ label: info.label, note: '' }));
  const control = document.createElement('div');
  control.className = 'row-control';
  const value = document.createElement('span');
  value.className = 'version-value';
  value.textContent = info.value;
  value.title = info.title || '';
  control.appendChild(value);
  element.appendChild(control);
  return element;
}

// The card's own Check again: disabled and reading "Checking…" while its check runs, so a second
// press cannot start another one.
function checkRow(button, onClick) {
  const actions = document.createElement('div');
  actions.className = 'details-actions';
  const element = document.createElement('button');
  element.type = 'button';
  element.className = 'btn compact outline';
  element.textContent = button.label;
  element.disabled = !!button.disabled;
  element.title = button.title || '';
  element.addEventListener('click', () => {
    Promise.resolve(onClick()).catch(() => {});
  });
  actions.appendChild(element);
  return actions;
}

// The engine's identity: ZX.exe has no version resource, so the record the updater keeps in
// launcher.json is what names it, with the file's own size and modified time when there is no
// record. The engine-update progress row in DETAILS stays where it was; these rows never repeat it.
function renderEngineCard() {
  const engine = state.engineUpdate || {};
  const info = engineDetails({
    update: state.update,
    latest: engine.latest || '',
    latestAt: engine.latestAt || '',
    checkedAt: engine.checkedAt || '',
    file: state.engineFile || null,
    checking: !!engine.checking,
    canCheck: !!state.gameFound,
  });
  const built = card('ENGINE',
    'ZX.exe carries no version resource; the release record in launcher.json is its identity.');
  for (const item of info.rows) built.rowsBox.appendChild(valueRow(item));
  built.rowsBox.appendChild(checkRow(info.button, () => api.checkEngineUpdate()));
  el.content.appendChild(built.section);
}

// The launcher's own build, beside the engine's: the running version, the newest release the
// self-update check found, and its own Check again (the same check DETAILS already runs, not a
// second one). No install date is recorded anywhere, so the row says so instead of guessing.
function renderLauncherCard() {
  const self = state.selfUpdate || {};
  const info = launcherDetails({
    version: self.version || '',
    found: self.found || self.latest || '',
    phase: self.phase || 'idle',
  });
  const built = card('LAUNCHER',
    'The running build, and the newest release the self-update check found.');
  for (const item of info.rows) built.rowsBox.appendChild(valueRow(item));
  built.rowsBox.appendChild(checkRow(info.button, () => api.checkSelfUpdate()));
  el.content.appendChild(built.section);
}

// What the card says under Latest: the same words the footer uses.
function selfUpdateLine(self) {
  if (self.portable) {
    if (self.phase === 'available') return `The portable does not update itself; download ${self.latest}.`;
    if (self.phase === 'error') {
      return `The portable does not update itself; download the new one. (${self.error})`;
    }
    return 'The portable does not update itself; download the new one.';
  }
  if (!self.canSelfUpdate) return 'This build does not update itself; download the new one.';
  if (self.phase === 'checking') return 'Checking for a newer launcher…';
  if (self.phase === 'available') return `Update ${self.latest} is available.`;
  if (self.phase === 'downloading') return `Downloading update ${self.latest}… ${self.progress || 0}%`;
  if (self.phase === 'downloaded') {
    return `Update ${self.latest} downloaded — it installs when you close the launcher.`;
  }
  if (self.phase === 'error') return `Update check failed: ${self.error || 'unknown error'}`;
  return self.latest ? 'Up to date.' : 'No check has run yet.';
}

function renderCommandCard() {
  const built = card('CUSTOM LAUNCH', 'Runs instead of the normal ZX.exe line.');
  const commandRow = document.createElement('div');
  commandRow.className = 'row stack';
  const top = document.createElement('div');
  top.className = 'row-top';
  top.appendChild(rowText({
    label: 'Custom launch command',
    note: 'Run this instead of ZX.exe: a .cmd/.ps1/.exe path or a command line. Runs in the game folder.',
  }));
  const control = document.createElement('div');
  control.className = 'row-control';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'command-input';
  input.spellcheck = false;
  input.placeholder = 'e.g. start.bat --windowed';
  input.value = state.launcher.customCommand.command || '';
  input.disabled = !state.launcher.customCommand.enabled;
  const switchBox = switchControl(state.launcher.customCommand.enabled, (box) => {
    input.disabled = !box.checked;
    api.setCustomCommand({ enabled: box.checked, command: input.value });
  }, 'Custom launch command');
  control.appendChild(switchBox.wrapper);
  top.appendChild(control);
  commandRow.appendChild(top);
  commandRow.appendChild(input);

  const writeCommand = () => api.setCustomCommand({ enabled: !input.disabled, command: input.value });
  input.addEventListener('input', writeCommand);
  input.addEventListener('change', writeCommand);
  input.addEventListener('blur', writeCommand);
  commandInput = input;
  built.rowsBox.appendChild(commandRow);
  el.content.appendChild(built.section);
}

function renderLinks() {
  const links = document.createElement('div');
  links.className = 'link-row';
  const folderLink = document.createElement('button');
  folderLink.type = 'button';
  folderLink.className = 'link-button';
  folderLink.textContent = 'Open game folder';
  folderLink.addEventListener('click', () => api.openGameFolder());
  const dot = document.createElement('span');
  dot.className = 'link-dot';
  dot.textContent = '·';
  const logsLink = document.createElement('button');
  logsLink.type = 'button';
  logsLink.className = 'link-button';
  logsLink.textContent = 'Open logs';
  logsLink.addEventListener('click', () => api.openLogs());
  links.appendChild(folderLink);
  links.appendChild(dot);
  links.appendChild(logsLink);
  el.content.appendChild(links);
}

// ---------------------------------------------------------------------------------------
// Save manager page
// ---------------------------------------------------------------------------------------
// The list is read when this page is drawn and after every action. It is never part of the state
// snapshot: nothing here can reach the window's first paint.
const savesView = {
  request: 0,
  loading: true,
  loaded: false,
  error: '',
  containers: [],
  snapshots: [],
  saves: '',
  store: '',
  active: null,
  kept: null,
};
// The first read waits for the window's first frame: the saves folder is disk work, and nothing
// about it may stand between the process and the paint.
let firstPaintDone = false;
let savesPending = false;

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  if (value >= 1024) return `${Math.round(value / 1024)} KB`;
  return `${value} B`;
}

// A save header's saved time: Unix seconds, shown relative while recent and exactly once old.
// No value is shown as a dash by the caller rather than guessed from the directory. Snapshot
// `created` stamps go through formatStampWhen, which ends in the same wording.
function formatUnixTime(seconds, now = Date.now()) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  return formatWhen(seconds * 1000, now) || '';
}

// Join meta segments with the middle dot; a segment is a string or a span { text, className,
// title } (used for the pink date-time and completion figures).
function joinMeta(parts) {
  const out = [];
  for (const part of parts) {
    if (part == null) continue;
    if (out.length > 0) out.push(' · ');
    out.push(part);
  }
  return out;
}

function savesMeta(parts, error = false) {
  const note = document.createElement('div');
  note.className = error ? 'row-note saves-meta error' : 'row-note saves-meta';
  const segments = Array.isArray(parts) ? parts : [parts];
  for (const segment of segments) {
    if (typeof segment === 'string') {
      note.appendChild(document.createTextNode(segment));
      continue;
    }
    const span = document.createElement('span');
    span.className = segment.className || '';
    span.textContent = segment.text;
    if (segment.title) span.title = segment.title;
    note.appendChild(span);
  }
  return note;
}

// One save or one snapshot: what it is on the left, its name and numbers under it, its buttons on
// the right. The same `.row` the settings cards use.
function savesRow({ title, lead = '', meta, error = false, buttons = [], menu = null }) {
  const element = document.createElement('div');
  element.className = menu ? 'row saves-row' : 'row';
  const text = document.createElement('div');
  text.className = 'row-text';
  const label = document.createElement('div');
  label.className = 'row-label';
  // The completion figure leads the line in the accent colour so a save's progress reads first.
  if (lead) {
    const badge = document.createElement('span');
    badge.className = 'save-lead';
    badge.textContent = lead;
    label.appendChild(badge);
  }
  label.appendChild(document.createTextNode(title));
  text.appendChild(label);
  if (meta) text.appendChild(savesMeta(meta, error));
  element.appendChild(text);
  const control = document.createElement('div');
  control.className = 'row-control';
  if (buttons.length > 0 || menu) {
    const box = document.createElement('div');
    box.className = 'saves-actions';
    for (const button of buttons) box.appendChild(button);
    if (menu) box.appendChild(menu);
    control.appendChild(box);
  }
  element.appendChild(control);
  return element;
}

// The Active saves Backup button: its click only starts `backupTree`, which disables the button
// for the whole flow (name prompt, overwrite confirm, retry) and enables it again in `finally`.
function backupButton() {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn compact outline';
  button.textContent = 'Backup';
  button.addEventListener('click', () => backupTree(button));
  return button;
}

function renderSavesPage() {
  const active = card('ACTIVE SAVES',
    'The saves the game is writing now, one row per save. Backup copies the whole saves tree ' +
    'into the store after asking for a name.',
    backupButton());
  const kept = card('BACKED UP SAVES',
    'Copies kept outside the live saves. Restore replaces all current saves with one, and the ' +
    'saves that are there are backed up first.');
  savesView.active = active.rowsBox;
  savesView.kept = kept.rowsBox;
  el.content.appendChild(active.section);
  el.content.appendChild(kept.section);
  renderSavesLists();
  if (firstPaintDone) loadSaves();
  else savesPending = true;
}

function renderSavesLists() {
  closeSavesMenu(false);
  if (!savesView.active || !savesView.kept) return;
  savesView.active.textContent = '';
  savesView.kept.textContent = '';
  if (savesView.loading && !savesView.loaded) {
    savesView.active.appendChild(savesMeta('Reading the saves…'));
    savesView.kept.appendChild(savesMeta('Reading the store…'));
    return;
  }
  if (savesView.error) {
    savesView.active.appendChild(savesMeta(savesView.error, true));
    savesView.kept.appendChild(savesMeta(savesView.error, true));
    return;
  }

  const now = Date.now();
  const containers = activeSaveContainers(savesView.containers);
  if (containers.length === 0) {
    savesView.active.appendChild(savesMeta('There are no saves in the live tree yet.'));
  }
  for (const container of containers) {
    const completion = Number.isFinite(container.completion)
      ? `${Math.round(container.completion * 10) / 10}%`
      : '—';
    const savedAt = formatUnixTime(container.savedAt, now);
    const savedAtPart = savedAt
      ? {
          text: savedAt,
          className: 'save-accent',
          title: formatLocalSeconds(container.savedAt * 1000) || savedAt,
        }
      : '—';
    const slotNumber = Number.isFinite(container.slotNumber)
      ? `slot ${container.slotNumber}`
      : 'slot —';
    const meta = joinMeta([
      `${container.slotName || container.name} · ${slotNumber} · v${container.version}`,
      savedAtPart,
      formatBytes(container.bytes),
    ]);
    savesView.active.appendChild(savesRow({
      lead: completion,
      title: container.title || container.name,
      meta,
    }));
  }

  if (savesView.snapshots.length === 0) {
    savesView.kept.appendChild(savesMeta('Nothing has been backed up yet.'));
  }
  for (const snapshot of savesView.snapshots) {
    const count = Number.isFinite(snapshot.saves) ? snapshot.saves : 0;
    const when = formatStampWhen(snapshot.created, now);
    const whenPart = when
      ? {
          text: when,
          className: 'save-accent',
          title: formatStampLocal(snapshot.created) || snapshot.name,
        }
      : (formatStampLocal(snapshot.created) || snapshot.name);
    const metaParts = [`${count} ${count === 1 ? 'save' : 'saves'}`];
    if (Number.isFinite(snapshot.maxCompletion)) {
      metaParts.push({
        text: `max ${Math.round(snapshot.maxCompletion * 10) / 10}%`,
        className: 'save-accent',
      });
    }
    metaParts.push(`${snapshot.files} files`, formatBytes(snapshot.bytes), whenPart);
    const meta = joinMeta(metaParts);
    if (!snapshot.valid) meta.push(` — ${snapshot.why}`);
    const buttons = [];
    const name = snapshot.title || '(untitled)';
    // An invalid snapshot is listed with its reason and cannot be restored.
    if (snapshot.valid) buttons.push(detailButton('Restore', 'outline', () => restoreSnapshot(snapshot)));
    const rowMenu = menuButton(`Actions for ${name}`, [
      { label: 'Rename…', icon: icons.rename, onSelect: () => renameSnapshot(snapshot) },
      { label: 'Open folder', icon: icons.folder, onSelect: () => openSnapshotFolder(snapshot) },
      { label: 'Delete…', icon: icons.trash, danger: true, onSelect: () => deleteSnapshot(snapshot) },
    ]);
    savesView.kept.appendChild(savesRow({
      title: name,
      meta,
      error: !snapshot.valid,
      buttons,
      menu: rowMenu,
    }));
  }
}

async function loadSaves() {
  savesPending = false;
  const request = savesView.request + 1;
  savesView.request = request;
  savesView.loading = true;
  renderSavesLists();
  let result = null;
  try {
    result = await api.listSaves();
  } catch (error) {
    result = { ok: false, message: 'Could not read the saves.' };
  }
  // A later refresh has already been asked for: its answer is the one that counts.
  if (request !== savesView.request) return;
  savesView.loading = false;
  savesView.loaded = true;
  if (!result || !result.ok) {
    savesView.error = (result && result.message) || 'Could not read the saves.';
    savesView.containers = [];
    savesView.snapshots = [];
  } else {
    savesView.error = '';
    savesView.containers = result.containers || [];
    savesView.snapshots = result.snapshots || [];
    savesView.saves = result.saves || '';
    savesView.store = result.store || '';
  }
  renderSavesLists();
}

function reportSaveResult(result, fallback) {
  const ok = !!(result && result.ok);
  setStatus({
    text: (result && result.message) || (ok ? fallback : 'That did not work.'),
    error: !ok,
  });
}

async function backupTree(button = null) {
  if (button) {
    if (button.disabled) return;
    button.disabled = true;
  }
  try {
    const latest = latestActiveSave(savesView.containers);
    let name = await askBackupName(defaultBackupTitle(latest));
    if (name === null) return;
    let overwrite = false;
    for (;;) {
      const result = await api.backupSave(name, overwrite);
      if (result && result.exists && !overwrite) {
        const title = result.title || name;
        const yes = await askConfirm({
          title: `Overwrite "${title}"?`,
          body: `A backup named "${title}" already exists (${result.name}).\n\n` +
            'Overwriting replaces its contents with the current saves.\n\nIt cannot be undone.',
          ok: 'Overwrite backup',
          focus: 'cancel',
        });
        if (!yes) {
          name = await askBackupName(title);
          if (name === null) return;
          overwrite = false;
          continue;
        }
        name = title;
        overwrite = true;
        continue;
      }
      reportSaveResult(result, `Backed up the whole saves tree as ${name}.`);
      await loadSaves();
      return;
    }
  } finally {
    if (button) button.disabled = false;
  }
}

function replacementSummary() {
  const active = activeSaveContainers(savesView.containers);
  if (active.length === 0) return 'There are no active saves right now.';
  const latest = latestActiveSave(savesView.containers);
  const what = latest
    ? `; the latest is "${latest.title || latest.slotName || latest.name}" v${latest.version}`
    : '';
  return `${active.length} ${active.length === 1 ? 'save is' : 'saves are'} currently active${what}.`;
}

// The line after a restore is the main process's own: it names the pre-restore copy and the tree
// the restore replaced.
async function restoreSnapshot(snapshot) {
  const title = snapshot.title || '(untitled)';
  const when = formatStampLocal(snapshot.created) || snapshot.name;
  const legacy = snapshot.scope !== 'tree';
  const lead = legacy
    ? `This restores the older single-save backup "${title}" (${when}); only its save container ` +
      'is replaced.'
    : `This replaces all current active saves with "${title}" (${when}).`;
  const body =
    `${lead}\n\n` +
    `Replaced: ${replacementSummary()}\n\n` +
    `A safety copy of the current saves is kept first in the store as ` +
    `"${snapshot.name}-prerestore" (a numeric suffix if that name is taken).`;
  const yes = await askConfirm({
    title: 'Replace all current saves?',
    body,
    ok: 'Replace all saves',
    focus: 'cancel',
  });
  if (!yes) return;
  const result = await api.restoreSave(snapshot.name, snapshot.scope);
  reportSaveResult(result, `Restored ${snapshot.name}.`);
  await loadSaves();
}

// A pre-restore copy is a snapshot the launcher made itself, and the confirm says so.
async function deleteSnapshot(snapshot) {
  const title = snapshot.title || '(untitled)';
  const when = formatStampLocal(snapshot.created) || snapshot.name;
  const safety = snapshot.name.includes('-prerestore');
  const kind = safety ? 'safety copy' : 'backup';
  const body =
    `This deletes the ${kind} "${title}" (${when}) from the store.\n\n` +
    'It cannot be undone; the live saves are not touched.';
  const yes = await askConfirm({
    title: safety ? 'Delete this safety copy?' : 'Delete this backup?',
    body,
    ok: safety ? 'Delete safety copy' : 'Delete backup',
    focus: 'cancel',
  });
  if (!yes) return;
  const result = await api.deleteBackup(snapshot.name);
  reportSaveResult(result, `Deleted ${snapshot.name}.`);
  await loadSaves();
}

async function openSnapshotFolder(snapshot) {
  const result = await api.openBackupFolder(snapshot.name);
  reportSaveResult(result, `Opened the folder for ${snapshot.name}.`);
}

// The same name modal as Backup, prefilled with the snapshot's current title.
async function renameSnapshot(snapshot) {
  const title = await askBackupName(snapshot.title || '', 'rename');
  if (title === null) return;
  const result = await api.renameBackup(snapshot.name, title);
  reportSaveResult(result, `Renamed ${snapshot.name} to ${title}.`);
  await loadSaves();
}

// ---------------------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------------------
// One question with two answers, for the one action that cannot be undone.
let confirmAnswer = null;

function askConfirm({ title, body, ok, focus = 'ok' }) {
  // A second request while a confirmation is open is ignored, so the first await still settles.
  if (confirmAnswer) return Promise.resolve(false);
  el.confirmTitle.textContent = title;
  el.confirmBody.textContent = body;
  el.confirmOk.textContent = ok || 'Continue';
  el.confirm.hidden = false;
  if (focus === 'cancel') el.confirmCancel.focus();
  else el.confirmOk.focus();
  return new Promise((resolve) => {
    confirmAnswer = resolve;
  });
}

function answerConfirm(value) {
  if (!confirmAnswer) return;
  const resolve = confirmAnswer;
  confirmAnswer = null;
  el.confirm.hidden = true;
  resolve(value);
}

// The Backup name modal: opens prefilled, Enter submits, Escape cancels, and an empty or
// whitespace-only name cannot be submitted.
let backupAnswer = null;

function syncBackupConfirm() {
  const empty = el.backupName.value.trim() === '';
  el.backupConfirm.disabled = empty;
  if (!empty) el.backupError.hidden = true;
}

function askBackupName(prefill, mode = 'backup') {
  if (backupAnswer) return Promise.resolve(null);
  const renaming = mode === 'rename';
  el.backupTitle.textContent = renaming ? 'Rename backup' : 'Back up all saves';
  el.backupBody.textContent = renaming
    ? 'Change the name shown for this backup. The snapshot files stay as they are.'
    : 'Copies the whole saves tree into the store. Give this backup a name.';
  el.backupConfirm.textContent = renaming ? 'Rename' : 'Back up';
  el.backupName.value = prefill || '';
  el.backupError.hidden = true;
  syncBackupConfirm();
  el.backupLayer.hidden = false;
  el.backupName.focus();
  el.backupName.select();
  return new Promise((resolve) => {
    backupAnswer = resolve;
  });
}

function submitBackupName() {
  if (!backupAnswer) return;
  const name = el.backupName.value.trim();
  if (!name) {
    el.backupError.hidden = false;
    el.backupName.focus();
    return;
  }
  const resolve = backupAnswer;
  backupAnswer = null;
  el.backupLayer.hidden = true;
  resolve(name);
}

function cancelBackupName() {
  if (!backupAnswer) return;
  const resolve = backupAnswer;
  backupAnswer = null;
  el.backupLayer.hidden = true;
  resolve(null);
}

async function saveSettings(showMessage = true) {
  const result = await api.save();
  if (result && result.ok) {
    setStatus({ text: showMessage ? result.message || 'Saved.' : state.status.text, error: false });
    updateDirty();
  } else {
    setStatus({ text: (result && result.error) || 'Could not save.', error: true });
  }
  return result;
}

async function saveAndPlay() {
  el.play.disabled = true;
  // The field is the truth at the moment of the click: the launch must never use a
  // previous value that the config write has not caught up with yet.
  const field = commandInput && commandInput.isConnected ? commandInput : null;
  const customCommand = field ? { enabled: !field.disabled, command: field.value } : null;
  const result = await api.saveAndPlay(customCommand);
  if (!result || !result.ok) el.play.disabled = false;
}

function openCloseModal() {
  el.modal.hidden = false;
  el.modalError.hidden = true;
  el.modalSave.focus();
}

function closeModal() {
  el.modal.hidden = true;
}

async function decideClose(decision) {
  try {
    const result = await api.closeDecision(decision);
    if (result && result.ok === false) {
      el.modalError.textContent = result.error || 'Could not save.';
      el.modalError.hidden = false;
      return;
    }
    closeModal();
  } catch (error) {
    // the window may already be gone
  }
}

// ---------------------------------------------------------------------------------------
// Row info tooltip
// ---------------------------------------------------------------------------------------
// One fixed tooltip on document.body, outside the scrolling .content, so the card edge and the
// scroll container never clip it. Created on first use and reused for every row.
let rowInfoTip = null;

function ensureRowInfoTip() {
  if (!rowInfoTip) {
    rowInfoTip = document.createElement('div');
    rowInfoTip.className = 'row-info-tip';
    rowInfoTip.hidden = true;
    document.body.appendChild(rowInfoTip);
  }
  return rowInfoTip;
}

function hideRowInfoTip() {
  if (rowInfoTip) rowInfoTip.hidden = true;
}

function showRowInfoTip(mark) {
  const text = mark.dataset.info || '';
  if (!text) return;
  const tip = ensureRowInfoTip();
  tip.textContent = text;
  tip.hidden = false;
  // Measure while hidden is off, then place it under the mark when it fits, otherwise over it,
  // and clamp into the viewport when neither side has room.
  const rect = mark.getBoundingClientRect();
  const gap = 8;
  const margin = 8;
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  let left = rect.left;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
  let top = rect.bottom + gap;
  if (top + height > window.innerHeight - margin) {
    const above = rect.top - gap - height;
    top = above >= margin ? above : Math.max(margin, window.innerHeight - height - margin);
  }
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

// ---------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------
function wire() {
  el.minimize.addEventListener('click', () => api.minimize());
  el.close.addEventListener('click', () => api.close());
  el.titlebarDrag.addEventListener('dblclick', () => api.toggleMaximize());
  el.chooseFolder.addEventListener('click', async () => {
    const result = await api.chooseGame();
    if (result && result.ok) setTimeout(updateFolder, 50);
    updatePlay();
  });
  el.pickOpen.addEventListener('click', chooseGame);
  el.pickLater.addEventListener('click', () => {
    pickDismissed = true;
    hidePick();
  });
  el.save.addEventListener('click', () => saveSettings(true));
  el.play.addEventListener('click', () => saveAndPlay());

  el.modalCancel.addEventListener('click', () => decideClose('cancel'));
  el.modalDiscard.addEventListener('click', () => decideClose('discard'));
  el.modalSave.addEventListener('click', () => decideClose('save'));

  el.confirmOk.addEventListener('click', () => answerConfirm(true));
  el.confirmCancel.addEventListener('click', () => answerConfirm(false));
  el.backupCancel.addEventListener('click', cancelBackupName);
  el.backupConfirm.addEventListener('click', submitBackupName);
  el.backupName.addEventListener('input', syncBackupConfirm);

  // A press anywhere else closes an open list first, so the pressed control still gets its click.
  document.addEventListener('pointerdown', (event) => {
    if (!openPicker) return;
    if (event.target instanceof Element && event.target.closest('.picker.open')) return;
    closePicker();
  }, true);
  document.addEventListener('pointerdown', (event) => {
    if (!openSavesMenu) return;
    if (event.target instanceof Node &&
      (openSavesMenu.menu.contains(event.target) || openSavesMenu.button.contains(event.target))) return;
    closeSavesMenu(false);
  }, true);
  // Switching away from the window closes it too: a list left hanging over the panel is not
  // something the player comes back to.
  window.addEventListener('blur', () => {
    closePicker();
    closeSavesMenu(false);
  });
  window.addEventListener('scroll', () => closeSavesMenu(false), true);
  window.addEventListener('resize', () => closeSavesMenu(false));

  // The "i" tooltip is placed fixed on the body so the scrolling content cannot clip it.
  document.addEventListener('mouseover', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.row-info') : null;
    if (mark) showRowInfoTip(mark);
  });
  document.addEventListener('mouseout', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.row-info') : null;
    if (!mark) return;
    if (event.relatedTarget instanceof Node && mark.contains(event.relatedTarget)) return;
    hideRowInfoTip();
  });
  document.addEventListener('focusin', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.row-info') : null;
    if (mark) showRowInfoTip(mark);
  });
  document.addEventListener('focusout', (event) => {
    const mark = event.target instanceof Element ? event.target.closest('.row-info') : null;
    if (mark) hideRowInfoTip();
  });
  window.addEventListener('scroll', hideRowInfoTip, true);
  window.addEventListener('resize', hideRowInfoTip);

  document.addEventListener('keydown', (event) => {
    if (!el.confirm.hidden) {
      // Escape always cancels; Enter confirms only when the confirm button itself has focus,
      // so the modal's safe default (Cancel focused) still wins on a bare Enter.
      if (event.key === 'Escape') {
        event.preventDefault();
        answerConfirm(false);
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        answerConfirm(document.activeElement === el.confirmOk);
        return;
      }
    }
    if (!el.backupLayer.hidden) {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancelBackupName();
        return;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        submitBackupName();
        return;
      }
    }
    if (event.key === 'Escape' && openSavesMenu) {
      event.preventDefault();
      closeSavesMenu(true);
      return;
    }
    if (event.key === 'Escape' && openPicker) {
      event.preventDefault();
      closePicker();
      return;
    }
    if (event.key === 'Escape' && !el.modal.hidden) {
      event.preventDefault();
      decideClose('cancel');
      return;
    }
    if (event.key === 'Enter' && !el.modal.hidden) {
      event.preventDefault();
      decideClose('save');
      return;
    }
    if (event.ctrlKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      saveSettings(true);
    }
    if (event.ctrlKey && event.key === 'Enter') {
      event.preventDefault();
      saveAndPlay();
    }
  });

  api.onStatus((status) => setStatus(status));
  // The page list changes with developer mode, and only then: the page on screen is rebuilt (and
  // the sidebar too), while an ordinary value change leaves the controls the user is touching
  // in place.
  api.onState((payload) => {
    if (payload.loading) return;
    const first = state.pages.length === 0;
    const before = state.pages.map((page) => page.title).join('\u0000');
    const current = state.pages[pageIndex] ? state.pages[pageIndex].title : null;
    state = { ...state, ...payload };
    values = { ...payload.values };
    setStatus(payload.status);
    updateFolder();
    updatePlay();
    updatePickError();
    if (state.gameFound) {
      hidePick();
      pickDismissed = true;
    } else if (!pickDismissed) {
      showPick();
    }
    if (first || payload.pages.map((page) => page.title).join('\u0000') !== before) {
      renderNav();
      const kept = current == null ? 0 : state.pages.findIndex((page) => page.title === current);
      showPage(kept >= 0 ? kept : 0);
    }
    updateDirty();
    updateNavMeta();
    // The DETAILS card follows the update and the GPU row as they change.
    const key = detailsKey(state);
    if (key !== lastSelfKey) {
      lastSelfKey = key;
      const page = state.pages[pageIndex];
      if (page && page.launcher) renderPage();
    }
  });
  api.onCloseRequest(() => openCloseModal());
  api.onWindowState((payload) => {
    document.body.classList.toggle('maximized', !!payload.maximized);
  });
}

async function boot() {
  state = await api.getState();
  values = { ...state.values };
  wire();
  // The shell is on the screen now; the panel itself arrives with the first full state, which the
  // main process pushes as soon as the game folder and launcher.json have been read.
  if (!state.loading) {
    lastSelfKey = detailsKey(state);
    renderNav();
    updateFolder();
    updatePlay();
    showPage(0);
    updatePickError();
    if (!state.gameFound) showPick();
  }
  setStatus(state.status);
  // Used by the --shots harness: switch pages without touching any control.
  window.__zeexShowPage = (index) => {
    showPage(index);
    return true;
  };
  // Used by the --shots harness after it edits the sandbox launcher.json: re-read it.
  window.__zeexRefresh = async () => {
    state = { ...state, ...(await api.getState()) };
    values = { ...state.values };
    updateFolder();
    setStatus(state.status);
    updatePlay();
    renderPage();
    updateDirty();
    return true;
  };
  api.ready();
  // One mark for the startup report: the frame the panel is first really on the screen. The Save
  // manager's first read starts from here, never before it.
  requestAnimationFrame(() => {
    api.firstPaint(Math.round(performance.timeOrigin + performance.now()));
    firstPaintDone = true;
    if (savesPending) loadSaves();
  });
}

boot().catch((error) => {
  el.statusText.textContent = `Could not start the interface: ${error.message}`;
  el.statusDot.classList.add('error');
});
