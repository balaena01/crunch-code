// Closed parameter schemas for the page, MCP, and built-in function calling.
import { bibliographic, fail, pageUrl, plain, sourceOf } from './policy.js';
import { catalogUrl, contents, scopeFor } from './catalog.js';
import { expression } from './terms.js';
import { planWeb } from './web.js';

const string = (maxLength) => ({ type: 'string', maxLength });
const choice = (...values) => ({ type: 'string', enum: values });
const flag = { type: 'boolean' };
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const q = string(256), budget = integer(300, 4000);
const mode = choice('passages', 'notes');
const target = {
  url: string(2048), candidate: string(24), q, mode, budget, related: flag, latest: flag, save: choice('none', 'session'),
};

function definition(name, description, properties, required = []) {
  return { name, description, inputSchema: { type: 'object', additionalProperties: false, properties, required } };
}

export const TOOLS = [
  definition('search', 'Use source "web" for web search, including Japanese. Built-in multi-source web search requires no setup. EDIT/FULL query built-in web sources in parallel and return results. ASK confirms sending and sharing separately. READ and local searches stay offline. Candidates are unread. Use read with q to inspect a page. no_match_in_scope means no match here, not absence on the web. Never guess missing facts from results or failed reads.', {
    q, source: choice('auto', 'docs', 'python', 'http', 'crossref', 'web'), lang: choice('ja', 'en'),
    refresh: flag, related: flag, limit: integer(1, 10), budget,
  }, ['q']),
  definition('read', 'Read one HTTP/HTTPS page by URL or catalog candidate. Include a distinctive term in q to search the fetched page locally. EDIT/FULL fetch once without saving and return excerpts. ASK confirms retrieval and sharing separately. Saving requires confirmation. READ stays offline. Report upstream HTTP errors or failed reads honestly without guessing.', target),
  definition('crawl', 'Read a scoped Python library section after confirmation. Optional mode notes counts matching lines. No browser.', {
    ...target, max_pages: integer(1, 50), depth: integer(0, 3), pages: flag,
  }),
  definition('find', 'Ask the user to search a retained collection offline. Only their screen receives matches or counts. Use notes for comma-separated literal prefixes, or passages for AND and OR.', {
    collection: string(24), q, mode, related: flag, budget, max: integer(1, 1000), width: integer(1, 1000),
  }, ['collection']),
  definition('open', 'Ask the user to view a revision and surrounding lines offline. Only their screen receives the result.', {
    ref: string(48), context: integer(0, 20), budget,
  }, ['ref']),
];

function validated(name, input) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool || !input || typeof input !== 'object' || Array.isArray(input)) fail('invalid_input');
  const { properties, required } = tool.inputSchema;
  const a = {};
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(properties, key)) fail('invalid_input');
    const spec = properties[key];
    if (spec.type === 'integer') {
      if (!Number.isInteger(value) || value < spec.minimum || value > spec.maximum) fail('invalid_input');
    } else if (typeof value !== spec.type || (spec.enum && !spec.enum.includes(value))) fail('invalid_input');
    a[key] = spec.maxLength && key !== 'url' ? plain(value, spec.maxLength) : value;
  }
  if (required.some((key) => !a[key])) fail('invalid_input');
  if (name === 'find' && !a.q && a.mode !== 'notes') fail('invalid_input');
  if (name === 'open' && !/^[0-9a-f]{24}\.\d{1,6}\.\d{1,6}$/.test(a.ref)) fail('invalid_input');
  return a;
}

export function prepare(name, input, web) {
  const args = validated(name, input);
  const plan = { name, args, network: false };
  if (name === 'search') {
    const { kind, terms } = scopeFor(args);
    if (kind === 'web') return planWeb(plan, web);
    if (kind === 'crossref') {
      if (args.refresh || args.related) fail('invalid_input');
      return { ...plan, network: true, host: bibliographic(terms).hostname, query: terms, ttl: 30000 };
    }
    if (terms) expression(terms, args.related);
    if (!args.refresh) return plan;
    if (!Object.hasOwn(contents, kind)) fail('choose_source');
    const urls = contents[kind];
    return { ...plan, network: true, host: new URL(urls[0]).hostname, urls, path: '/', ttl: 90000 };
  }
  if (name === 'find' || name === 'open') return plan;
  if (!!args.url === !!args.candidate) fail('invalid_input');
  if (args.q && args.mode !== 'notes') expression(args.q, args.related);
  const u = pageUrl(args.url || catalogUrl(args.candidate));
  const fragment = u.hash;
  u.hash = '';
  const source = sourceOf(u);
  const crawl = name === 'crawl';
  if (crawl && source !== 'python') fail('scope_denied');
  return { ...plan, network: true, host: u.hostname, url: u.href, fragment, source,
    path: crawl ? new URL('.', u).pathname : u.pathname, ttl: crawl ? 540000 : 90000 };
}

export function disclosure(plan) {
  const urls = plan.webUrl ? [plan.webUrl] : plan.urls || (plan.url ? [plan.url] : []);
  return {
    tool: plan.name, host: plan.host, urls,
    ...(plan.query ? { query: plan.query } : {}),
    ...(plan.web ? { web: plan.activeWeb || plan.web } : {}),
    ...(plan.name === 'crawl' ? { path: plan.path, pages: plan.args.max_pages || 50, depth: plan.args.depth ?? 3,
      full: !plan.args.pages && plan.args.depth !== 0 } : {}),
    seconds: plan.ttl / 1000, save: plan.args.save === 'session', unregistered: !!plan.url && !plan.source,
  };
}
