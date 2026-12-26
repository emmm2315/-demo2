// A presentation view over immutable source pages. Every excerpt remains a
// contiguous substring of the source, including qualifiers and numeric units.
const planName = /(?:项目|产品|商业|创业|参赛|技术)?(?:计划书|企划书|策划书|申报书|项目书|设计说明书|可行性报告)|business\s*plan/i
const meta = /^(?:文档(?:编号|版本|名称|密级)|文件编号|参赛(?:队名|队伍|编号|学校|团队)|团队名称|项目(?:名称|编号|计划书|企划书|策划书)|学校名称|所属院校|指导老师|联系人|编制日期|版本(?:号|信息)?[：:\s]|version\b|copyright\b|all\s*rights?\s*reserved|版权所有|版权声明|保密声明|未经授权|©|修订记录|文档修订|修改记录|初稿编制|第\s*[一二三四五六七八九十\d]+\s*届.{0,40}(?:大赛|竞赛)|https?:\/\/|www\.)/i
const standalone = /^(?:目录|目次|修订历史|版权页?|项目组|修订日期|版本号|作者|序号|备注|待定|第?\s*\d+\s*(?:页|\/\s*\d+)?|[vV]?\d+(?:\.\d+){1,3}|[\d年月日.\/\- ]+|[A-Za-z0-9_\-./]+)$/
const numbered = /^(?:第[一二三四五六七八九十百0-9]+[章节篇]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十0-9]+[）)]|\d+(?:\.\d+){1,4}(?![.\d%％]|\s*(?:秒|分|毫秒|小时|个|组|名|元|倍|次))|\d+[、.．](?!\d)|\d+\s+(?=(?:项目|产品|技术|核心|验证|实验|用户|创新|市场|背景|总结|参考|附录)))\s*/
const headingStart = /^(?:项目概述|项目简介|项目介绍|项目背景|项目摘要|执行摘要|摘要|概述|项目定位|需求分析|背景与.{1,12}|项目背景与.{1,12}|项目缘起|项目目标|市场背景|立项背景|产品概述|项目概况|项目概览|项目综述|引言|前言)$/
const ending = /^(?:附录(?:[A-Z一二三四五六七八九十0-9：:].*)?|参考(?:文献|资料|书目)|致谢|版权声明|文献引用)$/
const topicRules = [
  ['项目定位', /定位|项目概述|项目简介|项目目标|项目介绍|产品概述|项目摘要|执行摘要/, /面向(?:高校|用户|学生|企业|学校|教育|团队|教师|客户)|旨在|致力于|定位为|项目目标|产品主张|提供.{1,15}(?:工具|平台|服务|系统)/],
  ['用户与痛点', /需求|痛点|背景|用户|现状/, /痛点|难以|缺乏|无法|现有|困境|问题|需求|耗费/],
  ['功能与使用流程', /功能|业务流程|使用场景|交互|模块|操作流程/, /使用者|上传|导入|操作|演示|界面|使用流程|功能|一键|支持/],
  ['技术方案', /技术方案|技术路线|架构|系统设计|子系统|关键技术|算法设计/, /采用|基于|实现|算法|架构|引擎|部署|技术/],
  ['创新与差异', /创新|特色|竞品|差异|竞争优势/, /区别于|相比|首次|独创|创新点|不同于|突破|改进|差异化|反幻觉|复算|逐字/],
  ['验证与结果', /验证|测试|效果|成效|实验|评估|成果/, /实测|对照|实验|测试|准确率|平均耗时|样本|通过率|验证结果/],
  ['落地与价值', /可行性|市场|商业|应用价值|社会效益|推广|盈利/, /落地|商业|成本|付费|推广|价值|盈利|市场|受益/],
  ['边界与下一步', /展望|风险|局限|后续|计划|总结|安全边界/, /后续|未来|计划|预计|尚未|不足|下一步|风险|局限|仍需/],
]
const concrete = [
  /(?:面向|服务于|帮助)(?:高校|大学|学生|用户|企业|学校|教育|团队|教师|客户)|产品主张|定位为|旨在/,
  /痛点|缺乏|难以|无法|人工核对|前后矛盾/,
  /用户|学生|主讲人|主讲者|操作者|团队成员|操作|导入|上传|一键|流程|界面|工作台|闭环/,
  /采用|架构|算法|本机运行|设计了|模型|数据流/,
  /区别于|相比|首次|创新点|优于|逐字|新方法|敏感性|复算|归因|反幻觉|脱离|跨版本/,
  /(?:实测|测试|验证|实验|准确率|对照|通过|样本).{0,24}\d|\d.{0,36}(?:测试|通过|准确率|耗时|对照|验证)/,
  /成本|付费|用户群|市场|推广|商业|应用价值|需求|开源|价值|盈利/,
  /计划|接下来|未来|后续|下一步|局限|风险|挑战|尚未|不足|拟在|逐步|演进路线/,
]
const cleanHead = (s) => s.replace(/^[#*\s>·-]+/, '').replace(numbered, '').replace(/^[：:\s]+|[：:\s]+$/g, '').trim()
const keyOf = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
function isHeading(s) {
  return s.length <= 42 && !/[\d。！？；，,、：:]/.test(s) &&
    (headingStart.test(s) || ending.test(s) || topicRules.some(([, head]) => head.test(s)) && !/[在将为由把对向使]|我们|通过|已经|支持|采用|实现了/.test(s))
}
function phrases(line) {
  const parts = []
  for (const sentence of line.split(/(?<=[。！？；])/)) {
    if (sentence.length <= 130) {
      parts.push(sentence)
      continue
    }
    let part = ''
    for (const phrase of sentence.split(/(?<=[，：、])/)) {
      if (part && part.length + phrase.length > 120) {
        parts.push(part)
        part = ''
      }
      part += phrase
    }
    if (part) parts.push(part)
  }
  return parts.map((s) => s.trim().replace(/^[①-⑳•●\s]+/, '').replace(/[，：、]$/, ''))
}

function candidates(doc) {
  const lines = doc.pages.flatMap((p, page) => (p.text || '').split(/\r?\n/)
    .map((s) => ({ text: s.trim(), page, loc: p.loc || '第 ' + (page + 1) + ' 页' })).filter((l) => l.text))
  const first = lines.findIndex(({ text }) => headingStart.test(cleanHead(text)))
  const cover = lines.slice(0, 28).some(({ text }) => meta.test(text) || planName.test(text) || /^目\s*录$/.test(text))
  const start = cover && first > 0 ? first : 0
  let section = -1, parent = -1, skipTable = false
  const seen = new Set(), out = []
  for (let i = start; i < lines.length; i++) {
    const { text, page, loc } = lines[i]
    const line = cleanHead(text)
    if (ending.test(line) && out.length && !/^版权/.test(line)) break
    if (/^(?:目\s*录|文档修订历史|修订记录|版本历史)$/.test(line)) {
      skipTable = true
      continue
    }
    if (meta.test(text) || meta.test(line) || standalone.test(line) || /(?:\.{3,}|…+|·{3,}|\t)\s*\d+$/.test(text) ||
        /^(?:\d+(?:\.\d+)*|第.{1,4}章).{2,45}\d+$/.test(text) && !/[。！？]/.test(text)) continue
    if (skipTable && line.length < 24 && !isHeading(line)) continue
    if (isHeading(line) || line.length < 42 && /^#{1,5}\s/.test(text)) {
      skipTable = false
      const match = topicRules.findIndex(([, head]) => head.test(line))
      if (match >= 0) {
        section = match
        if (headingStart.test(line) || /^(技术方案|项目计划|总结与展望)$/.test(line)) parent = match
      } else section = parent
      continue
    }
    if (/^(?:图|表)\s*[\d一二三四五六七八九十]+|^(\[[0-9]+\]|【\d+】)|^v\d+\.\d+.*(?:修订|调整|替换|编制)/i.test(line)) continue
    if (line.length >= 45 && /[。，；]/.test(line)) skipTable = false
    if (skipTable) continue
    for (const raw of phrases(line)) {
      const quote = raw.replace(/^第[一二三四五六七八九十]+[，、]\s*/, '')
      if (/^(?:下文|下面结合|如图所示|参见|见图|下表|完成.{0,30}(?:初版|编制)|维护.{0,12}流水线)|[.]bat\b|[.]deps|^自动化回归测试保持|[vV]\d+\.\d+.*(?:修订|排版)/.test(quote)) continue
      if (quote.includes('）') && !quote.includes('（') || quote.includes('（') && !quote.includes('）')) continue
      if (quote.length < 8 || quote.length > 130 || !/\p{L}{2}/u.test(quote) ||
          meta.test(quote) || standalone.test(quote) || /(?:^图\s*\d|^表\s*\d|^(?:POST|GET)\s+\/|^[\w./-]+\.(?:js|py|mjs)\b|^图中|如下图|如表\s*\d)/i.test(quote)) continue
      const key = keyOf(quote)
      if (seen.has(key) || key.length < 6) continue
      seen.add(key)
      let topic = section
      const direct = topicRules.findIndex(([, , words]) => words.test(quote))
      if (topic < 0 || !concrete[topic].test(quote) && direct >= 0) topic = direct
      if (topic < 0) topic = 3
      if (section !== 7 && /实测|测试结果|实验结果|准确率|平均耗时/.test(quote) && /\d/.test(quote)) topic = 5
      if (/产品主张|定位为|面向高校.{0,20}(?:竞赛|团队|用户)/.test(quote)) topic = 0
      if (/流程|五步闭环|用户.{0,12}(?:上传|点击|导入|选择)/.test(quote) && topic !== 5) topic = 2
      if (/^(?:未来|后续|下一步|计划|拓展|开展|待赛事)|(?:项目组|团队)制定.{0,20}路线/.test(quote)) topic = 7
      if (/^[一二三四五六七八九十]+[、，]?第|^(?:表|图)\s*\d|[（(]?#[0-9a-fA-F]{6}|\/(?:studio|api)\/|%LOCALAPPDATA%|^顺利完成 \d|^(?:例如|比如|假设|示例)[，：]/.test(quote)) continue
      const score = (section === topic ? 5 : 0) + (concrete[topic].test(quote) ? 8 : 0) + (topicRules[topic][2].test(quote) ? 5 : 0) +
        (quote.length >= 22 && quote.length < 94 ? 4 : 0) + (/[。！？]$/.test(quote) ? 2 : 0) +
        (/采用|通过|解决|提供|完成|实测|对比|达到|旨在|面向/.test(quote) ? 3 : 0) +
        (topic === 5 && /\d+(?:\.\d+)?\s*(?:[%％]|组|人|次|秒|条|毫秒|个)/.test(quote) ? 6 : 0) -
        (/版本号|[vV]\d+\.\d+|[.](?:mjs|py)\b|https?:|代码清单|示例|假设|如图|见表|详见|如表|^通过[：:]|^以.{1,8}为例|^\d+ 月/.test(quote) ? 12 : 0) -
        (/^(?:将|再通过|并且|以及|而且|但|例如|其中|第二|第三|第[一二三四五六]，)|[，、：；]$/.test(quote) ? 3 : 0)
      out.push({ topic, score, text: quote, loc, page, order: out.length })
    }
  }
  return out
}

export function presentDocument(doc, saved) {
  if (!doc || doc.brief || doc.ext === 'pptx') return doc
  if (saved) return { ...doc, pages: saved, brief: true, sourceCount: doc.pages.length, render: 'text' }
  if (!['docx', 'txt', 'md', 'pdf'].includes(doc.ext)) return doc
  const looksLikePlan = planName.test(doc.name || '') || doc.pages.slice(0, 15).some((p) =>
    /^(?:项目|商业|创业|参赛)?(?:计划书|策划书|企划书|申报书)\s*$/m.test(p.text || '') || (doc.ext !== 'pdf' && meta.test(p.text || '')))
  if (!looksLikePlan && (doc.ext !== 'docx' || doc.pages.length <= 12)) return doc
  const rows = candidates(doc)
  const pages = []
  for (const [i, [title]] of topicRules.entries()) {
    const options = rows.filter((r) => r.topic === i).sort((a,b) => b.score - a.score || a.order - b.order)
    if (!options.length || (rows.length > 15 && options[0].score < 8)) continue
    const selected = [options[0]]
    const extra = options.find((r) => r.page !== options[0].page && r.score >= Math.max(17, options[0].score - 4) && concrete[i].test(r.text) &&
      r.text.length + options[0].text.length <= 148)
    if (extra) selected.push(extra)
    const refs = selected.sort((a,b) => a.order - b.order).map(({page,loc,text}) => ({page,loc,text}))
    pages.push({ title, text: refs.map((r) => r.text).join('\n'), loc: refs.map((r) => r.loc).join('、'), refs })
  }
  if (!pages.length) return doc
  return { ...doc, pages, brief: true, sourceCount: doc.pages.length, render: 'text' }
}
