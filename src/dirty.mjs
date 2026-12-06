// The one comparison behind the unsaved-changes marker and the Save button: a row counts when it
// is on screen and the value it shows is not what the file holds. Nothing else decides whether
// Save can be pressed, so its state cannot disagree with what a save would write.

export function hasUnsavedChanges(rows, values, baseline, isVisible) {
  return rows.some((row) => isVisible(row) && values[row.key] !== baseline[row.key]);
}
