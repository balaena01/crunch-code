// The ACP agents Crunch Code drives as harnesses: one line each (server/harness/acp-agents.js makes a harness
// module of each line; server/harness/acp.js runs their turns). Data only: no imports, so server/settings.js and
// the test scripts can read the ids.
// Antigravity (`trial: false`) is a regular supported harness checked with the real CLI. The other lines were read
// in each agent's own docs (docs/internal research 2026-12-04), not tried with the real CLI: they are shown with a
// "trial" mark, and their turns, BOSS and model choice are checked with the fake ACP CLI only
// (scripts/fixtures/fake-acp.mjs).
//   id        the provider id (models are "<id>/<model>"): lowercase letters and "-", 2–20 characters
//   label     the name on the screen
//   trial     false: regular supported harness (no trial mark); omitted / true: shown with a "trial" mark
//   bin       the command looked for on PATH and in the installers' folders (bins: more names, tried after it);
//             CRUNCH_<binEnv> points at another file (the tests: the fake ACP CLI)
//   dirs      more folders its installer puts the command in (%NAME% is an environment variable)
//   args      the arguments that start its ACP server on stdio
//   env       variables added for it (Goose asks before tools only with GOOSE_MODE=approve)
//   keep      its own login variables, kept when the others that look secret are left out (server/tools.js safeEnv)
//   install   how to install it: { win, other } (a command or a page)
//   login     the sign-in that opens in a new terminal: { bin?, args }
//   models    the command that lists its models, one per line ("<id>  <label>"); none: only its own default model
//   usage     the command that prints its plan usage as JSON (Antigravity's `agy usage --json`, 1.5.22+)
//   mode      its own permission mode to pin after session/new, the first one it offers (Antigravity: 'default';
//             in 'auto' it runs some tools without asking)
//   version   the arguments that print its version (null: none that is safe to run)
//   checked   the version of the real CLI a turn was tried with (the trial mark stays; the screens say what was tried)
//   works     what was tried with the real CLI and works beyond a plain turn (the screens no longer list it as missing):
//             'steer'   a second session/prompt during a turn (CAPS.steer: TELL NOW reaches the running turn)
//             'equip'   MCP servers in session/new, stdio and HTTP (CAPS.equip: the session's equipment goes to it)
//             'compact' its own /compact command as a prompt (one CRUNCH line in the LOG)
//   backstage { small } — it may be the backstage model when the person chooses it (server/backstage.js); small: its
//             models for the 'auto' steps, used only when acp-agents.js BACKSTAGE_AUTO is true
//   localCwd  true: with a network work folder (\\server\share, \\wsl.localhost\…) its process starts in a local
//             folder (the session's scratch); session/new still gets the work folder (acp.js processCwd)
//   ask       'elicitation': its own question tool reaches the client as elicitation/create when initialize says
//             clientCapabilities.elicitation.form; Crunch Code shows it as a choice card (acp.js, server/questions.js)
// The login is checked over ACP for every one: initialize, then session/list (an agent that is not signed in
// answers -32000, "Authentication required"); nothing to sign in to = signed in.
// Instructions while a turn runs (steer): only the ones whose `works` says so; the others wait for the next turn, as
// for Gemini CLI and Grok Build (CAPS.steer false).
// MCP: GameMaster's tools go to all of them in session/new (an HTTP MCP server); a session's own equipment only to
// the ones whose `works` says 'equip' (server/sessions.js equipWorksFor reads CAPS.equip).

export const ACP_AGENTS = [
  {
    id: 'antigravity',
    label: 'Antigravity',
    trial: false,
    bin: 'agy',
    binEnv: 'ANTIGRAVITY_BIN',
    // agy requires 'true', not '1', to stop --bg-updater from briefly opening a terminal on Windows.
    env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    dirs: ['%LOCALAPPDATA%/agy/bin'],
    // --process-per-session: an HTTP MCP server given in session/new (GameMaster's tools) needs it (docs/ide/extensions/acp)
    args: ['acp', '--process-per-session'],
    keep: /^(GEMINI|GOOGLE|AGY)_/i,
    install: { win: 'irm https://antigravity.google/cli/install.ps1 | iex', other: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' },
    login: { args: ['acp', '--login'] },
    models: ['models'],
    usage: ['usage', '--json'],
    mode: ['default'],
    // tried with the real agy 1.5.23 on 2026-12-04 (two short turns): initialize 0.2 s; session/list answers when
    // signed in; session/new gives models.availableModels (gemini-4-hydrogen-high / xhigh / medium / low on the free
    // tier: no Claude or GPT for this client) and configOptions model / thought_level / mode (mode starts 'default');
    // session/set_model with a "-low" id changes thought_level (config_option_update), per process, so every turn sets it
    // again; a write asks session/request_permission (allow / deny), denied it is not written; `agy models` lines are
    // "<id>\t<label>"; `agy usage --json` takes about 4.5 s.
    // Tried again on 2026-12-04 (five short prompts):
    //   MCP: a stdio server and an HTTP server with an Authorization header (GameMaster's shape), both in session/new,
    //   were called. A call is a tool_call titled "Run mcp_<server>_<tool>", kind 'other', rawInput = the tool's
    //   arguments plus agy's own "toolSummary"; it asks session/request_permission (allow / deny) before it runs.
    //   (Over HTTP it also posts "server/discover" first and tries a GET without the header; an answer of 405 is fine.)
    //   steer: a second session/prompt while the first runs is taken: the first prompt is answered at once (end_turn),
    //   the agent goes on with its work and reads the new words before its next model call (it finished a list, then
    //   answered the new words); everything after that streams under the second prompt.
    //   compact: "/compact" (in its available_commands) alone as the prompt answers end_turn with no text and no
    //   notice of its own; the next call's usage_update.used was smaller (12830 → 11200). usage_update.used is the
    //   size of the last call; session/load says it again.
    // agy 1.5.25 (2026-12-07, no model call): started with a network work folder as its own folder
    // (\\wsl.localhost\Ubuntu\…), session/new answers -32000 "Authentication required" although it is signed in (that
    // read as "not signed in" in Crunch Code); started in a local folder, the same path as session/new's cwd opens.
    // So its process starts in the session's scratch folder then (acp.js processCwd)
    localCwd: true,
    // ask_question (agy 1.5.26, read from the binary on 2026-12-08, no model call): its ACP server (acp/server
    // buildQuestionElicitation, questionAnswersFromElicitation) sends the client elicitation/create { sessionId,
    // toolCallId, requestedSchema } when the client's capabilities say elicitation.form (schema
    // ClientElicitationCapabilities.SupportsForm, json "form"); else it logs "elicitation/create rejected … asking in
    // chat instead" or ends the step: the "Tool execution was canceled" GameMaster saw. The answer is { action,
    // content } (CreateElicitationResult). Not tried with a real call yet
    ask: 'elicitation',
    checked: '1.5.23',
    works: ['steer', 'equip', 'compact'],
    // its "-low" models (thought level low) for the 'auto' steps, if BACKSTAGE_AUTO is ever turned on
    backstage: { small: /-low$/ },
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    bin: 'opencode',
    binEnv: 'OPENCODE_BIN',
    args: ['acp'],
    keep: /^OPENCODE_/i,
    install: { win: 'npm i -g @opencode/cli', other: 'npm i -g @opencode/cli' },
    login: { args: ['auth', 'login'] },
    models: ['models'],
  },
  {
    id: 'kilo',
    label: 'Kilo Code',
    bin: 'kilo',
    bins: ['kilocode'],
    binEnv: 'KILO_BIN',
    args: ['acp'],
    keep: /^KILO(CODE)?_/i,
    install: { win: 'npm i -g @kilocode/cli', other: 'npm i -g @kilocode/cli' },
    login: { args: ['auth', 'login'] },
    models: ['models'],
  },
  {
    id: 'mistral-vibe',
    label: 'Mistral Vibe',
    bin: 'vibe-acp',
    binEnv: 'VIBE_BIN',
    args: [],
    keep: /^(MISTRAL|VIBE)_/i,
    install: { win: 'uv tool install mistral-vibe', other: 'uv tool install mistral-vibe' },
    login: { bin: 'vibe', args: [] },
    mode: ['ask', 'default'],
    version: null,
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    bin: 'copilot',
    binEnv: 'COPILOT_BIN',
    args: ['--acp', '--stdio'],
    keep: /^(COPILOT_|GH_TOKEN$|GITHUB_TOKEN$)/i,
    install: { win: 'npm i -g @github/copilot', other: 'npm i -g @github/copilot' },
    login: { args: ['login'] },
  },
  {
    id: 'command-code',
    label: 'Command Code',
    bin: 'cmdc',
    bins: ['command-code'],
    binEnv: 'COMMAND_CODE_BIN',
    args: ['acp'],
    keep: /^COMMAND_CODE_/i,
    install: { win: 'npm i -g command-code', other: 'npm i -g command-code' },
    login: { args: ['login'] },
    mode: ['default'],
  },
  {
    id: 'cline',
    label: 'Cline',
    bin: 'cline',
    binEnv: 'CLINE_BIN',
    args: ['--acp'],
    keep: /^CLINE_/i,
    install: { win: 'npm i -g cline', other: 'npm i -g cline' },
    login: { args: ['auth'] },
  },
  {
    id: 'goose',
    label: 'Goose',
    bin: 'goose',
    binEnv: 'GOOSE_BIN',
    args: ['acp'],
    env: { GOOSE_MODE: 'approve' },
    keep: /^GOOSE_/i,
    install: { win: 'https://goose-docs.ai/docs/getting-started/installation', other: 'https://goose-docs.ai/docs/getting-started/installation' },
    login: { args: ['configure'] },
  },
  {
    id: 'kimi',
    label: 'Kimi Code',
    bin: 'kimi',
    binEnv: 'KIMI_BIN',
    args: ['acp'],
    keep: /^KIMI_/i,
    install: { win: 'npm i -g @moonshot-ai/kimi-code', other: 'npm i -g @moonshot-ai/kimi-code' },
    login: { args: ['login'] },
  },
  {
    id: 'oh-my-pi',
    label: 'oh-my-pi',
    bin: 'omp',
    binEnv: 'OMP_BIN',
    args: ['acp'],
    keep: /^(OMP|PI)_/i,
    install: { win: 'irm https://omp.sh/install.ps1 | iex', other: 'bun install -g @oh-my-pi/pi-coding-agent' },
    login: { args: ['login'] },
  },
  {
    id: 'qwen',
    label: 'Qwen Code',
    bin: 'qwen',
    binEnv: 'QWEN_BIN',
    args: ['--acp'],
    keep: /^(QWEN|DASHSCOPE|BAILIAN)_/i,
    install: { win: 'npm i -g @qwen-code/qwen-code', other: 'npm i -g @qwen-code/qwen-code' },
    login: { args: [] },
    mode: ['default'],
  },
];

export const ACP_AGENT_IDS = ACP_AGENTS.map((a) => a.id);
