// The badge a marked choice carries. layout.json says which choices may break on a typical card
// (`experimental: true`) and why (`experimentalWhy`); this module is the only place that turns
// that into words, so the pill and its tooltip are unit-tested rather than eyeballed. Kept pure:
// no DOM, so `node --test` can drive it.

export const EXPERIMENTAL = 'EXPERIMENTAL';

// A mark with no reason beside it still says what it means.
export const WHY = 'May break on a typical card.';

// The pill for one choice: null when the choice is not marked, so an unmarked row never gets one.
export function experimentalBadge(choice) {
  if (!choice || choice.experimental !== true) return null;
  const why = typeof choice.experimentalWhy === 'string' ? choice.experimentalWhy.trim() : '';
  return { text: EXPERIMENTAL, title: why || WHY };
}

// Whether any of a row's choices is marked: only those rows need the launcher's own list, because
// a native <select> cannot hold an element beside its option text.
export function hasExperimentalChoice(row) {
  return !!(row && Array.isArray(row.choices) &&
    row.choices.some((choice) => experimentalBadge(choice) != null));
}

// The badges a row draws, in choice order: exactly the marked ones, nothing else.
export function rowBadges(row) {
  if (!row || !Array.isArray(row.choices)) return [];
  const found = [];
  for (const choice of row.choices) {
    const badge = experimentalBadge(choice);
    if (badge) found.push({ value: choice.value, text: badge.text, title: badge.title });
  }
  return found;
}
