import { fieldText, layoutInstruction, layoutLockInstruction } from './engine.js'
import { applyLayoutLock, normalizeLayoutOutput } from './moss-layout.js'
import { isCompositionMode } from './art-direction.js'
import { nibblesCheck } from './nibbles.js'
import { validateReasoningEffort } from './llm.js'
import { bboxInstruction } from './moss-bbox.js'

export function inputError(message) {
  return Object.assign(new Error(message), { status: 400 })
}

export function wantsLayout(payload = {}) {
  const text = ['note', 'hardNote', 'brief', 'feedback'].map((k) => String(payload?.[k] || '')).join('\n')
  if (!text.trim()) return false
  if (/(?:不要|不用|不使用|无需|禁止)\s*(?:JSON\s*)?Layout|\b(?:no|without|avoid)\s+(?:json\s+)?layout\b/i.test(text)) return false
  return /(?:使用|输出|改为|转为|按|用)\s*(?:JSON\s*)?Layout|\b(?:use|output|as|in)\s+(?:json\s+)?layout\b|\bLayout\s+JSON\b/i.test(text)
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
  if (kind === 'NL+layout' && (opts.bboxStyle || opts.layoutLock || value.startsWith('{'))) {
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
          : layoutInstruction())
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
