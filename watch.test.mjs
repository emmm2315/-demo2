import { test } from 'node:test'
import assert from 'node:assert/strict'
import { observe, parseCues, ingestClips, fictionalCues, rankSources } from './watch.mjs'
import { excerpts, textBlocks } from './evidence.mjs'
test('Watch stores a baseline, filters unchanged inputs and replays without changing state', () => {
  const s = {}
  const policy = (n, previous) => ({ state: n, hits: n > previous ? [n] : [] })
  assert.equal(observe(s, 'a', 3, policy).status, 'baseline')
  assert.equal(observe(s, 'a', 3, policy).status, 'unchanged')
  assert.equal(observe(s, 'a', 4, policy, { replay: true }).status, 'hit')
  assert.equal(s.a.result, 3)
  assert.deepEqual(observe(s, 'a', 4, policy).hits, [4])
  assert.equal(observe(s, 'a', 1, policy).status, 'checked')
})
test('SRT, speaker-labelled VTT, revisions, repeated files, nearby duplicates, independent sources', () => {
  const s = {}
  const shots = parseCues(fictionalCues, '演练', true)
  assert.equal(shots.length, 3)
  assert.equal(shots[0].stamp, 10)
  assert.match(shots[0].after, /阈值/)
  assert.equal(ingestClips(s, shots).hits.length, 3)
  assert.equal(ingestClips(s, shots).hits.length, 0)
  const extended = fictionalCues + '\n\n7\n00:00:44,200 --> 00:00:46,500\n评委：基线是什么？'
  assert.equal(ingestClips(s, parseCues(extended, '演练')).hits.length, 1)
  assert.equal(ingestClips(s, parseCues(extended, '另一场')).hits.length, 4)
  const vtt =
    'WEBVTT\n\n00:10.250 --> 00:12.500\n<v 评委>验证集如何\n\n00:12.800 --> 00:14.000\n划分？\n\n00:15.500 --> 00:22.350\n<v 选手>如何划分？我举个例子。'
  const v = parseCues(vtt, '实录')
  assert.equal(v.length, 1)
  assert.equal(v[0].stamp, 10.25)
  assert.equal(v[0].q, '验证集如何划分？')
  assert.equal(ingestClips(s, v).hits.length, 1)
  assert.equal(ingestClips(s, [{ ...v[0], stamp: 10.8 }]).hits.length, 0)
  for (const invalid of ['bad', '01:00:00,000 --> 00:59:59,999\n为什么？'])
    assert.throws(() => parseCues(invalid, 'a'))
})
test('local retrieval returns exact evidence, terms and topical filtering', () => {
  const docs = excerpts(textBlocks('项目面向高校用户。\n采用 RAG 进行课件检索和引用核验。'))
  const reports = [{ id: 'example', tags: '检索', label: '研究笔记', q: '如何评估检索' }]
  const match = rankSources(reports, docs, '检索')
  assert.equal(match[0].row.id, 'example')
  assert.equal(match[0].ref.loc, '第 2 行')
  const noMatch = rankSources(reports, docs, '不存在的关键词')
  assert.deepEqual(noMatch, [])
})
