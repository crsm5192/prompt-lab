const quotedText = /"(?:\\.|[^"\\])*"|“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|(?<![\p{L}\p{N}])'[^'\n]*'(?![\p{L}\p{N}])/gu
const nativeWeights = /(?<!\\)\[[^\[\]\r\n]+?::[^\S\r\n]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)[^\S\r\n]*\]/g
const tagSeparator = /[,\n，]/

// Protect literal text before normalizing tags or splitting on punctuation.
function maskMatches(text, pattern) {
  const matches = []
  let marker = '\u0000Q'
  while (text.includes(marker)) marker += 'Q'
  const body = text.replace(pattern, (value) => {
    matches.push(value)
    return marker + (matches.length - 1) + '\u0000'
  })
  const restore = (value) => value.replace(new RegExp(marker + '(\\d+)\\u0000', 'g'), (_, i) => matches[i])
  return { body, restore }
}

function withQuotedText(text, transform) {
  const { body, restore } = maskMatches(text, quotedText)
  return transform(body, restore)
}

const quality = /^(?:best|good|low|worst) quality$/i
const complexity = /^(?:high|low) visual complexity$/i

export function cleanNibbles(text) {
  return withQuotedText(text, (unquoted, restoreQuotes) => {
    const { body, restore } = maskMatches(unquoted, nativeWeights)
    const cleaned = body
      .replace(/(^|[\s,，])artist\s*[:：]\s*/gi, '$1@')
      .replace(/_/g, ' ')
      .replace(/\(([^()\n]+?):\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*\)/g, '$1')
      .trim()
    return restoreQuotes(restore(cleaned))
  })
}

const HARD_WEIGHT = /(?<!\\)\[[^\[\]\r\n]+?::[^\S\r\n]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)[^\S\r\n]*\]/g
const qualityWord = /\b(?:best|good|low|worst) quality\b|最佳画质|良好画质|较低画质|最低画质|(?:最高|良好な|最低|低)画質/gi
const complexityWord = /\b(?:high|low) visual complexity\b|[高低]视觉复杂度|视觉复杂度[很较]?[高低]|視覚的複雑度が[高低]い/gi
const heavyRenderTerms = [
  'subsurface scattering', 'volumetric dust', 'hyper-detailed', 'intricate details',
  'high contrast', 'deep shadows', 'dramatic lighting', 'cinematic lighting',
  'cinematic rim', 'impasto', 'cel shading', 'vivid colors', 'rich saturation',
]
const positiveNegation = /\b(?:no|without|free of|avoid|exclude)\s+(?:(?:any|all)\s+)?(?:text|typography|letters?|watermark(?:s)?|signature|logo|blur)\b|无文字|无水印|无签名|不要水印|不要文字|避免文字|排除水印/i
const artistToken = /@([A-Za-z0-9][A-Za-z0-9_.-]*(?:\s+\([A-Za-z0-9 _.'-]+\))?)/g

function addUnique(list, message) {
  if (!list.includes(message)) list.push(message)
}

export function nibblesCheck(text) {
  return withQuotedText(String(text || ''), (body) => {
    const errors = []
    const advisories = []
    const addError = (message) => addUnique(errors, message)
    const addAdvice = (message) => addUnique(advisories, message)
    const qualityHits = body.match(qualityWord) || []
    const complexityHits = body.match(complexityWord) || []
    if (qualityHits.length > 1) addError('质量档只写一次')
    if (complexityHits.length > 1) addError('视觉复杂度只写一次')

    const weights = []
    for (const match of body.matchAll(/(?<!\\)\[([^\[\]\r\n]+?)::\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*\]/g)) {
      const value = Number(match[2])
      weights.push({ content: match[1], value, raw: match[0] })
      if (value < 0) addAdvice('负权重当前版本可能不起效，排斥项请移入独立 Negative Prompt')
      if (value > 2.5) addError('权重超过建议上限 2.5，容易导致结构畸变')
      else if (value > 1.8) addAdvice('权重超过 1.8，属于高风险过载区，常规强化建议控制在 1.10–1.40')
    }
    const withoutNative = body.replace(HARD_WEIGHT, '加权文本')
    const fullWidth = withoutNative.match(/【[^】]*[:：]{1,2}\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)】|\[[^\]]*：：\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\]/)
    if (fullWidth) addError('检测到全角括号或全角冒号权重，请改为英文半角 [text::1.2]')
    const singleColon = withoutNative.match(/\[(?![^\]]*::)(?!bbox:)([^\[\]:\n]+:\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+))\]/i)
    if (singleColon) addError('方括号权重必须使用双冒号 [text::1.2]，单冒号不会生效')
    const sdWeight = withoutNative.match(/\([^()\n]+:\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\)/)
    if (sdWeight) addError('检测到传统 SD 圆括号权重，请统一改为 [text::weight]')
    const tripleParens = withoutNative.match(/\(\(\([^()]+\)\)\)/)
    if (tripleParens) addError('检测到传统 SD 多层圆括号加权，请改为 [text::1.2]')
    const naiWeight = withoutNative.match(/(?<!\[)-?[0-9]+(?:\.[0-9]+)?::[^:\n]+::/)
    if (naiWeight) addError('检测到 NAI 后置双冒号语法 w::text::，请改为 [text::w]')
    const legacyArtist = withoutNative.match(/\bartist\s*[:：]\s*[A-Za-z0-9_ ()-]+/i)
    if (legacyArtist) addError('画师前缀不要用 artist:xxx，请改为 @artist name')
    const escapedArtist = withoutNative.match(/@[^,\[\]\n]*\\[()]/)
    if (escapedArtist) addError('画师消歧括号直接保留英文圆括号 @artist (alias)，不要加反斜杠')
    const artistSyntax = body.replace(nativeWeights, '')
    const underscoreArtist = artistSyntax.match(/@[A-Za-z0-9]+_[A-Za-z0-9_]+/)
    if (underscoreArtist) addError('@artist 名称中间禁止保留下划线 _，请全部替换为空格')
    const curly = withoutNative.match(/\{+[^{}\n]{1,60}\}+/)
    if (curly) addError('检测到旧 NAI 花括号语法，请改为 [tag::1.15] 或自然语言描述')
    const negative = withoutNative.match(positiveNegation)
    if (negative) addError('正面提示词含否定排斥词，会反向激活文字或水印注意力；请移入 Negative Prompt')

    const artists = [...body.matchAll(artistToken)].map((match) => match[1].trim()).filter(Boolean)
    const uniqueArtists = [...new Set(artists.map((name) => name.toLowerCase()))]
    if (uniqueArtists.length > 5) addAdvice('画师超过 5 位，跨流派混搭容易互相抵消，建议控制在 2–5 位')
    const nonArtistWeights = weights.filter(({ content }) => !/@[A-Za-z0-9]/.test(content))
    if (nonArtistWeights.length > 5) addAdvice('非画师局部加权超过 5 处，建议只保留关键锚点')
    const heavyHits = heavyRenderTerms.filter((term) => withoutNative.toLowerCase().includes(term))
    if (uniqueArtists.length && heavyHits.length >= 4) addAdvice('画师串同时堆叠过多重光影/厚涂词，可能肘击原有画风')
    if (/\bsoft linework\b/i.test(withoutNative) && /\b(?:sharp focus|intricate details)\b/i.test(withoutNative)) addAdvice('soft linework 与 sharp focus / intricate details 同时出现，线条软硬指向存在对冲')
    if (/\b(?:portrait|close[- ]?up|upper body|bust(?: shot|[- ]up)?)\b|头像|面部特写|胸像|半身像/i.test(withoutNative)
      && /\b(?:skirt|shorts|pants|trousers|thigh[- ]?highs?|pantyhose|stockings|kneehighs|shoes|boots|sandals|sneakers|loafers|heels|barefoot|bare feet)\b|短裙|短裤|长裤|丝袜|过膝袜|连裤袜|皮鞋|靴子|凉鞋|赤脚/i.test(withoutNative)) {
      addAdvice('当前景别出现了腰线以下的服装或鞋袜词，可能把镜头拉远；请按可见裁切线删减')
    }

    const bboxBlocks = withoutNative.split(/\[\s*bbox\b/i).slice(1)
    for (const block of bboxBlocks) {
      const match = block.match(/^:\s*([^\]]+)\]([^;；\n]*)([;；]?)/)
      if (!match) { addError('局部框需写成 [bbox:x1,y1,x2,y2] 局部描述;'); break }
      const coords = match[1].split(',').map((part) => part.trim())
      if (coords.length !== 4 || !coords.every((part) => /^\d+$/.test(part))) {
        addError('bbox 坐标必须是 4 个 0–1000 的整数'); break
      }
      const [left, top, right, bottom] = coords.map(Number)
      if (left >= right || top >= bottom || right > 1000 || bottom > 1000) {
        addError('bbox 使用 0–1000 的画布坐标，左边界须小于右边界，上边界须小于下边界'); break
      }
      if (!match[2].trim()) addError('局部框后必须写可见的局部描述')
      if (!match[3]) addAdvice('bbox 局部描述建议以英文或中文分号 ; 收尾，便于后续分段')
    }
    if (/^(?:(?:\d+(?:girl|boy)s?|solo|anime illustration|(?:best|good|low|worst) quality)[\s,，]*)+$/i.test(body)) addAdvice('请补充可见的主体、动作或场景，不要只写泛化标签')
    return { valid: errors.length === 0, errors, advisories, issues: [...errors], metrics: {
      charCount: String(text || '').length, artistCount: uniqueArtists.length, weightCount: weights.length,
      bboxCount: bboxBlocks.length, qualityCount: qualityHits.length, complexityCount: complexityHits.length,
    } }
  })
}

export function nibblesIssues(text) {
  return nibblesCheck(text).errors
}

// Local assembly keeps the user's wording. The selected language affects only
// the generated header; translation and expansion belong to the LLM workflow.
export function assembleNibbles(options) {
  const { brief, medium = '', language = '', artists = '', year = '', boxes = '', size = '' } = options
  if (typeof brief !== 'string' || !brief.trim()) throw new RangeError('请填写画面描述')
  for (const value of [artists, year, boxes, size, medium, language, options.quality ?? '', options.complexity ?? '']) {
    if (typeof value !== 'string') throw new RangeError('编排字段须为文本')
  }
  if (brief.length + artists.length + boxes.length > 32000) throw new RangeError('单次编排最多支持 32000 个字符')
  if (year && !/^\d{4}$/.test(year)) throw new RangeError('年份须为四位数字')
  if (size && !/^[1-9]\d{0,4}x[1-9]\d{0,4}$/.test(size)) throw new RangeError('尺寸请用宽x高')
  if (!['', '中文', '日本語', 'English'].includes(language) || !['', 'anime', 'photo'].includes(medium)) {
    throw new RangeError('未知语言或媒介')
  }
  if ((options.quality && !quality.test(options.quality)) || (options.complexity && !complexity.test(options.complexity))) {
    throw new RangeError('未知画质或复杂度档位')
  }
  const ja = language === '日本語' || (!language && /[\u3040-\u30ff]/.test(brief))
  const zh = language === '中文' || (!language && !ja && /\p{Script=Han}/u.test(brief))
  const photo = medium === 'photo' || (!medium && /照片|摄影|写真|photograph(?:y)?\b|\bphoto\b/i.test(brief))
  const { body: artistList, restore: restoreArtist } = maskMatches(artists, nativeWeights)
  const names = artistList.split(/[,，、\n]/).map((entry) => {
    const name = entry.trim().replace(/^@+/, '').replace(/_/g, ' ').trim()
    const original = restoreArtist(name)
    return original === name && name ? '@' + name : original
  }).filter(Boolean)
  const descriptors = [options.quality, options.complexity].filter(Boolean)
  const zhWords = { 'best quality': '最佳画质', 'good quality': '良好画质', 'low quality': '较低画质', 'worst quality': '最低画质', 'high visual complexity': '高视觉复杂度', 'low visual complexity': '低视觉复杂度' }
  const jaWords = { 'best quality': '最高画質', 'good quality': '良好な画質', 'low quality': '低画質', 'worst quality': '最低画質', 'high visual complexity': '視覚的複雑度が高い', 'low visual complexity': '視覚的複雑度が低い' }
  let header
  if (zh || ja) {
    const author = names.join(zh ? ' 和 ' : ' と ')
    const media = zh ? (photo ? '摄影作品' : '动漫插画') : (photo ? '写真' : 'アニメイラスト')
    const prefix = zh ? [author && '由 ' + author, year && '于 ' + year + ' 年', (author || year) && '创作的']
      : [year && year + '年の', author && author + ' による']
    const words = zh ? zhWords : jaWords
    header = [prefix.filter(Boolean).join('') + media, ...descriptors.map((s) => words[s.toLowerCase()])].join(zh ? '，' : '、') + '。'
  } else {
    header = [photo ? 'A photograph' : 'An anime illustration', names.length && 'by ' + names.join(' and '), year && 'in ' + year,
      options.quality && 'rated as ' + options.quality, options.complexity && 'with ' + options.complexity].filter(Boolean).join(' ') + '.'
  }
  if (boxes.trim() && !/^\[bbox:/i.test(boxes.trim())) throw new RangeError('局部描述须以 [bbox:x1,y1,x2,y2] 开头')
  const positive = cleanNibbles([header, brief.trim(), boxes.trim()].filter(Boolean).join('\n\n'))
  const check = nibblesCheck(positive)
  if (check.errors.length) throw new RangeError(check.errors.join('；'))
  return { positive, negative: '', params: size ? { size } : {}, validation: check }
}

// Emphasis can span tags or weight groups. Drop only matched, unescaped pairs.
function stripNaiEmphasis(text) {
  const chars = text.split('')
  const openings = []
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i]
    if (char === '\\') {
      i++
    } else if (char === '{' || char === '[') {
      openings.push(i)
    } else if (char === '}' || char === ']') {
      const start = openings.at(-1)
      if (chars[start] === (char === '}' ? '{' : '[')) {
        chars[start] = chars[i] = ''
        openings.pop()
      }
    }
  }
  return chars.join('')
}

// Keep explicit weights on the same span in both output formats.
export function convertNai(source, profile = 'native') {
  return withQuotedText(source, (body, restoreQuotes) => {
    let restoreWeights = (value) => value
    if (profile === 'native') {
      const weights = maskMatches(body, nativeWeights)
      body = stripNaiEmphasis(weights.body)
      restoreWeights = weights.restore
    }
    const positive = []
    const metadata = new Map()
    const normalizeTag = (raw) => raw.trim()
      .replace(/^artist\s*[:：]\s*(.+)$|^artist_(.+)$/i, (_, colonName, underscoreName) => {
        const name = colonName || underscoreName
        return name.startsWith('@') || (profile === 'sd' && /[()]/.test(name)) ? name : '@' + name
      }).replace(/_/g, ' ').replace(/\s+/g, ' ').trim()

    function append(raw, weight = '') {
      let tag = raw.trim()
      if (!tag || (weight.startsWith('-') && /[1-9]/.test(weight))) return
      let magnitude = ''
      if (weight) {
        const [integer, decimal = ''] = weight.replace(/^[+-]/, '').split('.')
        const fraction = decimal.replace(/0+$/, '')
        magnitude = (integer.replace(/^0+/, '') || '0') + (fraction ? '.' + fraction : '')
      }
      if (profile === 'native' && magnitude) {
        const tags = tag.split(tagSeparator).map(normalizeTag).filter(Boolean)
        if (tags.length) positive.push('[' + tags.join(', ') + '::' + magnitude + ']')
        return
      }
      const braces = profile === 'sd' && tag.match(/^(\{+)([^{}]+)(\}+)$/)
      const depth = braces && braces[1].length === braces[3].length ? braces[1].length : 0
      if (depth) tag = braces[2].trim()
      tag = normalizeTag(tag)
      if (profile === 'sd') {
        tag = tag.replace(/(\\*)([()])/g, (_, slashes, paren) => slashes + (slashes.length % 2 ? '' : '\\') + paren)
        tag = '('.repeat(depth) + tag + ')'.repeat(depth)
        if (magnitude && magnitude !== '1') tag = '(' + tag + ':' + magnitude + ')'
      }
      if (profile === 'sd' && !weight && /^(?:anime illustration|best quality)$/i.test(tag)) return
      if (profile === 'native' && tag.toLowerCase() === 'anime illustration') return
      if (profile === 'native' && (quality.test(tag) || complexity.test(tag))) {
        const dimension = quality.test(tag) ? 'quality' : 'complexity'
        if (metadata.has(dimension) && metadata.get(dimension) !== tag.toLowerCase()) {
          throw new RangeError('原文含有冲突的质量或复杂度档位，请每个维度选一项')
        }
        metadata.set(dimension, tag.toLowerCase())
        return
      }
      positive.push(tag)
    }
    const appendPlain = (plain) => plain.split(tagSeparator).forEach((tag) => append(tag))
    let cursor = 0
    for (const match of body.matchAll(/(?<![\w.])([+-]?(?:\d+(?:\.\d*)?|\.\d+))\s*::(.*?)::/gs)) {
      appendPlain(body.slice(cursor, match.index))
      append(match[2], match[1])
      cursor = match.index + match[0].length
    }
    appendPlain(body.slice(cursor))
    const prefix = profile === 'sd' ? ['anime illustration', 'best quality']
      : ['anime illustration', metadata.get('quality'), metadata.get('complexity')].filter(Boolean)
    return { positive: restoreQuotes(restoreWeights([...prefix, ...positive].join(', '))), negative: '' }
  })
}
