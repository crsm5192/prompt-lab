// Text checks guide format correction and budget rewrites; they do not score the generated image.
import { measureLength, promptBudget } from './engine.js'
const unquoted = (s) => String(s || '').replace(/"[^"]*"|“[^”]*”/g, '')
const requestText = (task) => unquoted(['brief', 'source', 'feedback', 'note', 'hardNote', 'base'].map((k) => task[k] || '').join('\n'))
const label = (s) => s.trim().toLowerCase().replace(/^\((.*?)(?::[\d.]+)?\)$/, '$1').replace(/_/g, ' ')

function wantsTags(text) {
  return /(?:只要|仅用|只用|使用|用|输出).{0,10}(?:tag\s*串|标签串|英文标签)|\b(?:use|only|as|output)\s+(?:an?\s+|english\s+)?tags?\b/i.test(text)
    && !/(?:不要|不用|避免)\s*(?:英文\s*)?(?:tag\s*串|标签串)|\b(?:no|without|avoid)\s+(?:english\s+)?tags?\b/i.test(text)
}

export function reviewPrompt(result, family, task = {}) {
  const kind = family?.kind
  const issues = []
  const positive = String(result.positive || '')
  const structured = kind === 'NL+layout' && positive.trim().startsWith('{')
  const text = unquoted(positive)
  const request = requestText(task)
  const mode = task.mode || 'gen'
  const optimize = ['gen', 'refine'].includes(mode)
  const compact = optimize || mode === 'iterate'
  const tokens = typeof result.length?.value === 'number' ? result.length.value
    : (measureLength(positive, family)?.value || 0)
  const budget = promptBudget(family, mode, positive)
  const exceeded = compact && budget !== null && tokens > budget
  const reviewed = () => ({ valid: !issues.length, issues, scope: 'text', approximateTokens: structured ? null : tokens,
    targetMax: budget, budget: budget === null ? null : { maxTokens: budget, exceeded, enforced: mode === 'iterate' } })
  // Iteration preserves scene facts while repacking its wording; reverse remains faithful.
  if (exceeded) {
    issues.push(`正文约 ${tokens} token，超过本次${mode === 'iterate' ? '迭代输出上限' : '简洁生成目标'} ${budget}；保留所有指定信息与本轮反馈，重新组织完整正文，合并重复描述并压缩修饰，不截断正文`)
  }
  if (!['tag+NL', 'NL+layout'].includes(kind) && mode !== 'iterate') return reviewed()
  const sentences = text.split(/(?<=[.!?])\s+/).map((s) => s.trim().toLowerCase()).filter((s) => s.length > 20)
  if (!structured && compact && new Set(sentences).size < sentences.length) issues.push('自然语言出现重复句，合并为一次描述并保留不同的动作和人物信息')
  if (['tag+NL', 'tag'].includes(kind) && compact) {
    const tags = positive.split('\n')[0].split(',').map(label).filter(Boolean)
    if (new Set(tags).size < tags.length) issues.push('基础标签行有完全重复的标签，同一锚点只保留一次')
  }
  if (!['tag+NL', 'NL+layout'].includes(kind)) return reviewed()
  if (kind === 'NL+layout' && optimize && !structured && !wantsTags(request) && !/[A-Za-z][^.!?\n]{8,}[.!?]/.test(text)) {
    issues.push('普通 MOSS 场景使用完整英文画面描述；仅在用户要求 tag 串时输出标签')
  }
  if (structured && /(?:不要|不用|不使用|无需)\s*Layout|\b(?:no|without|avoid)\s+Layout\b/i.test(request)) {
    issues.push(wantsTags(request) ? '用户已排除 Layout 并要求 tag 串，本次应返回英文标签，不添加坐标' : '用户已排除 Layout，本次应返回普通英文画面描述，不重排元素或添加坐标')
  }

  // Do not compare framing or support across different panels or different people.
  const single = /\b(?:solo|1girl|1boy|a dancer|a woman|an adult (?:female|male|woman|man))\b|一名|一个|单人|独舞|独自/i.test(text + '\n' + request)
  const multiple = /\b(?:[2-9](?:girls|boys)|[2-9]\s+(?:women|men|people)|two|three|four|couple|group|diptych|panels?|collage)\b|两人|双人|多人|另一个|另一人|分格|拼贴/i.test(text + '\n' + request)
  if (!structured && optimize && single && !multiple) {
    if (/\bfull[- ]body\b/i.test(text) && /\b(?:half[- ]body|waist[- ]up|head[- ]and[- ]shoulders|cropped at (?:the )?waist)\b/i.test(text)) {
      issues.push('同一人物同时出现全身与半身景别，按用户要求保留一个自洽景别')
    }
    if (/\b(?:airborne|mid[- ]air|leaping|leaps?|jumping)\b/i.test(text)
      && /\bboth(?:\s+bare)?\s+feet\s+(?:(?:are|remain|rest|resting|firmly|naturally|flat|flatly|planted)\s+){0,4}(?:on|against|touching)\s+(?:the\s+)?(?:floor|ground|stage)\b/i.test(text)) {
      issues.push('同一瞬间既腾空又双脚接地，保留用户要求的动作状态与相应支撑关系')
    }
  }
  return reviewed()
}
