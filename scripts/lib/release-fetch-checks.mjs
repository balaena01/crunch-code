// The download order for a pinned release file (server/release-fetch.js), run through the module that uses it
// (the kernel's fetchKernel, crunch-sh's fetchShBinary). No real network and no real curl or gh: a loopback HTTP
// server gives the bytes, and stand-ins for Node's HTTPS, curl and gh record what would have run.
//
// releaseFetchChecks({ check, label, fetchOne, bytes, repo, name, sha, envName, tmpRoot })
//   fetchOne({ tag, download, baseUrl }) -> { path, why }: one fetch of a new tag (nothing cached for it)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeDownloader, httpGet, releaseUrl, scrub } from '../../server/release-fetch.js';

const COMPANY = 'acme-corp.example';
const TLS_FAIL = 'unable to get local issuer certificate';

export async function releaseFetchChecks({ check, label, fetchOne, bytes, repo, name, sha, envName, tmpRoot }) {
  const server = http.createServer((req, res) => {
    if (req.url === '/hop') {
      res.writeHead(302, { Location: `/${repo}/releases/download/hop/${encodeURIComponent(name)}` });
      res.end();
      return;
    }
    res.end(bytes);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const loopback = (url) => `${base}${new URL(url).pathname}`;
  let n = 0;

  // ways: 'ok' | 'fail' | 'tampered' for get, curl and gh
  const standIns = ({ get = 'ok', curl = 'ok', gh = 'ok' } = {}) => {
    const calls = [];
    const getFn = async (url) => {
      calls.push({ way: 'https', url });
      if (get === 'fail') throw new Error(TLS_FAIL);
      return httpGet(loopback(url));
    };
    const execFile = (cmd, args, opts, cb) => {
      const way = path.basename(cmd).replace(/\.exe$/i, '') === 'gh' ? 'gh' : 'curl';
      calls.push({ way, cmd, args, env: opts.env });
      const fail = (code, stderr) => setImmediate(() => cb(Object.assign(new Error(`Command failed: ${cmd}`), { code }), '', stderr));
      const how = way === 'curl' ? curl : gh;
      if (how === 'fail' && way === 'curl') return fail(35, `curl: (35) schannel: failed to receive handshake from proxy.${COMPANY} port 8080\n`);
      if (how === 'fail') return fail(1, 'To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n');
      const out = way === 'curl' ? args[args.indexOf('--output') + 1] : path.join(args[args.indexOf('--dir') + 1], args[args.indexOf('--pattern') + 1]);
      fs.writeFileSync(out, how === 'tampered' ? Buffer.from('tampered bytes') : bytes);
      setImmediate(() => cb(null, '', ''));
    };
    const env = { PATH: process.env.PATH || '', HTTPS_PROXY: `http://proxy.${COMPANY}:8080`, GH_HOST: `github.${COMPANY}`, GH_REPO: 'acme/elsewhere' };
    const download = makeDownloader({ get: getFn, execFile, env, tmpRoot });
    const ways = () => calls.map((c) => c.way).join(',');
    return { calls, download, ways };
  };
  const tag = () => `${label}-fetch-${++n}`;
  const github = (t) => releaseUrl(repo, t, name);

  try {
    // 0. Node's GET follows a redirect
    const hopped = await httpGet(`${base}/hop`);
    check(Buffer.compare(hopped, bytes) === 0, `${label}: Node's HTTP GET follows a redirect`);

    // 1. Node HTTPS works: no curl, no gh
    let s = standIns();
    let t = tag();
    let r = await fetchOne({ tag: t, download: s.download });
    check(!!r.path && Buffer.compare(fs.readFileSync(r.path), bytes) === 0 && s.ways() === 'https' && s.calls[0].url === github(t), `${label}: direct HTTPS first; curl and gh not run (${s.ways()})`);

    // 2. Node HTTPS fails -> curl, and its bytes pass the SHA-256 check
    s = standIns({ get: 'fail' });
    t = tag();
    r = await fetchOne({ tag: t, download: s.download });
    const curl = s.calls.find((c) => c.way === 'curl');
    const args = curl ? curl.args : [];
    const has = (flag, value) => args.includes(flag) && args[args.indexOf(flag) + 1] === value;
    check(!!r.path && Buffer.compare(fs.readFileSync(r.path), bytes) === 0 && s.ways() === 'https,curl', `${label}: HTTPS fails -> curl gives the file, SHA-256 checked (${s.ways()})`);
    check(
      !!curl && /^curl(\.exe)?$/i.test(path.basename(curl.cmd)) &&
        ['--silent', '--show-error', '--fail', '--location'].every((f) => args.includes(f)) &&
        has('--max-redirs', '5') && has('--proto', '=https') && has('--proto-redir', '=https') && args.includes('--output') &&
        args[args.length - 2] === '--' && args[args.length - 1] === github(t),
      `${label}: curl runs without a shell, HTTPS only, with -- before the URL (${args.filter((a) => a.startsWith('--')).join(' ')})`,
    );
    check(!!curl && curl.env.HTTPS_PROXY === `http://proxy.${COMPANY}:8080`, `${label}: curl gets HTTPS_PROXY from the environment`);

    s = standIns({ get: 'fail', curl: 'tampered' });
    r = await fetchOne({ tag: tag(), download: s.download });
    check(!r.path && /SHA-256/.test(r.why), `${label}: wrong bytes from curl are refused (${r.why})`);

    // 3. Node HTTPS and curl fail -> gh, with github.com in --repo and without GH_HOST / GH_REPO
    s = standIns({ get: 'fail', curl: 'fail' });
    t = tag();
    r = await fetchOne({ tag: t, download: s.download });
    const gh = s.calls.find((c) => c.way === 'gh');
    const ghRepo = gh ? gh.args[gh.args.indexOf('--repo') + 1] : '';
    check(!!r.path && Buffer.compare(fs.readFileSync(r.path), bytes) === 0 && s.ways() === 'https,curl,gh', `${label}: HTTPS and curl fail -> gh gives the file (${s.ways()})`);
    check(ghRepo === `github.com/${repo}` && gh.args.slice(0, 3).join(' ') === `release download ${t}`, `${label}: gh --repo names the host (${ghRepo})`);
    check(!!gh && !('GH_HOST' in gh.env) && !('GH_REPO' in gh.env) && gh.env.HTTPS_PROXY === `http://proxy.${COMPANY}:8080`, `${label}: gh runs without GH_HOST and GH_REPO`);

    // 4. all fail: the real reasons and how to place the file by hand; no sign-in hint, no company host name
    s = standIns({ get: 'fail', curl: 'fail', gh: 'fail' });
    t = tag();
    r = await fetchOne({ tag: t, download: s.download });
    const why = r.why || '';
    check(!r.path && s.ways() === 'https,curl,gh', `${label}: all three ways tried (${s.ways()})`);
    check(!/private repository|gh auth login/i.test(why), `${label}: no "private repository" or "gh auth login" in the reason`);
    check(why.includes(`https: ${TLS_FAIL}`) && why.includes('curl: (35)') && why.includes('gh: not signed in to github.com'), `${label}: the reason has each way's failure`);
    check(why.includes(`${envName}=<path`) && why.includes(github(t)) && why.includes(sha), `${label}: the reason says how to place it by hand (${envName}=<path>, URL, SHA-256)`);
    check(!why.includes(COMPANY) && why.includes('<host>'), `${label}: the proxy's host name is not in the reason`);

    // 5. a mirror (CRUNCH_*_BASE_URL): its URL, the SHA-256 check, never gh
    const mirrorBase = `https://mirror.${COMPANY}/crunch/`;
    s = standIns();
    r = await fetchOne({ tag: tag(), download: s.download, baseUrl: mirrorBase });
    check(!!r.path && s.calls[0].url === `https://mirror.${COMPANY}/crunch/${encodeURIComponent(name)}`, `${label}: a mirror URL is used when set (${s.calls[0].url.replace(COMPANY, '<company>')})`);
    s = standIns({ get: 'fail', curl: 'fail' });
    r = await fetchOne({ tag: tag(), download: s.download, baseUrl: mirrorBase });
    check(!r.path && s.ways() === 'https,curl' && (r.why || '').includes(`${envName}_BASE_URL`) && !(r.why || '').includes(COMPANY), `${label}: a mirror is never fetched with gh, and its host is not logged (${s.ways()})`);
    r = await fetchOne({ tag: tag(), download: standIns().download, baseUrl: 'ftp://mirror.example/x' });
    check(!r.path && /not an http\(s\) URL/.test(r.why || ''), `${label}: a non-http(s) mirror is refused (${r.why})`);

    // 6. the reason cleaner
    const clean = scrub(`connect to proxy.${COMPANY}:8080 as someone@${COMPANY}, http://user:secret@cache.${COMPANY}/x, github.com, ${name}`, [name]);
    check(!clean.includes(COMPANY) && !clean.includes('secret') && clean.includes('github.com') && clean.includes(name), `${label}: reasons lose host names, e-mail addresses and URL sign-ins (${clean})`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
