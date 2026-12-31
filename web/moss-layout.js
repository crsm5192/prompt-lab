/**
 * MOSS-Image Layout 编译器 —— 把「草稿格式」编译成「模型格式」。
 *
 * 为什么需要它：官方规范里模型吃的坐标是 abs_centralized / yxyx
 * （画布中心为原点），而人（和 LLM）写草稿用的是 abs / xyxy（左上角原点）。
 * 官方明说「The model should never calculate these values itself」——
 * 算术必须由工具做，模型做必然出错。本模块与官方
 * skills/moss-image-prompt-enhancer/scripts/compile_prompt.py 语义逐行对齐。
 *
 * 来源：OpenMOSS/MOSS-Image（Apache-2.0）
 */

/** 校验失败就抛错——绝不静默修正或截断。 */
function require(cond, message) {
  if (!cond) throw new Error(message)
}

const isNum = (v) => (typeof v === 'number' && Number.isFinite(v))
  || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)))

/** 字段白名单校验：未知字段直接报错而不是悄悄丢弃（防止创意被吞）。 */
function fields(value, allowed, required, location) {
  require(value && typeof value === 'object' && !Array.isArray(value), `${location} 必须是对象`)
  const unknown = Object.keys(value).filter((k) => !allowed.has(k))
  const missing = [...required].filter((k) => !(k in value))
  require(unknown.length === 0, `${location}: 未知字段 ${unknown.sort().join(', ')}`)
  require(missing.length === 0, `${location}: 缺字段 ${missing.join(', ')}`)
}

function text(value, location) {
  require(typeof value === 'string' && value.trim() !== '', `${location} 必须是非空字符串`)
}

function strings(value, location) {
  require(Array.isArray(value), `${location} 必须是数组`)
  value.forEach((v, i) => text(v, `${location}[${i}]`))
}

function checkSize(width, height) {
  for (const [name, value] of [['width', width], ['height', height]]) {
    require(Number.isSafeInteger(value) && value > 0 && value % 16 === 0,
      `${name} 必须是 16 的正整数倍`)
  }
}

/** 只接受确定的画布尺寸；不能把推荐尺寸列表中的第一项当作实际尺寸。 */
export function parseLayoutSize(size) {
  const m = String(size || '').trim().match(/^(\d+)\s*[x×]\s*(\d+)$/i)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

/** Validate on the source grid; only round once, on the final output grid. */
function centeredBox(box, source, target, fit, location) {
  const { width, height } = target
  require(Array.isArray(box) && box.length === 4, `${location} 必须是 [x1,y1,x2,y2]`)
  require(box.every(isNum), `${location} 必须是四个有限数字`)
  let [x1, y1, x2, y2] = box.map(Number)
  require(x1 < x2 && y1 < y2, `${location} 必须是正宽高`)
  require(0 <= x1 && x2 <= source.width && 0 <= y1 && y2 <= source.height,
    `${location} 超出 ${source.width}x${source.height} 画布`)
  const sx = width / source.width, sy = height / source.height
  const k = Math.min(sx, sy)
  const dx = fit === 'stretch' ? sx : k, dy = fit === 'stretch' ? sy : k
  const left = (width - source.width * dx) / 2, top = (height - source.height * dy) / 2
  x1 = left + x1 * dx; x2 = left + x2 * dx
  y1 = top + y1 * dy; y2 = top + y2 * dy
  // 与官方一致：小数边缘先「左/上向下取整、右/下向上取整」再平移
  const fy1 = Math.floor(Number((y1).toFixed(9))) - Math.floor(height / 2)
  const fx1 = Math.floor(Number((x1).toFixed(9))) - Math.floor(width / 2)
  const fy2 = Math.ceil(Number((y2).toFixed(9))) - Math.floor(height / 2)
  const fx2 = Math.ceil(Number((x2).toFixed(9))) - Math.floor(width / 2)
  require(fy1 < fy2 && fx1 < fx2, `${location} 在导出精度下过小`)
  require(fx1 >= -width / 2 && fy1 >= -height / 2 && fx2 <= width / 2 && fy2 <= height / 2,
    `${location} 超出目标画布`)
  return [fy1, fx1, fy2, fx2]
}

/**
 * 编译一份草稿。
 * 输入两种之一：
 *   ① {"caption": "..."}                → 直接返回 caption 文本
 *   ② Layout 草稿（abs/xyxy + width/height）→ 返回单行模型 JSON
 */
export function compileLayoutDraft(draft) {
  return compileDraft(draft, draft, 'contain')
}

function compileDraft(draft, target, fit) {
  require(draft && typeof draft === 'object' && !Array.isArray(draft), '草稿必须是 JSON 对象')

  // caption 草稿：无需编译
  if ('caption' in draft && !('items' in draft)) {
    fields(draft, new Set(['caption']), ['caption'], 'Caption 草稿')
    text(draft.caption, 'caption')
    return draft.caption
  }

  const rootFields = new Set(['width', 'height', 'bbox_coord_space', 'bbox_format', 'summary', 'items'])
  fields(draft, rootFields, ['width', 'height', 'bbox_coord_space', 'bbox_format', 'summary', 'items'], 'Layout 草稿')
  checkSize(target.width, target.height)
  require(draft.bbox_coord_space === 'abs', '草稿 bbox_coord_space 必须是 abs')
  require(draft.bbox_format === 'xyxy', '草稿 bbox_format 必须是 xyxy')
  return serializeLayout(draft, (box, path) => centeredBox(box, draft, target, fit, path))
}

/** 两种输入共用结构校验与序列化，只有草稿需要平移换轴。 */
function serializeLayout(draft, formatBox) {
  const summary = draft.summary
  fields(summary, new Set(['caption', 'meta', 'canvas', 'palette']), ['caption'], 'summary')
  text(summary.caption, 'summary.caption')
  if ('canvas' in summary) {
    require(['single', 'multi_panel', 'collage'].includes(summary.canvas),
      'summary.canvas 必须是 single / multi_panel / collage')
  }
  for (const key of ['meta', 'palette']) {
    if (key in summary) strings(summary[key], `summary.${key}`)
  }

  require(Array.isArray(draft.items) && draft.items.length > 0, 'items 必须是非空扁平数组')
  const itemAllowed = new Set(['label', 'caption', 'bbox', 'text', 'tags', 'palette'])
  const compiledItems = draft.items.map((item, index) => {
    const location = `items[${index}]`
    fields(item, itemAllowed, ['label', 'caption', 'bbox'], location)
    require(['object', 'character', 'text'].includes(item.label),
      `${location}.label 必须是 object / character / text`)
    text(item.caption, `${location}.caption`)
    if (item.label === 'text') {
      require('text' in item, `${location}: text 元素必须有 text 字段`)
    }
    if ('text' in item) {
      require(item.label === 'text', `${location}.text 仅允许出现在 label=text 的画内文字项`)
      text(item.text, `${location}.text`)
    }
    for (const key of ['tags', 'palette']) {
      if (key in item) strings(item[key], `${location}.${key}`)
    }
    return { ...item, bbox: formatBox(item.bbox, `${location}.bbox`) }
  })

  const result = {
    summary,
    items: compiledItems,
    bbox_coord_space: 'abs_centralized',
    bbox_format: 'yxyx',
  }
  // 单行、紧凑、不带画布元数据（width/height 不进 prompt）
  return JSON.stringify(result)
}

/** 宽松识别：这段文本是不是一份 Layout 输出（草稿或已编译），用于自动接手。 */
export function looksLikeLayoutDraft(text) {
  if (typeof text !== 'string') return false
  const s = text.trim()
  if (!s.startsWith('{') || !s.endsWith('}')) return false
  try {
    const j = JSON.parse(s)
    return !!(j && typeof j === 'object'
      && !Array.isArray(j)
      && 'items' in j
      && 'summary' in j)
  } catch {
    return false
  }
}

/**
 * 处理模型给出的 Layout 输出，统一成「可交付」形态。
 *
 * 返回 { kind, positive, width, height } 或 null（不是 Layout）。
 *   kind='compiled'  —— 草稿(abs/xyxy)已编译为模型格式
 *   kind='model'     —— 已输出中心化坐标，校验后不再平移或换轴
 *
 * @returns {{kind:string, positive:string, width?:number, height?:number}|null}
 */
export function normalizeLayoutOutput(text, { bboxStyle = false, size, targetSize, draftSize, fit = 'contain' } = {}) {
  if (!looksLikeLayoutDraft(text)) return null
  const j = JSON.parse(text.trim())
  const target = parseLayoutSize(targetSize)
  const canvas = target || parseLayoutSize(size)
  if (bboxStyle && j.summary && typeof j.summary === 'object' && !('canvas' in j.summary)) j.summary.canvas = 'single'
  const grid = parseLayoutSize(draftSize) || target
  const changingGrid = target && (grid.width !== target.width || grid.height !== target.height)
  const declared = parseLayoutSize(size)

  // 已是模型格式：标记须成对出现。可从参数获知尺寸，但绝不从局部框猜画布大小。
  if (j.bbox_format === 'yxyx' || j.bbox_coord_space === 'abs_centralized') {
    // An already-centred prompt without its own grid cannot be remapped safely.
    require(!changingGrid, '画布换算需要 abs / xyxy 像素草稿，不接受预先中心化的坐标')
    if (target) {
      require((j.width ?? declared?.width ?? target.width) === target.width
        && (j.height ?? declared?.height ?? target.height) === target.height, `Layout 画布必须为 ${targetSize}`)
    }
    fields(j, new Set(['width', 'height', 'bbox_coord_space', 'bbox_format', 'summary', 'items']),
      ['bbox_coord_space', 'bbox_format', 'summary', 'items'], 'Layout')
    require(j.bbox_format === 'yxyx' && j.bbox_coord_space === 'abs_centralized', '模型格式必须是 abs_centralized / yxyx')
    const width = j.width ?? canvas?.width, height = j.height ?? canvas?.height
    if (width !== undefined || height !== undefined) checkSize(width, height)
    const positive = serializeLayout(j, (b, path) => {
      require(Array.isArray(b) && b.length === 4 && b.every(Number.isSafeInteger), `${path} 必须是四个整数`)
      const [y1, x1, y2, x2] = b
      require(y1 < y2 && x1 < x2, `${path} 必须是 [y_min,x_min,y_max,x_max] 且正宽高`)
      if (width !== undefined) {
        require(x1 >= -width / 2 && y1 >= -height / 2 && x2 <= width / 2 && y2 <= height / 2,
          `${path} 超出 ${width}x${height} 画布`)
      }
      return b
    })
    return { kind: 'model', positive, width, height }
  }

  // Legacy drafts may omit dimensions only when there is a single unambiguous grid.
  if (target && (j.width === undefined || j.height === undefined)) {
    require(!changingGrid && (!declared || (declared.width === target.width && declared.height === target.height)),
      '画布换算需要明确的草稿 width 和 height')
  }
  if (canvas) {
    j.width ??= canvas.width
    j.height ??= canvas.height
  }
  if (!('width' in j) || !('height' in j)) {
    return { kind: 'draft-incomplete', positive: JSON.stringify(j) }
  }
  if (target) {
    require([j.width, j.height, grid.width, grid.height].every(n => Number.isSafeInteger(n) && n > 0), '草稿画布宽高必须为正整数')
    require(BigInt(j.width) * BigInt(grid.height) === BigInt(j.height) * BigInt(grid.width),
      `Layout 草稿画布比例与 ${grid.width}x${grid.height} 不符，请按指定画布重新标注`)
  }
  const out = target || j
  const compiled = compileDraft(j, out, fit)
  if (!compiled.startsWith('{')) return { kind: 'caption', positive: compiled }
  const scaled = j.width !== out.width || j.height !== out.height
  return { kind: 'compiled', positive: compiled, width: out.width, height: out.height,
    ...(scaled ? { scaledFrom: `${j.width}x${j.height}` } : {}) }
}

// 只编译上一版。紧凑的中心坐标不含尺寸，不能借用模型新报的尺寸或用局部框反推。
export function createLayoutLock(positive, size) {
  const original = normalizeLayoutOutput(positive, { size })
  if (!original) return null
  require(original.kind !== 'draft-incomplete', '锁定 Layout 草稿需要原始 width/height 或 params.size')
  const { width, height } = original
  const base = JSON.parse(original.positive)
  // 临时序号仅在模型往返中使用，同一标签可以出现多次，不能按 label 查找并重排。
  const items = base.items.map((item, sourceIndex) => ({ ...item, sourceIndex }))
  return {
    base, size: width ? `${width}x${height}` : '', prompt: JSON.stringify({ ...base, items }),
    captionIndex: uniquePositions(base.items, 'caption'),
    boxIndex: uniquePositions(base.items, 'bbox'),
    draftIndex: original.kind === 'compiled' ? uniquePositions(JSON.parse(positive).items, 'bbox') : null,
  }
}

// 兼容没有回传临时序号的端点：用同标签内唯一的原描述或原框核对位置；
// 剩下至多一项可由排除法确定。无法确定时请求重试，不猜测文字属于哪个框。
function uniquePositions(items, key) {
  const positions = new Map()
  for (const [i, item] of items.entries()) {
    const id = JSON.stringify([item.label, item[key]])
    positions.set(id, positions.has(id) ? null : i)
  }
  return item => positions.get(JSON.stringify([item.label, item[key]]))
}

export function applyLayoutLock(lock, candidate) {
  const { base } = lock
  let edit
  try { edit = JSON.parse(candidate) } catch { throw new Error('保持 Layout 几何时必须返回 Layout JSON') }
  fields(edit, new Set(['summary', 'items', 'width', 'height', 'bbox_format', 'bbox_coord_space']), ['summary', 'items'], '锁定 Layout')
  fields(edit.summary, new Set(['caption', 'meta', 'palette', 'canvas']), ['caption'], 'summary')
  require(Array.isArray(edit.items) && edit.items.length === base.items.length,
    `保持 Layout 几何时 items 数量必须为 ${base.items.length}`)
  const { canvas, ...summary } = edit.summary
  const boxIndex = edit.bbox_format === 'yxyx' ? lock.boxIndex : edit.bbox_format === 'xyxy' ? lock.draftIndex : null
  const unresolved = new Set()
  const allowed = new Set(['sourceIndex', 'label', 'bbox', 'caption', 'text', 'tags', 'palette'])
  const items = base.items.map((original, i) => {
    const item = edit.items[i]
    fields(item, allowed, ['label', 'caption'], `items[${i}]`)
    const { sourceIndex, label, bbox, ...changes } = item
    const orderError = `items[${i}] 的顺序或 label 不符，请按原顺序保留每个 sourceIndex 和 label`
    require(label === original.label, orderError)
    if (sourceIndex !== undefined) {
      require(sourceIndex === i, orderError)
    } else {
      const matched = lock.captionIndex(item) ?? boxIndex?.(item)
      if (matched != null) require(matched === i, orderError)
      else {
        require(!unresolved.has(label), `无法核对 ${label} 元素顺序，请逐项返回原 sourceIndex`)
        unresolved.add(label)
      }
    }
    return { ...original, ...changes }
  })
  // 仅合入文字；保留原 canvas、label 和 bbox，复用编译器校验所有文字字段。
  return serializeLayout({ summary: { ...base.summary, ...summary }, items }, box => box)
}
