// MOSS 普通生成：只校对可确定的字面信息。空间关系存疑时不猜位置，也不发起修复。
import { QUALITY_WORDS, stripQualityAndSafety } from './engine.js'

const quoted = /"(?:\\.|[^"\\])*"|“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|(?<!\w)'[^'\n]*'(?!\w)|<lora:[^>\n]+>|\u0000MF\d+\u0000/gi
const visible = text => String(text || '').replace(quoted, ' § ')
const quality = QUALITY_WORDS.map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
const tag = `(?:${quality}|score_\\d+(?:_\\w+)?)`
const weighted = `(?:\\(${tag}(?::[ \\t]*[\\d.]+)?\\)|${tag})`
const afterStop = new RegExp(`([.!?。！？])([ \\t]+)(?:${weighted}(?:[ \\t]*[,，][ \\t]*|[.。](?=[ \\t]|$)[ \\t]*|[ \\t]*$))+`, 'gim')
const independent = new RegExp(`^${weighted}[.。]?$`, 'i')
const named = new RegExp(`(?<![\\w@-])${tag}(?![\\w-])`, 'gi')

// Mask before splitting on punctuation: an inscription may itself contain a list.
function outsideLiterals(text, edit) {
  const literals = []
  const masked = text.replace(quoted, value => `\u0000MF${literals.push(value) - 1}\u0000`)
  return edit(masked).replace(/\u0000MF(\d+)\u0000/g, (_, i) => literals[i])
}

// “street. masterpiece, best quality, @style” has no comma before the first tag.
// Consume the entire tag run so the second tag cannot take the first one's place.
export function cleanMossCaption(text) {
  return outsideLiterals(text, masked => stripQualityAndSafety(masked.replace(afterStop,
    (match, stop, gap, offset) => stop + (masked[offset + match.length] === '\n' ? '' : gap))))
}

// Match the same object and support, not two words anywhere in the same scene.
const centerZh = '(?:桌面|桌子|书桌|餐桌|茶几)(?:的)?(?:正?中央|中心|正中间|正中|中间)(?!间|偏|靠|以[外东西南北])'
const table = '(?:(?:the|a|an) )?(?:(?:wooden|oak|round|glass|dining|coffee|small|wood) ){0,3}(?:table(?:top)?|desk)(?: surface)?'
const centerOfTable = `(?:the )?(?:(?:exact|very) )?(?:cent(?:er|re)|middle) of ${table}`
const centerEn = `(?:(?:at|in|on) ${centerOfTable}|cent(?:ered|red) on ${table}|(?:at|in) ${table}['’]s (?:cent(?:er|re)|middle))\\b(?!['’]s| (?:edge|lamp|leg)\\b)`
const objects = [
  ['花瓶', 'vase'], ['杯子', '(?:cup|mug)', '(?:茶杯|咖啡杯|马克杯|杯子|杯)'], ['书', 'book', '书(?:本)?(?!桌)'],
  ['台灯', 'lamp'], ['瓶子', 'bottle', '(?<!花)瓶子'], ['盘子', 'plate'],
].map(([label, en, zh = label]) => ({
  label,
  chinese: new RegExp(`${centerZh}(?:上)?(?:摆放|放置|放|摆|有|是|立)?(?:着|了)?(?:一[个只本盏]?)?(?:(?:透明|玻璃|白色|陶瓷|红色|蓝色)的?){0,3}${zh}|${zh}(?:摆放|放置|放|位|摆|坐落)?在${centerZh}`),
  english: new RegExp(`\\b${en} (?:(?:stands?|standing|sitting|sits?|rests?|resting|is|lies|placed|positioned|directly|right|upright|exactly) ){0,4}${centerEn}`
    + `|^${centerEn}[, ]+(?:(?:stands?|sits?|rests?|lies|is|a|one|the|transparent|clear|glass|small|blue|ceramic) ){1,8}${en}\\b`, 'i'),
  // Require a direct subject, not “a cup beside the vase occupies …”, and a complete support, not “table lamp”.
  occupies: new RegExp(`^(?:(?:the|a|one|single|clear|transparent|glass|small|blue|ceramic) ){0,6}${en} occupies ${centerOfTable}`
    + `(?=$|[,，]| (?:and|but|while|with|as|in)\\b)`, 'i'),
}))
const negated = /不要|不在|不放|不摆|别把|避免|禁止|不得|不可|并非|不是|无需|\b(?:no|not|never|avoid|without|don't)\b/i
const placementBreak = /[。.;；\n!?！？]|[,，](?!\s*(?:stands?|sits?|rests?|lies|a|one|the)\b)/i
function locations(text, { caption = false } = {}) {
  const clauses = text.split(placementBreak)
    .filter(c => !negated.test(c)).map(c => c.trim().replace(/\s+/g, ' '))
  return objects.filter(o => clauses.some(c => o.english.test(c) || o.chinese.test(c) || (caption && o.occupies.test(c))))
    .map(o => o.label)
}

// 只分流明确动作，不推断惯用手、递接方向或接触阶段。引文和 LoRA 已由 visible 遮住。
const singleZh = /(?:(?<!另)一只?手(?!提(?!着|起))|单手|(?:只|仅)用[左右]手)(?:自然|轻轻|牢牢|稳稳|轻|紧|地|来|去|正| ){0,4}(?:握(?!拳)|扶|拿|持|抓|提(?!问)|托|捏|端|抱)(?=\S)/
const singleEn = /\b(?:one hand (?:holds|grips|steadies|carries) \w+|(?:hold(?:s|ing)?|grip(?:s|ping)?|carr(?:y|ies|ying)|stead(?:y|ies|ying)) .{1,64} (?:with|in|using) (?:just |only )?one hand)\b/i
const handoffZh = /(?<!快)(?:递给|递向|转交给)\s*[^\s§]/
// Require a local object and recipient. “passes the other person on the way to …” is motion.
const handoffEn = new RegExp([
  /\b(?:pass(?:es|ing)?|offer(?:s|ing)?|hand(?:s|ing)?) (?:over )?/,
  /(?:it|(?:an?|the|one|his|her|their|this|that)(?: (?!on\b|past\b|through\b|to\b)[\w'-]+){1,5}) to /,
  /(?:(?:the|an?|his|her|their) )?(?:(?:other|second|first) )?(?:person|adult|friend|woman|man|recipient|partner|figure|other|another|her|him|them)\b/,
].map(part => part.source).join(''), 'i')

// The brief and hard note may qualify each other. Do not let a positive clause override these exclusions.
const contactExceptions = [
  /双手|两只?手|共同|共握|共持|合握|(?:一起|同时|一同|双方|都|各自?|也|同)(?:握|拿|持|抓|扶|捧|托)/,
  /\b(?:together|jointly|both hands|two hands|two[- ]handed|in each hand|(?:both|each) (?:are )?(?:hold|grip|grasp)\w*)\b/i,
  /已.{0,6}(?:接|握住|抓牢|握牢)|接稳|接牢|握稳|接到手|\b(?:already|now holds|(?:has|have|had) (?:taken|received|grasped|caught))\b/i,
  /对方的?手|牵手|互相握手|\b(?:holds?|holding|grips?|gripping) (?:his|her|their|someone's) hand\b/i,
  /\boffer(?:s|ing)? (?:a|an|the) (?:\w+ ){0,2}(?:smile|glance|greeting)\b/i,
  /分镜|分格|画内文|图中文字|文字内容|招牌|标语|写着|写上|上写|印着|\b(?:panels?|lettering|sign reads|text says|caption reads)\b/i,
  /(?:不要|别|禁止|取消|避免|并非|改掉|不再|没有|拒绝).{0,8}(?:单手|一只手|递接|交接|传递|递给)|\b(?:not|avoid|never|no) (?:one hand|a handoff|the handoff)\b/i,
]

function contactIntent(request, plan, composition) {
  if (composition === 'collage_panels' || !['full-body', 'multi-person'].includes(plan.scene)) return null
  const text = request.replace(/@[\p{L}\d_.-]+|\([^()\n]+:\s*-?[\d.]+\)|\[[^\[\]\n]+:\s*-?[\d.]+\]/gu, ' § ')
  if (contactExceptions.some(re => re.test(text))) return null
  // “Two adults, full body” 在通用计划中属于全身；只在这里补足人数证据。
  const multiple = plan.scene === 'multi-person' || /\b(?:two|2) adults\b/i.test(text)
  let single = false, transfer = false
  for (const clause of text.split(/[。.!?！？,，;；\n]+/)) {
    const line = clause.trim().replace(/\s+/g, ' ')
    const hold = singleZh.test(line) || singleEn.test(line)
    const give = handoffZh.test(line) || handoffEn.test(line)
    if (!hold && !give) continue
    if (negated.test(line) || /不|别(?:用|让|递|握|拿)|并未|没有|拒绝|取消|改掉|\b(?:instead of|rather than|don’t|doesn['’]t|refuses? to)\b/i.test(line)) return null
    single ||= hold
    transfer ||= give
  }
  if (single && transfer) return null // 混合任务不推断优先级
  if (single) return 'single'
  return transfer && multiple ? 'handoff' : null
}

const tagOnly = /(?:只要|只用|仅用|只输出|仅输出|纯|输出|使用)\s*(?:(?:dan)?booru\s*)?(?:tags?\s*串?|(?:英文)?标签串?)|\b(?:only tags|tags only|tag[- ]only|(?:use|output) (?:english )?tags)\b/i
export function planMossCaption(input, plan) {
  if (plan?.family !== 'moss' || plan.familyKind !== 'NL+layout' || plan.mode !== 'gen' || plan.layoutIndependent || input.bboxStyle) return null
  const request = [input.brief, input.hardNote].map(visible).join('\n')
  if (request.split(/[。；，,;.!?\n]/).some(c => tagOnly.test(c) && !negated.test(c))) return null
  const targets = locations(request)
  const hints = []
  if (targets.length) {
    hints.push(`逐项核对${targets.join('、')}与桌面中央的位置关系，明确写入正文；画面偏置或留白不能替代实际落位。`)
  } else if (/桌面|中央|中间|旁边|之间|正中|\b(?:middle|cent(?:er|re)|beside|between)\b/i.test(request)) {
    hints.push('把指定物体相对承载面或其他物体的位置写回该物体；画面偏置或留白不能替代实际落位。')
  }
  if (/海风|微风|阵风|风(?:吹|从|向|来|往)|随风|迎风|\b(?:wind|breeze|gust)\b/i.test(request)) {
    hints.push('分清来风与吹向；若写顺风留白，方向须与风的去向一致，不把视线或光向当作风向。')
  }
  return {
    targets, baseTags: qualityTags(visible(input.base)), instruction: hints.join(''),
    contact: contactIntent(request, plan, input.composition),
  }
}

const windFrom = /\b(?:wind|breeze) (?:(?:is|comes?|coming|blows?|blowing|arrives?|off|the|water|sea|in|inland|steadily|sweeps?) ){0,6}from (?:the )?(left|right)\b/gi
const windSpace = /\b(?:room|space) (?:above and |below and )?(?:to|on|towards?) (?:the )?(left|right)\b,? (?:(?:along|following) (?:the )?(?:direction (?:of )?)?|in (?:the )?direction (?:of )?)(?:the )?(?:wind|breeze)\b(?! (?:chimes?|source|(?:is )?(?:comes?|coming|blows?|blowing) from)\b)/gi
const windTo = /\b(?:wind|breeze) (?:blows?|flows?|travels?|blowing|sweeps?) (?:to|towards?) (?:the )?(left|right)\b/gi

function conflictingWind(text) {
  if (/\b(?:panel \d|(?:two|three|multiple|left|right|first|second|split|comic)[ -]panels?|diptych|collage|another wind|wind shifts|changes direction)\b/i.test(text)) return null
  const directions = re => [...text.matchAll(re)]
    .filter(m => !/\b(?:no|not|avoid|without) (?:a |any |the |open |negative |breathing )?$/i.test(text.slice(Math.max(0, m.index - 24), m.index)))
    .map(m => m[1].toLowerCase())
  const from = new Set(directions(windFrom))
  if (from.size !== 1) return null
  const [side] = from
  const detail = directions(windSpace).includes(side) ? '顺风留白' : directions(windTo).includes(side) ? '吹向' : ''
  return detail ? { side: side === 'left' ? '左' : '右', detail } : null
}

function qualityTags(text) {
  return new Set(text.toLowerCase().split(/[,，\n]|[.!?。！？]\s+/).map(s => s.trim())
    .filter(s => independent.test(s)).map(s => s.match(named)?.[0]).filter(Boolean))
}

// A comma joins a list only if there is a label on BOTH sides of it.
const endTag = new RegExp(`(?:^|[^\\w@-])${tag}$`, 'i')
const startTag = new RegExp(`^${tag}(?![\\w-])`, 'i')
function editClauses(text, edit) {
  const parts = text.split(/([。；;！？!?\n]|[.](?:\s+|$)|[,，][ \t]*)/)
  let result = '', clause = parts[0]
  for (let i = 1; i < parts.length; i += 2) {
    const sep = parts[i], next = parts[i + 1]
    if (/^[,，]/.test(sep) && endTag.test(clause.trimEnd()) && startTag.test(next)) clause += sep + next
    else { result += edit(clause) + sep; clause = next }
  }
  return result + edit(clause)
}
function reconcileNotes(notes, text, baseTags, wind) {
  // Fixed cabinet prefixes have already been attached; they can legitimately contain labels.
  const present = qualityTags(text)
  function correct(clause) {
    if (wind?.detail === '顺风留白' && /风向(?:与视线)?朝|顺风(?:向|朝)/.test(clause)
      && clause.includes(`朝${wind.side}`) && /留白|空白/.test(clause)) return '沿风留白方向待核对'
    const terms = clause.toLowerCase().match(named) || []
    const explicit = /质量(?:词|标签)|\bquality tags?\b/i.test(clause)
    if (!explicit && (!terms.length || /\b(?:quality|detailed)\s+(?!(?:was|were|kept|retained|preserved|tags?)\b)[a-z]+\b|\b(?:a|her|his|the artist's) masterpiece\b/i.test(clause))) return clause
    // Negation belongs to the assertion: “none kept” is not the same as “none removed”.
    const negatesRemoval = /(?:未|并未|没有)(?:移除|去掉|省略|删除|剔除)|\b(?:not|no quality tags? (?:was|were)) (?:removed|omitted|stripped)\b/i.test(clause)
    const kept = negatesRemoval || /保留|沿用|保有|\b(?:kept|preserved|retained)\b/i.test(clause)
    const removed = !negatesRemoval && /(?:未|不|没有|不再)保留|移除|去掉|省略|删除|剔除|\b(?:removed|omitted|stripped|(?:not|no quality tags? (?:was|were)) (?:kept|retained|preserved))\b/i.test(clause)
    if (!kept && !removed) return clause
    const expected = terms.length ? terms : [...baseTags]
    const matches = removed
      ? (terms.length ? terms.every(t => !present.has(t)) : !present.size)
      : (expected.length ? expected.every(t => present.has(t)) : present.size > 0)
    if (matches) return clause
    return present.size ? `最终正文可见的独立质量标签：${[...present].join(' / ')}` : '最终正文未保留独立质量标签'
  }
  return notes.map(note => outsideLiterals(note, masked => editClauses(masked, correct)))
}

// Called only after candidate selection. Advisories never participate in the retry loop.
export function reviewMossCaption(result, checks) {
  if (!checks || result.positive.trimStart().startsWith('{')) return
  const text = visible(result.positive)
  const prose = text.replace(/\s+/g, ' ')
  const placed = checks.targets.length ? locations(text, { caption: true }) : []
  for (const target of checks.targets) {
    if (!placed.includes(target)) result.quality.advisories.push(`位置待核对：未确认${target}位于桌面中央。画面中的居中或偏置不能替代桌面上的落位。`)
  }
  const wind = conflictingWind(prose)
  if (wind) result.quality.advisories.push(`风向待核对：风从${wind.side}侧来，${wind.detail}却指向${wind.side}侧。请区分来向、去向和视线。`)
  result.notes = reconcileNotes(result.notes, text, checks.baseTags, wind)
}
