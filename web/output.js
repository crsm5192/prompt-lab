import { fieldText, layoutInstruction, layoutLockInstruction } from './engine.js'
import { applyLayoutLock, normalizeLayoutOutput } from './moss-layout.js'
import { isCompositionMode } from './art-direction.js'
import { nibblesCheck } from './nibbles.js'
import { validateReasoningEffort } from './llm.js'
import { bboxInstruction } from './moss-bbox.js'
import { detectLayoutIntent } from './prompt-plan.js'

export function inputError(message) {
  return Object.assign(new Error(message), { status: 400 })
}

export function wantsLayout(payload = {}) {
  return detectLayoutIntent(payload)
}

/** Detect only an explicit request to leave an existing MOSS Layout for prose. */
export function wantsPlainDescription(payload = {}) {
  const proseTarget = /(?:普通(?:英文)?(?:画面)?描述|自然语言(?:画面)?描述|连贯(?:英文)?描述|英文(?:画面)?描述|plain(?:\s+english)?\s+(?:description|text)|natural\s+language(?:\s+description)?|prose)/i
  const chineseRequest = /(?:转换为|转换成|转写为|转写成|改写为|改写成|输出为|改成|改为|转成|转为|写成|变成)[^.!?;；\n]{0,32}?(?:普通(?:英文)?(?:画面)?描述|自然语言(?:画面)?描述|连贯(?:英文)?描述|英文(?:画面)?描述)/ig
  const englishRequest = /\b(?:convert|change|rewrite|turn|render)\b(?:(?!,\s*(?:(?:and|then|next|instead|please|just|also|now|first|finally|simply|kindly|immediately|directly|firstly|quickly)\b\s*,?\s*)*(?:convert|change|rewrite|turn|render)\b)[^.!?;；\n]){0,72}?\b(?:to|into|as)\b[^.!?;；\n]{0,32}?(?:plain(?:\s+english)?\s+(?:description|text)|natural\s+language(?:\s+description)?|prose)\b/ig
  const negation = /(?:不要|别|不许|禁止|勿|不需要|无需|不用|不应|不得|不能|不可(?:以)?|do\s+not(?!\s+(?:only|just|merely)\b)|don['’]t(?!\s+(?:only|just|merely)\b)|never|avoid|\bnot(?!\s+(?:only|just|merely)\b))[^,，.!?;；\n]{0,28}(?:[,，]\s*(?:for any reason|under any circumstances)\s*,?)?\s*$/i
  const textFieldScope = /(?:招牌|标牌|标题|副标题|字幕|标语|牌匾|匾额)(?:上的|里面的|内的|里的|的|中|上)?\s*(?:画内)?(?:文字|文本|内容|字样)|(?:图|画|图片|插画|画面|图像|绘画|画作)(?:中|里|上|内)?(?:的)?\s*(?:文字|文本|字样|标题|副标题|字幕|标签|标注|文案)|(?:画内文字|图中文字|文字内容|文本内容)|\b(?:captions?|labels?|titles?|subtitles?|texts?)\b|\b(?:sign(?:board)?|title|subtitle|banner|plaque)(?:['’]s)?\s+(?:texts?|wordings?|letterings?|inscriptions?)\b|\b(?:texts?|wordings?|letterings?|inscriptions?)\s+(?:on|in|of)\s+(?:the\s+)?(?:sign|title|subtitle|banner|plaque)\b/i
  const localLayoutPart = /(?:(?:(?:the\s+)?(?:whole|entire|full|all)\s+)?(?:the\s+)?layout['’]s\s+(?:captions?|texts?|labels?|titles?|subtitles?|items?|box(?:es)?|wordings?|letterings?|inscriptions?)\b|\b(?:whole|entire|full|all)\s+(?:the\s+)?layout\s+(?:captions?|texts?|labels?|titles?|subtitles?|items?|box(?:es)?|wordings?|letterings?|inscriptions?)\b|\b(?:captions?|texts?|labels?|titles?|subtitles?|items?|box(?:es)?|wordings?|letterings?|inscriptions?)\s+(?:of|in|on)\s+(?:the\s+)?(?:(?:whole|entire|full|all)\s+)?layout\b|(?:整个|整体|全部|全局)?\s*(?:layout|布局|画面)\s*(?:中的|里的|内的|的|中|里|内)?\s*(?:所有|全部|一切|每个|各个|这些|那些|一些|若干|部分)?\s*(?:标题|副标题|字幕|文字|文本|字样|标签|标注|文案|框|项|captions?|texts?|labels?|titles?|subtitles?|items?|box(?:es)?|wordings?|letterings?|inscriptions?))/i
  const globalLayoutTarget = /\b(?:(?:whole|entire|full|all)\s+(?:the\s+)?layout|(?:the\s+)?layout(?:\s+(?:as\s+a\s+whole|itself))?)\b(?!\s*(?:caption|text|label|item|box|wording|lettering|inscription))|(?:整个|整体|全部|全局)\s*(?:layout|布局|画面)/i
  for (const key of ['note', 'hardNote', 'feedback']) {
    const text = String(payload?.[key] || '')
    if (!text.trim()) continue
    const clauses = text.split(/[;；。.!?\n]+|\bbut\b|\bhowever\b|\band\s+(?=(?:convert|change|rewrite|turn|render)\b)|但是|但|(?:并且|然后|同时)(?=(?:转换|转写|改写|改成|改为|输出为))/i).map(part => part.trim()).filter(Boolean)
    for (const clause of clauses) {
      const matches = []
      for (const pattern of [chineseRequest, englishRequest]) {
        pattern.lastIndex = 0
        for (const match of clause.matchAll(pattern)) matches.push({ index: match.index, text: match[0] })
      }
      matches.sort((a, b) => a.index - b.index)
      let previousEnd = 0
      for (const match of matches) {
        const before = clause.slice(previousEnd, match.index)
        previousEnd = match.index + match.text.length
        let scopeBefore = before.split(/[，,]/).pop()
        if (!scopeBefore.trim()) {
          const previous = before.split(/[，,]/).map(part => part.trim()).filter(Boolean).pop() || ''
          const scopeMatch = previous.match(textFieldScope) || previous.match(localLayoutPart)
          if (scopeMatch && scopeMatch.index + scopeMatch[0].length === previous.length) scopeBefore = previous
        }
        const scopedText = scopeBefore + ' ' + match.text
        if (localLayoutPart.test(scopedText)) continue
        if (negation.test(before) || (!globalLayoutTarget.test(match.text) && textFieldScope.test(scopedText))) continue
        if (proseTarget.test(match.text)) return true
      }
    }
  }
  return false
}

function finiteNumber(value, { min = 0, max = 1000, integer = false } = {}) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim()
  if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const n = Number(text)
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return null
  return String(value).trim()
}

/** Keep only family-declared sampler fields and reject malformed model values. */
export function normalizeParams(value, family) {
  const defaults = family?.params && typeof family.params === 'object' && !Array.isArray(family.params) ? family.params : {}
  const allowed = new Set(Object.keys(defaults))
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const params = { ...defaults }
  const changed = []
  const unknown = Object.keys(source).filter(key => !allowed.has(key)).slice(0, 8)

  for (const key of allowed) {
    if (!Object.hasOwn(source, key) || source[key] === '' || source[key] == null) continue
    const candidate = source[key]
    let normalized = null
    if (key === 'steps') {
      if (typeof candidate === 'string' && /^\s*\d+\s*(?:[-–]\s*\d+)?\s*$/.test(candidate)) {
        const range = candidate.match(/\d+/g).map(Number)
        if (range.every(n => n >= 1 && n <= 300) && (range.length === 1 || range[0] <= range[1])) normalized = candidate.trim().replace(/\s*[-–]\s*/, '-')
      } else normalized = finiteNumber(candidate, { min: 1, max: 300, integer: true })
    } else if (key === 'cfg') {
      if (typeof candidate === 'string' && /^\s*\d+(?:\.\d+)?\s*(?:[-–]\s*\d+(?:\.\d+)?\s*)?$/.test(candidate)) {
        const range = candidate.match(/\d+(?:\.\d+)?/g).map(Number)
        if (range.every(n => n >= 0 && n <= 100) && (range.length === 1 || range[0] <= range[1])) normalized = candidate.trim().replace(/\s*[-–]\s*/, '-')
      } else normalized = finiteNumber(candidate, { min: 0, max: 100 })
    } else if (key === 'size') {
      if (typeof candidate === 'string') {
        const m = candidate.trim().match(/^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i)
        if (m) {
          const [width, height] = m.slice(1).map(Number)
          if ([width, height].every(n => n >= 64 && n <= 16384 && n % 8 === 0)) normalized = `${width}x${height}`
        }
      }
    } else if (key === 'shift') {
      normalized = finiteNumber(candidate, { min: 0, max: 100 })
    } else if (key === 'sampler' || key === 'slg' || typeof defaults[key] === 'string') {
      const trimmed = typeof candidate === 'string' ? candidate.trim() : ''
      if (trimmed && trimmed.length <= 160 && !/[\u0000-\u001f\u007f\u2028\u2029]/.test(candidate)) normalized = trimmed
    } else {
      normalized = finiteNumber(candidate, { min: 0, max: 1000 })
    }
    if (normalized === null) changed.push(key)
    else params[key] = normalized
  }

  const notes = []
  if (unknown.length) notes.push(`已忽略模型返回的未知参数键：${unknown.map(key => /^[A-Za-z0-9_-]{1,40}$/.test(key) ? key : '不可识别键').join('、')}。`)
  if (changed.length) notes.push(`模型参数 ${changed.join('、')} 无效，已回退到当前模型族默认推荐值。`)
  return { params, notes }
}

export function validateTask(payload, reverse = false) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw inputError('请求必须是对象')
  if (payload.reasoningEffort !== undefined) validateReasoningEffort(payload.reasoningEffort)
  if (payload.vlmReasoningEffort !== undefined) validateReasoningEffort(payload.vlmReasoningEffort)
  const mode = reverse ? 'reverse' : (payload.mode || 'gen')
  if (!['gen', 'refine', 'iterate', 'reverse'].includes(mode)) throw inputError('未知任务模式')
  if (payload.imageAssist !== undefined && typeof payload.imageAssist !== 'boolean') throw inputError('imageAssist 必须是布尔值')
  if (payload.imageAssist) {
    if (mode !== 'iterate') throw inputError('图片辅助仅适用于迭代')
    if (!['reference', 'correct', 'preserve'].includes(payload.imageRole || 'reference')) throw inputError('未知图片角色')
    if (typeof payload.imageB64 !== 'string' || !payload.imageB64.trim()) throw inputError('启用图片辅助时请先在反推页选择图片')
    if (payload.imageB64.length > 12 * 1024 * 1024) throw inputError('图片过大，请压缩至约 9 MB 以内后重试')
  }
  if (payload.composition !== undefined && !isCompositionMode(payload.composition)) throw inputError('未知构图偏好')
  if (payload.bboxStyle !== undefined && typeof payload.bboxStyle !== 'boolean') throw inputError('bboxStyle 必须是布尔值')
  if (payload.lockLayout !== undefined && typeof payload.lockLayout !== 'boolean') throw inputError('lockLayout 必须是布尔值')
  const canvas = payload.layoutCanvas
  if (canvas !== undefined) {
    if (payload.bboxStyle !== true || (!reverse && mode !== 'gen')) throw inputError('layoutCanvas 仅用于开启 bbox 的 MOSS 生成或反推')
    if (!canvas || typeof canvas !== 'object' || Array.isArray(canvas)
        || Object.keys(canvas).some(key => !['width', 'height', 'fit'].includes(key))) throw inputError('layoutCanvas 仅接受 width、height 和可选的 fit')
    if (![canvas.width, canvas.height].every(n => Number.isSafeInteger(n) && n > 0 && n % 16 === 0)) throw inputError('画布宽高必须是 16 的正整数倍')
    if (canvas.fit !== undefined && !['contain', 'stretch', 'recompose'].includes(canvas.fit)) throw inputError('未知画布适配方式')
  }
  const required = mode === 'gen' ? ['brief'] : mode === 'refine' ? ['source']
    : mode === 'iterate' ? ['positive', 'feedback'] : []
  for (const key of required) {
    if (typeof payload[key] !== 'string' || !payload[key].trim()) throw inputError(`请填写 ${key}`)
  }
  if (reverse) {
    if (!['auto', 'vlm', 'wd14'].includes(payload.engine || 'auto')) throw inputError('未知反推引擎')
    if (!['path', 'imageB64', 'url'].some((k) => typeof payload[k] === 'string' && payload[k].trim())) {
      throw inputError('需要 path / imageB64 / url 之一')
    }
    if (payload.path && (!/^\/images\//.test(payload.path) || payload.path.split('/').includes('..'))) {
      throw inputError('图片路径必须在 /images/ 下')
    }
    if (payload.bboxStyle === true && (payload.engine || 'auto') === 'wd14') {
      throw inputError('MOSS bbox（Layout JSON）需要 VLM 看图反推，请把反推引擎设为自动或强制 VLM')
    }
  } else if (mode === 'reverse' && ![payload.refTags, payload.refDesc].some((v) => typeof v === 'string' && v.trim())) {
    throw inputError('请提供参考标签或画面描述')
  }
  return mode
}

export function validateOutput(text, family, params = {}, opts = {}) {
  const value = fieldText(text).trim()
  const issues = []
  const advisories = []
  if (!value || /^(?:\.{2,}|…+|null|undefined|\[object Object\])$/i.test(value)) {
    return { valid: false, unusable: true, issues: ['提示词为空或只有占位内容'], advisories }
  }
  const kind = family?.kind || 'tag'
  if (kind === 'NL+layout' && (opts.requireLayout || opts.bboxStyle || opts.layoutLock || value.startsWith('{'))) {
    if (opts.mode === 'reverse' && !opts.bboxStyle && !opts.allowLayout) {
      issues.push('本次未启用 Layout / bbox 分区写法：positive 应为普通英文画面描述，不要输出 JSON Layout')
    } else {
      try { compileResultLayout({ positive: value, params, notes: [] }, family, opts) }
      catch (e) { issues.push('Layout 结构无效：' + e.message) }
    }
  }
  if (kind !== 'NL+layout' && value.startsWith('{')) issues.push('正文包含 JSON 信封，应仅包含 positive 的内容')
  // Quoted text may intentionally appear in its original language on an image.
  const prose = value.replace(/"[^"\n]*"|“[^”\n]*”/g, '')
  if (!value.startsWith('{') && /^(?:(?:a|an|the)\s+)?(?:(?:full[- ]body|half[- ]body|close[- ]up|eye[- ]level|wide[- ]angle|vertical|horizontal|detailed|cinematic)\s+){0,4}caption\s+(?:of|depicting|showing)\b/i.test(prose)) {
    issues.push('正文混入了 caption of 等提示词介绍语，应直接描述可见画面')
  }
  if (kind === 'Nibbles') {
    const check = nibblesCheck(value)
    issues.push(...check.errors)
    advisories.push(...check.advisories)
  }
  if (kind !== 'Nibbles' && /[\u4e00-\u9fff\u3040-\u30ff]/.test(prose) && !value.startsWith('{')) {
    issues.push('画面描述应使用英文；要渲染的原语言文字请用引号包裹')
  }
  const sentences = prose.match(/[A-Za-z][^.!?\n]{8,}[.!?](?=\s|,|$)/g) || []
  if (kind === 'tag+NL') {
    const lines = value.split(/\n+/).filter((s) => s.trim())
    if (!lines.some((s) => s.split(/[,，]/).filter((v) => v.trim()).length >= 3)) issues.push('缺少逗号分隔的英文基础标签段')
    if (sentences.length < 2 || sentences.length > 3) issues.push('标签段后需要 2–3 句完整英文自然语言')
    if (lines.length < 2) issues.push('标签和自然语言段需要用真换行分开')
  } else if (kind === 'NL' && !sentences.length) {
    issues.push('本族要求完整英文自然语言句子，不能只给标签')
  } else if (kind === 'tag' && sentences.length) {
    issues.push('本族要求逗号分隔的英文短标签，不能使用自然语言长句')
  }
  if (kind === 'NL+layout' && !opts.bboxStyle && opts.mode === 'reverse' && /\[\s*bbox\s*:/i.test(prose)) {
    issues.push('本次未勾选 MOSS bbox：不要输出 [bbox:x1,y1,x2,y2] 区域段，请改为普通英文画面描述')
  }
  return { valid: !issues.length, unusable: false, issues, advisories }
}

export function repairInstruction(family, issues, opts = {}) {
  const plainReverseMoss = family.kind === 'NL+layout' && opts.mode === 'reverse' && !opts.bboxStyle && !opts.allowLayout
  return '【本次输出格式验收】' + (issues.length ? issues.join('；') + '。' : '')
    + (family.kind === 'tag+NL' ? 'positive 第一行必须是英文基础标签；然后真换行，写 2–3 句英文画面描述。' : '')
    + (family.kind === 'NL' ? 'positive 必须使用完整英文句子。' : '')
    + (family.kind === 'Nibbles' ? '按要求使用中日英自然语言，保留指定画师、质量档、引用文字和 [文本::数值] 权重。每个 bbox 后紧跟局部描述及分号。' : '')
    + (family.kind === 'tag' ? 'positive 必须使用逗号分隔的英文短标签。' : '')
    + (family.kind === 'NL+layout'
      ? (opts.layoutLock ? layoutLockInstruction(opts.layoutLock)
        : opts.bboxStyle ? bboxInstruction(opts.draftSize || opts.targetSize)
        : plainReverseMoss ? '【MOSS 普通英文反推验收】本次未启用 bbox / Layout：positive 必须写 2–4 段完整英文画面描述（段间用空行分隔），严禁输出 JSON Layout、width/height/bbox_coord_space/items 或 [bbox:x1,y1,x2,y2] 区域段。'
          : layoutInstruction({ preserveExisting: opts.requireLayout === true }))
      : '')
    + '正文直接描述可见画面，不用 caption of 等提示词介绍语；用户要求画出的引用文字和 Layout 的 caption 字段保留。'
    + '保留用户指定的主体、数量、动作、服装、环境、机位、文字和触发词，修正已指出的书写形态、重复或相互冲突的描述；精简不得截断或删除指定内容。不要新增设定。只返回约定 JSON 信封。'
}

export function compileResultLayout(result, family, opts = {}) {
  if (family.kind !== 'NL+layout') return result
  const { bboxStyle = false, targetSize, draftSize, fit = 'contain', sourceWidth, sourceHeight, key } = opts
  let text = fieldText(result.positive)
  if (opts.layoutLock) {
    text = applyLayoutLock(opts.layoutLock, text)
    result.params = { ...result.params, size: opts.layoutLock.size }
    result.layoutLocked = true
    result.notes.push(`已保持 Layout 几何：${opts.layoutLock.base.items.length} 个框，${opts.layoutLock.size || '原画布尺寸未知，未推测尺寸'}`)
  }
  const layout = normalizeLayoutOutput(text, { bboxStyle, targetSize, draftSize, fit, size: result.params?.size })
  if (bboxStyle && !layout) throw new Error('MOSS bbox 必须输出包含 summary 和非空 items 的 Layout JSON')
  if (opts.requireLayout && !layout) throw new Error('本次迭代必须保持完整 MOSS Layout JSON；如需普通描述请明确提出')
  if (!layout && text.trim().startsWith('{')) throw Object.assign(new Error('MOSS 正文 JSON 缺少有效的 Layout 结构'), { status: 502 })
  if (layout?.kind === 'draft-incomplete') {
    throw Object.assign(new Error('Layout 草稿缺少 width/height 或明确的 params.size'), { status: 502 })
  }
  if (layout) {
    result.positive = opts.layoutTags ? opts.layoutTags(layout.positive, !!opts.layoutLock) : layout.positive
    if (result.positive !== layout.positive) {
      result.notes.unshift('已按原 Layout 校正质量词、风格触发词及权重；模型备注若与此不符，以最终正向为准。')
    }
    if (bboxStyle && !layout.width) throw new Error('MOSS bbox 需要画布宽高或明确的 params.size 以校验边界')
  }
  if (layout?.width && layout.height) {
    result.params = { ...result.params, size: `${layout.width}x${layout.height}` }
    result.layout = { width: layout.width, height: layout.height }
    if (bboxStyle && key) {
      result.layoutKey = key
      Object.assign(result.layout, { key, fit }, sourceWidth ? { sourceWidth, sourceHeight } : {})
    }
  }
  if (layout?.kind === 'compiled') {
    if (layout.scaledFrom) result.notes.push(`画布换算：${layout.scaledFrom} → ${result.params.size}（${fit === 'stretch' ? '拉伸' : '等比居中'}）`)
    result.notes.push(`已编译 Layout：abs/xyxy → abs_centralized/yxyx，尺寸 ${layout.width}×${layout.height}`)
  }
  return result
}
