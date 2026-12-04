// The permission modes made smoother (2026-12-04):
//   - a skill session's fence covers commands too (server/fence.js fenceWrites, approvals.js fenceRefusal): the forms
//     that write outside its folder are refused in every mode, other commands go as the mode says
//   - EDIT lets a command through when it only reads (approvals.js readsOnlyCommand); ASK still asks; the forms that
//     write or run, a redirection into a file, a line with another program, high risk and the data folder still ask
// (a skill session starting in FULL, through the server: scripts/lib/skills-checks.mjs)
// Nothing real runs: the commands are only read. Every folder is a temporary one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
const fwd = (p) => p.replace(/\\/g, '/');

export async function permUnitChecks({ check, sleep }) {
  const { fenceWrites } = await import('../../server/fence.js');
  const tools = await import('../../server/tools.js');
  const ap = await import('../../server/approvals.js');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-perm-'));
  const ws = path.join(base, 'repo');
  const sc = path.join(base, 'scratch', 'abc');
  const d = path.join(sc, 'draft', 'my-skill');
  fs.mkdirSync(ws, { recursive: true });
  fs.mkdirSync(d, { recursive: true });
  try {
    // 1. the fence for commands: [command, refused?]
    const table = [
      ['echo hi > out.txt', true],
      [`echo hi > ${fwd(d)}/out.txt`, false],
      [`cd ${msys(d)} && echo hi > out.txt`, false],
      [`cp a.txt ${fwd(d)}/a.txt`, false],
      [`cp ${fwd(d)}/a.txt a.txt`, true],
      [`mv ${fwd(d)}/a.txt b.txt`, true],
      ['rm -rf build', true],
      [`rm -rf ${fwd(d)}/tmp`, false],
      [`mkdir -p ${fwd(d)}/scripts`, false],
      ['mkdir newdir', true],
      ["node -e \"require('fs').writeFileSync('x.txt','1')\"", true],
      [`node -e "require('fs').writeFileSync('${fwd(d)}/x.txt','1')"`, false],
      ["node -e \"console.log(require('fs').readFileSync('a.txt','utf8'))\"", false],
      ["python -c \"open('x.txt','w').write('1')\"", true],
      ['git add -A && git commit -m wip', true],
      ['git status && git diff', false],
      ['npm install left-pad', true],
      ['npm test', false],
      [`node ${fwd(d)}/scripts/run.mjs --help`, false],
      ['node scripts/check.js --flag value', false],
      ['curl -sL -o page.html https://example.com', true],
      ['curl -sL https://example.com', false],
      ['wget https://example.com/x', true],
      ['Set-Content -Path out.txt -Value hi', true],
      [`Set-Content -Path ${d}\\out.txt -Value hi`, false],
      ["sed -i 's/a/b/' a.txt", true],
      ["sed -n '1,9p' a.txt", false],
      ['echo x > $OUT', true],
      ['ls | xargs rm', true],
      [`grep -r foo . > ${fwd(sc)}/hits.txt`, false],
      ['echo hi 2>/dev/null', false],
      ['cat a.txt | tee copy.txt', true],
      ['find . -name "*.tmp" -delete', true],
    ];
    const wrong = table.filter(([c, want]) => !!fenceWrites(c, 'posix', ws, [sc]) !== want).map(([c, want]) => `${want ? 'missed' : 'wrongly'}: ${c.split(base).join('<tmp>')}`);
    check(!wrong.length, `the skill fence reads the commands that write (redirection, rm, mkdir, cp, mv, tee, sed -i, curl -o, wget, git, npm install, code that writes, unknown targets) and lets the others run (${wrong.join(' | ') || 'all right'})`);

    // 2. through the approval: refused in FULL (no BOSS), a command inside or one that only runs a script goes ahead
    const S = 'perm-skill';
    const evs = [];
    const emit = (e) => evs.push(e);
    ap.setFenceOf((scope) => (scope === S ? { dirs: [sc], why: 'skill' } : null));
    const cmd = async (c) => tools.describeForApproval('run_command', { command: c }, ws, { dialect: 'posix', roots: [sc] });
    let reason = null;
    const out = await ap.requestApproval({ id: 'f1', tool: 'run_command', emit, details: await cmd('echo hi > out.txt'), scope: S, mode: 'full', onBlocked: (r) => (reason = r) });
    const runs = await ap.requestApproval({ id: 'f2', tool: 'run_command', emit, details: await cmd(`node ${fwd(d)}/scripts/run.mjs --help`), scope: S, mode: 'full' });
    const inside = await ap.requestApproval({ id: 'f3', tool: 'run_command', emit, details: await cmd(`mkdir -p ${fwd(d)}/scripts`), scope: S, mode: 'full' });
    const hook = await ap.checkProhibited({ id: 'f4', tool: 'run_command', emit, details: await cmd('rm -rf build'), scope: S, mode: 'full' });
    const other = await ap.requestApproval({ id: 'f5', tool: 'run_command', emit, details: await cmd('echo hi > out.txt'), scope: 'perm-other', mode: 'full' });
    ap.setFenceOf(() => null);
    const auto = evs.find((e) => e.id === `${S}:f1`);
    check(out === 'deny' && auto && auto.reason === 'fence:skill' && /refused this command/.test(reason || '') && /may write files only in/.test(reason || '') && runs === 'allow' && inside === 'allow' && hook === 'deny' && other === 'allow' && !evs.some((e) => e.type === 'approval.request'), `a skill session in FULL: a command that writes outside is refused (fence:skill, words for the AI), also by the hook's check; running a script and writing inside go ahead; another session is not fenced (${JSON.stringify({ out, runs, inside, hook, other })})`);

    // 3. EDIT lets a command that only reads through; the rest asks as before
    const ro = [
      ['grep -rn foo src', true], ['cat a.txt', true], ['ls -la', true], ['git status', true], ['git diff HEAD~1 -- src', true], ['git log --oneline -5', true],
      ["sed -n '1,40p' a.js", true], ['tail -20 a.log', true], ['rg -n x web', true], ['grep x a | wc -l', true], ['timeout 5 tail -3 b.log', true], ['Get-Content a.txt', true],
      ['grep x a 2>&1', true], ['grep x a 2>/dev/null', true],
      ["sed -i 's/a/b/' a.js", false], ["sed -n 'w out.txt' a.js", false], ['git diff --output=x.patch', false], ['find . -delete', false], ['find . -exec rm {} \\;', false], ['sort -o out.txt in.txt', false], ['rg --pre ./conv.sh foo', false],
      ['grep x a > out.txt', false], ['grep x a >> out.txt', false], ['cat a.txt && node x.js', false], ['npm test', false], ['node scripts/x.js', false],
      ['npx grep foo', false], ['PATH=/tmp/x cat a', false], ["awk 'BEGIN{system(\"rm x\")}'", false], ['git push --force', false],
    ];
    const roWrong = [];
    for (const [c, want] of ro) if (ap.readsOnlyCommand(await tools.describeForApproval('run_command', { command: c }, ws, { dialect: 'posix' })) !== want) roWrong.push(`${want ? 'asks' : 'passes'}: ${c}`);
    check(!roWrong.length, `EDIT's read-only commands: the read-only heads with nothing written into a file; forms that write or run, a line with another program, VAR= or npx in front, and high risk are not (${roWrong.join(' | ') || 'all right'})`);
    const E = 'perm-edit';
    const ask = async (id, c, mode) => {
      const p = ap.requestApproval({ id, tool: 'run_command', emit, details: await cmd(c), scope: E, mode });
      await sleep(15);
      const req = evs.find((e) => e.type === 'approval.request' && e.id === `${E}:${id}`) || null;
      if (req) ap.answerApproval(`${E}:${id}`, 'deny');
      return { decision: await p, req, auto: evs.find((e) => e.type === 'approval.auto' && e.id === `${E}:${id}`) || null };
    };
    const eGrep = await ask('e1', 'grep -rn foo src', 'edit');
    const eSed = await ask('e2', "sed -i 's/a/b/' a.js", 'edit');
    const eNode = await ask('e3', 'node scripts/x.js', 'edit');
    const eOut = await ask('e4', 'git diff > x.patch', 'edit');
    const aGrep = await ask('a1', 'grep -rn foo src', 'ask');
    check(eGrep.decision === 'allow' && eGrep.auto && eGrep.auto.reason === 'mode:edit:read' && !eGrep.req && eSed.req && eNode.req && eOut.req && aGrep.req, `EDIT: grep goes through by itself (mode:edit:read); sed -i, node and a redirection into a file ask; ASK still asks for grep (${JSON.stringify({ grep: eGrep.decision, sed: !!eSed.req, node: !!eNode.req, out: !!eOut.req, ask: !!aGrep.req })})`);
    // a mode switch: a waiting read-only command goes through on EDIT, a waiting npm test keeps waiting
    const wGrep = ap.requestApproval({ id: 'm1', tool: 'run_command', emit, details: await cmd('git status'), scope: 'perm-switch', mode: 'ask' });
    const wNpm = ap.requestApproval({ id: 'm2', tool: 'run_command', emit, details: await cmd('npm test'), scope: 'perm-switch', mode: 'ask' });
    await sleep(15);
    const moved = ap.applyMode('perm-switch', 'edit');
    const left = ap.approvalState('perm-switch').pending;
    ap.answerApproval('perm-switch:m2', 'deny');
    check(moved === 1 && left === 1 && (await wGrep) === 'allow' && (await wNpm) === 'deny', `switching to EDIT lets a waiting git status through and keeps npm test waiting (${moved}, ${left})`);
    for (const s of [S, E, 'perm-other', 'perm-switch']) ap.forgetScope(s);
  } finally {
    ap.setFenceOf(() => null);
    fs.rmSync(base, { recursive: true, force: true });
  }
}
