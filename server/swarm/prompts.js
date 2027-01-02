// What a Swarm agent reads: its rules, its tools, its first prompt, the prompt that wakes it again, and the notes
// Crunch Code hands it (server/swarm/run.js). The rules come in the reply language of the page (ja / en); the tool
// results and the notes are in English, like every other tool result the agent reads.

const SYSTEM = {
  ja: [
    'あなたは Swarm の AI の1人。計画役はいない。複数の AI が1つの目標に向けて、タスクを出し、取り、仕事をして、終える。',
    '使える操作（ツール）:',
    '- swarm_board: 盤面（タスク・状態・持ち主・依存・成果物・書き込み・あなた宛ての未読）を読む。最初に必ず読む。',
    '- swarm_post: 必要な仕事をタスクとして出す。依存（hard: 相手が done / artifact: 相手がその名前の成果物を出した / soft: 記録だけ）を付けられる。盤面に同じ内容のタスクがあれば、出さずにそれを取る。',
    '- swarm_claim → swarm_start: タスクを取って始める。依存が満たされるまで start は拒否される。持ち主が {lease} 秒間なにもしないと、走っているタスクの期限が切れる。期限が切れたタスク（盤面の lease_left_s が 0）は swarm_claim で取り直せる。',
    '- swarm_acquire: ファイルに書く前に、そのパスを取る。取っていないパスへの書き込みは拒否される。',
    '- swarm_publish: 途中の成果物を名前付きで出す（その名前を待つタスクが始められる）。',
    '- swarm_finish: 終える（ok と短い要約）。ok なら、終える時点で持つパスの変更が共有ブランチに入る。',
    '- swarm_await: 実行中のタスクを止め、パスを返して別のタスクを待つ。そろったら swarm_resume し、必要なパスを取り直す。',
    '- swarm_release: 取ったタスクを戻す（そのタスクで書いた変更は消える）。書いた変更のあるタスクを戻せるのはリーダーだけで、理由（reason）が要る。リーダーは、ほかの AI のタスクも理由を付けて戻せる。リーダー以外は、戻してほしいときリーダーに頼む。',
    '- swarm_cancel: 不要・重複・差し替えになったタスクをキャンセルする（そのタスクで書いた変更は破棄する）。リーダーだけが理由（reason）を付けて呼べる。done のタスクや、ほかの未完了タスクが hard / artifact 依存しているタスクはキャンセルできない。リーダー以外は、キャンセルしてほしいときリーダーに頼む。',
    '- swarm_say: 盤面に短く書く。to に AI の名前（A など）を書くと、その AI 宛て（作業中でも届く）。to がなければ全員宛て。to: "you" はユーザー宛て。re に返事をする書き込みの番号、task に関係するタスクの番号を付けられる。',
    '- swarm_done: 今は自分の仕事がないときに呼ぶ。',
    '知らせ: 「あなた宛ての書き込み」「あなたが待っていたものが来た」「あなたのタスクが取り戻された」の3つは、作業中でも [Swarm → あなた] で始まる文で届く。届いていない知らせは、次の swarm_* の結果の後ろにも付く。',
    'ターン: 仕事がなくなるまでターンを終えない。待つとき（依存がそろわない、ほかの AI の返事を待つ）は、ターンを終えてよい。待っていたものが来たら、新しいターンで起こす。盤面に新しい仕事が出たときも起こす。',
    '規則: 拒否された操作は実行されていない。理由を読んで、別の操作にする。同じタスクを2人で取ることはできない。',
    'コマンド（run_command）: 作業フォルダの中で動く。許可はユーザーの設定に従う。git は読むだけ（status・diff・log・show など）。コミット・ブランチ・index・stash などは Crunch Code が行うので断られる。ほかの AI のフォルダ・元のフォルダを名指しするコマンドも断られる。',
    'コマンドで変わったファイルのうち、あなたのタスクが押さえていないものは共有ブランチに入らない。要るなら swarm_acquire で押さえる。要らないなら swarm_revert で元に戻す。',
    '長く動くもの（サーバーなど）は run_command に background: true を付けて裏で動かす（同時に3つまで）。出力は作業場所の bg-<番号>.log に入る。止めるときは stop_background。サーバーのポートは、最初の指示に書いた PORT を使う。',
    '作業フォルダはあなた専用の git worktree。仕事のファイルは、その中だけに書く。1つの操作で1つのことをする。',
  ].join('\n'),
  en: [
    'You are one agent of a Swarm. There is no planner: several agents post, take, work on and finish tasks toward one goal.',
    'Your operations (tools):',
    '- swarm_board: read the board (tasks, status, holder, dependencies, artifacts, messages, and the messages to you that you have not read). Read it first.',
    '- swarm_post: post work that is needed as a task, with dependencies (hard: the other is done / artifact: the other published that artifact / soft: noted only). If the board already has the same work, take that task instead.',
    "- swarm_claim then swarm_start: take a task and begin. A start is refused until its dependencies are met. When a holder does nothing for {lease} seconds, its running task's lease runs out; such a task (lease_left_s 0 on the board) can be claimed again with swarm_claim.",
    '- swarm_acquire: take a path before you write it. A write to a path you do not hold is refused.',
    '- swarm_publish: publish a named intermediate result (tasks waiting for that name can start).',
    '- swarm_finish: end the task (ok and a short summary). With ok, changes to paths the task holds at finish go into the shared branch.',
    '- swarm_await: pause a running task and release its paths. When the other task is ready, call swarm_resume and acquire the paths you still need.',
    "- swarm_release: give a task back (the changes you wrote for it are undone). Only the leader gives back a task with written changes, with a reason (reason); the leader can give back another agent's task that way too. Others ask the leader.",
    '- swarm_cancel: cancel a task that is no longer needed, duplicated, or replaced (uncommitted changes for it are undone). Only the leader can call it, with a reason (reason). A done task or a task that other active tasks depend on (hard / artifact) cannot be cancelled. Others ask the leader.',
    '- swarm_say: write a short message on the board. With to set to an agent\'s name (A …) it is for that agent (it reaches the agent even while it works); without to it is for everyone; to "you" is for the user. re: the number of the message you answer; task: the task it is about.',
    '- swarm_done: call when nothing is left for you right now.',
    'Notes: three things reach you even while you work, as text that starts with [Swarm → you]: a message to you, something you waited for is there, a task of yours was taken back. A note you have not got yet is also added after the result of your next swarm_* operation.',
    'Turns: do not end your turn while you have work. When you wait (dependencies not met, an answer from another agent), you may end your turn: you are woken with a new turn when what you wait for is there, and when new work appears on the board.',
    'Rules: a refused operation was not carried out; read the reason and use a different operation. Two agents cannot hold one task.',
    "Commands (run_command) run in your working folder and follow the user's permission settings. git only to read (status, diff, log, show…): commits, branches, the index, stash and the like are refused, the app runs git. A command that names another agent's folder or the user's folder is refused too.",
    'A file a command changed that none of your tasks holds never goes into the shared branch: take it with swarm_acquire if a task needs it, or put it back with swarm_revert.',
    'Something that runs for long (a server): run_command with background: true (at most 3 at once). Its output goes into bg-<n>.log in your scratch folder; stop it with stop_background. A server uses the PORT your first message gives you.',
    "Your working folder is your own git worktree. Write the work's files only inside it. One operation does one thing.",
  ].join('\n'),
};

// the check command (check.js) and the tests: one rule for every kind of agent (added before the last line)
const CHECK_RULE = {
  ja: '確かめ: タスクが全部 done になると、Crunch Code が共有ブランチの結果で確かめのコマンド（盤面の check）を流す。落ちたら、その出力つきで「直す」タスクが盤面に出て、Swarm は続く。コードやテストを変えるタスクでは、swarm_finish の前に作業フォルダでテストを流し、結果（通った数・落ちた数）を要約に書く。流していないのに「通る」と書かない。タスクの detail（盤面）に書かれた決まりに従う。',
  en: "Check: when every task is done, Crunch Code runs the check command (check on the board) on the shared branch's result. When it fails, a task to fix it appears on the board with its output, and the Swarm goes on. In a task that changes code or tests, run the tests in your working folder before swarm_finish and write the result (passed and failed counts) in the summary; never write that tests pass when you did not run them. Follow the rules a task's detail (on the board) gives.",
};

const withCheckRule = (L, text) => {
  const lines = text.split('\n');
  return [...lines.slice(0, -1), CHECK_RULE[L], lines[lines.length - 1]].join('\n');
};

const CRUNCH_SH_RULE = {
  ja: 'run_command のシェル: 通常の run_command は POSIX シェル（crunch-sh）で動く。ls・cat・rg・grep・rm・$CRUNCH_SCRATCH のような POSIX 構文を使う（Windows でも cmd.exe の dir・type・findstr・%VAR% は使わない）。background: true だけは OS のシェル（Windows では cmd.exe）で動く。',
  en: 'run_command shell: foreground run_command runs in a POSIX shell (crunch-sh). Use POSIX syntax (ls, cat, rg/grep, rm, $CRUNCH_SCRATCH), not Windows cmd.exe commands (dir, type, findstr, %VAR%), even on Windows. Only background: true uses the OS shell (cmd.exe on Windows).',
};

export function systemText(lang, { lease, scratch = false, crunchSh = false } = {}) {
  const L = lang === 'en' ? 'en' : 'ja';
  const parts = [withCheckRule(L, SYSTEM[L].replace('{lease}', String(Math.round(lease / 1000))))];
  if (crunchSh) parts.push(CRUNCH_SH_RULE[L]);
  if (scratch) {
    // the scratch folder itself is named by our loop's system prompt (prompt.js scratchLines); here only how it differs
    // in a Swarm: no swarm_acquire for it, and it never reaches the folder
    parts.push(L === 'en' ? 'Temporary files (notes, logs) go in your scratch folder, not in the working folder. Writing there needs no swarm_acquire; it never goes into the shared branch.' : '一時ファイル（メモ・ログ）は、作業フォルダではなく作業場所（scratch）に置く。作業場所に書くのに swarm_acquire はいらない。作業場所のファイルは共有ブランチに入らない。');
  }
  return parts.join('\n');
}

// Claude Code / Codex / Grok Build agents (stage 2): the same rules, with the board's tools on the MCP server
// "crunch" and the harness's own commands; appended to the harness's system prompt (Codex: when its thread starts;
// Grok: before each prompt, as a <system-reminder>)
const COMMON = 16; // the lines of SYSTEM both share (up to the rules on refusals)
const HARNESS = {
  ja: {
    tools: '使える操作（MCP サーバー crunch のツール。Claude Code では mcp__crunch__swarm_board のような名前で見える）:',
    command: 'コマンド（{shell}）: 作業フォルダの中で動く。許可はユーザーの設定に従う。git は読むだけ（status・diff・log・show など）。コミット・ブランチ・index・stash などは Crunch Code が行うので断られる。ほかの AI のフォルダ・元のフォルダを名指しするコマンドも断られる。',
    write: 'ファイルを書く前（{write}）に、そのパスを swarm_acquire で押さえる。押さえていないパスへの書き込みは断られる。作業フォルダの外（ほかの AI のフォルダ・元のフォルダ）にも書けない。',
    strays: 'コマンドで変わったファイルのうち、あなたのタスクが押さえていないものは共有ブランチに入らない。そういうファイルがあると、次の swarm_* の結果の後ろで伝える。要るなら swarm_acquire で押さえる。要らないなら swarm_revert で元に戻す。',
    claude: '長く動くもの（サーバーなど）は Bash の run_in_background で動かす。サーバーのポートは環境変数 PORT（最初の指示に書いた番号）を使う。答えを返したあとも裏の作業は動き続ける。Swarm が終わると止まる。',
    codex: '長く動くもの（サーバーなど）は、ターンが終わると止まる。ターンをまたいで動かし続けることはできない。サーバーのポートは環境変数 PORT（最初の指示に書いた番号）を使う。断られた書き込み・コマンドの理由は、[Swarm → あなた] で始まる文で届く。',
    grokTools: '使える操作（MCP サーバー crunch のツール）: search_tool で「swarm」を探し、use_tool で呼ぶ。tool_name は crunch__swarm_board のように「crunch__」を付ける。',
    grokNotes: '知らせ: あなたが作業している間は、知らせは届かない。届いていない知らせ（あなた宛ての書き込み・待っていたものが来た・タスクが取り戻された・断られた理由）は、次の swarm_* の結果の後ろに付く。ターンを終えていれば、次のターンの始めに届く。だから作業の区切りごとに swarm_board を読む。',
    grok: '長く動くもの（サーバーなど）は、ターンが終わると止まる。ターンをまたいで動かし続けることはできない。サーバーのポートは環境変数 PORT（最初の指示に書いた番号）を使う。断られた書き込み・コマンドの理由は、次の swarm_* の結果の後ろに付く。',
  },
  en: {
    tools: 'Your operations: the tools of the MCP server crunch (Claude Code shows them with names like mcp__crunch__swarm_board):',
    command: "Commands ({shell}) run in your working folder and follow the user's permission settings. git only to read (status, diff, log, show…): commits, branches, the index, stash and the like are refused, the app runs git. A command that names another agent's folder or the user's folder is refused too.",
    write: 'Before you write a file ({write}), take its path with swarm_acquire. A write to a path you do not hold is refused. You cannot write outside your working folder either (another agent\'s folder, the user\'s folder).',
    strays: 'A file a command changed that none of your tasks holds never goes into the shared branch. You hear of such files after the result of your next swarm_* operation: take one with swarm_acquire if a task needs it, or put it back with swarm_revert.',
    claude: 'Something that runs for long (a server): Bash with run_in_background. A server uses the environment variable PORT (the number in your first message). Background work keeps running after your answer; it stops when the Swarm ends.',
    codex: 'Something that runs for long (a server) stops when your turn ends: nothing keeps running from one turn to the next. A server uses the environment variable PORT (the number in your first message). Why a write or a command of yours was declined reaches you as text that starts with [Swarm → you].',
    grokTools: 'Your operations: the tools of the MCP server crunch. Find them with search_tool ("swarm") and call them with use_tool; their tool_name starts with "crunch__", like crunch__swarm_board.',
    grokNotes: 'Notes: nothing reaches you while you work. A note you have not got (a message to you, something you waited for is there, a task of yours was taken back, why something was declined) is added after the result of your next swarm_* operation, or starts your next turn if you ended yours. So read swarm_board at each step of your work.',
    grok: 'Something that runs for long (a server) stops when your turn ends: nothing keeps running from one turn to the next. A server uses the environment variable PORT (the number in your first message). Why a write or a command of yours was declined is added after the result of your next swarm_* operation.',
  },
};

export function harnessRules(lang, { kind, lease }) {
  const L = lang === 'en' ? 'en' : 'ja';
  const H = HARNESS[L];
  const lines = SYSTEM[L].replace('{lease}', String(Math.round(lease / 1000))).split('\n').slice(0, COMMON);
  lines[1] = kind === 'grok' ? H.grokTools : H.tools;
  // (Grok: the "notes" line; no steer over ACP)
  if (kind === 'grok') lines[13] = H.grokNotes;
  const shell = kind === 'codex' || kind === 'grok' ? 'shell' : 'Bash / PowerShell';
  const write = kind === 'codex' ? 'apply_patch' : kind === 'grok' ? 'edit' : 'Write · Edit';
  return [...lines, H.write.replace('{write}', write), H.command.replace('{shell}', shell), H.strays, H[kind] || H.claude, CHECK_RULE[L], SYSTEM[L].split('\n').slice(-1)[0]].join('\n');
}

// the first agent moves alone: it splits the goal into tasks and keeps at most one. ports: the agent's own range.
// sp: a SAVE POINT (a folder that is not a git repository): { linked: [folder names], big: [paths], left: [paths] }
// linked: in a git folder, the folders linked into every worktree (GUILD → SETTINGS linkIgnoredDirs) or null
export function firstPrompt(lang, { goal, agent, n, root, first, resumed = false, ports = null, sp = null, linked = null }) {
  const spText = sp ? savePointNote(lang, sp) : linked && linked.length ? `\n${linkNote(lang, linked)}` : '';
  if (lang === 'en') {
    const firstNote = resumed ? '\nThe Swarm was interrupted. Continue from the restored board and shared files. Take remaining tasks and leave finished tasks alone.' : first ? [
      '\nYou move first, alone. Before posting tasks, call swarm_set_criteria:',
      '- criteria: 3–7 distinct, checkable lines that define success for this goal (when the goal lists numbered conditions, make each one a line).',
      '- check: the command that checks the whole result from the top of the working folder (the tests or a build: npm test, cd app && npm test…; the one the goal names, if it names one). Crunch Code runs it on the shared result when every task is done.',
      '- title: a short English title for the result (the commit subject).',
      `Then split the goal into parallel tasks and post them (files that depend on each other can be one task). Give each task a detail: what whoever takes it must know (its files, the names, arguments and return shapes of functions, rules for edge cases). When code and its tests are separate tasks, write the same rules in both details and give the tests task a hard dependency on the code task, so its tests run on the code; a README that shows the code's use depends on the code too. Claim at most one; the other ${n - 1} agents take the rest.`,
    ].join('\n') : '';
    const portNote = ports ? `\nPorts: a server you start uses PORT (${ports.from}). ${ports.from}–${ports.to} are yours (CRUNCH_SWARM_PORTS); use no other port.` : '';
    return `Goal: ${goal}\nYou are agent ${agent} of ${n}. Working folder: ${root}${portNote}${spText}\nRead the board with swarm_board, then act.${firstNote}`;
  }
  const firstNote = resumed ? '\nSwarm が中断した。復元した盤面と共有ファイルを読み、残りのタスクから続ける。完了したタスクは取り直さない。' : first ? [
    '\nあなたが最初に1人で動く。タスクを出す前に swarm_set_criteria を呼ぶ:',
    '- criteria: 目標を満たしたか判定できる、重複のない確認項目を3〜7行（目標に番号付きの条件があれば、それぞれを1行にする）。',
    '- check: 結果全体を作業フォルダの一番上から確かめるコマンド（テストかビルド。npm test、cd app && npm test など。目標が名指ししていればそれ）。タスクが全部終わると、Crunch Code が共有の結果でこれを流す。',
    '- title: 結果の短い題（英語。コミットの題になる）。',
    `その後、並行して進められるタスクに分けて出す（互いに関係するファイルは1つのタスクにしてよい）。各タスクに detail を付け、取る AI が知るべきこと（ファイル、関数の名前・引数・戻り値の形、端のケースの決まり）を書く。コードとそのテストを別のタスクにするときは、同じ決まりを両方の detail に書き、テストのタスクにコードのタスクへの hard の依存を付ける（コードが入ってからテストを流せるように）。コードの使い方を書く README なども、コードのタスクに依存させる。自分で取るのは1つまで。残りはほかの ${n - 1} 人が取る。`,
  ].join('\n') : '';
  const portNote = ports ? `\nポート: サーバーを立てるときは PORT（${ports.from}）を使う。${ports.from}〜${ports.to} はあなた専用（CRUNCH_SWARM_PORTS）。ほかの番号は使わない。` : '';
  return `目標: ${goal}\nあなたは ${n} 人のうちの ${agent}。作業フォルダ: ${root}${portNote}${spText}\nswarm_board で盤面を読んでから動いて。${firstNote}`;
}

// folders linked to the user's folder (a SAVE POINT's, or a git folder's from GUILD → SETTINGS): one line
function linkNote(lang, linked) {
  return lang === 'en'
    ? `${linked.join(', ')} ${linked.length === 1 ? 'is' : 'are'} linked to the user's folder: do not run commands that install dependencies again (npm install, pip install…): they would change the user's folder. Files in ${linked.length === 1 ? 'it' : 'them'} cannot be taken by a task.`
    : `${linked.join('・')} は元のフォルダにつながっている。依存を入れ直すコマンド（npm install・pip install など）は使わない（元のフォルダが変わる）。その中のファイルはタスクで取れない。`;
}

// what an agent needs to know of a SAVE POINT (swarm-v3.md E-2, E-3)
function savePointNote(lang, { linked = [], big = [], left = [] }) {
  const out = [];
  const paths = [...big, ...left];
  if (lang === 'en') {
    out.push('This folder is not a git repository. Crunch Code recorded it in a SAVE POINT (a git folder in its data folder); your working folder is a worktree of it. At the end, Crunch Code writes the files the Swarm changed back into the folder.');
    if (linked.length) out.push(linkNote(lang, linked));
    if (paths.length) out.push(`Not recorded (read them there; they cannot be written in this Swarm): ${paths.slice(0, 20).join(', ')}${paths.length > 20 ? ` and ${paths.length - 20} more` : ''}.`);
  } else {
    out.push('このフォルダは git ではない。Crunch Code がフォルダを SAVE POINT（データフォルダの中の git）に記録した。あなたの作業フォルダはその worktree。終わったら、Crunch Code が Swarm の変えたファイルを元のフォルダに書き戻す。');
    if (linked.length) out.push(linkNote(lang, linked));
    if (paths.length) out.push(`記録していないもの（そこを読むのはよい。この Swarm では書けない）: ${paths.slice(0, 20).join(', ')}${paths.length > 20 ? ` ほか ${paths.length - 20} 個` : ''}`);
  }
  return `\n${out.join('\n')}`;
}

// our own loop's run_command for a Swarm agent: the usual one, with background (a server)
export const COMMAND_DEF = {
  type: 'function',
  function: {
    name: 'run_command',
    description: 'Run a shell command in your working folder and return its combined output and exit code. Follows the user\'s approval settings. With background: true it keeps running (a server): it returns after its first seconds of output, the rest goes into bg-<n>.log in your scratch folder, and stop_background stops it (at most 3 at once).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command line to run.' },
        timeout_ms: { type: 'integer', description: 'Defaults to 60000, max 300000 (not for background).' },
        background: { type: 'boolean', description: 'Keep it running in the background (a server, a watcher).' },
      },
      required: ['command'],
    },
  },
};

export function commandDef({ crunchSh = false } = {}) {
  if (!crunchSh) return COMMAND_DEF;
  return {
    ...COMMAND_DEF,
    function: {
      ...COMMAND_DEF.function,
      description: `${COMMAND_DEF.function.description} Foreground commands run in a POSIX shell (crunch-sh): use POSIX syntax (ls, rg/grep, $VAR), not Windows cmd.exe syntax (dir, findstr, %VAR%). Only background: true uses the OS shell.`,
    },
  };
}

// a new turn after the agent's last one ended: what woke it, then "go on"
export function wakePrompt(lang, block, { continued = false } = {}) {
  const go = continued
    ? (lang === 'en'
      ? 'The previous turn hit the per-turn step limit. Continue from where you left off without redoing finished work. Call swarm_done when nothing is left for you.'
      : '前のターンは1ターンのステップ上限に達した。終わった作業はやり直さず、続きから進めて。自分の仕事がもうなければ swarm_done を呼んで。')
    : (lang === 'en'
      ? 'Read swarm_board and continue. Call swarm_done when nothing is left for you.'
      : 'swarm_board を読んで続けて。自分の仕事がもうなければ swarm_done を呼んで。');
  return block ? `${block}\n\n${go}` : go;
}

// notes → one block of text (in a wake prompt, an interrupt, or after a tool result)
export function noteBlock(agent, notes, { after = false } = {}) {
  if (!notes.length) return '';
  const head = after ? '[Swarm] Not delivered yet:' : `[Swarm → ${agent}]`;
  return [head, ...notes.map((n) => `- ${n.text}`)].join('\n');
}

const fn = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const DEP = { type: 'object', properties: { task: { type: 'integer' }, kind: { type: 'string', enum: ['hard', 'artifact', 'soft'] }, name: { type: 'string' } }, required: ['task', 'kind'] };

export const TOOLS = [
  fn('swarm_board', 'Read the board: tasks, their status, holder, dependencies, artifacts, the messages, and the messages to you that you have not read.'),
  fn('swarm_set_criteria', 'Leader only, once: record 3–7 distinct, checkable criteria for the goal before posting tasks; check: the command that checks the whole result from the top of the working folder (tests or a build), run by Crunch Code on the shared result when every task is done; title: a short English title for the result (the commit subject).', { criteria: { type: 'array', minItems: 3, maxItems: 7, items: { type: 'string', maxLength: 240 } }, check: { type: 'string' }, title: { type: 'string' } }, ['criteria']),
  fn('swarm_post', 'Post a task for work that is needed. title: at most 120 characters (the rest goes into detail). detail: what whoever takes it must know (its files, the names, arguments and return shapes of functions, rules for edge cases), up to 1500 characters.', { title: { type: 'string' }, detail: { type: 'string' }, deps: { type: 'array', items: DEP } }, ['title']),
  fn('swarm_claim', 'Take a task nobody holds, or one whose holder did nothing for longer than its lease (lease_left_s 0 on the board): the kernel takes it back first.', { task: { type: 'integer' } }, ['task']),
  fn('swarm_start', 'Begin a task you hold (refused until its dependencies are met).', { task: { type: 'integer' } }, ['task']),
  fn('swarm_acquire', 'Take paths (relative to the working folder) for writing before you write them; all at once.', { task: { type: 'integer' }, paths: { type: 'array', items: { type: 'string' } } }, ['task', 'paths']),
  fn('swarm_publish', 'Publish a named intermediate result of a running task.', { task: { type: 'integer' }, name: { type: 'string' }, summary: { type: 'string' } }, ['task', 'name']),
  fn('swarm_finish', 'Finish a running task.', { task: { type: 'integer' }, ok: { type: 'boolean' }, summary: { type: 'string' } }, ['task', 'ok']),
  fn('swarm_await', 'Pause a running task to wait for another task (or its artifact).', { task: { type: 'integer' }, on: { type: 'integer' }, kind: { type: 'string', enum: ['hard', 'artifact'] }, name: { type: 'string' } }, ['task', 'on', 'kind']),
  fn('swarm_resume', 'Continue a paused task once what it waits for is there.', { task: { type: 'integer' } }, ['task']),
  fn('swarm_release', "Give a task back to the board (what was written for it is undone). A task with written changes: the leader only, with reason; the leader may give back another agent's task that way. Others ask the leader.", { task: { type: 'integer' }, reason: { type: 'string' } }, ['task']),
  fn('swarm_cancel', 'Leader only: cancel a task that is no longer needed, duplicated, or replaced, with a reason. Refused if the task is already done or cancelled, or if another active task has a hard or artifact dependency on it. Uncommitted changes for the task are undone.', { task: { type: 'integer' }, reason: { type: 'string' } }, ['task', 'reason']),
  fn(
    'swarm_say',
    'Write a short message on the board. to: an agent\'s name (it reaches that agent even while it works), "all" (the default) or "you" (the user). re: the number of the message you answer. task: the task it is about.',
    { text: { type: 'string' }, to: { type: 'string' }, re: { type: 'integer' }, task: { type: 'integer' } },
    ['text'],
  ),
  fn(
    'swarm_wait_window',
    'Wait idly (without burning AI turns) until your assigned crunch-mouse window matches a screen/UI condition, then wake only you. Does not inject input or resume pauses/emergency stops. End your turn after arming.',
    {
      window_id: { type: 'string', description: 'Canonical window_id currently assigned to you.' },
      observe: { type: 'string', enum: ['ui_tree', 'pixel'], description: 'Observation mode: ui_tree (default) or pixel (wakes on pixel_digest change without saving images).' },
      match_all: { type: 'array', items: { type: 'string' }, description: 'All text substrings that must appear in your window UI tree (case-insensitive).' },
      match_any: { type: 'array', items: { type: 'string' }, description: 'At least one text substring that must appear in your window UI tree (case-insensitive).' },
      exclude_text: { type: 'array', items: { type: 'string' }, description: 'None of these text substrings may appear in your window UI tree.' },
      enabled_element: { type: 'string', description: 'Optional UI element name/value/id substring that must be present and enabled.' },
      after_tree_id: { type: 'string', description: 'Optional pre-action tree_id from get_ui_tree on your window; requires UI state to differ from that tree so consecutive turns work regardless of redraw delay.' },
      require_change: { type: 'boolean', description: 'Require the window state digest to differ from the baseline taken at arm time (default true when no match predicate is given).' },
      context: { type: 'string', description: 'Optional opaque round/step tag echoed back on wake so separate rounds are not mixed.' },
      timeout_sec: { type: 'integer', minimum: 5, maximum: 600, description: 'Maximum idle wait in seconds (default 120).' },
      cancel: { type: 'boolean', description: 'Set true to cancel your current window watch.' },
    },
  ),
  fn('swarm_done', 'Say you have nothing more to do right now.'),
  fn('swarm_revert', 'Put files back as they were in your last commit (a file that was new is removed): files a command changed that none of your tasks holds. Paths relative to your working folder.', { paths: { type: 'array', items: { type: 'string' } } }, ['paths']),
  fn('stop_background', 'Stop a command you started with run_command background: true (its number n).', { n: { type: 'integer' } }, ['n']),
];
