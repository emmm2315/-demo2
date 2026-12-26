export const $ = (id) => document.getElementById(id)
export const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
export const clock = (ms) => {
  const t = Math.max(0, Math.floor((ms || 0) / 1000))
  return [Math.floor(t / 60), t % 60].map((n) => String(n).padStart(2, '0')).join(':')
}
export const date = (t) =>
  new Date(t).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
const paths = {
  play: 'M7 4l13 8-13 8z',
  stop: 'M5 5h14v14H5z',
  mic: 'M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 10v1a7 7 0 0 0 14 0v-1M12 18v3M9 21h6',
  cam: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
  left: 'M15 5l-7 7 7 7',
  right: 'M9 5l7 7-7 7',
  back: 'M20 12H4m6-6-6 6 6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  x: 'M6 6l12 12M18 6 6 18',
  home: 'M3 10l9-7 9 7v10H4zM10 20v-6h4v6',
  files: 'M3 6h7l2 2h9v12H3zM3 6V4h7l2 2h7v2',
  file: 'M5 3h9l5 5v13H5zM14 3v5h5M9 12h6M9 16h5',
  time: 'M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M12 7v5l4 2',
  more: 'M5 12h.5m6.5 0h.5m6.5 0h.5',
  book: 'M3 5q4-2 9 1 5-3 9-1v14q-4-2-9 1-5-3-9-1zM12 6v14',
  add: 'M4 12h16M12 4v16',
  ok: 'M4 12l5 5L20 6',
  send: 'M4 4l17 8-17 8 3-8-3-8M7 12h13',
  eye: 'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  settings: 'M4 7h5m5 0h6M4 17h10m5 0h1M13 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  spark: 'M10 3q0 9 9 9-9 0-9 9 0-9-9-9 9 0 9-9zM19 2v6m-3-3h6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',
  save: 'M12 3v13m-5-5 5 5 5-5M4 16v5h16v-5',
  sound: 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14',
  edit: 'M4 16 17 3l4 4L8 20l-5 1zM15 5l4 4',
  person: 'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M5 21a7 7 0 1 1 14 0',
  crop: 'M9 4H4v5M15 4h5v5M4 15v5h5m6 0h5v-5',
  trash: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3M10 10v7m4-7v7',
  chat: 'M4 4h16v13H9l-5 4zM8 9h8m-8 4h5',
  replay: 'M4 4v6h6M4 10a8 8 0 1 1 1 7',
  phone: 'M7 2.5h10a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM10 5.5h4M11 18.5h2',
  help: 'M9.2 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  shield: 'M12 3l8 4v5c0 5-3.4 8-8 9-4.6-1-8-4-8-9V7zM9 12l2 2 4-4',
  wifi: 'M3 9q9-7 18 0M6.5 12.5q5.5-4.5 11 0M10 16q2-1.5 4 0M12 19h.01',
}
export const icon = (k) =>
  `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[k] || paths.spark}"/></svg>`
export const btn = (op, label, cls = 'soft', k = '', attributes = '') =>
  `<button type="button" data-op="${op}" data-key="${esc(k)}" class="${cls}" ${attributes}>${label}</button>`
export const ib = (op, label, i, key = '', extra = '') =>
  btn(op, icon(i), 'icon-only', key, `aria-label="${esc(label)}" title="${esc(label)}" ${extra}`)
export const tag = (text, cls = '') => `<span class="tag ${cls}">${esc(text)}</span>`
export const opt = (v, text, selected) =>
  `<option value="${esc(v)}" ${String(v) === String(selected) ? 'selected' : ''}>${esc(text)}</option>`
export function slide(doc, index, kind = '') {
  const p = doc?.pages[index]
  if (!p) return '<div class="slide missing">这页已不可用</div>'
  return `<div class="slide ${kind} ${p.image ? '' : 'plain'}">${
    p.image
      ? `<img alt="${esc(p.loc)}" src="${p.image}">`
      : `<div><small>${doc.brief ? '答辩节选　' + (index + 1) + ' / ' + doc.pages.length : esc(doc.name) + '　/　' + esc(p.loc)}</small><h2>${esc(p.title)}</h2><p>${esc(p.text.startsWith(p.title) ? p.text.slice(p.title.length).trim() : p.text) || (!p.text ? '未提取到本页文字' : '')}</p></div>`
  }</div>`
}
export function download(name, content) {
  const a = document.createElement('a')
  const blob =
    content instanceof Blob ? content : new Blob(['\ufeff' + content], { type: 'text/plain;charset=utf-8' })
  a.href = URL.createObjectURL(blob)
  a.download = name.replace(/[\\/:*?"<>|]/g, '-')
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60000)
}
export const actions = {}
// Browser-level failures arrive in English; name them the way the rest of the UI does.
export const reason = (err, fallback = '操作失败，请重新尝试。') =>
  err?.name === 'AbortError'
    ? '操作已取消。'
    : err?.name === 'TimeoutError' || /timeout|timed out/i.test(err?.message || '')
      ? '本机服务响应超时，请检查服务是否仍在运行后重试。'
      : /failed to fetch|networkerror|load failed|network request failed/i.test(err?.message || '')
        ? '无法连接本机服务，请确认服务仍在运行且手机与电脑处于同一网络。'
        : err?.message || fallback
export function closeModal() {
  if ($('panel').open) $('panel').close()
}
export function modal(title, html, fn = null, ok = '保存', cls = '') {
  const dialog = $('panel')
  if (dialog.open) dialog.close()
  dialog.className = cls
  dialog.innerHTML = `<form id="dialog-form"><div class="line dialog-head"><h2>${esc(title)}</h2>${ib('closePanel', '关闭', 'x')}</div>
 <div class="dialog-inner">${html}</div><p id="modal-error" role="alert"></p>
 ${fn ? `<div class="dialog-foot line">${btn('closePanel', '取消', 'soft')}<button id="modal-submit" class="primary">${esc(ok)}</button></div>` : ''}</form>`
  $('dialog-form').onsubmit = async (e) => {
    e.preventDefault()
    if (!fn) return
    const submit = $('modal-submit')
    if (!submit || submit.disabled) return
    submit.disabled = true
    try {
      const r = await fn(Object.fromEntries(new FormData(e.target)))
      if (r !== false && submit === $('modal-submit')) dialog.close()
    } catch (err) {
      if ($('modal-error')) $('modal-error').textContent = err.message
    } finally {
      submit.disabled = false
    }
  }
  dialog.showModal()
  return dialog
}
actions.closePanel = closeModal

export async function showMobileModal() {
  modal('手机端访问与练习', '<p>正在读取本机局域网连接信息…</p>')
  let info
  try {
    const res = await fetch('/lan-info', { signal: AbortSignal.timeout?.(5000) })
    if (!res.ok) throw Error('lan-info unavailable')
    info = await res.json()
  } catch {
    if ($('panel').open) $('dialog-form').querySelector('.dialog-inner').innerHTML = '<p>无法读取局域网信息，请确认本机服务仍在运行。</p>'
    return
  }
  if (!$('panel').open || !$('dialog-form')?.textContent.includes('正在读取')) return
  const secureNow = window.isSecureContext
  const httpsReady = info.scheme === 'https'
  modal(
    '手机端访问与练习',
    `<div class="mobile-connect">
      <div class="line wrap">
        ${tag(info.lan ? '局域网服务已开启' : '当前仅监听本机地址', info.lan ? 'emerald' : 'amber')}
        ${tag(httpsReady && info.lan ? 'HTTPS 安全连接 · 支持麦克风' : '局域网 HTTP 下手机麦克风不可用', httpsReady && info.lan ? 'emerald' : 'amber')}
      </div>
      ${
        info.lan
          ? `<div class="qr-box">${info.qr}</div>
             <p class="center-note"><b>手机相机扫码进入 · 请勿分享配对码</b><small>所有地址：${info.urls.map((u) => esc(u)).join('　')}</small></p>
             <div class="copy-url"><input id="lan-url-input" readonly value="${esc(info.url)}" aria-label="局域网访问地址">${btn('copy-lan-url', '复制地址', 'soft')}</div>`
          : `<div class="code-box">python -B server.py --lan --https --open --port 18766</div>
             <p>或在 Windows 文件夹中直接双击 <b>start-mobile.bat</b>（默认独立端口 18766，不影响电脑上的 18765 本机服务）。启动后再次打开本弹窗，这里会直接显示可扫的 HTTPS 二维码。</p>`
      }
      <ol class="mobile-steps">
        <li><b>连接同一 Wi-Fi</b><span>手机与这台电脑需在同一局域网；Windows 防火墙提示出现时勾选“专用网络”并允许。${info.companion ? '当前二维码指向独立运行的手机 HTTPS 服务（端口 ' + esc(info.port) + '）。' : ''}</span></li>
        <li><b>首次打开信任证书</b><span>${info.lan && httpsReady ? '本服务使用本机自签证书，手机浏览器首次打开请点“高级 → 继续前往”。' : '手机浏览器只允许 HTTPS（或电脑本机 localhost）页面调用麦克风，因此手机模式默认开启 HTTPS。'}</span></li>
        <li><b>在手机直接导入材料</b><span>手机项目库独立，需在手机上导入材料。扫码会授权这台手机使用本机配置的服务，手机服务重启后需重新扫码。仅翻页请使用答辩现场的“手机遥控”。</span></li>
      </ol>
    </div>`,
  )
  actions['copy-lan-url'] = async () => {
    const value = $('lan-url-input')?.value || info.url
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      $('lan-url-input')?.select()
      document.execCommand?.('copy')
    }
    toast('局域网地址已复制')
  }
}
actions['mobile-link'] = showMobileModal

let timer
export function toast(text, ms = 3600) {
  const box = $('toast')
  clearTimeout(timer)
  box.textContent = text
  box.hidden = !text
  if (text) timer = setTimeout(() => (box.hidden = true), ms)
}
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-op]')
  if (!el || el.disabled || el.dataset.pending) return
  const fn = actions[el.dataset.op]
  if (!fn) return
  el.dataset.pending = 'true'
  try {
    await fn(el.dataset.key, el)
  } catch (err) {
    if ($('panel').open && $('modal-error')) $('modal-error').textContent = reason(err)
    else toast(reason(err))
  } finally {
    delete el.dataset.pending
  }
})
