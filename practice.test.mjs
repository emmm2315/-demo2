import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterRange, comparisonClip, clipCues, indexClips, questionHistory } from './practice.mjs'
import { handoffs } from './coaching.mjs'
import { checkPause } from './turns.mjs'

test('thinking requests keep the floor even when the network is slow', () => {
  for (const tail of ['这里的数据我需要查一下。', '请稍等一下', '我再想想。', '让我看一下资料']) {
    for (const cloud of [true,false]) assert.equal(checkPause({
      phase: 'answer', tail, spokenMs: 8000, quietMs: 16000, cloud
    }), 'hold')
  }
})

const session = {
  segments: [0,1,0].map((page,i) => ({ id:'p'+i, kind:'talk', page, from:i*1000, to:(i+1)*1000 })),
  cues: [200,600,1000,2000].map(at => ({ segment:'p'+Math.floor(at/1000), at, text:String(at) }))
}
test('moved borders re-index the original spans without duplicating words', () => {
  const [a,b] = indexClips(session, [
    {kind:'talk', from:0, to:600, ids:['p0']},
    {kind:'talk', from:600, to:3000, ids:['p1','p2'],goalMs:32000}
  ])
  assert.deepEqual(clipCues(session,a).map(c=>c.at), [200])
  assert.deepEqual(b.ids, ['p0','p1','p2'])
  const range = chapterRange(session,b)
  assert.deepEqual(range.pages,[0,1,0])
  assert.equal(range.goalMs,32000)
  const old = comparisonClip(session,{segment:'p1',range})
  assert.deepEqual([old.from,old.to,old.text],[600,3000,'600 1000 2000'])
  assert.equal(session.segments[0].to,1000)
})
const entry = (id,created,q,extra={}) => ({
  id, created, pid:'p', confirmed:true, segments:[{id:'m',kind:'qa',q}], ...extra
})
test('manual grouping stays project scoped and repeated follow-ups count once', () => {
  const a = entry('a',1,'为什么要用？')
  a.segments.push({id:'f',kind:'qa',parent:'m',q:'有什么证据？'},
    {id:'g',kind:'qa',parent:'f',q:'还有呢？'})
  const b = entry('b',2,'凭什么选你？')
  const c = entry('c',3,'有什么证据？',{target:{mode:'answer',sid:'a',segment:'f',retest:true}})
  const all = [c,b,a,entry('x',4,'其他项目',{pid:'z'}),entry('y',5,'草稿',{confirmed:false})]
  const split = questionHistory(all,'p')
  assert.equal(split.length,2)
  assert.equal(split[0].entries.length,4)
  assert.equal(split[0].scenes.size,2)
  const links = {'a:m':'joint','b:m':'joint'}
  const merged = questionHistory(all,'p',links)
  assert.equal(merged.length,1)
  assert.equal(merged[0].scenes.size,3)
  links['a:m']='separate'
  assert.equal(questionHistory(all,'p',links).length,2)
})

test('handoff review annotates only the overlapping video ranges, never invents a manual delay', () => {
  const s = { journal:[
    {at:5400,segment:'a',event:'交接检查',ms:1400},
    {at:6000,segment:'a',event:'自动提交回答',model:'本机判断'},
    {at:9000,segment:'b',event:'手动交接'}
  ],visual:{ranges:[{from:3000,to:4500,kind:'down'},{from:7000,to:8100,kind:'away'}]}}
  const [auto,manual] = handoffs(s)
  assert.deepEqual(auto.visual,['down'])
  assert.equal(auto.waitMs,2000)
  assert.equal(manual.waitMs,null)
  assert.deepEqual(manual.visual,[])
})
