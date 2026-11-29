// Voice input via the browser's Web Speech API (Chrome / Edge). Interim text is shown live;
// each final phrase is handed over as a "voice line". A separate mic analyser drives a level
// meter so the UI can react to your voice.
// Note: in Chrome/Edge, speech recognition is performed by the browser vendor's cloud service.

export class Voice {
  constructor({ onInterim, onFinal, onLevel, onState }) {
    this.Rec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    this.supported = !!this.Rec;
    Object.assign(this, { onInterim, onFinal, onLevel, onState });
    this.on = false;
  }

  async start() {
    if (!this.supported || this.on) return;
    this.on = true;
    const rec = new this.Rec();
    rec.lang = this.lang && this.lang !== 'auto' ? this.lang : (navigator.language || 'ja-JP').startsWith('ja') ? 'ja-JP' : navigator.language;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) this.onFinal(r[0].transcript.trim());
        else interim += r[0].transcript;
      }
      this.onInterim(interim);
    };
    rec.onerror = (e) => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      this.onState('error', e.error);
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') this.stop();
    };
    // the browser ends recognition after a silence; keep listening while the mic is on
    rec.onend = () => {
      if (!this.on) return;
      try {
        rec.start();
      } catch {
        /* already restarting */
      }
    };
    this.rec = rec;
    try {
      rec.start();
    } catch (err) {
      this.on = false;
      this.onState('error', err.message);
      return;
    }
    this.onState('on');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.ac = new (window.AudioContext || window.webkitAudioContext)();
      this.analyser = this.ac.createAnalyser();
      this.analyser.fftSize = 512;
      this.ac.createMediaStreamSource(this.stream).connect(this.analyser);
      this.buf = new Uint8Array(this.analyser.fftSize);
      this.meter();
    } catch {
      /* the level meter is optional */
    }
  }

  meter() {
    if (!this.on || !this.analyser) return;
    this.analyser.getByteTimeDomainData(this.buf);
    let sum = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const x = (this.buf[i] - 128) / 128;
      sum += x * x;
    }
    this.onLevel(Math.min(1, Math.sqrt(sum / this.buf.length) * 5));
    requestAnimationFrame(() => this.meter());
  }

  stop() {
    if (!this.on) return;
    this.on = false;
    try {
      if (this.rec) this.rec.stop();
    } catch {
      /* already stopped */
    }
    if (this.stream) this.stream.getTracks().forEach((t) => t.stop());
    if (this.ac) this.ac.close().catch(() => {});
    this.analyser = null;
    this.stream = null;
    this.onInterim('');
    this.onLevel(0);
    this.onState('off');
  }

  toggle() {
    if (this.on) this.stop();
    else this.start();
  }
}
