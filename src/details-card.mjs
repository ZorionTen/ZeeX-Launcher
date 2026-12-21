// The Launcher page's ENGINE and LAUNCHER cards, kept pure so their wording is unit-tested rather
// than eyeballed. ZX.exe carries no PE version resource, so the engine's identity is the record the
// updater writes into launcher.json (`update`: version, sha256, at) -- with the file's own size and
// modified time as the fallback when no record exists. Nothing here invents a value: an unknown
// version or release reads `unknown`, a date with nothing recorded reads `never`, and the row's
// tooltip says why.

const UNKNOWN = 'unknown';
const NEVER = 'never';

function pad(value) {
  return String(value).padStart(2, '0');
}

// An ISO timestamp (or a millisecond number) as a local `YYYY-MM-DD HH:MM`, never a relative
// phrase. Anything unparseable is null, so the caller can fall back or say `never`.
export function formatLocal(value) {
  const time = typeof value === 'number' ? value : Date.parse(String(value == null ? '' : value));
  if (!Number.isFinite(time)) return null;
  const at = new Date(time);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function parseStamp(value) {
  const stamp = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/.exec(String(value == null ? '' : value).trim());
  if (!stamp) return null;
  const [year, month, day, hour, minute] = stamp.slice(1).map(Number);
  const epoch = Date.UTC(year, month - 1, day, hour, minute);
  const at = new Date(epoch);
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 ||
      at.getUTCDate() !== day || at.getUTCHours() !== hour || at.getUTCMinutes() !== minute) {
    return null;
  }
  return epoch;
}

// A save store's `created` stamp (UTC `YYYYMMDDTHHMMZ`) as the same local `YYYY-MM-DD HH:MM` a
// live save shows, so the two rows can be read side by side. A malformed stamp is null: the
// caller falls back to the snapshot name rather than printing an invented time.
export function formatStampLocal(value) {
  const epoch = parseStamp(value);
  return epoch == null ? null : formatLocal(epoch);
}

// Local `YYYY-MM-DD HH:MM:SS`: the exact date-time a relative save row falls back to, and the
// tooltip of a relative label.
export function formatLocalSeconds(value) {
  const time = typeof value === 'number' ? value : Date.parse(String(value == null ? '' : value));
  if (!Number.isFinite(time)) return null;
  const at = new Date(time);
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ` +
    `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
}

// Save-row timestamps: relative while recent, exact once old.
//   under a minute  Just now
//   under an hour   N minutes ago
//   under a day     N hours and M minutes ago
//   yesterday       Yesterday at HH:MM:SS (local)
//   two days ago    2 days ago
//   older           exact local YYYY-MM-DD HH:MM:SS
// Invalid input is null; a future stamp beyond a minute is printed exactly rather than inventing
// a relative time.
export function formatWhen(value, now = Date.now()) {
  const time = typeof value === 'number' ? value : Date.parse(String(value == null ? '' : value));
  if (!Number.isFinite(time)) return null;
  const nowValue = now instanceof Date ? now.getTime() : Number(now);
  const ref = Number.isFinite(nowValue) ? nowValue : Date.now();
  const diff = ref - time;
  const exact = formatLocalSeconds(time);
  if (diff >= -60000 && diff < 60000) return 'Just now';
  if (diff < 0) return exact;
  if (diff < 3600000) {
    const minutes = Math.floor(diff / 60000);
    return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  if (diff < 86400000) {
    const hours = Math.floor(diff / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    return `${hours} hour${hours === 1 ? '' : 's'} and ` +
      `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  }
  const at = new Date(time);
  const today = new Date(ref);
  const dayNumber = (date) => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
  const days = dayNumber(today) - dayNumber(at);
  if (days === 1) return `Yesterday at ${exact.slice(11)}`;
  if (days === 2) return '2 days ago';
  return exact;
}

// A snapshot's UTC `created` stamp run through the same relative/exact save-row wording.
export function formatStampWhen(value, now = Date.now()) {
  const epoch = parseStamp(value);
  return epoch == null ? null : formatWhen(epoch, now);
}

// A byte count as a short human size. The exact byte count stays in the row's tooltip.
export function formatBytes(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return null;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function row(key, label, value, title) {
  return { key, label, value, title };
}

// 18002944 -> "18,002,944": the exact byte count in a tooltip, without depending on the ICU build.
function grouped(bytes) {
  return String(bytes).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

// The engine card: version (the install record's tag, else unknown), the newest release the check
// found, when this engine was last updated, and the file's size. `checking` disables the button
// and names the work; `canCheck` is false while there is no game folder to check against.
export function engineDetails({
  update = null,
  latest = '',
  latestAt = '',
  checkedAt = '',
  file = null,
  checking = false,
  canCheck = true,
} = {}) {
  const record = update && typeof update === 'object' ? update : null;
  const version = record && record.version ? String(record.version) : '';
  const digest = record && typeof record.sha256 === 'string' ? record.sha256 : '';
  const recordAt = record ? formatLocal(record.at) : null;
  const fileAt = file ? formatLocal(file.modified) : null;
  const latestText = latest ? String(latest) : '';
  const latestFoundText = formatLocal(latestAt);
  const checkedText = formatLocal(checkedAt);

  const versionTitle = version
    ? `launcher.json's install record${digest ? ` (sha256 ${digest.slice(0, 12)}…)` : ''}. ` +
      'ZX.exe has no version resource of its own.'
    : 'ZX.exe has no version resource, and launcher.json holds no install record for it.';

  const latestTitle = latestText
    ? 'The newest release the last engine check found' +
      `${latestFoundText ? ` (checked ${latestFoundText})` : ''}.`
    : checkedText
      ? `The engine check at ${checkedText} found no release.`
      : 'No engine check has found a release yet.';

  let updatedValue = NEVER;
  let updatedTitle;
  if (recordAt) {
    updatedValue = recordAt;
    updatedTitle = 'From launcher.json\'s install record -- when this engine was downloaded.';
  } else if (fileAt) {
    updatedValue = fileAt;
    updatedTitle = 'No install record is stored; this is the file\'s own modified time.';
  } else if (file) {
    updatedTitle = 'launcher.json holds no install record, and the file\'s modified time could ' +
      'not be read.';
  } else {
    updatedTitle = 'No engine is installed, and launcher.json holds no install record.';
  }

  const sizeText = file ? formatBytes(file.size) : null;
  const sizeTitle = file
    ? `${grouped(file.size)} bytes.`
    : 'ZX.exe is not installed — there is no file to measure.';

  const button = checking
    ? { label: 'Checking…', disabled: true, title: 'An engine check is running.' }
    : canCheck
      ? { label: 'Check again', disabled: false, title: 'Ask GitHub for the newest ZX.exe now.' }
      : { label: 'Check again', disabled: true, title: 'Choose the game folder first.' };

  return {
    rows: [
      row('version', 'Version', version || UNKNOWN, versionTitle),
      row('latest', 'Latest release', latestText || UNKNOWN, latestTitle),
      row('updated', 'Last updated', updatedValue, updatedTitle),
      row('size', 'File size', sizeText || UNKNOWN, sizeTitle),
    ],
    button,
  };
}

// The launcher card: the running build (`app.getVersion()`), the newest release the self-update
// check found, and its own Check again. The launcher keeps no install date, so the row says
// `never` and the tooltip says why rather than guessing one from a file time.
export function launcherDetails({ version = '', found = '', phase = 'idle' } = {}) {
  const tag = found ? String(found) : '';
  const checking = phase === 'checking';

  const latestTitle = tag
    ? 'The newest release the self-update check found.'
    : 'The self-update check has not reported a release yet.';

  const button = checking
    ? { label: 'Checking…', disabled: true, title: 'A self-update check is running.' }
    : { label: 'Check again', disabled: false, title: 'Ask GitHub for a newer launcher now.' };

  return {
    rows: [
      row('version', 'Version', version ? String(version) : UNKNOWN,
        'The running launcher\'s own version (app.getVersion()).'),
      row('latest', 'Latest release', tag || UNKNOWN, latestTitle),
      row('updated', 'Last updated', NEVER,
        'The launcher keeps no install date: the NSIS installer and the portable write none, so ' +
        'when this build was installed is not known.'),
    ],
    button,
  };
}

// One key for the DETAILS area: a pushed state re-renders the Launcher page only when something
// the cards draw has changed. A check that starts, finishes or finds a new release changes it, so
// the card updates in place without a relaunch.
export function detailsKey(payload) {
  const self = payload && payload.selfUpdate;
  const gpu = (payload && payload.gpu) || {};
  const engine = (payload && payload.engineUpdate) || {};
  const file = (payload && payload.engineFile) || {};
  const update = (payload && payload.update) || {};
  const selfKey = self
    ? `${self.phase}|${self.latest}|${self.found || ''}|${self.progress}`
    : '';
  const engineKey = [
    engine.phase || '',
    engine.percent == null ? '' : engine.percent,
    engine.error || '',
    engine.checking ? '1' : '',
    engine.latest || '',
    engine.latestAt || '',
    engine.checkedAt || '',
    update.version || '',
    update.at || '',
    update.sha256 || '',
    file.size == null ? '' : file.size,
    file.modified || '',
  ].join('|');
  return `${selfKey}|engine:${engineKey}|gpu:${gpu.phase || ''}|${gpu.mb || ''}|${gpu.detail || ''}`;
}
