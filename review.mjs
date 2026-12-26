import { indexClips, clipCues, chapterRange, comparisonClip } from './practice.mjs'
import {
  handoffs, modelLabel, modelJournal, modelMaterial, analystTurns, exportLog, logStep, verifiedFindings,
  retestContext, verifyRetest, retestOutcome,
} from './coaching.mjs'
import { $, actions, btn, ib, icon, esc, clock, opt, tag, modal, date, download, toast } from './ui.mjs'
import { slide } from './ui.mjs'
import { replayBlob, studio, latestById, updateSession, get } from './library.mjs'
import {
  stats,
  sectionResults,
  evaluateAnswer,
  segmentText,
  pageAt,
  statusTitle,
  analystConcern,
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
    (s.chapters && indexClips(s, s.chapters)) ||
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
  const left = old.goalMs ? 100 * Math.round(old.goalMs * (value-old.from)/(old.to-old.from)/100) : 0
  if (!Number.isFinite(value) || value < old.from + 200 || value > old.to - 200)
    throw Error('请选在本段内，前后至少留 0.2 秒。')
  return [
    ...chapters.slice(0, i),
    { ...old, to: value, goalMs: left },
    { ...old, goalMs: (old.goalMs || 0) - left, id: crypto.randomUUID(), from: value, name: old.name + ' · 后段' },
    ...chapters.slice(i + 1),
  ]
}
export function mergeAt(chapters, i) {
  const a = chapters[i],
    b = chapters[i + 1]
  if (!b || b.kind !== a.kind) throw Error('只能合并相邻的同类片段。')
  return [
    ...chapters.slice(0, i),
    { ...a, goalMs: a.goalMs && b.goalMs ? a.goalMs + b.goalMs : 0, to: b.to, ids: [...new Set([...a.ids, ...b.ids])], name: a.name + ' / ' + b.name },
    ...chapters.slice(i + 2),
  ]
}
function issueText(s, finds, m) {
  const qa = s.segments.filter((c) => c.kind === 'qa' && !c.unanswered)
  const answered = qa.filter((c) => c.judgment?.status === 'resolved' && !analystConcern(s, c)).length
  if (
    s.analysis?.summary &&
    (!s.corrected || s.analysis.revision === s.revision) &&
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
  const now = s.target.mode === 'chapter' ? { from: 0, to: s.talkEnd ?? s.duration,
    text: s.segments.map(t => t.text).join(' ').trim() } : s.segments.at(-1),
    then = comparisonClip(old, s.target)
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
    conversation = false,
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
  const original = comparisonClip(previous, s.target)
  const mainSec = () => s.target?.mode === 'chapter'
    ? { from: 0, to: s.talkEnd ?? s.duration, text: s.segments.map(t => t.text).join(' ') }
    : s.segments.find((t) => t.kind === 'qa') || s.segments[0]
  const audited = latestById(project, s.version)?.audit
  const mode = s.settings.mode
  async function persist() {
    return patchSession((row) => {
      row.chapters = s.chapters
      row.flags = s.flags
      row.issueFlags = s.issueFlags
    })
  }
  async function patchSession(mutator) {
    if (!connected()) return false
    const latest = await updateSession(s.id, mutator)
    if (!latest || !connected()) return false
    Object.assign(s, latest)
    await update()
    return connected()
  }
  function journalPanel() {
    const log = exportLog(s)
    const actions = { new: '新题', follow: '追问', finish: '结束' }
    const turns = log.turns.filter((t) => t.kind === 'qa')
    return `<details class="turn-journal" id="turn-journal"><summary>问答日志 · ${turns.length} 轮 · ${log.events.length} 条事件</summary>
      <div class="line between wrap"><small>现场评委　${esc(s.judge)}　会后分析师　${esc(s.analyst || '未记录')}　校对版本 ${s.revision || 0}</small>
      ${btn('export-log', '导出 JSON 日志', 'soft')}</div>
      <p>日志含原话、校对前文本与材料引文，保存在本浏览器。分享前请核对内容。</p>
      ${log.coverage ? `<p>会后模型收到 ${log.coverage.included} / ${log.coverage.total} 个片段，其中 ${log.coverage.shortened} 个只提供节选。本机保留完整记录。</p>` : ''}
      ${turns.map((t, i) => `<section class="journal-turn"><div class="line wrap"><b>第 ${i + 1} 轮 · ${t.parent ? '追问 ' + t.depth : '新题'}</b>
        <small>第 ${t.page} 页 · ${esc(t.by || '未记录')} · ${esc(t.speakers.join('、'))}</small>
        ${btn('locate-id', clock(t.from) + ' 定位', 'link', t.id)}</div>
        <p>${esc(t.question)}</p><blockquote>${esc(t.text || (t.skipped ? '跳过' : '未作答'))}</blockquote>
        ${t.beforeCorrection != null ? `<details><summary>查看校对前原话</summary><p>${esc(t.beforeCorrection)}</p></details>` : ''}
        <small>${esc(t.correction || statusTitle(t.status))} · ${esc(t.reason)} ${esc(t.action)}</small>
        ${[t.ref, t.other].filter(Boolean).map((r) => `<p class="journal-ref">${esc(r.file)} · ${esc(r.loc)}　${esc(r.quote)}</p>`).join('')}
      </section>`).join('')}
      <h3>端云决策记录</h3>
      ${log.events.map((e) => `<div class="journal-event"><small>#${e.seq}　${clock(e.at)} · 校对版 ${e.revision}</small><div><b>${esc(e.event)}</b>　${esc(e.model || '')}
        ${e.ms != null ? ' · ' + e.ms + ' ms' : ''} ${e.proposed ? ' · ' + esc(actions[e.proposed] || e.proposed) : ''}${e.chosen ? ' → ' + esc(actions[e.chosen] || e.chosen) : ''}
        <small>${esc([e.question, e.anchor || e.quote, e.status ? statusTitle(e.status) : '', e.reason, e.action].filter(Boolean).join(' · '))}</small></div></div>`).join('') || '<p>这场旧记录没有决策事件，可通过上方问答查看原话。</p>'}
    </details>`
  }
  function retestPanel() {
    if (!s.target?.retest) return ''
    const result = retestOutcome(s, previous)
    const evidence = s.target.evidence
    const review = s.analysis?.retest
    return `<article class="retest-result"><div class="line between wrap"><h2>整改复测 · ${esc(result.label)}</h2>
      ${result.ready ? btn('confirm-retest', '核对并确认', 'primary') : result.passed ? btn('undo-retest', '撤销确认', 'link') : ''}</div>
      <p>${esc(result.detail)}</p><small>整改要求　${esc(s.target.action)}</small>
      ${evidence ? `<div class="cite"><span>V${s.versionNumber} · ${esc(evidence.file)} · ${esc(evidence.loc)} · ${evidence.changed ? '文字有变化' : '原有材料'}</span>${esc(evidence.quote)}</div>` : ''}
      ${review && retestContext(s, previous) ? `<div class="retest-source"><b>分析师复核 · 已校验原文</b>
        <p>上次　${esc(review.beforeQuote)}</p><p>本次　${esc(review.answerQuote)}</p>
        ${review.materialQuote ? `<p>依据　${esc(review.materialQuote)}</p>` : ''}<small>${esc(review.reason)}</small></div>` : ''}
    </article>`
  }
  function player(id, source, session) {
    if (!source)
      return `<div class="no-media">${session?.settings?.mode === 'text' ? '本场为文字练习，没有录制音视频。' : '没有可用录像。'}</div>`
    const element = session.settings.mode === 'video' ? 'video' : 'audio'
    return `<${element} id="${id}" controls playsinline preload="metadata" src="${source}"></${element}>`
  }
  function draw() {
    if (!connected()) return
    const journalOpen = $('turn-journal')?.open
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
   <article class="judgment"><div class="line between wrap"><span class="kicker">${s.analysis?.findings?.length ? 'AI 分析师' : '本地复盘'} · ${qa.length} 轮问答</span>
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
    ${s.analysis?.coverage && (s.analysis.coverage.included < s.analysis.coverage.total || s.analysis.coverage.shortened)
      ? `<div class="notice">本次分析使用了转写节选，覆盖 ${s.analysis.coverage.included} / ${s.analysis.coverage.total} 个片段。完整原话请查阅问答日志。</div>` : ''}
    ${retestPanel()}
    ${journalPanel()}
    ${
      s.target && s.target.mode !== 'full'
        ? `<article class="compare-takes"><small class="kicker">同一训练目标 · ${esc(s.target.goal)}</small>
    <h3>${s.target?.retest ? '对照两次回答 · V' + (previous?.versionNumber || '—') + ' → V' + s.versionNumber : esc(previousFinding(s, previous))}</h3>
    <div class="pair"><div><small>上次　${previous ? 'V' + previous.versionNumber + ' · ' + clock(original?.from) : '记录已移除'}</small>
    ${player('old-play', oldUrl, previous)}<p>${esc(original?.text || '无转写')}</p></div>
    <div><small>本次　V${s.versionNumber} · ${clock(mainSec()?.from)}</small>${player('new-play', url, s)}
    <p>${esc((s.target?.retest ? s.segments.filter((c) => c.kind === 'qa').map((c) => c.text).join(' ') : mainSec()?.text) || '无转写')}</p></div></div>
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
      <article class="catalog"><div class="line between wrap"><h3>章节与问答目录</h3>
        ${qa.length ? btn('toggle-transcript', conversation ? '章节目录' : '逐轮对话', 'link') : ''}</div>
        <div id="clip-list" class="catalog-list" ${conversation ? 'hidden' : ''}>${clips()
        .map((c, i) =>
          btn(
            'locate',
            `<small>${clock(c.from)}　${c.kind === 'talk' ? '汇报' : '问答'}</small><span>${esc(c.name)}</span>`,
            'chapter ' + (i === index ? 'active' : ''),
            i,
          ),
        )
        .join('')}</div>
        <div id="dialogue-list" ${conversation ? '' : 'hidden'}>${qa.map(t => {
          const replies = s.cues.filter(c => c.segment === t.id)
          return btn('locate-id', `<small>评委 · ${clock(t.from)}</small>${esc(t.q)}`, 'bubble', t.id) +
            (replies.map(c => btn('play-line', `<small>${esc(c.who || '答辩人')} · ${clock(c.at)}</small>${esc(c.text)}`,
              'bubble speaker', s.cues.indexOf(c))).join('') || '<small>未记录到回答</small>')
        }).join('')}</div></article>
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
    if (journalOpen) $('turn-journal').open = true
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
    const transfers = handoffs(s)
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
      <div><small>转写置信度${s.settings.speechEngine ? ' · ' + esc(s.settings.speechEngine) : ''}</small><b>${mode === 'text' ? '未采集语音' : m.clarity != null ? m.clarity + '%' + (m.unclearCues.length ? ' · ' + m.unclearCues.length + ' 处待回听' : '') : s.settings.speechEngine === 'SenseVoice' ? '当前模型未提供' : '暂无转写样本'}</b></div>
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
      ${transfers.length ? `<h3>交接回看</h3>
      <p>用最后一次检测到的发声估计等待时长。同期姿态来自会后画面检查，仅辅助回看。</p>
      ${transfers.map(e => btn('seek', esc([clock(e.at),e.event,e.source,
        e.waitMs == null ? '' : '约 ' + (e.waitMs/1000).toFixed(1) + ' 秒',
        ...e.visual.map(k => visualLabels[k] || '检查画面')].filter(Boolean).join(' · ')),
        'cue',e.lastVoice ?? e.at)).join('')}` : ''}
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
  function jump(ms, end = null, id = null, context = true) {
    const parts = clips()
    let i = parts.findIndex((c) => ms >= c.from && ms < c.to && (!id || c.ids.includes(id)))
    if (i < 0 && id) i = parts.findIndex((c) => c.ids.includes(id))
    selectClip(i < 0 ? index : i, !!url, url && context ? Math.max(0, ms - 1500) : ms, end)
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
    const cues = clipCues(s, clip).filter(x => x.segment === t.id)
    const trace = t.item?.case,
      following = nextClip(trace)
    const qOrigin = qa ? (t.parent ? '追加追问' : t.item.origin || t.item.tag) : '汇报'
    $('assessment').innerHTML = `<div class="line between wrap"><b>${esc(qOrigin)}　${clock(clip.from)}</b>
    ${btn('correct', '校对发言与成员', 'link')}</div>
    ${clip.ids.length > 1 ? `<select id="merged-parts" aria-label="合并片段内选择">${clip.ids.map((id, i) => opt(i, s.segments.find((x) => x.id === id).title, selection)).join('')}</select>` : ''}
    <h3>${esc(clip.name)}</h3>
    <div class="clip-budget"><b>本段 ${((clip.to-clip.from)/1000).toFixed(1)} 秒</b>
      ${clip.goalMs ? tag('目标 ' + +(clip.goalMs/1000).toFixed(1) + ' 秒', clip.to-clip.from > clip.goalMs ? 'amber' : 'emerald') : ''}
      ${!qa ? `<small>第 ${chapterRange(s,clip).pages.map(p => p+1).join(' → ')} 页 · ${issues().filter(f => clip.ids.includes(f.id)).length} 条关联提示</small>` : ''}</div>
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
    ${qa ? btn('retry-variant', '换个问法', 'link') + btn('retest', '用当前材料复测', 'soft', s.id + ':' + t.id) : ''}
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
        const invalidated = !!s.baselineInvalidated
        const m = metrics()
        const { segments, coverage } = analystTurns(s)
        const retest = retestContext(s, previous)
        const result = await studio(s, 'report', {
          material: modelMaterial(docs, segments.at(-1)?.page - 1, 16000),
          contest: project.contest, version: s.versionNumber, retest, baselineId: retest ? previous.id : null,
          journal: modelJournal(s, 36), segments, coverage, revision: s.revision, connection,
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
        const matches = verifiedFindings(result, segments)
        const review = verifyRetest(result, retest, segments)
        const saved = await patchSession((latest) => {
          if (latest.revision !== reqRev || !!latest.baselineInvalidated !== invalidated) return false
          // Never replace a local conclusion with a free-form summary lacking citations.
          latest.analysis = {
            summary: coverage.included === coverage.total && matches.length && typeof result.summary === 'string' &&
              matches.length === result.findings.length && !latest.segments.some((c) =>
                c.judgment?.status === 'project' || (c.judgment?.status === 'resolved' &&
                  matches.some((m) => m.segment === c.id && m.type !== 'resolved')))
              ? result.summary.slice(0, 400) : '',
            findings: matches, retest: review, coverage, revision: reqRev,
          }
          latest.analyst = modelLabel(connection)
          latest.dirty = []
          delete latest.dirtyId
          logStep(latest, latest.duration, '会后复核', {
            model: latest.analyst, reason: '核对通过 ' + matches.length + ' 条引文。' +
              (review ? '已关联两次回答。' : retest ? '未取得完整复测引文，保留本地判断。' : ''),
          })
        })
        if (!saved) return
        analysisNotice = review ? '已核对复测引文。' : matches.length
          ? '已核对 ' + matches.length + ' 处引文。'
          : '分析师未返回可核对的发现，保留本地线索。'
        return
      }
    } catch (err) {
      analysisNotice = '分析未完成，保留本地结果。' + err.message
      await patchSession((latest) => {
        logStep(latest, latest.duration, '分析失败', { model: modelLabel(connection), reason: '保留本地结果，允许重试。' })
      }).catch(() => {})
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
    ${c.kind === 'talk' ? `<label>重讲目标（秒，可留空）<input name="goal" type="number" min="0.1" max="7200" step="0.1" value="${c.goalMs ? +(c.goalMs/1000).toFixed(1) : ''}"></label>` : ''}
    <small>${clock(c.from)} 至 ${clock(c.to)}，只调整回看目录，原始录像和事件不变。</small>
    <label>操作<select name="how" id="edit-type"><option value="name">仅改名</option>
    <option value="split">拆成两段</option>
    ${joinable ? '<option value="merge">与下一段合并</option><option value="border">移动与下一段的分界</option>' : ''}
    <option value="reset">恢复原始分段</option></select></label>
    <label hidden id="change-range">分界时间 <output id="position"></output><input type="range" name="where" min="${c.from + 200}" max="${c.to - 200}" step="100" value="${Math.round((c.from + c.to) / 2)}"></label>`,
      async (a) => {
        const copy = structuredClone(items)
        copy[index].name = a.name.trim()
        copy[index].goalMs = Math.round(Number(a.goal || 0)*1000)
        const where = +a.where
        if (a.how === 'split') s.chapters = splitAt(copy, index, where)
        else if (a.how === 'merge') s.chapters = mergeAt(copy, index)
        else if (a.how === 'reset') {
          delete s.chapters
          index = 0
        } else {
          if (a.how === 'border') {
            if (where < c.from + 200 || where > edge.to - 200) throw Error('请保留足够的回看时间。')
            copy[index].to = where
            copy[index + 1].from = where
          }
          s.chapters = copy
        }
        if (s.chapters) s.chapters = indexClips(s, s.chapters)
        selection = 0
        anchor = clips()[index].from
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
      page: qa ? t.page : chapterRange(s,activeSection()).pages[0],
      range: qa ? undefined : chapterRange(s,activeSection()),
      goal: qa ? f?.title || t.title : activeSection().name,
      action: f?.action || t.judgment?.action || '只练习这一部分，保留原始记录。',
    })
  }
  Object.assign(actions, {
    'all-takes': onBack,
    'export-log': () => download(project.title + '-问答日志.json', new Blob(
      [JSON.stringify(exportLog(s), null, 2)], { type: 'application/json;charset=utf-8' })),
    'confirm-retest': () => modal('确认整改结果',
      '<p>请核对前后回答与材料，说明本次解决了什么问题。确认只对本次材料和校对版本生效。</p><label>核对依据<textarea name="note" required maxlength="500" rows="3"></textarea></label>',
      async ({ note }) => {
        if (!note.trim()) throw Error('请填写核对依据。')
        const prior = await get('sessions', s.target.sid)
        await patchSession((latest) => {
          if (!retestOutcome(latest, prior).ready || latest.revision !== s.revision) throw Error('基准记录已变化，请重新复测。')
          latest.confirmation = { note: note.trim(), revision: latest.revision, at: Date.now() }
          logStep(latest, latest.duration, '人工确认复测', { reason: note })
        })
        draw()
      }, '确认通过'),
    'undo-retest': async () => {
      await patchSession((latest) => {
        latest.confirmation = null
        logStep(latest, latest.duration, '撤销复测确认')
      })
      draw()
    },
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
    'toggle-transcript': () => {
      conversation = !conversation
      $('clip-list').hidden = conversation
      $('dialogue-list').hidden = !conversation
      main.querySelector('[data-op="toggle-transcript"]').textContent = conversation ? '章节目录' : '逐轮对话'
    },
    'play-line': i => {
      const c = s.cues[+i]
      const t = s.segments.find(t => t.id === c?.segment)
      if (t) jump(c.at, t.to, t.id, false)
    },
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
          if (existing.every((c, i) => c.text.trim() === word[i] && c.who === who[i])) return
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
              if (x.kind === 'qa' && x.main === seg.main) {
                delete x.assessment
                x.judgment = evaluateAnswer(x, latest.segments.slice(0, i))
              }
            })
            latest.revision = (latest.revision || 0) + 1
            latest.dirty = [...new Set([...(latest.dirty || []), ...(latest.dirtyId ? [latest.dirtyId] : []), seg.id])]
            delete latest.dirtyId
            latest.corrected = true
            latest.confirmation = null
            latest.analysis = null
            logStep(latest, latest.duration, '校对转写', { segment: seg.id, reason: '已按校对内容重算，旧分析与复测确认失效。' })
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
          ...(s.target?.retest ? ['整改复测 · ' + retestOutcome(s, previous).label, retestOutcome(s, previous).detail,
            '关联依据　' + (s.target.evidence?.quote || '未关联')] : []),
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
