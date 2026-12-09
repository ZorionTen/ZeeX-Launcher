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

// The same release, with the asset sent in pieces: a slow line stand-in that also decides
// whether the server says how big the file is. `abortAfter` cuts the socket mid-transfer.
async function feed({
  chunks = 8,
  delay = 70,
  sendLength = true,
  abortAfter = 0,
} = {}) {
  const hits = { asset: 0 };
  const server = http.createServer(async (request, response) => {
    if (request.url === '/release') {
      const body = JSON.stringify({
        tag_name: 'v2026.12.05.01-zeex',
        assets: [{
          name: 'ZX.exe',
          size: BINARY.length,
          updated_at: '2026-12-05T13:00:00Z',
          digest: `sha256:${hashOf(BINARY)}`,
          browser_download_url: `http://127.0.0.1:${server.address().port}/asset/ZX.exe`,
        }],
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(body);
      return;
    }
    if (request.url === '/asset/ZX.exe') {
      hits.asset += 1;
      const headers = { 'content-type': 'application/octet-stream' };
      // No content-length means a chunked response: the launcher must go indeterminate.
      if (sendLength) headers['content-length'] = BINARY.length;
      response.writeHead(200, headers);
      const step = Math.ceil(BINARY.length / chunks);
      for (let at = 0; at < BINARY.length; at += step) {
        if (abortAfter > 0 && at >= abortAfter) {
          request.destroy();
          return;
        }
        response.write(BINARY.subarray(at, Math.min(at + step, BINARY.length)));
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      response.end();
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    endpoint: `http://127.0.0.1:${server.address().port}/release`,
    hits,
    // The client keeps the socket alive; a test must not wait out the server's keep-alive.
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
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

// The card's numbers come from here: whole percents, throttled, and only while the bytes move.
test('the download reports whole percentages while it streams', async () => {
  const server = await feed({ chunks: 8, delay: 70 });
  const dir = gameDir();
  const seen = [];
  try {
    const result = await check(dir, server, {
      onProgress: (progress) => seen.push(progress),
    });
    assert.equal(result.status, 'ZX.exe update ready — it installs on the next play');
    assert.equal(result.downloaded, true);
    assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe.new')).equals(BINARY), true);

    assert.ok(seen.length >= 2, `pushes: ${seen.length}`);
    // The row appears with the first byte rather than after the transfer.
    assert.deepEqual(seen[0], { received: 0, total: BINARY.length, percent: 0 });
    assert.deepEqual(seen[seen.length - 1], {
      received: Math.max(seen[seen.length - 1].received, BINARY.length),
      total: BINARY.length,
      percent: 100,
    });
    for (const progress of seen) {
      assert.equal(progress.total, BINARY.length);
      assert.equal(Number.isInteger(progress.percent), true);
      assert.ok(progress.percent >= 0 && progress.percent <= 100, `percent ${progress.percent}`);
    }
    for (let index = 1; index < seen.length; index += 1) {
      assert.ok(seen[index].percent >= seen[index - 1].percent, 'percentages only go up');
    }
    // Eight pieces over ~0.5 s cannot become eight pushes: at most four a second.
    assert.ok(seen.length <= 6, `pushes: ${seen.length}`);
  } finally {
    await server.close();
  }
});

test('no content-length: the pushes carry no percentage at all', async () => {
  const server = await feed({ chunks: 6, delay: 80, sendLength: false });
  const dir = gameDir();
  const seen = [];
  try {
    const result = await check(dir, server, {
      onProgress: (progress) => seen.push(progress),
    });
    assert.equal(result.status, 'ZX.exe update ready — it installs on the next play');
    assert.ok(seen.length >= 2, `pushes: ${seen.length}`);
    for (const progress of seen) {
      assert.equal(progress.total, null);
      assert.equal(progress.percent, null);
    }
    // The size check still passes: the release API's own size is what is verified.
    assert.equal(fs.readFileSync(path.join(dir, 'zx', 'ZX.exe.new')).equals(BINARY), true);
  } finally {
    await server.close();
  }
});

test('nothing is pushed once the download is over', async () => {
  const server = await feed({ chunks: 4, delay: 60 });
  const dir = gameDir();
  const seen = [];
  try {
    await check(dir, server, { onProgress: (progress) => seen.push(progress) });
    const afterDownload = seen.length;
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(seen.length, afterDownload);
  } finally {
    await server.close();
  }
});

test('the check reports the newest tag it found, whether or not it downloaded', async () => {
  const server = await release();
  const dir = gameDir();
  const tag = 'v2026.12.05.01-zeex';
  try {
    const downloaded = await check(dir, server);
    assert.equal(downloaded.latest, tag);
    assert.equal(downloaded.update.version, tag);

    // The local file already matches the release: no download, but the card still learned the tag.
    const currentDir = gameDir();
    fs.mkdirSync(path.join(currentDir, 'zx'), { recursive: true });
    fs.writeFileSync(path.join(currentDir, 'zx', 'ZX.exe'), BINARY);
    fs.utimesSync(path.join(currentDir, 'zx', 'ZX.exe'), new Date(),
      new Date('2026-12-06T00:00:00Z'));
    const current = await check(currentDir, server);
    assert.equal(current.status, 'ZX.exe is up to date');
    assert.equal(current.latest, tag);
    assert.equal(server.hits.asset, 1);
  } finally {
    await server.close();
  }
});

test('a stream cut mid-transfer fails cleanly: no .part, no staged file', async () => {
  const server = await feed({ chunks: 8, delay: 20, abortAfter: BINARY.length / 2 });
  const dir = gameDir();
  try {
    const result = await check(dir, server);
    assert.match(result.status, /update download failed/);
    assert.equal(result.update, null);
    assert.equal(result.downloaded, undefined);
    const zx = path.join(dir, 'zx');
    const left = fs.existsSync(zx) ? fs.readdirSync(zx) : [];
    assert.deepEqual(left, []);
  } finally {
    await server.close();
  }
});
