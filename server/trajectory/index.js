// Agent Trace Recorder — Service Entrypoint.
// Wires TrajectoryStorage, TrajectoryCollector, Provider Policy, and Dual-Mode Exporter
// for server/index.js and server/routes/trajectory.js.

import os from 'node:os';
import path from 'node:path';
import { TrajectoryStorage } from './storage.js';
import { TrajectoryCollector } from './collector.js';
import {
  reviewExport,
  exportJsonl,
  EXPORT_FORMATS,
  DEBUG_EXPORT_FORMATS,
  TRAINING_EXPORT_FORMATS,
  LICENSE_FILTERS,
  resolveExportMode,
} from './exporter.js';
import { auditTrajectory, remaskTrajectoryPaths, TrajectoryMasker, PATH_MASK_MODES } from './masker.js';
import { evaluateTrajectoryPolicy, getPolicyOverview } from './policy.js';

const WORKER_REVIEW_FIELDS = new Set([
  'exportMode', 'format', 'agent', 'model', 'outcome', 'verifiedOnly', 'hasThinking',
  'tool', 'language', 'minTokens', 'maxTokens', 'fromDate', 'toDate', 'licenseFilter', 'workerPathTicket',
]);

export function createTrajectoryService({ dataDir, settings = null, getSecrets = null } = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  const homeDataDir = path.join(os.homedir(), '.crunch-code');
  const dataDirs = [...new Set([resolvedDataDir, homeDataDir])];

  const storage = new TrajectoryStorage({ dataDir: resolvedDataDir });
  const collector = new TrajectoryCollector({
    storage,
    dataDirs,
    getSecrets,
  });
  // A new Worker check replaces the prior one, including in another tab.
  const workerReview = { pending: null };
  function runExport(action, options) {
    const { exportMode, format } = resolveExportMode(options);
    let state = null;
    if (format === 'worker_only' || Object.hasOwn(options, 'workerPathTicket')) {
      if (Object.keys(options).every(key => WORKER_REVIEW_FIELDS.has(key))) state = workerReview;
      else if (!Object.hasOwn(options, 'workerPathTicket') || workerReview.pending?.ticket === options.workerPathTicket) {
        workerReview.pending = null;
      }
    }
    return action(storage.loadAll().map(x => x.trajectory), {
      ...options,
      dataDir: resolvedDataDir,
      pathMaskMode: storage.config.pathMaskMode,
      trainingExportEnabled: exportMode === 'training' ? !!storage.config.trainingExportEnabled : true,
    }, state);
  }

  return {
    storage,
    collector,
    isActiveFor(workspace) {
      return storage.isActiveFor(workspace);
    },
    getPolicies() {
      return getPolicyOverview({ dataDir: resolvedDataDir });
    },
    getSettingsView() {
      const rawWorkspaces = settings
        ? typeof settings.workspaces === 'function'
          ? settings.workspaces()
          : Array.isArray(settings.workspaces)
            ? settings.workspaces
            : []
        : [];
      const workspaces = rawWorkspaces
        .map((w) => {
          const wsPath = typeof w === 'string' ? w : w && w.path ? w.path : '';
          if (!wsPath) return null;
          const wsName = typeof w === 'object' && w && w.name ? w.name : path.basename(wsPath) || wsPath;
          return {
            path: wsPath,
            name: wsName,
            excluded: storage.isProjectExcluded(wsPath),
          };
        })
        .filter(Boolean);
      return {
        config: storage.getConfig(),
        workspaces,
        policies: this.getPolicies(),
        modes: PATH_MASK_MODES,
        exportFormats: EXPORT_FORMATS,
        debugExportFormats: DEBUG_EXPORT_FORMATS,
        trainingExportFormats: TRAINING_EXPORT_FORMATS,
        licenseFilters: LICENSE_FILTERS,
      };
    },
    updateSettings(patch) {
      workerReview.pending = null;
      storage.updateConfig(patch);
      return this.getSettingsView();
    },
    getStats() {
      return storage.getStats();
    },
    list(query) {
      return storage.list(query);
    },
    getOverview(query) {
      const { stats, list } = storage.getOverview(query);
      return {
        settingsView: this.getSettingsView(),
        stats,
        list,
      };
    },
    getItem(id) {
      const raw = storage.get(id);
      if (!raw) return null;
      const mode = storage.config.pathMaskMode;
      let trajectory = remaskTrajectoryPaths(raw, { mode });
      const checkControlBoundaries = ['worker', 'swarm_worker', 'solo'].includes(raw.agent_role);
      const inspect = (value, beforeRemask = value) => auditTrajectory(value, { beforeRemask, checkControlBoundaries });
      const audit = inspect(trajectory, raw);
      if (audit.hasCritical && inspect(trajectory).hasCritical) {
        // Keep the export verdict even when a credential can be hidden in the viewer.
        const view = new TrajectoryMasker({ mode, noHostContext: true }).maskTrajectory(trajectory);
        if (!view.ok || inspect(view.masked).hasCritical) {
          const header = { trajectory_id: id };
          return { trajectory: auditTrajectory(header).hasCritical ? {} : header, audit, policyEvaluation: null };
        }
        trajectory = view.masked;
      }
      // Use the same original model and provenance as the export gate. Policy
      // metadata can repeat a local model path, so only display a safe copy.
      const evaluation = evaluateTrajectoryPolicy(raw, { dataDir: resolvedDataDir });
      const policyView = new TrajectoryMasker({ mode, noHostContext: true }).maskTrajectory(evaluation);
      if (policyView.ok && typeof raw.source_model === 'string' && raw.source_model !== trajectory.source_model) {
        // A provider prefix split can leave only the suffix of a local path.
        // Use the already masked model label for that same model everywhere.
        const { policy, provenance } = policyView.masked;
        for (const source of [policy, ...(provenance?.participants || [])]) {
          if (source.model_name && raw.source_model.endsWith(source.model_name)) source.model_name = trajectory.source_model;
        }
      }
      return {
        trajectory,
        audit,
        policyEvaluation: policyView.ok && !inspect(policyView.masked).hasCritical ? policyView.masked : null,
      };
    },
    deleteItem(id) {
      workerReview.pending = null;
      return storage.deleteOne(id);
    },
    deleteAll() {
      workerReview.pending = null;
      return storage.deleteAll();
    },
    cancelWorkerReview(ticket) {
      if (workerReview.pending?.ticket === ticket) workerReview.pending = null;
    },
    reviewExport(options = {}) {
      return runExport(reviewExport, options);
    },
    exportJsonl(options = {}) {
      return runExport(exportJsonl, options);
    },
  };
}
