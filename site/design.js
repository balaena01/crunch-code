// The public URLs always open the new design. This link switches one tab only.
(() => {
  'use strict';
  const root = document.documentElement;
  const legacy = root.hasAttribute('data-legacy');
  const link = document.getElementById('design-switch');
  const lang = document.getElementById('lang');
  const base = new URL(link.href);
  const params = new URLSearchParams(location.search);
  const page = root.dataset.page;
  const browserLang = navigator.language.toLowerCase().startsWith('ja') ? 'ja' : 'en';

  function savedLanguage() {
    try {
      const stored = localStorage.getItem('lang');
      if (stored === 'ja' || stored === 'en') return stored;
    } catch { /* The link carries the language if storage is blocked. */ }
    return browserLang;
  }

  // The original 404 printed both languages and had no site script.
  if (legacy && page === '404') {
    const selected = params.get('lang');
    root.lang = ['en', 'ja'].includes(selected) ? selected : savedLanguage();
    lang.addEventListener('click', () => {
      root.lang = root.lang === 'ja' ? 'en' : 'ja';
      try { localStorage.setItem('lang', root.lang); } catch { /* Optional. */ }
    });
  }

  const aliases = new Map([
    ['workflows', 'raid'], ['features', 'boss'], ['mouse', 'equip'],
    ['models', 'agents'], ['tools', 'equip'],
  ]);
  function readingPosition() {
    if (page === '404' || scrollY < 24) return '';
    const selector = page === 'changelog' ? '.cl-day' : 'main > section[id], #tools article[id], #term';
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
    if (!page && window.scrollY + innerHeight >= document.documentElement.scrollHeight - 2) {
      const support = document.getElementById('support');
      if (support && !support.hidden) return 'support';
    }
    return nearest === 'top' ? '' : nearest;
  }

  function updateTarget() {
    const target = new URL(base);
    // Keep preview options, without forwarding unrelated parameters from incoming links.
    if (params.get('sponsor') === '1') target.searchParams.set('sponsor', '1');
    const trailer = params.get('trailer');
    if (/^[A-Za-z0-9_-]{6,20}$/.test(trailer || '')) target.searchParams.set('trailer', trailer);
    if (root.lang !== savedLanguage()) target.searchParams.set('lang', root.lang);
    const id = readingPosition();
    const from = params.get('compare');
    if (!legacy && aliases.has(id)) {
      target.hash = aliases.get(id);
      target.searchParams.set('compare', id);
    } else {
      target.hash = legacy && aliases.get(from) === id ? from : id === 'raid' ? 'workflows' : id;
    }
    link.href = target.href;
  }
  function updateLabel() {
    const ja = root.lang === 'ja';
    const label = legacy ? (ja ? '新版を見る' : 'New design') : (ja ? '旧版を見る' : 'Legacy');
    link.querySelector('span').textContent = label;
    if (legacy && page === '404') {
      lang.innerHTML = ja ? '<b>JA</b> / EN' : 'JA / <b>EN</b>';
      lang.setAttribute('aria-label', ja ? 'Switch to English' : '日本語に切り替える');
    }
    updateTarget();
  }
  updateLabel();
  lang.addEventListener('click', updateLabel);
  for (const event of ['focus', 'pointerdown', 'click', 'contextmenu']) link.addEventListener(event, updateTarget);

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
