// Exact decimal inputs avoid classifying 34.99999999999 as below a 35% claim.
// Every measurement is a pair. The denominator stays positive for every subset.
const scale = 1_000_000n
function decimal(text, label) {
  const value = String(text).trim()
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(value)) throw Error(label + '请填非负数，最多 12 位整数、6 位小数。')
  const [integer, fraction = ''] = value.split('.')
  return BigInt(integer) * scale + BigInt(fraction.padEnd(6, '0'))
}

export const trialSample = `样本,原耗时,新耗时
A01,100,82
A02,100,85
A03,100,79
A04,100,81
A05,100,76
A06,100,80
A07,100,70
A08,300,97`

export function parsePairs(csv) {
  const rows = [],
    ids = new Set()
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/)
  let first = true
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    const fields = line.split(/[\t,，]/).map((x) =>
      x
        .trim()
        .replace(/^"([^"]*)"$/, '$1')
        .trim(),
    )
    if (fields.length !== 3) throw Error(`第 ${i + 1} 行需要三列，依次为样本编号、原值、新值。`)
    const [id, before, after] = fields
    if (first && /^(样本|编号|序号|id|sample|case)/i.test(id) && !/\d/.test(before + after)) {
      first = false
      continue
    }
    first = false
    const where = `第 ${i + 1} 行：`
    if (!id || id.length > 60 || ids.has(id)) throw Error(where + '编号需唯一，长度 1 至 60 字。')
    const base = decimal(before, where + '原值')
    const next = decimal(after, where + '新值')
    if (!base) throw Error(where + '原值必须大于 0。')
    ids.add(id)
    rows.push({ id, base, next, before, after, line: i + 1 })
    if (rows.length > 5000) throw Error('单次最多核验 5000 对记录。')
  }
  if (rows.length < 2) throw Error('至少需要两对记录。')
  return rows
}

export function audit(csv, target, direction = 'down') {
  const rows = parsePairs(csv)
  const limit = decimal(target, '目标百分比')
  const sign = direction === 'down' ? -1n : 1n
  if (!['up', 'down'].includes(direction) || (sign < 0 && limit > 100n * scale))
    throw Error('降幅目标不能超过 100%。')
  let totalBase = 0n,
    totalNext = 0n,
    margin = 0n
  // For any subset the threshold test is the sign of its sum of margins.
  for (const r of rows) {
    totalBase += r.base
    totalNext += r.next
    r.margin = sign * (r.next - r.base) * 100n * scale - limit * r.base
    margin += r.margin
  }
  const passes = margin >= 0n
  function rate(base, next) {
    return (100 * Number(sign * (next - base))) / Number(base)
  }
  const actual = rate(totalBase, totalNext)
  // Remove the largest supporting contributions first. For any fixed deletion
  // count this is the worst possible remaining margin, hence the first flip
  // is globally minimal. Ties use the original row order.
  const ranked = [...rows].sort((a, b) => {
    if (a.margin === b.margin) return a.line - b.line
    return a.margin > b.margin === passes ? -1 : 1
  })
  const remove = []
  let b = totalBase,
    n = totalNext,
    remaining = margin
  for (const r of ranked.slice(0, -1)) {
    b -= r.base
    n -= r.next
    remaining -= r.margin
    remove.push(r.id)
    if (remaining >= 0n !== passes) break
  }
  const flip = remaining >= 0n !== passes ? { ids: remove, rate: rate(b, n) } : null
  const influences = rows
    .map((r) => {
      const omitted = rate(totalBase - r.base, totalNext - r.next)
      return {
        id: r.id,
        before: r.before,
        after: r.after,
        line: r.line,
        omitted,
        delta: omitted - actual,
        passes: margin - r.margin >= 0n,
      }
    })
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.line - y.line)
  return {
    passes,
    actual,
    flip,
    target: String(target),
    direction,
    influences,
    meanBase: Number(totalBase) / Number(scale) / rows.length,
    meanNext: Number(totalNext) / Number(scale) / rows.length,
    meanOfRates: rows.reduce((x, r) => x + rate(r.base, r.next), 0) / rows.length,
  }
}

export function formatRate(value) {
  return Number(value.toFixed(6)).toLocaleString('zh-CN', { maximumFractionDigits: 6 }) + '%'
}
export function auditQuestion(result, ref) {
  const { passes, target, flip, direction, influences } = result
  const name = direction === 'down' ? '降幅' : '增幅'
  const effect = flip
    ? `最少移去 ${flip.ids.length} 对记录，结论就会改变（${flip.ids.slice(0, 3).join('、')}${flip.ids.length > 3 ? ' 等' : ''}，重算为 ${formatRate(flip.rate)}）。`
    : '保留任意非空子集，是否达标的结论都一样。'
  const q =
    passes && flip
      ? `这 ${influences.length} 对记录能支撑 ${target}% 的${name}吗？结果对哪些样本最敏感？`
      : `如何用这 ${influences.length} 对记录核验 ${target}% 的${name}？请说明采用的口径和结果。`
  return {
    kind: 'audit',
    tag: '实验复算',
    ref,
    q,
    effect,
    follow: '如果换一批样本，如何检验这个结果是否稳定？',
    hint: '说明样本的纳入条件、计算口径和异常值处理。移除记录只做敏感性分析，请保留完整数据。',
  }
}

// Generate a reproducible challenge tied to a particular calculation, even
// when a model is enabled. A different number might be a different cohort.
export function challenge(result, answer, used) {
  const { actual, meanOfRates, influences, flip, target } = result
  const top = influences[0]
  const mentions = [...answer.matchAll(/-?\d+(?:\.\d+)?\s*[%％]/g)]
  const known = [actual, meanOfRates, Number(target), top.omitted, flip?.rate].filter(Number.isFinite)
  const unknown = mentions.find(([value]) => {
    const precision = value.split(/[％%]/)[0].trim().split('.')[1]?.length || 0
    return !known.some((n) => Math.abs(n - parseFloat(value)) <= 0.5 / 10 ** precision + 1e-10)
  })
  const reminder = `全量均值口径为 ${formatRate(actual)}，逐对等权口径为 ${formatRate(meanOfRates)}。`
  const cite = answer.slice(0, 50)
  if (unknown && !used.has('number')) {
    return {
      key: 'number',
      label: '数字溯源',
      anchor: unknown[0],
      q: `${reminder}你提到的 ${unknown[0]} 用的是哪批数据和哪种算法？`,
      warning: `提到 ${unknown[0]}，与当前核对的几个口径未匹配。请补充计算依据。`,
    }
  }
  if (!used.has('influence') && Math.abs(top.delta) > 0.000001 && !/移去|移除|去掉|剔除/.test(answer))
    return {
      key: 'influence',
      label: '单个样本的影响',
      anchor: cite,
      q: `只移去 ${top.id}，结果从 ${formatRate(actual)} 变为 ${formatRate(top.omitted)}。为什么这条记录的影响这么大？`,
    }
  if (!used.has('weight') && Math.abs(actual - meanOfRates) > 0.000001)
    return { key: 'weight', label: '统计口径', anchor: cite, q: `${reminder}哪个更能代表典型用户，为什么？` }
  if (!used.has('sensitivity') && flip)
    return {
      key: 'sensitivity',
      label: '结论稳定性',
      anchor: cite,
      q: `最少移去 ${flip.ids.length} 对就会改变达标结论。如何事先规定样本纳入标准，避免挑选有利数据？`,
    }
  return null
}
