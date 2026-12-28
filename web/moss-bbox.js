// 两个开关共用强制 Layout 约定。模型只写左上角像素草稿，中心坐标由 moss-layout.js 编译。
export function bboxInstruction(size = '') {
  return '【MOSS bbox · Layout JSON】本次必须使用 Layout；不要输出普通段落、标签串或方括号分区文本。'
    + '在约定的 JSON 信封内，positive 直接放一个 Layout 草稿对象，不加代码块。'
    + '草稿仅含 width、height、bbox_coord_space="abs"、bbox_format="xyxy"、summary、items。'
    + (size ? `草稿画布固定为 ${size}（宽×高），所有框使用该画布的像素。此尺寸优先于文字中的尺寸，不要调整、取整或交换宽高。` : '有原图时保持原图画幅，否则按需求和构图选画幅，宽高均为 16 的正整数倍。')
    + 'params.size 写对应的 WIDTHxHEIGHT。summary.caption 写指定触发词与全局场景、构图、风格和光色；summary.canvas 用 single、multi_panel 或 collage。'
    + 'items 是非空扁平数组。每项含 label（object、character 或 text）、英文 caption 和 bbox；文字项另用 text 逐字保留原文。'
    + '将人物特征、姿态、接触和遮挡绑定到对应元素。bbox 用左上角原点的实际像素 [x1,y1,x2,y2]，'
    + '0 ≤ x1 < x2 ≤ width，0 ≤ y1 < y2 ≤ height。局部框按可见范围定位，允许重叠；全画面描述可用全图框。'
    + '不要自行平移、换轴或用千分坐标。'
}

// 只认带画布/目标/输出等显式语义的尺寸，不把物件、徽章或局部插图尺寸当成目标画布。
function requestedCanvas(value) {
  const s = String(value || '').replace(/"[^"\n]*"|“[^”\n]*”|「[^」\n]*」/g, '')
  for (const m of s.matchAll(/(?<![\d.])([1-9]\d{1,4})\s*[x×]\s*([1-9]\d{1,4})(?!\d)/gi)) {
    if (Number(m[1]) % 16 || Number(m[2]) % 16) continue
    const before = s.slice(Math.max(0, m.index - 32), m.index).split(/[,，。;；\n]/).pop()
    const after = s.slice(m.index + m[0].length).trimStart()
    if (/(?:不要|不用|避免|原图|局部|\b(?:not|avoid|original|source)\b)\s*(?:使用|用|尺寸|size|:|：|为|的|\s)*$/i.test(before)
        || /^(?:的\s*)?(?:插图|局部|缩略图|inset|thumbnail|icon|panel)\b/i.test(after)) continue
    const size = `${m[1]}x${m[2]}`
    if (/(?:画布|目标|输出|改用|改为|\b(?:target|output|canvas)\b)\s*(?:尺寸|大小|size|:|：|为|\s)*$/i.test(before)
        || /^(?:的\s*)?(?:画布|canvas\b)/i.test(after)) return size
  }
  return ''
}

const pixel = n => Number.isSafeInteger(n) && n > 0
const align = n => Math.max(16, Math.round(n / 16) * 16)

/** Separate the model's pixel grid from the output grid, including during repairs. */
export function bboxPlan(payload, image) {
  const canvas = payload.layoutCanvas
  const fit = canvas?.fit || 'contain'
  const meta = image && payload.imageB64 ? payload.imageMeta : null
  const source = pixel(image?.imageWidth) && pixel(image?.imageHeight) ? image : meta
  const w = source?.imageWidth, h = source?.imageHeight
  const known = pixel(w) && pixel(h)
  const ow = meta?.originalWidth, oh = meta?.originalHeight
  // Only a proportional downscale (±0.5 px per axis) can describe this upload.
  const original = known && meta?.imageResized === true && pixel(ow) && pixel(oh) && ow >= w && oh >= h
    && (meta.imageWidth === undefined || meta.imageWidth === w) && (meta.imageHeight === undefined || meta.imageHeight === h)
    && Math.abs(w * oh - h * ow) <= (ow + oh) / 2 && pixel(align(ow)) && pixel(align(oh))
  const targetSize = canvas ? `${canvas.width}x${canvas.height}`
    : requestedCanvas(payload.hardNote) || requestedCanvas(image ? payload.note : payload.brief)
      || (known ? `${align(original ? ow : w)}x${align(original ? oh : h)}` : '')
  const draftSize = known && fit !== 'recompose' ? `${w}x${h}` : targetSize
  return { targetSize, draftSize, fit, ...(known ? { sourceWidth: w, sourceHeight: h } : {}),
    key: canvas ? `${targetSize}:${fit}` : 'auto' }
}

export function bboxTargetSize(payload, image) {
  return bboxPlan(payload, image).targetSize
}
