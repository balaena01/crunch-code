// The mock GameMaster (tests and demos; server/mock.js hands it a GameMaster turn of the mock model). It calls the
// same tools a real model would (server/gm/tools.js through the turn's extra tools), chosen by a mark in the prompt:
//   [gm-create]        creates a session "child" (edit) and sends it "[img:README.md] look" (a quick turn, no BOSS)
//   [gm-boss]          creates a session "boss child" and sends it "[skill-repeat] boss" (it waits for a BOSS)
//                      (title="…" in the prompt names the session instead: for screenshots)
//   [gm-full]          creates a session in FULL ACCESS (the user is asked)
//   [gm-delete:<n>]    deletes session #n (the user is asked)
//   [gm-set-full:<n>]  sets session #n to FULL ACCESS (the user is asked); then back to ask (no question)
//   [gm-self]          tries its tools on itself (refused)
//   [gm-list]          sessions_list and boss_list
//   [gm-folder]        folder_read of the user's default folder, of its README.md (read=<path> names another file)
//                      and of "../" (refused); with
//                      gmdir=<its own folder> in the prompt, a session_create there (refused)
//   [gm-read:<n>]      session_read #n
//   a notice ("[Crunch Code → GameMaster]")   reads what each line names: session_read for an end, boss_list and
//                      boss_detail for a wait
// Its answer quotes every tool result, so a test can read what came back.
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

export async function runMockGm({ prompt, tools, emit, signal }) {
  const byName = new Map(tools.map((x) => [x.def.function.name, x]));
  let n = 0;
  const lines = [];
  const call = async (name, args = {}) => {
    const id = `gm${++n}`;
    emit({ type: 'tool.call', id, name, args: JSON.stringify(args) });
    const r = byName.has(name) ? await byName.get(name).run(args) : { ok: false, summary: 'unknown', output: `no tool ${name}` };
    emit({ type: 'tool.result', id, ok: r.ok, summary: r.summary, output: String(r.output).slice(0, 4000), ms: 5 });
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
  emit({ type: 'text.delta', text: 'GameMaster (mock). ' });
  const mark = (re) => re.exec(prompt);
  if (/\[Crunch Code → GameMaster\]/.test(prompt)) {
    for (const m of prompt.matchAll(/session_read (\S+?)\./g)) await call('session_read', { id: m[1] });
    if (/waits for the user/.test(prompt)) {
      const list = await call('boss_list');
      const items = /"item":"([^"]+)"/.exec(list.output);
      const ses = /"session":\{"n":(\d+)/.exec(list.output);
      if (items && ses) await call('boss_detail', { id: `#${ses[1]}`, item: items[1] });
    }
  } else if (mark(/\[gm-create\]/) || mark(/\[gm-boss\]/)) {
    const boss = /\[gm-boss\]/.test(prompt);
    const named = (prompt.match(/title="([^"]{1,60})"/) || [])[1];
    const c = json(await call('session_create', { title: named || (boss ? 'boss child' : 'child'), permission: 'edit' }));
    if (c.id) await call('session_send', { id: c.id, text: boss ? '[skill-repeat] boss' : '[img:README.md] look' });
  } else if (mark(/\[gm-full\]/)) {
    await call('session_create', { title: 'full child', permission: 'full' });
  } else if (mark(/\[gm-delete:(\d+)\]/)) {
    await call('session_delete', { id: `#${mark(/\[gm-delete:(\d+)\]/)[1]}` });
  } else if (mark(/\[gm-set-full:(\d+)\]/)) {
    const k = mark(/\[gm-set-full:(\d+)\]/)[1];
    await call('session_set', { id: `#${k}`, permission: 'full' });
    await call('session_set', { id: `#${k}`, permission: 'ask' });
  } else if (mark(/\[gm-self\]/)) {
    const list = json(await call('models_list'));
    const me = (prompt.match(/self=([0-9a-f]+)/) || [])[1] || '';
    await call('session_send', { id: me, text: 'hello me' });
    await call('session_archive', { id: me });
    if (Array.isArray(list)) lines.push(`models=${list.length}`);
  } else if (mark(/\[gm-folder\]/)) {
    await call('folder_read');
    await call('folder_read', { path: (prompt.match(/read=(\S+)/) || [])[1] || 'README.md' });
    await call('folder_read', { path: '../' });
    const own = (prompt.match(/gmdir=(\S+)/) || [])[1];
    if (own) await call('session_create', { title: 'in my folder', folder: own });
  } else if (mark(/\[gm-list\]/)) {
    await call('sessions_list');
    await call('boss_list');
  } else if (mark(/\[gm-read:(\d+)\]/)) {
    await call('session_read', { id: `#${mark(/\[gm-read:(\d+)\]/)[1]}` });
  }
  await sleep(20, signal);
  if (signal && signal.aborted) return;
  const answer = `done.\n${lines.join('\n')}`;
  emit({ type: 'text.delta', text: answer });
  emit({ type: 'usage', prompt: 100, completion: 20, cacheHit: 0 });
  emit({ type: 'step.end', step: 1 });
  emit({ type: 'turn.end', messages: [{ role: 'assistant', content: `GameMaster (mock). ${answer}` }] });
}
