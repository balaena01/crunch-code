// The GitHub equipment as a share file: the official github-mcp-server, read-only, with pixel card art for its
// tools (issues, pull requests, Actions, files, search, commits, branches, tags/releases, people).
//   node scripts/github-equipment.mjs                 → docs/equipments/github.crunch-equipment.json
//   node scripts/github-equipment.mjs <exe> <out>     → the same with the server's full path (when it is not
//                                                      on PATH), written to <out>
// Import it in GUILD → EQUIPMENTS and enter GITHUB_PERSONAL_ACCESS_TOKEN.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePNG } from '../server/characters/png.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = 16;

// ── 16 px icons drawn from shapes, then a dark outline around whatever is filled ──
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
const OUTLINE = hex('#05030b');
const WHITE = hex('#ffffff');
function icon(paint) {
  const px = Array.from({ length: N * N }, () => null);
  const set = (x, y, c) => {
    if (x >= 0 && y >= 0 && x < N && y < N) px[y * N + x] = c;
  };
  const each = (test, c) => {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (test(x + 0.5, y + 0.5)) set(x, y, c);
  };
  const g = {
    disc: (cx, cy, r, c) => each((x, y) => (x - cx) ** 2 + (y - cy) ** 2 <= r * r, c),
    ring: (cx, cy, r1, r2, c) => each((x, y) => {
      const d = Math.hypot(x - cx, y - cy);
      return d >= r1 && d <= r2;
    }, c),
    rect: (x0, y0, x1, y1, c) => each((x, y) => x >= x0 && x <= x1 && y >= y0 && y <= y1, c),
    line: (x0, y0, x1, y1, w, c) => each((x, y) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(x - (x0 + t * dx), y - (y0 + t * dy)) <= w / 2;
    }, c),
    poly: (pts, c) => each((x, y) => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    }, c),
  };
  paint(g);
  // outline: an empty pixel next to a filled one
  const out = px.slice();
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      if (px[y * N + x]) continue;
      const near = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
        const nx = x + dx;
        const ny = y + dy;
        return nx >= 0 && ny >= 0 && nx < N && ny < N && px[ny * N + nx] && px[ny * N + nx] !== OUTLINE;
      });
      if (near) out[y * N + x] = OUTLINE;
    }
  const data = new Uint8Array(N * N * 4);
  out.forEach((c, i) => c && data.set(c, i * 4));
  return encodePNG({ width: N, height: N, data });
}

const ART = {
  issue: icon((g) => {
    const c = hex('#36d66b');
    g.ring(8, 8, 4.6, 6.6, c);
    g.disc(8, 8, 1.8, c);
  }),
  pr: icon((g) => {
    // two branches: the left one with its two ends, the right one coming up from its end and turning back left
    const c = hex('#a37bff');
    g.line(4, 3, 4, 13, 2, c);
    g.disc(4, 2.8, 2, c);
    g.disc(4, 13.2, 2, c);
    g.disc(12, 13.2, 2, c);
    g.line(12, 11.5, 12, 5, 2, c);
    g.line(12, 4.5, 9, 4.5, 2, c);
    g.poly([[6.3, 4.5], [9.6, 1.6], [9.6, 7.4]], c);
  }),
  actions: icon((g) => {
    g.disc(8, 8, 6.8, hex('#ff8c32'));
    g.poly([[6, 4.5], [6, 11.5], [11.5, 8]], WHITE);
  }),
  file: icon((g) => {
    const c = hex('#e9e3ff');
    g.poly([[3, 1.5], [10, 1.5], [13, 4.5], [13, 14.5], [3, 14.5]], c);
    g.poly([[10, 1.5], [10, 4.5], [13, 4.5]], hex('#9a8fc4'));
    for (const y of [7, 9.5, 12]) g.line(5, y, 11, y, 1, hex('#5a5180'));
  }),
  search: icon((g) => {
    const c = hex('#4fd8ff');
    g.ring(6.5, 6.5, 3, 5, c);
    g.line(10, 10, 14, 14, 2.6, c);
    g.disc(5.5, 5.5, 1, WHITE);
  }),
  commit: icon((g) => {
    const c = hex('#ffe34d');
    g.line(0.5, 8, 15.5, 8, 2, c);
    g.disc(8, 8, 4.2, c);
    g.disc(8, 8, 2, hex('#05030b'));
  }),
  branch: icon((g) => {
    const c = hex('#4fffb0');
    g.line(5, 3, 5, 13, 2, c);
    g.disc(5, 2.8, 2, c);
    g.disc(5, 13.2, 2, c);
    g.disc(11.5, 4.5, 2, c);
    g.line(11.5, 6.5, 11.5, 8, 2, c);
    g.line(11.5, 8, 5.5, 11, 2, c);
  }),
  tag: icon((g) => {
    g.poly([[1.5, 8], [6, 2.5], [14.5, 2.5], [14.5, 13.5], [6, 13.5]], hex('#ff4fa3'));
    g.disc(6, 8, 1.4, hex('#05030b'));
  }),
  people: icon((g) => {
    const c = hex('#9ecbff');
    g.disc(8, 5, 3, c);
    g.poly([[2.5, 15], [3.5, 10.5], [6, 9], [10, 9], [12.5, 10.5], [13.5, 15]], c);
  }),
  other: icon((g) => {
    g.poly([[8, 1.5], [14, 8], [8, 14.5], [2, 8]], hex('#7ee787'));
    g.poly([[8, 4], [11, 8], [8, 8]], WHITE);
  }),
};

// which picture and stage act each tool gets (the official server's read-only tools; others fall back to '*')
function look(tool) {
  const pick = (art, act, rarity) => ({ art: `cards/${art}.png`, act, rarity });
  if (/^search_/.test(tool)) return pick(/code/.test(tool) ? 'search' : /issues/.test(tool) ? 'issue' : /pull/.test(tool) ? 'pr' : /commit/.test(tool) ? 'commit' : 'search', 'search', 2);
  if (/issue/.test(tool)) return pick('issue', /^list_/.test(tool) ? 'scan' : 'read', 2);
  if (/pull_request/.test(tool)) return pick('pr', /^list_/.test(tool) ? 'scan' : 'read', 3);
  if (/^actions_|job_logs|workflow/.test(tool)) return pick('actions', /logs/.test(tool) ? 'read' : 'scan', 3);
  if (/file_contents/.test(tool)) return pick('file', 'read', 2);
  if (/commit/.test(tool)) return pick('commit', /^list_/.test(tool) ? 'scan' : 'read', 1);
  if (/branch/.test(tool)) return pick('branch', 'scan', 1);
  if (/tag|release|label/.test(tool)) return pick('tag', /^list_/.test(tool) ? 'scan' : 'read', 1);
  if (/get_me|team|collaborator|user/.test(tool)) return pick('people', 'read', 0);
  return null;
}
const TOOLS = ['actions_get', 'actions_list', 'get_commit', 'get_file_contents', 'get_job_logs', 'get_label', 'get_latest_release', 'get_me', 'get_release_by_tag', 'get_tag', 'get_team_members', 'get_teams', 'issue_read', 'list_branches', 'list_commits', 'list_issue_fields', 'list_issue_types', 'list_issues', 'list_pull_requests', 'list_releases', 'list_repository_collaborators', 'list_tags', 'pull_request_read', 'search_code', 'search_commits', 'search_issues', 'search_pull_requests', 'search_repositories', 'ui_get'];

const cards = { '*': { art: 'cards/other.png', act: 'read', rarity: 1 } };
for (const t of TOOLS) {
  const l = look(t);
  if (l) cards[t] = l;
}
const exe = process.argv[2] || 'github-mcp-server';
const share = {
  format: 'crunch-equipment',
  v: 1,
  id: 'github',
  name: 'GitHub',
  icon: '🐙',
  color: '#7ee787',
  description: 'Read GitHub: repositories, files, issues, pull requests and Actions runs (read-only).',
  mcp: { command: exe, args: ['stdio', '--read-only', '--toolsets=context,repos,issues,pull_requests,actions'], env: ['GITHUB_PERSONAL_ACCESS_TOKEN'], scope: 'shared' },
  cards,
  files: Object.fromEntries(Object.entries(ART).map(([k, png]) => [`cards/${k}.png`, png.toString('base64')])),
};
const out = process.argv[3] || path.join(ROOT, 'docs', 'equipments', 'github.crunch-equipment.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, `${JSON.stringify(share, null, 2)}\n`);
console.log(`${out}: ${Object.keys(cards).length - 1} tools with card looks, ${Object.keys(ART).length} pictures`);
