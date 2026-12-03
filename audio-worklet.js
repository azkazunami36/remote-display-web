// src/audio-output-control.ts
function audioOutputRate(rate, mode) {
  const rapid = mode === "fast-recovery" || mode === "buffering";
  return { rate: Math.max(rapid ? 14 / 15 : 0.999, Math.min(rapid ? 16 / 15 : 1.001, Number.isFinite(rate) ? rate : 1)), preserve: rapid };
}

// src/browser/audio-worklet.ts
var Output = class extends AudioWorkletProcessor {
  x;
  r = 0;
  wallBase = 0;
  ready = false;
  probe = false;
  probeLast = 0;
  probeDelta = 0;
  probePeak = 0;
  probeEnergy = 0;
  probeSamples = 0;
  probeEvent;
  counter = 0;
  traceBatch = [];
  traceOffset = 0;
  pending = /* @__PURE__ */ new Map();
  constructor(o) {
    super();
    this.probe = o.processorOptions.probe === true;
    this.wallBase = o.processorOptions.wallBase;
    this.x = new WebAssembly.Instance(o.processorOptions.module, { env: { cos: Math.cos, sqrt: Math.sqrt, rd_wasm_now_ns: () => BigInt(Math.round(currentTime * 1e9)) } }).exports;
    this.r = this.x.rd_audio_create();
    if (!this.r) throw Error("audio-ring-memory");
    this.x.rd_audio_set_target(this.r, 600);
    this.x.rd_audio_set_deadline_gate(this.r, 1);
    this.port.onmessage = (e) => {
      const m = e.data;
      if (Number.isFinite(m.wallBase)) this.wallBase = m.wallBase;
      if (m.pcm) {
        const b = new Uint8Array(m.pcm);
        if (b.length > 192e3 || b.length % 4 || !Number.isFinite(m.source)) return;
        this.traceOffset = m.traceOffset || 0;
        const start = Date.now() + this.traceOffset;
        new Uint8Array(this.x.memory.buffer, this.x.rd_browser_audio_input(), b.length).set(b);
        if (Number.isSafeInteger(m.traceId)) {
          this.x.rd_audio_push_marked(this.r, this.x.rd_browser_audio_input(), b.length / 4, m.source, m.traceId, typeof m.missing === "boolean" ? m.missing ? 1 : 0 : 2);
          this.pending.set(m.traceId, { traceId: m.traceId, nativeReceivedMs: start, processingStartMs: start, pushedMs: Date.now() + (m.traceOffset || 0), traceOffset: m.traceOffset || 0 });
          while (this.pending.size > 2048) this.pending.delete(this.pending.keys().next().value);
        } else this.x.rd_audio_push_marked(this.r, this.x.rd_browser_audio_input(), b.length / 4, m.source, 4294967295, typeof m.missing === "boolean" ? m.missing ? 1 : 0 : 2);
      }
      if (m.timeline !== void 0) {
        if (Number.isFinite(m.timeline)) this.x.rd_audio_set_timeline(this.r, m.timeline, m.margin || 10);
      }
      if (Number.isFinite(m.reserveMs) && m.reserveMs > 0) this.x.rd_audio_set_target(this.r, Math.round(m.reserveMs * 48));
      if (m.rate !== void 0) {
        const r = audioOutputRate(m.rate, m.mode || "steady");
        this.x.rd_audio_set_rate(this.r, r.rate, r.preserve ? 1 : 0);
      }
      if (m.reset) {
        this.x.rd_audio_reset(this.r);
        this.pending.clear();
        this.traceBatch = [];
      }
    };
    this.ready = true;
  }
  process(_, outputs) {
    const o = outputs[0];
    if (!this.ready || !o?.length) return true;
    const n = o[0].length;
    if (n > 2048) return false;
    const observed = Date.now(), host = BigInt(Math.round(currentTime * 1e9));
    this.x.rd_audio_render_timed(this.r, this.x.rd_browser_audio_left(), this.x.rd_browser_audio_right(), n, host, this.wallBase + currentTime * 1e3);
    o[0].set(new Float32Array(this.x.memory.buffer, this.x.rd_browser_audio_left(), n));
    if (o[1]) o[1].set(new Float32Array(this.x.memory.buffer, this.x.rd_browser_audio_right(), n));
    if (this.probe) for (const v of o[0]) {
      if (Math.abs(v - this.probeLast) > this.probeDelta) {
        this.probeDelta = Math.abs(v - this.probeLast);
        this.probeEvent = { counter: this.counter, from: this.probeLast, to: v, mode: this.x.rd_browser_audio_metric(this.r, 5), underflows: this.x.rd_browser_audio_metric(this.r, 1), dropped: this.x.rd_browser_audio_metric(this.r, 2) };
      }
      this.probePeak = Math.max(this.probePeak, Math.abs(v));
      this.probeEnergy += v * v;
      this.probeSamples++;
      this.probeLast = v;
    }
    const count = this.x.rd_browser_audio_take_traces(this.r), a = new Float64Array(this.x.memory.buffer, this.x.rd_browser_audio_trace_data(), count * 5), frames = [];
    for (let i = 0; i < count; i++) {
      const m = this.pending.get(a[i * 5]);
      if (!m) continue;
      this.pending.delete(a[i * 5]);
      const delta = a[i * 5 + 1] - currentTime * 1e3, render = Math.max(m.pushedMs, this.wallBase + a[i * 5 + 1] + m.traceOffset);
      frames.push({ ...m, renderLocalMs: render, renderObservedLocalMs: Math.max(m.pushedMs, Math.min(render, observed + delta + m.traceOffset)), sourceMs: a[i * 5 + 4], pitchMs: 0, outputMs: 0, nativeClockUncertaintyMs: 4 });
    }
    this.traceBatch.push(...frames);
    if (this.counter % 16 === 0 && this.traceBatch.length) this.port.postMessage({ frames: this.traceBatch.splice(0, 256) });
    if (this.counter % 32 === 0) {
      const count2 = this.x.rd_browser_audio_take_output_spans(this.r), data = new Float64Array(this.x.memory.buffer, this.x.rd_browser_audio_output_data(), count2 * 5), spans = [];
      for (let i = 0; i < count2; i++) {
        const kind = data[i * 5 + 2];
        spans.push({ startLocalMs: this.wallBase + data[i * 5] + this.traceOffset, endLocalMs: this.wallBase + data[i * 5 + 1] + this.traceOffset, missing: kind === 1 || kind === 3, priming: kind === 2, unknown: kind === 4, kind: kind === 3 ? "conceal" : kind === 1 ? "supply" : "pcm", frameIndex: data[i * 5 + 3], frames: data[i * 5 + 4] });
      }
      if (spans.length) this.port.postMessage({ event: "audio-output-spans", spans, renderedOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 0), observedOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 1), missingOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 2), primingOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 3), spanOverflowFrames: this.x.rd_browser_audio_output_metric(this.r, 4), supplyMissingOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 5), concealedOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 6), unknownOutputFrames: this.x.rd_browser_audio_output_metric(this.r, 7) });
    }
    if (++this.counter % 375 === 0) this.port.postMessage({ queuedMs: this.x.rd_browser_audio_metric(this.r, 0) / 48, underflows: this.x.rd_browser_audio_metric(this.r, 1), dropped: this.x.rd_browser_audio_metric(this.r, 2), wallBase: this.wallBase, contextTime: currentTime, source: this.x.rd_browser_audio_metric(this.r, 3), mode: this.x.rd_browser_audio_metric(this.r, 5), phaseErrorMs: this.x.rd_browser_audio_metric(this.r, 6), ...this.probe ? { probeEvent: this.probeEvent, probeMaxDelta: this.probeDelta, probePeak: this.probePeak, probeRms: Math.sqrt(this.probeEnergy / Math.max(1, this.probeSamples)) } : {} });
    return true;
  }
};
var Microphone = class extends AudioWorkletProcessor {
  process(inputs, outputs) {
    for (const channel of outputs[0] || []) channel.fill(0);
    const a = inputs[0];
    if (!a?.[0]?.length) return true;
    const n = a[0].length, b = new Int16Array(n * 2);
    for (let i = 0; i < n; i++) for (let c = 0; c < 2; c++) b[i * 2 + c] = Math.round(Math.max(-1, Math.min(1, (a[c] || a[0])[i])) * 32767);
    this.port.postMessage({ pcm: b.buffer, contextTime: currentTime }, [b.buffer]);
    return true;
  }
};
registerProcessor("remote-display-audio", Output);
registerProcessor("remote-display-microphone", Microphone);
