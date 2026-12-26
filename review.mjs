import { $, actions, btn, ib, icon, esc, clock, opt, tag, modal, date, download, toast } from './ui.mjs'
import { slide } from './ui.mjs'
import { replayBlob, studio, latestById, put, get, materialText } from './library.mjs'
import {
  stats,
  sectionResults,
  evaluateAnswer,
  segmentText,
  pageAt,
  statusTitle,
  norm,
  similar,
} from './logic.mjs'
import { syncTake, pendingSync } from './live.mjs'
import { viewOrigin, nextClip, sourceTag } from './watch-ui.mjs'

let open = null
export function closeReview() {
  if (open) {
    open.destroy()
    open = null
  }
}
export function sections(s) {
  return (
    s.chapters ||
    s.segments.map((c, i) => ({
      id: c.id,
      kind: c.kind,
      from: c.from,
      to: c.to,
      name:
        c.kind === 'qa'
          ? (c.parent ? '追问 ' + c.depth : '问答') + ' · ' + c.q
          : `第 ${c.page + 1} 页 · ${c.title}`,
      ids: [c.id],
    }))
  )
}
export function splitAt(chapters, i, value) {
  const old = chapters[i]
  if (!Number.isFinite(value) || value < old.from + 200 || value > old.to - 200)
    throw Error('请选在本段内，前后至少留 0.2 秒。')
  return [
    ...chapters.slice(0, i),
    { ...old, to: value },
    { ...old, id: crypto.randomUUID(), from: value, name: old.name + ' · 后段' },
    ...chapters.slice(i + 1),
  ]
}
export function mergeAt(chapters, i) {
  const a = chapters[i],
    b = chapters[i + 1]
  if (!b || b.kind !== a.kind) throw Error('只能合并相邻的同类片段。')
  return [
    ...chapters.slice(0, i),
    { ...a, to: b.to, ids: [...new Set([...a.ids, ...b.ids])], name: a.name + ' / ' + b.name },
    ...chapters.slice(i + 2),
  ]
}
function issueText(s, finds, m) {
  const qa = s.segments.filter((c) => c.kind === 'qa' && !c.unanswered)
  const answered = qa.filter(
    (c) => c.judgment?.status === 'resolved' || (c.judgment?.status === 'project' && c.judgment.stop),
  ).length
  if (
    s.analysis?.summary &&
    !s.corrected &&
    !Object.keys(s.flags).length &&
    !Object.keys(s.issueFlags || {}).length
  )
    return s.analysis.summary
  if (!s.segments.some((c) => c.text)) return '没有可核对的转写。可先回放原片并补充文字，再分析具体内容。'
  return (
    (s.target?.mode === 'answer' ? '' : `汇报 ${clock(m.total)}。`) +
    (qa.length
      ? `提交了 ${qa.length} 轮回答。${answered ? '其中 ' + answered + ' 轮给出了具体说明。' : ''}`
      : '本场没有已提交的回答。') +
    (finds.length
      ? '建议先处理“' + finds[0].title + '”。'
      : '当前未定位到明确薄弱点，可以回放重点段落自行核对。')
  )
}
function previousFinding(s, old) {
  if (!old) return '原场次已删除或无法读取，仅保留本次记录。'
  if (old.version !== s.version) return '两场材料版本不同。请先核对改动，不把材料更新直接当作个人能力提升。'
  const now = s.segments.at(-1),
    then = old.segments.find((c) => c.id === s.target.segment)
  if (!then || !now || !now.text || !then.text) return '记录不足，暂不能判断是否改进。'
  if (now.kind === 'qa') {
    const type = now.judgment?.status
    if (type === 'project' && /已经说明/.test(now.judgment.reason))
      return '新回答说明了比较限制。原始对照实验仍需核实，表述变化与项目补证分开跟踪。'
    if (type === 'resolved' && then.judgment?.status !== 'resolved')
      return '本次给出了更具体的解释。请核对依据后再确认掌握程度。'
    if (type === 'resolved') return '两次回答均有具体解释，请核对是否更完整、简洁。'
  } else {
    const before = (then.to - then.from) / 1000,
      after = (now.to - now.from) / 1000
    return `本章用时由 ${before.toFixed(1)} 秒变为 ${after.toFixed(1)} 秒。请按原训练目标检查新表述是否完整。`
  }
  return '这次重练仍有待核实内容，请对照两段原话和证据。'
}
export async function report({
  s,
  project,
  docs,
  sessions,
  focusId,
  connection,
  auto,
  onBack,
  practice,
  update,
  remove,
}) {
  if (!s.confirmed) throw Error('请先确认结束整场答辩。')
  closeReview()
  const deck = docs.find((d) => d.id === s.deck) || docs[0]
  const previous = s.target?.sid ? sessions.find((x) => x.id === s.target.sid) : null
  let url = '',
    oldUrl = '',
    current = 0,
    anchor = 0,
    index = 0,
    screeningBusy = false,
    analyzingBusy = false,
    screenNotice = '',
    analysisNotice = '',
    playEnd = null,
    repairingMedia = false,
    selection = 0,
    holdUntil = 0,
    focusKey = ''
  const state = {
    destroy() {
      for (const id of ['player', 'old-play', 'new-play']) {
        const el = $(id)
        if (el) {
          el.pause()
          el.removeAttribute('src')
          el.load()
        }
      }
      if (url) URL.revokeObjectURL(url)
      if (oldUrl) URL.revokeObjectURL(oldUrl)
    },
  }
  open = state
  const main = $('main')
  main.innerHTML = '<div class="pending">正在打开本场记录…</div>'
  const connected = () => open === state
  const blob = await replayBlob(s)
  const old = previous ? await replayBlob(previous) : null
  if (!connected()) return
  if (blob) url = URL.createObjectURL(blob)
  if (old) oldUrl = URL.createObjectURL(old)
  const metrics = () => stats(s)
  const clips = () => sections(s)
  const issueKey = (f) => f.id + ':' + f.type
  const issues = () =>
    sectionResults(s, docs).filter(
      (f) => !['误判', '已解释'].includes(s.issueFlags?.[issueKey(f)] || s.flags?.[f.id]),
    )
  const foundFor = (id) =>
    issues()
      .filter((f) => f.id === id)
      .sort((a, b) => Number(issueKey(b) === focusKey) - Number(issueKey(a) === focusKey))
  const activeSection = () => clips()[index] || clips()[0]
  const selected = () => s.segments.find((t) => t.id === activeSection()?.ids[selection]) || s.segments[0]
  const original = previous?.segments.find((t) => t.id === s.target?.segment)
  const mainSec = () => s.segments.find((t) => t.kind === 'qa') || s.segments[0]
  const audited = latestById(project, s.version)?.audit
  const mode = s.settings.mode
  async function persist() {
    if (!connected() || !(await get('sessions', s.id))) return false
    await put('sessions', s)
    await update()
    return connected()
  }
  // Field-level merge: re-read the stored record before writing so concurrent
  // lanes (visual / analysis / correction) never overwrite each other's fields.
  async function patchSession(mutator) {
    const latest = await get('sessions', s.id)
    if (!connected() || !latest) return false
    mutator(latest)
    await put('sessions', latest)
    Object.assign(s, latest)
    await update()
    return connected()
  }
  function player(id, source, session) {
    if (!source)
      return `<div class="no-media">${session?.settings?.mode === 'text' ? '本场为文字练习，没有录制音视频。' : '没有可用录像。'}</div>`
    const element = session.settings.mode === 'video' ? 'video' : 'audio'
    return `<${element} id="${id}" controls playsinline preload="metadata" src="${source}"></${element}>`
  }
  function draw() {
    if (!connected()) return
    const m = metrics(),
      findings = issues()
    const gap = s.partial
      ? `<div class="notice">本场存在录制缺口。${s.gaps.map((x) => clock(x.from) + ' ' + esc(x.reason)).join('，')} ${s.missing?.length ? '缺少分片 ' + s.missing.join('、') : ''}。缺失区间不计入表现。</div>`
      : ''
    const qa = s.segments.filter((c) => c.kind === 'qa')
    const lanePill = (label, busy, done, local) =>
      `<span class="lane-pill${busy ? ' busy' : done ? ' done' : ''}">${busy ? '<span class="busy-spinner"></span>' : ''}${label} · ${busy ? '进行中' : done ? '已完成' : local ? '本地模式' : '待开始'}</span>`
    const screenLane = lanePill(
      '端侧姿态检查',
      screeningBusy,
      !!s.visual,
      s.settings.mode !== 'video' || !s.settings.vision,
    )
    const analysisLane = lanePill('云端分析师', analyzingBusy, !!s.analysis, !connection || !s.synced)
    const dualStatus = `<div class="dual-status">${screenLane}${analysisLane}</div>`
    main.innerHTML = `<div class="line between wrap review-heading"><div>
   ${btn('all-takes', icon('left') + '答辩记录', 'link')}
   <h1>${s.target ? '重练复盘' : '答辩复盘'}</h1>
   <p>${esc(project.title)} · V${s.versionNumber} · ${date(s.created)} · ${clock(s.duration)} · ${s.settings.people} 人</p></div>
   <div class="line wrap">${ib('remove-take', '删除本场', 'trash')}${btn('export-report', icon('save') + '导出报告', 'soft')}${btn('full-retry', icon('replay') + '完整再练', 'primary')}</div></div>
   ${gap}
   ${!s.synced ? `<div class="notice" id="sync-notice">本地留存，尚未完成同步。${btn('sync', '重试同步', 'link')}</div>` : ''}
   ${s.asrIncomplete ? '<div class="notice">部分转写没有完成，可回听原片后手动校对。</div>' : ''}
   <article class="judgment"><div class="line between wrap"><span class="kicker">${s.analysis ? 'AI 分析师' : '本地复盘'} · ${qa.length} 轮问答</span>
    ${dualStatus}
    <span class="line">${analyzingBusy ? '<span class="busy-spinner"></span>' : ''}<small id="analysis-state" role="status">${esc(analysisNotice)}</small>
     ${!analyzingBusy && connection && s.synced ? btn('analyze', '分析师复核', 'link') : ''}</span></div>
    <h2>${esc(issueText(s, findings, m))}</h2>
    <div class="problems">${findings
      .map((f, i) =>
        btn(
          'locate-issue',
          `<span class="problem-meta">${tag(statusTitle(f.type), f.type === 'project' ? 'amber' : f.type === 'resolved' ? 'emerald' : '')}<i>${clock(f.at)}</i></span><strong>${esc(f.title)}</strong>${icon('arrow')}`,
          'problem',
          i,
        ),
      )
      .join('')}</div>
    </article>
    ${
      s.target && s.target.mode !== 'full'
        ? `<article class="compare-takes"><small class="kicker">同一训练目标 · ${esc(s.target.goal)}</small>
    <h3>${esc(previousFinding(s, previous))}</h3>
    <div class="pair"><div><small>上次　${previous ? 'V' + previous.versionNumber + ' · ' + clock(original?.from) : '记录已移除'}</small>
    ${player('old-play', oldUrl, previous)}<p>${esc(original?.text || '无转写')}</p></div>
    <div><small>本次　V${s.versionNumber} · ${clock(mainSec()?.from)}</small>${player('new-play', url, s)}
    <p>${esc(mainSec()?.text || '无转写')}</p></div></div>
    ${oldUrl && url ? btn('compare', '从对应片段开始对比', 'soft') : ''}</article>`
        : ''
    }
    <article class="cinema-stage ${mode === 'text' ? 'text-only' : ''}" id="replay">
      ${mode === 'text' ? `<div class="text-review-note">${icon('file')}<div><b>文字练习复盘</b><small>本场未采集音视频，以下按当时材料、页码与文字记录进行审校。</small></div></div>` : ''}
      <div class="dual-monitors">
       ${mode === 'text' ? '' : `<div class="monitor"><div class="monitor-head"><b>现场录制回放</b><span class="line">${url ? btn('play-segment', icon('play') + '播放本段', 'soft') : ''}${url ? btn('save-video', '保存录像', 'link') : ''}</span></div>
        <div id="playback">${player('player', url, s)}</div><small id="media-warning" role="status"></small></div>`}
       <div class="monitor"><div class="monitor-head review-page"><small id="page-status"></small><span class="line">${ib('prev-page', '上一页', 'left')}${ib('next-page', '下一页', 'right')}</span></div>
        <div id="review-slide"></div></div>
      </div>
      <div class="timeline-bay">
       <div class="timeline-ruler"><span>00:00 开始</span>${s.qaAt != null ? `<span>${clock(s.qaAt)} 进入问答</span>` : ''}<span>${clock(s.duration)} 结束</span></div>
       <div class="timeline-track">${clips()
         .map(
           (c, i) =>
             `<button type="button" class="tl-seg ${c.kind} ${i === index ? 'active' : ''}" data-op="locate" data-key="${i}" style="flex: ${Math.max(1, c.to - c.from)} 1 0%" title="${esc(c.name)}"><span>${esc(c.name)}</span></button>`,
         )
         .join('')}</div>
       <div class="timeline-foot"><div class="timeline-markers"><span><i></i>${Math.max(0, s.pages.length - 1)} 次翻页</span><span class="cobalt"><i></i>${m.handoffs.length} 次成员交接</span><span class="amber"><i></i>${mode === 'text' ? s.cues.length + ' 段文字记录' : m.pauses.length + ' 处发言间隔'}</span></div>
        ${btn('change-section', icon('edit') + '编辑分段', 'link')}</div>
      </div>
    </article>
    <div class="review-inspector">
      <article class="catalog"><h3>章节与问答目录</h3><div class="catalog-list">${clips()
        .map((c, i) =>
          btn(
            'locate',
            `<small>${clock(c.from)}　${c.kind === 'talk' ? '汇报' : '问答'}</small><span>${esc(c.name)}</span>`,
            'chapter ' + (i === index ? 'active' : ''),
            i,
          ),
        )
        .join('')}</div></article>
      <article id="assessment"></article>
    </div>
    ${
      audited
        ? `<article class="stats"><h2>本场数据核验</h2><p>${esc(audited.summary)}</p>
     <small>按当时的材料版本复算。敏感性分析用于判断结论稳定性，请保留原始记录。</small></article>`
        : ''
    }
    ${details(m)}`
    bindPlayer()
    displayPage(pageAt(s, anchor))
    detail()
  }
  function details(m) {
    const screen = s.visual
    const visualLabels = {
      tilt: '头部持续歪斜，回看是否长时间歪头',
      away: '持续侧头偏离镜头，回看是否长时间看别处',
      down: '头部持续偏低，回看是否长时间低头读稿',
      lean: '身体或肩线持续倾斜，回看坐姿与镜头位置',
      hand_face: '手部持续靠近面部，回看是否撑脸、捂脸或遮挡',
      framing: '人体关键点不完整，回看是否坐得过近、过远或出画',
      unclear: '未稳定检测到人物，可能出画、遮挡或光线不足',
    }
    const visual =
      mode === 'text'
        ? '文字练习未采集画面，因此不包含画面分析。'
        : !url || mode !== 'video'
          ? '没有视频证据，跳过画面分析。'
        : s.partial
          ? '录像不完整，跳过画面判断。'
          : screen?.skipped ||
            (screen?.samples
              ? `本机检查 ${screen.samples} 个画面，覆盖至 ${clock(screen.to)}。${screen.pose ? '结合人脸与 33 点人体姿态，' : ''}只定位疑似片段，不判断情绪、身份或自信度。`
              : s.settings.vision
                ? '画面检查尚未完成。'
                : '本场未启用画面检查。')
    const qDuration = s.qaAt == null ? 0 : Math.max(0, s.duration - s.qaAt)
    return `<article class="stats">
      <div class="line between wrap"><h2>时间与表达</h2><small>按可用记录计算　·　${esc(s.judge)}</small></div>
      <div class="measurements">
      ${s.target?.mode === 'answer' ? '' : `<div><small>实际汇报 / 目标</small><b>${clock(m.total)} / ${clock(s.settings.talk * 60000)}</b></div>`}
      ${s.target?.mode === 'chapter' ? '' : `<div><small>问答 / 预算</small><b>${clock(qDuration)} / ${clock(s.settings.ask * 60000)}</b></div>`}
      <div><small>${mode === 'text' ? '发言语速（需语音）' : '有效发言语速'}</small><b>${mode === 'text' ? '未采集语音' : m.speed ? m.speed + ' 字/分钟' : '样本不足'}</b></div>
      <div><small>${mode === 'text' ? '口头语（需语音）' : '疑似口头语'}</small><b>${mode === 'text' ? '未采集语音' : m.fillers.length + ' 次' + (m.fillerRate ? ' · ' + m.fillerRate + ' 次/分' : '')}</b></div>
      <div><small>转写置信度</small><b>${mode === 'text' ? '未采集语音' : m.clarity != null ? m.clarity + '%' + (m.unclearCues.length ? ' · ' + m.unclearCues.length + ' 处待回听' : '') : '暂无转写样本'}</b></div>
      </div>
      <div class="pair details-pair"><div><h3>章节用时</h3>${m.pageTime.map((r) => `<div class="times-row"><span>${esc(r.title)}</span><b>${clock(r.seconds * 1000)} · ${r.pct}%</b><i style="width:${r.pct}%"></i></div>`).join('') || '<p>本次只练问答。</p>'}</div>
      ${
        mode === 'text'
          ? `<div><h3>文字记录</h3><p>共 ${s.cues.length} 段手动输入。选择上方章节即可核对原文、校对内容或针对该段重练。</p>${m.handoffs.map((h) => btn('seek', clock(h.at) + ' 交接到 ' + esc(h.who), 'cue', h.at)).join('')}</div>`
          : `<div><h3>待回听片段</h3><p>${m.pauses.length} 处发言间隔。静音本身无法说明忘词。</p>
      ${m.pauses
        .slice(0, 12)
        .map((f) =>
          btn(
            'seek',
            clock(f.at) + ' ' + f.label + ' ' + ((f.to - f.at) / 1000).toFixed(1) + ' 秒',
            'cue',
            f.at,
          ),
        )
        .join('')}
      ${m.fillers
        .slice(0, 10)
        .map((f) => btn('seek', clock(f.at) + '　' + esc(f.quote), 'cue', f.at))
        .join('')}
      ${m.paceAlerts.length ? `<h3>语速节奏波动</h3>${m.paceAlerts.map((p) => btn('seek', clock(p.at) + '　' + esc(p.title) + ' · ' + (p.pace === 'fast' ? '偏快（>240 字/分）' : '偏慢（<110 字/分）') + ' · 实测 ' + p.speed + ' 字/分', 'cue', p.at)).join('')}` : ''}
      ${m.unclearCues.length ? `<h3>低置信度片段</h3>${m.unclearCues.map((c) => btn('seek', clock(c.at) + '　识别置信度 ' + c.conf + '%　' + esc(c.quote), 'cue', c.at)).join('')}` : ''}
      ${m.handoffs.map((h) => btn('seek', clock(h.at) + ' 交接到 ' + esc(h.who) + (h.ms != null ? ' · 间隔约 ' + (h.ms / 1000).toFixed(1) + ' 秒' : ''), 'cue', h.at)).join('')}</div>`
      }</div>
      ${
        m.repeats.length
          ? `<h3>成员间相似讲解</h3><p>发言内容相似，建议回听确认是否必要。</p>${m.repeats
              .slice(0, 8)
              .map(
                (r) =>
                  `<div class="line">${btn('seek', clock(r.then) + ' 第一次', 'link', r.then)}${btn('seek', clock(r.at) + ' 再次讲解', 'link', r.at)}<small>${esc(r.text.slice(0, 60))}</small></div>`,
              )
              .join('')}`
          : ''
      }
      <h3>画面与覆盖范围</h3><p>${esc(visual)}</p>
      ${(screen?.ranges || []).map((x) => btn('seek', clock(x.from) + '–' + clock(x.to) + '　' + (visualLabels[x.kind] || '画面需要人工回看'), 'cue', x.from)).join('')}
      ${screen?.pose && screen.ranges?.length === 0 ? '<p class="vision-clear">未发现持续五秒以上的目标姿态片段。这不等于表现评价，短暂动作仍需结合完整录像判断。</p>' : ''}
      <details><summary>统计口径与限制</summary><p>${mode === 'text' ? '文字模式只统计实际用时、翻页、成员交接与手动输入。由于未采集语音，不计算发言语速、口头语或静音区间；内容重合度仅供回查，仍需结合原文判断。' : '按本机音量采样估计发言区间，排除评委播报。语速按转写字数除以有效发言分钟数估算，包含转写校对，排除手动补充文字。翻页、交接、标记演示和较长静音分别呈现。语音录制缺失时不估算语速。画面以约一秒一次取样，人脸与人体姿态均在本机处理，连续五秒以上才列为待核对。二维关键点会受遮挡、机位和演示动作影响，不推断心理状态，不用于评分。转写置信度由本机 Whisper 词级识别置信度按字数加权计算，受吐字清晰度与麦克风收音环境共同影响，仅用于定位低置信度片段回听，不作为主观评分。'}</p></details>
      <details><summary>完整问答与原始记录</summary>${s.segments.map((c) => `<div class="log-row"><b>${clock(c.from)} · ${esc(c.title)}</b><p>${esc(c.text || (mode === 'text' ? '暂无文字记录' : '暂无转写'))}</p>${c.before ? `<small>校对前　${esc(c.before)}</small>` : ''}</div>`).join('')}</details>
    </article>`
  }
  function bindPlayer() {
    const el = $('player')
    if (!el) return
    el.onloadedmetadata = () => {
      // MediaRecorder WebM often has no duration in its header. Chrome can
      // recover it by seeking past the end once, then returning to the clip.
      if (el.duration === Infinity) {
        repairingMedia = true
        const repaired = () => {
          if (!Number.isFinite(el.duration)) return
          el.removeEventListener('durationchange', repaired)
          repairingMedia = false
          el.currentTime = anchor / 1000
        }
        el.addEventListener('durationchange', repaired)
        el.currentTime = 10000000
      } else if (anchor) el.currentTime = anchor / 1000
    }
    el.onerror = () =>
      ($('media-warning').textContent = '当前浏览器无法解码这段录像。可尝试保存文件，时间轴和转写仍可查阅。')
    el.onseeking = () => {
      if (!repairingMedia) sync(el.currentTime * 1000)
    }
    el.ontimeupdate = () => {
      if (repairingMedia) return
      const ms = el.currentTime * 1000
      if (playEnd != null && ms >= playEnd) {
        el.pause()
        playEnd = null
        return
      }
      sync(ms)
    }
  }
  function displayPage(i) {
    current = Math.min(deck.pages.length - 1, Math.max(0, i))
    $('review-slide').innerHTML = slide(deck, current)
    $('page-status').textContent =
      `本场 V${s.versionNumber}　/　${deck.pages[current].loc} · ${deck.pages.length} 页`
  }
  function sync(ms) {
    if (!connected()) return
    anchor = ms
    const page = pageAt(s, ms)
    if (current !== page) displayPage(page)
    const n = clips().findIndex((c) => c.from <= ms && c.to > ms)
    if (ms + 30 < holdUntil) return
    holdUntil = 0
    if (n >= 0 && n !== index) {
      index = n
      selection = 0
      detail()
    }
  }

  function selectClip(i, play = false, offset = null, end = null) {
    const c = clips()[i]
    if (!c) return
    index = i
    selection = 0
    anchor = offset ?? c.from
    holdUntil = offset != null ? Math.min(c.to, c.from) : 0
    displayPage(pageAt(s, anchor))
    detail()
    const el = $('player')
    if (el) {
      el.pause()
      if (Number.isFinite(anchor)) el.currentTime = anchor / 1000
      playEnd = end
      if (play) el.play().catch(() => toast('请点击播放器中的播放键继续。'))
    }
  }
  function jump(ms, end = null, id = null) {
    const parts = clips()
    let i = parts.findIndex((c) => ms >= c.from && ms < c.to && (!id || c.ids.includes(id)))
    if (i < 0 && id) i = parts.findIndex((c) => c.ids.includes(id))
    selectClip(i < 0 ? index : i, !!url, url ? Math.max(0, ms - 1500) : ms, end)
    if (id && activeSection()?.ids.includes(id)) {
      selection = activeSection().ids.indexOf(id)
      detail()
    }
    $('replay').scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  function detail() {
    const t = selected(),
      clip = activeSection()
    if (!t || !clip) {
      $('assessment').innerHTML = '<p>暂无可回看的片段。</p>'
      return
    }
    document.querySelectorAll('.chapter').forEach((el, i) => el.classList.toggle('active', i === index))
    document.querySelectorAll('.tl-seg').forEach((el, i) => el.classList.toggle('active', i === index))
    const qa = t.kind === 'qa'
    const findings = foundFor(t.id)
    const finding = findings[0]
    const relevant = qa
      ? t.item.ref
      : finding?.ref || {
          file: deck.name,
          loc: deck.pages[t.page]?.loc,
          quote: deck.pages[t.page]?.text?.slice(0, 260),
        }
    const chain = qa ? s.segments.filter((x) => x.main === t.main) : []
    const peer = qa ? s.segments.find((x) => x.id === (t.item.talkId || finding?.related)) : null
    const cues = s.cues.filter((x) => x.segment === t.id)
    const trace = t.item?.case,
      following = nextClip(trace)
    const qOrigin = qa ? (t.parent ? '追加追问' : t.item.origin || t.item.tag) : '汇报'
    $('assessment').innerHTML = `<div class="line between wrap"><b>${esc(qOrigin)}　${clock(clip.from)}</b>
    ${btn('correct', '校对发言与成员', 'link')}</div>
    ${clip.ids.length > 1 ? `<select id="merged-parts" aria-label="合并片段内选择">${clip.ids.map((id, i) => opt(i, s.segments.find((x) => x.id === id).title, selection)).join('')}</select>` : ''}
    <h3>${esc(t.title)}</h3>
    ${t.unanswered ? '<small>结束前已提问，未提交作答。</small>' : ''}
    ${qa ? `<small>提问原因　${esc(t.reason || '核对项目陈述')}</small>` : ''}
    <div class="comparison">
     <div class="compare-block"><small class="kicker">现场逐字发言</small>
      <div class="spoken">${cues.map((c) => btn('seek', `<small>${clock(c.at)}　${esc(c.who)} · ${c.source === 'asr' ? '本机转录' : c.source === 'edited' ? '已校对' : '输入'}</small>${esc(c.text)}`, 'cue', c.at)).join('') || '<p>没有可读转写，点击“校对”可补充。</p>'}</div>
     </div>
     <div class="compare-block"><small class="kicker">原文依据与下次改进</small>
      ${qa ? `<div class="line wrap">${tag(s.flags[t.id] || statusTitle(finding?.type || t.judgment?.status), s.flags[t.id] ? '' : finding?.type === 'project' || t.judgment?.status === 'project' ? 'amber' : finding?.type === 'resolved' || t.judgment?.status === 'resolved' ? 'emerald' : '')}${t.parent ? tag('追问 ' + t.depth, 'neutral') : ''}</div>` : ''}
      ${trace ? btn('case-source', esc(sourceTag(trace)) + ' ↗', 'link') : ''}
      ${
        trace?.after
          ? `<details><summary>同题对照</summary>
      <p>原片相邻发言　${esc(trace.after)}</p><small>相邻发言供对照，不能直接认定为正确回答。</small>
      ${following ? `<p>下一条提问　${esc(following.q)}</p>${btn('clip-next', '练习下一问', 'soft')}` : ''}</details>`
          : ''
      }
      ${t.item?.a ? `<details><summary>核对历史回答</summary><p>${esc(t.item.a)}</p></details>` : ''}
      ${
        findings.length > 1
          ? `<div class="line wrap">${findings
              .slice(1)
              .map((f) => btn('other-finding', '也看看 · ' + statusTitle(f.type), 'link', issueKey(f)))
              .join('')}</div>`
          : ''
      }
      ${
        finding
          ? `<h3>${esc(finding.title)}</h3><p>${esc(finding.impact)}</p><p><b>下一次　</b>${esc(finding.action)}</p>`
          : qa
            ? `<p>${esc(t.judgment?.reason || '还需要回听。')}</p>`
            : ''
      }
      ${[relevant, qa ? t.item.other : null]
        .filter((x) => x?.quote)
        .map(
          (ref) => `<div class="cite"><span>${esc(ref.file)} · ${esc(ref.loc)}</span>${esc(ref.quote)}</div>`,
        )
        .join('')}
     </div>
    </div>
    ${
      qa
        ? `<div class="line wrap evidence-buttons">
      ${peer ? btn('locate-id', clock(peer.from) + ' 汇报', 'soft', peer.id) : ''}
      ${chain.map((c) => btn('locate-id', clock(c.from) + ' ' + (c.parent ? '追问 ' + c.depth : '原题'), 'soft', c.id)).join('')}
    </div>`
        : ''
    }
    <div class="line wrap">${btn('retry-piece', icon('replay') + (qa ? '重答这道题' : '重讲这一章'), 'primary')}
    ${qa ? btn('retry-variant', '换个问法', 'link') : ''}
    ${btn('flag', s.flags[t.id] ? '修改核对标记' : '标记误判', 'link')}</div>`
    if ($('merged-parts'))
      $('merged-parts').onchange = (e) => {
        selection = +e.target.value
        detail()
      }
  }
  async function runScreen() {
    if (screeningBusy) return
    if (!(s.settings.vision && s.settings.mode === 'video' && !s.visual && !s.partial)) return
    screeningBusy = true
    screenNotice = '正在本机检查画面…'
    if (connected()) draw()
    try {
      const visual = await studio(s, 'screen', {})
      await patchSession((latest) => {
        latest.visual = visual
      })
      screenNotice = '画面检查完成。'
    } catch {
      await patchSession((latest) => {
        latest.visual = { skipped: '本机未能判断画面，未评价镜头表现。' }
      })
      screenNotice = '画面检查不可用，未评价镜头表现。'
    } finally {
      screeningBusy = false
      if (connected()) draw()
    }
  }
  async function runReport() {
    if (analyzingBusy) return
    if (!(connection && s.segments.some((c) => c.text))) {
      analysisNotice = connection ? '转写不足，未向分析师发送材料。' : '本地分析已完成。'
      if (connected()) draw()
      return
    }
    analyzingBusy = true
    try {
      for (;;) {
        analysisNotice = 'AI 分析师正在核实本场记录…'
        if (connected()) draw()
        // Correction may land while the request is in flight; remember the
        // revision we sent so a stale reply can be discarded and re-run.
        const reqRev = s.revision
        const m = metrics()
        // Segments corrected since the last full analysis (older records kept a single dirtyId).
        const dirty = [...new Set([...(s.dirty || []), ...(s.dirtyId ? [s.dirtyId] : [])])]
        const dirtyMains = new Set(
          s.segments.filter((c) => dirty.includes(c.id) && c.main).map((c) => c.main),
        )
        const segments = s.segments
          .filter((c) => !dirty.length || dirty.includes(c.id) || dirtyMains.has(c.main))
          .map((c) => ({
            id: c.id,
            question: c.q,
            text: c.text.slice(0, 1800),
            page: c.page + 1,
            from: c.from,
            to: c.to,
            why: c.reason,
          }))
          .slice(0, 90)
        const result = await studio(s, 'report', {
          material: materialText(docs).slice(0, 16000),
          segments,
          revision: s.revision,
          connection,
          metrics: {
            talk: m.total,
            voice: m.voice,
            transcriptionConfidence: m.clarity,
            paceAlerts: m.paceAlerts.length,
            fillers: m.fillers.length,
            limits: [s.settings.talk, s.settings.ask],
            partial: s.partial,
          },
        })
        if (!connected()) return
        if (reqRev !== s.revision) continue
        const matches = (result.findings || []).filter(
          (f) =>
            f.quote?.length >= 5 &&
            segments.some((c) => c.id === f.segment && norm(c.text).includes(norm(f.quote))),
        )
        // A partial pass only patches findings; without a prior full report everything is rebuilt.
        await patchSession((latest) => {
          if (dirty.length && latest.analysis) {
            latest.analysis.findings = [
              ...latest.analysis.findings.filter((f) => !segments.some((x) => x.id === f.segment)),
              ...matches,
            ]
          } else latest.analysis = { summary: result.summary, findings: matches }
          latest.dirty = []
          delete latest.dirtyId
        })
        analysisNotice = matches.length
          ? '已核对 ' + matches.length + ' 处引文。'
          : '分析师未返回可核对的发现，保留本地线索。'
        return
      }
    } catch (err) {
      analysisNotice = '分析未完成，保留本地结果。' + err.message
    } finally {
      analyzingBusy = false
      if (connected()) draw()
    }
  }
  async function analyze() {
    if (!s.confirmed || !connected()) return
    if (!s.synced) {
      analysisNotice = '已保留本地复盘，等待同步。'
      draw()
      return
    }
    await Promise.allSettled([runScreen(), runReport()])
  }
  function editSection() {
    const c = activeSection(),
      items = clips()
    if (!c) return
    const edge = items[index + 1]
    const joinable = edge?.kind === c.kind
    modal(
      '编辑复盘分段',
      `<label>片段名称<input name="name" value="${esc(c.name)}" required maxlength="300"></label>
    <small>${clock(c.from)} 至 ${clock(c.to)}，只调整回看目录，原始录像和事件不变。</small>
    <label>操作<select name="how" id="edit-type"><option value="name">仅改名</option>
    <option value="split">拆成两段</option>
    ${joinable ? '<option value="merge">与下一段合并</option><option value="border">移动与下一段的分界</option>' : ''}
    <option value="reset">恢复原始分段</option></select></label>
    <label hidden id="change-range">分界时间 <output id="position"></output><input type="range" name="where" min="${c.from + 200}" max="${c.to - 200}" step="100" value="${Math.round((c.from + c.to) / 2)}"></label>`,
      async (a) => {
        const copy = structuredClone(items)
        copy[index].name = a.name.trim()
        const where = +a.where
        if (a.how === 'split') s.chapters = splitAt(copy, index, where)
        else if (a.how === 'merge') s.chapters = mergeAt(copy, index)
        else if (a.how === 'reset') {
          delete s.chapters
          index = 0
        } else {
          if (a.how === 'border') {
            if (where <= c.from || where >= edge.to) throw Error('请保留足够的回看时间。')
            copy[index].to = where
            copy[index + 1].from = where
          }
          s.chapters = copy
        }
        selection = 0
        await persist()
        draw()
      },
    )
    const slider = document.querySelector('#panel input[type=range]')
    function updateSlider() {
      $('position').textContent = (+slider.value / 1000).toFixed(1) + ' 秒'
    }
    $('edit-type').onchange = (e) => {
      $('change-range').hidden = !['split', 'border'].includes(e.target.value)
      slider.max = (e.target.value === 'border' ? edge.to : c.to) - 200
      slider.value = e.target.value === 'border' ? c.to : (c.from + c.to) / 2
      updateSlider()
    }
    slider.oninput = updateSlider
  }
  function retry(variant = false) {
    const t = selected()
    if (!t) return
    const qa = t.kind === 'qa',
      f = foundFor(t.id)[0]
    const q = variant ? `换一个具体场景说明：${t.item.follow || t.q}` : t.q
    practice({
      mode: qa ? 'answer' : 'chapter',
      sid: s.id,
      segment: t.id,
      item: t.item,
      question: q,
      page: t.page,
      goal: f?.title || t.title,
      action: f?.action || t.judgment?.action || '只练习这一部分，保留原始记录。',
    })
  }
  Object.assign(actions, {
    'all-takes': onBack,
    'remove-take': remove,
    'case-source': () => viewOrigin(selected().item.case),
    'clip-next': () => {
      const item = nextClip(selected().item.case)
      if (item)
        practice({
          mode: 'answer',
          item: {
            kind: 'case',
            tag: '片段提问',
            case: item,
            origin: '历史字幕',
            q: item.q,
            key: item.id,
            hint: item.hint,
            follow: '请说明依据。',
          },
          question: item.q,
          page: selected().page,
          goal: item.q,
          action: item.hint,
        })
    },
    'full-retry': () =>
      practice({
        mode: 'full',
        sid: s.id,
        goal: '完整再练',
        action: '使用项目当前材料。上次已解释的问题降低优先级。',
      }),
    'retry-piece': () => retry(false),
    'retry-variant': () => retry(true),
    locate: (i) => selectClip(+i),
    seek: (ms) => jump(+ms),
    'locate-id': (id) => {
      const c = s.segments.find((x) => x.id === id)
      if (c) jump(c.from, c.to, c.id)
    },
    'other-finding': (key) => {
      focusKey = key
      detail()
    },
    'locate-issue': (i) => {
      const f = issues()[+i]
      if (f) {
        const c = s.segments.find((x) => x.id === f.id)
        focusKey = issueKey(f)
        jump(f.at, c?.to, c?.id)
      }
    },
    'prev-page': () => displayPage(current - 1),
    'next-page': () => displayPage(current + 1),
    'change-section': editSection,
    'play-segment': () => {
      if (!url) return toast('本段没有录制文件。')
      selectClip(index, true, null, activeSection().to)
    },
    'save-video': () =>
      download('答辩-' + s.id.slice(0, 8) + (s.mime?.includes('mp4') ? '.mp4' : '.webm'), blob),
    compare: () => {
      for (const [key, c] of [
        ['old-play', original],
        ['new-play', mainSec()],
      ]) {
        const el = $(key)
        if (!el || !c) continue
        el.currentTime = c.from / 1000
        el.ontimeupdate = () => {
          if (el.currentTime >= c.to / 1000) el.pause()
        }
      }
      const oldPlayer = $('old-play'),
        newPlayer = $('new-play')
      if (oldPlayer && original) {
        oldPlayer.ontimeupdate = () => {
          if (oldPlayer.currentTime >= original.to / 1000) {
            oldPlayer.pause()
            oldPlayer.ontimeupdate = null
            newPlayer?.play().catch(() => {})
          }
        }
        oldPlayer.play().catch(() => {})
      } else newPlayer?.play().catch(() => {})
    },
    flag: () => {
      const t = selected()
      const records = sectionResults(s, docs).filter((f) => f.id === t.id)
      const current = foundFor(t.id)[0]
      const multiple = records.length > 1 || records.some((f) => s.issueFlags?.[issueKey(f)])
      const keys = multiple ? records.map((f) => issueKey(f)) : [t.id]
      const flags = multiple ? (s.issueFlags ??= {}) : s.flags
      const options = ['待复核', '误判', '已解释', '待补材料', '恢复原判断']
      modal(
        '核对本段判断',
        `<p>原始判断和录像都会保留。</p>
        ${multiple ? `<label>要核对的发现<select name="which">${records.map((f) => opt(issueKey(f), f.title, current && issueKey(current))).join('')}</select></label>` : ''}
        <label>人工核对<select name="flag">${options.map((x) => opt(x, x, flags[multiple && current ? issueKey(current) : keys[0]])).join('')}</select></label>`,
        async (a) => {
          const key = a.which || t.id
          if (a.flag === '恢复原判断') delete flags[key]
          else flags[key] = a.flag
          await persist()
          draw()
        },
      )
      if (multiple) {
        const form = $('dialog-form')
        form.elements.which.onchange = () => {
          form.elements.flag.value = flags[form.elements.which.value] || '待复核'
        }
      }
    },
    correct: () => {
      const t = selected()
      const people = [
        '成员未确认',
        ...Array.from({ length: s.settings.people }, (_, i) => s.settings.names[i] || '成员 ' + (i + 1)),
      ]
      const existing = s.cues.filter((x) => x.segment === t.id)
      if (!existing.length)
        existing.push({ text: t.text || '', at: t.answerAt ?? t.from, who: '成员未确认', segment: t.id })
      modal(
        '校对发言与成员',
        `<p>仅更新受影响的片段和关联问答。保留初始转写。</p>
        ${existing
          .map(
            (c, i) => `<label>${clock(c.at)}　发言人<select name="who${i}">${Array.from(
              new Set(people.concat(c.who)),
            )
              .map((n) => opt(n, n, c.who))
              .join('')}</select></label>
         <textarea name="word${i}" maxlength="12000">${esc(c.text)}</textarea>`,
          )
          .join('')}`,
        async (a) => {
          const word = existing.map((_, i) => a['word' + i].trim())
          const who = existing.map((_, i) => a['who' + i])
          await patchSession((latest) => {
            const seg = latest.segments.find((x) => x.id === t.id)
            seg.before ??= seg.text
            latest.originalCues ??= structuredClone(latest.cues)
            latest.cues = latest.cues.filter((x) => x.segment !== t.id)
            existing.forEach((c, i) => {
              if (word[i]) latest.cues.push({ ...c, text: word[i], who: who[i], source: 'edited' })
            })
            latest.cues.sort((x, y) => x.at - y.at)
            seg.text = segmentText(latest, seg.id)
            seg.skipped = false
            seg.unanswered = !seg.text && seg.kind === 'qa'
            latest.segments.forEach((x, i) => {
              if (x.kind === 'qa' && x.main === seg.main)
                x.judgment = evaluateAnswer(x, latest.segments.slice(0, i))
            })
            latest.revision = (latest.revision || 0) + 1
            latest.dirty = [...new Set([...(latest.dirty || []), ...(latest.dirtyId ? [latest.dirtyId] : []), seg.id])]
            delete latest.dirtyId
            latest.corrected = true
          })
          draw()
          if (connection && s.synced) analyze()
        },
        '保存并重算',
      )
    },
    sync: async () => {
      await syncTake(s)
      analysisNotice = s.synced ? '已完成同步。' : '暂时无法连接本机服务。'
      draw()
    },
    analyze,
    'export-report': () =>
      download(
        project.title + '-复盘.txt',
        [
          project.title + ' · V' + s.versionNumber,
          date(s.created),
          issueText(s, issues(), metrics()),
          ...issues().map((f) => `${clock(f.at)} ${f.title}\n${f.quote}\n${f.action}`),
          ...s.segments.map(
            (c) => `${clock(c.from)}–${clock(c.to)} ${c.title}\n${c.text || '无转写'}\n${c.reason || ''}`,
          ),
        ].join('\n\n'),
      ),
  })
  draw()
  if (!s.synced) {
    const pending = pendingSync(s.id)
    if (pending) {
      ;(async () => {
        await pending.catch(() => {})
        if (!connected()) return
        const latest = await get('sessions', s.id)
        if (latest) Object.assign(s, latest)
        draw()
        if (auto && s.synced) analyze()
      })()
    }
  }
  if (auto) analyze()
  if (focusId) {
    const n = clips().findIndex((c) => c.ids.includes(focusId))
    if (n >= 0) {
      selectClip(n)
      selection = activeSection().ids.indexOf(focusId)
      detail()
      $('replay').scrollIntoView({ block: 'start' })
    }
  }
}
