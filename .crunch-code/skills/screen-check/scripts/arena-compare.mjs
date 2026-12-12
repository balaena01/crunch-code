import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parseArgs as timeline, captureTools, makeCopy, shootOne, ffmpeg } from './timeline.mjs';

const effects = 'idle,taps,raid,chant,litecast,release,clear,calm,wait';
const widths = { desk: '--desk', narrow: '--size', phone: '--phone' };
const mark = (name) => ['litecast', 'release'].includes(name) ? '* ' + name : name;
const usage = `Usage: node scripts/arena-compare.mjs [--dry-run] [--port 3949]
  --scenes ${effects}
  --widths desk,narrow,phone
Run from the repository. Requires CRUNCH_SCRATCH, git, tar, Chrome/Edge and ffmpeg.
HEAD vs working tree. Saves before.json, after.json, comparison.md and sheet-<scene>.png.
* Review litecast and release even if FPS is unchanged.`;

// Runs in the test page. Hook a real draw after the frame limiter, not the browser's animation clock.
async function probe(name) {
  const { Arena } = await import('/js/arena.js');
  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  async function until(test) {
    for (let i = 0; i < 100; i++) {
      if (test()) return;
      await sleep(50);
    }
    throw Error('ARENA did not reach ' + name);
  }
  let a, draws = 0, calm = 0, thirty = 0, checks = 0, last = 0;
  const proto = Arena.prototype, target = proto.targetStep, draw = proto.syncTapHint;
  proto.targetStep = function () {
    const step = target.call(this);
    if (this.c.id === 'arena') {
      a = this;
      const now = performance.now();
      if (last) {
        if (step >= 0.095) calm += now - last;
        if (Math.abs(step - (1 / 30 - 0.004)) < 0.001) thirty += now - last;
        checks += now - last;
      }
      last = now;
    }
    return step;
  };
  proto.syncTapHint = function (dt) {
    if (this === a) draws++;
    return draw.call(this, dt);
  };
  await until(() => a && a.isDrawing() && a.scene === 'idle');
  const r = a.c.getBoundingClientRect();
  if (!r.width || !r.height || r.right <= 0 || r.left >= innerWidth || r.top >= innerHeight || r.bottom <= 0)
    throw Error('ARENA is outside the viewport');
  let timer;
  if (name === 'taps' || name === 'calm') {
    if (name === 'calm') a.density = 0.25;
    const tap = () => a.click({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    tap();
    timer = setInterval(tap, 100);
  } else if (name === 'raid') {
    a.workflowStart({ id: 'w', phases: [{ id: 'p', title: 'Test', members: [{ id: 'm', label: 'Test' }] }] });
    a.workflowUpdate({ id: 'w', phaseId: 'p', memberId: 'm', status: 'running' });
  } else if (name === 'clear') {
    a.showResult({ time: 20, ttft: 1, tokIn: 5000, tokOut: 300, tokThink: 200, cacheRate: 0.8, tools: 5, raid: true, dopa: 500, rank: 'A' });
  } else if (name === 'wait') {
    a.thinkStart();
    a.setScene('think');
    await sleep(900);
  } else if (name !== 'idle') {
    if (name === 'litecast') a.density = 0.35;
    a.toolCall({ id: 'test', name: 'Bash', args: '{}' }, { level: 1 });
    a.request('tool');
    await until(() => a.tl.cur?.phase === 'work');
    a.tl.cur.workStart = a.t - 21;
    await until(() => a.tl.cur?.grand >= 3);
    if (name === 'release') {
      a.toolResult({ id: 'test', ok: true, summary: 'ok', output: 'ok' });
      await until(() => a.spells.length > 0);
    }
  }
  draws = calm = thirty = checks = last = 0;
  const start = performance.now();
  await sleep(name === 'release' ? 350 : 1200);
  const ms = performance.now() - start;
  clearInterval(timer);
  if (!draws || !checks) throw Error('No ARENA draws');
  const round = n => Math.round(n * 10) / 10;
  return { fps: round(draws * 1000 / ms), draws, ms: round(ms), calmPct: round(100 * calm / checks),
    wait30Pct: round(100 * thirty / checks), scene: a.scene, density: a.density,
    crop: [r.width / innerWidth, r.height / innerHeight, r.left / innerWidth, r.top / innerHeight] };
}

function sheet(o, name, rows) {
  const args = rows.flatMap(row => ['-i', path.join(o.out, row.png)]);
  const filters = rows.map(({ crop: [w,h,x,y] }, i) =>
    `[${i}:v]crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},scale=480:400:force_original_aspect_ratio=decrease,pad=480:400:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`);
  const labels = rows.map((_, i) => '[v' + i + ']').join('');
  const layout = rows.map((_, i) => `${i % 2 * 484}_${Math.floor(i / 2) * 404}`).join('|');
  filters.push(`${labels}xstack=inputs=${rows.length}:layout=${layout}:fill=gray`);
  ffmpeg(o, [...args, '-filter_complex', filters.join(';'), '-frames:v', '1', path.join(o.out, 'sheet-' + name + '.png')]);
}

async function main() {
  const str = { type: 'string' }, flag = { type: 'boolean' };
  const { values: v } = parseArgs({ options: { help: flag, 'dry-run': flag, scenes: str, widths: str, port: str } });
  if (v.help) return console.log(usage);
  function select(value, all) {
    const list = value?.split(',') ?? all;
    if (new Set(list).size !== list.length || list.some(x => !all.includes(x))) throw Error('Choose distinct values from ' + all);
    return list;
  }
  const scenes = select(v.scenes, effects.split(','));
  const sizes = select(v.widths, Object.keys(widths));
  const scratch = process.env.CRUNCH_SCRATCH;
  if (!scratch || !path.isAbsolute(scratch)) throw Error('Set CRUNCH_SCRATCH to your session folder');
  const base = fs.realpathSync(scratch);
  const o = timeline(['--out', base, '--port', v.port ?? '3949',
    ...sizes.flatMap(s => s === 'narrow' ? ['--size', '1000x700'] : [widths[s]])]);
  for (const [i, size] of o.sizes.entries()) {
    console.log(`HEAD → working tree | ${sizes[i]} ${size.width}x${size.height} | ${scenes.map(mark).join(', ')}`);
  }
  for (const s of ['litecast', 'release']) if (!scenes.includes(s)) console.log('* skipped: ' + s);
  if (v['dry-run']) return console.log('dry run: ' + scenes.length * sizes.length * 2 + ' captures, nothing started');
  o.out = fs.mkdtempSync(path.join(base, 'arena-'));
  console.log(o.out);
  const tmp = path.join(o.out, 'temp');
  fs.mkdirSync(tmp);
  Object.assign(process.env, { TEMP: tmp, TMP: tmp, TMPDIR: tmp, CRUNCH_BROWSER_PROFILES: path.join(o.out, 'profiles'),
    CRUNCH_KERNEL_FETCH: 'off', CRUNCH_USAGE_AUTO: 'off', CRUNCH_UPDATE_CHECK: 'off' });
  ffmpeg(o, ['-version']);
  const lib = await captureTools(o.root);
  const copy = fs.mkdtempSync(path.join(tmp, 'crunch-arena-'));
  lib.keep.dirs.add(copy);
  const rows = [];
  try {
    await makeCopy(o.root, 'HEAD', copy);
    for (const [side, root, port] of [['before', copy, o.port], ['after', o.root, o.port + 1]]) {
      const results = [];
      for (const name of scenes) for (const size of o.sizes) {
        const dir = path.join(o.out, name, size.label);
        fs.mkdirSync(dir, { recursive: true });
        console.log(side, name, size.label);
        const row = { name, width: size.label, png: path.relative(o.out, path.join(dir, side + '-00.png')) };
        const scenario = async ({ E }) => Object.assign(row, await E(`(${probe})(${JSON.stringify(name)})`));
        const { errors } = await shootOne({ o, side, size, root, port, scenario, lib, times: [0], dir });
        row.pageErrors = errors.length;
        if (errors.length) process.exitCode = 1;
        results.push(row);
        fs.writeFileSync(path.join(o.out, side + '.json'), JSON.stringify(results, null, 2));
      }
      rows.push(results);
    }
  } finally {
    await lib.keep.removeDir(copy);
  }
  const lines = ['HEAD → working tree. Sheet rows: ' + sizes.join(', ') + '. Left: HEAD. Right: working tree.',
    'Review litecast and release. Skipped: ' + (['litecast','release'].filter(s => !scenes.includes(s)).join(', ') || 'none'),
    '', '| Scene | Width | FPS | CALM % | 30fps % | Page errors |', '|---|---|---|---|---|---|'];
  const pairs = rows[0].map((a,i) => {
    const b = rows[1][i];
    const cells = ['fps','calmPct','wait30Pct','pageErrors'].map(k => a[k] + ' → ' + b[k]);
    lines.push('| ' + [mark(a.name), a.width, ...cells].join(' | ') + ' |');
    return [a,b];
  });
  console.log(lines.join('\n'));
  fs.writeFileSync(path.join(o.out, 'comparison.md'), lines.join('\n') + '\n');
  for (const name of scenes) sheet(o, name, pairs.filter(([a]) => a.name === name).flat());
  console.log('Saved ' + o.out);
}

await main().catch(err => { console.error(err.message); process.exitCode = 1; });
process.exit(process.exitCode || 0);
