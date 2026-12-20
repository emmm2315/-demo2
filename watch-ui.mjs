import { parseCues, ingestClips, fictionalCues, stamp, rankSources, observe } from './watch.mjs'

const $ = (id) => document.getElementById(id)
const escape = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const cacheKey = 'defense-observations-v1'
function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(cacheKey))
    if (saved && Array.isArray(saved.clips) && Array.isArray(saved.practiced) && saved.probes) return saved
  } catch {}
  return { clips: [], probes: {}, practiced: [], focus: '' }
}
let state = restore()
const videos = new Map()
let directory = null,
  scanning = false,
  activePanel = null,
  lastScan = '',
  unseen = 0
const cursors = new Map()
function updateBadge() {
  $('observe').textContent = '本地字幕' + (unseen ? ' · ' + unseen : '')
}
async function checkFolder() {
  if (!directory || scanning) return
  const dir = directory
  scanning = true
  const errors = []
  let files = 0,
    added = 0
  try {
    for await (const [name, handle] of dir.entries()) {
      if (directory !== dir) return
      if (handle.kind !== 'file' || !/\.(srt|vtt)$/i.test(name)) continue
      if (++files > 60) {
        errors.push('最多检查 60 份字幕')
        break
      }
      try {
        const file = await handle.getFile()
        const label = dir.name + '/' + name
        const fingerprint = [file.lastModified, file.size].join('-')
        if (cursors.get(label) === fingerprint) continue
        if (file.size > 1000000) throw Error('超过 1 MB')
        const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
        if (directory !== dir) return
        const clips = parseCues(text, label)
        const { hits } = ingestClips(state.probes, clips)
        state.clips.unshift(...hits)
        added += hits.length
        cursors.set(label, fingerprint)
      } catch (err) {
        errors.push(name + ' 读取失败')
      }
    }
    lastScan = `检查 ${Math.min(files, 60)} 份字幕，新增 ${added} 句。${errors.slice(0, 3).join('；')}`
  } catch {
    lastScan = '目录不可访问，请重新选择。未清空已有记录。'
  } finally {
    scanning = false
    if (dir === directory) {
      if ($('watch').open) activePanel?.(lastScan)
      else {
        unseen += added
        updateBadge()
      }
      persist()
    }
  }
}
window.addEventListener('focus', checkFolder)
function persist() {
  try {
    sessionStorage.setItem(cacheKey, JSON.stringify(state))
  } catch {
    $('watch-status').textContent = '本页仍可使用，存储不足，刷新后可能丢失。'
  }
}
export function markPracticed(id) {
  if (!id || state.practiced.includes(id)) return
  state.practiced.push(id)
  persist()
}
export function nextClip(item) {
  if (item?.stamp == null) return null
  return state.clips
    .filter(
      (x) =>
        x.label === item.label &&
        x.demo === item.demo &&
        x.stamp > item.stamp + 0.1 &&
        x.stamp - item.stamp <= 90,
    )
    .sort((a, b) => a.stamp - b.stamp)[0]
}
export function sourceTag(item) {
  const kind = item.research
    ? '研究推演'
    : item.stamp == null
      ? '资料推演'
      : item.demo
        ? '模拟字幕'
        : '导入字幕'
  return `${kind} · ${item.label}${item.stamp != null ? ' · ' + stamp(item.stamp) : ''}`
}
export function detailButton(row) {
  if (!row?.case) return ''
  return `<button type="button" class="case-source link" data-origin="${row.id}">${escape(sourceTag(row.case))} ↗</button>`
}
function preview(item, blind) {
  if (item.research)
    return `<h3>${escape(item.label)}</h3><small>来自自主研究 · 本项目推演题</small>
    <p><a href="${escape(item.url)}" target="_blank" rel="noreferrer">${escape(item.publisher)} ↗</a></p>
    <blockquote>外部引文　${escape(item.note)}${item.at == null ? '' : ' · ' + stamp(item.at)}</blockquote>
    <blockquote>项目原文　${escape(item.anchor)}</blockquote>
    ${blind ? '' : '<p>' + escape(item.action) + '</p>'}`
  const isClip = item.stamp != null
  const media = videos.get(item.label)
  return `<h3>${escape(sourceTag(item))}</h3>
    <p>${escape(item.publisher)}　${isClip ? '· 请回看原片核对说话人和语境' : '· 根据公开报道推演，非评委原话'}</p>
    ${item.url ? `<a href="${escape(item.url)}" target="_blank" rel="noreferrer">查看公开来源 ↗</a>` : ''}
    ${item.note ? `<blockquote>${isClip ? '前一句　' : '参考事实　'}${escape(item.note)}</blockquote>` : ''}
    <b>${escape(item.q)}</b>
    ${
      item.after
        ? blind
          ? '<p>提交后可在复盘里对照后一句。</p>'
          : `<details><summary>展开后一句</summary><blockquote>${escape(item.after)}</blockquote></details>`
        : ''
    }
    ${
      isClip && !item.demo
        ? `<div class="player">
      <label>${media ? '更换本地视频' : '关联本地视频'}<input type="file" accept="video/*" id="video-file"></label>
      ${media ? `<video controls playsinline id="excerpt-player" src="${media}"></video><button id="seek" class="alt">跳到 ${stamp(item.stamp)}</button>` : ''}
      <small id="seek-status">视频仅在浏览器内播放，刷新后需要重新选择。</small></div>`
        : ''
    }`
}
export function viewOrigin(item, blind = false) {
  const box = $('origin')
  box.innerHTML = `<div class="row"><b>来源核对</b><button type="button" class="icon-close" aria-label="关闭">×</button></div>${preview(item, blind)}`
  box.querySelector('button').onclick = () => box.close()
  box.onclose = () => {
    box.querySelector('video')?.pause()
    box.replaceChildren()
  }
  if (!box.open) box.showModal()
  if ($('video-file'))
    $('video-file').onchange = (e) => {
      const file = e.target.files[0]
      if (!file) return
      const old = videos.get(item.label)
      if (old) URL.revokeObjectURL(old)
      videos.set(item.label, URL.createObjectURL(file))
      viewOrigin(item, blind)
    }
  const player = $('excerpt-player')
  if (player) {
    const seek = () => {
      if (Number.isNaN(player.duration) || player.duration <= item.stamp) {
        $('seek-status').textContent = '视频长度不足或无法读取，核对时间轴和文件。'
        return
      }
      player.currentTime = item.stamp
    }
    $('seek').onclick = seek
    player.onloadedmetadata = seek
    player.onerror = () => ($('seek-status').textContent = '浏览器无法播放这个视频，请选择可解码的本地文件。')
  }
}

export function openWatch(parts, choose) {
  const box = $('watch')
  unseen = 0
  updateBadge()
  box.onclose = () => {
    activePanel = null
  }
  box.innerHTML = `<div class="row dialog-head"><h2>本地字幕</h2><button class="icon-close" aria-label="关闭">×</button></div>
    <div class="watch-content">
    <div class="watch-tools"><input id="interest" value="${escape(state.focus)}" placeholder="关注词，例如 检索、工程、用户" aria-label="关注词">
     <button class="alt" id="load-cues">导入字幕</button><button id="watch-demo">试播模拟字幕</button></div>
    <div class="row folder"><button id="folder" class="link">${directory ? '更换字幕目录' : '关注字幕目录'}</button>
    <button id="scan" class="link" ${directory ? '' : 'hidden'}>检查变化</button>
    <button id="detach" class="link" ${directory ? '' : 'hidden'}>停止关注</button>
    </div>
    <small id="folder-status"></small>
    <section hidden id="clip-import">
     <p>给同一段视频使用相同名称，重导时只收录新增提问。请选择有权使用的字幕文件。</p>
     <label>来源名称<input id="clip-label" maxlength="100" placeholder="赛事、届次和队伍名称"></label>
     <label>选择 UTF-8 字幕<input type="file" id="subtitle" accept=".srt,.vtt,.txt"></label>
     <textarea id="cue-text" aria-label="字幕内容" maxlength="1000000" placeholder="也可以直接粘贴 SRT 或 WebVTT 字幕"></textarea>
     <div class="row"><small>按时间码提取提问候选，发言人需人工复核。</small><button id="parse">检查新增提问</button></div>
    </section>
    <p id="watch-status" role="status"></p>
    <div class="row watch-filter"><button data-filter="all">全部</button><button data-filter="related">与项目相关</button>
    <button data-filter="fresh">尚未练习</button><button class="link" id="clear-watch">清空观察记录</button></div>
    <div id="case-list"></div>
    <small>本标签页保留提问与相邻字幕，不自动抓取视频。关注目录后，每次切回窗口时检查变化，刷新页面会停止目录访问。资料推演题均非评委原话。</small></div>`
  box.querySelector('.icon-close').onclick = () => box.close()
  let filter = 'all',
    selectedSource = '',
    pageSize = 12
  function update(status = '') {
    $('folder-status').textContent = directory
      ? '正在关注 ' + directory.name + ' · 只读当前层 SRT / VTT，最多 60 份。'
      : ''
    const rows = state.clips
    const ranked = rankSources(rows, parts, state.focus)
    const relevant = ranked.filter((x) => x.ref)
    const newMatches = observe(
      state.probes,
      'project',
      relevant.map((x) => x.row.id).sort(),
      (ids, prev = []) => ({ state: ids, hits: ids.filter((id) => !prev.includes(id)) }),
    )
    const fresh = ranked.filter((x) => !state.practiced.includes(x.row.id))
    const visible = filter === 'related' ? relevant : filter === 'fresh' ? fresh : ranked
    const cards = visible.slice(0, pageSize)
    const change =
      newMatches.status === 'baseline'
        ? '已记录当前基线'
        : newMatches.hits.length
          ? '新匹配 ' + newMatches.hits.length + ' 条'
          : '没有新增匹配'
    $('watch-status').textContent =
      status || `${change} · ${ranked.length} 条候选，${relevant.length} 条匹配到项目原文。`
    box
      .querySelectorAll('[data-filter]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.filter === filter)))
    $('case-list').innerHTML =
      cards
        .map(
          (
            { row, ref, shared },
            i,
          ) => `<div class="watch-row ${selectedSource === row.label ? 'recent' : ''}">
      <div class="row"><small>${escape(sourceTag(row))}${state.practiced.includes(row.id) ? '　·　已练过' : ''}</small>
        <button class="link" data-inspect="${i}">${row.stamp != null ? '查看前后文' : '核对来源'} ↗</button></div>
      <h3>${escape(row.q)}</h3>
      <div class="row match"><div>${
        ref
          ? `<p>${escape(ref.loc)}　${escape(ref.quote.slice(0, 120))}</p><small>匹配词　${escape(shared.slice(0, 5).join(' · '))}</small>`
          : '<small>没有匹配原句，可作为通用追问。</small>'
      }</div>
      <button class="alt" data-choose="${i}">加入并设为首问</button></div></div>`,
        )
        .join('') || '<p>没有符合条件的提问。可调整关注词，或选择“全部”。</p>'
    if (cards.length < visible.length)
      $('case-list').insertAdjacentHTML('beforeend', '<button id="more-cases" class="link">查看更多</button>')
    $('case-list').onclick = (e) => {
      const btn = e.target.closest('button')
      if (!btn) return
      if (btn.id === 'more-cases') {
        pageSize += 12
        update()
        return
      }
      if (btn.dataset.inspect != null) return viewOrigin(cards[+btn.dataset.inspect].row)
      if (btn.dataset.choose == null) return
      const { row, ref } = cards[+btn.dataset.choose]
      box.close()
      choose(makeCaseQuestion(row, ref))
    }
    persist()
  }
  activePanel = update
  function disconnect() {
    directory = null
    lastScan = ''
    cursors.clear()
    $('folder').textContent = '关注字幕目录'
    $('scan').hidden = $('detach').hidden = true
    $('folder-status').textContent = ''
  }
  $('detach').onclick = () => {
    disconnect()
    update('已停止关注，已有提问仍然可用。')
  }
  $('scan').onclick = checkFolder
  $('folder').onclick = async () => {
    if (!window.showDirectoryPicker) {
      $('watch-status').textContent = '当前浏览器不支持目录授权，请使用导入字幕。'
      return
    }
    try {
      const dir = await window.showDirectoryPicker({ mode: 'read' })
      disconnect()
      directory = dir
      $('folder').textContent = '更换字幕目录'
      $('scan').hidden = $('detach').hidden = false
      await checkFolder()
    } catch (err) {
      if (err.name !== 'AbortError') $('watch-status').textContent = '无法读取目录，也可以单独导入字幕。'
    }
  }
  function importClips(text, source, demo = false) {
    try {
      if (!source.trim()) throw Error('请填写来源名称。')
      const clips = parseCues(text, source.trim(), demo)
      if (!clips.length) throw Error('时间轴可以读取，未找到提问。请核对字幕是否包含问答环节。')
      const result = ingestClips(state.probes, clips)
      state.clips = [...result.hits, ...state.clips]
      selectedSource = source.trim()
      $('clip-import').hidden = true
      filter = 'all'
      const count = result.hits.length
      update(
        `${demo ? '模拟回放' : '本次导入'}　发现 ${clips.length} 句，新增 ${count} 句，去重 ${clips.length - count} 句。${state.focus ? '当前关注词仍然有效。' : ''}`,
      )
    } catch (err) {
      $('watch-status').textContent = err.message
    }
  }
  $('watch-demo').onclick = () => importClips(fictionalCues, '检索问答（虚构演练）', true)
  $('load-cues').onclick = () => {
    $('clip-import').hidden = !$('clip-import').hidden
  }
  $('subtitle').onchange = async (e) => {
    const file = e.target.files[0]
    if (!file) return
    try {
      if (file.size > 1000000) throw Error()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      if ($('subtitle') !== e.target) return
      $('cue-text').value = text
      const name = $('clip-label')
      if (!name.value.trim() || name.value === name.dataset.lastFile) {
        name.value = file.name.replace(/\.[^.]+$/, '').slice(0, 100)
        name.dataset.lastFile = name.value
      }
    } catch {
      $('watch-status').textContent = '读取失败。请提供 1 MB 以内的 UTF-8 字幕。'
    }
  }
  $('parse').onclick = () => importClips($('cue-text').value, $('clip-label').value)
  $('interest').onchange = (e) => {
    state.focus = e.target.value.trim()
    update()
  }
  $('interest').onkeydown = (e) => {
    if (e.key === 'Enter') e.target.blur()
  }
  box.querySelectorAll('[data-filter]').forEach(
    (b) =>
      (b.onclick = () => {
        filter = b.dataset.filter
        update()
      }),
  )
  $('clear-watch').onclick = () => {
    if (!confirm('清空本标签页的字幕、练习标记与关注词？已加入题库的题目仍会保留。')) return
    state = { clips: [], probes: {}, practiced: [], focus: '' }
    disconnect()
    $('interest').value = ''
    $('cue-text').value = ''
    $('clip-label').value = ''
    $('subtitle').value = ''
    for (const video of videos.values()) URL.revokeObjectURL(video)
    videos.clear()
    filter = 'all'
    update()
  }
  update(lastScan)
  box.showModal()
}

export function makeCaseQuestion(item, ref) {
  return {
    case: item,
    kind: 'case',
    tag: item.research ? '研究推演' : item.stamp == null ? '赛场推演' : '片段追问',
    ref: ref || { blockIndex: -2, quote: item.q, file: item.label, loc: '通用追问' },
    q: item.q,
    follow: '如果由我们自己上台，能现场展示哪一份证据？',
    hint: item.hint,
  }
}
