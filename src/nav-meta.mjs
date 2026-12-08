// The Launcher nav item's right-hand and second-line text. Line 1 keeps the running version
// (from app.getVersion() in the snapshot) right-aligned; an update adds a second line under the
// label, so the version never has to give way. Kept pure so the three states are unit-tested.

export function navMeta(selfUpdate) {
  const version = selfUpdate && typeof selfUpdate.version === 'string' && selfUpdate.version
    ? `v${selfUpdate.version}`
    : '';
  const phase = selfUpdate && selfUpdate.phase;
  const title = version ? `ZeeX Launcher ${version}` : 'ZeeX Launcher';
  const segments = version ? [{ text: version, tone: 'muted' }] : [];

  if (phase === 'downloaded') {
    return { kind: 'restart', segments, sub: 'Restart to update', title: `${title} — restart to update` };
  }
  if (phase === 'available' || phase === 'downloading') {
    return { kind: 'update', segments, sub: 'Update available', title: `${title} — update available` };
  }
  return { kind: segments.length ? 'normal' : 'none', segments, sub: '', title };
}
