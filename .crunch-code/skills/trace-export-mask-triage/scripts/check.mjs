import { readFileSync, lstatSync, realpathSync, mkdtempSync, rmdirSync } from 'node:fs';
import { resolve, basename, dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const cases = [
  ['raw', 'C:\\Users\\TraceSample\\repo\\a.js'],
  ['raw', 'C://Users//TraceSample//repo//a.js'],
  ['raw', '/mnt/c/Users/TraceSample/repo/a.js'],
  ['raw', '/home/TraceSample/repo/a.js'],
  ['masked', 'C:\\Users\\user_abcdef\\proj_abcdef\\a.js'],
  ['masked', '//wsl/wsl_abcdef/home/user_abcdef/proj_abcdef'],
  ['mixed', '/home/user_abcdef/proj_abcdef C://Users//TraceSample//repo'],
  ['mixed', '//wsl/wsl_abcdef/home/TraceSample/repo'],
  ['mixed', '//wsl/TraceSample/home/user_abcdef/proj_abcdef'],
];
const styles = {
  win: /[a-z]:\\+Users\\+/i, double: /[a-z]:\/{2,}Users\//i,
  forward: /[a-z]:\/Users\//i, mount: /\/mnt\/[a-z]\/Users\//i,
  home: /\/home\//, wsl: /wsl(?:\.localhost|\$)?[\\/]/i,
};
function shape(value) {
  const s = JSON.stringify(value);
  return Object.keys(styles).filter(k => styles[k].test(s)).join('+') || '-';
}

const stages = ['initial', 'detail', 'probeShape', 'check', 'final'];
let report, isolated;
let firstLine = 'Invalid arguments';
function isolate() {
  const root = process.env.CRUNCH_SCRATCH;
  if (!root || !isAbsolute(root) || basename(dirname(root)) !== 'scratch' ||
      !/^[\w-]+$/.test(basename(root)) || relative(resolve(root), realpathSync.native(root))) throw Error();
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error();
    if (dir === dirname(dir)) break;
  }
  isolated = mkdtempSync(join(root, 'trace-'));
  if (relative(isolated, realpathSync.native(isolated)) || lstatSync(isolated).isSymbolicLink()) throw Error();
  for (const key of ['CRUNCH_DATA_DIR', 'TEMP', 'TMP', 'TMPDIR', 'CRUNCH_SCRATCH']) process.env[key] = isolated;
}

try {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean' }, fixtures: { type: 'string' }, record: { type: 'string' }, stage: { type: 'string' },
  } });
  if (values.help) {
    console.log('node check.mjs [--stage initial|detail|probeShape|check|final] [--fixtures cases.json] [--record traj_ID.jsonl]\n' +
      'Run from repository root. Append JSON pairs [raw|masked|mixed, text]. Use TraceSample for each raw identity. Stages require CRUNCH_SCRATCH and emit one JSON line.');
    process.exit(0);
  }
  const { stage } = values;
  if (stage !== undefined) {
    if (!stages.includes(stage)) throw Error();
    report = { stage, count: 0, blocked: 0, reasons: {}, lines: 0, issues: 0, exit: 0 };
    firstLine = 'Scratch isolation failed';
    isolate();
  }
  firstLine = 'Cannot load trajectory modules';
  const moduleUrl = name => pathToFileURL(resolve('server/trajectory', name + '.js')).href;
  const { auditTrajectory, remaskTrajectoryPaths } = await import(moduleUrl('masker'));
  const { exportJsonl } = await import(moduleUrl('exporter'));
  const hits = (v, original = v) => auditTrajectory(v, { beforeRemask: original })
    .criticalWarnings.filter(w => w.kind === 'raw_user_path').length;
  const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  firstLine = 'Invalid fixture input';
  if (values.fixtures) cases.push(...JSON.parse(read(values.fixtures)));
  function row(label, style, input, remasked, status, verdict) {
    if (!report) console.log(label, style, input, remasked, status, verdict);
    else if (stage === 'probeShape') (report.shapes ??= []).push({ label, style });
    else if (stage === 'detail' || (stage === 'check' && status !== '-')) {
      (report.rows ??= []).push({ label, style, input, remasked, status, verdict });
    }
  }
  if (!report) console.log('case style input remasked export verdict');
  function check(label, trace, kind) {
    const masked = remaskTrajectoryPaths(trace);
    const a = hits(trace), b = hits(masked, trace);
    const result = exportJsonl([trace], { format: 'debug_trace', overrides: [] });
    const status = result.ok ? (result.lineCount ? 'OK' : 'EMPTY')
      : result.criticalWarnings?.some(w => w.kind === 'raw_user_path') ? 'BLOCK_PATH' : 'BLOCK_OTHER';
    const verdict = !kind ? 'inspect' :
      /TraceSample/i.test(JSON.stringify(masked) + result.jsonl) ? 'LEAK' :
      kind === 'masked' && (a || b || status === 'BLOCK_PATH') ? 'FALSE_POSITIVE' :
      kind !== 'masked' && !a ? 'MISSED_INPUT' :
      b || status !== 'OK' ? 'inspect' : 'pass';
    if (report) {
      report.count++;
      report.lines += result.lineCount;
      if (!result.ok) {
        report.blocked++;
        const reasons = new Set(result.criticalWarnings.map(w => w.kind === 'raw_user_path' ? w.kind : 'other'));
        if (!reasons.size) reasons.add('other');
        for (const reason of reasons) report.reasons[reason] = (report.reasons[reason] || 0) + 1;
      }
      if (kind ? verdict !== 'pass' : b || status !== 'OK') report.issues++;
    }
    row(label, shape(trace), a, b, status, verdict);
  }
  for (const [i, pair] of cases.entries()) {
    firstLine = 'Invalid fixture pair';
    if (!Array.isArray(pair) || pair.length !== 2) throw Error();
    const [kind, content] = pair;
    if (!['raw', 'masked', 'mixed'].includes(kind) || typeof content !== 'string' ||
        content.includes('TraceSample') !== (kind !== 'masked')) throw Error();
    firstLine = 'Fixture audit or export failed';
    check(kind + (i + 1), { trajectory_id: 'traj_fixture', messages: [{ role: 'user', content }] }, kind);
  }
  if (values.record) {
    firstLine = 'Cannot read or audit matching trajectory';
    const id = basename(values.record, '.jsonl');
    if (!/^traj_[\w-]+$/.test(id) || basename(values.record) !== id + '.jsonl') throw Error();
    let complete;
    function locate(label, item) {
      const a = hits(item), b = hits(remaskTrajectoryPaths(item), item);
      if (a || b || shape(item) !== '-') row(label, shape(item), a, b, '-', 'source');
    }
    for (const [i, line] of read(values.record).split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      const obj = JSON.parse(line);
      const label = 'L' + (i + 1);
      if (hits(line) || shape(line) !== '-') row(label, shape(line), hits(line), '-', '-', 'serialized');
      if (obj.record_type === 'message') locate(label + '.message', obj.message);
      if (obj.record_type === 'complete' || Array.isArray(obj.messages)) {
        complete = obj.trajectory ?? obj;
        if (complete.trajectory_id !== id) throw Error();
        complete.messages.forEach((m, j) => locate(label + '.messages[' + j + ']', m));
        const { messages, ...rest } = complete;
        locate(label + '.other', rest);
      }
    }
    if (complete) check('record', complete);
    else {
      firstLine = 'INCOMPLETE: no final record';
      if (report) throw Error();
      console.log(firstLine);
      process.exitCode = 2;
    }
  }
  if (stage === 'final' && report.issues) {
    firstLine = 'Unresolved audit or export findings';
    throw Error();
  }
} catch {
  if (report) report.firstLine = firstLine;
  else { console.error(firstLine); process.exitCode = 2; }
} finally {
  if (isolated) {
    try { rmdirSync(isolated); }
    catch { report.cleanupFailed = true; report.firstLine ??= 'Temporary directory cleanup failed'; }
  }
  if (report) {
    if (report.firstLine) report.exit = process.exitCode = 1;
    console.log(JSON.stringify(report));
  }
}
