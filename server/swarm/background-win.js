// This process can outlive the server. The shell itself needs windowsHide with
// no inherited console handles so its commands can use a hidden console too.
import { spawn } from 'node:child_process';

const [, , cwd, command] = process.argv;
const shell = spawn(command, {
  cwd,
  shell: true,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
shell.stdout.pipe(process.stdout, { end: false });
shell.stderr.pipe(process.stderr, { end: false });
shell.on('error', (error) => {
  console.error(`error: ${error.message}`);
  process.exitCode = 127;
});
shell.on('close', (code) => {
  process.exitCode ??= code ?? 1;
});
