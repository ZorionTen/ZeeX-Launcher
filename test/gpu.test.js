'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { beginCheck, createGpuSetup } = require('../electron/gpu');

const SET = 'ZX.exe: profile "Larp (shader heap)", shader heap 1024 MiB (0x40000000)';
const MISSING = 'ZX.exe: in no profile, shader heap not set (the driver\'s 512 MiB)';

function harness({ replies = [{ ok: true, text: SET }], elevated = { ok: true }, platform = 'win32' } = {}) {
  const queries = [];
  const elevations = [];
  let index = 0;
  const query = async (engine) => {
    queries.push(engine);
    const reply = replies[Math.min(index, replies.length - 1)];
    index += 1;
    return reply;
  };
  const elevate = async (engine) => {
    elevations.push(engine);
    return elevated;
  };
  const states = [];
  const setup = createGpuSetup({
    platform,
    query,
    elevate,
    onState: (state) => states.push(state),
  });
  return { setup, queries, elevations, states };
}

test('an existing 1024 MiB profile is reported set and never elevates', async () => {
  const { setup, queries, elevations } = harness();
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'set');
  assert.equal(state.mb, 1024);
  assert.equal(state.canSetup, false);
  assert.equal(queries.length, 1);
  assert.equal(elevations.length, 0);
});

test('a missing profile runs the elevated helper once and confirms the result', async () => {
  const { setup, elevations } = harness({
    replies: [{ ok: true, text: MISSING }, { ok: true, text: SET }],
    elevated: { ok: true },
  });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'set');
  assert.equal(state.mb, 1024);
  assert.equal(elevations.length, 1);
});

test('a cancelled UAC prompt is skipped, not an error, and does not throw', async () => {
  const { setup, elevations } = harness({
    replies: [{ ok: true, text: MISSING }],
    elevated: { ok: false, cancelled: true },
  });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'skipped');
  assert.equal(state.canSetup, true);
  assert.match(state.detail, /cancel/i);
  assert.equal(elevations.length, 1);
});

test('the automatic elevation happens no more than once per session', async () => {
  const { setup, elevations } = harness({
    replies: [{ ok: true, text: MISSING }],
    elevated: { ok: false, cancelled: true },
  });
  await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(elevations.length, 1);

  const second = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(second.phase, 'missing'); // checked again, but never a second prompt by itself
  assert.equal(elevations.length, 1);

  // The card's Set up button is a manual action and may try again.
  await setup.fix();
  assert.equal(elevations.length, 2);
});

test('no elevation when the check is read-only', async () => {
  const { setup, elevations } = harness({ replies: [{ ok: true, text: MISSING }] });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe', mayFix: false });
  assert.equal(state.phase, 'missing');
  assert.equal(state.canSetup, true);
  assert.equal(elevations.length, 0);
});

test('a failed elevated run is an error with the reason', async () => {
  const { setup } = harness({
    replies: [{ ok: true, text: MISSING }],
    elevated: { ok: false, error: 'the elevated engine exited 1' },
  });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'error');
  assert.match(state.detail, /exited 1/);
  assert.equal(state.canSetup, true);
});

test('no NVIDIA driver is "not needed" and not an error', async () => {
  const { setup, elevations } = harness({ replies: [{ ok: false, notNeeded: true }] });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'not-needed');
  assert.equal(state.canSetup, false);
  assert.equal(elevations.length, 0);
});

test('a query that does not name ZX.exe is unknown, with a manual Set up offered', async () => {
  const { setup } = harness({
    replies: [{ ok: true, text: 'larp.exe: in no profile, shader heap not set' }],
  });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'unknown');
  assert.equal(state.canSetup, true);
  assert.match(state.detail, /ZX\.exe/);
});

test('a failed query is an error with the reason', async () => {
  const { setup } = harness({ replies: [{ ok: false, error: 'access is denied' }] });
  const state = await setup.check({ engine: 'C:\\g\\zx\\ZX.exe' });
  assert.equal(state.phase, 'error');
  assert.match(state.detail, /access is denied/);
});

test('without an engine there is nothing to query', async () => {
  const { setup, queries } = harness();
  const state = await setup.check({ engine: '' });
  assert.equal(state.phase, 'unknown');
  assert.equal(state.canSetup, false);
  assert.equal(queries.length, 0);
});

test('on a non-Windows system nothing is needed and nothing is queried', async () => {
  const { setup, queries, elevations } = harness({ platform: 'linux' });
  const state = await setup.check({ engine: '/home/p/zx/ZX.exe' });
  assert.equal(state.phase, 'not-needed');
  assert.equal(state.required, false);
  assert.equal(queries.length, 0);
  assert.equal(elevations.length, 0);
  assert.equal(setup.snapshot().phase, 'not-needed');
});

// ---------------------------------------------------------------------------------------
// The Play path and concurrent checks
// ---------------------------------------------------------------------------------------
test('Play is not blocked by a pending elevation', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const setup = {
    check: ({ engine }) => {
      calls += 1;
      return pending.then(() => ({ phase: 'set', engine }));
    },
  };

  // beginCheck is synchronous: it hands the check off and returns at once, no promise to await.
  const returned = beginCheck(setup, 'C:\\g\\zx\\ZX.exe');
  assert.equal(returned, undefined);
  assert.equal(calls, 1);

  // The check is still pending (the store would be waiting on the UAC prompt); Play would have
  // gone on already. Finish it so nothing dangles.
  let resolved = false;
  pending.then(() => { resolved = true; });
  assert.equal(resolved, false);
  release();
  await pending;
  await Promise.resolve();
  assert.equal(resolved, true);
});

test('a concurrent check for the same engine shares the one query', async () => {
  let release;
  let calls = 0;
  const query = () => {
    calls += 1;
    return new Promise((resolve) => { release = resolve; });
  };
  const setup = createGpuSetup({ platform: 'win32', query, elevate: async () => ({ ok: true }) });

  const first = setup.check({ engine: 'C:\\g\\zx\\ZX.exe', mayFix: false });
  const second = setup.check({ engine: 'C:\\g\\zx\\ZX.exe', mayFix: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  release({ ok: true, text: SET });

  const [one, two] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.equal(one.phase, 'set');
  assert.equal(two.phase, 'set');
});

test('a concurrent check for a different engine is queued, not dropped', async () => {
  const engines = [];
  let releaseA;
  const query = (engine) => {
    engines.push(engine);
    if (engine === 'A') return new Promise((resolve) => { releaseA = resolve; });
    return Promise.resolve({ ok: true, text: SET });
  };
  const setup = createGpuSetup({ platform: 'win32', query, elevate: async () => ({ ok: true }) });

  const first = setup.check({ engine: 'A', mayFix: false });
  const second = setup.check({ engine: 'B', mayFix: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(engines, ['A']); // B waits its turn instead of replacing or vanishing
  releaseA({ ok: true, text: MISSING });

  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(engines, ['A', 'B']);
  assert.equal(a.phase, 'missing');
  assert.equal(b.phase, 'set');
});

test('a checking state clears any earlier Set up button', async () => {
  const states = [];
  let releaseB;
  const query = (engine) => {
    if (engine === 'A') return Promise.resolve({ ok: true, text: MISSING });
    return new Promise((resolve) => { releaseB = resolve; });
  };
  const setup = createGpuSetup({
    platform: 'win32',
    query,
    elevate: async () => ({ ok: true }),
    onState: (state) => states.push(state),
  });

  const first = await setup.check({ engine: 'A', mayFix: false });
  assert.equal(first.phase, 'missing');
  assert.equal(first.canSetup, true);

  const second = setup.check({ engine: 'B', mayFix: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const checking = states.filter((state) => state.phase === 'checking').at(-1);
  assert.equal(checking.canSetup, false);
  releaseB({ ok: true, text: SET });
  await second;
});
