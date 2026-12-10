// Download one file of a pinned release (the Lean kernel: server/kernel/index.js; crunch-sh: server/sh/release.js)
// from a public GitHub release, or from a mirror folder. Nothing here trusts the bytes: the caller checks the
// pinned SHA-256 before it writes or runs anything.
//
// The ways, in this order. The next one runs only when the one before gave no file:
//   1. Node's own HTTPS (HTTP only when a mirror URL is http). The release is public: no sign-in, no other program.
//   2. The OS curl (on Windows %SystemRoot%\System32\curl.exe when it is there), run with execFile, no shell.
//      curl reads HTTPS_PROXY / HTTP_PROXY / NO_PROXY and the OS's certificates, where a company root certificate
//      (TLS inspection) is installed. Node's own HTTPS reads neither (only NODE_EXTRA_CA_CERTS).
//   3. gh release download with the host in --repo (github.com/<owner>/<repo>) and without GH_HOST / GH_REPO in its
//      environment, so a default host set to a GitHub Enterprise server is not used. Only for github.com, not a mirror.
// When all fail, the Error's message gives each way's reason. Host names other than GitHub's, e-mail addresses, the
// sign-in part of URLs and the home folder are replaced first (a proxy's host name can carry a company's name).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { execFile as nodeExecFile } from 'node:child_process';

const MAX_REDIRECTS = 5;
const GET_IDLE_MS = 60000;
const CURL_MAX_SECONDS = 120;
const RUN_TIMEOUT_MS = 150000;

export const releaseUrl = (repo, tag, name) =>
  `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;

// A mirror folder (CRUNCH_KERNEL_BASE_URL, CRUNCH_SH_BASE_URL) holds the release's files under their own names:
// <base>/<file name>. null when base is not an http(s) URL.
export function mirrorUrl(base, name) {
  const raw = String(base || '').trim();
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  return `${raw.replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
}

// One GET with Node's http(s); follows up to 5 redirects, never from HTTPS to plain HTTP.
// maxBytes > 0 caps the response body size (returns an Error if exceeded).
export function httpGet(url, { userAgent = 'crunch-code-fetch', timeout = GET_IDLE_MS, maxBytes = 0, hops = 0 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      reject(new Error('not a URL'));
      return;
    }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) {
      reject(new Error(`${u.protocol} is not http(s)`));
      return;
    }
    const req = lib.get(u, { headers: { 'User-Agent': userAgent, Accept: 'application/octet-stream' }, timeout }, (res) => {
      const code = res.statusCode;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (hops >= MAX_REDIRECTS) {
          reject(new Error('too many redirects'));
          return;
        }
        const next = new URL(res.headers.location, u);
        if (u.protocol === 'https:' && next.protocol !== 'https:') {
          reject(new Error('a redirect away from HTTPS was refused'));
          return;
        }
        resolve(httpGet(next.toString(), { userAgent, timeout, maxBytes, hops: hops + 1 }));
        return;
      }
      if (code !== 200) {
        res.resume();
        reject(new Error(`HTTP ${code}`));
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (maxBytes > 0 && total > maxBytes) {
          req.destroy(new Error('the file is too big'));
          return;
        }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timed out')));
  });
}

// Windows: the curl.exe that comes with Windows (Schannel, the Windows certificate store) before any other on PATH.
export function curlCommand(platform = process.platform, env = process.env) {
  if (platform !== 'win32') return 'curl';
  const sys = path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32', 'curl.exe');
  try {
    if (fs.statSync(sys).isFile()) return sys;
  } catch {
    // not there: the PATH one
  }
  return 'curl.exe';
}

export function curlArgs(url, out) {
  const proto = String(url).startsWith('http:') ? '=http,https' : '=https';
  return [
    '--silent', '--show-error', '--fail', '--location', '--max-redirs', String(MAX_REDIRECTS),
    '--connect-timeout', '30', '--max-time', String(CURL_MAX_SECONDS),
    '--proto', proto, '--proto-redir', proto,
    '--output', out, '--', url,
  ];
}

export const ghArgs = ({ repo, tag, name, dir }) => ['release', 'download', tag, '--repo', `github.com/${repo}`, '--pattern', name, '--dir', dir];

// gh's environment without the settings that point it at another host or repository
export function ghEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!/^GH_(HOST|REPO)$/i.test(k)) out[k] = v;
  return out;
}

const GITHUB_HOST = /(^|\.)(github\.com|githubusercontent\.com)$/i;
const HOST = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]\b/gi;

// A reason that is safe to log: no sign-in part of a URL, e-mail address, other host name (a company proxy) or home folder.
export function scrub(text, keep = []) {
  let s = String(text == null ? '' : text);
  s = s.replace(/\/\/[^\s/@]+@/g, '//');
  s = s.replace(/[\w.%+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}/gi, '<email>');
  const home = os.homedir();
  if (home) s = s.split(home).join('~');
  s = s.replace(HOST, (h) => (GITHUB_HOST.test(h) || keep.includes(h) || /\.exe$/i.test(h) ? h : '<host>'));
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > 240 ? `${s.slice(0, 239)}…` : s;
}

function run(execFile, cmd, args, opts) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { windowsHide: true, timeout: RUN_TIMEOUT_MS, maxBuffer: 1 << 20, ...opts }, (err, _stdout, stderr) =>
        resolve({ err, stderr: String(stderr || '') }),
      );
    } catch (err) {
      resolve({ err, stderr: '' });
    }
  });
}

function runReason({ err, stderr }) {
  if (err && err.code === 'ENOENT') return 'not found on this PC';
  if (err && (err.killed || err.signal)) return 'timed out';
  const line = stderr.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
  if (line) return line.replace(/^curl:\s*/i, '');
  return err ? `exit ${err.code}` : 'no file';
}

function ghReason(res) {
  const why = runReason(res);
  return /auth login|not logged in|GH_TOKEN/i.test(why) ? 'not signed in to github.com' : why;
}

function readIf(file) {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

// download(url, { repo, tag, name, gh }) -> the bytes, or an Error whose message lists why each way failed.
// get / execFile / env / platform / tmpRoot are for the tests.
export function makeDownloader({ get = httpGet, execFile = nodeExecFile, env = process.env, platform = process.platform, tmpRoot = null, userAgent = 'crunch-code-fetch', maxBytes = 0 } = {}) {
  return async function download(url, { repo = null, tag = null, name, gh = true } = {}) {
    const file = path.basename(String(name || 'download'));
    const keep = [file, String(tag || '')];
    const tried = [];
    const failed = (way, why) => tried.push(`${way}: ${scrub(why, keep) || 'failed'}`);
    try {
      return await get(url, { userAgent, ...(maxBytes > 0 ? { maxBytes } : {}) });
    } catch (err) {
      failed(String(url).startsWith('http:') ? 'http' : 'https', err && err.message ? err.message : err);
    }
    const tmp = fs.mkdtempSync(path.join(tmpRoot || os.tmpdir(), 'crunch-fetch-'));
    try {
      const out = path.join(tmp, file);
      const c = await run(execFile, curlCommand(platform, env), curlArgs(url, out), { env });
      const byCurl = c.err ? null : readIf(out);
      if (byCurl) return byCurl;
      failed('curl', c.err ? runReason(c) : 'no file');
      if (gh && repo && tag) {
        const dir = path.join(tmp, 'gh');
        fs.mkdirSync(dir);
        const g = await run(execFile, 'gh', ghArgs({ repo, tag, name: file, dir }), { env: ghEnv(env) });
        const byGh = g.err ? null : readIf(path.join(dir, file));
        if (byGh) return byGh;
        failed('gh', g.err ? ghReason(g) : 'no file');
      }
    } finally {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch {
        // a file still held open on Windows: the OS temp folder keeps it
      }
    }
    const err = new Error(tried.join('; '));
    err.tried = tried;
    throw err;
  };
}

// The reason a pinned file is missing, with how to place it by hand.
export function notDownloadedWhy({ name, from, reason, url, sha256, envName }) {
  return `could not download ${name} from ${from}${reason ? ` (${reason})` : ''}. To place it by hand: download ${url}, check that its SHA-256 is ${sha256}, and start Crunch Code with ${envName}=<path to that file>`;
}
