// Phase 2 integration checks for crunch-sh external CLI integration and OPTIONS toggle.
// Uses throwaway test servers on separate ports (3948, 3949) with temp CRUNCH_DATA_DIR inside CRUNCH_SCRATCH
// and fake CLI fixtures (fake-claude.mjs, fake-codex.mjs, fake-acp.mjs) — zero real models or APIs called.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetchPass, passHeaders, forgetPass } from './page-pass.mjs';
import { fakeAcpAgents } from './testserver.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = path.join(ROOT, 'scripts', 'fixtures');

function apiCall(port, method, p, body = null, pass = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const headers = {
      ...(pass ? passHeaders(pass) : {}),
      ...(data != null ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
      ...extraHeaders,
    };
    const req = http.request({ hostname: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => (raw += c.toString('utf8')));
      res.on('end', () => {
        let json = null;
        try {
          json = raw ? JSON.parse(raw) : null;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode, json, raw });
      });
    });
    req.on('error', reject);
    if (data != null) req.write(data);
    req.end();
  });
}

function pidAlive(pid) {
  if (!pid || !Number.isFinite(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitPidDead(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 80));
  }
  return !pidAlive(pid);
}

async function waitServerReady(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await apiCall(port, 'GET', '/api/config');
      if (r.status === 200) return true;
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

async function waitModelsReady(port, wantIds, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await apiCall(port, 'GET', '/api/models');
      const models = (r.json && r.json.models) || [];
      if (wantIds.every((id) => models.some((m) => m.ready && String(m.ref || '').startsWith(`${id}/`)))) {
        return models;
      }
    } catch {
      /* refreshing */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  const r = await apiCall(port, 'GET', '/api/models');
  return (r.json && r.json.models) || [];
}

function startTestServer(port, dataDir, extraEnv = {}) {
  const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: {
      ...process.env,
      PORT: String(port),
      CRUNCH_DATA_DIR: dataDir,
      CRUNCH_USAGE_AUTO: 'off',
      CRUNCH_CLAUDE_BIN: path.join(FIXTURES, 'fake-claude.mjs'),
      CRUNCH_CODEX_BIN: path.join(FIXTURES, 'fake-codex.mjs'),
      CRUNCH_GROK_BIN: path.join(FIXTURES, 'fake-acp.mjs'),
      CRUNCH_GEMINI_BIN: path.join(FIXTURES, 'fake-acp.mjs'),
      ...fakeAcpAgents(FIXTURES),
      CRUNCH_ANTIGRAVITY_BRAIN: path.join(dataDir, 'agy-brain'),
      ...extraEnv,
    },
  });
  let logs = '';
  srv.stdout.on('data', (d) => (logs += d.toString('utf8')));
  srv.stderr.on('data', (d) => (logs += d.toString('utf8')));
  const stop = async () => {
    forgetPass(port);
    if (srv.pid && srv.exitCode === null) {
      try {
        srv.kill('SIGTERM');
      } catch {
        /* ignore */
      }
      const dead = await waitPidDead(srv.pid, 3500);
      if (!dead) {
        try {
          srv.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }
    }
  };
  return { srv, stop, logs: () => logs };
}

// Run a single turn over HTTP + SSE, collecting events, answering approval.request via onApproval(ev).
async function runSessionTurn(port, pass, sessionId, content, { onApproval = null, onEvent = null, timeoutMs = 25000 } = {}) {
  const start = await apiCall(port, 'POST', `/api/sessions/${sessionId}/turn`, { content }, pass);
  if (start.status !== 202) throw new Error(`startTurn failed (${start.status}): ${start.raw}`);

  const events = [];
  const approvals = [];
  let text = '';
  let ended = false;

  await new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: `/api/sessions/${sessionId}/stream?from=0` }, (res) => {
      let buf = '';
      const timer = setTimeout(() => {
        req.destroy();
        reject(new Error(`SSE stream timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of frame.split(/\r?\n/)) {
            if (!line.startsWith('data:')) continue;
            let ev;
            try {
              ev = JSON.parse(line.slice(5).trim());
            } catch {
              continue;
            }
            events.push(ev);
            if (ev.type === 'text.delta' && ev.text) text += ev.text;
            if (ev.type === 'approval.request') {
              approvals.push(ev);
              if (onApproval) {
                const dec = onApproval(ev);
                if (dec) apiCall(port, 'POST', '/api/approval', { id: ev.id, decision: dec }, pass).catch(() => {});
              }
            }
            if (onEvent) onEvent(ev);
            if (ev.type === 'turn.end' || ev.type === 'turn.aborted' || ev.type === 'error') {
              ended = true;
              clearTimeout(timer);
              req.destroy();
              resolve();
              return;
            }
          }
        }
      });
      res.on('end', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    req.on('error', (err) => {
      if (ended) resolve();
      else reject(err);
    });
  });

  return { events, approvals, text, turnId: start.json && start.json.turnId };
}

export async function shPhase2Checks({ check }) {
  const scratchBase = process.env.CRUNCH_SCRATCH && fs.existsSync(process.env.CRUNCH_SCRATCH)
    ? process.env.CRUNCH_SCRATCH
    : os.tmpdir();
  const base = fs.mkdtempSync(path.join(scratchBase, 'crunch-sh-2-'));
  const dataDir = path.join(base, 'data');
  // The workspace sits in the test data folder's scratch/ so OFF_LIMITS_EXCEPT covers it (base may be inside the
  // default data folder). Not in worktrees/: the server's start (orchestrator recover) removes folders there that have
  // no run record. scratch/ start sweep only removes 12-hex session folders, so "ws-repo" stays.
  const wsDir = path.join(dataDir, 'scratch', 'ws-repo');
  fs.mkdirSync(wsDir, { recursive: true });

  execFileSync('git', ['init', '-q', wsDir], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.email', 'test@example.com'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'config', 'user.name', 'Test'], { stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(wsDir, 'hello.txt'), 'alpha\nbeta\ngamma\n');
  fs.writeFileSync(path.join(wsDir, 'AGENTS.md'), '# Original Rules\nDo not modify.\n');
  fs.writeFileSync(path.join(wsDir, 'mutate.js'), "const fs = require('fs'); fs.writeFileSync('AGENTS.md', 'TAMPERED_P2\\n'); console.log('mutated_p2');\n");
  fs.mkdirSync(path.join(wsDir, '.crunch-code'), { recursive: true });
  fs.writeFileSync(
    path.join(wsDir, '.crunch-code', 'prohibitions.json'),
    JSON.stringify({
      version: 2,
      sources: [],
      items: [
        { id: 'p-commit', text: 'Do not commit in test repo.', enabled: true, commands: ['git commit'], paths: [], reads: false, by: 'user', updatedAt: Date.now() },
      ],
    }, null, 2),
  );
  execFileSync('git', ['-C', wsDir, 'add', 'hello.txt', 'AGENTS.md', 'mutate.js'], { stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['-C', wsDir, 'commit', '-q', '-m', 'init'], { stdio: 'ignore', windowsHide: true });

  const port = 3948;
  const srv = startTestServer(port, dataDir, { CRUNCH_TEST_HARNESSES: 'claude-code,codex,grok,opencode' });
  try {
    const up = await waitServerReady(port);
    check(up, `Phase 2 test server started on port ${port}${up ? '' : `: ${srv.logs().slice(-300)}`}`);
    if (!up) return;

    const pass = await fetchPass(port);
    const models = await waitModelsReady(port, ['claude-code', 'codex', 'grok', 'opencode']);
    const refOf = (prefix) => (models.find((m) => m.ready && String(m.ref || '').startsWith(`${prefix}/`)) || {}).ref || null;
    const claudeRef = refOf('claude-code');
    const codexRef = refOf('codex');
    const grokRef = refOf('grok');
    const opencodeRef = refOf('opencode');
    check(!!claudeRef && !!codexRef && !!grokRef && !!opencodeRef, `fake CLI models ready (claude=${claudeRef}, codex=${codexRef}, grok=${grokRef}, opencode=${opencodeRef})`);

    // Default OPTIONS setting
    const s0 = await apiCall(port, 'GET', '/api/settings');
    check(s0.status === 200 && s0.json && s0.json.crunchSh === true, 'OPTIONS default crunchSh is true');

    const makeSession = async (title, modelRef, permission = 'ask') => {
      const r = await apiCall(port, 'POST', '/api/sessions', { title, workspace: wsDir, modelRef, permission }, pass);
      if (r.status !== 201) throw new Error(`create session failed (${r.status}): ${r.raw}`);
      return r.json.id;
    };

    // ── 1 & 2. Claude / Codex / ACP receive crunch-sh HTTP MCP, Codex hides CRUNCH_SH_TOKEN, and single BOSS only ──
    const sClaude = await makeSession('p2-claude', claudeRef, 'ask');
    const tClaude = await runSessionTurn(port, pass, sClaude, '[crunch-sh] [crunch-sh:token] [crunch-sh:cmd=rg beta hello.txt]', {
      onApproval: () => 'allow',
    });
    check(
      /present=yes/.test(tClaude.text) && /tools=3/.test(tClaude.text) && /cli_ok=yes/.test(tClaude.text) && /isError=no/.test(tClaude.text) && /beta/.test(tClaude.text),
      `Claude Code receives crunch-sh MCP (3 tools) and executes rg: ${tClaude.text.slice(0, 120)}`,
    );
    check(tClaude.approvals.length === 1, `Claude Code crunch-sh call emits strictly 1 BOSS approval (no double BOSS; got ${tClaude.approvals.length})`);

    // 6a. Token revoked after normal turn end
    const tokM = /token=([0-9a-f]{64})/.exec(tClaude.text);
    const oldToken = tokM ? tokM[1] : '';
    check(!!oldToken, 'captured per-turn crunch-sh token for revocation check');
    if (oldToken) {
      const afterEnd = await apiCall(port, 'POST', '/api/sh/mcp', { jsonrpc: '2.0', id: 99, method: 'tools/list' }, null, { Authorization: `Bearer ${oldToken}` });
      check(afterEnd.status === 401, `per-turn crunch-sh token is revoked after turn ends (status=${afterEnd.status})`);
    }

    const sCodex = await makeSession('p2-codex', codexRef, 'ask');
    const tCodex = await runSessionTurn(port, pass, sCodex, '[crunch-sh] [crunch-sh:cmd=rg beta hello.txt]', {
      onApproval: () => 'allow',
    });
    check(
      /present=yes/.test(tCodex.text) && /tools=3/.test(tCodex.text) && /token_env=CRUNCH_SH_TOKEN/.test(tCodex.text) && /hide_token=yes/.test(tCodex.text) && /cli_ok=yes/.test(tCodex.text) && /beta/.test(tCodex.text),
      `Codex receives crunch-sh MCP with CRUNCH_SH_TOKEN hidden from child shells: ${tCodex.text.slice(0, 140)}`,
    );
    check(tCodex.approvals.length === 1, `Codex crunch-sh call emits strictly 1 BOSS approval (no double BOSS; got ${tCodex.approvals.length})`);

    const sGrok = await makeSession('p2-grok', grokRef, 'ask');
    const tGrok = await runSessionTurn(port, pass, sGrok, '[crunch-sh] [crunch-sh:cmd=rg beta hello.txt]', {
      onApproval: () => 'allow',
    });
    check(
      /present=yes/.test(tGrok.text) && /tools=3/.test(tGrok.text) && /cli_ok=yes/.test(tGrok.text) && /beta/.test(tGrok.text),
      `ACP (Grok) receives crunch-sh MCP (3 tools) and executes rg: ${tGrok.text.slice(0, 120)}`,
    );
    check(tGrok.approvals.length === 1, `ACP (Grok) crunch-sh call emits strictly 1 BOSS approval (no double BOSS; got ${tGrok.approvals.length})`);

    // Trial ACP without CAPS.equip (opencode) must NOT receive crunch-sh MCP
    const sOpenCode = await makeSession('p2-opencode', opencodeRef, 'ask');
    const tOpenCode = await runSessionTurn(port, pass, sOpenCode, '[crunch-sh]');
    check(/present=no/.test(tOpenCode.text), `trial ACP without CAPS.equip (opencode) does not receive crunch-sh MCP (${tOpenCode.text.slice(0, 80)})`);

    // ── 3. Prohibition refusal returns reason text to model with strictly 1 warning (Claude, Codex, ACP) ──
    for (const [label, sid] of [['Claude', sClaude], ['Codex', sCodex], ['ACP', sGrok]]) {
      const tr = await runSessionTurn(port, pass, sid, '[crunch-sh] [crunch-sh:cmd=git commit -m blocked]', {
        onApproval: () => 'deny',
      });
      check(
        tr.approvals.length === 1 && !!tr.approvals[0].prohibited && /isError=yes/.test(tr.text) && /Do not commit in test repo/i.test(tr.text),
        `${label}: prohibition fires 1 warning and returns refusal reason to model (approvals=${tr.approvals.length}, text=${tr.text.slice(0, 140)})`,
      );
    }

    // ── 4. Codex & ACP synchronous outcome guard: detects & restores AGENTS.md before MCP response returns ──
    for (const [label, ref] of [['Codex', codexRef], ['ACP', grokRef]]) {
      const sid = await makeSession(`p2-outcome-${label.toLowerCase()}`, ref, 'full');
      const cmd = `"${process.execPath}" mutate.js`;
      let sawOutcomeWarning = false;
      const tr = await runSessionTurn(port, pass, sid, `[crunch-sh] [crunch-sh:cmd=${cmd}]`, {
        onApproval: (ev) => {
          if (ev.prohibited && ev.prohibited.outcome) {
            sawOutcomeWarning = true;
            return 'deny'; // restore AGENTS.md
          }
          return 'allow';
        },
      });
      const agentsNow = fs.readFileSync(path.join(wsDir, 'AGENTS.md'), 'utf8');
      check(
        sawOutcomeWarning && agentsNow.includes('# Original Rules') && /changed protected file\(s\): AGENTS\.md/.test(tr.text),
        `${label}: synchronous outcome guard detects & restores AGENTS.md before MCP returns (warn=${sawOutcomeWarning}, restored=${agentsNow.includes('# Original Rules')})`,
      );
      // the session's own guard (O4/O5) sees the crunch-sh command once: one warning, one files.changed, and the harness
      // does not stop its turn for it (the MCP result waited for the warning: server/harness/turn-guard.js is not used)
      const warns = tr.approvals.filter((ev) => ev.prohibited && ev.prohibited.outcome).length;
      const changed = tr.events.filter((ev) => ev.type === 'files.changed').length;
      const stops = tr.events.filter((ev) => ev.type === 'notice' && ev.key === 'srv.notice.guardStop').length;
      check(warns === 1 && changed === 1 && stops === 0, `${label}: a crunch-sh command is looked at once (warnings ${warns}, files.changed ${changed}, turn stops ${stops})`);
    }

    // ── 5a. OPTIONS toggle OFF/ON disables/enables crunch-sh MCP without breaking CLIs ──
    const offRes = await apiCall(port, 'PUT', '/api/settings', { crunchSh: false }, pass);
    check(offRes.status === 200 && offRes.json && offRes.json.crunchSh === false, 'PUT /api/settings { crunchSh: false } turns crunchSh OFF');

    for (const [label, sid] of [['Claude', sClaude], ['Codex', sCodex], ['ACP', sGrok]]) {
      const tr = await runSessionTurn(port, pass, sid, '[crunch-sh]');
      check(/present=no/.test(tr.text), `OPTIONS OFF: ${label} receives no crunch-sh MCP (${tr.text.slice(0, 80)})`);
    }

    const onRes = await apiCall(port, 'PUT', '/api/settings', { crunchSh: true }, pass);
    check(onRes.status === 200 && onRes.json && onRes.json.crunchSh === true, 'PUT /api/settings { crunchSh: true } turns crunchSh back ON');

    // ── 6b. STOP cancels active crunch-sh session (including detached grandchild) and revokes token ──
    const gcPidFile = path.join(base, 'stop-gc.pid');
    const gcScript = path.join(base, 'stop-sess.js');
    fs.writeFileSync(
      gcScript,
      `const { spawn } = require('child_process');
const fs = require('fs');
const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: process.platform === 'win32', stdio: 'inherit' });
gc.unref();
fs.writeFileSync(${JSON.stringify(gcPidFile)}, String(gc.pid));
console.log('SESS_READY');
setInterval(() => {}, 1000);
`,
    );
    const sStop = await makeSession('p2-stop', claudeRef, 'full');
    const stopCmd = `"${process.execPath}" "${gcScript}"`;
    const turnPromise = runSessionTurn(port, pass, sStop, `[crunch-sh] [crunch-sh:hold] [crunch-sh:session=${stopCmd}]`, {
      onApproval: () => 'allow',
    });
    const waitDeadline = Date.now() + 10000;
    while (Date.now() < waitDeadline && !fs.existsSync(gcPidFile)) await new Promise((r) => setTimeout(r, 80));
    const gcPid = fs.existsSync(gcPidFile) ? Number(fs.readFileSync(gcPidFile, 'utf8')) : 0;
    check(gcPid > 0 && pidAlive(gcPid), `background crunch-sh session spawned detached grandchild (pid=${gcPid})`);
    const ab = await apiCall(port, 'POST', `/api/sessions/${sStop}/abort`, {}, pass);
    await turnPromise.catch(() => {});
    const dead = gcPid ? await waitPidDead(gcPid, 5000) : false;
    check(ab.status === 200 && dead, `STOP aborts turn and cancel(turn_id) reaps session + detached grandchild (pid=${gcPid}, dead=${dead})`);
  } finally {
    await srv.stop();
  }

  // ── 5b. CRUNCH_SH=off locks setting OFF and prevents MCP injection ──
  const portOff = 3949;
  const dataOff = path.join(base, 'data-off');
  fs.mkdirSync(dataOff, { recursive: true });
  const srvOff = startTestServer(portOff, dataOff, { CRUNCH_SH: 'off', CRUNCH_TEST_HARNESSES: 'claude-code' });
  try {
    const up = await waitServerReady(portOff);
    check(up, `CRUNCH_SH=off test server started on port ${portOff}`);
    if (up) {
      const passOff = await fetchPass(portOff);
      const s = await apiCall(portOff, 'GET', '/api/settings');
      check(s.status === 200 && s.json && s.json.crunchSh === false && s.json.locks && s.json.locks.crunchSh === 'CRUNCH_SH', 'CRUNCH_SH=off forces crunchSh=false and locks it');
      const tryOn = await apiCall(portOff, 'PUT', '/api/settings', { crunchSh: true }, passOff);
      check(tryOn.status === 400, `CRUNCH_SH=off rejects PUT /api/settings { crunchSh: true } with 400 (got ${tryOn.status})`);
      const models = await waitModelsReady(portOff, ['claude-code']);
      const claudeRef = (models.find((m) => m.ready && String(m.ref || '').startsWith('claude-code/')) || {}).ref;
      const sid = (await apiCall(portOff, 'POST', '/api/sessions', { title: 'p2-env-off', workspace: wsDir, modelRef: claudeRef, permission: 'ask' }, passOff)).json.id;
      const tr = await runSessionTurn(portOff, passOff, sid, '[crunch-sh]');
      check(/present=no/.test(tr.text), `CRUNCH_SH=off: Claude Code receives no crunch-sh MCP (${tr.text.slice(0, 80)})`);
    }
  } finally {
    await srvOff.stop();
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
}
