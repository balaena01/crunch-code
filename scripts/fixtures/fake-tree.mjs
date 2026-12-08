// A command tree for the STOP tests (scripts/harness-abort-test.mjs), started by the fake CLIs (fake-claude.mjs,
// fake-codex.mjs, fake-acp.mjs) for "[spawn-tree]" / "[spawn-tree-stuck]" in the prompt:
//   the CLI starts a shell (cmd.exe on Windows, sh elsewhere: the child), and the shell starts a long command (node
//   running this file with --grandchild: the grandchild), as a CLI runs a test run through its shell tool. The
//   grandchild writes { cli, child, grandchild } process ids to <CRUNCH_SCRATCH>/tree-pids.json, then only waits.
// The shell matters: a process Node starts is ended with it on Windows (libuv puts it in a job that is closed when
// Node exits), so a node-only tree never shows the problem; a command under cmd.exe or bash keeps running when the
// shell or the CLI is killed, as the test run under Claude Code's bash did (TODO t4dbfe8).
// dropChild(): what a CLI does on an interrupt that ends only its shell: the command under it keeps running
// A stuck CLI ("[spawn-tree-stuck]") starts one more tree when the interrupt comes (name 'tree-pids-late.json'):
// processes that were not there when the STOP listed the tree
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);

export const pidsFile = (dir, name = 'tree-pids.json') => path.join(dir || process.cwd(), name);

// node fake-tree.mjs --grandchild <file> <cli pid>: the long command
if (process.argv[2] === '--grandchild') {
  fs.writeFileSync(process.argv[3], JSON.stringify({ cli: Number(process.argv[4]), child: process.ppid, grandchild: process.pid }));
  setInterval(() => {}, 1000);
}

const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`;

export function startTree(dir = process.env.CRUNCH_SCRATCH, name = 'tree-pids.json') {
  const line = [process.execPath, SELF, '--grandchild', pidsFile(dir, name), process.pid].map(quote).join(' ');
  // (sh: a second command after it, so the shell waits for it and does not become it)
  const child = spawn(process.platform === 'win32' ? line : `${line}; true`, { shell: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  return {
    child,
    dropChild() {
      try {
        child.kill();
      } catch {
        /* gone */
      }
    },
  };
}
