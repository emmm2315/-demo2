import { localPart, put, studio } from './library.mjs'

export function wavBlob(batches, rate) {
  const total = batches.reduce((n, b) => n + b.length, 0)
  const size = Math.floor((total * 16000) / rate)
  const raw = new ArrayBuffer(44 + size * 2)
  const out = new DataView(raw)
  const word = (at, s) => {
    for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i))
  }
  word(0, 'RIFF')
  out.setUint32(4, 36 + size * 2, true)
  word(8, 'WAVE')
  word(12, 'fmt ')
  out.setUint32(16, 16, true)
  out.setUint16(20, 1, true)
  out.setUint16(22, 1, true)
  out.setUint32(24, 16000, true)
  out.setUint32(28, 32000, true)
  out.setUint16(32, 2, true)
  out.setUint16(34, 16, true)
  word(36, 'data')
  out.setUint32(40, size * 2, true)
  let k = 0,
    start = 0
  for (let i = 0; i < size; i++) {
    const sample = Math.floor((i * rate) / 16000)
    while (sample >= start + batches[k].length) {
      start += batches[k].length
      k++
    }
    out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, batches[k][sample - start])) * 32767, true)
  }
  return new Blob([raw], { type: 'audio/wav' })
}
export const tracksOff = (stream) => stream?.getTracks().forEach((track) => track.stop())
export function mediaType(camera) {
  const formats = camera
    ? ['video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  return formats.find((s) => window.MediaRecorder?.isTypeSupported(s)) || ''
}

export class Microphone {
  constructor(stream, level) {
    this.stream = stream
    this.level = level
  }
  async activate() {
    this.context = new AudioContext()
    await this.context.resume()
    await this.context.audioWorklet.addModule('/pcm.js')
    this.processor = new AudioWorkletNode(this.context, 'dal-input', { numberOfOutputs: 0 })
    this.source = this.context.createMediaStreamSource(this.stream)
    this.processor.port.onmessage = (e) => {
      const batch = e.data
      if (!batch) {
        this.resolveFlush?.()
        return
      }
      const rms = Math.sqrt(batch.reduce((s, n) => s + n * n, 0) / batch.length)
      this.level?.(rms, batch)
    }
    this.source.connect(this.processor)
  }
  async flush() {
    if (!this.processor) return
    await Promise.race([
      new Promise((done) => {
        this.resolveFlush = done
        this.processor.port.postMessage('flush')
      }),
      new Promise((done) => setTimeout(done, 240)),
    ])
  }
  close() {
    this.source?.disconnect()
    this.processor?.disconnect()
    if (this.context?.state !== 'closed') this.context?.close().catch(() => {})
  }
}

export class Recorder {
  constructor(session, stream, mic, onProblem) {
    this.s = session
    this.stream = stream
    this.mic = mic
    this.onProblem = onProblem
    this.writes = Promise.resolve()
    this.audio = []
    this.active = false
    this.finishing = false
    this.seq = 0
  }
  now() {
    return this.startTime === undefined ? 0 : Math.max(0, Math.round(performance.now() - this.startTime))
  }
  async start() {
    const s = this.s
    if (!this.stream) {
      this.startTime = performance.now()
      s.started = Date.now()
      s.count = 0
      this.startSync()
      return
    }
    if (!this.stream.active || this.stream.getTracks().some((t) => t.readyState !== 'live'))
      throw Error('设备已断开，请重新检测。')
    const mimeType = mediaType(this.stream.getVideoTracks().length > 0)
    const recorder = (this.recorder = new MediaRecorder(this.stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: 1350000,
      audioBitsPerSecond: 72000,
    }))
    this.mic.level = (rms, batch) => {
      if (!this.active) return
      const at = this.now()
      const fraction = (batch.length / this.mic.context.sampleRate) * 1000
      if (s.settings.asr) this.audio.push(batch)
      const talking = rms >= 0.018
      if (talking) {
        const last = s.voice.at(-1)
        if (last && at - last.to < 220) last.to = at
        else s.voice.push({ from: Math.max(0, Math.floor(at - fraction)), to: at })
      }
    }
    this.stopped = new Promise(
      (resolve) =>
        (recorder.onstop = () => {
          resolve()
          if (!this.finishing && this.startTime !== undefined) this.onProblem('录制意外停止')
        }),
    )
    recorder.ondataavailable = (e) => {
      if (!e.data?.size) return
      const n = this.seq++,
        end = this.now()
      this.writes = this.writes
        .then(async () => {
          await localPart(s.id, n, e.data)
          s.count = n + 1
          s.lastChunk = end
          await put('sessions', s)
          if (this.connected) this.syncPart(n, e.data)
        })
        .catch(() => {
          s.partial = true
          this.onProblem('浏览器空间不足或无法写入分片')
        })
    }
    this.stream.getTracks().forEach(
      (t) =>
        (t.onended = () => {
          if (!this.finishing) this.onProblem(t.kind === 'audio' ? '麦克风断开' : '摄像头断开')
        }),
    )
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('录制未能启动，请重试。')), 7000)
      recorder.onstart = () => {
        clearTimeout(timer)
        this.startTime = performance.now()
        s.started = Date.now()
        s.mime = recorder.mimeType || mimeType
        resolve()
      }
      recorder.onerror = () => {
        clearTimeout(timer)
        if (!s.started) reject(Error('浏览器拒绝录制，请检查设备和权限。'))
        else if (!this.finishing) this.onProblem('浏览器报告录制失败')
      }
      recorder.start(2000)
    })
    this.startSync()
  }
  startSync() {
    this.sync = studio(this.s, 'open', { version: this.s.version }, null, AbortSignal.timeout(8000))
      .then(() => {
        this.connected = true
      })
      .catch(() => {
        this.connected = false
      })
  }
  syncPart(n, blob) {
    this.sync = this.sync
      .then(async () => {
        if (this.connected) await studio(this.s, 'chunk', blob, n, AbortSignal.timeout(7000))
      })
      .catch(() => {
        this.connected = false
      })
  }
  beginAudio() {
    this.audio = []
    this.audioAt = this.now()
    this.active = true
  }
  async endAudio() {
    await this.mic?.flush()
    this.active = false
    const batches = this.audio
    this.audio = []
    if (!batches.length) return null
    return { data: wavBlob(batches, this.mic.context.sampleRate), from: this.audioAt }
  }
  async stop() {
    if (this.closing) return this.closing
    this.finishing = true
    this.active = false
    this.closing = (async () => {
      if (this.recorder) {
        if (this.recorder.state !== 'inactive') this.recorder.stop()
        await Promise.race([this.stopped, new Promise((r) => setTimeout(r, 3000))])
        await this.writes
        if (!this.s.count) this.s.partial = true
      }
      this.mic?.close()
      tracksOff(this.stream)
      await this.sync
    })()
    return this.closing
  }
}
