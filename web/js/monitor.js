// The progress panel's monitor. The server only supplies numeric machine totals.
// All reply samples come from the active page stream, independently of the machine request.
import { api } from './api.js';
import { busy, catchingUp, focusId, turn } from './app-state.js';
import { $ } from './dom.js';
import { ic } from './icons.js';
import { t } from './i18n.js';
import { OutputRate, STEP_MS, WINDOW_MS } from './output-rate.js';

const HOST_MS = 4000;
const labels = {
  waiting: t('main.monitor.waiting'), unavailable: t('main.monitor.unavailable'),
  idle: t('main.monitor.idle'), quiet: t('main.monitor.quiet'), live: t('main.monitor.live'),
};
const number = (value) => value == null ? '—' : value === 0 ? '0' : value < 0.1 ? '<0.1' : value.toFixed(value < 100 ? 1 : 0);
const capacity = (part, total) => {
  const gib = 1024 ** 3;
  const size = (n) => n > 0 && n < gib / 10 ? '<0.1' : (n / gib).toFixed(n < gib * 100 ? 1 : 0);
  return `${size(part)} / ${size(total)} GiB`;
};
const put = (node, value) => {
  if (node.textContent !== value) node.textContent = value;
};

function build(root) {
  const gauge = (id, label) => `<div class="mon-gauge" data-gauge="${id}">
    <div><span>${label}</span><b></b></div><i aria-hidden="true"></i>
  </div>`;
  root.innerHTML = `<p class="mon-empty" hidden>${t('main.monitor.noSession')}</p>
  <div class="mon-scroll" tabindex="0">
    <div class="mon-message" hidden><span role="status"></span><button type="button" aria-label="${t('main.monitor.dismiss')}">×</button></div>
    <div class="mon-grid">
      <section class="mon-output">
        <h3>${ic('chart')}${t('main.monitor.output')}<span class="mon-session"></span></h3>
        <div class="mon-reading" title="${t('main.monitor.detail')}">
          <strong>—</strong><span>tok/s</span><small>${t('main.monitor.estimate')}</small>
        </div>
        <div class="mon-status"><span></span><b></b></div>
        <div class="mon-plot" aria-hidden="true">
          <svg viewBox="0 0 300 60" preserveAspectRatio="none">
            <path class="mon-area"></path><path class="mon-line" vector-effect="non-scaling-stroke"></path>
          </svg>
        </div>
        <div class="mon-axis"><span>${t('main.monitor.ago', { s: WINDOW_MS / 1000 })}</span><span>${t('main.monitor.now')}</span></div>
      </section>
      <section class="mon-host">
        <h3>${ic('chip')}${t('main.monitor.host')}</h3>
        ${gauge('cpu', t('main.monitor.cpu'))}
        ${gauge('gpu', t('main.monitor.gpu'))}
        ${gauge('memory', t('main.monitor.memory'))}
        ${gauge('vram', t('main.monitor.vram'))}
        ${gauge('disk', t('main.monitor.disk'))}
      </section>
    </div>
    <div class="mon-actions">
      <button type="button" data-open="system" title="${t('main.quest.prefillTitle')}">${t('main.monitor.system')}</button>
      <button type="button" data-open="agents">${t('main.monitor.agents')}</button>
      <span class="mon-instructions" hidden></span>
    </div>
  </div>`;
  const host = root.querySelector('.mon-host');
  const gauges = Object.fromEntries([...host.querySelectorAll('[data-gauge]')].map((el) => [el.dataset.gauge, el]));
  gauges.gpu.title = gauges.vram.title = t('main.monitor.gpuDetail');
  gauges.disk.title = t('main.monitor.volume');
  const out = root.querySelector('.mon-output');
  const value = out.querySelector('strong');
  const state = out.querySelector('.mon-status span');
  const peak = out.querySelector('.mon-status b');
  const line = out.querySelector('.mon-line');
  const area = out.querySelector('.mon-area');

  function paintGauge(el, ratio, text) {
    put(el.querySelector('b'), text);
    el.classList.toggle('missing', ratio == null);
    el.style.setProperty('--fill', `${ratio == null ? 0 : ratio * 100}%`);
  }

  function machine(data, pending = false) {
    const unknown = pending ? labels.waiting : labels.unavailable;
    function percent(el, value, fallback) {
      const valid = Number.isFinite(value) && value >= 0 && value <= 100;
      paintGauge(el, valid ? value / 100 : null, valid ? `${value}%` : fallback);
      return valid;
    }
    function bytes(el, part, total) {
      const ok = Number.isFinite(part) && Number.isFinite(total) && total > 0 && part >= 0 && part <= total;
      paintGauge(el, ok ? part / total : null, ok ? capacity(part, total) : unknown);
      return ok;
    }
    percent(gauges.cpu, data?.cpuPercent, data?.cpuPending ? labels.waiting : unknown);
    put(gauges.gpu.querySelector('span'), t(data?.gpuMultiple ? 'main.monitor.busiest' : 'main.monitor.gpu'));
    const gpu = percent(gauges.gpu, data?.gpuPercent, data?.gpuDenied ? t('main.monitor.denied')
      : data?.gpuUnsupported ? t('main.monitor.unsupported') : unknown);
    bytes(gauges.memory, data?.memoryUsed, data?.memoryTotal);
    gauges.vram.hidden = !bytes(gauges.vram, gpu ? data.vramUsed : null, data?.vramTotal);
    gauges.disk.hidden = !bytes(gauges.disk, data?.diskFree, data?.diskTotal);
  }

  function output({ state: mode, rate, points }) {
    put(value, number(rate));
    put(state, labels[mode]);
    if (out.dataset.state !== mode) out.dataset.state = mode;
    const max = Math.max(...points.map((p) => p.rate ?? -1));
    put(peak, max < 0 ? '' : t('main.monitor.peak', { n: number(max) }));
    const now = points[points.length - 1].at;
    // Real timestamps determine horizontal distance. Leave a gap at every missing sample.
    const xAt = (at) => Math.max(0, Math.round(300 * (1 - (now - at) / WINDOW_MS)));
    let stroke = '', fill = '', drawing = false;
    for (const [i, p] of points.entries()) {
      if (p.rate == null) {
        if (drawing) fill += 'V60Z';
        drawing = false;
        continue;
      }
      const x = xAt(p.at);
      const y = 58 - Math.round(54 * p.rate / (max || 1));
      if (!drawing) {
        // A rate describes the interval that just ended, including the first live second.
        const start = i && p.rate > 0 ? xAt(points[i - 1].at) : Math.max(0, x - 1);
        stroke += `M${start} ${y}`;
        fill += `M${start} 60`;
      }
      const step = `V${y}H${x}`;
      stroke += step;
      fill += step;
      drawing = true;
    }
    if (drawing) fill += 'V60Z';
    if (line.getAttribute('d') !== stroke) line.setAttribute('d', stroke);
    if (area.getAttribute('d') !== fill) area.setAttribute('d', fill);
  }
  machine(null, true);
  return { machine, output };
}

export function mountMonitor(root, isLoading) {
  const paint = build(root);
  const rate = new OutputRate();
  const panel = root.closest('.quest-panel');
  const connection = $('log-conn');
  const empty = root.querySelector('.mon-empty');
  const content = root.querySelector('.mon-scroll');
  let id, timer = null, request = null, nextHost = 0, visible = false, away = false;
  let source, running, live, offline;

  function sampleOutput() {
    running = busy || isLoading();
    source = turn?.link?.sub;
    live = !!turn?.link?.atLiveEdge;
    offline = !connection.hidden || !!turn?.link?.cut;
    paint.output(rate.sample({ focusId, busy: running, turn, catchingUp, disconnected: offline }, Date.now()));
  }

  async function sampleHost() {
    const controller = new AbortController();
    request = controller;
    const session = focusId;
    nextHost = performance.now() + HOST_MS;
    const result = await api('GET', '/api/monitor', undefined, { signal: controller.signal, timeout: HOST_MS }).catch(() => null);
    if (request !== controller) return;
    request = null;
    if (session === focusId && shown()) paint.machine(result);
  }

  function shown() {
    return !away && !document.hidden && visible && !root.hidden && !panel.inert && !!focusId;
  }

  function stop() {
    clearInterval(timer);
    timer = null;
    request?.abort();
    request = null;
    source = null;
    rate.reset();
    // The tab can become visible one frame before the intersection callback runs.
    // Clear the old session and last machine snapshot before that first paint.
    paint.machine(null, true);
    paint.output({ state: focusId ? 'waiting' : 'unavailable', rate: null, points: [{ at: Date.now(), rate: null }] });
  }

  function tick() {
    if (id !== focusId || !shown()) return sync();
    sampleOutput();
    if (!request && performance.now() >= nextHost) sampleHost();
  }

  function sync() {
    if (id !== focusId) {
      id = focusId;
      empty.hidden = !!id;
      content.hidden = !id;
      root.setAttribute('aria-labelledby', id ? 'monitor-tab' : 'quest-title');
      stop();
    }
    if (!shown()) {
      if (timer !== null) stop();
      return;
    }
    if (timer === null) {
      nextHost = 0;
      timer = setInterval(tick, STEP_MS);
      tick();
    } else if (running !== (busy || isLoading()) || source !== turn?.link?.sub || live !== !!turn?.link?.atLiveEdge
      || offline !== (!connection.hidden || !!turn?.link?.cut)) {
      sampleOutput();
    }
  }

  // GmTodo owns tab selection. The phone page can also become inert while sliding out.
  const changes = new MutationObserver(sync);
  changes.observe(panel, { attributeFilter: ['inert'] });
  changes.observe(root, { attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', () => { away = true; sync(); });
  window.addEventListener('pageshow', () => { away = false; sync(); });
  // Observe the panel itself: a phone moves STATUS offscreen without hiding its DOM.
  const observer = new IntersectionObserver((entries) => {
    const entry = entries[entries.length - 1];
    visible = entry.isIntersecting && entry.intersectionRatio >= 0.01;
    sync();
  }, { threshold: 0.01 });
  observer.observe(root);
  sync();
  return sync;
}
