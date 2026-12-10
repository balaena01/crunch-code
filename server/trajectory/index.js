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
import { auditTrajectory, remaskTrajectoryPaths, PATH_MASK_MODES } from './masker.js';
import { evaluateTrajectoryPolicy, getPolicyOverview } from './policy.js';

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
      storage.updateConfig(patch);
      return this.getSettingsView();
    },
    getStats() {
      return storage.getStats();
    },
    list(query) {
      return storage.list(query);
    },
    getItem(id) {
      const raw = storage.get(id);
      if (!raw) return null;
      const trajectory = remaskTrajectoryPaths(raw, { mode: storage.config.pathMaskMode });
      return {
        trajectory,
        audit: auditTrajectory(trajectory),
        policyEvaluation: evaluateTrajectoryPolicy(trajectory, { dataDir: resolvedDataDir }),
      };
    },
    deleteItem(id) {
      return storage.deleteOne(id);
    },
    deleteAll() {
      return storage.deleteAll();
    },
    reviewExport(options = {}) {
      const trajectories = storage.loadAll().map((x) => x.trajectory);
      const { exportMode } = resolveExportMode(options);
      // Enforce server-side trainingExportEnabled — caller cannot spoof it via body!
      return reviewExport(trajectories, {
        ...options,
        dataDir: resolvedDataDir,
        pathMaskMode: storage.config.pathMaskMode,
        trainingExportEnabled: exportMode === 'training' ? !!storage.config.trainingExportEnabled : true,
      });
    },
    exportJsonl(options = {}) {
      const trajectories = storage.loadAll().map((x) => x.trajectory);
      const { exportMode } = resolveExportMode(options);
      // Enforce server-side trainingExportEnabled — caller cannot spoof it via body!
      return exportJsonl(trajectories, {
        ...options,
        dataDir: resolvedDataDir,
        pathMaskMode: storage.config.pathMaskMode,
        trainingExportEnabled: exportMode === 'training' ? !!storage.config.trainingExportEnabled : true,
      });
    },
  };
}
