// Review edits affect the time index only. Never change raw events or transcripts.
export function indexClips(s, chapters) {
  return chapters.map(c => {
    const ids = s.segments.filter(t => t.kind === c.kind &&
      (t.from < c.to && t.to > c.from || t.from === t.to && t.from >= c.from && t.from < c.to))
      .map(t => t.id)
    return { ...c, ids: ids.length ? ids : c.ids }
  })
}

export function clipCues(s, clip) {
  return s.cues.filter(c => clip.ids.includes(c.segment) &&
    c.at >= clip.from && (c.at < clip.to || c.at === clip.to &&
      s.segments.find(t => t.id === c.segment)?.to === c.at))
}

export function chapterRange(s, clip) {
  const parts = s.segments.filter(t => clip.ids.includes(t.id))
  const pages = parts.map(t => t.page).filter((p,i,a) => !i || p !== a[i-1])
  return { from: clip.from, to: clip.to, ids: clip.ids, pages, goalMs: clip.goalMs }
}

export function comparisonClip(s, target) {
  const t = s?.segments.find(t => t.id === target?.segment)
  if (!t || !target.range) return t
  const r = target.range
  return { ...t, from: r.from, to: r.to, text: clipCues(s, r).map(c => c.text).join(' ') }
}

// One unit per main question and its follow-ups. The exact original answer
// remains the anchor even when a later retest changes the wording.
export function questionHistory(sessions, pid, links = {}) {
  const roots = new Map(), groups = new Map()
  for (const s of sessions.filter(s => s.pid === pid && s.confirmed).sort((a,b) => a.created-b.created)) {
    for (const t of s.segments) {
      if (t.kind !== 'qa') continue
      const id = s.id + ':' + t.id
      const base = s.target?.mode === 'answer' && !t.parent ?
        roots.get(s.target.sid + ':' + s.target.segment) : null
      const root = roots.get(s.id + ':' + t.parent) || base || id
      roots.set(id, root)
      const key = links[root] || (root !== id ? roots.get('key:' + root) : null) ||
        'q:' + (t.q || id).trim().replace(/\s+/g,'')
      roots.set('key:' + root, key)
      if (!groups.has(key)) groups.set(key, { key, entries: [], roots: new Set(), scenes: new Set() })
      const group = groups.get(key)
      group.roots.add(root)
      group.scenes.add(s.id)
      group.entries.push({ s, t, root, id })
    }
  }
  return [...groups.values()].sort((a,b) => b.entries.at(-1).s.created-a.entries.at(-1).s.created)
}
