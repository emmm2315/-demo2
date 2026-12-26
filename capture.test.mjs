import test from 'node:test'
import assert from 'node:assert/strict'
import { createVadState, stepVad, wavBlob } from './capture.mjs'
import { alignTranscript } from './logic.mjs'

test('wavBlob writes 16 kHz mono 16-bit PCM with linear resampling', () => {
  const batch = new Float32Array(4800).fill(0.5)
  const blob = wavBlob([batch], 48000)
  assert.equal(blob.type, 'audio/wav')
  assert.equal(blob.size, 44 + 1600 * 2)
  return blob.arrayBuffer().then((buf) => {
    const view = new DataView(buf)
    assert.equal(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3)), 'RIFF')
    assert.equal(view.getUint16(22, true), 1)
    assert.equal(view.getUint32(24, true), 16000)
    assert.equal(view.getUint16(34, true), 16)
    assert.equal(view.getUint32(40, true), 3200)
    for (const i of [0, 17, 500, 1599]) {
      assert.equal(view.getInt16(44 + i * 2, true), Math.round(0.5 * 32767))
    }
  })
})

test('wavBlob clamps over-range samples and handles empty input safely', () => {
  const blob = wavBlob([new Float32Array(1600).fill(2), new Float32Array(1600).fill(-2)], 16000)
  assert.equal(blob.size, 44 + 3200 * 2)
  const empty = wavBlob([], 48000)
  assert.equal(empty.size, 44)
  return Promise.all([blob.arrayBuffer(), empty.arrayBuffer()]).then(([buf, emptyBuf]) => {
    const view = new DataView(buf)
    assert.equal(view.getInt16(44, true), 32767)
    assert.equal(view.getInt16(44 + 1600 * 2, true), -32768)
    assert.equal(new DataView(emptyBuf).getUint32(40, true), 0)
  })
})

test('alignTranscript never emits reversed timestamps when a segment end is stale', () => {
  const s = { speakers: [{ at: 0, who: 'A' }] }
  const parts = [{ id: 'qa1', from: 1000, to: 1500 }]
  const rows = alignTranscript(
    s,
    parts,
    [{ pieces: [{ at: 1.2, end: 2.4, text: '是的' }] }],
    1000,
  )
  assert.equal(rows.length, 1)
  assert.ok(rows[0].to >= rows[0].at)
})


test('adaptive VAD learns high background noise and still emits on sustained silence', () => {
  const vad = createVadState()
  let decision
  for (let i = 0; i < 24; i++) decision = stepVad(vad, 0.015, 100, i * 100)
  assert.equal(decision.speech, false)
  assert.ok(decision.thOn > 0.03)
  assert.ok(vad.noiseFloor > 0.013)
  decision = stepVad(vad, 0.05, 100, 2500)
  assert.equal(decision.speech, true)
  for (let i = 0; i < 6; i++) decision = stepVad(vad, 0.015, 100, 2600 + i * 100)
  assert.equal(decision.speech, false)
  assert.equal(decision.emit, true)
  assert.equal(decision.hardCut, false)
})

test('loud onsets do not teach the gate to drop the softer words that follow', () => {
  const vad = createVadState()
  assert(stepVad(vad, 0.31, 100, 100).speech)
  assert.equal(vad.noiseFloor, 0.005)
  assert(stepVad(vad, 0.012, 100, 200).speech)
  assert.equal(stepVad(vad, 0.001, 100, 300).emit, false)
})

test('adaptive VAD picks up speech above a low noise floor', () => {
  const vad = createVadState()
  vad.noiseFloor = 0.004
  const decision = stepVad(vad, 0.013, 100, 100)
  assert.equal(decision.speech, true)
  assert.equal(decision.emit, false)
  assert.ok(decision.thOn < 0.013)
})

test('adaptive VAD emits a soft overlapping cut after 9 seconds and 220ms silence', () => {
  const vad = createVadState()
  vad.speech = true
  stepVad(vad, 0.03, 100, 8800)
  const decision = stepVad(vad, 0.001, 220, 9000)
  assert.equal(decision.emit, true)
  assert.equal(decision.hardCut, false)
})

test('adaptive VAD marks the 14 second fallback as a hard cut', () => {
  const vad = createVadState()
  vad.speech = true
  const decision = stepVad(vad, 0.03, 100, 14000)
  assert.equal(decision.speech, true)
  assert.equal(decision.emit, true)
  assert.equal(decision.hardCut, true)
})
