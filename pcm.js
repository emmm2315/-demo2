// One-channel PCM and levels for local speech segments. No network in the worklet.
class Reading extends AudioWorkletProcessor {
  constructor() {
    super()
    this.data = new Float32Array(Math.round(sampleRate / 10))
    this.offset = 0
    this.port.onmessage = (e) => {
      if (e.data === 'flush') {
        this.flush()
        this.port.postMessage(null)
      }
    }
  }
  flush() {
    if (this.offset) {
      const buf = this.data.slice(0, this.offset)
      this.port.postMessage(buf, [buf.buffer])
      this.offset = 0
    }
  }
  process(inputs) {
    const samples = inputs[0]?.[0]
    if (!samples) return true
    let i = 0
    while (i < samples.length) {
      const size = Math.min(samples.length - i, this.data.length - this.offset)
      this.data.set(samples.subarray(i, i + size), this.offset)
      this.offset += size
      i += size
      if (this.offset === this.data.length) this.flush()
    }
    return true
  }
}
registerProcessor('dal-input', Reading)
