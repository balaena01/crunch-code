// Static HTML for the FILE panel. A sandbox still allows its own frame to navigate, so never put the
// original document in srcdoc. Parse in an inert template (no resource loads), then copy only formatting.
// In particular there is no refresh, base, link target, nested document, event handler or form action.
const TAGS = new Set((
  'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt ' +
  'em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark menu nav ol p pre q rp rt ' +
  'ruby s samp section small span strong style sub summary sup table tbody td tfoot th thead time tr u ul var wbr'
).split(' '));
const ATTRS = new Set('alt class colspan dir height hidden id lang open reversed rowspan scope start style title width'.split(' '));
const OMIT = new Set('base embed frame frameset iframe link meta noscript object script template title'.split(' '));
const POLICY = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'";

export function htmlPreview(source, title) {
  const template = document.createElement('template');
  template.innerHTML = source;
  for (const el of template.content.querySelectorAll('*')) {
    const tag = el.localName;
    if (el instanceof HTMLFormElement || el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || OMIT.has(tag)) {
      // A named input can shadow a form's DOM methods.
      Element.prototype.remove.call(el);
      continue;
    }
    if (!TAGS.has(tag)) {
      while (el.firstChild) el.before(el.firstChild);
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      if (tag === 'img' && attr.name === 'src' && /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(attr.value)) continue;
      if (!ATTRS.has(attr.name)) el.removeAttributeNode(attr);
    }
    // A style element is raw text when serialized. Keep CSS from introducing markup on the second parse.
    if (tag === 'style') el.textContent = el.textContent.replace(/</g, '\\3c ');
  }
  const frame = document.createElement('iframe');
  frame.className = 'tv-html';
  frame.title = title;
  frame.setAttribute('sandbox', '');
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">` +
    '<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<style>body{overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{overflow:auto}</style>' +
    '</head><body>' + template.innerHTML + '</body></html>';
  return frame;
}
