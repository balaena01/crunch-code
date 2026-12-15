// The page cannot tag a prompt as an automatic delivery. Only an object registered
// here can restore inbox keys. A batch may have left the queue but still be waiting
// behind another transport request.
const deliveries = new WeakMap();
const byRun = new WeakMap();

export function stageNotice(run, item, hooks) {
  const pending = byRun.get(run) || new Set();
  byRun.set(run, pending);
  pending.add(item);
  deliveries.set(item, { pending, hooks, id: item.id, state: 'waiting' });
  run.inbox.push(item);
}

export const isNotice = (item) => deliveries.has(item);

// Cancelled or obsolete packets must not buy an otherwise unnecessary model step.
export function waitingSteer(item) {
  const job = deliveries.get(item);
  if (!job) return true;
  if (job.state !== 'waiting') return false;
  if (job.id === item.id && job.hooks.ready()) return true;
  settleSteer(item);
  return false;
}

// Call without an await between this check and the actual handoff.
export function beginSteer(item) {
  const job = deliveries.get(item);
  if (!job) return true;
  if (!waitingSteer(item)) return false;
  if (!job.hooks.prepare(item)) {
    settleSteer(item);
    return false;
  }
  job.state = 'sending';
  return true;
}

// Failure after handoff is ambiguous. Never turn it into an automatic retry.
export function settleSteer(item, accepted = false) {
  const job = deliveries.get(item);
  if (!job || job.state === 'done') return false;
  const sent = job.state === 'sending';
  job.state = 'done';
  job.pending.delete(item);
  if (!sent) job.hooks.restore();
  else job.hooks.complete(accepted);
  return sent;
}

export function withdrawNotices(run, ending = false) {
  for (const item of byRun.get(run) || []) {
    if (ending || deliveries.get(item).state === 'waiting') settleSteer(item);
  }
}

// Preserve the existing retry path for the user's own words.
export function returnSteers(inbox, items) {
  for (const item of items) {
    if (isNotice(item)) settleSteer(item);
    else inbox.push(item);
  }
}

// A serial transport (Codex) can change state after every reply.
export async function sendOneByOne(inbox, ready, send, read, stop) {
  const batch = inbox.take({ pending: true });
  for (let i = 0; i < batch.length; i++) {
    const item = batch[i];
    if (!ready()) {
      stop();
      returnSteers(inbox, batch.slice(i));
      return;
    }
    if (!beginSteer(item)) continue;
    try {
      await send(item);
    } catch {
      stop();
      returnSteers(inbox, batch.slice(i));
      return;
    }
    if (!isNotice(item) || settleSteer(item, true)) read(item);
  }
}
