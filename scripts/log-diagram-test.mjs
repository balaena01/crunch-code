// node scripts/log-diagram-test.mjs [--shots] with CRUNCH_SCRATCH set.
// Serve just the LOG modules, fonts and CSS on loopback. No model, sessions, or system clipboard.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { launchBrowser, profilesRoot } from './lib/cdp.mjs';

const scratch = process.env.CRUNCH_SCRATCH;
if (!scratch || !path.isAbsolute(scratch)) throw Error('Set CRUNCH_SCRATCH');
const profiles = path.resolve(scratch, 'log-profiles');
if (profilesRoot(profiles) !== profiles) throw Error('Use a TEMP subfolder of CRUNCH_SCRATCH');
const server = http.createServer((req, res) => {
  const url = req.url;
  if (url === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end('<!doctype html><html data-tier="4"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fonts/fonts.a18c15a7.css"><link rel="stylesheet" href="/style.css"><body><main class="transcript" style="position:fixed;inset:0"></main>');
  }
  if (/^\/(js\/[\w/-]+\.js|fonts\/[\w/.-]+\.(woff2|css)|style\.css)$/.test(url) && !url.includes('..')) {
    const file = new URL('../web' + url, import.meta.url);
    if (fs.existsSync(file)) {
      res.setHeader('Content-Type', { '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }[path.extname(url)]);
      return res.end(fs.readFileSync(file));
    }
  }
  res.writeHead(404).end();
});

async function scenario(lang, phone) {
  localStorage.setItem('adhd-herness:lang', lang);
  document.documentElement.classList.toggle('is-mobile', phone);
  document.body.classList.toggle('m-pager', phone);
  const { Transcript, flushText } = await import('/js/transcript.js');
  const { t } = await import('/js/i18n.js');
  const root = document.querySelector('.transcript');
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { copied = s; } } });
  document.execCommand = () => false;
  const tr = new Transcript(root);
  tr.quiet = true;
  const stats = { time: 2, tokIn: 10, tokOut: 10, rank: 'A' };
  const visible = (el) => el && getComputedStyle(el).display !== 'none';
  const result = {};
  const apply = (v, e) => {
    if (e.type === 'text.delta') v.text(e.text);
    if (e.type === 'limit' || e.type === 'notice') v.notice('Limit');
    if (e.type === 'context') v.context({ runtime: { date: 'today' } });
    if (e.type === 'thinking.delta') v.thinking('thinking');
    if (e.type === 'thinking.end') v.thinkingEnd();
    if (e.type === 'tool.call') v.tool({ id: 'f', name: 'read_file', args: {} });
    if (e.type === 'tool.result') v.toolResult({ id: 'f', ok: true, output: 'ok' });
  };
  const text = (s) => ({ type: 'text.delta', text: s });
  const events = (...types) => types.map((type) => ({ type }));
  const work = [text('Checking'), ...events('notice', 'tool.call', 'tool.result', 'thinking.delta', 'thinking.end')];
  for (const stored of [false, true]) {
    for (const tail of ['limit', 'usage limit', 'notice limit', 'context notice', '']) {
      const v = tr.startAssistant('Mock');
      const seq = [...work, text('Progress'), ...events('notice'), text('Done.'), ...events(...tail.split(' ').filter(Boolean), 'usage', 'step.end', 'turn.end')];
      if (stored) v.drawStored(seq, apply);
      else seq.forEach((e) => apply(v, e));
      flushText();
      const correct = () => [...v.blocks.children].filter(visible).map((n) => n.textContent).join('') === 'Done.';
      // Work stays expanded until finish() marks the turn complete.
      const live = [...v.blocks.children].filter(visible).map((n) => n.textContent);
      v.finish(stats);
      result[(stored ? 'history ' : 'live ') + tail] = live.includes('Progress') && live.includes('Done.') && correct();
    }
  }
  root.replaceChildren();
  const diagram = 'flowchart LR\n  A["日本語の長い引用ラベルで入力を判定する\\n</think>"] --> B{"分岐"}\n  B -->|はい| C["本文を表示"]\n  B -->|いいえ| D["保留"]\n  C --> E["完了"]\n  D --> E';
  const ascii = ['  入力  | 処理    | 結果\n  ABCD  | test    | OK\n        |         |\n        +--------->', '開始 → 判定 → 終了\n  |      |\n  +------+----> 次の確認まで待機してから再開する'];
  const ticks = '```';
  const fence = (lang, s) => ticks + lang + '\n' + s + '\n' + ticks;
  const replay = tr.startAssistant('Mock');
  const cycle = 'flowchart LR\nA[入力] --> B{確認}\nB -->|はい| C[保存]\nB -->|修正| A\nC -->|再試行| C';
  const sequence = [
    'sequenceDiagram', 'actor U as 利用者', 'participant S as サーバー',
    'Note over U,S: 申請内容の確認', 'loop 再試行', 'U->>S: 送信', 'S->>S: 入力を検証',
    'alt 有効', 'S-->>U: 完了', 'else 不備あり', 'S-->>U: 修正を依頼', 'end', 'end',
    'opt 完了時', 'U->>S: 履歴を取得', 'end',
  ].join('\n');
  const directions = ['LR', 'RL', 'TD', 'TB', 'BT'];
  const other = 'sequenceDiagram\nautonumber\nNote left of A: 開始\nA->B: first\nNote right of B: 注記\nB-->A: second\nA->>C: </text><script>bad</script>';
  const chain = Array.from({ length: 64 }, (_, i) => 'N' + i).join('-->');
  const invalid = [
    'graph LR\nA-->|"bad|B\nB-->A', 'graph TD\nA[/shape]-->A',
    'graph LR;subgraph S;A-->B', 'graph TD;A;end', 'graph TD;subgraph S;end',
    'graph LR;subgraph S;subgraph T;subgraph U;subgraph V;A;end;end;end;end',
    'graph LR;subgraph S;A;click A callback;end', 'graph TD;A:::safe;style A fill:red;CLICK A callback',
    'graph LR;A\nstyle A "red\nclick A callback\nblue"', 'graph TD;subgraph S[bad;A;end',
    'graph LR;subgraph "' + 'a'.repeat(513) + '";A;end',
    'stateDiagram-v2\n[*] --> Idle\nclick Idle callback', 'stateDiagram\n[*] -->',
    'graph TD;subgraph S;A;end;subgraph T;' + chain + ';end',
    'graph LR;subgraph S;A;end;subgraph T;B;end;' + 'A-->B;'.repeat(97),
    'graph LR\n' + chain + '\n' + 'N0-->N63\n'.repeat(10),
    'sequenceDiagram\n' + ('A->>A: ' + '行<br>'.repeat(10) + '確認\n').repeat(40),
    'flowchart LR\nA -->', 'flowchart LR\nA --> B\nclick B "https://invalid.example"', 'graph LR\nA-->A-->',
    'graph LR\nA-->' + 'x'.repeat(16000), 'graph LR\n' + 'A-->A\n'.repeat(97),
    'graph TD\n' + Array.from({ length: 65 }, (_, i) => 'N' + i).join('-->') + '-->N0',
    ...['A->>B: test\nend', 'alt test\nA->>B: test', 'A->>+B: activation', 'A->>B: ok\nactivate B',
      'A->>B: ok\npar test', 'A->>B: ok\nNote over A,B,C: test', 'A->>B: ok\nparticipant C',
      'loop test\nA->>B: test\nelse x\nB->>A: no\nend', 'A->>B: ok\nA-?>B: no',
      'A->>B: ok\n%%{init: {}}%%', 'A->>B: ok;B->>A: test', 'A->>B: ' + 'a'.repeat(513),
      'loop x\n'.repeat(7) + 'A->>B: ok\n' + 'end\n'.repeat(7), 'A->>A: test\n'.repeat(101),
      Array.from({ length: 13 }, (_, i) => 'A->>P' + i + ': ok').join('\n'),
    ].map((body) => 'sequenceDiagram\n' + body.trim()),
  ];
  const hostile = 'graph TD;A["</text><script>bad</script><image href=bad>"] --> B';
  replay.drawStored([text([diagram, hostile, ...invalid].map((s) => fence('mermaid', s)).join('\n')), ...events('limit', 'usage', 'step.end', 'turn.end')], apply);
  replay.finish(stats);
  flushText();
  const [first, untrusted, ...fallback] = replay.blocks.querySelectorAll('.md-code');
  result.replay = !!first.querySelector('svg') && visible(first.closest('.md'));
  result.safe = !!untrusted.querySelector('svg') && !untrusted.querySelector('image,script,foreignObject,a,img,style,[href],[onload]') && untrusted.querySelector('svg').textContent.includes('<script>');
  result.fallback = fallback.length === invalid.length && fallback.every((b, i) => !b.querySelector('svg') && visible(b.querySelector('pre')) && b.querySelector('code').textContent === invalid[i]);
  root.replaceChildren();
  const branch = 'graph TD;A-->B;A-->C;B-->D;C-->D;D-->|再確認|B;D-.->|再入力|A;E-->F;F-->E';
  // A second input skips two differently sized boxes and joins a longer chain.
  const merge = [
    'flowchart LR',
    'P["海辺の撮影会\\n港から灯台までの写真を集める"] --> Q["日付で整理\\n(朝・昼・夜)"]',
    'Q --> R["見開きの構図を決める\\n写真に説明を付けて\\nページごとに並べる\\n見本を確認"]',
    'S["別冊の地図\\n(散歩コース)"] --> T["一冊にまとめる\\n全ページを確認"]',
    'R --> T', 'T --> U["表紙を追加\\n写真集 2026"]', 'U --> V["印刷所に送る"]',
  ].join('\n');
  const merges = directions.map((d) => merge.replace('LR', d));
  const busy = 'graph TD;A-->B-->C-->D;X-.->|地図|C;Y-->C;C-->C';
  // Three parallel rows, two merges and two inputs approaching from below.
  const parallel = [
    'flowchart LR', 'Map[地図] --> Proof[校正]', 'Proof --> Book[製本]',
    'Art[挿絵] --> Color[彩色]', 'Color --> Book', 'Card[付録] --> Print[印刷]',
    'Book --> Box[梱包]', 'Print --> Box', 'Note[手紙] --> Box', 'Box --> Post[発送]',
  ].join('\n');
  const rowsByDirection = directions.map((d) => parallel.replace('LR', d));
  const labelled = parallel.replace('--> Color', '-->|確認| Color');
  const samples = [...directions.map((d) => cycle.replace('LR', d)), 'graph TD;A<-->B', other, branch,
    'graph BT;A-->|自分に戻る長いラベルを折り返して表示|A', 'graph LR;' + chain + '-->N0', ...merges, busy,
    ...rowsByDirection, labelled, sequence];
  const history = tr.startAssistant('Mock');
  history.drawStored([text(samples.map((s) => fence('mermaid', s)).join('\n')), ...events('usage', 'step.end', 'turn.end')], apply);
  history.finish(stats);
  flushText();
  const graphs = [...history.blocks.querySelectorAll('.md-flow')].map((box) => box.querySelector('svg'));
  result.historyDiagrams = graphs.length === samples.length && graphs.every((g) => g && visible(g.closest('.md')));
  const inside = (g) => {
    const b = g.getBBox();
    return b.x >= 0 && b.y >= 0 && b.x + b.width <= g.viewBox.baseVal.width && b.y + b.height <= g.viewBox.baseVal.height;
  };
  result.bounds = graphs.every((g) => g && inside(g));
  directions.forEach((d, i) => {
    const g = graphs[i], axis = ['LR', 'RL'].includes(d) ? 'x' : 'y';
    const sign = ['RL', 'BT'].includes(d) ? -1 : 1;
    const routes = [...g.querySelectorAll('polyline')];
    const heads = [...g.querySelectorAll(':scope > polygon')];
    result['cycle ' + d] = routes.length === 2 && heads.length === 4 && g.textContent.includes('修正') && g.textContent.includes('再試行')
      && heads.slice(0, 2).every(({ points: p }) => sign * (p[0][axis] - p[1][axis]) > 0)
      && routes.every(({ points: p }, j) => {
        const tip = p[p.length - 1], prev = p[p.length - 2], head = heads[j + 2].points;
        return sign * (tip[axis] - p[0][axis]) < 0 && ['x', 'y'].every((k) =>
          tip[k] === head[0][k] && Math.sign(tip[k] - prev[k]) === Math.sign(tip[k] - (head[1][k] + head[2][k]) / 2));
      }) && heads[1].points[0][axis] !== heads[3].points[0][axis];
  });
  const pair = [...graphs[5].querySelectorAll(':scope > polygon')];
  result.mutual = pair.length === 2 && pair[0].points[0].y > pair[0].points[1].y && pair[1].points[0].y < pair[1].points[1].y;
  result.notes = ['開始', '注記', '1. first', '2. second', '<script>'].every((s) => graphs[6].textContent.includes(s))
    && !graphs[6].querySelector('image,script,foreignObject,a,img,style,[href],[onload]');
  result.branch = graphs[7].querySelectorAll('polyline').length === 3 && graphs[7].textContent.includes('再確認')
    && !!graphs[7].querySelector('polyline[stroke-dasharray="4 3"]');
  result.self = graphs[8].querySelectorAll('polyline').length === 1 && graphs[8].textContent.includes('折り返して表示');
  result.maxCycle = graphs[9].querySelectorAll('g rect').length === 64 && graphs[9].querySelectorAll('polyline').length === 1;
  directions.forEach((d, i) => {
    const g = graphs[10 + i];
    const horizontal = d === 'LR' || d === 'RL';
    const u = horizontal ? 'x' : 'y', v = horizontal ? 'y' : 'x';
    const sign = d === 'RL' || d === 'BT' ? -1 : 1;
    const boxes = [...g.querySelectorAll('g rect')].map((r) => {
      const m = r.parentElement.transform.baseVal[0].matrix;
      return { x: m.e, y: m.f, w: r.width.baseVal.value, h: r.height.baseVal.value };
    });
    const half = (b, axis) => (axis === 'x' ? b.w : b.h) / 2;
    const [first, source, next, last, join, ...rest] = boxes;
    const bypass = g.querySelector('polyline')?.points;
    const tips = [...g.querySelectorAll(':scope > polygon')].map((p) => p.points[0]);
    result['main line ' + d] = [next, last, join, ...rest].every((b) => b[v] === first[v])
      && [...g.querySelectorAll('path')].every((p) => p.getBBox()[horizontal ? 'height' : 'width'] === 0);
    result['bypass ' + d] = bypass?.length === 3 && bypass[0][v] === source[v] && bypass[1][v] === source[v]
      && bypass[0][u] === source[u] + sign * half(source, u) && bypass[1][u] === join[u]
      && [next, last].every((b) => source[v] - b[v] - half(b, v) >= 12)
      && bypass[2][u] === join[u] && bypass[2][v] === join[v] + half(join, v);
    result['merge tips ' + d] = tips.length === 6 && tips[2][u] === join[u] && tips[2][v] === join[v] + half(join, v)
      && tips[3][u] === join[u] - sign * half(join, u) && tips[3][v] === join[v];
  });
  const shared = graphs[samples.indexOf(busy)];
  const tips = [...shared.querySelectorAll(':scope > polygon')].map(({ points: p }) => p[0].x + ',' + p[0].y);
  result.busyMerge = tips.length === 6 && new Set(tips).size === 6 && shared.textContent.includes('地図')
    && !!shared.querySelector('polyline[stroke-dasharray="4 3"]');
  directions.forEach((d, i) => {
    const g = graphs[samples.indexOf(rowsByDirection[i])];
    const horizontal = d === 'LR' || d === 'RL';
    const u = horizontal ? 'x' : 'y', v = horizontal ? 'y' : 'x';
    const sign = d === 'RL' || d === 'BT' ? -1 : 1;
    const paths = [...g.querySelectorAll(':scope > path, :scope > polyline')];
    const heads = [...g.querySelectorAll(':scope > polygon')];
    const boxes = [...g.querySelectorAll('g rect')].map((r) => {
      const m = r.parentElement.transform.baseVal[0].matrix;
      return { x: m.e, y: m.f, w: r.width.baseVal.value, h: r.height.baseVal.value };
    });
    const straight = (p) => p.getBBox()[horizontal ? 'height' : 'width'] === 0;
    result['straight rows ' + d] = paths.length === 9 && [0, 2, 3, 4, 5, 8].every((j) => straight(paths[j]));
    // Sample actual rendered curves, including the parts hidden behind boxes.
    result['no penetration ' + d] = paths.every((p) => {
      const length = p.getTotalLength();
      for (let s = 1; s < length; s += 2) {
        const { x, y } = p.getPointAtLength(s);
        if (boxes.some((b) => Math.abs(x - b.x) < b.w / 2 - 0.1 && Math.abs(y - b.y) < b.h / 2 - 0.1)) return false;
      }
      return true;
    });
    const separate = (a, b) => a.x + a.width < b.x || b.x + b.width < a.x || a.y + a.height < b.y || b.y + b.height < a.y;
    result['distinct arrows ' + d] = heads.length === 9 && heads.every((h, j) => {
      const end = paths[j].getPointAtLength(paths[j].getTotalLength());
      return Math.hypot(end.x - h.points[0].x, end.y - h.points[0].y) < 0.1 &&
        heads.slice(j + 1).every((other) => separate(h.getBBox(), other.getBBox()));
    });
    const lanes = [...g.querySelectorAll('polyline')].map((p) => p.points);
    result['ordered turns ' + d] = lanes.length === 2 && lanes.every((p) => p.length === 3
      && p[0][v] === p[1][v] && p[1][u] === p[2][u] && p[1][v] > p[2][v])
      && lanes[0][0][v] < lanes[1][0][v] && sign * (lanes[1][2][u] - lanes[0][2][u]) > 0;
  });
  const marked = graphs[samples.indexOf(labelled)];
  // Both halves of each connection lie before the second node column.
  // Label padding and font metrics can vary across browsers.
  const secondColumn = marked.querySelectorAll('g rect')[4].parentElement.transform.baseVal[0].matrix.e;
  const rowSegments = [...marked.querySelectorAll('path')].filter((p) => p.getBBox().x < secondColumn);
  result.labelledRows = marked.textContent.includes('確認') && rowSegments.length === 6 &&
    rowSegments.every((p) => p.getBBox().height === 0);
  const seq = graphs.at(-1);
  const messages = [...seq.querySelectorAll('.md-sequence-message')];
  result.order = messages.map((m) => m.textContent).join('/') === '送信/入力を検証/完了/修正を依頼/履歴を取得'
    && messages.every((m, i) => !i || m.getBBox().y > messages[i - 1].getBBox().y);
  result.sequence = seq.getAttribute('aria-label') === t('tr.flow.sequence')
    && ['利用者', 'サーバー', '申請内容の確認', 'loop 再試行', 'alt 有効', 'else 不備あり', 'opt 完了時'].every((s) => seq.textContent.includes(s));
  const lines = messages.map((m) => m.nextElementSibling);
  const dx = (p) => p.getPointAtLength(p.getTotalLength()).x - p.getPointAtLength(0).x;
  result.responses = dx(lines[0]) > 0 && dx(lines[1]) === 0 && lines[1].getBBox().height > 0
    && dx(lines[2]) < 0 && lines[2].getAttribute('stroke-dasharray') !== 'none';
  const audit = [
    'flowchart LR',
    'subgraph S1["1. 認証・入口"]',
    'A1["QRコードAPI GET素通り"] --> F1["POST+JSON+PagePass必須化"]',
    'A2["Workflow API フォルダ未検証"] --> F2["登録済みフォルダ限定・UNC拒否"]',
    'A3["再起動handover・ローカル判定"] --> F3["定数時間比較・転送ヘッダ拒否"]',
    'end',
    'subgraph S2["2. AIコマンド・ファイル保護"]',
    'B1["Codex装備の環境変数が丸見え"] --> G1["シェルから環境変数を空に隔離"]',
    'B2["退避config・一時tmp・ペルソナ漏れ"] --> G2["JSとRust両方の鍵ガードを拡張"]',
    'B3["Scratch・Skill閲覧の抜け"] --> G3["秘密ファイル除外・リンク再確認"]',
    'end',
    'subgraph S3["3. ログ・画面・保存先"]',
    'C1["マウス機密入力がログに平文保存"] --> H1["ターン跨ぎで伏字化"]',
    'C2["Forge・装備・LAB・Workflowの無マスク"] --> H2["既知シークレット統一＋全面伏字"]',
    'C3["Desktopログ不足・0o600未指定"] --> H3["Rust伏字強化＋0o600徹底"]',
    'end',
  ].join('\n');
  const nested = 'graph TD;subgraph 外側;subgraph id[内側];subgraph "深い 層";direction LR;A-->B;end;end;end;' +
    'subgraph S;direction TD;C-->D;end;B-->|移動|C;D-->A';
  const shapes = 'graph LR;A([開始]) --> B[[関数]] --> C[(データベース)] --> D{{条件}} --> E(((完了))) --> F[/入力/] --> G>出力]';
  const arrows = 'graph TD;A -. 破線 .-> B == 太線 ==> C -- 線 --- D -.->|点| E ==>|太| F o--o G x--x H ~~~ I';
  const styles = 'graph LR;A["単独"]:::red;classDef red fill:url(https://invalid.example);class A red;style A fill:red;linkStyle 0 stroke:red';
  const states = 'stateDiagram-v2\n[*] --> Idle\nIdle --> Running : start\nstate "待機中" as Idle\nRunning --> [*]';
  const unsafe = 'graph LR;subgraph X["<img onerror=bad>"];A[["javascript:bad"]]-->B;end';
  const extra = [audit, nested, shapes, arrows, styles, states, states.replace('-v2', ''), unsafe, 'graph TD\nA[/shape/]-->A',
    'graph LR;Ao--oBx--xC:::red-->End', 'stateDiagram-v2\n[*] --> Ready\nReady --> [*] : <img onerror=bad>'];
  root.replaceChildren();
  const added = tr.startAssistant('Mock');
  added.drawStored([text(extra.map((s) => fence('mermaid', s)).join('\n')), ...events('usage', 'step.end', 'turn.end')], apply);
  added.finish(stats);
  flushText();
  const rendered = [...added.blocks.querySelectorAll('.md-code')].map((el) => el.querySelector('svg'));
  result.extraBounds = rendered.length === extra.length && rendered.every((g) => g && inside(g));
  const [groups, cross, forms, routes, plainNode, v2, v1, escaped, slanted, compact, safeState] = rendered;
  const rects = (g, selector) => [...g.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());
  const encloses = (outer, inner) => outer.left < inner.left && outer.right > inner.right && outer.top < inner.top && outer.bottom > inner.bottom;
  if (groups) {
    result.groupBorders = [...groups.querySelectorAll(':scope > rect')].every((r) => {
      const style = getComputedStyle(r);
      return style.stroke !== 'none' && style.strokeDasharray !== 'none' && Number(style.strokeOpacity) > 0;
    });
    const frames = rects(groups, ':scope > rect').sort((a, b) => a.top - b.top);
    const titles = rects(groups, ':scope > text').sort((a, b) => a.top - b.top);
    const nodes = rects(groups, 'g rect');
    const paths = rects(groups, 'path');
    result.groupFrames = frames.length === 3 && titles.length === 3 && nodes.length === 18 && paths.length === 9 &&
      frames.every((f, i) => {
        const boxes = nodes.filter((n) => encloses(f, n));
        return (!i || frames[i - 1].bottom < f.top) && encloses(f, titles[i]) &&
          boxes.length === 6 && boxes.every((n, j) => titles[i].bottom < n.top && boxes.slice(j + 1).every((b) =>
            n.right < b.left || b.right < n.left || n.bottom < b.top || b.bottom < n.top)) &&
          paths.filter((p) => encloses(f, p) && p.height === 0 && p.top > titles[i].bottom).length === 3;
      });
    result.groupText = [...audit.matchAll(/"([^"]+)"/g)].every((m) => groups.textContent.includes(m[1])) &&
      [...groups.querySelectorAll('g rect')].every((r) => rects(r.parentElement, 'text').every((b) => encloses(r.getBoundingClientRect(), b)));
  } else result.groupFrames = false;
  result.crossGroup = cross?.querySelectorAll(':scope > rect').length === 4 && cross.querySelectorAll('polyline').length === 2 &&
    ['外側', '内側', '深い 層', '移動'].every((s) => cross.textContent.includes(s)) &&
    [...cross.querySelectorAll('path')].every((p, i) => i ? !p.getBBox().width : !p.getBBox().height);
  if (cross) {
    const obstacles = rects(cross, 'g rect, text');
    result.crossClear = [...cross.querySelectorAll('polyline')].every((p) => {
      const matrix = p.getScreenCTM();
      for (let s = 1; s < p.getTotalLength(); s += 2) {
        const { x, y } = p.getPointAtLength(s).matrixTransform(matrix);
        if (obstacles.some((r) => x > r.left && x < r.right && y > r.top && y < r.bottom)) return false;
      }
      return true;
    });
  }
  result.shapes = forms?.querySelectorAll('g polygon').length === 3 && forms.querySelectorAll('g path').length === 4 &&
    forms.querySelectorAll('g circle').length === 1 && !!slanted?.querySelector('g polygon');
  result.arrows = routes?.querySelectorAll('circle').length === 2 && routes.querySelectorAll(':scope > polygon').length === 4 &&
    routes.querySelectorAll('path[stroke-dasharray="4 3"]').length === 4 && routes.querySelectorAll('path[stroke-width="3"]').length === 4 &&
    routes.querySelectorAll('path').length === 14 && ['破線', '太線', '線', '点', '太'].every((s) => routes.textContent.includes(s));
  result.ignoreStyles = plainNode?.textContent === '単独' && !/invalid\.example|fill:red|stroke:red/.test(plainNode.outerHTML);
  result.compact = compact?.textContent === 'ABCEnd' && compact.querySelectorAll('circle').length === 2;
  result.escapedState = safeState?.textContent.includes('<img onerror=bad>') && !safeState.querySelector('img,[onerror]');
  result.states = [v1, v2].every((g) => g?.querySelectorAll('circle').length === 3 && g.querySelectorAll(':scope > polygon').length === 3 &&
    ['待機中', 'Running', 'start'].every((s) => g.textContent.includes(s)));
  result.escapedGroup = escaped?.textContent.includes('<img onerror=bad>') && escaped.textContent.includes('javascript:bad') &&
    !escaped.querySelector('image,script,foreignObject,a,img,style,[href],[onload],[onerror]');
  const show = (sample) => {
    root.replaceChildren();
    const live = tr.startAssistant('Mock');
    live.text(fence('mermaid', sample).slice(0, -3));
    flushText();
    const open = !!live.blocks.querySelector('pre.open') && !live.blocks.querySelector('svg');
    live.text(ticks);
    flushText();
    const box = live.blocks.querySelector('.md-flow');
    const source = box.querySelector('.md-flow-source');
    source.click();
    live.text('\n');
    live.notice('Limit');
    live.finish(stats);
    flushText();
    const ok = source.isConnected && visible(box.querySelector('pre')) && box.querySelector('code').textContent === sample;
    source.click();
    const panel = box.querySelector('.md-flow-graph');
    if (phone || panel.scrollHeight > panel.clientHeight) box.querySelector('.md-flow-fit').click();
    root.scrollTop = 0;
    return open && ok && visible(panel) && panel.scrollWidth <= panel.clientWidth + 1 && panel.scrollHeight <= panel.clientHeight + 1
      && root.scrollWidth <= root.clientWidth && [...box.querySelectorAll('button')].every((b) => b.getBoundingClientRect().right <= innerWidth);
  };
  for (const [name, sample] of Object.entries({ cycle, sequence, audit, states })) {
    result[name + ' live'] = show(sample);
    root.querySelector('.md-copy').click();
    await Promise.resolve();
    result[name + ' copy'] = copied === sample;
  }
  window.showExample = (name) => show(name === 'cycle' ? cycle : sequence);
  const a = [
    '[Plan A: 映像の編集と書き出し]',
    '  |<--- <clip> 映像 --->|<- </clip> ±2s ->|<- 字幕 ->|<- 音声 ->|<- 全体の確認 ->|[END]',
    '       色を調整する          余白を追加        字幕を挿入     音量を調整      通して再生         保存',
    '      (color_gain=0.25)    (pad=2.0)         (fade=1.4)    (level=0.8)    (speed=1.0) (0.7)',
  ].join('\n');
  const b = [
    '[Plan B: プレビュー]',
    '  |<---------- <clip> 映像 ---------->|<- </clip> ±2s ->|<---------- 全体の確認 ---------->|',
    '               色を調整する                 余白を追加                    通して再生',
    '              (color_gain=0.25)            (pad=2.0)                   (speed=1.0)',
  ].join('\n');
  const combined = a + '\n\n' + b;
  const plain = [a.slice(0, a.lastIndexOf('\n')), a.replace(' (0.7)', ''), b.replace('余白を追加', ''),
    combined + '\nextra', combined.replace('±2s ->|', '±2s |'), a.replace('(fade=1.4)', '(fade)'),
    a.replace('[END]', ''), a.replace('[END]', '[END'), a.replace('音声', '音声|'), a + '\n'.repeat(16000),
    'Title\n| one | two |\n  sample     data\n  (1)  (2)', '[List]\n|<--- alpha --->|<--- beta --->|\nfirst  second\n(1) (2) more'];
  root.replaceChildren();
  const restored = tr.startAssistant('Mock');
  const mixed = [fence('text', a), ...plain.map((s) => fence('text', s)), fence('text', b),
    fence('mermaid', diagram), fence('text', b.replace('±2s', '<img src=x onerror=bad>')), fence('text-extra', a)];
  restored.drawStored([text(mixed.join('\n')), ...events('limit', 'usage', 'step.end', 'turn.end')], apply);
  restored.finish(stats);
  flushText();
  const blocks = [...restored.blocks.querySelectorAll('.md-code')];
  const cells = (el) => [...el.querySelectorAll('.md-interval-cell')];
  result.intervalHistory = cells(blocks[0]).length === 6 && cells(blocks.at(-4)).length === 3
    && !!blocks.at(-3).querySelector('svg') && !blocks.at(-1).querySelector('.md-intervals');
  result.intervalPlain = plain.every((s, i) => {
    const block = blocks[i + 1];
    return !block.classList.contains('md-flow') && visible(block.querySelector('pre')) && block.querySelector('code').textContent === s;
  });
  result.intervalEscaping = !blocks.at(-2).querySelector('img,script,[onerror]') &&
    cells(blocks.at(-2))[1]?.firstChild.textContent === '</clip> <img src=x onerror=bad>';
  const showIntervals = (fit) => {
    root.replaceChildren();
    const live = tr.startAssistant('Mock');
    live.text(fence('text', combined).slice(0, -3));
    flushText();
    result.intervalOpen = !!live.blocks.querySelector('pre.open') && !live.blocks.querySelector('.md-intervals');
    live.text(ticks);
    flushText();
    const box = live.blocks.querySelector('.md-flow');
    const rows = [...box.querySelectorAll('.md-interval-row')];
    const first = rows[0];
    first.scrollLeft = 67;
    const offset = first.scrollLeft;
    live.text('\n');
    live.notice('Limit');
    live.finish(stats);
    flushText();
    result.intervalPan = first.isConnected && (!phone || (offset > 0 && first.scrollLeft === offset));
    result.intervalTouch = !phone || (rows[1].scrollLeft === 0 && getComputedStyle(first).touchAction === 'manipulation');
    first.scrollLeft = 0;
    if (fit) box.querySelector('.md-flow-fit').click();
    root.scrollTop = 0;
    return box;
  };
  const intervals = showIntervals(false);
  window.showIntervals = (fit) => { showIntervals(fit); };
  const rows = [...intervals.querySelectorAll('.md-interval-row')];
  const hint = intervals.querySelector('.md-interval-hint');
  result.intervalHint = visible(hint) === phone && hint.textContent === t('tr.flow.scroll');
  result.intervalTitles = [...intervals.querySelectorAll('.md-interval-title')].map((h) => h.textContent).join('\n')
    === [a, b].map((s) => s.split('\n')[0]).join('\n');
  result.intervalCells = rows.length === 2 && rows[0].children.length === 6 && rows[1].children.length === 3 &&
    cells(intervals).map((c) => [...c.children].map((e) => e.textContent).join('/')).join('|') === [
      '<clip> 映像/色を調整する/(color_gain=0.25)', '</clip> ±2s/余白を追加/(pad=2.0)', '字幕/字幕を挿入/(fade=1.4)',
      '音声/音量を調整/(level=0.8)', '全体の確認/通して再生/(speed=1.0)', '[END]/保存/(0.7)',
      '<clip> 映像/色を調整する/(color_gain=0.25)', '</clip> ±2s/余白を追加/(pad=2.0)', '全体の確認/通して再生/(speed=1.0)',
    ].join('|');
  const contained = () => root.scrollWidth <= root.clientWidth && cells(intervals).every((c) =>
    c.scrollWidth <= c.clientWidth + 1 && [...c.children].every((span) => span.scrollWidth <= span.clientWidth + 1));
  result.intervalAligned = contained() && rows.every((row) => cells(row).every((c) =>
    [...c.children].every((el, i) => el.offsetTop === row.firstChild.children[i].offsetTop)));
  intervals.querySelector('.md-flow-fit').click();
  result.intervalFit = !visible(hint) && contained() && rows.every((r) => r.scrollWidth <= r.clientWidth + 1) &&
    [...intervals.querySelectorAll('button')].every((el) => el.getBoundingClientRect().right <= innerWidth);
  const toggle = intervals.querySelector('.md-flow-source');
  toggle.click();
  result.intervalSource = visible(intervals.querySelector('pre')) && intervals.querySelector('code').textContent === combined;
  toggle.click();
  intervals.querySelector('.md-copy').click();
  await Promise.resolve();
  result.intervalCopy = copied === combined && visible(intervals.querySelector('.md-flow-graph.fit'));
  root.replaceChildren();
  const v = tr.startAssistant('Mock');
  v.text(fence('mermaid', diagram).slice(0, -3));
  flushText();
  result.open = !v.blocks.querySelector('svg') && !!v.blocks.querySelector('pre.open');
  v.text(ticks);
  flushText();
  const source = v.blocks.querySelector('.md-flow-source');
  source.click();
  v.text('\n' + ascii.map((s) => fence('text', s)).join('\n'));
  v.notice('Limit');
  v.finish(stats);
  flushText();
  await document.fonts.ready;
  const [box, ...texts] = v.blocks.querySelectorAll('.md-code');
  const svg = box.querySelector('svg');
  result.source = source.isConnected && visible(box.querySelector('pre')) && box.querySelector('code').textContent === diagram && source.textContent === t('tr.flow.diagram');
  source.click();
  const panel = box.querySelector('.md-flow-graph');
  result.graph = visible(panel) && svg.textContent.includes('</think>') && svg.textContent.includes('いいえ') && !svg.textContent.includes('\\n') && visible(box.closest('.md'));
  result.labels = [...svg.querySelectorAll('g rect')].every((r) => [...r.parentElement.querySelectorAll('text')].every((n) => n.getBBox().width <= r.getBBox().width));
  const fit = box.querySelector('.md-flow-fit');
  fit.click();
  result.fit = panel.scrollWidth <= panel.clientWidth + 1;
  fit.click();
  result.pan = !phone || panel.scrollWidth > panel.clientWidth;
  result.touch = !phone || [panel, svg.querySelector('text'), texts[1].querySelector('code')].every((el) => getComputedStyle(el).touchAction === 'manipulation');
  box.querySelector('.md-copy').click();
  await Promise.resolve();
  result.copy = copied === diagram && !visible(box.querySelector('pre'));
  texts[1].querySelector('.md-copy').click();
  result.copyText = copied === ascii[1];
  navigator.clipboard.writeText = async () => { throw Error('Clipboard unavailable'); };
  box.querySelector('.md-copy').click();
  await new Promise((r) => setTimeout(r, 0));
  result.selection = visible(box.querySelector('pre')) && document.getSelection().toString() === diagram;
  document.getSelection().removeAllRanges();
  source.click();
  result.ascii = texts.length === 2 && texts.every((b, i) => b.querySelector('code').textContent === ascii[i] && getComputedStyle(b.querySelector('code')).whiteSpace === 'pre');
  const offsets = [...texts[0].querySelector('code').textContent.matchAll(/\|/g)].map(({ index }) => {
    const r = document.createRange();
    r.setStart(texts[0].querySelector('code').firstChild, index);
    r.setEnd(texts[0].querySelector('code').firstChild, index + 1);
    return r.getBoundingClientRect().left;
  });
  result.columns = offsets[0] > 0 && Math.abs(offsets[0] - offsets[2]) < 1 && Math.abs(offsets[1] - offsets[5]) < 1;
  result.width = root.scrollWidth <= root.clientWidth && (!phone || texts[1].querySelector('pre').scrollWidth > texts[1].clientWidth);
  result.language = document.documentElement.lang === lang && source.textContent === t('tr.flow.source');
  result.local = performance.getEntriesByType('resource').every((r) => new URL(r.name).origin === location.origin);
  root.scrollTop = 0;
  return result;
}

let browser;
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = await launchBrowser({ profiles });
  for (const lang of ['ja', 'en']) for (const width of [360, 1100]) {
    const page = await browser.page({ width, height: 840, mobile: width < 500 });
    try {
      await page.go('http://127.0.0.1:' + server.address().port + '/');
      await new Promise((r) => setTimeout(r, 220));
      const result = await page.eval('(' + scenario.toString() + ')("' + lang + '",' + (width < 500) + ')');
      const failed = Object.keys(result).filter((k) => !result[k]);
      console.log(lang, width, Object.keys(result).length, 'checks, failures:', failed, 'exceptions:', page.errors.length);
      if (failed.length || page.errors.length) process.exitCode = 1;
      if (process.argv.includes('--shots')) {
        await new Promise((r) => setTimeout(r, 1800));
        await page.shot(path.join(scratch, 'log-' + lang + '-' + width + '.png'));
        for (const name of ['cycle', 'sequence']) {
          await page.eval('window.showExample("' + name + '")');
          await new Promise((r) => setTimeout(r, 420));
          await page.shot(path.join(scratch, name + '-' + lang + '-' + width + '.png'));
        }
        for (const fit of [false, true]) {
          await page.eval('window.showIntervals(' + fit + ')');
          await new Promise((r) => setTimeout(r, 420));
          await page.shot(path.join(scratch, (fit ? 'interval-fit-' : 'interval-') + lang + '-' + width + '.png'));
        }
      }
    } finally { page.close(); }
  }
} finally {
  server.close();
  if (browser) await browser.close();
}
