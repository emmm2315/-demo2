import test from 'node:test'
import assert from 'node:assert/strict'
import { audit, parsePairs, challenge } from './audit.mjs'
import {
  assess,
  makeBank,
  excerpts,
  textBlocks,
  nextQuestion,
  firstQuestion,
  mergeModelQuestions,
} from './evidence.mjs'

const trialSample = `样本,原耗时,新耗时
A01,100,82
A02,100,85
A03,100,79
A04,100,81
A05,100,76
A06,100,80
A07,100,70
A08,300,97`

test('paired observations, strict decimal boundaries and malformed rows', () => {
  const out = audit(trialSample, 35)
  assert.equal(out.actual, 35)
  assert.deepEqual(out.flip, { ids: ['A08'], rate: 21 })
  assert.equal(out.influences[0].delta, -14)
  assert.equal(challenge(out, '平均降幅是 67%', new Set()).key, 'number')
  assert.equal(challenge(out, '逐对计算约 26.83%', new Set()).key, 'influence')
  assert.equal(audit(trialSample, 21).flip.ids.length, 2)
  assert.equal(audit('A,0.1,0.065\nB,0.1,0.065', 35).passes, true)
  assert.equal(audit('A,0.1,0.065\nB,0.1,0.065', '35.000001').passes, false)
  assert.equal(audit('A,1,1\nB,1,1', 0).flip, null)
  for (const csv of ['A,0,2\nB,1,2', 'A,1,1\nA,1,1', 'A,1,2', 'A,1,2,3\nB,2,3', 'A,1,NaN\nB,5,1'])
    assert.throws(() => parsePairs(csv))
})

test('600 reproducible cases against enumeration of every nonempty subset', () => {
  let seed = 9812
  let flippable = 0,
    missed = 0,
    differingMethods = 0
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n
  for (let c = 0; c < 600; c++) {
    const dir = random(2) ? 'up' : 'down'
    const target = random(80)
    const vals = Array.from({ length: random(8) + 2 }, () => [random(100) + 1, random(140)])
    const csv = vals.map(([a, b], i) => [i, a, b].join(',')).join('\n')
    function check(remaining) {
      const sums = remaining.reduce(([a, b], [x, y]) => [a + x, b + y], [0, 0])
      const diff = (sums[1] - sums[0]) * (dir === 'up' ? 1 : -1)
      return diff * 100 >= target * sums[0]
    }
    const out = audit(csv, target, dir)
    assert.equal(out.passes, check(vals))
    let least = Infinity
    for (let mask = 1; mask < 2 ** vals.length; mask++) {
      const kept = vals.filter((_, i) => mask & (1 << i))
      if (check(kept) !== out.passes) least = Math.min(least, vals.length - kept.length)
    }
    assert.equal(out.flip?.ids.length ?? Infinity, least)
    if (least < Infinity) {
      flippable++
      if (!out.influences.some((x) => x.passes !== out.passes)) missed++
    }
    if (out.meanOfRates >= target !== out.passes) differingMethods++
    if (out.flip) assert.notEqual(check(vals.filter((_, i) => !out.flip.ids.includes(String(i)))), out.passes)
    for (const row of out.influences)
      assert.equal(row.passes, check(vals.filter((_, i) => i !== Number(row.id))))
  }
  console.log({ flippable, missedBySingleDeletion: missed, differingMethods })
})

test('reference anchors, unverified plans and follow-up chain', () => {
  const input = '我们采用 RAG 检索增强生成，返回课件出处。\n\n实测准确率达到 90%。\n另一批准确率为 86%。'
  const bank = makeBank(excerpts(textBlocks(input)), ['创新', '实现', '价值'])
  const diff = bank.find((x) => x.kind === 'compare')
  assert.equal(diff.ref.loc, '第 3 行')
  assert.equal(diff.other.loc, '第 4 行')
  const proposed = { ...bank[0], quote: '编造的引用', q: '错误问题' }
  assert.equal(mergeModelQuestions(bank, { items: [proposed] })[0].q, bank[0].q)
  const first = firstQuestion(bank, '技术架构师', 0, '采用RAG')
  const follow = nextQuestion(first, '低于 0.8 就拒答', [], '技术架构师')
  assert.equal(follow.key, 'threshold')
  assert.equal(nextQuestion(follow, '目前还没做', [], '技术架构师').key, 'plan')
  assert.equal(assess('计划测试 100 人', first.row).evidence, '验证计划')
})
