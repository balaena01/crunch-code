// GUILD → KERNEL: the kernel's proved rules as relics. Each theorem Lean checked becomes a card: its own
// pixel icon, a name, the theorem's id, one line on what it guarantees, and how often the rule actually
// held a move back. On top: which kernel this is (local build or pinned release), the mode (shadow /
// enforced), and what it has done so far. docs/kernel.md has the full list with premises and limits.
import { t } from './i18n.js';
import { icEl } from './icons.js';

// theorem → pixel icon
export const RELIC_ICON = {
  reachable_inv: 'crown',
  no_dep_cycle: 'chain',
  refuses_only_cycles: 'scales',
  no_wait_cycle: 'flow',
  someone_free: 'play',
  progress: 'rocket',
  dead_stays: 'lock',
  start_ok: 'key',
  parallel_start: 'sword',
  independent_comm: 'scroll',
  acquire_comm: 'chest',
  two_workers_same_file: 'branch',
  start_refusal_needed: 'shield',
  acquire_clash_needed: 'pencil',
  stale_refused: 'flag',
  claims_bounded: 'timer',
};

// a refusal's reason → the rule that held the move back (the shield in the arena names it)
export const RULE_OF_ERROR = {
  depsNotMet: 'start_refusal_needed',
  busy: 'acquire_clash_needed',
  lockHeld: 'acquire_clash_needed',
  wouldCycle: 'refuses_only_cycles',
  stale: 'stale_refused',
  notOwner: 'stale_refused',
  capReached: 'claims_bounded',
  holdsLocks: 'no_wait_cycle',
};

export const ruleOf = (error) => RULE_OF_ERROR[error] || 'reachable_inv';
export const relicName = (id) => t(`guild.relic.${id}`);

const REFUSALS = new Set(['depsNotMet', 'busy', 'lockHeld', 'wouldCycle', 'stale', 'notOwner', 'capReached', 'holdsLocks', 'badState']);
// why the kernel refused a move, as the exact condition (shown on the arena and in the quest log)
export const refusalText = (error) => t(`guild.refusal.${REFUSALS.has(error) ? error : 'other'}`);

export function renderKernelTab({ h, guild }) {
  const k = guild.cache.kernel || { available: false, theorems: [], stats: { runs: 0, moves: 0, refusals: {} } };
  const body = guild.body;
  const stats = k.stats || { runs: 0, moves: 0, refusals: {} };
  const held = {};
  for (const [err, n] of Object.entries(stats.refusals || {})) held[ruleOf(err)] = (held[ruleOf(err)] || 0) + n;

  const source = !k.available ? t('guild.kernel.none') : k.source === 'local' ? t('guild.kernel.local') : k.source === 'env' ? t('guild.kernel.env') : t('guild.kernel.release', { tag: k.release || '?' });
  body.append(
    h(
      'div.rl-head',
      h('div.rl-seal', icEl(k.available ? 'check' : 'warn')),
      h(
        'div.rl-what',
        h('b', k.available ? t('guild.kernel.verified', { v: k.version || '?', n: (k.theorems || []).length }) : t('guild.kernel.missing')),
        h('small', k.available ? t('guild.kernel.axioms') : t('guild.kernel.missingHelp')),
        h('small', source),
        k.available ? h('small.rl-def', t('guild.kernel.opDef')) : null,
      ),
      h(
        'div.rl-nums',
        h('span', h('b', String(stats.runs || 0)), t('guild.kernel.runs')),
        h('span', h('b', String(stats.swarmRuns || 0)), t('guild.kernel.swarmRuns')),
        h('span', h('b', String(stats.moves || 0)), t('guild.kernel.moves')),
        h('span', h('b', String(Object.values(stats.refusals || {}).reduce((a, b) => a + b, 0))), t('guild.kernel.refused')),
        h('span.rl-mode', { class: k.mode === 'enforced' ? 'on' : '' }, k.mode === 'enforced' ? t('guild.kernel.enforced.short') : t('guild.kernel.shadow.short')),
      ),
    ),
  );
  if (k.available && guild.onSwarm) {
    body.append(
      h(
        'div.rl-swarm',
        h('button.chip', { type: 'button', on: { click: () => guild.onSwarm() } }, t('guild.kernel.swarm')),
        h('small', t('guild.kernel.swarmHelp')),
      ),
    );
    // round 2: the current session's model decides the moves, in the current session's folder
    const s = (guild.getSession && guild.getSession()) || {};
    const goal = h('input.gd-input', { type: 'text', placeholder: t('guild.kernel.livePh'), maxlength: 400, spellcheck: false });
    body.append(
      h(
        'div.rl-swarm',
        goal,
        h('button.chip', { type: 'button', on: { click: () => (goal.value.trim() ? guild.onSwarm({ live: true, goal: goal.value.trim() }) : goal.focus()) } }, t('guild.kernel.live')),
        h('small', { title: s.workspace || '' }, t('guild.kernel.liveHelp', { folder: s.folder || (s.workspace ? s.workspace.split(/[\\/]/).filter(Boolean).pop() : '—'), model: s.modelLabel || s.modelRef || '—' })),
      ),
    );
  }
  const ids = (k.theorems && k.theorems.length ? k.theorems : Object.keys(RELIC_ICON)).filter((id) => RELIC_ICON[id]);
  body.append(
    h(
      'div.rl-grid',
      ...ids.map((id) =>
        h(
          'div.rl-card',
          { class: k.available ? '' : 'off', title: id },
          h('div.rl-icon', icEl(RELIC_ICON[id])),
          h(
            'div.rl-text',
            h('b', relicName(id)),
            h('code', id),
            h('small', t(`guild.relic.${id}.what`)),
            held[id] ? h('em.rl-held', t('guild.kernel.held', { n: held[id] })) : null,
          ),
        ),
      ),
    ),
  );
  body.append(h('p.rl-foot', t('guild.kernel.foot')));
}
