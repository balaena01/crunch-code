// Dev tool: replays a recorded event stream (web/dev/replay.json) with its original timing.
// Open the app with ?replay to design effects without a server-side model.
//   ?replay=2        play at 2x speed
//   ?replay&seek=12  fast-forward (frame by frame, synchronously) to 12s into the turn
//   &hold            stop dispatching after the seek point (freeze-frame a moment)
export async function replayTurn({ signal, onEvent, url = '/dev/replay.json', speed = 1, seek = 0, hold = false, onStep, onSeeked }) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`replay file missing: ${url}`);
  const events = await res.json();
  const t0 = events.length ? events[0].t : 0;
  const at = (ev) => (ev.t - t0) / speed;
  let i = 0;
  if (seek > 0 && onStep) {
    const step = 1 / 60;
    for (let t = 0; t < seek; t += step) {
      while (i < events.length && at(events[i]) <= t * 1000) onEvent(events[i++]);
      onStep(step);
    }
  }
  if (onSeeked) onSeeked();
  // ?hold freezes the stream at the seek point (for screenshots / studying one moment)
  if (hold) {
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true }));
  }
  const start = performance.now() - seek * 1000;
  for (; i < events.length; i++) {
    const ev = events[i];
    const wait = at(ev) - (performance.now() - start);
    if (wait > 0) {
      await new Promise((resolve, reject) => {
        const id = setTimeout(resolve, wait);
        signal.addEventListener('abort', () => {
          clearTimeout(id);
          reject(new DOMException('aborted', 'AbortError'));
        }, { once: true });
      });
    }
    if (signal.aborted) throw new DOMException('aborted', 'AbortError');
    onEvent(ev);
  }
}
