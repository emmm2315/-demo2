import {
  logStep, modelLabel, modelJournal, recentTurns, modelMaterial, judgeSources,
  assessTurn, validSource, retestContext, reconcileTurn,
} from './coaching.mjs'
import {
  $,
  actions,
  btn,
  ib,
  icon,
  esc,
  clock,
  opt,
  tag,
  modal,
  closeModal,
  slide,
  toast,
  reason,
} from './ui.mjs'
import { uid, put, get, updateSession, studio, sendRecording, replayBlob, timeoutSignal } from './library.mjs'
import { audit } from './audit.mjs'
import {
  Recorder,
  Microphone,
  tracksOff,
  audioConstraints,
  createAudioContext,
  mediaErrorMessage,
  getUserMediaSafe,
  wavBlob,
} from './capture.mjs'
import {
  proposeQuestion,
  makeComparison,
  evaluateAnswer,
  acceptJudge,
  segmentText,
  alignTranscript,
  speakerAt,
} from './logic.mjs'

const namesFor = (cfg) =>
  cfg.people > 1
    ? ['成员未确认', ...Array.from({ length: cfg.people }, (_, i) => cfg.names[i] || '成员 ' + (i + 1))]
    : [cfg.names[0] || '主讲人']
function mmss(millis) {
  return clock(Math.ceil(Math.max(0, millis) / 1000) * 1000)
}
const available = (id) => $(id)?.value
const isRecording = (s) => s.settings.mode !== 'text'
const DEFAULT_VOICES = [
  { id: 'yunyang', label: '沉稳男声（云扬）' },
  { id: 'yunjian', label: '严肃专家（云健）' },
  { id: 'xiaoxiao', label: '清晰女声（晓晓）' },
]
const WAVE_BARS = 28
const WAVE_COLOR = '#2563EB'
let active = null
const inFlightSyncs = new Map()

export function pendingSync(sid) {
  return inFlightSyncs.get(sid) || null
}

export function inSession() {
  return !!active
}
export function forceStop() {
  active?.shutdown()
}
export function syncTake(s, concurrency = 3) {
  if (!s.confirmed) return Promise.resolve()
  const existing = inFlightSyncs.get(s.id)
  if (existing) return existing
  const task = (async () => {
    try {
      await sendRecording(s, concurrency)
      s.synced = true
    } catch {
      s.synced = false
    }
    await updateSession(s.id, (latest) => {
      latest.synced = s.synced
      latest.missing = s.missing
      latest.partial = !!(latest.partial || s.partial)
    })
  })()
  inFlightSyncs.set(s.id, task)
  task.then(
    () => inFlightSyncs.delete(s.id),
    () => inFlightSyncs.delete(s.id),
  )
  return task
}

export function preview({
  project,
  docs,
  ver,
  target,
  bank,
  weak,
  covered,
  first,
  connection,
  analyst = connection,
  baseline = null,
  capabilities,
  back,
  finished,
  chooseDeck,
  modelSettings,
  setup,
}) {
  if (active) return
  const deck = docs[0]
  const prefs = structuredClone(project.preferences || {})
  if (prefs.mode === 'text') prefs.mode = 'video'
  delete prefs.asr
  const settings = {
    talk: 5,
    ask: 5,
    people: 1,
    names: [],
    mode: 'video',
    tts: true,
    voice: 'yunyang',
    asr: !!capabilities.asr,
    vision: !!capabilities.vision,
    ...prefs,
    ...setup,
  }
  settings.asr = !!(settings.asr && capabilities.asr)
  settings.vision = !!(settings.vision && capabilities.vision)
  const voices =
    Array.isArray(capabilities.voices) && capabilities.voices.length ? capabilities.voices : DEFAULT_VOICES
  const ttsReady = capabilities.tts !== false
  const ttsProvider =
    capabilities.tts_provider === 'openai' ? '服务端配置的语音接口' : '微软在线语音服务（如网络需代理会自动使用系统代理）'
  if (!voices.some((v) => v.id === settings.voice)) settings.voice = 'yunyang'

  let s,
    recorder,
    stream,
    mic,
    phase = 'preview',
    pg = target?.page ?? 0,
    current,
    interval,
    voiceTicket = 0,
    request = 0,
    ending = false,
    responding = false
  let voice = settings.tts,
    lastError = '',
    retryAction = null,
    retryKind = '',
    skipAction = null,
    lock = false,
    deviceSeq = 0
  let consentGiven = false,
    cameraLost = false,
    lastUrl = '',
    lastVoiceAt = -99999,
    captureToken = 0,
    captureTargetKind = 'talk',
    captureTargetSegment = null,
    asrTail = Promise.resolve(),
    asrQueued = 0,
    asrFinished = 0,
    failedJobs = [],
    lastAsrError = '',
    asrInstallTimer = null,
    asrInstallText = '',
    visionInstallTimer = null,
    visionInstallText = ''
  let judgeFailures = 0
  let remoteToken = '',
    remotePollTimer = null,
    remoteSeq = 0,
    remotePending = false,
    remoteInfo = null
  const invalidTokens = new Set()
  let neural = null,
    tts = null,
    ttsStatus = ''

  const stage = $('theater')
  const set = (text) => {
    stage.innerHTML = text
  }

  function releasePreview() {
    $('previous-take')?.pause()
    if (lastUrl) URL.revokeObjectURL(lastUrl)
    lastUrl = ''
  }
  function setTtsState(text) {
    ttsStatus = text
    if ($('tts-state')) $('tts-state').textContent = text
  }
  function stopTtsPlayback() {
    if (tts) {
      cancelAnimationFrame(tts.raf)
      clearTimeout(tts.timer)
      tts.abort?.abort()
      tts = null
    }
    window.speechSynthesis?.cancel()
    if (neural) {
      for (const el of [neural.audio, neural.solo])
        if (el) {
          el.onended = el.onerror = null
          el.pause()
        }
      if (neural.url) URL.revokeObjectURL(neural.url)
      neural.url = ''
    }
    setTtsState('')
  }
  function drawWave(levels) {
    const canvas = $('tts-wave')
    if (!canvas) return
    const g = canvas.getContext('2d')
    const ratio = Math.min(2, window.devicePixelRatio || 1)
    const w = (canvas.width = Math.max(120, Math.round(canvas.clientWidth * ratio) || 320))
    const h = (canvas.height = Math.round(36 * ratio))
    const gap = 3 * ratio
    const radius = 2 * ratio
    const bw = (w - gap * (WAVE_BARS - 1)) / WAVE_BARS
    g.clearRect(0, 0, w, h)
    g.fillStyle = WAVE_COLOR
    for (let i = 0; i < WAVE_BARS; i++) {
      let value = 0.1 + 0.34 * Math.abs(Math.sin(i * 0.62 + 0.5)) * (0.55 + 0.45 * Math.cos(i * 0.31))
      if (levels?.length) {
        const bin = 1 + Math.floor(Math.pow((i + 0.5) / WAVE_BARS, 3) * (levels.length - 2))
        value = Math.min(1, Math.max(0.12, (levels[bin] / 255) * 1.25))
      }
      const bh = Math.max(3 * ratio, Math.round(value * h))
      const x = i * (bw + gap)
      const y = (h - bh) / 2
      g.beginPath()
      if (g.roundRect) g.roundRect(x, y, bw, bh, radius)
      else g.rect(x, y, bw, bh)
      g.fill()
    }
  }

  function unlockPlayback() {
    neural ??= {}
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (Ctx) {
        neural.ctx ??= new Ctx()
        neural.ctx.resume().catch(() => {})
      }
    } catch {}
    try {
      const solo = (neural.solo ??= new Audio())
      const url = URL.createObjectURL(wavBlob([new Float32Array(1600)], 16000))
      solo.src = url
      solo.play().then(() => solo.pause()).catch(() => {})
      setTimeout(() => URL.revokeObjectURL(url), 3000)
    } catch {}
  }

  async function showPrevious() {
    const el = $('prior-media')
    if (!el || !target?.sid) return
    if (el.childElementCount) {
      releasePreview()
      el.replaceChildren()
      $('prior-toggle').textContent = '回看上次片段'
      return
    }
    const prior = await get('sessions', target.sid)
    const clip = prior?.segments.find((t) => t.id === target.segment)
    if (!prior?.confirmed || !clip) return toast('上一场记录已不可用。')
    const blob = prior.count ? await replayBlob(prior) : null
    if (el !== $('prior-media') || phase !== 'preview' || lock) return
    $('prior-toggle').textContent = '收起上次片段'
    el.innerHTML = `<div><small>上次 V${prior.versionNumber} · ${clock(clip.from)}–${clock(clip.to)}</small><p>${esc(clip.text || '没有可读转写。')}</p></div>`
    if (!blob) return
    const player = document.createElement(prior.settings.mode === 'video' ? 'video' : 'audio')
    player.id = 'previous-take'
    player.controls = true
    player.playsInline = true
    player.onloadedmetadata = () => {
      player.currentTime = clip.from / 1000
    }
    player.ontimeupdate = () => {
      if (player.currentTime >= clip.to / 1000) player.pause()
    }
    lastUrl = URL.createObjectURL(blob)
    player.src = lastUrl
    el.prepend(player)
  }

  const recordLabel = () =>
    settings.mode === 'video' ? '摄像头与麦克风' : settings.mode === 'audio' ? '仅麦克风' : '文字练习'
  const info = () => `${esc(project.title)} / V${ver.number} · ${esc(deck.name)}`

  function leaving() {
    stopTtsPlayback()
    clearInterval(interval)
    clearTimeout(asrInstallTimer)
    clearTimeout(visionInstallTimer)
    window.removeEventListener('keydown', keyboard)
    window.removeEventListener('beforeunload', preventExit)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener('offline', refreshConnection)
    window.removeEventListener('online', refreshConnection)
    document.removeEventListener('visibilitychange', onVisibility)
  }
  function stopRemote(token = remoteToken) {
    if (token) fetch('/remote/close', {
      method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    }).catch(() => {})
    if (token !== remoteToken) return
    clearTimeout(remotePollTimer)
    remoteToken = ''
    remoteSeq = 0
    remoteInfo = null
  }
  function shutdown() {
    stopRemote()
    leaving()
    releasePreview()
    deviceSeq++
    request++
    voiceTicket++
    asrTail = asrTail.catch(() => {})
    mic?.close()
    mic = null
    tracksOff(stream)
    stream = null
    neural?.ctx?.close().catch(() => {})
    neural = null
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    stage.hidden = true
    set('')
    $('shell').hidden = false
    active = null
  }
  active = { shutdown }

  function preventExit(e) {
    if (phase !== 'preview' && s && !s.confirmed) {
      e.preventDefault()
      e.returnValue = ''
    }
  }
  function onPageHide(e) {
    if (phase === 'preview') {
      if (!e.persisted) {
        mic?.close()
        tracksOff(stream)
      }
      return
    }
    if (!s || s.confirmed) return
    if (e.persisted) {
      stopTtsPlayback()
      s.duration = recorder ? recorder.now() : s.duration
      persist().catch(() => {})
      return
    }
    readTyped()
    s.partial = true
    s.interrupted = true
    s.duration = recorder ? recorder.now() : s.duration
    if (current) current.to = s.duration
    s.gaps.push({ from: s.duration, reason: '页面离开或系统回收，记录提前中断' })
    put('sessions', s).catch(() => {})
    recorder?.stop().catch(() => {})
    shutdown()
  }
  function onVisibility() {
    if (document.visibilityState === 'visible') {
      mic?.resume()
      neural?.ctx?.resume().catch(() => {})
      if (s && !s.confirmed) persist().catch(() => {})
    } else if (s && !s.confirmed) {
      readTyped()
      persist().catch(() => {})
    }
  }
  function keyboard(e) {
    if (document.querySelector('dialog[open]') || e.target?.closest?.('input,select,textarea,[contenteditable]'))
      return
    if (['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key)) {
      e.preventDefault()
      navigate(['ArrowLeft', 'PageUp'].includes(e.key) ? -1 : 1)
    }
  }
  function refreshConnection() {
    if ($('conn-flag')) $('conn-flag').textContent = navigator.onLine ? '本机保存' : '离线留存中'
    if (navigator.onLine && recorder && !ending) recorder.startSync()
  }

  $('shell').hidden = true
  stage.hidden = false
  window.addEventListener('keydown', keyboard)
  window.addEventListener('beforeunload', preventExit)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('offline', refreshConnection)
  window.addEventListener('online', refreshConnection)
  document.addEventListener('visibilitychange', onVisibility)
  toast('')
  scrollTo(0, 0)

  function testLabel() {
    if (!window.isSecureContext)
      return '当前地址不是安全上下文，浏览器已禁用麦克风；请用本机 localhost 或手机 HTTPS 地址打开。'
    if (settings.mode === 'text') return '文字练习不调用摄像头和麦克风，只记录输入与页码。'
    return stream?.active
      ? settings.mode === 'audio'
        ? '麦克风已就绪，请试说一句话观察音量条。'
        : '设备已就绪，请试说一句话并确认画面正常。'
      : '点击“检测设备”授权麦克风与摄像头；预览阶段不会开始正式录制。'
  }

  function emptyPreviewMarkup(mode) {
    const iconName = mode === 'text' ? 'file' : 'mic'
    const title = mode === 'text' ? '文字练习' : mode === 'audio' ? '仅麦克风采集' : '等待设备检测'
    const note =
      mode === 'text'
        ? '不使用摄像头和麦克风'
        : mode === 'audio'
          ? '使用麦克风录音并识别文字'
          : '点击“检测设备”查看画面与音量'
    return `${icon(iconName)}<h3>${title}</h3><p>${note}</p>`
  }

  function drawPreview() {
    releasePreview()
    consentGiven = false
    set(`<div class="lobby lobby-v3">
      <div class="lobby-top">
        <div class="line wrap lobby-crumb">${btn('exit-lobby', icon('back') + '返回项目', 'link')}<span class="crumb-divider">/</span><b>${esc(project.title)}</b><span class="tag">V${ver.number}</span><span class="lobby-deck-name">${esc(deck.name)}</span></div>
        ${btn('mobile-link', icon('phone') + '手机练习', 'soft')}
      </div>
      <div class="lobby-heading">
        <span class="step-badge">正式演练 · 开始前检查</span>
        <h1>${target?.mode === 'chapter' ? '章节重讲' : target?.mode === 'answer' ? '单题重答' : '准备开始一场答辩'}</h1>
        <p>${target ? '原场记录会保留，本次练习单独保存。' : '确认采集方式、语音转写与时间。开始正式录制后，练习提示会自动收起。'}</p>
        <div class="lobby-flow" aria-label="开始流程"><span>${icon('settings')}设置演练</span><i></i><span>${icon('mic')}检测设备</span><i></i><span>${icon('play')}授权并开始</span></div>
      </div>
      ${target ? `<div class="prior"><div class="line between wrap"><b>本次练习目标</b>${target.sid && target.segment ? btn('previous', '回看上次片段', 'link', '', 'id="prior-toggle"') : ''}</div><p>${esc(target.goal)}</p><small>${esc(target.action || '')}</small><div id="prior-media"></div></div>` : ''}
      ${!window.isSecureContext ? `<div class="notice insecure-notice"><b>麦克风被浏览器安全策略禁用</b><p>局域网 HTTP 地址无法调用手机麦克风。请在电脑本机用 localhost 练习，或改用 HTTPS 局域网模式。</p>${btn('mobile-link', '查看手机 HTTPS 连接方法', 'soft')}</div>` : ''}
      <div class="lobby-grid">
        <section class="device-card">
          <div class="card-head"><h2>采集预览</h2><span class="tag" id="device-state">未检测</span></div>
          <div class="device-box" id="device-box">
            <video id="preview-feed" muted autoplay playsinline ${settings.mode !== 'video' ? 'hidden' : ''}></video>
            <div id="preview-empty" ${stream?.active && settings.mode === 'video' ? 'hidden' : ''}>${emptyPreviewMarkup(settings.mode)}</div>
            <div class="device-tag">预览不录制</div>
          </div>
          <div class="meter-row" ${settings.mode === 'text' ? 'hidden' : ''}>
            <div class="level-bar"><span id="level"></span></div>
            <small id="level-label">音量</small>
          </div>
          <p id="device-info" class="device-info" role="status">${testLabel()}</p>
          <div class="device-controls">
            <label class="device-mode-label"><span>采集模式</span><select id="capture-mode">${[
              ['video', '摄像头 + 麦克风'],
              ['audio', '仅麦克风'],
              ['text', '文字练习（不录制）'],
            ]
              .map(([v, x]) => opt(v, x, settings.mode))
              .join('')}</select></label>
            ${settings.mode !== 'text' ? btn('devices', icon('mic') + '检测设备', 'soft', '', 'id="test-device"') : ''}
          </div>
          <div id="device-pickers" class="device-pickers"></div>
          ${capabilities.profile ? `<small class="privacy-note" id="device-profile">${esc(`${capabilities.profile.label} · ${capabilities.profile.cpu_cores} 核 / ${capabilities.profile.ram_gb} GB · 预转写并发 ${capabilities.profile.limits?.sync_concurrency || 3}`)}</small>` : ''}
          <div class="mini-deck">
            <div class="mini-thumb">${slide(deck, pg, 'mini')}</div>
            <div class="mini-meta"><b>主讲材料 · ${esc(deck.name)}</b><small>第 ${pg + 1} / ${deck.pages.length} 页 · ${deck.render === 'text' ? '文字版' : '原页预览'}</small></div>
            ${!target && project.versions.length + docs.length > 2 ? btn('lobby-deck', '切换', 'link') : ''}
            ${ib('prev', '上一页', 'left')}${ib('next', '下一页', 'right')}
          </div>
        </section>

        <section class="lobby-options settings-card">
          <div class="card-head"><h2>演练设置</h2><span class="tag ${settings.asr ? 'emerald' : ''}">${settings.mode === 'text' ? '文字模式' : settings.asr ? '语音转写开启' : '未开转写'}</span></div>
          <small id="session-summary" class="session-summary"></small>
          <div class="pair">
            ${target?.mode === 'answer' ? '' : `<label>汇报时长（分钟）<input type="number" inputmode="numeric" id="talk-limit" value="${settings.talk}" min="1" max="30"></label>`}
            ${target?.mode === 'chapter' ? '' : `<label>问答时长（分钟）<input type="number" inputmode="numeric" id="qa-limit" value="${settings.ask}" min="1" max="30"></label>`}
          </div>
          <label>同场人数<select id="people">${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => opt(i, i === 1 ? '单人' : i + ' 人 · 共用一台设备', settings.people)).join('')}</select></label>
          <div id="members"></div>
          <div class="judge-model-row line between wrap">
            <div><small>现场评委 · 会后分析师</small><b>${esc(modelLabel(connection))} · ${esc(modelLabel(analyst))}</b></div>
            ${btn('lobby-model', '切换模型', 'soft')}
          </div>
          ${target?.mode === 'chapter' ? '' : `<label class="tick"><input type="checkbox" id="read-q" ${settings.tts ? 'checked' : ''}><span>语音播报评委问题<small>建议佩戴耳机，避免评委声音被再次录入</small></span></label>
          ${ttsReady ? `<label>评委音色<select id="judge-voice" ${settings.tts ? '' : 'disabled'}>${voices.map((v) => opt(v.id, v.label, settings.voice)).join('')}</select></label>` : ''}
          <small id="tts-note" class="privacy-note" ${settings.tts ? '' : 'hidden'}>播报时，题目文字会发送给${ttsProvider}合成语音，录音录像不会发送。</small>`}
          ${
            settings.mode !== 'text'
              ? `<div class="asr-block">
                  <label class="tick"><input type="checkbox" id="transcribe" ${settings.asr ? 'checked' : ''} ${!capabilities.asr ? 'disabled' : ''}><span>本机语音转文字<small>${capabilities.asr ? '每说完一句自动识别，文字实时显示在本页' : '本机识别组件尚未安装，安装后可离线识别语音'}</small></span></label>
                  ${
                    !capabilities.asr
                      ? `<div class="asr-install-box"><p>安装一次即可使用本地 Whisper 识别。模型与录音都在本机处理，不依赖外部语音识别服务。</p>${btn('install-asr', asrInstallText && asrInstallText.includes('安装') ? '正在安装…' : '安装本机语音识别（约 200 MB）', 'soft', '', `id="install-asr-btn" ${asrInstallText && asrInstallText.includes('正在') ? 'disabled' : ''}`)}<small id="asr-install-state" role="status">${esc(asrInstallText || '也可以关闭本机转写，直接在下方输入文字练习。')}</small></div>`
                      : ''
                  }
                </div>
                ${settings.mode === 'video' ? `<div class="vision-settings"><label class="tick"><input type="checkbox" id="screening" ${settings.vision ? 'checked' : ''} ${!capabilities.vision ? 'disabled' : ''}><span>复盘时进行端侧姿态检查<small>${capabilities.vision ? '人脸 + 33 点人体姿态；提示持续低头、歪头、身体倾斜、手部遮脸或出画，不做情绪与自信度评分' : '首次使用需安装本机视觉组件；安装后画面无需上传'}</small></span></label>${!capabilities.vision ? `<div class="asr-install-box"><p>只在本机分析录像，约每秒抽取一帧。多人答辩不会直接判为异常。</p>${btn('install-vision', visionInstallText.includes('正在') ? '正在安装…' : '安装端侧姿态识别', 'soft', '', `id="install-vision-btn" ${visionInstallText.includes('正在') ? 'disabled' : ''}`)}<small id="vision-install-state" role="status">${esc(visionInstallText || '也可以暂不安装，不影响录制和语音问答。')}</small></div>` : ''}</div>` : ''}`
              : ''
          }
          <div class="consent">
            <small>${settings.mode === 'text' ? '本场仅保存文字、页码与时间。' : `采集${recordLabel()}、页码与时间，分片保存在当前浏览器及本机服务目录。`}${connection || analyst ? '所选外部模型会收到材料摘录、问答日志与相关转写，复测含上次对应回答和本版证据。不发送音视频文件。' : '本地评委与复盘不外发材料。'}</small>
            <label class="tick consent-tick"><input type="checkbox" id="consent"><span id="consent-label"></span></label>
          </div>
          <button id="begin-take" class="primary wide" data-op="begin" disabled>${icon('play')}${settings.mode === 'text' ? '开始文字练习' : '开始录制并进入汇报'}</button>
          <small id="ready-label" role="status"></small>
        </section>
      </div>
      <div class="lobby-mobile-bar"><small id="mobile-ready-label"></small><button type="button" class="primary" data-op="begin" id="begin-take-mobile" disabled>${icon('play')}${settings.mode === 'text' ? '开始文字练习' : '开始录制'}</button></div>
    </div>`)

    function members() {
      $('members').innerHTML =
        settings.people === 1
          ? ''
          : `<details class="member-details"><summary>成员姓名与分工（可选）</summary>
       ${Array.from({ length: settings.people }, (_, i) => `<input aria-label="成员 ${i + 1}" data-member="${i}" placeholder="成员 ${i + 1} · 姓名或角色" maxlength="24" value="${esc(settings.names[i] || '')}">`).join('')}</details>`
      $('members')
        .querySelectorAll('[data-member]')
        .forEach((el) => (el.oninput = () => (settings.names[+el.dataset.member] = el.value.trim())))
    }
    members()
    const consentLabel = () => {
      if ($('consent-label'))
        $('consent-label').textContent =
          (settings.people > 1 ? '全体成员已知情并同意' : '我已知情并同意') +
          (settings.mode === 'text' ? '保存本场练习记录' : '本场音视频采集与上述处理')
    }
    consentLabel()
    $('people').onchange = (e) => {
      settings.people = Number(e.target.value)
      members()
      consentLabel()
      consentGiven = false
      $('consent').checked = false
      readiness()
    }
    $('capture-mode').onchange = (e) => {
      syncOptions()
      consentGiven = $('consent')?.checked ?? consentGiven
      deviceSeq++
      stopPreviewDevices()
      settings.mode = e.target.value
      settings.vision = settings.mode === 'video' && settings.vision
      drawPreview()
    }
    $('consent').onchange = (e) => {
      consentGiven = e.target.checked
      readiness()
    }
    $('transcribe')?.addEventListener('change', (e) => {
      settings.asr = e.target.checked
      readiness()
      drawPreviewBadge()
    })
    $('screening')?.addEventListener('change', (e) => {
      settings.vision = e.target.checked
    })
    $('read-q')?.addEventListener('change', (e) => {
      settings.tts = e.target.checked
      if ($('judge-voice')) $('judge-voice').disabled = !settings.tts
      if ($('tts-note')) $('tts-note').hidden = !settings.tts
    })
    for (const id of ['talk-limit', 'qa-limit']) $(id)?.addEventListener('input', readiness)
    if (stream?.active) showPreview()
    readiness()
  }

  function drawPreviewBadge() {
    const badge = document.querySelector('.settings-card .card-head .tag')
    if (badge) {
      badge.textContent = settings.mode === 'text' ? '文字模式' : settings.asr ? '语音转写开启' : '未开转写'
      badge.classList.toggle('emerald', settings.mode !== 'text' && settings.asr)
    }
  }

  function stopPreviewDevices() {
    mic?.close()
    mic = null
    if (stream) {
      stream.getTracks().forEach((t) => (t.onended = null))
      tracksOff(stream)
      stream = null
    }
  }

  function syncOptions() {
    settings.talk = Number(available('talk-limit') ?? settings.talk)
    settings.ask = Number(available('qa-limit') ?? settings.ask)
    if ($('transcribe')) settings.asr = $('transcribe').checked
    if ($('screening')) settings.vision = $('screening').checked
    if ($('read-q')) settings.tts = $('read-q').checked
    if ($('judge-voice')) settings.voice = $('judge-voice').value
    settings.asr = !!(settings.asr && capabilities.asr)
  }

  function readiness() {
    if (!$('begin-take')) return
    const needs = settings.mode !== 'text' && !stream?.active
    const talk = available('talk-limit') ?? settings.talk
    const ask = available('qa-limit') ?? settings.ask
    const checked = !!$('consent')?.checked
    consentGiven = checked
    if ($('session-summary'))
      $('session-summary').textContent =
        target?.mode === 'answer'
          ? `单题重答 · 问答 ${ask} 分钟`
          : target?.mode === 'chapter'
            ? `章节重讲 · 汇报 ${talk} 分钟`
            : `汇报 ${talk} 分钟 + 问答 ${ask} 分钟 · ${settings.people === 1 ? '单人' : settings.people + ' 人同场'}`
    $('begin-take').disabled = lock || needs || !checked
    if ($('begin-take-mobile')) $('begin-take-mobile').disabled = lock || needs || !checked
    const note = needs
      ? '请先点击“检测设备”确认麦克风可用（也可切换为仅麦克风或文字练习）。'
      : !checked
        ? '勾选知情同意后即可开始。'
        : settings.mode === 'text'
          ? '准备就绪：开始后材料版本锁定，仅保存文字、页码与时间。'
          : '准备就绪：开始后材料版本锁定，录音与转写同步进行。'
    $('ready-label').textContent = note
    if ($('mobile-ready-label'))
      $('mobile-ready-label').textContent = needs ? '请先检测设备' : !checked ? '请勾选授权' : '设备已就绪'
  }

  function updatePreviewMeter(rms) {
    const el = $('level')
    if (!el) return
    el.style.width = Math.min(100, Math.round(rms * 650)) + '%'
    const label = $('level-label')
    if (label && phase === 'preview') label.textContent = rms >= 0.011 ? '声音正常' : '音量'
  }

  async function showPreview() {
    if (!stream?.active) return
    const liveVideo = settings.mode === 'video' && stream.getVideoTracks().some((t) => t.readyState === 'live')
    if (liveVideo) {
      $('preview-empty').hidden = true
      $('preview-feed').hidden = false
      if ($('preview-feed').srcObject !== stream) $('preview-feed').srcObject = stream
      $('device-state').textContent = '设备预览 · 未录制'
    } else {
      $('preview-feed').hidden = true
      $('preview-empty').hidden = false
      $('preview-empty').innerHTML = emptyPreviewMarkup(settings.mode)
      $('device-state').textContent = '麦克风预览 · 未录制'
    }
    if ($('test-device')) $('test-device').innerHTML = icon('mic') + '重新检测'
    if ($('device-info')) $('device-info').textContent = testLabel()
    const check = deviceSeq
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
    if (phase !== 'preview' || check !== deviceSeq || !$('device-pickers') || !stream) return
    $('device-pickers').innerHTML = ['audioinput', ...(settings.mode === 'video' ? ['videoinput'] : [])]
      .map((kind) => {
        const list = devices.filter((x) => x.kind === kind && x.deviceId)
        if (!list.length) return ''
        const currentId = stream
          .getTracks()
          .find((t) => t.kind === kind.replace('input', '') && t.readyState === 'live')
          ?.getSettings().deviceId
        return `<label>${kind === 'audioinput' ? '麦克风' : '摄像头'}<select id="${kind}">${list.map((d, i) => opt(d.deviceId, d.label || '设备 ' + (i + 1), currentId)).join('')}</select></label>`
      })
      .join('')
    $('device-pickers')
      .querySelectorAll('select')
      .forEach((el) => (el.onchange = requestDevice))
  }

  function handlePreviewAudioEnded(incoming) {
    if (stream !== incoming || phase !== 'preview') return
    stopPreviewDevices()
    $('preview-feed').hidden = true
    $('preview-empty').hidden = false
    $('preview-empty').innerHTML = emptyPreviewMarkup(settings.mode)
    $('device-state').textContent = '麦克风已断开'
    $('device-info').textContent = '麦克风连接已中断，请检查设备连接后重新检测。'
    readiness()
  }

  function handlePreviewVideoEnded(incoming) {
    if (stream !== incoming || phase !== 'preview') return
    const audioTracks = incoming.getAudioTracks().filter((t) => t.readyState === 'live')
    if (!audioTracks.length) return handlePreviewAudioEnded(incoming)
    stream = new MediaStream(audioTracks)
    settings.mode = 'audio'
    if ($('capture-mode')) $('capture-mode').value = 'audio'
    if ($('preview-feed')) $('preview-feed').hidden = true
    if ($('preview-empty')) {
      $('preview-empty').hidden = false
      $('preview-empty').innerHTML = `${icon('mic')}<h3>麦克风预览中</h3><p>摄像头画面已中断，麦克风仍然正常</p>`
    }
    if ($('device-state')) $('device-state').textContent = '仅麦克风预览 · 未录制'
    if ($('device-info'))
      $('device-info').textContent =
        '摄像头信号中断，已保留正常工作的麦克风并切换为仅麦克风采集。可以直接开始，或点“重新检测”恢复画面。'
    drawPreviewBadge()
    readiness()
  }

  async function requestDevice() {
    syncOptions()
    consentGiven = $('consent')?.checked ?? consentGiven
    const ticket = ++deviceSeq
    const audio = available('audioinput')
    const video = available('videoinput')
    const mode = settings.mode
    stopPreviewDevices()
    readiness()
    if ($('device-info')) $('device-info').textContent = '正在请求设备权限…'
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      if ($('device-info')) $('device-info').textContent = mediaErrorMessage(new Error(''), mode)
      if ($('device-state')) $('device-state').textContent = '需要 HTTPS'
      return
    }
    let preCtx = null
    try {
      preCtx = createAudioContext()
      await preCtx.resume().catch(() => {})
      let incoming
      const preferredAudio = audioConstraints(audio)
      try {
        incoming = await getUserMediaSafe(
          {
            video:
              mode === 'video'
                ? {
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                    ...(video ? { deviceId: { exact: video } } : {}),
                  }
                : false,
            audio: preferredAudio,
          },
          12000,
        )
      } catch (firstErr) {
        if (ticket !== deviceSeq || phase !== 'preview') {
          preCtx.close().catch(() => {})
          return
        }
        if (
          mode === 'video' &&
          ['OverconstrainedError', 'NotFoundError', 'DevicesNotFoundError', 'NotReadableError', 'TrackStartError'].includes(
            firstErr?.name,
          )
        ) {
          try {
            incoming = await getUserMediaSafe({ video: false, audio: audioConstraints('') }, 10000)
            settings.mode = 'audio'
            settings.vision = false
            drawPreview()
          } catch {
            throw firstErr
          }
        } else throw firstErr
      }
      if (ticket !== deviceSeq || phase !== 'preview') {
        tracksOff(incoming)
        preCtx.close().catch(() => {})
        return
      }
      const monitor = new Microphone(incoming, (rms) => updatePreviewMeter(rms), preCtx)
      try {
        await monitor.activate()
      } catch (e) {
        monitor.close()
        tracksOff(incoming)
        throw e
      }
      if (ticket !== deviceSeq || phase !== 'preview') {
        monitor.close()
        tracksOff(incoming)
        return
      }
      stream = incoming
      mic = monitor
      if (settings.mode === 'video' && !incoming.getVideoTracks().some((t) => t.readyState === 'live')) {
        settings.mode = 'audio'
        stream = new MediaStream(incoming.getAudioTracks())
        if ($('capture-mode')) $('capture-mode').value = 'audio'
      }
      incoming.getTracks().forEach((t) => {
        t.onended = () => {
          if (t.kind === 'audio') handlePreviewAudioEnded(stream === incoming ? incoming : stream)
          else if (stream === incoming) handlePreviewVideoEnded(incoming)
        }
      })
      await showPreview()
    } catch (err) {
      if (ticket !== deviceSeq || phase !== 'preview') {
        preCtx?.close().catch(() => {})
        return
      }
      stopPreviewDevices()
      if ($('device-info')) $('device-info').textContent = mediaErrorMessage(err, mode)
      if ($('device-state')) $('device-state').textContent = '检测失败'
      if ($('preview-feed')) $('preview-feed').hidden = true
      if ($('preview-empty')) {
        $('preview-empty').hidden = false
        $('preview-empty').innerHTML = emptyPreviewMarkup(settings.mode)
      }
      $('device-pickers')?.replaceChildren()
    } finally {
      if (ticket === deviceSeq) readiness()
    }
  }

  async function installAsr() {
    const button = $('install-asr-btn')
    if (button) button.disabled = true
    asrInstallText = '正在启动安装…'
    if ($('asr-install-state')) $('asr-install-state').textContent = asrInstallText
    try {
      const res = await fetch('/asr/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error || '无法启动安装')
      const poll = async () => {
        if (phase !== 'preview') return
        try {
          const st = await (await fetch('/asr/status')).json()
          asrInstallText = st.error || st.stage || (st.ready ? '本机语音识别已就绪' : '')
          if ($('asr-install-state')) $('asr-install-state').textContent = asrInstallText
          if (st.ready) {
            capabilities.asr = true
            settings.asr = true
            if ($('transcribe')) {
              $('transcribe').disabled = false
              $('transcribe').checked = true
            }
            syncOptions()
            drawPreview()
            toast('本机语音识别已就绪，已自动开启语音转文字。')
            return
          }
          if (st.error) {
            if (button) button.disabled = false
            return
          }
          asrInstallTimer = setTimeout(poll, 2000)
        } catch {
          asrInstallTimer = setTimeout(poll, 4000)
        }
      }
      asrInstallTimer = setTimeout(poll, 1200)
    } catch (err) {
      asrInstallText = reason(err)
      if ($('asr-install-state')) $('asr-install-state').textContent = asrInstallText
      if (button) button.disabled = false
    }
  }

  async function installVision() {
    const button = $('install-vision-btn')
    if (button) button.disabled = true
    visionInstallText = '正在启动安装…'
    if ($('vision-install-state')) $('vision-install-state').textContent = visionInstallText
    try {
      const res = await fetch('/vision/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      const data = await res.json()
      if (!res.ok) throw Error(data.error || '无法启动安装')
      const poll = async () => {
        if (phase !== 'preview') return
        try {
          const st = await (await fetch('/vision/status')).json()
          visionInstallText = st.error || st.stage || (st.ready ? '端侧姿态识别已就绪' : '')
          if ($('vision-install-state')) $('vision-install-state').textContent = visionInstallText
          if (st.ready) {
            capabilities.vision = true
            settings.vision = true
            drawPreview()
            toast('端侧姿态识别已就绪，复盘时将在本机分析画面。')
            return
          }
          if (st.error) {
            if (button) button.disabled = false
            return
          }
          visionInstallTimer = setTimeout(poll, 2000)
        } catch {
          visionInstallTimer = setTimeout(poll, 4000)
        }
      }
      visionInstallTimer = setTimeout(poll, 1200)
    } catch (err) {
      visionInstallText = reason(err)
      if ($('vision-install-state')) $('vision-install-state').textContent = visionInstallText
      if (button) button.disabled = false
    }
  }

  const stamp = () => (recorder ? recorder.now() : 0)
  function persist() {
    return put('sessions', s)
  }
  function markPage() {
    s.pages.push({ at: stamp(), page: pg })
  }
  function newTalk() {
    current = {
      id: uid(),
      kind: 'talk',
      title: deck.pages[pg].title,
      page: pg,
      from: stamp(),
      to: stamp(),
      text: '',
      asrGen: 0,
    }
    s.segments.push(current)
  }

  function readTyped() {
    const text = ($('manual-answer')?.value || '').trim()
    if (text && current) {
      s.cues.push({
        segment: current.id,
        text,
        at: current.answerAt ?? current.from,
        to: stamp(),
        who: speakerAt(s, stamp()),
        source: 'typed',
      })
      current.text = segmentText(s, current.id)
      $('manual-answer').value = ''
      const status = $('typing-state')
      if (status) status.textContent = '正在保存…'
      persist()
        .then(() => {
          if (status?.isConnected) status.textContent = '已自动保存'
        })
        .catch(problem)
    }
  }

  function controls() {
    return `<div class="pager">${ib('prev', '上一页', 'left', '', pg === 0 ? 'disabled' : '')}
      <label class="goto"><select id="page-select" aria-label="跳到第几页">${deck.pages.map((p, i) => opt(i, '第 ' + (i + 1) + ' 页', pg)).join('')}</select><span>/ ${deck.pages.length}</span></label>
      ${ib('next', '下一页', 'right', '', pg >= deck.pages.length - 1 ? 'disabled' : '')}</div>`
  }
  function bindPages() {
    if ($('page-select')) $('page-select').onchange = (e) => navigate(+e.target.value - pg)
  }
  function navigate(delta) {
    if (
      ending ||
      phase === 'interrupted' ||
      !['talk', 'preview', 'answer', 'asking', 'ready-to-end'].includes(phase)
    )
      return
    const n = Math.min(deck.pages.length - 1, Math.max(0, pg + delta))
    if (pg === n) return
    if (phase === 'preview') {
      pg = n
      const previewEl = document.querySelector('.mini-deck')
      previewEl.querySelector('.mini-thumb').innerHTML = slide(deck, pg, 'mini')
      previewEl.querySelector('.mini-meta small').textContent =
        '第 ' + (pg + 1) + ' / ' + deck.pages.length + ' 页 · ' + (deck.render === 'text' ? '文字版' : '原页预览')
      return
    }
    if (phase === 'talk') {
      readTyped()
      current.to = stamp()
    }
    pg = n
    markPage()
    if (phase === 'talk') newTalk()
    if ($('material-area')) $('material-area').innerHTML = slide(deck, pg)
    if ($('pager-wrap')) {
      $('pager-wrap').innerHTML = controls()
      bindPages()
    }
    persist().catch(problem)
  }

  function problem(why) {
    if (ending || !s || phase === 'interrupted' || phase === 'preview') return
    stopTtsPlayback()
    request++
    voiceTicket++
    readTyped()
    phase = 'interrupted'
    s.partial = true
    s.interrupted = true
    s.duration = stamp()
    s.gaps.push({ from: s.duration, reason: typeof why === 'string' ? why : '记录异常' })
    if (current) current.to = s.duration
    recorder?.stop().then(persist).catch(() => {})
    closeModal()
    drawLive()
  }

  function updateMicStatus() {
    if (!s || settings.mode === 'text') return
    const pill = $('mic-pill')
    const label = $('mic-state-text')
    if (!label) return
    const suspended = mic?.context?.state === 'suspended'
    pill?.classList.toggle('suspended', suspended)
    if (suspended) {
      label.textContent = '音频引擎已暂停 · 点此恢复'
      return
    }
    label.classList.remove('mic-warn')
    label.style.color = ''
    if (phase !== 'talk' && phase !== 'answer') return
    const quietMs = stamp() - lastVoiceAt
    const isWarn =
      settings.mode !== 'text' &&
      quietMs >= 3500 &&
      (current?.to - current?.from || 0) >= 3500
    label.classList.toggle('mic-warn', isWarn)
    label.style.color = isWarn ? '#b42318' : ''
    if (isWarn)
      label.textContent = '3 秒未收到麦克风声音，请靠近麦克风、检查系统输入设备，或点下方直接输入文字。'
    else if (quietMs < 700) label.textContent = '正在接收你的声音…'
    else if (!settings.asr) label.textContent = '麦克风输入中（语音转写已关闭）'
    else label.textContent = phase === 'answer' ? '正在聆听你的回答' : '正在聆听汇报内容'
  }

  function renderVoiceText() {
    if (!s || !current) return
    const text = current.text || segmentText(s, current.id)
    const box = $('live-transcript-text')
    if (box) {
      box.textContent = text || '请开始说话，识别出的文字会实时出现在这里…'
      box.classList.toggle('placeholder', !text)
    }
    const count = $('asr-count')
    if (count) count.textContent = text ? `${text.replace(/\s/g, '').length} 字` : ''
    const state = $('live-asr-state')
    if (state) {
      state.textContent =
        asrQueued > asrFinished
          ? '正在识别新语句…'
          : failedJobs.length
            ? '部分语句待提交时重试'
            : settings.asr
              ? '本机实时转写已开启'
              : '手动记录模式'
    }
    updateMicStatus()
  }

  function remainingTime(now) {
    const budget = s.qaAt == null ? settings.talk : settings.ask
    return budget * 60000 - (now - (s.qaAt ?? 0))
  }
  function timer() {
    if (!s || !$('time-left')) return
    const now = phase === 'interrupted' ? s.duration : stamp()
    const left = remainingTime(now)
    $('time-left').textContent = (left < 0 ? '+' : '') + mmss(Math.abs(left))
    $('time-left').classList.toggle('late', left < 0)
    if ($('elapsed')) $('elapsed').textContent = clock(now)
    if ($('answer-elapsed'))
      $('answer-elapsed').textContent =
        phase === 'answer' && current?.answerAt != null
          ? (settings.mode === 'text' ? '文字作答 ' : '本题作答 ') + clock(now - current.answerAt)
          : ''
    if (s.qaAt != null && left <= 0 && $('time-note'))
      $('time-note').textContent = '问答时间已到，本题可继续答完'
    updateMicStatus()
  }

  function voicePanelMarkup() {
    if (settings.mode === 'text')
      return `<section class="voice-panel voice-text" aria-label="文字输入状态">
        <div class="voice-head"><span class="mic-pill"><span class="mic-dot"></span><span>${phase === 'answer' ? '文字作答中' : '文字汇报中'}</span></span>
        <div class="voice-meta"><span>翻页或提交时自动保存</span></div></div>
      </section>`
    return `<section class="voice-panel ${settings.asr ? '' : 'voice-off'}" id="voice-panel" aria-label="麦克风与实时转写">
      <div class="voice-head">
        <button type="button" class="mic-pill" id="mic-pill" data-op="resume-mic" title="音频异常暂停时点此恢复">
          <span class="mic-dot"></span><span id="mic-state-text">正在聆听</span>
        </button>
        <div class="voice-meta"><span id="live-asr-state">${settings.asr ? '本机实时转写已开启' : '语音转写已关闭'}</span>${settings.asr ? '<small id="asr-count"></small>' : ''}</div>
      </div>
      <div class="level-bar live-meter"><span id="live-level"></span></div>
      ${settings.asr ? `<div class="live-transcript" id="live-transcript"><small>实时转写</small><p id="live-transcript-text" aria-live="polite"></p></div>` : ''}
    </section>`
  }

  function pushRemoteState(token) {
    const speakerNames = namesFor(settings)
    const currentSpeakerName = s.speakers.at(-1)?.who || speakerNames[0] || ''
    const left = remainingTime(phase === 'interrupted' ? s.duration : stamp())
    const outline = ver.outline?.[pg] ?? deck.pages[pg]?.title ?? ''
    return fetch('/remote/state', {
      signal: timeoutSignal(5000),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        state: {
          title: project.title,
          page: pg + 1,
          total: deck.pages.length,
          outline,
          speaker: currentSpeakerName,
          speakers: speakerNames,
          phase,
          remaining_sec: Math.sign(left) * Math.ceil(Math.abs(left) / 1000),
          demo_active: Boolean(s?.demos?.at(-1) && !s.demos.at(-1).to),
        },
      }),
    })
  }
  function startRemotePolling() {
    const token = remoteToken
    const poll = async () => {
      if (token !== remoteToken) return
      try {
        const r = await fetch(`/remote/poll?token=${encodeURIComponent(token)}&after=${remoteSeq}`, {
          signal: timeoutSignal(5000),
        })
        if (token !== remoteToken) return
        if (r.status === 403) {
          stopRemote()
          if (!ending) {
            drawLive()
            toast('手机遥控已过期，请重新配对。')
          }
          return
        }
        if (!r.ok) return
        const data = await r.json()
        for (const command of data.commands) {
          if (token !== remoteToken || ending) return
          if (command.seq <= remoteSeq) continue
          remoteSeq = command.seq
          const type = command.action
          if (type === 'prev') navigate(-1)
          if (type === 'next') navigate(1)
          if (type === 'demo_toggle' && phase === 'talk') {
            const marked = Boolean(s.demos.at(-1) && !s.demos.at(-1).to)
            if (!command.value || (command.value === 'start') !== marked) $('demo-mark')?.click()
          }
          if (type === 'speaker') {
            const select = $('speaker')
            const value = command.who ?? command.speaker ?? command.value
            if (select && value != null) {
              const option = [...select.options].find(
                (x) => x.value === String(value) || x.textContent === String(value),
              )
              if (option) {
                select.value = option.value
                select.dispatchEvent(new Event('change', { bubbles: true }))
              }
            }
          }
          if (type === 'end_talk' && phase === 'talk') await endTurn(false)
        }
        if (token === remoteToken) await pushRemoteState(token)
      } catch {
        // A temporary network failure should not interrupt the rehearsal.
      } finally {
        if (token === remoteToken) remotePollTimer = setTimeout(poll, 600)
      }
    }
    poll()
  }

  function drawLive() {
    const draft = $('manual-answer')?.value
    const talking = phase === 'talk'
    const broken = phase === 'interrupted'
    const qa = s.qaAt != null
    const answering = phase === 'answer'
    const qVisible = phase === 'asking' || answering
    const asking = phase === 'asking'
    const loading = phase === 'preparing'
    const title =
      {
        talk: '项目汇报',
        preparing: '正在整理',
        asking: '评委提问',
        answer: '回答问题',
        'ready-to-end': '问答结束',
        interrupted: '录制中断',
        error: '等待重试',
      }[phase] || ''
    const mainCount = s.segments.filter((x) => x.kind === 'qa' && !x.parent).length
    const label = current?.depth
      ? '第 ' + mainCount + ' 题 · 追问 ' + current.depth
      : '第 ' + mainCount + ' 题'
    const options = namesFor(settings)
    const liveVideoTracks = !!stream && stream.getVideoTracks().some((t) => t.readyState === 'live')
    const video = !!stream && settings.mode === 'video' && !broken && !cameraLost && liveVideoTracks
    const canType = talking || answering
    const entry = canType
        ? `<div class="manual-area" ${s.showInput || !settings.asr || settings.mode === 'text' ? '' : 'hidden'} id="typing">
            <textarea id="manual-answer" maxlength="12000" rows="2" aria-label="本段发言文字" placeholder="${talking ? '输入当前页讲述内容，翻页时自动保存' : settings.asr ? '补充语音未识别的要点，提交时一并计入' : '输入本轮回答，提交后进入下一题'}"></textarea>
            <div class="manual-foot"><small id="typing-hint">${settings.people > 1 ? '多人同场时请先在下方选择发言人' : talking ? 'Ctrl/⌘ + Enter 保存本段' : 'Ctrl/⌘ + Enter 提交回答'}</small><span class="line"><small id="typing-state" role="status">翻页或提交时自动保存</small>${settings.people > 1 ? btn('add-speech', '记录这段发言', 'soft') : ''}</span></div>
          </div>`
        : ''
    const badge = (text, cls = '') => `<span class="judge-tag ${cls}">${esc(text)}</span>`
    const judge = qVisible
      ? `<div class="judge-stage">
          <div class="judge-head"><div class="line wrap">${badge('Q' + mainCount + (current.depth ? ' · 追问 ' + current.depth : ''))}${current.item?.tag ? badge(current.item.tag) : ''}${badge(asking ? '正在播报' : settings.mode === 'text' ? '文字作答' : '请作答', 'state')}</div>
          ${ttsReady && voice ? `<select id="live-voice" aria-label="评委音色">${voices.map((v) => opt(v.id, v.label, settings.voice)).join('')}</select>` : ''}</div>
          ${ttsReady && voice ? `<div class="waveform-box compact-wave"><div class="waveform-meta"><span>评委语音</span><span id="tts-state">${esc(ttsStatus)}</span></div><canvas id="tts-wave" aria-hidden="true"></canvas></div>` : ''}
          <div class="question-copy"><small class="kicker">${label} · ${esc(current.by || '评委提问')} · 本机日志已开启</small><h1 id="question">${esc(current.q)}</h1><p>${settings.mode === 'text' ? '输入回答后点击“回答完毕”' : '说完后点击“回答完毕”'}；可翻页查看材料辅助作答。</p></div>
          ${voicePanelMarkup()}
          <div class="judge-foot"><div class="line wrap">${ttsReady && voice ? btn('reread', icon('sound') + '重播提问', 'soft', '', 'id="reread"') : ''}${asking ? btn('listen-answer', icon('mic') + '直接作答', 'primary', '', 'id="listen-answer"') : ''}${answering && settings.asr && settings.mode !== 'text' ? btn('typing', s.showInput ? '收起文字' : '补充文字', 'soft', '', 'id="typing-toggle"') : ''}${answering && settings.asr ? btn('clear-answer', '重说本题', 'soft subtle', '', 'id="clear-answer"') : ''}</div><small id="answer-elapsed"></small></div>
        </div>`
      : `<div class="judge-stage procedural-card"><div class="procedural">${loading ? '<div class="loading-ring"></div>' : ''}
          <h2>${esc(phase === 'preparing' ? lastError || '正在处理' : lastError || title)}</h2>
          <p>${broken ? '已保存的片段不会丢失，确认结束后可在复盘中查看。' : phase === 'ready-to-end' ? '本场仍在计时，确认结束后开始生成复盘。' : phase === 'error' ? (retryKind === 'transcribe' ? '已识别出的文字都已保留。可重试未完成的片段；跳过只跳过本次失败音频，后续回答仍会继续语音识别。' : '暂时取不到评委的下一问。可以重试，或改用本地规则继续本场。') : '正在处理本段发言。'}</p>
          <div class="line wrap procedural-actions">${phase === 'error' ? btn('retry-live', '重试', 'primary') + (retryKind === 'transcribe' ? btn('skip-transcribe', '跳过本次继续', 'soft') : connection ? btn('local-live', '改用本地规则继续', 'soft') : '') : ''}${broken || phase === 'ready-to-end' ? btn('end-defense', '确认结束答辩', 'primary') : ''}</div>
        </div></div>`

    set(`<div class="onair onair-light">
      <header class="live-top">
        <div class="line live-left wrap">
          <span class="record-state ${broken ? 'stopped' : isRecording(s) ? 'recording' : ''}">${broken ? '已中断' : isRecording(s) ? (settings.mode === 'audio' ? '正在录音' : '正在录制') : '文字练习'}<span id="elapsed"></span></span>
          <span class="live-meta">${info()}</span>
        </div>
        <div class="live-clock"><span>${title}</span><strong id="time-left"></strong><small id="time-note">${qa ? '问答剩余时间' : '汇报剩余时间'}</small></div>
        <div class="line live-right">${btn('remote-pair', icon('phone') + (remoteToken ? '遥控已开启' : '手机遥控'), 'soft')}${ib('mobile-link', '手机连接说明', 'phone')}${ib('fullscreen', '全屏切换', 'crop')}${btn('end-defense', '结束答辩', 'glass danger', '', 'id="end-defense"')}</div>
      </header>
      <div class="video-note" id="video-note" ${cameraLost ? '' : 'hidden'}>摄像头画面中断，麦克风与录音仍在继续，不影响语音问答。</div>
      <div class="scene ${talking ? 'scene-talk' : 'scene-qa'} ${!talking && s.zoom ? 'magnified' : ''}">
        ${talking ? '' : judge}
        <div class="stage-material">
          ${talking ? '' : `<div class="stage-head"><small>主讲材料 · 可翻页举证</small><span class="line">${btn('magnify', icon('crop') + (s.zoom ? '还原材料' : '放大材料'), 'soft')}</span></div>`}
          <div id="material-area">${slide(deck, pg)}</div>
          <div class="stage-foot">${video ? `<video id="self" muted autoplay playsinline ${s.hideSelf ? 'hidden' : ''}></video>` : ''}<div id="pager-wrap">${controls()}</div></div>
          ${talking ? `<div class="talk-live-strip">${voicePanelMarkup()}</div>` : ''}
        </div>
      </div>
      ${!talking ? `<div class="entry-wrap">${entry}</div>` : `<div class="entry-wrap talk-entry">${entry}</div>`}
      ${talking || answering ? `<footer class="live-bottom">
        <div class="line wrap live-tools-left">
          ${video ? btn('self', icon('eye') + (s.hideSelf ? '显示预览' : '隐藏预览'), 'soft', '', 'id="self-toggle"') : ''}
          ${options.length > 1 && canType ? `<label class="speaker-select"><span>发言人</span><select id="speaker" aria-label="发言人">${options.map((x, i) => opt(i, x, Math.max(0, options.indexOf(s.speakers.at(-1)?.who)))).join('')}</select></label>` : ''}
          ${talking && settings.asr && settings.mode !== 'text' ? btn('typing', s.showInput ? '收起文字' : '补充文字', 'soft', '', 'id="typing-toggle"') : ''}
          ${talking ? btn('demo-mark', s.demos.at(-1) && !s.demos.at(-1).to ? '结束演示标记' : '标记演示开始', 'soft', '', 'id="demo-mark"') : ''}
        </div>
        <div class="line wrap live-actions">
          ${talking ? btn(target?.mode === 'chapter' ? 'end-defense' : 'end-talk', target?.mode === 'chapter' ? '结束重讲' : icon('sound') + '结束汇报，进入问答', 'primary', '', 'id="end-talk"') : ''}
          ${answering ? btn('skip', '暂不回答', 'soft') + btn('reply', icon('ok') + '回答完毕', 'primary', '', 'id="reply"') : ''}
        </div>
      </footer>` : ''}
    </div>`)

    if (draft !== undefined && $('manual-answer')) {
      $('manual-answer').value = draft
      if (draft.trim() && $('typing-state')) $('typing-state').textContent = '有未保存输入'
    }
    if ($('self')) $('self').srcObject = stream
    bindPages()
    if ($('live-voice'))
      $('live-voice').onchange = async (e) => {
        settings.voice = e.target.value
        const latest = await get('projects', project.id)
        if (latest)
          await put('projects', { ...latest, preferences: { ...latest.preferences, voice: settings.voice } })
      }
    if ($('tts-wave')) drawWave(null)
    if ($('speaker'))
      $('speaker').onchange = (e) => {
        readTyped()
        s.speakers.push({ at: stamp(), who: options[+e.target.value] })
        persist().catch(problem)
      }
    if ($('manual-answer')) {
      $('manual-answer').oninput = (e) => {
        if ($('typing-state'))
          $('typing-state').textContent = e.target.value.trim() ? '有未保存输入' : '翻页或提交时自动保存'
      }
      $('manual-answer').onkeydown = (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
          e.preventDefault()
          if (answering) $('reply')?.click()
          else readTyped()
        }
      }
    }
    refreshLiveFlag()
    renderVoiceText()
    timer()
    if (answering && settings.mode === 'text' && draft === undefined)
      $('manual-answer')?.focus({ preventScroll: true })
  }

  function refreshLiveFlag() {
    const count =
      s?.segments?.reduce(
        (total, part) =>
          total + (part.asr?.length || part.transcript?.length || part.pieces?.length || (part.text ? 1 : 0)),
        0,
      ) || 0
    if ($('conn-flag'))
      $('conn-flag').textContent = `${navigator.onLine ? '本机保存' : '离线留存'} · 实时预转写 ${count} 条`
  }

  function startCapture(seg) {
    if (!recorder || settings.mode === 'text') return
    captureToken++
    captureTargetKind = seg?.kind || 'talk'
    captureTargetSegment = seg || current
    lastVoiceAt = stamp()
    recorder.beginAudio(captureToken)
  }

  function onLiveVideoEnded() {
    if (cameraLost || phase === 'preview' || !s || s.confirmed) return
    cameraLost = true
    s.deviceNotes = [...(s.deviceNotes || []), { at: stamp(), text: '摄像头画面中断，录音与问答继续' }]
    persist().catch(() => {})
    if ($('video-note')) $('video-note').hidden = false
    if ($('self')) $('self').hidden = true
    toast('摄像头画面中断，麦克风与语音转写仍在正常工作。', 5000)
  }

  function onMicLevel(rms) {
    const threshold = Math.max(0.008, (recorder?.vad?.noiseFloor || 0.005) * 2.0)
    if (rms >= threshold) lastVoiceAt = stamp()
    const bar = $('live-level')
    if (bar) bar.style.width = Math.min(100, Math.round(rms * 650)) + '%'
  }

  function jobPartsFor(seg) {
    const refs =
      captureTargetKind === 'talk'
        ? s.segments.filter((x) => x.kind === 'talk')
        : captureTargetSegment
          ? [captureTargetSegment]
          : []
    return refs.map((ref) => ({
      ref,
      id: ref.id,
      from: ref.from,
      to: Math.max(ref.to || 0, seg.to),
      gen: ref.asrGen || 0,
    }))
  }

  function jobStillValid(job) {
    if (invalidTokens.has(job.segment.token)) return false
    return job.parts.some((p) => (p.ref.asrGen || 0) === p.gen)
  }

  async function runAsrJob(job) {
    if (!jobStillValid(job)) return true
    try {
      await recorder.ensureServer()
      const result = await studio(s, 'transcribe', job.segment.data, null, timeoutSignal(120000))
      if (jobStillValid(job)) {
        const validParts = job.parts.filter((p) => (p.ref.asrGen || 0) === p.gen)
        const cues = alignTranscript(s, validParts, result.segments || [], job.segment.from)
        s.cues.push(...cues)
        s.cues.sort((a, b) => a.at - b.at)
        for (const part of new Set(validParts.map((p) => p.ref))) {
          part.text = segmentText(s, part.id)
          if (part === current) part.to = Math.max(part.to, Math.min(job.segment.to, stamp()))
        }
        lastAsrError = ''
        await persist().catch(() => {})
      }
      return true
    } catch (err) {
      if (!jobStillValid(job)) return true
      lastAsrError = reason(err, '本机转写暂时未完成')
      return false
    }
  }

  function onAudioSegment(seg) {
    if (!settings.asr || settings.mode === 'text' || s.settings.mode === 'text') return
    const parts = jobPartsFor(seg)
    if (!parts.length) return
    const job = { segment: seg, parts, refs: parts.map((p) => p.ref) }
    asrQueued++
    asrTail = asrTail
      .then(async () => {
        const ok = await runAsrJob(job)
        if (!ok && jobStillValid(job)) failedJobs.push(job)
      })
      .catch(() => {})
      .finally(() => {
        asrFinished++
        renderVoiceText()
      })
    renderVoiceText()
  }

  async function flushAsr(rounds = 2) {
    await asrTail.catch(() => {})
    for (let round = 0; round < rounds && failedJobs.length; round++) {
      const retry = failedJobs.splice(0)
      for (const job of retry) {
        if (!jobStillValid(job)) continue
        const ok = await runAsrJob(job)
        if (!ok && jobStillValid(job)) failedJobs.push(job)
      }
      renderVoiceText()
    }
    for (const part of s.segments) part.text = segmentText(s, part.id)
    return failedJobs.length === 0
  }

  async function begin() {
    if (lock || phase !== 'preview' || !$('consent')?.checked) return
    unlockPlayback()
    syncOptions()
    if ([settings.talk, settings.ask].some((x) => !Number.isInteger(x) || x < 1 || x > 30))
      throw Error('时长须为 1 到 30 的整数。')
    if (settings.mode !== 'text' && !stream?.active) throw Error('请先完成设备检测。')
    releasePreview()
    lock = true
    readiness()
    settings.asr = settings.mode !== 'text' && !!(settings.asr && capabilities.asr)
    s = {
      id: uid(),
      pid: project.id,
      version: ver.id,
      versionNumber: ver.number,
      deck: deck.id,
      created: Date.now(),
      settings: structuredClone(settings),
      target: target || null,
      first: first || null,
      weak,
      covered,
      hideSelf: false,
      showInput: settings.mode === 'text' || !settings.asr,
      confirmed: false,
      count: 0,
      partial: false,
      consent: Date.now(),
      synced: false,
      segments: [],
      pages: [],
      voice: [],
      gaps: [],
      cues: [],
      speakers: [],
      demos: [],
      replays: [],
      flags: {},
      qaAt: null,
      revision: 0,
      judge: modelLabel(connection),
      analyst: modelLabel(analyst),
      journal: [],
      audit: ver.audit ? audit(ver.audit.csv, ver.audit.target, ver.audit.direction) : null,
    }
    voice = settings.tts
    recorder = new Recorder(s, settings.mode === 'text' ? null : stream, mic, problem)
    recorder.onSegment = onAudioSegment
    recorder.onLevel = onMicLevel
    recorder.onVideoEnded = onLiveVideoEnded
    try {
      await put('sessions', s)
      await recorder.start()
      logStep(s, 0, '开始演练', { model: s.judge, reason: '会后分析师 · ' + s.analyst })
      s.speakers.push({ at: 0, who: namesFor(settings)[0] })
      s.pages.push({ at: 0, page: pg })
      phase = 'talk'
      project.preferences = { ...structuredClone(settings), mode: settings.mode === 'text' ? 'video' : settings.mode }
      const latest = await get('projects', project.id)
      if (latest) await put('projects', { ...latest, preferences: project.preferences })
      interval = setInterval(timer, 250)
      if (target?.mode === 'answer') {
        s.qaAt = stamp()
        await pose({ item: target.item, q: target.question, reason: '沿用同一考察目标复练。' })
      } else {
        newTalk()
        current.from = 0
        startCapture(current)
        drawLive()
      }
      await persist()
    } catch (err) {
      if (s.started) {
        problem(err.message)
        return
      }
      await recorder.stop().catch(() => {})
      const { eraseTake } = await import('./library.mjs')
      await eraseTake(s).catch(() => {})
      const message = err.message || '录制启动失败，请重新检测设备。'
      if ($('device-info')) $('device-info').textContent = message
      toast(message, 6000)
    } finally {
      lock = false
      if (phase === 'preview') readiness()
    }
  }

  function transition(text) {
    phase = 'preparing'
    lastError = text
    drawLive()
  }

  function needRetry(err, action, kind = 'judge', skip = null) {
    if (ending || phase === 'interrupted') return
    responding = false
    retryAction = action
    retryKind = kind
    skipAction = skip
    phase = 'error'
    lastError = reason(err, '') || (kind === 'transcribe' ? '本段转写没有完成。' : '暂时无法连接评委。')
    drawLive()
  }

  function completeQA() {
    phase = 'ready-to-end'
    lastError = '本场问题已问完'
    drawLive()
  }

  const timedOut = () => s.qaAt != null && stamp() - s.qaAt >= settings.ask * 60000

  async function decide() {
    const id = ++request
    if (ending || phase === 'interrupted') return
    const last = s.segments.filter((c) => c.kind === 'qa').at(-1)
    const local = proposeQuestion(bank, s, stamp())
    let next = local
    const canProbe = last && !last.skipped && last.text && last.depth < 2 && last.judgment?.status === 'resolved'
    if (!timedOut() && connection && (local || canProbe)) {
      const model = modelLabel(connection)
      const started = stamp()
      const proposed = local?.parent ? 'follow' : local ? 'new' : 'finish'
      const sources = judgeSources(bank, local, last)
      transition(last ? '评委正在核对上一轮证据' : '评委正在核对汇报与材料')
      logStep(s, started, '请求评委', { model, segment: last?.id, proposed, source: local?.item.id, question: local?.q })
      await persist().catch(problem)
      try {
        const deadline = Math.min(connection.kind === 'codex' ? 30000 : 15000, remainingTime(stamp()))
        const signal = timeoutSignal(Math.max(1, deadline))
        await recorder.ensureServer(signal)
        if (id !== request || ending || phase === 'interrupted') return
        const result = await studio(s, 'judge', {
          material: modelMaterial(docs, pg), connection, contest: project.contest,
          version: ver.number, focus: target?.goal || local?.item.tag,
          context: recentTurns(s), journal: modelJournal(s), evidence: sources,
          retest: retestContext(s, baseline),
          next: { action: proposed, source: local?.item.id, q: local?.q },
          remainingSeconds: Math.ceil(remainingTime(stamp()) / 1000),
        }, null, signal)
        if (id !== request || ending) return
        if (!['new', 'follow', 'finish'].includes(result?.action)) throw Error('无效评委响应')
        judgeFailures = 0
        const assessment = assessTurn(result, last)
        if (assessment) {
          last.assessment = assessment
          const decision = reconcileTurn(last, assessment)
          if (decision.judgment !== last.judgment) {
            last.judgment = decision.judgment
            next = proposeQuestion(bank, s, stamp())
          }
          logStep(s, stamp(), '评委核对', { model, segment: last.id, ...assessment })
          logStep(s, stamp(), '合并判断', { segment: last.id, status: last.judgment.status, reason: decision.reason })
        }
        const anchored = validSource(result, sources, last)
        if (anchored) next = acceptJudge(result, next, bank, s)
        logStep(s, stamp(), next?.generated ? '采用云端问题' : next ? '保留本地问题' : '结束出题', {
          model, segment: last?.id, proposed: result.action, chosen: next ? (next.parent ? 'follow' : 'new') : 'finish',
          source: next?.item.id, anchor: anchored ? result.anchor : '', ms: stamp() - started,
          question: anchored && !next?.generated ? result.q : '',
          reason: next?.generated ? result.gap : !anchored && result.action !== 'finish'
            ? '来源、原话或百分比未通过核对' : '按本地题序、复测目标和追问上限执行',
        })
      } catch (err) {
        if (id !== request || ending) return
        judgeFailures++
        const reason = err?.name === 'TimeoutError' ? '评委响应超时' : '模型调用失败或返回格式无效'
        logStep(s, stamp(), '本地接管', { model, segment: last?.id, chosen: proposed, ms: stamp() - started, reason })
        if (judgeFailures >= 2) connection = null
        toast(reason + (connection ? '，本轮使用本地规则。' : '，本场后续改用本地规则。'))
        next = local
      }
    }
    if (id !== request || ending || phase === 'interrupted') return
    if (!next || timedOut()) {
      logStep(s, stamp(), '问答结束', { reason: timedOut() ? '问答时间已到' : '当前没有待问问题' })
      await persist().catch(problem)
      if (id === request && !ending) completeQA()
      return
    }
    await pose(next)
  }

  async function pose(next) {
    lastError = ''
    s.zoom = false
    const parent = next.parent ? current : null
    const id = uid()
    current = {
      id,
      kind: 'qa',
      main: parent?.main || id,
      parent: parent?.id || null,
      depth: parent ? parent.depth + 1 : 0,
      page: pg,
      q: next.q,
      title: next.q,
      item: next.item,
      reason: next.reason,
      probe: next.probe,
      by: next.generated ? modelLabel(connection) : next.item?.origin || '材料预测',
      from: stamp(),
      to: stamp(),
      text: '',
      asrGen: 0,
      emptyAttempts: 0,
    }
    s.segments.push(current)
    logStep(s, current.from, parent ? '追加追问' : '提出问题', {
      segment: id, source: next.item.id, question: current.q, reason: next.reason, model: current.by,
    })
    await persist().catch(problem)
    if (!ending && phase !== 'interrupted') speak()
  }

  function readyAnswer() {
    if (ending || phase === 'interrupted') return
    if (phase === 'answer' && recorder?.active) return
    voiceTicket++
    stopTtsPlayback()
    phase = 'answer'
    current.answerAt ??= stamp()
    startCapture(current)
    drawLive()
  }

  function envelope(bins, started) {
    const t = performance.now() - started
    for (let i = 0; i < bins.length; i++)
      bins[i] = 60 + 170 * Math.abs(Math.sin(t / 140 + i * 0.8)) * (0.6 + 0.4 * Math.sin(t / 650 + 1))
    return bins
  }

  async function playNeural(blob, ticket, live) {
    neural ??= {}
    let analyser = null
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      if (Ctx) {
        neural.ctx ??= new Ctx()
        await Promise.race([neural.ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 900))])
        if (!live()) return
        if (neural.ctx.state === 'running') {
          neural.audio ??= new Audio()
          if (!neural.analyser) {
            neural.analyser = neural.ctx.createAnalyser()
            neural.analyser.fftSize = 64
            neural.analyser.smoothingTimeConstant = 0.78
            neural.ctx.createMediaElementSource(neural.audio).connect(neural.analyser)
            neural.analyser.connect(neural.ctx.destination)
          }
          analyser = neural.analyser
        }
      }
    } catch {}
    const audio = analyser ? neural.audio : (neural.solo ??= new Audio())
    if (neural.url) URL.revokeObjectURL(neural.url)
    neural.url = URL.createObjectURL(blob)
    setTtsState('评委语音播报中')
    const bins = new Uint8Array(analyser ? analyser.frequencyBinCount : 32)
    const started = performance.now()
    audio.onended = audio.onerror = () => {
      if (live()) readyAnswer()
    }
    audio.src = neural.url
    try {
      await audio.play()
    } catch (err) {
      audio.onended = audio.onerror = null
      throw err
    }
    if (!live()) return
    const loop = () => {
      if (!live() || !tts) return
      if (analyser) analyser.getByteFrequencyData(bins)
      else envelope(bins, started)
      drawWave(bins)
      tts.raf = requestAnimationFrame(loop)
    }
    loop()
    tts.timer = setTimeout(
      () => live() && readyAnswer(),
      Math.min(90000, Math.max(20000, String(current.q || '').length * 420)),
    )
  }

  function speakLocal(ticket, live) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
      setTtsState('无可用语音播报，可直接作答')
      tts = { raf: 0, timer: setTimeout(() => live() && readyAnswer(), 3500) }
      return
    }
    setTtsState('浏览器语音播报中')
    tts = { raf: 0, timer: 0 }
    const u = new SpeechSynthesisUtterance(current.q)
    u.lang = 'zh-CN'
    u.rate = 1
    let finished = false
    let heardStart = false
    const finish = () => {
      if (finished || !live()) return
      finished = true
      clearTimeout(tts?.timer)
      cancelAnimationFrame(tts?.raf)
      window.speechSynthesis.cancel()
      readyAnswer()
    }
    u.onstart = () => {
      heardStart = true
    }
    u.onend = finish
    u.onerror = finish
    window.speechSynthesis.speak(u)
    const bins = new Uint8Array(32)
    const started = performance.now()
    const loop = () => {
      if (!live() || !tts) return
      drawWave(envelope(bins, started))
      tts.raf = requestAnimationFrame(loop)
    }
    loop()
    setTimeout(() => {
      if (!heardStart && live() && !window.speechSynthesis.speaking) finish()
    }, 1500)
    tts.timer = setTimeout(finish, Math.min(60000, Math.max(12000, current.q.length * 450)))
  }

  const prefetchedTts = new Set()
  function prefetchTts(text) {
    const value = String(text || '').trim()
    if (!settings.tts || !capabilities.tts || !value) return
    const key = `${settings.voice || 'yunyang'}\0${value.slice(0, 600)}`
    if (prefetchedTts.has(key)) return
    prefetchedTts.add(key)
    fetch('/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: value.slice(0, 600), voice: settings.voice || 'yunyang', rate: '-4%' }),
    }).catch(() => {})
  }

  async function speak() {
    prefetchTts(first?.q)
    const ticket = ++voiceTicket
    stopTtsPlayback()
    if (ending) return
    if (!voice) return readyAnswer()
    phase = 'asking'
    drawLive()
    const text = String(current.q || '').trim()
    const live = () => ticket === voiceTicket && !ending && phase === 'asking'
    if (ttsReady && text) {
      tts = { abort: new AbortController(), raf: 0, timer: 0 }
      setTtsState('正在合成语音…')
      try {
        const resp = await fetch('/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: text.slice(0, 600), voice: settings.voice || 'yunyang', rate: '-4%' }),
          signal: tts.abort.signal,
        })
        if (!resp.ok) throw Error('tts ' + resp.status)
        const blob = await resp.blob()
        if (!live()) return
        await playNeural(blob, ticket, live)
        return
      } catch {
        if (!live()) return
        stopTtsPlayback()
        setTtsState('在线合成不可用，切换浏览器语音')
      }
    }
    if (live()) speakLocal(ticket, live)
  }

  async function advanceAfterTurn(talk, skip, parts, id) {
    if (id !== request || ending) return
    const segment = parts.at(-1) || current
    for (const part of parts) if (part) part.text = segmentText(s, part.id)
    if (talk) {
      const added = makeComparison(s, bank, deck)
      if (added) bank.unshift(added)
      s.qaAt = stamp()
    } else if (segment) {
      segment.judgment = evaluateAnswer(segment, s.segments.slice(0, -1))
    }
    if (!talk && !skip && segment && !segment.text && settings.asr && settings.mode !== 'text') {
      segment.emptyAttempts = (segment.emptyAttempts || 0) + 1
      if (segment.emptyAttempts < 2) {
        delete segment.judgment
        phase = 'answer'
        s.showInput = true
        startCapture(segment)
        drawLive()
        toast('没有听清这段语音：可靠近麦克风再说一次、输入文字，或点击“暂不回答”。', 6000)
        return
      }
    }
    if (talk) logStep(s, s.qaAt, '进入问答', { segment: segment?.id, reason: '汇报已结束' })
    else logStep(s, segment.to, skip ? '跳过问题' : '提交回答', {
      segment: segment.id, status: segment.judgment.status, reason: segment.judgment.reason,
      action: segment.judgment.action, model: '本地规则',
    })
    await persist()
    await decide()
  }

  async function finishStoppedTurn(talk, skip, parts, id) {
    try {
      const clean = await flushAsr(2)
      if (id !== request || ending) return
      if (!clean) {
        const retryAgain = async () => {
          transition('正在重新识别未完成的语句')
          responding = true
          try {
            if (id !== request || ending) return
            if (await flushAsr(3)) {
              for (const p of parts) if (p) p.text = segmentText(s, p.id)
              await advanceAfterTurn(talk, skip, parts, id)
            } else {
              needRetry(
                Error(lastAsrError || '本机语音识别暂时未完成'),
                retryAgain,
                'transcribe',
                skipBatch,
              )
            }
          } finally {
            responding = false
          }
        }
        const skipBatch = async () => {
          s.asrIncomplete = true
          failedJobs = []
          s.showInput = true
          await advanceAfterTurn(talk, skip, parts, id)
        }
        needRetry(Error(lastAsrError || '本机语音识别暂时未完成'), retryAgain, 'transcribe', skipBatch)
        return
      }
      await advanceAfterTurn(talk, skip, parts, id)
    } finally {
      responding = false
    }
  }

  async function endTurn(skip = false) {
    if (responding || ending || !['talk', 'answer'].includes(phase)) return
    const talk = phase === 'talk'
    const typed = ($('manual-answer')?.value || '').trim()
    if (!talk && !skip && !typed && !current.text && (!settings.asr || settings.mode === 'text')) {
      $('manual-answer')?.focus()
      return toast('请说出回答后提交、输入文字，或点击“暂不回答”。')
    }
    responding = true
    const id = ++request
    const end = stamp()
    readTyped()
    if (current) {
      current.to = end
      if (skip) current.skipped = true
    }
    if (talk) {
      s.talkEnd = end
      if (s.demos.at(-1) && !s.demos.at(-1).to) s.demos.at(-1).to = end
    }
    const parts = talk ? s.segments.filter((x) => x.kind === 'talk') : [current]
    const captureStop = recorder ? recorder.endAudio() : Promise.resolve()
    transition(talk ? '正在整理你的汇报' : skip ? '正在整理并进入下一题' : '正在完成本段语音识别')
    try {
      await captureStop
      await finishStoppedTurn(talk, skip, parts, id)
    } catch (err) {
      responding = false
      if (id === request)
        needRetry(err, () => finishStoppedTurn(talk, skip, parts, id), 'transcribe', async () => {
          s.asrIncomplete = true
          failedJobs = []
          await advanceAfterTurn(talk, skip, parts, id)
        })
    }
  }

  function showSaving(title, subtitle) {
    set(
      `<div class="saving"><div class="saving-card"><div class="loading-ring"></div><h2>${esc(title)}</h2><p>${esc(subtitle)}</p></div></div>`,
    )
  }

  async function endDefense() {
    if (ending || !s || s.confirmed || $('panel')?.open) return
    voiceTicket++
    stopTtsPlayback()
    const was = phase
    modal(
      '确认结束本场？',
      `<p>${was === 'interrupted' ? '录制已经中断，缺失区间不参与评价。' : settings.mode === 'text' ? '确认后保存本场文字、页码与时间，当前未提交的输入也会一并保存。' : '确认后停止采集并保存本场。尚未提交的实时转写也会一并整理入库。'}</p><p>${analyst ? '分析师会在结束后读取本场转写和材料。' : settings.mode === 'text' ? '结束后生成文字复盘，可逐段查看、校对并重练。' : '结束后生成本地复盘，可逐段回听与校对。'}</p>`,
      async () => {
        if (ending) return
        ending = true
        stopRemote()
        closeModal()
        voiceTicket++
        request++
        clearInterval(interval)
        stopTtsPlayback()
        const end = phase === 'interrupted' ? s.duration : stamp()
        logStep(s, end, '确认结束', { segment: current?.id })
        const parts = s.qaAt == null ? s.segments.filter((x) => x.kind === 'talk') : [current].filter(Boolean)
        if (['talk', 'answer', 'asking'].includes(phase) && current) {
          readTyped()
          current.to = end
        }
        if (s.qaAt == null) s.talkEnd ??= end
        if (s.demos.at(-1)?.to == null && s.demos.length) s.demos.at(-1).to = end
        s.duration = end
        const captureStop = recorder?.active ? recorder.endAudio() : Promise.resolve()
        showSaving(
          settings.mode === 'text' ? '正在保存文字练习' : '正在保存本场记录',
          settings.mode === 'text' ? '正在整理文字、页码与时间，请保留本页。' : '正在停止音视频采集并整理最后的转写，请保留本页。',
        )
        try {
          await captureStop
          await recorder.stop()
          showSaving(
            settings.mode === 'text' ? '文字记录已保存' : '录制已停止',
            settings.mode === 'text' ? '正在生成本场复盘…' : '正在完成最后几句本机语音识别…',
          )
          const clean = await flushAsr(1).catch(() => false)
          if (!clean) s.asrIncomplete = true
          for (const part of s.segments) part.text = segmentText(s, part.id)
          if (current?.kind === 'qa' && !current.judgment) {
            current.unanswered = !current.text && !current.skipped
            current.judgment = evaluateAnswer(
              current,
              s.segments.filter((x) => x !== current),
            )
          }
          if (current?.kind === 'qa' && !s.journal.some((e) => ['提交回答', '跳过问题'].includes(e.event) && e.segment === current.id))
            logStep(s, end, current.unanswered ? '结束时未回答' : '结束时保存回答', { segment: current.id, status: current.judgment?.status, reason: current.judgment?.reason })
          if (s.interrupted || (isRecording(s) && !s.count)) s.partial = true
          s.confirmed = true
          s.endedAt = Date.now()
          await persist()
          syncTake(s, capabilities.profile?.limits?.sync_concurrency || 3)
          shutdown()
          await finished(s, analyst)
        } catch {
          s.partial = true
          s.confirmed = true
          await persist().catch(() => {})
          shutdown()
          await finished(s, null)
          toast('本场有缺失，请在记录中检查。')
        }
      },
      '结束并复盘',
    )
  }

  Object.assign(actions, {
    previous: showPrevious,
    'exit-lobby': () => {
      if (!lock) {
        shutdown()
        back()
      }
    },
    'lobby-deck': () => {
      if (!lock) {
        syncOptions()
        consentGiven = $('consent')?.checked ?? consentGiven
        chooseDeck(shutdown, settings)
      }
    },
    'lobby-model': () => {
      if (!lock) {
        syncOptions()
        consentGiven = $('consent')?.checked ?? consentGiven
        modelSettings((choice, reviewChoice) => {
          if (choice !== connection || reviewChoice !== analyst) consentGiven = false
          connection = choice
          analyst = reviewChoice
          drawPreview()
        })
      }
    },
    'install-asr': installAsr,
    'install-vision': installVision,
    'remote-pair': async () => {
      if (remotePending || ending) return
      if (!remoteInfo) {
        remotePending = true
        try {
          const r = await fetch('/remote/session', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: timeoutSignal(6000),
          })
          if (!r.ok) throw Error('无法创建手机遥控会话，请检查手机服务。')
          const info = await r.json()
          if (ending || active?.shutdown !== shutdown) return stopRemote(info.token)
          if (!info.lan) {
            stopRemote(info.token)
            return modal(
              '手机无线翻页遥控',
              '<p>当前服务仅限本机访问。请双击项目目录里的 <b>start-mobile.bat</b>，保持手机与电脑连接同一 Wi-Fi，再点击下方按钮获取二维码。无需退出本场练习。</p>',
              () => {
                closeModal()
                return actions['remote-pair']()
              },
              '重新检测手机服务',
            )
          }
          remoteInfo = info
          remoteToken = info.token
          startRemotePolling()
          drawLive()
        } finally {
          remotePending = false
        }
      }
      modal(
        '手机无线翻页遥控',
        `<div class="remote-qr"><div class="qr-box">${remoteInfo.qr}</div><div><b>扫码连接手机遥控</b><p>手机与电脑连接同一 Wi-Fi 后，扫码查看提纲、倒计时并翻页。关闭弹窗后仍可遥控。</p><small>${esc(remoteInfo.url)}</small></div></div>`,
        () => {
          stopRemote()
          drawLive()
        },
        '断开遥控',
      )
    },
    devices: requestDevice,
    begin,
    prev: () => navigate(-1),
    next: () => navigate(1),
    'end-talk': () => endTurn(false),
    reply: () => endTurn(false),
    skip: () => endTurn(true),
    'end-defense': endDefense,
    'listen-answer': readyAnswer,
    'resume-mic': async () => {
      await mic?.resume()
      updateMicStatus()
      toast(mic?.context?.state === 'running' ? '麦克风音频引擎已恢复。' : '音频引擎仍未运行，请再点一次或重新检测设备。')
    },
    'clear-answer': async () => {
      if (phase !== 'answer' || !current) return
      const oldToken = captureToken
      invalidTokens.add(oldToken)
      current.asrGen = (current.asrGen || 0) + 1
      current.text = segmentText(s, current.id)
      current.emptyAttempts = 0
      failedJobs = failedJobs.filter((j) => jobStillValid(j))
      await recorder?.endAudio()
      startCapture(current)
      drawLive()
      toast('已清空本题语音识别，请重新作答。')
    },
    magnify: () => {
      s.zoom = !s.zoom
      document.querySelector('.scene-qa')?.classList.toggle('magnified', s.zoom)
    },
    reread: async () => {
      if (!voice || !['asking', 'answer'].includes(phase)) return
      s.replays.push(stamp())
      if (phase === 'answer' && recorder?.active) {
        readTyped()
        await recorder.endAudio()
      }
      if (!ending) speak()
    },
    'add-speech': () => {
      readTyped()
      persist().catch(problem)
      renderVoiceText()
      toast('已记录当前成员的发言。')
    },
    self: () => {
      s.hideSelf = !s.hideSelf
      if ($('self')) $('self').hidden = s.hideSelf
      if ($('self-toggle')) $('self-toggle').innerHTML = icon('eye') + (s.hideSelf ? '显示预览' : '隐藏预览')
    },
    typing: () => {
      s.showInput = !s.showInput
      if ($('typing')) $('typing').hidden = !s.showInput
      if ($('typing-toggle')) $('typing-toggle').textContent = s.showInput ? '收起文字' : '补充文字'
      if (s.showInput) $('manual-answer')?.focus()
    },
    'demo-mark': () => {
      const prev = s.demos.at(-1)
      if (prev && !prev.to) {
        prev.to = stamp()
        if ($('demo-mark')) $('demo-mark').textContent = '标记演示开始'
      } else {
        s.demos.push({ from: stamp() })
        if ($('demo-mark')) $('demo-mark').textContent = '结束演示标记'
      }
    },
    fullscreen: async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await stage.requestFullscreen()
      } catch {
        toast('当前浏览器不支持页面全屏。')
      }
    },
    'retry-live': () => retryAction?.(),
    'skip-transcribe': () => skipAction?.(),
    'local-live': async () => {
      connection = null
      s.judge = '已切换到本地规则'
      if (s.qaAt == null) {
        s.asrIncomplete = true
        s.qaAt = stamp()
      }
      if (current?.kind === 'qa' && !current.judgment)
        current.judgment = evaluateAnswer(
          current,
          s.segments.filter((x) => x !== current),
        )
      await decide()
    },
  })
  drawPreview()
}
