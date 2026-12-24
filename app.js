import {
  $,
  esc,
  btn,
  ib,
  icon,
  actions,
  opt,
  tag,
  date,
  clock,
  slide,
  download,
  toast,
  modal,
  closeModal,
  reason,
} from './ui.mjs'
import {
  list,
  get,
  put,
  uid,
  version,
  latestById,
  parseFile,
  buildVersion,
  importVersions,
  saveVersion,
  docsFor,
  fileBlocks,
  materialText,
  sessionsFor,
  eraseTake,
  eraseProject,
  flushDeletes,
} from './library.mjs'
import { researchLab } from './research/research.mjs'
import { openWatch, viewOrigin, makeCaseQuestion, markPracticed } from './watch-ui.mjs'
import { excerpts, makeBank, mergeModelQuestions } from './evidence.mjs'
import { openAudit, assignAudit, readAudit } from './audit-ui.mjs'
import {
  scenarios,
  projectSummary,
  timingSuggestion,
  materialBank,
  parseHistory,
  queueFor,
  questionGroups,
  questionState,
  norm,
} from './logic.mjs'
import { inSession, preview, syncTake } from './live.mjs'
import { report, closeReview } from './review.mjs'

const main = $('main'),
  tools = $('tools')
let project = null,
  projects = [],
  docs = [],
  sessions = [],
  tab = 'home',
  sub = 'check',
  pendingFiles = [],
  draft = '',
  entryMode = 'file'
let chosen = '',
  settingsConnection = null,
  capabilities = { asr: false, vision: false },
  updating = false
let pickerHandler = null,
  showResearch,
  filter = 'all',
  currentMaterial = null
const current = () => version(project)
const bank = () => materialBank(project, docs, current())
const connectionName = () =>
  !settingsConnection ? '本地规则' : settingsConnection.kind === 'codex' ? 'Codex' : '兼容 API'
const projectKey = 'dal-current-project'
const nav = [
  ['home', '项目首页'],
  ['files', '项目材料'],
  ['prep', '分步准备'],
  ['records', '答辩记录'],
]
const names = ['材料核对', '讲解提纲', '篇幅安排', '问答练习']
const blocks = () => fileBlocks(docs)
const text = () => materialText(docs)
const navIcons = { home: 'home', files: 'files', prep: 'book', records: 'time' }
const navBtns = () =>
  nav
    .map(([id, label]) =>
      btn(
        'nav',
        `<span class="nav-ico">${icon(navIcons[id] || 'home')}</span><span class="nav-text">${label}</span>`,
        tab === id ? 'tab selected' : 'tab',
        id,
        tab === id ? 'aria-current="page"' : '',
      ),
    )
    .join('')
const primaryAction = () => btn('direct', icon('play') + '直接答辩', 'primary start-btn', '', 'id="direct"')
const initialLabel = () => (pendingFiles.length ? pendingFiles.map((x) => x.name).join('、') : '')
const materialSize = (s) => s.replace(/\s/g, '').length
const sessionTitle = (s) =>
  s.target?.mode === 'chapter' ? '章节重讲' : s.target?.mode === 'answer' ? '问答重答' : '完整答辩'
const sessionBrief = (s) => `${date(s.created)} · V${s.versionNumber} · ${clock(s.duration ?? s.lastChunk)}`

async function save() {
  project.updated = Date.now()
  await put('projects', project)
}
async function loadProject(id) {
  const p = await get('projects', id)
  if (!p) throw Error('找不到这个项目。')
  if (project?.id !== id) settingsConnection = null
  project = p
  localStorage.setItem(projectKey, id)
  docs = await docsFor(current())
  sessions = await sessionsFor(project)
  chosen = ''
  filter = 'all'
  sub = 'check'
  assignAudit(current().audit)
  showResearch ??= createResearch()
}
async function init() {
  try {
    projects = (await list('projects')).sort((a, b) => b.updated - a.updated)
    fetch('/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((caps) => {
        if (!caps || inSession()) return
        capabilities = caps
        if (project && tab === 'home') home()
      })
      .catch(() => {})
    if (projects.length)
      await loadProject(projects.find((p) => p.id === localStorage.getItem(projectKey))?.id || projects[0].id)
    render()
    refreshStorage()
    window.addEventListener('online', refreshStorage)
  } catch (e) {
    main.innerHTML = `<h1>无法打开项目</h1><p>${esc(e.message)}</p>${btn('reload', '重新加载', 'primary')}`
  }
}
async function refreshStorage() {
  await flushDeletes()
  for (const s of await list('sessions')) {
    if (s.confirmed && !s.synced) {
      try {
        await syncTake(s)
        const active = sessions.find((x) => x.id === s.id)
        if (active) {
          active.synced = s.synced
          active.missing = s.missing
        }
        if (s.synced && currentMaterial?.id === s.id && tab === 'review') {
          currentMaterial.synced = true
          $('sync-notice')?.remove()
          toast('录制分片已完成本机同步。')
        }
      } catch {}
    }
  }
}
async function backHome() {
  await loadProject(project.id)
  go('home')
}
function go(which, part) {
  tab = which
  if (part) sub = part
  render()
}
function header() {
  $('navigation').innerHTML = project ? navBtns() : ''
  $('account').innerHTML = project
    ? `<button type="button" class="status-button" data-op="model" title="配置评委模型"><span class="status-text">评委 · ${connectionName()}</span></button>
   <select id="project-picker" aria-label="切换项目">${projects.map((p) => opt(p.id, p.title, project.id)).join('')}<option value="__new">＋ 新建项目</option></select>
   ${ib('mobile-link', '手机连接与扫码', 'phone')}${ib('help', '使用说明', 'help')}`
    : `${btn('mobile-link', icon('phone') + '手机端', 'soft')}${btn('help', '使用说明', 'soft')}`
  if ($('project-picker'))
    $('project-picker').onchange = async (e) => {
      if (e.target.value === '__new') {
        e.target.value = project.id
        go('new')
        return
      }
      await loadProject(e.target.value)
      go('home')
    }
}
function render(reset = true) {
  closeReview()
  if (tools.parentNode !== document.body) document.body.append(tools)
  tools.hidden = true
  header()
  if (reset) scrollTo(0, 0)
  if (!project || tab === 'new') {
    newProject()
    return
  }
  if (tab === 'home') home()
  else if (tab === 'files') files()
  else if (tab === 'prep') prep()
  else if (tab === 'records') records()
  else if (tab === 'review') openReport(currentMaterial)
}
function newProject() {
  main.innerHTML = `<div class="first">
 <div class="new-project">
 <div class="new-head">
 ${project ? btn('nav', icon('back') + '返回项目', 'link', 'home') : '<span class="step-badge">本地优先 · 语音陪练工作台</span>'}
 <h1>${project ? '新建答辩项目' : '从材料开始，练一场真正的答辩'}</h1>
 <p>上传 PPT 或项目文档，系统会整理评委问题；随后进行限时汇报、语音问答与逐句复盘。</p></div>
 <div class="switch" role="tablist" aria-label="材料输入方式">${btn('entry', icon('upload') + '上传文件', entryMode === 'file' ? 'selected' : '', 'file')}${btn('entry', icon('edit') + '粘贴文字', entryMode === 'text' ? 'selected' : '', 'text')}</div>
 ${
   entryMode === 'file'
     ? `<button class="drop ${pendingFiles.length ? 'has-files' : ''}" id="drop" data-op="new-file">
  <span class="upload-icon">${icon(pendingFiles.length ? 'file' : 'upload')}</span>
  <b>${pendingFiles.length ? esc(initialLabel()) : '拖入文件到这里，或点击选择'}</b>
  <small>${pendingFiles.length ? '已选 ' + pendingFiles.length + ' 份 · 点击可重新选择' : '支持 PPTX / PDF / DOCX / TXT / MD · 单份不超过 15 MB'}</small></button>`
     : `<textarea id="source" rows="6" maxlength="500000" aria-label="项目材料" placeholder="简要介绍项目目标、技术方案、核心数据与验证结果（至少 10 个字）。">${esc(draft)}</textarea>`
 }
 <div class="pair">
 <label>项目名称<input id="project-name" maxlength="60" placeholder="默认沿用文件名"></label>
 <label>答辩场景<select id="contest">${Object.keys(scenarios)
   .map((x) => opt(x, x))
   .join('')}</select></label></div>
 <div role="status" id="import-status" aria-live="polite"></div>
 <div class="create-row"><small class="under" id="create-hint"></small><button class="primary wide" data-op="create" id="create">创建项目</button></div></div>
 <aside class="studio-brief"><div>
  <h2>四步完成一次高质量演练</h2>
  <ol class="spec-list">${[
    ['原文与口径快照', '每次材料更新保留版本，评委问题能回到原文核对。'],
    ['限时汇报与语音问答', '评委语音提问，你直接开口回答，实时转写文字。'],
    ['连续追问与数据核对', '评委根据你的回答决定是否追问、换角度或结束。'],
    ['回放定位与针对重练', '复盘逐句原话与时间轴，支持单题重答和章节重讲。'],
  ]
    .map(([a, b], i) => `<li><span>${i + 1}</span><div><b>${a}</b><small>${b}</small></div></li>`)
    .join('')}</ol></div>
  <div class="spec-note"><b><span>隐私与安全</span><span class="privacy-pill">本地优先</span></b><p>录音录像与材料分片默认只存在当前浏览器和这台电脑的服务目录中；语音转写在本机运行。只有选用外部模型或在线 TTS 时才会发送对应必要文本。</p></div></aside>
 </div>`
  function state() {
    const size = materialSize(draft)
    $('create').disabled = entryMode === 'file' ? !pendingFiles.length : size < 10
    $('create-hint').textContent =
      entryMode === 'file'
        ? pendingFiles.length
          ? `已选择 ${pendingFiles.length} 份材料，将在本机解析；创建后再选择是否接入模型。`
          : '选择至少一份材料后即可创建。文件先在本机解析。'
        : size < 10
          ? `再输入 ${10 - size} 字即可创建。建议包含项目目标、方案和验证结果。`
          : `已输入 ${size} 字，将在本机解析；创建后再选择是否接入模型。`
  }
  state()
  if ($('source'))
    $('source').oninput = (e) => {
      draft = e.target.value
      state()
    }
  if ($('drop')) {
    $('drop').ondragover = (e) => {
      e.preventDefault()
      $('drop').classList.add('hover')
    }
    $('drop').ondragleave = () => $('drop').classList.remove('hover')
    $('drop').ondrop = (e) => {
      e.preventDefault()
      selectFiles([...e.dataTransfer.files])
    }
  }
}
function pick(fn, accept = '.pptx,.pdf,.docx,.txt,.md') {
  pickerHandler = fn
  $('file').accept = accept
  $('file').value = ''
  $('file').click()
}
$('file').onchange = async (e) => {
  const files = [...e.target.files]
  e.target.value = ''
  const callback = pickerHandler || (!project || tab === 'new' ? selectFiles : null)
  pickerHandler = null
  if (files.length && callback)
    try {
      await callback(files)
    } catch (err) {
      toast(err.message, 6500)
    }
}
function selectFiles(files) {
  if (updating) return toast('正在解析上一批材料，请稍后再选择文件。')
  if (files.length > 8 || files.some((f) => f.size > 15000000))
    return toast('一次最多 8 份，单份不能超过 15 MB。')
  const name = $('project-name').value,
    contest = $('contest').value
  pendingFiles = files
  newProject()
  $('project-name').value = name
  $('contest').value = contest
}
async function importFiles(files, create = null) {
  if (!files.length) return
  if (updating) return toast('正在解析上一批材料，请稍后再选择文件。')
  if (files.length > 8) throw Error('请分批补充材料，每次最多 8 份。')
  updating = true
  const target = create || project
  const prior = create ? [] : docs
  const added = [],
    failed = []
  const message = $('import-status')
  const busy = message?.closest('.new-project')
  const progress = (t) => {
    if (message) message.textContent = t
  }
  document.body.classList.add('parsing')
  if (busy) busy.setAttribute('aria-busy', 'true')
  try {
    for (const [i, f] of files.entries()) {
      progress(
        `正在解析 ${i + 1}/${files.length} · ${f.name}${f.name.toLowerCase().endsWith('.pptx') ? '，正在生成幻灯片预览…' : ''}`,
      )
      try {
        const doc = await parseFile(f, [...prior, ...added])
        if (!added.some((a) => a.hash === doc.hash)) added.push(doc)
      } catch (err) {
        failed.push(f.name + '：' + err.message)
      }
    }
    if (create && !added.length) {
      progress(failed.join('　'))
      return
    }
    if (added.length) {
      const versions = importVersions(target, prior, added)
      if (versions.length) await saveVersion(target, versions, added)
      else if (!failed.length) toast('这些材料的内容没有变化。')
    }
    if (failed.length) {
      target.broken = failed.join('　')
      await put('projects', target)
    }
    projects = (await list('projects')).sort((a, b) => b.updated - a.updated)
    await loadProject(target.id)
    pendingFiles = []
    draft = ''
    go('home')
    if (failed.length) brokenPrompt(!!create)
    else if (create) modelModal()
    else toast(`当前版本 V${current().number}。旧版记录仍可回看。`)
  } finally {
    updating = false
    document.body.classList.remove('parsing')
    busy?.removeAttribute('aria-busy')
  }
}
function brokenPrompt(first = false) {
  modal(
    '有材料未能读取',
    `<p>${esc(project.broken)}</p><p>可继续使用以下已读取材料，也可以取消后重新上传。</p><label>本场使用<select name="id">${docs.map((d) => opt(d.id, d.name, current().deck)).join('')}</select></label>`,
    async ({ id }) => {
      project.broken = null
      if (id !== current().deck) await switchDeck(id)
      else {
        await save()
        render()
      }
      if (first === true) modelModal()
    },
    '确认使用',
  )
}
async function switchDeck(id) {
  const selected = await get('documents', id)
  if (!selected) throw Error('这个文件不可用，请重新上传。')
  const cleaned = docs.filter((d) => d.id !== selected.id && d.name !== selected.name)
  const v = buildVersion(project, cleaned, [selected], selected)
  if (v) await saveVersion(project, v, [])
  await backHome()
}
function pickDeck(resume, setup) {
  const choices = new Map()
  for (const v of project.versions.slice().reverse())
    if (!choices.has(v.deck)) choices.set(v.deck, `V${v.number} · ${v.deckName}`)
  for (const d of docs) if (!choices.has(d.id)) choices.set(d.id, d.name)
  modal(
    '选择主讲材料',
    `<p>下场答辩使用所选文件。切换后，原有报告仍引用当时的版本。</p>
 <label>可用文件<select name="deck">${[...choices.entries()].map(([id, n]) => opt(id, n, current().deck)).join('')}</select></label><small>切换后保留当前补充材料，另存为新的材料版本。</small>`,
    async (a) => {
      if (a.deck !== current().deck) {
        if (typeof resume === 'function') resume()
        await switchDeck(a.deck)
        if (typeof resume === 'function') await toBooth(null, null, setup)
      }
    },
    '使用此版本',
  )
}

async function modelModal(after) {
  const p = project.id
  modal('训练模型', '<p>正在检测本机可用的接入方式…</p>')
  let config = {}
  try {
    config = await (await fetch('/config', { signal: AbortSignal.timeout(7000) })).json()
  } catch {}
  if (!$('panel').open || p !== project.id || !$('dialog-form')?.textContent.includes('正在检测')) return
  const choices = [['local', '本地规则', '无需联网即可开始，不调用外部模型。']]
  if (config.codex === 'ready') choices.push(['codex', '本机 Codex', '使用已登录的账号额度。'])
  if (config.configured) choices.push(['configured', config.configured.model, config.configured.host])
  choices.push(['manual', '兼容 API', '密钥只在当前页面内使用。'])
  const defaultMode = choices.some(([k]) => k === settingsConnection?.kind)
    ? settingsConnection.kind
    : 'local'
  modal(
    '选择答辩模型',
    `<p>首次使用时可以先用本地规则。之后可在项目页更换。</p>
 ${choices.map(([k, label, note]) => `<label class="provider"><input type="radio" name="mode" value="${k}" ${defaultMode === k ? 'checked' : ''}><span><b>${esc(label)}</b><small>${esc(note)}</small></span></label>`).join('')}
 <div id="manual-settings" hidden><label>接口地址<input name="url" type="url" placeholder="https://…/v1/chat/completions"></label>
  <label>模型名<input name="model"></label><label>API Key<input type="password" name="key" autocomplete="off"></label></div>
 <small>选择外部模型后，出题、问答和分析会发送材料前 16000 字、必要引文、转写和统计。不发送录制文件。自主研究另行确认。</small>`,
    async (a) => {
      if (a.mode === 'manual' && (!a.url || !a.model?.trim() || !a.key?.trim()))
        throw Error('请填完兼容接口信息。')
      settingsConnection =
        a.mode === 'local'
          ? null
          : a.mode === 'manual'
            ? { kind: a.mode, url: a.url, model: a.model, key: a.key }
            : { kind: a.mode }
      header()
      if (!inSession() && (tab === 'home' || tab === 'review' || (tab === 'prep' && sub === 'qa')))
        render(false)
      if (typeof after === 'function') await after()
    },
    '确认选择',
  )
  const toggle = () =>
    ($('manual-settings').hidden = !document.querySelector('input[name=mode][value=manual]').checked)
  document.querySelectorAll('input[name=mode]').forEach((e) => (e.onchange = toggle))
  toggle()
}

function sessionRow(s) {
  const status = !s.confirmed
    ? '未确认结束'
    : s.partial
      ? '片段不完整'
      : s.settings.mode === 'text'
        ? '仅文字'
        : s.synced
          ? '已保存'
          : '等待本机同步'
  return `<div class="record-row">
  <span class="record-icon">${icon(s.settings.mode === 'video' ? 'cam' : s.settings.mode === 'audio' ? 'mic' : 'file')}</span>
  <div class="grow"><strong>${sessionTitle(s)}　${tag(status, s.partial || !s.confirmed ? 'amber' : '')}</strong>
  <small>${sessionBrief(s)} · ${s.segments.filter((x) => x.kind === 'qa').length} 次问答 · ${s.settings.people} 人</small></div>
  ${btn('open-record', s.confirmed ? '查看复盘' : '处理中断', s.confirmed ? 'link' : 'soft', s.id)}
  ${ib('delete-record', '删除本场', 'trash', s.id)}
 </div>`
}
function materialNotes() {
  const warnings = docs.flatMap((d) => d.warnings.map((w) => d.name + ' · ' + w))
  return (
    (project.broken
      ? `<div class="notice"><b>有文件未读取</b><p>${esc(project.broken)}</p>${btn('broken', '选择可用版本', 'link')}</div>`
      : '') +
    (warnings.length ? `<div class="notice">${warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div>` : '')
  )
}
function hasAccess() {
  if (project.broken) {
    brokenPrompt()
    return false
  }
  if (!docs[0]?.pages.length) {
    toast('请先补充可用材料。')
    return false
  }
  return true
}
function home() {
  const deck = docs[0],
    v = current(),
    past = sessions[0]
  main.innerHTML = `<div class="title-row home-hero"><div><span class="tag">${esc(project.contest)}</span><h1>${esc(project.title)} ${ib('rename', '重命名', 'edit')}</h1>
 <p>主讲材料 V${v.number} · ${deck.pages.length} 页 · 已完成 ${sessions.filter((s) => s.confirmed).length} 场练习</p></div>
 <div class="line home-actions">${btn('nav', icon('book') + '分步准备', 'soft', 'prep')}${primaryAction()}</div></div>
 ${materialNotes()}
 <div class="overview">
  <article class="active-file"><div class="line between wrap card-head-row"><h2>本次主讲材料 ${tag('V' + v.number, 'ink')}</h2>${btn('pick-deck', '切换版本', 'soft')}</div>
   <button id="deck-preview" class="paper" data-op="preview-doc" data-key="${deck.id}" aria-label="预览主讲材料">
     ${slide(deck, 0)}<span class="zoom">${icon('crop')}预览大图</span>
   </button>
   <div class="line between details-row wrap"><div class="grow"><b>${esc(deck.name)}</b>
    <small>V${v.number} · ${deck.pages.length} ${deck.render === 'text' ? '段 · 文字版' : '页'} · ${date(deck.created)} 上传</small></div>
    ${btn('more-files', icon('add') + '补充材料', 'soft')}</div>
  </article>
  <div class="overview-side">
   <article class="next-steps"><div class="line between"><span class="tag emerald">推荐入口</span><span class="tag ${capabilities.asr ? '' : 'amber'}">${capabilities.asr ? '本机语音转写已就绪' : '设备页可安装语音转写'}</span></div>
     <h2>完整汇报 + AI 评委语音问答</h2>
     <p>设备确认后先汇报，再听评委提问并直接开口作答。边说边转文字，结束后生成可回放的复盘。</p>
     <div class="route">
       ${[
         ['设备与授权', '检查麦克风并确认时长'],
         ['限时汇报', '翻页讲解，评委静听'],
         ['语音问答', '实时转写，逐题追问'],
         ['复盘重练', '回放对照，单题重答'],
       ]
         .map(([a, b], i) => `<div><span>0${i + 1}</span><b>${a}</b><small>${b}</small></div>`)
         .join('')}
     </div>
     <div class="start-inline">${btn('direct', icon('mic') + '开始设备检查', 'primary wide')}${btn('mobile-link', icon('phone') + '用手机练', 'soft')}</div>
   </article>
   <article class="last-record"><div class="line between"><h2>最近答辩</h2>${btn('nav', '全部记录', 'link', 'records')}</div>
   ${past ? sessionRow(past) : '<p class="empty">还没有答辩记录。完成第一场后，可以从这里回到当时的片段。</p>'}
   </article>
  </div>
 </div><div id="import-status" role="status"></div>`
}
function records() {
  main.innerHTML = `<div class="title-row"><div><small class="kicker">${esc(project.title)}</small><h1>答辩记录</h1></div>${primaryAction()}</div>
  <article>${sessions.map(sessionRow).join('') || '<p class="empty">确认结束后，本场的时间轴和报告会保存在这里。</p>'}</article>
  <small>按浏览器隔离，手动删除前保留。删除场次将清理会话录像与转写，已固定的项目文件仍会保留。</small>`
}
async function openRecord(id) {
  const s = sessions.find((x) => x.id === id)
  if (!s) return
  if (!s.confirmed) {
    if (navigator.locks && !(await availableSessionLock(project.id)))
      return toast('另一标签页正在录制，请先回到那里结束。')
    return modal(
      '本场录制中断',
      `<p>最后一个已保存片段在 ${clock(s.lastChunk)} 左右。未覆盖的时间不会参与评价。确认后才会结束这场答辩。</p>`,
      async () => {
        s.confirmed = true
        s.partial = true
        s.endedAt = Date.now()
        s.duration = s.duration || s.lastChunk || 0
        if (s.segments.at(-1)) s.segments.at(-1).to = Math.max(s.segments.at(-1).from, s.duration)
        await syncTake(s)
        await backHome()
        await openRecord(id)
      },
      '保留已有片段并结束',
    )
  }
  currentMaterial = s
  go('review')
}
function files() {
  const v = current()
  main.innerHTML = `<div class="title-row"><div><small class="kicker">${esc(project.title)}</small><h1>项目材料</h1>
 <p>同名文件更新后保留旧版。录制期间补充的内容从下一场开始生效。</p></div>
 <div class="line">${btn('append-text', '补充文字', 'soft')}${btn('more-files', icon('upload') + '添加文件', 'primary')}</div></div>
 <div id="import-status" role="status"></div>${materialNotes()}
 <div class="overview">
   <article><div class="line between"><h2>当前材料　${tag('V' + v.number)}</h2>${btn('pick-deck', '切换主讲材料', 'link')}</div>
   ${docs
     .map(
       (d) => `<div class="record-row"><span class="record-icon">${icon('file')}</span>
       <div class="grow"><b>${esc(d.name)} ${d.id === v.deck ? tag('主讲') : ''}</b>
       <small>${date(d.created)} · ${d.pages.length} ${d.render === 'text' ? '段文字' : '页'}</small></div>${btn('preview-doc', '查看', 'link', d.id)}</div>`,
     )
     .join('')}
     <h3>本版变化</h3>${v.updates.map((x) => `<p>${esc(x)}</p>`).join('')}
     ${v.number > 1 ? '<small>预测题按当前材料更新。先前的模拟提问、数据核验和历史薄弱项将按原版保留，失效依据需要重新确认。</small>' : ''}
   </article>
   <article><h2>版本记录</h2>
      ${project.versions
        .slice()
        .reverse()
        .map(
          (x) =>
            `<div class="record-row"><div class="grow"><b>V${x.number} · ${esc(x.deckName)}</b><small>${date(x.created)} · ${x.files.length} 份材料</small></div>${btn('old-version', '查看', 'link', x.id)}</div>`,
        )
        .join('')}
   </article>
 </div>
 <div class="line between bottom-row"><small>源文件不会上传到外部存储服务。预览和原文保存在当前浏览器。</small>${btn('delete-project', '删除此项目', 'link red')}</div>`
}
function previewDoc(doc, index = 0, back = null) {
  let n = Math.min(doc.pages.length - 1, Math.max(0, index))
  function draw() {
    $('panel-view').innerHTML = `${slide(doc, n)}
    <div class="line between row-gap">${btn('doc-prev', icon('left') + '上一页', 'soft', '', n === 0 ? 'disabled' : '')}<span>${esc(doc.pages[n].loc)} / ${doc.pages.length}</span>
      ${btn('doc-next', '下一页' + icon('right'), 'soft', '', n === doc.pages.length - 1 ? 'disabled' : '')}</div>
    <details><summary>查看提取文字</summary><p>${esc(doc.pages[n].text) || '此页未提取到文字'}</p></details>`
  }
  modal(
    doc.name,
    '<div id="panel-view"></div>' + (back ? btn('doc-back', '返回版本', 'link') : ''),
    null,
    '',
    'wide-modal',
  )
  actions['doc-prev'] = () => {
    if (n) {
      n--
      draw()
    }
  }
  actions['doc-next'] = () => {
    if (n < doc.pages.length - 1) {
      n++
      draw()
    }
  }
  actions['doc-back'] = back
  draw()
}
async function viewVersion(id) {
  const v = latestById(project, id),
    all = await docsFor(v)
  modal(
    'V' + v.number + ' · 材料快照',
    `<p>${date(v.created)}　${esc(v.updates.join('，'))}</p>${all.map((d) => `<div class="record-row"><b class="grow">${esc(d.name)}</b>${btn('doc-from-version', '查看', 'link', d.id)}</div>`).join('')}`,
  )
  actions['doc-from-version'] = (k) =>
    previewDoc(
      all.find((d) => d.id === k),
      0,
      () => viewVersion(id),
    )
}
const availableSessionLock = async (pid) =>
  navigator.locks.request('dal-' + pid, { ifAvailable: true }, (lock) => !!lock)
let release
async function toBooth(target = null, override = null, setup = null) {
  if (!hasAccess() || inSession()) return
  const newest = await get('projects', project.id)
  if (!newest) return toast('这个项目已删除，请刷新。')
  if (!override && version(newest).id !== current().id) {
    await loadProject(project.id)
    go('home')
    return toast('材料刚刚更新，请确认当前版本。')
  }
  let v = override || current()
  const fixedDocs = await docsFor(v)
  if (!fixedDocs.length) return toast('无法打开当时的材料。')
  const all = materialBank(project, fixedDocs, v)
  const weak = queueFor(sessions, v.id, fixedDocs)
    .filter((x) => !x.changed)
    .map((x) => x.t.item.key)
  const covered = all
    .filter((q) => ['已解释', '已掌握'].includes(questionState(q, sessions, v.id)))
    .map((q) => q.key)
  const before = tab
  function unlock() {
    release?.()
    release = null
  }
  function leave() {
    unlock()
    if (before === 'review') go('review')
    else go(before)
  }
  async function done(s, connection) {
    unlock()
    if (s.first && s.segments.some((t) => t.item?.key === s.first)) chosen = ''
    for (const t of s.segments) {
      if (t.item?.case && !t.item.case.research && t.text && !t.skipped) markPracticed(t.item.case.id)
    }
    const latest = await get('projects', project.id)
    if (latest && version(latest).id !== current().id) await loadProject(latest.id)
    sessions = await sessionsFor(project)
    currentMaterial = s
    tab = 'review'
    header()
    await openReport(s, true, connection)
  }
  const enter = async () => {
    try {
      closeReview()
      capabilities = await (
        await fetch('/capabilities', { signal: AbortSignal.timeout(2500) })
      )
        .json()
        .catch(() => capabilities)
    } catch {
      capabilities = { asr: false, vision: false }
    }
    try {
      await preview({
        project,
        docs: fixedDocs,
        ver: v,
        bank: all,
        weak,
        covered,
        first: target?.mode === 'full' ? '' : chosen,
        target,
        connection: settingsConnection,
        capabilities,
        setup,
        back: leave,
        finished: done,
        chooseDeck: (exit, settings) =>
          pickDeck(() => {
            exit()
            unlock()
          }, settings),
        modelSettings: (apply) => modelModal(() => apply(settingsConnection)),
      })
    } catch (err) {
      unlock()
      toast(err.message)
    }
  }
  if (!navigator.locks) return enter()
  navigator.locks.request('dal-' + project.id, { ifAvailable: true }, async (lock) => {
    if (!lock) return toast('另一标签页已进入设备检查或录制。')
    const barrier = new Promise((resolve) => (release = resolve))
    await enter()
    await barrier
  })
}
async function openReport(s, auto = false, connection = settingsConnection, focusId = null) {
  await report({
    s,
    project,
    docs: await docsFor(latestById(project, s.version)),
    sessions,
    focusId,
    connection,
    auto,
    onBack: () => {
      go('records')
    },
    practice: (target) =>
      toBooth(target, target.mode === 'full' ? current() : latestById(project, s.version)),
    update: async () => {
      sessions = await sessionsFor(project)
    },
    remove: () => removeSession(s.id),
  })
}
async function removeSession(id) {
  const s = sessions.find((x) => x.id === id)
  if (!s) return
  if (navigator.locks && !(await availableSessionLock(project.id))) return toast('请先退出正在进行的答辩。')
  modal(
    '删除本场答辩',
    `<p>将永久删除 ${sessionBrief(s)} 的视频分片、转写、分析和练习引用。项目材料与其他独立场次仍然保留。</p>`,
    async () => {
      closeReview()
      for (const x of sessions)
        if (x.target?.sid === s.id) {
          x.target = { ...x.target, sid: null, removed: true, segment: null }
          await put('sessions', x)
        }
      await eraseTake(s)
      sessions = await sessionsFor(project)
      go('records')
      toast((await flushDeletes()) ? '该场记录已删除。' : '本机浏览器已删除，恢复连接后将重试清理服务副本。')
    },
    '确认删除',
  )
}

function citation(ref) {
  if (!ref) return ''
  return `<button class="cite" data-op="evidence" data-key="${esc(JSON.stringify(ref))}"><span>${esc(ref.file)}　·　${esc(ref.loc)} ↗</span>${esc(ref.quote)}</button>`
}
function prepareCheck() {
  const v = current()
  return `<div class="line between"><h2>核对项目要点</h2>${btn('nav', '管理材料', 'link', 'files')}</div>
 <p>从当前原文提取，点引文回看。没找到依据的地方留为未知。</p>
 ${projectSummary(docs)
   .map(
     ({ label, ref }) =>
       `<div class="check-line"><b>${label}</b><div>${ref ? citation(ref) : tag('未知 · 未找到对应原文', 'amber')}</div></div>`,
   )
   .join('')}
 ${v.number > 1 ? `<div class="notice">${esc(v.updates.join('　'))}</div>` : ''}`
}
function outlineRows() {
  return docs[0].pages.map((p, i) => current().outline?.[i] ?? p.title)
}
function prepareOutline() {
  const deck = docs[0]
  return `<h2>讲解提纲</h2><p>按主讲材料逐页整理关键词。正式录制时这些笔记不会显示。</p>
  <form id="outline-form">${outlineRows()
    .map(
      (value, i) => `<div class="outline-line">
   ${btn('preview-page', slide(deck, i, 'mini'), 'paper', i)}
   <label>${esc(deck.pages[i].loc)}<input name="page${i}" value="${esc(value)}" maxlength="260"></label></div>`,
    )
    .join('')}
   <button class="primary">保存提纲</button></form>`
}
function prepareTiming() {
  const v = current(),
    mins = v.timing?.minutes || project.preferences?.talk || 5
  const fields = ['问题与目标', '现场演示', '实现与创新', '验证与成果', '总结']
  const plan = timingSuggestion(blocks())
  const weights = v.timing?.weights || plan.weights
  const proof = plan.proof
  return `<h2>安排汇报篇幅</h2>
   <p>${v.timing ? '已沿用你保存的时间分配。' : esc(plan.reason)} 拖动滑块后，各部分用时会按比例调整。</p>
   ${proof.map((b) => citation({ ...b, quote: b.text.slice(0, 140) })).join('')}
   <form id="time-form"><label>汇报总时长（分钟）<input name="minutes" type="number" min="1" max="30" required value="${mins}"></label>
   ${fields.map((name, i) => `<label class="weight">${name}<input type="range" min="0" max="100" name="w${i}" value="${weights[i]}"><output></output></label>`).join('')}
   <div class="line wrap"><button class="primary">保存并设为下次汇报时长</button>${btn('suggest-time', '恢复建议比例', 'link')}</div></form>`
}
function updateTiming() {
  const f = $('time-form')
  const weights = [...f.querySelectorAll('[type=range]')].map((x) => +x.value)
  const sum = weights.reduce((a, b) => a + b, 0)
  let used = 0
  f.querySelectorAll('output').forEach((o, i) => {
    const seconds =
      Math.round(((used + weights[i]) * f.minutes.value * 60) / (sum || 1)) -
      Math.round((used * f.minutes.value * 60) / (sum || 1))
    used += weights[i]
    o.textContent = clock(seconds * 1000)
  })
  return { weights, minutes: +f.minutes.value, sum }
}
function recordedItems() {
  const recorded = sessions
    .filter((s) => s.confirmed)
    .flatMap((s) => s.segments.filter((t) => t.kind === 'qa').map((t) => ({ s, t })))
  if (!recorded.length) return '<p class="empty">完成正式答辩后，这里会按场次显示主问题、回答和追问。</p>'
  return recorded
    .map(
      ({ s, t }) => `<div class="record-row">
    <div class="grow"><div class="line wrap">${tag(t.parent ? '追加追问 ' + t.depth : '现场主问题')}<small>V${s.versionNumber} · ${date(s.created)} · ${clock(t.from)}</small></div>
    <b>${esc(t.q)}</b><details><summary>查看发言与提问依据</summary>
      <p>${esc(t.text || '没有提交回答')}</p><small>${esc(t.reason)}</small></details></div>
    ${btn('go-to-question', '定位回放', 'link', s.id + ':' + t.id)}
   </div>`,
    )
    .join('')
}
function prepareQA() {
  const all = bank()
  const weak = queueFor(sessions, current().id, docs)
  const keys = new Set(weak.map((w) => w.t.item.key))
  const groups = questionGroups(
    all.filter(
      (q) =>
        filter === 'all' ||
        (filter === 'history'
          ? q.kind === 'history'
          : filter === 'focus'
            ? keys.has(q.key) || q.stale
            : q.origin === '材料预测'),
    ),
  )
  return `<div class="line between wrap"><h2>问答练习</h2><div class="line">${settingsConnection ? btn('model-bank', icon('spark') + '模型出题', 'link') : ''}${btn('export-qa', icon('save') + '分工手册', 'link')}${btn('import-qa', icon('upload') + '导入问答稿', 'soft')}</div></div>
 <p>这里可以提前看题、整理答题思路。直接答辩不会要求选题。</p>
 <div class="qa-toolbar"><div class="switch">${[
   ['all', '全部'],
   ['history', '历史原题'],
   ['predicted', '预测'],
   ['onsite', '现场问答'],
   ['focus', '复习'],
 ]
   .map(([k, n]) => btn('filter', n, k === filter ? 'selected' : '', k))
   .join('')}</div><div id="tools-host"></div></div>
 ${current().audit ? `<div class="audit-strip"><span>${esc(current().audit.summary)}</span>${btn('open-audit', '复算', 'link')}</div>` : ''}
 ${
   weak.length
     ? `<details class="review-queue" ${filter === 'focus' ? 'open' : ''}><summary>优先复习 · ${weak.length} 项</summary>
 ${weak.map(({ s, t, status, count }) => `<div class="record-row"><div class="grow"><b>${esc(t.q)}</b><small>${esc(status)} · 出现 ${count} 场</small></div>${btn('open-record', '回看', 'link', s.id)}</div>`).join('')}</details>`
     : ''
 }
 ${filter === 'onsite' ? recordedItems() : ''}
 <div class="bank-list" ${filter === 'onsite' ? 'hidden' : ''}>${
   groups
     .map((group) =>
       group
         .map((q, n) => {
           const i = all.findIndex((a) => a.key === q.key)
           const state = questionState(q, sessions, current().id)
           return `<div class="bank-question ${chosen === q.key ? 'picked' : ''}">
   <div class="line between"><div class="line wrap">${tag(q.origin)}${tag(state, state === '待复核' ? 'amber' : 'neutral')}${n === 0 && group.length > 1 ? tag(group.length + ' 条相似题') : ''}</div>
   ${q.stale ? btn('confirm-version', '确认仍适用', 'link', i) : btn('pick', chosen === q.key ? '✓ 已设首问' : '设为首问', 'link', i)}</div>
   <h3>${esc(q.q)}</h3>
   <small>${esc(q.parent ? '接续原题 · ' + q.parent : '考察 ' + q.tag)}　·　${esc(q.origin === '材料预测' ? '根据材料中的主张和证据生成' : q.case?.publisher || q.ref?.file || '项目资料')}</small>
   ${q.case ? btn('source-item', '核对来源与前后文 ↗', 'link', i) : ''}
   <details><summary>查看依据与练习要点</summary>${citation(q.ref)}${citation(q.other)}
    ${q.kind === 'history' ? `<p><b>历史回答　</b>${esc(q.a || '原文没有提供回答')}</p>` : ''}
    <p>${esc(q.hint)}</p><p>可追问　${esc(q.follow)}</p></details>
    <div class="line wrap between">
     ${q.stale ? '' : btn('practice-item', icon('mic') + '单题练习', 'soft', i)}
     <span>${btn('edit-question', esc(q.owner || '分工与编辑'), 'link', i)}
      ${q.kind === 'history' ? btn('split', '拆分', 'link', i) + btn('merge', '合并', 'link', i) : ''}
      ${q.origin !== '材料预测' && q.origin !== '数据核验' ? btn('delete-question', '移除', 'link red', i) : ''}</span>
    </div></div>`
         })
         .join(''),
     )
     .join('') || '<p class="empty">这里还没有题目。可以导入团队问答稿或查看其他分类。</p>'
 }</div>`
}
function prep() {
  const panels = { check: prepareCheck, outline: prepareOutline, time: prepareTiming, qa: prepareQA }
  main.innerHTML = `<div class="title-row"><div><small class="kicker">${esc(project.title)} · V${current().number}</small><h1>分步准备</h1></div>${primaryAction()}</div>
  <div class="prep-grid"><div class="prep-nav">
  ${Object.keys(panels)
    .map((k, i) => btn('part', `<span>0${i + 1}</span>${names[i]}`, k === sub ? 'chosen' : '', k))
    .join('')}
  <small>任选一项准备，随时进场。<br>练习提示只在准备区显示。</small></div>
  <article>${panels[sub]()}</article></div>`
  if (sub === 'qa') {
    $('tools-host').append(tools)
    tools.hidden = false
  }
  if (sub === 'outline') {
    const f = $('outline-form')
    f.oninput = () => {
      current().outline = [...new FormData(f).values()]
      save().catch((e) => toast(e.message))
    }
    f.onsubmit = (e) => {
      e.preventDefault()
      f.oninput()
      toast('提纲已保存。')
    }
  }
  if (sub === 'time') {
    const f = $('time-form')
    f.oninput = updateTiming
    updateTiming()
    f.onsubmit = async (e) => {
      e.preventDefault()
      try {
        const result = updateTiming()
        if (!result.sum) return toast('至少保留一个讲解部分。')
        current().timing = result
        project.preferences = { ...project.preferences, talk: result.minutes }
        await save()
        toast('已更新下次汇报时长。')
      } catch (err) {
        toast(reason(err))
      }
    }
  }
}
async function importQuestions(files) {
  const all = []
  for (const file of files) {
    const doc = await parseFile(file)
    all.push(...parseHistory(fileBlocks([doc])))
  }
  if (!all.length) throw Error('没有找到提问。请按“问：…”和“答：…”分行填写。')
  const prior = project.bank
  const n = prior.length
  for (const row of all) {
    if (
      prior.some((q) => q.origin === '历史原题' && norm(q.q) === norm(row.q) && q.ref.file === row.ref.file)
    )
      continue
    prior.push({
      ...row,
      original: row.q,
      originalAnswer: row.a,
      origin: '历史原题',
      key: uid(),
      version: current().id,
    })
  }
  await save()
  filter = 'history'
  render()
  toast('新增 ' + (prior.length - n) + ' 道历史题。未附回答的题目仍为空。')
}
function personalItem(q) {
  let item = project.bank.find((t) => t.key === q.key)
  if (!item) {
    if (!current().predicted) current().predicted = bank().filter((t) => t.origin === '材料预测')
    item = current().predicted.find((t) => t.key === q.key)
  }
  return item
}
function addCase(item) {
  const existing = project.bank.find((x) => x.case?.id === item.case.id)
  if (!existing) {
    project.bank.unshift({
      ...item,
      origin: item.case.research ? '研究推演' : '历史字幕',
      key: uid(),
      version: current().id,
    })
  }
  chosen = (existing || project.bank[0]).key
  filter = 'all'
  save()
    .then(() => go('prep', 'qa'))
    .catch((err) => toast(err.message))
}
function createResearch() {
  return researchLab({
    scope: () => 'defense',
    accent: '#18181B',
    material: () => (project ? text() : ''),
    example: '你想从哪些真实案例中学习，或有哪些方案需要核实？',
    actionLabel: '加入练习并设为首问',
    mark: (label) => {
      if (project) $('research').textContent = label ? '自主研究 · ' + label : '自主研究与 Watch'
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
        at: f.at,
      }
      const ref = excerpts(blocks()).find((r) => norm(r.quote).includes(norm(f.project_quote)))
      addCase(makeCaseQuestion(item, ref))
    },
  })
}
$('research').onclick = () => showResearch()
$('observe').onclick = () => openWatch(excerpts(blocks()), addCase)
$('audit-entry').onclick = () => {
  openAudit(blocks())
  $('audit').addEventListener(
    'close',
    async () => {
      current().audit = readAudit()
      if (!current().audit && chosen === 'audit-' + current().id) chosen = ''
      await save()
      render(false)
    },
    { once: true },
  )
}
async function modelQuestions() {
  const v = current(),
    p = project
  const rows = makeBank(excerpts(blocks()), scenarios[p.contest])
  if (!rows.length) return toast('请先补充可读取的项目原文。')
  toast('正在核对材料并准备预测题…', 190000)
  try {
    const resp = await fetch('/bank', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        connection: settingsConnection,
        material: text().slice(0, 16000),
        contest: p.contest,
        focus: scenarios[p.contest],
        candidates: rows
          .filter((x) => !x.other)
          .map((x) => ({ id: x.id, tag: x.tag, quote: x.ref.quote, q: x.q })),
      }),
    })
    const result = await resp.json()
    const generated = mergeModelQuestions(rows, result)
    if (!generated.some((x) => x.generated)) throw Error('未取得可核对的题目，保留原有题库。')
    if (v !== current() || p !== project || inSession()) return
    v.predicted = generated
    await save()
    render()
    toast('已核对并更新预测题。')
  } catch (e) {
    toast(e.message)
  }
}

Object.assign(actions, {
  reload: () => location.reload(),
  help: () =>
    modal(
      '第一次使用答练',
      `<p><b>1. 导入材料</b>：上传 PPTX、PDF、DOCX，或直接粘贴项目文字。创建后可选本地规则评委、本机 Codex 或兼容 API。</p><p><b>2. 语音陪练</b>：在设备检查页打开“本机语音转文字”（未安装可一键安装）。开始后直接开口汇报和回答，每说完一句会自动识别并显示文字；也可随时点“补充文字”。</p><p><b>3. 流程与中断</b>：汇报结束后点“结束汇报，进入问答”。如果摄像头画面意外中断，麦克风录音和语音问答会继续；结束答辩后可在复盘里校对文字并重答。</p><p><b>4. 手机练习</b>：点右上角手机图标查看二维码与 HTTPS 局域网启动方法。项目库按浏览器隔离，请在手机页面直接导入材料。手机和电脑都请保持浏览器有存储空间并佩戴耳机。</p>`,
    ),
  nav: (which) => {
    if (!updating) go(which)
  },
  model: () => modelModal(),
  entry: (k) => {
    if (!updating) {
      const title = $('project-name').value,
        contest = $('contest').value
      entryMode = k
      newProject()
      $('project-name').value = title
      $('contest').value = contest
      if ($('source')) $('source').focus()
    }
  },
  'new-file': () => pick(selectFiles),
  create: async () => {
    const title =
      $('project-name').value.trim() ||
      (entryMode === 'text'
        ? draft.trim().split('\n')[0].slice(0, 30)
        : pendingFiles[0].name.replace(/\.[^.]+$/, ''))
    const files =
      entryMode === 'text' ? [new File([draft], title + '.txt', { type: 'text/plain' })] : pendingFiles
    const p = {
      id: uid(),
      title,
      contest: $('contest').value,
      updated: Date.now(),
      versions: [],
      preferences: {},
      bank: [],
    }
    await importFiles(files, p)
  },
  rename: () =>
    modal(
      '项目名称',
      `<label>名称<input name="title" maxlength="60" required value="${esc(project.title)}"></label>`,
      async (a) => {
        if (!a.title.trim()) throw Error('请输入名称。')
        project.title = a.title.trim()
        await save()
        projects = await list('projects')
        render()
      },
    ),
  'more-files': () => pick((files) => importFiles(files)),
  'append-text': () =>
    modal(
      '补充文字材料',
      '<label>文件名<input name="name" required maxlength="60" value="补充说明"></label><textarea name="text" required maxlength="500000" rows="8" placeholder="输入本次新增的内容"></textarea>',
      async (a) => {
        if (!a.text.trim()) throw Error('请填入正文。')
        closeModal()
        await importFiles([new File([a.text], a.name + '.txt', { type: 'text/plain' })])
      },
      '加入项目',
    ),
  broken: brokenPrompt,
  'pick-deck': pickDeck,
  'old-version': viewVersion,
  'preview-doc': (id) => previewDoc(docs.find((d) => d.id === id)),
  'preview-page': (x) => previewDoc(docs[0], +x),
  'open-record': openRecord,
  'delete-record': removeSession,
  'delete-project': () =>
    modal(
      '删除项目',
      `<p>将删除“${esc(project.title)}”的材料版本、问答练习、本机录像和报告。独立研究历史与原始字幕资料需在各自面板管理。此操作不能撤销。</p>`,
      async () => {
        if (navigator.locks && !(await availableSessionLock(project.id))) throw Error('该项目正在录制。')
        await eraseProject(project)
        settingsConnection = null
        project = null
        docs = []
        sessions = []
        tab = 'home'
        await init()
      },
      '删除项目',
    ),
  direct: () => toBooth(),
  'suggest-time': () => {
    const plan = timingSuggestion(blocks())
    $('time-form')
      .querySelectorAll('[type=range]')
      .forEach((x, i) => (x.value = plan.weights[i]))
    updateTiming()
    toast(plan.reason)
  },
  'go-to-question': async (data) => {
    const [sid, id] = data.split(':')
    currentMaterial = sessions.find((s) => s.id === sid)
    tab = 'review'
    header()
    await openReport(currentMaterial, false, settingsConnection, id)
  },
  part: (part) => go('prep', part),
  filter: (k) => {
    filter = k
    render(false)
  },
  'model-bank': modelQuestions,
  'open-audit': () => $('audit-entry').click(),
  'export-qa': () =>
    download(
      project.title + '-答辩分工.txt',
      bank()
        .map((q, i) =>
          [
            `${i + 1}. ${q.origin} · ${q.owner || '待分配'}`,
            q.q,
            q.a && '历史回答　' + q.a,
            q.hint,
            q.ref?.file + ' ' + q.ref?.loc,
            q.case?.url,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n'),
    ),
  'import-qa': () => pick(importQuestions),
  evidence: async (data) => {
    const ref = JSON.parse(data)
    const d =
      ref.doc && project.versions.some((v) => v.files.includes(ref.doc))
        ? await get('documents', ref.doc)
        : docs.find((x) => x.name === ref.file)
    const i = d?.pages.findIndex((p) => p.loc === ref.loc) ?? -1
    if (d && i >= 0) previewDoc(d, i)
    else modal(ref.file, `<small>${esc(ref.loc)}</small><p>${esc(ref.quote)}</p>`)
  },
  'source-item': (idx) => viewOrigin(bank()[+idx].case),
  pick: (i) => {
    const q = bank()[+i]
    chosen = chosen === q.key ? '' : q.key
    render(false)
    toast(chosen ? '下次正式演练将优先问这一题。' : '恢复由评委选择首问。')
  },
  'practice-item': (i) => {
    const item = bank()[+i]
    return toBooth({
      mode: 'answer',
      item,
      question: item.q,
      goal: item.tag,
      action: item.hint,
      page: Math.max(
        0,
        docs[0].pages.findIndex((p) => p.loc === item.ref?.loc),
      ),
    })
  },
  'edit-question': (i) => {
    const q = bank()[+i],
      item = personalItem(q)
    if (!item) return toast('数据核验题由原始记录生成，请在数据核验中修改。')
    modal(
      '整理题目',
      `<label>问题<textarea name="q" required>${esc(q.q)}</textarea></label>
   ${q.kind === 'history' ? `<label>历史回答<textarea name="a">${esc(q.a)}</textarea></label><details><summary>原始记录</summary><p>${esc(q.original)}\n${esc(q.originalAnswer)}</p></details>` : ''}
   <label>负责人<input name="owner" maxlength="40" value="${esc(q.owner)}"></label>
   <label>练习状态<select name="state">${['自动判断', '未练习', '待补充', '待复核', '已掌握'].map((k) => opt(k, k, item.reviewState || '自动判断')).join('')}</select></label>`,
      async (a) => {
        if (!a.q.trim()) throw Error('请填写问题。')
        item.q = a.q.trim()
        item.owner = a.owner.trim()
        if (q.kind === 'history') item.a = a.a.trim()
        item.reviewState = a.state === '自动判断' ? '' : a.state
        item.reviewVersion = current().id
        await save()
        render(false)
      },
    )
  },
  split: (idx) => {
    const q = bank()[+idx],
      item = personalItem(q)
    modal(
      '拆分历史原题',
      `<label>第一问<textarea name="one" required>${esc(q.q)}</textarea></label><label>第二问<textarea name="two" required></textarea></label>`,
      async (a) => {
        if (!a.one.trim() || !a.two.trim()) throw Error('请填写两个问题。')
        item.q = a.one.trim()
        project.bank.push({ ...item, key: uid(), q: a.two.trim(), a: '', parent: item.q })
        await save()
        render(false)
      },
      '拆分',
    )
  },
  merge: (idx) => {
    const item = personalItem(bank()[+idx])
    const candidates = project.bank.filter((q) => q !== item && !q.removed && q.kind === 'history')
    if (!candidates.length) return toast('还需要另一条历史原题。')
    modal(
      '合并问答',
      `<p>${esc(item.q)}</p><label>合并到其后<select name="key">${candidates.map((q) => opt(q.key, q.q)).join('')}</select></label>`,
      async (a) => {
        const to = candidates.find((q) => q.key === a.key)
        item.q += ' ' + to.q
        item.a = [item.a, to.a].filter(Boolean).join('\n')
        item.other = to.ref
        to.removed = true
        await save()
        render()
      },
      '合并',
    )
  },
  'confirm-version': (idx) => {
    const item = personalItem(bank()[+idx])
    modal(
      '确认题目仍适用',
      `<p>${esc(item.q)}</p><p>请确认本版材料仍然支持这道练习题。原有来源将保留。</p>`,
      async () => {
        item.version = current().id
        await save()
        render(false)
      },
      '已核对',
    )
  },
  'delete-question': async (i) => {
    const item = personalItem(bank()[+i])
    if (!item) return
    item.removed = true
    if (chosen === item.key) chosen = ''
    await save()
    render(false)
  },
})
init()
