// In-process route regressions. No listening sockets, persistent settings or browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { featureWorld } from './lib/feature-world.mjs';
import { checkDataDir } from './lib/test-paths.mjs';

const { world, cleanup } = featureWorld('feature-routes');
const sendJson = (_res, status, body) => ({ status, body });
try {
  await checkDataDir();
  const { musicRoute } = await import('../server/music.js');
  const { sessionRoute } = await import('../server/routes/sessions.js');
  const saved = path.join(world, 'saved');
  const proposed = path.join(world, 'proposed');
  for (const dir of [saved, proposed]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(proposed, 'new.wav'), '');
  let attempts = 0;
  const settings = {
    musicFolder: saved,
    setMusicFolder() { attempts++; throw new Error('Synthetic save failure'); },
  };
  const music = (method) => musicRoute({}, {}, '/api/music', method, {
    settings, sendJson, readJson: async () => ({ folder: proposed }),
  });
  const write = music('POST');
  // Let POST read the body and begin its asynchronous scan before the first GET.
  await Promise.resolve();
  const [post, get] = await Promise.all([write, music('GET')]);
  assert.equal(attempts, 1);
  assert.equal(post.status, 400);
  assert.equal(get.status, 200);
  assert.ok(get.body.folder === saved && get.body.tracks.length === 0);
  const retry = await music('GET');
  assert.ok(!retry.body.offline && retry.body.tracks.length === 0);
  assert.equal((await music('DELETE')).status, 400);
  assert.ok((await music('GET')).body.folder === saved);
  console.log('PASS music save failure, concurrent read, retry and failed disconnect');

  const id = '123456abcdef';
  const url = new URL('http://localhost/api/sessions/' + id + '/text?path=guide.md');
  const store = { get: () => ({ id, workspace: world }) };
  const view = async (text) => {
    fs.writeFileSync(path.join(world, 'guide.md'), text);
    const result = await sessionRoute({}, { setHeader() {} }, url, url.pathname, 'GET', { store, sendJson });
    assert.equal(result.status, 200);
    return result.body;
  };
  const guide = 'Keyboard: `Enter` or `Esc`\nHotkey: `Ctrl+Shift+S`';
  const plain = await view(guide);
  assert.ok(!plain.redacted && plain.text === guide);
  const mixed = await view([guide, 'apiKey: `placeholder`', 'keyboardSecret: "placeholder"',
    'token: "placeholder"', 'password: "placeholder"', 'Keyboard: `placeholder`',
    'key: `Enter`', 'privateKey: `Esc`', 'placeholder' + '@example.invalid'].join('\n'));
  assert.ok(mixed.redacted && mixed.text.startsWith(guide) && !mixed.text.includes('placeholder'));
  assert.ok(!/Enter|Esc/.test(mixed.text.slice(guide.length)) && mixed.text.includes('[email]'));
  console.log('PASS keyboard instructions and sensitive fields in the same document');
} finally {
  await cleanup();
}
