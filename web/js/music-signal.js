// Shared, read-only snapshot for the arena and the turntable lights.
// Capture a copy. The media element remains the only playback path, even
// when the effects context sleeps, is replaced, or lacks stream support.
const frame = {
  playing: false, active: false, track: 0,
  bass: 0, beat: 0, level: 0, bands: new Float32Array(32),
};
let media, effects, stream, input, analyser, bins, waking, wakingAt = 0;
let sampled = -Infinity, requested = -Infinity, retry = 0;
let previous = 0, armedAt = Infinity;
// A capture can stay silent although the element plays: taken while it seeks (a resumed bookmark), seen on a
// Windows machine with no audio output device. Capture again after this long with only zeros.
const SILENT_MS = 1500;
// A quiet passage or the silent end of a song is silent too: capture again at most this often, until a sound is
// read, the song changes, the player seeks or the element is attached again.
const SILENT_TRIES = 3;
const WAKE_MS = 3000; // a resume() that never settles must not stop the next try
let silentAt = 0, recaptures = 0, silentTries = 0, silentSrc = '';

function clear() {
  if (sampled === -Infinity) return frame;
  frame.active = false;
  frame.bass = frame.level = frame.beat = previous = 0;
  frame.bands.fill(0);
  sampled = -Infinity;
  return frame;
}

function disconnect() {
  // A browser may have already destroyed the capture or its context.
  try {
    input?.disconnect();
    analyser?.disconnect();
    for (const track of stream?.getTracks() || []) track.stop();
  } catch { /* Analysis must never block a player action. */ }
  stream = input = analyser = bins = null;
  silentAt = 0;
  clear();
}

// For checks and diagnostics only: the analysis's state, without touching it.
export function musicSignalState() {
  return { context: effects?.ctx?.state || 'none', connected: !!analyser, recaptures, silentTries };
}

// Called by the single player on media events, never by a view. seeked: the element moved to another position
// (silence there starts a new count of captures).
export function setMusicSignal(audio, sfx, playing, changed = false, seeked = false) {
  if (changed) frame.track++;
  media = audio;
  effects = sfx;
  frame.playing = playing;
  if (changed || seeked) silentTries = silentAt = 0;
  if (changed || !audible()) {
    disconnect();
    retry = 0;
    silentTries = 0;
  }
}

function audible() {
  return frame.playing && !media.paused && !media.ended && !media.error &&
    !media.muted && media.volume > 0 && !globalThis.document?.hidden;
}

// Let the effects context nap if no visible consumer needs the analysis.
export function readingMusic() {
  if (analyser && audible() && performance.now() - requested < 1500) return true;
  if (analyser) disconnect();
  return false;
}

function connect(ctx) {
  disconnect();
  stream = media.captureStream();
  input = ctx.createMediaStreamSource(stream);
  analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.22;
  analyser.maxDecibels = -12;
  analyser.minDecibels = -78;
  bins = new Uint8Array(analyser.frequencyBinCount);
  input.connect(analyser);
}

export function musicFrame() {
  // The prefixed Firefox API can redirect sound away from the element.
  if (!audible() || typeof media.captureStream !== 'function') return clear();
  const now = performance.now();
  requested = now;
  const ctx = effects?.ctx;
  if (!ctx?.createMediaStreamSource) return clear();
  try {
    if (ctx.state !== 'running') {
      if (ctx.state !== 'closed' && now >= retry && (waking !== ctx || now - wakingAt > WAKE_MS)) {
        retry = now + 1000;
        waking = ctx;
        wakingAt = now;
        ctx.resume().catch(() => {}).finally(() => { if (waking === ctx) waking = null; });
      }
      return clear();
    }
    if (now < retry && !analyser) return clear();
    const src = media.currentSrc || media.src || '';
    if (src !== silentSrc) {
      silentSrc = src;
      silentTries = 0;
    }
    if (analyser?.context !== ctx) connect(ctx);
    if (now - sampled < 33) return frame;
    analyser.getByteFrequencyData(bins);
    const dt = now - sampled;
    sampled = now;
    let start = 1, peak = 0, bass = 0;
    const hz = ctx.sampleRate / analyser.fftSize;
    for (let i = 0; i < 32; i++) {
      const end = Math.min(bins.length, Math.max(start + 1, Math.round(30 * 600 ** ((i + 1) / 32) / hz)));
      let value = 0;
      for (; start < end; start++) {
        value = Math.max(value, bins[start]);
        if (start * hz <= 160) bass = Math.max(bass, bins[start]);
      }
      frame.bands[i] = value / 255;
      peak = Math.max(peak, value);
    }
    if (peak) silentAt = silentTries = 0;
    else if (!silentAt) silentAt = now;
    else if (now - silentAt >= SILENT_MS && !media.seeking && silentTries < SILENT_TRIES) {
      // the next read captures the element again (a new stream and source)
      recaptures++;
      silentTries++;
      disconnect();
      return frame;
    }
    frame.active = peak > 0;
    frame.level = peak / 255;
    frame.bass = bass / 255;
    // Establish a baseline after attaching, resuming or an idle gap. The
    // capture can deliver a few silent frames before the first real sample.
    const attack = Math.min(1, (frame.bass - previous - 0.05) * 2);
    if (dt > 350) armedAt = Infinity;
    if (peak && armedAt === Infinity) armedAt = now + 120;
    frame.beat = peak && now >= armedAt ? Math.max(attack, frame.beat * Math.exp(-dt / 140)) : 0;
    previous = frame.bass;
    return frame;
  } catch {
    waking = null;
    disconnect();
    retry = now + 3000;
    return frame;
  }
}
