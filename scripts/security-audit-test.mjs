// Local unit checks only. Set the isolated data folder before importing any server modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const scratch = process.env.CRUNCH_SCRATCH || os.tmpdir();
const root = fs.mkdtempSync(path.join(scratch, 'audit-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = root;
process.env.CRUNCH_DATA_DIR = path.join(root, 'data');
const data = process.env.CRUNCH_DATA_DIR;
let passed = 0;
function check(ok, label) {
  assert.ok(ok, label);
  passed++;
}

try {
  const { signinUnitChecks } = await import('./lib/signin-checks.mjs');
  const { passUnitChecks } = await import('./lib/pass-checks.mjs');
  await signinUnitChecks({ check: ok => check(ok, 'sign-in unit ' + passed) });
  await passUnitChecks({ check: ok => check(ok, 'page pass unit ' + passed) });
  const { keyFileUnitChecks } = await import('./lib/keys-checks.mjs');
  await keyFileUnitChecks({ check: ok => check(ok, 'key file unit ' + passed), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
  const { SignIn } = await import('../server/signin.js');
  const { PagePass, needsPass } = await import('../server/pass.js');
  const { RequestGuard } = await import('../server/security.js');
  const guard = new RequestGuard({ port: 3944, extraHosts: ['192.0.2.1:3944'] });
  const pass = new PagePass({ dataDir: data });
  const signin = new SignIn({ dataDir: data });
  check(signin.peekToken() === null && !fs.existsSync(signin.file), 'peek does not create sign-in data');
  check(pass.peekSecret() === null && !fs.existsSync(pass.file), 'peek does not create page pass data');
  const origin = 'http://127.0.0.1:3944';
  const page = pass.issue({ headers: { origin } });
  const headers = { origin, host: '127.0.0.1:3944', 'content-type': 'application/json',
    cookie: page.cookie.split(';')[0], 'x-crunch-pass': page.body.pass };
  const lan = 'http://192.0.2.1:3944';
  async function qr(method, overrides = {}, url = lan) {
    const req = { method, headers: { ...headers, ...overrides } };
    const route = new URL('/api/signin/qr', origin);
    const blocked = guard.check(req);
    if (blocked) return { status: blocked[0] };
    if (needsPass(method, route.pathname) && !pass.valid(req)) return { status: 403 };
    const res = { setHeader(k, v) { this[k] = v; } };
    await signin.handle(req, res, route, 'local', {
      port: 3944, allowedHosts: guard.allowedHosts,
      readJson: async (_, limit) => { assert.equal(limit, 4096); return { url }; },
      sendJson: (r, status, body) => Object.assign(r, { status, body }),
    });
    return res;
  }
  check((await qr('GET')).status === 404, 'no GET');
  check((await qr('POST', { cookie: '' })).status === 403, 'no pass');
  check((await qr('POST', { origin: undefined })).status === 403, 'no origin');
  check((await qr('POST', { origin: 'https://example.invalid' })).status === 403, 'wrong origin');
  check((await qr('POST', { 'content-type': 'text/plain' })).status === 415, 'JSON required');
  check((await qr('POST', {}, origin)).status === 400, 'unlisted URL');
  const result = await qr('POST');
  check(!!signin.token && new SignIn({ dataDir: data }).peekToken() === signin.token, 'peek existing sign-in');
  check(!!pass.secret && new PagePass({ dataDir: data }).peekSecret() === pass.secret, 'peek existing page pass');
  check(result.status === 200 && result['Cache-Control'] === 'no-store' &&
    result.body.url === lan + '/signin' && result.body.svg.includes('<svg'), 'QR response');

  const { keyShapeIn, holdsKeysIn, globReachesKeysIn, KEY_NAMES } = await import('../server/keyfiles.js');
  for (const suffix of ['example', 'sample', 'template', 'dist']) {
    check(!KEY_NAMES.test('cat config.json.' + suffix + ' env.json.' + suffix), 'ignore template names');
    check(KEY_NAMES.test('config.json.' + suffix + '.tmp'), 'protect temporary copies');
  }
  const { OFF_LIMITS } = await import('../server/tools.js');
  const { keyHit } = await import('../server/approvals.js');
  const oldGuard = { meta: { sig: { checkKeys: true, offLimitsKey: OFF_LIMITS.join('\0') } }, res: { keys: null } };
  for (const file of ['config.json.broken-1', 'config.json.tmp', 'push.json.2.tmp', 'signin.json.3.tmp',
    'page-pass.json.1.tmp', 'crunch-server.json.2.tmp', 'equipments/x/env.json.tmp',
    'lab/taster-persona.txt', 'lab/taster-persona.txt.1.tmp']) {
    const abs = path.join(data, file);
    check(keyShapeIn([data], abs) && KEY_NAMES.test(abs), 'key variant ' + file);
    check(keyHit({ kind: 'command', command: 'Get-Content "' + abs + '"', dialect: 'pwsh', cwd: root, _guard: oldGuard }), 'old guard ' + file);
  }
  check(holdsKeysIn([data], path.join(data, 'lab')), 'LAB holder');
  for (const glob of ['*.tmp', 'config.json.broken-?', 'equipments/*/env.*.tmp', 'lab/*persona.txt*.tmp']) {
    check(globReachesKeysIn([data], path.join(data, glob)), 'glob ' + glob);
  }
  check(!globReachesKeysIn([data], path.join(data, 'notes*.tmp')), 'unrelated glob');
  if (process.platform === 'win32') {
    for (const alias of ['CONFIG~1.BRO', 'CONFIG~1.JSO', 'PUSH~1.TMP', 'equipments/x/ENV~1.TMP', 'lab/TASTER~1.TXT', 'lab/TASTER~1.TMP']) {
      check(keyShapeIn([data], path.join(data, alias)), 'short name ' + alias);
    }
  }

  const { ComputerUseHost, computerUseKit, CU_MCP_TOOLS, sanitizeToolCallArgs, shownEquipmentArgs, windowKey } = await import('../server/computer-use-mcp.js');
  const emit = () => {};
  const host = new ComputerUseHost();
  const lease = host.issue('unit', { emit, sessionId: 'session' });
  const mouse = computerUseKit({}).mouseHistory(emit);
  const window_id = 'win:12:34:56';
  const obs = host.turnAssignments.get(lease.turnId).observation;
  obs.privateWindows.add(windowKey(window_id));
  const plain = { window_id, text: 'fixture' };
  check(mouse.sanitize('type_text', plain).text === plain.text, 'ordinary typing remains visible');
  check(mouse.sanitize('type_text', { ...plain, sensitive: true }).text === '[REDACTED]', 'private typing');
  check(mouse.sanitize('invoke_element', { window_id, value: plain.text }).value === '[REDACTED]', 'remember private window');
  const batch = { actions: [{ op: 'type_text', text: 'one' }, { type: 'invoke_element', sensitive: true, value: 'two' }] };
  const steps = sanitizeToolCallArgs('batch_actions', batch).actions;
  check(steps[0].text === 'one' && steps[1].value === '[REDACTED]' && batch.actions[1].value === 'two', 'selective batch, no mutation');
  check(mouse.sanitize('batch_actions', { ...batch, window_id }).actions[0].text === '[REDACTED]', 'private batch');
  for (const name of ['invoke_element', 'press_key', 'batch_actions']) {
    check(CU_MCP_TOOLS.find(t => t.name === name).inputSchema.properties.sensitive?.type === 'boolean', name);
  }
  const eq = { id: 'crunch-mouse', tool: 'type_text' };
  check(shownEquipmentArgs(mouse, eq, JSON.stringify(plain)).text === '[REDACTED]', 'serialized arguments');
  for (const signal of [{ sensitive: true }, { is_password: true }, { status: 'suppressed' }, { next_step: 'observe_only' }]) {
    obs.sensitiveWindows.clear();
    host.client = { callTool: async () => signal };
    await host._executeTool({ observation: obs, agentId: 'unit', permission: 'ask', approve: async () => 'allow' }, 'get_ui_tree', { window_id });
    check(mouse.sanitize('type_text', plain).text === '[REDACTED]', 'engine privacy signal');
  }
  lease.revoke();
  const next = host.issue('next', { emit, sessionId: 'session' });
  const history = computerUseKit({}).mouseHistory(emit);
  const press = { window_id, key: 'fixture' };
  check(history.sanitize('press_key', press).key === '[REDACTED]', 'private window on the next turn');
  check(history.sanitize('batch_actions', { window_id, actions: [{ type: 'press_key', key: 'x' }] }).actions[0].key === '[REDACTED]', 'private batch key');
  check(sanitizeToolCallArgs('press_key', { ...press, sensitive: true }).key === '[REDACTED]', 'explicit private key');
  const keySteps = sanitizeToolCallArgs('batch_actions', { actions: [{ op: 'press_key', key: 'x', sensitive: true }, { op: 'press_key', key: 'y' }] });
  check(keySteps.actions[0].key === '[REDACTED]' && keySteps.actions[1].key === 'y', 'individual step keys');
  const { earlyMouseArgs } = await import('../server/harness/acp.js');
  check(earlyMouseArgs({ tool_input: press }, history).key === '[REDACTED]', 'early ACP window');
  check(earlyMouseArgs({ Arguments: JSON.stringify({ ...plain, sensitive: true }) }).text === '[REDACTED]', 'early ACP wrapper');
  check(earlyMouseArgs({ sensitive: true, value: 'fixture' }).value === '[REDACTED]', 'early ACP value');
  check(earlyMouseArgs({ actions: [{ sensitive: true, key: 'x' }] }).actions[0].key === '[REDACTED]', 'early ACP batch');
  const other = host.issue('other', { emit, sessionId: 'other' });
  check(computerUseKit({}).mouseHistory(emit).sanitize('press_key', press).key === press.key, 'separate session');
  other.revoke();
  host.client = { unassignWindow: async () => ({}) };
  await host._executeTool({ ...next, observation: host.turnAssignments.get(next.turnId).observation, permission: 'ask', approve: async () => 'allow' }, 'unassign_window', { window_id });
  check(history.sanitize('press_key', press).key === press.key, 'unassignment clears sensitivity');
  history.sanitize('press_key', { ...press, sensitive: true });
  next.revoke();
  host.forgetSession('session');
  check(!host.sensitiveBySession.has('session'), 'session cleanup');

  const { redactSecrets } = await import('../server/boss-line.js');
  const { TrajectoryMasker } = await import('../server/trajectory/masker.js');
  const masker = new TrajectoryMasker({ noHostContext: true });
  const sample = 'fixture'.repeat(6);
  const { cleanText } = await import('../server/diagnostics.js');
  check(!cleanText(sample, { secrets: [sample] }).includes(sample), 'known diagnostic secret');
  const { atomicWriteFileSync } = await import('../server/trajectory/storage.js');
  let mode;
  atomicWriteFileSync('fixture', 'data', { fsImpl: {
    writeFileSync: (_, __, opts) => { mode = opts.mode; }, renameSync: () => {},
  } });
  check(mode === 0o600, 'private trajectory file');
  for (const prefix of ['ya29.', 'glpat-', 'AIza', 'xai-', 'github_pat_']) {
    const raw = prefix + sample;
    check(!redactSecrets(raw).includes(sample), 'command mask');
    if (['ya29.', 'glpat-'].includes(prefix)) {
      check(!masker.validateMasked(raw).ok && masker.validateMasked(masker.maskText(raw)).ok, 'trajectory mask and detection');
    }
  }
  for (const word of ['npm-run-all', 'npm_package_version', 'npm_config_registry', 'pypi-publish', 'npm_' + 'a'.repeat(29), 'pypi-' + 'b'.repeat(31)]) {
    check(redactSecrets(word) === word && masker.maskText(word) === word && masker.validateMasked(word).ok, 'ordinary package term');
  }
  for (const raw of ['npm_' + 'a'.repeat(36), 'pypi-' + 'b'.repeat(40)]) {
    check(redactSecrets(raw) === '[secret]' && !masker.maskText(raw).includes(raw) && !masker.validateMasked(raw).ok, 'package credential');
  }
  const { viewerText } = await import('../server/routes/sessions.js');
  for (const field of ['Cookie', 'Set-Cookie', 'X-Api-Key', 'X-Auth-Token', 'Proxy-Authorization']) {
    const value = (field.endsWith('Cookie') ? 'a=b; c=' : field === 'Proxy-Authorization' ? 'Basic ' : '') + sample;
    const line = field + ': ' + value;
    check(!redactSecrets(line).includes(sample) && !viewerText(line).includes(sample), 'header mask');
    const json = '{"' + field + '": "' + value + '", "next": "keep"}';
    check(!redactSecrets(json).includes(sample) && JSON.parse(viewerText(json)).next === 'keep', 'preserve fields after a header');
  }
  check(viewerText(JSON.stringify({ apiKey: 'a"tail', next: 1 })) === '{"apiKey":"[secret]","next":1}', 'escaped quote');
  check(!redactSecrets('-----BEGIN ' + 'RSA PRIVATE KEY-----\n' + sample + '\n-----END RSA PRIVATE KEY-----').includes(sample), 'PEM');
  check(!redactSecrets('eyJabc.def.' + sample).includes(sample), 'JWT');
  const { Equipments } = await import('../server/equipments/index.js');
  const equipment = { get: () => ({ manifest: { mcp: { env: ['A', 'B'], args: [] } } }),
    envOf: () => ({ A: '12345678', B: '123456789' }), pool: { status: () => [] }, weightOf: () => ({}), state: { defaults: [] } };
  const hints = Equipments.prototype.summary.call(equipment, 'unit').env;
  check(hints[0].hint === '••••' && hints[1].hint === '••••6789', 'hint threshold');
  const { Push } = await import('../server/push.js');
  const push = new Push({ dataDir: data });
  push.save();
  check(fs.existsSync(push.file) && !fs.existsSync(push.file + '.' + process.pid + '.tmp'), 'atomic push save');
  const { Restarter } = await import('../server/restart.js');
  const { appRoute } = await import('../server/routes/app.js');
  const remote = { socket: { remoteAddress: '192.0.2.1' }, headers: {} };
  check(await appRoute(remote, {}, null, '/api/server/handover', 'POST', { sendJson: (_, status) => status }) === 403, 'local handover only');
  const stub = { state: { phase: 'starting', token: 'fixture' }, announce() {}, saveAll() {}, releaseLock() {},
    store: { flushAll() {}, freeze() {}, runs: new Map() } };
  for (const token of ['x', 'wrongxx', null, ['fixture']]) check(!Restarter.prototype.handover.call(stub, { token }), 'invalid handover');
  check(Restarter.prototype.handover.call(stub, { token: 'fixture' }), 'valid handover');
  console.log(passed + ' audit checks passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
