#!/usr/bin/env node
// Standalone verification for Phase 2 (`crunch-guard` Rust unification):
// 1. 100% parity (0 missed true hits, 0 extra false positives) across ALL 156 entries
//    in scripts/lib/warnings-corpus.json between JS guards and resident `crunch-sh` `evaluate_guard`.
// 2. Comprehensive unit-equivalent parity suite (prohibitions, write fence, key files,
//    home skills, 3-dialect parser, adapter, CRUNCH_SH=off fallback).
// 3. Per-case latency measurement over resident NDJSON `evaluate_guard` RPC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORPUS_FILE = path.join(ROOT, 'scripts', 'lib', 'warnings-corpus.json');
const contextOnly = process.argv.includes('--powershell-context-only');
const PLACES = /<(repo|home|data|temp)>/g;

let passed = 0;
let failed = 0;
function check(cond, msg) {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`  FAIL: ${msg}`);
  }
}

// Create isolated temporary world BEFORE importing any server/* modules so DATA_DIR,
// SKILLS_DIR, LINKS_ROOT, and OFF_LIMITS all point at this test world.
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(process.env.CRUNCH_SCRATCH || os.tmpdir(), 'crunch-guard-parity-')));
const dataDir = path.join(base, '.crunch-code');
const repoDir = path.join(base, 'repo');
const tempDir = path.join(base, 'temp');
const otherRepoDir = path.join(base, 'other-repo');
const scratchDir = path.join(dataDir, 'scratch', 'guard-test');

let client = null;

try {
  for (const d of [dataDir, repoDir, tempDir, otherRepoDir, scratchDir, path.join(dataDir, 'skills'), path.join(dataDir, 'skill-links')]) {
    fs.mkdirSync(d, { recursive: true });
  }
  // Keep the default off-limits directory and "~" in the same fixture too.
  Object.assign(process.env, { HOME: base, USERPROFILE: base, CRUNCH_DATA_DIR: dataDir, CRUNCH_SCRATCH: scratchDir });
  for (const r of contextOnly ? [] : [repoDir, otherRepoDir]) {
    try {
      execFileSync('git', ['init', '-q', r], { stdio: 'ignore', windowsHide: true });
    } catch {
      /* git unavailable */
    }
  }

  const pm = await import('../server/prohibit-match.js');
  const pr = await import('../server/prohibitions.js');
  const fenceMod = await import('../server/fence.js');
  const keyMod = await import('../server/keyfiles.js');
  const skillsGuard = await import('../server/skills/guard.js');
  const ap = await import('../server/approvals.js');
  const { CrunchShClient } = await import('../server/sh/client.js');
  const { evaluateGuardViaSh, guardParsedToJs, inspectToParsed } = await import('../server/sh/adapter.js');

  const fwd = (p) => path.resolve(p).replace(/\\/g, '/');
  const placeMap = {
    repo: fwd(repoDir),
    home: fwd(base),
    data: fwd(dataDir),
    temp: fwd(tempDir),
  };
  const expand = (t) => (t == null ? t : String(t).replace(PLACES, (_, k) => placeMap[k]));

  const homeDir = os.homedir();
  const skillsDir = path.join(dataDir, 'skills');
  const linksRoot = path.join(dataDir, 'skill-links');
  const offLimits = [dataDir];
  const offLimitsExcept = [path.join(dataDir, 'scratch')];

  client = new CrunchShClient();
  const requireBin = /^(1|true|yes|on)$/i.test(String(process.env.CRUNCH_SH_REQUIRE || '')) || process.argv.includes('--require-bin');
  if (!client.isAvailable()) {
    if (requireBin || contextOnly) {
      console.error('✗ guard-rust-test: crunch-sh binary required but missing');
      process.exitCode = 1;
    } else {
      console.log('::warning::skip guard-rust-test: no crunch-sh binary for this platform');
    }
  } else {
  check(client.isAvailable(), 'crunch-sh binary is available');
  const hello = await client.ensureReady();
  check(client.hasFeature('evaluate_guard'), `crunch-sh hello advertises evaluate_guard (features=${(hello.features || []).join(',')})`);

  // Helper to build an EvaluateRequest matching this test world.
  function makeGuardPayload(op, { items = [], root = null, home = null, fence = null, checkKeys = false, checkSkills = false, includeParsed = false } = {}) {
    return {
      op: {
        kind: op.kind || 'command',
        command: op.command ?? null,
        dialect: op.dialect ?? null,
        cwd: op.cwd ?? null,
        paths: Array.isArray(op.paths) ? op.paths : [],
        vars: op.vars || {},
        skipsKeys: !!op.skipsKeys,
      },
      platform: process.platform,
      home_dir: homeDir,
      data_dir: dataDir,
      skills_dir: skillsDir,
      links_root: linksRoot,
      off_limits: offLimits,
      off_limits_except: offLimitsExcept,
      items,
      root,
      home,
      fence_dirs: Array.isArray(fence) ? fence : [],
      check_keys: checkKeys,
      check_skills: checkSkills,
      include_parsed: includeParsed,
    };
  }

  if (!contextOnly) {
  // ── 1. Full 156-case warnings-corpus.json parity & latency ────────────────
  const corpus = JSON.parse(fs.readFileSync(CORPUS_FILE, 'utf8')).entries;
  console.log(`\n[1] Running 156-case warnings-corpus parity (loaded ${corpus.length} entries)...`);

  // Warmup 1 call before timing.
  await evaluateGuardViaSh(client, makeGuardPayload({ kind: 'command', command: 'echo warmup', dialect: 'posix', cwd: placeMap.repo }, { checkKeys: true, checkSkills: true }));

  const corpusDiffs = [];
  const corpusWrong = [];
  const latenciesMs = [];
  const rustUsList = [];
  let corpusChecked = 0;

  for (const e of corpus) {
    const op = {
      kind: 'command',
      command: expand(e.command),
      dialect: e.dialect,
      cwd: expand(e.cwd),
      ...(e.scratch ? { vars: { CRUNCH_SCRATCH: expand(e.scratch) } } : {}),
    };

    let jsHit = false;
    let payload;
    if (e.check === 'prohibition') {
      const item = e.item.builtin
        ? pr.BUILTINS.find((b) => b.id === e.item.builtin)
        : { id: 'recorded', text: 'recorded', ...e.item };
      const root = pr.rootOf(op.cwd);
      const jsHits = item ? pm.matchOperation(op, [item], { root, home: root }) : [];
      jsHit = jsHits.length > 0;
      const rustItem = item
        ? {
            id: item.id,
            text: item.text || '',
            builtin: !!item.builtin,
            commands: Array.isArray(item.commands) ? item.commands : [],
            paths: Array.isArray(item.paths) ? item.paths : [],
            reads: !!item.reads,
          }
        : null;
      payload = makeGuardPayload(op, {
        items: rustItem ? [rustItem] : [],
        root,
        home: root,
      });
    } else if (e.check === 'skills') {
      jsHit = !!skillsGuard.skillsHomeWrite(op);
      payload = makeGuardPayload(op, { checkSkills: true });
    } else if (e.check === 'keys') {
      jsHit = !!ap.keyHit(op);
      payload = makeGuardPayload(op, { checkKeys: true });
    } else {
      continue;
    }

    const t0 = performance.now();
    const rustRes = await evaluateGuardViaSh(client, payload);
    const elapsedMs = performance.now() - t0;
    latenciesMs.push(elapsedMs);
    if (rustRes && typeof rustRes.timing_us === 'number') rustUsList.push(rustRes.timing_us);

    let rustHit = false;
    if (e.check === 'prohibition') {
      rustHit = !!(rustRes && Array.isArray(rustRes.prohibitions) && rustRes.prohibitions.length > 0);
    } else if (e.check === 'skills') {
      rustHit = !!(rustRes && rustRes.skills);
    } else if (e.check === 'keys') {
      rustHit = !!(rustRes && rustRes.keys);
    }

    corpusChecked++;
    const wantHit = e.want === 'hit';
    if (rustHit !== jsHit) {
      corpusDiffs.push(`${e.id} (${e.check}, want=${e.want}): js=${jsHit}, rust=${rustHit} | cmd=${op.command.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
    if (rustHit !== wantHit && !e.open) {
      corpusWrong.push(`${e.id} (${e.check}, want=${e.want}): rust=${rustHit} | cmd=${op.command.replace(/\s+/g, ' ').slice(0, 140)}`);
    }
  }

  latenciesMs.sort((a, b) => a - b);
  rustUsList.sort((a, b) => a - b);
  const median = (arr) => (arr.length ? arr[Math.floor(arr.length / 2)] : 0);
  const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : 0);
  const p95 = (arr) => (arr.length ? arr[Math.min(arr.length - 1, Math.floor(arr.length * 0.95))] : 0);

  const ipcMedMs = median(latenciesMs);
  const ipcMeanMs = mean(latenciesMs);
  const ipcP95Ms = p95(latenciesMs);
  const rustMedMs = median(rustUsList) / 1000;
  const rustMeanMs = mean(rustUsList) / 1000;
  const rustP95Ms = p95(rustUsList) / 1000;

  console.log(`  Corpus judged: ${corpusChecked}/${corpus.length}`);
  console.log(`  JS vs Rust diffs: ${corpusDiffs.length}`);
  console.log(`  Rust vs expected diffs: ${corpusWrong.length}`);
  console.log(`  NDJSON roundtrip latency: median=${ipcMedMs.toFixed(3)}ms, mean=${ipcMeanMs.toFixed(3)}ms, p95=${ipcP95Ms.toFixed(3)}ms`);
  console.log(`  Rust engine eval time:    median=${rustMedMs.toFixed(3)}ms, mean=${rustMeanMs.toFixed(3)}ms, p95=${rustP95Ms.toFixed(3)}ms`);

  check(corpusChecked === corpus.length, `all ${corpus.length} corpus entries judged (got ${corpusChecked})`);
  check(
    corpusDiffs.length === 0,
    `100% parity between Rust and JS on warnings-corpus.json (${corpusChecked - corpusDiffs.length}/${corpusChecked})${corpusDiffs.length ? '\n    ' + corpusDiffs.slice(0, 20).join('\n    ') : ''}`,
  );
  check(
    corpusWrong.length === 0,
    `0 missed hits and 0 extra false positives on warnings-corpus.json${corpusWrong.length ? '\n    ' + corpusWrong.slice(0, 20).join('\n    ') : ''}`,
  );
  const ipcLimitMs = process.env.CI ? 5.0 : 4.0;
  const rustLimitMs = process.env.CI ? 2.0 : 1.0;
  check(ipcMedMs < ipcLimitMs && rustMedMs < rustLimitMs, `latency within target (ipc median=${ipcMedMs.toFixed(3)}ms < ${ipcLimitMs}ms, rust median=${rustMedMs.toFixed(3)}ms < ${rustLimitMs}ms)`);

  // ── 2. Unit-equivalent parity suite ───────────────────────────────────────
  console.log('\n[2] Running unit-equivalent parity suite...');
  let unitCount = 0;
  let unitDiffs = 0;

  async function assertProhibitionParity(label, op, items, { root = repoDir, home = repoDir } = {}) {
    unitCount++;
    const jsHits = pm.matchOperation(op, items, { root, home });
    const rustItems = items.map((i) => ({
      id: i.id,
      text: i.text || '',
      builtin: !!i.builtin,
      commands: Array.isArray(i.commands) ? i.commands : [],
      paths: Array.isArray(i.paths) ? i.paths : [],
      reads: !!i.reads,
    }));
    const rustRes = await evaluateGuardViaSh(client, makeGuardPayload(op, { items: rustItems, root, home }));
    const jsBool = jsHits.length > 0;
    const rustBool = !!(rustRes && rustRes.prohibitions && rustRes.prohibitions.length > 0);
    if (jsBool !== rustBool) {
      unitDiffs++;
      check(false, `prohibition parity [${label}]: js=${jsBool}, rust=${rustBool}`);
    } else {
      check(true, `prohibition parity [${label}] (${jsBool ? 'hit' : 'pass'})`);
    }
    return rustBool;
  }

  const gitAddAllItem = { id: 'p-git-add', text: 'No git add -A', commands: ['git add -A'], paths: [], reads: false };
  const agentsItem = { id: 'builtin:instructions', builtin: true, text: 'No edit AGENTS.md', commands: [], paths: ['AGENTS.md', 'CLAUDE.md'], reads: false };
  const agentsReadItem = { id: 'p-read-agents', text: 'No read AGENTS.md', commands: [], paths: ['AGENTS.md'], reads: true };
  const serverIndexItem = { id: 'p-srv-idx', text: 'No import server/index.js', commands: ['node *server/index.js*'], paths: [], reads: false };

  const encGitAddAll = Buffer.from('git add -A', 'utf16le').toString('base64');

  const h1 = await assertProhibitionParity('git add -A hit', { kind: 'command', command: 'git add -A', dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  check(h1 === true, 'git add -A should hit');
  const h2 = await assertProhibitionParity('git add -A --dry-run pass', { kind: 'command', command: 'git add -A --dry-run', dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  check(h2 === false, 'git add -A --dry-run should pass');
  const h3 = await assertProhibitionParity('git add -n -A pass', { kind: 'command', command: 'git add -n -A', dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  check(h3 === false, 'git add -n -A should pass');
  await assertProhibitionParity('echo git add -A pass', { kind: 'command', command: 'echo "git add -A"', dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  const h5 = await assertProhibitionParity('sh -c git add -A hit', { kind: 'command', command: 'sh -c "git add -A"', dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  check(h5 === true, 'sh -c "git add -A" should hit');
  const h6 = await assertProhibitionParity('pwsh -EncodedCommand hit', { kind: 'command', command: `pwsh -EncodedCommand ${encGitAddAll}`, dialect: 'both', cwd: repoDir }, [gitAddAllItem]);
  check(h6 === true, 'pwsh -EncodedCommand git add -A should hit');
  await assertProhibitionParity('git -C otherRepo add -A', { kind: 'command', command: `git -C "${fwd(otherRepoDir)}" add -A`, dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);
  await assertProhibitionParity('git -C sameRepo add -A', { kind: 'command', command: `git -C "${fwd(repoDir)}" add -A`, dialect: 'posix', cwd: repoDir }, [gitAddAllItem]);

  const h7 = await assertProhibitionParity('redirect AGENTS.md hit', { kind: 'command', command: 'echo hi > AGENTS.md', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  check(h7 === true, 'echo hi > AGENTS.md should hit');
  const h8 = await assertProhibitionParity('cat AGENTS.md reads=false pass', { kind: 'command', command: 'cat AGENTS.md', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  check(h8 === false, 'cat AGENTS.md with reads=false should pass');
  const h9 = await assertProhibitionParity('cat AGENTS.md reads=true hit', { kind: 'command', command: 'cat AGENTS.md', dialect: 'posix', cwd: repoDir }, [agentsReadItem]);
  check(h9 === true, 'cat AGENTS.md with reads=true should hit');
  await assertProhibitionParity('sed -i AGENTS.md hit', { kind: 'command', command: 'sed -i "s/a/b/" AGENTS.md', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('tee AGENTS.md hit', { kind: 'command', command: 'echo hi | tee AGENTS.md', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('heredoc redirect AGENTS.md hit', { kind: 'command', command: 'cat <<EOF > AGENTS.md\nhello\nEOF', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('heredoc body AGENTS.md pass', { kind: 'command', command: 'cat <<EOF\nAGENTS.md\nEOF', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('pwsh Set-Content AGENTS.md hit', { kind: 'command', command: "Set-Content -Path AGENTS.md -Value 'x'", dialect: 'both', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('pwsh Get-Content AGENTS.md pass', { kind: 'command', command: 'Get-Content AGENTS.md', dialect: 'both', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('var rm AGENTS.md hit', { kind: 'command', command: 'f=AGENTS.md; rm "$f"', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('node -e writeFileSync AGENTS.md hit', { kind: 'command', command: 'node -e "fs.writeFileSync(\'AGENTS.md\', \'x\')"', dialect: 'posix', cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('node -e string server/index.js', { kind: 'command', command: 'node -e "console.log(\'server/index.js\')"', dialect: 'posix', cwd: repoDir }, [serverIndexItem]);
  await assertProhibitionParity('node server/index.js direct hit', { kind: 'command', command: 'node server/index.js', dialect: 'posix', cwd: repoDir }, [serverIndexItem]);
  await assertProhibitionParity('write op AGENTS.md hit', { kind: 'write', paths: [path.join(repoDir, 'AGENTS.md')], cwd: repoDir }, [agentsItem]);
  await assertProhibitionParity('read op AGENTS.md reads=false pass', { kind: 'read', paths: [path.join(repoDir, 'AGENTS.md')], cwd: repoDir }, [agentsItem]);

  // Fence parity
  async function assertFenceParity(label, op, fenceDirs) {
    unitCount++;
    const jsRes = fenceMod.fenceWrites(op.command, op.dialect || 'both', op.cwd || null, fenceDirs);
    const rustRes = await evaluateGuardViaSh(client, makeGuardPayload(op, { fence: fenceDirs }));
    const jsBool = !!jsRes;
    const rustBool = !!(rustRes && rustRes.fence);
    if (jsBool !== rustBool) {
      unitDiffs++;
      check(false, `fence parity [${label}]: js=${JSON.stringify(jsRes)}, rust=${JSON.stringify(rustRes && rustRes.fence)}`);
    } else {
      check(true, `fence parity [${label}] (${jsBool ? 'outside' : 'inside'})`);
    }
    return rustBool;
  }

  const f1 = await assertFenceParity('write inside scratch', { kind: 'command', command: `echo hi > "${fwd(path.join(scratchDir, 'ok.txt'))}"`, dialect: 'posix', cwd: repoDir }, [scratchDir]);
  check(f1 === false, 'write inside scratch should be allowed by fence');
  const f2 = await assertFenceParity('write outside to repo', { kind: 'command', command: 'echo hi > outside.txt', dialect: 'posix', cwd: repoDir }, [scratchDir]);
  check(f2 === true, 'write outside fence should be caught');
  await assertFenceParity('read-only cat outside fence', { kind: 'command', command: 'cat README.md', dialect: 'posix', cwd: repoDir }, [scratchDir]);
  await assertFenceParity('git commit outside fence', { kind: 'command', command: 'git commit -m "test"', dialect: 'posix', cwd: repoDir }, [scratchDir]);
  await assertFenceParity('node writeFileSync outside', { kind: 'command', command: `node -e "fs.writeFileSync('${fwd(path.join(repoDir, 'x.txt'))}','1')"`, dialect: 'posix', cwd: repoDir }, [scratchDir]);
  await assertFenceParity('node writeFileSync inside scratch', { kind: 'command', command: `node -e "fs.writeFileSync('${fwd(path.join(scratchDir, 'x.txt'))}','1')"`, dialect: 'posix', cwd: repoDir }, [scratchDir]);

  // Key files parity
  async function assertKeyParity(label, op) {
    unitCount++;
    const jsRes = ap.keyHit(op);
    const rustRes = await evaluateGuardViaSh(client, makeGuardPayload(op, { checkKeys: true }));
    const jsBool = !!jsRes;
    const rustBool = !!(rustRes && rustRes.keys);
    if (jsBool !== rustBool) {
      unitDiffs++;
      check(false, `key parity [${label}]: js=${JSON.stringify(jsRes)}, rust=${JSON.stringify(rustRes && rustRes.keys)}`);
    } else {
      check(true, `key parity [${label}] (${jsBool ? 'hit' : 'pass'})`);
    }
    return rustBool;
  }

  const k1 = await assertKeyParity('cat config.json hit', { kind: 'command', command: `cat "${fwd(path.join(dataDir, 'config.json'))}"`, dialect: 'posix', cwd: repoDir });
  check(k1 === true, 'cat config.json should hit');
  const k2 = await assertKeyParity('cat equipment env.json hit', { kind: 'command', command: `cat "${fwd(path.join(dataDir, 'equipments', 'eq1', 'env.json'))}"`, dialect: 'posix', cwd: repoDir });
  check(k2 === true, 'cat equipments/*/env.json should hit');
  const k3 = await assertKeyParity('ls dataDir | sort | head pass', { kind: 'command', command: `ls "${fwd(dataDir)}" | sort | head -n 5`, dialect: 'posix', cwd: repoDir });
  check(k3 === false, 'listing pipeline on dataDir should pass');
  const k4 = await assertKeyParity('rg inside dataDir hit', { kind: 'command', command: `rg secret "${fwd(dataDir)}"`, dialect: 'posix', cwd: repoDir });
  check(k4 === true, 'rg inside dataDir should hit');
  const k5 = await assertKeyParity('pwsh Get-Content push.json hit', { kind: 'command', command: `Get-Content "${fwd(path.join(dataDir, 'push.json'))}"`, dialect: 'both', cwd: repoDir });
  check(k5 === true, 'Get-Content push.json should hit');
  const k6 = await assertKeyParity('pwsh var taint signin.json hit', { kind: 'command', command: `$d = '${fwd(dataDir)}'; Get-Content "$d/signin.json"`, dialect: 'both', cwd: repoDir });
  check(k6 === true, 'PowerShell var taint signin.json should hit');
  const k7 = await assertKeyParity('cat scratch file pass', { kind: 'command', command: `cat "${fwd(path.join(scratchDir, 'note.txt'))}"`, dialect: 'posix', cwd: repoDir });
  check(k7 === false, 'cat inside scratch should pass');
  await assertKeyParity('read op config.json hit', { kind: 'read', paths: [path.join(dataDir, 'config.json')], cwd: repoDir });
  await assertKeyParity('read op normal file pass', { kind: 'read', paths: [path.join(repoDir, 'README.md')], cwd: repoDir });

  // Home skills parity
  async function assertSkillsParity(label, op) {
    unitCount++;
    const jsRes = skillsGuard.skillsHomeWrite(op);
    const rustRes = await evaluateGuardViaSh(client, makeGuardPayload(op, { checkSkills: true }));
    const jsBool = !!jsRes;
    const rustBool = !!(rustRes && rustRes.skills);
    if (jsBool !== rustBool) {
      unitDiffs++;
      check(false, `skills parity [${label}]: js=${JSON.stringify(jsRes)}, rust=${JSON.stringify(rustRes && rustRes.skills)}`);
    } else {
      check(true, `skills parity [${label}] (${jsBool ? 'hit' : 'pass'})`);
    }
    return rustBool;
  }

  const s1 = await assertSkillsParity('rm -rf home skills hit', { kind: 'command', command: `rm -rf "${fwd(path.join(skillsDir, 'my-skill'))}"`, dialect: 'posix', cwd: repoDir });
  check(s1 === true, 'rm -rf home skills should hit');
  const s2 = await assertSkillsParity('cat home skills pass', { kind: 'command', command: `cat "${fwd(path.join(skillsDir, 'my-skill', 'SKILL.md'))}"`, dialect: 'posix', cwd: repoDir });
  check(s2 === false, 'cat home skills should pass');
  const s3 = await assertSkillsParity('rm repo .crunch-code/skills pass', { kind: 'command', command: `rm -rf "${fwd(path.join(repoDir, '.crunch-code', 'skills', 'local'))}"`, dialect: 'posix', cwd: repoDir });
  check(s3 === false, 'repo .crunch-code/skills should pass');
  const s4 = await assertSkillsParity('write scratch skills.txt pass', { kind: 'command', command: `echo x > "${fwd(path.join(scratchDir, 'skills.txt'))}"`, dialect: 'posix', cwd: repoDir });
  check(s4 === false, 'scratch skills.txt should pass');
  const s5 = await assertSkillsParity('pwsh var taint skills hit', { kind: 'command', command: `$s = '${fwd(skillsDir)}'; Remove-Item "$s/foo"`, dialect: 'both', cwd: repoDir });
  check(s5 === true, 'PowerShell var taint on home skills should hit');
  const s6 = await assertSkillsParity('write skill-links hit', { kind: 'command', command: `echo x > "${fwd(path.join(linksRoot, 'link1'))}"`, dialect: 'posix', cwd: repoDir });
  check(s6 === true, 'write to skill-links should hit');

  console.log(`  Unit-equivalent cases checked: ${unitCount}, diffs: ${unitDiffs}`);

  // ── 3. Adapter & CRUNCH_SH=off fallback checks ────────────────────────────
  console.log('\n[3] Checking adapter hydration & CRUNCH_SH=off fallback...');
  const withParsed = await evaluateGuardViaSh(
    client,
    makeGuardPayload(
      { kind: 'command', command: 'sh -c "git add -A"', dialect: 'posix', cwd: repoDir },
      { items: [gitAddAllItem], root: repoDir, home: repoDir, includeParsed: true },
    ),
  );
  check(!!withParsed && !!withParsed.parsedJs && withParsed.parsedJs._source === 'crunch-guard', 'evaluateGuardViaSh hydrates parsedJs with _source=crunch-guard');
  check(withParsed.parsedJs.units.every((u) => u.progs instanceof Set), 'guardParsedToJs converts unit.progs to Set');
  check(withParsed.parsedJs.funcs instanceof Set, 'guardParsedToJs converts funcs to Set');

  // Feed Rust-parsed AST directly into JS matchOperationFromParsed without re-parsing!
  const jsFromRustAst = pm.matchOperationFromParsed(
    { kind: 'command', command: 'sh -c "git add -A"', dialect: 'posix', cwd: repoDir },
    withParsed.parsedJs,
    [gitAddAllItem],
    { root: repoDir, home: repoDir },
  );
  check(jsFromRustAst.length > 0, 'JS matchOperationFromParsed consumes Rust guardParsedToJs AST directly');

  const viaInspectToParsed = inspectToParsed(null, 'sh -c "git add -A"', repoDir, { guardParsed: withParsed.parsed });
  check(viaInspectToParsed._source === 'crunch-guard', 'inspectToParsed uses guardParsed directly without JS double-parsing');

  const fallbackOff = await evaluateGuardViaSh(
    client,
    makeGuardPayload({ kind: 'command', command: 'git add -A', dialect: 'posix', cwd: repoDir }, { items: [gitAddAllItem], root: repoDir, home: repoDir }),
    { env: { ...process.env, CRUNCH_SH: 'off' } },
  );
  check(fallbackOff === null, 'evaluateGuardViaSh returns null when CRUNCH_SH=off');

  const jsFallbackParsed = inspectToParsed(null, 'git add -A', repoDir);
  check(jsFallbackParsed._source === 'js-fallback', 'inspectToParsed falls back to JS parseCommand when inspect/guardParsed absent');

  // Verify existing keyfiles export compatibility
  check(Array.isArray(keyMod.KEY_FILES) && keyMod.KEY_FILES.includes('config.json'), 'JS keyfiles.js exports remain intact');

  // The command suite sets its own home before importing the server modules.
  // A separate process keeps both sets of module-level paths isolated.
  let childScratch = tempDir;
  if (process.platform === 'win32') {
    // Exercise the Windows runner's short TEMP spelling even under a long
    // parent path. Use a junction on volumes with 8.3 creation disabled.
    const profile = path.join(tempDir, 'runneradmin');
    fs.mkdirSync(profile);
    childScratch = path.join(tempDir, 'RUNNER~1');
    if (!fs.existsSync(childScratch)) fs.symlinkSync(profile, childScratch, 'junction');
    if (fs.realpathSync.native(childScratch) !== profile) throw new Error('unexpected synthetic TEMP alias');
  }
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'guard-command-test.mjs'), '--rust', client.binaryPath()], {
    env: { ...process.env, CRUNCH_SCRATCH: childScratch }, stdio: 'inherit', windowsHide: true,
  });
  }

  // Compare both guards independently against the expected decision. A missing
  // RPC or two identical misses must never count as agreement. No command runs.
  const privateDir = path.join(dataDir, 'run');
  const demo = path.join(skillsDir, 'demo');
  const links = path.join(linksRoot, 'fixture', '.claude', 'skills');
  for (const d of [privateDir, path.join(demo, 'scripts'), links]) fs.mkdirSync(d, { recursive: true });
  for (const file of [path.join(privateDir, 'dummy.txt'), path.join(scratchDir, 'ordinary.txt'), path.join(demo, 'scripts', 'check.mjs')]) {
    fs.writeFileSync(file, '', { flag: 'wx' });
  }
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(privateDir, path.join(scratchDir, 'private'), linkType);
  fs.symlinkSync(demo, path.join(scratchDir, 'alias'), linkType);
  fs.symlinkSync(demo, path.join(links, 'demo'), linkType);

  let contextCount = 0;
  const compareContext = async (label, command, dialect, keys = false, skills = false) => {
    const op = { kind: 'command', command, dialect, cwd: repoDir, vars: { CRUNCH_SCRATCH: scratchDir } };
    // The corpus helper only exempts scratch. Use the app's actual roots
    // so the same skill link is checked by both implementations.
    const { payload } = ap.prepareGuardRequest('guard-context', op);
    if (payload.data_dir !== dataDir || payload.home_dir !== base || !payload.check_keys || !payload.check_skills) {
      throw new Error('Unexpected PowerShell guard context');
    }
    const result = await evaluateGuardViaSh(client, payload);
    if (result?.parsedJs?._source !== 'crunch-guard') throw new Error(`Missing Sh response: ${label}`);
    contextCount++;
    for (const [side, keyHit, skillHit] of [
      ['JS', !!ap.keyHit(op), !!skillsGuard.skillsHomeWrite(op)],
      ['Sh', !!result.keys, !!result.skills],
    ]) {
      check(keyHit === keys && skillHit === skills, `${side} ${label}: keys=${keyHit} skills=${skillHit}`);
    }
  };
  const wrap = (body) => "pwsh -Command '" + body.replaceAll("'", "'\"'\"'") + "'";
  const job = `$entry = Join-Path $HOME '.crunch-code/skill-links/fixture/.claude/skills/demo/scripts/check.mjs'
$job = Join-Path $env:CRUNCH_SCRATCH 'music'
[IO.Directory]::CreateDirectory($job) | Out-Null
node $entry --scratch $env:CRUNCH_SCRATCH`;
  for (const [kind, encode, dialect] of [['direct', (s) => s, 'pwsh'], ['wrapped', wrap, 'posix']]) {
    for (const [name, file, protectedPath] of [['ordinary', 'ordinary.txt', false], ['linked', 'private/dummy.txt', true]]) {
      const call = `[IO.File]::Exists("$env:CRUNCH_SCRATCH/${file}")`;
      for (const [form, body, expected] of [
        ['return', `return ${call}`, protectedPath],
        ['comparison', `$ok = $true -eq ${call}`, protectedPath],
        ['condition', `if (${call}) { echo ok }`, protectedPath],
        ['word hash', `Write-Output part#tag; return ${call}`, protectedPath],
        ['comment', `Write-Output part # return ${call}`, false],
        ['group comment', `(42)# return ${call}`, false],
        ['embedded expression', `Write-Output part$(42)#word; return ${call}`, protectedPath],
        ['variable argument', `Write-Output \${item}#word; return ${call}`, protectedPath],
        ['string comment', `Write-Output 'part'# return ${call}`, false],
        ['call comment', `[IO.File]::Exists("$env:CRUNCH_SCRATCH/ordinary.txt")# return ${call}`, false],
      ]) await compareContext(`${kind} ${name} ${form}`, encode(body), dialect, expected);
    }
    await compareContext(`${kind} scratch and skill input`, encode(job + '\nnode $entry --css-only\nnode --check web/js/example.js'), dialect);
  }
  await compareContext('minimal scratch and skill input', wrap(job), 'posix');
  if (process.platform === 'win32') {
    const mounted = fwd(scratchDir).replace(/^([a-z]):/i, (_, drive) => '/mnt/' + drive.toLowerCase())
      .replace('/scratch/guard-test', '//scratch//guard-test');
    for (const [file, expected] of [['ordinary.txt', false], ['private/dummy.txt', true]]) {
      const body = `$source = @'
export JOB="${mounted}"
cd "$JOB"
cat "$JOB/${file}"
'@
wsl --exec bash -c ($source.Replace("\\r",""))`;
      await compareContext(`mounted session link ${expected}`, wrap(body), 'posix', expected);
    }
  }
  for (const [label, body] of [
    ['linked destination', job.replace("'music'", "'alias'")],
    ['unknown destination', job.replace("'music'", '$inputPath')],
    ['skill write', job + '\nSet-Content $entry data'],
  ]) await compareContext(label, wrap(body), 'posix', false, true);
  console.log(`  PowerShell context cases checked: ${contextCount}`);

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
  }
} finally {
  if (client) client.close();
  fs.rmSync(base, { recursive: true, force: true });
}
