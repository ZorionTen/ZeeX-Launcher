// The DETAILS card's engine-update row, kept pure so its states are unit-tested rather than
// eyeballed: a silent card while idle, a percentage while the bytes arrive, "Updating…" when the
// server sent no size, and one short line for what happened. The snapshot's `engineUpdate` is the
// only input; the main process owns the numbers.

export function engineUpdateRow(engineUpdate) {
  const info = engineUpdate || {};
  if (info.phase === 'downloading') {
    // A percentage needs a size the server actually sent; anything else stays indeterminate.
    const percent = Number.isFinite(info.percent)
      ? Math.max(0, Math.min(100, Math.round(info.percent)))
      : null;
    return {
      label: 'Engine update',
      value: percent == null ? 'Updating…' : `${percent} %`,
      tone: 'normal',
    };
  }
  if (info.phase === 'done') {
    return { label: 'Engine update', value: 'Updated — installs on next play', tone: 'ok' };
  }
  if (info.phase === 'failed') {
    // The same words the footer and the update check itself use.
    return { label: 'Engine update', value: info.error || 'update failed', tone: 'error' };
  }
  // Idle, or a check that needed no download: the card keeps its own rows only.
  return null;
}
