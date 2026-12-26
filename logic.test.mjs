import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseHistory,
  makeComparison,
  findings,
  proposeQuestion,
  evaluateAnswer,
  acceptJudge,
  pageAt,
  queueFor,
  stats,
  materialBank,
  timingSuggestion,
  alignTranscript,
} from './logic.mjs'
import { buildVersion, importVersions } from './library.mjs'

const item = {
  kind: 'metric',
  key: 'test',
  q: '如何核实这项改进？',
  id: '1',
  hint: '核对数据',
  follow: '如何测量？',
}
const next = { ...item, key: 'another', kind: 'boundary', q: '容易失败的环节是什么？', id: '2' }
const response = (text, depth = 0, ref = item) => ({
  kind: 'qa',
  text,
  main: 'm',
  id: 'q' + depth,
  depth,
  item: ref,
  q: ref.q,
})
const session = (segments) => ({ segments, settings: { ask: 1 }, qaAt: 0, confirmed: true, version: 'A' })
test('a single ASR sentence crossing a page turn and speaker handoff stays aligned', () => {
  const s = {
    speakers: [
      { at: 0, who: 'A' },
      { at: 3850, who: 'B' },
    ],
  }
  const parts = [
    { id: 'one', from: 0, to: 2300 },
    { id: 'two', from: 2300, to: 5800 },
  ]
  const rows = alignTranscript(
    s,
    parts,
    [
      {
        pieces: [
          { at: 0.405, end: 1.6, text: '项目' },
          { at: 1.9, end: 2.7, text: '方法' },
          { at: 3.64, end: 4.65, text: '结果' },
        ],
      },
    ],
    500,
  )
  assert.deepEqual(
    rows.map((c) => [c.text, c.segment, c.who, c.at]),
    [
      ['项目', 'one', 'A', 905],
      ['方法', 'two', 'A', 2400],
      ['结果', 'two', 'B', 4140],
    ],
  )
})
test('timing suggestion distinguishes scoring weights from performance numbers', () => {
  const { weights, proof } = timingSuggestion([
    { text: '技术创新 40分，功能演示 20分，总结 5分。实测准确率 93%。' },
  ])
  assert.equal(proof.length, 3)
  assert.ok(weights[2] > weights[1])
  assert.equal(timingSuggestion([{ text: '测试准确率为 92%，演示运行了 14分钟。' }]).proof.length, 0)
})

test('incomparable data prompts at most two linked follow-ups', () => {
  const talk = { id: 't1', kind: 'talk', text: '性能改善从 57% 提高到 79%', page: 2 }
  const s = session([talk])
  const ref = makeComparison(s, [item])
  const bank = [ref, next]
  assert.equal(proposeQuestion(bank, s, 100).item.key, 'compare-spoken')
  for (const [i, value] of [
    '57% 来自论文，我们自己测的是 79%。',
    '数据集不一样，但任务相同。',
    '只能说明自己测试的情况，不能比较。',
  ].entries()) {
    const a = response(value, i, ref)
    a.judgment = evaluateAnswer(a, s.segments)
    s.segments.push(a)
    const chosen = proposeQuestion(bank, s, 5000)
    if (i === 0) assert.match(chosen.q, /同一组/)
    if (i === 1) assert.match(chosen.q, /支持什么结论/)
    if (i === 2) {
      assert.equal(chosen.item.id, '2')
      assert.equal(a.judgment.status, 'project')
    }
  }
  assert.equal(
    acceptJudge(
      { action: 'follow', q: '请继续说说原因？', anchor: '测试' },
      proposeQuestion(bank, s, 5500),
      bank,
      s,
    ).item.id,
    '2',
  )
  assert.equal(proposeQuestion(bank, s, 60000), null)
})
test('sufficient answer and explicit uncertainty advance to another topic', () => {
  for (const statement of ['我们将同一组 100 个样本用于两次测试。', '不知道。']) {
    const row = response(statement)
    row.judgment = evaluateAnswer(row)
    assert.ok(row.judgment.stop)
    const s = session([row])
    const plan = proposeQuestion([item, next], s, 1500)
    assert.equal(plan.item.id, '2')
    assert.equal(
      acceptJudge({ action: 'follow', q: '你应该补充数据。', anchor: '同一' }, plan, [item, next], s),
      plan,
    )
  }
})
test('manual interview imports retain an unanswered item and child relation', () => {
  const q = parseHistory([
    {
      file: 'original',
      loc: '第 2 段',
      text: '评委：你们如何采样？\n答：分组测试。\n追问：是否重复？\n问：如何避免偏差？',
    },
  ])
  assert.equal(q.length, 3)
  assert.equal(q[1].parent, q[0].q)
  assert.equal(q[2].a, '')
  assert.equal(q[1].ref.file, 'original')
})
test('user population counts receive clarification, not automatic errors', () => {
  const s = session([
    { id: 'a', kind: 'talk', text: '我们有500名用户', page: 0 },
    { id: 'b', kind: 'talk', text: '目前50人试用', page: 1 },
  ])
  const q = makeComparison(s, [item])
  assert.equal(q.kind, 'population')
  const answer = response('500人是注册用户，其中50人参加试用。', 0, q)
  answer.judgment = evaluateAnswer(answer)
  s.segments.push(answer)
  assert.equal(answer.judgment.status, 'resolved')
  assert.equal(queueFor([s], 'A', []).length, 0)
})
test('an explicit first question wins, unrelated counts and already qualified comparisons do not trigger probes', () => {
  const s = session([
    { kind: 'talk', text: '有3个模块，供120名用户试用。准确率是90%，召回率为85%。', page: 0 },
  ])
  assert.equal(makeComparison(s, []), null)
  s.segments[0].text = '旧方法只有65%，我们的结果是89%，数据集不同不能直接比较。'
  assert.equal(makeComparison(s, []), null)
  s.segments[0].text = '准确率从65%提升到89%。'
  s.first = next.key
  assert.equal(proposeQuestion([makeComparison(s, []), next], s, 1000).item.key, next.key)
})
test('old references remain frozen; new material triggers recheck', () => {
  const old = { name: 'deck.pptx', id: 'D1', ext: 'pptx', pages: [{ text: '项目已测试' }] }
  const fresh = { ...old, id: 'D2', pages: [{ text: '项目说明更新' }] }
  const p = { versions: [], contest: '课程汇报' }
  p.versions.push(buildVersion(p, [], [old]))
  const v = buildVersion(p, [old], [fresh])
  assert.deepEqual(v.files, ['D2'])
  assert.deepEqual(p.versions[0].files, ['D1'])
  assert.equal(materialBank(p, [fresh], v)[0].version, v.id)
  assert.match(queueFor([session([response('尚未验证')])], v.id, [fresh])[0].status, /待复核/)
})
test('several decks in one import remain separately selectable with shared notes', () => {
  const a = {
      name: 'a.pptx',
      id: 'A',
      ext: 'pptx',
      pages: [{ text: '实测准确率达到 72%', loc: '幻灯片 3' }],
    },
    b = { name: 'b.pptx', id: 'B', ext: 'pptx', pages: [{ text: '实测准确率达到 82%', loc: '幻灯片 5' }] }
  const notes = { name: 'notes.docx', id: 'N', ext: 'docx' }
  const p = { versions: [] }
  const versions = importVersions(p, [], [a, notes, b])
  assert.equal(p.versions.length, 0)
  assert.deepEqual(
    versions.map((v) => [v.deck, v.files]),
    [
      ['A', ['N', 'A']],
      ['B', ['N', 'B']],
    ],
  )
  assert.equal(versions[1].revision.other.doc, 'A')
  assert.equal(versions[1].revision.ref.doc, 'B')
  assert.match(
    versions[1].revision.q,
    /幻灯片 3.*72%.*幻灯片 5.*82%.*口径|幻灯片 3.*72%.*幻灯片 5.*82%.*统计/,
  )
  const planned = { ...b, pages: [{ text: '计划升级后准确率达到 95%' }] }
  assert.equal(importVersions(p, [], [a, planned])[1].revision, null)
  assert.deepEqual(importVersions({ versions }, [b, notes], [b]), [])
})
test('repeated page visits, handoff and presentation silences stay distinct', () => {
  const s = {
    pages: [
      { page: 0, at: 0 },
      { page: 1, at: 1100 },
      { page: 0, at: 4500 },
    ],
    speakers: [
      { at: 0, who: 'A' },
      { at: 2000, who: 'B' },
    ],
    segments: [{ id: 't', kind: 'talk', text: '测试', from: 0, to: 5000 }],
    voice: [
      { from: 20, to: 900 },
      { from: 3010, to: 4500 },
    ],
    cues: [],
  }
  assert.equal(pageAt(s, 1000), 0)
  assert.equal(pageAt(s, 3000), 1)
  assert.equal(pageAt(s, 4600), 0)
  assert.equal(stats(s).pauses[0].label, '成员交接')
})

const acousticState = (segments, cues, voice = []) => ({
  segments,
  cues,
  voice,
  speakers: [],
  pages: [],
  settings: { people: 1 },
})

test('stats weights acoustic clarity by visible character count', () => {
  const m = stats(
    acousticState([], [
      { at: 0, segment: 'a', conf: 0.8, text: '甲乙丙丁' },
      { at: 1000, segment: 'a', conf: 0.5, text: '戊己' },
      { at: 2000, segment: 'a', conf: 0.1, text: '   ' },
      { at: 3000, segment: 'a', conf: 1.5, text: '无效置信度' },
      { at: 4000, segment: 'a', text: '没有置信度' },
    ]),
  )
  assert.equal(m.clarity, 70)
  assert.equal(stats(acousticState([], [{ at: 0, segment: 'a', text: '无样本' }])).clarity, null)
})

test('stats selects low-confidence cues for audible review', () => {
  const m = stats(
    acousticState([], [
      { at: 1000, segment: 'a', conf: 0.4, text: '低置信片段' },
      { at: 2000, segment: 'b', conf: 0.2, text: '另一个含糊片段' },
      { at: 3000, segment: 'c', conf: 0.3, text: '短句' },
      { at: 4000, segment: 'd', conf: 0.7, text: '清晰度达到阈值' },
      { at: 5000, segment: 'e', text: '没有置信度' },
    ]),
  )
  assert.deepEqual(m.unclearCues, [
    { at: 2000, id: 'b', conf: 20, quote: '另一个含糊片段' },
    { at: 1000, id: 'a', conf: 40, quote: '低置信片段' },
  ])
})

test('stats reports fast, steady and slow segment pace from voice samples', () => {
  const segments = [
    { id: 'fast', kind: 'talk', title: '开场', text: '快'.repeat(60), from: 0, to: 20000 },
    { id: 'steady', kind: 'talk', title: '讲解', text: '稳'.repeat(30), from: 20000, to: 40000 },
    { id: 'slow', kind: 'talk', title: '总结', text: '慢'.repeat(15), from: 40000, to: 60000 },
  ]
  const voice = [
    { from: 0, to: 10000 },
    { from: 20000, to: 30000 },
    { from: 40000, to: 50000 },
  ]
  const cues = segments.map((c) => ({ source: 'asr', segment: c.id, text: c.text, at: c.from }))
  const m = stats(acousticState(segments, cues, voice))
  assert.deepEqual(m.segmentSpeeds, [
    { id: 'fast', at: 0, title: '开场', speed: 360, pace: 'fast' },
    { id: 'steady', at: 20000, title: '讲解', speed: 180, pace: 'steady' },
    { id: 'slow', at: 40000, title: '总结', speed: 90, pace: 'slow' },
  ])
  assert.deepEqual(m.paceAlerts, [m.segmentSpeeds[0], m.segmentSpeeds[2]])
  assert.deepEqual(stats(acousticState(segments, cues, [])).segmentSpeeds, [])
  assert.deepEqual(stats(acousticState(segments, [], voice)).segmentSpeeds, [])
  const mixed = acousticState(segments, [...cues, { source: 'typed', text: '嗯嗯，补充输入'.repeat(50), segment: 'slow' }], voice)
  assert.deepEqual(stats(mixed).segmentSpeeds, m.segmentSpeeds)
  assert.equal(stats(mixed).speed, m.speed)
  assert.equal(stats(mixed).fillers.length, 0)
  assert.deepEqual(stats({ ...mixed, partial: true }).paceAlerts, [])
  assert.deepEqual(stats({ ...mixed, settings: { mode: 'text' } }).paceAlerts, [])
})

test('projectProgress traces confirmed rehearsals and objective bank coverage', async () => {
  const { projectProgress, stats } = await import('./logic.mjs')
  const makeSession = (created, duration, segments) => ({
    created,
    confirmed: true,
    segments: [
      { id: 'talk-' + created, kind: 'talk', text: '稳定语速', from: 0, to: duration },
      ...segments,
    ],
    cues: [],
    voice: [],
    speakers: [],
    pages: [],
    settings: { people: 1, talk: 5 },
  })
  const first = makeSession(20, 300000, [
    { kind: 'qa', item: { key: 'q2' }, judgment: { status: 'project' } },
    { kind: 'qa', item: { key: 'q3' }, judgment: { status: 'project' } },
  ])
  const latest = makeSession(30, 240000, [
    { kind: 'qa', item: { key: 'q2' }, judgment: { status: 'resolved' } },
  ])
  const unconfirmed = makeSession(10, 60000, [
    { kind: 'qa', item: { key: 'q4' }, judgment: { status: 'project' } },
  ])
  unconfirmed.confirmed = false
  const bank = [
    { key: 'q1', reviewState: '已掌握' },
    { key: 'q2' },
    { key: 'q3' },
    { key: 'q4' },
    { key: 'removed', removed: true, reviewState: '已掌握' },
  ]
  const prog = projectProgress([latest, unconfirmed, first], bank)
  assert.equal(prog.completedCount, 2)
  assert.deepEqual(prog.pendingMaterialTrend, [
    { label: '第1场', count: 2 },
    { label: '第2场', count: 0 },
  ])
  assert.deepEqual(prog.timingTrend, [
    { label: '第1场', actualSec: 300, targetSec: 300, deltaSec: 0 },
    { label: '第2场', actualSec: 240, targetSec: 300, deltaSec: -60 },
  ])
  assert.deepEqual(prog.speechTrend, [first, latest].map((s, i) => ({
    label: '第' + (i + 1) + '场',
    speed: stats(s).speed,
    fillerRate: stats(s).fillerRate ? Number(stats(s).fillerRate) : null,
    clarity: stats(s).clarity,
  })))
  assert.deepEqual(prog.bankCoverage, {
    total: 4,
    resolved: 2,
    pending: 1,
    unpracticed: 1,
    pct: 50,
  })
})

test('progress uses current question state and excludes partial or targeted takes from full timing', async () => {
  const { projectProgress } = await import('./logic.mjs')
  const make = (created, status, extra = {}) => ({
    ...acousticState([
      { id: 'talk', kind: 'talk', from: 0, to: 120000 },
      { id: 'answer', kind: 'qa', item: { key: 'a' }, judgment: { status } },
    ], []),
    confirmed: true, created, version: 'v2', ...extra,
  })
  const attempts = [make(2, 'project', { target: { mode: 'answer' } }), make(1, 'resolved')]
  const current = projectProgress(attempts, [{ key: 'a' }], 'v2')
  assert.equal(current.bankCoverage.pending, 1)
  assert.equal(current.timingTrend.length, 1)
  assert.equal(projectProgress([make(1, 'resolved')], [{ key: 'a' }], 'v3').bankCoverage.resolved, 0)
  assert.equal(projectProgress(attempts, [{ key: 'a', reviewState: '已掌握', reviewVersion: 'v2' }], 'v2').bankCoverage.resolved, 1)
  assert.deepEqual(projectProgress([make(1, 'resolved', { partial: true }), make(2, 'project', { target: { mode: 'chapter' } })]).timingTrend, [])
})

test('same-slide discrepancy retains both sources, and an unverified result needs evidence', () => {
  const deck = { id: 'ppt', name: '实验.pptx', pages: [{ text: '实测准确率为90％。', loc: '幻灯片 1' }] }
  const talk = { id: 'intro', kind: 'talk', text: '准确率达到99%。', page: 0, from: 0, to: 4000 }
  const s = { ...acousticState([talk], [], []), settings: { ask: 2, talk: 2 } }
  const q = makeComparison(s, [], deck)
  assert.match(q.q, /90％.*99%/)
  assert.equal(q.ref.file, deck.name)
  assert.equal(q.other.quote, '准确率达到99%')
  assert.equal(findings(s, [deck])[0].ref.doc, deck.id)
  assert.equal(evaluateAnswer(response('99% 是预期结果，我们尚未验证。', 0, q)).status, 'project')
  for (const text of ['准确率90.0%', '准确率提升了99%', '预计准确率99%', '召回率99%', '准确率90%到99%', '目标准确率为99%', '准确率99%。准确率90%。']) {
    assert.equal(makeComparison(session([{ ...talk, text }]), [], deck), null, text)
  }
  assert.equal(makeComparison(session([{ ...talk, page: 1 }]), [], deck), null)
})
