// The public URLs always open the latest design (v3). This menu switches one tab between the three designs.
// v3: /   v2: /v2/   v1: /legacy/. Each page has the same menu in its header: #design-switch, a <details> of plain links.
(() => {
  'use strict';
  const root = document.documentElement;
  const menu = document.getElementById('design-switch');
  const lang = document.getElementById('lang');
  if (!menu || !lang) return;
  const here = menu.dataset.design;
  const page = root.dataset.page;
  const params = new URLSearchParams(location.search);
  const links = [...menu.querySelectorAll('a[data-v]')].map((a) => ({ a, v: a.dataset.v, base: new URL(a.href) }));
  const browserLang = navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en';

  function savedLanguage() {
    try {
      const stored = localStorage.getItem('lang');
      if (stored === 'ja' || stored === 'en') return stored;
    } catch { /* The link carries the language if storage is blocked. */ }
    return browserLang;
  }

  // The original 404 printed both languages and had no site script.
  const plain404 = here === 'v1' && page === '404';
  if (plain404) {
    const selected = params.get('lang');
    root.lang = ['en', 'ja'].includes(selected) ? selected : savedLanguage();
    lang.addEventListener('click', () => {
      root.lang = root.lang === 'ja' ? 'en' : 'ja';
      try { localStorage.setItem('lang', root.lang); } catch { /* Optional. */ }
    });
  }

  // ── the section being read, carried to the same subject in the other design ──
  const SECTIONS = {
    v3: ['trailer', 'agents', 'boss', 'party', 'workflows', 'gm', 'phone', 'tools', 'arena', 'kernel', 'more', 'models', 'faq', 'get', 'support'],
    v2: ['agents', 'phone', 'trailer', 'features', 'workflows', 'gm', 'mouse', 'boss', 'equip', 'kernel', 'term', 'more', 'models', 'faq', 'get', 'support'],
    v1: ['trailer', 'agents', 'boss', 'raid', 'gm', 'equip', 'kernel', 'term', 'phone', 'more', 'faq', 'get', 'support'],
  };
  // a section the other design does not have → the closest one it has
  const CLOSEST = {
    v3: { raid: 'party', features: 'boss', mouse: 'tools', equip: 'tools', term: 'kernel' },
    v2: { raid: 'workflows', party: 'workflows', tools: 'mouse', arena: 'more' },
    v1: { workflows: 'raid', party: 'raid', features: 'boss', mouse: 'equip', tools: 'equip', models: 'agents', arena: 'more' },
  };
  const resolve = (id, v) => (SECTIONS[v].includes(id) ? id : CLOSEST[v][id] || '');

  function readingPosition() {
    if (page === '404' || scrollY < 24) return '';
    const selector = page === 'changelog' ? '.cl-day' : here === 'v3' ? 'main section[id]' : 'main > section[id], #tools article[id], #term';
    const top = document.querySelector('.top').getBoundingClientRect().bottom;
    const mark = top + 80;
    const hash = location.hash.slice(1);
    let nearest = '';
    for (const section of document.querySelectorAll(selector)) {
      const rect = section.getBoundingClientRect();
      if (!rect.height || rect.bottom <= top + 22 || rect.top >= innerHeight) continue;
      if (section.id === hash && rect.top <= mark) return hash;
      if (section.id === 'term' && (hash !== 'term' && !section.open)) continue;
      if (section.id === 'kernel' && nearest === 'equip' && rect.top > top - 100) continue;
      if (rect.top <= mark || !nearest) nearest = section.id;
    }
    if (!page && scrollY + innerHeight >= root.scrollHeight - 2) {
      const support = document.getElementById('support');
      if (support && !support.hidden) return 'support';
    }
    return nearest === 'top' ? '' : nearest;
  }

  function updateTargets() {
    const id = readingPosition();
    // "compare" keeps the section the reader started from, so going there and back ends in the same place
    const from = params.get('compare');
    const origin = !page && from && resolve(from, here) === id ? from : id;
    for (const { a, v, base } of links) {
      if (v === here) continue;
      const target = new URL(base);
      // Keep preview options, without forwarding unrelated parameters from incoming links.
      if (params.get('sponsor') === '1') target.searchParams.set('sponsor', '1');
      const trailer = params.get('trailer');
      if (/^[A-Za-z0-9_-]{6,20}$/.test(trailer || '')) target.searchParams.set('trailer', trailer);
      if (root.lang !== savedLanguage()) target.searchParams.set('lang', root.lang);
      if (page) target.hash = id;
      else if (id) {
        const there = resolve(origin, v);
        target.hash = there;
        if (there && there !== origin) target.searchParams.set('compare', origin);
      }
      a.href = target.href;
    }
  }

  const NAMES = {
    ja: { v3: '最新版', v2: '旧版', v1: '初代', label: 'サイトのデザインを切り替える', word: 'デザイン' },
    en: { v3: 'Latest', v2: 'Previous', v1: 'Original', label: 'Switch the site design', word: 'Design' },
  };
  function updateLabels() {
    const words = NAMES[root.lang === 'ja' ? 'ja' : 'en'];
    const summary = menu.querySelector('summary');
    summary.setAttribute('aria-label', `${words.label} (${here})`);
    summary.title = words.label;
    menu.querySelector('.ds-word').textContent = words.word;
    for (const { a, v } of links) a.querySelector('.ds-name').textContent = words[v];
    if (plain404) {
      const ja = root.lang === 'ja';
      lang.innerHTML = ja ? '<b>JA</b> / EN' : 'JA / <b>EN</b>';
      lang.setAttribute('aria-label', ja ? 'Switch to English' : '日本語に切り替える');
    }
    updateTargets();
  }
  updateLabels();
  lang.addEventListener('click', updateLabels);
  menu.addEventListener('toggle', updateTargets);
  for (const event of ['focusin', 'pointerdown', 'click', 'contextmenu']) menu.addEventListener(event, updateTargets);
  document.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
  menu.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget)) menu.open = false;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });

  // Both release lists arrive asynchronously, after native fragment navigation.
  const log = document.getElementById('changelog');
  if (log && /^#day-\d{4}-\d{2}-\d{2}$/.test(location.hash)) {
    const jump = () => {
      const day = document.getElementById(location.hash.slice(1));
      if (day) day.scrollIntoView({ behavior: 'instant' });
    };
    if (log.childElementCount) jump();
    else {
      const observer = new MutationObserver(() => {
        observer.disconnect();
        jump();
      });
      observer.observe(log, { childList: true });
    }
  }
})();
