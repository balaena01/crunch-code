// Standalone crash and unhandled-rejection logger for server CLI/terminal runs.
// All written and printed text passes through cleanText so secrets are redacted before leaving memory.
import fs from 'node:fs';
import path from 'node:path';
import { cleanText } from './diagnostics.js';

export const DEFAULT_MAX_BYTES = 1024 * 1024;

function formatError(err) {
  if (err instanceof Error) return err.stack || `${err.name || 'Error'}: ${err.message || ''}`;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function applyClean(clean, text) {
  const raw = String(text ?? '');
  if (typeof clean !== 'function') return cleanText(raw);
  try {
    return cleanText(clean(raw));
  } catch {
    return cleanText(raw);
  }
}

function resolveClean(getClean) {
  if (typeof getClean !== 'function') return null;
  try {
    const fn = getClean();
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

export function writeCrashLog({ dataDir, kind, err, clean, version = '', pid = process.pid, maxBytes = DEFAULT_MAX_BYTES }) {
  const ts = new Date().toISOString();
  const raw = `[${ts}] ${kind || 'error'} pid=${pid} version=${version || '?'}\n${formatError(err)}\n\n`;
  const entry = applyClean(clean, raw);
  if (!dataDir) return { ok: false, entry, file: null };
  const logsDir = path.join(dataDir, 'logs');
  const logFile = path.join(logsDir, 'server-crash.log');
  try {
    fs.mkdirSync(logsDir, { recursive: true });
    if (maxBytes > 0) {
      try {
        if (fs.statSync(logFile).size >= maxBytes) fs.renameSync(logFile, `${logFile}.1`);
      } catch {
        /* missing file or rotation failed: append anyway */
      }
    }
    fs.appendFileSync(logFile, entry, { encoding: 'utf8', mode: 0o600 });
    return { ok: true, entry, file: logFile };
  } catch (writeErr) {
    return { ok: false, entry, file: logFile, error: writeErr };
  }
}

export function installCrashHandlers({ dataDir, getClean, recordError, onFatal, version = '', proc = process, exit = (code) => process.exit(code), maxBytes = DEFAULT_MAX_BYTES } = {}) {
  let handlingFatal = false;
  const writeStderr = (line) => {
    try {
      proc.stderr?.write?.(line);
    } catch {
      /* stderr closed */
    }
  };
  const onRejection = (reason) => {
    const clean = resolveClean(getClean);
    const written = writeCrashLog({ dataDir, kind: 'unhandledRejection', err: reason, clean, version, pid: proc.pid, maxBytes });
    const detail = reason instanceof Error ? reason.message || reason.name : formatError(reason);
    const summary = applyClean(clean, `unhandledRejection: ${detail}`).replace(/\s+/g, ' ').trim();
    try {
      recordError?.({ where: 'server', message: summary });
    } catch {
      /* keep server running */
    }
    writeStderr(`  ! ${summary}${written.ok && written.file ? ` (logged to ${applyClean(clean, written.file)})` : ''}\n`);
  };
  const onException = (err) => {
    if (handlingFatal) return;
    handlingFatal = true;
    const clean = resolveClean(getClean);
    const written = writeCrashLog({ dataDir, kind: 'uncaughtException', err, clean, version, pid: proc.pid, maxBytes });
    writeStderr(written.entry);
    try {
      onFatal?.();
    } catch {
      /* continue to exit */
    }
    exit(1);
  };
  proc.on('unhandledRejection', onRejection);
  proc.on('uncaughtException', onException);
  return () => {
    proc.removeListener('unhandledRejection', onRejection);
    proc.removeListener('uncaughtException', onException);
  };
}
