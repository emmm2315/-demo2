// The session owns the transcript. Events refer to its stable segment ids.
// Never serialize a connection, request body or raw provider response here.
const clip = (value, n) => typeof value === 'string' ? value.trim().slice(0, n) : ''
const compact = (text) => (text || '').replace(/\s/g, '')
const includes = (text, quote, min = 5, max = 100) =>
  typeof quote === 'string' && quote.trim().length >= min && quote.length <= max && !!text?.includes(quote)
const statuses = ['resolved', 'delivery', 'project', 'uncertain']
export const modelLabel = (c) => !c ? '本地规则' : c.kind === 'codex' ? 'Codex' :
  clip(c.model, 120) || clip(c.provider, 80) || (c.kind === 'configured' ? '环境 API' : '兼容 API')

export function logStep(s, at, event, fields = {}) {
  const journal = s.journal ??= []
  const row = { seq: journal.length + 1, at: Math.round(at || 0), event, revision: s.revision || 0 }
  for (const name of ['segment', 'source', 'model', 'proposed', 'chosen', 'reason', 'anchor', 'status', 'quote', 'action', 'question']) {
    if (typeof fields[name] === 'string' && fields[name]) row[name] = clip(fields[name], 320)
  }
  if (Number.isFinite(fields.ms)) row.ms = Math.max(0, Math.round(fields.ms))
  journal.push(row)
  return row
}

function citation(ref) {
  return ref?.quote ? { file: clip(ref.file, 120), loc: clip(ref.loc, 80), quote: clip(ref.quote, 360) } : null
}
export function turnLog(s, full = false) {
  const limit = full ? Infinity : 1200
  return s.segments.map((c) => ({
    id: c.id, kind: c.kind, main: c.main, parent: c.parent, depth: c.depth,
    page: c.page + 1, from: c.from, answerAt: c.answerAt, to: c.to,
    source: c.item?.id, topic: c.item?.key, question: c.q, by: c.by,
    text: clip(c.text, limit), skipped: !!c.skipped, unanswered: !!c.unanswered,
    status: c.judgment?.status, reason: clip(c.judgment?.reason, 240),
    correction: s.flags?.[c.id], action: clip(c.judgment?.action, 240),
    ref: citation(c.item?.ref), other: citation(c.item?.other),
    ...(full ? {
      beforeCorrection: c.before, assessment: c.assessment,
      speakers: [...new Set((s.cues || []).filter((x) => x.segment === c.id).map((x) => x.who))],
    } : {}),
  }))
}
// Wall-clock speech activity is approximate. Camera intervals are retrospective
// annotations only, never signals that can independently advance a turn.
export function handoffs(s) {
  const rows = []
  const checks = new Map()
  for (const e of s.journal || []) {
    if (e.event === '交接检查') checks.set(e.segment, e)
    if (!['自动结束汇报','自动提交回答','手动交接'].includes(e.event)) continue
    const check = e.event === '手动交接' ? null : checks.get(e.segment)
    const lastVoice = check ? Math.max(0, check.at - check.ms) : null
    const visual = (s.visual?.ranges || []).filter(r => r.from <= e.at && r.to >= (lastVoice ?? e.at))
    rows.push({ segment: e.segment, at: e.at, event: e.event, source: e.model || '手动',
      lastVoice, waitMs: lastVoice == null ? null : e.at-lastVoice, visual: visual.map(r => r.kind) })
  }
  return rows
}

export function exportLog(s) {
  return {
    format: 'dal-session-v1', session: s.id, version: s.versionNumber, revision: s.revision,
    created: s.created, endedAt: s.endedAt, judge: s.judge, analyst: s.analyst,
    autoAdvance: !!s.settings?.autoAdvance, speechEngine: s.settings?.speechEngine,
    baseline: s.target?.sid, previousSegment: s.target?.segment, evidence: citation(s.target?.evidence),
    turns: turnLog(s, true), handoffs: handoffs(s), events: s.journal || [],
    coverage: s.analysis?.coverage, retest: s.analysis?.retest, confirmation: s.confirmation, findings: s.analysis?.findings || [],
    utterances: (s.cues || []).map(({ segment, at, to, who, source, text, conf }) => ({ segment, at, to, who, source, text, conf })),
    pageChanges: s.pages, speakerChanges: s.speakers, partial: !!s.partial,
  }
}

// Prioritize the page on screen, relevant slides and both ends of long presentations.
export function modelMaterial(docs, page, cap = 12000) {
  const rows = docs.flatMap((d) => d.pages.map((p, i) => ({
    text: p.text || '', label: '[' + clip(d.brief ? p.title : d.name, 80) + ' · ' + (p.loc || i + 1) + '] ',
  }))).filter((r) => r.text.trim())
  const focus = docs[0]?.pages[page]
  const first = rows.find((r) => r.text === focus?.text)
  const ordered = [...new Set([first, rows[0], rows.at(-1), ...rows].filter(Boolean))]
  const size = Math.max(450, Math.floor(cap / Math.max(1, rows.length)))
  return ordered.map((r) => r.label + r.text.slice(0, r === first ? Math.max(1800, size) : size)).join('\n').slice(0, cap)
}
export function modelJournal(s, count = 16) {
  // Corrections supersede earlier judgments. Do not send old, corrected quotations.
  return (s.journal || []).filter((e) => e.revision === (s.revision || 0) && !['会后复核', '分析失败', '人工确认复测', '撤销复测确认'].includes(e.event)).slice(-count)
}
export function recentTurns(s) {
  const turns = turnLog(s)
  const talk = turns.filter((c) => c.kind === 'talk' && c.text)
  const latest = turns.filter((c) => c.kind === 'qa').slice(-8)
  return [...new Set([...talk.slice(0, 1), ...talk.slice(-3), ...latest])]
}

// Cover every segment of a normal rehearsal. On very long takes use a bounded
// sample that keeps corrections, unresolved claims and their follow-up chains.
export function analystTurns(s) {
  const all = turnLog(s)
  const selected = new Set()
  const lengths = new Map(s.segments.map((c) => [c.id, c.text?.trim().length || 0]))
  const add = (c) => { if (c && selected.size < 96) selected.add(c.id) }
  const dirty = new Set([...(s.dirty || []), s.dirtyId].filter(Boolean))
  const chains = new Set(all.filter((t) => dirty.has(t.id) && t.main).map((t) => t.main))
  const latest = [...all].reverse()
  latest.filter((c) => dirty.has(c.id)).forEach(add)
  all.slice(0, 4).forEach(add)
  latest.slice(0, 12).forEach(add)
  all.filter((c) => chains.has(c.main)).forEach(add)
  latest.filter((c) => c.status === 'project' || c.correction).forEach(add)
  const other = all.filter((t) => !selected.has(t.id))
  const remaining = 96 - selected.size
  if (other.length > remaining) {
    for (let n = 0; n < remaining; n++) add(other[Math.floor((n + 0.5) * other.length / remaining)])
  } else other.forEach(add)
  const size = Math.min(1200, Math.floor(24000 / Math.max(1, selected.size)))
  const coverage = { total: all.length, included: selected.size, shortened: 0 }
  const segments = all.filter((c) => selected.has(c.id)).map((c) => {
    c.text = c.text.slice(0, size)
    if (lengths.get(c.id) > c.text.length)
      coverage.shortened++
    if (selected.size <= 32) return c
    return { id: c.id, kind: c.kind, page: c.page, main: c.main, text: c.text,
      question: clip(c.question, 150), status: c.status, correction: c.correction, skipped: c.skipped }
  })
  return { segments, coverage }
}

export function assessTurn(response, last) {
  const a = response?.assessment
  if (!a || !last || last.skipped || last.unanswered || last.id !== a?.segment ||
      !statuses.includes(a.status) || !includes(last.text, a.quote, 5, 65) ||
      !clip(a.reason, 240) || !clip(a.action, 240)) return null
  return { status: a.status, quote: a.quote, reason: clip(a.reason, 240), action: clip(a.action, 240) }
}

// A cited critique may reopen a weak answer. A positive verdict cannot erase
// explicit uncertainty or missing project evidence.
export function reconcileTurn(last, assessment) {
  const local = last.judgment
  if (local.status === 'project') return { judgment: local, reason: '保留待补证据，需复测核对' }
  if (local.stop && local.status === 'uncertain') return { judgment: local, reason: '保留明确未答或不确定的原话' }
  if (assessment.status === 'resolved' && local.status !== 'resolved')
    return { judgment: local, reason: '结论不一致，保留本地待核对项' }
  if (assessment.status === 'resolved') return { judgment: local, reason: '端云判断一致' }
  return {
    judgment: { ...assessment, stop: false, ask: last.item.follow },
    reason: '采纳有原话依据的评委意见',
  }
}

export function judgeSources(bank, plan, last) {
  const items = [plan?.item, last?.item, ...bank].filter((q) => q && !q.stale)
  const ids = new Set()
  return items.filter((q) => {
    if (!q.id || ids.has(q.id)) return false
    ids.add(q.id)
    return true
  }).slice(0, 16).map((q) => ({
    id: q.id, topic: q.tag, source: clip(q.ref?.quote, 300), other: clip(q.other?.quote, 300), example: clip(q.q, 300),
  }))
}
export function percentages(text) {
  return [...String(text || '').matchAll(/(\d+(?:\.\d+)?)\s*[%％]/g)].map((m) => Number(m[1]))
}

export function validSource(result, sources, prev) {
  if (!result || typeof result.q !== 'string') return false
  const match = sources.find((r) => r.id === result.source)
  const quotes = [match?.source, match?.other, match?.example]
  if (result.action === 'follow') {
    if (!prev || result.source !== prev.item.id || !includes(prev.text, result.anchor, 2, 65)) return false
    quotes.push(prev.text, prev.q)
  } else if (result.action !== 'new' || !match || !quotes.some((x) => includes(x, result.anchor, 2, 65))) {
    return false
  }
  // A correct short anchor cannot justify a new numeric claim in the same question.
  const known = new Set(quotes.flatMap(percentages))
  return percentages(result.q).every((number) => known.has(number))
}

export function verifiedFindings(result, segments) {
  if (!Array.isArray(result?.findings)) return []
  return result.findings.flatMap((f) => {
    const turn = segments.find((c) => c.id === f?.segment)
    if (!f || !turn || !statuses.includes(f.type) || !includes(turn.text, f.quote, 5, 65) ||
        !clip(f.title, 100) || !clip(f.impact, 240) || !clip(f.action, 240)) return []
    return [{ segment: turn.id, quote: f.quote, type: f.type, title: clip(f.title, 100),
      impact: clip(f.impact, 240), action: clip(f.action, 240) }]
  }).slice(0, 3)
}

export function retestContext(s, prior) {
  const t = s.target
  if (!t?.retest || s.baselineInvalidated || !prior?.confirmed || t.sid !== prior.id || prior.pid !== s.pid) return null
  const baseline = prior.segments.find((c) => c.id === t.segment)
  if (!baseline || (prior.revision || 0) !== t.baseRevision) return null
  return {
    previousVersion: prior.versionNumber, version: s.versionNumber, goal: t.goal, action: t.action,
    question: baseline.q, before: clip(baseline.text, 1200),
    priorEvents: modelJournal(prior, prior.journal?.length || 1).filter((e) => e.segment === baseline.id).slice(-5),
    evidence: clip(t.evidence?.quote, 900),
    location: t.evidence?.loc, changed: t.evidence?.changed || false, needsProof: t.needsProof,
  }
}
export function verifyRetest(result, context, segments) {
  const r = result?.retest
  if (!context || !['improved', 'pending', 'uncertain'].includes(r?.status) || !clip(r.reason, 300)) return null
  if (!includes(context.before, r.beforeQuote) ||
      !segments.some((c) => c.kind === 'qa' && !c.skipped && includes(c.text, r.answerQuote))) return null
  if ((r.materialQuote || (context.needsProof && r.status === 'improved')) &&
      !includes(context.evidence, r.materialQuote)) return null
  return { status: r.status, beforeQuote: r.beforeQuote, answerQuote: r.answerQuote,
    materialQuote: r.materialQuote || '', reason: clip(r.reason, 300) }
}

export function evidenceChoices(docs, oldDocs, t) {
  const previous = oldDocs.flatMap((d) => d.pages.map((p) => compact(p.text)))
  const goal = compact([t.q, t.item?.ref?.quote, t.judgment?.action].join(' '))
  const terms = new Set(goal.match(/[\u3400-\u9fff]{2,}|[\d.]+[%％]?/g)?.flatMap((word) =>
    Array.from({ length: Math.max(1, word.length - 1) }, (_, i) => word.slice(i, i + 2))) || [])
  const choices = []
  const reference = previous.join('\n')
  for (const d of docs) d.pages.forEach((p, page) => {
    const text = p.text?.trim()
    if (!text) return
    for (let i = 0; i < text.length; i += 800) {
      const quote = text.slice(i, i + 800)
      const clean = compact(quote)
      const score = [...terms].filter((k) => clean.includes(k)).length
      const changed = !reference.includes(clean)
      choices.push({ doc: d.id, file: d.name, loc: p.loc || '第 ' + (page + 1) + ' 页', page, quote, changed, score })
    }
  })
  return choices.sort((a, b) => b.score - a.score || Number(b.changed) - Number(a.changed))
}

export function retestOutcome(s, prior) {
  const ctx = retestContext(s, prior)
  const pending = (label, detail) => ({ label, detail, ready: false })
  if (!ctx) return pending('基准待复核', '原记录已删除或校对过，请从最新记录重新发起复测。')
  const answers = s.segments.filter((c) => c.kind === 'qa' && !c.skipped && !c.unanswered && c.text?.trim())
  if (!answers.length || s.partial || s.asrIncomplete) return pending('记录不足', '没有完整回答，请先检查转写或重新作答。')
  if (answers.some((c) => /(?:没[有做]?|尚未|仍未|暂未|未曾|并未|还未)(?:经过|进行|实际|完成|做)?(?:验证|测试|实测|复测)/.test(c.text)))
    return pending('待补材料', '本次回答仍包含未验证的陈述，请核对原始实验依据。')
  const before = prior.segments.find((c) => c.id === s.target.segment)
  if (compact(answers.map((c) => c.text).join('')) === compact(before.text))
    return pending('未见变化', '本次回答与上次相同，请针对原问题补充说明。')
  if (ctx.needsProof && !ctx.evidence) return pending('待补材料', '本次没有关联材料依据，不能确认补证完成。')
  const blocking = answers.find((c) => c.judgment?.status === 'project')
  if (blocking) return pending('待补材料', blocking.judgment.reason)
  if (s.segments.some((c) => c.kind === 'qa' && (c.skipped || c.unanswered)))
    return pending('记录不足', '有未完成的追问，请补充后再确认。')
  if (s.confirmation && s.confirmation.revision === s.revision) return { label: '已确认通过', detail: s.confirmation.note, passed: true }
  const review = s.analysis?.retest
  const improved = review?.status === 'improved' || (!review && answers.at(-1).judgment?.status === 'resolved')
  return { label: improved ? '有改善，待确认' : '待人工复核',
    detail: review?.reason || '请对照两次回答和本版证据，核对是否满足原整改要求。', ready: true }
}

