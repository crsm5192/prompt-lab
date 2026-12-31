// Prompt Lab 阶段二：纯函数 Prompt Plan。
// 本模块只产计划、分类和裁剪建议；不改写用户正文，不读取文件、不联网、不调用模型。

export const SCENES = Object.freeze([
  'no-person',
  'still-life',
  'portrait',
  'full-body',
  'multi-person',
  'layout',
  'unknown',
])

export const ART_INTENSITIES = Object.freeze(['base', 'balanced', 'emphasis'])
export const MOSS_SOFT_BUDGETS = Object.freeze({ simple: 450, complex: 900 })
export const MOSS_COMPLEX_TEXT_TOKENS = 300

const MODES = new Set(['gen', 'refine', 'iterate', 'reverse'])
const KNOWN_FAMILIES = new Set(['noobai', 'nibbles', 'anima', 'krea2', 'generic', 'moss'])
const KIND_BY_FAMILY = Object.freeze({
  noobai: 'tag',
  nibbles: 'Nibbles',
  anima: 'tag+NL',
  krea2: 'NL',
  generic: 'tag',
  moss: 'NL+layout',
})
const FAMILY_BY_KIND = Object.freeze({
  tag: 'noobai',
  Nibbles: 'nibbles',
  'tag+NL': 'anima',
  NL: 'krea2',
  'NL+layout': 'moss',
})

const TEXT_FIELDS = Object.freeze([
  'brief',
  'positive',
  'existingPositive',
  'feedback',
  'hardNote',
  'note',
  'source',
  'refTags',
  'refDesc',
  'userText',
  'text',
  'prompt',
])

function asString(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(asString).filter(Boolean).join('\n')
  if (value == null) return ''
  if (typeof value === 'object') return ''
  return String(value)
}

function safeInput(input) {
  return input && typeof input === 'object' && !Array.isArray(input) ? input : {}
}

function collectTextFields(input) {
  const values = []
  const seen = new Set()
  for (const key of TEXT_FIELDS) {
    const value = asString(input?.[key]).trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    values.push(value)
  }
  return values
}

function normalizeMode(input) {
  const raw = asString(input?.mode).trim().toLowerCase()
  if (MODES.has(raw)) return raw
  if (!raw && input?.reverse === true) return 'reverse'
  return 'gen'
}

function normalizeKind(raw) {
  const value = asString(raw).trim()
  const lower = value.toLowerCase()
  if (lower === 'moss' || lower === 'nl+layout' || lower === 'nl + layout') return 'NL+layout'
  if (lower === 'krea2' || lower === 'nl') return 'NL'
  if (lower === 'anima' || lower === 'tag+nl' || lower === 'tag + nl') return 'tag+NL'
  if (lower === 'noobai' || lower === 'generic' || lower === 'tag') return 'tag'
  if (lower === 'nibbles') return 'Nibbles'
  return value
}

function resolveFamily(input) {
  const familyObject = input?.family && typeof input.family === 'object' ? input.family : null
  let family = typeof input?.family === 'string'
    ? input.family.trim().toLowerCase()
    : asString(familyObject?.id ?? familyObject?.key ?? familyObject?.name).trim().toLowerCase()
  const explicitFamily = family
  const kindRaw = input?.familyKind ?? familyObject?.kind ?? KIND_BY_FAMILY[family] ?? ''
  const kind = normalizeKind(kindRaw)
  if (!family) {
    family = FAMILY_BY_KIND[kind] || 'unknown'
  } else if (!KNOWN_FAMILIES.has(family)) {
    const byKind = FAMILY_BY_KIND[kind]
    const kindLike = family === kind.toLowerCase()
      || ['nl+layout', 'nl', 'tag+nl', 'tag', 'nibbles'].includes(family)
    if (byKind && kindLike) family = byKind
  }
  return {
    family,
    kind,
    isMoss: family === 'moss'
      || (!(explicitFamily && KNOWN_FAMILIES.has(explicitFamily) && explicitFamily !== 'moss')
        && kind.toLowerCase() === 'nl+layout'),
  }
}

function normalizeIntensity(value) {
  const raw = asString(value).trim().toLowerCase()
  return ART_INTENSITIES.includes(raw) ? raw : 'balanced'
}

/**
 * 三档艺术强度归一化。缺省/非法值回退 balanced。
 * 显式非 MOSS 族一律返回 balanced，确保不改变既有行为；familyKind 省略时只做三档归一化。
 */
export function resolveArtIntensity(value, familyKind) {
  const level = normalizeIntensity(value)
  let rawFamily = familyKind
  if (rawFamily && typeof rawFamily === 'object') {
    rawFamily = rawFamily.kind ?? rawFamily.family ?? rawFamily.id
  }
  if (rawFamily == null || asString(rawFamily).trim() === '') return level
  const family = resolveFamily({ family: rawFamily, familyKind: rawFamily })
  return family.isMoss ? level : 'balanced'
}

const MULTI_PERSON_RE = new RegExp([
  '多人', '群像', '人群', '群体', '众人', '双人', '二人', '两人', '两位', '两名', '情侣', '夫妻',
  '几(?:个|名|位)?(?:人|人物|角色|女孩|男孩|少女|少年|女子|男子|女性|男性|朋友|孩子)',
  '一些(?:人|人物|角色)',
  '(?:[2-9]|[1-9]\\d+|[两二三四五六七八九十百]+)\\s*(?:个|名|位|只)?\\s*(?:人|人物|角色|女孩|男孩|少女|少年|女子|男子|女性|男性|朋友|孩子|模特|舞者|战士|骑士|公主|王子)',
  '\\b(?:two|three|four|five|six|seven|eight|nine|ten|several|multiple|many|a few|couple of)\\s+(?:people|persons?|girls?|boys?|women|men|characters?|figures?|models?|friends?|children|kids?)\\b',
  '\\b[2-9]\\d*\\s+(?:people|persons?|girls?|boys?|women|men|characters?|figures?|models?|friends?|children|kids?)\\b',
  '\\b[2-9]\\s*(?:girls?|boys?|women|men|people|persons?|characters?|figures?|models?)\\b',
  '\\b(?:couple|duo|trio|quartet|crowd)\\b(?!\\s+of\\b)',
  '\\bgroup of (?:people|friends|girls|boys|women|men|characters|figures)\\b',
  '\\b(?:pair|group) of (?:girls?|boys?|women|men|people|friends|characters)\\b',
  '\\b(?:friends|classmates|siblings)\\b',
].join('|'), 'i')

const FULL_BODY_RE = /全身|全身像|全身照|全身立绘|完整身体|从头到脚|双脚|双足|全身入镜|双脚入镜|\bfull[- ]body\b|\bfull[- ]length\b|\bwhole[- ]body\b|\bhead[- ]to[- ]toe\b|\bcomplete (?:body|figure)\b|\bentire body\b|\bfull figure\b|\bboth feet\b|\btwo feet\b|\bbare feet\b|\bfeet (?:visible|in frame|shown)\b/i

const PORTRAIT_RE = /头像|头肩|头肩像|头肩照|肖像|胸像|半身(?!裙|裤|衣|外套|袜)|半身像|半身照|脸部特写|面部特写|人脸特写|大头照|近景人像|\bheadshot\b|\bhead[- ]and[- ]shoulders\b|\bbust portrait\b|\bportrait\b(?!\s+(?:orientation|format|aspect|mode))|\bface close[- ]?up\b|\bclose[- ]?up portrait\b|\bupper[- ]?body portrait\b|\bhalf[- ]body\b|\bupper body\b/i

const STILL_LIFE_EXPLICIT_RE = /静物|still[- ]life/i
const OBJECT_RE = /物件|器物|摆件|物品|产品图|产品摄影|商品图|商品摄影|美食摄影|\bobjects?\b|\bitems?\b|\bproduct (?:shot|photography)\b|\btabletop arrangement\b|\bvase of flowers\b|\bfruit bowl\b|\bbowl of fruit\b|\bflowers? in a vase\b|\bbook and cup\b/i
const HUMAN_RE = /人物|女孩|男孩|女人|男人|女性|男性|少女|少年|女子|男子|角色|模特|舞者|战士|骑士|公主|王子|朋友|孩子|肖像|头像|半身|全身|人像|\b(?:people|person|persons|girls?|boys?|women|woman|men|man|child|children|lady|gentleman|characters?|models?|dancers?|warriors?|knights?|princess(?:es)?|princes?|portraits?|headshots?|couples?|friends?|figures?)\b/i
const NO_PERSON_EXPLICIT_RE = /无人物|无人(?!机|驾驶)|没有人(?:物|影|像)?|没有角色|不含(?:人物|角色)|空无一人|空房间|空镜|空景|无人迹|无角色|\bno (?:people|persons?|humans?|figures?|characters?)\b|\bno one\b|\bnobody\b|\bwithout (?:people|persons?|humans?|figures?|characters?)\b|\bempty (?:room|street|landscape|scene|interior)\b/i
const NO_PERSON_GENERIC_RE = /纯风景|自然风景|风景(?:画|照|摄影)?|\blandscape\b(?!\s+(?:orientation|format|aspect))|\bscenery\b/i

const NEG_LAYOUT_RE = /(?:不要|不用|不使用|无需|禁止|避免|别用|不采用|不需要)\s*(?:(?:使用|用|采用)?\s*(?:JSON\s*)?Layout|按照?\s*(?:JSON\s*)?Layout(?=\s*(?:输出|排版|格式|生成|$|[，,。.!?;；\n])))|\b(?:no|without|avoid|don't|do not|never)\s+(?:(?:use|using)\s+)?(?:json\s+)?layout\b/i
const POS_LAYOUT_RE = /(?:使用|输出|改为|转为|按|用|启用|采用|写成|生成)\s*(?:JSON\s*)?Layout|\b(?:use|enable|switch to|convert to|return as|generate as)\s+(?:json\s+)?layout\b|\busing\s+(?:json\s+)?layout\s+json\b|\boutput\s+(?:(?:a|the)\s+)?(?:json\s+)?layout\b|\boutput\s+as\s+(?:json\s+)?layout\b|\bLayout\s+JSON\b/i

function looksLikeLayoutJson(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text.startsWith('{')) return false
  try {
    const parsed = JSON.parse(text)
    return Boolean(parsed && typeof parsed === 'object' && parsed.summary && Array.isArray(parsed.items))
  } catch {
    return /"summary"\s*:/.test(text) && /"items"\s*:\s*\[/.test(text)
  }
}

function hasLayoutFlag(input) {
  const flags = [
    input.layout,
    input.isLayout,
    input.layoutMode,
    input.bboxStyle,
    input.bbox,
    input.layoutCanvas,
    input.requireLayout,
  ]
  if (flags.some((value) => {
    if (value === true) return true
    if (value && typeof value === 'object' && !Array.isArray(value)) return true
    return typeof value === 'string'
      && value.trim() !== ''
      && !/^(?:false|off|none|no|0)$/i.test(value.trim())
  })) return true
  // An explicitly disabled Layout flag must not be overridden by an old Layout JSON
  // in `positive`; explicit Layout requests are already represented by true flags.
  if (flags.some((value) => value === false
    || (typeof value === 'string' && /^(?:false|off|none|no|0)$/i.test(value.trim())))) return false
  if (input.outputFormat === 'layout' || input.outputFormat === 'layout-json') return true
  return null
}

function layoutTextSignal(input) {
  const values = []
  const seen = new Set()
  for (const key of TEXT_FIELDS) {
    const value = asString(input?.[key]).trim()
    if (!value || seen.has(value)) continue
    // Existing JSON is evidence only when the user did not explicitly override it.
    if ((key === 'positive' || key === 'existingPositive') && looksLikeLayoutJson(value)) continue
    seen.add(value)
    values.push(value)
  }
  let signal = null
  for (const clause of values.join('\n').split(/[。.!?;；\n]+/)) {
    if (NEG_LAYOUT_RE.test(clause)) signal = false
    else if (POS_LAYOUT_RE.test(clause)) signal = true
  }
  return signal
}

function hasLayoutSignal(input) {
  // 几何锁不是形态选择；显式退出意图也不能被画布或其他形态提示静默覆盖。
  // 锁定与退出的冲突由 runtime 在调用模型前报告，而不是在这里忽略文字要求。
  const textSignal = layoutTextSignal(input)
  if (textSignal === false) return false
  const flag = hasLayoutFlag(input)
  if (flag !== null) return flag
  if (textSignal !== null) return textSignal
  return looksLikeLayoutJson(input.positive) || looksLikeLayoutJson(input.existingPositive)
}

/** Shared Layout intent detector for runtime routing and Prompt Plan classification. */
export function detectLayoutIntent(input = {}) {
  const safe = safeInput(input)
  return hasLayoutSignal(safe)
}

/**
 * 保守场景分类。优先级：Layout 标志/请求 > 多人 > 全身/双脚 > 头肩/头像 > 静物/物件 > 无人物 > unknown。
 * 只做显式信号判断；未明确说明景别或主体的文本返回 unknown，不猜测。
 */
export function classifyScene(input = {}) {
  const safe = safeInput(input)
  const layoutDisabled = hasLayoutFlag(safe) === false || layoutTextSignal(safe) === false
  const textSource = layoutDisabled && (looksLikeLayoutJson(safe.positive) || looksLikeLayoutJson(safe.existingPositive))
    ? { ...safe, positive: '', existingPositive: '' }
    : safe
  const text = collectTextFields(textSource).join('\n')
  if (hasLayoutSignal(safe)) return 'layout'
  if (MULTI_PERSON_RE.test(text)) return 'multi-person'
  if (FULL_BODY_RE.test(text)) return 'full-body'
  if (PORTRAIT_RE.test(text)) return 'portrait'
  if (STILL_LIFE_EXPLICIT_RE.test(text)) return 'still-life'
  const humanPresent = HUMAN_RE.test(text)
  if (!humanPresent && OBJECT_RE.test(text)) return 'still-life'
  if (NO_PERSON_EXPLICIT_RE.test(text)) return 'no-person'
  if (!humanPresent && NO_PERSON_GENERIC_RE.test(text)) return 'no-person'
  return 'unknown'
}

function estimateApplicationTokens(text) {
  const source = asString(text)
  if (!source) return 0
  const cjkChars = (source.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length
  const latinWords = source
    .replace(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .length
  return Math.round(latinWords * 1.45 + cjkChars)
}

const RELATION_SIGNAL_RE = /(?:互动|对视|相视|拥抱|相拥|牵手|握住|握着|手持|拿着|抱着|牵着|扶着|靠着|捧着|托住|递过|接过|依靠|倚靠|跨坐|坐在|骑在|搭在|接触|遮挡|前后景|前景.*背景|前景遮挡|空间层次|层次关系|视线|望向|看向|interact(?:ion|ing)?|embrace|hug|kiss|holding|holds?|gaz(?:e|ing)|looking at (?:each other|one another)|between|foreground|occlusion|overlap|layers?|relationship)/i

function buildSoftBudget(input, family, scene, text) {
  const layoutIndependent = scene === 'layout'
  const textTokens = estimateApplicationTokens(text)
  if (layoutIndependent) {
    return {
      softBudget: null,
      complexity: 'layout',
      complexityReasons: ['layout-independent'],
      policy: {
        target: null,
        unit: null,
        soft: false,
        hard: false,
        supported: false,
        layoutIndependent: true,
        family: family.family,
        reason: 'layout-independent',
        textTokens,
      },
    }
  }
  if (!family.isMoss) {
    return {
      softBudget: null,
      complexity: 'untouched',
      complexityReasons: ['non-moss'],
      policy: {
        target: null,
        unit: null,
        soft: false,
        hard: false,
        supported: false,
        layoutIndependent: false,
        family: family.family,
        reason: 'non-moss-untouched',
        textTokens,
      },
    }
  }

  const rawComplexity = asString(input.complexity ?? input.sceneComplexity).trim().toLowerCase()
  const forced = ['simple', 'complex'].includes(rawComplexity)
    ? rawComplexity
    : input.complex === true ? 'complex' : input.complex === false ? 'simple' : ''
  const reasons = []
  let complex = false
  if (forced) {
    complex = forced === 'complex'
    reasons.push('explicit-complexity')
  } else {
    if (scene === 'multi-person' || scene === 'full-body') {
      complex = true
      reasons.push(`scene:${scene}`)
    }
    if (textTokens > MOSS_COMPLEX_TEXT_TOKENS) {
      complex = true
      reasons.push('text-length')
    }
    if (RELATION_SIGNAL_RE.test(text)) {
      complex = true
      reasons.push('relationship-signal')
    }
  }
  const complexity = complex ? 'complex' : 'simple'
  const target = MOSS_SOFT_BUDGETS[complexity]
  return {
    softBudget: target,
    complexity,
    complexityReasons: reasons,
    policy: {
      target,
      unit: 'application-estimated-token',
      soft: true,
      hard: false,
      supported: true,
      layoutIndependent: false,
      family: family.family,
      complexity,
      textTokens,
      complexTextThreshold: MOSS_COMPLEX_TEXT_TOKENS,
      reasons,
    },
  }
}

function buildCabinetPolicy(input, mode) {
  const raw = input.cabinetPolicy && typeof input.cabinetPolicy === 'object' && !Array.isArray(input.cabinetPolicy)
    ? input.cabinetPolicy
    : {}
  const selected = Array.isArray(input.cabinetSelection)
    ? input.cabinetSelection
    : Array.isArray(input.cabinetIds) ? input.cabinetIds : []
  const hasSelection = selected.length > 0
  const policyAllow = raw.allow === true || raw.allowed === true || raw.selection === true || raw.enabled === true
  const policyDeny = raw.allow === false || raw.allowed === false || raw.selection === false || raw.enabled === false
  const topAllow = input.allowCabinet === true || input.useCabinet === true
  const topDeny = input.allowCabinet === false || input.useCabinet === false
  const explicitInherit = raw.inherit === true || input.inheritCabinet === true
  const deny = policyDeny || topDeny
  const optIn = policyAllow || topAllow || explicitInherit || hasSelection
  const baseAllowed = mode !== 'iterate'
  const allowed = !deny && (baseAllowed || optIn)
  let reason = 'mode-allowed'
  if (deny) reason = 'explicit-deny'
  else if (mode === 'iterate' && !optIn) reason = 'iterate-default-no-inherit'
  else if (mode === 'iterate') reason = 'iterate-explicit-opt-in'
  return {
    mode,
    allowed,
    inherit: deny ? false : explicitInherit,
    selection: allowed,
    allowSelection: allowed,
    explicit: Boolean(optIn || deny),
    selectedCount: selected.length,
    reason,
  }
}

const HARD_RULE_PATTERNS = Object.freeze([
  /(?:用户|user).{0,24}(?:硬约束|明确指定|指定的|要求原样|必须保留|不得改变|不能修改|不裁剪)|硬约束|原意|红线|硬性/i,
  /触发词|触发器|lora|lyco|权重|\btrigger(?:s|[- ](?:word|token))?\b|\bweight(?:s|ing)?\b/i,
  /画内文字|画面内文字|图中文字|引用文字|要渲染的|逐字|照录|保持原语言|引号/,
  /固定交付(?:形态|结构|格式)|(?:输出|回复|响应|交付)(?:形态|结构|格式|契约)|(?:形态|结构|格式|字段|契约)(?:契约|要求|约束|必须|不得|不可|不能)|JSON\s*(?:结构|格式|契约|字段|schema)|Layout\s*(?:结构|坐标|JSON|契约|模式|输出|分工|尺寸|字段)|tag\s*串|标签顺序|分段|交付|坐标|bbox|尺寸约束|字段/i,
  /\b(?:output|response|return)\s+(?:format|schema|structure|contract)\b|\b(?:json|layout|bbox)\s+(?:schema|format|structure|contract|coordinates|dimensions|fields?)\b|\b(?:must|required|preserve|follow|comply with)\b.{0,32}\b(?:format|schema|structure|contract)\b/i,
  /忠实(?:反推|还原).{0,32}保留原图|局部迭代仅(?:改变|修改|调整).{0,32}反馈指定范围|preserve\s+(?:the\s+)?(?:original|source)\s+(?:image|composition)|only\s+change\s+(?:the\s+)?scope\s+(?:named|specified)\s+in\s+feedback/i,
])

const GROUP_ALIASES = Object.freeze({
  anatomy: 'anatomy',
  body: 'anatomy',
  pose: 'anatomy',
  portrait: 'portrait',
  headshot: 'portrait',
  fullbody: 'fullbody',
  'full-body': 'fullbody',
  multi: 'multi',
  'multi-person': 'multi',
  object: 'object',
  'still-life': 'object',
  stilllife: 'object',
  layout: 'layout',
  art: 'art',
  aesthetic: 'art',
  composition: 'art',
  emphasis: 'emphasis',
  general: 'general',
})

const GROUP_SCENES = Object.freeze({
  anatomy: ['portrait', 'full-body', 'multi-person', 'unknown', 'layout'],
  contact: ['still-life', 'portrait', 'full-body', 'multi-person', 'unknown', 'layout'],
  portrait: ['portrait', 'multi-person', 'unknown'],
  fullbody: ['full-body', 'multi-person', 'unknown'],
  multi: ['multi-person', 'unknown'],
  object: ['still-life', 'no-person', 'layout', 'unknown'],
  layout: ['layout', 'unknown'],
  art: ['*'],
  emphasis: ['*'],
  general: ['*'],
})

const DEFAULT_RULE_CATALOG = Object.freeze([
  {
    id: 'hard:user-intent',
    text: '【用户硬约束】用户指定的主体、数量、关系、服装、媒介、触发词、LoRA、权重、画内文字与排除项必须保留，不因裁剪改写。',
    hard: true,
  },
  {
    id: 'hard:form-contract',
    text: '【形态契约】遵守当前模型族的输出形态、结构与字段契约；Layout 的 JSON、坐标与尺寸契约不得裁剪。',
    hard: true,
  },
  {
    id: 'optional:anatomy',
    text: '【动作与接触】人物画面保持肢体归属、接触、承重与遮挡关系自洽。',
    optional: true,
    group: 'anatomy',
  },
  {
    id: 'optional:portrait',
    text: '【头肩聚焦】头肩与头像画面聚焦面部、发型和肩颈，不追加画外腿脚。',
    optional: true,
    group: 'portrait',
  },
  {
    id: 'optional:still-life',
    text: '【静物秩序】静物画面组织器物轮廓、材质、受光与留白。',
    optional: true,
    group: 'object',
  },
  {
    id: 'optional:art',
    text: '【艺术增强】按已选艺术强度组织构图、光色与材质，不新增未要求的对象。',
    optional: true,
    group: 'art',
    intensities: ['balanced', 'emphasis'],
  },
  {
    id: 'optional:emphasis',
    text: '【强化表现】在强调档加强主次、光色层次与材质差异，同时服从既有约束。',
    optional: true,
    group: 'emphasis',
    intensities: ['emphasis'],
  },
  {
    id: 'optional:layout',
    text: '【布局构图】Layout 画面明确元素位置、尺度与遮挡关系。',
    optional: true,
    group: 'layout',
  },
])

function normalizeRuleEntry(raw, index, source, defaults = {}) {
  let entry
  if (typeof raw === 'string') entry = { text: raw }
  else if (raw && typeof raw === 'object' && !Array.isArray(raw)) entry = raw
  else return null
  const text = asString(entry.text ?? entry.rule ?? entry.content ?? entry.value ?? entry.label).trim()
  if (!text) return null
  const when = entry.when && typeof entry.when === 'object' ? entry.when : {}
  return {
    id: asString(entry.id ?? entry.key).trim() || `${source}:${index + 1}`,
    text,
    source,
    hard: entry.hard,
    required: entry.required,
    neverTrim: entry.neverTrim,
    optional: entry.optional,
    trim: entry.trim,
    category: entry.category ?? entry.kind ?? entry.type ?? defaults.category,
    group: entry.group ?? entry.ruleGroup ?? defaults.group,
    scenes: entry.scenes ?? entry.scene ?? when.scene ?? defaults.scenes,
    intensities: entry.intensities ?? entry.intensity ?? when.intensity ?? defaults.intensities,
    excludeScenes: entry.excludeScenes ?? when.excludeScenes,
    excludeIntensities: entry.excludeIntensities ?? when.excludeIntensities,
  }
}

function isHardRule(entry) {
  if (entry.hard === true || entry.required === true || entry.neverTrim === true
    || entry.trim === false || entry.optional === false) return true
  if (entry.hard === false || entry.trim === true || entry.optional === true) return false
  const category = asString(entry.category).trim().toLowerCase()
  if (['hard', 'constraint', 'contract', 'format', 'safety', 'user', 'trigger', 'lora', 'text', 'form', 'identity', 'structure'].includes(category)) return true
  return HARD_RULE_PATTERNS.some((pattern) => pattern.test(entry.text))
}

function inferRuleGroup(entry) {
  const raw = asString(entry.group ?? entry.category).trim().toLowerCase()
  if (GROUP_ALIASES[raw]) return GROUP_ALIASES[raw]
  const source = asString(entry.source).toLowerCase()
  if (/无人\/无肢体场景不加手脚与人体词/.test(entry.text)) return 'general'
  if (/道具拓扑|物体数量、轮廓和连接关系|object topology|object count and connection/i.test(entry.text)) return 'object'
  if (/接触优先于人体评价词|握持、递接、撑扶、交叉或贴靠|hand[- ]object contact/i.test(entry.text)) return 'contact'
  if (source.includes('anatomy') || source.includes('spatial')) return 'anatomy'
  if (source.includes('artcomposition')) return 'art'
  const text = entry.text
  if (/Layout\s*(?:结构|坐标|JSON|契约|模式|输出|分工)|bbox|坐标/.test(text)) return 'layout'
  if (/静物|物件|器物|摆件|物品|产品图|商品图|still[- ]life|objects? on|product shot/i.test(text)) return 'object'
  if (/头肩|头像|肖像|胸像|半身|headshot|head[- ]and[- ]shoulders|bust portrait|portrait/i.test(text)) return 'portrait'
  if (/全身|双脚|full[- ]body|full[- ]length|whole[- ]body|both feet/i.test(text)) return 'fullbody'
  if (/多人|群像|人物互动|multi[- ]?person|group of/i.test(text)) return 'multi'
  if (/人体|肢体|关节|手|脚|接触|承重|动作|姿态|\b(?:anatomy|limbs?|poses?|hands?|feet|foot)\b/i.test(text)) return 'anatomy'
  if (/构图|光|色|材质|审美|艺术|明暗|阴影|笔触|媒介|画面|视觉|composition|light|color|material|aesthetic|art/i.test(text)) return 'art'
  return 'general'
}

function asList(value) {
  if (value == null) return null
  return Array.isArray(value) ? value : [value]
}

function sceneMatches(entry, scene) {
  const exclude = asList(entry.excludeScenes)
  if (exclude && exclude.includes(scene)) return false
  const explicit = asList(entry.scenes)
  if (explicit) {
    if (!explicit.length) return true
    return explicit.includes('*') || explicit.includes(scene)
  }
  if (scene === 'unknown') return true
  const allowed = GROUP_SCENES[inferRuleGroup(entry)] || ['*']
  return allowed.includes('*') || allowed.includes(scene)
}

function intensityMatches(entry, intensity) {
  const exclude = asList(entry.excludeIntensities)
  if (exclude && exclude.includes(intensity)) return false
  const explicit = asList(entry.intensities)
  if (explicit) return !explicit.length || explicit.includes('*') || explicit.includes(intensity)
  const group = inferRuleGroup(entry)
  if (group === 'art') return intensity !== 'base'
  if (group === 'emphasis') return intensity === 'emphasis'
  return true
}

function resolveRuleFamilyKey(rules, input, family) {
  const direct = typeof input.familyKey === 'string'
    ? input.familyKey
    : typeof input.family === 'string' ? input.family : input.family?.id
  if (direct && rules.families?.[direct]) return direct
  const kind = asString(family.kind).toLowerCase()
  if (!kind) return null
  for (const [key, value] of Object.entries(rules.families || {})) {
    if (asString(value?.kind).toLowerCase() === kind) return key
  }
  return null
}

function collectRuleEntries(input, family) {
  const collected = []
  const pushArray = (items, source) => {
    if (!Array.isArray(items)) return
    items.forEach((raw, index) => {
      const entry = normalizeRuleEntry(raw, index, source)
      if (entry) collected.push(entry)
    })
  }
  const rules = input.rules
  if (rules && !Array.isArray(rules) && typeof rules === 'object' && rules.families) {
    const key = resolveRuleFamilyKey(rules, input, family)
    const keys = key ? [key] : Object.keys(rules.families || {})
    for (const familyKey of keys) {
      const entry = rules.families[familyKey]
      pushArray(entry?.rules, `${familyKey}:rules`)
      for (const blockName of Array.isArray(entry?.sharedBlocks) ? entry.sharedBlocks : []) {
        pushArray(rules.sharedBlocks?.[blockName]?.rules, `shared:${blockName}`)
      }
    }
  } else {
    pushArray(rules, 'rules')
    pushArray(input.familyRules, 'familyRules')
    pushArray(input.family?.rules, 'family.rules')
    pushArray(input.sharedRules, 'sharedRules')
  }
  if (!collected.length) {
    DEFAULT_RULE_CATALOG.forEach((raw, index) => {
      const entry = normalizeRuleEntry(raw, index, 'builtin')
      if (entry) collected.push(entry)
    })
  }

  const splitCompositeRule = (entry) => {
    const splits = [
      { title: '【遮挡与景别】', anchor: '不通过藏手', commonGroup: 'general', specificGroup: 'anatomy', specificHard: false },
      { title: '【媒介一致】', anchor: '用户提供的触发词原样保留', commonGroup: 'art', specificGroup: 'general', specificHard: true },
      { title: '【动作与观看空间】', anchor: '用户指定的主体位置', commonGroup: 'art', specificGroup: 'general', specificHard: true },
    ]
    const rule = splits.find((candidate) => entry.text.includes(candidate.title))
    if (!rule) return [entry]
    const splitAt = entry.text.indexOf(rule.anchor)
    if (splitAt <= 0) return [entry]
    const commonText = entry.text.slice(0, splitAt).trim()
    const specificText = entry.text.slice(splitAt).trim()
    return [
      { ...entry, id: `${entry.id}:common`, originalText: entry.text, text: commonText, hard: false, required: false, neverTrim: false, trim: true, optional: true, group: rule.commonGroup },
      { ...entry, id: `${entry.id}:specific`, originalText: entry.text, text: specificText, hard: rule.specificHard, required: rule.specificHard, neverTrim: rule.specificHard, trim: !rule.specificHard, optional: !rule.specificHard, group: rule.specificGroup },
    ]
  }
  const expanded = collected.flatMap(splitCompositeRule)

  const byText = new Map()
  for (const entry of expanded) {
    const key = entry.text.replace(/\s+/g, ' ').trim().toLowerCase()
    if (!byText.has(key)) {
      byText.set(key, entry)
      continue
    }
    const previous = byText.get(key)
    if (isHardRule(entry) && !isHardRule(previous)) {
      previous.hard = true
      previous.optional = false
      previous.required = true
    }
  }
  return [...byText.values()]
}

function buildRulePlan(input, family, scene, intensity, preservePlaceholderRule) {
  const entries = collectRuleEntries(input, family)
  const rulePlan = entries.map((entry) => {
    const hard = isHardRule(entry) || (preservePlaceholderRule && /(?:占位符|placeholder)/i.test(entry.text))
    let decision
    let reason
    if (hard) {
      decision = 'keep'
      reason = 'hard-rule'
    } else if (!family.isMoss) {
      decision = 'optional'
      reason = 'non-moss-untouched'
    } else if (!sceneMatches(entry, scene)) {
      decision = 'trim'
      reason = `scene-mismatch:${scene}`
    } else if (!intensityMatches(entry, intensity)) {
      decision = 'trim'
      reason = `intensity-mismatch:${intensity}`
    } else {
      decision = 'optional'
      reason = 'optional-relevant'
    }
    return {
      id: entry.id,
      text: entry.text,
      originalText: entry.originalText || entry.text,
      decision,
      hard,
      reason,
      group: inferRuleGroup(entry),
      source: entry.source,
    }
  })
  const keep = rulePlan.filter((entry) => entry.decision === 'keep')
  const optional = rulePlan.filter((entry) => entry.decision === 'optional')
  const trim = rulePlan.filter((entry) => entry.decision === 'trim' && !entry.hard)
  return {
    keepRules: keep.map((entry) => entry.text),
    optionalRules: optional.map((entry) => entry.text),
    trimCandidates: trim.map((entry) => entry.text),
    retainedRules: rulePlan.filter((entry) => entry.decision !== 'trim').map((entry) => entry.text),
    keepRuleIds: keep.map((entry) => entry.id),
    optionalRuleIds: optional.map((entry) => entry.id),
    trimCandidateIds: trim.map((entry) => entry.id),
    rulePlan,
  }
}

const IN_IMAGE_TEXT_CUE_RE = /(?:画内文字|画面内文字|图中文字|文字内容|要渲染|写着|招牌|标题|字幕|海报)|\b(?:captions?|captioned|signs?|titles?|titled|subtitles?|lettering|inscriptions?)\b|\b(?:text\s+(?:says|reads|on)|with\s+(?:the\s+)?words|with\s+text|with\s+(?:a\s+)?(?:label|writing))\b/i
const NO_IN_IMAGE_TEXT_RE = /(?:无(?:任何)?(?:文字|文本|字样|文案)|没有(?:任何)?(?:文字|文本|字样|文案)|不(?:要|含|需要)(?:任何)?(?:文字|文本|字样|文案)|空白(?:海报|招牌|标题|标签))|\b(?:no|without)\s+(?:(?:any|other)\s+)?(?:text|words|lettering|writing|captions?|labels?|titles?|inscriptions?)\b/i
const IN_IMAGE_TEXT_PREFIX_RE = /(?:写着|写上|写成|印着|标着|画内文字|画面内文字|图中文字|文字内容|招牌|标题|字幕|文案|文字|\b(?:with\s+(?:the\s+)?words|with\s+text|with\s+writing|labels?|captions?|captioned|titles?|titled|subtitles?|signs?|inscriptions?|lettering|text)\b)\s*(?:为|是|[:：=])?\s*$/i
const IN_IMAGE_TEXT_SUBJECT_RE = /\b(?:posters?|signs?|banners?|labels?|t[- ]shirts?|chalkboards?|billboards?|notices?|inscriptions?|captions?|titles?|text)\b/i
const IN_IMAGE_TEXT_ACTION_RE = /\b(?:says|saying|reads|reading|shows|showing|displays|displaying|spells|spelling|with)\s*$/i

function collectInImageText(input) {
  let requested = false
  const values = new Set()
  for (const source of collectTextFields(input)) {
    // JSON 的 caption/title 键名不是出字要求；已有 Layout 只读取明确的 text 元素。
    if (looksLikeLayoutJson(source)) {
      try {
        const layout = JSON.parse(source)
        for (const item of layout.items) {
          if (item?.label !== 'text' || typeof item.text !== 'string' || !item.text.trim()) continue
          requested = true
          values.add(item.text)
        }
      } catch { /* 无效旧草稿仍由既有 runtime 校验，不从 schema 猜测画内文案。 */ }
      continue
    }
    const quotes = []
    const masked = source.replace(/"([^"\n]{1,160})"|“([^”\n]{1,160})”|「([^」\n]{1,160})」|『([^』\n]{1,160})』|(?<!\w)'([^'\n]{1,160})'(?!\w)/g,
      (_match, ascii, curly, corner, doubleCorner, single) => {
        quotes.push(ascii ?? curly ?? corner ?? doubleCorner ?? single)
        return `\uE000${quotes.length - 1}\uE001`
      })
    // 先遮住字面内容再分句；空格分隔的破折号/斜杠仅在明确新对象前隔开局部否定。
    const clauses = masked.split(/[。.!?;；\n,，]+|\s+[—\/]\s+(?=(?:a|an|the|another)\s)|\b(?:but|however|whereas|while)\b|\band\s+(?=(?:a|an|the|another)\s)|但是|不过|但/i)
    for (const clause of clauses) {
      let previousEnd = 0
      for (const match of clause.matchAll(/\uE000(\d+)\uE001/g)) {
        const before = clause.slice(previousEnd, match.index)
        previousEnd = match.index + match[0].length
        // 文字载体的 saying/shows 等仍是明确出字；普通对白或阅读不是画内文字证据。
        const explicitPrefix = IN_IMAGE_TEXT_PREFIX_RE.test(before)
          || (IN_IMAGE_TEXT_SUBJECT_RE.test(before) && IN_IMAGE_TEXT_ACTION_RE.test(before))
        if (NO_IN_IMAGE_TEXT_RE.test(before) || !explicitPrefix) continue
        requested = true
        values.add(quotes[Number(match[1])])
      }
      if (!NO_IN_IMAGE_TEXT_RE.test(clause) && IN_IMAGE_TEXT_CUE_RE.test(clause)) requested = true
    }
  }
  return { requested, values: [...values] }
}

function collectHardConstraints(input, text, inImageText) {
  const values = []
  const seen = new Set()
  const add = (value) => {
    const item = asString(value).trim()
    if (!item || seen.has(item)) return
    seen.add(item)
    values.push(item)
  }
  for (const key of ['triggerWords', 'triggers', 'preserveTokens']) {
    if (Array.isArray(input[key])) input[key].forEach(add)
  }
  for (const match of text.matchAll(/<[^>\n]{1,80}:[^>\n]{1,120}>/g)) add(match[0])
  for (const match of text.matchAll(/\([^()\n]{1,80}:\s*-?\d+(?:\.\d+)?\)/g)) add(match[0])
  for (const match of text.matchAll(/\[[^\[\]\n]{1,80}:\s*-?\d+(?:\.\d+)?\]/g)) add(match[0])
  for (const match of text.matchAll(/@[A-Za-z0-9_.-]{2,}/g)) add(match[0])
  inImageText.values.forEach(add)
  add(input.hardNote)
  return values
}

function buildFormContract(family, layout) {
  let shape = 'unknown'
  if (family.kind === 'NL+layout') shape = layout ? 'layout-json' : 'natural-language'
  else if (family.kind === 'NL') shape = 'natural-language'
  else if (family.kind === 'tag+NL') shape = 'tags+nl'
  else if (family.kind === 'tag') shape = 'tags'
  else if (family.kind === 'Nibbles') shape = 'nibbles'
  return {
    family: family.family,
    familyKind: family.kind || 'unknown',
    layout,
    shape,
    preserved: true,
  }
}

function hashString(value) {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code + index
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
}

/**
 * 生成稳定的 Prompt Plan。用户正文只用于分类/复杂度判断，绝不会被裁剪或改写。
 */
export function buildPromptPlan(input = {}) {
  const safe = safeInput(input)
  const family = resolveFamily(safe)
  const mode = normalizeMode(safe)
  const text = collectTextFields(safe).join('\n')
  const scene = classifyScene(safe)
  const layout = scene === 'layout'
  const requestedIntensity = normalizeIntensity(
    safe.artIntensity ?? safe.intensity ?? safe.artIntensityLevel ?? safe.artIntensityMode,
  )
  const intensityFamily = family.family === 'unknown' && !family.kind
    ? undefined
    : (family.kind || family.family)
  const intensity = resolveArtIntensity(requestedIntensity, intensityFamily)
  const intensityPolicy = {
    requested: requestedIntensity,
    level: intensity,
    effective: intensity,
    applied: family.isMoss && intensity !== 'base',
    mossOnly: true,
    tiers: [...ART_INTENSITIES],
  }
  const soft = buildSoftBudget(safe, family, scene, text)
  const cabinetPolicy = buildCabinetPolicy(safe, mode)
  const inImageText = collectInImageText(safe)
  const rules = buildRulePlan(safe, family, scene, intensity, inImageText.requested)
  const formContract = buildFormContract(family, layout)
  const hardConstraints = collectHardConstraints(safe, text, inImageText)
  const preservation = {
    userText: true,
    hardConstraints: true,
    triggers: true,
    loras: true,
    weights: true,
    inImageText: true,
    formContract: true,
    layoutContract: layout,
  }

  const dedupeBasis = {
    version: 1,
    mode,
    family: family.family,
    familyKind: family.kind || 'unknown',
    scene,
    layout,
    requestedIntensity,
    intensity,
    intensityApplied: intensityPolicy.applied,
    softBudget: soft.softBudget,
    complexity: soft.complexity,
    complexityReasons: soft.complexityReasons,
    cabinetPolicy: {
      allowed: cabinetPolicy.allowed,
      inherit: cabinetPolicy.inherit,
      selection: cabinetPolicy.selection,
      explicit: cabinetPolicy.explicit,
    },
    formContract,
    preservation,
    hardConstraints,
    keepRules: rules.keepRules,
    optionalRules: rules.optionalRules,
    trimCandidates: rules.trimCandidates,
    rulePlan: rules.rulePlan.map((entry) => ({
      id: entry.id,
      decision: entry.decision,
      hard: entry.hard,
      reason: entry.reason,
      text: entry.text,
    })),
    sourceText: text.replace(/\s+/g, ' ').trim(),
  }
  const dedupeKey = `prompt-plan:v1:${hashString(JSON.stringify(dedupeBasis))}`

  return {
    scene,
    intensity,
    keepRules: rules.keepRules,
    optionalRules: rules.optionalRules,
    trimCandidates: rules.trimCandidates,
    retainedRules: rules.retainedRules,
    softBudget: soft.softBudget,
    cabinetPolicy,
    dedupeKey,
    mode,
    family: family.family,
    familyKind: family.kind || 'unknown',
    layout,
    layoutIndependent: layout,
    complexity: soft.complexity,
    complexityReasons: soft.complexityReasons,
    softBudgetPolicy: soft.policy,
    intensityPolicy,
    requestedIntensity,
    hardConstraints,
    preservation,
    formContract,
    keepRuleIds: rules.keepRuleIds,
    optionalRuleIds: rules.optionalRuleIds,
    trimCandidateIds: rules.trimCandidateIds,
    rulePlan: rules.rulePlan,
  }
}
