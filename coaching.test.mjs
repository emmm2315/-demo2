import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  logStep, exportLog, recentTurns, analystTurns, modelMaterial, modelJournal, judgeSources,
  validSource, assessTurn, reconcileTurn, verifiedFindings, evidenceChoices,
  retestContext, retestOutcome, verifyRetest,
} from './coaching.mjs'
import { acceptJudge, questionState, queueFor } from './logic.mjs'

const item = { id: '10', key: 'accuracy', q: '准确率是怎么测的？', follow: '如何取样？', tag: '实测',
  ref: { file: '项目', loc: '第 1 页', quote: '实测准确率达到96%' } }
const turn = { id: 'seg', kind: 'qa', q: item.q, item, depth: 0, page: 0, main: 'seg',
  text: '我们只做了小范围测试，其他环境还没验证。', judgment: { status: 'project', stop: true } }
const s = { id: 'prior', version: 'v1', versionNumber: 1, confirmed: true, created: 1,
  revision: 0, segments: [turn], settings: { mode: 'text' } }
const evidence = { quote: '服务器日志显示，第二次测试使用同一组100个样本。', loc: '补充说明' }
const answer = { ...turn, id: 'new', text: '第二次测试使用同一组100个样本，实测96%。', judgment: { status: 'resolved' } }
const retry = { ...s, id: 'new-take', created: 2, version: 'v2', versionNumber: 2, segments: [answer],
  target: { mode: 'answer', retest: true, sid: s.id, segment: turn.id, baseRevision: 0, evidence, needsProof: true } }

test('log links events to original utterances, excludes configuration and invalidates old cloud context', () => {
  const data = { ...s, connection: { key: 'private-string' }, cues: [{ segment: 'seg', text: '发言', who: '甲' }] }
  logStep(data, 100, '提交回答', { segment: 'seg', key: 'private-string', raw: 'private-string' })
  data.revision = 1
  logStep(data, 200, '校对转写', { segment: 'seg' })
  logStep(data, 200, '会后复核')
  assert.deepEqual(modelJournal(data).map((e) => e.seq), [2])
  const dump = exportLog(data)
  assert.equal(dump.events.length, 3)
  assert.equal(dump.utterances[0].who, '甲')
  assert.equal(dump.turns[0].text, turn.text)
  assert(!JSON.stringify(dump).includes('private-string'))
})
test('bounded context keeps first claim, current slide, latest answer and assigned source', () => {
  const turns = Array.from({ length: 40 }, (_, i) => ({ ...turn, kind: i < 20 ? 'talk' : 'qa', id: String(i) }))
  const recent = recentTurns({ ...s, segments: turns })
  assert.equal(recent[0].id, '0')
  assert.equal(recent.at(-1).id, '39')
  assert(recent.length <= 12)
  const docs = [{ name: '材料', pages: turns.map((c) => ({ text: c.id + '段'.repeat(4000) })) }]
  const text = modelMaterial(docs, 34)
  assert(text.length <= 12000 && text.includes('34段'))
  const bank = turns.map((c) => ({ ...item, id: c.id }))
  const sources = judgeSources(bank, { item: bank.at(-1) }, turn)
  assert.equal(sources.length, 16)
  assert.equal(sources[0].id, '39')
  assert(sources.some((row) => row.id === item.id))
})
test('a follow-up must cite the previous answer, not an unrelated item or an invented phrase', () => {
  const last = { ...turn, judgment: { status: 'delivery' } }
  const response = { action: 'follow', source: '10', anchor: '小范围测试', gap: '样本不明', q: '这里的小范围包含多少人？' }
  const plan = { item, parent: 'seg', q: '请说明条件？' }
  assert(validSource(response, [], last))
  assert(!validSource({ ...response, source: '9' }, [], last))
  assert(!validSource({ ...response, anchor: '大规模验证' }, [], last))
  assert(acceptJudge(response, plan, [item], { segments: [last] }).generated)
  assert.equal(acceptJudge(response, plan, [item], { segments: [{ ...last, depth: 2 }] }), plan)
  assert.equal(acceptJudge({ action: 'finish' }, plan, [item], s), plan)
})
test('a correct anchor does not authorize invented percentages or substring matches', () => {
  const sources = judgeSources([item], { item }, null)
  const suggested = { action: 'new', source: item.id, anchor: '实测准确率', q: '怎样复现实测准确率 96.0 ％？' }
  assert(validSource(suggested, sources, null))
  assert(!validSource({ ...suggested, q: '准确率是 96%，召回率是 98% 吗？' }, sources, null))
  const strict = { ...item, kind: 'comparability', q: '9% 和 96% 的区别是什么？' }
  const plan = { item: strict, q: strict.q }
  const altered = { ...suggested, q: '99% 和 96% 是否可比？', gap: '口径' }
  assert.equal(acceptJudge(altered, plan, [strict], { segments: [] }), plan)
})
test('no AI verdict can silently clear missing project evidence', () => {
  const a = { segment: turn.id, quote: '只做了小范围测试', status: 'resolved', reason: '已回答', action: '留存记录' }
  assert.equal(assessTurn({ assessment: { ...a, segment: 'wrong' } }, turn), null)
  assert.equal(assessTurn({ assessment: { ...a, quote: '未曾说过这句话' } }, turn), null)
  assert.equal(reconcileTurn(turn, assessTurn({ assessment: a }, turn)).judgment.status, 'project')
  assert.equal(reconcileTurn(answer, { ...a, status: 'delivery' }).judgment.stop, false)
})
test('an anchored analyst objection is visible in review queue and reopens an automatic positive status', () => {
  const f = { segment: answer.id, quote: '使用同一组100个样本', type: 'project', title: '补充样本', impact: '难以复现', action: '整理记录' }
  const findings = verifiedFindings({ findings: [null, f, { ...f, quote: '伪造数字和证据' }, { ...f, title: {} }] }, [answer])
  assert.deepEqual(findings, [f])
  const entry = { ...s, segments: [answer], analysis: { findings } }
  assert.equal(questionState(item, [entry], 'v1'), '待复核')
  assert.equal(queueFor([entry], 'v1', []).length, 1)
})
test('retest requires original, new and evidence quotes plus independent human confirmation', () => {
  const context = retestContext(retry, s)
  const value = { status: 'improved', reason: '增加了样本说明', beforeQuote: '只做了小范围测试',
    answerQuote: '使用同一组100个样本', materialQuote: '服务器日志显示' }
  assert.deepEqual(verifyRetest({ retest: value }, context, [answer]), value)
  for (const field of ['beforeQuote', 'answerQuote', 'materialQuote'])
    assert.equal(verifyRetest({ retest: { ...value, [field]: '完全虚构的摘录' } }, context, [answer]), null)
  assert(retestOutcome(retry, s).ready)
  assert.equal(questionState(item, [retry, s], 'v2'), '待复核')
  const confirmed = { ...retry, confirmation: { revision: 0, note: '已核对' } }
  assert.equal(questionState(item, [confirmed, s], 'v2'), '已掌握')
  assert.equal(queueFor([s, confirmed], 'v2', []).length, 0)
  assert.equal(queueFor([confirmed, s], 'v3', []).length, 1)
  assert(!retestOutcome(confirmed, null).passed)
  assert(!retestOutcome(confirmed, { ...s, revision: 1 }).passed)
  assert(!retestOutcome({ ...confirmed, revision: 1 }, s).passed)
  assert(!retestOutcome({ ...confirmed, partial: true }, s).passed)
  assert(!retestOutcome({ ...confirmed, target: { ...confirmed.target, evidence: null } }, s).passed)
  assert(!retestOutcome({ ...confirmed, segments: [turn] }, s).passed)
})
test('renaming a file alone does not count as new evidence', () => {
  const old = { name: 'a.txt', pages: [{ text: '实测准确率达到96%' }] }
  const current = { ...old, name: 'b.txt', pages: [...old.pages, { text: '补充复测记录。' }] }
  const choices = evidenceChoices([current], [old], turn)
  assert.equal(choices.find((c) => c.page === 0).changed, false)
  assert.equal(choices.find((c) => c.page === 1).changed, true)
})

test('analyst input covers the middle of a normal defense and declares long-session excerpts', () => {
  const rows = Array.from({ length: 48 }, (_, i) => ({
    ...turn, id: String(i), main: String(i), text: i === 23 ? '中间经过校对的测试结果' : '发言'.repeat(700),
  }))
  const ordinary = analystTurns({ ...s, segments: rows })
  assert.deepEqual(ordinary.coverage, { total: 48, included: 48, shortened: 47 })
  assert.equal(ordinary.segments[23].text, rows[23].text)
  assert(ordinary.segments.reduce((n, part) => n + part.text.length, 0) <= 24000)
  const long = Array.from({ length: 200 }, (_, i) => ({ ...turn, id: String(i), main: String(i), judgment: {} }))
  long[40].judgment.status = 'project'
  long[101].main = '100'
  const sampled = analystTurns({ ...s, segments: long, dirty: ['101'] })
  assert.deepEqual(sampled.coverage, { total: 200, included: 96, shortened: 0 })
  for (const index of [0, 40, 100, 101, 199]) assert(sampled.segments.some((t) => t.id === String(index)))
  assert.deepEqual(sampled.segments.map((c) => +c.id), sampled.segments.map((c) => +c.id).sort((a, b) => a - b))
})

test('long repeated answers, unfinished follow-ups and missing baselines cannot pass a retest', () => {
  const original = { ...turn, text: '同一段测试说明。'.repeat(200) }
  const repeated = { ...answer, text: original.text }
  assert.equal(retestOutcome({ ...retry, segments: [repeated] }, { ...s, segments: [original] }).label, '未见变化')
  assert.equal(retestOutcome({ ...retry, segments: [answer, { ...answer, skipped: true }] }, s).label, '记录不足')
  assert.equal(retestOutcome(retry, { ...s, confirmed: false }).label, '基准待复核')
  assert.equal(retestContext({ ...retry, pid: 'other' }, { ...s, pid: 'one' }), null)
})
