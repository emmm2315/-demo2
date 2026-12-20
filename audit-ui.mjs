import { audit, trialSample, formatRate, auditQuestion, challenge } from './audit.mjs'
import { excerpts } from './evidence.mjs'
const $ = (id) => document.getElementById(id)
const escape = (s) =>
  String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
let active = null

export function trialChallenge(answer, log = []) {
  return active && challenge(active.result, answer, new Set(log.map((l) => l.question.key)))
}
export function unlinkReference() {
  if (active) active.ref = freeTarget(active.result)
}
function freeTarget(result) {
  return {
    blockIndex: -1,
    quote: `以${result.influences.length} 对记录，验证${result.direction === 'down' ? '降幅' : '增幅'}是否达到 ${result.target}%。`,
    file: '配对记录',
    loc: '自设目标',
  }
}

export function assignAudit(ref = null) {
  active = ref ? { ref, result: audit(trialSample, 35), csv: trialSample } : null
  badge()
}
function badge() {
  $('audit-name').textContent = active
    ? '已核验 ' + active.result.influences.length + ' 对记录 · ' + formatRate(active.result.actual)
    : '用原始数据核验项目结论'
  $('audit-action').textContent = active ? '查看复算' : '添加数据'
  $('audit-entry').classList.toggle('attached', !!active)
  $('audit-name').title = active ? '已添加一组实验数据，可修改或移除。' : ''
}
export function getAuditQuestion() {
  if (!active) return null
  const { ref, result } = active
  return { ...auditQuestion(result, ref), id: 1, audit: true }
}
export function summaryText() {
  if (!active) return ''
  const { result: r } = active
  return `按均值计算的${r.direction === 'down' ? '降幅' : '增幅'} ${formatRate(r.actual)}，门槛 ${r.target}%（${r.passes ? '达到' : '未达到'}）。逐对平均 ${formatRate(r.meanOfRates)}。${getAuditQuestion().effect}`
}
function renderOutput(r, selected = 0) {
  const { actual, meanBase, meanNext, meanOfRates, flip, influences, target, passes, direction } = r
  const example = influences[selected] || influences[0]
  const label = direction === 'down' ? '降幅' : '增幅'
  const max = Math.max(0.000001, ...influences.map((x) => Math.abs(x.delta)))
  const first = flip?.ids.slice(0, 8).map(escape).join('、')
  return `<div class="numbers">
    <span>均值的${label}<b>${formatRate(actual)}</b><small>${passes ? '已达到' : '未达到'} ${escape(target)}%</small></span>
    <span>逐对${label}的平均值<b>${formatRate(meanOfRates)}</b><small>每个样本等权重</small></span>
  </div>
  <p class="sensitivity">${
    flip
      ? `最少移去 <b>${flip.ids.length} 对</b>，达标结论就会改变。移去 ${first}${flip.ids.length > 8 ? ' 等样本' : ''} 后，${label}变为 <b>${formatRate(flip.rate)}</b>。`
      : '任意保留至少一对记录，达标结论都不变。'
  }</p>
  <div class="row"><b>逐个移去样本</b><small>按影响大小排序</small></div>
  <div class="sweep" aria-label="移去单个样本后的变化">
    ${influences
      .slice(0, 100)
      .map(
        (x, i) => `<button type="button" data-probe="${i}" aria-pressed="${i === selected}">
    <span>${escape(x.id)}</span><span class="bar"><span style="width:${(100 * Math.abs(x.delta)) / max}%"></span></span>
    <b>${x.delta > 0 ? '+' : ''}${Number(x.delta.toFixed(3))} 个百分点</b></button>`,
      )
      .join('')}
  </div>
  <p class="probe" aria-live="polite">${probeText(example)}</p>
  <details><summary>如何算出这些数？</summary>
    <p>共 ${influences.length} 对，原值均值 ${Number(meanBase.toFixed(5))}，新值均值 ${Number(meanNext.toFixed(5))}。主口径先求两列均值，再以原均值为基准算变化率。第二种口径先求每一对的变化率，再取平均。</p>
    <p>把每对数据对门槛的贡献排序，依次移去最支持当前结论的记录，第一次翻转就是最少移除数。达标含等于，按输入精度比较，百分比显示至多六位小数。</p>
    ${flip?.ids.length > 8 ? `<p>一组最小集合　${flip.ids.map(escape).join('、')}</p>` : ''}
    <p>这是敏感性分析，不是删除样本的建议。请核对两列是否使用相同单位和同一批对象。${influences.length > 100 ? '上方显示影响最大的 100 对。' : ''}</p>
  </details>`
}
function probeText(x) {
  return `原表第 ${x.line} 行 · ${escape(x.id)}　${x.before} → ${x.after}。单独移去后为 ${formatRate(x.omitted)}，${x.passes ? '仍可达标' : '未达标'}。`
}
export function openAudit(blocks, readOnly = false) {
  const refs = excerpts(blocks)
    .filter((x) => /\d+(?:\.\d+)?\s*[%％]/.test(x.quote))
    .slice(0, 150)
  const index = refs.findIndex((x) => x.quote === active?.ref.quote && x.blockIndex === active.ref.blockIndex)
  const selected = index >= 0 ? index : refs.length && !active ? 0 : -1
  const dialog = $('audit')
  const ref = refs[selected]
  dialog.innerHTML = `<div class="row dialog-head"><h2>实验数据核验</h2><button id="hide-audit" type="button" class="icon-close" aria-label="关闭">×</button></div>
    <div class="audit-layout">
    <div class="measure">
      <label>核验依据<select id="anchor" ${readOnly ? 'disabled' : ''}>
        <option value="-1">自设目标 · 不绑定原文</option>
        ${refs.map((x, i) => `<option value="${i}">${escape(x.file + ' · ' + x.loc + '　' + x.quote)}</option>`).join('')}
      </select></label>
      <p id="ref-preview"></p>
      <div class="row criteria">
        <label>比较方向<select id="direction" ${readOnly ? 'disabled' : ''}><option value="down">降低至少</option><option value="up">提高至少</option></select></label>
        <label>门槛（%）<input id="target" inputmode="decimal" maxlength="18" ${readOnly ? 'readonly' : ''}></label>
      </div>
      <div class="row"><b>配对记录</b>${
        readOnly
          ? ''
          : `<button type="button" id="csv-load" class="link">导入 CSV</button>
        <input type="file" hidden id="csv-file" accept=".csv,.tsv,.txt"><button type="button" class="link" id="sample-pairs">填入示例</button>`
      }</div>
      <textarea aria-label="配对数据" id="pairs" maxlength="500000" spellcheck="false" ${readOnly ? 'readonly' : ''} placeholder="样本,原值,新值&#10;A01,100,82&#10;A02,100,76"></textarea>
      <small>每行一个样本，原值需大于零。可从表格粘贴三列，或导入 UTF-8 CSV。最多 5000 对。</small>
    </div>
    <div id="out" aria-live="polite"></div></div>
    ${
      readOnly
        ? ''
        : `<div class="row dialog-foot">${active ? '<button id="remove-pairs" class="link">移除核验</button>' : ''}
    <button type="button" id="attach">加入题库</button></div>`
    }`
  $('anchor').value = String(selected)
  const limitFrom = (ref) => ref?.quote.match(/(\d+(?:\.\d+)?)\s*[%％]/)?.[1]
  const directionFrom = (ref) => (/降低|下降|降幅|缩短|减少|节省/.test(ref?.quote || '') ? 'down' : 'up')
  $('target').value = active?.result.target || limitFrom(ref) || '35'
  $('direction').value = active?.result.direction || (ref ? directionFrom(ref) : 'down')
  $('pairs').value = active?.csv || ''
  let result
  function recalculate() {
    const chosen = refs[+$('anchor').value]
    const custom =
      chosen && (+limitFrom(chosen) !== +$('target').value || directionFrom(chosen) !== $('direction').value)
    $('ref-preview').textContent = custom
      ? '门槛或方向已更改，将改用自设目标，不再绑定原句。'
      : chosen?.quote || '按下方门槛做独立实验。'
    result = null
    try {
      result = audit($('pairs').value, $('target').value, $('direction').value)
      $('out').innerHTML = renderOutput(result)
    } catch (err) {
      $('out').innerHTML =
        `<div class="data-empty"><b>${$('pairs').value.trim() ? '请核对输入' : '准备一组前后对照'}</b>
       <p>${$('pairs').value.trim() ? escape(err.message) : '填入样本后，这里会实时比较两种统计口径，并找出至少移去多少对记录会改变结论。'}</p></div>`
    }
    if ($('attach')) $('attach').disabled = !result
  }
  $('out').onclick = (e) => {
    const el = e.target.closest('[data-probe]')
    if (!el || !result) return
    $('out')
      .querySelectorAll('[data-probe]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b === el)))
    $('out').querySelector('.probe').innerHTML = probeText(result.influences[+el.dataset.probe])
  }
  if (!readOnly) {
    $('anchor').onchange = () => {
      const ref = refs[+$('anchor').value]
      if (ref) {
        $('target').value = limitFrom(ref)
        $('direction').value = directionFrom(ref)
      }
      recalculate()
    }
    for (const id of ['target', 'direction', 'pairs']) $(id).oninput = recalculate
    $('csv-load').onclick = () => $('csv-file').click()
    $('csv-file').onchange = async (e) => {
      const f = e.target.files[0]
      if (!f) return
      try {
        if (f.size > 500000) throw Error()
        const value = new TextDecoder('utf-8', { fatal: true }).decode(await f.arrayBuffer())
        if (e.target !== $('csv-file')) return
        $('pairs').value = value
        recalculate()
      } catch {
        $('ref-preview').textContent = '导入失败。请选择小于 500 KB 的 UTF-8 文本。'
      }
      e.target.value = ''
    }
    $('sample-pairs').onclick = () => {
      $('pairs').value = trialSample
      $('anchor').value = '-1'
      $('direction').value = 'down'
      $('target').value = '35'
      recalculate()
    }
    $('attach').onclick = () => {
      recalculate()
      if (!result) return
      const chosen = refs[+$('anchor').value]
      const valid =
        chosen && +limitFrom(chosen) === +result.target && directionFrom(chosen) === result.direction
      active = { csv: $('pairs').value, result, ref: valid ? chosen : freeTarget(result) }
      badge()
      dialog.close()
    }
    if ($('remove-pairs'))
      $('remove-pairs').onclick = () => {
        assignAudit()
        dialog.close()
      }
  }
  $('hide-audit').onclick = () => dialog.close()
  recalculate()
  dialog.showModal()
}
