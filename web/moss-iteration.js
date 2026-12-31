// 只处理通过 Layout 编译器校验的提示字段，不在整段 JSON、画内原文或调色板上做替换。
import { QUALITY_WORDS } from './engine.js'

const quality = [...QUALITY_WORDS, 'ultra highres', 'incredibly absurdres', 'low quality', 'worst quality', 'normal quality']
  .filter(word => !word.endsWith(':')).map(word => word.replaceAll(' ', '[ _-]+')).join('|')
const name = `@[a-z0-9_][a-z0-9_-]*(?:\\.[a-z0-9_-]+)*|score_\\d+(?:_\\w+)?|${quality}`
const tag = String.raw`(?<![\w@.])([\[(]{0,4})(${name})(?![\w-])(?:[ \t]*:{1,2}[ \t]*[+-]?(?:\d+(?:\.\d+)?|\.\d+))?[\])]{0,4}`
const keyOf = word => word.startsWith('@') ? word.toLowerCase() : word.toLowerCase().replace(/[ _-]+/g, ' ')
const tagPattern = new RegExp(tag, 'gi')
const separator = /[,，、;；|/\n。.!?]/

// 独立质量标签与正文中的 “high quality fabric” 不同。@ 触发词也可能嵌在描述中。
function tokens(value) {
  const result = []
  const matches = [...value.matchAll(tagPattern)]
  for (const [i, m] of matches.entries()) {
    const [raw, open, word] = m
    const start = m.index, end = start + raw.length
    if (!open && !word.startsWith('@') && raw === word) {
      let left = start - 1, right = end
      while (left >= 0 && /[ \t\r]/.test(value[left])) left--
      while (right < value.length && /[ \t\r]/.test(value[right])) right++
      // 兼容用空格串联的一组标签；相邻普通单词仍是正文，不锁定它们。
      const previous = matches[i - 1], next = matches[i + 1]
      if (left >= 0 && !separator.test(value[left]) && !(previous && previous.index + previous[0].length === left + 1)) continue
      if (right < value.length && !separator.test(value[right]) && next?.index !== right) continue
    }
    result.push({ raw, start, end, word, key: keyOf(word) })
  }
  return result
}

// 只看原请求中紧邻目标的操作；不把“删除背景，保留质量词”、否定、模型备注或修复指令当授权。
const target = new RegExp(`${tag}|((?:质量|画质)(?:词|标签)|quality (?:words?|terms?|tags?))|(?:风格|画风|样式|LoRA)?触发词|(?:style )?triggers?(?: words?| tags?)?`, 'gi')
const joiner = /^\s*(?:[,，、/和及与或]|and\b|or\b)\s*$/i
const change = /(?:删除|删掉|移除|去掉|去除|清除|清空|取消|替换|换掉|删|(?:不要|别|不)保留|不要|\b(?:remove|delete|drop|strip|replace|change|(?:do not|don['’]t|never) (?:keep|preserve))\b)\s*(?:(?:全部|所有|原有|原来|已有|这些|这个|的|\ball\b|\bthe\b|\bexisting\b)\s*)*$/i
const negated = /(?:不|不要|不可|不许|不用|无需|不能|不得|禁止|别|勿|避免|拒绝|\bnot|n['’]t|\bnever|\bavoid)\s*(?:再|去|随意|擅自|自动)?\s*$/i
const keepAfter = /^\s*(?:请|要|照常|依旧|原样|继续|都)?\s*(?:保留|不动|不变|留着|(?:不要|别)(?!保留)|不删|不改)/
const afterTarget = /^\s*(?:都|全部|统统|(?:的)?权重)?\s*(?:删除|删掉|移除|去掉|去除|清除|清空|取消|换成|换为|替换为|替换成|改为|改成|调为|换掉|(?:不要|别|不)保留)/

function clauseAround(text, pos) {
  let start = pos, end = pos
  while (start > 0 && !/[,，;；。!?！？\n]/.test(text[start - 1])) start--
  while (end < text.length && !/[,，;；。!?！？\n]/.test(text[end])) end++
  return text.slice(start, end)
}

// 画内文字里的 quality / @触发词 只是待写的新文字或旧文字，不能跨域授权清掉 summary/caption/tag 里的标签。
function hasTextReference(clause) {
  const spans = quoteSpans(clause)
  for (const m of clause.matchAll(fresh(TEXT_REF_RE))) if (!inSpans(m.index, spans)) return true
  return false
}

function editTargets(request, { allowed, kept, mentioned, weights }) {
  const text = request.replace(/[「」“”"`]/g, '')
  const hits = [...text.matchAll(target)]
  for (const m of hits) if (m[2]) mentioned.add(keyOf(m[2]))
  for (let i = 0; i < hits.length; i++) {
    const start = hits[i].index
    if (hasTextReference(clauseAround(text, start))) continue
    const before = text.slice(Math.max(0, start - 80), start)
    const action = before.match(change)
    const deny = negated.test(before.slice(0, action?.index).replace(/(?:把|将)\s*$/, ''))
    const keep = deny || (!action && /(?:保留|不要动|不改|除了?|\bkeep|\bexcept|\bpreserve)\s*$/i.test(before))
    let end = start + hits[i][0].length
    // “去掉质量词中的 highres”只授权点名的词，不能放开整个类别。
    if (!hits[i][2] && hits[i + 1]?.[2] && /^\s*(?:(?:中|里)?的|[:：])?\s*$/.test(text.slice(end, hits[i + 1].index))) {
      i++
      end = hits[i].index + hits[i][0].length
    }
    const from = i
    while (hits[i + 1] && joiner.test(text.slice(end, hits[i + 1].index))) {
      const next = hits[i + 1]
      if (/[,，]/.test(text.slice(end, next.index)) && (keep || keepAfter.test(text.slice(next.index + next[0].length)))) break
      i++
      end = hits[i].index + hits[i][0].length
    }
    const after = text.slice(end, end + 32)
    if (action?.[0].trim() === '不要' && !/^\s*(?:$|[,，。;；！!?？])/.test(after)) continue
    if (!keep && !action && !afterTarget.test(after) && !keepAfter.test(after)) continue
    for (let j = from; j <= i; j++) {
      const [, , word, qualityGroup] = hits[j]
      const key = word ? keyOf(word) : qualityGroup ? 'quality' : 'trigger'
      if (keep || keepAfter.test(after)) kept.add(key)
      else if (/^\s*(?:的?权重|(?:['’]s\s*)?weight\b)/i.test(after)) weights.add(key)
      else allowed.add(key)
    }
  }
}

function withoutTags(value, found) {
  if (!found.length) return value
  let rest = '', end = 0
  for (const t of found) {
    rest += value.slice(end, t.start)
    end = t.end
    const delimiter = value.slice(end).match(/^[ \t]*[,，、;；|/\n]?[ \t]*/)[0]
    end += delimiter.length
    if (end === value.length) rest = rest.replace(/[,，、;；|/\s]+$/, '')
  }
  return (rest + value.slice(end)).trim()
}

// 原样返回时连标点都不重写；修复时先移走候选中受保护的同名词，再按字段归位。
function restore(value, wanted, managed, weights) {
  const list = typeof value !== 'string'
  const parts = list ? value || [] : [value]
  const found = parts.map(s => tokens(s).filter(managed))
  const actual = found.flat()
  // 调权重不是删除授权：仅采纳候选中同名词的新权重，整词漏掉时仍恢复原词。
  if (weights.size) {
    const changed = new Map(actual.filter(t => weights.has(t.key)).map(t => [t.word, t]))
    wanted = wanted.map(group => group.map(t => changed.get(t.word) || t))
  }
  const expected = wanted.flat()
  if (actual.length === expected.length && actual.every((t, i) => t.raw === expected[i].raw)) return value
  const body = parts.map((s, i) => withoutTags(s, found[i])).filter(Boolean)
  if (!list) return [...expected.map(t => t.raw), ...body].join(', ')
  for (const [index, group] of wanted.entries()) {
    if (group.length) body.splice(index, 0, group.map(t => t.raw).join(', '))
  }
  return body
}

// ── 画内文字：只认局部、明确的修改授权；颜色/位置/光线/字体描述与否定不授权 ──
const QUOTE_RE = /“[^”\n]*”|‘[^’\n]*’|「[^」\n]*」|『[^』\n]*』|"[^"\n]*"|(?<![\w])'[^'\n]*'(?![\w])|`[^`\n]*`/g
const fresh = re => new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
const quoteSpans = text => [...text.matchAll(fresh(QUOTE_RE))].map(m => ({
  start: m.index, end: m.index + m[0].length, raw: m[0], content: m[0].slice(1, -1),
}))
const inSpans = (index, spans) => spans.some(s => index >= s.start && index < s.end)
const stripQuoted = text => text.replace(fresh(QUOTE_RE), m => ' '.repeat(m.length))

const CLAUSE_PUNCT_RE = /[,，;；。!?！？\n]+/g
const CONJ_RE = /\b(?:and|but|while|then)\s+(?=(?:translate|change|replace|update|rewrite|reword|edit|modify|keep|keeping|preserve|preserving|retain|retaining|leave|leaving|set|make|put|write|remove|delete|drop|clear|hide|omit|type|don't|do not|never|avoid|not)\b)|(?<![合兼])并(?:且)?(?=\s*(?:把|将|改|翻译|译|删|移除|去掉|换|替|重写|写成|保留|保持|不动|不要|别|不))|同时(?=\s*(?:把|将|改|翻译|译|删|移除|去掉|换|替|重写|写成|保留|保持|不动|不要|别|不))|然后(?=\s*(?:把|将|改|翻译|译|删|移除|去掉|换|替|重写|写成|保留|保持|不动|不要|别|不))|(?<![不])但是?(?=\s*(?:把|将|改|翻译|译|删|移除|去掉|换|替|重写|写成|保留|保持|不动|不要|别|不))|\b(?:because|since)\b|因为|由于/gi

// 先按标点切句，再在引号外按“并/并且/and + 动作”切分，避免把引号里的旧文字/新文字切断。
function splitClauses(text, textItems = []) {
  if (typeof text !== 'string' || !text.trim()) return []
  const spans = quoteSpans(text)
  const chars = text.split('')
  for (const s of spans) for (let i = s.start; i < s.end; i++) chars[i] = '\u0001'
  // 未加引号但本身带标点的旧值也按整体保留，避免把“把日常，过成诗。”切成两段。
  for (const t of textItems) {
    if (!t.text || !/[,，;；。!?！？\n]/.test(t.text)) continue
    let idx = text.indexOf(t.text)
    while (idx !== -1) {
      for (let i = idx; i < idx + t.text.length; i++) chars[i] = '\u0002'
      idx = text.indexOf(t.text, idx + Math.max(1, t.text.length))
    }
  }
  const masked = chars.join('')
  const bounds = []
  let start = 0
  for (const m of masked.matchAll(fresh(CLAUSE_PUNCT_RE))) {
    bounds.push([start, m.index])
    start = m.index + m[0].length
  }
  bounds.push([start, masked.length])
  const out = []
  for (const [a, b] of bounds) {
    const seg = masked.slice(a, b)
    let cursor = a
    for (const m of seg.matchAll(fresh(CONJ_RE))) {
      const s = a + m.index
      if (s > cursor) {
        const piece = text.slice(cursor, s).trim()
        if (piece) out.push(piece)
      }
      cursor = s + m[0].length
    }
    const tail = text.slice(cursor, b).trim()
    if (tail) out.push(tail)
  }
  return out
}

const TEXT_REF_RE = /副标题|画内文字|画面文字|图中文字|文字内容|文字项|文字字段|招牌文字|标牌文字|招牌(?!菜|饭|面|汤|饮|酒|咖啡|茶|甜点|蛋糕|动作|表情|笑容|式|款|手势|招|位)|店招|标牌|牌匾|匾额|字牌|主标题|标题|文字|文本|字样|字幕|标语|\b(?:sub-?titles?|titles?|headlines?|headings?|signboards?|signage|signs?|lettering|wording|inscriptions?|banners?|billboards?|plaques?|texts?)\b/gi
const TEXT_ACTION_RE = /翻译成|翻译为|翻译|译成|译为|改写|重写|修改|更改|改成|改为|改掉|改|替换成|替换为|替换|换成|换为|换掉|删掉|删除|移除|去掉|去除|清除|清空|隐藏掉|隐藏|不显示|写成|写作|(?<!手|改|重|填|抄|撰|描)写(?!成|作|法|真|实|字|体|着|有)|更新|设置成|设置为|设为|变成|变为|\b(?:translate|translates|translated|translating|rewrite|rewrites|rewrote|rewriting|rewritten|reword|rewords|reworded|rewording|edit|edits|edited|editing|modify|modifies|modified|modifying|change|changes|changed|changing|replace|replaces|replaced|replacing|update|updates|updated|updating|convert|converts|converted|converting|write|writes|wrote|writing|set|sets|setting|make|makes|made|making|put|puts|putting|remove|removes|removed|removing|delete|deletes|deleted|deleting|drop|drops|dropped|dropping|clear|clears|cleared|clearing|hide|hides|hidden|hiding|omit|omits|omitted|omitting|type|types|typed|typing|swap|swaps|swapped|swapping)\b/gi
const ADD_RE = /添加|新增|加上|加入|写入|增加|加(?:个|一个|一行|一句|些|点|上|入|一?段)|\b(?:add|adds|added|adding|include|includes|including|insert|inserts|inserted|inserting|append|appends|appended|appending)\b/gi
const WRITE_RE = /(?<![改重填抄])写(?:上|下|出|入)?(?!成|作|法|真|实|字|体|着|有)|\b(?:write|writes|wrote|writing|print|prints|printed|printing|inscribe|inscribes|inscribed|inscribing|paint|paints|painted|painting|letter|letters|lettered|lettering)\b/gi
const READ_RE = /\b(?:read|reads|reading|ocr|transcribe|transcribes|transcribed|transcribing|extract|extracts|extracted|extracting)\b|读取|识别|辨认|抄录|提取|读出/gi
const ADD_TEXT_NEG_RE = /(?:without|no|not|never|don['’]?t|do not)\s+(?:any\s+)?(?:text|texts|words?|lettering|wording|inscription|caption)|\bno\s+text\b|不带文字|无文字|没有文字|不要文字|别加文字|不加文字|不要(?:加|写|添加|写任何|加任何)?(?:任何)?文字/i

const DESCRIPTOR_AFTER_RE = /^(?:['’]s)?\s*(?:colou?r|font|typeface|style|size|position|location|lighting|shadow|case|alignment|effect|texture|material|shape|border|corner|outline|appearance|look|design)\b|^\s*(?:的|上的)?\s*(?:颜色|色彩|字体|字形|字号|位置|大小|光线|灯光|阴影|样式|风格|排版|材质|形状|边框|圆角|外观)/i
const DESCRIPTOR_NOUN_RE = /颜色|色彩|色调|配色|字体|字形|字号|字重|排版|样式|风格|位置|方位|大小|尺寸|光线|灯光|光照|阴影|高光|材质|材料|形状|边框|圆角|霓虹灯|\b(?:colou?rs?|fonts?|typefaces?|typography|styles?|positions?|locations?|placement|sizes?|lighting|lights?|shadows?|materials?|textures?|alignment|opacity|effects?|shapes?|borders?|corners?|outlines?|appearance|design)\b/i
const COLOR_RE = /红色|蓝色|绿色|黄色|白色|黑色|金色|银色|灰色|粉色|紫色|橙色|棕色|彩色|霓虹|透明|半透明|渐变|粉红|青色|褐色|米色|奶油色|玫瑰色|酒红|藏青|彩虹色|彩虹|多彩|五颜六色|荧光|花色|\b(?:red|blue|green|yellow|white|black|gold|golden|silver|gray|grey|pink|purple|orange|brown|neon|transparent|translucent|colorful|colourful|pastel|gradient|vibrant|rainbow|multicolor|multicolored|multicoloured|iridescent|holographic)\b/i
const STYLE_RE = /粗体|斜体|手写体|手写|衬线|无衬线|描边|轮廓|艺术字|打字机|打字效果|打字风格|宋体|黑体|楷体|草书|花体|圆体|仿宋|等线|隶书|篆体|印刷体|大写|小写|加粗|倾斜|竖排|横排|竖版|横版|木质|金属|塑料|玻璃|石头|石材|繁体|简体|水彩|水彩风|水彩画风|水墨|油画|素描|卡通|动漫|书法|毛笔|毛笔字|哥特|像素|手绘|涂鸦|赛博|朋克|圆角|圆润|边框|边角|形状|渐变|纹理|质感|笔触|阴影|立体|浮雕|空心|实心|复古|现代|时尚|炫酷|酷炫|漂亮|好看|美观|精美|精致|优雅|高级|大气|可爱|有趣|个性|创意|花哨|简洁|干净|整齐|平衡|协调|醒目|清晰|明显|清新|梦幻|浪漫|文艺|科技感|未来感|更好|更好看|更漂亮|更美观|更清晰|更醒目|更精致|\b(?:bold|italic|serif|sans-serif|handwritten|handwriting|script|cursive|calligraphy|stroke|outline|outlined|typewriter|typewritten|uppercase|lowercase|capitalized|monospace|arial|helvetica|courier|calibri|verdana|georgia|impact|(?:upper|lower|title|sentence)\s+case|wooden|wood|metal|metallic|plastic|glass|stone|fabric|watercolor|watercolour|painterly|ink\s*wash|oil\s*painting|cartoon|anime|pixel|cyberpunk|gothic|calligraphic|brush|shadow|shadows|gradient|gradients|texture|textured|embossed|rounded|corner|corners|border|bordered|shape|shaped|traditional|simplified|prettier|pretty|beautiful|nicer|neater|cleaner|clearer|readable|legible|better|better\s+looking|best\s+looking|cooler|cool|stylish|fancy|elegant|aesthetic|cute|modern|vintage|retro|decorative|ornate|minimalist|minimal|clean|neat|balanced|vibrant|3d|three-dimensional)\b/i
const MATERIAL_RE = /木头|木材|实木|磨砂|亚克力|塑料|金属|玻璃|陶瓷|石头|石材|皮革|布料|纸张?|大理石|混凝土|不锈钢|铝合金|frosted|acrylic|matte|ceramic|marble|concrete|leather|paper|\bfabric\b/i
const POSITION_RE = /顶部|底部|上方|下方|左侧|右侧|左边|右边|上面|下面|左面|右面|上边|下边|左方|右方|左上|右上|左下|右下|居中|中心|角落|旁边|中间|靠左|靠右|靠上|靠下|偏左|偏右|偏上|偏下|大一点|小一点|大一些|小一些|放大|缩小|变大|变小|更大|更小|大号|小号|(?:在|到|于)(?:墙|门|窗|地|桌|背景|画布)上?|\b(?:to|at|on|in|into|toward|towards)\s+(?:the\s+)?(?:top|bottom|left|right|center|centre|middle|corner|upper|lower|wall|door|window|floor|ceiling|table|ground|background|image)\b|\b(?:move|moved|moving|place|placed|placing|align|aligned|vertical|horizontal|centered|left-aligned|right-aligned|bigger|smaller|larger|large|small|tiny|huge|wide|narrow|tall|short|resize|resized)\b/i
const LIGHT_RE = /发光|打光|逆光|柔光|暖光|冷光|亮|暗|黄昏|日落|日出|夜晚|清晨|霓虹灯?|夕阳|晚霞|晨光|暮色|烛光|月光|日光|夜景|\b(?:glow|glowing|lit|bright|dark|darker|brighter|dusk|dawn|sunset|sunrise|night|backlit|illuminated|neon)\b/i
const SHAPE_OR_FORMAT_RE = /\b(?:landscape|portrait|square|circle|circular|round|oval|ellipse|elliptical|triangle|triangular|rectangle|rectangular|star|hexagon|hexagonal|pentagon|pentagonal|octagon|octagonal|polygon|diamond|rhombus|crescent|formats?|orientation|aspect\s+ratio|layout|arrangement|diagonal|upside\s+down|flipped|mirrored|rotated)\b|横屏|竖屏|横构图|竖构图|横向|纵向|正方形|圆形|椭圆形|椭圆|三角形|矩形|长方形|五边形|六边形|星形|菱形|不同(?:的)?(?:格式|版式|方向|形状|构图)/i
const STYLE_SUFFIX_RE = /(?:风|体|色|感|角|边|款|式|派|系|范|调|味|度|化|形|样|图案|纹理|材质|效果|风格|外观|设计|排版|字体|字形|字号|位置|大小|光线|灯光|阴影|高光)$/i
const TRANSLATE_RE = /翻译|译成|译为|\btranslat(?:e|es|ed|ing)\b/i
// 只认明确的内容操作词；“says/reads”等描述谓语本身不构成改写授权。
const CONTENT_RE = /内容|wording/i
const ALL_RE = /所有|全部|每个|每一|全都|统统|一切|其他|其余|别的|剩下|都|\b(?:all|every|each|others?|remaining|rest)\b/i
const OTHER_RE = /其他|其它|其余|别的|剩下|\b(?:other|others|remaining|rest)\b/i

const NEG_RE = /不是|并非|并不是|并非是|不要|不许|不准|不能|不得|禁止|勿|无需|不用|避免|拒绝|不可|别|未|没有|没(?=\s*(?:改|动|删|移|换|翻|译|写|清|隐|替|修|更|变|设|调))|不(?=\s*(?:要|许|准|能|得|可|应|用|必|妨|再|去|随意|擅自|自动|把|将|改|动|删|移|换|翻|译|写|清|隐|替|修|更|变|设|调|保|留))|\b(?:do not|don't|dont|never|avoid|without|not|no need to|\w+n['’]t)\b|\bno\s+/gi
function negatedBefore(prefix) {
  const hits = [...prefix.matchAll(fresh(NEG_RE))]
  if (!hits.length) return false
  const last = hits[hits.length - 1]
  const between = prefix.slice(last.index + last[0].length)
  return !/(?:只|仅|而是|反而|却|\b(?:only|instead|but)\b)/i.test(between)
}

const KEEP_BEFORE_RE = /(?:保留|保持|维持|留着|不动|不变|原样|沿用|照旧|不改|别动|不要动|不要改|不要修改|不要删除|不要替换|别改|别修改|别删除|别替换|无需改|不用改|原封不动|除了?|除|except|other than|not|keep|keeping|preserve|preserving|retain|retaining|leave|leaving|don't touch|do not touch|don't change|do not change|never change|without changing)\s*(?:原|原有|原来的|该|这个|那个|这些|所有|其|the|this|that|these|those|its|their|original|existing)?\s*$/i
const KEEP_AFTER_RE = /^\s*(?:的)?\s*(?:文字|内容|文本|text|wording)?\s*(?:都|全部|请|要|应|应该|务必|继续|依旧|照常|原样|仍然|还是)?\s*(?:(?:must|should|needs? to|will|shall)\s+)?(?:保留|保持|维持|不动|不变|留着|原样|照旧|不改|别动|不要动|不要改|不要修改|不要删除|不要移除|不要翻译|不要替换|别改|别动|别删|别删掉|无需改|不用改|保持不变|保持原样|维持原样|原封不动|不删|\b(?:stay|stays|remain|remains|unchanged|intact|untouched|as is|is fine|are fine|keep|kept|preserve|preserved)\b)/i

function classifyReferent(raw) {
  if (/副标题|字幕|sub-?title/i.test(raw)) return 'subtitle'
  if (/标题|title|headline|heading/i.test(raw)) return 'title'
  if (/招牌|店招|标牌|牌匾|匾额|字牌|sign|banner|billboard|plaque|lettering|wording|inscription/i.test(raw)) return 'sign'
  return 'text'
}
function classifyTextItem(item) {
  const caption = item.caption || ''
  if (/副标题|字幕|\bsub-?titles?\b/i.test(caption)) return 'subtitle'
  if (/主?标题|\btitles?\b|\bheadlines?\b|\bheadings?\b/i.test(caption)) return 'title'
  if (/招牌|店招|标牌|牌匾|匾额|字牌|\bsigns?\b|\bsignage\b|\bsignboards?\b|\bbanners?\b|\bbillboards?\b|\bplaques?\b|\blettering\b|\bwording\b|\binscriptions?\b/i.test(caption)) return 'sign'
  const text = item.text || ''
  if (/副标题|\bsub-?titles?\b/i.test(text)) return 'subtitle'
  if (/主?标题|\btitles?\b/i.test(text)) return 'title'
  return 'text'
}
function findReferents(clause, spans) {
  const out = []
  for (const m of clause.matchAll(fresh(TEXT_REF_RE))) {
    const start = m.index, end = start + m[0].length
    if (inSpans(start, spans)) continue
    if (/^(?:texts?|wording|lettering)$/i.test(m[0])) {
      const before = clause.slice(0, start)
      const after = clause.slice(end)
      // "sign text" / "text on the sign" 是招牌文字的限定语，不另算泛化 text 引用。
      if (/\b(?:sign|title|subtitle|headline|heading|banner|billboard|plaque)(?:['’]s)?\s+$/i.test(before)) continue
      if (/^\s+(?:on|of|for)\s+(?:the\s+)?(?:sign|title|subtitle|banner|billboard|plaque)\b/i.test(after)) continue
    }
    const after = clause.slice(end)
    if (DESCRIPTOR_AFTER_RE.test(after)) continue
    out.push({ start, end, raw: m[0], kind: classifyReferent(m[0]) })
  }
  return out
}
function findActions(clause, spans) {
  const out = []
  for (const m of clause.matchAll(fresh(TEXT_ACTION_RE))) {
    if (inSpans(m.index, spans)) continue
    out.push({ start: m.index, end: m.index + m[0].length, raw: m[0] })
  }
  return out
}
function findAddAction(clause, spans) {
  for (const m of clause.matchAll(fresh(ADD_RE))) {
    if (inSpans(m.index, spans)) continue
    return { start: m.index, end: m.index + m[0].length, raw: m[0] }
  }
  return null
}
const NEW_VALUE_INTRO_RE = /(?:\b(?:to|into|as)\s*|(?:改成|改为|换成|换为|替换成|替换为|写成|写作|变成|变为|译成|译为|设置为|设为)\s*)$/i
const NEW_VALUE_START_RE = /^(?:改成|改为|换成|换为|替换成|替换为|写成|写作|变成|变为|译成|译为|设置为|设为|作为|成|为|到|得|→|->|=>|\b(?:to|into|as|with)\b)/i
const ARROW_START_RE = /^(?:→|->|=>)/
const LOCATION_BEFORE_RE = /(?:背景|画面|图片|图中|图里|墙上|门上|窗上|地上|桌上|远处|旁边|后面|前面|里面|外面|场景|环境|角落|左侧|右侧|顶部|底部|上方|下方)(?:里|中|上|内|外)?(?:的)?\s*$/i
const LEFT_TEXT_CONTEXT_RE = /(?:招牌|标题|副标题|文字|文本|字样|画内文字|招牌文字)(?:里|中|上|内)?(?:的)?\s*$/i
const BEFORE_PREP_RE = /(?:把|将|对|给)\s*$/
const ASCII_STOP_WORD_RE = /^(?:text|texts|sign|signs|title|titles|subtitle|subtitles|signage|lettering|wording|red|blue|green|yellow|white|black|gold|open|close|closed|change|set|keep|translate|remove|delete|add|new|old|on|in|at|to|of|the|and|or|a|an|is|it|be|by|as|we|he|me|my|so|up|no|do|if|go|am)$/
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function isNewValueAt(text, pos) {
  const before = text.slice(Math.max(0, pos - 24), pos).replace(/[“‘「『"'`]\s*$/, '')
  return NEW_VALUE_INTRO_RE.test(before)
}

function findOldMatches(clause, spans, textItems, refs) {
  const out = []
  const actions = findActions(clause, spans)
  for (const t of textItems) {
    const val = t.text
    if (!val) continue
    const ascii = /^[\x00-\x7F]+$/.test(val)
    const occurrences = []
    if (ascii) {
      for (const m of clause.matchAll(new RegExp(escapeRegExp(val), 'gi'))) {
        occurrences.push({ idx: m.index, end: m.index + m[0].length })
      }
    } else {
      let idx = clause.indexOf(val)
      while (idx !== -1) {
        occurrences.push({ idx, end: idx + val.length })
        idx = clause.indexOf(val, idx + Math.max(1, val.length))
      }
    }
    for (const { idx, end } of occurrences) {
      const overlapsRef = refs.some(r => idx < r.end && end > r.start)
      const span = spans.find(s => idx >= s.start && end <= s.end)
      if (!overlapsRef && !isNewValueAt(clause, idx) && !(span && isNewValueAt(clause, span.start))) {
        const quoted = !!span
        let ok = quoted
        let arrow = null
        if (!ok) {
          const before = clause.slice(0, idx)
          const after = clause.slice(end)
          const afterTrim = after.replace(/^\s+/, '')
          const arrowM = after.match(/^\s*(?:→|->|=>)/)
          const rightAction = actions.some(a => a.start >= end && a.start - end <= 8)
          const afterNew = NEW_VALUE_START_RE.test(afterTrim)
          const rightOk = afterTrim === '' || /^[，,。.!?！？;；:：、]/.test(afterTrim) || rightAction || afterNew
          if (ascii) {
            const norm = val.trim().toLowerCase()
            const beforeChar = clause[idx - 1] || '', afterChar = clause[end] || ''
            const boundary = !/[A-Za-z0-9_]/.test(beforeChar) && !/[A-Za-z0-9_]/.test(afterChar)
            // 短/常见词（如招牌 "OPEN"）只有紧贴编辑动作（把 OPEN 改成 / translate OPEN）时才认作旧值。
            const adjacentAction = actions.some(a => {
              const dist = a.end <= idx ? idx - a.end : a.start >= end ? a.start - end : 0
              return dist <= 4
            }) || !!arrowM
            const leftOk = BEFORE_PREP_RE.test(clause.slice(0, idx))
              || /[，,。.!?！？;；:：、\s]$/.test(clause.slice(0, idx)) || idx === 0
            ok = boundary && leftOk && rightOk && (!ASCII_STOP_WORD_RE.test(norm) || adjacentAction) && norm.length >= 2
            if (ok && arrowM) {
              const arrowText = arrowM[0].trim()
              const arrowStart = end + after.indexOf(arrowText)
              arrow = { start: arrowStart, end: arrowStart + arrowText.length }
            }
          } else {
            const leftTextContext = LEFT_TEXT_CONTEXT_RE.test(before)
            const leftAction = actions.some(a => a.end <= idx && idx - a.end <= 8
              && /^(?:把|将|对|给)?\s*$/.test(clause.slice(a.end, idx)))
            const leftOk = BEFORE_PREP_RE.test(before) || leftTextContext || leftAction
              || /[，,。.!?！？;；:：、\s]$/.test(before) || idx === 0
            const hasEdit = actions.length > 0 || !!arrowM
            ok = !LOCATION_BEFORE_RE.test(before) && leftOk && rightOk && hasEdit
              && !/^(?:招牌|标题|副标题|文字|文本|字样|字幕|标语)$/.test(val.trim())
            if (ok && arrowM) {
              const arrowText = arrowM[0].trim()
              const arrowStart = end + after.indexOf(arrowText)
              arrow = { start: arrowStart, end: arrowStart + arrowText.length }
            }
          }
        }
        if (ok) out.push({ item: t, value: val, start: idx, end, arrow })
      }
    }
  }
  // 旧值互相包含时只认更长的完整旧值，避免 "OPEN NOW" 误授权 "OPEN"。
  return out.filter(m => !out.some(o => o !== m && o.start <= m.start && o.end >= m.end
    && (o.end - o.start) > (m.end - m.start)))
}

const CN_DIGITS = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
function parseNumber(raw) {
  const s = raw.trim()
  if (/^\d+$/.test(s)) return Number(s)
  if (/^[一二两三四五六七八九十]+$/.test(s)) {
    if (s === '十') return 10
    if (s.length === 1) return CN_DIGITS[s] || null
    if (s[0] === '十') return 10 + (CN_DIGITS[s[1]] || 0)
    if (s.includes('十')) {
      const [a, b] = s.split('十')
      return (CN_DIGITS[a] || 0) * 10 + (CN_DIGITS[b] || 0)
    }
    return null
  }
  const lower = s.toLowerCase()
  const words = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 }
  if (words[lower]) return words[lower]
  const m = lower.match(/^(\d+)(?:st|nd|rd|th)$/)
  return m ? Number(m[1]) : null
}
function parseOrdinalTargets(text, textItems, source) {
  const result = { explicit: false, invalid: false, indices: new Set(), spans: [] }
  const addTarget = (idx, m) => {
    result.explicit = true
    if (idx != null && textItems.some(t => t.index === idx)) result.indices.add(idx)
    else result.invalid = true
    if (m) result.spans.push({ start: m.index, end: m.index + m[0].length })
  }
  const textIndexOf = n => (Number.isInteger(n) && n >= 1 && n <= textItems.length ? textItems[n - 1].index : null)
  const kindIndexOf = (kind, n) => {
    if (!Number.isInteger(n) || n < 1) return null
    const pool = textItems.filter(t => t.kind === kind)
    const use = pool.length ? pool : textItems
    return use[n - 1]?.index ?? null
  }
  const zhTextRe = /第\s*(\d+|[一二两三四五六七八九十]+)\s*(?:个|处|段|行|条)?\s*(?:画内)?(文字|文本|标题|副标题|招牌|字样|字幕|标语|标牌)/g
  for (const m of text.matchAll(zhTextRe)) {
    const n = parseNumber(m[1]), noun = m[2]
    if (/副标题|字幕/.test(noun)) addTarget(kindIndexOf('subtitle', n), m)
    else if (/标题/.test(noun)) addTarget(kindIndexOf('title', n), m)
    else if (/招牌|标牌/.test(noun)) addTarget(kindIndexOf('sign', n), m)
    else addTarget(textIndexOf(n), m)
  }
  const zhOverallRe = /第\s*(\d+|[一二两三四五六七八九十]+)\s*(?:项|号|元素|框|对象)/g
  for (const m of text.matchAll(zhOverallRe)) {
    const n = parseNumber(m[1] || m[2])
    addTarget(Number.isInteger(n) && n >= 1 && n <= source.base.items.length ? n - 1 : null, m)
  }
  const enTextRe = /\b(?:the\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\s+(?:on[- ]image\s+)?(text|texts|sign|signs|title|titles|subtitle|subtitles)(?:\s+(?:item|element|field))?\b/gi
  for (const m of text.matchAll(enTextRe)) {
    const n = parseNumber(m[1]), noun = m[2].toLowerCase()
    if (noun.startsWith('subtitle')) addTarget(kindIndexOf('subtitle', n), m)
    else if (noun.startsWith('title')) addTarget(kindIndexOf('title', n), m)
    else if (noun.startsWith('sign')) addTarget(kindIndexOf('sign', n), m)
    else addTarget(textIndexOf(n), m)
  }
  const enTextItemRe = /\b(text|texts|sign|signs|title|titles|subtitle|subtitles)\s+(?:item|element|field)?\s*#?\s*(\d+|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi
  for (const m of text.matchAll(enTextItemRe)) {
    const n = parseNumber(m[2]), noun = m[1].toLowerCase()
    if (noun.startsWith('subtitle')) addTarget(kindIndexOf('subtitle', n), m)
    else if (noun.startsWith('title')) addTarget(kindIndexOf('title', n), m)
    else if (noun.startsWith('sign')) addTarget(kindIndexOf('sign', n), m)
    else addTarget(textIndexOf(n), m)
  }
  for (const m of text.matchAll(/\bitems?\s*\[\s*(\d+)\s*\]/gi)) {
    const n = Number(m[1])
    addTarget(Number.isInteger(n) && n >= 0 && n < source.base.items.length ? n : null, m)
  }
  for (const m of text.matchAll(/\bitem\s*#?\s*(\d+)\b/gi)) {
    const before = text.slice(Math.max(0, m.index - 24), m.index)
    if (/\b(?:text|texts|sign|signs|title|titles|subtitle|subtitles)\s+$/i.test(before)) continue
    const n = Number(m[1])
    addTarget(Number.isInteger(n) && n >= 1 && n <= source.base.items.length ? n - 1 : null, m)
  }
  return result
}

function intersect(a, b) {
  const out = new Set()
  for (const x of a) if (b.has(x)) out.add(x)
  return out
}
const edgeForBefore = s => s.replace(/[“‘「『"'`]\s*$/, '')
const edgeForAfter = s => s.replace(/^\s*[”’」』"'`]/, '')

function isContentEdit(clause, action, occ, actions, spans) {
  const spanStart = Math.min(action.start, occ.start)
  const boundary = Math.max(action.end, occ.end)
  let spanEnd = clause.length
  for (const a of actions) if (a.start >= boundary && a.start < spanEnd) spanEnd = a.start
  const plain = stripQuoted(clause.slice(spanStart, spanEnd))
  // descriptor noun 始终绝对否决：即使有明确文本操作，也不放行“改文字颜色/字体/位置”。
  if (DESCRIPTOR_NOUN_RE.test(plain)) return false
  // 明确 TEXT_NOUN + 文本内容操作时，仅作目标修饰（位于 text 名词之前）的颜色/材质/
  // 风格/位置/光线形容词不否决；动作结果里的外观词（如 to red）仍否决。
  const textNouns = [...plain.matchAll(fresh(TEXT_NOUN_RE))].map(m => m.index)
  const allowTargetModifiers = textNouns.length > 0
    && hasTextValueOperation(clause, action, actions, spans, plain)
  const appearance = [COLOR_RE, STYLE_RE, MATERIAL_RE, POSITION_RE, LIGHT_RE, SHAPE_OR_FORMAT_RE]
    .flatMap(re => [...plain.matchAll(fresh(re))].map(m => ({ start: m.index, end: m.index + m[0].length })))
  for (const hit of appearance) {
    if (allowTargetModifiers && textNouns.some(n => hit.end <= n)) continue
    return false
  }
  if (STYLE_SUFFIX_RE.test(plain.trim().replace(/[。.!?！？]+$/, ''))) return false
  if (TRANSLATE_RE.test(action.raw)) return true
  if (spans.some(s => s.start >= action.end && isNewValueAt(clause, s.start) && !isStyleLike(s.content))) return true
  if (CONTENT_RE.test(plain)) return true
  return true
}

const IMAGE_CONTEXT_RE = /画内|画面|图中|图片|图像|画布|场景|\b(?:image|picture|photo|scene|canvas|layout|illustration)\b/i
const TEXT_NOUN_RE = /(?:画内文字|画面文字|图中文字|文字|文本|字样|字幕|标语|(?<!招牌)字(?!体|号|形|样|色)|texts?|wording|lettering|inscription|caption|words?)/i
// 新增文字专用名词表：标题/副标题可明确授权新增，但不能让“改标题”变成内容操作。
const ADD_TEXT_NOUN_RE = /(?:画内文字|画面文字|图中文字|文字|文本|字样|字幕|标语|标题|副标题|(?<!招牌)字(?!体|号|形|样|色)|texts?|wording|lettering|inscription|caption|titles?|sub-?titles?|headlines?|headings?|words?)/i
const TEXT_CUE_RE = /\b(?:saying|says|said|reading|reads|read|with\s+(?:the\s+)?(?:text|words?|wording|lettering)|with\s+text|text\s+that|words?|wording|lettering|inscription)\b|写着|写有|读作/i
const ADD_CARDINAL = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }

function findRegexAction(clause, re, spans) {
  for (const m of clause.matchAll(fresh(re))) {
    if (!inSpans(m.index, spans)) return { start: m.index, end: m.index + m[0].length, raw: m[0] }
  }
  return null
}

function requestedAddCount(clause) {
  const word = clause.match(/(\d+|[一二两三四五六七八九十]+)\s*(?:个|处|行|条|句|段|块)?\s*(?:新的?)?(?:画内|画面|图中)?(?:文字|文本|标题|副标题|招牌|字样|字幕|标语|字|signs?|texts?|titles?|subtitles?|banners?|lines?)/i)
    || clause.match(/\b(?:add|write|insert|include|append)\s+(a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+)?\s*(?:new\s+)?(?:signs?|texts?|titles?|subtitles?|lines?)\b/i)
  if (!word) return 1
  const raw = word[1] || '1'
  const lower = raw.toLowerCase()
  const n = ADD_CARDINAL[lower] ?? parseNumber(raw)
  return Number.isInteger(n) && n > 0 ? Math.min(n, 10) : 1
}

function authorizeAddText(clause, spans, refs, state) {
  if (ADD_TEXT_NEG_RE.test(clause)) return
  const add = findAddAction(clause, spans)
  const write = findRegexAction(clause, WRITE_RE, spans)
  const writeNew = write && /\bnew\b|新(?:的|建|增)?/i.test(clause) ? write : null
  const candidates = [add, writeNew].filter(Boolean)
  if (!candidates.length || candidates.every(a => negatedBefore(clause.slice(0, a.start)))) return

  const hasTextNoun = ADD_TEXT_NOUN_RE.test(stripQuoted(clause))
  const hasCue = TEXT_CUE_RE.test(clause)
  const hasQuote = spans.length > 0
  const imageContext = IMAGE_CONTEXT_RE.test(clause) || refs.length > 0
  let authorized = false
  if (writeNew && !negatedBefore(clause.slice(0, writeNew.start))
    && (imageContext || hasTextNoun || hasQuote) && !COLOR_RE.test(stripQuoted(clause))
    && !POSITION_RE.test(stripQuoted(clause)) && !LIGHT_RE.test(stripQuoted(clause))
    && !DESCRIPTOR_NOUN_RE.test(stripQuoted(clause)) && !MATERIAL_RE.test(stripQuoted(clause))) authorized = true
  if (add && !negatedBefore(clause.slice(0, add.start))
    && (hasTextNoun || hasCue || (hasQuote && imageContext))) authorized = true
  if (!authorized) return
  state.allowTextAdd = true
  state.textAddCount += requestedAddCount(clause)
}

const CHINESE_REPLACE_VERB_RE = /^(?:改成|改为|换成|换为|替换成|替换为|写成|写作|变成|变为|译成|译为|设置为|设为)$/
const REPLACE_VERB_RE = /^(?:改成|改为|换成|换为|替换成|替换为|写成|写作|变成|变为|译成|译为|设置为|设为|set|sets|setting|change|changes|changed|changing|replace|replaces|replaced|replacing|convert|converts|converted|converting|update|updates|updated|updating|rewrite|rewrites|rewrote|rewriting|rewritten|reword|rewords|reworded|rewording|turn|turns|turned|turning|swap|swaps|swapped|swapping|put|puts|putting|type|types|typed|typing)$/i
const WRITE_ACTION_RAW_RE = /^(?:write|writes|wrote|writing|print|prints|printed|printing|inscribe|inscribes|inscribed|inscribing|写|写上|写下|写出|写入)$/i
const ONLY_TEXT_TARGET_RE = /^(?:(?:the|a|an|this|that)\s+)?(?:sign|signs|title|titles|subtitle|subtitles|text|texts|wording|lettering|文字|文本|标题|副标题|招牌|字样|字幕|标语)$/i

function isStyleLike(text) {
  const value = text.trim().replace(/[。.!?！？]+$/, '')
  if (!value) return true
  return DESCRIPTOR_NOUN_RE.test(value) || COLOR_RE.test(value) || STYLE_RE.test(value) || MATERIAL_RE.test(value)
    || POSITION_RE.test(value) || LIGHT_RE.test(value) || SHAPE_OR_FORMAT_RE.test(value) || STYLE_SUFFIX_RE.test(value)
}

// 明确的内容值操作：内容词、新值，或“改成/替换为/to X”等带非样式新值的操作。
function hasTextValueOperation(clause, action, actions, spans, plain) {
  if (CONTENT_RE.test(plain)) return true
  if (spans.some(s => s.start >= action.end && isNewValueAt(clause, s.start) && !isStyleLike(s.content))) return true
  for (const a of actions) {
    const raw = a.raw.trim()
    if (TRANSLATE_RE.test(raw)) return true
    let nextAction = clause.length
    for (const other of actions) if (other.start >= a.end && other.start < nextAction) nextAction = other.start
    const segment = stripQuoted(clause.slice(a.end, nextAction))
    if (CHINESE_REPLACE_VERB_RE.test(raw)) {
      const rest = segment.trim()
      if (rest && !isStyleLike(rest)) return true
    } else if (REPLACE_VERB_RE.test(raw)) {
      const intro = segment.match(/\b(?:to|into|as|with)\b|→|->|=>/i)
      if (intro) {
        const value = segment.slice(intro.index + intro[0].length).trim()
        if (value && !isStyleLike(value)) return true
      }
    } else if (WRITE_ACTION_RAW_RE.test(raw)) {
      const rest = segment.trim()
      if (rest && !ONLY_TEXT_TARGET_RE.test(rest) && !isStyleLike(rest)) return true
    }
  }
  // TEXT_ACTION_RE 会把“改写成/改写为/修改成”等复合动词拆开，补一层短语识别。
  const compound = plain.match(/(?:写成|写作|改写成|改写为|修改成|修改为|替换成|替换为|换成|换为|变成|变为|译成|译为|翻译成|翻译为|设置为|设为|改成|改为)\s*(.*)$/)
  if (compound) {
    const rest = compound[1].trim()
    if (rest && !isStyleLike(rest)) return true
  }
  return false
}

// 仅靠泛化的“改招牌/改标题”不能授权；必须出现明确内容操作（文字/内容/翻译/替换/新文字）或点名旧值/序号。
function hasExplicitContentOperation(clause, action, occ, actions, spans) {
  const spanStart = Math.min(action.start, occ.start)
  const boundary = Math.max(action.end, occ.end)
  let spanEnd = clause.length
  for (const a of actions) if (a.start >= boundary && a.start < spanEnd) spanEnd = a.start
  const plain = stripQuoted(clause.slice(spanStart, spanEnd))
  if (TEXT_NOUN_RE.test(plain)) return true
  return hasTextValueOperation(clause, action, actions, spans, plain)
}

function analyzeClause(clause, ctx) {
  const { textItems, source, authorizedText, keptText, state } = ctx
  if (!textItems.length) {
    // 没有原文字项时也要识别“新增画内文字”的明确授权，避免解锁后误拦。
    const spans = quoteSpans(clause)
    const refs = findReferents(clause, spans)
    authorizeAddText(clause, spans, refs, state)
    return
  }
  const spans = quoteSpans(clause)
  const refs = findReferents(clause, spans)
  const olds = findOldMatches(clause, spans, textItems, refs)
  const actions = findActions(clause, spans)
  const unquoted = stripQuoted(clause)
  const allFlag = ALL_RE.test(unquoted)
  const ordinal = parseOrdinalTargets(unquoted, textItems, source)
  if (ordinal.invalid) throw new Error('画内文字项序号不存在，请核对后重试')
  authorizeAddText(clause, spans, refs, state)

  const kindBase = kind => {
    if (!textItems.length) return new Set()
    if (kind === 'text') return new Set(textItems.map(t => t.index))
    return new Set(textItems.filter(t => t.kind === kind).map(t => t.index))
  }
  const specificKindItems = new Set()
  for (const r of refs) if (r.kind !== 'text') for (const idx of kindBase(r.kind)) specificKindItems.add(idx)
  const oldMatchedIndices = new Set(olds.map(o => o.item.index))

  const occurrences = [
    ...refs.map(r => ({ ...r, type: 'ref', key: 'r' + r.start + r.kind })),
    ...olds.map(o => ({ ...o, type: 'old', key: 'o' + o.start + o.value })),
  ]
  if (!occurrences.length && ordinal.explicit) {
    for (const span of ordinal.spans) {
      occurrences.push({ ...span, type: 'ordinal', kind: 'ordinal', key: 'n' + span.start })
    }
  }
  // 动作只作用于本分句真正指向的文字项：跨 but/while/then、因果从句或“并/同时/然后”的
  // 动作不能因为距离近就误绑到另一项；“and”只有在同一动作已拥有前项文字宾语、且 and 后
  // 只是并列宾语（没有描述谓语/新谓语）时才视为并列，避免后句反向授权前项。
  const AND_CLAUSE_PREDICATE_RE = /\b(?:says?|said|reads?|reading|written|writes?|wrote|shows?|showed|displays?|displayed|contains?|contained|features?|featured|has|have|had|is|are|was|were|be|being|been|stays?|remains?|keeps?|kept|means?|meant|spells?|spelled)\b|写着|写有|写的是|显示|内容是|意思是|保持|维持|仍然/i
  const actionBlocked = (a, occ) => {
    const s = a.end <= occ.start ? a.end : a.start >= occ.end ? occ.end : null
    const e = a.end <= occ.start ? occ.start : a.start >= occ.end ? a.start : null
    if (s == null || s === e) return false
    const between = stripQuoted(clause.slice(s, e))
    if (/\b(?:but|while|then)\b|但是|但|同时|然后|并且|并/i.test(between)) return true
    if (/\b(?:because|since)\b|因为|由于/i.test(between)) return true
    if (/\b(?:says?|said|reads?|reading|written|shows?|displays?|contains?)\b|写着|写有|显示/i.test(between)) return true
    if (/\band\b/i.test(between)) {
      const ands = [...between.matchAll(/\band\b/gi)]
      const last = ands[ands.length - 1]
      const andEnd = s + last.index + last[0].length
      const tail = stripQuoted(clause.slice(andEnd))
      if (AND_CLAUSE_PREDICATE_RE.test(tail)) return true
      return !occurrences.some(o => o !== occ && o.start >= s && o.end <= andEnd - last[0].length)
    }
    return false
  }
  const candidateSet = (occ, forKeep) => {
    if (occ.type === 'ordinal') {
      return new Set(textItems.map(t => t.index).filter(idx => ordinal.indices.has(idx)))
    }
    if (occ.type === 'old') {
      let set = new Set(textItems.filter(t => t.text === occ.value).map(t => t.index))
      if (specificKindItems.size) set = intersect(set, specificKindItems)
      if (ordinal.explicit) set = intersect(set, ordinal.indices)
      if (forKeep) return set
      if (!set.size) return set
      if (set.size === 1 || allFlag || ordinal.explicit) return set
      return new Set()
    }
    let set = kindBase(occ.kind)
    if (oldMatchedIndices.size) {
      const inter = intersect(set, oldMatchedIndices)
      if (!forKeep) set = inter
      else if (inter.size) set = inter
    }
    if (ordinal.explicit) set = intersect(set, ordinal.indices)
    if (forKeep) return set
    if (!set.size) return set
    if (oldMatchedIndices.size || ordinal.explicit) return set
    if (allFlag) return set
    return set.size === 1 ? set : new Set()
  }
  const rawCandidates = occ => {
    if (occ.type === 'ordinal') return new Set(ordinal.indices)
    if (occ.type === 'old') {
      let set = new Set(textItems.filter(t => t.text === occ.value).map(t => t.index))
      if (specificKindItems.size) set = intersect(set, specificKindItems)
      if (ordinal.explicit) set = intersect(set, ordinal.indices)
      return set
    }
    let set = kindBase(occ.kind)
    if (oldMatchedIndices.size) set = intersect(set, oldMatchedIndices)
    if (ordinal.explicit) set = intersect(set, ordinal.indices)
    return set
  }

  for (const occ of occurrences) {
    const before = edgeForBefore(clause.slice(Math.max(0, occ.start - 32), occ.start))
    const after = edgeForAfter(clause.slice(occ.end, Math.min(clause.length, occ.end + 32)))
    const keepExplicit = KEEP_BEFORE_RE.test(before) || KEEP_AFTER_RE.test(after)
    let best = null, bestDist = Infinity, bestBefore = false
    for (const a of actions) {
      if (actionBlocked(a, occ)) continue
      const dist = a.end <= occ.start ? occ.start - a.end : a.start >= occ.end ? a.start - occ.end : 0
      const isBefore = a.end <= occ.start
      if (dist < bestDist || (dist === bestDist && isBefore && !bestBefore)) {
        best = a; bestDist = dist; bestBefore = isBefore
      }
    }
    if (bestDist > 60) best = null
    if (best) {
      if (negatedBefore(clause.slice(0, best.start))) {
        if (!OTHER_RE.test(unquoted)) {
          for (const idx of candidateSet(occ, true)) keptText.add(idx)
        }
        continue
      }
      if (!isContentEdit(clause, best, occ, actions, spans)) continue
      const explicit = occ.type === 'ref'
        ? hasExplicitContentOperation(clause, best, occ, actions, spans)
        : true
      if (explicit) {
        const raw = rawCandidates(occ)
        if (!raw.size) throw new Error('未找到对应的画内文字项，请核对后重试')
        const ordinalExplicit = ordinal.explicit || occ.type === 'ordinal'
        const unambiguousByOld = occ.type === 'ref' && oldMatchedIndices.size > 0
        if (raw.size > 1 && !allFlag && !ordinalExplicit && !unambiguousByOld) {
          throw new Error('画内文字项不明确，请重试并指明具体文字项')
        }
        for (const idx of raw) authorizedText.add(idx)
        if (/(?:删(?:掉|除)|移除|去掉|去除|清除|清空|隐藏|不显示|\b(?:remove|delete|erase|clear|hide|omit)\b)/i.test(best.raw)) {
          for (const idx of raw) state.allowTextDeleteIndices.add(idx)
        }
      }
    }
    if (keepExplicit && !OTHER_RE.test(unquoted)) {
      for (const idx of candidateSet(occ, true)) keptText.add(idx)
    }
  }
  if (OTHER_RE.test(unquoted)) {
    const scopes = refs
      .map(r => kindBase(r.kind))
      .filter(scope => scope.size > 0)
    if (scopes.length) state.otherKeepScopes.push(...scopes)
  }
}

export function createLayoutTags(source, feedback, hardNote) {
  const edits = { allowed: new Set(), kept: new Set(), mentioned: new Set(), weights: new Set() }
  for (const request of [feedback, hardNote]) if (typeof request === 'string') editTargets(request, edits)
  const { allowed, kept, mentioned, weights } = edits
  const requests = [feedback, hardNote].filter(value => typeof value === 'string' && value.trim())
  const textItems = source.base.items.flatMap((item, index) => typeof item.text === 'string'
    ? [{ index, item, kind: classifyTextItem(item), text: item.text }] : [])
  const authorizedText = new Set()
  const keptText = new Set()
  const state = { allowTextAdd: false, textAddCount: 0, allowTextDeleteIndices: new Set(), otherKeepScopes: [] }
  for (const request of requests) {
    for (const clause of splitClauses(request, textItems)) {
      analyzeClause(clause, { textItems, source, authorizedText, keptText, state })
    }
  }
  const otherKeptText = new Set()
  for (const scope of state.otherKeepScopes) {
    for (const idx of scope) if (!authorizedText.has(idx)) otherKeptText.add(idx)
  }
  const editableText = new Set([...authorizedText].filter(index => !keptText.has(index) && !otherKeptText.has(index)))
  const originals = new Set()
  const editable = key => {
    if (kept.has(key) || weights.has(key)) return false
    if (allowed.has(key)) return true
    const category = key.startsWith('@') ? 'trigger' : 'quality'
    return allowed.has(category) && !kept.has(category)
  }
  const snapshot = value => tokens(value).filter(({ key }) => {
    originals.add(key)
    return !editable(key)
  })
  // 用户点名的新替代词由模型写入，模型自行添加的质量词不能跟着回填进入结果。
  const managed = ({ key }) => originals.has(key) ? !editable(key) : !key.startsWith('@') && !mentioned.has(key)
  const plan = (original, arrayKey) => {
    const caption = [snapshot(original.caption)]
    const tags = (original[arrayKey] || []).map(snapshot)
    return item => {
      const restored = restore(item.caption, caption, managed, weights)
      if (!restored) throw new Error('请保留各元素的实际描述，不要把其它字段的标签作为 caption')
      item.caption = restored
      const list = restore(item[arrayKey], tags, managed, weights)
      if (list) item[arrayKey] = list
    }
  }
  const summary = plan(source.base.summary, 'meta')
  const items = source.base.items.map(item => plan(item, 'tags'))
  const preserveText = textItems.length === 0 || textItems.some(t => !editableText.has(t.index))

  const protectedTextIndices = new Set(textItems.filter(t => !editableText.has(t.index)).map(t => t.index))
  const textItemIndices = new Set(textItems.map(t => t.index))
  const stripEditable = value => {
    if (typeof value !== 'string') return value
    const removable = tokens(value).filter(t => editable(t.key))
    return removable.length ? withoutTags(value, removable) : value
  }
  const stripItemEditableTags = item => {
    const caption = stripEditable(item.caption)
    if (caption) item.caption = caption
    if (Array.isArray(item.tags)) item.tags = item.tags.map(stripEditable).filter(Boolean)
  }

  const protect = (positive, locked) => {
    const data = JSON.parse(positive)
    if (!data || !Array.isArray(data.items)) throw new Error('Layout items 无效，请重试')
    if (data.items.some(item => item && typeof item === 'object' && 'text' in item && item.label !== 'text')) {
      throw new Error('只有 label=text 的画内文字项可以包含 text 字段')
    }
    summary(data.summary)
    if (locked) {
      if (data.items.length !== source.base.items.length
        || data.items.some((item, i) => item.label !== source.base.items[i].label
          || JSON.stringify(item.bbox) !== JSON.stringify(source.base.items[i].bbox))) {
        throw new Error('保持 Layout 几何时画内文字项的顺序或数量不符，请重试')
      }
      for (const [i, item] of data.items.entries()) {
        items[i]?.(item)
        if (typeof source.base.items[i].text === 'string'
          && (!editableText.has(i) || typeof item.text !== 'string' || !item.text.trim())) {
          item.text = source.base.items[i].text
        }
      }
      return JSON.stringify(data)
    }

    const sameOrder = data.items.length === source.base.items.length
      && data.items.every((item, i) => item.label === source.base.items[i].label)
    const textKeyIndex = new Map()
    for (const t of textItems) {
      const key = JSON.stringify([source.base.items[t.index].label, t.text])
      textKeyIndex.set(key, textKeyIndex.has(key) ? null : t.index)
    }
    const claims = data.items.map(item => {
      const list = []
      const cap = source.captionIndex(item)
      if (cap != null) list.push(['caption', cap])
      const box = source.boxIndex(item)
      if (box != null) list.push(['bbox', box])
      if (typeof item.text === 'string') {
        const ti = textKeyIndex.get(JSON.stringify([item.label, item.text]))
        if (ti != null) list.push(['text', ti])
      }
      return { list, indices: [...new Set(list.map(([, idx]) => idx))] }
    })
    for (let i = 0; i < claims.length; i++) {
      if (claims[i].indices.length > 1) {
        throw new Error('无法核对画内文字项归属，请保留原 caption、bbox 或原文字后重试')
      }
    }
    const mapping = new Array(data.items.length).fill(null)
    const owner = new Map()
    // caption / bbox 是强身份；仅靠文字命中的候选是弱身份。
    // 先落强身份，弱身份撞到已归属原项时按新增项处理，避免“新增同文字招牌”误报重复。
    const strong = ci => claims[ci].list.some(([kind]) => kind === 'caption' || kind === 'bbox')
    for (let ci = 0; ci < data.items.length; ci++) {
      if (claims[ci].indices.length !== 1 || !strong(ci)) continue
      const idx = claims[ci].indices[0]
      if (owner.has(idx)) throw new Error('多个元素对应同一原 Layout 项，请重试')
      owner.set(idx, ci)
      mapping[ci] = idx
    }
    for (let ci = 0; ci < data.items.length; ci++) {
      if (claims[ci].indices.length !== 1 || strong(ci)) continue
      const idx = claims[ci].indices[0]
      if (owner.has(idx)) continue
      owner.set(idx, ci)
      mapping[ci] = idx
    }
    // 排除法：仅同标签未归属的原项与候选都恰好只剩一个且仍在原下标时，身份才可核实。
    // 删掉原项后在别处追加同标签新项不能靠排除法吞并，否则会静默挪动原项位置/覆盖原文。
    const unmatchedByLabel = new Map()
    for (let idx = 0; idx < source.base.items.length; idx++) {
      if (owner.has(idx)) continue
      const label = source.base.items[idx].label
      if (!unmatchedByLabel.has(label)) unmatchedByLabel.set(label, [])
      unmatchedByLabel.get(label).push(idx)
    }
    for (const [label, sourceIdxs] of unmatchedByLabel) {
      if (sourceIdxs.length !== 1) continue
      const idx = sourceIdxs[0]
      if (mapping[idx] != null || owner.has(idx)) continue
      if (data.items[idx]?.label !== label || claims[idx].indices.length) continue
      mapping[idx] = idx
      owner.set(idx, idx)
    }
    for (let ci = 0; ci < data.items.length; ci++) {
      if (mapping[ci] != null || claims[ci].indices.length) continue
      // 同序兜底只用于非受保护文字项，且该原项尚未被其它候选占用。
      if (sameOrder && !protectedTextIndices.has(ci) && !owner.has(ci)) {
        mapping[ci] = ci
        owner.set(ci, ci)
      }
    }

    const unmatchedProtected = [...protectedTextIndices].filter(idx => !owner.has(idx))
    const unmatchedCandidates = data.items.map((_, ci) => ci).filter(ci => mapping[ci] == null)
    const unmatchedEditable = [...editableText].filter(idx => !owner.has(idx))
    const undeletedText = unmatchedEditable.filter(idx => !state.allowTextDeleteIndices.has(idx))
    if (undeletedText.length) {
      throw new Error('修改画内文字不能隐式删除原文字项；如需删除，请明确指定要删除的文字内容')
    }
    const extraTextCount = unmatchedCandidates.filter(ci => {
      const item = data.items[ci]
      return typeof item.text === 'string' || item.label === 'text'
    }).length
    if (unmatchedProtected.length) {
      const plausible = unmatchedCandidates.filter(ci => {
        const item = data.items[ci]
        return typeof item.text === 'string' || item.label === 'text'
      })
      if (plausible.length) {
        throw new Error('无法核对画内文字项归属，请保留原文字项后重试')
      }
      for (const idx of unmatchedProtected) {
        const clone = structuredClone(source.base.items[idx])
        stripItemEditableTags(clone)
        items[idx]?.(clone)
        // 按原位置补回，避免模型漏项后被静默挪到末尾改变原布局顺序。
        const at = Math.min(idx, data.items.length)
        data.items.splice(at, 0, clone)
        mapping.splice(at, 0, null)
      }
    } else if (unmatchedCandidates.length) {
      const extraText = unmatchedCandidates.filter(ci => {
        const item = data.items[ci]
        return typeof item.text === 'string' || item.label === 'text'
      })
      if (extraText.length > 0 && (!state.allowTextAdd || extraText.length > state.textAddCount)) {
        throw new Error('出现未获授权的画内文字，请保留原文字项后重试')
      }
    }
    if (extraTextCount > state.textAddCount + unmatchedEditable.length) {
      throw new Error('出现未获授权的画内文字，请保留原文字项后重试')
    }

    for (const [ci, item] of data.items.entries()) {
      const index = mapping[ci]
      if (index == null) continue
      items[index]?.(item)
      const originalText = source.base.items[index].text
      if (typeof originalText === 'string'
        && (protectedTextIndices.has(index) || typeof item.text !== 'string' || !item.text.trim())) item.text = originalText
    }
    return JSON.stringify(data)
  }
  protect.hasTags = originals.size > 0
  protect.hasText = preserveText
  protect.protectedTextValues = textItems.filter(item => !editableText.has(item.index)).map(item => item.text)
  return protect
}
