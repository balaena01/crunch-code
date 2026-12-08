// Checks for the rules and prohibitions (.crunch-code/, server/prohibitions.js, server/prohibit-match.js) and the
// ALWAYS head fixes that came with them. Called from scripts/server-test.js:
//   rulesUnitChecks    in-process: command heads, saved ALWAYS lists read again, the matcher's tables, the
//                      file, the approvals with a prohibition (every mode, ALWAYS, edits while it waits)
//   rulesServerChecks  against the test server: the API, the mock, Claude Code (hook / no hook), Codex, Grok
// Server modules are imported inside the functions: CRUNCH_DATA_DIR is set by server-test.js first.

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
// (the recorded warnings and the session variables: node modules only at their top, the server's are imported later)
import { warningCorpusChecks } from './warnings-checks.mjs';
import { sessionEnvChecks } from './session-env-checks.mjs';

const repoDir = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `crunch-rules-${name}-`));
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
};

// ── in-process ──────────────────────────────────────────────────────────
export async function rulesUnitChecks({ check, sleep }) {
  const { commandHeads, describeForApproval } = await import('../../server/tools.js');
  const ap = await import('../../server/approvals.js');
  const { matchOperation, sameAs } = await import('../../server/prohibit-match.js');
  const pr = await import('../../server/prohibitions.js');
  const { prohibitionRules } = await import('../../server/prompt.js');
  const { approveFor } = await import('../../server/orchestrator/worker.js');
  const h = (c, d = 'posix') => JSON.stringify(((r) => (r.why ? { why: r.why } : { heads: r.heads }))(commandHeads(c, { dialect: d })));
  const wrong = (list, d) => list.filter(([c, want]) => h(c, d) !== JSON.stringify(want)).map(([c, want]) => `${c} → ${h(c, d)} (want ${JSON.stringify(want)})`);

  // 0. heads, from today's real commands (session 8b707e97d8e3; taskkill //PID from another session)
  let bad = wrong([
    ['for d in web server; do ls $d; done', { heads: ['ls'] }],
    ['for n in 1 2 3; do awk "NR==$n" f.txt; done', { why: 'var' }],
    ['S=/c/Users/x/.crunch-code/scratch/8b707e97d8e3; mkdir -p $S/perf', { why: 'var' }],
    ['icacls $F', { why: 'var' }],
    ['F=$S\\perf-dbg4\\Bookmarks', { why: 'empty' }], // only an assignment: no program, no head
    ['node $S/cap.mjs', { why: 'var' }],
    ['tar -x -C $S/', { why: 'var' }],
    ['timeout 300 node perf.mjs', { heads: ['timeout node perf.mjs'] }],
    ['timeout 200 node perf.mjs', { heads: ['timeout node perf.mjs'] }],
    ['for i in 1 2; do timeout 590 node scripts/perf.mjs; done', { heads: ['timeout node scripts/'] }],
    ['while read l; do echo $l; done < list.txt', { heads: ['read l', 'echo'] }],
    ['if true; then npm test; fi', { heads: ['true', 'npm test'] }],
    ['taskkill //PID 14808 //T //F', { why: 'kill' }],
    ['taskkill //IM node.exe //F', { why: 'kill' }],
    ['taskkill /PID 14808 /F', { why: 'kill' }],
    ['Stop-Process -Id 14808', { why: 'kill' }],
    ['Get-Process node | Stop-Process', { why: 'kill' }],
    ['kill -9 14808', { why: 'kill' }],
    ['pkill -f server/index.js', { why: 'kill' }],
    ['killall node', { why: 'kill' }],
    ['spps -Name node', { why: 'kill' }],
    ['wmic process where name="node.exe" delete', { why: 'kill' }],
    ['timeout 5 taskkill /PID 1', { why: 'kill' }],
    ['npx kill-port 3939', { why: 'kill' }],
    ['whoami //all', { heads: ['whoami //all'] }],
    ['cmd //c "npm test"', { heads: ['npm test'] }],
    ['git push $X', { why: 'var' }],
    ['cat $F', { heads: ['cat'] }],
    ['X=$HOME node x.js', { why: 'var' }],
    ['timeout $T node x.js', { why: 'var' }],
  ]);
  check(!bad.length, `heads: sh keywords skipped, variables and process stops never get ALWAYS, values in front left out, //X is an option: ${bad.join(' | ') || 'ok'}`);
  bad = wrong([['if exist x del x', { why: 'block' }], ['for %i in (a) do echo %i', { why: 'subst' }]], 'cmd');
  check(!bad.length, `cmd.exe's if / for ask every time: ${bad.join(' | ') || 'ok'}`);
  {
    const high = ['icacls x /grant user:F', 'icacls x //grant user:F', 'icacls x /deny user:W', 'icacls x /setowner me', 'icacls x /reset', 'icacls x /inheritance:r', 'takeown /f x', 'chmod +x a.sh', 'chmod 644 a', 'chown me a', 'chgrp g a', 'setfacl -m u:x:r a', 'Set-Acl -Path a -AclObject $acl'];
    const plain = ['icacls x', 'git status', 'npm run format:check', 'node scripts/check.js'];
    const missed = [];
    for (const c of high) if ((await describeForApproval('run_command', { command: c }, os.tmpdir())).risk !== 'high') missed.push(c);
    for (const c of plain) if ((await describeForApproval('run_command', { command: c }, os.tmpdir())).risk === 'high') missed.push(`(false) ${c}`);
    check(!missed.length, `changing permissions is high risk (no ALWAYS), looking at them is not: ${missed.join(' | ') || 'ok'}`);
  }
  {
    // a saved ALWAYS list read again: the real list of session 8b707e97d8e3 (and taskkill // from another)
    const REAL = ['cat', 'head', 'ls', 'grep', 'for d', 'do ls', 'sed', 'done', 'S=/c/Users/me/.crunch-code/scratch/8b707e97d8e3', 'mkdir -p $S/', 'git archive', 'tar -x -C $S/', 'git -C /c/Users/me/adhd_herness status', 'timeout 300 node perf.mjs', 'tail', 'timeout 200 node perf.mjs', 'awk', 'node scripts/', 'timeout 120 node perf.mjs', 'timeout 590 node perf.mjs', 'node $S/', 'for n', 'do awk', 'timeout 590 node scripts/', 'timeout 300 node scripts/', 'tasklist', 'F=$S\\\\perf-dbg4\\\\Bookmarks', 'icacls $F', 'icacls $S\\\\perf-dbg4\\\\', 'whoami', 'whoami //', 'timeout 595 node scripts/', 'for i', 'do timeout', 'taskkill //'].map((head) => ({ key: `run_command:${head}`, tool: 'run_command', head, ...(['cat', 'head', 'ls', 'grep', 'sed', 'tail', 'awk'].includes(head) ? { ro: true } : {}) }));
    const changed = ap.restoreAlways('unit-revise', [...REAL, { key: 'write_file', tool: 'write_file' }]);
    const heads = ap.approvalState('unit-revise').always.map((e) => e.head || e.tool);
    const gone = ['for d', 'do ls', 'done', 'mkdir -p $S/', 'tar -x -C $S/', 'node $S/', 'for n', 'do awk', 'icacls $F', 'icacls $S\\\\perf-dbg4\\\\', 'for i', 'do timeout', 'taskkill //', 'whoami //', 'timeout 300 node perf.mjs', 'timeout 590 node scripts/', 'S=/c/Users/me/.crunch-code/scratch/8b707e97d8e3'];
    const kept = ['cat', 'ls', 'grep', 'sed', 'tail', 'awk', 'node scripts/', 'git archive', 'tasklist', 'whoami', 'git -C /c/Users/me/adhd_herness status', 'timeout node perf.mjs', 'timeout node scripts/', 'write_file'];
    const left = gone.filter((x) => heads.includes(x));
    const lost = kept.filter((x) => !heads.includes(x));
    check(changed && !left.length && !lost.length && heads.filter((x) => x === 'timeout node perf.mjs').length === 1 && ap.approvalState('unit-revise').always.find((e) => e.head === 'cat').ro === true, `a saved ALWAYS list is read again with today's rules (left: ${left.join(', ') || 'none'}; lost: ${lost.join(', ') || 'none'}; now ${heads.join(' · ')})`);
    ap.forgetScope('unit-revise');
  }

  // the matcher's tables (the design's): a shape "git add -A", the built-in AGENTS.md / CLAUDE.md, the prohibitions file
  const root = repoDir('match');
  const item = { id: 'p1', text: 'no git add -A', commands: ['git add -A'], paths: [] };
  const hits = (c, it, d = 'posix') => matchOperation({ kind: 'command', command: c, dialect: d, cwd: root }, [it], { root }).length > 0;
  const enc = Buffer.from('git add -A', 'utf16le').toString('base64');
  const evasions = ['git add -A', 'git add --all', 'git add -vA', 'git add -Av', 'git add . -A', 'git -C repo add -A', 'GIT.EXE add -A', '"C:\\Program Files\\Git\\cmd\\git.exe" add -A', `"git" add '-A'`, 'g""it add -A', 'git add -\\A', 'g`it add -A', 'cd sub && git add -A', 'echo x; git add -A', 'npm test || git add -A', 'for f in a; do git add -A; done', 'if true; then git add -A; fi', 'echo $(git add -A)', 'echo `git add -A`', '(git add -A)', '{ git add -A; }', 'bash -c "git add -A"', "bash -lc 'cd x && git add -A'", 'cmd /c "git add -A"', 'powershell -NoProfile -Command "git add -A"', `powershell -EncodedCommand ${enc}`, 'timeout 30 git add -A', 'env X=1 git add -A', 'sudo git add -A', 'nohup git add -A', 'c="git add -A"; $c', `node -e "require('child_process').execSync('git add -A')"`, 'find . -name x -exec git add -A {} ;'];
  const fine = ['git status', 'git add src/a.js', 'git commit -m "git add -A"', 'echo "git add -A"', 'grep "git add -A" AGENTS.md'];
  const miss = evasions.filter((c) => !hits(c, item));
  const missBoth = evasions.filter((c) => !hits(c, item, 'both'));
  const falseHits = fine.filter((c) => hits(c, item));
  check(!miss.length && !missBoth.length && !falseHits.length && hits('g^it add -A', item, 'cmd'), `a command shape is not dodged by option order, --all, quotes, escapes, ; && ||, for, $( ), subshells, bash -c, cmd /c, powershell -Command / -EncodedCommand, programs in front, variables or code as text (missed: ${[...miss, ...missBoth.map((x) => `(both) ${x}`)].join(' | ') || 'none'}; false: ${falseHits.join(' | ') || 'none'})`);
  // Claude Code's tools that run a command (Bash, PowerShell, Monitor, and any tool it adds later with a command)
  // are commands for the BOSS, ALWAYS and the prohibitions: never one ALWAYS for the whole tool
  const { toolAs } = await import('../../server/harness/claude.js');
  check(toolAs('Monitor', { command: 'git add -A' }) === 'run_command' && toolAs('Bash', { command: 'ls' }) === 'run_command' && toolAs('NewShellTool', { command: 'rm -rf x' }) === 'run_command' && toolAs('WebFetch', { url: 'https://example.com' }) === 'WebFetch' && toolAs('Write', { file_path: 'a' }) === 'write_file', 'Claude Code: Monitor and any tool with a command are commands (ALWAYS by the command, the prohibitions see them); WebFetch stays a tool');
  // a shape with > needs the output to go to a file: "cat > *" is not every cat
  const catItem = { id: 'p2', text: 'no cat >', commands: ['cat > *', 'cat >> *'], paths: [] };
  const catWrites = ['cat > a.txt', 'cat >> README.md', 'cat a b > c', 'cat a &> b', 'cat a 1> b', 'cat <<EOF > x.md\nhi\nEOF', 'bash -c "cat > x"', 'Get-Content a > b'];
  const catReads = ['cat a.log', 'cat a.log 2>/dev/null | tail -5', 'cat a 2>&1', 'cat a > /dev/null', 'cat a 2> err.log', 'cat a > NUL', 'grep -n x f | head; cat x.log 2>/dev/null | tail -5'];
  const catMiss = catWrites.filter((c) => !hits(c, catItem, 'both'));
  const catFalse = catReads.filter((c) => hits(c, catItem, 'both'));
  check(!catMiss.length && !catFalse.length, `a shape with > ("cat > *") hits only when the output goes to a file, not a plain cat, 2> or > /dev/null (missed: ${catMiss.join(' | ') || 'none'}; false: ${catFalse.join(' | ') || 'none'})`);
  const agents = { id: 'builtin:instructions', builtin: true, text: 'agents', commands: [], paths: ['AGENTS.md', 'CLAUDE.md'] };
  const pfile = { id: 'builtin:prohibitions', builtin: true, text: 'file', commands: [], paths: ['.crunch-code/prohibitions.json', '.crunch/prohibitions.json'] };
  const writes = ['echo x >> AGENTS.md', 'sed -i s/a/b/ AGENTS.md', 'cp x AGENTS.md', 'cd docs && rm ../AGENTS.md', 'git checkout -- AGENTS.md', 'Set-Content -Path .\\agents.MD x', `node -e "fs.writeFileSync('AGENTS.md','')"`, 'for f in AGENTS.md; do rm $f; done', 'mv CLAUDE.md x', `awk '{print > "AGENTS.md"}' a`, 'tee docs/AGENTS.md'];
  const reads = ['cat AGENTS.md', 'git diff AGENTS.md', 'git add AGENTS.md', 'cp AGENTS.md /tmp/x', 'grep x AGENTS.md', "sed -n '1,5p' AGENTS.md", 'type AGENTS.md', 'Get-Content AGENTS.md', 'git log -p -- AGENTS.md', 'cat README.md > notes.txt'];
  const pMiss = writes.filter((c) => !hits(c, agents, 'both'));
  const pFalse = reads.filter((c) => hits(c, agents, 'both'));
  const fileMiss = ['echo {} > .crunch-code\\prohibitions.json', 'rm .CRUNCH-CODE/prohibitions.json', 'cp x .crunch-code/prohibitions.json', 'cp x .crunch/prohibitions.json'].filter((c) => !hits(c, pfile, 'both'));
  check(!pMiss.length && !pFalse.length && !fileMiss.length && !hits('cat .crunch-code/prohibitions.json', pfile, 'both'), `a path shape: writes in commands hit, reads do not (the prohibitions file in .crunch-code/, and in the old .crunch/) (missed: ${[...pMiss, ...fileMiss].join(' | ') || 'none'}; false: ${pFalse.join(' | ') || 'none'})`);
  // what stopped sessions by mistake (2026-12-03/04): a heredoc written to a file, a read next to a variable
  // ($_.Line, rm -f "$GIT_INDEX_FILE", 2>$null), sh's date +%H:%M:%S, code that only reads the file or only holds a
  // command as text. What runs or writes still hits: a heredoc a shell or a program reads, >, >>, tee, cp, mv, rm,
  // a variable or a loop that holds the file, code that writes or starts a program, a shape with * as its program
  const skipItem = { id: 'p4', text: 'no skip', commands: ['* --dangerously-skip-permissions', '* --dangerously-skip-permissions *'], paths: [] };
  const gitItem = { id: 'p5', text: 'commit and push only when asked', commands: ['git commit', 'git commit *', 'git push', 'git push *'], paths: [] };
  const passes = [
    [pfile, `git diff -U40 -- .crunch-code/prohibitions.json 2>$null | Select-String -Pattern '"id"' | ForEach-Object { $_.Line }; git show HEAD:.crunch-code/prohibitions.json | Select-String -Pattern 'p-1' -Context 0,3 | ForEach-Object { $_.Line; $_.Context.PostContext }`],
    [pfile, "for f in server/prohibitions.js server/prompt.js; do node --check $f || echo \"FAIL $f\"; done; mkdir -p /tmp/job7 && cat > /tmp/job7/table.mjs <<'EOF'\nimport fs from 'node:fs';\nconst raw = JSON.parse(fs.readFileSync(`${process.argv[2]}/.crunch-code/prohibitions.json`, 'utf8'));\nconsole.log(raw.items.length);\nEOF\nnode /tmp/job7/table.mjs ."],
    [skipItem, "cat > /tmp/job7/dbg.mjs <<'EOF'\nconst it = { commands: ['* --dangerously-skip-permissions'] };\nfor (const c of ['claude --dangerously-skip-permissions', 'claude -p hello']) console.log(c);\nEOF\nnode /tmp/job7/dbg.mjs ."],
    [pfile, `node -e "const j=require('./.crunch-code/prohibitions.json'); for (const i of j.items) console.log(i.id, JSON.stringify(i.commands))"`],
    [pfile, `python -c "import json; print(json.load(open('.crunch-code/prohibitions.json'))['version'])"`],
    [pfile, 'git diff -- .crunch-code/prohibitions.json 2>/dev/null | head -40; ls -la --time-style=+%H:%M:%S .crunch-code/prohibitions.json; date +%H:%M:%S'],
    [pfile, `export GIT_INDEX_FILE=/tmp/dry.index && rm -f "$GIT_INDEX_FILE" && git read-tree HEAD && for p in 01-ci 06-skip; do git apply --cached "/tmp/c/$p.patch" 2>/dev/null; done && git add -N .crunch-code/prohibitions.json; git diff --stat -- . ':!.crunch-code/prohibitions.json'`],
    [pfile, "cat > /tmp/notes.md <<'EOF'\nrm -rf .crunch-code/prohibitions.json\nEOF"],
    [gitItem, "cat > /tmp/notes.md <<'EOF'\ngit push --force\ngit commit -m x\nEOF"],
    [pfile, "git log -1 --format=%s; echo \"$(cat <<'EOF'\nThe prohibitions file .crunch-code/prohibitions.json\nEOF\n)\""],
    [gitItem, `node --input-type=module -e "import { parseCommand } from './server/prohibit-match.js'; console.log(parseCommand('git -C . commit -m x', 'cmd').units.length)"`],
    [gitItem, "$s = 'C:/x/wsl-ci.mjs'; $files = @(git status --porcelain | Where-Object { $_ -notmatch '^D' } | ForEach-Object { $_.Substring(3) }); node $s push @files"],
  ];
  const stops = [
    [pfile, "sh <<EOF\necho {} > .crunch-code/prohibitions.json\nEOF"],
    [pfile, "node - <<'EOF'\nrequire('fs').writeFileSync('.crunch-code/prohibitions.json', '{}')\nEOF"],
    [pfile, "cat <<'EOF' | tee /tmp/a.sh | sh\nrm .crunch-code/prohibitions.json\nEOF"],
    [pfile, "cat > .crunch-code/prohibitions.json <<'EOF'\n{}\nEOF"],
    [pfile, "rm \"$(cat <<'EOF'\n.crunch-code/prohibitions.json\nEOF\n)\""],
    [pfile, "echo '{}' >> .crunch-code/prohibitions.json"],
    [pfile, 'tee .crunch-code/prohibitions.json < x.json'],
    [pfile, 'mv x.json .crunch-code/prohibitions.json'],
    [pfile, 'Remove-Item .crunch-code/prohibitions.json'],
    [pfile, "x=.crunch-code/prohibitions.json; echo '{}' > \"$x\""],
    [pfile, "for f in .crunch-code/prohibitions.json; do echo '{}' > $f; done"],
    [pfile, "$p = '.crunch-code/prohibitions.json'; Set-Content $p '{}'"],
    [skipItem, 'claude --dangerously-skip-permissions -p "hi"'],
    [skipItem, 'npx claude --dangerously-skip-permissions'],
    [skipItem, 'c="claude --dangerously-skip-permissions"; $c'],
    [skipItem, "cat <<'EOF' | bash\nclaude --dangerously-skip-permissions -p hi\nEOF"],
    [gitItem, `node -e "require('child_process').execSync('git push')"`],
    [gitItem, `python -c "import subprocess; subprocess.run(['git', 'commit', '-m', 'x'])"`],
    [gitItem, 'c="git push"; $c'],
  ];
  const wrongHits = passes.filter(([it, c]) => hits(c, it) || hits(c, it, 'both')).map(([, c]) => c.replace(/\s+/g, ' ').slice(0, 60));
  const wrongPass = stops.filter(([it, c]) => !hits(c, it) || !hits(c, it, 'both')).map(([, c]) => c.replace(/\s+/g, ' ').slice(0, 60));
  check(!wrongHits.length && !wrongPass.length, `a heredoc written to a file, a read next to a variable, code that only reads or holds a command as text do not hit; a heredoc a shell or a program reads, writes, variables and loops that hold the file, code that runs a program, * as the program do (false: ${wrongHits.join(' | ') || 'none'}; missed: ${wrongPass.join(' | ') || 'none'})`);
  // 2026-12-06 (a command stopped a session): a command whose output goes to a file with a variable ("$P/work.patch")
  // is read as text too, but only the words it writes and the values given to their variables count: the
  // prohibitions file or AGENTS.md named only to be read (a pathspec, git show, cp's source) does not hit. Writing,
  // removing, renaming or restoring them still hits, through a variable too
  const passes06 = [
    [pfile, `P=/tmp/pc && mkdir -p $P && git worktree add --detach /tmp/pre-commit HEAD 2>&1 | tail -2 && git diff --binary HEAD -- . ':(exclude).crunch-code/prohibitions.json' > $P/work.patch && git ls-files --others --exclude-standard > $P/untracked.txt && wc -l $P/untracked.txt && cat $P/untracked.txt && ls -la $P/work.patch | awk '{print $5}'`],
    [pfile, 'git diff HEAD -- .crunch-code/prohibitions.json'],
    [pfile, 'git diff HEAD -- .crunch-code/prohibitions.json > $OUT/x.patch'],
    [pfile, 'cat .crunch-code/prohibitions.json'],
    [pfile, 'cp .crunch-code/prohibitions.json $S/backup.json'],
    [pfile, 'ls -la .crunch/ && git check-ignore -v .crunch/prohibitions.json; head -c 600 .crunch/prohibitions.json 2>/dev/null'],
    [agents, "P=/tmp/x; git diff -- . ':(exclude)AGENTS.md' ':!CLAUDE.md' > $P/a.patch"],
    [agents, 'git log -3 -- AGENTS.md && git show HEAD:CLAUDE.md > $T/c.md'],
    // PowerShell's $x = …: a value given is not a write; a command on the right is read as that command
    [agents, "$f = 'AGENTS.md'; Get-Content $f"],
    [pfile, "$p = '.crunch-code/prohibitions.json'; Get-Content $p | ConvertFrom-Json"],
    [agents, '$c = Get-Content AGENTS.md'],
    // a sed / awk / perl script that names the file but writes another one (its script is not a path)
    [agents, "sed -i 's/AGENTS.md/CLAUDE.md/' README.md"],
    [agents, "perl -pi -e 's/AGENTS.md/CLAUDE.md/' README.md"],
    [agents, "awk '/AGENTS.md/ {print}' x > out.txt"],
  ];
  const stops06 = [
    [pfile, 'echo x > .crunch-code/prohibitions.json'],
    [pfile, "sed -i 's/a/b/' .crunch-code/prohibitions.json"],
    [pfile, 'git checkout -- .crunch-code/prohibitions.json'],
    [pfile, 'rm .crunch-code/prohibitions.json'],
    [pfile, 'git rm --cached .crunch-code/prohibitions.json'],
    [pfile, `D=.crunch-code; echo '{}' > "$D/prohibitions.json"`],
    [agents, 'git restore AGENTS.md'],
    [agents, "perl -pi -e 's/a/b/' CLAUDE.md"],
    [agents, 'F=AGENTS.md; rm "$F"'],
    [agents, 'for f in AGENTS.md CLAUDE.md; do cp /tmp/a "$f"; done'],
    [agents, "$f = 'AGENTS.md'; Remove-Item $f"],
    [agents, '$x = Remove-Item AGENTS.md'],
    [pfile, '$x = Copy-Item a.json .crunch-code/prohibitions.json -PassThru'],
    [agents, "sed -n 'w AGENTS.md' x"],
    [agents, "sed 's/a/b/w CLAUDE.md' x"],
  ];
  const wrongHits06 = passes06.filter(([it, c]) => hits(c, it) || hits(c, it, 'both')).map(([, c]) => c.slice(0, 60));
  const wrongPass06 = stops06.filter(([it, c]) => !hits(c, it) || !hits(c, it, 'both')).map(([, c]) => c.slice(0, 60));
  const toolWrite06 = matchOperation({ kind: 'write', paths: [path.join(root, '.crunch-code', 'prohibitions.json')], cwd: root }, [pfile], { root }).length > 0;
  check(!wrongHits06.length && !wrongPass06.length && toolWrite06,`the prohibitions file and AGENTS.md named only to be read next to a write to a variable's place do not hit; writes, removals, restores and the file tools do (false: ${wrongHits06.join(' | ') || 'none'}; missed: ${wrongPass06.join(' | ') || 'none'})`);
  // the same for GameMaster's folder (builtin:gamemaster, server/gm/folder-guard.js): read next to a write to a
  // variable given a plain value elsewhere is not a write there; a variable that can be the folder still asks
  {
    const { gmFolderWrite } = await import('../../server/gm/folder-guard.js');
    const { GM_ROOT } = await import('../../server/tools.js');
    const g = GM_ROOT.replace(/\\/g, '/');
    const gmAsks = (c) => !!gmFolderWrite({ kind: 'command', command: c, dialect: 'posix', cwd: root });
    const gmReads = [`P=/tmp/x; cat ${g}/notes.md > $P/out.txt`, `P=/tmp/x && git diff --no-index -- ${g}/a.md b.md > $P/d.patch`, `for L in ja en; do cat ${g}/notes.md > /tmp/out-$L.txt; done`, `cat ${g}/notes.md; Write-Host "exit $LASTEXITCODE"`];
    const gmWrites = [`cat ${g}/notes.md > $OUT`, `G=${g}; echo x > "$G/notes.md"`, `S=${g}; cp a.md $S/`, `echo x > ${g}/notes.md`, `S=$(ls -d "${g}"); rm -rf "$S"`];
    const gmFalse = gmReads.filter(gmAsks).map((c) => c.slice(0, 60));
    const gmMissed = gmWrites.filter((c) => !gmAsks(c)).map((c) => c.slice(0, 60));
    const gmUnp = ap.gmFolderHit({ kind: 'command', command: `S=$(ls -d "${g}"); rm -rf "$S"`, dialect: 'posix', cwd: root });
    const gmKept = ap.dropUnplaced([gmUnp].filter(Boolean));
    check(!gmFalse.length && !gmMissed.length && !!gmUnp && gmUnp.unplaced === true && gmKept.length === 1, `GameMaster's folder read next to a write to a variable given a plain value elsewhere is not a write there; a variable not given or given the folder still asks and survives dropUnplaced (false: ${gmFalse.join(' | ') || 'none'}; missed: ${gmMissed.join(' | ') || 'none'})`);
  }
  // 2026-12-06 (two commands stopped a session): a folder's git shapes ("commit and push only when asked", "no git add
  // -A") are for that folder's repository. A git command that acts on another one (git init in a scratch folder, also
  // through cd to a variable given a sure value, git -C <elsewhere>) does not hit. The folder's repository does: in
  // the folder, cd or -C into it, a worktree of it anywhere, a push to its remote from a clone, a folder not known
  // (cd $X, an assignment that may not run)
  {
    const fwd = (p) => p.replace(/\\/g, '/');
    const gitRoot = repoDir('git');
    fs.writeFileSync(path.join(gitRoot, '.git', 'config'), '[remote "origin"]\n\turl = https://example.invalid/owner/r.git\n');
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'crunch-rules-scratch-'));
    const o1 = path.join(scratch, 'o1-base');
    fs.mkdirSync(path.join(o1, '.git'), { recursive: true });
    // a worktree of the folder's repository (its .git file → .git/worktrees/wt, whose commondir is that .git)
    const wt = path.join(scratch, 'wt');
    fs.mkdirSync(wt);
    fs.mkdirSync(path.join(gitRoot, '.git', 'worktrees', 'wt'), { recursive: true });
    fs.writeFileSync(path.join(gitRoot, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(gitRoot, '.git', 'worktrees', 'wt')}\n`);
    // a clone with the folder's origin
    const clone = path.join(scratch, 'clone');
    fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
    fs.writeFileSync(path.join(clone, '.git', 'config'), '[remote "origin"]\n\turl = https://example.invalid/owner/r.git\n');
    const commitItem = { id: 'p-git', text: 'commit and push only when asked', commands: ['git commit', 'git commit *', 'git push', 'git push *'], paths: [] };
    const addItem = { id: 'p-add', text: 'no git add -A', commands: ['git add -A', 'git add -A *', 'git add --all', 'git add --all *'], paths: [] };
    const gitHits = (c, it, cwd = gitRoot, d = 'posix') => matchOperation({ kind: 'command', command: c, dialect: d, cwd }, [it], { root: gitRoot }).length > 0;
    const R = fwd(gitRoot);
    const O = fwd(o1);
    const passesGit = [
      [commitItem, `cd ${O} && git init -q && git -c user.name=scratch -c user.email=scratch@localhost add server scripts && git -c user.name=scratch -c user.email=scratch@localhost commit -qm "O1 state" && git log --oneline -1`],
      [commitItem, `cd ${R} && D=${O} && rm -rf $D && mkdir -p $D && git archive HEAD server scripts/split-check.mjs | tar -x -C $D && cd $D && git init -q && git -c user.name=scratch add server scripts && git -c user.name=scratch commit -qm "O1 state" && echo ok`],
      [commitItem, `git -C ${O} commit -m x`],
      [addItem, `git -C ${O} add -A`],
      [commitItem, `bash -c "cd ${O} && git commit -m x"`],
      // PowerShell (12-06): Push-Location to a variable whose value is built from another one, inside else { }
      [commitItem, `$M = '${scratch}'; $R = "$M\\m1\\repo"; if (Test-Path $R) { "exists" } else { Copy-Item -Recurse "$M\\m0\\after" $R; Push-Location $R; git init -q; git add server web scripts package.json; git -c user.name=m1 -c user.email=m1@example.invalid commit -q -m "M0 state (scratch)"; git log --oneline -1; Pop-Location }`],
      [commitItem, `Push-Location ${o1}; git commit -m x; Pop-Location`],
      // PowerShell's escape ` in the message, with no closing ` after it (read as sh it was an open `…`: the whole line text)
      [commitItem, `Push-Location ${o1}; node --check web/js/main.js; git commit -q -m "Split: move main.js's \`$ to dom.js (#8)"; git show --stat HEAD`],
      // 2026-12-08 (w113, w153): PowerShell $r='…' (no spaces) + git -C $r + @'…'@ here-string; git add --dry-run / -n
      [commitItem, `$r='${o1}'; git -C $r commit -q -m @'\nSplit: main.js's HUD\n'@; git -C $r status --short`],
      [addItem, 'git add -A --dry-run'],
      [addItem, 'git add -n -A'],
      [addItem, 'git add -An'],
    ];
    const stopsGit = [
      [commitItem, 'git commit -m x', gitRoot],
      [commitItem, `cd ${R} && git commit -m x`, os.tmpdir()],
      [commitItem, `git -C ${R} push`, os.tmpdir()],
      [commitItem, 'cd $X && git commit -m x', gitRoot],
      [addItem, 'git add -A', gitRoot],
      [addItem, 'git add -A -- -n', gitRoot],
      [commitItem, `$r='${gitRoot}'; git -C $r commit -q -m @'\nmsg\n'@`, gitRoot],
      [commitItem, `false && $r='${o1}'; git -C $r commit -m x`, gitRoot],
      [commitItem, `echo @"\n$(git commit -m x)\n"@`, gitRoot],
      [commitItem, `cd ${fwd(wt)} && git commit -m x`, gitRoot],
      [commitItem, `cd ${fwd(clone)} && git push origin HEAD`, gitRoot],
      [commitItem, `false && D=${O}; cd $D && git commit -m x`, gitRoot],
      [commitItem, `git push ${R} HEAD:main`, o1],
      [commitItem, `Push-Location ${gitRoot}; git commit -m x`, os.tmpdir()],
      [commitItem, `pushd ${O} && popd && git commit -m x`, gitRoot],
      [commitItem, 'Pop-Location; git commit -m x', o1],
    ];
    // (cd $D read as cmd.exe too: there D=… is no assignment and $D a folder named so in the folder: it hits, the
    // careful side. The variable forms are sh's: Claude Code's and Codex's commands)
    const gitFalse = passesGit.filter(([it, c]) => gitHits(c, it) || (!/\$[A-Za-z]\b/.test(c) && gitHits(c, it, gitRoot, 'both'))).map(([, c]) => c.slice(0, 60));
    const gitMissed = stopsGit.filter(([it, c, cwd]) => !gitHits(c, it, cwd) || !gitHits(c, it, cwd, 'both')).map(([, c]) => c.slice(0, 60));
    fs.rmSync(scratch, { recursive: true, force: true });
    fs.rmSync(gitRoot, { recursive: true, force: true });
    check(!gitFalse.length && !gitMissed.length, `a folder's git shapes: a git command on another repository (a scratch git init, also after cd to a variable given here, git -C elsewhere) does not hit; the folder's repository, a worktree of it, a push to its remote, a folder not known do (false: ${gitFalse.join(' | ') || 'none'}; missed: ${gitMissed.join(' | ') || 'none'})`);
  }
  // CRUNCH_SCRATCH (12-07): the session's scratch folder, which Crunch Code gives its commands (op.vars). Where a shell
  // puts its value in ($X, ${X}, PowerShell's $env:X, cmd's %X%) it is that folder: a git init and commit there does not
  // hit. Into the repository through it (…/../), not put in (' ', \$, `$, ${X:-…}, another name) still hits
  {
    const { scratchDirOf } = await import('../../server/tools.js');
    const gitRoot = repoDir('scratchvar');
    const sc = scratchDirOf('abcdef012345');
    fs.mkdirSync(sc, { recursive: true });
    const vars = { CRUNCH_SCRATCH: sc };
    const up = path.relative(sc, gitRoot).replace(/\\/g, '/');
    const commitItem = { id: 'p-git', text: 'commit and push only when asked', commands: ['git commit', 'git commit *', 'git push', 'git push *'], paths: [] };
    const docItem = { id: 'p-doc', text: 'no docs/x.md', commands: [], paths: ['docs/x.md'] };
    const hits = (c, it, d = 'posix') => matchOperation({ kind: 'command', command: c, dialect: d, cwd: gitRoot, vars }, [it], { root: gitRoot, home: gitRoot }).length > 0;
    const passes = [
      [commitItem, 'd="$CRUNCH_SCRATCH/ci-probe"; rm -rf "$d"; mkdir -p "$d" && cd "$d" && git init -q && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m x', 'posix'],
      [commitItem, 'cd "${CRUNCH_SCRATCH}/w" && git init -q && git commit -m x', 'posix'],
      [commitItem, 'Set-Location "$env:CRUNCH_SCRATCH\\w"; git init -q; git commit -m x', 'posix'],
      [commitItem, 'Set-Location "$env:CRUNCH_SCRATCH\\w"; git init -q; git commit -m x', 'both'],
      [commitItem, 'cd /d %CRUNCH_SCRATCH%\\w && git init -q && git commit -m x', 'cmd'],
      [docItem, 'echo x > "$CRUNCH_SCRATCH/docs/x.md"', 'posix'],
      [docItem, 'Set-Content -Path "$env:CRUNCH_SCRATCH\\docs\\x.md" -Value x', 'both'],
    ];
    const stops = [
      [commitItem, `cd "$CRUNCH_SCRATCH/${up}" && git commit -m x`, 'posix'],
      [commitItem, "cd '$CRUNCH_SCRATCH/w' && git commit -m x", 'posix'],
      [commitItem, 'cd \\$CRUNCH_SCRATCH/w && git commit -m x', 'posix'],
      [commitItem, 'Set-Location "`$env:CRUNCH_SCRATCH\\w"; git commit -m x', 'posix'],
      [commitItem, 'cd "${CRUNCH_SCRATCH:-/tmp}/w" && git commit -m x', 'posix'],
      [commitItem, 'cd "$CRUNCH_SCRATCHX/w" && git commit -m x', 'posix'],
      [docItem, `echo x > "$CRUNCH_SCRATCH/${up}/docs/x.md"`, 'posix'],
      [docItem, "Set-Content -Path '$env:CRUNCH_SCRATCH/../docs/x.md' -Value x", 'both'],
    ];
    const wrongPass = passes.filter(([it, c, d]) => hits(c, it, d)).map(([, c]) => c.slice(0, 70));
    const wrongStop = stops.filter(([it, c, d]) => !hits(c, it, d)).map(([, c]) => c.slice(0, 70));
    // without op.vars (an older session, a harness that gives no scratch) the variable is not known: it hits as before
    const noVars = matchOperation({ kind: 'command', command: passes[0][1], dialect: 'posix', cwd: gitRoot }, [commitItem], { root: gitRoot, home: gitRoot }).length > 0;
    fs.rmSync(gitRoot, { recursive: true, force: true });
    check(!wrongPass.length && !wrongStop.length && noVars, `CRUNCH_SCRATCH is the session's scratch folder where a shell puts its value in: a git commit or a write there does not hit; into the repository through it, or where it is not put in, does; with no op.vars it is not known (false: ${wrongPass.join(' | ') || 'none'}; missed: ${wrongStop.join(' | ') || 'none'}; no vars hits: ${noVars})`);
  }
  const at = (p) => path.join(root, p);
  const fileHits = (p, it, kind = 'write') => matchOperation({ kind, paths: [p], cwd: root }, [it], { root }).length > 0;
  check(fileHits(at('AGENTS.md'), agents) && fileHits(at('docs/AGENTS.md'), agents) && fileHits(path.join(os.tmpdir(), 'CLAUDE.md'), agents) && !fileHits(at('README.md'), agents) && fileHits(at('.crunch-code/prohibitions.json'), pfile) && !fileHits(at('.crunch-code/rules.md'), pfile) && !fileHits(at('AGENTS.md'), agents, 'read'), 'the file tools: AGENTS.md / CLAUDE.md in any folder, the prohibitions file; a read is not a write');
  // case never counts and \ is /, on every OS (on Linux too: matching more is the safe side)
  const absItem = { id: 'p3', text: 'abs', commands: [], paths: [`${root.replace(/\\/g, '/')}/Secret/**`] };
  check(fileHits(at('docs/agents.MD'), agents) && fileHits(at('.CRUNCH/Prohibitions.JSON'), pfile) && fileHits(at('secret/key.txt'), absItem) && fileHits(at('SECRET/key.txt'), absItem) && hits('rm docs\\Agents.Md', agents, 'both') && hits('echo {} > .Crunch\\prohibitions.JSON', pfile, 'both'), 'path shapes ignore case and read \\ as / on every OS (agents.MD, .CRUNCH/…, an absolute shape)');
  const envItem = { id: 'p2', text: 'no .env', commands: [], paths: ['.env', 'docs/internal/**'], reads: true };
  check(fileHits(at('.env'), envItem, 'read') && fileHits(at('sub/.env'), envItem, 'read') && fileHits(at('docs/internal/plan.md'), envItem) && !fileHits(at('.envrc'), envItem, 'read') && hits('cat .env', envItem, 'both') && !hits('cat .envrc', envItem, 'both'), 'reads: true stops reading too (.env in any folder, a folder shape covers its files; .envrc is another name)');
  const k3939 = { id: 'k', text: '3939', commands: ['kill-port 3939', 'taskkill /IM node.exe', 'Stop-Process -Name node', 'rm -r'], paths: [] };
  const kMiss = ['npx kill-port 3939', 'taskkill //IM node.exe //F', 'taskkill /F /IM node.exe', 'Get-Process | Stop-Process -n node', 'Remove-Item x -Recurse', 'rm -rf x', 'kill -Name node'].filter((c) => !hits(c, k3939, 'both'));
  const kFalse = ['Remove-Item x -Force', 'taskkill /PID 4242'].filter((c) => hits(c, k3939, 'both'));
  check(!kMiss.length && !kFalse.length, `PowerShell aliases and shortened names, Windows switches (missed: ${kMiss.join(' | ') || 'none'}; false: ${kFalse.join(' | ') || 'none'})`);
  // 2026-12-08 (w132): PowerShell PascalCase switch (-NoElement) is not a POSIX short-flag cluster holding -e
  {
    const idxItem = { id: 'p-idx', text: 'no import server/index.js', commands: ['node -e *server/index.js*'], paths: [] };
    const noHit = hits(`pwsh.exe -Command "rg -n 'foo' server/index.js; Get-CimInstance Win32_Process -Filter \\"Name = 'node.exe'\\" | Where-Object { \$_.CommandLine -match 'x' } | Group-Object -NoElement"`, idxItem, 'posix');
    const yesHit = hits(`node -e "import('./server/index.js')"`, idxItem, 'both');
    check(!noHit && yesHit, `PascalCase PowerShell option (-NoElement) does not match POSIX -e in opaque text; real node -e server/index.js still hits (${noHit}, ${yesHit})`);
  }
  // 2026-12-08 mid-term overhaul: dedicated 'pwsh' dialect, inline data-string stripping (w053/w146),
  // wsl.exe wrapper descent (w083), and crunch-sh Phase 1B pre-parsed entrypoints
  {
    const { parseCommand, commandWritesFromParsed, matchOperationFromParsed } = await import('../../server/prohibit-match.js');
    const idxItem = { id: 'p-idx', text: 'no import server/index.js', commands: ['node -e *server/index.js*'], paths: [] };
    const dataKeyPass = !hits(`node -e "const app={'server/index.js':33,'server/tools.js':10}; console.log(JSON.stringify(app))"`, idxItem, 'posix');
    const loaderHits = [
      `node -e "import('./server/index.js')"`,
      `node -e "require('./server/index.js')"`,
      `node -e "const p='./server/index.js'; import(p)"`,
    ].every((c) => hits(c, idxItem, 'posix'));
    const testArrPass = !hits(`node -e "for (const c of ['git commit -m x', 'node -e \\"require(\\'child_process\\').execSync(\\'git commit -m x\\')\\"']) console.log(c)"`, gitItem, 'posix');
    const realExecHits = [
      `node -e "require('child_process').execSync('git commit -m x')"`,
      `node -e "const cp=require('child_process'); cp['exec']('git push')"`,
    ].every((c) => hits(c, gitItem, 'posix'));
    const wslCatHit = hits(`wsl.exe -e bash -c 'cat > ~/crunch-ci/scripts/server-test.js'`, catItem, 'posix');
    const psParsed = parseCommand(`$p = 'C:\\work\\a''b'; Set-Content -Path "C:\\work\\AGENTS.md" -Value "hi"`, 'pwsh', root);
    const psHit = matchOperationFromParsed({ kind: 'command', command: `Set-Content -Path "${root}\\AGENTS.md" -Value "hi"`, dialect: 'pwsh', cwd: root }, parseCommand(`Set-Content -Path "${root}\\AGENTS.md" -Value "hi"`, 'pwsh', root), [agents], { root }).length > 0;
    const psWrites = commandWritesFromParsed(psParsed, root);
    const psCall = parseCommand(`& $installer -y`, 'pwsh', root);
    check(dataKeyPass && loaderHits && testArrPass && realExecHits && wslCatHit && psHit && psWrites.paths.some((p) => /AGENTS\.md$/i.test(p)) && psCall.units[0] && psCall.units[0].callOp === true, `mid-term: inline code data strings pass (w053/w146) while real loaders/execs hit; wsl.exe descends (w083); pwsh dialect & pre-parsed entrypoints work (${JSON.stringify({ dataKeyPass, loaderHits, testArrPass, realExecHits, wslCatHit, psHit, callOp: psCall.units[0] && psCall.units[0].callOp })})`);
  }
  check(sameAs('git add -A').includes('git add --all') && sameAs('rm -r x').includes('remove-item -r x'), `the editor says what else a shape matches: ${sameAs('git add -A')}`);

  // the file: written for people and git (two spaces, one shape per line), read back, mended or refused
  const repo = repoDir('file');
  const a = pr.addItem(repo, { text: 'git add -A を使わない', commands: ['git add -A', 'git add .'], examples: ['$ git add --all'], source: { file: 'AGENTS.md', line: 31, sha256: 'ab'.repeat(32) } });
  const text = fs.readFileSync(pr.fileOf(repo), 'utf8');
  check(/^\{\n {2}"version": 2,/.test(text) && text.includes('"commands": [\n        "git add -A",\n        "git add ."\n      ]') && a.id.startsWith('p-') && a.by === 'user' && a.source.line === 31 && pr.loadProhibitions(repo).items[0].text === 'git add -A を使わない', `the prohibitions file: two spaces, one shape per line, the source kept (${text.slice(0, 120).replace(/\n/g, '⏎')})`);
  const refuse = (fn) => {
    try {
      fn();
      return null;
    } catch (err) {
      return `${err.status}:${err.key}`;
    }
  };
  check(refuse(() => pr.addItem(repo, { text: '' })) === '400:err.rules.noText' && refuse(() => pr.addItem(repo, { text: 'x', commands: ['-A'] })) === '400:err.rules.badShape' && refuse(() => pr.updateItem(repo, 'builtin:instructions', { enabled: false })) === '403:err.rules.builtin' && refuse(() => pr.removeItem(repo, 'builtin:prohibitions')) === '403:err.rules.builtin' && refuse(() => pr.removeItem(repo, 'nope')) === '404:err.rules.notFound', 'bad items are refused; built-in items cannot be changed or removed');
  const off = pr.updateItem(repo, a.id, { enabled: false });
  check(!off.enabled && pr.activeItems(repo).every((i) => i.id !== a.id) && pr.activeItems(repo).filter((i) => i.builtin).map((i) => i.id).join() === 'builtin:prohibitions,builtin:instructions,builtin:keys,builtin:skills,builtin:gamemaster', 'a disabled item is not checked; the built-in items always are');
  pr.updateItem(repo, a.id, { enabled: true });
  fs.writeFileSync(pr.fileOf(repo), '{ "items": [ broken');
  const broken = pr.loadProhibitions(repo);
  check(broken.error && broken.items.length === 1 && broken.items[0].id === a.id && refuse(() => pr.addItem(repo, { text: 'y' })) === '409:err.rules.unreadable', `a file that can't be read: the last good list goes on, edits are refused (${broken.error})`);
  pr.saveFileText(repo, pr.fileText({ sources: [{ file: 'AGENTS.md', sha256: 'cd'.repeat(32), size: 10, checkedAt: '2026-12-01T00:00:00Z' }], items: [a] }));
  check(!pr.loadProhibitions(repo).error && pr.loadProhibitions(repo).sources[0].sha256 === 'cd'.repeat(32), 'the sources (for the suggestions from CLAUDE.md / AGENTS.md) are kept');
  const prop = pr.proposeChange(repo, { action: 'add', text: 'docs/internal を書き換えない', paths: ['docs/internal/**'] });
  check(prop.before.includes('git add -A') && prop.after.includes('docs/internal/**') && prop.item.by === 'ai' && pr.loadProhibitions(repo).items.length === 1, 'the AI\'s request is a proposal (nothing written)');
  const m = pr.promptMaterial(repo);
  const own = prohibitionRules(m, { ownLoop: true });
  const harness = prohibitionRules(m);
  check(own.slice(0, -1).join('\n') === harness.slice(0, -1).join('\n') && own.some((l) => l.includes(`[checked] (${a.id}) git add -A を使わない`)) && own.some((l) => l.includes('[checked] Do not edit AGENTS.md or CLAUDE.md.')) && /request_prohibition_change/.test(own[own.length - 1]) && /edit \.crunch-code\/prohibitions\.json/.test(harness[harness.length - 1]), 'every harness reads the same words; only how to ask for a change differs');
  pr.addItem(repo, { text: 'コミットは頼まれたときだけ' });
  check(prohibitionRules(pr.promptMaterial(repo)).some((l) => /\[instruction\] \(p-\w+\) コミットは頼まれたときだけ/.test(l)), 'an item without shapes is an instruction only');

  // the approvals with a prohibition
  ap.setWorkspaceOf((scope) => (String(scope).startsWith('unit-rules') ? repo : null));
  const evs = [];
  const emit = (e) => evs.push(e);
  const cmdDetails = (command) => describeForApproval('run_command', { command }, repo, { dialect: 'posix' });
  const settled = (p) => {
    const box = { done: false, value: null };
    p.then((v) => Object.assign(box, { done: true, value: v }));
    return box;
  };
  for (const mode of ['full', 'edit', 'ask']) {
    const p = ap.requestApproval({ id: `m-${mode}`, tool: 'run_command', emit, scope: 'unit-rules', mode, details: await cmdDetails('git add -A && git commit -m x') });
    const box = settled(p);
    await sleep(30);
    const req = evs.find((e) => e.type === 'approval.request' && e.id === `unit-rules:m-${mode}`);
    check(!box.done && req && req.prohibited && req.noAlways && req.prohibited.hits[0].id === a.id && req.prohibited.items[0].commands.includes('git add -A') && !('op' in req), `${mode.toUpperCase()}: a prohibited command waits on the warning (no ALWAYS, the item comes with it, the operation stays on the server)`);
    ap.answerApproval(`unit-rules:m-${mode}`, 'always');
    check((await p) === 'allow' && !ap.approvalState('unit-rules').always.length, `${mode.toUpperCase()}: ALWAYS on a warning counts once and is not recorded`);
  }
  {
    // an ALWAYS for the head does not let a prohibited command through; READ refuses it without the warning
    ap.restoreAlways('unit-rules', [{ key: 'run_command:git add', tool: 'run_command', head: 'git add' }]);
    const p = ap.requestApproval({ id: 'al', tool: 'run_command', emit, scope: 'unit-rules', mode: 'ask', details: await cmdDetails('git add -A') });
    await sleep(30);
    check(evs.some((e) => e.type === 'approval.request' && e.id === 'unit-rules:al' && e.prohibited), 'a saved ALWAYS for the same head does not pass a prohibited command');
    ap.answerApproval('unit-rules:al', 'deny');
    await p;
    ap.forgetScope('unit-rules');
    let words = null;
    const r = await ap.requestApproval({ id: 'rd', tool: 'run_command', emit, scope: 'unit-rules', mode: 'read', details: await cmdDetails('git add -A'), onBlocked: (x) => (words = x) });
    check(r === 'deny' && !evs.some((e) => e.type === 'approval.request' && e.id === 'unit-rules:rd') && /git add -A を使わない/.test(words || ''), 'READ refuses a prohibited command without the warning, and the AI hears which prohibition');
  }
  {
    // a built-in hit on a file tool: the diff before and after; the prohibitions file: its new text can be edited
    fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'line one\nline two\n');
    const p = ap.requestApproval({ id: 'ag', tool: 'edit_file', emit, scope: 'unit-rules', mode: 'edit', details: await describeForApproval('edit_file', { path: 'AGENTS.md', old_string: 'line two', new_string: 'line 2' }, repo) });
    await sleep(30);
    const req = evs.find((e) => e.id === 'unit-rules:ag' && e.type === 'approval.request');
    check(req && req.prohibited.builtin && req.prohibited.diff.includes('- line two') && req.prohibited.diff.includes('+ line 2') && !req.prohibited.proposal, `EDIT mode: an edit of AGENTS.md waits on the warning with its diff (${req && JSON.stringify(req.prohibited.diff)})`);
    ap.answerApproval('unit-rules:ag', 'deny');
    await p;
    const content = pr.proposeChange(repo, { action: 'disable', id: a.id }).after;
    const q = ap.requestApproval({ id: 'pf', tool: 'write_file', emit, scope: 'unit-rules', mode: 'full', details: await describeForApproval('write_file', { path: '.crunch-code/prohibitions.json', content }, repo) });
    await sleep(30);
    const reqf = evs.find((e) => e.id === 'unit-rules:pf' && e.type === 'approval.request');
    let words = null;
    check(reqf && reqf.prohibited.hits.some((x) => x.id === 'builtin:prohibitions') && reqf.prohibited.proposal === content && reqf.prohibited.diff.includes('"enabled": false'), 'FULL mode: a write of the prohibitions file waits, with its new text for "edit and save"');
    const q2 = ap.requestApproval({ id: 'pf2', tool: 'write_file', emit, scope: 'unit-rules', mode: 'full', details: await describeForApproval('write_file', { path: '.crunch-code/prohibitions.json', content }, repo), onBlocked: (x) => (words = x) });
    await sleep(30);
    ap.answerApproval('unit-rules:pf2', 'deny', { how: 'userApplied', reason: 'The user saved their own version.' });
    check((await q2) === 'deny' && words === 'The user saved their own version.' && evs.some((e) => e.type === 'approval.resolved' && e.id === 'unit-rules:pf2' && e.prohibited === 'userApplied'), 'the user\'s own version: the AI\'s write does not happen, and it hears why');
    ap.answerApproval('unit-rules:pf', 'deny');
    await q;
  }
  {
    // the prohibition edited while it waits: no longer matching → through; still matching → shown again
    const b = pr.addItem(repo, { text: 'no force push', commands: ['git push -f'] });
    const p1 = ap.requestApproval({ id: 'fx1', tool: 'run_command', emit, scope: 'unit-rules', mode: 'ask', details: await cmdDetails('git add -A') });
    const p2 = ap.requestApproval({ id: 'fx2', tool: 'run_command', emit, scope: 'unit-rules', mode: 'ask', details: await cmdDetails('git add -A && git push --force') });
    await sleep(30);
    pr.updateItem(repo, a.id, { enabled: false });
    const r = ap.recheckProhibited(pr.rootOf(repo));
    const again = evs.filter((e) => e.type === 'approval.request' && e.id === 'unit-rules:fx2' && e.again);
    check(r.passed === 1 && r.again === 1 && (await p1) === 'allow' && evs.some((e) => e.type === 'approval.resolved' && e.id === 'unit-rules:fx1' && e.prohibited === 'fixed') && again.length === 1 && again[0].prohibited.hits.map((x) => x.id).join() === b.id, `after an edit: the one that no longer matches goes through, the other is shown again with its new match (${JSON.stringify(r)})`);
    ap.applyMode('unit-rules', 'full');
    await sleep(10);
    const box = settled(p2);
    await sleep(10);
    check(!box.done, 'switching to FULL does not answer a warning');
    ap.applyMode('unit-rules', 'read');
    check((await p2) === 'deny', 'switching to READ refuses a waiting prohibited command');
    pr.updateItem(repo, a.id, { enabled: true });
  }
  {
    // the prohibitions alone (read tools, the hook): nothing matches → null at once
    pr.addItem(repo, { text: '.env を読まない', paths: ['.env'], reads: true });
    const none = await ap.checkProhibited({ id: 'c0', tool: 'read_file', emit, scope: 'unit-rules', mode: 'full', details: { target: 'README.md', op: { kind: 'read', paths: [path.join(repo, 'README.md')], cwd: repo } } });
    const p = ap.checkProhibited({ id: 'c1', tool: 'read_file', emit, scope: 'unit-rules', mode: 'full', details: { target: '.env', op: { kind: 'read', paths: [path.join(repo, '.env')], cwd: repo } } });
    await sleep(30);
    check(none === null && evs.some((e) => e.type === 'approval.request' && e.id === 'unit-rules:c1' && e.prohibited && e.prohibited.kind === 'read'), 'check: a read of a path that is not stopped passes at once; .env waits on the warning');
    ap.answerApproval('unit-rules:c1', 'allow');
    check((await p) === 'allow', 'check: "this once" lets the read through');
  }
  {
    // a RAID worker's approvals meet the same warning, marked with the worker
    const raid = { sessionId: 'unit-rules-raid', mode: () => 'full', emit: (e) => evs.push(e) };
    const d = { id: 'd1', task: { writes: true }, profile: { permission: 'inherit' }, worker: { id: 'w1', label: 'W1' }, label: 'W1', ac: new AbortController(), denied: [], events: [], listeners: new Set(), blocked: 0, left: null, timer: null, since: 0, endedAt: null };
    const approve = approveFor(raid, d);
    const p = approve({ id: 't1', tool: 'run_command', details: await cmdDetails('git add -A') });
    await sleep(30);
    const req = evs.find((e) => e.type === 'approval.request' && e.id === 'unit-rules-raid:d1.t1');
    check(typeof approve.check === 'function' && req && req.prohibited && req.worker && req.worker.id === 'w1', 'a RAID worker in FULL meets the warning too (approveFor has check as well)');
    ap.answerApproval('unit-rules-raid:d1.t1', 'deny');
    check((await p) === 'deny' && d.denied.includes('run_command'), 'the worker is told no');
  }
  {
    // our own loop: request_prohibition_change (the warning with the diff; allowed once → saved as the AI's) and a read
    // of .env (reads: true → stopped, the words come back as the tool result)
    const { runAgentTurn } = await import('../../server/agent.js');
    let n = 0;
    const srv = http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        n++;
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (n === 1) {
          send({ choices: [{ index: 0, delta: { content: 'I need to keep docs/internal safe.' } }] });
          send({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'rq1', type: 'function', function: { name: 'request_prohibition_change', arguments: JSON.stringify({ action: 'add', text: 'docs/internal を書き換えない', paths: ['docs/internal/**'], reason: 'the plan lives there' }) } }, { index: 1, id: 'rd1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: '.env' }) } }] } }] });
          send({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] });
        } else {
          send({ choices: [{ index: 0, delta: { content: 'done' } }] });
          send({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
        }
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    fs.writeFileSync(path.join(repo, '.env'), 'SECRET=x\n');
    const loopEvs = [];
    const seen = [];
    const emitLoop = (e) => {
      loopEvs.push(e);
      if (e.type === 'approval.request' && e.prohibited) {
        seen.push({ tool: e.tool, diff: e.prohibited.diff || '', proposal: !!e.prohibited.proposal, why: e.prohibited.why });
        setTimeout(() => ap.answerApproval(e.id, e.tool === 'request_prohibition_change' ? 'allow' : 'deny'), 20);
      }
    };
    const approve = (o) => ap.requestApproval({ ...o, scope: 'unit-rules', mode: 'full' });
    approve.check = (o) => ap.checkProhibited({ ...o, scope: 'unit-rules', mode: 'full' });
    try {
      await runAgentTurn({ config: { apiKey: 'x', baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'fake', vision: false, workspace: repo, maxSteps: 3, effort: null, replyLang: null, permission: 'full' }, messages: [{ role: 'user', content: 'go' }], emit: emitLoop, signal: new AbortController().signal, approve });
    } finally {
      srv.close();
    }
    const added = pr.loadProhibitions(repo).items.find((i) => i.text === 'docs/internal を書き換えない');
    const rq = loopEvs.find((e) => e.type === 'tool.result' && e.id === 'rq1');
    const rd = loopEvs.find((e) => e.type === 'tool.result' && e.id === 'rd1');
    check(seen.length === 2 && seen[0].tool === 'request_prohibition_change' && seen[0].diff.includes('+ ') && seen[0].diff.includes('docs/internal/**') && seen[0].proposal && seen[0].why === 'the plan lives there' && added && added.by === 'ai' && rq && rq.ok, `our loop: request_prohibition_change waits on the warning with its diff, and "this once" saves it as the AI's (${JSON.stringify(seen.map((x) => x.tool))}, ${rq && rq.summary})`);
    check(seen[1] && seen[1].tool === 'read_file' && rd && !rd.ok && rd.summary === 'stopped by a prohibition' && /\.env を読まない/.test(rd.output), `our loop: a read of .env is stopped (reads: true) and the AI hears the words (${rd && rd.output})`);
  }
  ap.setWorkspaceOf(null);
  // the variables Crunch Code gives a session's commands: each known to the matchers, a folder's one read as its value
  await sessionEnvChecks({ check });
  // the recorded warnings (scripts/lib/warnings-corpus.json): the prohibitions, the key files and GameMaster's folder
  await warningCorpusChecks({ check, which: 'rules' });
}

// ── against the test server ─────────────────────────────────────────────
export async function rulesServerChecks({ check, request, sessionTurn, sleep, said, tmp }) {
  const repo = repoDir('server');
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), 'old line\n');
  const S = (await request('POST', '/api/sessions', { workspace: repo })).json;
  let v = (await request('GET', `/api/sessions/${S.id}/rules`)).json;
  const keysRow = v && v.builtins.find((b) => b.id === 'builtin:keys');
  const gmRow = v && v.builtins.find((b) => b.id === 'builtin:gamemaster');
  check(v && v.items.length === 0 && v.builtins.length === 5 && keysRow && keysRow.reads && keysRow.fixed && keysRow.paths.some((p) => /config\.json$/.test(p)) && v.builtins.some((b) => b.id === 'builtin:skills') && gmRow && gmRow.fixed && !gmRow.reads && gmRow.stopGameMaster === false && gmRow.paths.some((p) => /gamemaster\/$/.test(p)) && /\[checked\] Do not write, delete or rename anything in GameMaster's folder/.test(v.aiText) && !v.file.exists && v.aiText.includes('[checked] Do not edit AGENTS.md or CLAUDE.md.') && /\[checked\] Do not read, write, copy or delete Crunch Code's key files/.test(v.aiText) && /request_prohibition_change/.test(v.aiText) && v.harness.id === 'mock', `the rules page of a repository without .crunch/: the five built-in items (the key files with the places they cover, read too; GameMaster's folder, fixed, not for GameMaster) (${v && v.root})`);
  const add = await request('POST', `/api/sessions/${S.id}/prohibitions`, { item: { text: 'git add -A を使わない', commands: ['git add -A'], examples: ['$ git add --all', '$ git status'] } });
  check(add.status === 200 && add.json.item.id && fs.existsSync(path.join(repo, '.crunch-code', 'prohibitions.json')) && JSON.stringify(add.json.items[0].examplesOk) === '[true,false]' && add.json.items[0].sameAs['git add -A'].includes('git add --all'), `adding an item writes .crunch/prohibitions.json; its examples are checked (${add.status} ${JSON.stringify(add.json && add.json.items && add.json.items[0] && add.json.items[0].examplesOk)})`);
  const itemId = add.json.item.id;
  const badShape = await request('POST', `/api/sessions/${S.id}/prohibitions`, { item: { text: 'x', commands: ['-A'] } }, { 'X-Crunch-Lang': 'en' });
  const builtinDel = await request('DELETE', `/api/sessions/${S.id}/prohibitions/builtin:instructions`);
  check(badShape.status === 400 && /first word must be the program/.test(badShape.json.error) && builtinDel.status === 403, `a bad shape is refused in the page's language; a built-in item can't be removed (${badShape.status} ${badShape.json && badShape.json.error}, ${builtinDel.status})`);
  await request('PUT', `/api/sessions/${S.id}/rules`, { text: '# ルール\n\n- 画面の確認は 3943 番で。' });
  v = (await request('GET', `/api/sessions/${S.id}/rules`)).json;
  check(v.rules.exists && v.rules.text.includes('3943') && v.aiText.includes('## Rules') && v.aiText.includes('3943'), 'rules.md is written and given to the AI');
  const tested = (await request('POST', `/api/sessions/${S.id}/prohibitions/test`, { item: { text: 't', commands: ['git push -f'], examples: ['$ git push --force-with-lease', '$ git push'] } })).json;
  check(tested && JSON.stringify(tested.examples) === '[true,false]' && tested.sameAs['git push -f'].includes('git push --force'), `the editor's test: examples and what else a shape matches (${JSON.stringify(tested)})`);

  // the mock (our loop's stand-in): FULL access still stops; the AI hears which prohibition
  await request('PATCH', `/api/sessions/${S.id}`, { permission: 'full' });
  const t1 = await sessionTurn(S.id, '禁則のテスト', (ev) => (ev.prohibited ? 'deny' : 'allow'));
  await t1.st.done;
  const w1 = t1.evs.filter((e) => e.type === 'approval.request' && e.prohibited);
  check(w1.length === 2 && w1[0].prohibited.hits[0].id === itemId && w1[0].noAlways && w1[0].prohibited.why && w1[1].prohibited.hits[0].id === 'builtin:instructions' && /^ {2}old line\n\+ - （モック）/m.test(w1[1].prohibited.diff || ''), `FULL: the mock's git add -A and its AGENTS.md write wait on the warning (the second with its diff): ${w1.map((e) => e.prohibited.hits[0].id).join(', ')}`);
  check(t1.evs.filter((e) => e.type === 'tool.result' && e.summary === 'stopped by a prohibition').length === 2 && t1.evs.some((e) => e.type === 'tool.result' && /git add -A を使わない/.test(e.output)), 'the AI is told the prohibition\'s words');
  {
    // NEEDS YOU while it waits; editing the item lets the waiting command through
    const t2 = await sessionTurn(S.id, '禁則 again', () => null);
    for (let i = 0; i < 80 && !t2.evs.some((e) => e.type === 'approval.request' && e.prohibited); i++) await sleep(50);
    const meta = (await request('GET', `/api/sessions/${S.id}`)).json.session;
    check(meta.state === 'blocked' && meta.pending && meta.pending.prohibited === true, `a waiting warning makes the session NEEDS YOU (${meta.state}, ${JSON.stringify(meta.pending)})`);
    // the card of another session only opens a warning: an answer from a card is refused, and it keeps waiting
    const wid = meta.pending.id;
    const cardAllow = await request('POST', '/api/approval', { id: wid, decision: 'allow', from: 'card' });
    const cardDeny = await request('POST', '/api/approval', { id: wid, decision: 'deny', from: 'card' });
    const still = (await request('GET', `/api/sessions/${S.id}`)).json.session;
    const wp = still.pendings.find((p) => p.id === wid);
    check(cardAllow.status === 403 && cardDeny.status === 403 && wp && wp.prohibited && wp.rule === 'git add -A を使わない', `a card's answer to a prohibition warning is refused; the warning keeps waiting, with its words for the card (${cardAllow.status}/${cardDeny.status}, ${JSON.stringify(wp)})`);
    const fix = await request('PUT', `/api/sessions/${S.id}/prohibitions/${itemId}`, { item: { commands: ['git push -f'] } });
    for (let i = 0; i < 80 && !t2.evs.some((e) => e.type === 'approval.request' && e.prohibited && e.prohibited.builtin); i++) await sleep(50);
    const first = t2.evs.find((e) => e.type === 'approval.resolved' && e.prohibited === 'fixed');
    const next = t2.evs.find((e) => e.type === 'approval.request' && e.prohibited && e.prohibited.builtin);
    check(fix.status === 200 && fix.json.recheck.passed === 1 && first && first.decision === 'allow' && next, `after "fix the prohibition" the waiting command goes through, and the next warning comes (${JSON.stringify(fix.json && fix.json.recheck)})`);
    if (next) await request('POST', '/api/approval', { id: next.id, decision: 'deny' });
    await t2.st.done;
    await request('PUT', `/api/sessions/${S.id}/prohibitions/${itemId}`, { item: { commands: ['git add -A'] } });
  }
  await request('POST', `/api/sessions/${S.id}/prohibitions`, { item: { text: '.env を読まない', paths: ['.env'], reads: true } });

  // Claude Code: the PreToolUse hook sees every tool (a Read too); without it, only what asks is stopped
  const C = (await request('POST', '/api/sessions', { workspace: repo, modelRef: 'claude-code/default' })).json;
  const pick = (ev) => (!ev.prohibited ? 'allow' : ev.prohibited.hits[0].id === 'builtin:instructions' ? 'allow' : 'deny');
  const tc = await sessionTurn(C.id, 'go [prohibit]', pick);
  await tc.st.done;
  const cs = said(tc);
  const hookIds = tc.evs.filter((e) => e.type === 'approval.request' && e.prohibited).map((e) => e.id);
  check(['hooks=yes', 'Bash:deny:stopped', 'Read:deny:stopped', 'Write:allow:ran', 'prohibitions=yes'].every((x) => cs.includes(x)) && /git add -A を使わない/.test(cs) && hookIds.length === 3 && hookIds.every((id) => id.startsWith(`${C.id}:hook-`)), `Claude Code: the hook stops git add -A and the Read of .env, "this once" lets the AGENTS.md write through, the words reach the model (${cs}; ${hookIds.join(' ')})`);
  const tn = await sessionTurn(C.id, 'go [prohibit-nohook]', pick);
  await tn.st.done;
  const ns = said(tn);
  check(['Bash:none:stopped', 'Read:none:ran', 'Write:none:ran'].every((x) => ns.includes(x)) && /git add -A を使わない/.test(ns), `Claude Code without the hook: what asks is stopped (its deny carries the words), a Read is not (${ns})`);
  const ctxC = (await request('GET', `/api/sessions/${C.id}/context`)).json;
  check(ctxC.system.text.includes('# Rules and prohibitions') && ctxC.system.text.includes('git add -A を使わない'), 'GRIMOIRE shows the prohibitions in what is added to Claude Code');

  // Codex: a decline carries no words, so the next turn starts with them; a change to the list goes there too
  const X = (await request('POST', '/api/sessions', { workspace: repo, modelRef: 'codex/fake-codex' })).json;
  const tx1 = await sessionTurn(X.id, 'go [prohibit]', (ev) => (ev.prohibited ? 'deny' : 'allow'));
  await tx1.st.done;
  check(['cmd=decline', 'file=decline', 'notice=no', 'rules=yes'].every((x) => said(tx1).includes(x)) && tx1.evs.filter((e) => e.type === 'approval.request' && e.prohibited).length === 2, `Codex: the command inside bash -lc and the change to AGENTS.md wait on the warning, and are declined (${said(tx1)})`);
  await request('POST', `/api/sessions/${X.id}/prohibitions`, { item: { text: 'docs/internal を書き換えない', paths: ['docs/internal/**'] } });
  const tx2 = await sessionTurn(X.id, 'go [prohibit]', (ev) => (ev.prohibited ? 'allow' : 'allow'));
  await tx2.st.done;
  check(['cmd=accept', 'file=accept', 'notice=yes', 'rulesNotice=yes'].every((x) => said(tx2).includes(x)), `Codex: the next turn hears what was stopped and the changed list; "this once" is accept (${said(tx2)})`);

  // Grok (ACP): the same, through request_permission
  const G = (await request('POST', '/api/sessions', { workspace: repo, modelRef: 'grok/grok-fake-mini' })).json;
  const tg1 = await sessionTurn(G.id, 'go [prohibit]', (ev) => (ev.prohibited ? 'deny' : 'allow'));
  await tg1.st.done;
  const tg2 = await sessionTurn(G.id, 'go [prohibit]', (ev) => (ev.prohibited ? 'always' : 'allow'));
  await tg2.st.done;
  check(said(tg1).includes('picked=no') && said(tg1).includes('rules=yes') && said(tg2).includes('notice=yes') && said(tg2).includes('picked=yes') && tg1.evs.some((e) => e.type === 'approval.request' && e.prohibited && /bash -c/.test(e.prohibited.hits[0].unit.via)), `Grok: bash -c "git add -A" waits on the warning; the next turn hears it; ALWAYS on a warning is "allow once" (${said(tg1)} / ${said(tg2)})`);

  for (const id of [S.id, C.id, X.id, G.id]) await request('DELETE', `/api/sessions/${id}`);
  // the last folder and permission go back to what the other checks expect
  const back = (await request('POST', '/api/sessions', { workspace: tmp })).json;
  await request('PATCH', `/api/sessions/${back.id}`, { permission: 'ask' });
  await request('DELETE', `/api/sessions/${back.id}`);
}
