// A pause only starts a check. Completion must come from the current words.
const compact = (text) => String(text || '').replace(/[\s，。！？、；：,.!?;:“”"'…~～]/g, '')
const filler = /^(?:嗯|呃|额|啊|那个|这个|然后|就是说|好|可以了|谢谢)+$/
const unfinished = /(?:首先|第一点|还有|例如|比如说?|也就是说|接下来|下一页|下一步|然后|其次|另外|下面|但是|不过|所以|因为|由于|包括|以及|分别是|主要是|就是|分为|第一|的原因是|我想一下|让我想想|稍等一下|没说完|还没讲完|[嗯呃额])$/
const preamble = /^(?:(?:好|好的|首先|非常)?(?:感谢|谢谢)(?:这位|各位)?(?:老师|评委|评委老师)(?:您|你)?(?:的)?(?:提问|问题|指正|建议|提醒)|(?:这个|您的|你们的)问题(?:问得)?很好|(?:我|我们)(?:来|先)?回答一下(?:这个问题)?)$/
const partialTalk = /(?:第[一二三四五六七八九十0-9]+(?:个)?(?:部分|章|节|点|模块)|这个模块|这部分|这一页|这一章|这一部分|本页|这一节|本环节|这块内容).{0,12}(?:完毕|结束|到这里|讲完了?)$/
const closing = /(?:汇报|报告|陈述|介绍|讲解|演讲)(?:就)?(?:到此结束|到这里|完毕|结束了?)$|(?:以上|这)(?:就是|是)(?:我|我们|我们团队)的(?:全部)?(?:汇报|报告|介绍|分享|全部内容)$|(?:谢谢|感谢)(?:各位)?(?:老师|评委|大家)(?:老师)?(?:们)?(?:的)?(?:聆听|倾听|指导|观看)?$|(?:请|欢迎)(?:各位)?(?:老师|评委)(?:老师)?(?:提问|指正|批评指正)$|(?:请)?进入问答(?:环节)?$/
const answered = /(?:回答|作答|答复)(?:就)?(?:到此结束|到这里|完毕|结束了?)$|(?:以上|这)(?:就是|是)(?:我|我们)的(?:全部)?回答$|(?:请问)?下一题$|(?:谢谢|感谢)(?:各位)?(?:老师|评委)(?:老师)?$/
const shortAnswer = /^(?:是的?|不是|对的?|不对|没有|可以|不可以|不知道|不清楚|暂时不知道|不确定|没做过|跳过本题|\d+(?:人|次|组|个|%|％|秒|毫秒|条|份)?)$/
const finalTalk = /(?:汇报|报告|陈述|演讲|介绍|展示|讲解)(?:就|已经)?(?:说完|结束|完成|到此|到这里|到这儿|完毕)(?:了|啦|吧|谢谢)?$|(?:我|我们)(?:就|已经)?(?:讲完|介绍完|说完)(?:了|啦)?$|(?:接下来|现在)?(?:可以|请)?(?:开始|进入)(?:评委)?(?:提问|问答)(?:环节)?$/
const finalAnswer = /(?:回答|作答|答复|解答|说|答)(?:就|已经)?(?:结束|完成|完毕|到此|到这里|完)(?:了|啦|吧)?(?:各位)?(?:评委|老师)?$|(?:换|请|进入)?下一(?:个问题|道题|问)$/
const summary = /综上|总之|最后我们|以上就是|总结一下|综上所述|总体来看|最后一点|最终结果|汇报至此/

export function checkPause({ phase, tail, quietMs, spokenMs, elapsedMs, lastPage, overdue, chapter, cloud }) {
  const words = compact(tail)
  if (!['talk', 'answer'].includes(phase) || !words || filler.test(words) ||
      spokenMs < 180) return 'hold'
  const talk = phase === 'talk'
  if (preamble.test(words) || (talk && !chapter && partialTalk.test(words)) ||
      /(?:尚未|还没|没有|不要|并未|并非|不能|不想|还不能|仍未)(?:结束|讲完|说完|汇报|回答|报告|进入问答)/.test(words.slice(-15))) return 'hold'
  const ending = words.replace(/[嗯呃额啊]+$/, '')
  const explicit = talk ? closing.test(ending) || finalTalk.test(ending) : answered.test(ending) || finalAnswer.test(ending)
  if (explicit) return quietMs >= 700 ? 'explicit' : 'hold'
  if (/(?:让我|容我|我再|我先|我需要)?(?:想一想|想想|思考一下|想一下|查一下|看一下资料|找一下数据|稍等一下|稍等|请稍候|等一下|还没说完|还没讲完)(?:啊|吧|谢谢)?$/.test(words)) return 'hold'
  if (unfinished.test(words) || /[，、,：:…]\s*$/.test(tail)) return 'hold'
  if (talk) {
    if (words.length < 12 || spokenMs < 2000) return 'hold'
    if (cloud && quietMs >= (lastPage || chapter || overdue ? 2200 : 3300)) return 'judge'
    // A normal pause between slides is never sufficient to leave the presentation.
    if (summary.test(words.slice(-70)) && words.length >= 24 && quietMs >= 3300) return 'local'
    if ((chapter || lastPage || overdue) && elapsedMs >= 8500 && spokenMs >= 4500 &&
        words.length >= 26 && quietMs >= 6500) return 'local'
    // A long presentation can end before the deck does, for example when
    // the remaining slides are references. Never shortcut an unfinished clause.
    if (elapsedMs >= 40000 && spokenMs >= 15000 && words.length >= 60 &&
        /[。！？.!?]$/.test(tail.trim()) && quietMs >= 9000) return 'local'
    return 'hold'
  }
  const short = shortAnswer.test(words) || /^(?:是的|不是|没有|可以|不可以|对的|不对|不行|能|不能|知道|会|不会|是|对)[啊呀的呢]?$/.test(words)
  if (!short && words.length < 4) return 'hold'
  if (cloud && quietMs >= 1450) return 'judge'
  if (quietMs >= (short || words.length >= 10 ? 2750 : 4000)) return 'local'
  return 'hold'
}

// The judge may take longer than the pause between two people in a room.
// Commit a clear local ending without throwing away the pending question.
export function localDeadline(input) {
  for (const quietMs of [2750, 3300, 4000, 6500, 9000]) {
    const elapsedMs = input.elapsedMs + Math.max(0, quietMs - input.quietMs)
    if (checkPause({ ...input, quietMs, elapsedMs, cloud: false }) === 'local') return quietMs
  }
  return Infinity
}

export function confirmedTurn(result, tail) {
  const decision = result?.handoff
  if (!['new', 'follow', 'finish'].includes(result?.action) || decision?.status !== 'done' || typeof decision.quote !== 'string') return false
  const normalize = (s) => String(s || '').replace(/\s/g, '').replace(/[。！？!?.，,]+$/, '')
  const quote = normalize(decision.quote)
  const text = normalize(tail)
  return quote.length >= Math.min(4, text.length) && quote.length <= 65 && !!text && text.endsWith(quote)
}

// Guard late model responses and the last audio batch flushed by AudioWorklet.
// Never send two cloud checks for the same recognized utterance.
export class TurnGuard {
  constructor() {
    this.epoch = 0
    this.pending = null
    this.checked = -1
  }
  cancel() {
    this.epoch++
    this.pending?.controller.abort()
    this.pending = null
  }
  begin(seq) {
    if (this.pending || this.checked === seq) return null
    const ticket = { seq, epoch: this.epoch, controller: new AbortController() }
    this.pending = ticket
    return ticket
  }
  current(ticket) {
    return this.pending === ticket && this.epoch === ticket.epoch && !ticket.controller.signal.aborted
  }
  finish(ticket, consumed = true) {
    if (!this.current(ticket)) return
    if (consumed) this.checked = ticket.seq
    this.pending = null
  }
}
