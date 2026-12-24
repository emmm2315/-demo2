// One-channel PCM and levels for local speech segments. No network in the worklet.
class Reading extends AudioWorkletProcessor {
  constructor() {
    super()
    this.data = new Float32Array(Math.max(256, Math.round(sampleRate / 10)))
    this.mix = new Float32Array(128)
    this.offset = 0
    this.active = true
    this.port.onmessage = (e) => {
      const msg = e.data
      if (msg === 'flush' || msg?.type === 'flush') {
        this.flush()
        this.port.postMessage({ type: 'flushed', id: msg?.id ?? null })
      } else if (msg?.type === 'stop') {
        this.flush()
        this.active = false
      }
    }
  }

  flush() {
    if (!this.offset) return
    const buf = this.data.slice(0, this.offset)
    this.offset = 0
    this.port.postMessage({ type: 'pcm', data: buf }, [buf.buffer])
  }

  process(inputs, outputs) {
    for (const channel of outputs[0] || []) channel.fill(0)
    const input = inputs[0]
    const length = input?.[0]?.length || 0
    if (!length) return this.active
    const channels = input.length
    if (channels === 1) {
      this._append(input[0])
    } else {
      const mono = this.mix.subarray(0, length)
      mono.fill(0)
      for (const channel of input) {
        for (let i = 0; i < length; i++) mono[i] += channel[i]
      }
      const scale = 1 / channels
      for (let i = 0; i < length; i++) mono[i] *= scale
      this._append(mono)
    }
    return this.active
  }

  _append(samples) {
    let i = 0
    while (i < samples.length) {
      const size = Math.min(samples.length - i, this.data.length - this.offset)
      this.data.set(samples.subarray(i, i + size), this.offset)
      this.offset += size
      i += size
      if (this.offset === this.data.length) this.flush()
    }
  }
}
registerProcessor('dal-input', Reading)
