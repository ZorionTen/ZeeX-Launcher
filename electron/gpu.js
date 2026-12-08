'use strict';

// The launcher's NVIDIA shader-heap state machine. Pure enough to drive with a stub query and a
// stub elevated helper, so the decision and the once-per-session rule are unit-tested.
//
// Phases shown by the DETAILS card:
//   checking | set | missing | setting | skipped | error | unknown | not-needed

const nvidia = require('./nvidia');

function createGpuSetup({
  platform = process.platform,
  query = nvidia.query,
  elevate = nvidia.setup,
  onState = () => {},
} = {}) {
  const required = platform === 'win32';
  let state = {
    phase: required ? 'checking' : 'not-needed',
    mb: null,
    profile: '',
    detail: '',
    canSetup: false,
    required,
  };
  let enginePath = '';
  // The one automatic elevation this session (a manual Set up is still allowed).
  let autoAttempted = false;
  // The last requested check and the queue behind it. A request for the same engine shares the
  // outstanding promise; a different engine is queued behind it, never dropped.
  let current = null;
  let fixing = null;

  const snapshot = () => ({ ...state });

  function apply(patch) {
    state = { ...state, ...patch };
    onState(snapshot());
  }

  function check({ engine = '', mayFix = true } = {}) {
    if (!required) {
      apply({ phase: 'not-needed', canSetup: false, detail: '' });
      return Promise.resolve(snapshot());
    }
    if (!engine) {
      apply({ phase: 'unknown', canSetup: false, detail: 'the engine is not installed' });
      return Promise.resolve(snapshot());
    }
    if (current && current.engine === engine) return current.promise;
    const previous = current ? current.promise.catch(() => {}) : Promise.resolve();
    const promise = previous.then(() => runCheck(engine, mayFix));
    current = { engine, promise };
    const done = () => {
      if (current && current.promise === promise) current = null;
    };
    promise.then(done, done);
    return promise;
  }

  async function runCheck(engine, mayFix) {
    enginePath = engine;
    apply({ phase: 'checking', canSetup: false, detail: '' });
    const result = await query(engine);
    if (result.notNeeded) {
      apply({ phase: 'not-needed', canSetup: false, detail: '' });
      return snapshot();
    }
    if (!result.ok) {
      apply({ phase: 'error', canSetup: true, detail: result.error || 'the query failed' });
      return snapshot();
    }
    const assessment = nvidia.assess(result.text);
    if (assessment.phase === 'unknown') {
      apply({
        phase: 'unknown',
        canSetup: true,
        detail: 'the query did not name ZX.exe',
      });
      return snapshot();
    }
    if (!assessment.needed) {
      apply({
        phase: 'set',
        mb: assessment.mb,
        profile: assessment.profile || '',
        canSetup: false,
        detail: '',
      });
      return snapshot();
    }
    apply({
      phase: 'missing',
      mb: assessment.mb,
      profile: assessment.profile || '',
      canSetup: true,
      detail: '',
    });
    if (mayFix && !autoAttempted) {
      autoAttempted = true;
      return fix();
    }
    return snapshot();
  }

  // The elevated step: one UAC prompt, then a fresh read-only query to confirm.
  async function fix() {
    if (!required) {
      apply({ phase: 'not-needed', canSetup: false, detail: '' });
      return snapshot();
    }
    if (fixing) return fixing;
    if (!enginePath) {
      apply({ phase: 'unknown', canSetup: false, detail: 'the engine is not installed' });
      return snapshot();
    }
    fixing = (async () => {
      apply({ phase: 'setting', canSetup: false, detail: '' });
      const result = await elevate(enginePath);
      if (result.cancelled) {
        apply({
          phase: 'skipped',
          canSetup: true,
          detail: 'the UAC prompt was cancelled',
        });
        return snapshot();
      }
      if (!result.ok) {
        apply({ phase: 'error', canSetup: true, detail: result.error || 'the setup failed' });
        return snapshot();
      }
      const after = await query(enginePath);
      if (after.ok) {
        const assessment = nvidia.assess(after.text);
        if (assessment.phase === 'set') {
          apply({
            phase: 'set',
            mb: assessment.mb,
            profile: assessment.profile || '',
            canSetup: false,
            detail: '',
          });
          return snapshot();
        }
      }
      apply({
        phase: 'skipped',
        canSetup: true,
        detail: 'the profile still does not name ZX.exe at 1024 MiB',
      });
      return snapshot();
    })();
    try {
      return await fixing;
    } finally {
      fixing = null;
    }
  }

  return { check, fix, snapshot };
}

// Start a check/fix without handing the caller a promise: the Play path must never wait on a
// UAC prompt. The check's own state changes arrive through onState.
function beginCheck(setup, engine) {
  try {
    const pending = setup.check({ engine });
    if (pending && typeof pending.catch === 'function') pending.catch(() => {});
  } catch (error) {
    // a GPU check is never a reason to refuse or delay a launch
  }
}

module.exports = { beginCheck, createGpuSetup };
