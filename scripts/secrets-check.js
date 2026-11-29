// npm test refuses a commit that carries a secret: anything shaped like an API key, an access token, a
// private key, or a personal e-mail address in a file the repository tracks (or would track).
// A line that must keep such a string on purpose (a test fixture) says "secret-scan: allow" on it.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BINARY = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|mp3|wav|ogg|zip|gz)$/i;
const MAX_BYTES = 2 * 1024 * 1024;

const PATTERNS = [
  ['an Anthropic API key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['an OpenAI-style API key (OpenAI, DeepSeek, OpenRouter…)', /\bsk-(?:proj-|or-v1-|live-)?[A-Za-z0-9_-]{24,}/],
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['an xAI API key', /\bxai-[A-Za-z0-9]{40,}/],
  ['a Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['a private key', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['a VAPID / JWK private key value', /"d"\s*:\s*"[A-Za-z0-9_-]{40,}"/],
];
// e-mail addresses that are fine to keep: reserved example domains, no-reply senders
const EMAIL = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+\.)+[A-Za-z]{2,}/g;
const EMAIL_OK = /@(example\.(com|org|net)|[a-z0-9.-]+\.(invalid|test|example|localhost)|users\.noreply\.github\.com)$|^noreply@anthropic\.com$|^git@github\.com$/i;

function files() {
  try {
    // tracked + untracked-but-not-ignored: everything a commit could carry
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\0').filter(Boolean);
  } catch {
    const list = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) walk(rel);
        else list.push(rel);
      }
    };
    walk('');
    return list;
  }
}

const found = [];
let scanned = 0;
for (const rel of files()) {
  if (BINARY.test(rel)) continue;
  const abs = path.join(ROOT, rel);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    continue; // deleted in the working tree
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) continue;
  const text = fs.readFileSync(abs, 'utf8');
  scanned++;
  text.split('\n').forEach((line, i) => {
    if (/secret-scan: allow/.test(line)) return;
    for (const [what, re] of PATTERNS) if (re.test(line)) found.push(`${rel}:${i + 1}  ${what}`);
    for (const m of line.matchAll(EMAIL)) if (!EMAIL_OK.test(m[0])) found.push(`${rel}:${i + 1}  an e-mail address (${m[0].replace(/^(.).*(@.*)$/, '$1…$2')})`);
  });
}

if (found.length) {
  console.error(`\n✗ ${found.length} possible secret(s) in the repository:\n- ${found.join('\n- ')}\n\n  Take them out (keys belong in OPTIONS → MODELS or environment variables). A deliberate test value: add "secret-scan: allow" to that line.\n`);
  process.exit(1);
}
console.log(`ok   secrets: ${scanned} files, nothing that looks like a key, token or personal e-mail`);
