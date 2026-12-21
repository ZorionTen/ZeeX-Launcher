'use strict';

// The Launcher page's ENGINE and LAUNCHER cards: their wording in every state (known, unknown,
// never), the button while a check runs, and the re-render key that lets a check update a card in
// place instead of needing a relaunch.

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  detailsKey,
  engineDetails,
  formatBytes,
  formatLocal,
  formatLocalSeconds,
  formatStampLocal,
  formatStampWhen,
  formatWhen,
  launcherDetails,
} = require('../src/details-card.mjs');

const RECORD = {
  version: 'v2026.12.09.04-zeex',
  sha256: 'f2d1f798ddcdf5b5b2765abdd0a123026ca3cfdc123ac6b7ebe59c1fdd50ff3b',
  at: '2026-12-09T16:39:56.899Z',
};
const FILE = { size: 18002944, modified: '2026-12-09T16:36:26.728Z' };

function valueOf(card, key) {
  const found = card.rows.find((row) => row.key === key);
  assert.ok(found, `row ${key} is missing`);
  return found;
}

test('a timestamp is local, absolute, minute precision — never a relative phrase', () => {
  // Built from local components, so the assertion holds in any timezone.
  const local = new Date(2026, 11, 9, 22, 5, 30);
  assert.equal(formatLocal(local.toISOString()), '2026-12-09 22:05');
  assert.equal(formatLocal(local.getTime()), '2026-12-09 22:05');
  assert.equal(formatLocal(''), null);
  assert.equal(formatLocal('not a date'), null);
  assert.equal(formatLocal(null), null);
  // 16:39 UTC is 22:09 in the machine's zone (+05:30): the card must print local time.
  const iso = RECORD.at;
  const at = new Date(iso);
  const expected = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-` +
    `${String(at.getDate()).padStart(2, '0')} ${String(at.getHours()).padStart(2, '0')}:` +
    `${String(at.getMinutes()).padStart(2, '0')}`;
  assert.equal(formatLocal(iso), expected);
});

test('sizes are short human units, and nothing for a non-number', () => {
  assert.equal(formatBytes(900), '900 B');
  assert.equal(formatBytes(4096), '4 KB');
  assert.equal(formatBytes(18002944), '17.2 MB');
  assert.equal(formatBytes(-1), null);
  assert.equal(formatBytes('big'), null);
});

test('engine card, known: the install record names the build, local time, the file size', () => {
  const card = engineDetails({
    update: RECORD,
    latest: 'v2026.12.09.04-zeex',
    latestAt: '2026-12-09T16:39:56.899Z',
    checkedAt: '2026-12-09T16:39:56.899Z',
    file: FILE,
    canCheck: true,
  });
  assert.equal(valueOf(card, 'version').value, 'v2026.12.09.04-zeex');
  assert.match(valueOf(card, 'version').title, /install record/);
  assert.match(valueOf(card, 'version').title, /no version resource/);
  assert.equal(valueOf(card, 'latest').value, 'v2026.12.09.04-zeex');
  assert.match(valueOf(card, 'latest').title, /newest release/);
  assert.match(valueOf(card, 'latest').title, new RegExp(formatLocal('2026-12-09T16:39:56.899Z').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.equal(valueOf(card, 'updated').value, formatLocal(RECORD.at));
  assert.match(valueOf(card, 'updated').title, /install record/);
  assert.equal(valueOf(card, 'size').value, '17.2 MB');
  assert.match(valueOf(card, 'size').title, /18,002,944 bytes/);
  assert.deepEqual(card.button, {
    label: 'Check again',
    disabled: false,
    title: 'Ask GitHub for the newest ZX.exe now.',
  });
});

test('engine card, no record: version unknown, the file time stands in and says so', () => {
  const card = engineDetails({ update: null, latest: '', file: FILE, canCheck: true });
  assert.equal(valueOf(card, 'version').value, 'unknown');
  assert.match(valueOf(card, 'version').title, /no install record/);
  assert.equal(valueOf(card, 'latest').value, 'unknown');
  assert.match(valueOf(card, 'latest').title, /No engine check has found a release yet/);
  assert.equal(valueOf(card, 'updated').value, formatLocal(FILE.modified));
  assert.match(valueOf(card, 'updated').title, /file's own modified time/);
  assert.equal(valueOf(card, 'size').value, '17.2 MB');
});

test('engine card, no record and no file: unknown and never, every row explains itself', () => {
  const card = engineDetails({ update: null, latest: '', file: null, canCheck: false });
  assert.equal(valueOf(card, 'version').value, 'unknown');
  assert.equal(valueOf(card, 'latest').value, 'unknown');
  assert.equal(valueOf(card, 'updated').value, 'never');
  assert.match(valueOf(card, 'updated').title, /No engine is installed/);
  assert.equal(valueOf(card, 'size').value, 'unknown');
  assert.match(valueOf(card, 'size').title, /not installed/);
  assert.equal(card.button.label, 'Check again');
  assert.equal(card.button.disabled, true);
  assert.match(card.button.title, /Choose the game folder/);
});

test('engine card, checking: the button is off and says Checking…', () => {
  const idle = engineDetails({ update: RECORD, file: FILE, canCheck: true });
  const checking = engineDetails({
    update: RECORD, file: FILE, canCheck: true, checking: true,
  });
  assert.equal(idle.button.disabled, false);
  assert.equal(idle.button.label, 'Check again');
  assert.equal(checking.button.disabled, true);
  assert.equal(checking.button.label, 'Checking…');
  assert.match(checking.button.title, /check is running/);
});

test('a finished engine check changes the rows and the re-render key: no relaunch', () => {
  const before = {
    update: null,
    latest: '',
    checkedAt: '',
    file: null,
    canCheck: true,
  };
  const after = {
    update: RECORD,
    latest: 'v2026.12.09.04-zeex',
    checkedAt: '2026-12-09T16:39:56.899Z',
    file: FILE,
    canCheck: true,
  };
  const idleCard = engineDetails(before);
  const doneCard = engineDetails(after);
  assert.equal(valueOf(idleCard, 'latest').value, 'unknown');
  assert.equal(valueOf(doneCard, 'latest').value, 'v2026.12.09.04-zeex');
  assert.equal(valueOf(idleCard, 'updated').value, 'never');
  assert.notEqual(valueOf(doneCard, 'updated').value, 'never');

  const payload = (engine, update, file) => ({
    selfUpdate: null,
    gpu: {},
    engineUpdate: { phase: 'idle', percent: null, error: '', checking: false, ...engine },
    engineFile: file,
    update,
  });
  const keyBefore = detailsKey(payload({ latest: '', checkedAt: '' }, null, null));
  const keyAfter = detailsKey(payload(
    { latest: 'v2026.12.09.04-zeex', checkedAt: '2026-12-09T16:39:56.899Z' },
    RECORD,
    FILE,
  ));
  assert.notEqual(keyBefore, keyAfter);
  // A check in progress is its own state: the button goes off before the result arrives.
  const keyChecking = detailsKey(payload({ checking: true, latest: '', checkedAt: '' }, null, null));
  assert.notEqual(keyBefore, keyChecking);
});

test('launcher card: running version, what the check found, and why the date is never', () => {
  const card = launcherDetails({ version: '1.0.14', found: 'v1.0.15', phase: 'idle' });
  assert.equal(valueOf(card, 'version').value, '1.0.14');
  assert.match(valueOf(card, 'version').title, /app\.getVersion/);
  assert.equal(valueOf(card, 'latest').value, 'v1.0.15');
  assert.match(valueOf(card, 'latest').title, /self-update check/);
  assert.equal(valueOf(card, 'updated').value, 'never');
  assert.match(valueOf(card, 'updated').title, /no install date/);
  assert.match(valueOf(card, 'updated').title, /not known/);
  assert.deepEqual(card.button, {
    label: 'Check again',
    disabled: false,
    title: 'Ask GitHub for a newer launcher now.',
  });
});

test('launcher card, unknown and checking states', () => {
  const unknown = launcherDetails({ version: '', found: '', phase: 'idle' });
  assert.equal(valueOf(unknown, 'version').value, 'unknown');
  assert.equal(valueOf(unknown, 'latest').value, 'unknown');
  assert.match(valueOf(unknown, 'latest').title, /has not reported a release/);
  assert.equal(valueOf(unknown, 'updated').value, 'never');

  const checking = launcherDetails({ version: '1.0.14', found: '', phase: 'checking' });
  assert.equal(checking.button.disabled, true);
  assert.equal(checking.button.label, 'Checking…');
  assert.match(checking.button.title, /check is running/);
});

test('a launcher re-check updates the card through the same key, without a relaunch', () => {
  const card = (found, phase) => launcherDetails({ version: '1.0.14', found, phase });
  const before = card('', 'idle');
  const after = card('v1.0.15', 'idle');
  assert.equal(valueOf(before, 'latest').value, 'unknown');
  assert.equal(valueOf(after, 'latest').value, 'v1.0.15');

  const payload = (found, phase) => ({
    selfUpdate: { phase, latest: found, found, progress: 0 },
    gpu: {},
    engineUpdate: { phase: 'idle', percent: null, error: '' },
    engineFile: null,
    update: null,
  });
  assert.notEqual(detailsKey(payload('', 'idle')), detailsKey(payload('v1.0.15', 'idle')));
  assert.notEqual(detailsKey(payload('', 'idle')), detailsKey(payload('', 'checking')));
});

test('a snapshot UTC stamp is shown in local time, identical to the active save formatter', () => {
  const epochSeconds = Date.UTC(2026, 11, 14, 14, 43) / 1000;
  // What formatUnixTime(epochSeconds) prints: local YYYY-MM-DD HH:MM from the epoch, no suffix.
  const at = new Date(epochSeconds * 1000);
  const pad = (part) => String(part).padStart(2, '0');
  const activeDisplay = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  // formatUnixTime now delegates to formatLocal(seconds * 1000), so both agree by construction.
  assert.equal(formatLocal(epochSeconds * 1000), activeDisplay);
  assert.equal(formatStampLocal('20261214T1443Z'), activeDisplay);
  assert.doesNotMatch(formatStampLocal('20261214T1443Z'), /Z/);
  // Away from UTC the stamp must not print the raw UTC digits the old formatter showed.
  if (at.getTimezoneOffset() !== 0) {
    assert.notEqual(formatStampLocal('20261214T1443Z'), '2026-12-14 14:43');
  }
  // The old raw stamp was `2026-12-14 14:43Z`; the new display never carries the Z.
  assert.notEqual(formatStampLocal('20261214T1443Z'), '2026-12-14 14:43Z');
});

test('save rows show relative time, Yesterday with seconds, 2 days, then exact local time', () => {
  const now = new Date(2026, 11, 21, 21, 30, 45);
  const at = (y, m, d, h, min, s) => new Date(y, m - 1, d, h, min, s).getTime();
  assert.equal(formatWhen(at(2026, 12, 21, 21, 30, 45), now), 'Just now');
  assert.equal(formatWhen(at(2026, 12, 21, 21, 30, 44), now), 'Just now');
  assert.equal(formatWhen(at(2026, 12, 21, 21, 29, 45), now), '1 minute ago');
  assert.equal(formatWhen(at(2026, 12, 21, 20, 25, 45), now), '1 hour and 5 minutes ago');
  assert.equal(formatWhen(at(2026, 12, 21, 0, 7, 0), now), '21 hours and 23 minutes ago');
  assert.equal(formatWhen(at(2026, 12, 20, 21, 30, 45), now), 'Yesterday at 21:30:45');
  assert.equal(formatWhen(at(2026, 12, 20, 9, 5, 6), now), 'Yesterday at 09:05:06');
  assert.equal(formatWhen(at(2026, 12, 19, 23, 59, 59), now), '2 days ago');
  assert.equal(formatWhen(at(2026, 12, 18, 9, 5, 6), now), '2026-12-18 09:05:06');
  assert.equal(formatWhen('not a date', now), null);
  assert.equal(formatLocalSeconds(at(2026, 12, 21, 9, 5, 6)), '2026-12-21 09:05:06');
});

test('snapshot UTC stamps use the same relative save-row wording', () => {
  const at = Date.UTC(2026, 11, 21, 15, 30);
  const now = new Date(at + (2 * 3600 + 5 * 60) * 1000);
  assert.equal(formatStampWhen('20261221T1530Z', now), '2 hours and 5 minutes ago');
  const late = new Date(at + 5 * 86400 * 1000);
  assert.equal(formatStampWhen('20261221T1530Z', late), formatLocalSeconds(at));
  assert.equal(formatStampWhen('not-a-stamp', now), null);
});

test('a malformed or missing snapshot stamp falls back (null), never Invalid Date', () => {
  for (const bad of ['', null, undefined, 'not-a-stamp', '20261214T1443', '20261345T9999Z',
    '20260230T1200Z', '20261214T2460Z', '2026-12-14T14:43Z']) {
    assert.equal(formatStampLocal(bad), null, `stamp ${JSON.stringify(bad)}`);
  }
});
