'use strict';

// The release check against a local HTTP server standing in for GitHub: a fake release with a
// small fake ZX.exe, so the download path can be driven without the network.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const updater = require('../electron/updater');

const BINARY = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(4096, 0x41)]);

function hashOf(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

// A server with one release and one asset; counts what was asked for.
async function release({ digest = `sha256:${hashOf(BINARY)}`, size = BINARY.length, assetStatus = 200 } = {}) {
  const hits = { release: 0, asset: 0 };
  const server = http.createServer((request, response) => {
    if (request.url === '/release') {
      hits.release += 1;
      const body = JSON.stringify({
        tag_name: 'v2026.12.05.01-zeex',
        assets: [{
          name: 'ZX.exe',
          size,
          updated_at: '2026-12-05T13:00:00Z',
          digest,
          browser_download_url: `http://127.0.0.1:${server.address().port}/asset/ZX.exe`,
        }],
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
      return;
    }
    if (request.url === '/asset/ZX.exe') {
      hits.asset += 1;
      response.writeHead(assetStatus, { 'content-type': 'application/octet-stream' });
      response.end(assetStatus === 200 ? BINARY : 'nope');
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${server.address().port}/release`,
    hits,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function gameDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zeex-update-'));
}

function check(dir, server, extra = {}) {
  return updater.checkForUpdate({
    gameDir: dir,
    config: { update: null },
    env: {},
    tokenFile: path.join(dir, 'no-token.txt'),
    endpoint: server.endpoint,
    ...extra,
  });
}

test('no local ZX.exe: the release is downloaded and staged for the next play', async () => {
  const server = await release();
  const dir = gameDir();
  try {
    const result = await check(dir, server);
    assert.equal(result.status, 'ZX.exe update ready — it installs on the next play');
    assert.ok(result.update);
    assert.equal(result.update.sha256, hashOf(BINARY));
    assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe.new')).equals(BINARY), true);
    assert.equal(fs.existsSync(path.join(dir, 'zx', 'ZX.exe')), false);
    assert.equal(server.hits.asset, 1);
  } finally {
    await server.close();
  }
});

test('a second check does not download the same asset again', async () => {
  const server = await release();
  const dir = gameDir();
  try {
    await check(dir, server);
    const again = await check(dir, server);
    assert.equal(again.status, 'ZX.exe update ready — it installs on the next play');
    assert.equal(server.hits.asset, 1);
  } finally {
    await server.close();
  }
});

test('a digest that does not match is discarded, and nothing is left behind', async () => {
  const server = await release({ digest: `sha256:${'0'.repeat(64)}` });
  const dir = gameDir();
  try {
    const result = await check(dir, server);
    assert.match(result.status, /update rejected/);
    assert.match(result.status, /digest does not match/);
    assert.equal(result.update, null);
    assert.equal(fs.existsSync(path.join(dir, 'zx', 'ZX.exe.new')), false);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('ZX.exe')), []);
  } finally {
    await server.close();
  }
});

test('a release with no digest is checked by size alone', async () => {
  const withDigest = await release({ digest: undefined });
  const dir = gameDir();
  try {
    const result = await check(dir, withDigest);
    assert.equal(result.status, 'ZX.exe update ready — it installs on the next play');
    assert.equal(result.update.sha256, hashOf(BINARY));
  } finally {
    await withDigest.close();
  }

  const wrongSize = await release({ digest: undefined, size: BINARY.length + 1 });
  const second = gameDir();
  try {
    const result = await check(second, wrongSize);
    assert.match(result.status, /update rejected/);
    assert.match(result.status, /size/);
    assert.equal(fs.existsSync(path.join(second, 'zx', 'ZX.exe.new')), false);
  } finally {
    await wrongSize.close();
  }
});

test('a download that fails leaves no partial file and no record', async () => {
  const server = await release({ assetStatus: 500 });
  const dir = gameDir();
  try {
    const result = await check(dir, server);
    assert.match(result.status, /update download failed/);
    assert.equal(result.update, null);
    assert.deepEqual(fs.readdirSync(dir).filter((name) => name.includes('ZX.exe')), []);
  } finally {
    await server.close();
  }
});

test('a ZX.exe of the release size and not older is up to date', async () => {
  const server = await release();
  const dir = gameDir();
  try {
    fs.mkdirSync(path.join(dir, 'zx'));
    fs.writeFileSync(path.join(dir, 'zx', 'ZX.exe'), BINARY);
    fs.utimesSync(path.join(dir, 'zx', 'ZX.exe'), new Date(), new Date('2026-12-06T00:00:00Z'));
    const result = await check(dir, server);
    assert.equal(result.status, 'ZX.exe is up to date');
    assert.equal(server.hits.asset, 0);
  } finally {
    await server.close();
  }
});
