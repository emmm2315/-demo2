// Event-driven Watch. No timers or network calls. A probe supplies a snapshot,
// its policy derives the signal, and a transition decides what becomes actionable.
export function observe(state, id, snapshot, policy, { initial = false, replay = false } = {}) {
  const before = state[id]
  const signature = JSON.stringify(snapshot)
  if (before?.signature === signature && !replay) return { status: 'unchanged', hits: [] }
  const result = policy(snapshot, before?.result)
  const hits = !before && !initial ? [] : result.hits || []
  const status = !before && !initial ? 'baseline' : hits.length ? 'hit' : 'checked'
  if (!replay) state[id] = { signature, result: result.state }
  return { status, hits }
}

export const fictionalCues = `1
00:00:04,000 --> 00:00:09,000
选手：我们用向量检索定位课件里的相关段落。

2
00:00:10,000 --> 00:00:13,500
评委：检索到相似内容但引用的章节错误时，你们如何判断？

3
00:00:14,200 --> 00:00:19,000
选手：我们会设置阈值，在置信度较低时拒绝回答。

4
00:00:20,000 --> 00:00:25,500
评委：阈值是如何确定的？如果换一门课还有效吗？

5
00:00:26,000 --> 00:00:32,000
选手：我们还没有跨课程验证。

6
00:00:36,000 --> 00:00:41,000
评委：所说的检索时间缩短，是怎样选择对照样本的？`

const normalize = (text) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
function seconds(stamp) {
  const fields = stamp.replace(',', '.').split(':').map(Number)
  if (fields.at(-1) >= 60 || fields.at(-2) >= 60) throw Error('时间码中的分秒应小于 60。')
  return fields.reduce((s, t) => s * 60 + t, 0)
}
export function stamp(n) {
  const time = [Math.floor(n / 3600), Math.floor(n / 60) % 60, Math.floor(n) % 60]
  const ms = Math.round(n * 1000) % 1000
  return time.map((x) => String(x).padStart(2, '0')).join(':') + (ms ? '.' + String(ms).padStart(3, '0') : '')
}
export function parseCues(text, source, demo = false) {
  if (text.length > 1_000_000) throw Error('字幕过长，请分段导入。')
  const clean = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!clean) throw Error('请先导入带时间码的 SRT 或 VTT 字幕。')
  const utterances = []
  const timing = /^((?:\d+:)?\d\d:\d\d(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d\d:\d\d(?:[.,]\d{1,3})?)/
  for (const block of clean.split(/\n[ \t]*\n/)) {
    const lines = block.trim().split('\n')
    const idx = lines.findIndex((line) => timing.test(line.trim()))
    if (idx < 0) continue
    const [, a, b] = lines[idx].trim().match(timing)
    const start = seconds(a),
      end = seconds(b)
    if (end <= start || !Number.isFinite(end)) throw Error('无效的字幕起止时间 ' + a)
    const body = lines
      .slice(idx + 1)
      .join(' ')
      .replace(/<v\s+([^>]+)>/gi, '$1：')
      .replace(/<[^>]+>/g, '')
      .trim()
    if (!body) continue
    const role = body.match(
      /^(评委(?:老师)?\d*|老师|专家|选手|同学|主持人|答辩人|学生|评审|Judge|Student)\s*[:：]\s*/i,
    )
    const line = role ? body.slice(role[0].length).trim() : body
    const prev = utterances.at(-1)
    if (
      prev &&
      !role &&
      start - prev.end <= 1.5 &&
      prev.text.length + line.length < 220 &&
      !/[。！？.!?]$/.test(prev.text)
    ) {
      prev.text += line
      prev.end = end
    } else utterances.push({ start, end, role: role?.[1] || '', text: line })
  }
  if (!utterances.length) throw Error('未读到有效时间轴，请检查字幕格式。')
  const candidates = []
  for (const [i, cue] of utterances.entries()) {
    if (/选手|学生|主持人|答辩人|同学|Student/i.test(cue.role)) continue
    if (!/[?？]|如何|怎么|为什么|能否|请问|是否|多少|哪一|什么依据|请解释|请说明/.test(cue.text)) continue
    const q = cue.text.slice(0, 260)
    const next = utterances[i + 1]
    const previous = utterances[i - 1]
    candidates.push({
      id: JSON.stringify([source, Math.round(cue.start * 1000), normalize(q)]),
      label: source,
      publisher: demo ? '模拟片段' : cue.role ? '字幕标注 · ' + cue.role : '发言人未标注',
      demo,
      stamp: cue.start,
      q,
      tags: q,
      note: previous ? previous.text.slice(-140) : '',
      after: next ? next.text.slice(0, 160) : '',
      hint: '先说明对方问题的前提是否符合本项目，再给出可核验的证据和边界。',
    })
    if (candidates.length > 600) throw Error('候选超过 600 句，请按项目拆分字幕。')
  }
  return candidates
}

// A source may provide repeated or revised timestamps. Match a near-duplicate
// only within the same source; two appearances in different videos are evidence.
export function ingestClips(state, clips, options = {}) {
  return observe(
    state,
    'clips',
    clips.map((c) => [c.label, c.stamp, c.q]),
    (snapshot, prior = []) => {
      const seen = prior.slice()
      const hits = []
      snapshot.forEach(([source, time, q], i) => {
        const key = normalize(q)
        if (seen.some((v) => v[0] === source && v[2] === key && Math.abs(time - v[1]) < 3)) return
        hits.push(clips[i])
        seen.push([source, time, key])
      })
      if (seen.length > 600) throw Error('本次最多保留 600 条候选，请清空后再导入。')
      return { state: seen, hits }
    },
    { initial: true, ...options },
  )
}

const common = new Set([
  '我们',
  '你们',
  '这个',
  '是否',
  '可以',
  '怎么',
  '如何',
  '一个',
  '通过',
  '进行',
  '什么',
  '项目',
  '问题',
  '实现',
  '使用',
  '为了',
  '需要',
  '已经',
  '哪些',
  '提供',
  '第二',
  '如果',
  '没有',
  '怎样',
  '采用',
])
const segmenter =
  typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh', { granularity: 'word' }) : null
function terms(s) {
  if (segmenter)
    return [
      ...new Set(
        Array.from(segmenter.segment(s.toLowerCase()), (x) => x.segment).filter(
          (x) => x.length > 1 && /[a-z\u4e00-\u9fff]/.test(x) && !common.has(x),
        ),
      ),
    ]
  const out = new Set()
  for (const term of s.toLowerCase().match(/[a-z]{2,}|[\u4e00-\u9fff]+/g) || []) {
    if (/^[a-z]/.test(term)) out.add(term)
    else
      for (let i = 0; i < term.length - 1; i++) {
        const k = term.slice(i, i + 2)
        if (!common.has(k)) out.add(k)
      }
  }
  return [...out]
}

// Inverted index over actual source excerpts, weighted toward unusual shared
// words. Click-through discloses which words were matched; no invented similarity.
export function rankSources(rows, parts, focus = '') {
  const index = new Map()
  const lengths = parts.map((part, i) => {
    const list = terms(part.quote)
    for (const word of list) {
      if (!index.has(word)) index.set(word, [])
      index.get(word).push(i)
    }
    return list.length
  })
  const keys = focus
    .toLowerCase()
    .split(/[\s,，、]+/)
    .filter(Boolean)
  return rows
    .map((row) => {
      const scores = new Map()
      const words = terms(row.tags)
      for (const word of words) {
        const positions = index.get(word)
        if (!positions) continue
        const weight = Math.log(1 + parts.length / positions.length)
        for (const i of positions) scores.set(i, (scores.get(i) || 0) + weight)
      }
      let best = -1,
        score = 0
      for (const [i, raw] of scores) {
        const value = raw / Math.sqrt(12 + lengths[i])
        if (value > score) {
          best = i
          score = value
        }
      }
      const ref = parts[best]
      const shared = ref ? words.filter((w) => ref.quote.toLowerCase().includes(w)) : []
      const relevant = keys.length
        ? keys.some((k) => [row.tags, row.q, row.label].join(' ').toLowerCase().includes(k))
        : true
      return { row, ref, score, shared, relevant }
    })
    .filter((x) => x.relevant)
    .sort((a, b) => b.score - a.score)
}
