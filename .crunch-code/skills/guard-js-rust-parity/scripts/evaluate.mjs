import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [root, cwd] = process.argv.slice(2);
if (root === '--help') {
  console.log('Internal JS child of parity.mjs. Takes ROOT CWD and synthetic JSON on stdin.');
  process.exit(0);
}
const temp = process.env.CRUNCH_SCRATCH;
const {touchesDataDir} = await import(pathToFileURL(path.join(root, 'server/tools.js')));
const {skillsHomeWrite} = await import(pathToFileURL(path.join(root, 'server/skills/guard.js')));
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
console.log(JSON.stringify(cases.map(({entry,input}) => entry === 'touchesDataDir'
  ? !!touchesDataDir(input, cwd, temp)
  : !!skillsHomeWrite(entry === 'writesHome' ? {kind:'write', paths:[input], cwd}
    : {kind:'command', command:input, cwd, dialect:'pwsh'}))));
