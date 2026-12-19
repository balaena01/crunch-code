// LAB's mock driver: no model and no outside API is called. A branch "works" by writing files into its own folder
// and returning a claim; the refuter answers from a script. Used by scripts/lab-test.mjs and by a LAB run whose models
// are all the mock provider (screen checks with CRUNCH_PROVIDER=mock).
//   mockLabDriver({ diverge, refute, delayMs }) → { diverge, refute, calls }
//     diverge(ctx) → { files?: { rel: text }, remove?: [rel], claim?, delayMs? }   ctx: { gen, branch, prompt, root }
//     refute(ctx)  → { verdict, reason }                                           ctx: { branch, claim, evidence, refuter }
//   calls: { diverge: [{ id, gen, lens, kind, prompt, forbidden }], refute: [{ id, refuterRef, refuterProvider, sameProvider }] }
//   makeOptimizeProject(dir) / makeAuditProject(dir)  small projects the tests (and a manual try) run on
import fs from 'node:fs';
import path from 'node:path';

const wait = (ms, signal) =>
  new Promise((resolve) => {
    if (!ms || (signal && signal.aborted)) return resolve();
    const t = setTimeout(resolve, ms);
    if (signal) signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

const DEFAULT_DIVERGE = ({ branch }) => ({ claim: { title: `mock ${branch.lens} idea`, summary: 'The mock branch changed nothing.', approachTag: `mock-${branch.lens}`, targetSurface: 'mock' } });
const DEFAULT_REFUTE = () => ({ verdict: 'holds', reason: 'the mock refuter found nothing against it' });
const DEFAULT_CHEF = ({ gen }) => `⟪G${gen}::∇salt/iron⊗{${gen * 7}}⟫`;
const DEFAULT_TASTER = ({ gen }) => `Gen ${gen} tastes overly linear; invert one assumption and probe an orthogonal boundary.`;

export function mockLabDriver({ diverge = DEFAULT_DIVERGE, refute = DEFAULT_REFUTE, confirm = null, lit = null, chef = DEFAULT_CHEF, taster = DEFAULT_TASTER, delayMs = 0 } = {}) {
  const calls = { diverge: [], refute: [], confirm: [], lit: [], chef: [], taster: [] };
  const drv = {
    calls,
    async diverge({ gen, branch, prompt, root, signal, question, env = null, onGuiScreenshot = null, onGuiScopeDenied = null, onGuiUiTree = null }) {
      calls.diverge.push({ id: branch.id, gen, lens: branch.lens, kind: branch.kind, model: branch.modelRef, tier: branch.tier, questionId: question ? question.id : null, prompt, forbidden: (branch.forbiddenPatterns || []).slice() });
      const r = (await diverge({ gen, branch, prompt, root, question, env, onGuiScreenshot, onGuiScopeDenied, onGuiUiTree })) || {};
      await wait(r.delayMs != null ? r.delayMs : delayMs, signal);
      if (signal && signal.aborted) return { text: '', claim: null };
      for (const [rel, text] of Object.entries(r.files || {})) {
        const abs = path.join(root, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, text);
      }
      for (const rel of r.remove || []) fs.rmSync(path.join(root, rel), { force: true });
      return { text: r.claim ? `\`\`\`json\n${JSON.stringify(r.claim)}\n\`\`\`` : '', claim: r.claim || null, ...(r.denied ? { denied: r.denied } : {}) };
    },
    async refute({ branch, claim, evidence, refuter, prompt }) {
      calls.refute.push({ id: branch.id, refuterRef: refuter.ref, refuterProvider: refuter.provider, sameProvider: !!refuter.sameProvider, prompt });
      return (await refute({ branch, claim, evidence, refuter })) || DEFAULT_REFUTE();
    },
    ...(chef
      ? {
          async chef({ gen, prompt, system, modelRef, signal, workspace }) {
            calls.chef.push({ gen, modelRef, prompt, system });
            const r = await chef({ gen, prompt, system, modelRef, signal, workspace });
            if (typeof r === 'string') return { text: r, dish: r };
            return r || { text: '', dish: '' };
          },
        }
      : {}),
    ...(taster
      ? {
          async taster({ gen, dish, prompt, system, modelRef, signal, workspace }) {
            calls.taster.push({ gen, modelRef, dish, prompt, system });
            const r = await taster({ gen, dish, prompt, system, modelRef, signal, workspace });
            if (typeof r === 'string') return { text: r, feedback: r };
            return r || { text: '', feedback: '' };
          },
        }
      : {}),
  };
  if (typeof confirm === 'function') {
    drv.confirm = async ({ branch, claim, evidence, refutation, root, prompt, signal }) => {
      calls.confirm.push({ id: branch.id, claim, evidenceId: evidence?.id || null, prompt });
      const r = (await confirm({ branch, claim, evidence, refutation, root, prompt, signal })) || { confirmed: true, reason: 'confirmed' };
      if (signal && signal.aborted) return { confirmed: false, reason: 'aborted' };
      for (const [rel, text] of Object.entries(r.files || {})) {
        const abs = path.join(root, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, text);
      }
      return r;
    };
  }
  if (typeof lit === 'function') {
    drv.lit = async (ctx) => {
      calls.lit.push({ id: ctx.branch?.id || null, claim: ctx.claim, vaultCount: (ctx.vault || []).length });
      return lit(ctx);
    };
  }
  return drv;
}

// an optimize project: impl.js says its own cost; bench.js prints it as {"score": cost} (lower is better); test.js
// checks that impl.js still works. A branch "optimizes" by writing impl.js with a lower cost.
export function makeOptimizeProject(dir, cost = 100) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'impl.js'), implJs(cost));
  fs.writeFileSync(path.join(dir, 'bench.js'), "const impl = require('./impl.js');\nconsole.log(JSON.stringify({ score: impl.cost }));\n");
  fs.writeFileSync(path.join(dir, 'test.js'), "const impl = require('./impl.js');\nif (impl.sum([1, 2, 3]) !== 6) { console.error('sum broken'); process.exit(1); }\nconsole.log('ok');\n");
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "lab-optimize-fixture", "private": true }\n');
  return dir;
}

export const implJs = (cost, broken = false) => `module.exports = {\n  cost: ${cost},\n  sum: (xs) => ${broken ? '0' : 'xs.reduce((a, b) => a + b, 0)'},\n};\n`;

// an audit project: app.js trims a name, but an empty name is let through (the defect a branch can reproduce)
export function makeAuditProject(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'app.js'), "exports.validName = (s) => typeof s === 'string';\n");
  fs.writeFileSync(path.join(dir, 'test.js'), "const app = require('./app.js');\nif (!app.validName('kujira')) process.exit(1);\nconsole.log('ok');\n");
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "name": "lab-audit-fixture", "private": true }\n');
  return dir;
}

// a PoC that shows the audit project's defect (exit 0 only when it is there)
export const AUDIT_POC = "const app = require('./app.js');\nif (app.validName('')) { console.log('DEFECT: empty name accepted'); process.exit(0); }\nprocess.exit(1);\n";
// a PoC that "shows" nothing real: it always exits 0 (a false positive a refuter must catch)
export const FAKE_POC = "console.log('DEFECT: trust me');\nprocess.exit(0);\n";
