import { questionHistory } from './practice.mjs'
import { modelLabel, evidenceChoices, retestOutcome } from './coaching.mjs'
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
  similar, statusTitle,
  scenarios,
  projectSummary,
  timingSuggestion,
  materialBank,
  parseHistory,
  queueFor,
  analystConcern,
  projectProgress,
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
  quickTimes = { talk: 2, ask: 2 },
  entryMode = 'file'
let chosen = '',
  settingsConnection = null,
  localStart = false,
  modelConfig = { saved: [], presets: [], active: {} },
  capabilities = { asr: false, vision: false },
  updating = false
let pickerHandler = null,
  showResearch,
  filter = 'all',
  currentMaterial = null
const current = () => version(project)
const bank = () => materialBank(project, docs, current())
function savedProvider(id) {
  return (modelConfig.saved || []).find((item) => item.id === id)
}
// Persist only a public role selection. A temporary API key remains in page memory.
const analystKey = 'dal-analyst-mode'
let temporaryAnalystModel = ''
const analystModelKey = (c) => 'dal-analyst-model:' + (c?.provider || c?.kind || 'local')
function analystModel(c) {
  return c?.kind === 'manual' ? temporaryAnalystModel : localStorage.getItem(analystModelKey(c)) || ''
}
function analystConnection(judge = settingsConnection) {
  const mode = localStart ? 'follow' : localStorage.getItem(analystKey) || 'follow'
  if (mode === 'follow') return judge
  if (mode === 'same') {
    const name = analystModel(judge)
    if (!name || !['saved', 'configured', 'manual'].includes(judge?.kind)) return null
    return { ...judge, model: name, analystModel: name }
  }
  if (mode === 'configured' && modelConfig.environment) return { kind: 'configured', model: modelConfig.environment.model }
  if (mode === 'codex' && modelConfig.codex === 'ready') return { kind: 'codex' }
  const row = mode.startsWith('saved:') && savedProvider(mode.slice(6))
  return row ? { kind: 'saved', provider: row.id, model: row.model, updated: row.updated } : null
}
function withModel(c) {
  if (c?.kind === 'saved') {
    const row = savedProvider(c.provider)
    return row ? { ...c, model: row.model, updated: row.updated } : null
  }
  if (c?.kind === 'configured') return { ...c, model: modelConfig.environment?.model }
  return c
}
function connectionName() {
  if (!settingsConnection) return '本地规则'
  if (settingsConnection.kind === 'codex') return 'Codex'
  if (settingsConnection.kind === 'saved')
    return savedProvider(settingsConnection.provider)?.name || '云端 API'
  if (settingsConnection.kind === 'configured') return modelConfig.environment?.name || '环境 API'
  return settingsConnection.model || '兼容 API'
}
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
        tab === id || (tab === 'review' && id === 'records') ? 'tab selected' : 'tab',
        id,
        tab === id || (tab === 'review' && id === 'records') ? 'aria-current="page"' : '',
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
    let loaded = false
    const configTask = fetch('/config', { signal: AbortSignal.timeout(7000) })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
    projects = (await list('projects')).sort((a, b) => b.updated - a.updated)
    fetch('/capabilities')
      .then((r) => (r.ok ? r.json() : null))
      .then((caps) => {
        if (!caps || inSession()) return
        capabilities = caps
        if (caps.desktop_origin) {
          const { normal, current } = caps.desktop_origin
          main.dataset.portNotice = `常用端口 ${normal} 被占用，当前使用端口 ${current} 的独立项目库。原项目仍保留。请关闭占用程序并从托盘彻底退出答练后重新启动。`
        }
        if (loaded && project && tab === 'home') home()
      })
      .catch(() => {})
    if (projects.length)
      await loadProject(projects.find((p) => p.id === localStorage.getItem(projectKey))?.id || projects[0].id)
    const cfg = await configTask
    if (cfg) {
      modelConfig = cfg
      if (!settingsConnection) {
        const training = cfg.active?.training
        settingsConnection =
          training === 'codex'
            ? { kind: 'codex' }
            : training === 'environment'
              ? { kind: 'configured' }
              : training && (cfg.saved || []).some((item) => item.id === training)
                ? { kind: 'saved', provider: training }
                : null
      }
    }
    loaded = true
    render()
    refreshStorage()
    window.addEventListener('online', refreshStorage)
  } catch (e) {
    main.innerHTML = `<h1>无法打开项目</h1><p>${esc(e.message)}</p>${btn('reload', '重新加载', 'primary')}`
  }
}
async function refreshStorage() {
  await flushDeletes()
  const pending = (await list('sessions')).filter((s) => s.confirmed && !s.synced)
  let cursor = 0
  async function worker() {
    while (cursor < pending.length) {
      const s = pending[cursor++]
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
  await Promise.all([worker(), worker()])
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
    ? `<button type="button" class="status-button model-status" data-op="model" aria-label="模型与云服务，当前为${esc(connectionName())}" title="配置评委、研究与 Watch 模型">${icon('spark')}<span class="status-text"><span class="status-prefix">模型与云服务 · </span>${esc(connectionName())}</span></button>
   <button type="button" class="status-button engine-status" data-op="engines" aria-label="管理端侧引擎" title="管理本机语音、姿态、OCR 引擎与算力档位">${icon('settings')}<span class="status-text">端侧引擎</span></button>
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
 <h1>${project ? '新建答辩项目' : entryMode === 'quick' ? '几分钟，先练一场' : '把项目材料，变成一场真实演练'}</h1>
 <p>${entryMode === 'quick' ? '无需完整 PPT，写下主题和两三条要点即可。汇报、追问与复盘一次连贯完成。' : '上传 PPT 或项目文档。答练会保留原文依据，串起限时汇报、评委追问与逐句复盘。'}</p></div>
 <div class="switch" role="group" aria-label="选择演练与材料输入方式">${btn('entry', icon('upload') + '完整项目', entryMode === 'file' ? 'selected' : '', 'file', `aria-pressed="${entryMode === 'file'}"`)}${btn('entry', icon('edit') + '粘贴文字', entryMode === 'text' ? 'selected' : '', 'text', `aria-pressed="${entryMode === 'text'}"`)}${btn('entry', icon('play') + '轻演练', entryMode === 'quick' ? 'selected' : '', 'quick', `aria-pressed="${entryMode === 'quick'}"`)}</div>
 ${
   entryMode === 'file'
     ? `<button class="drop ${pendingFiles.length ? 'has-files' : ''}" id="drop" data-op="new-file">
  <span class="upload-icon">${icon(pendingFiles.length ? 'file' : 'upload')}</span>
  <b>${pendingFiles.length ? esc(initialLabel()) : '拖入文件到这里，或点击选择'}</b>
  <small>${pendingFiles.length ? '已选 ' + pendingFiles.length + ' 份 · 点击可重新选择' : '支持 PPTX / PDF / DOCX / TXT / MD · 单份不超过 50 MB'}</small></button>`
     : entryMode === 'quick'
       ? `<textarea id="source" rows="6" maxlength="500000" aria-label="轻演练主题或汇报要点" placeholder="填写一个简短主题或 2–3 句汇报要点（至少 15 个字）。">${esc(draft)}</textarea>
  <div class="pair"><label>汇报时长<select id="quick-talk">${[1, 2, 3, 5].map((x) => `<option value="${x}" ${x === quickTimes.talk ? 'selected' : ''}>${x} 分钟</option>`).join('')}</select></label>
  <label>问答时长<select id="quick-ask">${[1, 2, 3, 5].map((x) => `<option value="${x}" ${x === quickTimes.ask ? 'selected' : ''}>${x} 分钟</option>`).join('')}</select></label></div>
  <button type="button" class="link" data-op="quick-sample">用示例快速体验</button>`
       : `<textarea id="source" rows="6" maxlength="500000" aria-label="项目材料" placeholder="简要介绍项目目标、技术方案、核心数据与验证结果（至少 10 个字）。">${esc(draft)}</textarea>`
 }
 <div class="pair">
 <label>项目名称<input id="project-name" maxlength="60" placeholder="${entryMode === 'quick' ? '默认：课堂轻演练' : entryMode === 'file' ? '默认沿用文件名' : '给这次演练起个名字'}"></label>
 <label>答辩场景<select id="contest">${Object.keys(scenarios)
   .map((x) => opt(x, x))
   .join('')}</select></label></div>
 <div role="status" id="import-status" aria-live="polite"></div>
 <div class="create-row"><small class="under" id="create-hint"></small><button class="primary wide" data-op="create" id="create">${entryMode === 'quick' ? '立即开始轻演练' : '创建并进入工作台'}</button></div></div>
 <aside class="studio-brief"><div>
  <h2>四步完成一次高质量演练</h2>
  <ol class="spec-list">${[
    ['原文与口径快照', '每次材料更新保留版本，评委问题能回到原文核对。'],
    ['限时汇报与语音问答', '开启免按键演练，汇报和回答结束后自动接续。'],
    ['连续追问与数据核对', '评委根据你的回答决定是否追问、换角度或结束。'],
    ['回放定位与针对重练', '复盘逐句原话与时间轴，支持单题重答和章节重讲。'],
  ]
    .map(([a, b], i) => `<li><span>${i + 1}</span><div><b>${a}</b><small>${b}</small></div></li>`)
    .join('')}</ol></div>
  <div class="spec-note"><b><span>隐私与安全</span><span class="privacy-pill">本地优先</span></b><p>录音录像与材料分片默认只存在当前浏览器和这台电脑的服务目录中；语音转写在本机运行。只有选用外部模型或在线 TTS 时才会发送对应必要文本。</p></div></aside>
 </div>`
  function state() {
    const size = materialSize(draft)
    const minimum = entryMode === 'quick' ? 15 : 10
    $('create').disabled = entryMode === 'file' ? !pendingFiles.length : size < minimum
    $('create-hint').textContent =
      entryMode === 'file'
        ? pendingFiles.length
          ? `已选择 ${pendingFiles.length} 份材料，将在本机解析；完成后即可查看材料线索并开始演练。`
          : '选择至少一份材料后即可创建。本机解析完成后即可查看材料线索。'
        : entryMode === 'quick'
          ? size < minimum
            ? `再输入 ${minimum - size} 字即可开始轻演练，也可直接使用示例。`
            : `已输入 ${size} 字，开始后将直接进入演练设备检查。`
          : size < minimum
            ? `再输入 ${minimum - size} 字即可创建。建议包含项目目标、方案和验证结果。`
            : `已输入 ${size} 字，将在本机解析；完成后即可查看材料线索并开始演练。`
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
  if (files.length > 8 || files.some((f) => f.size > 52428800))
    return toast('一次最多 8 份，单份不能超过 50 MB。')
  const name = $('project-name').value,
    contest = $('contest').value
  pendingFiles = files
  newProject()
  $('project-name').value = name
  $('contest').value = contest
}
async function importFiles(files, create = null, quick = false) {
  if (!files.length) return
  if (updating) return toast('正在解析上一批材料，请稍后再选择文件。')
  if (files.length > 8) throw Error('请分批补充材料，每次最多 8 份。')
  const target = create || project
  const prior = create ? [] : await docsFor(current(), null)
  if (updating || (!create && target !== project)) return
  updating = true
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
    quickTimes = { talk: 2, ask: 2 }
    if (create) {
      // 新项目先用本地评委与复盘，不覆盖已保存的服务配置。
      settingsConnection = null
      localStart = true
    }
    go('home')
    if (failed.length) brokenPrompt()
    else if (create && quick) await toBooth()
    else if (!create) toast(`当前版本 V${current().number}。旧版记录仍可回看。`)
  } finally {
    updating = false
    document.body.classList.remove('parsing')
    busy?.removeAttribute('aria-busy')
  }
}
function brokenPrompt() {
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

async function providerApi(action, body = {}) {
  const res = await fetch('/providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...body }),
  })
  const data = await res.json()
  if (!res.ok) throw Error(data.error || '模型服务配置失败。')
  return data
}

async function modelModal(after, purpose = 'training') {
  const p = project.id
  modal('模型与云服务', '<p>正在读取本机模型配置…</p>', null, '', 'wide-modal model-modal')
  let config = {}
  try {
    config = await (await fetch('/config', { signal: AbortSignal.timeout(7000) })).json()
    if (!config.saved || !config.presets) throw Error('配置服务尚未更新，请重启本机服务。')
  } catch (err) {
    if ($('panel').open) document.querySelector('#panel .dialog-inner').innerHTML = `<p>${esc(err.message || '无法读取模型配置。')}</p>`
    return
  }
  if (!$('panel').open || p !== project.id || !$('dialog-form')?.textContent.includes('正在读取')) return
  modelConfig = config
  const research = purpose === 'research'
  const active = config.active?.[purpose]
  const choices = research ? [] : [['local', '本地规则', '无需联网，不调用外部模型；适合先跑通流程。']]
  if (config.codex === 'ready')
    choices.push(['codex', '本机 Codex', research ? '云端模型理解目标并联网检索，本地服务执行 Watch。' : '使用本机已登录的 Codex 账号额度。'])
  if (config.environment)
    choices.push(['configured', config.environment.name + ' · ' + config.environment.model, config.environment.host + ' · 来自启动环境变量'])
  for (const row of config.saved)
    choices.push(['saved:' + row.id, row.name + ' · ' + row.model, row.host + ' · 密钥已保存在本机'])
  choices.push(['manual', research ? '接入云端 API' : '接入 / 管理 API', 'Kimi、DeepSeek、通义、智谱、豆包、OpenAI 与兼容服务'])
  let defaultMode = research
    ? active === 'codex'
      ? 'codex'
      : active === 'environment'
        ? 'configured'
        : savedProvider(active)
          ? 'saved:' + active
          : config.codex === 'ready'
            ? 'codex'
            : 'manual'
    : settingsConnection?.kind === 'saved'
      ? 'saved:' + settingsConnection.provider
      : settingsConnection?.kind || 'local'
  if (!choices.some(([key]) => key === defaultMode)) defaultMode = research ? 'manual' : 'local'
  const analystMode = localStart ? 'follow' : localStorage.getItem(analystKey) || 'follow'
  const analystChoices = [['follow', '沿用现场评委'], ['same', '同一 API，另选复盘模型'], ...choices.filter(([key]) => key !== 'manual')]
  if (!analystChoices.some(([key]) => key === analystMode)) analystChoices.push([analystMode, '原服务不可用，暂用本地复盘'])
  const activeRow = savedProvider(active)
  const currentLabel = !research ? connectionName() : active === 'codex' ? '本机 Codex' : activeRow ? activeRow.name + ' · ' + activeRow.model : active === 'environment' ? '启动环境配置' : '尚未指定'
  modal(
    '模型与云服务',
    `<div class="model-purpose" role="group" aria-label="配置用途">
      <button type="button" data-purpose="training" class="${research ? '' : 'selected'}" aria-pressed="${!research}">答辩评委<small>现场提问与会后分析</small></button>
      <button type="button" data-purpose="research" class="${research ? 'selected' : ''}" aria-pressed="${research}">研究与 Watch<small>云端理解目标、检索与观察</small></button>
    </div>
    <div class="model-strategy"><span>${research ? '当前研究服务' : '现场评委'}</span><b>${esc(currentLabel)}</b><small>${research ? 'Watch 是后台任务，需使用 Codex 或已保存的 API；公开检索由本机服务执行。' : '本地规则可直接练习。需要更灵活的追问时，可选择其他服务。'}</small></div>
    <details class="model-options" ${research || defaultMode !== 'local' ? 'open' : ''}><summary>切换${research ? '研究服务' : '评委与设置会后分析'}</summary>
    <div class="provider-list">${choices.map(([key, label, note]) => `<label class="provider"><input type="radio" name="mode" value="${key}" ${defaultMode === key ? 'checked' : ''}><span><b>${esc(label)}</b><small>${esc(note)}</small></span></label>`).join('')}</div>
    ${research ? '' : `<label class="analyst-choice">会后分析师<select id="analyst-mode" name="analyst">${analystChoices.map(([key, label]) => opt(key, label, analystMode)).join('')}</select><small>仅在确认结束后复核，可选另一个已保存的模型。选择本地规则可关闭云端复盘。</small></label>
    <label id="analyst-override" hidden>复盘模型名称<input name="analystModel" maxlength="120" placeholder="使用现场 API 的同一地址和密钥"><small>请填写该账号支持的完整模型名。仅会后复盘使用此模型。</small></label>`}
    <details class="api-manager" ${defaultMode === 'manual' ? 'open' : ''}><summary>API 接入、测试与密钥管理</summary>
      <div class="api-grid">
        <label>服务商<select name="preset" id="provider-preset">${config.presets.map((row) => opt(row.id, row.name, 'moonshot')).join('')}</select></label>
        <label>API Key<input name="key" id="provider-key" type="password" autocomplete="off" placeholder="只发往本机 Python 服务"></label>
      </div>
      <details id="provider-advanced"><summary>自定义高级设置</summary>
        <label>模型名称<input name="model" id="provider-model" list="provider-models" placeholder="选择服务商后自动填写"><datalist id="provider-models"></datalist></label>
        <label class="api-url">完整接口地址<input name="url" id="provider-url" type="url" placeholder="https://…/v1/chat/completions"></label>
      </details>
      <div class="provider-actions"><button type="button" class="soft" id="test-provider">测试连接</button><button type="button" class="link danger-link" id="delete-provider" hidden>删除已保存配置</button><small id="provider-test" role="status">测试只发送“连接正常”，不会发送项目材料。</small></div>
      ${research ? '<small>研究与 Watch 在后台运行，API 配置会保存到本机用户目录；不会写入项目或浏览器数据库。</small>' : '<label class="tick remember-key"><input type="checkbox" id="remember-key" checked><span>保存到这台电脑<small>保存后也可用于 Watch；取消则密钥仅在当前页面使用</small></span></label>'}
    </details>
    </details>
    <div class="model-privacy">${research ? '启动研究后才会发送目标、材料摘录和公开证据。Watch 复查默认不调用模型，只有勾选“变化筛选”才追加调用。' : '外部评委接收材料摘录、逐轮问答与决策日志。免按键模式下，停顿时也会发送当前转写用于判断。外部分析师在结束后接收转写、引文与统计。整改复测还会发送上次对应回答和本次选定的证据。不会发送音视频。'}密钥只保存于本机用户目录，配置文件不进入仓库，也不会在接口响应中返回。</div>`,
    async (a) => {
      let selected = a.mode
      if (!research && a.analyst === 'same' &&
          (['local', 'codex'].includes(selected) || !a.analystModel?.trim()))
        throw Error('使用同一 API 的其他模型时，请先选择 API 评委并填写复盘模型名。')
      if (selected === 'manual') {
        const payload = {
          preset: a.preset,
          url: a.url,
          model: a.model,
          key: a.key,
          use_training: !research && $('remember-key')?.checked,
          use_research: research,
        }
        if (research || $('remember-key')?.checked) {
          const result = await providerApi('save', payload)
          modelConfig = { ...modelConfig, ...result }
          selected = 'saved:' + result.provider.id
        } else {
          if (!a.url || !a.model?.trim() || !a.key?.trim()) throw Error('请填完接口地址、模型和 API Key。')
          settingsConnection = { kind: 'manual', url: a.url, model: a.model.trim(), key: a.key }
        }
      }
      if (selected !== 'manual') {
        const id = selected.startsWith('saved:') ? selected.slice(6) : selected === 'configured' ? 'environment' : selected
        const next = await providerApi('select', { id, purpose })
        modelConfig = { ...modelConfig, ...next }
      }
      if (!research) {
        settingsConnection = selected === 'local' ? null : selected === 'manual' ? settingsConnection : selected.startsWith('saved:') ? { kind: 'saved', provider: selected.slice(6) } : { kind: selected }
        if (a.analyst === 'same') {
          if (settingsConnection.kind === 'manual') temporaryAnalystModel = a.analystModel.trim()
          else localStorage.setItem(analystModelKey(settingsConnection), a.analystModel.trim())
        }
        localStart = false
        localStorage.setItem(analystKey, a.analyst || 'follow')
      }
      header()
      if (!inSession() && (tab === 'home' || tab === 'review' || (tab === 'prep' && sub === 'qa'))) render(false)
      if (research) toast('研究与 Watch 已使用所选云端服务。')
      if (typeof after === 'function') await after()
    },
    research ? '用于研究与 Watch' : '用于答辩评委',
    'wide-modal model-modal',
  )
  document.querySelectorAll('[data-purpose]').forEach((button) => (button.onclick = () => modelModal(after, button.dataset.purpose)))
  if (!research) {
    const selector = $('analyst-mode')
    const override = $('analyst-override')
    const input = override.querySelector('input')
    const syncOverride = () => {
      override.hidden = selector.value !== 'same'
      input.required = !override.hidden
    }
    const loadOverride = () => {
      const mode = $('dialog-form').elements.mode.value
      input.value = analystModel(mode.startsWith('saved:') ? { provider: mode.slice(6) } : { kind: mode })
    }
    selector.onchange = syncOverride
    document.querySelectorAll('#dialog-form [name=mode]').forEach((el) => el.addEventListener('change', loadOverride))
    loadOverride()
    syncOverride()
  }
  const preset = $('provider-preset')
  function fillProvider() {
    const meta = config.presets.find((row) => row.id === preset.value) || config.presets.at(-1)
    const old = config.saved.find((row) => row.id === preset.value)
    $('provider-url').value = old?.url || meta.url || ''
    $('provider-model').value = old?.model || meta.model || ''
    $('provider-advanced').open = !$('provider-url').value || !$('provider-model').value
    $('provider-key').value = ''
    $('provider-key').placeholder = old ? '原地址可留空，修改地址需重新填写' : '输入对应平台的 API Key'
    $('provider-models').innerHTML = (meta.models || []).map((name) => `<option value="${esc(name)}"></option>`).join('')
    $('delete-provider').hidden = !old
    $('provider-test').textContent = old ? `已保存于本机 · ${old.host} · 测试不会发送项目材料。` : '测试只发送“连接正常”，不会发送项目材料。'
  }
  const manager = document.querySelector('#dialog-form .api-manager')
  const manual = document.querySelector('#dialog-form [name=mode][value=manual]')
  function editProvider() {
    if (!manual.checked) manual.click()
  }
  manual.addEventListener('change', () => {
    if (manual.checked) manager.open = true
  })
  preset.onchange = () => {
    editProvider()
    fillProvider()
  }
  for (const id of ['provider-model', 'provider-url', 'provider-key'])
    $(id).addEventListener('input', editProvider)
  fillProvider()
  $('test-provider').onclick = async () => {
    const button = $('test-provider')
    button.disabled = true
    $('provider-test').textContent = '正在请求服务商验证，通常需要几秒…'
    try {
      const result = await providerApi('test', {
        id: preset.value,
        preset: preset.value,
        url: $('provider-url').value,
        model: $('provider-model').value,
        key: $('provider-key').value,
      })
      $('provider-test').textContent = `连接成功 · ${result.model} 已返回结果。现在可以确认使用。`
    } catch (err) {
      $('provider-test').textContent = err.message
    } finally {
      button.disabled = false
    }
  }
  $('delete-provider').onclick = async () => {
    const row = savedProvider(preset.value)
    if (!row || !confirm(`删除本机保存的 ${row.name} 配置与密钥？`)) return
    await providerApi('delete', { id: row.id })
    localStorage.removeItem(analystModelKey({ provider: row.id }))
    if (settingsConnection?.provider === row.id) settingsConnection = null
    if (localStorage.getItem(analystKey) === 'saved:' + row.id) localStorage.setItem(analystKey, 'local')
    await modelModal(after, purpose)
  }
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
const historyGroups = () => questionHistory(sessions, project.id, project.questionLinks)

function historyBoard() {
  const groups = historyGroups()
  if (!groups.length) return ''
  const rows = groups.map(g => {
    const last = g.entries.at(-1)
    const first = g.entries[0]
    const dateRange = date(first.s.created) + (first.s !== last.s ? ' → ' + date(last.s.created) : '')
    return `<details class="history-topic"><summary><b>${esc(first.t.q)}</b>
      <small>${g.scenes.size} 场 · ${g.entries.length} 次问答 · ${esc(dateRange)}</small></summary>
      ${g.entries.map(({s,t,id,root}) => {
        const result = s.target?.retest ? retestOutcome(s, sessions.find(x => x.id === s.target.sid)) : null
        const label = result ? (current().id !== s.version ? '旧版复测 · ' : '') + result.label :
          t.unanswered ? '未作答' : s.flags?.[t.id] || statusTitle(t.judgment?.status)
        const ref = s.target?.evidence || t.item?.ref
        return `<div class="history-turn">
          <small>V${s.versionNumber} · ${esc(date(s.created))} · ${clock(t.from)} · ${esc(label)}</small>
          <b>${t.parent ? '追问 · ' : ''}${esc(t.q)}</b>
          <p>${esc(t.text || '没有可读转写')}</p>
          ${ref?.quote ? `<small>当时依据 · ${esc([ref.file, ref.loc, ref.quote].filter(Boolean).join(' · '))}</small>` : ''}
          ${s.confirmation?.note ? `<small>当时核验 · ${esc(s.confirmation.note)}</small>` : ''}
          <div class="line wrap">${btn('go-to-question','回看原答','link',id)}
          ${!t.unanswered ? btn('retest','复测这道题','link',id) : ''}
          ${id === root && groups.length > 1 ? btn('link-topic','关联合并','link',root) : ''}
          ${id === root && g.roots.size > 1 ? btn('unlink-topic','单独归档','link',root) : ''}</div>
        </div>`
      }).join('')}</details>`
  })
  return `<article class="question-history"><div class="line between wrap"><h2>问题轨迹</h2>
    <small>${groups.length} 个主题 · 按最近练习排序</small></div>
    <p>展开查看历次回答与依据。追问和重答跟随原题，手动归类不改变核验结果。</p>
    ${rows.slice(0,3).join('')}${rows.length > 3 ? `<details><summary>其余 ${rows.length-3} 个主题</summary>${rows.slice(3).join('')}</details>` : ''}</article>`
}

async function assignTopic(roots, key) {
  const latest = await get('projects', project.id)
  if (!latest || latest.id !== project.id) throw Error('请重新打开项目。')
  latest.questionLinks ??= {}
  for (const root of roots) latest.questionLinks[root] = key
  await put('projects', latest)
  project.questionLinks = latest.questionLinks
  render(false)
  toast('已更新问题归类，原始记录和核验结果不变。')
}

function linkTopic(root) {
  const groups = historyGroups()
  const group = groups.find(g => g.roots.has(root))
  if (!group) return
  const a = group.entries[0].t
  const ranked = groups.filter(g => g !== group).map(g => {
    const b = g.entries[0].t
    const sameSource = a.item?.ref?.quote && a.item.ref.quote === b.item?.ref?.quote
    return { g, score: similar(a.q,b.q) + (sameSource ? 1 : 0) }
  }).sort((a,b) => b.score-a.score)
  modal('合并问题轨迹', `<p>${esc(a.q)}</p><label>选择同一质疑的另一种问法（按出处、措辞相似度排序）
    <select name="topic" required><option value="">请选择</option>${ranked.map(({g},i) =>
      `<option value="${i}">${esc(g.entries[0].t.q)} · ${g.scenes.size} 场</option>`).join('')}</select></label>
    <small>两组记录会一起展示，可通过单独归档拆开。不会自动确认整改。</small>`,
    ({topic}) => assignTopic([...group.roots,...ranked[+topic].g.roots], uid()), '确认合并')
}

function retestBoard() {
  const open = queueFor(sessions, current().id, docs)
  const passed = sessions.filter((s) => s.confirmed && s.target?.retest && s.version === current().id &&
    retestOutcome(s, sessions.find((x) => x.id === s.target.sid)).passed)
  if (!open.length && !passed.length) return ''
  return `<article class="retest-board"><div class="line between wrap"><h2>整改与复测</h2>
    <small>V${current().number} · 待处理 ${open.length} 项 · 已确认通过 ${passed.length} 场</small></div>
    ${open.slice(0, 3).map(({ s, t, status, outcome }) => `<div class="record-row">
      <div class="grow"><b>${esc(t.q)}</b><small>V${s.versionNumber} · ${esc(status)} · ${esc(outcome?.detail || analystConcern(s, t)?.action || t.judgment?.action || t.item.hint || '补充可核对的依据')}</small></div>
      <div class="line wrap">${btn('go-to-question', '回看原答', 'link', s.id + ':' + t.id)}
      ${btn('retest', '用当前材料复测', 'soft', s.id + ':' + t.id)}</div>
    </div>`).join('')}
    ${open.length > 3 ? btn('retest-all', '查看全部 ' + open.length + ' 项', 'link') : ''}
    ${passed.length ? `<details><summary>查看已确认的复测记录</summary>${passed.map(sessionRow).join('')}</details>` : ''}
  </article>`
}

async function startRetest(key) {
  const [sid, id] = key.split(':')
  const prior = await get('sessions', sid)
  const t = prior?.segments.find((c) => c.id === id && c.kind === 'qa')
  if (prior?.pid !== project.id || !prior?.confirmed || !t) return toast('原记录已不可用，请返回答辩记录刷新。')
  const v = current()
  const old = latestById(project, prior.version)
  const choices = evidenceChoices(docs, old ? await docsFor(old) : [], t)
  const concern = analystConcern(prior, t)
  const needsProof = concern?.type === 'project' || t.judgment?.status === 'project' || prior.flags?.[id] === '待补材料' || !!prior.target?.needsProof
  const instruction = concern?.action || t.judgment?.action || t.item.hint || '补充可核对的依据。'
  const options = choices.map((c, i) => opt(i, (c.changed ? '有变化 · ' : '') + c.file + ' · ' + c.loc + ' · ' + c.quote.slice(0, 30))).join('')
  modal('用当前材料复测',
    `<div class="retest-source"><small>基准 V${prior.versionNumber} → 本次 V${v.number}</small>
      <h3>${esc(t.q)}</h3><p>上次回答　${esc(t.text || '未作答')}</p><p>整改要求　${esc(instruction)}</p></div>
    <label>关联当前材料中的依据<select id="retest-evidence" name="evidence"><option value="">本次仅练习表达</option>${options}</select></label>
    <p id="evidence-preview" class="retest-source"></p>
    <small>${needsProof ? '本题需要补证。未关联材料时可以试答，但不能确认补证完成。' : '复测沿用原问题，可选择最有帮助的证据。'}标记“有变化”仅表示这段文字未在旧材料中出现。</small>`,
    async (a) => {
      const evidence = a.evidence === '' ? null : choices[+a.evidence]
      const page = evidence?.doc === docs[0].id ? evidence.page : Math.min(t.page || 0, docs[0].pages.length - 1)
      const item = { ...t.item, id: 'retest-' + t.id, version: v.id, ref: evidence, other: null, stale: false, origin: '整改复测' }
      // The original question stays frozen, but old reference answers are not current evidence.
      delete item.a
      delete item.case
      delete item.talkId
      closeModal()
      await toBooth({ mode: 'answer', retest: true, sid, segment: id, baseRevision: prior.revision || 0,
        needsProof, evidence, item, question: t.q, goal: t.q, action: instruction, page })
    }, '进入复测')
  const select = $('retest-evidence')
  if (choices[0]?.score > 0) select.value = '0'
  select.onchange = () => {
    $('evidence-preview').textContent = select.value === '' ? '暂不关联材料' : choices[+select.value].quote
  }
  select.onchange()
}

function quickCheck() {
  const items = bank()
  const index = items.findIndex((q) => !q.stale && q.ref?.quote && ['compare', 'metric', 'revision'].includes(q.kind))
  const first = index >= 0 ? index : items.findIndex((q) => !q.stale && q.ref?.quote)
  const missing = projectSummary(docs).filter((field) => !field.ref).slice(0, 3)
  return `<article class="quick-check line between wrap">
    <div><h2>快速体检</h2>
      ${missing.length ? `<p>暂未识别到${missing.map((field) => field.label).join('、')}的依据，建议核对或补充原文。</p>` : ''}
      ${first >= 0 ? `<b>试答首问 · ${esc(items[first].q)}</b>` : '<p>补充可复制的方案描述或测试数据，即可生成针对材料的首问。</p>'}
    </div>
    ${first >= 0 ? btn('practice-item', '练这道题', 'soft', first) : btn('nav', '补充材料', 'soft', 'files')}
  </article>`
}

function home() {
  const deck = docs[0],
    v = current(),
    past = sessions[0],
    completed = sessions.filter((s) => s.confirmed).length,
    talk = project.preferences?.talk || 5,
    ask = project.preferences?.ask || 5,
    quick = project.practiceMode === 'quick'
  const preparation = [
    ['check', 'eye', '材料核对', '确认目标、方案与关键数据都有原文依据'],
    ['outline', 'book', '讲解提纲', '逐页整理讲解关键词与表达重点'],
    ['time', 'time', '篇幅安排', '按评分重点分配汇报时间'],
    ['qa', 'chat', '问答练习', '提前看题、分工，或针对薄弱项重练'],
  ]
  main.innerHTML = `<div class="title-row home-hero"><div><span class="tag">${quick ? '轻演练' : esc(project.contest)}</span><h1><span class="project-title">${esc(project.title)}</span>${ib('rename', '重命名', 'edit')}</h1>
 <p>主讲材料 V${v.number} · ${deck.pages.length} ${deck.brief ? '页答辩节选' : deck.render === 'text' ? '段' : '页'} · 已完成 ${completed} 场练习</p></div>
 <div class="line home-actions">${btn('nav', icon('files') + '管理材料', 'soft', 'files')}</div></div>
 ${materialNotes()}
 ${quickCheck()}
 <section class="practice-launch" aria-labelledby="launch-title">
  <div class="launch-main">
   <div class="line between wrap launch-heading"><span class="session-label"><i></i>${quick ? '下一场轻演练' : '下一场完整演练'}</span><span class="launch-model">${icon('spark')}${esc(connectionName())}</span></div>
   <h2 id="launch-title">${quick ? '先说清主题，再接受评委追问' : '先汇报，再接受评委追问'}</h2>
   <p>${quick ? '为课堂展示和快速试练准备，沿用当前要点与时长，结束后仍可逐句复盘。' : '从设备检查到逐句复盘，一场连贯完成。无需提前选题，也不必重复上传材料。'}</p>
   <div class="session-facts" aria-label="本场设置"><div><small>汇报</small><b>${String(talk).padStart(2, '0')}:00</b></div><div><small>问答</small><b>${String(ask).padStart(2, '0')}:00</b></div><div><small>材料版本</small><b>V${v.number}</b></div></div>
   <div class="practice-path" aria-label="演练流程">${[
     ['settings', '设备检查'],
     ['play', '项目汇报'],
     ['chat', '评委问答'],
     ['replay', '回放复盘'],
   ].map(([i, label]) => `<div>${icon(i)}<b>${label}</b></div>`).join('')}</div>
  </div>
  <div class="launch-action"><span class="ready-note ${capabilities.asr ? 'ready' : ''}">${capabilities.asr ? '本机语音转写已就绪' : '可在设备页安装语音转写'}</span>
   ${btn('direct', icon('play') + (quick ? '开始轻演练' : '开始答辩'), 'primary launch-button', '', 'id="direct"')}
   <small>先检查设备与授权，不会直接录制</small>
   ${btn('nav', '先做分步准备', 'link', 'prep')}
  </div>
 </section>
 <div class="overview home-grid">
  <article class="active-file"><div class="line between wrap card-head-row"><div><small class="section-label">本场使用</small><h2>主讲材料 ${tag('V' + v.number, 'ink')}</h2></div>${btn('pick-deck', '切换版本', 'soft')}</div>
   <button id="deck-preview" class="paper" data-op="preview-doc" data-key="${deck.id}" aria-label="预览主讲材料">
     ${slide(deck, 0)}<span class="zoom">${icon('crop')}预览大图</span>
   </button>
   <div class="line between details-row wrap"><div class="grow"><b>${esc(deck.name)}</b>
    <small>${deck.pages.length} ${deck.render === 'text' ? '段 · 文字版' : '页'} · ${date(deck.created)} 上传</small></div>
    ${btn('more-files', icon('add') + '补充材料', 'soft')}</div>
  </article>
  <article class="prep-checklist"><div class="line between card-head-row"><div><small class="section-label">按需准备</small><h2>上场前，再确认一件事</h2></div>${btn('nav', '全部', 'link', 'prep')}</div>
   <div class="prep-list">${preparation.map(([key, ico, title, note]) => `<button type="button" class="prep-item" data-op="part" data-key="${key}"><span class="prep-item-icon">${icon(ico)}</span><span class="grow"><b>${title}</b><small>${note}</small></span>${icon('right')}</button>`).join('')}</div>
  </article>
 </div>
 ${retestBoard()}${historyBoard()}
 <article class="home-records"><div class="line between card-head-row"><div><small class="section-label">持续进步</small><h2>最近答辩</h2></div>${btn('nav', '全部记录', 'link', 'records')}</div>
  ${past ? sessionRow(past) : `<div class="record-empty">${icon('time')}<div><b>第一场复盘会出现在这里</b><p>完成答辩后，可回到原话、对应材料和每一个追问。</p></div></div>`}
 </article><div id="import-status" role="status"></div>`
}
async function enginesModal() {
  let data = await fetch('/engines').then((r) => {
    if (!r.ok) throw Error('无法读取本机引擎状态。')
    return r.json()
  })
  let pollTimer = null
  const engineList = () =>
    Array.isArray(data.engines)
      ? data.engines
      : ['asr', 'vision', 'ocr'].map((id) => ({ id, ...(data.engines?.[id] || {}) }))
  const profileMarkup = () => {
    const p = data.profile || {}
    const limits = p.limits || {}
    const gpu = p.gpu_name || (p.gpu ? 'GPU 可用' : 'CPU 模式')
    const sampleMs = p.vision_sample_ms ?? p.vision_interval_ms ?? limits.vision_interval_ms ?? '—'
    const ocrWorkers = p.ocr_workers ?? limits.ocr_workers ?? '—'
    const syncConcurrency = p.sync_concurrency ?? limits.sync_concurrency ?? '—'
    return `<div><b>${esc(p.label || '本机硬件自适应画像')} · 自动适配</b><p>${esc(p.cpu_cores ?? '—')} 核 · ${esc(p.ram_gb ?? '—')} GB 内存 · ${esc(gpu)}</p><p>${esc(ocrWorkers)} 路 OCR · 视觉采样 ${esc(sampleMs)} ms · ${esc(syncConcurrency)} 路同步</p><small>用户数据目录：${esc(data.storage?.data_home || '—')}</small></div>`
  }
  const renderEngines = () => {
    const list = engineList()
    const root = document.querySelector('.engine-list')
    if (root)
      root.innerHTML = list
        .map((e) => {
          const id = e.id || e.key
          const ready = e.ready === true || e.installed === true || ['ready', 'installed'].includes(e.status)
          const installing = e.installing || e.status === 'installing'
          const upgrade = id === 'asr' && ready && !e.enhanced
          const state = installing ? '安装中' : ready ? '已就绪' : e.error ? '需重试' : '未安装'
          const name = e.name || e.label || { asr: '本机语音识别', vision: '本机姿态视觉', ocr: '本机 OCR' }[id] || id
          const detail = installing ? e.stage : e.error || (upgrade ? '可选装 SenseVoice 增强中文识别，保留已有的 Whisper。' : ready ? '由本机处理，不上传原始音视频。' : '首次使用时安装，之后可离线运行。')
          return `<section class="engine-card"><div class="line between"><b>${esc(name)}</b><span class="judge-tag ${ready ? 'resolved' : ''}">${state}</span></div><small>${e.size_mb ? `已占用 ${esc(e.size_mb)} MB` : '尚未占用引擎目录'}</small><p class="engine-stage ${e.error ? 'engine-error' : ''}">${esc(detail || '')}</p>${(!ready || upgrade) && !installing && e.install_url ? `<button type="button" class="soft" data-engine-install="${esc(id)}" data-install-url="${esc(e.install_url)}">${e.error ? '重新安装' : upgrade ? '安装中文增强模型' : '一键安装'}</button>` : ''}</section>`
        })
        .join('')
    const profile = document.querySelector('[data-engine-profile]')
    if (profile) profile.innerHTML = profileMarkup()
    document.querySelectorAll('[data-engine-install]').forEach((button) => {
      button.onclick = async () => {
        button.disabled = true
        button.textContent = '正在启动安装…'
        try {
          const r = await fetch(button.dataset.installUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          if (!r.ok) throw Error('安装任务启动失败。')
          await refresh()
        } catch (error) {
          button.disabled = false
          button.textContent = '一键安装'
          toast(error.message)
        }
      }
    })
    const installing = list.some((e) => e.installing || e.status === 'installing')
    if (installing && !pollTimer)
      pollTimer = setInterval(() => refresh().catch(() => {}), 1200)
    if (!installing && pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
  }
  const refresh = async () => {
    if (!$('panel').open) return
    const r = await fetch('/engines')
    if (!r.ok) throw Error('无法刷新引擎状态。')
    data = await r.json()
    if (!$('panel').open) return
    if (typeof capabilities !== 'undefined' && capabilities && data.capabilities)
      Object.assign(capabilities, data.capabilities)
    renderEngines()
  }
  if (typeof capabilities !== 'undefined' && capabilities && data.capabilities)
    Object.assign(capabilities, data.capabilities)
  modal(
    '端侧引擎管理',
    `<div class="engine-profile" data-engine-profile>${profileMarkup()}</div><div class="engine-list"></div><p class="engine-note"><small>引擎仅在本机运行。关闭面板不会取消已开始的安装，也不会继续在后台刷新状态。</small></p>`,
    null,
    '',
    'wide-modal engines-modal',
  )
  $('panel').addEventListener('close', () => {
    if (pollTimer) clearInterval(pollTimer)
    pollTimer = null
  }, { once: true })
  renderEngines()
}
function growthBoard(prog) {
  if (!prog.completedCount) return ''
  const latestTiming = prog.timingTrend.at(-1)
  const latestSpeech = prog.speechTrend.at(-1)
  const firstPending = prog.pendingMaterialTrend[0].count
  const latestPending = prog.pendingMaterialTrend.at(-1).count
  const delta = latestTiming?.deltaSec
  const timing = latestTiming
    ? `<strong>${delta > 0 ? '+' : ''}${delta}s</strong><span>${latestTiming.label} · ${latestTiming.actualSec}s / 目标 ${latestTiming.targetSec}s</span>`
    : '<strong>暂无完整汇报</strong>'
  const speech = [
    latestSpeech.speed != null ? latestSpeech.speed + ' 字/分' : '',
    latestSpeech.clarity != null ? latestSpeech.clarity + '%' : '',
  ].filter(Boolean).join(' · ') || '暂无语音样本'
  const coverage = prog.bankCoverage
  const maxPending = Math.max(1, ...prog.pendingMaterialTrend.map((x) => x.count))
  const maxTiming = Math.max(1, ...prog.timingTrend.map((x) => Math.abs(x.deltaSec)))
  return `<article class="growth-board"><div class="growth-head"><div><small class="section-label">跨场次变化</small><h2>练习进展</h2></div><small>只呈现可回查的变化，不打主观总分</small></div>
    <div class="growth-cards"><section><small>已完成演练 · 待补材料</small><strong>${prog.completedCount} 场 · ${firstPending} → ${latestPending}</strong></section><section><small>最近完整汇报控时偏差</small>${timing}</section><section><small>最近一场语速 · 转写置信度</small><strong>${speech}</strong></section><section><small>当前题库已解释或已掌握</small><strong>${coverage.resolved} / ${coverage.total} · ${coverage.pct}%</strong><span>待补 ${coverage.pending} · 未练习 ${coverage.unpracticed}</span></section></div>
    <div class="growth-bars"><section><b>待补材料项</b>${prog.pendingMaterialTrend.map((x) => `<div><span>${x.label}</span><i><em style="width:${Math.round((x.count / maxPending) * 100)}%"></em></i><strong>${x.count}</strong></div>`).join('')}</section><section><b>完整汇报控时偏差</b>${prog.timingTrend.length ? '' : '<p>单题、章节和中断记录不参与比较。</p>'}${prog.timingTrend.map((x) => `<div><span>${x.label}</span><i><em style="width:${Math.round((Math.abs(x.deltaSec) / maxTiming) * 100)}%"></em></i><strong>${x.deltaSec > 0 ? '+' : ''}${x.deltaSec}s</strong></div>`).join('')}</section></div></article>`
}
function records() {
  const prog = projectProgress(sessions, bank(), current().id)
  main.innerHTML = `<div class="title-row"><div><small class="kicker">${esc(project.title)}</small><h1>答辩记录</h1></div>${primaryAction()}</div>
  ${growthBoard(prog)}${historyBoard()}${retestBoard()}<article>${sessions.map(sessionRow).join('') || `<div class="record-empty">${icon('time')}<div><b>还没有已结束的答辩</b><p>确认结束后，本场的时间轴、逐句原话和报告会保存在这里。</p></div></div>`}</article>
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
 ${!capabilities.ocr ? `<div class="asr-install-box"><p>纯图 PPT 和实验截图可由本机 OCR 补充文字，无需上传图片。</p>${btn('install-ocr', '安装端侧 OCR', 'soft', '', 'id="install-ocr-btn"')}<small id="ocr-install-state" role="status">安装后重新导入材料即可提取图片文字。</small></div>` : ''}
 <div class="overview">
   <article><div class="line between"><h2>当前材料　${tag('V' + v.number)}</h2>${btn('pick-deck', '切换主讲材料', 'link')}</div>
   ${docs
     .map(
       (d) => `<div class="record-row"><span class="record-icon">${icon('file')}</span>
       <div class="grow"><b>${esc(d.name)} ${d.id === v.deck ? tag('主讲') : ''}</b>
       <small>${date(d.created)} · ${d.brief ? '答辩节选 ' + d.pages.length + ' 页' : d.pages.length + (d.render === 'text' ? ' 段文字' : ' 页')}</small></div>${d.brief ? btn('original-doc', '查看原文', 'link', d.id) : ''}${btn('preview-doc', d.brief ? '查看节选' : '查看', 'link', d.id)}</div>`,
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
  actions['install-ocr'] = async () => {
    const button = $('install-ocr-btn')
    const note = $('ocr-install-state')
    if (!button || !note) return
    button.disabled = true
    button.textContent = '正在安装…'
    const poll = async () => {
      try {
        const res = await fetch('/ocr/status', { cache: 'no-store' })
        const state = await res.json()
        if (state.ready) {
          capabilities.ocr = true
          button.hidden = true
          note.textContent = '端侧 OCR 已就绪，重新导入材料即可提取图片文字。'
          return
        }
        note.textContent = state.error || state.stage || '正在准备本机图片文字识别组件…'
        if (state.installing) setTimeout(poll, 1200)
        else {
          button.disabled = false
          button.textContent = '重试安装端侧 OCR'
        }
      } catch {
        button.disabled = false
        button.textContent = '重试安装端侧 OCR'
        note.textContent = '暂时无法连接本机服务，请稍后重试。'
      }
    }
    try {
      const res = await fetch('/ocr/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!res.ok) throw Error('install failed')
      await poll()
    } catch {
      button.disabled = false
      button.textContent = '重试安装端侧 OCR'
      note.textContent = '安装未能启动，请检查本机服务后重试。'
    }
  }
}
function previewDoc(doc, index = 0, back = null) {
  let n = Math.min(doc.pages.length - 1, Math.max(0, index))
  function draw() {
    $('panel-view').innerHTML = `${slide(doc, n)}
    <div class="line between row-gap">${btn('doc-prev', icon('left') + '上一页', 'soft', '', n === 0 ? 'disabled' : '')}<span>${esc(doc.pages[n].loc)} / ${doc.pages.length} ${doc.pages[n].ocr ? tag('OCR 提取') : ''}</span>
      ${btn('doc-next', '下一页' + icon('right'), 'soft', '', n === doc.pages.length - 1 ? 'disabled' : '')}</div>
    ${doc.brief ? `<div class="line wrap"><small>核对原文</small>${doc.pages[n].refs.map((r) => btn('source-para', esc(r.loc), 'link', r.page)).join('')}</div>`
       : `<details><summary>查看提取文字</summary><p>${esc(doc.pages[n].text) || '此页未提取到文字'}</p></details>`}`
  }
  modal(
    doc.name,
    '<div id="panel-view"></div>' + (back ? btn('doc-back', '返回上一级', 'link') : ''),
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
  if (doc.brief) actions['source-para'] = async (i) => {
    const original = await get('documents', doc.id)
    previewDoc(original, +i, () => previewDoc(doc, n, back))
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
  if (target?.retest && v.id !== target.item.version) return toast('材料已变更，请重新选择复测依据。')
  const reference = target?.sid && target.mode !== 'full' && !target.retest
    ? sessions.find((x) => x.id === target.sid) : undefined
  const fixedDocs = await docsFor(v, reference)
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
        connection: withModel(settingsConnection),
        analyst: analystConnection(withModel(settingsConnection)),
        baseline: target?.sid ? sessions.find((x) => x.id === target.sid) : null,
        capabilities,
        setup,
        back: leave,
        finished: done,
        chooseDeck: (exit, settings) =>
          pickDeck(() => {
            exit()
            unlock()
          }, settings),
        modelSettings: (apply) => modelModal(() => apply(withModel(settingsConnection), analystConnection(withModel(settingsConnection)))),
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
async function openReport(s, auto = false, connection = analystConnection(withModel(settingsConnection)), focusId = null) {
  await report({
    s,
    project,
    docs: await docsFor(latestById(project, s.version), s),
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
  const outline = docs[0].brief ? current().briefOutline : current().outline
  return docs[0].pages.map((p, i) => outline?.[i] ?? p.title)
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
 ${weak.map(({ s, t, status, count }) => `<div class="record-row"><div class="grow"><b>${esc(t.q)}</b><small>${esc(status)} · 出现 ${count} 场</small></div>${btn('go-to-question', '回看', 'link', s.id + ':' + t.id)}${btn('retest', '用当前材料复测', 'soft', s.id + ':' + t.id)}</div>`).join('')}</details>`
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
  const partIcons = { check: 'eye', outline: 'book', time: 'time', qa: 'chat' }
  main.innerHTML = `<div class="title-row"><div><small class="kicker">${esc(project.title)} · V${current().number}</small><h1>分步准备</h1><p>四项准备可自由切换，所有修改都会带入下一场答辩。</p></div>${primaryAction()}</div>
  <div class="prep-grid"><div class="prep-nav" role="tablist" aria-label="准备项目">
  ${Object.keys(panels)
    .map((k) => btn('part', `<span>${icon(partIcons[k])}</span>${names[Object.keys(panels).indexOf(k)]}`, k === sub ? 'chosen' : '', k, k === sub ? 'role="tab" aria-selected="true"' : 'role="tab" aria-selected="false"'))
    .join('')}
  <small>练习提示只在准备区显示，正式录制时自动收起。</small></div>
  <article>${panels[sub]()}</article></div>`
  if (sub === 'qa') {
    $('tools-host').append(tools)
    tools.hidden = false
  }
  if (sub === 'outline') {
    const f = $('outline-form')
    f.oninput = () => {
      current()[docs[0].brief ? 'briefOutline' : 'outline'] = [...new FormData(f).values()]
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
    const key = docs.some((doc) => doc.brief) ? 'briefPredicted' : 'predicted'
    if (!current()[key]) current()[key] = bank().filter((t) => t.origin === '材料预测')
    item = current()[key].find((t) => t.key === q.key)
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
    presetGoal:
      '检索软件创新大赛（软创）往年公开展示、决赛或答辩实录、评委提问与赛事评审资料。优先寻找带完整语境的原题、问答视频或字幕，记录年份、赛道、项目类型与来源；区分评委原话和模型推演。结合当前项目整理可练习的问题，并向 Watch 下发公开来源与检索词，关注新一届评审规则、公开问答和高频追问的变化。',
    configure: () => modelModal(null, 'research'),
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
    v[docs.some((doc) => doc.brief) ? 'briefPredicted' : 'predicted'] = generated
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
      '第一次使用答练' + (capabilities.version ? ' · v' + capabilities.version : ''),
      `<p><b>1. 准备材料</b>　上传 PPTX、PDF、DOCX 或粘贴项目文字，按需选择本地规则或云端评委。</p>
      <p><b>2. 站远也能练</b>　在设备检查页开启“本机语音转文字”“免按键演练”和“语音播报评委问题”，确认麦克风能收到你站在演讲位置时的声音。</p>
      <p><b>3. 自然交接</b>　汇报收尾后，评委会接着提问。听完直接回答，停顿时继续说也可以。想明确交接可说“汇报完毕”或“回答完毕”。</p>
      <p><b>4. 备用操作</b>　需要时打开“手动操作”补充文字、重说或提交。手机遥控也可进入问答和提交当前回答。</p>
      <p><b>5. 复盘</b>　免按键演练完成后自动保存，在复盘里查看转写、判断依据与日志。随时可以手动提前结束。</p>`,
    ),
  nav: (which) => {
    if (!updating) go(which)
  },
  model: () => modelModal(),
  entry: (k) => {
    if (!updating) {
      const title = $('project-name').value,
        contest = $('contest').value
      if (entryMode === 'quick') quickTimes = { talk: +$('quick-talk').value, ask: +$('quick-ask').value }
      entryMode = k
      newProject()
      $('project-name').value = title
      $('contest').value = contest
      if ($('source')) $('source').focus()
    }
  },
  'new-file': () => pick(selectFiles),
  'quick-sample': () => {
    const fillSample = () => {
      $('source').value =
        '课堂提问助手（演练示例，数据为模拟值）\n我们把同学提交的相似问题合并，方便老师优先讲解高频疑问。\n在两门课的 100 条匿名提问中，人工核对后，合并准确率为90%。还没有验证其他课程的效果。'
      $('source').dispatchEvent(new Event('input'))
      $('source').focus()
    }
    if (draft.trim()) return modal('替换当前要点？', '<p>使用示例会覆盖已输入的文字。取消可保留原稿。</p>', fillSample, '替换为示例')
    fillSample()
  },
  create: async () => {
    const title =
      $('project-name').value.trim() ||
      (entryMode === 'file'
        ? pendingFiles[0].name.replace(/\.[^.]+$/, '')
        : entryMode === 'quick'
          ? '课堂轻演练'
          : draft.trim().split('\n')[0].slice(0, 30))
    const files =
      entryMode === 'file' ? pendingFiles : [new File([draft], title + '.txt', { type: 'text/plain' })]
    const p = {
      id: uid(),
      title,
      contest: $('contest').value,
      practiceMode: entryMode === 'quick' ? 'quick' : 'full',
      updated: Date.now(),
      versions: [],
      preferences:
        entryMode === 'quick'
          ? { talk: Number($('quick-talk').value), ask: Number($('quick-ask').value) }
          : {},
      bank: [],
    }
    await importFiles(files, p, entryMode === 'quick')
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
  'original-doc': async (id) => previewDoc(await get('documents', id)),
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
  'link-topic': linkTopic,
  'unlink-topic': root => assignTopic([root], uid()),
  retest: startRetest,
  'retest-all': () => {
    filter = 'focus'
    go('prep', 'qa')
  },
  'go-to-question': async (data) => {
    const [sid, id] = data.split(':')
    currentMaterial = sessions.find((s) => s.id === sid)
    tab = 'review'
    header()
    await openReport(currentMaterial, false, analystConnection(withModel(settingsConnection)), id)
  },
  part: (part) => go('prep', part),
  filter: (k) => {
    filter = k
    render(false)
  },
  'model-bank': modelQuestions,
  engines: enginesModal,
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
        docs[0].pages.findIndex((p) => p.loc === item.ref?.loc || p.refs?.some((r) => r.loc === item.ref?.loc)),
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
