// Evidence is always selected from imported text. The optional model can rephrase
// a question, but cannot invent a source location or change the selected excerpt.
export function textBlocks(text, file = '粘贴材料') {
  return text
    .split(/\r?\n/)
    .map((line, i) => ({
      file,
      loc: `第 ${i + 1} 行`,
      text: line.trim(),
    }))
    .filter((b) => b.text)
}

export function excerpts(blocks) {
  const parts = []
  blocks.forEach((block, blockIndex) => {
    for (const match of block.text.matchAll(/[^。！？；\n]+[。！？；]?/gu)) {
      const raw = match[0]
      for (let offset = 0; offset < raw.length; offset += 200) {
        const slice = raw.slice(offset, offset + 200)
        const quote = slice.trim()
        if (!/[\p{L}\p{N}]{2}/u.test(quote)) continue
        const start = match.index + offset + slice.indexOf(quote)
        parts.push({ blockIndex, start, quote, file: block.file, loc: block.loc, ...(block.doc ? { doc: block.doc } : {}) })
      }
    }
  })
  return parts
}

const topics = [
  [
    'retrieval',
    '检索可靠性',
    /RAG\b|检索增强|向量检索|知识库问答/i,
    '如果检索结果很相似却来自错误的章节，系统怎么发现并处理？',
    '哪类错误最容易漏过检查，如何构造这类测试样本？',
    '举一次错检，说明拒答条件、引用核验和误拒率如何统计。',
  ],
  [
    'agency',
    '介入时机',
    /主动介入|主动提醒|讨论跑偏|主动打断|偏离议题/,
    '怎样区分有效分歧和跑题，决定何时开口？',
    '误打断一次后，系统会怎样调整之后的判断？',
    '对照两个用词相似但议题不同的片段，给出不介入的反例和误打断次数。',
  ],
  [
    'hardware',
    '硬件边界',
    /传感器|单片机|树莓派|麦克风阵列|ESP32|硬件/i,
    '最关键的硬件环节失效时，系统如何继续运行？',
    '如何在现场复现一次故障，并测出恢复需要多久？',
    '展示实测条件、故障触发方式与恢复记录，分开说明模拟和真机结果。',
  ],
  [
    'privacy',
    '数据权限',
    /隐私|权限|个人信息|敏感数据|匿名|脱敏/,
    '用户撤回授权后，系统会清理哪些数据副本？',
    '怎么验证另一位成员无法读到未授权的内容？',
    '用一条数据说明采集、传输、保存、删除的范围，准备越权访问测试。',
  ],
  [
    'learning',
    '学习成效',
    /掌握度|分级提示|启发式|学习画像|遗忘曲线|独立答对/,
    '如何区分看过提示答对与真正独立掌握？',
    '换一道变式题或隔天复测，怎样调整原有判断？',
    '举同一学生的两次练习，展示提示次数、迁移测试和后续安排。',
  ],
  [
    'model',
    '模型选择',
    /大模型|深度学习|神经网络|算法|分类器|人工智能|\bAI\b/i,
    '和最简单的规则相比，这种方法具体改善了哪一步？',
    '更换输入分布或模型不可用时，哪些结果还可信？',
    '给出同一测试集上的基线、额外成本和一个失败样本。',
  ],
  [
    'business',
    '商业验证',
    /付费|商业模式|成本|营收|定价|毛利|订阅/,
    '一次真实使用的成本如何计算？',
    '使用量翻倍，哪项费用可能先超过收入？',
    '区分付费意愿与真实订单，列出固定费用、单次成本和估算条件。',
  ],
  [
    'users',
    '用户需求',
    /用户|学生|老人|教师|团队|患者|客户|痛点|面向/,
    '哪条观察能证明这群人会持续使用？',
    '如何区分初次试用的新鲜感和长期需求？',
    '讲一个具体用户在使用前后的变化，准备访谈或留存记录。',
  ],
]

const amounts = /\d+(?:\.\d+)?\s*(?:[%％]|毫秒|秒|分钟|人|位|名|组|份|例|次|条|元|ms\b)/i
const plans = /计划|预计|拟将|希望|目标是|预期|力争|有望|尚未|预计可/
const metricPattern =
  /(准确率|正确率|精确率|召回率|识别率|误报率|漏报率|成功率|转化率|满意度|耗时|检索时间|响应时间|时延|延迟|成本|效率)([^\d。；，]{0,12})(\d+(?:\.\d+)?)\s*(%|％|毫秒|分钟|秒|元|ms\b)/gi

// Only compare single, stated levels on the slide that was actually displayed.
// A target, delta, range or baseline is not a second measurement of that level.
function statedLevels(text) {
  const levels = new Map()
  for (const sentence of (text || '').split(/[。！？；;\n]/)) {
    if (plans.test(sentence) || /目标|基线|原先|之前|对照组|不超过|至少|至多|超过|约|估计|未验证|不能比较|不同/.test(sentence)) continue
    for (const match of sentence.matchAll(metricPattern)) {
      const [, name, link, value, unit] = match
      if (!/^\s*(?:为|是|达到|达到了|达|实测为|实测|等于|[:：=])?\s*$/.test(link)) continue
      if (/^\s*(?:到|至|[-~～—]|以上|以下|左右)/.test(sentence.slice(match.index + match[0].length))) continue
      const key = name + '|' + unit.replace('％', '%').toLowerCase()
      if (!levels.has(key)) levels.set(key, new Map())
      levels.get(key).set(Number(value), {
        name, label: value + unit,
        quote: sentence.slice(Math.max(0, match.index - 50), match.index + match[0].length + 50).trim(),
      })
    }
  }
  return levels
}

export function slideDiscrepancy(talk, deck) {
  const page = deck?.pages?.[talk.page]
  if (!page?.text || !talk.text) return null
  const spoken = statedLevels(talk.text)
  for (const [key, material] of statedLevels(page.text)) {
    const stated = spoken.get(key)
    if (material.size !== 1 || stated?.size !== 1 || material.has(stated.keys().next().value)) continue
    const a = material.values().next().value
    const b = stated.values().next().value
    const loc = page.loc || `第 ${talk.page + 1} 页`
    return {
      id: 'live', kind: 'comparability', origin: '现场提问',
      key: 'slide-' + talk.page + '-' + key, tag: '汇报与材料核对', talkId: talk.id,
      q: `${loc}的${a.name}写的是 ${a.label}，刚才汇报中提到 ${b.label}，请核对这两个数值的来源和测试条件？`,
      ref: { doc: deck.id, file: deck.name, loc, quote: a.quote },
      other: { file: '本场汇报', loc: `第 ${talk.page + 1} 页`, quote: b.quote },
      hint: '先核对转写和材料版本，再说明样本、测试条件及采用的数值。',
      follow: '最终采用哪一次测量，依据是什么？',
    }
  }
  return null
}

// Match only metrics with an unambiguous value in BOTH decks. Planned targets,
// unlike units and changes in different directions must not be conflated.
export function revisionQuestion(before, after, version) {
  if (!before || !after || before.id === after.id) return null
  const scan = (doc, number) => {
    const values = new Map()
    for (const page of doc.pages) {
      for (const quote of page.text.split(/[。！？；\n]/)) {
        if (plans.test(quote)) continue
        for (const m of quote.matchAll(metricPattern)) {
          const [, metric, change, value, unit] = m
          const direction = /增加|提高|提升|上升/.test(change)
            ? 'up'
            : /节省|缩短|下降|降低|减少/.test(change)
              ? 'down'
              : 'level'
          const key = [metric, unit.replace('％', '%').toLowerCase(), direction].join('|')
          if (!values.has(key)) values.set(key, new Map())
          values.get(key).set(Number(value), {
            metric,
            label: value + unit,
            number,
            ref: {
              doc: doc.id,
              file: `V${number} · ${doc.name}`,
              loc: page.loc,
              quote: quote.slice(Math.max(0, m.index - 65), m.index + m[0].length + 65).trim(),
            },
          })
        }
      }
    }
    return values
  }
  const old = scan(before, version - 1)
  for (const [key, rows] of scan(after, version)) {
    const previous = old.get(key)
    if (previous?.size !== 1 || rows.size !== 1 || previous.has(rows.keys().next().value)) continue
    const a = previous.values().next().value,
      b = rows.values().next().value
    return {
      kind: 'revision',
      tag: '版本口径',
      ref: b.ref,
      other: a.ref,
      q: `V${a.number}（${a.ref.loc}）的${a.metric}为 ${a.label}，V${b.number}（${b.ref.loc}）为 ${b.label}。两次统计的口径有什么区别？`,
      hint: '核对两个版本的样本、日期和实验条件。数字不同本身不能证明有误。',
      follow: '本次汇报采用的是哪一次测量的结果？',
    }
  }
  return null
}

function comparisons(parts) {
  const seen = new Map()
  for (const ref of parts) {
    if (plans.test(ref.quote)) continue
    for (const [, name, change, value, unit] of ref.quote.matchAll(metricPattern)) {
      const direction = /增加|提高|提升|上升/.test(change)
        ? '升'
        : /节省|缩短|下降|降低|减少/.test(change)
          ? '降'
          : ''
      const key = [name, direction, unit.replace('％', '%')].join('|')
      const prev = seen.get(key)
      if (prev && prev.ref !== ref && prev.value !== Number(value)) {
        return {
          kind: 'compare',
          tag: '口径核对',
          ref: prev.ref,
          other: ref,
          q: `${prev.ref.file}${prev.ref.loc}为 ${prev.value}${unit}，${ref.file}${ref.loc}为 ${value}${unit}，这两处${name}的统计口径有什么区别？`,
          follow: '如果采用相同条件重新统计，两个结果能否直接比较？',
          hint: '核对时间、样本范围、计算方式和版本。若条件不同，注明适用范围，避免直接合并。',
        }
      }
      seen.set(key, { ref, value: Number(value) })
    }
  }
}

export function makeBank(parts, focus) {
  if (!parts.length) return []
  const rows = []
  function add(kind, tag, ref, q, follow, hint) {
    if (ref) rows.push({ kind, tag, ref, q, follow, hint })
  }
  // Prefer a concrete statement over a section heading or a future plan.
  function best(pattern) {
    let winner,
      max = -Infinity
    for (const ref of parts) {
      if (!pattern.test(ref.quote)) continue
      const score =
        Math.min(ref.quote.length, 50) +
        25 * amounts.test(ref.quote) -
        35 * plans.test(ref.quote) -
        50 * /^#/.test(ref.quote)
      if (score > max) {
        winner = ref
        max = score
      }
    }
    return winner
  }
  const matched = topics
    .map(([kind, tag, pattern, ...rest]) => [kind, tag, best(pattern), ...rest])
    .filter((r) => r[2])
  if (/市场/.test(focus[0]))
    matched.sort((a, b) => Number(/business|users/.test(b[0])) - Number(/business|users/.test(a[0])))
  const comparison = comparisons(parts)
  if (matched.length) add(...matched.shift())
  if (comparison) rows.push(comparison)
  const metric = best(amounts)
  if (metric) {
    const number = metric.quote.match(amounts)[0]
    add(
      'metric',
      plans.test(metric.quote) ? '目标验证' : '量化证据',
      metric,
      plans.test(metric.quote)
        ? `你们会如何验证“${number}”这个目标是否达标？`
        : `请解释“${number}”的统计口径，哪些样本被纳入或排除了？`,
      '如果换一组对象或改变对照条件，结果还成立吗？',
      '准备原始记录、样本选择标准、对照方法和可复算的结果。',
    )
  }
  const project = best(/我们|采用|通过|实现|系统|产品|方案|平台|工具|解决|帮助|提供/) || best(/./)
  if (!metric)
    add(
      'proof',
      '验证方案',
      best(/实验|测试|验证|效果|结果/) || project,
      '这项主张准备用什么可测量的指标验证？',
      '什么样的实验结果会让你们放弃当前方案？',
      '标明完成进度，给出对照对象、样本来源、指标和成功标准。',
    )
  // Use distinct snippets first, even if a sentence mentions several topics.
  const extra = matched.filter((row) => !rows.some((r) => r.ref === row[2] || r.other === row[2]))
  if (extra.length) add(...extra[0])
  const clause =
    project.quote
      .replace(/^#+\s*/, '')
      .split(/[，,。；！？]/)
      .find((s) => s.length >= 5) || project.quote
  const title = clause.length > 32 ? clause.slice(0, 31) + '…' : clause
  add(
    'innovation',
    focus[0],
    project,
    `从${focus[0]}看，“${title}”这部分与现有办法相比改进在哪里？`,
    '如果去掉这项改进，哪些结果会明显变化？',
    '选同一任务做前后对照，说明自己的贡献和局限。',
  )
  const weak = best(/风险|失败|不足|难以|异常|依赖|尚未|下一步/) || project
  add(
    'boundary',
    focus[1],
    weak,
    `从${focus[1]}看，哪种实际情况最容易让这一步失败？`,
    '请设计一次能复现它的现场测试。',
    '给出触发条件、可观察的现象和失败后的处理办法。',
  )
  add(
    'value',
    focus[2],
    best(/需求|用户|解决|痛点|目标/) || project,
    `如何向评委证明这部分的${focus[2]}？`,
    '团队目前最缺少什么证据？',
    '用一个实际使用案例，说明前后的变化及适用范围。',
  )
  return rows.slice(0, 5).map((row, i) => ({ ...row, id: i + 1 }))
}

export function mergeModelQuestions(rows, data) {
  const candidates = Array.isArray(data?.items) ? data.items : []
  return rows.map((row) => {
    // Comparisons must keep both excerpts. Never let a model silently remove a side.
    if (row.other) return row
    const x = candidates.find((x) => x?.id === row.id && x.quote === row.ref.quote)
    if (
      !x ||
      !['q', 'follow', 'hint'].every((k) => typeof x[k] === 'string' && x[k].trim() && x[k].length < 500)
    )
      return row
    return { ...row, q: x.q, follow: x.follow, hint: x.hint, generated: true }
  })
}

const uncertain =
  /还没|尚未|没(?:有)?(?:做|测|验证|对比|统计|记录|实验|数据|证据|考虑)|不知道|不确定|暂时没有|没想好|没试过|凭经验|不清楚|回头再|以后再|待验证/
const threshold = /阈值|相似度|置信度|分数线|门槛|低于|高于/
const test = /实测|记录|测量|对照|测试|实验|样本|验证集|数据集|访谈|统计|基线|日志/
const branches = [
  [
    'plan',
    uncertain,
    '验证缺口',
    '请给出一次最小验证，选什么对照、记录什么数据、什么结果算通过？',
    '补一份可复现实验记录，写清对照、指标和通过条件。',
  ],
  [
    'threshold',
    threshold,
    '阈值依据',
    '这个阈值是怎么定的？',
    '在同一验证集比较多个阈值，列出误拒、漏检和最终取值。',
  ],
  [
    'retrieval',
    /RAG|向量库|知识库|检索/i,
    '检索失效',
    '检索返回了看似相关的错误内容，怎么核验引用并决定是否拒答？',
    '补一个高相似度错检的反例，并说明如何拦截。',
  ],
  [
    'sample',
    /样本|学生|用户|受试者|参与者|招募|志愿者/,
    '样本偏差',
    '如何排除熟悉项目或自愿参与带来的样本偏差？',
    '补充招募渠道、纳入标准和未覆盖的人群。',
  ],
  [
    'baseline',
    /对照|相比|基线|提升|下降|缩短|减少|提高|降低/,
    '对照公平性',
    '哪些记录能验证两组的输入、时间和操作条件一致？',
    '准备同一条件下两组的原始记录，说明其他变量如何控制。',
  ],
  [
    'measurement',
    amounts,
    '数字复核',
    '可以现场举一条原始记录复算这个数字吗？',
    '准备一条可脱敏展示的原始记录和计算步骤。',
  ],
  [
    'privacy',
    /授权|权限|加密|脱敏|隐私|本地保存/,
    '权限边界',
    '如果用户撤销权限，怎样验证已经保存的中间副本也被处理了？',
    '补充数据生命周期和撤回授权后的验证步骤。',
  ],
  [
    'funding',
    /成本|定价|付费|收入|订阅/,
    '成本测算',
    '如果调用量增加一倍，哪些成本会随之变化？用一笔实际记录说明。',
    '列出每次使用的可变费用，并标明哪些仍为估算。',
  ],
  [
    'failure',
    /异常|降级|重试|失败|备用|离线/,
    '故障恢复',
    '进入备用流程时，怎样保证已经完成的操作不会丢失或重复执行？',
    '录制一次中断后恢复的过程，标出恢复前后的状态。',
  ],
]

function shortQuote(answer, pattern) {
  const clause =
    answer
      .split(/[。！？；\n]/)
      .find((x) => pattern?.test(x))
      ?.trim() || answer.trim()
  const start = Math.max(0, clause.search(pattern || /./) - 12)
  return clause.slice(start, start + 44)
}

export function assess(answer, topic, key) {
  const match = branches.find(([, pattern]) => pattern.test(answer))
  const missing = uncertain.test(answer) || /^(?:没有|不会|不懂|略|跳过)[。！!\s]*$/.test(answer)
  const future = plans.test(answer) || /准备|打算|将会|考虑在|拟用/.test(answer)
  const detail = !future && test.test(answer) && amounts.test(answer)
  const evidence = missing ? '待补验证' : future ? '验证计划' : detail ? '可核对' : '建议细化'
  const reason = missing
    ? '回答中明确保留了待验证事项。'
    : future
      ? '这是一项计划，尚需补充执行结果。'
      : detail
        ? '同时提到验证方式与数字，仍需对照原始记录。'
        : '未同时匹配到验证方式和量化记录，可用实例补充。'
  const followHint = branches.find((b) => b[0] === key)?.[4]
  return {
    evidence,
    reason,
    quote: shortQuote(answer, match?.[1]),
    hint:
      missing || future
        ? followHint || topic.hint
        : detail
          ? '备好对应的原始记录，注明时间、版本和适用条件。'
          : match?.[4] || topic.hint,
  }
}

export function firstQuestion(items, judge, selection, intro) {
  const byKind = (kinds) => items.find((x) => kinds.includes(x.kind))
  let row = items.find((x) => x.id === Number(selection))
  if (!row && judge === '投资人') row = byKind(['business', 'users', 'value'])
  if (!row && judge === '严厉评委') row = byKind(['compare', 'metric', 'proof'])
  if (!row) {
    const topic = topics.find(
      ([kind, , pattern]) => pattern.test(intro) && items.some((x) => x.kind === kind),
    )
    if (topic) row = byKind([topic[0]])
  }
  row ||= items[0]
  return { row, q: row.q, label: row.tag, key: 'open', model: row.generated }
}

export function nextQuestion(previous, answer, log, judge) {
  const row = previous.row
  const used = new Set(log.map((l) => l.question?.key))
  const variants = [...branches]
  if (judge === '投资人')
    variants.splice(
      1,
      0,
      branches.find((b) => b[0] === 'funding'),
    )
  // If the opening already challenged retrieval, go beyond the same failure case.
  if (row.kind === 'retrieval') used.add('retrieval')
  const branch = variants.find(([key, pattern]) => !used.has(key) && pattern.test(answer))
  let [key, pattern, label, q] = branch || []
  if (!branch) {
    const fallback = [
      ['deepen', '深入追问', row.follow],
      ['case', '现场举例', '请用一个具体输入，逐步解释处理过程和最后的输出。'],
      ['limit', '适用边界', '哪个反例可能推翻刚才的结论，遇到时如何调整？'],
      ['verify', '独立复核', '如果另一组同学要复现这项结果，最少需要拿到哪些材料？'],
      ['next', '取舍判断', '只剩一周时间，你会优先验证什么？'],
    ].find(([k, , text]) => !used.has(k) && text !== previous.q)
    ;[key, label, q] = fallback
  }
  const anchor = shortQuote(answer, pattern)
  return { row, key, label, q, anchor }
}
