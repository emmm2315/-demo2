import { retestOutcome, percentages } from './coaching.mjs'
import { makeBank, excerpts, nextQuestion, slideDiscrepancy } from './evidence.mjs'
import { fileBlocks, materialText } from './library.mjs'
import { challenge } from './audit.mjs'

export const scenarios = {
  软件创新大赛: ['技术创新', '系统可靠性', '应用价值'],
  中国国际大学生创新大赛: ['市场需求', '商业模式', '团队执行'],
  挑战杯: ['研究创新', '实证方法', '社会价值'],
  大学生创新创业训练计划: ['研究目标', '可行性', '阶段成果'],
  课程汇报: ['知识应用', '实现过程', '实验结果'],
  毕业答辩: ['研究问题', '方法选择', '研究结论'],
}
export function norm(text) {
  return String(text || '')
    .replace(/\s+/g, '')
    .toLowerCase()
}
export function similar(a, b) {
  const x = norm(a),
    y = norm(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const grams = (s) => new Set(Array.from(s.slice(1), (_, i) => s.slice(i, i + 2)))
  const u = grams(x),
    v = grams(y)
  let same = 0
  u.forEach((t) => {
    if (v.has(t)) same++
  })
  return same / Math.max(1, Math.min(u.size, v.size))
}
export function validQuestion(text) {
  return (
    typeof text === 'string' &&
    text.trim().length >= 4 &&
    text.length <= 300 &&
    /^[^?？]*[?？]\s*$/.test(text) &&
    !/建议你|正确答案|你应该|参考回答|表现很好|回答错误|得分|评分为|请补充说明，因为|您应该|答得很好|回答正确/.test(
      text,
    )
  )
}
export function parseHistory(blocks) {
  const rows = []
  let current, mode, lastMain
  for (const block of blocks) {
    for (const raw of block.text.split(/\r?\n/)) {
      const line = raw.trim()
      if (!line) continue
      const match = line.match(
        /^(?:\d+[.、)）]\s*)?(追问|评委(?:老师)?(?:提问)?|问(?:题)?|Q|答(?:案|辩人|辩者)?|回答|学生|选手|A)\s*(?:\d+)?\s*[:：.、]\s*(.*)$/i,
      )
      if (match && /^(答|回|学生|选手|A)/i.test(match[1])) {
        mode = 'a'
        if (current) current.a = [current.a, match[2]].filter(Boolean).join('\n')
      } else if (match || /[?？]$/.test(line)) {
        const q = match ? match[2] : line
        const follow = match?.[1] === '追问' && lastMain
        current = {
          q,
          a: '',
          tag: follow ? '历史追问' : '历史原题',
          parent: follow ? lastMain.q : '',
          kind: 'history',
          ref: { file: block.file, loc: block.loc, quote: line.slice(0, 240) },
          hint: '历史原题仅供复习，原回答可在准备区核对。',
          follow: '请补充能核验这一说法的具体证据。',
        }
        rows.push(current)
        if (!follow) lastMain = current
        mode = 'q'
      } else if (current) {
        current[mode] = [current[mode], line].filter(Boolean).join('\n')
      }
    }
  }
  return rows.filter((r) => r.q.trim()).slice(0, 100)
}

export function projectSummary(docs) {
  const parts = excerpts(fileBlocks(docs))
  const fields = [
    ['项目目标', /目标|面向|解决|希望|用户|旨在|针对/],
    ['主要方案', /采用|通过|基于|方案|系统|流程|使用/],
    ['创新点', /创新|独创|原创|区别|首次|不同于|改进|提出/],
    ['验证方法', /验证|实验|测量|测试|对照|采样/],
    ['阶段成果', /结果|达到|提升|缩短|成功|完成了|已上线|降低/],
  ]
  return fields.map(([label, re]) => ({
    label,
    ref: parts
      .filter((p) => re.test(p.quote) && p.quote.length > 6)
      .sort((a, b) => Number(/^#/.test(a.quote)) - Number(/^#/.test(b.quote)))[0],
  }))
}

export function timingSuggestion(blocks) {
  const groups = [
    /需求|目标|背景|痛点|问题定义/,
    /演示|展示|交互体验|功能实现/,
    /技术|创新|算法|实现方案/,
    /验证|测试|实测|实验|成果|应用效果/,
    /总结|展望/,
  ]
  const scores = groups.map(() => 0)
  const seen = new Set(),
    proof = []
  const baseline = [15, 28, 25, 24, 8]
  for (const b of blocks) {
    for (const text of b.text.split(/[\n。；;,，]/)) {
      const match = text.match(/([^0-9。]{1,35})\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(分(?!钟|之)|[%％])/)
      if (!match || Number(match[2]) > 100 || !Number(match[2])) continue
      if (match[3] !== '分' && !/占比|权重|占|评分|分值|考核/.test(match[1] + b.file)) continue
      const i = groups.findIndex((re) => re.test(match[1]))
      if (i < 0 || seen.has(norm(match[0]))) continue
      scores[i] += Number(match[2])
      seen.add(norm(match[0]))
      proof.push({ ...b, text: text.trim() })
    }
  }
  if (scores.filter(Boolean).length >= 2) {
    const total = scores.reduce((a, b) => a + b, 0)
    const weights = scores.map((n, i) => Math.max(1, Math.round((60 * n) / total + 0.4 * baseline[i])))
    return {
      weights,
      proof: proof.slice(0, 5),
      reason: '识别到多项评分权重。建议按评分占比和基本汇报结构六四分配时间，请核对下方原文。',
    }
  }
  const clues = blocks.filter((b) => /评分|权重|分值/.test(b.text))
  const weights = [...baseline]
  if (blocks.some((b) => /验证集|对照组|对照实验|样本量|实测/.test(b.text))) {
    weights[1] -= 5
    weights[3] += 5
  }
  return {
    weights,
    proof: [...proof, ...clues].slice(0, 3),
    reason:
      weights[3] > 24
        ? '没有足够的评分权重。材料提到实测或对照，建议为验证过程多留一点时间。'
        : '没有足够的评分权重，先按常用汇报结构分配时间。',
  }
}

export function materialBank(project, docs, ver) {
  const blocks = fileBlocks(docs)
  const base =
    (docs.some((doc) => doc.brief) ? ver.briefPredicted : ver.predicted) || makeBank(excerpts(blocks), scenarios[project.contest] || scenarios.软件创新大赛)
  const text = norm(materialText(docs))
  const same = (r) => !r?.quote || text.includes(norm(r.quote))
  const items = (
    ver.revision && !base.some((x) => x.kind === 'revision') ? [ver.revision, ...base] : base
  ).map((item) => ({
    ...item,
    kind: item.kind || 'predicted',
    origin: '材料预测',
    key: 'topic-' + item.kind,
    version: ver.id,
  }))
  for (const item of project.bank || []) {
    if (item.removed) continue
    const stale = item.version !== ver.id && (item.kind !== 'history' || !same(item.ref))
    items.push({ ...item, stale })
  }
  if (ver.audit)
    items.unshift({ ...ver.audit.item, key: 'audit-' + ver.id, origin: '数据核验', version: ver.id })
  return items.filter((x) => x.q?.trim()).map((item, i) => ({ ...item, id: String(i + 1) }))
}
export function questionGroups(items) {
  const groups = []
  for (const item of items) {
    const g = groups.find((g) => g[0].kind === item.kind && similar(g[0].q, item.q) > 0.72)
    if (g) g.push(item)
    else groups.push([item])
  }
  return groups
}
// Keep the live verdict immutable. A later, cited analyst objection reopens
// the issue for review but cannot silently mark a missing experiment resolved.
export function analystConcern(s, t) {
  return s.analysis?.findings?.find((f) => f.segment === t.id && f.type !== 'resolved' &&
    f.quote?.length >= 5 && t.text?.includes(f.quote) &&
    !['误判', '已解释'].includes(s.issueFlags?.[t.id + ':' + f.type]))
}
function finalStatus(s, t) {
  const objection = analystConcern(s, t)
  if (t.judgment?.status === 'project') return 'project'
  if (objection && t.judgment?.status === 'resolved') return 'uncertain'
  return objection?.type || t.judgment?.status
}

export function questionState(q, sessions, version) {
  if (q.stale) return '待复核'
  if (q.reviewState && q.reviewVersion === version) return q.reviewState
  for (const s of sessions) {
    if (!s.confirmed) continue
    const a = s.segments.filter((t) => t.kind === 'qa' && !t.unanswered && t.item?.key === q.key)
    if (!a.length) continue
    if (s.version !== version) return '待复核'
    if (s.target?.retest) {
      const outcome = retestOutcome(s, sessions.find((x) => x.id === s.target.sid))
      return outcome.passed ? '已掌握' : outcome.label === '待补材料' ? '待补材料' : '待复核'
    }
    const last = a.at(-1)
    if (s.flags?.[last.id]) return s.flags[last.id] === '误判' ? '待复核' : s.flags[last.id]
    const status = finalStatus(s, last)
    if (status === 'uncertain' && analystConcern(s, last)) return '待复核'
    return status === 'resolved'
      ? '已解释'
      : status === 'project'
        ? '待补材料'
        : '待补充'
  }
  return '未练习'
}

const admit = /不会|不清楚|不知道|不确定|没想好|没做过|还没做|没有数据|先跳过|暂时无法|不太明白|略过/
const limitation =
  /不能.{0,8}(?:比较|证明|说|得出)|无法.{0,5}(?:比较|证明|得出)|不可(?:比|以)|不具备可比|不应.{0,8}比较|只能说明|仅能说明|不足以|不宜|不代表|只能反映|只代表/
const different = /不同|不一样|不一致|两种|不相同/
const goalCheck = /口径|对照|数据集|实验|样本|基线|比较|准确率|提升|可比|测试集/
const kinds = { project: '材料待补', delivery: '表达待改', resolved: '已解释', uncertain: '待核对' }
export const statusTitle = (status) => kinds[status] || '待核对'
export function makeComparison(s, bank, deck) {
  const spoken = s.segments.filter((c) => c.kind === 'talk' && c.text)
  for (const talk of spoken) {
    const row = talk.text.match(
      /[^。！？\n]{0,36}?(\d+(?:\.\d+)?)\s*[%％][^。！？\n]{0,37}?(\d+(?:\.\d+)?)\s*[%％]/,
    )
    if (!row || Number(row[1]) === Number(row[2])) continue
    if (/[%％]\s*(?:到|至|[-~～—])\s*\d/.test(row[0]) && !/从|由|升|降/.test(row[0])) continue
    // Do not infer a comparison from separate metrics or a qualified
    // remark that already warns against comparing the two data sets.
    const labels = new Set(
      row[0].match(/召回率|准确率|误报率|误差率|成功率|正确率|转化率|精确率|命中率/g) || [],
    )
    if (labels.size > 1 || limitation.test(talk.text.slice(row.index, row.index + row[0].length + 65)))
      continue
    const matched =
      bank.find((b) => b.ref?.quote?.includes(row[2] + '%')) || bank.find((b) => b.kind === 'metric')
    return {
      id: 'live',
      kind: 'comparability',
      origin: '现场提问',
      key: 'compare-spoken',
      tag: '数据可比性',
      q: `你提到的 ${row[1]}% 是在什么条件下测出来的？`,
      ref: { quote: row[0], loc: `汇报 · 第 ${talk.page + 1} 页`, file: '本场汇报' },
      other: matched?.ref || null,
      hint: '交代两组数据的来源、测试对象和是否适合直接比较。',
      follow: '两次测量使用了相同的对象和方法吗？',
      talkId: talk.id,
    }
  }
  for (const talk of spoken) {
    const mismatch = slideDiscrepancy(talk, deck)
    if (mismatch) return mismatch
  }
  const counts = spoken.flatMap((t) =>
    Array.from(
      t.text.matchAll(
        /(\d+)\s*(?:人(?!民币)|(?:名|位|个|家)\s*(?:注册|活跃|试用|受访|付费)?(?:用户|人|客户|学生|参与者|教师|受试者|志愿者))/g,
      ),
      (m) => ({
        t,
        value: m[1],
      }),
    ),
  )
  const a = counts[0],
    b = a && counts.find((x) => x.value !== a.value)
  if (b && /用户|注册|试用|客户|活跃|参与者/.test(spoken.map((c) => c.text).join(' '))) {
    return {
      id: 'live',
      kind: 'population',
      origin: '现场提问',
      key: 'compare-population',
      tag: '统计范围',
      q: `汇报中提到 ${a.value} 和 ${b.value}，这两个数字分别统计了哪些人？`,
      ref: { quote: a.t.text.slice(0, 180), file: '本场汇报', loc: '第 ' + (a.t.page + 1) + ' 页' },
      other: { quote: b.t.text.slice(0, 180), file: '本场汇报', loc: '第 ' + (b.t.page + 1) + ' 页' },
      follow: '能说明两组统计的时间范围吗？',
      hint: '分别核对注册人数、试用人数和活跃人数。',
      talkId: a.t.id,
    }
  }
  return null
}
export function evaluateAnswer(t, previous = []) {
  const words = (t.text || '').trim()
  const history = previous
    .filter((x) => x.main === t.main && x.kind === 'qa')
    .map((x) => x.text)
    .join(' ')
  const scope = history + ' ' + words
  const isData = t.item.kind === 'comparability' || goalCheck.test(t.q + scope)
  const output = (status, reason, action, ask = '', stop = false) => ({ status, reason, action, ask, stop })
  if (!words || t.skipped || admit.test(words))
    return output(
      'uncertain',
      words ? '回答中明确表示尚未解决。' : '没有可辨认的回答，不能判断是否掌握。',
      '核对录音或记录后，准备一条能复查的证据。',
      '',
      true,
    )
  if (isData && /(?:尚未|还没|没有|未曾|并未|暂未|未)(?:进行过?|做过?|经过|实际|完成|独立|正式|做)?(?:验证|测试|实测|复测|测过)/.test(words)) {
    return output('project', '回答中说明数据尚未验证。', '标明预期值，补充可复查的测试记录后再作为实测结果引用。', '', true)
  }
  if (isData && limitation.test(words)) {
    return output(
      'project',
      '已经说明可比性的限制，材料里仍需核对是否有同条件对照。',
      '保留表述的限定条件，另行核对或补做同条件对照实验。',
      '',
      true,
    )
  }
  if (
    /注册|活跃|试用|月活|日活/.test(scope) &&
    /注册/.test(scope) &&
    /活跃|试用|日活|月活/.test(scope) &&
    /是|指|其中|分别|代表/.test(words)
  ) {
    return output('resolved', '回答区分了注册与实际使用的统计范围。', '复述时继续标清范围和日期。', '', true)
  }
  if (
    previous.some(
      (x) =>
        x.kind === 'qa' &&
        x.main === t.main &&
        similar(x.text, words) > 0.87 &&
        Math.abs(x.text.length - words.length) < 12,
    )
  ) {
    return output(
      'delivery',
      '本轮重复先前结论，尚未补足新依据。',
      '把追问拆成一个可以回答的事实。',
      '',
      true,
    )
  }
  if (isData && different.test(scope) && /数据|任务|实验|样本|条件|测试|一致|相同|比较|一样/.test(scope)) {
    return output(
      'project',
      '两组结果的样本或条件不同，还需要限定结论。',
      '把测试表现和对比改善分开描述。',
      '按这两组现有结果，你们能够支持什么结论？',
    )
  }
  if (isData && /论文|文献|他人|别的团队|引用|外部/.test(words)) {
    return output(
      'uncertain',
      '已说明一组数据来自外部，尚需核实比较条件。',
      '先核对样本、任务和测试环境。',
      '两次实验使用的是同一组测试数据吗？',
    )
  }
  if (/阈值|相似度|置信度/.test(words) && !/验证集|对照|不同阈值|消融/.test(words)) {
    return output(
      'delivery',
      '给出了判断阈值，但未交代它的选取依据。',
      '用对照实验解释取值。',
      '这个阈值是如何确定的？',
    )
  }
  if (
    words.length > 10 &&
    /实测|样本|对照|记录|日志|复测|验证|举例|例如|相同|同一|比较/.test(words) &&
    /[0-9]|因为|具体|例如|同一|相同|对比|其中|分别|为了|结果/.test(words)
  ) {
    return output(
      'resolved',
      '已交代具体依据或可核验示例，建议对照原始记录确认。',
      '保留相关来源供核对。',
      '',
      true,
    )
  }
  if (words.length > 26 && /通过|采用|首先|为了|因此|我们将|先.{2,}再/.test(words)) {
    return output('resolved', '已给出具体方法或步骤。', '结合现场演示复核方法的有效性。', '', true)
  }
  return output(
    'delivery',
    '这条回答还缺少可核对的细节。',
    t.item.hint || '给一个具体例子。',
    t.item.follow || '可以举一个可以复核的例子吗？',
  )
}
function freshMain(bank, s, log) {
  const intro = log
    .filter((t) => t.kind === 'talk')
    .map((t) => t.text)
    .join(' ')
  const unused = bank.filter(
    (item) =>
      !item.stale &&
      !log.some(
        (t) =>
          t.item?.key === item.key ||
          (t.kind === 'qa' && similar(t.q, item.q) > 0.87 && Math.abs(t.q.length - item.q.length) < 12),
      ),
  )
  const ranked = unused.map((q, i) => ({
    q,
    score:
      (['comparability', 'population'].includes(q.kind) ? 200 : 0) +
      (['compare', 'revision'].includes(q.kind) ? 30 : 0) +
      (q.key === s.first ? 500 : 0) +
      (s.weak?.includes(q.key) ? 14 : 0) +
      (q.kind === 'metric' ? 10 : 0) +
      similar(q.ref?.quote, intro) * 8 -
      i * 0.2 -
      (s.covered?.includes(q.key) ? 35 : 0),
  }))
  return ranked.sort((a, b) => b.score - a.score)[0]?.q
}
export function proposeQuestion(bank, s, now) {
  const log = s.segments
  const qa = log.filter((x) => x.kind === 'qa')
  const prev = qa.at(-1)
  const direct = s.target?.mode === 'answer'
  if (s.qaAt != null && now - s.qaAt >= s.settings.ask * 60000) return null
  if (!prev && direct) {
    return { item: s.target.item, q: s.target.question, reason: '针对上次未解决的考察点重新核实。' }
  }
  if (prev && !prev.judgment?.stop && prev.depth < 2) {
    let q = prev.judgment?.ask
    if (prev.item.kind === 'audit' && s.audit) {
      const p = challenge(s.audit, prev.text, new Set(qa.map((t) => t.probe)))
      const question =
        p &&
        {
          number: `你提到的 ${p.anchor} 是根据哪一组数据计算的？`,
          influence: '如果移去影响最大的那对记录，结论会有什么变化？',
          weight: '每个样本在你刚才的计算中占多大权重？',
          sensitivity: '至少需要改变多少对记录，才能改变你们的结论？',
        }[p.key]
      if (question && !qa.some((t) => t.q === question))
        return { item: prev.item, q: question, probe: p.key, parent: prev.id, reason: prev.judgment.reason }
    }
    if (!q || qa.some((t) => t.q === q)) {
      const aliases = qa.filter((x) => x.main === prev.main)
      const earlier = aliases.map((t) => ({ question: { key: t.probe || 'open' } }))
      const next = nextQuestion({ row: prev.item, q: prev.q }, prev.text, earlier, '综合评委')
      q = next.q
      if (validQuestion(q) && !qa.some((t) => t.q === q))
        return { item: prev.item, q, probe: next.key, parent: prev.id, reason: prev.judgment.reason }
    }
    if (validQuestion(q) && !qa.some((t) => t.q === q))
      return { item: prev.item, q, parent: prev.id, reason: prev.judgment.reason }
  }
  if (direct) return null
  const item = freshMain(bank, s, log)
  return item
    ? {
        item,
        q: item.q,
        reason: ['comparability', 'population'].includes(item.kind)
          ? '现场出现了两组需要核对的数据。'
          : '核对尚未覆盖的项目主张。',
      }
    : null
}
export function acceptJudge(result, plan, bank, s) {
  const qa = s.segments.filter((t) => t.kind === 'qa'),
    prev = qa.at(-1)
  if (!plan || !result) return plan
  if (!prev && s.target?.mode === 'answer') return plan
  if (result.action === 'finish') return plan
  if (typeof result.gap !== 'string' || result.gap.length > 320) return plan
  if (!validQuestion(result.q) || qa.some((t) => norm(t.q) === norm(result.q))) return plan
  const match = bank.find((x) => x.id === result.source && !x.stale)
  if (
    result.action === 'new' &&
    match &&
    !qa.some((t) => t.item.key === match.key) &&
    s.target?.mode !== 'answer'
  ) {
    if (plan.parent) return plan
    if (prev?.item.kind === 'comparability' && !prev.judgment?.stop && prev.depth < 2) return plan
    if (s.first && !prev && match.key !== plan.item.key) return plan
    if (['comparability', 'population'].includes(plan.item.kind) && !prev) {
      if (match.key !== plan.item.key) return plan
      const figures = new Set(percentages(result.q))
      if (percentages(plan.q).some((v) => !figures.has(v))) return plan
    }
    return { item: match, q: result.q, reason: result.gap, generated: true }
  }
  if (
    result.action === 'follow' &&
    prev &&
    result.source === prev.item.id &&
    !prev.judgment?.stop &&
    prev.depth < 2 &&
    result.anchor?.length >= 2 &&
    norm(prev.text).includes(norm(result.anchor))
  ) {
    return { item: prev.item, parent: prev.id, q: result.q, reason: result.gap, generated: true }
  }
  return plan
}

export function segmentText(s, id) {
  return s.cues
    .filter((x) => x.segment === id)
    .map((x) => x.text)
    .join(' ')
    .trim()
}
export function pageAt(s, ms) {
  return s.pages.filter((x) => x.at <= ms).at(-1)?.page ?? s.pages[0]?.page ?? 0
}
export function speakerAt(s, ms) {
  return s.speakers.filter((x) => x.at <= ms).at(-1)?.who || '成员未确认'
}
const validConfidence = (value) => Number.isFinite(value) && value >= 0 && value <= 1
export function alignTranscript(s, parts, lines, from) {
  if (!parts.length) return []
  const end = Math.max(...parts.map((x) => x.to ?? x.from))
  const out = []
  for (const line of lines || []) {
    let last = null
    let confidenceTotal = 0
    let confidenceWeight = 0
    const lineConfidence = validConfidence(line.conf) ? line.conf : null
    const pieces = line.pieces?.length ? line.pieces : [line]
    for (const piece of pieces) {
      const rawAt = Math.round(piece.at * 1000 + from)
      const at = Math.min(end, Math.max(0, rawAt))
      const to = Math.min(end, Math.max(at, Math.round((piece.end ?? piece.at) * 1000 + from)))
      const mid = (at + to) / 2
      const c = parts.findLast((x) => x.from <= mid) || parts[0]
      const who = speakerAt(s, mid)
      const startAt = Math.min(end, Math.max(at, c.from))
      const stopAt = Math.max(startAt, Math.min(c.to, to))
      if (!last || last.segment !== c.id || last.who !== who) {
        last = { segment: c.id, who, at: startAt, to: stopAt, source: 'asr', text: '', raw: '' }
        confidenceTotal = 0
        confidenceWeight = 0
        out.push(last)
      }
      last.text += piece.text
      last.raw += piece.raw ?? piece.text
      last.to = Math.max(last.to, stopAt)
      const confidence = validConfidence(piece.conf) ? piece.conf : lineConfidence
      const weight = (piece.text || '').replace(/\s/g, '').length
      if (confidence != null && weight) {
        confidenceTotal += confidence * weight
        confidenceWeight += weight
        last.conf = Math.round((confidenceTotal / confidenceWeight) * 1000) / 1000
      }
    }
  }
  return out.filter((c) => c.text.trim()).map((c) => ({ ...c, text: c.text.trim(), raw: c.raw.trim() }))
}
export function stats(s) {
  const chunks = s.segments
  const talk = chunks.filter((c) => c.kind === 'talk')
  const total = talk.reduce((n, x) => n + x.to - x.from, 0)
  const spokenCues = s.settings?.mode === 'text' ? [] : s.cues.filter((c) => c.source !== 'typed' && (c.source === 'asr' || c.raw))
  const bySegment = new Map()
  const voice = s.voice.reduce((n, x) => n + Math.max(0, x.to - x.from), 0)
  const fillers = []
  const pauses = []
  for (const c of spokenCues) {
    const line = c.text || ''
    bySegment.set(c.segment, (bySegment.get(c.segment) || '') + ' ' + line)
    for (const m of line.matchAll(/嗯+|呃+|那个[，, ]|就是说(?=[，, ]|$)|啊[，, ]/g)) {
      fillers.push({ at: c.at, word: m[0], quote: line.slice(0, 160), id: c.segment })
    }
  }
  const text = [...bySegment.values()].join(' ')
  // Count pauses across slide boundaries once. Do not count the judge's
  // speech, replay or online processing time as a pause made by a speaker.
  for (let i = 1; i < s.voice.length; i++) {
    const a = s.voice[i - 1].to,
      b = s.voice[i].from
    if (b - a < 1500) continue
    const c = chunks.find((x) => x.from <= a && x.to >= a)
    if (
      !c ||
      (c.kind === 'qa' && (b > c.to || s.replays?.some((x) => x >= a && x < b))) ||
      (c.kind === 'talk' && b > (s.talkEnd ?? talk.at(-1)?.to))
    )
      continue
    const transition = s.speakers.some((x) => x.at >= a - 300 && x.at <= b + 300)
    const page = s.pages.some((x) => x.at >= a - 300 && x.at <= b + 300)
    const demo = s.demos?.some((x) => x.from < b && (x.to ?? s.duration) > a)
    const label = transition ? '成员交接' : demo ? '演示操作' : page ? '翻页' : '发言间隔'
    pauses.push({ at: a, to: b, id: c.id, label })
  }
  const words = (text.match(/[\u3400-\u9fff]|[A-Za-z0-9]+/g) || []).length
  const hasVoice =
    voice > 1300 &&
    words > 0 &&
    !s.partial &&
    !s.asrIncomplete
  let clarityTotal = 0
  let clarityWeight = 0
  for (const c of s.cues) {
    const chars = (c.text || '').replace(/\s/g, '').length
    if (validConfidence(c.conf) && chars) {
      clarityTotal += c.conf * chars
      clarityWeight += chars
    }
  }
  const clarity = clarityWeight ? Math.round((clarityTotal / clarityWeight) * 100) : null
  const unclearCues = s.cues
    .filter((c) => validConfidence(c.conf) && c.conf < 0.65 && (c.text || '').replace(/\s/g, '').length >= 3)
    .sort((a, b) => a.conf - b.conf)
    .slice(0, 10)
    .map((c) => ({ at: c.at, id: c.segment, conf: Math.round(c.conf * 100), quote: c.text.slice(0, 120) }))
  const segmentSpeeds = []
  for (const c of hasVoice ? chunks : []) {
    const chars = (bySegment.get(c.id)?.match(/[\u3400-\u9fff]|[A-Za-z0-9]+/g) || []).length
    const duration = c.to - c.from
    if (!chars || duration < 3000 || chars < 6) continue
    const sampledMs = s.voice.reduce((ms, v) => {
      if (!Number.isFinite(v.from) || !Number.isFinite(v.to)) return ms
      return ms + Math.max(0, Math.min(c.to, v.to) - Math.max(c.from, v.from))
    }, 0)
    if (sampledMs < 1300) continue
    const speed = Math.round((chars * 60000) / sampledMs)
    const pace = speed > 240 ? 'fast' : speed < 110 ? 'slow' : 'steady'
    segmentSpeeds.push({ id: c.id, at: c.from, title: c.title, speed, pace })
  }
  const paceAlerts = segmentSpeeds.filter((c) => c.pace !== 'steady')
  const pageTime = talk.map((c) => ({
    id: c.id,
    title: c.title,
    seconds: (c.to - c.from) / 1000,
    pct: Math.round((100 * (c.to - c.from)) / Math.max(1, total)),
  }))
  const handoffs = s.speakers.slice(1).map((x) => {
    const prev = s.voice.filter((v) => v.to <= x.at).at(-1)
    const next = s.voice.find((v) => v.from >= x.at)
    return {
      at: x.at,
      who: x.who,
      ms: prev && next && next.from - prev.to < 30000 ? Math.max(0, next.from - prev.to) : null,
    }
  })
  const repeats = []
  if (s.settings?.people > 1) {
    for (let i = 1; i < s.cues.length; i++) {
      const cur = s.cues[i]
      if (norm(cur.text).length < 10 || cur.who === '成员未确认') continue
      const match = s.cues
        .slice(Math.max(0, i - 8), i)
        .find(
          (p) =>
            p.who !== '成员未确认' &&
            p.who !== cur.who &&
            norm(p.text).length >= 10 &&
            cur.at - p.at <= 90000 &&
            similar(p.text, cur.text) > 0.76,
        )
      if (match) repeats.push({ at: cur.at, then: match.at, text: cur.text })
    }
  }
  return {
    total,
    voice,
    words,
    repeats,
    speed: hasVoice ? Math.round((words * 60000) / voice) : null,
    clarity,
    unclearCues,
    segmentSpeeds,
    paceAlerts,
    fillerRate: hasVoice ? ((fillers.length * 60000) / voice).toFixed(1) : null,
    fillers,
    pauses,
    pageTime,
    handoffs,
  }
}
export function findings(s, docs) {
  const result = [],
    talk = s.segments.filter((c) => c.kind === 'talk')
  const all = s.segments.filter((c) => c.kind === 'qa' && !c.unanswered)
  const metrics = stats(s)
  const push = (id, type, title, impact, action, extra = {}) => {
    const c = s.segments.find((x) => x.id === id)
    if (!c) return
    result.push({ id, type, title, impact, action, at: c.answerAt ?? c.from, quote: c.text || '', ...extra })
  }
  for (const part of talk) {
    const mismatch = slideDiscrepancy(part, docs[0])
    if (!mismatch) continue
    const last = all.filter((x) => x.item?.key === mismatch.key && x.item.talkId === part.id).at(-1)
    if (last?.judgment?.status !== 'resolved') {
      push(part.id, 'uncertain', '汇报与本页材料的数值不同', mismatch.q, mismatch.hint, { ref: mismatch.ref })
      break
    }
  }
  for (const group of new Set(all.map((x) => x.main))) {
    const chain = all.filter((t) => t.main === group)
    const c = chain.at(-1)
    const judge = c.judgment || evaluateAnswer(c, chain.slice(0, -1))
    let related = talk.find((x) => x.id === c.item.talkId)
    if (!related) related = talk.find((x) => x.text && similar(x.text, c.item.ref?.quote) > 0.28)
    if (judge.status !== 'resolved')
      push(
        c.id,
        judge.status,
        judge.status === 'project'
          ? (judge.reason?.includes('尚未验证') ? '数据尚未验证，需补充实测记录' : '已说明限制，仍需核对实验依据')
          : c.skipped
            ? '本题尚未完成'
            : '核对「' + c.item.tag + '」的回答',
        judge.reason,
        judge.action,
        { related: related?.id },
      )
  }
  const sentences = excerpts(fileBlocks(docs))
  const spoken = norm(talk.map((x) => x.text).join(' '))
  if (talk.length && spoken.length >= 10) {
    const focus = sentences.filter(
      (x) => x.quote.length > 10 && /对照|创新|验证|测试|结果|%|％/.test(x.quote),
    )
    const gap = focus.find((x) => similar(x.quote, spoken) < 0.15)
    if (gap) {
      const chapter = talk.find((t) => t.page === fileBlocks(docs)[gap.blockIndex]?.page) || talk[0]
      push(
        chapter.id,
        'uncertain',
        '核对是否漏讲材料要点',
        '转写与这条材料的用词重合很少，可能有改述或转录误差。',
        '回听后决定是否补充这一步。',
        { ref: gap },
      )
    }
  }
  if (metrics.total > s.settings.talk * 60000)
    push(
      talk.at(-1)?.id,
      'delivery',
      '陈述超过预定时长',
      '超时会占用交流时间。',
      '重讲这一节，只保留结论、关键方法和一项证据。',
    )
  const pause = metrics.pauses
    .filter((x) => x.label === '发言间隔')
    .sort((a, b) => b.to - b.at - (a.to - a.at))[0]
  if (pause && !s.partial)
    push(
      pause.id,
      'uncertain',
      '回听一处较长的发言间隔',
      '连续静音可能是思考、操作或换人，不能据此判断忘词。',
      '确认是否需要加过渡语。',
      { at: pause.at },
    )
  if (metrics.fillers.length >= 2)
    push(
      metrics.fillers[0].id,
      'delivery',
      '回听重复口头语',
      '同类语气词反复出现，需结合语境核实。',
      '尝试用短停顿替代不必要的填充词。',
      { at: metrics.fillers[0].at },
    )
  const unknown = s.segments.find((t) => !t.text && !t.skipped && !t.unanswered && t.to - t.from >= 1800)
  if (unknown)
    push(
      unknown.id,
      'uncertain',
      '这段缺少可核对的转写',
      '未识别到内容，已跳过对应的内容评价。',
      '回放后补充或纠正转写。',
    )
  return result.slice(0, 3)
}
export function sectionResults(s, docs) {
  const generated = s.analysis?.findings || []
  const verified = generated
    .filter((f) => {
      const c = s.segments.find((t) => t.id === f.segment)
      return (
        c &&
        f.quote?.length >= 5 &&
        norm(c.text).includes(norm(f.quote)) &&
        f.type !== 'resolved'
      )
    })
    .map((f) => ({
      ...f,
      id: f.segment,
      ...(s.segments.find((t) => t.id === f.segment)?.judgment?.status === 'resolved'
        ? { type: 'uncertain', title: '端云意见待复核 · ' + f.title } : {}),
      at:
        s.segments.find((c) => c.id === f.segment).answerAt ??
        s.segments.find((c) => c.id === f.segment).from,
    }))
  const local = findings(s, docs)
  const selected = []
  for (const f of [...local.filter((x) => x.type === 'project'), ...verified, ...local]) {
    if (!selected.some((x) => x.id === f.id && x.type === f.type)) selected.push(f)
  }
  return selected.slice(0, 3)
}
export function queueFor(sessions, version, docs) {
  const seen = new Set(),
    issues = []
  const now = norm(materialText(docs))
  const ordered = [...sessions].sort((a, b) => b.created - a.created)
  for (const s of ordered) {
    if (!s.confirmed) continue
    for (const t of s.segments.slice().reverse()) {
      if (t.kind !== 'qa' || t.unanswered) continue
      const key = t.item.key
      if (seen.has(key)) continue
      seen.add(key)
      const changed = s.version !== version
      const outcome = s.target?.retest ? retestOutcome(s, sessions.find((x) => x.id === s.target.sid)) : null
      const status = finalStatus(s, t)
      if (!outcome && ['误判', '已解释'].includes(s.flags?.[t.id])) continue
      if (outcome ? outcome.passed && !changed : status === 'resolved' && !s.flags?.[t.id]) continue
      const obsolete = changed && !now.includes(norm(t.item.ref?.quote))
      issues.push({
        s,
        t,
        status: obsolete ? '材料已更新 · 待复核' : changed ? '新版本待复核' :
          outcome?.label || s.flags?.[t.id] || statusTitle(status),
        outcome,
        changed,
        count: sessions.filter(
          (x) =>
            x.confirmed && x.segments.some((c) => c.item?.key === key && !c.unanswered),
        ).length,
      })
    }
  }
  return issues.sort((a, b) => Number(a.changed) - Number(b.changed) || b.count - a.count)
}
export function projectProgress(sessions, bank = [], version) {
  const confirmed = (sessions || []).filter((s) => s.confirmed).sort((a, b) => a.created - b.created)
  const pendingMaterialTrend = []
  const timingTrend = []
  const speechTrend = []
  confirmed.forEach((s, i) => {
    const m = stats(s)
    const label = '第' + (i + 1) + '场'
    pendingMaterialTrend.push({
      label,
      count: s.segments.filter((c) => c.kind === 'qa' && finalStatus(s, c) === 'project').length,
    })
    if (!s.partial && (!s.target || s.target.mode === 'full') && s.segments.some((c) => c.kind === 'talk')) {
      const actualSec = Math.round(m.total / 1000)
      const targetSec = (s.settings?.talk || 5) * 60
      timingTrend.push({ label, actualSec, targetSec, deltaSec: actualSec - targetSec })
    }
    speechTrend.push({
      label,
      speed: m.speed,
      fillerRate: m.fillerRate ? Number(m.fillerRate) : null,
      clarity: m.clarity,
    })
  })
  const activeBank = (bank || []).filter((q) => !q.removed)
  const newestFirst = [...confirmed].reverse()
  const states = activeBank.map((q) => questionState(q, newestFirst, version))
  const total = states.length
  const resolved = states.filter((state) => state === '已解释' || state === '已掌握').length
  const unpracticed = states.filter((state) => state === '未练习').length
  const pending = total - resolved - unpracticed
  return {
    completedCount: confirmed.length,
    pendingMaterialTrend,
    timingTrend,
    speechTrend,
    bankCoverage: {
      total,
      resolved,
      pending,
      unpracticed,
      pct: total ? Math.round((resolved / total) * 100) : 0,
    },
  }
}
