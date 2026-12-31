
/**
 * 提示词引擎 —— 从本机 DSH 插件（lib/index.js）抽出的纯逻辑。
 *
 * 抽取原则：**只搬不依赖 DSH 宿主的部分**。
 * 原版依赖 ctx.llm / ctx.webServer / ctx.attachments，这里全部剥离：
 *   - 调模型      -> llm.js（OpenAI 兼容客户端）
 *   - 路由        -> server.js
 *   - 附件存储    -> 内存/临时文件
 *
 * 这些函数与插件版逐行对应（族规则拼装、格式规范化、长度预算、相机角度），
 * 所以两边产出的提示词风格一致。
 */

import { qualityDirection } from './art-direction.js'
import { cleanNibbles } from './nibbles.js'
import { bboxInstruction } from './moss-bbox.js'

// ── 基础工具 ────────────────────────────────────────────────────────────────

export const asString = (v) => (v === undefined || v === null ? '' : String(v))

/** 字段值转文本：对象/数组序列化成紧凑 JSON，而不是 "[object Object]"。
 *  MOSS-Image 的 Layout 输出就是嵌套对象，必须保住结构。 */
export function fieldText(v) {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'object') {
    try { return JSON.stringify(v) } catch { return String(v) }
  }
  return String(v)
}

// 安全标签（safe / sensitive / nsfw / explicit）已按要求停用：
// 正向提示词不再自动追加，也不在系统提示里要求模型输出。

/**
 * 从模型输出里抽出 JSON（宽容解析）。
 *
 * 模型经常在 JSON 字符串值内部直接换行（而不是 \n 转义），会让 JSON.parse 失败。
 * 一旦失败就会把整坨 JSON 当提示词交给用户 —— 完全不可用。
 * 这里按代价从低到高依次尝试。
 */
export function extractJson(text) {
  if (!text) return null
  let s = String(text).trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const i = s.indexOf('{')
  const j = s.lastIndexOf('}')
  if (i >= 0 && j > i) s = s.slice(i, j + 1)

  const attempts = [
    s,
    s.replace(/,(\s*[}\]])/g, '$1'),
    escapeBareControlCharsInStrings(s),
    /'\s*:/.test(s) ? s.replace(/'/g, '"') : null,
  ]
  for (const a of attempts) {
    if (!a) continue
    try {
      const v = JSON.parse(a)
      if (v && typeof v === 'object') return v
    } catch { /* 试下一种 */ }
  }
  try {
    const v = JSON.parse(escapeBareControlCharsInStrings(s.replace(/,(\s*[}\]])/g, '$1')))
    if (v && typeof v === 'object') return v
  } catch { /* 放弃 */ }
  return null
}

/** 把 JSON 字符串值内部的裸控制字符转义。 */
export function escapeBareControlCharsInStrings(s) {
  let out = ''
  let inStr = false
  let esc = false
  for (let k = 0; k < s.length; k++) {
    const ch = s[k]
    if (esc) { out += ch; esc = false; continue }
    if (ch === '\\') { out += ch; esc = true; continue }
    if (ch === '"') { inStr = !inStr; out += ch; continue }
    if (inStr) {
      if (ch === '\n') { out += '\\n'; continue }
      if (ch === '\r') { out += '\\r'; continue }
      if (ch === '\t') { out += '\\t'; continue }
    }
    out += ch
  }
  return out
}

/**
 * 兜底：JSON 彻底解析失败时，从文本里「剥壳抽字段」。
 * 典型输入是「带真实换行的畸形 JSON」。
 */
export function salvageField(text, field) {
  const s = String(text || '')
  if (!s) return ''
  const re = new RegExp(`"${field}"\\s*:\\s*"([\\s\\S]*?)"\\s*(?=,\\s*"|\\}\\s*(?:,|$))`, 'i')
  const m = s.match(re)
  if (m) {
    return m[1]
      .replace(/\\n/g, '\n').replace(/\\r/g, '').replace(/\\t/g, ' ')
      .replace(/\\"/g, '"').replace(/\\\\/g, '\\')
      .trim()
  }
  const re2 = new RegExp(`"${field}"\\s*:\\s*"([\\s\\S]*?)["]`, 'i')
  const m2 = s.match(re2)
  return m2 ? m2[1].replace(/\\n/g, '\n').trim() : ''
}

// ── 格式规范化 ──────────────────────────────────────────────────────────────

/** 把下划线写法转成空格写法（按族决定是否转换）。 */
export function normalizeSeparators(text, family) {
  let s = asString(text)
  if (!s) return ''
  const kind = asString(family && family.kind)
  // separator: 'keep' —— 下划线本身承载语义（如 MOSS 的 video_game_capture /
  // health_bar 这类官方 meta 词），不能转成空格
  if (family && family.separator === 'keep') return s
  const wantsSpaces = kind === 'tag+NL' || kind === 'NL' || kind === 'NL+layout'
    || (family && family.separator === 'space')
  if (!wantsSpaces) return s

  const guards = []
  s = s.replace(/<[^>\n]*>/g, (m) => {
    guards.push(m)
    return `\u0000G${guards.length - 1}\u0000`
  })

  s = s.replace(/[^\s,，\n()\[\]{}]+/g, (token) => {
    if (/^score_\d+$/.test(token)) return token
    const weighted = token.match(/^([A-Za-z0-9_\-/]+):(\d+(?:\.\d+)?)$/)
    if (weighted) {
      if (/^score_\d+$/.test(weighted[1])) return token
      return `${weighted[1].replace(/_/g, ' ')}:${weighted[2]}`
    }
    if (!/^[A-Za-z0-9_\-/]+$/.test(token)) return token
    return token.replace(/_/g, ' ')
  })

  s = s.replace(/\u0000G(\d+)\u0000/g, (_m, i) => guards[Number(i)] || '')
  s = s.replace(/[ \t]{2,}/g, ' ')
  return s
}

/** 确定性清除画师标签与流水线语法（模型不保证遵守提示词）。 */
export function stripForbidden(text, wording) {
  let s = asString(text)
  if (!s) return ''
  // artist:xxx / @xxx / @[a|b] —— 只删「前缀式」写法
  s = s.replace(/(^|[,\s])artist:\s*[^,\n]+/gi, '$1')
  s = s.replace(/(^|[^A-Za-z0-9_@])@\[[^\]]*\]/g, '$1')
  // @ token 允许内部 `-` 与单点分段；连续多点后紧跟 token 字符时属于模型新增的
  // 近似扩展（`@abc..def` / `@abc...def`），整段移除，避免只删 base 留下 `.def` 碎片。
  // 句末省略号（`@abc...` 后无 token 内容）不吞掉点，交给 guard 保护准确 token 与标点。
  const removedMarker = '\u0000ATREMOVED\u0000'
  const beforeTokenRemoval = s
  s = s.replace(/(^|[^A-Za-z0-9_@])@[A-Za-z0-9_-]+(?:\.+[A-Za-z0-9_-]+)*/g,
    (_match, before) => `${before}${removedMarker}`)
  if (s !== beforeTokenRemoval) {
    // 只在移除点周围清理：两侧相邻分隔符合并为一个列表逗号，行尾悬空逗号/顿号
    // （`A lamp, @abc...def` / `A lamp、@abc...def`）删除；正常句末 `. ! ?` 与其他
    // 列表内部逗号不受影响。
    s = s.replace(new RegExp(`[ \\t]*[,，、]+[ \\t]*${removedMarker}[ \\t]*[,，、]+[ \\t]*(?=[ \\t]*(?:\\r?\\n|$))`, 'g'), '')
    s = s.replace(new RegExp(`([,，、])(?:[ \\t]*${removedMarker}[ \\t]*[,，、])+[ \\t]*`, 'g'), '$1 ')
    s = s.replace(new RegExp(`[ \\t]*[,，、]+[ \\t]*${removedMarker}(?=[ \\t]*(?:\\r?\\n|$))`, 'g'), '')
    s = s.split(removedMarker).join('')
  }
  s = s.replace(/\(\s*\)|（\s*）/g, '')
  // 清理移除 @ token 后遗留的悬空标点，不改变正常句末标点。
  s = s.replace(/[,，、][ \t]*([.。!?;；！？])/g, '$1')
  s = s.replace(/^[ \t]*,+[ \t]*/, '')
  s = s.replace(/[ \t]+([,.;!?。，；！？])/g, '$1')
  // BREAK / // 注释
  s = s.replace(/\bBREAK\b/g, '')
  s = s.replace(/[ \t]*\/\/[^\n]*/g, '')
  // 禁用直白解剖词 -> 体系标准词
  const w = wording || {}
  const rep = w.replacements || {}
  for (const [from, to] of Object.entries(rep)) {
    if (!from || !to) continue
    const re = new RegExp(`(^|[,\\s])${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([,\\s]|$)`, 'gi')
    s = s.replace(re, `$1${to}$2`)
  }
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(?:,[ \t]*){2,}/g, ',')
    .replace(/^[ \t]*,+[ \t]*/, '')
    .replace(/^[ \t]*[.,;:!?。，；：！？]+(?=[ \t]|$)/, '')
    .trim()
}

/**
 * 确定性清除正向里的质量词与安全标签。
 *
 * 为什么必须用代码做：模型被反复要求「不要质量词」仍会漏回来（实测润色时
 * 稳定复现 masterpiece, best quality）。提示词工程只能降低概率，不能保证；
 * 这里是硬性兜底——删掉一两个评价词无害，留着则偏离工作台约定。
 *
 * 注意只清「独立标签」形态，不碰 as 短语中心的正文（如 "high quality fabric"）。
 */
export const QUALITY_WORDS = Object.freeze([
  'masterpiece', 'best quality', 'good quality', 'high quality', 'top quality',
  'very aesthetic', 'amazing quality', 'absurdres', 'highres', 'ultra detailed',
  'extremely detailed', 'super fine illustration', 'highly detailed',
  'best quality:', 'very awa', 'worst aesthetic',
])

const SAFETY_WORDS = ['safe', 'sensitive', 'nsfw', 'explicit']

export function stripQualityAndSafety(text) {
  let s = asString(text)
  if (!s) return s
  // 整个提示词是 JSON（MOSS Layout）时不动内容，避免破坏结构
  const t = s.trim()
  if (t.startsWith('{') && t.endsWith('}')) {
    try { JSON.parse(t); return s } catch { /* 继续 */ }
  }

  const cleanedLines = s.split('\n').map((line) => {
    if (!line.trim()) return ''
    const parts = line.split(',')
    const kept = parts.filter((p) => {
      const low = p.trim().toLowerCase().replace(/^\d+\s*$/, '')
      if (!low) return true
      // 去掉带权重的写法：(masterpiece:1.2)
      const bare = low.replace(/^\(+/, '').replace(/\)+$/, '').replace(/:\s*[\d.]+$/, '').trim()
      if (QUALITY_WORDS.includes(bare)) return false
      if (SAFETY_WORDS.includes(bare)) return false
      // score_9 / score_8_up / score_7_up 这类 Pony 系质量分
      if (/^score_\d+(?:_\w+)?$/.test(bare)) return false
      return true
    })
    if (kept.length === parts.length) return line
    return kept.join(',').replace(/,[ \t]*,/g, ',').replace(/^[ \t]*,[ \t]*|,[ \t]*$/g, '').trim()
  })
  return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/** 泛称清理：具体化标签在场时删掉同维度泛称。 */
const GENERIC_WITH_CONCRETE = [
  { generic: 'school uniform', concrete: ['dress shirt', 'pleated skirt', 'sailor collar', 'blazer', 'ribbon'] },
  { generic: 'casual clothes', concrete: ['hoodie', 't-shirt', 'jeans', 'denim', 'sneakers', 'sweater'] },
  { generic: 'elegant outfit', concrete: ['evening gown', 'lace', 'pearl', 'silk dress'] },
  { generic: 'armor', concrete: ['plate armor', 'pauldron', 'breastplate', 'chainmail', 'gauntlet'] },
  { generic: 'beautiful hair', concrete: ['long hair', 'straight hair', 'bangs', 'ponytail', 'braid'] },
  { generic: 'pretty face', concrete: ['eyelashes', 'pupils', 'eyebrows', 'detailed eyes'] },
  { generic: 'kimono', concrete: ['yukata', 'obi', 'furisode'] },
  { generic: 'swimsuit', concrete: ['one-piece swimsuit', 'bikini', 'school swimsuit'] },
]

export function dropRedundantGeneric(text) {
  let s = asString(text)
  if (!s) return s
  const low = s.toLowerCase()
  for (const { generic, concrete } of GENERIC_WITH_CONCRETE) {
    if (!low.includes(generic)) continue
    if (!concrete.some((c) => low.includes(c))) continue
    s = s.split('\n').map((line) => {
      const parts = line.split(',')
      const kept = parts.filter((p) => p.trim().toLowerCase() !== generic)
      return kept.length !== parts.length ? kept.join(',') : line
    }).join('\n')
  }
  return s
}

/**
 * 安全标签兜底 —— 已停用。
 *
 * 用户要求输出不带安全标签（safe / sensitive / nsfw / explicit），
 * 所以这里保留函数签名只为兼容旧调用点，一律原样返回。
 */
export function ensureSafetyTag(text) {
  return text
}

function guardLiterals(text, values) {
  const guards = []
  let guarded = asString(text)
  const ordered = [...new Set((Array.isArray(values) ? values : []).filter(value => typeof value === 'string' && value))]
    .sort((a, b) => b.length - a.length)
  for (const value of ordered) {
    const marker = `\u0000PL${guards.length}\u0000`
    if (value.startsWith('@')) {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // `-` 属于 @ token 本体；`.` 后（含连续多点）紧跟 token 字符时也属于扩展。
      // 只有句末/标点后的 `.` 才是边界。这样 `@abc-def` / `@abc.def` / `@abc..def`
      // / `@abc...def` 不会被当作 `@abc` 原样放行，同时 `@abc.` / `@abc...` /
      // `@abc,` 等正常标点后的准确 token 仍能保护。
      const exactToken = new RegExp(`(^|[^A-Za-z0-9_@])(${escaped})(?![A-Za-z0-9_-]|\\.+[A-Za-z0-9_-])`, 'g')
      if (!exactToken.test(guarded)) continue
      exactToken.lastIndex = 0
      guarded = guarded.replace(exactToken, (_match, before) => `${before}${marker}`)
    } else {
      if (!guarded.includes(value)) continue
      guarded = guarded.split(value).join(marker)
    }
    guards.push(value)
  }
  return {
    text: guarded,
    restore(value) {
      return asString(value).replace(/\u0000PL(\d+)\u0000/g, (_match, index) => guards[Number(index)] || '')
    },
  }
}

/** 后处理三步：规范化 + 清违规 + 删泛称；用户提供的字面片段先保护再还原。 */
export function finalizeText(text, family, rules, opts = {}) {
  const source = asString(text)
  const sourceTrimmed = source.trim()
  // Parse structured Layout before inserting NUL guards; guarded JSON is not valid JSON.
  if (family?.kind === 'NL+layout' && sourceTrimmed.startsWith('{') && sourceTrimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(sourceTrimmed)
      if (obj.summary && Array.isArray(obj.items)) return sourceTrimmed
    } catch { /* malformed JSON continues through guarded cleanup and validation */ }
  }
  const guarded = guardLiterals(text, opts.preserveTokens)
  if (family?.kind === 'Nibbles') return guarded.restore(cleanNibbles(guarded.text))
  // Layout JSON 一类的结构化输出不能过词法清洗：
  // separator 会把 abs_centralized 改成 "abs centralized"，
  // 删泛称会把 JSON 里的 caption 片段误当标签删掉。
  const trimmed = guarded.text.trim()
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed)
      // Layout 的画内文字可包含 URL、换行、@ 或 BREAK；不能把 JSON 当作标签流切分。
      if (family?.kind === 'NL+layout' && obj.summary && Array.isArray(obj.items)) return guarded.restore(trimmed)
      return guarded.restore(stripForbidden(trimmed, rules && rules.wording))
    } catch { /* 不是合法 JSON，走常规清洗 */ }
  }
  let s = normalizeSeparators(stripForbidden(guarded.text, rules && rules.wording), family)
  s = dropRedundantGeneric(s)
  const cleanLabels = opts.cleanLabels ?? stripQualityAndSafety
  return guarded.restore(cleanLabels(s))
}

// ── 长度预算 ────────────────────────────────────────────────────────────────

/**
 * 长度预算已停用（用户要求去掉数量限制）。
 * 保留这个导出只为兼容旧调用点，恒返回 null。
 */
export function pickBudget() {
  return null
}

/**
 * 长度与重复体检。
 *
 * 阈值来自 2026-11 本机 A/B 实测（同一 seed，只改变提示词长度）：
 *   100 / 240 / 380 / 510 / 750 / 920 token 六档
 *   - 920 token：结构仍完整，但景别漂移、低权重细节丢失
 *   - 510 token：半身→中景，发带等细节消失
 *   - 750 token：人物朝向开始偏离 looking at viewer
 *   - 300 词（≈440 token）内：主体与细节都稳
 *
 * 另一件更关键的事：**重复比长度更致命**。
 * 实测重复同一句 25 次（仅 345 token），人物没崩，但 green jacket 被染成荧光亮绿——
 * 重复会放大该概念的权重。所以这里同时统计「同义重复度」。
 *
 * 只告警、不裁剪：裁掉内容会破坏画面语义，宁可提示让人自己决定。
 */
const LEN_LIMITS = {
  // 单位：token（约 1.45 token/词）
  'tag+NL': { target: 300, hard: 380 },   // anima（实测 510 起丢细节，压到 300 保稳）
  'NL': { target: 440, hard: 580 },       // krea2
  'NL+layout': { target: 1200, hard: 2000 }, // moss（官方条件上限 4096）
  tag: { target: 75, hard: 77 },          // noobai / generic：SDXL 77 token 硬分块
}

// Noob2 temporarily uses Anima's writing limits while retaining its own output format.
function lengthKind(family) {
  return family?.kind === 'Nibbles' ? 'tag+NL' : (asString(family?.kind) || 'tag')
}

/** Application writing budget; structured Layout data keeps its separate contract. */
export function promptBudget(family, mode = 'gen', positive = '') {
  const kind = lengthKind(family)
  if (mode === 'reverse' || (kind === 'NL+layout' && asString(positive).trim().startsWith('{'))) return null
  if (mode !== 'iterate' && !['tag+NL', 'NL+layout'].includes(kind)) return null
  return LEN_LIMITS[kind]?.target ?? null
}

export function measureLength(text, family, rules) {
  const s = asString(text)
  if (!s) return null

  // 中文没有词间空格，纯按空格分词会把一整段中文数成 1 个词。
  const cjkChars = (s.match(/[\u4e00-\u9fa5\u3040-\u30ff]/g) || []).length
  const latinWords = s.replace(/[\u4e00-\u9fa5\u3040-\u30ff]/g, ' ')
    .split(/\s+/).filter(Boolean).length
  const words = latinWords + cjkChars
  const chars = s.length
  const approxTokens = Math.round(latinWords * 1.45 + cjkChars * 1.0)

  // 结构化的 Layout JSON 不做长度/重复判定（它是数据不是散文）
  const kind = lengthKind(family)
  const lim = LEN_LIMITS[kind] || LEN_LIMITS['tag+NL']

  // 只有 moss 的 Layout JSON 才算「结构化数据」跳过判定。
  // 其它族出现 { 开头的文本，几乎都是模型把整个 JSON 信封当成了正文
  //（兜底路径），那种情况正需要长度告警，不能放过。
  const isLayoutJson = kind === 'NL+layout' && s.trim().startsWith('{')

  // 这是应用的经验告警阈值；具体分块行为由出图节点决定
  const target = lim?.target ?? null
  const hard = lim?.hard ?? null

  const value = approxTokens
  const over = hard !== null && !isLayoutJson && value > hard
  const warn = target !== null && !isLayoutJson && value > target && value <= hard

  // ── 重复度：按句统计完全相同或高度相似的句子 ──
  const dup = isLayoutJson ? { top: 0, sample: '', ratio: 0 } : detectRepetition(s)

  return {
    family, unit: 'token', value, words, chars, approxTokens, cjkChars, latinWords,
    targetMax: target, hardMax: hard,
    over, warn,
    // 剩余可用于追加画风词的余量（词）
    headroomWords: target === null ? null : Math.max(0, Math.round((target - value) / 1.45)),
    repetition: dup,
    budget: lim ? { unit: 'token', targetMax: target, hardMax: hard } : null,
  }
}

/** 找出重复度最高的一句，用来提示「你在反复说同一件事」。 */
export function detectRepetition(text) {
  const s = asString(text)
  if (!s) return { top: 0, sample: '', ratio: 0 }

  // 按句子切分（含中文句号）；换行也算分隔
  const raw = s.split(/(?<=[.!?。！？])\s+|\n+/).map((x) => x.trim()).filter((x) => x.length > 8)
  if (raw.length < 2) return { top: 1, sample: raw[0] || '', ratio: 0 }

  // 归一化后比较：小写、去标点、压空白
  const norm = (x) => x.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5 ]+/g, ' ').replace(/\s+/g, ' ').trim()
  const counts = new Map()
  for (const x of raw) {
    const k = norm(x)
    if (!k) continue
    counts.set(k, (counts.get(k) || 0) + 1)
  }
  let top = 0
  let sample = ''
  for (const [k, n] of counts) {
    if (n > top) { top = n; sample = k }
  }

  // 近似重复：把句子按词袋比对（重叠 >80% 视为同义反复）
  const keys = [...counts.keys()]
  let near = 0
  if (keys.length >= 2) {
    const bags = keys.map((k) => new Set(k.split(' ')))
    for (let i = 0; i < bags.length; i++) {
      for (let j = i + 1; j < bags.length; j++) {
        const a = bags[i]; const b = bags[j]
        const inter = [...a].filter((w) => b.has(w)).length
        // 用「较小集合」作分母：Jaccard 对短句过于严苛，
        // 「换一个词的同义复述」才是要抓的目标。
        const base = Math.min(a.size, b.size)
        if (base >= 4 && inter / base >= 0.8) near++
      }
    }
  }

  return {
    top,                       // 同一句出现的最多次数
    sample: sample.slice(0, 80),
    ratio: raw.length ? Math.round(((top - 1 + near) / raw.length) * 100) : 0,
    sentences: raw.length,
    nearPairs: near,
  }
}

// ── 相机角度（吸收自 ComfyUI_VNCCS_Utils）─────────────────────────────────

/**
 * 相机角度 → 提示词片段。
 * 映射词沿用 VNCCS 的 azimuth_map / elevation_map（Multiple-Angles LoRA 的
 * 标准语言，改词就失效）。取档用最近邻，平手取先出现者（与 Python min 一致）。
 */
export function cameraPrompt(cam, cfgIn) {
  const cfg = cfgIn || {}
  const state = cam || {}
  const style = asString(state.style || cfg.style) === 'generic' ? 'generic' : 'standard'

  const azKeys = Object.keys(cfg.方位 || {}).filter((k) => k !== '_comment').map(Number)
  let az = Number(state.azimuth)
  if (!Number.isFinite(az)) az = 0
  az = ((az % 360) + 360) % 360
  let azPick = 0
  if (azKeys.length) {
    const norm = az > 337.5 ? 0 : az
    azPick = azKeys.reduce((best, k) => (Math.abs(k - norm) < Math.abs(best - norm) ? k : best), azKeys[0])
  }

  const elKeys = Object.keys(cfg.仰俯 || {}).filter((k) => k !== '_comment').map(Number)
  let el = Number(state.elevation)
  if (!Number.isFinite(el)) el = 0
  let elPick = 0
  if (elKeys.length) {
    elPick = elKeys.reduce((best, k) => (Math.abs(k - el) < Math.abs(best - el) ? k : best), elKeys[0])
  }

  const distKeys = Object.keys(cfg.景别 || {}).filter((k) => k !== '_comment')
  const dist = distKeys.includes(asString(state.distance)) ? asString(state.distance)
    : (distKeys.includes(asString(cfg.default && cfg.default.distance))
      ? asString(cfg.default.distance) : distKeys[0])

  const azEntry = (cfg.方位 || {})[azPick] || {}
  const elEntry = (cfg.仰俯 || {})[elPick] || {}
  const distEntry = (cfg.景别 || {})[dist] || {}
  const pick = (e) => asString(style === 'generic' ? (e.generic || e.standard) : e.standard)

  const parts = []
  if (cfg.includeTrigger) parts.push(asString(cfg.trigger) || '<sks>')
  parts.push(pick(azEntry))
  parts.push(pick(elEntry))
  parts.push(pick(distEntry) || dist)

  // 补充词组：单选组只取第一个（防配置写坏时输出冲突词）
  const sup = (cfg.补充 && Array.isArray(cfg.补充.groups)) ? cfg.补充.groups : []
  const picked = []
  const selected = {}
  const sel = state.extras && typeof state.extras === 'object' ? state.extras : {}
  for (const g of sup) {
    if (!g || !g.id) continue
    const want = Array.isArray(sel[g.id]) ? sel[g.id] : []
    const hit = []
    for (const it of (Array.isArray(g.items) ? g.items : [])) {
      const tag = asString(it && it.tag)
      if (tag && want.includes(tag)) hit.push(tag)
    }
    if (hit.length) {
      const use = (g.single && !g.multi) ? hit.slice(0, 1) : hit
      selected[g.id] = use
      picked.push(...use)
    }
  }
  const extraText = picked.join(' ')
  const ordered = (cfg.补充 && cfg.补充.position === 'before')
    ? [extraText, ...parts] : [...parts, extraText]

  // 本质是仰俯的词（aerial/god's eye/ground level）与非零仰俯同时用会矛盾
  const conflicts = []
  for (const g of sup) {
    for (const it of (Array.isArray(g.items) ? g.items : [])) {
      if (!it || !it.elevationConflict) continue
      if (picked.includes(asString(it.tag)) && elPick !== 0) {
        conflicts.push(`${asString(it.tag)} 与 ${asString(elEntry.standard) || (elPick + '°')} 语义重叠`)
      }
    }
  }

  return {
    text: ordered.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
    azimuth: azPick, elevation: elPick, distance: dist, style,
    extras: selected, conflicts,
    trigger: cfg.includeTrigger ? (asString(cfg.trigger) || '<sks>') : '',
    labels: {
      azimuth: asString(azEntry.label),
      elevation: asString(elEntry.label),
      distance: asString(distEntry.label),
    },
  }
}

/** 从提示词反解相机角度（界面回填用）。 */
export function cameraFromPrompt(text, cfg) {
  const raw = asString(text)
  const triggerRe = new RegExp(String(cfg.trigger || '<sks>').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  const low = raw.replace(triggerRe, ' ').replace(/\s+/g, ' ').trim().toLowerCase()
  const found = { azimuth: null, elevation: null, distance: null, includeTrigger: triggerRe.test(raw) }

  for (const [k, v] of Object.entries(cfg.方位 || {})) {
    if (k === '_comment') continue
    const words = [v.standard, v.generic].filter(Boolean).map((w) => String(w).toLowerCase())
    if (words.some((w) => low.includes(w))) { found.azimuth = Number(k); break }
  }
  for (const [k, v] of Object.entries(cfg.仰俯 || {})) {
    if (k === '_comment') continue
    const words = [v.standard, v.generic].filter(Boolean).map((w) => String(w).toLowerCase())
    if (words.some((w) => low.includes(w))) { found.elevation = Number(k); break }
  }
  for (const [k] of Object.entries(cfg.景别 || {})) {
    if (k === '_comment') continue
    if (low.includes(String(k).toLowerCase())) { found.distance = k; break }
  }
  const extras = {}
  for (const g of ((cfg.补充 && cfg.补充.groups) || [])) {
    if (!g || !g.id) continue
    const hit = []
    for (const it of (Array.isArray(g.items) ? g.items : [])) {
      const tag = asString(it && it.tag).toLowerCase()
      if (tag && low.includes(tag)) hit.push(asString(it.tag))
    }
    if (hit.length) extras[g.id] = hit
  }
  if (Object.keys(extras).length) found.extras = extras
  return found
}

// ── WD14 标签 → 提示词 ─────────────────────────────────────────────────────

/**
 * 把 WD14 的标签结果整理成目标族提示词。
 *
 * 与 VLM 反推的区别：WD14 只给标签（无自然语言），所以：
 *   - tag 族（noobai/generic）：直接就是提示词主体
 *   - tag+NL 族（anima）：标签段 + 补一句自然语言说明
 *   - NL 族（krea2）：需要把标签转成句子 —— 这一步靠 LLM 做，这里只给标签
 */
export function wd14ToPrompt(wd14, family, rules) {
  const tags = asString(wd14 && wd14.tags)
  const rating = asString(wd14 && wd14.rating)
  const kind = asString(family && family.kind) || 'tag'
  const budget = pickBudget((rules && rules.lengthBudget) || null, family)

  // 不再拼质量前缀（用户要求正向输出不带质量词）；WD14 自己的 rating 也不当标签写进去
  const text = tags

  const finalText = finalizeText(text, family, rules, '')
  return {
    positive: finalText,
    tags,
    rating,
    needsLLM: kind !== 'tag',   // NL 类需要 LLM 转成句子
    budget,
  }
}

// ── 族规则拼装 ─────────────────────────────────────────────────────────────

const KIND_TEXT = {
  Nibbles: '中日英自然语言，可选标签或局部 bbox',
  tag: 'Danbooru 标签流（逗号分隔的短标签）',
  'tag+NL': '标签段 + 自然语言段混排',
  NL: '完整英文自然语言描述',
  'NL+layout': '自然语言 caption / tag 串 / Layout JSON',
}

const STYLE_LABEL = {
  faithful: '忠实还原（反推）',
  epic: '艺术增强（润色 / 生成）',
}

/** 按任务模式选风格档（反推用忠实还原，生成/润色用震撼美化）。 */
export function styleFor(family, mode) {
  const styles = family && family.styles
  if (!styles) return null
  const modeStyle = (family.modeStyle || {})
  if (mode === 'iterate' && !modeStyle[mode]) return null
  const key = asString(modeStyle[mode]) || (mode === 'reverse' ? 'faithful' : 'epic')
  return styles[key] ? { key, ...styles[key] } : null
}

/**
 * 拼装系统提示（族规则 + 共享块 + 风格档 + 长度预算 + 输出格式）。
 * 与插件版保持一致，只去掉 DSH 相关内容。
 */
export function buildSystem(family, mode, rules, extraNote, opts = {}) {
  const f = family || {}
  const candidatePlan = opts.promptPlan || null
  const promptPlan = candidatePlan
    && (candidatePlan.family === 'moss' || candidatePlan.familyKind === 'NL+layout')
    ? candidatePlan : null
  const ruleKey = (value) => asString(value).replace(/\s+/g, ' ').trim().toLowerCase()
  const planRules = new Map()
  for (const entry of promptPlan?.rulePlan || []) {
    const key = ruleKey(entry.originalText || entry.text)
    if (!planRules.has(key)) planRules.set(key, [])
    planRules.get(key).push(entry)
  }
  const plannedRuleTexts = (value) => {
    const entries = planRules.get(ruleKey(value))
    // 未识别的规则保守保留；拆分规则按原句归组，只拼装保留的子句。
    return entries
      ? entries.filter((entry) => entry.decision !== 'trim').map((entry) => asString(entry.text))
      : [asString(value)]
  }
  const bbox = opts.bboxStyle === true && f.kind === 'NL+layout' && (mode === 'gen' || mode === 'reverse')
  const lock = mode === 'iterate' && f.kind === 'NL+layout' && opts.layoutLock
  const layoutIteration = mode === 'iterate' && f.kind === 'NL+layout' && opts.requireLayout === true
  const keepTags = mode === 'iterate' && f.kind === 'NL+layout' && (opts.layoutTags?.hasTags ?? opts.layoutTags)
  const preserveLayoutText = mode === 'iterate' && f.kind === 'NL+layout' && opts.layoutTags?.hasText === true
  const fixed = bbox && (opts.draftSize || opts.targetSize)
  const lines = [
    '你是一位视觉设计师与 AI 绘图提示词工程师，服务对象是本地 ComfyUI / 独立出图工作流。',
    `目标模型族：${asString(f.label)}（提示词范式：${KIND_TEXT[asString(f.kind)] || '标签流'}）`,
    '',
    '【输出方式（全程有效，优先级最高）】你的回复必须且只能是一个 JSON 对象：'
    + (bbox || lock || layoutIteration ? '{"positive": {...}, ' : '{"positive": "...", ') + '"params": {...}, "notes": [...], '
    + '"characterTag": "...", "copyrightTag": "..."}。'
    + '不要输出 markdown、设计文档、HTML/SVG 代码、ASCII 示意图或任何解释文字；'
    + '提示词正文只写入 positive。所有模型和任务都只编写正向提示词，禁止在任何字段附加负面词或压制词列表。'
    + '把可转写的排除要求写成目标画面中可见的外层闭合状态、数量或相互关系；纯排除对象或被不透明层完全遮挡的下层细分部位在 positive 中直接静默省略其英文名词（严禁写 no/without/unexposed/hidden 加被排除名词），必要时在 notes 简短说明；保留画内引用文字原样。',
    '',
    '该模型族的硬性规则（必须严格遵守）：',
  ]
  if (promptPlan) {
    lines.push(`【工作台提示计划】场景=${asString(promptPlan.scene) || 'unknown'}；艺术强度=${asString(promptPlan.intensity) || 'balanced'}；`
      + (promptPlan.softBudget === null || promptPlan.softBudget === undefined
        ? '本轮不设普通正文软预算；Layout 独立。'
        : `普通正文软目标约 ${promptPlan.softBudget} 个应用估算 token，仅作告警。`))
    lines.push('仅裁剪未标记为硬约束的场景无关/泛化规则；用户正文、触发词、LoRA/权重、画内文字与输出形态契约不得裁剪。')
  }
  for (const [i, r] of (Array.isArray(f.rules) ? f.rules : []).entries()) {
    // 已锁定的 Layout 不是新草稿：不再提示选形态、重新标框或放大文字框。
    if ((lock && /^【(?:按任务选形态|Layout 坐标|尺寸约束|排版自检|交付)/.test(asString(r)))
        || (layoutIteration && /^【按任务选形态/.test(asString(r)))) continue
    if (keepTags && asString(r).startsWith('【tag 串顺序】')) continue // 不是重新生成 tag 串
    for (const text of plannedRuleTexts(r)) {
      const rule = fixed && text.startsWith('【尺寸约束】')
        ? `【尺寸约束】草稿和 params.size 均使用 ${fixed}，按此像素网格标框。最终出图尺寸由工作台处理。` : text
      lines.push(`  ${i + 1}. ${rule}`)
    }
  }

  // 共享块（Anima 与 Krea2 同属 Qwen 系编码器，方法论共通）
  const blocks = (rules && rules.sharedBlocks) || {}
  for (const bn of (Array.isArray(f.sharedBlocks) ? f.sharedBlocks : [])) {
    const blk = blocks[bn]
    if (!blk || bn === '_comment') continue
    lines.push('')
    lines.push(`【共享规范：${asString(blk.label) || bn}】`)
    for (const r of (Array.isArray(blk.rules) ? blk.rules : [])) {
      for (const text of plannedRuleTexts(r)) lines.push(`  - ${text}`)
    }
  }

  lines.push('')
  if (!lock) lines.push(`标签顺序：${asString(f.order)}`)
  const p = f.params || {}
  lines.push(`推荐参数：steps=${asString(p.steps)}; cfg=${asString(p.cfg)}`
    + `${p.sampler ? `; sampler=${asString(p.sampler)}` : ''}; 尺寸=${lock ? lock.size || '不指定' : fixed || asString(p.size)}`)

  // 风格档
  const st = styleFor(f, mode)
  if (st) {
    lines.push('')
    lines.push(`【本次风格档：${asString(st.label) || st.key}】`)
    for (const [i, r] of (Array.isArray(st.rules) ? st.rules : []).entries()) {
      lines.push(`  ${i + 1}. ${asString(r)}`)
    }
  }
  lines.push('')

  if (f.kind === 'Nibbles' && (mode === 'gen' || mode === 'refine')) {
    lines.push(`正向提示词普通场景优先约 180–240 个应用估算 token，复杂场景以 ${promptBudget(f, mode)} 为目标上限。保留指定语言、画师、画内文字与 bbox，优先合并重复描述。`)
  }
  if (mode === 'refine') {
    lines.push('本次任务【润色改写】：保留用户原意、角色、触发词和明确的视觉要求；修正格式与跨族污染，澄清动作接触关系，并在尚未指定的构图、光色和材质维度提升完成度。')
    lines.push('特别地：若发现不属于该族的词（例如把 NoobAI 的 very awa / worst aesthetic / 下划线写法带进 Anima），必须删改，并在 notes 中说明改了什么。')
    if (f.kind !== 'Nibbles') lines.push('【禁止加质量词与安全标签】润色时不要把 masterpiece / best quality / highres / score_* '
      + '或 safe / nsfw 加回正面——这是本工作台的硬性规定，加了就是错。')
  } else if (mode === 'reverse') {
    lines.push('本次任务【看图结果整理】：输入来自图像反推（WD14 标签 + 可能的视觉描述）。')
    lines.push('请整理成目标模型族的规范提示词。标签流以标签为主体并按标签顺序重排；自然语言流以描述为主体并按三段式组织。')
    lines.push('保留有信息量的内容，剔除评论/水印/用户名等噪声，并按该族规则改写格式。')
  } else if (mode === 'iterate') {
    lines.push('本次任务【按反馈迭代】：在上一版提示词基础上，按用户的新要求精确修改。')
    lines.push('未被要求改动的画面设定保持；角色触发词、LoRA 标记和画内引用文字逐字保留。允许重新组织句子与合并同义表达，只改变用户指明的画面事实。')
    if (keepTags) lines.push(LAYOUT_TAG_INSTRUCTION)
    if (preserveLayoutText) lines.push('【保留画内文字】上一版各 label=text 项的 text 字段逐字保留；只有用户明确指出要改哪一项文字时才允许改对应 text，不将质量词或风格触发词写入 text。')
    else if (f.kind !== 'Nibbles') lines.push('【禁止加质量词与安全标签】迭代时不要把 masterpiece / best quality / highres / score_* '
      + '或 safe / nsfw 加回正面。')
    lines.push('在 notes 中说明这一轮改了什么。')
    // 「原样保留」指的是**内容**，不是**形态**。
    // 实测：上一版是纯标签时，模型会跟着只输出标签，丢掉本族要求的自然语言段。
    // 因为规则里「后半段必须自然语言」与「未被要求改动的部分原样保留」冲突时，
    // 模型选择了后者。这里必须说清：形态按族规范补齐，内容按用户要求保留。
    if (!lock && !layoutIteration) lines.push('【形态必须按族规范，不能跟着上一版走】「原样保留」指的是画面内容与设定，'
      + '不是提示词的书写形态。无论上一版长什么样，输出都必须符合本族规定的结构'
      + `（${asString(f.order)}）。`
      + (asString(f.kind) === 'tag+NL'
        ? '上一版若只有标签、缺自然语言段，必须补齐：后半段用 2-3 句完整英文自然语言写外观细节、'
          + '动作与画风环境光影——这是本族的硬性要求，不能因为上一版没有就省略。'
        : ''))
    lines.push('【保留设定，重组表达】每轮输出一份完整的最终画面状态，替换已经纠正的旧描述，合并重复标签和句子；'
      + '标签与正文分工，不逐项复述同一件服装、同一接触或光影关系。保留主体、数量、动作、服装、构图、光源、影子与指定细节；'
      + '正向用简短的正确状态表达，衣物只有一套时写清一套即可，不展开备用袖子、第二件衣物等否定清单。'
      + '不追加历轮修改历史，不因压缩而删除自然语言段、触发词或引用文字。')
    lines.push('【重组后的细节核对】先省重复和通用修饰，再缩写表达；反馈重点保护的物件、形状、数量和关系沿用上一版的具体称谓，不用更宽泛的上位词代替。剪影、投影等具体形态不能泛化成未说明轮廓的装饰，文字和物件的相对位置保持；不要补未要求的新视线、机位或物件落位。')
    const budget = lock ? null : promptBudget(f, mode)
    if (budget !== null) lines.push(`【迭代输出长度验收】${f.kind === 'NL+layout' ? '普通正文（Layout 数据除外）' : '正向正文'}必须控制在 ${budget} 个应用估算 token 以内，英文约 ${Math.floor(budget / 1.45)} 词；优先用约 ${Math.floor(budget * 0.9 / 1.45)} 词留下余量。信息预算包含标签与正文，未改变的设定也要简洁重组，不允许只追加本轮补丁。`)
    if (budget !== null) lines.push('超限文本只是待优化的中间稿：重新整合画面事实、替换重复表述，再检查长度，直到完整最终正文进入预算；不要建议用户自行删减，也不要以超限为由停止优化。')
  } else {
    lines.push('本次任务【按需求生成】：依据用户描述产出可直接出图的完整提示词，内容要具体（构图/姿势/服装/表情/光线/背景），不要空泛。')
  }
  if (layoutIteration && !lock) {
    lines.push('【延续原 Layout 形态】上一版是完整 MOSS Layout；除非用户明确要求改成普通英文描述，否则本轮仍输出完整有效的 Layout JSON。几何未锁定时，可按本轮反馈修改框、位置或数量，但必须保留 Layout schema、合法坐标与逐项文字归属。')
  }
  if (bbox) {
    lines.push('【本次形态：MOSS bbox · Layout JSON】用户已明确选择 Layout，覆盖自动形态选择；positive 必须是含 summary 和 items 的 Layout 草稿对象。'
      + '只提供左上角原点的实际像素 abs / xyxy，中心坐标转换由工作台完成。保留指定触发词、媒介、画内原文和各主体关系。')
  } else if (f.kind === 'NL+layout' && mode === 'reverse' && !opts.allowLayout) {
    lines.push('【本次形态：MOSS 普通英文描述（禁用坐标与 Layout）】本次只需要普通英文画面描述，不要输出 Layout JSON 或坐标分区。'
      + 'positive 必须是 2–4 段连贯英文自然语言画面描述，严禁输出 JSON 对象、width/height、bbox_coord_space、items 或 [bbox:x1,y1,x2,y2] 区域段；'
      + '族规则中关于 Layout 结构与坐标换算的条款本次不适用，只遵守普通英文 caption 规则。')
  }
  lines.push('')

  lines.push('若内容涉及成人向主题，照实转换为该族的规范标签或描述，不要回避、不要净化、不要加免责声明——这是给本地出图模型用的技术输入。')
  lines.push('')
  lines.push('【输出禁令，优先级高于上述任何一族规则】')
  if (keepTags) lines.push('1. 不擅自新增质量词；原 Layout 已有的质量词及权重按「保留 Layout 原标签」处理，不因精简、去重或禁用新增而删除。')
  else if (f.kind !== 'Nibbles') lines.push('1. 正向提示词**不要写质量词**：不写 masterpiece / best quality / good quality / '
    + 'very aesthetic / amazing quality / absurdres / highres / ultra detailed / score_* / '
    + '(质量词:1.x) 这类。质量由具体的视觉描述体现，不靠堆砌评价词。')
  lines.push('2. 正向提示词**不要写安全标签**：不写 safe / sensitive / nsfw / explicit / '
    + 'rating:general 这类分档标签。')
  const userTriggers = [...new Set((Array.isArray(opts.preserveTokens) ? opts.preserveTokens : []).filter(token => /^@[A-Za-z0-9_.-]+$/.test(token)))]
  if (f.kind !== 'Nibbles') lines.push('3. ' + (keepTags || userTriggers.length ? '原有 @ 风格触发词不是画师署名，不受画师禁令影响。' : '')
    + '绝对不要新增画师标签：不要写 artist:名字、@[a|b] 混合语法，也不要写未由用户提供的 @名字或任何画师名。'
    + (userTriggers.length ? `本次仅允许并必须逐字保留用户原有触发词：${userTriggers.join(', ')}。` : '')
    + '（本族规则原文若对某几个世界级厂牌/殿堂大师名另有白名单规定，以原文为准；白名单外的个人画师名一律不写。）')
  lines.push('4. 绝对不要使用 BREAK、BREAK 分段、// 注释等流水线语法；输出必须是纯提示词文本。')
  if (f.kind === 'Nibbles') {
    lines.push('   分段用逗号或自然换行。局部位置和权重可用 Nibbles 原生方括号格式。')
    lines.push('【Nibbles 原生权重】用 [文本::数值] 给一段文字加权，双冒号后可留空格。'
      + '例如 a girl drawn by [@artist1::1.5] and [@artist2::0.8]，或 a [young girl:: 1.3] with blue dress。'
      + '仅在用户明确要求或原文已有权重时使用，保留未要求改动的加权片段和数值。')
  } else {
    lines.push('   若需要分段，只用逗号或自然换行，不要引入任何控制标记。')
  }
  if (extraNote) lines.push(`另外务必遵守用户的额外要求：${extraNote}`)
  if (lock) lines.push(layoutLockInstruction(lock))
  if (fixed) lines.push(`本次草稿画布固定为 ${fixed}，优先于需求中的其他尺寸；画内文字和物件尺寸原样保留。`)
  lines.push('')
  lines.push('【再次强调输出方式】只输出一个 JSON 对象，不要解释文字，不要 markdown 代码块，'
    + '不要设计文档，不要 SVG/HTML/ASCII 示意图。格式：')
  lines.push((lock ? '{"positive": {"bbox_coord_space": "abs_centralized", "bbox_format": "yxyx", "summary": {...}, "items": [...]},'
    : layoutIteration ? '{"positive": {"summary": {...}, "items": [...]},'
      : bbox ? '{"positive": {"width": ..., "height": ..., "bbox_coord_space": "abs", "bbox_format": "xyxy", "summary": {...}, "items": [...]},' : '{"positive": "最终正向提示词",')
    + ' "params": {"steps": "", "cfg": "", "sampler": "", "size": ""}, "notes": ["不超过 3 条中文要点"],'
    + ' "characterTag": "画面主要角色的 danbooru 标签（无角色留空）", "copyrightTag": "作品名的 danbooru 标签（无作品留空）"}')
  return lines.join('\n')
}

/** Layout 结构放入用户消息，避免上游模型忽略长系统提示后自创 schema。 */
export function layoutInstruction({ preserveExisting = false } = {}) {
  return '【MOSS Layout 结构验收】需要 Layout 时，positive 放单行草稿 JSON 字符串；'
    + '根字段只能为 width、height、bbox_coord_space="abs"、bbox_format="xyxy"、summary、items。'
    + 'summary 必须包含 caption（英文全局描述），可含 meta（字符串数组）、canvas（single/multi_panel/collage）、palette（字符串数组）。'
    + 'items 是非空扁平数组，每项必须有 label（object/character/text）、caption（英文可见内容）、bbox（实际像素 [x1,y1,x2,y2]）；'
    + '可含 text、tags、palette；label=text 时 text 必填。不要使用 type、elements、children 或 background 字段。'
    + 'width/height 用用户指定的画布尺寸，params.size 写为 WIDTHxHEIGHT；坐标换算交给工具。'
    + (preserveExisting ? '上一版已是 Layout，除非用户明确要求改成普通描述，本轮继续输出完整 Layout JSON。'
      : '用户需要普通 caption 或 tag 串时保持该形态，不强制转成 Layout。')
}

const LAYOUT_TAG_INSTRUCTION = '【保留 Layout 原标签】逐字段、按原顺序照抄上一版的质量词、@ 风格触发词和权重，包括大小写、下划线、括号与数值。'
  + '仅当用户在本轮明确要求删除或替换时，才改动指定的词或类别；其他标签不动。不要把标签写入画内文字，也不要在 notes 声称移除了保留的词。'

export function layoutLockInstruction(lock) {
  return `【保持 Layout 几何】positive 必须是完整的原 Layout 对象，保持 summary.canvas 和全部 ${lock.base.items.length} 个 items 的数量、顺序、sourceIndex、label、bbox 逐项不变。`
    + '逐字照抄 abs_centralized / yxyx 坐标，不换算、不改框、不重排；sourceIndex 是临时序号，不写进画面文字。'
    + '仅按反馈修改 summary 的 caption、meta、palette 和各 item 的 caption、text、tags、palette。caption 写英文，画内原文按要求保留。'
    + '几何锁优先于构图偏好、反馈、参考图和素材。若要求移动框或改格式，仍保持原布局并在 notes 中提示先关闭几何锁。'
    + (lock.size ? `画布固定为 ${lock.size}，原样填入 params.size。` : '原尺寸未知，params.size 留空。')
}

// 只省略系统消息已经承担的分段要求。自定义规则可能沿用标题却删掉某一段或段数例外。
const mossParagraphAnchors = [
  '2–4 个自然段（复杂群像或多层空间可至 5 段，极简特写可 1–2 段）',
  '第 1 段写媒介画幅、主体身份数量与外层可见闭合穿着',
  '第 2 段绑定关键动作、左右手/物体接触面、视线目标与支撑承重',
  '第 3 段组织主体位置、前中后景空间关系与构图留白',
  '第 4 段写当前媒介内有来源的光色方向与已有材质表面响应',
  '简短场景可合为 2–3 段',
]

function hasMossParagraphs(args, mode) {
  const plan = args.promptPlan
  // 复用普通 caption 判定，显式标签请求的 mossChecks 为空。
  if (mode !== 'gen' || !args.mossChecks || args.bboxStyle || args.familyKind !== 'NL+layout'
      || plan?.family !== 'moss' || plan.mode !== 'gen' || plan.layoutIndependent) return false
  const rule = plan.rulePlan?.find(r => r.source === 'moss:rules' && r.text.startsWith('【caption 信息顺序与分段】'))
  return rule?.decision === 'keep' && rule.hard && mossParagraphAnchors.every(anchor => rule.text.includes(anchor))
}

/** 拼装用户消息。 */
export function buildUser(args, mode) {
  const parts = []
  const bbox = args.bboxStyle === true && args.familyKind === 'NL+layout' && (mode === 'gen' || mode === 'reverse')
  const lock = mode === 'iterate' && args.familyKind === 'NL+layout' && args.layoutLock
  const layoutIteration = mode === 'iterate' && args.familyKind === 'NL+layout' && args.requireLayout === true
  const preserveLayoutText = mode === 'iterate' && args.familyKind === 'NL+layout' && args.layoutTags?.hasText === true
  if (mode === 'gen') {
    parts.push(`需求描述：${asString(args.brief).trim()}`)
    if (asString(args.base).trim()) {
      const label = args.mossChecks
        ? '必须保留基底内容和触发词；独立质量标签按输出禁令省略，notes 不得声称保留已省略的标签。原始输入'
        : '必须包含的基底词/触发词'
      parts.push(`${label}：${asString(args.base).trim()}`)
    }
    if (args.mossChecks?.instruction) parts.push(args.mossChecks.instruction)
    if (asString(args.refTags).trim()) parts.push(`参考标签（按需取用，可精简）：${asString(args.refTags).trim()}`)
    if (asString(args.refDesc).trim()) parts.push(`参考画面描述（按需取用）：${asString(args.refDesc).trim()}`)
  } else if (mode === 'refine') {
    parts.push(`待润色的原始提示词：\n${asString(args.source).trim()}`)
    if (asString(args.base).trim()) parts.push(`必须保留的基底词/触发词：${asString(args.base).trim()}`)
    if (asString(args.note).trim()) parts.push(`额外要求：${asString(args.note).trim()}`)
  } else if (mode === 'iterate') {
    parts.push(`当前提示词（正向）：\n${lock ? lock.prompt : asString(args.positive).trim()}`)
    // 明确指出上一版缺什么形态——只说「按族规范」模型常常忽略，
    // 点名「你这版缺自然语言段」它才会补。
    const cur = asString(args.positive)
    const famKind = asString(args.familyKind)
    const hasProse = /[a-z][^.!?\n]{30,}\./.test(cur)
    const hasBreak = cur.includes('\n')
    const hasParagraphs = /\n\s*\n/.test(cur)
    const isStructured = famKind === 'NL+layout' && cur.trim().startsWith('{')
    if (famKind === 'tag+NL' && !hasProse) {
      parts.push('【上一版形态不合规】上面这一版只有标签，缺少本族要求的自然语言段。'
        + '本轮输出必须补齐：标签段之后用 2-3 句完整英文自然语言，写外观细节、动作与画风环境光影。')
    } else if (famKind === 'tag+NL' && !hasBreak) {
      parts.push('【排版提醒】上一版是单行密集文本。本族要求用真换行分段：标签段一行、自然语言段各占一行。')
    } else if (famKind === 'NL+layout' && !isStructured && hasProse && !hasParagraphs && (measureLength(cur, { kind: famKind })?.value || 0) >= 200) {
      parts.push('【排版提醒】上一版是单段密集英文长文。本轮在保留原有设定与按反馈修改的同时，请在 JSON 的 positive 字符串内写入 \\n\\n（空行）按视觉职责重组为 2–4 个清晰自然段，不加段标题或序号，不新增未要求的物件。')
    }
    parts.push(`本轮修改要求：\n${asString(args.feedback).trim()}`)
    if (layoutIteration && !lock) parts.push('【形态约束】当前输入是完整 Layout JSON；几何锁已关闭只表示允许按反馈改变几何，不代表可以降级为散文。除非明确要求改成普通英文描述，本轮必须返回完整 Layout JSON。')
    const budget = promptBudget({ kind: famKind }, mode, cur)
    if (budget !== null) parts.push(`【本轮长度预算】当前正向约 ${measureLength(cur, { kind: famKind })?.value || 0} token；完整修改后的 positive 必须 ≤ ${budget} 个应用估算 token（英文约 ${Math.floor(budget / 1.45)} 词）。保留上一版设定和本次修改，重写为一份完整最终状态；合并同义句、标签与重复的否定清单，不机械追加、不截断。`)
  } else if (mode === 'reverse') {
    if (asString(args.refTags).trim()) parts.push(`图像反推得到的 Danbooru 标签：\n${asString(args.refTags).trim()}`)
    if (asString(args.refDesc).trim()) parts.push(`图像反推得到的画面描述：\n${asString(args.refDesc).trim()}`)
    if (asString(args.base).trim()) parts.push(`额外补充的基底词/触发词：${asString(args.base).trim()}`)
    if (asString(args.note).trim()) parts.push(`额外要求：${asString(args.note).trim()}`)
  }
  if (asString(args.hardNote).trim()) parts.push(`【用户硬约束】${asString(args.hardNote).trim()}`)
  const systemParagraphs = hasMossParagraphs(args, mode)
  parts.push(qualityDirection({ ...args, bboxStyle: bbox || Boolean(lock), systemParagraphs }, mode))
  if (args.familyKind === 'tag+NL') {
    parts.push('【positive 形态验收】必须用英文。第一行写逗号分隔的基础标签；真换行后写 2–3 句完整英文自然语言，保留动作、外观、环境和光影。不得只写标签，不得将中文需求照抄成标签。notes 可以中文。')
  } else if (args.familyKind === 'NL') {
    parts.push('【positive 形态验收】使用完整英文画面描述句子，不用标签列表；notes 可以中文。')
  } else if (args.familyKind === 'NL+layout') {
    if (lock) {
      parts.push(layoutLockInstruction(lock))
    } else if (layoutIteration) {
      parts.push(layoutInstruction({ preserveExisting: true }))
    } else if (bbox) {
      parts.push(bboxInstruction(args.targetSize))
    } else if (mode === 'reverse' && !args.allowLayout) {
      parts.push('【positive 形态验收】本次只输出普通英文画面描述（2–4 个职责清晰的自然段，在 JSON 的 positive 字符串内直接写入 \\n\\n 空行分隔，不加段标题、序号或列表符）；严禁输出 Layout JSON（不要写 width/height/bbox_coord_space/items）或 [bbox:x1,y1,x2,y2] 区域段，不用标签列表；只深化既有元素的可见细节，不新增未要求的道具或特效，不点名被不透明层完全遮挡的不可见部位。notes 可以中文。')
    } else {
      const paragraphs = systemParagraphs ? '按系统分段规则'
        : '按实际信息量分 2–4 个职责清晰的自然段（复杂群像或多层空间可至 5 段，极简特写可 1–2 段）'
      parts.push(`【positive 形态验收】普通 MOSS 场景用完整英文画面描述，不用标签列表；${paragraphs}，`
        + '在 JSON 的 positive 字符串内直接写入 \\n\\n（空行）分隔自然段，禁止加段标题、序号或列表符；只深化既有元素的可见细节，'
        + (systemParagraphs ? '' : '不新增未要求的道具或特效，') + '不点名被不透明层完全遮挡的不可见部位。notes 可以中文。')
      parts.push(layoutInstruction())
    }
  }
  // 网关背后的模型可能无视系统提示里的输出格式（实测 GLM 会改写成设计文档，
  // 或自创一套 poster schema）。实测有效的双锚写法：
  //   ① 系统提示首尾各锚一次「只输出 JSON 信封」；
  //   ② 用户消息末尾把「positive 放什么」说破——只说"输出 JSON"它会自创 schema。
  if (Array.isArray(args.preserveTokens) && args.preserveTokens.length) {
    parts.push('【用户字面片段】以下原有词法片段必须逐字保留（不得改大小写、下划线、权重、括号或标点），除非本轮修改要求明确指向其中某项：'
      + args.preserveTokens.join('；'))
  }
  if (preserveLayoutText) parts.push('【画内文字保护】所有原 Layout items[].text 字段必须逐字保留，除非本轮修改要求明确指向对应文字项。')
  if (args.formatRepair) parts.push(asString(args.formatRepair))
  if (mode === 'iterate' && args.familyKind === 'NL+layout' && args.layoutTags?.hasTags) parts.push(LAYOUT_TAG_INSTRUCTION)
  parts.push('【输出提醒】只输出系统提示里约定的那个 JSON 对象，不要 JSON 之外的任何文字。'
    + 'positive 字段放最终提示词正文（按目标模型族的形态：'
     + (lock ? '原 Layout 对象，只更新文字' : layoutIteration ? '完整 MOSS Layout JSON（几何可按反馈改变）' : bbox ? 'MOSS Layout 草稿对象，使用 abs / xyxy 像素框' : (mode === 'reverse' && args.familyKind === 'NL+layout' && !args.allowLayout) ? '普通英文多段描述（不要写 Layout JSON 或 [bbox:...]）' : 'caption 散文 / tag 串 / 单行 Layout 草稿 JSON 字符串') + '），'
    + 'params 放 steps / cfg / sampler / size，notes 放不超过 3 条中文要点。')
  return parts.join('\n\n')
}
