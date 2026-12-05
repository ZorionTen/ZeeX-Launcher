'use strict';

// What happens when the renderer says it is ready. The panel work (layout, game folder, settings)
// starts once the window is on the screen, so it can still be running when the renderer's first
// script has finished: this waits for it, then hands over the state, then schedules the one
// release check — which may only be decided once the game folder is known.
async function afterRendererReady({ waitForPanel, pushState, isGameFound, scheduleUpdateCheck }) {
  try {
    await waitForPanel();
  } catch (error) {
    // A panel that failed still gets its state pushed: the status line carries the reason, and a
    // panel that never says it is ready would leave the window on its loading shell for good.
  }
  pushState();
  if (isGameFound()) scheduleUpdateCheck();
}

module.exports = { afterRendererReady };
