import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';

const usage = `node scripts/tavern-fps.mjs [--seconds 5] [--port 3956] [--dry-run]
Run from the repo with CRUNCH_SCRATCH. WebGL2 room, 1440x900, --enable-gpu.
Reports SwiftShader, fps, frame intervals (ms), remaining children and ports.`;
const { values: o } = parseArgs({ options: {
  seconds: { type:'string' }, port: { type:'string' },
  help: { type:'boolean' }, 'dry-run': { type:'boolean' }
}});
if (o.help) { console.log(usage); process.exit(0); }
const seconds = Number(o.seconds ?? 5), port = Number(o.port ?? 3956);
if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60 ||
    !Number.isInteger(port) || port < 1024 || port > 65535 || port === 3939)
  throw Error('Use 1-60 seconds and port 1024-65535 except 3939');
if (o['dry-run']) { console.log(`mock port=${port} seconds=${seconds} --enable-gpu`); process.exit(0); }

function listening(port) {
  return new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', e => resolve(e.code !== 'ECONNREFUSED'));
    socket.setTimeout(1000, () => { socket.destroy(); resolve(true); });
  });
}

// Match scripts/ultimate-test.mjs: ignore clears for intermediate render targets.
function install() {
  localStorage.setItem('adhd-herness:settings:v1', JSON.stringify({ ultimate:true, muted:true }));
  const bench = window.bench = { times: [] };
  const proto = WebGL2RenderingContext.prototype;
  const bind = proto.bindFramebuffer, clear = proto.clear;
  const offscreen = new WeakSet();
  proto.bindFramebuffer = function(target, buffer) {
    if (target !== this.READ_FRAMEBUFFER) buffer ? offscreen.add(this) : offscreen.delete(this);
    return bind.apply(this, arguments);
  };
  proto.clear = function(...args) {
    if (!offscreen.has(this) && this.canvas.parentElement?.id === 'ult-room') {
      bench.gl = this;
      bench.times.push(performance.now());
    }
    return clear.apply(this, args);
  };
}

function sample() {
  const { gl, times } = window.bench;
  const renderer = document.querySelector('#ult-room')?.dataset.renderer;
  if (renderer !== 'webgl2' || !gl || gl.isContextLost() || !gl.canvas.isConnected || times.length < 2)
    return { renderer };
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const name = ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
  const gaps = times.slice(1).map((t,i) => t-times[i]).sort((a,b) => a-b);
  const ms = times.at(-1)-times[0];
  return { renderer, SwiftShader: name ? /swiftshader/i.test(name) : 'unknown',
    frames: times.length, elapsedMs: Math.round(ms), fps: +(1000*gaps.length/ms).toFixed(2),
    p50Ms: +gaps[Math.ceil(.5*gaps.length)-1].toFixed(2),
    p95Ms: +gaps[Math.ceil(.95*gaps.length)-1].toFixed(2), maxMs: +gaps.at(-1).toFixed(2) };
}

const lib = name => import(pathToFileURL(path.resolve('scripts/lib', name+'.mjs')));
// Prefer a dedicated test browser on Windows. Honor explicit browser choices.
if (process.env.LOCALAPPDATA && !process.env.CHROME_PATH && !process.env.BROWSER_PATH) {
  const cache = path.join(process.env.LOCALAPPDATA,'ms-playwright');
  if (fs.existsSync(cache)) {
    const builds = fs.readdirSync(cache).filter(n => /^chromium_headless_shell-\d+$/.test(n));
    for (const build of builds.sort((a,b) => b.localeCompare(a,'en',{ numeric:true }))) {
      const bin = path.join(cache,build,'chrome-headless-shell-win64','chrome-headless-shell.exe');
      if (fs.existsSync(bin)) { process.env.CHROME_PATH = bin; break; }
    }
  }
}
process.env.CRUNCH_USAGE_AUTO = 'off';
const { featureWorld } = await lib('feature-world');
const { world, keep, cleanup } = featureWorld('crunch-room');
const { startServer, alive } = await lib('testserver');
const { launchBrowser } = await lib('cdp');
let browser, page;
const ports = [];
let stage = 'server';
try {
  if (await listening(port)) throw Error('busy');
  ports.push(port);
  const { base } = await startServer({ root:process.cwd(), world, port, keep });
  stage = 'browser';
  const original = child.spawn;
  try {
    child.spawn = (bin,args,opts) => {
      if (!args?.includes('--headless=new')) return original(bin,args,opts);
      const proc = original(bin,args.map(a => a === '--disable-gpu' ? '--enable-gpu' : a),opts);
      if (proc.pid) keep.track(proc.pid,'browser',process.platform !== 'win32');
      return proc;
    };
    syncBuiltinESMExports();
    browser = await launchBrowser({ group:true });
  } finally {
    child.spawn = original;
    syncBuiltinESMExports();
  }
  ports.push(browser.port);
  stage = 'browser page';
  page = await browser.page({ width:1440, height:900 });
  await page.send('Page.addScriptToEvaluateOnNewDocument',{ source:`(${install})()` });
  await page.go(base+'/');
  stage = 'WebGL2 startup';
  const read = () => page.eval(`window.bench ? (${sample})() : null`);
  const deadline = Date.now()+30000;
  for (;;) {
    const state = await read();
    if (state?.frames) break;
    if (state?.renderer === 'flat' || Date.now() > deadline) {
      console.error('renderer='+ (state?.renderer === 'flat' ? 'flat' : 'unavailable'));
      throw Error('no WebGL2');
    }
    await sleep(200);
  }
  stage = 'sample';
  await sleep(1000);
  await page.eval('bench.times.length=0');
  await sleep(seconds*1000);
  const result = await read();
  if (!result.frames) throw Error('insufficient frames');
  console.log(JSON.stringify({ browser:browser.kind, headlessShell:browser.bin.endsWith('headless-shell.exe'), seconds, ...result }));
} catch (error) {
  console.error(error.code || error.name);
  console.error('Failed at '+stage+' (check free port, Chrome/Edge and WebGL2)');
  process.exitCode = 1;
} finally {
  const pids = [...keep.live].flatMap(([pid,p]) => [pid,p.watcher]).filter(Boolean);
  try { page?.close(); await browser?.close(); } catch { process.exitCode = 1; }
  try { await cleanup(); } catch { console.error('Temporary folder remains'); process.exitCode = 1; }
  const children = pids.filter(alive).length;
  const listeners = (await Promise.all(ports.map(listening))).filter(Boolean).length;
  console.log(`remaining children=${children} ports=${listeners}`);
  if (children || listeners) process.exitCode = 1;
}
