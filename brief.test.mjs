import { test } from 'node:test'
import assert from 'node:assert/strict'
import { presentDocument } from './brief.mjs'
import { fileBlocks, materialText } from './library.mjs'
import { modelMaterial } from './coaching.mjs'
import { materialBank } from './logic.mjs'

const pages = (lines) => lines.map((text, i) => ({ text, loc: '第 ' + (i + 1) + ' 段', title: text.slice(0, 8) }))
const example = {
  name: '课堂助手项目计划书-V2.0.docx', id: 'a', ext: 'docx', render: 'text',
  pages: pages([
    '第二十届全国大学生软件创新大赛', '文档编号：XYZ-12', '课堂助手', '项目计划书',
    'Version: 2.0.0', '参赛队名待定', '2026-12-22', 'All Rights Reserved', '目录',
    '1项目概述1', '2.1技术方案23', '文档修订历史', '1', 'V1.1.1', '替换封面与版权说明。',
    '1. 项目概述', '本项目面向高校教师，帮助学生在课堂上提出问题。',
    '1.1 项目背景', '现有工具难以辨别相同的提问，人工核对耗费时间。',
    '技术方案', '我们采用本机语音识别技术将学生的发言转为文字。',
    '功能与流程', '用户上传自己的材料，系统保留每轮修改的历史版本。',
    '创新与差异', '与人工整理相比，我们可以逐字追溯原始资料。',
    '实验验证', '600 组样本的实测准确率达到96%。', '600 组样本的实测准确率达到96%。',
    '后续展望', '下一步计划扩展到更多班级，验证长期学习效果。',
    '参考资料', '不应该自动用于演练的外部文章摘要。', '附录', '旧示例中的准确率为35%。',
  ]),
}

test('a proposal becomes short, traceable talking points and the raw material is unchanged', () => {
  const raw = structuredClone(example)
  const brief = presentDocument(raw)
  assert.equal(brief.brief, true)
  assert(brief.pages.length >= 5 && brief.pages.length <= 8)
  assert(brief.pages.every((p) => p.text.length <= 150))
  assert.deepEqual(raw, example)
  const text = materialText([brief])
  assert.match(text, /面向高校/)
  assert.match(text, /历史版本/)
  assert.match(text, /600 组样本的实测准确率达到96%/)
  assert.equal(text.match(/96%/g).length, 1)
  assert.doesNotMatch(text, /35%|外部文章|版本号|封面|SWC|XYZ|Rights|项目计划书|大赛|目录|Version|参赛队|2026-12-22/)
  assert.doesNotMatch(modelMaterial([brief], 0), /项目计划书|V2\.0|Version|Rights/)
  for (const p of brief.pages) for (const ref of p.refs) {
    assert.equal(raw.pages[ref.page].loc, ref.loc)
    assert(raw.pages[ref.page].text.includes(ref.text))
  }
  const source = fileBlocks([brief]).find((p) => p.text.includes('96%'))
  assert.equal(source.loc, '第 27 段')
  assert.equal(source.doc, 'a')
  const bank = materialBank({ bank: [] }, [brief], { id: 'v2', predicted: [{ q: '旧版目录？' }] })
  assert(bank.length && bank.every((q) => q.q !== '旧版目录？'))
  assert.deepEqual(presentDocument(raw, brief.pages).pages, brief.pages)
})
test('real slides, short notes and unrelated PDF pages retain their original layout', () => {
  for (const doc of [
    { ...example, name: '路演.pptx', ext: 'pptx' },
    { name: '口述.txt', ext: 'txt', pages: pages(['开头', '中间', '结尾']) },
    { name: '实验结果.pdf', ext: 'pdf', pages: pages(['Copyright Team', '实验有五项结论。']) },
    { name: '空白项目计划书.docx', ext: 'docx', pages: pages(['目录', '1']) },
  ]) assert.equal(presentDocument(doc), doc)
})
test('proposal extracts preserve numeric units and distinguish similar evidence from metadata', () => {
  const doc = { ...example, ext: 'pdf', name: '项目企划书.pdf',
    pages: pages(['版权所有\nVersion 1.0', '1. 技术方案\n3.5 秒为平均响应时长，实测覆盖多个场景。\n计划验证\n计划将准确率提升到98%。']) }
  const brief = presentDocument(doc)
  assert(brief.brief)
  assert.match(materialText([brief]), /3\.5 秒/)
  assert.match(materialText([brief]), /计划将准确率提升到98%/)
})
