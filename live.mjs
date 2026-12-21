import {
  $,
  actions,
  btn,
  ib,
  icon,
  esc,
  clock,
  opt,
  modal,
  closeModal,
  slide,
  toast,
  reason,
} from './ui.mjs'
import { uid, put, get, studio, sendRecording, materialText, replayBlob } from './library.mjs'
import { audit } from './audit.mjs'
import { Recorder, Microphone, tracksOff } from './capture.mjs'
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
// Mirrors TTS_VOICES in server.py; used when /capabilities does not list voices.
const DEFAULT_VOICES = [
  { id: 'yunyang', label: '沉稳男声（云扬）' },
  { id: 'yunjian', label: '严肃专家（云健）' },
  { id: 'xiaoxiao', label: '清晰女声（晓晓）' },
]
const WAVE_BARS = 28
const WAVE_COLOR = '#3B82F6'
let active = null
export function inSession() {
  return !!active
}
export function forceStop() {
  if (active) {
    active.shutdown()
  }
}

export async function syncTake(s) {
  if (!s.confirmed) return
  try {
    await sendRecording(s)
    s.synced = true
  } catch {
    s.synced = false
  }
  if (await get('sessions', s.id)) await put('sessions', s)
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
  capabilities,
  back,
  finished,
  chooseDeck,
  modelSettings,
  setup,
}) {
  if (active) return
  const deck = docs[0]
  const settings = {
    talk: 5,
    ask: 5,
    people: 1,
    names: [],
    mode: 'video',
    tts: true,
    voice: 'yunyang',
    asr: capabilities.asr,
    vision: capabilities.vision,
    ...structuredClone(project.preferences),
    ...setup,
  }
  settings.asr = !!(settings.asr && capabilities.asr)
  settings.vision = !!(settings.vision && capabilities.vision)
  const voices =
    Array.isArray(capabilities.voices) && capabilities.voices.length
      ? capabilities.voices
      : DEFAULT_VOICES
  const ttsReady = capabilities.tts !== false
  const ttsProvider =
    capabilities.tts_provider === 'openai' ? '服务端配置的语音接口' : '微软在线语音服务'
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
  let voice = true,
    lastError = '',
    retryAction = null,
    retryKind = '',
    skipAction = null,
    transcripts = [],
    lock = false,
    deviceSeq = 0
  let processingAudio = null
  let lastUrl = ''
  // Neural speech: one AudioContext graph and one element are reused for every question.
  let neural = null,
    tts = null,
    ttsStatus = ''
  function releasePreview() {
    $('previous-take')?.pause()
    if (lastUrl) URL.revokeObjectURL(lastUrl)
    lastUrl = ''
  }
  function setTtsState(text) {
    ttsStatus = text
    if ($('tts-state')) $('tts-state').textContent = text
  }
  // Stops neural audio, the in-flight /tts request, the animation frame and browser speech.
  function stopTtsPlayback() {
    if (tts) {
      cancelAnimationFrame(tts.raf)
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
    const w = (canvas.width = Math.max(160, Math.round(canvas.clientWidth * ratio) || 320))
    const h = (canvas.height = Math.round(40 * ratio))
    const gap = 3 * ratio,
      radius = 2 * ratio
    const bw = (w - gap * (WAVE_BARS - 1)) / WAVE_BARS
    g.clearRect(0, 0, w, h)
    g.fillStyle = WAVE_COLOR
    for (let i = 0; i < WAVE_BARS; i++) {
      let value = 0
      if (levels?.length) {
        // Speech energy sits in the lowest bins; spread them across the whole bar row.
        const bin = 1 + Math.floor(Math.pow((i + 0.5) / WAVE_BARS, 3) * (levels.length - 2))
        value = Math.min(1, (levels[bin] / 255) * 1.25)
      }
      const bh = Math.max(3 * ratio, Math.round(value * h))
      const x = i * (bw + gap),
        y = (h - bh) / 2
      g.beginPath()
      if (g.roundRect) g.roundRect(x, y, bw, bh, radius)
      else g.rect(x, y, bw, bh)
      g.fill()
    }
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
  const stage = $('theater')
  const set = (text) => {
    stage.innerHTML = text
  }
  const recordLabel = () =>
    settings.mode === 'video' ? '摄像头与麦克风' : settings.mode === 'audio' ? '仅麦克风' : '文字练习'
  const leaving = () => {
    stopTtsPlayback()
    clearInterval(interval)
    window.removeEventListener('keydown', keyboard)
    window.removeEventListener('beforeunload', preventExit)
    window.removeEventListener('pagehide', interrupt)
    window.removeEventListener('offline', refreshConnection)
    window.removeEventListener('online', refreshConnection)
  }
  function shutdown() {
    leaving()
    releasePreview()
    deviceSeq++
    request++
    voiceTicket++
    mic?.close()
    tracksOff(stream)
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
    if (phase !== 'preview' && !s?.confirmed) {
      e.preventDefault()
      e.returnValue = ''
    }
  }
  function interrupt() {
    if (phase !== 'preview' && s && !s.confirmed) {
      readTyped()
      s.partial = true
      s.interrupted = true
      s.duration = recorder.now()
      put('sessions', s).catch(() => {})
      recorder.stop().catch(() => {})
    }
    shutdown()
  }
  function keyboard(e) {
    if ($('panel').open || e.target.closest('input,select,textarea,[contenteditable]')) return
    if (['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key)) {
      e.preventDefault()
      navigate(['ArrowLeft', 'PageUp'].includes(e.key) ? -1 : 1)
    }
  }
  function refreshConnection() {
    if ($('conn-flag')) $('conn-flag').textContent = navigator.onLine ? '本机保存' : '离线保存中'
    if (navigator.onLine && recorder && !ending) recorder.startSync()
  }
  $('shell').hidden = true
  stage.hidden = false
  window.addEventListener('keydown', keyboard)
  window.addEventListener('beforeunload', preventExit)
  window.addEventListener('pagehide', interrupt)
  window.addEventListener('offline', refreshConnection)
  window.addEventListener('online', refreshConnection)
  toast('')
  scrollTo(0, 0)
  const info = () => `${esc(project.title)}　/　V${ver.number}　·　${esc(deck.name)}`
  function testLabel() {
    if (settings.mode === 'text') return '文字练习不产生音视频，只保留输入记录。'
    return stream?.active
      ? '设备已就绪，请试说一句话，检查音量。'
      : '检测时只有本地预览，点击开始后才会录制。'
  }
  function drawPreview() {
    releasePreview()
    set(`<div class="lobby">
    <div class="line lobby-nav">${btn('exit-lobby', icon('back') + '返回项目', 'link')}<span>${info()}</span></div>
    <div class="title-row"><div><h1>${target?.mode === 'chapter' ? '章节重讲' : target?.mode === 'answer' ? '问答重答' : '答辩前检查'}</h1>
    <p>${target ? '将保留原场记录，创建一次独立练习。' : '设备就绪后开始。汇报中只显示材料和时间，结束汇报后进入问答。'}</p></div></div>
    ${target ? `<div class="prior"><div class="line between wrap"><b>本次练习目标</b>${target.sid && target.segment ? btn('previous', '回看上次片段', 'link', '', 'id="prior-toggle"') : ''}</div><p>${esc(target.goal)}</p><small>${esc(target.action || '')}　开始后会隐藏练习提示。</small><div id="prior-media"></div></div>` : ''}
    <div class="lobby-grid">
     <div><div class="device-box" id="device-box"><video id="preview-feed" muted autoplay playsinline hidden></video>
       <div id="preview-empty">${icon(settings.mode === 'video' ? 'cam' : settings.mode === 'audio' ? 'mic' : 'file')}<h2>${recordLabel()}</h2>
       <p>${settings.mode === 'text' ? '不使用摄像头和麦克风' : '尚未打开设备'}</p></div>
       <div class="device-tag" id="device-state">未录制</div></div>
       <div class="line between device-controls"><label>采集模式<select id="capture-mode">${[
         ['video', '摄像头 + 麦克风'],
         ['audio', '仅麦克风'],
         ['text', '文字练习（不录制）'],
       ]
         .map(([v, x]) => opt(v, x, settings.mode))
         .join('')}</select></label>
       ${settings.mode !== 'text' ? btn('devices', icon('cam') + '检测设备', 'soft', '', 'id="test-device"') : ''}</div>
       <div id="device-pickers"></div>
       <div class="level-bar" ${settings.mode === 'text' ? 'hidden' : ''}><span id="level"></span></div>
       <p id="device-info" class="muted" role="status">${testLabel()}</p>
       <div class="mini-deck"><div>${slide(deck, pg, 'mini')}</div><div><b>${esc(deck.name)}</b>
       <small>第 ${pg + 1} / ${deck.pages.length} 页 · ${deck.render === 'text' ? '文字版' : '原页预览'}</small></div>${!target && project.versions.length + docs.length > 2 ? btn('lobby-deck', '切换', 'link') : ''}${ib('prev', '上一页', 'left')}${ib('next', '下一页', 'right')}</div>
     </div>
     <div class="lobby-options">
      <h2>本场设置</h2>
      <div class="pair">${target?.mode === 'answer' ? '' : `<label>汇报时长（分钟）<input type="number" id="talk-limit" value="${settings.talk}" min="1" max="30"></label>`}
      ${target?.mode === 'chapter' ? '' : `<label>问答时长（分钟）<input type="number" id="qa-limit" value="${settings.ask}" min="1" max="30"></label>`}</div>
      <label>同场人数<select id="people">${[1, 2, 3, 4, 5, 6, 7, 8].map((i) => opt(i, i === 1 ? '单人' : i + ' 人 · 共用设备', settings.people)).join('')}</select></label>
      <div id="members"></div>
      <div class="line between"><b>${connection ? 'AI 评委 · ' + (connection.kind === 'codex' ? 'Codex' : '兼容 API') : '本地规则评委'}</b>${btn('lobby-model', '切换', 'link')}</div>
      ${target?.mode === 'chapter' ? '' : `<label class="tick"><input type="checkbox" id="read-q" ${settings.tts ? 'checked' : ''}>播报问题，建议佩戴耳机</label>${ttsReady ? `<label>评委音色<select id="judge-voice" ${settings.tts ? '' : 'disabled'}>${voices
        .map((v) => opt(v.id, v.label, settings.voice))
        .join('')}</select></label>` : ''}`}
      ${settings.mode !== 'text' ? `<label class="tick"><input type="checkbox" id="transcribe" ${settings.asr ? 'checked' : ''} ${!capabilities.asr ? 'disabled' : ''}>本机转录${capabilities.asr ? '，汇报结束及每次回答后处理' : '不可用，可用文字补充或先安装语音模型'}</label>` : ''}
      ${settings.mode === 'video' ? `<label class="tick"><input type="checkbox" id="screening" ${settings.vision ? 'checked' : ''} ${!capabilities.vision ? 'disabled' : ''}>结束后本机检查画面${capabilities.vision ? '' : '（未安装）'}</label>` : ''}
      <div class="consent"><small>${settings.mode === 'text' ? '本场仅保存文字、页码与时间。' : '采集' + recordLabel() + '、页码与时间，分片保存在此浏览器及本机服务，手动删除前保留。'} 可在答辩记录中删除。${connection ? '会将材料、转写和必要的统计发送给所选模型，不发送录制文件。' : '本地规则不向模型发送材料。'}${ttsReady && target?.mode !== 'chapter' ? `<span id="tts-note" ${settings.tts ? '' : 'hidden'}>播报题目时，题目文字会发送到${ttsProvider}用于合成语音。</span>` : ''}</small>
      <label class="tick"><input type="checkbox" id="consent"><span id="consent-label"></span></label></div>
      <button id="begin-take" class="primary wide" data-op="begin" disabled>${icon('play')}${settings.mode === 'text' ? '开始文字练习' : '开始录制'}</button>
      <small id="ready-label"></small>
     </div>
    </div></div>`)
    function members() {
      $('members').innerHTML =
        settings.people === 1
          ? ''
          : `<details><summary>成员姓名与分工（可选）</summary>
       ${Array.from({ length: settings.people }, (_, i) => `<input aria-label="成员 ${i + 1}" data-member="${i}" placeholder="成员 ${i + 1} · 姓名或角色" maxlength="24" value="${esc(settings.names[i])}">`).join('')}</details>`
      $('members')
        .querySelectorAll('[data-member]')
        .forEach((el) => (el.oninput = () => (settings.names[+el.dataset.member] = el.value.trim())))
    }
    members()
    const consentLabel = () => {
      $('consent-label').textContent =
        (settings.people > 1 ? '全体成员已知情并同意' : '我已知情并同意') +
        (settings.mode === 'text' ? '保存本场记录' : '本场录制及上述处理')
    }
    consentLabel()
    $('people').onchange = (e) => {
      settings.people = Number(e.target.value)
      members()
      consentLabel()
      $('consent').checked = false
      readiness()
    }
    $('capture-mode').onchange = (e) => {
      syncOptions()
      deviceSeq++
      tracksOff(stream)
      stream = null
      mic?.close()
      mic = null
      settings.mode = e.target.value
      drawPreview()
    }
    $('consent').onchange = readiness
    $('transcribe')?.addEventListener('change', readiness)
    if ($('read-q') && $('judge-voice'))
      $('read-q').onchange = (e) => {
        settings.tts = e.target.checked
        $('judge-voice').disabled = !settings.tts
        if ($('tts-note')) $('tts-note').hidden = !settings.tts
      }
    if (stream?.active) showPreview()
    readiness()
  }
  function syncOptions() {
    settings.talk = Number(available('talk-limit') ?? settings.talk)
    settings.ask = Number(available('qa-limit') ?? settings.ask)
    if ($('transcribe')) settings.asr = $('transcribe').checked
    if ($('screening')) settings.vision = $('screening').checked
    if ($('read-q')) settings.tts = $('read-q').checked
    if ($('judge-voice')) settings.voice = $('judge-voice').value
  }
  function readiness() {
    if (!$('begin-take')) return
    const needs = settings.mode !== 'text' && !stream?.active
    $('begin-take').disabled = lock || needs || !$('consent').checked
    $('ready-label').textContent = needs
      ? '请先点击“检测设备”，也可切换为文字练习。'
      : !$('consent').checked
        ? '开始前请确认上方授权。'
        : '开始后，本场材料版本固定。'
  }
  async function showPreview() {
    if (!stream?.active) return
    if (settings.mode === 'video') {
      $('preview-empty').hidden = true
      $('preview-feed').hidden = false
      $('preview-feed').srcObject = stream
    } else $('preview-empty').querySelector('p').textContent = '请说话测试音量'
    $('device-state').textContent = '预览中 · 未录制'
    $('test-device').textContent = '重新检测'
    $('device-info').textContent = testLabel()
    const check = deviceSeq
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [])
    if (phase !== 'preview' || check !== deviceSeq || !$('device-pickers') || !stream) return
    $('device-pickers').innerHTML = ['audioinput', ...(settings.mode === 'video' ? ['videoinput'] : [])]
      .map((kind) => {
        const list = devices.filter((x) => x.kind === kind && x.deviceId)
        if (!list.length) return ''
        const current = stream
          .getTracks()
          .find((t) => t.kind === kind.replace('input', ''))
          ?.getSettings().deviceId
        return `<label>${kind === 'audioinput' ? '麦克风' : '摄像头'}<select id="${kind}">${list.map((d, i) => opt(d.deviceId, d.label || '设备 ' + (i + 1), current)).join('')}</select></label>`
      })
      .join('')
    $('device-pickers')
      .querySelectorAll('select')
      .forEach((el) => (el.onchange = requestDevice))
  }
  async function requestDevice() {
    const ticket = ++deviceSeq
    const audio = available('audioinput'),
      video = available('videoinput')
    const mode = settings.mode
    tracksOff(stream)
    mic?.close()
    mic = null
    stream = null
    readiness()
    $('device-info').textContent = '正在请求设备权限…'
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw Error('浏览器不支持录制')
      const incoming = await navigator.mediaDevices.getUserMedia({
        video:
          mode === 'video'
            ? {
                width: { ideal: 1280 },
                height: { ideal: 720 },
                frameRate: { ideal: 24 },
                ...(video ? { deviceId: { exact: video } } : {}),
              }
            : false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          ...(audio ? { deviceId: { exact: audio } } : {}),
        },
      })
      if (ticket !== deviceSeq || phase !== 'preview') {
        tracksOff(incoming)
        return
      }
      const monitor = new Microphone(incoming, (rms) => {
        if ($('level')) $('level').style.width = Math.min(100, Math.round(rms * 600)) + '%'
      })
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
      incoming.getTracks().forEach(
        (t) =>
          (t.onended = () => {
            if (phase === 'preview') {
              tracksOff(stream)
              stream = null
              readiness()
              $('device-info').textContent = '设备已断开，请重新检测。'
            }
          }),
      )
      await showPreview()
    } catch (err) {
      if (ticket !== deviceSeq || phase !== 'preview') return
      $('device-info').textContent = '设备不可用或权限未获准。请重新检测，或切换采集模式。'
      $('device-state').textContent = '检测失败 · 未录制'
      $('preview-feed').hidden = true
      $('preview-empty').hidden = false
      $('device-pickers').replaceChildren()
    } finally {
      if (ticket === deviceSeq) readiness()
    }
  }

  const stamp = () => recorder.now()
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
      const preview = document.querySelector('.mini-deck')
      preview.firstElementChild.innerHTML = slide(deck, pg, 'mini')
      preview.querySelector('small').textContent =
        '第 ' +
        (pg + 1) +
        ' / ' +
        deck.pages.length +
        ' 页 · ' +
        (deck.render === 'text' ? '文字版' : '原页预览')
      return
    }
    if (phase === 'talk') {
      readTyped()
      current.to = stamp()
    }
    pg = n
    markPage()
    if (phase === 'talk') newTalk()
    $('material-area').innerHTML = slide(deck, pg)
    $('pager-wrap').innerHTML = controls()
    bindPages()
    persist().catch(problem)
  }
  function problem(reason) {
    stopTtsPlayback()
    if (ending || !s || phase === 'interrupted' || phase === 'preview') return
    request++
    voiceTicket++
    readTyped()
    phase = 'interrupted'
    s.partial = true
    s.interrupted = true
    s.duration = stamp()
    s.gaps.push({ from: s.duration, reason: typeof reason === 'string' ? reason : '记录异常' })
    if (current) current.to = s.duration
    recorder
      .stop()
      .then(persist)
      .catch(() => {})
    closeModal()
    drawLive()
  }
  function timer() {
    if (!s || !$('time-left')) return
    const now = phase === 'interrupted' ? s.duration : stamp()
    const budget = s.qaAt == null ? settings.talk : settings.ask
    const used = now - (s.qaAt ?? 0)
    const left = budget * 60000 - used
    $('time-left').textContent = (left < 0 ? '超时 +' : '') + mmss(Math.abs(left))
    $('time-left').classList.toggle('late', left < 0)
    $('elapsed').textContent = clock(now)
    if ($('answer-elapsed'))
      $('answer-elapsed').textContent =
        phase === 'answer' && current?.answerAt != null ? '本题已作答 ' + clock(now - current.answerAt) : ''
    if (s.qaAt != null && left <= 0 && $('time-note'))
      $('time-note').textContent = '问答时间已到，本题可以继续答完。'
  }
  function drawLive() {
    const talking = phase === 'talk'
    const broken = phase === 'interrupted'
    const qa = s.qaAt != null
    const answering = phase === 'answer'
    const qVisible = phase === 'asking' || answering
    const asking = phase === 'asking'
    const loading = phase === 'preparing'
    const title = {
      talk: '项目汇报',
      preparing: '评委正在准备',
      asking: '评委提问',
      answer: '回答问题',
      'ready-to-end': '问答结束',
      interrupted: '录制中断',
      error: '等待重试',
    }[phase]
    const mainCount = s.segments.filter((x) => x.kind === 'qa' && !x.parent).length
    const label = current?.depth
      ? '第 ' + mainCount + ' 题 · 追问 ' + current.depth
      : '第 ' + mainCount + ' 题'
    const options = namesFor(settings)
    const video = !!stream && settings.mode === 'video' && !broken
    const canType = talking || answering
    const entry = canType
      ? `<div class="manual-area" ${s.showInput ? '' : 'hidden'} id="typing">
    <textarea id="manual-answer" maxlength="12000" rows="2" aria-label="本段发言" placeholder="${talking ? '输入当前页讲述内容，翻页自动保存' : '输入本轮回答，可由队友补充'}"></textarea>
    ${settings.people > 1 ? btn('add-speech', '记录这段发言', 'glass') : ''}</div>`
      : ''
    const badge = (text, cls = '') => `<span class="judge-tag ${cls}">${esc(text)}</span>`
    const judge = qVisible
      ? `<div class="judge-stage">
      <div class="judge-head"><div class="line">${badge(`Q${mainCount}${current.depth ? ' · 追问 ' + current.depth : ''}`)}${current.item?.tag ? badge(current.item.tag) : ''}${badge(asking ? '正在播报提问' : '正在听取回答', 'state')}</div>
      ${ttsReady ? `<select id="live-voice" aria-label="评委音色">${voices.map((v) => opt(v.id, v.label, settings.voice)).join('')}</select>` : ''}</div>
      ${ttsReady ? `<div class="waveform-box"><div class="waveform-meta"><span>NEURAL TTS AUDIO</span><span id="tts-state">${esc(ttsStatus)}</span></div><canvas id="tts-wave" aria-hidden="true"></canvas></div>` : ''}
      <div class="question-copy"><small class="kicker">${label}　·　${esc(current.by || '评委提问')}</small><h1 id="question">${esc(current.q)}</h1>
      <p>主讲材料保持联动，可翻页定位数据图表辅助作答。</p></div>
      <div class="judge-foot"><div class="line">${btn('reread', icon('sound') + '重播提问语音', 'glass', '', 'id="reread"')}${asking ? btn('listen-answer', '直接作答', 'glass') : ''}</div><small id="answer-elapsed"></small></div>
    </div>`
      : `<div class="judge-stage"><div class="procedural">${loading ? '<div class="loading-ring"></div>' : ''}
      <h2>${esc(lastError || title)}</h2>
      <p>${broken ? '请确认是否结束本场，已保存的部分可以回放。' : phase === 'ready-to-end' ? '本场仍在计时。确认结束后才会开始分析。' : phase === 'error' ? (retryKind === 'transcribe' ? '本段转写没有完成。可重试；或跳过并改为文字作答，本场后续不再转录，复盘里仍可手动校对。' : '暂时取不到评委的下一问。可重试，或改用本地规则继续本场。') : '正在处理本段发言。'}</p>
      <div class="line">${phase === 'error' ? btn('retry-live', '重试', 'primary') + (retryKind === 'transcribe' ? btn('skip-transcribe', '跳过并继续', 'glass') : connection ? btn('local-live', '改用本地规则继续', 'glass') : '') : ''}
      ${broken || phase === 'ready-to-end' ? btn('end-defense', '确认结束答辩', 'primary') : ''}</div>
      </div></div>`
    set(`<div class="onair">
    <div class="live-top">
      <div class="line live-left"><span class="record-state ${broken ? 'stopped' : isRecording(s) ? 'recording' : ''}">${broken ? '已中断' : isRecording(s) ? (settings.mode === 'audio' ? '正在录音' : '正在录制') : '文字练习 · 未录制'}<span id="elapsed"></span></span>
      <span class="live-meta">${info()}</span></div>
      <div class="live-clock"><span>${title}</span><strong id="time-left"></strong><small id="time-note">${qa ? '问答' : '汇报'}剩余时间</small></div>
      <div class="line live-right"><small id="conn-flag"></small>${ib('fullscreen', '全屏切换', 'crop')}${btn('end-defense', '结束答辩', 'glass danger', '', 'id="end-defense"')}</div>
    </div>
    <div class="scene ${talking ? 'scene-talk' : 'scene-qa'} ${!talking && s.zoom ? 'magnified' : ''}">
     ${talking ? '' : judge}
     <div class="stage-material">${talking ? '' : `<div class="stage-head"><small>LIVE EVIDENCE DECK · 方向键翻页举证</small>${btn('magnify', icon('crop') + (s.zoom ? '还原材料' : '放大材料'), 'glass')}</div>`}
      <div id="material-area">${slide(deck, pg)}</div>
      <div class="stage-foot">${video ? `<video id="self" muted autoplay playsinline ${s.hideSelf ? 'hidden' : ''}></video>` : ''}<div id="pager-wrap">${controls()}</div></div></div>
    </div>
    ${entry}
    <div class="live-bottom">
      <div class="line">
       ${video ? btn('self', icon('eye') + (s.hideSelf ? '显示预览' : '隐藏预览'), 'glass', '', 'id="self-toggle"') : ''}
       ${options.length > 1 && canType ? `<label class="speaker-select">发言人<select id="speaker" aria-label="发言人">${options.map((x, i) => opt(i, x, Math.max(0, options.indexOf(s.speakers.at(-1).who)))).join('')}</select></label>` : ''}
       ${canType && settings.asr && settings.mode !== 'text' ? btn('typing', s.showInput ? '收起文字' : '补充文字', 'glass', '', 'id="typing-toggle"') : ''}
       ${talking ? btn('demo-mark', '标记演示开始', 'glass', '', 'id="demo-mark"') : ''}
      </div>
      <div class="line">
       ${talking ? btn(target?.mode === 'chapter' ? 'end-defense' : 'end-talk', target?.mode === 'chapter' ? '结束重讲' : '结束汇报，进入问答', 'primary', '', 'id="end-talk"') : ''}
       ${answering ? btn('skip', '暂不回答', 'glass') + btn('reply', '回答完毕', 'primary', '', 'id="reply"') : ''}
      </div>
    </div></div>`)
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
    if ($('manual-answer'))
      $('manual-answer').onkeydown = (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.isComposing) {
          e.preventDefault()
          if (answering) $('reply').click()
          else readTyped()
        }
      }
    refreshLiveFlag()
    timer()
  }
  function refreshLiveFlag() {
    if ($('conn-flag')) $('conn-flag').textContent = navigator.onLine ? '本机保存' : '离线保存中'
  }
  async function begin() {
    if (lock || phase !== 'preview' || !$('consent').checked) return
    syncOptions()
    if ([settings.talk, settings.ask].some((x) => !Number.isInteger(x) || x < 1 || x > 30))
      throw Error('时长须为 1 到 30 的整数。')
    if (settings.mode !== 'text' && !stream?.active) throw Error('请先完成设备检测。')
    releasePreview()
    lock = true
    readiness()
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
      judge: connection ? 'AI 评委' : '本地规则',
      audit: ver.audit ? audit(ver.audit.csv, ver.audit.target, ver.audit.direction) : null,
    }
    voice = settings.tts
    recorder = new Recorder(s, stream, mic, problem)
    try {
      await put('sessions', s)
      await recorder.start()
      s.speakers.push({ at: 0, who: namesFor(settings)[0] })
      s.pages.push({ at: 0, page: pg })
      phase = 'talk'
      project.preferences = structuredClone(settings)
      const latest = await get('projects', project.id)
      if (latest) await put('projects', { ...latest, preferences: project.preferences })
      interval = setInterval(timer, 250)
      if (target?.mode === 'answer') {
        s.qaAt = stamp()
        await pose({ item: target.item, q: target.question, reason: '沿用同一考察目标复练。' })
      } else {
        newTalk()
        current.from = 0
        recorder.beginAudio()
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
      $('device-info').textContent = err.message || '录制启动失败，请重新检测。'
    } finally {
      lock = false
      if (phase === 'preview') readiness()
    }
  }

  async function convert(audio, parts, token) {
    if (!audio || audio.data.size < 12000) return
    await recorder.sync
    if (!recorder.connected) await studio(s, 'open', { version: ver.id })
    const result = await studio(s, 'transcribe', audio.data)
    if (token !== request && !ending) return
    s.cues.push(...alignTranscript(s, parts, result.segments, audio.from))
    s.cues.sort((a, b) => a.at - b.at)
    for (const c of parts) c.text = segmentText(s, c.id)
  }
  async function transcribeAll(batches, parts, token) {
    for (const audio of batches) await convert(audio, parts, token)
  }
  function transition(text) {
    phase = 'preparing'
    lastError = text
    drawLive()
  }
  // kind picks the recovery the booth offers: a failed transcript can be skipped, a failed judge can go local.
  function needRetry(err, action, kind = 'judge', skip = null) {
    if (ending || phase === 'interrupted') return
    retryAction = action
    retryKind = kind
    skipAction = skip
    phase = 'error'
    lastError =
      reason(err, '') ||
      (kind === 'transcribe' ? '本段转写没有完成。' : '暂时无法连接评委。')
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
    if (timedOut()) return completeQA()
    let next = proposeQuestion(bank, s, stamp())
    if (!next) return completeQA()
    if (connection) {
      transition('评委正在准备下一问')
      try {
        await recorder.sync
        if (!recorder.connected) await studio(s, 'open', { version: ver.id })
        const evidence = bank
          .filter((q) => !q.stale)
          .slice(0, 24)
          .map((q) => ({ id: q.id, topic: q.tag, source: q.ref?.quote, other: q.other?.quote, example: q.q }))
        const rows = s.segments.map((c) => ({
          kind: c.kind,
          source: c.item?.id,
          question: c.q,
          text: c.text?.slice(0, 2000),
          depth: c.depth,
        }))
        const result = await studio(s, 'judge', {
          material: materialText(docs).slice(0, 16000),
          connection,
          context: rows.slice(-45),
          evidence,
          next: { action: next.parent ? 'follow' : 'new', source: next.item.id, q: next.q },
          remainingSeconds: Math.ceil(settings.ask * 60 - (stamp() - s.qaAt) / 1000),
        })
        if (id !== request || ending) return
        next = acceptJudge(result, next, bank, s)
      } catch (err) {
        if (id === request) needRetry(err, decide)
        return
      }
    }
    if (id !== request || ending) return
    if (!next || timedOut()) return completeQA()
    await pose(next)
  }
  async function pose(next) {
    lastError = ''
    s.zoom = false
    const parent = next.parent ? current : null,
      id = uid()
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
      by: next.generated ? '模型判断' : next.item.origin || '材料预测',
      from: stamp(),
      to: stamp(),
      text: '',
    }
    s.segments.push(current)
    transcripts = []
    await persist().catch(problem)
    if (!ending && phase !== 'interrupted') speak()
  }
  function readyAnswer() {
    voiceTicket++
    stopTtsPlayback()
    phase = 'answer'
    current.answerAt ??= stamp()
    recorder.beginAudio()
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
    // An element wired into a suspended context stays silent, so play it on its own instead.
    const audio = analyser ? neural.audio : (neural.solo ??= new Audio())
    neural.url = URL.createObjectURL(blob)
    setTtsState('语音播报中')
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
      if (!live()) return
      if (analyser) analyser.getByteFrequencyData(bins)
      else envelope(bins, started)
      drawWave(bins)
      tts.raf = requestAnimationFrame(loop)
    }
    loop()
    setTimeout(() => live() && readyAnswer(), 30000)
  }
  function speakLocal(ticket, live) {
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) return readyAnswer()
    setTtsState('浏览器语音播报中')
    tts = { raf: 0 }
    const u = new SpeechSynthesisUtterance(current.q)
    u.lang = 'zh-CN'
    u.rate = 1
    const finish = () => {
      if (!live()) return
      window.speechSynthesis.cancel()
      readyAnswer()
    }
    u.onend = finish
    u.onerror = finish
    window.speechSynthesis.speak(u)
    const bins = new Uint8Array(32)
    const started = performance.now()
    const loop = () => {
      if (!live()) return
      drawWave(envelope(bins, started))
      tts.raf = requestAnimationFrame(loop)
    }
    loop()
    setTimeout(finish, Math.max(15000, current.q.length * 600))
  }
  // Reads the question: neural speech from POST /tts, then browser speech, then no speech at all.
  async function speak(force = false) {
    const ticket = ++voiceTicket
    stopTtsPlayback()
    if (ending) return
    if (!force && !voice) return readyAnswer()
    phase = 'asking'
    drawLive()
    const text = String(current.q || '').trim()
    const live = () => ticket === voiceTicket && !ending && phase === 'asking'
    if (ttsReady && text) {
      tts = { abort: new AbortController(), raf: 0 }
      setTtsState('正在合成…')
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
      }
    }
    if (live()) speakLocal(ticket, live)
  }
  async function endTurn(skip = false) {
    if (responding || ending || !['talk', 'answer'].includes(phase)) return
    const talk = phase === 'talk'
    if (
      !talk &&
      !skip &&
      s.showInput &&
      !$('manual-answer').value.trim() &&
      !current.text &&
      (!settings.asr || settings.mode === 'text')
    ) {
      $('manual-answer').focus()
      return toast('请填写本题回答，或点“暂不回答”。')
    }
    responding = true
    const id = ++request
    const end = stamp()
    readTyped()
    current.to = end
    if (skip) current.skipped = true
    if (talk) {
      s.talkEnd = end
      if (s.demos.at(-1) && !s.demos.at(-1).to) s.demos.at(-1).to = end
    }
    const parts = talk ? s.segments.filter((x) => x.kind === 'talk') : [current]
    transition('正在整理本段发言')
    const audio = await recorder.endAudio()
    if (audio) transcripts.push(audio)
    const batch = transcripts
    transcripts = []
    const advance = async () => {
      if (id !== request || ending) return
      if (talk) {
        const added = makeComparison(s, bank)
        if (added) bank.unshift(added)
        s.qaAt = stamp()
      } else current.judgment = evaluateAnswer(current, s.segments.slice(0, -1))
      await persist()
      await decide()
    }
    const work = async () => {
      try {
        if (batch.length) {
          processingAudio = (async () => {
            while (batch.length) {
              await convert(batch[0], parts, id)
              batch.shift()
            }
          })()
          try {
            await processingAudio
          } finally {
            processingAudio = null
          }
        }
        if (id !== request || ending) return
        if (!talk && !skip && !current.text && settings.asr && settings.mode !== 'text') {
          phase = 'answer'
          s.showInput = true
          recorder.beginAudio()
          drawLive()
          toast('未识别到回答，可继续说、输入文字或暂不回答。')
          return
        }
        await advance()
      } catch (err) {
        if (id === request)
          needRetry(
            err,
            async () => {
              transition('重试转录中')
              await work()
            },
            'transcribe',
            async () => {
              // Skipping turns transcription off for the rest of this take; answers continue as typed text.
              settings.asr = false
              s.settings.asr = false
              s.asrIncomplete = true
              s.showInput = true
              batch.length = 0
              transcripts = []
              transition('跳过转写，继续问答')
              await work()
            },
          )
      } finally {
        responding = false
      }
    }
    await work()
  }
  async function endDefense() {
    if (ending || !s || s.confirmed || $('panel').open) return
    // The question stops reading aloud the moment the end dialog opens.
    if (phase === 'asking') readyAnswer()
    else stopTtsPlayback()
    const was = phase
    modal(
      '确认结束本场？',
      `<p>${was === 'interrupted' ? '录制已经中断，缺失的区间不参与评价。' : '确认后停止采集并保存本场。当前尚未提交的发言也会一并保存。'}</p>
    <p>${connection ? '分析师会在结束后读取本场转写和材料。' : '结束后生成本地复盘，可逐段修正转写。'}</p>`,
      async () => {
        if (ending) return
        ending = true
        closeModal()
        voiceTicket++
        request++
        clearInterval(interval)
        window.speechSynthesis?.cancel()
        const end = phase === 'interrupted' ? s.duration : stamp()
        const parts = s.qaAt == null ? s.segments.filter((x) => x.kind === 'talk') : [current].filter(Boolean)
        if (phase === 'talk' || phase === 'answer' || phase === 'asking') {
          readTyped()
          current.to = end
        }
        if (s.qaAt == null) s.talkEnd ??= end
        s.duration = end
        const batch = transcripts
        if (recorder.active) {
          const audio = await recorder.endAudio()
          if (audio) batch.push(audio)
        }
        set(
          '<div class="saving"><div class="loading-ring"></div><h2>正在保存本场记录</h2><p>正在停止采集，请保留本页。</p></div>',
        )
        try {
          await recorder.stop()
          if (processingAudio)
            try {
              await processingAudio
            } catch {
              s.asrIncomplete = true
            }
          if (batch.length && parts.length) {
            set(
              '<div class="saving"><div class="loading-ring"></div><h2>录制已停止</h2><p>正在本机整理最后一段发言。</p></div>',
            )
            try {
              await transcribeAll(batch, parts, request)
            } catch {
              s.asrIncomplete = true
            }
          }
          if (current?.kind === 'qa' && !current.judgment) {
            current.unanswered = !current.text && !current.skipped
            current.judgment = evaluateAnswer(
              current,
              s.segments.filter((x) => x !== current),
            )
          }
          if (s.interrupted || (isRecording(s) && !s.count)) s.partial = true
          s.confirmed = true
          s.endedAt = Date.now()
          await persist()
          await syncTake(s)
          shutdown()
          await finished(s, connection)
        } catch (err) {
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
        chooseDeck(shutdown, settings)
      }
    },
    'lobby-model': () => {
      if (!lock) {
        syncOptions()
        modelSettings((choice) => {
          connection = choice
          drawPreview()
        })
      }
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
    magnify: () => {
      s.zoom = !s.zoom
      document.querySelector('.scene-qa')?.classList.toggle('magnified', s.zoom)
    },
    reread: async () => {
      s.replays.push(stamp())
      if (phase === 'answer') {
        readTyped()
        const audio = await recorder.endAudio()
        if (audio) transcripts.push(audio)
      }
      if (!ending) speak(true)
    },
    'add-speech': () => {
      readTyped()
      persist().catch(problem)
      toast('已记录当前成员的发言。')
    },
    self: () => {
      s.hideSelf = !s.hideSelf
      $('self').hidden = s.hideSelf
      $('self-toggle').innerHTML = icon('eye') + (s.hideSelf ? '显示预览' : '隐藏预览')
    },
    typing: () => {
      s.showInput = !s.showInput
      $('typing').hidden = !s.showInput
      $('typing-toggle').textContent = s.showInput ? '收起文字' : '补充文字'
      if (s.showInput) $('manual-answer').focus()
    },
    'demo-mark': () => {
      const prev = s.demos.at(-1)
      if (prev && !prev.to) {
        prev.to = stamp()
        $('demo-mark').textContent = '标记演示开始'
      } else {
        s.demos.push({ from: stamp() })
        $('demo-mark').textContent = '标记演示结束'
      }
    },
    fullscreen: () => (document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen()),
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
