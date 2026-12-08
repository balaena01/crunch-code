// The mock GameMaster (tests and demos; server/mock.js hands it a GameMaster turn of the mock model). It calls the
// same tools a real model would (server/gm/tools.js through the turn's extra tools), chosen by a mark in the prompt:
//   [gm-create]        creates a session "child" (edit) and sends it "[img:README.md] look" (a quick turn, no BOSS)
//   [gm-boss]          creates a session "boss child" and sends it "[skill-repeat] boss" (it waits for a BOSS)
//                      (title="…" in the prompt names the session instead, task="…" is sent instead: for screenshots;
//                      also for screenshots: say="…" is this turn's answer, note="line|line" is the reading the next
//                      notice turn writes on the card, and then="…" is that notice turn's answer)
//   [gm-full]          creates a session in FULL ACCESS (the user is asked)
//   [gm-delete:<n>]    deletes session #n (the user is asked)
//   [gm-delete-many:<n>:<m>:…]   deletes them with one session_delete (ids: one question for all)
//   [gm-delete-each:<n>:<m>:…]   deletes them one session_delete at a time (as a model that does not use ids);
//                      full=<k>: then sets session #k to FULL ACCESS (another dangerous tool)
//   [gm-set-full:<n>]  sets session #n to FULL ACCESS (the user is asked); then back to ask (no question)
//   [gm-group:<n>]     sets session #n's group via session_set (group="…"; empty removes it from its group)
//   [gm-self]          tries its tools on itself (refused)
//   [gm-list]          sessions_list and boss_list
//   [gm-chara-make]    the studio: characters_list, character_create (name= romaji= ref=<an image in the user's
//                      folder>), character_set (its look and details), character_run trial
//   [gm-chara-look:<id>]   character_read, character_image of cutin-go and of its first reference image
//   [gm-chara-builtin] character_set and character_run on the built-in くじら (refused)
//   [gm-chara-run:<id>:<action>]   character_run (assets=a,b note="…")
//   [gm-folder]        folder_read of the user's default folder (folder=<path> names another of the user's folders),
//                      of its README.md (read=<path> names another file) and of "../" (refused); with
//                      gmdir=<its own folder> in the prompt, a session_create there (refused)
//   [gm-read:<n>]      session_read #n
//   [gm-files]         files_changed (folder=<path> names one of the user's folders; "hunks" asks for the blocks)
//   [gm-commit]        commit_plan (folder=<path>, plan=<base64 of the commits as JSON>)
//   [gm-restart]       server_restart (when: idle; the user is asked first)
//   [gm-send:<n>]      session_send to #n with no party (task="…"; rename="…": its title, required: without it the
//                      tool refuses)
//   [gm-todo-add]      todo_add kind=<later|ask> text="…" (session=<#n>); [gm-todo-list] todo_list;
//   [gm-todo-done:<id>] todo_update done; [gm-todo-remove:<id>] todo_update remove;
//   [gm-todo-tie:<id>:<n>] todo_update working, with session #n
//   [gm-timer-add]     timer_add in=<minutes> | at="…" | every="…", text="…" (session=<#n>, todo=<id>);
//   [gm-timer-list] timer_list; [gm-timer-remove:<id>] timer_remove
//   [gm-deferred-list] deferred_list; [gm-deferred-cancel:<id>] deferred_cancel
//   [gm-notify]        notify_user text="…" (why="…")
//   a notice about a session titled "quiet-probe": the answer is "[quiet]" alone (nothing to tell)
//   (a tool that asks every time answers "Deferred (d…)" at once: server/gm/host.js defer)
//   [gm-folder-add]    folder_add of each path=<path> in the prompt; with "make", then a session_create there
//                      (title "in the new folder")
//   [gm-party]         a PARTY: with "list", workflows_list first (folder=<path>); then a session "party child"
//                      (title="…") and the task "check the release" (task="…") with party { mode=<draft|auto|manual|
//                      swarm|off>, workflow=<id> }. on=<n>: sent to session #n instead (title="…": its title, as the
//                      send needs one). via=create: the party given to session_create, the task sent without one
//   [gm-ci-watch]      ci_watch (folder=<path> sha=<sha>, both optional; one call for each sha=)
//   [gm-wf-read] / [gm-wf-save] / [gm-wf-delete]   workflow_read / workflow_save / workflow_delete with id=<id>
//                      folder=<path>; save: scope=<global|project>, title="…", a fixed workflow of two phases (bad: an
//                      unknown task type; cycle: a task waits for a later one)
//   [gm-instr]         its answer quotes the instructions.md it was given (instructions: "…")
//   [gm-create] notitle   session_create with no title (refused: a title is required)
//   [gm-detail:<n>:<item>]   boss_detail of item <item> of #n (PARTY SELECT: its gate id)
//   [gm-party-read:<n>]      party_read #n
//   [gm-cancel:<n>:<task>]   party_cancel_task (the user is asked every time)
//   TODO items on the prompt ("[Crunch Code: TODO picked by the user]")   its answer lists each (picked: <id> <kind>
//                      <words>) and the words typed after them (typed: "…")
//   a notice ("[Crunch Code → GameMaster]")   reads what each line names: session_read for an end, boss_list,
//                      boss_detail and boss_note ("mock reading: …") for a wait, party_read for a PARTY's problem;
//                      a CI watch's end is quoted (ci-notice: "…"), and so are a deferred approval's answer and the
//                      line of those still waiting (deferred-notice: "…"), the kept notices (kept-notice: "…"), a check
//                      of its report that did not match (check-notice: "…", in front of a user's prompt too), the
//                      nightly tidy (dream-notice: "…") and "Split my notes" (split-notes: "…")
// Its answer quotes every tool result, so a test can read what came back.
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

// a screenshot's words for the next notice turn ([gm-boss] with note= / then=): one at a time, used once
let staged = null;

export async function runMockGm({ prompt, tools, emit, signal, instructions = '' }) {
  const byName = new Map(tools.map((x) => [x.def.function.name, x]));
  let n = 0;
  const lines = [];
  const notice = /\[Crunch Code → GameMaster\]/.test(prompt);
  const shot = notice ? staged : null;
  if (notice) staged = null;
  // the answer a screenshot asks for, instead of the quoted tool results
  // (a notice about a session titled "quiet-probe": nothing to tell, the answer is "[quiet]" alone: server/gm/notify.js)
  // (a notice about a session titled "claim-probe": a report that says its tests passed and names a commit that is not
  // there — for the check of its reports, server/gm/review.js). Only that session's end: the check's own notice names
  // the session too, and must not make the same report again
  const claim = notice ? /^- #(\d+) "claim-probe" ended its turn/m.exec(prompt) : null;
  const said = notice ? (shot && shot.then) || (/quiet-probe/.test(prompt) ? '[quiet]' : claim ? `#${claim[1]} のテストが通りました。コミット 1a2b3c4 を入れました。` : '') : /\[gm-boss\]/.test(prompt) ? (prompt.match(/say="([^"]{1,300})"/) || [])[1] || '' : '';
  const call = async (name, args = {}) => {
    const id = `gm${++n}`;
    emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
    // (a tool that throws answers with its words, as in our loop and over MCP)
    let r;
    try {
      r = byName.has(name) ? await byName.get(name).run(args) : { ok: false, summary: 'unknown', output: `no tool ${name}` };
    } catch (err) {
      r = { ok: false, summary: 'error', output: `${name} failed: ${String((err && err.message) || err)}` };
    }
    const pics = Array.isArray(r.images) ? r.images.map((p) => p && p.path).filter(Boolean) : [];
    emit({ type: 'tool.result', id, ok: r.ok, summary: r.summary, output: String(r.output).slice(0, 4000), ms: 5, ...(pics.length ? { images: pics } : {}) });
    lines.push(`${name}: ${r.ok ? 'ok' : 'refused'} | ${String(r.output)}`);
    return r;
  };
  const json = (r) => {
    try {
      return JSON.parse(r.output);
    } catch {
      return {};
    }
  };
  emit({ type: 'turn.start' });
  emit({ type: 'step.start', step: 1 });
  if (!said) emit({ type: 'text.delta', text: 'GameMaster (mock). ' });
  const mark = (re) => re.exec(prompt);
  // a check of its report that did not match (kept, server/gm/host.js checkReport): quoted, with a user's prompt in
  // front of which it rides too
  if (notice) for (const m of prompt.matchAll(/^- A check of your report: .*$/gm)) lines.push(`check-notice: ${JSON.stringify(m[0].slice(0, 600))}`);
  // (held and kept notices ride in front of the user's next prompt: its marks still act, as a model would. Marks
  // inside data — <session-output>, such as the nightly tidy's list of the user's prompts — are not the user's now)
  const own = prompt.replace(/<session-output[^>]*>[\s\S]*?<\/session-output>/g, '');
  if (notice && !/\[gm-[a-z]/.test(own)) {
    for (const m of prompt.matchAll(/session_read (\S+?)\./g)) await call('session_read', { id: m[1] });
    // a PARTY's problem: party_read once a session
    for (const id of new Set([...prompt.matchAll(/party_read (\S+?);/g)].map((m) => m[1]))) await call('party_read', { id });
    // a CI watch's end: what it was told, for a test to read (server/gm/prompts.js noticeText)
    if (prompt.includes('- CI (GitHub Actions)')) lines.push(`ci-notice: ${JSON.stringify(prompt.slice(prompt.indexOf('- CI (GitHub Actions)')).slice(0, 3000))}`);
    // a deferred approval's answer, and the line of those still on their cards (server/gm/prompts.js noticeText)
    for (const m of prompt.matchAll(/^(- .*your deferred approval .*|Your deferred approvals still on their cards.*)$/gim)) lines.push(`deferred-notice: ${JSON.stringify(m[1].slice(0, 2000))}`);
    // the notices kept to be told together (stage D's digest): the head of that part
    const kept = prompt.indexOf('Kept to tell together');
    if (kept >= 0) lines.push(`kept-notice: ${JSON.stringify(prompt.slice(kept, kept + 300))}`);
    // the nightly tidy of its notes, and "Split my notes" (stage E): what it was asked
    const dream = prompt.indexOf('The nightly tidy of your notes');
    if (dream >= 0) lines.push(`dream-notice: ${JSON.stringify(prompt.slice(dream, dream + 9000))}`);
    const split = prompt.indexOf('The user asks you to split your notes');
    if (split >= 0) lines.push(`split-notes: ${JSON.stringify(prompt.slice(split, split + 1500))}`);
    if (/waits for the user/.test(prompt)) {
      const list = await call('boss_list');
      const items = /"item":"([^"]+)"/.exec(list.output);
      const ses = /"session":\{"n":(\d+)/.exec(list.output);
      if (items && ses) {
        await call('boss_detail', { id: `#${ses[1]}`, item: items[1] });
        const note = shot && shot.note ? shot.note.split('|').join('\n') : 'mock reading: it runs one command in its own folder.\nNothing outside the folder is written.';
        await call('boss_note', { id: `#${ses[1]}`, item: items[1], note });
      }
    }
  } else if (mark(/\[gm-create\]/) || mark(/\[gm-boss\]/)) {
    const boss = /\[gm-boss\]/.test(prompt);
    const named = (prompt.match(/title="([^"]{1,60})"/) || [])[1];
    const task = (prompt.match(/task="([^"]{1,200})"/) || [])[1];
    const group = (prompt.match(/group="([^"]{1,40})"/) || [])[1];
    if (boss) {
      const note = (prompt.match(/note="([^"]{1,400})"/) || [])[1];
      const then = (prompt.match(/then="([^"]{1,300})"/) || [])[1];
      if (note || then) staged = { note: note || '', then: then || '' };
    }
    const c = json(await call('session_create', { ...(/\bnotitle\b/.test(prompt) ? {} : { title: named || (boss ? 'boss child' : 'child') }), permission: 'edit', ...(group ? { group } : {}) }));
    // a screenshot's turn (say=) names the session as a model writes it (#n); tests keep its id
    if (c.id) await call('session_send', { id: said && c.n ? `#${c.n}` : c.id, text: task || (boss ? '[skill-repeat] boss' : '[img:README.md] look'), title: c.title });
  } else if (mark(/\[gm-party\]/)) {
    const arg = (k) => (prompt.match(new RegExp(`\\b${k}=([^\\s"]+)`)) || [])[1] || '';
    const named = (prompt.match(/title="([^"]{1,60})"/) || [])[1];
    const task = (prompt.match(/task="([^"]{1,200})"/) || [])[1] || 'check the release';
    // (agents=<n> models=<ref,ref>: party.swarm)
    const sw = arg('agents') || arg('models') ? { swarm: { ...(arg('agents') ? { agents: Number(arg('agents')) } : {}), ...(arg('models') ? { models: arg('models').split(',') } : {}) } } : {};
    const party = { mode: arg('mode') || 'draft', ...(arg('workflow') ? { workflow: arg('workflow') } : {}), ...sw };
    if (/\blist\b/.test(prompt)) await call('workflows_list', arg('folder') ? { folder: arg('folder') } : {});
    // (on=<n>: the session's title is title="…", as a model passes the current one for more of the same work)
    if (arg('on')) await call('session_send', { id: `#${arg('on')}`, text: task, party, ...(named ? { title: named } : {}) });
    else if (arg('via') === 'create') {
      const c = json(await call('session_create', { title: named || 'party child', permission: 'edit', party }));
      if (c.id) await call('session_send', { id: c.id, text: task, title: c.title });
    } else {
      const c = json(await call('session_create', { title: named || 'party child', permission: 'edit' }));
      if (c.id) await call('session_send', { id: c.id, text: task, party, title: c.title });
    }
  } else if (mark(/\[gm-ci-watch\]/)) {
    // (each sha= is one ci_watch: several commits in one turn)
    const folder = (prompt.match(/folder=(\S+)/) || [])[1];
    const shas = [...prompt.matchAll(/\bsha=([0-9a-f]{7,40})\b/gi)].map((m) => m[1]);
    for (const sha of shas.length ? shas : [null]) await call('ci_watch', { ...(folder ? { folder } : {}), ...(sha ? { sha } : {}) });
  } else if (mark(/\[gm-wf-(read|save|delete)\]/)) {
    // the workflow tools: id=<id> folder=<path>; save: scope=<global|project> (none: left out), title="…", and a fixed
    // workflow of two phases (bad: a task of a type that is not there; cycle: a task that waits for a later one)
    const which = mark(/\[gm-wf-(read|save|delete)\]/)[1];
    const kv = (k) => (prompt.match(new RegExp(`\\b${k}=(\\S+)`)) || [])[1];
    const base = { ...(kv('id') ? { id: kv('id') } : {}), ...(kv('folder') ? { folder: kv('folder') } : {}) };
    if (which === 'read') await call('workflow_read', base);
    else if (which === 'delete') await call('workflow_delete', base);
    else {
      const named = (prompt.match(/title="([^"]{1,80})"/) || [])[1] || 'GameMaster check';
      // (bad and cycle as words of their own, so an id such as gm-wf-bad is not taken for them)
      const word = (w) => new RegExp(`(?:^|\\s)${w}(?=\\s|$)`).test(prompt);
      const phases = [
        { title: 'LOOK', tasks: [{ key: 'scan', type: word('bad') ? 'no-such-type' : 'research', title: 'read the code', spec: 'Read the code for {{objective}}.' }] },
        { title: 'FIX', tasks: [{ key: 'fix', type: 'implement', title: 'make the change', dependsOn: ['scan'] }, { key: 'check', type: 'review', title: 'look it over', count: 2, dependsOn: [word('cycle') ? 'later' : 'fix'] }] },
      ];
      await call('workflow_save', { ...base, ...(kv('scope') ? { scope: kv('scope') } : {}), title: named, description: 'Made by the GameMaster check.', phases });
    }
  } else if (mark(/\[gm-detail:(\d+):([a-z0-9-]+)\]/)) {
    const m = mark(/\[gm-detail:(\d+):([a-z0-9-]+)\]/);
    await call('boss_detail', { id: `#${m[1]}`, item: m[2] });
  } else if (mark(/\[gm-party-read:(\d+)\]/)) {
    await call('party_read', { id: `#${mark(/\[gm-party-read:(\d+)\]/)[1]}` });
  } else if (mark(/\[gm-cancel:(\d+):([a-z0-9]+)\]/)) {
    const m = mark(/\[gm-cancel:(\d+):([a-z0-9]+)\]/);
    await call('party_cancel_task', { id: `#${m[1]}`, task: m[2] });
  } else if (mark(/\[gm-send:(\d+)\]/)) {
    // a task with no party (task="…")
    // (rename="…": its title; without it no title is passed, as a model that forgets it: refused)
    const rename = (prompt.match(/rename="([^"]{1,80})"/) || [])[1];
    await call('session_send', { id: `#${mark(/\[gm-send:(\d+)\]/)[1]}`, text: (prompt.match(/task="([^"]{1,200})"/) || [])[1] || 'look', ...(rename ? { title: rename } : {}) });
  } else if (mark(/\[gm-todo-add\]/)) {
    const kind = (prompt.match(/\bkind=(later|ask)\b/) || [])[1] || 'later';
    const text = (prompt.match(/text="([^"]{1,300})"/) || [])[1] || 'a thing for later';
    const session = (prompt.match(/\bsession=(#?\d+)/) || [])[1];
    await call('todo_add', { kind, text, ...(session ? { session } : {}) });
  } else if (mark(/\[gm-todo-list\]/)) {
    await call('todo_list');
  } else if (mark(/\[gm-todo-done:(t[0-9a-f]{6})\]/)) {
    await call('todo_update', { id: mark(/\[gm-todo-done:(t[0-9a-f]{6})\]/)[1], done: true });
  } else if (mark(/\[gm-todo-remove:(t[0-9a-f]{6})\]/)) {
    await call('todo_update', { id: mark(/\[gm-todo-remove:(t[0-9a-f]{6})\]/)[1], remove: true });
  } else if (mark(/\[gm-todo-tie:(t[0-9a-f]{6}):(\d+)\]/)) {
    const m = mark(/\[gm-todo-tie:(t[0-9a-f]{6}):(\d+)\]/);
    await call('todo_update', { id: m[1], session: `#${m[2]}`, working: true });
  } else if (mark(/\[gm-timer-add\]/)) {
    const arg = (k) => (prompt.match(new RegExp(`\\b${k}="([^"]{1,300})"`)) || prompt.match(new RegExp(`\\b${k}=([^\\s"]+)`)) || [])[1];
    const inMin = arg('in');
    await call('timer_add', { ...(inMin != null ? { in: Number(inMin) } : {}), ...(arg('at') ? { at: arg('at') } : {}), ...(arg('every') ? { every: arg('every') } : {}), text: arg('text') || 'look again', ...(arg('session') ? { session: arg('session') } : {}), ...(arg('todo') ? { todo: arg('todo') } : {}) });
  } else if (mark(/\[gm-timer-list\]/)) {
    await call('timer_list');
  } else if (mark(/\[gm-timer-remove:(tm[0-9a-f]{6})\]/)) {
    await call('timer_remove', { id: mark(/\[gm-timer-remove:(tm[0-9a-f]{6})\]/)[1] });
  } else if (mark(/\[gm-notify\]/)) {
    const text = (prompt.match(/text="([^"]{1,300})"/) || [])[1] || 'please look at #1';
    const why = (prompt.match(/why="([^"]{1,300})"/) || [])[1];
    await call('notify_user', { text, ...(why ? { why } : {}) });
  } else if (mark(/\[gm-deferred-list\]/)) {
    await call('deferred_list');
  } else if (mark(/\[gm-deferred-cancel:(d[0-9a-f]{6})\]/)) {
    await call('deferred_cancel', { id: mark(/\[gm-deferred-cancel:(d[0-9a-f]{6})\]/)[1] });
  } else if (mark(/\[gm-folder-add\]/)) {
    const paths = [...prompt.matchAll(/\bpath=(\S+)/g)].map((m) => m[1]);
    for (const p of paths) await call('folder_add', { path: p });
    if (/\bmake\b/.test(prompt) && paths.length) await call('session_create', { title: 'in the new folder', folder: paths[paths.length - 1], permission: 'edit' });
  } else if (mark(/\[gm-full\]/)) {
    await call('session_create', { title: 'full child', permission: 'full' });
  } else if (mark(/\[gm-delete-many:([\d:]+)\]/)) {
    await call('session_delete', { ids: mark(/\[gm-delete-many:([\d:]+)\]/)[1].split(':').filter(Boolean).map((n) => `#${n}`) });
  } else if (mark(/\[gm-delete-each:([\d:]+)\]/)) {
    for (const n of mark(/\[gm-delete-each:([\d:]+)\]/)[1].split(':').filter(Boolean)) await call('session_delete', { id: `#${n}` });
    const full = (prompt.match(/\bfull=(\d+)/) || [])[1];
    if (full) await call('session_set', { id: `#${full}`, permission: 'full' });
  } else if (mark(/\[gm-delete:(\d+)\]/)) {
    await call('session_delete', { id: `#${mark(/\[gm-delete:(\d+)\]/)[1]}` });
  } else if (mark(/\[gm-set-full:(\d+)\]/)) {
    const k = mark(/\[gm-set-full:(\d+)\]/)[1];
    await call('session_set', { id: `#${k}`, permission: 'full' });
    await call('session_set', { id: `#${k}`, permission: 'ask' });
  } else if (mark(/\[gm-group:(\d+)\]/)) {
    const k = mark(/\[gm-group:(\d+)\]/)[1];
    const g = (prompt.match(/group="([^"]{0,40})"/) || [])[1] ?? '';
    await call('session_set', { id: `#${k}`, group: g });
  } else if (mark(/\[gm-self\]/)) {
    const list = json(await call('models_list'));
    const me = (prompt.match(/self=([0-9a-f]+)/) || [])[1] || '';
    await call('session_send', { id: me, text: 'hello me' });
    await call('session_archive', { id: me });
    if (Array.isArray(list)) lines.push(`models=${list.length}`);
  } else if (mark(/\[gm-chara-make\]/)) {
    const arg = (k) => (prompt.match(new RegExp(`\\b${k}=(\\S+)`)) || [])[1] || '';
    await call('characters_list');
    const made = json(await call('character_create', { name: arg('name') || 'GM Chara', romaji: arg('romaji') || 'GM Chara', refs: arg('ref') ? [arg('ref')] : [] }));
    if (made.id) {
      await call('character_set', { id: made.id, look: 'A red coat with three white stripes on the left sleeve, two round buttons.', details: ['three white stripes on the left sleeve', 'two round buttons'] });
      await call('character_run', { id: made.id, action: 'trial' });
    }
  } else if (mark(/\[gm-chara-look:([a-z0-9-]+)\]/)) {
    const id = mark(/\[gm-chara-look:([a-z0-9-]+)\]/)[1];
    const read = await call('character_read', { id });
    await call('character_image', { id, file: 'cutin-go' });
    const refs = (/"refs":\[("[^"]+")/.exec(String(read.output || '')) || [])[1];
    await call('character_image', { id, file: refs ? JSON.parse(refs) : 'preview.png' });
  } else if (mark(/\[gm-chara-builtin\]/)) {
    await call('character_set', { id: 'kujira', look: 'changed' });
    await call('character_run', { id: 'kujira', action: 'trial' });
  } else if (mark(/\[gm-chara-run:([a-z0-9-]+):([a-z]+)\]/)) {
    const [, id, action] = mark(/\[gm-chara-run:([a-z0-9-]+):([a-z]+)\]/);
    const note = (prompt.match(/note="([^"]{1,200})"/) || [])[1];
    const assets = (prompt.match(/assets=(\S+)/) || [])[1];
    await call('character_run', { id, action, ...(assets ? { assets: assets.split(',') } : {}), ...(note ? { note } : {}) });
  } else if (mark(/\[gm-folder\]/)) {
    const folder = (prompt.match(/folder=(\S+)/) || [])[1];
    await call('folder_read', folder ? { folder } : {});
    await call('folder_read', { ...(folder ? { folder } : {}), path: (prompt.match(/read=(\S+)/) || [])[1] || 'README.md' });
    await call('folder_read', { ...(folder ? { folder } : {}), path: '../' });
    const own = (prompt.match(/gmdir=(\S+)/) || [])[1];
    if (own) await call('session_create', { title: 'in my folder', folder: own });
  } else if (mark(/\[gm-list\]/)) {
    await call('sessions_list');
    await call('boss_list');
  } else if (mark(/\[gm-read:(\d+)\]/)) {
    await call('session_read', { id: `#${mark(/\[gm-read:(\d+)\]/)[1]}` });
  } else if (mark(/\[gm-restart\]/)) {
    await call('server_restart', { when: 'idle' });
  } else if (mark(/\[gm-files\]/)) {
    const folder = (prompt.match(/folder=(\S+)/) || [])[1];
    await call('files_changed', { ...(folder ? { folder } : {}), ...(/\bhunks\b/.test(prompt) ? { hunks: true } : {}) });
  } else if (mark(/\[gm-commit\]/)) {
    // the plan comes from the prompt (base64 of its JSON commits), as a real model would write it
    const folder = (prompt.match(/folder=(\S+)/) || [])[1];
    const plan = (prompt.match(/plan=([A-Za-z0-9+/=_-]+)/) || [])[1];
    let commits = null;
    try {
      commits = JSON.parse(Buffer.from(String(plan || ''), 'base64').toString('utf8'));
    } catch {
      commits = null;
    }
    await call('commit_plan', { folder, commits });
  }
  // [gm-instr]: the instructions.md it was given in this conversation (the newest reminder), for a test to read
  if (/\[gm-instr\]/.test(prompt)) lines.push(`instructions: ${JSON.stringify(String(instructions || '').slice(0, 600))}`);
  // TODO items the user put on the prompt (server/gm/host.js pickText): each one as it came, for a test to read
  if (/\[Crunch Code: TODO picked by the user\]/.test(prompt)) {
    for (const m of prompt.matchAll(/^- (t[0-9a-f]{6}) \[(later|ask)[^\]]*\] (.+)$/gm)) lines.push(`picked: ${m[1]} ${m[2]} ${m[3]}`);
    lines.push(`typed: ${JSON.stringify(prompt.split('</session-output>').pop().trim())}`);
  }
  await sleep(20, signal);
  if (signal && signal.aborted) return;
  const answer = said || `done.\n${lines.join('\n')}`;
  emit({ type: 'text.delta', text: answer });
  emit({ type: 'usage', prompt: 100, completion: 20, cacheHit: 0 });
  emit({ type: 'step.end', step: 1 });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: said ? answer : `GameMaster (mock). ${answer}` }] });
}
