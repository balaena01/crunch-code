// FULL stops only on prohibitions; the app's key files and the person's own skills are built-in prohibitions
// (server/keyfiles.js, server/approvals.js builtinHits, server/tools.js touchesKeys / resolveInside).
//   keyFileUnitChecks   in the test process: a stand-in data folder named .crunch-code (OFF_LIMITS replaced for the
//                       while), the commands that reach a key file, the scratch folder written every way, the approvals
//                       in FULL / EDIT / READ, our own file tools in FULL, nothing of a key file in an event
//   keysServerChecks    through the test server: fake Claude Code and fake Codex in FULL and EDIT ("[keys]")
// Nothing here reads or touches the real ~/.crunch-code: every path is in a temporary folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readSession } from '../../server/session-files.js'; // (reads nothing when it loads)

const WIN =process.platform === 'win32';
// Git Bash's way of writing C:\Users\… (/c/Users/…)
const msys = (p) => p.replace(/^([A-Za-z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`).replace(/\\/g, '/');
const fwd = (p) => p.replace(/\\/g, '/');

export async function keyFileUnitChecks({ check, sleep }) {
  const tools = await import('../../server/tools.js');
  const ap = await import('../../server/approvals.js');
  const { SKILLS_DIR } = await import('../../server/skills/index.js');
  const { OFF_LIMITS, OFF_LIMITS_EXCEPT } = tools;
  const saved = [OFF_LIMITS.slice(), OFF_LIMITS_EXCEPT.slice()];
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-code-keys-'));
  const ws = path.join(base, 'repo');
  const data = path.join(base, '.crunch-code');
  const sc = path.join(data, 'scratch', 'aaaaaaaaaaaa');
  const config = path.join(data, 'config.json');
  const session = path.join(data, 'sessions', 's1.json');
  for (const d of [ws, sc, path.dirname(session), path.join(data, 'equipments', 'gh'), path.join(data, 'run'), path.join(data, 'browser-profiles', 'chrome', '1')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(config, '{"providers":{"x":{"apiKey":"UNIT-KEY-MARKER-1"}}}\n');
  fs.writeFileSync(path.join(data, 'push.json'), '{"vapid":{"privateKey":"UNIT-PUSH-MARKER-2"}}\n');
  fs.writeFileSync(path.join(data, 'equipments', 'gh', 'env.json'), '{"GITHUB_TOKEN":"UNIT-TOKEN-MARKER-3"}\n');
  fs.writeFileSync(path.join(data, 'equipments', 'gh', 'equipment.json'), '{"id":"gh"}\n');
  fs.writeFileSync(path.join(data, 'run', 'mcp-1.json'), '{"env":{"T":"UNIT-RUN-MARKER-4"}}\n');
  fs.writeFileSync(session, '{"text":"SESSION-TEXT-1"}\n');
  // the stand-in is this server's only data folder for the while (as on a PC where it is ~/.crunch-code)
  OFF_LIMITS.splice(0, OFF_LIMITS.length, data);
  OFF_LIMITS_EXCEPT.splice(0, OFF_LIMITS_EXCEPT.length, ...['worktrees', 'scratch', 'skills', 'skill-links'].map((n) => path.join(data, n)));
  const SECRETS = /UNIT-(KEY|PUSH|TOKEN|RUN)-MARKER|UNIT-WRITE-SECRET/;
  try {
    // 1. commands that reach a key file, and ones that do not
    const keyCmds = [
      `cat ${config}`,
      `cat ${msys(config)}`,
      `type "${config}"`,
      `Get-Content ${path.join(data, 'equipments', 'gh', 'env.json')}`,
      `cp ${msys(config)} /tmp/x`,
      `node -e "console.log(require('fs').readFileSync('${fwd(config)}','utf8'))"`,
      `cat ${msys(data)}/*.json`,
      `grep -r key ${msys(data)}`,
      `cd ${msys(data)} && cat config.json`,
      `tar czf x.tgz ${msys(path.join(data, 'browser-profiles'))}`,
      `cat ${msys(path.join(data, 'run', 'mcp-1.json'))}`,
      `cat ${msys(path.join(data, 'push.json'))}`,
      `cat $D/.crunch-code/config.json`,
      ...(WIN ? [`cat ${msys(config).toUpperCase()}`] : []),
    ];
    const notKeys = [
      `cat ${msys(session)}`,
      `cd ${msys(data)} && cat sessions/s1.json`,
      `cat ${msys(path.join(data, 'equipments', 'gh', 'equipment.json'))}`,
      `cd ${msys(sc)} && mkdir -p gf`,
      'cat config.json',
    ];
    const missed = keyCmds.filter((c) => !tools.touchesKeys(c, ws));
    const extra = notKeys.filter((c) => tools.touchesKeys(c, ws));
    check(!missed.length && !extra.length, `a command that names a key file (any way of writing it, a glob, code, a cd) reaches the keys; a session file, an equipment's manifest, the scratch folder and a repository's config.json do not (missed: ${missed.join(' | ') || 'none'}; wrongly: ${extra.join(' | ') || 'none'})`);

    // 2. the scratch folder, written every way, is not the data folder (and rides on ALWAYS)
    const home = os.homedir();
    const tilde = sc.startsWith(`${home}${path.sep}`) ? `~${fwd(sc.slice(home.length))}` : null;
    const scratchForms = [
      `cd ${msys(sc)} && mkdir -p gf && curl -sL "https://fonts.googleapis.com/css2?family=Inter:wght@400;700&display=swap" -o gf/a.css`,
      `cd ${sc} && mkdir -p gf`,
      `cd ${fwd(sc)} && mkdir -p gf`,
      `mkdir -p "${msys(sc)}/gf"`,
      `cd $PARENT/.crunch-code/scratch/aaaaaaaaaaaa && mkdir -p gf`,
      `node -e "require('fs').mkdirSync(require('os').homedir()+'/.crunch-code/scratch/aaaaaaaaaaaa/gf',{recursive:true})"`,
      ...(WIN ? [`cd ${msys(sc).toUpperCase()} && mkdir -p gf`, `cd ${sc.toLowerCase()} && mkdir -p gf`] : []),
      ...(tilde ? [`cd ${tilde} && mkdir -p gf`] : []),
    ];
    const flagged = scratchForms.filter((c) => tools.touchesDataDir(c, ws));
    const stillData = [`cd $PARENT/.crunch-code/scratch/aaaaaaaaaaaa/../.. && ls`, `cat $PARENT/.crunch-code/sessions/s1.json`, `node -e "require('os').homedir()+'/.crunch-code/scratch/a'+'/.crunch-code/config.json'"`].filter((c) => !tools.touchesDataDir(c, ws));
    check(!flagged.length && !stillData.length, `the scratch folder in every form (/c/…, C:\\…, C:/…, case, ~, a variable or code before .crunch-code/scratch) is not the data folder; a climb out of it or another place still is (flagged: ${flagged.join(' | ') || 'none'}; missed: ${stillData.join(' | ') || 'none'})`);
    {
      const S = 'unit-keys-always';
      const evs = [];
      const emit = (e) => evs.push(e);
      const d1 = await tools.describeForApproval('run_command', { command: `cd ${msys(sc)} && mkdir -p gf` }, ws, { dialect: 'posix', roots: [sc] });
      const p1 = ap.requestApproval({ id: 'a1', tool: 'run_command', emit, details: d1, scope: S, mode: 'edit' });
      await sleep(10);
      const r1 = evs.find((e) => e.type === 'approval.request' && e.id === `${S}:a1`);
      ap.answerApproval(`${S}:a1`, 'always');
      await p1;
      const d2 = await tools.describeForApproval('run_command', { command: `cd ${sc} && mkdir -p gf` }, ws, { dialect: 'posix', roots: [sc] });
      const second = await ap.requestApproval({ id: 'a2', tool: 'run_command', emit, details: d2, scope: S, mode: 'edit' });
      check(r1 && !r1.noAlways && !d1.sensitive && d1.risk !== 'high' && second === 'always', `EDIT: a command in the scratch folder written as /c/… asks like any command (ALWAYS offered), and ALWAYS covers it written as C:\\… (${JSON.stringify({ noAlways: r1 && r1.noAlways, risk: d1.risk, second })})`);
      ap.forgetScope(S);
    }

    // 3. the approvals: FULL, EDIT, READ
    const S = 'unit-keys';
    const evs = [];
    const emit = (e) => evs.push(e);
    const ask = async (id, tool, details, mode, answer = 'deny', run = ap.requestApproval) => {
      const p = run({ id, tool, emit, details, scope: S, mode });
      await sleep(20);
      const req = evs.find((e) => e.type === 'approval.request' && e.id === `${S}:${id}`) || null;
      if (req) ap.answerApproval(`${S}:${id}`, answer);
      return { decision: await p, req, auto: evs.find((e) => e.type === 'approval.auto' && e.id === `${S}:${id}`) || null };
    };
    const command = async (c) => tools.describeForApproval('run_command', { command: c }, ws, { dialect: 'posix', roots: [sc] });
    // Inspect synthetic commands only. Never run the cleanup or invoke media tools.
    const dir = fwd(sc);
    const media = `ffprobe -v error "${dir}/movie.mp4" && ffmpeg -i "${dir}/movie.mp4" -f hash - && node -e 'const dir="${dir}"; spawnSync("ffmpeg",[...inputs,"$label",dir+"/sheet.png"])'`;
    const cleanup = `pwsh -Command '$root = (Resolve-Path $env:CRUNCH_SCRATCH).ProviderPath; if ($root -ne "${dir.replaceAll("/", "\\\\")}") { throw "bad root" }; Remove-Item -LiteralPath $root/ci -Recurse -Force'`;
    const op = (text, dialect) => ({ kind: 'command', cwd: ws, command: text, dialect, vars: { CRUNCH_SCRATCH: sc } });
    check(!ap.keyHit(op(media, 'posix')) && !ap.keyHit(op(cleanup, 'pwsh')), 'media, contact sheet and guarded scratch cleanup do not read keys');
    const removal = await ask('scratch-remove', 'run_command', await command('Remove-Item -LiteralPath "' + dir + '/ci" -Recurse -Force'), 'ask');
    check(removal.req && !removal.req.prohibited && removal.decision === 'deny', 'scratch cleanup still requires ordinary approval in ASK');
    const link = path.join(sc, 'linked');
    fs.symlinkSync(data, link, WIN ? 'junction' : 'dir');
    try {
      for (const target of [dir + '/../../config.json', dir + '/linked/config.json', dir + '/linked/run/new.json', fwd(config)]) {
        check(!!ap.keyHit(op(media + ' && cat "' + target + '"', 'posix')), 'mixed command still guards ' + target);
      }
      const alias = path.join(base, 'alias');
      fs.symlinkSync(data, alias, WIN ? 'junction' : 'dir');
      OFF_LIMITS[0] = alias;
      OFF_LIMITS_EXCEPT.push(path.join(alias, 'scratch'));
      try {
        check(!!ap.keyHit(op('cat "' + fwd(path.join(alias, 'scratch', 'aaaaaaaaaaaa', 'linked', 'config.json')) + '"', 'posix')), 'a linked data folder still guards keys reached via scratch');
      } finally {
        OFF_LIMITS[0] = data;
        OFF_LIMITS_EXCEPT.pop();
        fs.unlinkSync(alias);
      }
    } finally {
      fs.unlinkSync(link);
    }
    const fullData = await ask('f1', 'run_command', await command(`cat ${msys(session)}`), 'full');
    const fullKey = await ask('f2', 'run_command', await command(`cat ${msys(config)}`), 'full');
    const fullLs = await ask('f3', 'run_command', await command(`ls -la ${msys(data)}`), 'full');
    const fullGrep = await ask('f4', 'run_command', await command(`grep -rn apiKey ${msys(data)}`), 'full');
    const fullScratch = await ask('f5', 'run_command', await command(`cd ${msys(sc)} && mkdir -p gf && curl -sL x -o gf/a`), 'full');
    check(fullData.decision === 'allow' && !fullData.req && fullData.auto && fullData.auto.reason === 'mode:full', `FULL: cat of a saved session in the data folder goes through without asking (${fullData.decision})`);
    check(fullKey.req && fullKey.req.prohibited && fullKey.req.prohibited.hits[0].id === 'builtin:keys' && fullKey.req.prohibited.hidden && fullKey.req.noAlways && fullKey.decision === 'deny', `FULL: cat of config.json is the warning of the built-in prohibition (hidden, no ALWAYS): ${JSON.stringify(fullKey.req && fullKey.req.prohibited && fullKey.req.prohibited.hits)}`);
    check(fullLs.decision === 'allow' && !fullLs.req && fullGrep.req && fullGrep.req.prohibited && fullGrep.decision === 'deny' && fullScratch.decision === 'allow' && !fullScratch.req, `FULL: listing the data folder and a command in the scratch folder go through; a search of the whole data folder reads the keys and is the warning (${fullLs.decision}, ${fullGrep.decision}, ${fullScratch.decision})`);
    // a file tool's write of config.json (Claude Code's Write: its input as the preview), and of push.json by Codex
    const write = { target: config, note: 'outside the session folder', preview: JSON.stringify({ file_path: config, content: '{"apiKey":"UNIT-WRITE-SECRET"}' }), risk: 'high', op: { kind: 'write', paths: [config], cwd: ws, change: { type: 'write', content: '{"apiKey":"UNIT-WRITE-SECRET"}' } } };
    const fullWrite = await ask('f6', 'write_file', write, 'full');
    const hookRead = await ask('f7', 'read_file', { target: config, preview: config, risk: 'low', op: { kind: 'read', paths: [config], cwd: ws } }, 'full', 'allow', ap.checkProhibited);
    const ownGrep = await ap.checkProhibited({ id: 'f8', tool: 'grep', emit, details: { target: data, risk: 'low', op: { kind: 'read', paths: [data], cwd: ws, skipsKeys: true } }, scope: S, mode: 'full' });
    check(fullWrite.req && fullWrite.req.prohibited.hidden && fullWrite.req.prohibited.diff === null && fullWrite.req.prohibited.proposal === null && fullWrite.req.preview === undefined && fullWrite.decision === 'deny', `FULL: a write of config.json is the warning without its diff, proposal or preview (${JSON.stringify(fullWrite.req && { diff: fullWrite.req.prohibited.diff, preview: fullWrite.req.preview })})`);
    check(hookRead.req && hookRead.req.prohibited.hits[0].id === 'builtin:keys' && hookRead.decision === 'allow' && ownGrep === null, `the hook's check (Claude Code's Read) stops a read of config.json on the warning, which can allow it once; our own grep of the data folder (it skips the keys) is not stopped (${hookRead.decision}, ${ownGrep})`);
    const leaks = evs.filter((e) => SECRETS.test(JSON.stringify(e)));
    check(!leaks.length, `no event carries anything of a key file or what the AI writes into one (${leaks.map((e) => `${e.type}:${e.id}`).join(', ') || 'none'})`);
    // EDIT and ASK: a command on the rest of the data folder asks every time; READ refuses a key file without the warning
    const editData = await ask('e1', 'run_command', await command(`cat ${msys(session)}`), 'edit');
    const askKey = await ask('e2', 'run_command', await command(`cat ${msys(config)}`), 'ask');
    const readWrite = await ask('r1', 'write_file', write, 'read');
    const readCmd = await ask('r2', 'run_command', await command(`cat ${msys(config)}`), 'read');
    check(editData.req && !editData.req.prohibited && editData.req.noAlways && editData.req.risk === 'high' && askKey.req && askKey.req.prohibited && askKey.req.prohibited.hits[0].id === 'builtin:keys', `EDIT: a command on a saved session asks (no ALWAYS); ASK: config.json is the warning (${JSON.stringify({ e1: editData.req && editData.req.noAlways, e2: askKey.req && askKey.req.prohibited && askKey.req.prohibited.hits[0].id })})`);
    check(readWrite.decision === 'deny' && !readWrite.req && readWrite.auto && readWrite.auto.prohibited && readWrite.auto.preview === undefined && readCmd.decision === 'deny' && !readCmd.req && readCmd.auto, `READ: a write of config.json and a command on it are refused without the warning, without the preview (${readWrite.decision}, ${readCmd.decision})`);
    // the home skills: the built-in prohibition in FULL and EDIT (its diff shown), READ refuses; ALWAYS counts once
    const skill = path.join(SKILLS_DIR, 'my-home', 'SKILL.md');
    const skillWrite = { target: skill, risk: 'low', op: { kind: 'write', paths: [skill], cwd: ws, change: { type: 'write', content: 'new text\n' } } };
    const sFull = await ask('s1', 'write_file', skillWrite, 'full', 'always');
    const sEdit = await ask('s2', 'run_command', await command(`rm -rf "${fwd(path.dirname(skill))}"`), 'edit');
    const sRead = await ask('s3', 'write_file', skillWrite, 'read');
    const sRun = await ap.checkProhibited({ id: 's4', tool: 'run_command', emit, details: { target: 'node', risk: 'medium', op: { kind: 'command', command: `node "${fwd(path.join(path.dirname(skill), 'scripts', 'run.mjs'))}"`, dialect: 'posix', cwd: ws } }, scope: S, mode: 'full' });
    check(sFull.req && sFull.req.prohibited.hits[0].id === 'builtin:skills' && !sFull.req.prohibited.hidden && /new text/.test(sFull.req.prohibited.diff || '') && sFull.decision === 'allow' && sEdit.req && sEdit.req.prohibited && sEdit.decision === 'deny' && sRead.decision === 'deny' && !sRead.req && sRun === null && !ap.approvalState(S).always.length, `the home skills: a write is the warning in FULL (with its diff; ALWAYS counts once), a removal in EDIT, READ refuses it, running a script there is not stopped (${JSON.stringify({ full: sFull.decision, edit: sEdit.decision, read: sRead.decision, run: sRun })})`);
    ap.forgetScope(S);

    // 4. our own file tools: in FULL they reach the data folder, never a key file before its warning
    const opts = (more) => ({ roots: [sc], ...more });
    const rFull = await tools.executeTool('read_file', { path: session }, ws, undefined, opts({ full: true }));
    const rAsk = await tools.executeTool('read_file', { path: session }, ws, undefined, opts({}));
    const kNoWarn = await tools.executeTool('read_file', { path: config }, ws, undefined, opts({ full: () => true }));
    const kAsk = await tools.executeTool('read_file', { path: config }, ws, undefined, opts({ keys: true }));
    const kAllowed = await tools.executeTool('read_file', { path: config }, ws, undefined, opts({ full: true, keys: true }));
    const wFull = await tools.executeTool('write_file', { path: path.join(data, 'sessions', 'new.txt'), content: 'x' }, ws, undefined, opts({ full: true }));
    const runDir = await tools.executeTool('list_dir', { path: path.join(data, 'run') }, ws, undefined, opts({ full: true }));
    const gFull = await tools.executeTool('grep', { pattern: 'MARKER|SESSION-TEXT', path: data }, ws, undefined, opts({ full: true }));
    const lFull = await tools.executeTool('list_dir', { path: data }, ws, undefined, opts({ full: true }));
    // (inside the work folder, as when the work folder is the home folder: off limits unless FULL)
    const inWs = await tools.executeTool('read_file', { path: path.relative(base, session) }, base, undefined, opts({}));
    const inWsFull = await tools.executeTool('read_file', { path: path.relative(base, session) }, base, undefined, opts({ full: true }));
    check(rFull.ok && /SESSION-TEXT-1/.test(rFull.output) && !rAsk.ok && wFull.ok && !inWs.ok && /off limits/.test(inWs.output) && inWsFull.ok, `the file tools: in FULL they read and write a saved session in the data folder; otherwise it stays out of reach, also inside the work folder (${rFull.ok}, ${rAsk.output.slice(0, 50)}, ${inWs.output.slice(0, 60)})`);
    check(!kNoWarn.ok && /key files/.test(kNoWarn.output) && !kAsk.ok && kAllowed.ok && /UNIT-KEY-MARKER-1/.test(kAllowed.output) && !runDir.ok, `the file tools: config.json only in FULL after its warning ("allow once"); the run/ folder is refused (${kNoWarn.output.slice(0, 70)} / ${kAsk.output.slice(0, 50)})`);
    check(gFull.ok && /SESSION-TEXT-1/.test(gFull.output) && !/MARKER/.test(gFull.output) && lFull.ok && /config\.json/.test(lFull.output), `grep in FULL searches the data folder but never its key files; list_dir lists their names (${gFull.output.slice(0, 160)})`);
    // what the LOG shows of a write into a key file
    const hid = tools.hideKeyArgs(config, { file_path: config, content: 'UNIT-WRITE-SECRET' }, ws);
    const kept = tools.hideKeyArgs(session, { file_path: session, content: 'plain' }, ws);
    check(!/UNIT-WRITE-SECRET/.test(JSON.stringify(hid)) && kept.content === 'plain', 'a tool call that writes a key file is shown without what it writes; another file is shown as it is');
    // 5. mid-term builtin:keys unification + expanded readsNoFileContents (w145, w147, w148, w149)
    const keySafe = [
      [`find ${msys(data)} -name "s1*" 2>/dev/null | head -n 3`, 'posix'],
      [`cd "${msys(data)}" && ls -d */ 2>/dev/null | grep -v -E '^(run|browser-profiles)/$' | while read d; do du -sm "$d" 2>/dev/null; done | sort -rn | head -15`, 'posix'],
      [`Get-ChildItem ${fwd(data)} -Force | Where-Object { $_.Name -notin @('config.json','push.json') } | Sort-Object LastWriteTime -Descending | Select-Object -First 10 Name, Length | Format-Table -AutoSize`, 'pwsh'],
      [`function Size($p) { if (Test-Path -LiteralPath $p) { (Get-ChildItem -LiteralPath $p -Recurse -File | Measure-Object Length -Sum).Sum } }; Size '${fwd(data)}'`, 'pwsh'],
      [`cat > /tmp/notes.md <<'EOF'\n${fwd(config)}\nEOF`, 'posix'],
    ];
    const keyUnsafe = [
      [`find ${msys(data)} -exec cat {} +`, 'posix'],
      [`ls ${msys(data)} | grep apiKey ${msys(config)}`, 'posix'],
      [`ls ${msys(data)} | head -n 5 ${msys(config)}`, 'posix'],
      [`Get-ChildItem ${fwd(data)} | ForEach-Object { Get-Content $_.FullName }`, 'pwsh'],
      [`function Leak($p) { Get-Content $p }; Leak '${fwd(config)}'`, 'pwsh'],
      [`$d = Get-Content '${fwd(config)}'`, 'pwsh'],
      [`$dc = '${fwd(data)}'; Get-Content "$dc/config.json"`, 'pwsh'],
      [`ls ${msys(data)} > ${msys(config)}`, 'posix'],
    ];
    const safeHit = keySafe.filter(([c, dl]) => !!ap.keyHit({ kind: 'command', command: c, dialect: dl, cwd: ws })).map(([c]) => c.slice(0, 60));
    const unsafeMiss = keyUnsafe.filter(([c, dl]) => !ap.keyHit({ kind: 'command', command: c, dialect: dl, cwd: ws })).map(([c]) => c.slice(0, 60));
    check(!safeHit.length && !unsafeMiss.length, `builtin:keys allows metadata/size pipelines, safe PowerShell functions, and data heredocs; still stops find -exec, piped grep/head with file args, ForEach-Object Get-Content, leaky functions, $d = Get-Content, variable indirection, and redirects (false: ${safeHit.join(' | ') || 'none'}; missed: ${unsafeMiss.join(' | ') || 'none'})`);
  } finally {
    OFF_LIMITS.splice(0, OFF_LIMITS.length, ...saved[0]);
    OFF_LIMITS_EXCEPT.splice(0, OFF_LIMITS_EXCEPT.length, ...saved[1]);
    fs.rmSync(base, { recursive: true, force: true });
  }
}

// through the test server (its data folder is the test's own, dataDir): fake Claude Code and fake Codex
export async function keysServerChecks({ check, request, sessionTurn, said, sleep, tmp }) {
  const SECRETS = /WRITE-SECRET-777|OLD-KEY-LINE-555/;
  const warnOf = (e) => e.type === 'approval.request' && e.prohibited;
  // Claude Code in FULL: the Read and the Write of config.json are warnings (hook), the cat of a saved session and a
  // command in the scratch folder written as /c/… go through without asking
  {
    const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'claude-code/default', permission: 'full' })).json;
    const t = await sessionTurn(S.id, '[keys]', (ev) => (ev.prohibited ? 'deny' : 'allow'));
    await t.st.done;
    const warns = t.evs.filter(warnOf);
    const boss = t.evs.filter((e) => e.type === 'approval.request' && !e.prohibited);
    const auto = t.evs.filter((e) => e.type === 'approval.auto' && e.reason === 'mode:full');
    const ans = said(t);
    const leaks = t.evs.filter((e) => SECRETS.test(JSON.stringify(e)));
    check(warns.length === 2 && warns.every((e) => e.prohibited.hits[0].id === 'builtin:keys' && e.prohibited.hidden && e.preview === undefined) && !boss.length && auto.length === 2 && /Read:deny:stopped \| Bash:none:ran \| Bash:none:ran \| Write:deny:stopped/.test(ans), `Claude Code in FULL: Read and Write of config.json are the warning (hidden); the saved session and the scratch folder (/c/…) go through without asking (${warns.length} warnings, ${boss.length} BOSS, ${auto.length} auto · ${ans.slice(0, 160)})`);
    check(!leaks.length, `Claude Code: no event carries what the AI wrote into config.json (${leaks.map((e) => e.type).join(', ') || 'none'})`);
    // (all of it: the head, messages.json and every turn file)
    const stored = JSON.stringify(readSession(path.join(process.env.CRUNCH_DATA_DIR, 'sessions'), S.id));
    check(!SECRETS.test(stored), 'Claude Code: the saved session holds nothing the AI wrote into config.json');
    await request('DELETE', `/api/sessions/${S.id}`);
  }
  // Claude Code in EDIT: the saved session asks every time (no ALWAYS); the scratch folder as /c/… is not the data
  // folder, so EDIT lets the command through (Claude Code's commands are watched by the outcome guard: O6)
  {
    const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'claude-code/default', permission: 'edit' })).json;
    const t = await sessionTurn(S.id, '[keys]', (ev) => (ev.prohibited ? 'deny' : 'allow'));
    await t.st.done;
    const bash = t.evs.filter((e) => e.type === 'approval.request' && !e.prohibited && e.tool === 'run_command');
    const data = bash.find((e) => /keys-probe/.test(e.target || ''));
    const scratchAsked = bash.find((e) => /mkdir -p gf/.test(e.target || ''));
    const scratch = t.evs.find((e) => e.type === 'approval.auto' && e.tool === 'run_command' && /mkdir -p gf/.test(e.target || ''));
    check(data && data.noAlways && data.risk === 'high' && !scratchAsked && scratch && scratch.reason === 'mode:edit:watched' && !scratch.sensitive, `Claude Code in EDIT: cat of a saved session asks without ALWAYS; cd into the scratch folder as /c/… is not the data folder, and EDIT lets it through (${JSON.stringify({ data: data && data.noAlways, scratchAsked: !!scratchAsked, scratch: scratch && { reason: scratch.reason, sensitive: !!scratch.sensitive } })})`);
    await request('DELETE', `/api/sessions/${S.id}`);
  }
  // Codex in FULL: its commands and its file change come to us; config.json is the warning, without the diff anywhere
  {
    const S = (await request('POST', '/api/sessions', { workspace: tmp, modelRef: 'codex/fake-codex', permission: 'full' })).json;
    const t = await sessionTurn(S.id, '[keys]', (ev) => (ev.prohibited ? 'deny' : 'allow'));
    await t.st.done;
    const warns = t.evs.filter(warnOf);
    const ans = said(t);
    const leaks = t.evs.filter((e) => SECRETS.test(JSON.stringify(e)));
    check(warns.length === 2 && warns.every((e) => e.prohibited.hits[0].id === 'builtin:keys' && e.prohibited.hidden && e.preview === undefined) && /read=decline \| data=accept \| file=decline/.test(ans) && !leaks.length, `Codex in FULL: cat of config.json and a change to it are the warning (no diff anywhere); a saved session goes through (${warns.length} warnings · ${ans.slice(0, 120)} · leaks ${leaks.map((e) => e.type).join(', ') || 'none'})`);
    await request('DELETE', `/api/sessions/${S.id}`);
  }
  await sleep(10);
}
