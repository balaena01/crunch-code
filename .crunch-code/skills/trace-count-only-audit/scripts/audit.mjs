import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolated, localDir } from './isolate.mjs';

const args = process.argv.slice(2);
const demo = args.join(' ') === '--demo';
const requireTrue = ok => { if (!ok) throw Error(); };

function* readRecords(until) {
  const root = localDir(process.env.TRACE_SOURCE);
  const dir = localDir(path.join(root, 'trajectories', 'records'));
  for (const name of fs.readdirSync(dir)) {
    if (!/^[a-zA-Z0-9_-]+\.jsonl$/.test(name)) continue;
    const file = path.join(dir, name);
    const st = fs.lstatSync(file);
    requireTrue(st.isFile() && st.nlink === 1);
    if (st.mtimeMs > until || st.birthtimeMs > until) continue;
    const fd = fs.openSync(file, 'r');
    try {
      const data = fs.readFileSync(fd, 'utf8');
      const end = fs.fstatSync(fd);
      requireTrue(end.ino === st.ino && end.size === st.size && end.mtimeMs === st.mtimeMs);
      yield data;
    } finally {
      fs.closeSync(fd);
    }
  }
}

function* examples() {
  for (const [day, content] of [[1, 'sample /home/ExampleUser/project'], [2, 'sample'],
                               [2, 'different'], [4, 'sample']]) {
    const trajectory = { schema_version: '2.0.0', trajectory_id: 'demo' + day + content.length,
      metadata: { created_at: new Date(day * 86400000).toISOString() },
      messages: [{ role: 'user', content }] };
    yield JSON.stringify({ record_type: 'complete', trajectory });
  }
}

function select(data, until, marker) {
  let t;
  for (const line of data.split('\n')) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (row.record_type === 'complete') t = row.trajectory;
    else if (row.schema_version && row.trajectory_id && Array.isArray(row.messages)) t = row;
  }
  if (!t) return;
  const time = Date.parse(t.metadata?.created_at);
  requireTrue(Number.isFinite(time) && Array.isArray(t.messages) && typeof t.trajectory_id === 'string');
  if (time <= until && (!marker || t.messages.some(m =>
    m.role === 'user' && typeof m.content === 'string' && m.content.includes(marker)))) return t;
}

async function audit() {
  const [count, cutoff] = demo ? ['2', '1970-01-04T00:00:00.000Z'] : args;
  const marker = demo ? 'sample' : process.env.TRACE_MARKER;
  const until = Date.parse(cutoff);
  requireTrue(/^[1-9]\d*$/.test(count) && Number.isSafeInteger(+count) &&
    new Date(until).toISOString() === cutoff && until <= Date.now());
  requireTrue(demo || (args.length === 3 && (args[2] === '--marked' ? marker?.trim() :
    args[2] === '--all' && !marker)));

  const load = file => import(pathToFileURL(path.resolve('server/trajectory', file)));
  const { auditTrajectory, remaskTrajectoryPaths } = await load('masker.js');
  const { formatTrajectoryRecords } = await load('exporter.js');
  const { evaluateTrajectoryPolicy } = await load('policy.js');
  const rows = ['stored', 'remasked', 'formatted', 'gate'].map(stage =>
    ({ stage, total: 0, critical: 0, home: 0, mail: 0, otherCritical: 0, advisory: 0 }));
  function tally(row, warnings) {
    row.total++;
    const critical = warnings.filter(w => w.severity === 'critical').map(w => w.kind);
    if (critical.length) row.critical++;
    if (critical.includes('raw_user_path')) row.home++;
    if (critical.includes('email')) row.mail++;
    if (critical.some(k => !['raw_user_path', 'email'].includes(k))) row.otherCritical++;
    if (warnings.some(w => w.severity !== 'critical')) row.advisory++;
  }

  const seen = new Set();
  for (const data of demo ? examples() : readRecords(until)) {
    const t = select(data, until, marker);
    if (!t) continue;
    requireTrue(!seen.has(t.trajectory_id) && seen.size < +count);
    seen.add(t.trajectory_id);
    const masked = remaskTrajectoryPaths(t);
    const after = auditTrajectory(masked, { beforeRemask: t }).warnings;
    const evaluation = evaluateTrajectoryPolicy(t, { overrides: [] });
    const records = formatTrajectoryRecords(masked, 'debug_trace', evaluation);
    requireTrue(records.length === 1);
    const formatted = auditTrajectory(records[0]).warnings;
    tally(rows[0], auditTrajectory(t).warnings);
    tally(rows[1], after);
    tally(rows[2], formatted);
    tally(rows[3], [...after, ...formatted]);
  }
  requireTrue(seen.size === +count);
  if (demo) requireTrue(rows[0].home === 1 && rows[3].critical === 0);
  return [Object.keys(rows[0]).join(' '), ...rows.map(r => Object.values(r).join(' '))].join('\n');
}

if (args.length === 1 && args[0] === '--help') {
  console.log('audit.mjs --demo | COUNT UTC_ISO_MS (--marked | --all)\nTRACE_SOURCE = data directory; --marked requires TRACE_MARKER');
} else {
  try {
    console.log(await isolated(audit));
  } catch {
    process.exitCode = 2;
  }
}
