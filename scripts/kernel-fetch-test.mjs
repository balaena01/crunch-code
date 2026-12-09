// Exercise release lookup and verification without contacting GitHub.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { releaseFetchChecks } from './lib/release-fetch-checks.mjs';

const work = fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'kernel-fetch-test-'));
process.env.CRUNCH_DATA_DIR = path.join(work, 'data');
delete process.env.CRUNCH_KERNEL_BASE_URL;
const { PLATFORM, expectedKernelVersion, fetched, fetchKernel, kernelPath, readRelease, selectKernel, sha256, sourceHash } =
  await import('../server/kernel/index.js');
const current = readRelease();
const bytes = Buffer.from('fixture kernel download');
const name = current.files[PLATFORM]?.name ?? 'crunch-kernel-fixture';
const manifest = { tag: 'kernel-v-test', source: sourceHash(), files: { [PLATFORM]: { name, sha256: sha256(bytes) } } };
const requests = [];
const server = http.createServer((req, res) => {
  requests.push(req.url);
  res.end(req.url.includes('bad-hash') ? 'incorrect fixture bytes' : bytes);
});
const download = (url) => new Promise((resolve, reject) => {
  const want = new URL(url);
  assert.equal(want.origin, 'https://github.com');
  http.get(`http://127.0.0.1:${server.address().port}${want.pathname}`, (res) => {
    const chunks = [];
    res.on('data', (chunk) => chunks.push(chunk));
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  }).on('error', reject);
});
const fixture = (fields) => {
  const file = path.join(work, 'release.json');
  fs.writeFileSync(file, JSON.stringify({ ...manifest, ...fields }));
  return readRelease(file);
};

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const moved = fixture({ repo: 'balaena01/crunch-code-kernel' });
  assert.equal(current.repo, moved.repo);
  const result = await fetchKernel({ release: moved, download });
  assert.deepEqual(fs.readFileSync(result.path), bytes);
  assert.equal(fetched(moved).path, result.path);
  assert.equal(requests.shift(), `/balaena01/crunch-code-kernel/releases/download/${moved.tag}/${name}`);
  // Moving a release with identical bytes can reuse its cached binary.
  assert.equal(fetched(fixture({})).path, result.path);

  const old = fixture({ tag: 'kernel-v-old-test' });
  assert.equal(old.repo, 'balaena01/crunch-code');
  assert.ok((await fetchKernel({ release: old, download })).path);
  assert.equal(requests.shift(), `/balaena01/crunch-code/releases/download/${old.tag}/${name}`);

  const bad = fixture({ tag: 'kernel-v-bad-hash', repo: moved.repo });
  assert.match((await fetchKernel({ release: bad, download })).why, /SHA-256/);
  assert.equal(fetched(bad).path, null);
  assert.equal(requests.length, 1);
  assert.match((await fetchKernel({ release: { ...moved, source: 'wrong-source' }, download })).why, /older kernel source/);
  assert.equal(requests.length, 1);

  const local = kernelPath();
  if (local) {
    const live = selectKernel(local, expectedKernelVersion(), moved);
    assert.equal(live.source, 'local');
    const stale = selectKernel(local, '999.0.0', moved);
    assert.equal(stale.staleLocal.version, expectedKernelVersion());
    assert.equal(stale.path, result.path);
    const missing = selectKernel(local, '999.0.0', bad);
    assert.equal(missing.path, null);
    assert.ok(missing.staleLocal);
    console.log('ok   kernel: matching local build, stale build falls back, missing fallback');
  } else {
    console.log('- kernel: local binary unavailable for the version selection checks');
  }
  console.log('ok   kernel: new and legacy release locations, verified cache, rejected hash and source');

  // the download order: Node HTTPS, then curl, then gh with github.com named (server/release-fetch.js)
  await releaseFetchChecks({
    check: (ok, msg) => {
      assert.ok(ok, msg);
      console.log(`ok   ${msg}`);
    },
    label: 'kernel',
    fetchOne: ({ tag, download, baseUrl }) => fetchKernel({ release: { ...moved, tag }, download, baseUrl: baseUrl || '' }),
    bytes,
    repo: moved.repo,
    name,
    sha: manifest.files[PLATFORM].sha256,
    envName: 'CRUNCH_KERNEL',
    tmpRoot: work,
  });
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(work, { recursive: true, force: true });
}
