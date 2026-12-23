// Phase 1 slash commands checks: built-in / harness command filtering, /api/skills commands payload,
// Claude Code /compact & /review standalone routing, and Codex thread/compact/start & review/start RPCs.
// Uses only fake CLIs (scripts/fixtures/fake-claude.mjs, fake-codex.mjs); never calls a real model or API.
import { TEST_DATA_DIR } from './lib/test-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkDataDir, testPath } from './lib/test-paths.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.env.CRUNCH_CLAUDE_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-claude.mjs');
process.env.CRUNCH_CODEX_BIN = path.join(ROOT, 'scripts', 'fixtures', 'fake-codex.mjs');

await checkDataDir();

const { compactCommand, reviewCommand, slashCommands } = await import('../server/skills/command.js');
const { skillsRoute } = await import('../server/skills/api.js');
const claude = await import('../server/harness/claude.js');
const codex = await import('../server/harness/codex.js');

let pass = 0;
let fail = 0;
function check(ok, msg) {
  if (ok) {
    pass++;
    console.log(`  PASS  ${msg}`);
  } else {
    fail++;
    console.error(`  FAIL  ${msg}`);
  }
}

// ── 1. Command parsers & slashCommands() filtering ───────────────────────
check(compactCommand('/compact')?.focus === '' && compactCommand('/compact keep errors')?.focus === 'keep errors', 'compactCommand parses /compact with and without focus');
check(compactCommand([{ type: 'text', text: '/compact' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }]) === null, 'compactCommand ignores prompts with images');
check(reviewCommand('/review')?.target === '' && reviewCommand('/review main')?.target === 'main' && reviewCommand('/review check SQL')?.target === 'check SQL', 'reviewCommand parses /review with and without target');
check(reviewCommand('/review-other') === null && reviewCommand('please /review') === null, 'reviewCommand only matches leading /review');

const ccCmds = slashCommands({ provider: 'harness', harness: 'claude-code' });
check(
  ccCmds.map((c) => `${c.scope}:${c.name}`).join(',') === 'common:compact,common:rewind,common:btw,harness:review' && ccCmds[3].harnessLabel === 'Claude Code',
  `Claude Code menu lists common /compact, /rewind, /btw then harness /review (${ccCmds.map((c) => c.name).join(',')})`,
);

const cxCmds = slashCommands({ provider: 'harness', harness: 'codex' });
check(
  cxCmds.map((c) => `${c.scope}:${c.name}`).join(',') === 'common:compact,common:rewind,common:btw,harness:review' && cxCmds[0].descKey === 'skills.slash.cmd.compactCodex' && !cxCmds[0].hintKey && cxCmds[3].harnessLabel === 'Codex',
  `Codex menu lists common /compact (no focus hint), /rewind, /btw then harness /review (${cxCmds.map((c) => c.name).join(',')})`,
);

const oaiCmds = slashCommands({ provider: 'openai', harness: null });
check(oaiCmds.map((c) => c.name).join(',') === 'compact,rewind,btw', `OpenAI loop menu lists /compact, /rewind, /btw (${oaiCmds.map((c) => c.name).join(',')})`);

const agyCmds = slashCommands({ provider: 'harness', harness: 'antigravity' });
check(agyCmds.map((c) => c.name).join(',') === 'compact,rewind,btw', `Antigravity menu lists /compact, /rewind, /btw (${agyCmds.map((c) => c.name).join(',')})`);

const grokCmds = slashCommands({ provider: 'harness', harness: 'grok' });
const gemCmds = slashCommands({ provider: 'harness', harness: 'gemini' });
check(grokCmds.map((c) => c.name).join(',') === 'rewind,btw' && gemCmds.map((c) => c.name).join(',') === 'rewind,btw', 'Grok and Gemini menus list /rewind, /btw');

check(
  slashCommands({ kind: 'gm', provider: 'harness', harness: 'claude-code' }).map((c) => c.name).join(',') === 'btw' &&
    slashCommands({ kind: 'skill', provider: 'harness', harness: 'codex' }).length === 0 &&
    slashCommands({ kind: 'character', provider: 'openai' }).length === 0,
  'GM lists /btw only (hiding /compact, /rewind, /review); skill and character hide all commands',
);

// ── 2. GET /api/skills?session=<id> returns commands per session ─────────
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-slash-p1-'));
try {
  const gitRepo = path.join(tmpBase, 'repo');
  const plainDir = path.join(tmpBase, 'plain');
  fs.mkdirSync(gitRepo, { recursive: true });
  fs.mkdirSync(plainDir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: gitRepo, windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: gitRepo, windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: gitRepo, windowsHide: true });
  fs.writeFileSync(path.join(gitRepo, 'README.md'), '# test\n');
  execFileSync('git', ['add', 'README.md'], { cwd: gitRepo, windowsHide: true });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: gitRepo, windowsHide: true });
  execFileSync('git', ['branch', 'feature/auth'], { cwd: gitRepo, windowsHide: true });

  const mockSessions = new Map([
    ['s-claude', { id: 's-claude', kind: null, workspace: gitRepo, modelRef: 'claude-code/default' }],
    ['s-codex', { id: 's-codex', kind: null, workspace: gitRepo, modelRef: 'codex/fake-codex' }],
    ['s-gm', { id: 's-gm', kind: 'gm', workspace: gitRepo, modelRef: 'claude-code/default' }],
    ['s-skill', { id: 's-skill', kind: 'skill', workspace: gitRepo, modelRef: 'codex/fake-codex' }],
  ]);
  const mockStore = {
    get: (id) => mockSessions.get(id),
    settings: {
      defaultModel: 'openai/default',
      resolve: (ref) => {
        if (ref === 'claude-code/default') return { provider: 'harness', harness: 'claude-code' };
        if (ref === 'codex/fake-codex') return { provider: 'harness', harness: 'codex' };
        return { provider: 'openai', harness: null };
      },
    },
  };
  const askSkillsApi = async (sid) => {
    let body = null;
    const url = new URL(`http://localhost/api/skills?session=${sid}`);
    await skillsRoute({ headers: {} }, {}, url, '/api/skills', 'GET', {
      store: mockStore,
      harnesses: null,
      readJson: async () => ({}),
      sendJson: (_res, _code, data) => (body = data),
    });
    return body;
  };
  const rClaude = await askSkillsApi('s-claude');
  const rCodex = await askSkillsApi('s-codex');
  const rGm = await askSkillsApi('s-gm');
  const rSkill = await askSkillsApi('s-skill');
  check(rClaude.commands.map((c) => c.name).join(',') === 'compact,rewind,btw,review', 'GET /api/skills returns compact,rewind,btw,review for Claude Code session');
  check(rCodex.commands.map((c) => c.name).join(',') === 'compact,rewind,btw,review', 'GET /api/skills returns compact,rewind,btw,review for Codex session');
  check(rGm.commands.map((c) => c.name).join(',') === 'btw' && rSkill.commands.length === 0, 'GET /api/skills returns btw only for GM and empty commands for skill session');

  // ── 3. Codex resolveReviewTarget ──────────────────────────────────────
  const tUncomm = await codex.resolveReviewTarget('', { cwd: gitRepo });
  const tMain = await codex.resolveReviewTarget('main', { cwd: gitRepo });
  const tFeat = await codex.resolveReviewTarget('feature/auth', { cwd: gitRepo });
  const tCustom1 = await codex.resolveReviewTarget('security', { cwd: gitRepo });
  const tCustom2 = await codex.resolveReviewTarget('check error handling', { cwd: gitRepo });
  const tPlain = await codex.resolveReviewTarget('main', { cwd: plainDir });
  check(tUncomm.type === 'uncommittedChanges', `empty /review → uncommittedChanges (${JSON.stringify(tUncomm)})`);
  check(tMain.type === 'baseBranch' && tMain.branch === 'main', `existing branch main → baseBranch (${JSON.stringify(tMain)})`);
  check(tFeat.type === 'baseBranch' && tFeat.branch === 'feature/auth', `existing branch feature/auth → baseBranch (${JSON.stringify(tFeat)})`);
  check(tCustom1.type === 'custom' && tCustom1.instructions === 'security', `non-branch single word → custom (${JSON.stringify(tCustom1)})`);
  check(tCustom2.type === 'custom' && tCustom2.instructions === 'check error handling', `multi-word prompt → custom (${JSON.stringify(tCustom2)})`);
  check(tPlain.type === 'custom' && tPlain.instructions === 'main', `non-git folder falls back to custom (${JSON.stringify(tPlain)})`);

  // ── 4. Claude Code fake-CLI: /compact & /review standalone routing ────
  const runClaude = async (prompt, extra = {}) => {
    const events = [];
    let sid = null;
    await claude.runTurn({
      messages: [{ role: 'user', content: prompt }],
      emit: (ev) => events.push(ev),
      approve: async () => 'allow',
      workspace: gitRepo,
      model: 'default',
      notice: 'DO NOT PREPEND THIS NOTICE',
      carryHistory: () => '<earlier-conversation>DO NOT PREPEND</earlier-conversation>',
      onSession: (id) => (sid = id),
      ...extra,
    });
    return { events, sid };
  };

  const ccComp = await runClaude('/compact keep test results');
  const ccCrunches = ccComp.events.filter((e) => e.type === 'context' && e.crunch).map((e) => e.crunch);
  check(
    ccCrunches.some((c) => c.phase === 'done' && c.trigger === 'manual' && c.before === 52000 && c.after === 6100),
    `Claude Code /compact strips notice & carryHistory and triggers manual compaction (${JSON.stringify(ccCrunches)})`,
  );

  const ccRev0 = await runClaude('/review');
  const ccRev0Text = ccRev0.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    ccRev0Text.includes('Claude code-review: /code-review | reminder=no | carry=no'),
    `Claude Code /review sends /code-review without reminders (${ccRev0Text})`,
  );

  const ccRevArg = await runClaude('/review main --fix');
  const ccRevArgText = ccRevArg.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    ccRevArgText.includes('Claude code-review: /code-review main --fix | reminder=no | carry=no'),
    `Claude Code /review <args> sends /code-review <args> without reminders (${ccRevArgText})`,
  );

  // ── 5. Codex fake-CLI: thread/compact/start & review/start RPCs ───────
  const runCodex = async (prompt, extra = {}) => {
    const events = [];
    let tid = null;
    await codex.runTurn({
      messages: [{ role: 'user', content: prompt }],
      emit: (ev) => events.push(ev),
      approve: async () => 'allow',
      workspace: gitRepo,
      model: 'fake-codex',
      onSession: (id) => (tid = id),
      ...extra,
    });
    return { events, tid };
  };

  const cxNoThread = await runCodex('/compact');
  const cxNoneCrunches = cxNoThread.events.filter((e) => e.type === 'context' && e.crunch).map((e) => e.crunch);
  const cxNoneNotice = cxNoThread.events.find((e) => e.type === 'notice' && e.key === 'srv.notice.codexCompactNoThread');
  const cxNoneEnd = cxNoThread.events.find((e) => e.type === 'turn.end');
  check(
    cxNoneCrunches.some((c) => c.phase === 'none' && c.trigger === 'manual' && c.by === 'Codex') && !!cxNoneNotice && !!cxNoneEnd && !cxNoThread.tid,
    'Codex /compact without existing thread emits phase:none + notice and does not create an empty thread',
  );

  const cxSeed = await runCodex('hello codex');
  check(!!cxSeed.tid, `Codex normal turn establishes threadId (${cxSeed.tid})`);

  const cxComp = await runCodex('/compact', { resume: cxSeed.tid });
  const cxCompCrunches = cxComp.events.filter((e) => e.type === 'context' && e.crunch).map((e) => e.crunch);
  const cxFocusNotice0 = cxComp.events.find((e) => e.type === 'notice' && e.key === 'srv.notice.codexCompactNoFocus');
  check(
    cxCompCrunches.some((c) => c.phase === 'start' && c.trigger === 'manual' && c.by === 'Codex') &&
      cxCompCrunches.some((c) => c.phase === 'done' && c.trigger === 'manual' && c.by === 'Codex' && c.before === 64000) &&
      !cxFocusNotice0,
    `Codex /compact calls thread/compact/start and emits manual CRUNCH events (${JSON.stringify(cxCompCrunches)})`,
  );

  const cxCompFocus = await runCodex('/compact keep api changes', { resume: cxSeed.tid });
  const cxFocusNotice1 = cxCompFocus.events.find((e) => e.type === 'notice' && e.key === 'srv.notice.codexCompactNoFocus');
  const cxFocusDone = cxCompFocus.events.some((e) => e.type === 'context' && e.crunch && e.crunch.phase === 'done' && e.crunch.trigger === 'manual');
  check(!!cxFocusNotice1 && cxFocusDone, 'Codex /compact <focus> emits info notice about focus being ignored and still compacts');

  const cxRev0 = await runCodex('/review', { resume: cxSeed.tid });
  const cxRev0Text = cxRev0.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    cxRev0Text.includes('delivery=inline') && cxRev0Text.includes('"type":"uncommittedChanges"'),
    `Codex /review calls review/start with uncommittedChanges (${cxRev0Text})`,
  );

  const cxRevBr = await runCodex('/review main', { resume: cxSeed.tid });
  const cxRevBrText = cxRevBr.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    cxRevBrText.includes('"type":"baseBranch"') && cxRevBrText.includes('"branch":"main"'),
    `Codex /review main calls review/start with baseBranch (${cxRevBrText})`,
  );

  const cxRevCustom = await runCodex('/review check SQL injection', { resume: cxSeed.tid });
  const cxRevCustomText = cxRevCustom.events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
  check(
    cxRevCustomText.includes('"type":"custom"') && cxRevCustomText.includes('"instructions":"check SQL injection"'),
    `Codex /review <custom> calls review/start with custom instructions (${cxRevCustomText})`,
  );
} finally {
  fs.rmSync(tmpBase, { recursive: true, force: true });
  fs.rmSync(testPath(TEST_DATA_DIR), { recursive: true, force: true });
}

console.log(`\nslash-phase1-test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
