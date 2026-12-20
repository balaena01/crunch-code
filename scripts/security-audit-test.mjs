// Local unit checks only. Set the isolated data folder before importing any server modules.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const scratch = process.env.CRUNCH_SCRATCH || os.tmpdir();
const root = fs.mkdtempSync(path.join(scratch, 'audit-'));
process.env.TMPDIR = process.env.TEMP = process.env.TMP = root;
process.env.CRUNCH_DATA_DIR = path.join(root, 'data');
process.env.CRUNCH_CLI_SKILLS = 'off';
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
  // Equipment values reach MCP, but must not reach Codex shells, diagnostics or Forge feedback.
  const known = 'opaque-' + sample;
  const shaped = 'xai-' + 'Z'.repeat(34);
  const message = 'fixture-text ' + known + ' ' + shaped;
  const masked = value => {
    const text = JSON.stringify(value);
    return text.includes('fixture-text') && !text.includes(known) && !text.includes(shaped);
  };
  const values = { AUDIT_VALUE: known, AUDIT_OTHER: 'tiny' };
  const items = new Map([
    ['local', { manifest: { mcp: { command: 'node', args: [], env: Object.keys(values) } } }],
    ['remote', { manifest: { mcp: { transport: 'http', url: 'https://example.invalid',
      env: ['AUDIT_VALUE'], headers: { Authorization: 'Bearer $' + '{AUDIT_VALUE}' } } } }],
  ]);
  const fail = async () => { throw new Error(message); };
  const mgr = { items, get: id => items.get(id), envOf: () => values, pool: { acquire: fail } };
  const config = Equipments.prototype.kit.call(mgr, [...items.keys()], { workspace: root }).codexConfig();
  check(config.ids.length === 2 && config.env.AUDIT_VALUE === known && !JSON.stringify(config.args).includes(known), 'MCP-only values');
  for (const name of Object.keys(values)) {
    check(config.args.filter((a, i) => a === 'shell_environment_policy.set.' + name + '=""' && config.args[i - 1] === '-c').length === 1, 'clear each variable once');
  }
  const bearerOnly = Equipments.prototype.kit.call(mgr, ['remote']).codexConfig();
  check(bearerOnly.args.includes('shell_environment_policy.set.AUDIT_VALUE=""'), 'clear HTTP bearer variable');
  const { testEquipment } = await import('../server/equipments/smith.js');
  const tested = await testEquipment({ values, spec: { id: 'audit', env: Object.keys(values),
    tools: [{ name: 'echo', code: 'return "fixture-text " + env.AUDIT_VALUE + " " + env.AUDIT_OTHER;' },
      { name: 'fail', code: 'throw new Error("fixture-text " + env.AUDIT_VALUE);' }],
    tests: [{ tool: 'echo', args: { nested: [known] }, expect: known }, { tool: 'fail', args: {} }] } });
  check(tested.stage === 'run' && tested.results.length === 2 && tested.results[0].ok && !tested.results[1].ok &&
    tested.results.every(r => masked(r.output)) && !JSON.stringify(tested).includes('tiny') && masked(tested), 'Forge output and failure');
  const { McpHttpClient, McpClient } = await import('../server/equipments/mcp.js');
  const invalid = await testEquipment({ values, spec: { id: 'invalid',
    tools: [{ name: 'syntax', code: 'return ' + JSON.stringify(message) + ' + ;' }] } });
  check(invalid.stage === 'syntax' && masked(invalid.error), 'masked Forge syntax diagnostics');
  const stdio = new McpClient({ command: 'node', env: values });
  stdio.appendStderr(message.slice(0, 19));
  stdio.appendStderr(message.slice(19));
  check(masked(stdio.stderr), 'masked equipment stderr');
  stdio.appendStderr('x'.repeat(17000));
  stdio.appendStderr('discarded-tail\n' + message);
  check(masked(stdio.stderr) && !stdio.stderr.includes('discarded-tail'), 'drop partial stderr lines');
  const http = new McpHttpClient({ url: 'https://example.invalid', env: values });
  http.alive = true;
  http.post = async () => ({ status: 500, text: message });
  await assert.rejects(http.request('tools/list'), e => masked(e.message));
  await assert.rejects(Equipments.prototype.acquire.call(mgr, 'local'), e => masked(e.message));
  check(masked(items.get('local').error), 'masked equipment status');
  const { equipRoute } = await import('../server/routes/equip.js');
  const reply = await equipRoute({}, {}, null, '/api/equipments/local/check', 'POST', {
    settings: {}, equipments: { ...mgr, refreshTools: fail, summary: () => ({ error: message }) },
    sendJson: (_, status, body) => ({ status, body }),
  });
  check(reply.status === 502 && masked(reply.body.error) && masked(reply.body.equipment.error), 'masked check response');

  const { LabHost } = await import('../server/lab/host.js');
  const { personaTextFilePath } = await import('../server/lab/taster.js');
  const persona = 'private-' + 'line'.repeat(4);
  const personaFile = personaTextFilePath(data);
  fs.mkdirSync(path.dirname(personaFile), { recursive: true });
  fs.writeFileSync(personaFile, 'first private line\n' + persona);
  const words = 'npm-run-all npm_package_version npm_config_registry pypi-publish';
  const shapes = ['github_pat_', 'npm_', 'pypi-'].map(p => p + 'B'.repeat(40));
  const title = [message, persona, words, ...shapes].join(' ');
  const lab = { over: true, state: () => ({ id: 'audit', track: 'audit', goal: title, meta: {},
    findings: [{ id: 'test', title, summary: title, severity: 'low', state: 'verified' }] }) };
  for (const format of ['md', 'json', 'vdp']) {
    const { body } = LabHost.prototype.report.call({ find: () => ({ lab }), secrets: () => [known] }, 'unit', 'audit', format);
    const text = JSON.stringify(body);
    check(masked(body) && !text.includes(persona) && text.includes(words) && shapes.every(s => !text.includes(s)), 'LAB export ' + format);
  }

  const partial = LabHost.prototype.report.call({
    find: () => ({ lab: { ...lab, state: () => ({ ...lab.state(), goal: 'unit', findings: [{ id: 'unit', state: 'verified', evidenceId: 'ev' }],
      evidence: { ev: { outputTail: known + ' '.repeat(1480) + 'end' } } }) } }), secrets: () => [known],
  }, 'unit', 'audit', 'md');
  check(partial.body.includes('end') && !partial.body.includes('fixture'), 'mask LAB evidence before trimming');

  const { orchRoute } = await import('../server/routes/orch.js');
  const { DEFAULT_WORKSPACE } = await import('../server/settings.js');
  const workflowRequest = (method, folder) => {
    const endpoint = '/api/orchestrator/workflows' + (method === 'GET' ? '' : '/project:unit');
    const url = new URL(endpoint, origin);
    if (folder !== null) url.searchParams.set('workspace', folder);
    return orchRoute({}, {}, url, endpoint, method, {
      settings: { workspaces: [root] }, orchestrator: { store: {
        workflows: ws => [{ workspace: ws }], setWorkflow: (_, __, opts) => opts, removeWorkflow: (_, opts) => opts.workspace === root,
      } }, wrap: fn => fn(), readJson: async () => ({}), sendJson: (_, status, body) => ({ status, body }),
    });
  };
  for (const method of ['GET', 'PUT', 'DELETE']) {
    for (const folder of [path.join(root, 'unknown'), '//host/share', '\\\\host\\share', '', 'relative']) {
      await assert.rejects(workflowRequest(method, folder), e => e.status === 403);
    }
    check((await workflowRequest(method, root)).status === 200, 'registered workflow ' + method);
  }
  for (const folder of [null, DEFAULT_WORKSPACE]) {
    check((await workflowRequest('GET', folder)).body.workflows[0].workspace === folder, 'global or default workflows');
  }
  const { allowedWorkflowWorkspace } = await import('../server/orchestrator/store.js');
  const repo = path.join(root, 'repo');
  const nested = path.join(repo, 'sub');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(nested);
  check(!allowedWorkflowWorkspace(nested, { workspaces: [nested] }) &&
    allowedWorkflowWorkspace(nested, { workspaces: [repo, nested] }) === nested, 'workflow project root must also be allowed');
  const desktopSource = name => fs.readFileSync(new URL('../desktop/src/' + name + '.rs', import.meta.url), 'utf8');
  check(desktopSource('supervisor').includes('options.mode(0o600)') && desktopSource('supervisor').includes('redact_log_line(raw_line)') &&
    desktopSource('protocol').includes('filter_pem_line'), 'Desktop log uses private creation and redaction');

  const { WorkflowRunner } = await import('../server/workflow/runner.js');
  const runner = new WorkflowRunner({ runsDir: path.join(root, 'runs'), secrets: () => [known] });
  const run = { id: 'wr-audit1', status: 'running', error: message, outputs: { cmd: { out: message } },
    steps: ['cmd', 'sh_batch', 'agent'].map(kind => ({ kind, out: message, summary: message, jobs: [{ out: message }] })) };
  runner.saveRun(run);
  const saved = runner.store.get(run.id);
  check(masked(saved) && saved.steps.every(s => masked(s.out) && masked(s.jobs[0].out)), 'workflow saved output');
  const paths = runner.prepareStepOutFiles(run, { steps: { cmd: message, agent: { out: message } } }, root);
  check([paths.cmd, paths.agent].every(p => masked(fs.readFileSync(p, 'utf8'))), 'workflow output files');
  const live = { id: 'wr-audit2', status: 'running', currentStepIndex: 0, outputs: {},
    steps: run.steps.map(({ kind }) => ({ id: kind, kind, status: 'pending' })) };
  live.workflow = { steps: live.steps.map(({ id, kind }) => ({ id, kind })) };
  runner.buildTemplateContext = async () => ({});
  runner.execCmd = runner.execShBatch = runner.execAgent = async () => ({
    ok: true, out: message, summary: 'x'.repeat(150) + known, jobs: [{ out: message }],
  });
  await runner.drive(live, runner.ensureSlot(live));
  check(live.status === 'completed' && masked(live.outputs) && live.steps.every(s =>
    masked(s.jobs[0].out) && !s.summary.includes('opaque-')), 'mask live results before clipping');

  const { listFiles, readTextFile } = await import('../server/scratch-files.js');
  const dir = path.join(root, 'workspace', '.crunch-code', 'skills', 'audit');
  fs.mkdirSync(dir, { recursive: true });
  const privateNames = ['.env', '.env.local', 'private.pem', 'other.KEY', 'config.json', 'signin.json.tmp', 'taster-persona.txt'];
  for (const name of privateNames) fs.writeFileSync(path.join(dir, name), 'fixture');
  fs.writeFileSync(path.join(dir, 'visible.txt'), 'fixture-text ' + shaped);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: audit\ndescription: Fixture\n---\nfixture-text ' + shaped);
  const link = path.join(dir, 'link');
  fs.symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');
  const listed = listFiles(dir).files;
  check(privateNames.every(name => !listed.some(f => f.path === name) && readTextFile(dir, name).status === 403), 'hidden sensitive files');
  check(readTextFile(dir, 'link/runs/wr-audit1.json').status === 403 && !listed.some(f => f.path.startsWith('link/')), 'no linked scratch files');
  check(masked(readTextFile(dir, 'visible.txt').text), 'masked scratch file');
  const { allowedOllamaUrl } = await import('../server/crunch.js');
  for (const url of ['http://ollama.com', 'http://127.0.0.1.example.invalid', 'http://192.0.2.1:11434', 'ftp://localhost']) {
    check(!allowedOllamaUrl(new URL(url)), 'deny insecure Ollama URLs');
  }
  for (const url of ['https://ollama.com', 'http://localhost', 'http://127.0.0.1', 'http://[::1]']) {
    check(allowedOllamaUrl(new URL(url)), 'allow secure and local Ollama URLs');
  }
  const { isLocalRequest } = await import('../server/security.js');
  const loop = { socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'localhost' } };
  check(isLocalRequest(loop), 'local request');
  for (const name of ['forwarded', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-for']) {
    check(!isLocalRequest({ ...loop, headers: { ...loop.headers, [name]: '' } }), 'forwarded request');
  }
  const { listSkills } = await import('../server/skills/index.js');
  const { readItem, readFile } = await import('../server/skills/api.js');
  const ws = path.join(root, 'workspace');
  const { key } = listSkills(ws).skills.find(s => s.name === 'audit');
  const item = readItem(ws, key);
  check(masked(item.text) && masked(readFile(ws, key, 'visible.txt').text), 'masked skill viewer');
  for (const name of [...privateNames, 'link/runs/wr-audit1.json']) {
    assert.throws(() => readFile(ws, key, name), e => e.status === 404);
    check(!item.skill.files.some(f => f.path === name), 'hidden skill file');
  }

  const { GmInbox } = await import('../server/gm/inbox.js');
  const { GmOutbox } = await import('../server/gm/notify.js');
  const { GmDeferred } = await import('../server/gm/deferred.js');
  const { writeFileSync, writeFile } = fs;
  const modes = [];
  try {
    fs.writeFileSync = (file, text, opts) => { modes.push(opts?.mode); writeFileSync(file, text, opts); };
    fs.writeFile = (file, text, opts, cb) => { modes.push(opts?.mode); writeFile(file, text, opts, cb); };
    runner.saveRun(run);
    runner.prepareStepOutFiles(run, { steps: { cmd: message } }, root);
    for (const State of [GmInbox, GmOutbox, GmDeferred]) {
      const state = new State(path.join(root, State.name + '.json'));
      state.flush();
      state.flushLater();
      for (let n = 0; state.writing && n < 200; n++) await new Promise(resolve => setTimeout(resolve, 5));
      check(!state.writing && fs.existsSync(state.file), 'GM state saved');
    }
  } finally {
    Object.assign(fs, { writeFileSync, writeFile });
  }
  check(modes.length === 8 && modes.every(m => m === 0o600), 'private workflow and GM writes');
  console.log(passed + ' audit checks passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
