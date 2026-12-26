import { localPart, put, studio } from './library.mjs'

export function wavBlob(batches, rate) {
  const parts = batches.filter((b) => b && b.length).map((b) => (b instanceof Float32Array ? b : Float32Array.from(b)))
  const total = parts.reduce((n, b) => n + b.length, 0)
  const sourceRate = Number(rate) || 16000
  const size = total ? Math.max(1, Math.round((total * 16000) / sourceRate)) : 0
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
  if (!size) return new Blob([raw], { type: 'audio/wav' })
  const merged = new Float32Array(total)
  let offset = 0
  for (const b of parts) {
    merged.set(b, offset)
    offset += b.length
  }
  const ratio = sourceRate / 16000
  for (let i = 0; i < size; i++) {
    const pos = i * ratio
    const idx = Math.min(total - 1, Math.floor(pos))
    const frac = pos - idx
    const next = merged[Math.min(total - 1, idx + 1)]
    const value = merged[idx] + (next - merged[idx]) * frac
    const pcm = value < 0 ? value * 32768 : value * 32767
    out.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(pcm))), true)
  }
  return new Blob([raw], { type: 'audio/wav' })
}

export const tracksOff = (stream) => stream?.getTracks().forEach((track) => track.stop())

export function mediaType(camera) {
  const formats = camera
    ? [
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm',
        'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
        'video/mp4',
      ]
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/aac']
  return formats.find((s) => window.MediaRecorder?.isTypeSupported?.(s)) || ''
}

export function audioConstraints(deviceId = '') {
  return {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: { ideal: 1 },
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
  }
}

export function getUserMediaSafe(constraints, ms = 12000) {
  let settled = false
  const pending = navigator.mediaDevices.getUserMedia(constraints)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      pending
        .then((late) => tracksOff(late))
        .catch(() => {})
      reject(new DOMException('设备响应超时', 'TimeoutError'))
    }, ms)
    pending.then(
      (s) => {
        clearTimeout(timer)
        if (settled) tracksOff(s)
        else {
          settled = true
          resolve(s)
        }
      },
      (err) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(err)
        }
      },
    )
  })
}

export function mediaErrorMessage(err, mode = 'video') {
  if (!window.isSecureContext) {
    return '当前地址不是安全上下文，浏览器禁止访问麦克风。电脑请用 localhost 或 127.0.0.1 打开；手机请使用本服务的 HTTPS 局域网地址。'
  }
  const name = err?.name || ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || /permission/i.test(err?.message || '')) {
    return `麦克风${mode === 'video' ? '或摄像头' : ''}权限未获准。请点击浏览器地址栏的锁形图标开启权限（iPhone 还需在“设置 → Safari/对应浏览器 → 麦克风”中允许），然后重新检测。`
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return mode === 'video'
      ? '未找到可用摄像头或麦克风。可连接设备后重试，或切换为“仅麦克风”。'
      : '未检测到麦克风设备，请连接耳机或麦克风后重新检测。'
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '麦克风正被其他应用占用或暂时无法读取。请关闭会议/录屏软件中的占用，或插拔耳机后重试。'
  }
  if (name === 'TimeoutError')
    return mode === 'video'
      ? '摄像头响应超时，可能被其他应用占用或驱动未响应。请关闭占用摄像头的软件后重试，或直接切换为“仅麦克风”。'
      : '麦克风响应超时，请拔插耳机或关闭占用麦克风的软件后重新检测。'
  if (name === 'OverconstrainedError') return '所选麦克风不支持当前采集参数，请重新检测设备或换用默认麦克风。'
  return err?.message && !/^[A-Za-z]+Error$/.test(err.message)
    ? `设备连接失败：${err.message}`
    : '设备不可用或初始化失败，请重试检测设备，或切换为“仅麦克风”。'
}

const audioContextCtor = () => window.AudioContext || window.webkitAudioContext

export function createAudioContext() {
  const Ctx = audioContextCtor()
  if (!Ctx) throw Error('当前浏览器不支持 Web Audio 音频采集，请使用新版 Edge、Chrome 或 Safari。')
  try {
    return new Ctx({ latencyHint: 'interactive' })
  } catch {
    return new Ctx()
  }
}

export class Microphone {
  constructor(stream, level, context = null) {
    this.stream = stream
    this.level = level
    this.externalContext = context
    this.closed = false
    this.flushId = 0
    this.pendingFlushes = new Map()
  }

  async activate() {
    this.context = this.externalContext || createAudioContext()
    await this.context.resume().catch(() => {})
    this.source = this.context.createMediaStreamSource(this.stream)
    this.sink = this.context.createGain()
    this.sink.gain.value = 0
    this.sink.connect(this.context.destination)
    try {
      if (!this.context.audioWorklet?.addModule || !window.AudioWorkletNode)
        throw Error('AudioWorklet unavailable')
      await this.context.audioWorklet.addModule('/pcm.js')
      if (this.closed) return
      this.processor = new AudioWorkletNode(this.context, 'dal-input', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      })
      this.processor.port.onmessage = (e) => {
        const data = e.data
        if (data?.type === 'flushed') {
          const resolve = this.pendingFlushes.get(data.id)
          if (resolve) {
            this.pendingFlushes.delete(data.id)
            resolve()
          }
          return
        }
        const batch = data instanceof Float32Array ? data : data?.type === 'pcm' ? data.data : null
        if (batch?.length) this._emit(batch)
      }
      this.source.connect(this.processor)
      this.processor.connect(this.sink)
      this.worklet = true
    } catch {
      if (this.closed) return
      const size = 2048
      this.scriptNode = this.context.createScriptProcessor(size, 1, 1)
      this.scriptNode.onaudioprocess = (e) => {
        const channel = e.inputBuffer.getChannelData(0)
        if (channel?.length) this._emit(new Float32Array(channel))
      }
      this.source.connect(this.scriptNode)
      this.scriptNode.connect(this.sink)
    }
    await this.context.resume().catch(() => {})
  }

  _emit(batch) {
    let sum = 0
    for (let i = 0; i < batch.length; i++) sum += batch[i] * batch[i]
    this.level?.(Math.sqrt(sum / batch.length), batch)
  }

  resume() {
    if (!this.closed && this.context?.state === 'suspended')
      return this.context.resume().catch(() => {})
    return Promise.resolve()
  }

  async flush() {
    if (this.closed) return
    if (this.worklet && this.processor) {
      const id = ++this.flushId
      await Promise.race([
        new Promise((done) => {
          this.pendingFlushes.set(id, done)
          this.processor.port.postMessage({ type: 'flush', id })
        }),
        new Promise((done) => setTimeout(done, 350)),
      ])
      this.pendingFlushes.delete(id)
    } else {
      await new Promise((done) => setTimeout(done, 40))
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    for (const done of this.pendingFlushes.values()) done()
    this.pendingFlushes.clear()
    try {
      this.source?.disconnect()
      this.processor?.disconnect()
      this.scriptNode?.disconnect()
      this.sink?.disconnect()
    } catch {}
    if (this.scriptNode) this.scriptNode.onaudioprocess = null
    if (this.processor) this.processor.port.onmessage = null
    if (this.context && this.context.state !== 'closed') this.context.close().catch(() => {})
  }
}

export class Recorder {
  constructor(session, stream, mic, onProblem) {
    this.s = session
    this.stream = stream
    this.mic = mic
    this.onProblem = onProblem
    this.writes = Promise.resolve()
    this.active = false
    this.finishing = false
    this.seq = 0
    this.onSegment = null
    this.onLevel = null
    this.onVideoEnded = null
    this.partsFor = null
    this.rate = mic?.context?.sampleRate || 48000
  }

  now() {
    return this.startTime === undefined ? 0 : Math.max(0, Math.round(performance.now() - this.startTime))
  }

  _resetUtterance() {
    const noiseFloor = this.vad?.noiseFloor
    this.vad = createVadState()
    if (noiseFloor !== undefined) this.vad.noiseFloor = noiseFloor
    this.items = []
    this.preroll = []
    this.segFrom = 0
    this.silenceMs = 0
    this.speechMs = 0
    this.heardSpeech = false
    this.lastVoiceEnd = null
  }

  _emitUtterance() {
    if (!this.items.length || this.speechMs < 110) return
    const cutoff = (this.lastVoiceEnd ?? this.items.at(-1).to) + 300
    const kept = this.items.filter((x) => x.from < cutoff)
    if (!kept.length) return
    const from = Math.round(kept[0].from)
    const lastTo = Math.round(Math.min(kept.at(-1).to, cutoff))
    if (lastTo - from < 200) return
    const segment = {
      data: wavBlob(
        kept.map((x) => x.batch),
        this.rate,
      ),
      from,
      to: lastTo,
      speechMs: Math.round(this.speechMs),
      token: this.captureToken,
    }
    this.turnEmitted.push(segment)
    this.onSegment?.(segment)
  }

  _segmentBatch(rms, batch, from, to) {
    const dur = to - from
    const span = to - (this.items[0]?.from ?? to)
    const vad = this.vad || (this.vad = createVadState())
    const { speech, emit, hardCut } = stepVad(vad, rms, dur, span)
    if (speech) {
      this.onSpeech?.(dur, this.speechMs + dur)
      this.lastVoiceEnd = to
      if (!this.heardSpeech) {
        const lead = this.preroll.filter((x) => x.from >= from - 360).slice(-4)
        this._resetUtterance()
        this.vad = vad
        this.items = lead
        this.segFrom = lead[0]?.from ?? from
        this.heardSpeech = true
      }
      this.items.push({ batch, from, to })
      this.speechMs += dur
      this.silenceMs = 0
    } else if (this.heardSpeech) {
      this.items.push({ batch, from, to })
      this.silenceMs += dur
    } else {
      this.preroll.push({ batch, from, to })
      while (this.preroll.length && this.preroll.at(-1).to - this.preroll[0].from > 360)
        this.preroll.shift()
    }

    if (this.heardSpeech && emit) {
      const overlap = hardCut
        ? this.items.filter((x) => x.to >= to - 240).slice(-4)
        : this.items.filter((x) => x.from >= (this.lastVoiceEnd ?? 0))
      this._emitUtterance()
      this._resetUtterance()
      this.preroll = hardCut ? overlap : overlap.filter((x) => x.to >= to - 320).slice(-4)
    }
  }

  voiceMark(from, to) {
    const s = this.s
    if (!s.voice) s.voice = []
    const last = s.voice.at(-1)
    if (last && from - last.to < 220) last.to = to
    else s.voice.push({ from: Math.max(0, Math.floor(from)), to: Math.ceil(to) })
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
    const audioTracks = this.stream.getAudioTracks()
    if (!this.stream.active || !audioTracks.length || audioTracks.some((t) => t.readyState !== 'live'))
      throw Error('麦克风已断开，请重新检测设备。')
    await this.mic?.resume()
    this.rate = this.mic?.context?.sampleRate || this.rate
    const hasVideo = this.stream.getVideoTracks().some((t) => t.readyState === 'live')
    const mimeType = mediaType(hasVideo)
    const options = {
      ...(mimeType ? { mimeType } : {}),
      audioBitsPerSecond: 96000,
      ...(hasVideo ? { videoBitsPerSecond: 1350000 } : {}),
    }
    let recorder
    try {
      recorder = this.recorder = new MediaRecorder(this.stream, options)
    } catch {
      recorder = this.recorder = new MediaRecorder(this.stream)
    }
    this._resetUtterance()
    this.turnEmitted = []
    this.asrEnabled = !!(s.settings?.asr && s.settings?.mode !== 'text')
    this.mic.level = (rms, batch) => {
      this.onLevel?.(rms)
      const endNow = this.now()
      const dur = (batch.length / (this.mic.context?.sampleRate || this.rate)) * 1000
      const lastEnd = this.lastAudioEnd
      const from = lastEnd !== undefined && endNow - lastEnd < 2000 ? lastEnd : endNow - dur
      const to = from + dur
      this.lastAudioEnd = to
      if (!this.active) return
      if (rms >= 0.011) this.voiceMark(from, to)
      if (this.asrEnabled) this._segmentBatch(rms, batch, from, to)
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
          if (!this.finishing) this.onProblem('浏览器空间不足或无法写入分片')
        })
    }
    audioTracks.forEach(
      (t) =>
        (t.onended = () => {
          if (!this.finishing) this.onProblem('麦克风连接已断开，请检查设备。')
        }),
    )
    this.stream.getVideoTracks().forEach(
      (t) =>
        (t.onended = () => {
          if (!this.finishing) this.onVideoEnded?.(t)
        }),
    )
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('麦克风没有送出音频数据，录制未能启动。请检查麦克风后重新检测。')), 4500)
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
      try {
        recorder.start(2000)
      } catch {
        recorder.start()
      }
    })
    this.startSync()
  }

  startSync() {
    this.openPromise = studio(this.s, 'open', { version: this.s.version }, null, AbortSignal.timeout?.(8000))
      .then(() => {
        this.connected = true
      })
      .catch(() => {
        this.connected = false
      })
    this.sync = this.openPromise
    if (!this.uploads) this.uploads = this.openPromise
  }

  async ensureServer(signal) {
    await this.openPromise
    if (!this.connected) {
      await studio(this.s, 'open', { version: this.s.version }, null, signal)
      this.connected = true
      this.openPromise = Promise.resolve()
      this.sync = this.openPromise
    }
  }

  syncPart(n, blob) {
    this.uploads = (this.uploads || Promise.resolve())
      .then(async () => {
        await this.openPromise
        if (this.connected) await studio(this.s, 'chunk', blob, n)
      })
      .catch(() => {
        this.connected = false
      })
  }

  beginAudio(token = 0) {
    this._resetUtterance()
    this.captureToken = token
    this.turnEmitted = []
    this.asrEnabled = !!(this.s.settings?.asr && this.s.settings?.mode !== 'text')
    this.active = true
    this.audioAt = this.now()
    this.mic?.resume()
  }

  async endAudio(stillComplete = null) {
    if (!this.active) return stillComplete ? null : this.turnEmitted || []
    await this.mic?.flush()
    if (stillComplete && (!this.active || !stillComplete())) return null
    this.active = false
    if (this.asrEnabled && this.heardSpeech && this.items.length) this._emitUtterance()
    this._resetUtterance()
    return this.turnEmitted
  }

  async stop() {
    if (this.closing) return this.closing
    this.finishing = true
    this.active = false
    this.closing = (async () => {
      if (this.recorder) {
        if (this.recorder.state !== 'inactive') this.recorder.stop()
        await Promise.race([this.stopped, new Promise((r) => setTimeout(r, 3000))])
        await this.writes.catch(() => {})
        if (!this.s.count) this.s.partial = true
      }
      this.mic?.close()
      tracksOff(this.stream)
      await Promise.allSettled([this.openPromise, this.uploads])
    })()
    return this.closing
  }
}

export function createVadState() {
  return { noiseFloor: 0.005, speech: false, silenceMs: 0 }
}

export function stepVad(vad, rms, durMs, spanMs) {
  // A loud first syllable is not a measurement of the room noise. Learning
  // from it suppressed quieter words for several seconds in real recordings.
  if (!vad.speech && rms <= Math.max(0.018, vad.noiseFloor * 2.4))
    vad.noiseFloor = Math.min(0.018, Math.max(0.003, vad.noiseFloor + (rms - vad.noiseFloor) * 0.08))
  const thOn = Math.max(0.008, vad.noiseFloor * 2.6)
  const thOff = Math.max(0.0055, vad.noiseFloor * 1.55)
  const speech = vad.speech ? rms >= thOff : rms >= thOn
  vad.speech = speech
  vad.silenceMs = speech ? 0 : vad.silenceMs + durMs
  let emit = false
  let hardCut = false
  if (vad.silenceMs >= 600) emit = true
  else if (spanMs >= 9000 && vad.silenceMs >= 220) emit = true
  else if (spanMs >= 14000) {
    emit = true
    hardCut = true
  }
  return { speech, emit, hardCut, thOn, thOff }
}
