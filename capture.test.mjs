import test from 'node:test'
import assert from 'node:assert/strict'
import { wavBlob } from './capture.mjs'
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
