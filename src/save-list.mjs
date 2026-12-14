// The Active saves card lists only the saves the title writes. Player and settings containers share
// the same tree layout but are not saves; the store still keeps and restores them.

export function isSaveContainer(container) {
  const kind = container && container.kind;
  return kind === 'manual' || kind === 'autosave';
}

export function activeSaveContainers(containers) {
  return Array.isArray(containers) ? containers.filter(isSaveContainer) : [];
}

// The most recently saved active container: the header's savedAt when present, otherwise the
// directory's modified time only to pick which row is newest (never shown as the saved time).
export function latestActiveSave(containers) {
  let best = null;
  let bestAt = -Infinity;
  for (const container of activeSaveContainers(containers)) {
    let at = -Infinity;
    if (Number.isFinite(container.savedAt) && container.savedAt > 0) {
      at = container.savedAt * 1000;
    } else if (container.modified) {
      const parsed = Date.parse(container.modified);
      if (!Number.isNaN(parsed)) at = parsed;
    }
    if (!best || at > bestAt) {
      best = container;
      bestAt = at;
    }
  }
  return best;
}

function localMinute(date) {
  const pad = (part) => String(part).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// The name a Backup modal opens with: the latest active save's title and its saved time in local
// time to the minute (`<title> — YYYY-MM-DD HH:mm`). No saved time (or no save at all) falls back
// to the current local minute; an empty title falls back to "Save".
export function defaultBackupTitle(container, now = new Date()) {
  const raw = container && typeof container.title === 'string' ? container.title.trim() : '';
  const title = raw || 'Save';
  let at = now;
  if (container && Number.isFinite(container.savedAt) && container.savedAt > 0) {
    const saved = new Date(container.savedAt * 1000);
    if (!Number.isNaN(saved.getTime())) at = saved;
  }
  return `${title} — ${localMinute(at)}`;
}
