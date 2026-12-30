// The studio's two audio-thread processors. Plain JavaScript, loaded as is
// (AudioWorklet.addModule), so nothing here can import anything.

/**
 * tbn-rec: records its input, sample for sample, against the context's
 * clock. Chunks go straight to the storage worker over a port of their own
 * (so a busy page can't lose any); levels go to the page.
 *   { type: 'sink', port }           where the chunks go
 *   { type: 'pick', ch }             0 = left/first, 1 = right/second, 2 = both
 *   { type: 'start', frame }         first frame wanted (now, if it's past)
 *   { type: 'stop', frame }          one past the last frame wanted
 * It answers { type: 'started', frame } and { type: 'stopped', start, frames }.
 */
class Rec extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = 0;
    this.on = false;
    this.from = 0;
    this.until = Infinity;
    this.frames = 0;
    this.first = -1;
    this.buf = null;
    this.fill = 0;
    this.peak = 0;
    this.sum = 0;
    this.seen = 0;
    this.sink = null;
    this.port.onmessage = ({ data: m }) => {
      if (m.type === 'sink') this.sink = m.port;
      else if (m.type === 'pick') this.ch = m.ch;
      else if (m.type === 'start') {
        this.on = true;
        this.from = m.frame;
        this.until = Infinity;
        this.frames = 0;
        this.first = -1;
        this.fill = 0;
        this.width = this.ch === 2 ? 2 : 1;
        this.buf = new Float32Array(4096 * this.width);
      } else if (m.type === 'stop') this.until = m.frame;
    };
  }

  flush() {
    if (!this.fill) return;
    const out = this.buf.slice(0, this.fill);
    (this.sink || this.port).postMessage({ type: 'pcm', data: out }, [out.buffer]);
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const a = input[this.ch === 1 && input.length > 1 ? 1 : 0];
    const b = input.length > 1 ? input[1] : a;
    const n = 128;
    if (a) {
      for (let i = 0; i < a.length; i++) {
        const v = this.ch === 2 ? Math.max(Math.abs(a[i]), Math.abs(b[i])) : Math.abs(a[i]);
        if (v > this.peak) this.peak = v;
        this.sum += a[i] * a[i];
      }
    }
    this.seen += n;
    if (this.seen >= 1024) {
      this.port.postMessage({ type: 'level', peak: this.peak, rms: Math.sqrt(this.sum / this.seen), frames: this.on ? this.frames : 0 });
      this.peak = this.sum = this.seen = 0;
    }
    if (this.on) {
      const lo = Math.max(0, Math.min(n, this.from - currentFrame));
      const hi = Math.max(lo, Math.min(n, this.until - currentFrame));
      if (hi > lo && this.first < 0) {
        this.first = currentFrame + lo;
        this.port.postMessage({ type: 'started', frame: this.first });
      }
      for (let i = lo; i < hi; i++) {
        // No input this moment (a device being swapped): silence, so what follows stays in place.
        this.buf[this.fill++] = a ? a[i] : 0;
        if (this.width === 2) this.buf[this.fill++] = b ? b[i] : 0;
        if (this.fill === this.buf.length) this.flush();
      }
      this.frames += hi - lo;
      if (currentFrame + n >= this.until) {
        this.on = false;
        this.flush();
        const done = { type: 'stopped', start: this.first, frames: this.frames };
        if (this.sink) this.sink.postMessage({ type: 'end' });
        this.port.postMessage(done);
      }
    }
    return true;
  }
}
registerProcessor('tbn-rec', Rec);

/**
 * tbn-limit: the master's limiter. It looks LOOK seconds ahead, so the gain
 * is already down when a peak arrives: nothing gets past the ceiling. The
 * lowest gain needed over the window, let go slowly, then averaged over the
 * window (which can't raise it above what the peak needs).
 */
const LOOK = 0.003;
class Limit extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'on', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' }];
  }
  constructor(o) {
    super();
    const n = (this.n = Math.round(LOOK * sampleRate));
    this.ceil = (o.processorOptions && o.processorOptions.ceiling) || 0.891;
    this.delay = [new Float32Array(n), new Float32Array(n)];
    this.box = new Float64Array(n).fill(1);
    this.total = n;
    this.at = 0;
    // The window's minimum: a queue of candidates, lowest first.
    this.qv = new Float64Array(n + 2);
    this.qi = new Float64Array(n + 2);
    this.head = this.len = 0;
    this.t = 0;
    this.g = 1;
    this.rel = 1 - Math.exp(-1 / (0.12 * sampleRate));
  }
  process(inputs, outputs, params) {
    const input = inputs[0];
    const out = outputs[0];
    const on = params.on[0] >= 0.5;
    const { n, delay, box, qv, qi, ceil } = this;
    const cap = n + 2;
    const l = input[0];
    const r = input[1] || l;
    const len = out[0].length;
    for (let i = 0; i < len; i++) {
      const x = l ? l[i] : 0;
      const y = r ? r[i] : 0;
      const p = Math.max(Math.abs(x), Math.abs(y));
      const need = on && p > ceil ? ceil / p : 1;
      // Drop what's higher than this from the back, and what's too old from the front.
      while (this.len && qv[(this.head + this.len - 1) % cap] >= need) this.len--;
      const w = (this.head + this.len) % cap;
      qv[w] = need;
      qi[w] = this.t;
      this.len++;
      while (qi[this.head] < this.t - n) {
        this.head = (this.head + 1) % cap;
        this.len--;
      }
      const min = qv[this.head];
      this.g = min < this.g ? min : this.g + (min - this.g) * this.rel;
      this.total += this.g - box[this.at];
      box[this.at] = this.g;
      const g = Math.min(1, this.total / n);
      out[0][i] = delay[0][this.at] * g;
      if (out[1]) out[1][i] = delay[1][this.at] * g;
      delay[0][this.at] = x;
      delay[1][this.at] = y;
      this.at = (this.at + 1) % n;
      this.t++;
    }
    return true;
  }
}
registerProcessor('tbn-limit', Limit);
