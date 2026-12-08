'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const nvidia = require('../electron/nvidia');

const IN_1024 = [
  'D3D12 runtime: asking Windows for SDK version 616 (no D3D12\\D3D12Core.dll beside larp.exe)',
  'larp.exe: profile "Larp (shader heap)", shader heap 1024 MiB (0x40000000)',
  'ZX.exe: profile "Larp (shader heap)", shader heap 1024 MiB (0x40000000)',
].join('\n');
const IN_512 = [
  'larp.exe: profile "Larp (shader heap)", shader heap 1024 MiB (0x40000000)',
  'ZX.exe: profile "Larp (shader heap)", shader heap 512 MiB (0x20000000)',
].join('\n');
const NOT_IN = [
  'larp.exe: in no profile, shader heap not set (the driver\'s 512 MiB)',
  'ZX.exe: in no profile, shader heap not set (the driver\'s 512 MiB)',
].join('\n');

test('the query lines parse: in profile at 1024, in profile at 512, and in no profile', () => {
  const set = nvidia.parseStatus(IN_1024);
  assert.deepEqual(set, [
    { exe: 'larp.exe', profile: 'Larp (shader heap)', heapMb: 1024 },
    { exe: 'ZX.exe', profile: 'Larp (shader heap)', heapMb: 1024 },
  ]);

  const low = nvidia.parseStatus(IN_512);
  assert.equal(low.find((row) => row.exe === 'ZX.exe').heapMb, 512);

  const none = nvidia.parseStatus(NOT_IN);
  assert.deepEqual(none.find((row) => row.exe === 'ZX.exe'), {
    exe: 'ZX.exe', profile: null, heapMb: null,
  });

  // The D3D12 runtime note is not a row.
  assert.equal(set.length, 2);
});

test('the needs-setup decision is per ZX.exe and by the 1024 MiB floor', () => {
  assert.equal(nvidia.assess(IN_1024).phase, 'set');
  assert.equal(nvidia.assess(IN_1024).needed, false);
  assert.equal(nvidia.assess(IN_512).phase, 'missing');
  assert.equal(nvidia.assess(IN_512).needed, true);
  assert.equal(nvidia.assess(NOT_IN).phase, 'missing');
  assert.equal(nvidia.assess(NOT_IN).needed, true);
  assert.equal(nvidia.needsSetup(IN_1024), false);
  assert.equal(nvidia.needsSetup(IN_512), true);

  // 2048 MiB is also safe; a profile that is not ours still protects the process.
  const big = 'ZX.exe: profile "Larp (shader heap)", shader heap 2048 MiB (0x80000000)';
  assert.equal(nvidia.assess(big).phase, 'set');
  const other = 'ZX.exe: profile "Other profile", shader heap 1024 MiB (0x40000000)';
  assert.equal(nvidia.assess(other).phase, 'set');
  assert.equal(nvidia.assess(other).profile, 'Other profile');

  // No ZX.exe line at all is not a "set".
  assert.equal(nvidia.assess('larp.exe: in no profile, shader heap not set').phase, 'unknown');
});

test('a missing NVIDIA driver is "not needed", other failures are errors', () => {
  assert.equal(nvidia.classifyFailure('Error: nvapi64.dll is not on this PC: no NVIDIA driver, nothing to do'), 'not-needed');
  assert.equal(nvidia.classifyFailure('NvAPI_Initialize failed (-6): no NVIDIA card in use?'), 'not-needed');
  assert.equal(nvidia.classifyFailure('Error: NvAPI_DRS_LoadSettings failed (-1)'), 'error');
  assert.equal(nvidia.classifyFailure('', 'access is denied'), 'error');
});

test('the elevated helper names all the engine, sets 1024 MiB and only prompts once', () => {
  const script = nvidia.setupScript('D:\\Games\\It\'s here\\zx\\ZX.exe');
  assert.match(script, /-Verb RunAs/);
  assert.match(script, /-Wait/);
  assert.match(script, /-PassThru -WindowStyle Hidden/);
  assert.match(script, /'--mb','1024'/);
  assert.match(script, /'--exe','larp\.exe'/);
  assert.match(script, /'--exe','ZX-larp\.exe'/);
  assert.match(script, /LARP_NV_CANCELLED/);
  assert.match(script, /1223/);
  // The path is single-quoted for PowerShell, with the apostrophe doubled.
  assert.match(script, /'D:\\Games\\It''s here\\zx\\ZX\.exe'/);
  assert.equal(nvidia.psQuote("a'b"), "'a''b'");
});

test('the script asks for --mb 1024 exactly', () => {
  const script = nvidia.setupScript('C:\\g\\zx\\ZX.exe');
  assert.match(script, /-ArgumentList 'nv-profile','--mb','1024'/);
});
