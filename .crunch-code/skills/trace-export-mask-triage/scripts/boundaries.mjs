import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
if (args.length) {
  console.log('Usage: node boundaries.mjs [--help]\nRun at repository root. Synthetic homes only. Exit 1 for changed suffixes or exposed names, 2 for setup errors.');
  process.exitCode = args.length === 1 && args[0] === '--help' ? 0 : 2;
} else {
  try {
    const { TrajectoryMasker } = await import(pathToFileURL(resolve('server/trajectory/masker.js')));
    const head = 'TraceSample', tail = 'TraceTail';
    const spaced = head + ' ' + tail;
    const cases = [
      ['ja', head, head, ' は作業場所です。'],
      ['en', head, head, ' is the working directory.'],
      ['space', spaced, spaced, ' is the root.'],
      ['legacy', spaced, 'user_abcdef ' + tail, ' is the root.'],
      ['legacy-dir', spaced, 'user ' + tail, '/work/sample/keep.js'],
      ...[',', '; ', '$', '!'].map(sep => {
        const name = head + sep + tail;
        return ['sep-' + sep.trim(), name, name, '/work/sample/keep.js'];
      }),
    ];
    console.log('case\tkeep\tlost\tleft\tend');
    let issues = 0;
    for (const [id, username, account, suffix] of cases) {
      const homeDir = '/home/' + username;
      const masker = new TrajectoryMasker({ noHostContext: true, homeDir, username });
      const input = 'note /home/' + account + suffix;
      const output = masker.maskText(input);
      // Project directories may change. Compare only the file name in that case.
      const end = suffix.startsWith('/') ? 'keep.js' : suffix;
      const words = end.trim().split(' ');
      const lost = words.filter(word => !output.includes(word));
      const left = [head, tail].filter(part => output.toLowerCase().includes(part.toLowerCase()));
      const intact = output.endsWith(end);
      if (left.length || !intact) issues++;
      console.log([id, words.join(' '), lost.join(' ') || '-', left.join(' ') || '-', intact ? 'OK' : 'CHANGED'].join('\t'));
    }
    console.log(`cases=${cases.length} issues=${issues}`);
    if (issues) process.exitCode = 1;
  } catch {
    console.error('Boundary check failed. Check repository root and TrajectoryMasker.');
    process.exitCode = 2;
  }
}
