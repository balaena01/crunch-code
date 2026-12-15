// Non-executing parser. Large pages leave the Node event loop; no server configuration enters a worker.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { codeOf, fail, SearchFault } from './policy.js';
import { documentOf } from './extract.js';

let busy = 0;
const waiting = new Set();

// Four distinct sites may finish together. Limit workers without discarding completed downloads.
async function acquire(signal) {
  if (busy < 2) { busy++; return; }
  if (waiting.size >= 8) fail('busy');
  await new Promise((resolve, reject) => {
    const cancel = () => {
      waiting.delete(ready);
      reject(new SearchFault('cancelled'));
    };
    const ready = () => {
      waiting.delete(ready);
      signal.removeEventListener('abort', cancel);
      resolve();
    };
    waiting.add(ready);
    signal.addEventListener('abort', cancel, { once: true });
  });
}

export async function parsePage(page, signal, via = 'http') {
  if (signal.aborted) fail('cancelled');
  if (page.text.length < 96 * 1024) return documentOf(page, via);
  await acquire(signal);
  try {
    if (signal.aborted) fail('cancelled');
    return await parseLarge(page, signal, via);
  } finally {
    if (waiting.size) waiting.values().next().value();
    else busy--;
  }
}

async function parseLarge(page, signal, via) {
  const { url, requested, redirects, text, contentType, checked, fetched, storable, excerptAllowed, headers } = page;
  const input = { url, requested, redirects, text, contentType, checked, fetched, storable, excerptAllowed,
    headers: { 'x-robots-tag': headers['x-robots-tag'] } };
  const worker = new Worker(new URL(import.meta.url), {
    workerData: { input, via }, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 96 },
  });
  let timeout, onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(new SearchFault('cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
      timeout = setTimeout(() => reject(new SearchFault('timeout')), 5000);
      worker.once('message', (msg) => msg.error ? reject(new SearchFault(msg.error)) : resolve(msg.doc));
      worker.once('error', () => reject(new SearchFault('invalid_document')));
      worker.once('exit', () => reject(new SearchFault('invalid_document')));
    });
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}

if (!isMainThread && workerData?.input && workerData?.via) {
  try { parentPort.postMessage({ doc: documentOf(workerData.input, workerData.via) }); }
  catch (error) { parentPort.postMessage({ error: codeOf(error) }); }
}
