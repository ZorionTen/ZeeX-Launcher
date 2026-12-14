// The Active saves card lists only the saves the title writes. Player and settings containers share
// the same tree layout but are not saves; the store still keeps and restores them.

export function isSaveContainer(container) {
  const kind = container && container.kind;
  return kind === 'manual' || kind === 'autosave';
}

export function activeSaveContainers(containers) {
  return Array.isArray(containers) ? containers.filter(isSaveContainer) : [];
}
