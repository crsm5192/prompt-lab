// Text checks guide format correction and budget rewrites; they do not score the generated image.
import { measureLength, promptBudget } from './engine.js'
const unquoted = (s) => String(s || '').replace(/"[^"]*"|“[^”]*”|「[^」]*」|『[^』]*』/g, '')
const requestText = (task) => unquoted(['brief', 'source', 'feedback', 'note', 'hardNote', 'base'].map((k) => task[k] || '').join('\n'))
const label = (s) => s.trim().toLowerCase().replace(/^\((.*?)(?::[\d.]+)?\)$/, '$1').replace(/_/g, ' ')

const NEGATIVE_LEAK_PATTERNS = [
  /\b(?:no|without)\s+(?:any\s+)?(?:visible|exposed|bare|extra|stray)\s+[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\b/i,
  /\b(?:no|without)\s+(?:any\s+)?(?:[a-z][a-z-]*\s+){1,3}(?:are\s+|is\s+)?(?:visible|exposed|showing|seen|peeking(?:\s+out)?)\b/i,
  /\bwithout\s+(?:any\s+)?(?:exposing|showing|revealing|displaying|wearing)\s+(?:her\s+|his\s+|their\s+|the\s+|any\s+)?[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\b/i,
  /\bnot\s+(?:exposing|showing|revealing)\s+(?:any\s+|her\s+|his\s+|their\s+|the\s+)?(?:bare\s+)?[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\b/i,
  /\b(?:free\s+of|devoid\s+of)\s+(?:any\s+)?[a-z][a-z-]*(?:\s+[a-z][a-z-]*)?\b/i,
  /\b(?:hiding|concealing|obscuring|covering|enclosing)\s+(?:all\s+)?(?:of\s+)?(?:her\s+|his\s+|their\s+|the\s+|both\s+)?(?:bare\s+)?(?:toes?|fingertips?|toenails?|fingernails?)\b/i,
  /\b(?:unexposed|hidden|concealed)\s+(?:toes?|fingers?|fingertips?|toenails?|fingernails?)\b/i,
  /\b(?:bare\s+)?(?:toes?|fingertips?|toenails?|fingernails?)\s+(?:are|is|remain|stay)\s+(?:(?:completely|fully|entirely|wholly)\s+)?(?:not\s+(?:visible|exposed|showing|seen)|never\s+(?:visible|exposed|showing|seen)|unseen|hidden|concealed|covered|obscured|enclosed|out\s+of\s+sight)\b/i,
]

function findNegativeLeak(text) {
  for (const pattern of NEGATIVE_LEAK_PATTERNS) {
    const match = text.match(pattern)
    if (match) return match[0].trim()
  }
  return null
}

function forbidsToes(reqText) {
  return /(?:不|勿|别|莫|禁止|不要|不许|避免|无|没|未)[^\n，。；,;.!?]{0,6}(?:露|出|见|画|显示|看见|露出)?[^\n，。；,;.!?]{0,4}(?:脚趾|足趾)|\b(?:no|without|hide|avoid)\s+(?:any\s+|bare\s+|visible\s+|exposed\s+)?toes?\b/i.test(reqText)
}

function wantsTags(text) {
  return /(?:只要|仅用|只用|使用|用|输出).{0,10}(?:tag\s*串|标签串|英文标签)|\b(?:use|only|as|output)\s+(?:an?\s+|english\s+)?tags?\b/i.test(text)
    && !/(?:不要|不用|避免)\s*(?:英文\s*)?(?:tag\s*串|标签串)|\b(?:no|without|avoid)\s+(?:english\s+)?tags?\b/i.test(text)
}

export function reviewPrompt(result, family, task = {}) {
  const kind = family?.kind
  const issues = []
  const advisories = []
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
  const reviewed = () => ({ valid: !issues.length, issues, advisories, scope: 'text', approximateTokens: structured ? null : tokens,
    targetMax: budget, budget: budget === null ? null : { maxTokens: budget, exceeded, enforced: mode === 'iterate' } })
  // Iteration preserves scene facts while repacking its wording; reverse remains faithful.
  if (exceeded) {
    issues.push(`正文约 ${tokens} token，超过本次${mode === 'iterate' ? '迭代输出上限' : '简洁生成目标'} ${budget}；保留所有指定信息与本轮反馈，重新组织完整正文，合并重复描述并压缩修饰，不截断正文`)
  }
  if (!structured && compact && kind !== 'Nibbles') {
    const leak = findNegativeLeak(text)
    if (leak) {
      issues.push(`正向提示词含否定或遮挡排除表达（"${leak}"），会反向激活被排除词元；请彻底删去该短语及被排除部位/物件名词，仅描写外层可见物的闭合状态`)
    } else if (forbidsToes(request)) {
      const toeHomonym = text.match(/(?:\b(?:from|head|to|rounded|pointed|square|closed|open)\s+){0,3}\b[a-z-]*toes?\b/i)
      if (toeHomonym) {
        issues.push(`用户要求不露出足趾，但正向提示词仍含会激活足趾词元的英文表达（"${toeHomonym[0].trim()}"，鞋头同形词与 head-to-toe 习语同样会激活足趾词元）；请彻底改用 rounded fronts / enclosed uppers / flat soles（闭合鞋面）或 full-length / from head to foot（全身取景）等零 toe 词根写法`)
      }
    }
  }
  // Hands and feet stay an advisory: one overall anchor per person, never a per-joint list.
  if (!structured && compact && kind !== 'Nibbles') {
    const hands = (text.match(/\b(?:hands?|palms?|fingers?|fingertips?|wrists?|knuckles?)\b/gi) || []).length
    const feet = (text.match(/\b(?:feet|foot|toes?|ankles?|soles?)\b/gi) || []).length
    const person = /\b(?:solo|1girl|1boy|girls?|boys?|women|men|woman|man|figure|character)\b|人物|女孩|男孩|女人|男人|少女/i.test(text)
    const extent = /\b(?:full[- ]body|full[- ]length|whole body|entire (?:figure|body)|from head to (?:toe|foot)|arms?|legs?|thighs?|knees?|stands?|standing|walks?|walking|kneels?|kneeling|crouches?|crouching|sits?|sitting|seated)\b|全身|站|走|坐|跪|蹲|手臂|胳膊|双腿|大腿|膝盖/i.test(text)
    // A crop that already states its framing may legitimately leave hands or feet out of frame.
    const cropped = /\b(?:close[- ]?up|portrait|bust|head[- ]and[- ]shoulders|upper body|half[- ]body|waist[- ]up|cropped at)\b|特写|半身|头像|胸像/i.test(text)
    const tagLine = ['tag', 'tag+NL'].includes(kind) ? String(positive.split('\n')[0] || '') : ''
    const tagHands = /\b(?:hands?|palms?|fingers?|fingertips?|wrists?)\b/i.test(tagLine)
    const tagFeet = /\b(?:feet|foot|toes?|ankles?|soles?)\b/i.test(tagLine)
    const duplicated = (tagHands && hands > 1) || (tagFeet && feet > 1)
    if (person && (hands >= 4 || feet >= 4 || duplicated)) {
      advisories.push(`手与脚被反复描写（手 ${hands} 处、脚 ${feet} 处）：同一人物的手足各只写一次整体锚点，写清归属、接触面与承重即可，不枚举指节、指甲与指趾数量`)
    } else if (person && extent && !cropped && (hands === 0 || feet === 0)) {
      advisories.push(`画面有肢体动作但缺少${hands === 0 ? '手' : '脚'}的锚点：补一次整体肢体链条（双臂自肩连到腕与手、双腿自髋连到踝与足），避免出图缺手缺脚或肢体悬空`)
    }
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
