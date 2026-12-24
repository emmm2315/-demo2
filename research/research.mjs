// The two clients supply only their scope, current project and an action for a finding.
const escape = (s) =>
  String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const live = (job) => ['running', 'checking', 'stopping'].includes(job?.state)
const fmt = (stamp) => new Date(stamp * 1000).toLocaleString('zh-CN', { hour12: false })
const levels = {
  page: '网页正文',
  pdf: 'PDF 正文',
  metadata: '仅标题或简介',
  captions: '公开字幕',
  sample: '片段转录或抽帧',
}
const states = {
  running: '研究中',
  complete: '已完成',
  stopped: '已停止',
  checking: '检查变化',
  interrupted: '已中断',
  error: '未完成',
}
const watchStates = { baseline: '已建基线', changed: '发现变化', same: '暂无变化', failed: '检查失败' }
const channels = { web: '网页', bing: '网页', video: '视频', repository: '仓库', link: '延伸链接' }
const stages = ['理解目标', '核对来源', '沿线索深挖', '检查引用', '完成']
const at = (sec) =>
  sec == null
    ? ''
    : ' · ' +
      [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, sec % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':')
const safe = (href) => (/^https?:\/\//i.test(href) ? escape(href) : '#')
const link = (href, title) =>
  `<a href="${safe(href)}" target="_blank" rel="noreferrer">${escape(title)} ↗</a>`
const btn = (action, title, cls = '', idx = '') =>
  `<button type="button" data-lab="${action}" data-key="${idx}" class="${cls}">${title}</button>`
const normalize = (t) =>
  String(t || '')
    .replace(/\s+/g, ' ')
    .trim()

function saveFile(filename, content, type) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type }))
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

function brief(job) {
  const rows = job.findings
    .map(
      (f, i) => `<article id="item-${i}">
   <h2>${i + 1}　${escape(f.title)}</h2>
   <p>${escape(f.fact)}</p><blockquote>${escape(f.quote)}<br><small>${escape(f.block)} · ${levels[f.level]}${at(f.at)} · ${link(f.url, f.publisher)}</small></blockquote>
   <p class="own"><b>项目引文　</b>${escape(f.project_quote)}</p>
   <p>${escape(f.relevance)}</p><p><b>改进建议　</b>${escape(f.action)}</p><p><b>验证方法　</b>${escape(f.test)}</p>
   <h3>${escape(f.question)}</h3><p>${escape(f.hint)}</p></article>`,
    )
    .join('')
  const queries = job.events.filter((e) => e.kind === 'search')
  const media = job.sources.filter((s) => s.segments)
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">
 <title>项目研究简报</title><style>
 *{box-sizing:border-box}body{background:#f4f6fb;color:#19243f;margin:0;font:16px/1.8 system-ui,"Microsoft YaHei",sans-serif}
 main{max-width:950px;background:white;padding:clamp(18px,5vw,64px);margin:0 auto;overflow-wrap:anywhere}
 h1,h2,h3{line-height:1.48}h1{font-size:30px}h2{font-size:22px;margin-bottom:12px}
 h3{font-size:18px;color:#1b3891}small{color:#536383}p{margin:10px 0}article,section{padding:18px 0;border-top:1px solid #dde4f3}
 blockquote,.own{background:#f4f6fb;border-left:3px solid #acc3fe;padding:14px 17px;margin:14px 0;font-size:15px}
 a,summary{color:#234dba;cursor:pointer}a{text-decoration:none}a:hover{text-decoration:underline}
 summary{padding:8px 0}ul{padding-left:22px}li{margin:7px 0}
 @media print{h1,h2,h3{break-after:avoid}blockquote,p{break-inside:avoid}main{padding:0}body{background:white}}
 </style><main>
 <small>${fmt(job.created)}　·　${escape(job.provider)}</small>
 <h1>项目研究简报</h1><p>${escape(job.summary)}</p>
 <details><summary>查看最初的研究目标</summary><p>${escape(job.goal)}</p></details>
 <details><summary>跳到具体建议</summary><ol>${job.findings.map((f, i) => `<li><a href="#item-${i}">${escape(f.title)}</a></li>`).join('')}</ol></details>
 <p><small>${queries.length} 次检索与查阅　·　${job.counts.candidates} 条候选　·　${job.sources.length} 个来源（含简介）　·　${media.length} 份媒体取样　·　${job.findings.length} 条建议</small></p>
 <p><small>引文已做文本匹配，改进方案、验证标准与问题为模型建议。抽帧与机器转录只代表相应时间片段，请回看原始资料。</small></p>
 ${rows}
 <section><h2>分析阶段的限制</h2><small>前两轮负责联网检索。以下是最终分析模型的自述，它只读已收集的证据，不再联网。</small><ul>${(job.limitations || []).map((t) => `<li>${escape(t)}</li>`).join('')}</ul><p><b>建议继续研究　</b>${escape(job.next_goal)}</p></section>
 <section><h2>研究过程</h2>
 ${media.map((s) => `<p>${link(s.url, s.title)}<br><small>${s.segments} 条时间记录 · ${levels[s.level]}</small></p>`).join('')}
 <details><summary>展开已读来源</summary><ul>${job.sources.map((s) => `<li>${escape(s.id)} · ${levels[s.level]}　${link(s.url, s.title)}</li>`).join('')}</ul></details>
 <details><summary>展开实际检索词与站点</summary><ul>${queries.map((e) => `<li>${channels[e.channel] || '公开资料'}　${escape(e.label)}（${e.count} 条）</li>`).join('')}</ul></details>
 </section></main></html>`
}

export function researchLab({ scope, material, apply, actionLabel, example, accent, mark, restoreQuotes, configure, presetGoal }) {
  const box = document.createElement('dialog')
  box.id = 'research-lab'
  box.setAttribute('aria-labelledby', 'lab-title')
  box.style.setProperty('--lab-accent', accent)
  document.body.append(box)
  const $ = (s) => box.querySelector(s)
  let info = {},
    job = null,
    tab = 'insights',
    context = '',
    timer,
    version = 0,
    busy = false,
    request = 0
  let cachedGoal = '',
    draftParent = '',
    lastChecked = 0
  const activeKey = () => 'research-active-v1-' + context
  const optIn = () => 'research-check-v1-' + context
  const warning = (message) => {
    const el = $('#lab-error')
    if (el) el.textContent = message
  }
  async function api(action, body = {}) {
    const res = await fetch('/research/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: context, ...body }),
    })
    if (!res.headers.get('content-type')?.includes('application/json'))
      throw Error('当前服务不支持研究功能，请重新启动本地服务。')
    const data = await res.json()
    if (!res.ok) throw Error(data.error || '请求失败，请重试。')
    return data
  }
  function shell() {
    box.innerHTML = `<div class="lab-head"><div class="lab-row"><span class="lab-glyph" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6M6 10h2l2-3 2 6 2-3"/></svg></span>
    <h2 id="lab-title">自主研究</h2></div>
    <div class="lab-row">${configure ? btn('configure', '模型与云服务', 'quiet') : ''}${btn('new', '新研究', 'quiet')}${btn('history', '历史', 'quiet')}${btn('close', '×', 'close')}</div></div>
   <div id="lab-error" role="status"></div><div class="lab-body"></div>`
    $('.close').setAttribute('aria-label', '关闭研究面板')
  }
  function compose(goal = cachedGoal, parent = '') {
    clearTimeout(timer)
    version++
    draftParent = parent
    warning('')
    const value = material().trim()
    $('.lab-body').innerHTML = `<div class="lab-start">
   <span class="lab-kicker">${escape(info.name || '本机研究服务')}</span>
   <h3>你希望研究什么？</h3>
   <p>从当前材料出发，自己寻找来源、跟进新线索，再把可核对的发现带回来。</p>
   ${presetGoal ? `<div class="lab-template"><div><b>从软创往年问答开始</b><small>云端模型先把任务拆成检索角度，再向 Watch 下发公开来源与变化信号。</small></div>${btn('preset', '使用此任务模板', 'quiet')}</div>` : ''}
   <label>研究目标<textarea id="research-goal" rows="4" maxlength="800" placeholder="${escape(example)}">${escape(goal)}</textarea></label>
   <details class="lab-proj"><summary>${value.length ? '当前材料 · ' + value.length + ' 字，展开核对' : '请先返回页面添加材料'}</summary>
   <p>${escape(value.length > 26000 ? value.slice(0, 18000) + '\n[…中间省略…]\n' + value.slice(-8000) : value)}</p></details>
   <div class="lab-route">${['自主搜索', '提取证据', '二次检索', '核对及应用'].map((v, i) => `<span>0${i + 1}　${v}</span>`).join('')}</div>
   <small>启动后向配置的模型提交目标、材料（最多 26000 字）与公开证据，使用公开搜索。请先移除敏感内容。${info.media ? '音频在本地转录，公开视频抽帧交给研究模型分析。' : '当前可读取公开文本、PDF 与字幕。'}研究会消耗模型额度，记录保存在本机。关闭面板后仍运行，通常需要几分钟。</small>
   ${info.available ? '' : `<p>尚未配置研究与 Watch 模型。${configure ? btn('configure', '立即配置云端 API', 'quiet') : '请登录 Codex CLI 或配置兼容接口。'}</p>`}
   <div class="lab-row lab-end">${btn('close', '返回材料', 'quiet')}<button id="launch" data-lab="run" class="solid" ${value.length < 10 || !info.available ? 'disabled' : ''}>${parent ? '继续研究' : '启动云端研究与 Watch'}</button></div></div>`
    $('#research-goal').oninput = (e) => (cachedGoal = e.target.value)
    $('#research-goal').focus({ preventScroll: true })
    $('.lab-body').scrollTop = 0
  }
  function watchList() {
    const rows = job.watches || []
    const policy = job.watch_policy || {}
    const interval = Number(policy.interval_sec) || 21600
    return `<div class="lab-row lab-between"><b>后续观察</b>${rows.length ? btn('check', '检查变化', 'quiet') : ''}</div>
   <p>云端模型负责理解目标并生成观察信号；本机服务执行公开检索与变化检查。默认复查不消耗模型额度，网络失败会保留上一次可用基线。</p>
   ${rows.length ? `<label class="lab-track"><input type="checkbox" id="lab-enable" ${sessionStorage.getItem(optIn()) === job.id ? 'checked' : ''}>切回当前页面时复查（至少间隔 30 分钟，只读公开来源）</label>` : ''}
   ${rows.length ? `<label class="lab-track"><input type="checkbox" id="lab-auto-watch" ${policy.enabled ? 'checked' : ''}>自动后台巡检（零 Token）</label>
   <label class="lab-track">巡检间隔　<select id="lab-watch-interval"><option value="21600" ${interval === 21600 ? 'selected' : ''}>6 小时</option><option value="43200" ${interval === 43200 ? 'selected' : ''}>12 小时</option><option value="86400" ${interval === 86400 ? 'selected' : ''}>24 小时</option></select></label>
   <label class="lab-track"><input type="checkbox" id="lab-triage" ${policy.auto_triage ? 'checked' : ''}>有变化时自动调一次模型筛选线索</label>
   <small>${policy.enabled && policy.next_check_at ? `下次巡检　${fmt(policy.next_check_at)}` : '后台巡检已关闭'}${policy.unread_changes ? `　·　未读变化 ${policy.unread_changes} 项` : ''}</small>` : ''}
   ${(job.leads || []).map((v, i) => `<div class="lab-item"><b>${link(v.url, v.quote)}</b><p>${escape(v.why)}</p>${btn('lead', '沿线索继续', 'quiet', i)}</div>`).join('')}
   ${job.checked ? `<small>上次复查　${fmt(job.checked)}</small>` : ''}
   ${rows
     .map(
       (x) => `<div class="lab-item">
     <div class="lab-row lab-between"><b>${x.url ? link(x.url, x.title) : escape((channels[x.channel] || '查询') + ' · ' + x.title)}</b><span class="lab-pill">${watchStates[x.state]}</span></div>
     <p>${escape(x.reason)}</p><small>关注　${escape(x.signal)}</small>
     ${x.error ? `<p>${escape(x.error)}</p>` : ''}${(x.delta || []).map((u) => `<p>${link(u, u)}</p>`).join('')}</div>`,
     )
     .join('')}
   ${rows.length ? btn('follow', '带着变化重新分析', 'solid') : ''}`
  }
  function insights() {
    const findings = job.findings || []
    return `<div class="lab-lead">${escape(job.summary || job.message || '还没有通过核验的发现。')}</div>
    ${findings
      .map((f, i) => {
        const match = normalize(material()).includes(normalize(f.project_quote))
        return `<div class="lab-item">
       <div class="lab-row lab-between"><h3><span class="lab-index">${String(i + 1).padStart(2, '0')}</span>${escape(f.title)}</h3><span class="lab-pill">${f.priority === 'high' ? '优先验证' : '建议核对'}</span></div>
       <p>${escape(f.fact)}</p>
       <div class="lab-evidence"><div><small>外部依据 · ${levels[f.level]}${at(f.at)}</small>
       <p>${escape(f.quote)}</p>${link(f.url, f.publisher)}</div>
       <div><small>${match ? '项目原文' : !material().trim() ? '留存的项目引文' : '旧版材料 · 当前未匹配'}</small><p>${escape(f.project_quote)}</p></div></div>
       <p>${escape(f.relevance)}</p>
       <p><b>建议先做　</b>${escape(f.action)}</p><p><b>验证方法　</b>${escape(f.test)}</p>
       <div class="lab-row lab-training"><span>${escape(f.question)}</span>${btn('apply', escape(!material().trim() && restoreQuotes ? '以项目引文开练' : actionLabel), 'solid', i)}</div>
      </div>`
      })
      .join('')}
    ${job.limitations?.length ? `<h4>分析阶段的限制</h4><small>前两轮负责联网检索。以下是最终分析模型的自述，它只读已收集的证据，不再联网。</small>${job.limitations.map((t) => `<p>${escape(t)}</p>`).join('')}` : ''}
    ${job.next_goal ? `<div class="lab-next"><b>下一步建议</b><p>${escape(job.next_goal)}</p>${btn('next', '沿这个方向继续', 'quiet')}</div>` : ''}`
  }
  function trace() {
    return `<ol class="lab-log">${job.events
      .slice()
      .reverse()
      .map(
        (e) => `<li>
    <time>${new Date(e.time * 1000).toTimeString().slice(0, 8)}</time>
    <div>${e.url ? link(e.url, e.label) : escape(e.label)}
    ${e.channel ? `<small>${channels[e.channel] || ''}　${e.count} 条候选　${escape(e.error)}</small>` : ''}
    ${e.level ? `<small>${levels[e.level]} · ${e.size} 字</small>` : ''}
    ${e.reason ? `<small>${escape(e.reason)}</small>` : ''}
    ${(e.angles || []).map((a) => `<p>${escape(a)}</p>`).join('')}</div></li>`,
      )
      .join('')}</ol>`
  }
  function bibliography() {
    const hits = job.sources || [],
      leads = job.candidates || []
    return `<p>正文和时间片段可以作为引文。只有简介或未读到内容的来源仅作线索。</p>
    ${hits
      .map(
        (s) => `<details class="lab-ref"><summary>${s.id}　${levels[s.level]}　${escape(s.title)}</summary>
       ${link(s.url, s.url)}<p>${escape(s.purpose || s.via)}</p>
       ${s.quotes.map((k) => `<p><small>${k}${at(job.blocks[k].at)}</small>　${escape(job.blocks[k].text)}</p>`).join('')}
       </details>`,
      )
      .join('')}
    <details class="lab-ref"><summary>其他候选与未读来源 · ${leads.length}</summary>
    ${leads.map((x) => `<p>${link(x.url, x.title)} <small>${x.status === 'unavailable' ? '读取失败' : x.status === 'duplicate' ? '重复内容' : '未采用'} · ${escape(x.via)}</small></p>`).join('')}</details>`
  }
  function renderJob() {
    const running = live(job)
    const counts = job.counts || {}
    const changed = job.watches?.filter((w) => w.state === 'changed').length
    const summary = running
      ? `<div class="lab-route">${stages
          .slice(0, 4)
          .map((v, i) => `<span class="${job.stage >= i + 1 ? 'past' : ''}">${i + 1}　${v}</span>`)
          .join('')}</div>`
      : `<div class="lab-route">${['候选 ' + (counts.candidates || 0), '已读 ' + (counts.reads || 0), '发现 ' + (job.findings?.length || 0), '观察 ' + (job.watches?.length || 0)].map((t) => `<span>${t}</span>`).join('')}</div>`
    const body = $('.lab-body'),
      pos = body.scrollTop
    body.innerHTML = `<div class="lab-row lab-between"><span class="lab-kicker ${running ? 'pulse' : ''}">${states[job.state]}　·　${fmt(job.created)}</span>
     <div class="lab-row">${running ? btn('stop', '停止', 'quiet') : btn('follow', '调整目标', 'quiet') + btn('export', '原始记录', 'quiet') + (job.findings?.length ? btn('brief', '导出简报', 'solid') : '')}</div></div>
     <p class="lab-goal">${escape(job.goal)}</p><small>${escape(job.provider_name || job.provider || '研究与 Watch 模型')}</small>${summary}
     ${job.brief ? `<div class="lab-understanding"><small>模型任务理解</small><p>${escape(job.brief)}</p></div>` : ''}
     ${job.message ? `<p class="lab-status">${escape(job.message)}</p>` : ''}
     ${
       running
         ? '<small>可以关闭面板继续工作，研究会在本机服务内继续。</small>'
         : `<div class="lab-row lab-tabs">${[
             ['insights', '研究发现'],
             ['sources', '来源'],
             ['trace', '过程'],
             ['watch', '观察' + (changed ? ' · ' + changed : '')],
           ]
             .map(([key, t]) => btn('tab', t, tab === key ? 'picked' : '', key))
             .join('')}</div>`
     }
     ${running || tab === 'trace' ? trace() : tab === 'sources' ? bibliography() : tab === 'watch' ? watchList() : insights()}
     ${running ? '' : `<div class="lab-row lab-end">${btn('forget', '删除此记录', 'quiet')}</div>`}`
    body.scrollTop = pos
    if ($('#lab-enable'))
      $('#lab-enable').onchange = (e) => {
        if (e.target.checked) sessionStorage.setItem(optIn(), job.id)
        else sessionStorage.removeItem(optIn())
      }
    const saveWatchPolicy = async () => {
      try {
        const result = await api('watch_policy', {
          id: job.id,
          enabled: $('#lab-auto-watch').checked,
          interval_sec: Number($('#lab-watch-interval').value),
          auto_triage: $('#lab-triage').checked,
        })
        job.watch_policy = result.watch_policy
        renderJob()
      } catch (err) {
        warning(err.message)
        renderJob()
      }
    }
    if ($('#lab-auto-watch')) $('#lab-auto-watch').onchange = saveWatchPolicy
    if ($('#lab-watch-interval')) $('#lab-watch-interval').onchange = saveWatchPolicy
    if ($('#lab-triage')) $('#lab-triage').onchange = saveWatchPolicy
  }

  async function load(id, seq = ++version) {
    clearTimeout(timer)
    const value = await api('get', { id })
    if (seq !== version) return
    const changed =
      job?.id !== value.id || job?.events?.length !== value.events.length || job?.state !== value.state
    job = value
    sessionStorage.setItem(activeKey(), id)
    if (changed && box.open) renderJob()
    if (live(value)) {
      timer = setTimeout(
        () =>
          load(id, seq).catch((err) => {
            if (seq !== version) return
            warning('连接中断，正在恢复…')
            timer = setTimeout(() => load(id, seq).catch((e) => warning(e.message)), 4000)
          }),
        1800,
      )
    } else {
      mark?.(
        value.state === 'complete'
          ? value.watches?.some((w) => w.state === 'changed')
            ? '有变化'
            : '已完成'
          : '已停止',
      )
    }
  }
  async function history() {
    clearTimeout(timer)
    version++
    info = await api('list')
    $('.lab-body').innerHTML =
      `<h3>本机研究记录</h3><p>只显示当前工作区最近 30 条，保留来源、项目引文和研究过程。</p>
   ${info.history.map((row) => `<div class="lab-item"><small>${fmt(row.created)}　·　${states[row.state]}</small><p>${escape(row.goal)}</p>${btn('view', '查看记录', 'quiet', row.id)}</div>`).join('') || '<p>暂无历史记录。</p>'}`
    $('.lab-body').scrollTop = 0
  }
  async function open() {
    context = scope()
    shell()
    box.showModal()
    info = await api('list')
    const last =
      info.history.find((h) => live(h)) ||
      info.history.find((h) => h.id === sessionStorage.getItem(activeKey())) ||
      info.history[0]
    if (last) {
      tab = 'insights'
      job = null
      await load(last.id)
    } else compose()
  }
  async function recheck() {
    const id = job.id
    await api('check', { id, review: Boolean(job.watch_policy?.auto_triage) })
    lastChecked = Date.now()
    tab = 'watch'
    job = null
    await load(id)
  }
  box.addEventListener('change', () => warning(''))
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-lab]')
    if (!b) return
    const { lab: action, key } = b.dataset
    if (action === 'close') {
      box.close()
      return
    }
    if (action === 'configure') {
      box.close()
      configure?.()
      return
    }
    if (action === 'preset') {
      cachedGoal = presetGoal || ''
      $('#research-goal').value = cachedGoal
      $('#research-goal').focus()
      warning('已填入任务模板，可按本届赛事名称调整后再启动。')
      return
    }
    if (busy) return
    busy = true
    b.disabled = true
    warning('')
    try {
      if (action === 'new') compose('')
      if (action === 'history') await history()
      if (action === 'view') {
        tab = 'insights'
        job = null
        await load(key)
      }
      if (action === 'tab') {
        tab = key
        renderJob()
        $('.lab-body').scrollTop = 0
      }
      if (action === 'follow') compose(job.goal, job.id)
      if (action === 'next') compose(job.next_goal, job.id)
      if (action === 'lead') compose(job.leads[+key].goal, job.id)
      if (action === 'run') {
        const goal = $('#research-goal').value.trim()
        if (goal.length < 4) throw Error('请写下具体的研究目标（至少 4 字）。')
        const data = await api('start', { goal, material: material(), parent: draftParent || null })
        tab = 'insights'
        job = null
        mark?.('研究中')
        await load(data.id)
      }
      if (action === 'apply') {
        const finding = job.findings[+key]
        if (!material().trim() && restoreQuotes) restoreQuotes(job)
        if (!normalize(material()).includes(normalize(finding.project_quote)))
          throw Error('当前材料已变化。请切回原材料，或用这份新材料重新研究。')
        const applied = apply(finding, job)
        if (applied !== false) box.close()
      }
      if (action === 'stop') {
        await api('stop', { id: job.id })
        warning('正在停止本轮工作…')
      }
      if (action === 'check') await recheck()
      if (action === 'forget' && confirm('删除这条本地研究记录和相关引文？')) {
        await api('forget', { id: job.id })
        job = null
        mark?.('')
        sessionStorage.removeItem(activeKey())
        await history()
      }
      if (action === 'export')
        saveFile('研究记录-' + job.id.slice(0, 8) + '.json', JSON.stringify(job, null, 2), 'application/json')
      if (action === 'brief')
        saveFile('项目研究-' + job.id.slice(0, 8) + '.html', brief(job), 'text/html;charset=utf-8')
    } catch (err) {
      warning(err.message)
    } finally {
      busy = false
      b.disabled = false
    }
  })
  window.addEventListener('focus', () => {
    if (
      !job ||
      context !== scope() ||
      sessionStorage.getItem(optIn()) !== job.id ||
      job.state !== 'complete' ||
      busy ||
      box.open
    )
      return
    if (Date.now() - Math.max(lastChecked, (job.checked || job.finished || job.created) * 1000) < 1800000)
      return
    recheck().catch(() => mark?.('复查失败'))
  })
  return () => open().catch((err) => warning(err.message))
}
