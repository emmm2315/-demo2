import test from 'node:test'
import assert from 'node:assert/strict'
import { TurnGuard, checkPause, confirmedTurn, localDeadline } from './turns.mjs'
import { Recorder } from './capture.mjs'

const defaults = { quietMs: 9000, spokenMs: 12500, elapsedMs: 20000, lastPage: true, cloud: true }
const pause = (phase, tail, extra = {}) => checkPause({ ...defaults, phase, tail, ...extra })

test('silence, greetings, unfinished clauses and changes of section leave the floor open', () => {
  for (const text of ['', '嗯嗯', '谢谢老师的提问。', '这个问题很好', '有三点，首先…',
    '我们做了三组测试，然后', '请让我想一下', '我还没说完。', '我要补充的是，']) {
    assert.equal(pause('answer', text), 'hold', text)
    assert.equal(pause('answer', text, { cloud: false }), 'hold', text)
  }
  assert.equal(pause('talk', '第一部分介绍完毕。'), 'hold')
  assert.equal(pause('talk', '我们还没有汇报完毕。'), 'hold')
  assert.equal(pause('talk', '我说下一个方案。', { overdue: true, spokenMs: 0 }), 'hold')
  assert.equal(pause('asking', '我的回答完毕。'), 'hold')
})

test('a spoken closing, normal answer or conservative local conclusion can hand over', () => {
  assert.equal(pause('talk', '老师好，我的汇报到此结束。'), 'explicit')
  assert.equal(pause('talk', '谢谢各位评委老师！'), 'explicit')
  assert.equal(pause('answer', '以上就是我的回答。'), 'explicit')
  assert.equal(pause('answer', '回答完毕', { quietMs: 500 }), 'hold')
  assert.equal(pause('answer', '我们采用相同任务来复测。', { quietMs: 1800 }), 'judge')
  assert.equal(pause('answer', '我们采用相同任务来复测。', { quietMs: 1800, cloud: false }), 'hold')
  assert.equal(pause('answer', '我们采用相同任务来复测。', { quietMs: 3000, cloud: false }), 'local')
  assert.equal(pause('answer', '是的', { cloud: false }), 'local')
  const statement = '在这次测量中，我们使用完全相同的任务进行了三轮实验，并且将全部结果逐项写进了测试报告。'
  assert.equal(pause('talk', statement, { lastPage: false, cloud: false }), 'hold')
  assert.equal(pause('talk', statement, { cloud: false }), 'local')
  assert.equal(pause('talk', statement, { quietMs: 1600 }), 'hold')
  assert.equal(pause('talk', statement), 'judge')
})

test('an automatic move needs a done decision and an exact utterance suffix', () => {
  const reply = (quote, status = 'done', action = 'new') => ({ handoff: { status, quote }, action })
  const spoken = '这个指标在第二次复测中达到12.5%。'
  assert(confirmedTurn(reply('复测中达到12.5%'), spoken))
  assert(!confirmedTurn(reply('复测中达到125%'), spoken))
  assert(!confirmedTurn(reply('这个指标'), spoken))
  assert(!confirmedTurn(reply('复测中达到12.5%', 'wait'), spoken))
  assert(!confirmedTurn(reply('复测中达到12.5%', 'done', 'wait'), spoken))
  assert(!confirmedTurn({ action: 'finish' }, spoken))
  assert(!confirmedTurn(reply(''), ''))
  assert(confirmedTurn(reply('是的'), '是的。'))
})

test('late completion loses to resumed speech; the same quiet turn is checked once', () => {
  const guard = new TurnGuard()
  const old = guard.begin(3)
  assert.equal(guard.begin(3), null)
  guard.cancel()
  assert(old.controller.signal.aborted)
  const next = guard.begin(4)
  guard.finish(old)
  assert(guard.current(next))
  guard.finish(next)
  assert.equal(guard.begin(4), null)
  assert(guard.begin(5))
})

test('a new microphone batch during final flush cannot be cut by an old completion', async () => {
  const guard = new TurnGuard()
  const ticket = guard.begin(5)
  const mic = { resume() {}, flush: async () => guard.cancel() }
  const recorder = new Recorder({ settings: { asr: true } }, null, mic, () => {})
  recorder.beginAudio(7)
  recorder.turnEmitted = []
  assert.equal(await recorder.endAudio(() => guard.current(ticket)), null)
  assert.equal(recorder.active, true)
  await recorder.endAudio()
  assert.equal(recorder.active, false)
})

test('natural Mandarin endings work even when the transcription includes a trailing address', () => {
  for (const words of ['我们这个问题已经回答完成了，老师。', '我的回答结束了。', '谢谢老师。嗯。', '这一题我答完了。'])
    assert.equal(pause('answer', words, { quietMs: 800 }), 'explicit', words)
  for (const words of ['我已经讲完了。', '现在可以进入问答环节。', '汇报完成。'])
    assert.equal(pause('talk', words, { quietMs: 800 }), 'explicit', words)
  for (const words of ['我还没说完。', '我们没有回答完。', '谢谢老师的提问。'])
    assert.equal(pause('answer', words), 'hold', words)
})
test('slow cloud work cannot hold an otherwise complete local turn forever', () => {
  const full = { ...defaults, quietMs: 1500, phase: 'answer', tail: '我们已经提供了全部测量数据。' }
  assert.equal(localDeadline(full), 2750)
  assert.equal(localDeadline({ ...full, tail: '我们目前使用的样本包括' }), Infinity)
  const talk = { ...full, phase: 'talk', tail: '我们已经在四组相同配置的设备上试验了应用，结果与基线测试保持一致。' }
  assert.equal(localDeadline(talk), 6500)
  assert.equal(checkPause({ ...talk, cloud: false, quietMs: 5200 }), 'hold')
  assert.equal(localDeadline({ ...talk, lastPage: false }), Infinity)
})
