import {
  assignAudit,
  openAudit,
  getAuditQuestion,
  summaryText,
  trialChallenge,
  unlinkReference,
} from './audit-ui.mjs'
import {
  openWatch,
  viewOrigin,
  makeCaseQuestion,
  detailButton,
  markPracticed,
  sourceTag,
  nextClip,
} from './watch-ui.mjs'
import { rankSources } from './watch.mjs'
import { researchLab } from './research/research.mjs'
import {
  textBlocks,
  excerpts,
  makeBank,
  mergeModelQuestions,
  firstQuestion,
  nextQuestion,
  assess,
} from './evidence.mjs'

const $ = (id) => document.getElementById(id)
const esc = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const chars = (s) => s.replace(/[^\p{L}\p{N}]/gu, '').length
const contests = {
  软件创新大赛: ['技术创新', '系统可靠性', '应用价值'],
  中国国际大学生创新大赛: ['市场需求', '商业模式', '团队执行'],
  挑战杯: ['研究创新', '实证方法', '社会价值'],
  大学生创新创业训练计划: ['研究目标', '可行性', '阶段成果'],
  课程汇报: ['知识应用', '实现过程', '实验结果'],
}
let ai = false,
  material,
  contest,
  focus,
  items,
  judge,
  limit,
  rounds,
  log,
  begin,
  tick,
  rec,
  stream,
  ctx,
  frame,
  quiet = 0,
  last = 0,
  pauses = 0,
  voiced = 0,
  heard = 0
const warn = (s) => ($('notice').textContent = s)
let screen = 0,
  requesting = false,
  dossier = '',
  chosen = []
const labels = ['项目材料', '专属题库', '模拟答辩', '评估报告']
function page(n) {
  screen = n
  $('observe').hidden = n === 2
  $('research').hidden = n === 2
  document.querySelectorAll('main>section').forEach((s, i) => (s.hidden = i !== n))
  document.querySelector('nav').innerHTML = labels
    .map((s, i) => {
      const done = i < n && !(i === 2 && n === 3)
      return `<button type="button" ${done ? '' : 'disabled'} data-page="${i}" class="${i <= n ? 'active' : ''}" ${i === n ? 'aria-current="step"' : ''}><b>${i < n ? '✓' : i + 1}</b>${s}</button>`
    })
    .join('<hr>')
  scrollTo(0, 0)
}
document.querySelector('nav').onclick = (e) => {
  const el = e.target.closest('button[data-page]')
  if (!el || el.disabled || requesting) return
  const n = +el.dataset.page
  if (screen === 2) {
    if (!confirm('退出当前训练？本轮作答将被清空，材料和题库会保留。')) return
    clearInterval(tick)
    stopMic()
    window.speechSynthesis?.cancel()
  }
  warn('')
  page(n)
}
$('help').onclick = () => $('helper').showModal()
$('dismiss').onclick = () => $('helper').close()
page(0)
$('contest').innerHTML = Object.keys(contests)
  .map((s) => `<option>${s}</option>`)
  .join('')
$('contest').onchange = () =>
  ($('focus').innerHTML = contests[$('contest').value].map((s) => `<span>${s}</span>`).join(''))
$('contest').onchange()

let blocks = [],
  original = '',
  trainingBlocks = [],
  demoMode = false,
  uploading = false
let selected = 0,
  refList = [],
  sampleScenario = false
const config = fetch('/config')
  .then((r) => r.json())
  .then((v) => {
    ai = v
    if (v) {
      $('mode').textContent = '模型训练'
      $('remote-info').hidden = false
    }
  })
  .catch(() => warn('模型配置不可用，使用本地规则。'))

function sourceMode(paste, focus = true) {
  $('source').hidden = !paste
  $('drop').hidden = paste
  $('from-file').setAttribute('aria-pressed', String(!paste))
  $('paste').setAttribute('aria-pressed', String(paste))
  $('view-source').hidden = paste || !$('source').value
  if (paste && focus) $('source').focus()
}
function currentBlocks() {
  const raw = $('source').value
  return raw === original && blocks.length ? blocks : textBlocks(raw, blocks.length ? '编辑稿' : '粘贴材料')
}
function chosenSummary() {
  $('chosen-case').hidden = !chosen.length
  $('chosen-case').innerHTML = chosen.length
    ? `<div class="row"><b>研究与字幕 · 已选 ${chosen.length} 题</b><button class="link" id="drop-cases">清除选题</button></div>
    <p>首问　${esc(chosen[0].q)}</p>`
    : ''
  if ($('drop-cases'))
    $('drop-cases').onclick = () => {
      chosen = []
      chosenSummary()
    }
}
function includeCase(x) {
  if (
    chosen.length >= 8 &&
    !chosen.some((item) => item.id === x.case.id) &&
    !confirm('最多选 8 条，继续会替换最早选入的题目。是否继续？')
  )
    return false
  chosen = [x.case, ...chosen.filter((y) => y.id !== x.case.id)].slice(0, 8)
  chosenSummary()
  if (screen === 0) {
    warn($('source').value.trim() ? '已选为首问，生成题库后生效。' : '已保留选题，请导入项目材料或填入示例。')
    return
  }
  const previous = Object.fromEntries(['judge', 'limit', 'rounds'].map((id) => [id, $(id).value]))
  const speak = $('speak').checked
  const owners = new Map(items.map((q, i) => [q.case?.id || q.q, $('owner' + i).value]))
  const existing = items.filter((y) => y.case?.id !== x.case.id)
  items = [x, ...existing]
    .filter((y) => !y.case || chosen.some((c) => c.id === y.case.id))
    .map((y, i) => ({ ...y, id: i + 1 }))
  renderBank()
  items.forEach((q, i) => ($('owner' + i).value = owners.get(q.case?.id || q.q) || ''))
  for (const [id, value] of Object.entries(previous)) $(id).value = value
  $('speak').checked = speak
  $('selection').value = '1'
  $('selection').onchange()
  warn('已加入题库并设为首问。')
}
$('observe').onclick = () => {
  if (uploading || requesting) return
  openWatch(excerpts(screen === 0 ? currentBlocks() : trainingBlocks), includeCase)
}
function projectReference(item, parts) {
  if (!item.anchor) return rankSources([item], parts)[0]?.ref
  return (
    parts.find((p) => p.quote.replace(/\s+/g, ' ').includes(item.anchor)) ||
    parts.find((p) => item.anchor.includes(p.quote.replace(/\s+/g, ' ')) && p.quote.length >= 6)
  )
}
const openStudy = researchLab({
  scope: () => 'defense',
  accent: '#294dea',
  material: () => (screen === 0 ? $('source').value : material),
  example: '例如，研究同类产品怎么证明效果，找出我们的演示和验证还缺什么。',
  actionLabel: '加入题库并设为首问',
  restoreQuotes: (job) => {
    const snippets = [...new Set(job.findings.map((f) => f.project_quote))]
    setBlocks(
      snippets.map((text, i) => ({ text, file: '研究记录 · 仅含项目引文', loc: '引文 ' + (i + 1) })),
      '从研究记录恢复的项目片段（非全文）',
    )
  },
  mark: (value) => {
    $('research-start').textContent = value ? '研究 · ' + value : '先做自主研究'
    $('research').classList.toggle('flagged', !!value)
  },
  apply: (f, job) => {
    const item = {
      id: job.id + ':' + f.block + ':' + f.question,
      research: true,
      label: f.title,
      publisher: f.publisher,
      url: f.url,
      note: f.quote,
      q: f.question,
      hint: f.hint + ' ' + f.test,
      anchor: f.project_quote,
      tags: f.title,
      action: f.action,
      originLevel: f.level,
      at: f.at,
    }
    const parts = excerpts(screen === 0 ? currentBlocks() : trainingBlocks)
    const accepted = includeCase(makeCaseQuestion(item, projectReference(item, parts)))
    if (accepted === false) return false
    if (screen === 0) $('build').click()
  },
})
$('research').onclick = $('research-start').onclick = () => {
  if (!uploading && !requesting) openStudy()
}
$('from-file').onclick = () => sourceMode(false)
$('paste').onclick = $('view-source').onclick = () => sourceMode(true)
$('audit-entry').onclick = () => openAudit(currentBlocks())
$('drop').ondragenter = () => $('drop').classList.add('drag')
$('drop').ondragleave = () => $('drop').classList.remove('drag')
function update() {
  const value = $('source').value
  const changed = blocks.length && value !== original
  $('restore').hidden = !changed
  const info = changed
    ? '已修改，按编辑后的行号定位'
    : blocks.length
      ? `${blocks.length} 处原文可定位`
      : '粘贴后按行号定位'
  $('count').textContent = `${chars(value)} 字　·　${info}`
}
$('source').oninput = () => {
  if ($('source').value !== original) demoMode = false
  if (getAuditQuestion()?.ref.blockIndex >= 0) {
    unlinkReference()
    warn('材料变更，已保留配对数据，核验改用自设目标。可重新选择对应的原句。')
  }
  update()
}
$('restore').onclick = () => {
  $('source').value = original
  unlinkReference()
  update()
  warn('')
}
function setBlocks(list, title, demo = false) {
  blocks = list
  demoMode = demo
  original = list
    .map((b) => b.text)
    .join('\n')
    .replace(/\r\n?/g, '\n')
  $('source').value = original
  $('filename').textContent = title
  sourceMode(false)
  assignAudit(demo ? { ...excerpts(list).find((ref) => ref.quote.includes('35%')) } : null)
  update()
  warn('')
}
update()
function sample() {
  if (
    ($('source').value.trim() || getAuditQuestion()) &&
    (!demoMode || $('source').value !== original) &&
    !confirm('示例会替换当前项目材料和配对数据。继续吗？')
  )
    return false
  setBlocks(
    [
      {
        file: '知课 · 路演稿（示例）',
        loc: '幻灯片 1',
        text: '知课面向高校学生，解决复习时知识点散落在多份课件中的问题。',
      },
      {
        file: '知课 · 路演稿（示例）',
        loc: '幻灯片 3',
        text: '我们采用 RAG 检索增强生成，先从课程向量库召回段落，再为回答标注课件页码。',
      },
      { file: '知课 · 路演稿（示例）', loc: '幻灯片 5', text: '与关键词搜索相比，平均检索时间缩短了 35%。' },
      {
        file: '知课 · 试用纪要（示例）',
        loc: '第 1 段',
        text: '试用小组邀请了 30 名学生完成两轮章节检索任务。',
      },
      {
        file: '知课 · 试用纪要（示例）',
        loc: '第 2 段',
        text: '第二轮试用中，平均检索时间缩短了 21%，仍有一部分引用来自错误的章节。',
      },
      {
        file: '知课 · 试用纪要（示例）',
        loc: '第 3 段',
        text: '下一步计划接入更多课程，并完善不同课程之间的数据权限管理。',
      },
    ],
    '知课 · 路演稿和试用纪要（虚构示例）',
    true,
  )
  return true
}
$('demo').onclick = sample
$('quick').onclick = () => {
  if (sample()) $('build').click()
}
function lockSetup(busy) {
  uploading = busy
  for (const el of $('setup').querySelectorAll('input,button,select,textarea')) el.disabled = busy
}
$('drop').onkeydown = (e) => {
  if (['Enter', ' '].includes(e.key)) {
    e.preventDefault()
    $('file').click()
  }
}
$('drop').ondragover = (e) => e.preventDefault()
$('drop').ondrop = (e) => {
  $('drop').classList.remove('drag')
  e.preventDefault()
  upload([...e.dataTransfer.files])
}
$('file').onchange = (e) => upload([...e.target.files])
async function upload(files) {
  if (!files.length || uploading) return
  $('file').value = ''
  if (files.length > 8 || files.some((f) => f.size > 15000000))
    return warn('每次最多 8 份，单份不超过 15 MB。')
  lockSetup(true)
  let current
  try {
    const list = []
    let total = 0
    for (const [i, f] of files.entries()) {
      current = f.name
      warn(`正在提取材料 ${i + 1} / ${files.length} …`)
      const ext = f.name.split('.').pop().toLowerCase()
      if (!['txt', 'md', 'pdf', 'docx', 'pptx'].includes(ext)) throw Error()
      const r = await fetch('/sources', { method: 'POST', body: f, headers: { 'X-Ext': ext } })
      if (!r.ok) throw Error()
      const entries = await r.json()
      for (const b of entries) {
        total += b.text.length + 1
        if (total > 500000) return warn('本批正文超过 50 万字符，请分批导入。原有内容已保留。')
        list.push({ ...b, file: files.length > 1 ? `${i + 1} · ${f.name}` : f.name })
      }
    }
    setBlocks(list, files.map((f) => f.name).join('　/　'))
  } catch {
    warn(`无法提取“${current}”。请检查文件格式、大小、加密状态，扫描件需先转为文字。原有内容已保留。`)
  } finally {
    lockSetup(false)
  }
}

async function infer(task, extra, valid) {
  if (!ai) return
  requesting = true
  warn('评委正在分析…')
  try {
    const r = await fetch('/' + task, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contest, focus, material: material.slice(0, 16000), ...extra }),
      signal: AbortSignal.timeout(33000),
    })
    if (!r.ok) throw Error()
    const data = await r.json()
    if (!valid(data)) throw Error()
    warn('')
    return data
  } catch {
    warn('模型请求失败或引用未通过核对，本次使用本地规则。')
  } finally {
    requesting = false
  }
}

function locationText(ref) {
  return `${ref.file} · ${ref.loc}`
}
function cite(ref) {
  if (ref.blockIndex === -2) return '<small>通用提问，未自动关联项目原句。</small>'
  if (ref.blockIndex === -1) return '<button class="cite show-audit">配对记录 · 查看自设目标 ↗</button>'
  const id = refList.push(ref) - 1
  return `<button class="cite" data-ref="${id}">
    <span>${esc(locationText(ref))}　↗</span>${esc(ref.quote)}</button>`
}
function citations(row) {
  return `<div class="citations">${cite(row.ref)}${row.other ? cite(row.other) : ''}</div>`
}
$('close').onclick = () => $('context').close()
document.addEventListener('click', (e) => {
  const detail = e.target.closest('[data-origin]')
  if (detail) return viewOrigin(items.find((x) => x.id === +detail.dataset.origin).case, screen === 2)
  if (e.target.closest('.show-audit')) return openAudit(trainingBlocks, true)
  const button = e.target.closest('[data-ref]')
  if (!button) return
  const { blockIndex: i, start, quote, file } = refList[+button.dataset.ref]
  $('ctx-title').textContent = file
  const out = []
  for (let k = i - 1; k <= i + 1; k++) {
    const b = trainingBlocks[k]
    if (!b || b.file !== file) continue
    const text =
      k === i
        ? esc(b.text.slice(0, start)) +
          '<mark>' +
          esc(quote) +
          '</mark>' +
          esc(b.text.slice(start + quote.length))
        : esc(b.text)
    out.push(`<h3>${esc(b.loc)}</h3><p>${text}</p>`)
  }
  $('passage').innerHTML = out.join('')
  $('context').showModal()
  $('passage').querySelector('mark').scrollIntoView({ block: 'center' })
})

$('build').onclick = async () => {
  const raw = $('source').value
  material = raw.trim()
  if (chars(material) < 10) return warn('请先填入至少 10 字的项目介绍。')
  contest = $('contest').value
  focus = contests[contest]
  trainingBlocks = currentBlocks()
  sampleScenario = demoMode && raw === original
  const rows = makeBank(excerpts(trainingBlocks), focus)
  if (!rows.length) return warn('没有提取到可用于提问的语句，请补充完整的项目描述。')
  warn('')
  lockSetup(true)
  try {
    await config
    const candidates = rows
      .filter((x) => !x.other)
      .map((x) => ({ id: x.id, tag: x.tag, quote: x.ref.quote, q: x.q }))
    const result = await infer('bank', { candidates }, (d) => Array.isArray(d?.items))
    items = mergeModelQuestions(rows, result)
    const extra = getAuditQuestion()
    if (extra) items = [extra, ...items].map((x, i) => ({ ...x, id: i + 1 }))
    if (chosen.length) {
      const parts = excerpts(trainingBlocks)
      items = [...chosen.map((c) => makeCaseQuestion(c, projectReference(c, parts))), ...items].map(
        (x, i) => ({ ...x, id: i + 1 }),
      )
    }
    dossier = summaryText()
    if (result && !items.some((x) => x.generated)) warn('模型返回的引用无法核对，已改用本地题库。')
    refList = []
    renderBank()
  } finally {
    lockSetup(false)
  }
}

function auditPanel(compact = false) {
  if (!dossier) return ''
  return `<div class="audit-summary ${compact ? 'mini' : ''}"><div><b>实验复算</b><p>${esc(dossier)}</p></div>
    <button class="show-audit alt">查看复算 ↗</button></div>`
}
function renderBank() {
  const n = items.filter((x) => x.generated).length
  const count = new Set(trainingBlocks.map((b) => b.file)).size
  $('bank').innerHTML = `<div class="row heading"><h1>专属问答库</h1>
    <button class="link" id="back">← 修改材料</button></div>
    <p>${contest}　·　${count} 份材料　·　${items.length} 个考点　·　${n ? n + ' 题由模型改写' : '本地出题'}${chosen.length ? '，含 ' + chosen.length + ' 条选题' : ''}</p>
    <article class="controls">
      <div class="row">
        <label>评委风格<select id="judge"><option>技术架构师</option><option>投资人</option><option>严厉评委</option></select></label>
        <label>首问考点<select id="selection"><option value="0">评委自动选择</option>
          ${items.map((x) => `<option value="${x.id}">0${x.id} · ${esc(x.tag)}</option>`).join('')}</select></label>
        <label>陈述时长<select id="limit">${[3, 1, 5, 8].map((n) => `<option value="${n}">${n} 分钟</option>`).join('')}</select></label>
        <label>问答轮数<select id="rounds"><option value="3">3 轮</option><option value="5">5 轮</option></select></label>
        <label><input id="speak" type="checkbox">朗读提问</label>
        <button id="start">进入模拟答辩 →</button>
      </div>
    </article>
    ${auditPanel()}
    <div class="row toolbar"><small>点击引文查看上下文。可指定首问，再按回答连续追问。</small>
      <button class="link" id="save">导出分工手册 ↓</button></div>
    <div class="questions">${items
      .map(
        (x, i) => `<article class="question" data-id="${x.id}">
      <div class="row"><em>0${x.id}　${esc(x.tag)}</em>${x.generated ? '<small>模型改写</small>' : ''}
        <button class="link pick" data-id="${x.id}">设为首问</button></div>
      <h3>${esc(x.q)}</h3>${detailButton(x)}${citations(x)}
      <details><summary>深度追问与回答思路</summary>
        <p>追问　${esc(x.follow)}</p><p>思路　${esc(x.hint)}</p></details>
      <label class="owner">负责人<input id="owner${i}" placeholder="待分配" maxlength="40"></label>
    </article>`,
      )
      .join('')}</div>`
  $('selection').onchange = () => {
    document.querySelectorAll('.question').forEach((card) => {
      const picked = card.dataset.id === $('selection').value
      card.classList.toggle('picked', picked)
      card.querySelector('.pick').textContent = picked ? '✓ 已选为首问' : '设为首问'
    })
  }
  document.querySelectorAll('.pick').forEach(
    (btn) =>
      (btn.onclick = () => {
        $('selection').value = $('selection').value === btn.dataset.id ? '0' : btn.dataset.id
        $('selection').onchange()
        $('start').scrollIntoView({ block: 'nearest' })
      }),
  )
  if (dossier || chosen.length) {
    $('selection').value = '1'
    $('selection').onchange()
  }
  $('back').onclick = () => {
    warn('')
    page(0)
  }
  $('start').onclick = start
  $('save').onclick = () =>
    download(
      '分工手册',
      items
        .map((x, i) =>
          [x.tag, $('owner' + i).value || '待分配', x.q, ...sourceLines(x), x.follow, x.hint].join('\n'),
        )
        .join('\n\n'),
    )
  page(1)
}
function sourceLines(row) {
  const lines = [row.ref, row.other].filter(Boolean).map((r) => `${locationText(r)}　${r.quote}`)
  if (row.case) lines.push(sourceTag(row.case), row.case.url || row.case.publisher)
  return lines
}
function download(name, s) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([s], { type: 'text/plain;charset=utf-8' }))
  a.download = name + '.txt'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
function start() {
  judge = $('judge').value
  rounds = +$('rounds').value
  limit = 60 * $('limit').value
  selected = +$('selection').value
  log = []
  pauses = voiced = heard = 0
  warn('')
  page(2)
  turn({ q: '请介绍你的项目、解决方案和验证结果。', label: '开场陈述' })
}
function stopMic() {
  const r = rec
  rec = null
  if (r) r.abort()
  stream?.getTracks().forEach((t) => t.stop())
  stream = null
  cancelAnimationFrame(frame)
  ctx?.close()
  ctx = null
  if ($('mic')) $('mic').textContent = '开启语音输入'
}
async function listen() {
  if (rec) return stopMic()
  window.speechSynthesis?.cancel()
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
  if (!Recognition || !navigator.mediaDevices) return warn('浏览器不支持语音识别，请使用文本输入。')
  const box = $('answer'),
    button = $('mic')
  button.disabled = true
  let r
  try {
    const audio = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (box !== $('answer') || box.disabled || $('room').hidden) {
      audio.getTracks().forEach((t) => t.stop())
      return
    }
    stream = audio
    ctx = new AudioContext()
    const meter = ctx.createAnalyser(),
      buf = new Float32Array(meter.fftSize)
    ctx.createMediaStreamSource(stream).connect(meter)
    quiet = 0
    last = performance.now()
    function sample(now) {
      const dt = Math.min(150, now - last)
      last = now
      meter.getFloatTimeDomainData(buf)
      if (Math.sqrt(buf.reduce((a, x) => a + x * x, 0) / buf.length) < 0.025) quiet += dt
      else {
        if (quiet >= 1200) pauses++
        quiet = 0
        voiced += dt
      }
      frame = requestAnimationFrame(sample)
    }
    frame = requestAnimationFrame(sample)
    rec = r = new Recognition()
    r.lang = 'zh-CN'
    r.continuous = true
    r.interimResults = true
    r.onresult = (e) => {
      if (rec !== r) return
      let tmp = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const s = e.results[i][0].transcript
        if (e.results[i].isFinal) {
          box.value += s
          heard += chars(s)
        } else tmp += s
      }
      $('interim').textContent = tmp
    }
    r.onerror = (e) => {
      if (rec === r) warn('语音识别中断（' + e.error + '），可重试或键入。')
    }
    r.onend = () => {
      if (rec === r) stopMic()
    }
    r.start()
    button.textContent = '停止收音'
    warn('')
  } catch {
    stopMic()
    warn('麦克风或语音服务不可用，请检查权限或键入。')
  } finally {
    button.disabled = false
  }
}

function tryAnswer(question, i) {
  if (!i)
    return '知课帮助大学生快速查找课件里的知识点。我们用 RAG 检索原文并显示引用页码，邀请了 30 名学生参加试用。'
  if (question.row?.audit && question.key === 'open')
    return '按两列的平均检索时间计算，降幅达到 35%。我们还没单独测试耗时最长的记录。'
  if (question.key === 'influence')
    return 'A08 的原始耗时是其他记录的三倍。按均值计算时，它在总耗时里的权重更高。'
  if (question.key === 'weight')
    return '如果每个样本代表一名用户，可以把每人降幅等权平均，得到约 26.83%。报告里也应保留总耗时的降幅。'
  if (question.key === 'threshold' || question.key === 'sample') return '目前还没有做过严格的对照实验。'
  if (question.key === 'plan') return '准备在相同的 100 条问题上对比两种方案，统计错引和拒答的次数。'
  if (question.key === 'open' && question.row.kind === 'compare')
    return '35% 是路演稿里的数据，21% 来自第二轮。我们还没核对这两次的样本。'
  if (question.row.kind === 'retrieval') return '我们设置了相似度阈值，低于 0.8 就拒绝回答。'
  return '这次试用主要招募了本班的 30 名学生，暂时没有更大规模的测试。'
}

function historyPayload() {
  return log.map(({ q, a, sec }) => ({ q, a, sec }))
}

async function followup(question, answer) {
  if (question.row.audit) {
    const probe = trialChallenge(answer, log)
    if (probe) return { ...probe, row: question.row }
  }
  const next = nextQuestion(question, answer, log, judge)
  const data = await infer(
    'ask',
    {
      judge,
      log: historyPayload(),
      quote: next.row.ref.quote,
      other: next.row.other?.quote,
      suggested: next.q,
    },
    (x) =>
      typeof x?.q === 'string' &&
      x.q.trim() &&
      x.q.length <= 400 &&
      !log.some((l) => l.q.trim() === x.q.trim()) &&
      typeof x.anchor === 'string' &&
      x.anchor.trim().length >= 2 &&
      x.anchor.length <= 60 &&
      answer.includes(x.anchor),
  )
  return data ? { ...next, label: '应答追问', q: data.q, anchor: data.anchor, model: true } : next
}

function turn(question) {
  const { q, row, anchor, label } = question
  const i = log.length
  $('room').innerHTML =
    `<div class="row heading"><h1>${i ? '评委问答 ' + i + ' / ' + rounds : '限时陈述'}</h1><span id="timer" role="timer"></span></div>
 <div class="grid training"><article>
 <div class="row"><em>${judge}</em><small>${i ? (question.model ? '模型提问' : '本地提问') : contest}</small><button class="link" id="read">朗读问题</button></div>
 ${anchor ? `<blockquote>${question.retry ? '此前回答' : '上轮回答'}　「${esc(anchor)}」</blockquote>` : ''}
 <h2>${esc(q)}</h2>
 <textarea id="answer" aria-label="本轮回答" maxlength="12000" placeholder="键入回答，或开启语音后发言。确认转写完成再提交。"></textarea><p id="interim"></p>
 <div class="row"><button class="alt" id="mic">开启语音输入</button>
 ${sampleScenario ? '<button class="link" id="try">试填示例回答</button>' : ''}
 <button id="submit">${i === rounds ? '查看报告' : i ? '提交回答 →' : '结束陈述，开始问答 →'}</button></div>
 <small class="disclaimer">语音识别可能使用浏览器的在线服务，音量在本地分析，不保存录音。</small>
 </article>
 <aside><article><h3>${row ? '本轮依据' : '本场安排'}</h3>
 ${detailButton(row)}
 ${row ? citations(row) : `<p>先在 ${limit / 60} 分钟内陈述项目，接着回答 ${rounds} 轮问题。</p><p>首问　${esc($('selection').selectedOptions[0].textContent)}</p>`}
 ${row?.audit ? '<button class="show-audit link">查看配对记录与复算 ↗</button>' : ''}
 <ol class="track">${[...log.map((l) => l.question.label), label].map((key, k) => `<li>${k === 0 ? '陈述' : '第 ' + k + ' 问'}　${esc(key)}</li>`).join('')}</ol>
 <button class="link" id="end">${i ? '提前结束并复盘' : '退出训练'}</button>
 </article></aside></div>
 ${i ? '<h3>已完成的回答</h3>' : ''}
 ${log.map((l) => `<details><summary>${esc(l.q)}</summary><p>${esc(l.a)}</p></details>`).join('')}`
  $('answer').onkeydown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.isComposing) {
      e.preventDefault()
      $('submit').click()
    }
  }
  $('answer').focus({ preventScroll: true })
  if (row?.case && $('try')) $('try').remove()
  if ($('try'))
    $('try').onclick = () => {
      $('answer').value = tryAnswer(question, i)
      $('answer').focus()
    }
  function read() {
    stopMic()
    if (!window.speechSynthesis) return warn('浏览器不支持朗读。')
    speechSynthesis.cancel()
    const u = new SpeechSynthesisUtterance(q)
    u.lang = 'zh-CN'
    speechSynthesis.speak(u)
  }
  $('read').onclick = read
  $('mic').onclick = listen
  if (i && $('speak').checked) read()
  let cutoff = null
  begin = performance.now()
  const refresh = () => {
    if (!i && cutoff === null && performance.now() - begin >= limit * 1000) cutoff = $('answer').value
    const sec = Math.floor((performance.now() - begin) / 1000)
    $('timer').textContent = i
      ? sec + ' 秒'
      : sec >= limit
        ? '已超时 ' + (sec - limit) + ' 秒'
        : Math.floor((limit - sec) / 60) + ':' + String((limit - sec) % 60).padStart(2, '0')
    $('timer').style.color = !i && sec >= limit ? '#b44014' : ''
  }
  refresh()
  tick = setInterval(refresh, 250)

  async function submit(end) {
    const a = $('answer').value.trim()
    if (!a && !end) return warn('请先输入或转写内容。')
    if (
      end &&
      !confirm(i ? '结束本轮并查看复盘？已填写的回答将一并提交。' : '退出训练并返回题库？当前陈述将清空。')
    )
      return
    clearInterval(tick)
    stopMic()
    window.speechSynthesis?.cancel()
    warn('')
    $('room')
      .querySelectorAll('button,textarea')
      .forEach((x) => (x.disabled = true))
    if (!i && end) return page(1)
    const result = i ? assess(a, row, question.key) : null
    if (a && row?.case) markPracticed(row.case.id)
    const probe = row?.audit && a ? trialChallenge(a) : null
    if (probe?.warning)
      Object.assign(result, {
        evidence: '数字待核',
        reason: probe.warning,
        hint: '核对原始记录和取样范围，写出计算过程。',
      })
    if (a)
      log.push({
        q,
        a,
        question,
        result,
        late:
          cutoff !== null && $('answer').value.startsWith(cutoff)
            ? $('answer').value.slice(cutoff.length).trim()
            : '',
        sec: (performance.now() - begin) / 1000,
      })
    if (end || i === rounds) return review()
    const next = i ? await followup(question, a) : firstQuestion(items, judge, selected, a)
    turn(next)
  }
  $('submit').onclick = () => submit(false)
  $('end').onclick = () => submit(true)
}
window.addEventListener('pagehide', () => {
  stopMic()
  window.speechSynthesis?.cancel()
})
function radar(scores) {
  const c = $('chart').getContext('2d')
  c.scale(2, 2)
  c.translate(180, 145)
  const names = Object.keys(scores),
    n = names.length
  function point(i, r) {
    return [Math.sin((i * 2 * Math.PI) / n) * r, -Math.cos((i * 2 * Math.PI) / n) * r]
  }
  for (let k = 5; k >= 0; k--) {
    c.beginPath()
    names.forEach((s, i) => c.lineTo(...point(i, k ? k * 18 : scores[s] * 0.9)))
    c.closePath()
    c.strokeStyle = k ? '#d2dcf7' : '#294dea'
    c.stroke()
    if (!k) {
      c.fillStyle = '#4163ee30'
      c.fill()
    }
  }
  c.fillStyle = '#213262'
  c.font = '14px Microsoft YaHei'
  c.textAlign = 'center'
  names.forEach((s, i) => c.fillText(s + ' ' + scores[s], ...point(i, 122).map((v, j) => (j ? v + 5 : v))))
}
async function review() {
  const d = await infer(
    'review',
    { log: historyPayload(), judge },
    (x) =>
      ['content', 'logic'].every((k) => Number.isInteger(x[k]) && x[k] >= 0 && x[k] <= 100) &&
      typeof x.script === 'string' &&
      typeof x.advice === 'string',
  )
  const talk = log[0].a,
    all = log.map((x) => x.a).join('。'),
    sec = Math.round(log[0].sec)
  const sentences = [
    ...new Set(
      items
        .filter((x) => x.ref.blockIndex >= 0)
        .flatMap((x) => [x.ref.quote, x.other?.quote])
        .filter(Boolean),
    ),
  ]
  const target = talk.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const pairs = new Set(Array.from(target, (_, i) => target.slice(i, i + 2)))
  const overlap = (s) => {
    const clean = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    let hits = 0
    for (let i = 0; i < clean.length - 1; i++) if (pairs.has(clean.slice(i, i + 2))) hits++
    return hits / Math.max(1, clean.length - 1)
  }
  const missing = sentences.filter((s) => overlap(s) < 0.2)
  const omitted = new Set(missing)
  const fillers = all.match(/嗯+|啊+|呃+|那个|就是说/g) || []
  const links = [
    /问题|痛点|需求|难以|目标/,
    /通过|方案|采用|实现|方法/,
    /结果|提升|降低|缩短|验证|%|％/,
    /因为|所以|因此|首先|最后|但是|相比/,
  ]
  const rate = voiced > 1000 && heard ? Math.round((heard * 60000) / voiced) : null
  const scores = {
    完整度:
      d?.content ?? Math.round((100 * (sentences.length - missing.length)) / Math.max(1, sentences.length)),
    逻辑: d?.logic ?? links.filter((r) => r.test(all)).length * 25,
    时间: Math.max(0, Math.round(100 - 100 * Math.max(0, 0.65 - sec / limit, sec / limit - 1))),
    流畅度: Math.max(0, 100 - Math.round((500 * fillers.length) / Math.max(chars(all), 1)) - pauses * 3),
  }
  if (rate) scores['语速'] = Math.max(0, 100 - Math.round(Math.max(0, 160 - rate, rate - 300) / 3))
  const script =
    d?.script ||
    material
      .split(/[。！？；\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s, i) => !i || links.some((r) => r.test(s)))
      .slice(0, 5)
      .map((s) => s.slice(0, 95) + (s.length > 95 ? '…' : ''))
      .join('。') ||
    material.slice(0, 200)
  const advice =
    d?.advice ||
    [
      missing.length ? '核对下方标记的材料要点，按需要补入陈述。' : '保留现有核心信息。',
      !links[2].test(all) ? '给出验证方法和结果。' : '解释实验的对照条件。',
      sec > limit
        ? '把次要实现细节留到问答。'
        : sec < limit * 0.65
          ? '用剩余时间举一个实际使用案例。'
          : '保持当前陈述长度。',
      fillers.length ? '用短暂停顿替代填充词。' : '',
    ].join('')

  const answers = log.slice(1)
  const gaps = answers.filter((l) => ['待补验证', '数字待核'].includes(l.result.evidence))
  const first = gaps[0] || answers.find((l) => l.result.evidence === '建议细化') || answers[0]
  const clip = answers[0]?.question.row.case
  const following = nextClip(clip)
  const comparison =
    clip?.stamp != null && answers[0].question.key === 'open'
      ? `
 <article class="duel">
  <div class="row"><h2>同题对照</h2>${detailButton(answers[0].question.row)}</div>
  <b>${esc(clip.q)}</b>
  <div class="pair">
   <div><small>你的回答</small><p>${esc(answers[0].a)}</p>
   ${answers[1] ? `<small>根据你回答产生的追问</small><p>${esc(answers[1].q)}</p>` : ''}</div>
   <div><small>${clip.demo ? '虚构演练' : '导入字幕'} · 紧接着的一句</small><p>${esc(clip.after || '没有后续字幕')}</p>
   ${
     following
       ? `<small>同来源 90 秒内的下一条提问</small><p>${esc(following.q)}</p>
   <button id="train-next" class="alt">把这句设为下一次首问 →</button>`
       : ''
   }</div>
  </div>
  <small>字幕顺序只用于对照，不代表后一句正确，也不能证明下一问由它引起。</small>
 </article>`
      : ''
  const records = answers
    .map(
      ({ q, a, result, question }, index) => `
  <article class="review-row">
    <div class="row"><b>第 ${index + 1} 问　${esc(question.label)}</b>
      <em class="${result.evidence === '待补验证' ? 'gap' : ''}">${result.evidence}</em></div>
    <h3>${esc(q)}</h3>
    <blockquote>你的回答　「${esc(result.quote)}」</blockquote>
    <p>${esc(result.reason)} ${esc(result.hint)}</p>
    <details><summary>核对材料与完整回答</summary>${detailButton(question.row)}${citations(question.row)}<p>${esc(a)}</p></details>
  </article>`,
    )
    .join('')
  $('report').innerHTML = `<div class="row heading"><h1>答辩评估报告</h1>
 <button id="again" class="alt">返回题库再练</button><button id="export">下载报告 ↓</button></div>
 <p>${judge}　·　已答 ${answers.length} 题　·　${d ? '模型评估内容与逻辑' : '本地规则估算'}，仅供练习</p>
 ${
   first
     ? `<div class="report-top"><div><small>优先复练　/　${esc(first.question.label)}</small>
   <h2>${esc(first.q)}</h2><p>${esc(first.result.hint)}</p></div>
   <button id="retry">重练这一问 →</button></div>`
     : ''
 }
 ${comparison}
 ${auditPanel()}
 <div class="grid">
 <div><h2>逐轮复盘</h2>
 <p>${answers.length ? `${gaps.length} 处明确待补。标签按回答用词筛查，不能证明数字真实。` : '本次只提交了开场陈述。'}</p>
 ${records}
 <article><h3>陈述与原文对照</h3><p>开场陈述疑似未覆盖 ${missing.length} 处考点原句，改述也可能被标出。</p>
 ${sentences.map((s) => `<p>${omitted.has(s) ? '<mark>' + esc(s) + '</mark>' : esc(s)}</p>`).join('')}
 <h3>精简稿 · ${d ? '模型改写' : '原文摘选'}</h3><p>${esc(script)}</p></article></div>
 <aside><article><b>各维度得分 / 100</b><canvas id="chart" width="720" height="580" aria-label="${esc(
   Object.entries(scores)
     .map((pair) => pair.join(' '))
     .join('，'),
 )}"></canvas>
 <p>陈述 ${sec} / ${limit} 秒　<mark>${sec > limit ? '超时 ' + (sec - limit) + ' 秒' : '未超时'}</mark></p>
 ${log[0].late ? `<p>超时后新增文本（估算）<mark>${esc(log[0].late)}</mark></p>` : ''}
 <p>填充词 ${fillers.length} 次　${esc(fillers.slice(0, 10).join('、'))}</p>
 <p>${rate ? '有效发声约 ' + rate + ' 字/分钟 · 静音后恢复 ' + pauses + ' 次' : '语音样本不足，未评估语速与停顿'}</p>
 <h3>改进建议</h3><p>${esc(advice)}</p>
 <details><summary>查看估算依据</summary><small>${d ? '模型判断内容与逻辑。' : '完整度按考点原句与陈述的连续双字匹配估算，逻辑按问题、方案、结果、连接词计分。'}时间按陈述用时占比，流畅度按填充词密度与停顿估算。语速按识别字数和有效发声时间估算。逐轮标签由本地规则给出。</small></details>
 </article></aside></div>
 <article><h3>答辩实录</h3>${log.map((l) => `<b>${esc(l.q)} · ${Math.round(l.sec)} 秒</b><p>${esc(l.a)}</p>`).join('')}</article>`
  page(3)
  radar(scores)
  $('again').onclick = () => {
    warn('')
    page(1)
  }
  if ($('train-next'))
    $('train-next').onclick = () =>
      includeCase(makeCaseQuestion(following, rankSources([following], excerpts(trainingBlocks))[0].ref))
  if (first)
    $('retry').onclick = () => {
      $('selection').value = String(first.question.row.id)
      $('selection').onchange()
      log = [log[0]]
      pauses = voiced = heard = 0
      warn('已沿用原陈述。复练从选中的问题开始，后续按新回答追问。')
      page(2)
      turn({ ...first.question, retry: true })
    }
  $('export').onclick = () =>
    download(
      '答辩评估',
      [
        `${contest} · ${judge} · ${d ? '模型辅助' : '本地规则估算'}，仅供练习`,
        Object.entries(scores)
          .map((x) => x.join(' '))
          .join('　'),
        `开场陈述（${sec} / ${limit} 秒）\n${talk}`,
        log[0].late ? '超时后新增文本（估算）　' + log[0].late : '',
        `填充词 ${fillers.length} 次　${rate ? '约 ' + rate + ' 字/分钟，停顿 ' + pauses + ' 次' : '语音样本不足'}`,
        dossier,
        advice,
        '陈述疑似遗漏\n' + (missing.join('\n') || '无'),
        '精简稿\n' + script,
        ...answers.map((l, i) =>
          [
            `第 ${i + 1} 问 · ${l.question.label} · ${Math.round(l.sec)} 秒`,
            l.q,
            ...sourceLines(l.question.row),
            '回答　' + l.a,
            l.result.evidence + '　' + l.result.reason,
            l.result.hint,
          ].join('\n'),
        ),
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
}
