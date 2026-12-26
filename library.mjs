import { presentDocument } from './brief.mjs'
import { logStep } from './coaching.mjs'
import { revisionQuestion } from './evidence.mjs'
// User-owned projects live in this browser. File versions are immutable and
// copied only by ID. A recording chunk is committed locally before any upload.
const dbName = 'dal-workspace-v1'
let dbPromise
function database() {
  if (!dbPromise)
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => {
        for (const store of ['projects', 'documents', 'sessions', 'chunks', 'erased']) {
          req.result.createObjectStore(store)
        }
      }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => resolve(req.result)
    })
  return dbPromise
}
async function run(name, mode, action) {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode)
    const request = action(tx.objectStore(name))
    tx.oncomplete = () => resolve(request?.result)
    tx.onabort = () => reject(tx.error || new Error('本地存储失败'))
  })
}
export const get = (name, id) => run(name, 'readonly', (s) => s.get(id))
export const list = (name) => run(name, 'readonly', (s) => s.getAll())
export const put = (name, o) => run(name, 'readwrite', (s) => s.put(o, o.id))
export const del = (name, id) => run(name, 'readwrite', (s) => s.delete(id))
// Remove derived quotes and approvals in the same transaction as the baseline change.
function invalidateDependents(store, id, removed) {
  const request = store.openCursor()
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return
    const child = cursor.value
    if (child.target?.sid === id) {
      if (child.target.retest) {
        child.confirmation = null
        child.analysis = null
        child.baselineInvalidated = true
        logStep(child, child.duration, removed ? '复测基准已删除' : '复测基准已校对', {
          reason: '关联引文与确认失效，请重新选择基准。'
        })
      }
      if (removed) child.target = { ...child.target, sid: null, removed: true, segment: null }
      if (removed || child.target.retest) cursor.update(child)
    }
    cursor.continue()
  }
}
// Serialize concurrent analyst, visual and correction writes in one IndexedDB transaction.
export async function updateSession(id, mutate) {
  let row, failure
  await run('sessions', 'readwrite', (store) => {
    const req = store.get(id)
    req.onsuccess = () => {
      try {
        const previousRevision = req.result?.revision || 0
        if (!req.result || mutate(req.result) === false) return
        row = req.result
        store.put(row, id)
        if ((row.revision || 0) !== previousRevision) invalidateDependents(store, id, false)
      } catch (err) {
        failure = err
        store.transaction.abort()
      }
    }
    return req
  }).catch((err) => { throw failure || err })
  return row
}
export const uid = () => crypto.randomUUID()
export const version = (p) => p.versions.at(-1)
export const latestById = (p, id) => p.versions.find((v) => v.id === id)
// No second argument means a new rehearsal. A past session without a
// snapshot used original page numbers, which must stay valid forever.
export async function docsFor(v, take = undefined) {
  const docs = await Promise.all(v.files.map((id) => get('documents', id)))
  return docs.filter(Boolean).sort((a, b) => Number(b.id === v.deck) - Number(a.id === v.deck))
    .map((doc) => {
      if (take === undefined) return presentDocument(doc)
      const saved = take?.briefs?.[doc.id]
      return saved ? presentDocument(doc, saved) : doc
    })
}
export async function sessionsFor(p) {
  return (await list('sessions')).filter((s) => s.pid === p.id).sort((a, b) => b.created - a.created)
}
export function fileBlocks(docs) {
  return docs.flatMap((doc) =>
    doc.pages
      .flatMap((p, i) => (p.refs || [p]).map((ref) => ({
        file: doc.name, loc: ref.loc, text: ref.text, doc: doc.id, page: i,
      })))
      .filter((x) => x.text),
  )
}
export function materialText(docs) {
  return fileBlocks(docs)
    .map((p) => p.text)
    .join('\n')
}
export async function hashBytes(buf) {
  const hash = await crypto.subtle.digest('SHA-256', buf)
  return Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
}
export async function parseFile(file, prior = []) {
  if (!file.size || file.size > 52428800) throw Error('文件为空或超过 50 MB。')
  const ext = file.name.split('.').at(-1).toLowerCase()
  if (!['pptx', 'pdf', 'docx', 'txt', 'md'].includes(ext)) throw Error('支持 PPTX、PDF、DOCX、TXT、MD。')
  const hash = await hashBytes(await file.arrayBuffer())
  const existing = prior.find((d) => d.hash === hash)
  if (existing) return existing
  const res = await fetch('/document', { method: 'POST', headers: { 'X-Ext': ext }, body: file })
  if (!res.ok) throw Error('无法解析文件，请检查格式、加密状态或文件完整性。')
  const parsed = await res.json()
  return { id: uid(), hash, name: file.name, created: Date.now(), ext, ...parsed }
}
export function buildVersion(p, oldDocs, added, manual = null) {
  const old = p.versions.at(-1)
  const all = [...oldDocs]
  const updates = []
  for (const doc of added) {
    if (all.some((f) => f.id === doc.id)) continue
    const position = all.findIndex((x) => x.name === doc.name)
    if (position >= 0) {
      const previous = all[position]
      const pages = doc.pages.reduce((n, page, i) => n + Number(page.text !== previous.pages[i]?.text), 0)
      updates.push(
        `更新 ${doc.name}，${pages} 页或段落文字有变化${previous.pages.length > doc.pages.length ? '，另移除 ' + (previous.pages.length - doc.pages.length) + ' 页或段落' : ''}`,
      )
      all.splice(position, 1)
    } else updates.push('新增 ' + doc.name)
    all.push(doc)
  }
  const preferred =
    added.filter((d) => d.ext === 'pptx').at(-1) ||
    added.filter((d) => d.ext === 'pdf' && !all.some((s) => s.ext === 'pptx')).at(-1)
  const deck =
    manual ||
    preferred ||
    all.find((d) => d.id === old?.deck) ||
    all.find((d) => d.ext === 'pptx') ||
    all.find((d) => d.ext === 'pdf') ||
    all[0]
  if (!deck) throw Error('请先提供可用的项目材料。')
  if (old?.deck !== deck.id) updates.push('本次主讲材料 · ' + deck.name)
  if (!updates.length) return null
  const files = all.filter((d) => d.ext !== 'pptx' || d.id === deck.id).map((d) => d.id)
  const prior = oldDocs.find((d) => d.id === old?.deck)
  const revision =
    !manual && prior?.ext === 'pptx' && deck.ext === 'pptx'
      ? revisionQuestion(prior, deck, p.versions.length + 1)
      : null
  return {
    revision,
    id: uid(),
    number: p.versions.length + 1,
    files,
    deck: deck.id,
    deckName: deck.name,
    created: Date.now(),
    updates,
  }
}
// An import can include several decks. Each remains a selectable snapshot,
// while the last readable deck becomes the one used for the next defence.
export function importVersions(p, previous, added) {
  const known = new Set(previous.map((d) => d.id))
  const fresh = added.filter((d) => !known.has(d.id))
  const decks = fresh.filter((d) => d.ext === 'pptx')
  const common = fresh.filter((d) => d.ext !== 'pptx')
  const staged = { versions: [...p.versions] }
  let docs = previous
  for (const [i, deck] of (decks.length ? decks : [null]).entries()) {
    const batch = [...(i === 0 ? common : []), ...(deck ? [deck] : [])]
    const v = buildVersion(staged, docs, batch)
    if (!v) continue
    staged.versions.push(v)
    docs = [...docs, ...batch].filter((d) => v.files.includes(d.id))
  }
  return staged.versions.slice(p.versions.length)
}
export async function saveVersion(p, v, added) {
  const versions = Array.isArray(v) ? v : [v]
  const used = new Set(versions.flatMap((x) => x.files))
  const db = await database()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['projects', 'documents'], 'readwrite')
    for (const doc of added) if (used.has(doc.id)) tx.objectStore('documents').put(doc, doc.id)
    const copy = { ...p, updated: Date.now(), versions: [...p.versions, ...versions], broken: null }
    tx.objectStore('projects').put(copy, p.id)
    tx.oncomplete = () => {
      Object.assign(p, copy)
      resolve()
    }
    tx.onabort = () => reject(tx.error)
  })
}

function secret() {
  let k = localStorage.getItem('dal-owner-v1')
  if (!k) {
    k = Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) => v.toString(16).padStart(2, '0')).join(
      '',
    )
    localStorage.setItem('dal-owner-v1', k)
  }
  return k
}
export function timeoutSignal(ms, parent = null) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), ms)
  const abort = () => controller.abort(parent?.reason)
  if (parent) {
    if (parent.aborted) abort()
    else parent.addEventListener('abort', abort, { once: true })
  }
  controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
  return controller.signal
}

export async function studio(s, route, data, seq = null, signal) {
  const headers = { 'X-Session': s.id, 'X-Studio': secret() }
  const binary = data instanceof Blob
  if (!binary) headers['Content-Type'] = 'application/json'
  if (seq !== null) headers['X-Part'] = String(seq)
  const res = await fetch('/studio/' + route, {
    method: 'POST',
    headers,
    body: binary ? data : JSON.stringify(data),
    signal: signal || timeoutSignal(binary ? 120000 : 255000),
  })
  const value = await res.json().catch(() => null)
  if (!res.ok || !value)
    throw Error(value?.error || `本机服务返回异常（${res.status}），请重试。`)
  return value
}
const range = (id) => IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER])
export const localPart = (id, seq, blob) => run('chunks', 'readwrite', (s) => s.put(blob, [id, seq]))
export async function replayBlob(s) {
  if (s.synced && !s.partial && s.count && s.mime?.includes('webm')) {
    try {
      const res = await fetch('/studio/playback', {
        method: 'POST',
        headers: { 'X-Studio': secret(), 'X-Session': s.id },
        body: '{}',
        signal: AbortSignal.timeout(60000),
      })
      if (res.ok) {
        const data = await res.blob()
        if (data.size) return data.slice(0, data.size, s.mime)
      }
    } catch {
      /* Local chunks remain playable when the local service is offline. */
    }
  }
  const chunks = await run('chunks', 'readonly', (d) => d.getAll(range(s.id)))
  return chunks.length ? new Blob(chunks, { type: s.mime || 'video/webm' }) : null
}
export async function sendRecording(s, concurrency = 3) {
  const { received } = await studio(s, 'open', { version: s.version })
  const present = new Set(received)
  const holes = []
  const missing = []
  for (let i = 0; i < s.count; i++) if (!present.has(i)) missing.push(i)
  let cursor = 0
  const worker = async () => {
    while (cursor < missing.length) {
      const i = missing[cursor++]
      const blob = await get('chunks', [s.id, i])
      if (blob) await studio(s, 'chunk', blob, i)
      else holes.push(i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, missing.length || 1) }, worker))
  if (!s.confirmed) return { state: 'recording' }
  const receipt = await studio(s, 'finish', {
    expected: s.count,
    confirmed: true,
    partial: holes.length > 0 || s.partial,
  })
  if (receipt.state !== 'sealed') throw Error('本机仍有分片未就绪。')
  s.synced = true
  s.missing = receipt.missing || []
  s.partial = !!(s.partial || s.missing.length)
  return receipt
}
export async function eraseTake(s, detach = true) {
  const db = await database()
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['sessions', 'chunks', 'erased'], 'readwrite')
    tx.objectStore('chunks').delete(range(s.id))
    tx.objectStore('sessions').delete(s.id)
    if (detach && s.confirmed) invalidateDependents(tx.objectStore('sessions'), s.id, true)
    tx.objectStore('erased').put({ id: s.id }, s.id)
    tx.oncomplete = resolve
    tx.onabort = () => reject(tx.error)
  })
  await flushDeletes()
}
export async function flushDeletes() {
  for (const row of await list('erased')) {
    try {
      await studio(row, 'erase', {})
      await del('erased', row.id)
    } catch {
      return false
    }
  }
  return true
}
export async function eraseProject(p) {
  for (const s of await sessionsFor(p)) await eraseTake(s, false)
  const other = (await list('projects')).filter((x) => x.id !== p.id)
  const keep = new Set(other.flatMap((x) => x.versions.flatMap((v) => v.files)))
  for (const id of new Set(p.versions.flatMap((v) => v.files))) if (!keep.has(id)) await del('documents', id)
  await del('projects', p.id)
}
