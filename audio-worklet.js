// src/browser/audio-worklet.ts
var Output = class extends AudioWorkletProcessor {
  x;
  r = 0;
  wallBase = 0;
  ready = false;
  counter = 0;
  constructor(o) {
    super();
    this.wallBase = o.processorOptions.wallBase;
    const module = o.processorOptions.module;
    this.x = new WebAssembly.Instance(module, { env: { cos: Math.cos, sqrt: Math.sqrt, rd_wasm_now_ns: () => BigInt(Math.round(currentTime * 1e9)) } }).exports;
    this.r = this.x.rd_audio_create();
    if (!this.r) throw Error("audio-ring-memory");
    this.x.rd_audio_set_target(this.r, 600);
    this.x.rd_audio_set_deadline_gate(this.r, 1);
    this.port.onmessage = (e) => {
      const m = e.data;
      if (Number.isFinite(m.wallBase)) this.wallBase = m.wallBase;
      if (m.pcm) {
        const b = new Uint8Array(m.pcm);
        if (b.length > 192e3 || b.length % 4) return;
        new Uint8Array(this.x.memory.buffer, this.x.rd_browser_audio_input(), b.length).set(b);
        this.x.rd_audio_push(this.r, this.x.rd_browser_audio_input(), b.length / 4, m.source);
      }
      if (m.timeline !== void 0) this.x.rd_audio_set_timeline(this.r, m.timeline, 3);
      if (m.rate !== void 0) this.x.rd_audio_set_rate(this.r, m.rate, m.preserve ? 1 : 0);
      if (m.reset) this.x.rd_audio_reset(this.r);
    };
    this.ready = true;
  }
  process(_, outputs) {
    const o = outputs[0];
    if (!this.ready || !o?.length) return true;
    const n = o[0].length;
    if (n > 2048) return false;
    this.x.rd_audio_render_timed(this.r, this.x.rd_browser_audio_left(), this.x.rd_browser_audio_right(), n, BigInt(Math.round(currentTime * 1e9)), this.wallBase + currentTime * 1e3);
    o[0].set(new Float32Array(this.x.memory.buffer, this.x.rd_browser_audio_left(), n));
    if (o[1]) o[1].set(new Float32Array(this.x.memory.buffer, this.x.rd_browser_audio_right(), n));
    if (++this.counter % 375 === 0) this.port.postMessage({ queuedMs: this.x.rd_browser_audio_metric(this.r, 0) / 48, underflows: this.x.rd_browser_audio_metric(this.r, 1), dropped: this.x.rd_browser_audio_metric(this.r, 2), wallBase: this.wallBase, contextTime: currentTime, source: this.x.rd_browser_audio_metric(this.r, 3), mode: this.x.rd_browser_audio_metric(this.r, 5) });
    return true;
  }
};
registerProcessor("remote-display-audio", Output);
