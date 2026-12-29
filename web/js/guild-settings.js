// GUILD → SETTINGS (Issue #8, stage G3: moved from guild.js as it was): the backstage model and its jobs, the RAID
// (authority, limits, timeouts, provider limits, the reviewer, merge, the kernel), the Swarm and the SAVE POINT, the
// show. guild.js adds these methods to Guild with mixin(Guild, GuildSettings): `this` is the Guild. The helpers come
// from guild-common.js (never guild.js).
import { t } from './i18n.js';
import { API, LIMIT_KEY, KEEP, AUTH, CONFIG_DEFAULTS, BACKSTAGE_JOBS, BENCH_REF, BENCH_MAX, BENCH_COLOR, provOf, onBench, benchToggle, benchProvider, clone, h, select, sec, row, iconBtn } from './guild-common.js';

export class GuildSettings {
  // ════════════════════════════════════════════════════════════════════
  // SETTINGS
  // ════════════════════════════════════════════════════════════════════
  checkSettings(d) {
    const errs = [];
    const seen = new Set();
    for (const [k, v] of d.limits || []) {
      const key = String(k).trim();
      if (!key) {
        errs.push(t('guild.set.err.limitKey'));
        continue;
      }
      if (!LIMIT_KEY.test(key)) errs.push(t('guild.set.err.limitBad', { key }));
      else if (seen.has(key)) errs.push(t('guild.set.err.limitDup', { key }));
      seen.add(key);
      if (!(Number.isInteger(v) && v >= 1 && v <= 8)) errs.push(t('guild.set.err.limitVal', { key }));
    }
    const dirs = d.value.linkIgnoredDirs || [];
    if (dirs.length > 8 || dirs.some((s) => /[\\/:*?"<>|]/.test(s) || s === '.' || s === '..' || s === '.git')) errs.push(t('guild.set.err.dirs'));
    const bench = Array.isArray(d.bench) ? d.bench : [];
    const bad = bench.find((x) => typeof x !== 'string' || !BENCH_REF.test(x));
    if (bad !== undefined) errs.push(t('guild.bench.err.bad', { ref: String(bad) }));
    if (bench.length > BENCH_MAX) errs.push(t('guild.bench.err.many', { max: BENCH_MAX }));
    if (d.tasterDraftText && new TextEncoder().encode(d.tasterDraftText).length > 32768) {
      errs.push(t('guild.set.err.tasterTooLarge', { kb: 32 }));
    }
    return errs;
  }

  renderSettings() {
    const d = this.draft('settings', () => ({ ...CONFIG_DEFAULTS, ...clone(this.cache.config || {}) }));
    if (!d.limits) d.limits = Object.entries(d.value.providerLimits || {}).map(([k, v]) => [k, v]);
    if (!d.bench) d.bench = clone(this.savedBench() || []);
    const c = d.value;
    const touch = () => this.touch('settings');
    const B = this.body;

    this.renderBackstage(c, touch);
    this.renderSettingsBench(d, touch);

    B.append(sec(t('guild.set.raid'), t('guild.set.raidHelp')));
    const auth = h('div.gd-auth', { role: 'radiogroup', 'aria-label': t('guild.set.authority') });
    for (const n of [1, 2, 3]) {
      const on = c.authority === n;
      const b = h(
        'button.gd-auth-opt',
        { type: 'button', class: on ? 'on' : null, role: 'radio', 'aria-checked': on ? 'true' : 'false', style: { '--ac': AUTH[n].color } },
        h('span.gd-auth-n', AUTH[n].roman),
        h('b', t(`guild.auth.${n}`)),
        h('small', t(`guild.auth.${n}.help`)),
      );
      b.addEventListener('click', () => {
        c.authority = n;
        for (const x of auth.children) {
          x.classList.toggle('on', x === b);
          x.setAttribute('aria-checked', x === b ? 'true' : 'false');
        }
        this.tick();
        touch();
      });
      auth.append(b);
    }
    B.append(row(t('guild.set.authority'), t('guild.set.authorityHelp'), auth, 'stack'));
    const num = (label, help, k, min, max) =>
      B.append(
        row(
          label,
          help,
          this.stepper(c[k], { min, max, fid: `set.${k}` }, (n) => {
            c[k] = n;
            touch();
          }),
        ),
      );
    num(t('guild.set.maxParallel'), t('guild.set.maxParallelHelp'), 'maxParallel', 1, 8);
    num(t('guild.set.maxTasks'), t('guild.set.maxTasksHelp'), 'maxTasks', 1, 12);
    num(t('guild.set.maxAttempts'), t('guild.set.maxAttemptsHelp'), 'maxAttempts', 1, 3);
    B.append(
      row(
        t('guild.set.timeout'),
        t('guild.set.timeoutHelp'),
        this.stepper(c.taskTimeoutMs ? Math.max(1, Math.round(c.taskTimeoutMs / 60000)) : null, { min: 1, max: 1440, allowEmpty: true, start: 15, placeholder: t('guild.none'), suffix: t('guild.min'), fid: 'set.timeout' }, (n) => {
          c.taskTimeoutMs = n ? n * 60000 : null;
          touch();
        }),
      ),
    );

    B.append(sec(t('guild.set.limits'), t('guild.set.limitsHelp')));
    const provIds = [...new Set(this.models().map((m) => String(m.modelRef || '').split('/')[0]).filter(Boolean))];
    const sync = () => {
      c.providerLimits = Object.fromEntries(d.limits.filter(([k]) => String(k).trim()).map(([k, v]) => [String(k).trim(), v]));
      touch();
    };
    const limits = h('div.gd-limits', h('datalist', { id: 'gd-prov-list' }, ['*', ...provIds].map((p) => h('option', { value: p }))));
    d.limits.forEach((pair, i) => {
      limits.append(
        h(
          'div.gd-limit',
          this.input(
            pair[0],
            (val) => {
              pair[0] = val;
              sync();
            },
            { fid: `lim${i}.k`, mono: true, list: 'gd-prov-list', placeholder: t('guild.set.limitKeyPh'), cls: 'gd-input.mid', maxLength: 32 },
          ),
          h('span.gd-dim', pair[0] === '*' ? t('guild.set.limitStar') : t('guild.set.limitAtOnce')),
          this.stepper(pair[1], { min: 1, max: 8, fid: `lim${i}.v` }, (n) => {
            pair[1] = n;
            sync();
          }),
          iconBtn(
            '✕',
            () => {
              d.limits.splice(i, 1);
              sync();
              this.rerender();
            },
            false,
            t('guild.remove'),
          ),
        ),
      );
    });
    limits.append(
      h(
        'button.gd-add.small',
        {
          type: 'button',
          on: {
            click: () => {
              d.limits.push(['', 2]);
              sync();
              this.rerender();
              const k = this.card.querySelector(`[data-fid="lim${d.limits.length - 1}.k"]`);
              if (k) k.focus();
            },
          },
        },
        `+ ${t('guild.set.addLimit')}`,
      ),
    );
    B.append(limits);

    B.append(sec(t('guild.set.team'), t('guild.set.teamHelp')));
    const profs = this.savedProfiles();
    const profSelect = (k) => {
      const opts = [{ value: '', label: `↺ ${t('guild.sessionModel')}` }, ...profs.map((p) => ({ value: p.id, label: `${p.icon || '🗡'} ${p.name || p.id}` }))];
      if (c[k] && !profs.some((p) => p.id === c[k])) opts.push({ value: c[k], label: `⚠ ${c[k]}` });
      return select(opts, c[k] || '', (val) => {
        c[k] = val || null;
        touch();
      });
    };
    // (the plan is written by the session's own AI, in its conversation with you: no planner to pick here)
    // (the long words go on the label side, which wraps; the control side is short: it never grows past a phone)
    B.append(row(t('guild.set.planner'), `${t('guild.set.plannerHelp')} · ${t('guild.set.plannerSession')}`, h('span.gd-fhelp', t('guild.set.plannerWho'))));
    B.append(row(t('guild.set.reviewer'), t('guild.set.reviewerHelp'), profSelect('reviewerProfile')));

    B.append(sec(t('guild.set.merge'), t('guild.set.mergeHelp')));
    B.append(
      row(
        t('guild.set.resolve'),
        t('guild.set.resolveHelp'),
        this.toggle(c.resolveConflicts !== false, (on) => {
          c.resolveConflicts = on;
          touch();
        }),
      ),
    );
    B.append(
      row(
        t('guild.set.keep'),
        t('guild.set.keepHelp'),
        this.seg(
          KEEP.map((k) => ({ value: k, label: t(`guild.keep.${k}`), title: t(`guild.keep.${k}.help`) })),
          c.keepBranches || 'failed',
          (val) => {
            c.keepBranches = val;
            touch();
          },
        ),
      ),
    );
    B.append(
      row(
        t('guild.set.hooks'),
        t('guild.set.hooksHelp'),
        this.toggle(!!c.workerCommitHooks, (on) => {
          c.workerCommitHooks = on;
          touch();
        }),
      ),
    );
    // the kernel (docs/kernel.md): shadow watches, enforced waits for its yes on every move
    B.append(
      row(
        t('guild.set.kernel'),
        t('guild.set.kernelHelp'),
        this.seg(
          ['shadow', 'enforced'].map((k) => ({ value: k, label: t(`guild.kernel.${k}`), title: t(`guild.kernel.${k}.help`) })),
          c.kernelMode || 'shadow',
          (val) => {
            c.kernelMode = val;
            touch();
          },
        ),
      ),
    );
    B.append(
      row(
        t('guild.set.dirs'),
        t('guild.set.dirsHelp'),
        this.input(
          (c.linkIgnoredDirs || []).join(', '),
          (val) => {
            c.linkIgnoredDirs = val
              .split(/[,\n]/)
              .map((s) => s.trim())
              .filter(Boolean);
            touch();
          },
          { fid: 'set.dirs', mono: true, placeholder: 'node_modules, .venv', cls: 'gd-input.wide' },
        ),
      ),
    );

    // the Swarm (⚔ PARTY → SWARM, server/swarm/): nothing stops it by time unless a limit is set here
    if (!c.swarm || typeof c.swarm !== 'object') c.swarm = clone(CONFIG_DEFAULTS.swarm);
    const sw = c.swarm;
    B.append(sec(t('guild.set.swarm'), t('guild.set.swarmHelp')));
    const swNum = (label, help, k, opts) =>
      B.append(
        row(
          label,
          help,
          this.stepper(opts.allowEmpty ? (sw[k] ?? CONFIG_DEFAULTS.swarm[k]) || null : sw[k] ?? CONFIG_DEFAULTS.swarm[k], { ...opts, fid: `set.swarm.${k}` }, (n) => {
            sw[k] = opts.allowEmpty ? n || 0 : n;
            touch();
          }),
        ),
      );
    swNum(t('guild.set.swarmAgents'), t('guild.set.swarmAgentsHelp'), 'agents', { min: 2, max: 100 });
    swNum(t('guild.set.swarmLimit'), t('guild.set.swarmLimitHelp'), 'timeLimitMin', { min: 1, max: 1440, allowEmpty: true, start: 60, placeholder: t('guild.none'), suffix: t('guild.min') });
    swNum(t('guild.set.swarmTaskLimit'), t('guild.set.swarmTaskLimitHelp'), 'taskLimit', { min: 1, max: 1000 });
    swNum(t('guild.set.swarmTurnLimit'), t('guild.set.swarmTurnLimitHelp'), 'turnLimit', { min: 1, max: 5000, allowEmpty: true, start: 100, placeholder: t('guild.none') });
    swNum(t('guild.set.swarmSteps'), t('guild.set.swarmStepsHelp'), 'stepsPerTurn', { min: 4, max: 1000, allowEmpty: true, start: 80, placeholder: t('guild.none') });
    swNum(t('guild.set.swarmLease'), t('guild.set.swarmLeaseHelp'), 'leaseSec', { min: 30, max: 3600, suffix: t('guild.sec') });
    // the SAVE POINT (a folder that is not a git repository): how long it stays, when the SAVE POINT check comes, and
    // the size over which a file is not recorded
    swNum(t('guild.set.spDays'), t('guild.set.spDaysHelp'), 'savepointDays', { min: 1, max: 90, suffix: t('guild.days') });
    swNum(t('guild.set.spFiles'), t('guild.set.spFilesHelp'), 'savepointFiles', { min: 100, max: 10000000, suffix: t('guild.files') });
    swNum(t('guild.set.spMB'), t('guild.set.spMBHelp'), 'savepointMB', { min: 10, max: 1000000, suffix: 'MB' });
    swNum(t('guild.set.spBigMB'), t('guild.set.spBigMBHelp'), 'savepointBigMB', { min: 1, max: 4096, suffix: 'MB' });

    this.renderLabTaster(d, c, touch);

    B.append(sec(t('guild.set.show'), null));
    B.append(
      row(
        t('guild.set.formation'),
        t('guild.set.formationHelp'),
        this.toggle(c.formationAnimation !== false, (on) => {
          c.formationAnimation = on;
          touch();
        }),
      ),
    );
    this.saveBar('settings', () => this.saveSettings());
  }

  // 🪑 BENCH (migrated from retired POLICY tab per D4(a)): models excluded from automatic selection
  renderSettingsBench(d, touch) {
    const set = (next) => {
      d.bench = next;
      d.benchDirty = true;
      touch();
      this.rerender();
    };
    this.body.append(sec(`🪑 ${t('guild.bench.title')}`, t('guild.bench.help')));
    const models = this.models();
    const groups = new Map();
    for (const m of models) {
      const prov = provOf(m.modelRef);
      if (!groups.has(prov)) groups.set(prov, { label: m.providerLabel || prov, models: [] });
      groups.get(prov).models.push(m);
    }
    const box = h('div.gd-bench');
    for (const [prov, g] of groups) {
      const refs = g.models.map((m) => m.modelRef);
      const whole = d.bench.includes(`${prov}/*`);
      const n = refs.filter((ref) => onBench(d.bench, ref)).length;
      const chips = h('div.gd-chips');
      for (const m of g.models) {
        const on = onBench(d.bench, m.modelRef);
        const notReady = m.ready === false ? ` · ⛔ ${m.reason || t('guild.heroes.notReady')}` : '';
        chips.append(
          h(
            'button.gd-chipt.gd-bchip',
            {
              type: 'button',
              class: `${on ? 'on' : ''}${m.ready === false ? ' nr' : ''}`,
              style: { '--c': BENCH_COLOR },
              'aria-pressed': on ? 'true' : 'false',
              title: `${m.modelRef} · ${t(on ? 'guild.bench.chipOn' : 'guild.bench.chipOff')}${notReady}`,
              on: {
                click: () => {
                  this.tick();
                  set(benchToggle(d.bench, m.modelRef, refs));
                },
              },
            },
            h('i', on ? '🪑' : '○'),
            m.label || m.modelRef,
          ),
        );
      }
      const head = h(
        'div.gd-bench-head',
        h('b', g.label),
        h('small.gd-bench-n', t('guild.bench.count', { n, total: refs.length })),
        h('span.gd-spacer'),
        h('div.gd-bench-all', { title: t('guild.bench.wholeHelp') }, h('small', `🪑 ${t('guild.bench.whole')}`), this.toggle(whole, (on) => set(benchProvider(d.bench, prov, on)))),
      );
      box.append(h('div.gd-bench-group', { class: whole ? 'whole' : n ? 'some' : null }, head, chips));
    }
    const known = new Set(models.map((m) => m.modelRef));
    const extra = d.bench.filter((x) => (x.endsWith('/*') ? !groups.has(provOf(x)) : !known.has(x)));
    if (extra.length) {
      const chips = extra.map((x) =>
        h(
          'button.gd-chipt.gd-bchip.on',
          {
            type: 'button',
            style: { '--c': BENCH_COLOR },
            title: t('guild.bench.unknownHelp'),
            on: {
              click: () => {
                this.tick();
                set(d.bench.filter((y) => y !== x));
              },
            },
          },
          h('i', '🪑'),
          h('code', x),
          h('b.gd-bchip-x', '✕'),
        ),
      );
      box.append(h('div.gd-bench-group.extra', h('div.gd-bench-head', h('b', t('guild.bench.unknown')), h('small', t('guild.bench.unknownHelp'))), h('div.gd-chips', chips)));
    }
    if (!models.length) box.append(h('div.opt-note', t('guild.bench.noRoster')));
    else if (!d.bench.length) box.append(h('div.gd-bench-empty', t('guild.bench.empty')));
    this.body.append(box);
  }

  async saveSettings() {
    const d = this.drafts.settings;
    const v = clone(d.value);
    const lt = (v.lab && v.lab.taster) || {};
    const tasterOut = {
      enabled: !!lt.enabled,
      chefModelRef: lt.chefModelRef || null,
      tasterModelRef: lt.tasterModelRef || null,
      personaMode: lt.personaMode || 'default',
    };
    const stripQuotes = (s) => {
      let out = String(s == null ? '' : s).trim();
      while (out.length >= 2 && ((out.startsWith('"') && out.endsWith('"')) || (out.startsWith("'") && out.endsWith("'")))) {
        out = out.slice(1, -1).trim();
      }
      return out;
    };
    if (typeof d.tasterDraftText === 'string' && d.tasterDraftText.trim()) tasterOut.personaText = d.tasterDraftText;
    else if (d.tasterClearText) tasterOut.clearPersonaText = true;
    const draftFile = stripQuotes(d.tasterDraftFile);
    if (draftFile) tasterOut.personaFile = draftFile;
    else if (d.tasterClearFile) tasterOut.clearPersonaFile = true;
    v.lab = { taster: tasterOut };
    const r = await this.put(`${API}/config`, v);
    this.cache.config = r && typeof r === 'object' && 'maxParallel' in r ? r : v;
    if (d.benchDirty) {
      const nextBench = clone(d.bench || []);
      const pr = await this.put(`${API}/policy`, { bench: nextBench });
      this.cache.policy = pr && typeof pr === 'object' ? pr : { ...(this.cache.policy || {}), bench: nextBench };
      this.onChanged('policy', this.cache.policy);
    }
    delete this.drafts.settings;
    delete this.cache.backstage; // what each job uses now is read again next time
    this.onChanged('config', this.cache.config);
  }

  // LAB Meta Layer: Chef → Taster settings (write-only custom persona protection)
  renderLabTaster(d, c, touch) {
    const B = this.body;
    if (!c.lab || typeof c.lab !== 'object') c.lab = clone(CONFIG_DEFAULTS.lab);
    if (!c.lab.taster || typeof c.lab.taster !== 'object') c.lab.taster = clone(CONFIG_DEFAULTS.lab.taster);
    const lt = c.lab.taster;
    B.append(sec(t('guild.set.lab'), t('guild.set.labHelp')));

    B.append(
      row(
        t('guild.set.tasterEnabled'),
        t('guild.set.tasterEnabledHelp'),
        this.toggle(!!lt.enabled, (on) => {
          lt.enabled = on;
          touch();
          this.rerender();
        }),
      ),
    );
    const mode = ['default', 'text', 'file'].includes(lt.personaMode) ? lt.personaMode : 'default';
    lt.personaMode = mode;
    if (!lt.enabled && (mode !== 'default' || lt.hasPersonaText || lt.hasPersonaFile || d.tasterDraftText || d.tasterDraftFile)) {
      B.append(h('p.gd-bs-warn', t('guild.set.tasterOffWarn')));
    }
    B.append(
      row(
        t('guild.set.tasterMode'),
        t('guild.set.tasterModeHelp'),
        this.seg(
          ['default', 'text', 'file'].map((k) => ({ value: k, label: t(`guild.set.tasterMode.${k}`), title: t(`guild.set.tasterMode.${k}.help`) })),
          mode,
          (val) => {
            lt.personaMode = val;
            touch();
            this.rerender();
          },
        ),
      ),
    );

    if (mode === 'text') {
      const badgeText = d.tasterClearText
        ? t('guild.set.tasterClearPending')
        : d.tasterDraftText && d.tasterDraftText.trim()
          ? t('guild.set.tasterDraftReady', { n: Array.from(d.tasterDraftText).length })
          : lt.hasPersonaText
            ? t('guild.set.tasterSaved', { n: lt.personaTextLength || 0 })
            : t('guild.set.tasterNotSet');
      const badgeCls = d.tasterClearText ? 'gd-tag ro' : (d.tasterDraftText && d.tasterDraftText.trim()) || lt.hasPersonaText ? 'gd-tag writes' : 'gd-tag';
      const ta = h('textarea.gd-textarea', {
        rows: 4,
        value: d.tasterDraftText || '',
        placeholder: t(lt.hasPersonaText ? 'guild.set.tasterTextOverwritePh' : 'guild.set.tasterTextPh'),
        on: {
          input: (ev) => {
            d.tasterDraftText = ev.target.value;
            if (d.tasterDraftText.trim()) d.tasterClearText = false;
            touch();
          },
        },
      });
      const fileIn = h('input', {
        type: 'file',
        accept: '.md,.txt,.text,text/plain,text/markdown',
        hidden: true,
        on: {
          change: async (ev) => {
            const f = ev.target.files && ev.target.files[0];
            if (!f) return;
            try {
              const txt = await f.text();
              d.tasterDraftText = txt;
              d.tasterClearText = false;
              touch();
              this.rerender();
            } catch {
              /* ignore unreadable file */
            }
          },
        },
      });
      const loadBtn = h('button.chip.mini', { type: 'button', on: { click: () => fileIn.click() } }, t('guild.set.tasterLoadFile'));
      const canClear = !!(lt.hasPersonaText || (d.tasterDraftText && d.tasterDraftText.trim()));
      const clearBtn = h(
        'button.chip.mini.danger',
        {
          type: 'button',
          disabled: !canClear,
          on: {
            click: () => {
              d.tasterDraftText = '';
              d.tasterClearText = !!lt.hasPersonaText;
              touch();
              this.rerender();
            },
          },
        },
        t('guild.set.tasterClear'),
      );
      const box = h('div.gd-taster-box', h('div.gd-taster-bar', h(`span.${badgeCls}`, badgeText), loadBtn, clearBtn, fileIn), ta);
      B.append(row(t('guild.set.tasterText'), t('guild.set.tasterTextHelp'), box, 'stack'));
    }

    if (mode === 'file') {
      const badgeText = d.tasterClearFile
        ? t('guild.set.tasterClearPending')
        : d.tasterDraftFile && d.tasterDraftFile.trim()
          ? t('guild.set.tasterFilePending')
          : lt.hasPersonaFile
            ? t(lt.personaFileOk ? 'guild.set.tasterFileSavedOk' : 'guild.set.tasterFileSavedMissing', { name: lt.personaFileName || '-' })
            : t('guild.set.tasterNotSet');
      const hasDraftFile = !!(d.tasterDraftFile && d.tasterDraftFile.trim());
      const badgeCls = d.tasterClearFile || (lt.hasPersonaFile && !lt.personaFileOk && !hasDraftFile) ? 'gd-tag ro' : hasDraftFile || lt.hasPersonaFile ? 'gd-tag writes' : 'gd-tag';
      const pathIn = this.input(
        d.tasterDraftFile || '',
        (val) => {
          d.tasterDraftFile = val;
          if (val.trim()) d.tasterClearFile = false;
          touch();
        },
        { fid: 'set.lab.tasterFile', mono: true, placeholder: t('guild.set.tasterFilePh'), cls: 'gd-input.wide', maxLength: 500 },
      );
      const canClear = !!(lt.hasPersonaFile || (d.tasterDraftFile && d.tasterDraftFile.trim()));
      const clearBtn = h(
        'button.chip.mini.danger',
        {
          type: 'button',
          disabled: !canClear,
          on: {
            click: () => {
              d.tasterDraftFile = '';
              d.tasterClearFile = !!lt.hasPersonaFile;
              touch();
              this.rerender();
            },
          },
        },
        t('guild.set.tasterClear'),
      );
      const box = h('div.gd-taster-box', h('div.gd-taster-bar', h(`span.${badgeCls}`, badgeText), clearBtn), pathIn);
      B.append(row(t('guild.set.tasterFile'), t('guild.set.tasterFileHelp'), box, 'stack'));
    }

    const models = this.models();
    const modelOpts = (cur) => {
      const opts = [{ value: '', label: `✦ ${t('guild.set.tasterModelAuto')}` }];
      if (models.length) {
        opts.push({
          group: t('guild.bs.models'),
          items: models.map((m) => ({
            value: m.modelRef,
            label: `${m.providerLabel || provOf(m.modelRef)} · ${m.label || m.modelRef}${m.ready === false ? ` (${m.reason || t('guild.bs.notReady')})` : ''}`,
          })),
        });
      }
      if (cur && !models.some((m) => m.modelRef === cur)) opts.push({ value: cur, label: `⚠ ${cur}` });
      return opts;
    };
    B.append(
      row(
        t('guild.set.chefModel'),
        t('guild.set.chefModelHelp'),
        select(modelOpts(lt.chefModelRef), lt.chefModelRef || '', (val) => {
          lt.chefModelRef = val || null;
          touch();
        }),
      ),
    );
    B.append(
      row(
        t('guild.set.tasterModel'),
        t('guild.set.tasterModelHelp'),
        select(modelOpts(lt.tasterModelRef), lt.tasterModelRef || '', (val) => {
          lt.tasterModelRef = val || null;
          touch();
        }),
      ),
    );
  }

  // the backstage model (server/backstage.js): a model for small jobs, 'auto' by default. "Now" says which model
  // auto picks and why (each step: ✓ picked, ・ usable, ✗ none / not signed in / nearly used up / stopped)
  renderBackstage(c, touch) {
    const B = this.body;
    const bs = this.cache.backstage || null;
    if (!c.backstage || typeof c.backstage !== 'object' || c.backstage === CONFIG_DEFAULTS.backstage) c.backstage = clone(c.backstage && typeof c.backstage === 'object' ? c.backstage : CONFIG_DEFAULTS.backstage);
    if (!c.backstage.jobs) c.backstage.jobs = clone(CONFIG_DEFAULTS.backstage.jobs);
    B.append(sec(t('guild.set.backstage'), t('guild.set.backstageHelp')));
    const choices = (bs && bs.choices) || [];
    const fixed = ['same', 'auto', 'off'];
    // a model's average time per call so far (server/backstage.js): "1.9 s"
    const secs = (ms) => t('guild.bs.ms', { s: (ms / 1000).toFixed(1) });
    const nameOf = (ref) => {
      const m = choices.find((x) => x.ref === ref);
      return m ? `${m.providerLabel} · ${m.label}${m.ms != null ? ` · ${secs(m.ms)}` : ''}` : ref;
    };
    const opts = (withSame, cur) => {
      const list = [...(withSame ? [{ value: 'same', label: `↑ ${t('guild.bs.same')}` }] : []), { value: 'auto', label: `✦ ${t('guild.bs.auto')}` }, { value: 'off', label: `✕ ${t('guild.bs.off')}` }];
      if (choices.length) list.push({ group: t('guild.bs.models'), items: choices.map((m) => ({ value: m.ref, label: `${nameOf(m.ref)}${m.ready ? '' : ` (${m.reason || t('guild.bs.notReady')})`}` })) });
      // a saved model that is not listed now stays visible
      if (cur && !fixed.includes(cur) && !choices.some((m) => m.ref === cur)) list.push({ value: cur, label: `⚠ ${cur}` });
      return list;
    };
    const now = h('div.gd-bs-now');
    const paint = () => {
      now.textContent = '';
      const want = c.backstage.model;
      if (want === 'off') {
        now.append(h('p', t('guild.bs.nowOff')));
        return;
      }
      if (want !== 'auto') {
        const m = choices.find((x) => x.ref === want);
        now.append(h('p', t('guild.bs.nowChosen', { model: nameOf(want) })));
        if (m && !m.ready) now.append(h('p.gd-bs-warn', t('guild.bs.chosenNotReady', { why: m.reason || t('guild.bs.notReady') })));
        return;
      }
      if (!bs || !bs.auto) {
        now.append(h('p', t('guild.bs.nowUnknown')));
        return;
      }
      now.append(h('p', bs.auto.ref ? t('guild.bs.now', { model: nameOf(bs.auto.ref) }) : t('guild.bs.nowNone')));
      const steps = h('ul.gd-bs-steps');
      for (const s of bs.auto.steps || []) {
        const mark = s.state === 'pick' ? '✓' : s.state === 'spare' ? '·' : '✗';
        const state = t(`guild.bs.st.${s.state}`, { pct: s.pct || 0 });
        steps.append(h(`li.st-${s.state}`, `${mark} ${t(`guild.bs.step.${s.id}`)}: ${state}${s.label && s.state !== 'none' ? ` (${s.label}${s.ms != null ? ` · ${secs(s.ms)}` : ''})` : ''}`));
      }
      now.append(steps);
      now.append(h('p.gd-bs-speed', t('guild.bs.speedHelp')));
    };
    // each job: its menu, and the model it uses with what is chosen now ("same" follows the menu above; a job's own
    // "auto" may use fewer steps: the BOSS line only small API models)
    const jobPainters = [];
    const jobLine = (job, node) => {
      node.textContent = '';
      const v = c.backstage.jobs[job] || 'same';
      const eff = v === 'same' ? c.backstage.model : v;
      if (eff === 'off') return node.append(h('p', t('guild.bs.jobOff')));
      if (eff !== 'auto') return node.append(h('p', t('guild.bs.nowChosen', { model: nameOf(eff) })));
      const a = bs && bs.autoJobs && bs.autoJobs[job];
      if (!a) return node.append(h('p', t('guild.bs.nowUnknown')));
      node.append(h('p', a.ref ? t('guild.bs.now', { model: nameOf(a.ref) }) : t('guild.bs.jobNone')));
    };
    const modelSel = select(opts(false, c.backstage.model), c.backstage.model, (v) => {
      c.backstage.model = v;
      paint();
      for (const p of jobPainters) p();
      touch();
    });
    paint();
    // gd-bsrow / gd-bsjob: a model's name can be long; the menus shrink to the screen (web/guild.css)
    B.append(row(t('guild.set.bsModel'), t('guild.set.bsModelHelp'), h('div.gd-bs', modelSel, now), 'stack.gd-bsrow'));
    for (const job of BACKSTAGE_JOBS) {
      const line = h('div.gd-bs-now');
      const paintJob = () => jobLine(job, line);
      jobPainters.push(paintJob);
      const jobSel = select(opts(true, c.backstage.jobs[job]), c.backstage.jobs[job] || 'same', (v) => {
        c.backstage.jobs[job] = v;
        paintJob();
        touch();
      });
      paintJob();
      B.append(row(t(`guild.set.bsJob.${job}`), t(`guild.set.bsJobHelp.${job}`), h('div.gd-bs', jobSel, line), 'gd-bsjob'));
    }
    B.append(h('p.gd-bs-data', t('guild.set.bsData')));
  }
}
