// The diagnostics (OPTIONS → DATA; server/diagnostics.js, GET /api/diagnostics): what goes in, and that nothing a
// person must not paste does: keys and tokens, e-mail addresses, the home folder, the user name, account names,
// base URLs, the names given to providers. No real model is called (the mock fails the turn: "[mock-error:…]").
import os from 'node:os';
import path from 'node:path';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function diagnosticsUnitChecks({ check }) {
  const d = await import('../../server/diagnostics.js');
  const win = process.platform === 'win32';
  const home = win ? 'C:\\Users\\Hanako' : '/home/hanako';
  const raw = [
    `could not read ${path.join(home, 'proj', 'a.txt')}`,
    win ? 'also C:/Users/Hanako/x and /c/Users/Hanako/y' : 'also /home/hanako/x',
    'key sk-abcdefghijklmnopqrstuvwx and Authorization: Bearer abcdefghijklmnop', // secret-scan: allow (a made-up key the check must hide)
    'mail hanako@example.org',
    'proxy https://bob:pw123456@proxy.corp.example/v1',
    'endpoint https://api.acme-internal.example/v1 (api.acme-internal.example)',
    'value zz-custom-secret-value-123',
    'user Hanako said',
  ].join(' | ');
  const out = d.cleanText(raw, { secrets: ['zz-custom-secret-value-123'], urls: ['https://api.acme-internal.example/v1', 'api.acme-internal.example'], home, user: 'Hanako' });
  check(!/hanako/i.test(out), `diagnostics: the home folder and the user name do not show (${out})`);
  check(out.includes(`~${path.sep}proj${path.sep}a.txt`) && (!win || (out.includes('~/x') && out.includes('/y'))), `diagnostics: the home folder becomes ~, with either slash and Git Bash's /c/… (${out})`);
  check(out.includes('<user> said'), `diagnostics: the user name becomes <user> (${out})`);
  check(!/sk-abcdef|abcdefghijklmnop|zz-custom-secret|pw123456|bob:/.test(out) && out.includes('[secret]'), `diagnostics: keys, tokens, known values and URL passwords are taken out (${out})`);
  check(!EMAIL.test(out) && out.includes('[email]'), `diagnostics: e-mail addresses are taken out (${out})`);
  check(!out.includes('acme-internal') && out.includes('<base url>'), `diagnostics: base URLs and their hosts are taken out (${out})`);

  // the text: every part, the browser left to the page, nothing from a harness's account
  const text = d.diagnosticsText(
    {
      version: '0.1.0',
      commit: 'abc1234',
      platform: 'win32',
      release: '10.0',
      arch: 'x64',
      node: 'v16.17.0',
      harnesses: [
        { label: 'Claude Code', installed: true, loggedIn: true, version: '2.1.318', error: '' },
        { label: 'Codex', installed: false, loggedIn: false, version: '', error: 'models: token sk-zzzzzzzzzzzzzzzzzzzzzz' },
      ],
      models: [{ kind: 'mock', models: 1, key: '' }, { kind: 'custom', models: 2, key: 'key set' }],
      defaultModel: 'claude-code',
      permission: 'ask',
      kernel: { available: true, source: 'release', release: 'kernel-v0.3.0', version: '0.3.0', mode: 'shadow' },
      sessions: { total: 3, archived: 1, running: 0 },
      errors: [{ at: Date.UTC(2026, 11, 2, 3, 4, 5), where: 'turn', harness: 'custom', message: 'failed for hanako@example.org' }],
    },
    (s) => d.cleanText(s, { home, user: 'Hanako' }),
    Date.UTC(2026, 11, 2, 3, 5, 0),
  );
  const want = ['Crunch Code diagnostics · 2026-12-02T03:05:00Z', '- version: 0.1.0 (commit abc1234)', '- node: v16.17.0', '  - Claude Code: found 2.1.318, signed in', '  - Codex: not found', '- models: mock (1 model), custom (2 models, key set)', '- default permission: ask', '- kernel: available (release, kernel-v0.3.0, v0.3.0), mode shadow', '- sessions: 3 (1 archived, 0 running)', '- recent errors: 1 (newest last)', '  - 2026-12-02T03:04:05Z turn [custom]: failed for [email]'];
  const missing = want.filter((l) => !text.split('\n').includes(l) && !text.includes(l));
  check(!missing.length, `diagnostics: the text has every part (missing: ${missing.join(' | ')})\n${text}`);
  check(!/sk-zzz/.test(text) && !EMAIL.test(text), `diagnostics: a harness's error and the recent errors are cleaned too (${text})`);

  // the recent errors: the newest MAX_ERRORS, in memory
  for (let i = 0; i < d.MAX_ERRORS + 5; i++) d.recordError({ where: 'server', message: `unit error ${i}` });
  const kept = d.recentErrors().filter((e) => /^unit error/.test(e.message));
  check(kept.length === d.MAX_ERRORS && kept[kept.length - 1].message === `unit error ${d.MAX_ERRORS + 4}`, `diagnostics: the newest ${d.MAX_ERRORS} errors are kept (${kept.length}, last ${kept.length && kept[kept.length - 1].message})`);
}

export async function diagnosticsServerChecks({ check, request, sleep, tmp }) {
  const KEY = 'sk-diagtest-0123456789abcdefABCDEF'; // secret-scan: allow (a made-up key the check must hide)
  const home = os.homedir();
  let user = '';
  try {
    user = os.userInfo().username || '';
  } catch {
    user = '';
  }
  // a provider with a key, a name holding an e-mail address and its own host
  const put = await request('PUT', '/api/settings/providers/acme-diag-co', { label: 'Acme owner@acme.example', baseURL: 'https://llm.acme-internal.example/v1', apiKey: KEY, models: [{ id: 'acme-model-1' }] });
  check(put.status === 200, `diagnostics: a provider with a key is set up for the check (${put.status} ${JSON.stringify(put.json).slice(0, 200)})`);
  // a turn that fails with an error holding the key, an e-mail address, the home folder, the user name and the host
  const S = (await request('POST', '/api/sessions', { workspace: tmp })).json;
  const bad = `open ${path.join(home, 'private', 'notes.txt')} as ${user} with ${KEY} for someone@corp.example via https://llm.acme-internal.example/v1 and Bearer abcdefgh12345678`;
  const start = await request('POST', `/api/sessions/${S.id}/turn`, { content: `[mock-error:${bad}]`, display: { text: 'diagnostics check', info: { power: 1, mult: 1, lines: 1 } } });
  check(start.status === 202, `diagnostics: the failing turn starts (${start.status})`);
  for (let i = 0; i < 100; i++) {
    const m = (await request('GET', `/api/sessions/${S.id}`)).json;
    if (m && m.session && !m.session.running) break;
    await sleep(100);
  }
  const r = await request('GET', '/api/diagnostics');
  const text = (r.json && r.json.text) || '';
  check(r.status === 200 && text.startsWith('Crunch Code diagnostics') && /- harnesses:\n {2}- Claude Code: found/.test(text) && /- models: .*custom \(1 model, key set\)/.test(text), `diagnostics: GET /api/diagnostics gives the text (${r.status})\n${text.slice(0, 600)}`);
  const errLine = text.split('\n').find((l) => l.includes(' turn [mock]: open ')) || '';
  check(!!errLine && errLine.includes(`~${path.sep}private${path.sep}notes.txt`) && errLine.includes('[secret]') && errLine.includes('[email]'), `diagnostics: the failed turn is in the recent errors, cleaned (${errLine || text.slice(-400)})`);
  const leaks = [
    [KEY, 'the key'],
    ['sk-test-1234567890', "another provider's key"],
    ['abcdefgh12345678', 'a bearer token'],
    ['fake-gemini-key', 'a secret-named environment variable'],
    ['acme-internal', 'a base URL host'],
    ['gateway.invalid', "another provider's base URL"],
    ['acme-diag-co', "a provider's id"],
    ['Acme', "a provider's name"],
  ].filter(([v]) => text.includes(v));
  check(!leaks.length, `diagnostics: nothing secret shows (${leaks.map(([, w]) => w).join(', ') || 'none'})`);
  check(!EMAIL.test(text), `diagnostics: no e-mail address shows (${(text.match(EMAIL) || [])[0] || 'none'})`);
  const homes = [home, home.replace(/\\/g, '/')].filter((h) => h.length > 3);
  check(!homes.some((h) => text.toLowerCase().includes(h.toLowerCase())), 'diagnostics: the home folder does not show');
  check(!(user.length >= 2 && new RegExp(`(?<![A-Za-z0-9_])${esc(user)}(?![A-Za-z0-9_])`, 'i').test(errLine)), `diagnostics: the user name does not show in the errors (${errLine})`);
  const foreign = await request('GET', '/api/diagnostics', undefined, { Host: 'evil.example' });
  check(foreign.status === 421, `diagnostics: refused from a host that is not allowed, like every API (${foreign.status})`);
  await request('DELETE', `/api/sessions/${S.id}`);
  const del = await request('DELETE', '/api/settings/providers/acme-diag-co');
  check(del.status === 200, `diagnostics: the check's provider is removed (${del.status})`);
}
