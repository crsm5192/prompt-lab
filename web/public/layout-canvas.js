// Shared by the Web page and the DSH client factory. No DOM, storage or image decoding.
const PLCanvas = (() => {
  const presets = [[1024, 1024], [1024, 1536], [1536, 1024], [864, 1536], [1536, 864]]
  const fits = ['contain', 'recompose', 'stretch']
  const positive = n => Number.isSafeInteger(n) && n > 0
  const valid = n => positive(n) && n % 16 === 0
  const nearest = n => Math.max(16, Math.round(n / 16) * 16)
  const pixels = s => /^\d+$/.test(s) && positive(Number(s)) ? Number(s) : 0
  const raw = n => typeof n === 'string' || typeof n === 'number' ? String(n) : ''

  function originalSize(meta) {
    const pair = [meta?.originalWidth, meta?.originalHeight]
    return pair.every(positive) ? pair : [meta?.imageWidth, meta?.imageHeight]
  }

  function defaults(kind, saved) {
    const reverse = kind === 'reverse'
    const mode = saved?.mode === 'custom' ? 'custom' : reverse ? 'original' : 'auto'
    return {
      kind: reverse ? 'reverse' : 'gen', mode,
      width: raw(saved?.width), height: raw(saved?.height),
      locked: typeof saved?.locked === 'boolean' ? saved.locked : reverse,
      ratio: Number.isFinite(saved?.ratio) && saved.ratio > 0 ? saved.ratio : 0,
      fit: fits.includes(saved?.fit) ? saved.fit : 'contain',
    }
  }

  function describe(w, h, en) {
    let a = w, b = h
    while (b) [a, b] = [b, a % b]
    const direction = w === h ? (en ? 'Square' : '方图')
      : w > h ? (en ? 'Landscape' : '横图') : (en ? 'Portrait' : '竖图')
    return `${w / a}:${h / a} · ${direction} · ${(w * h / 1e6).toFixed(2)} MP`
  }

  function info(s, meta, en = false) {
    const [ow, oh] = originalSize(meta)
    const original = positive(ow) && positive(oh)
    const custom = s.mode === 'custom'
    const followOriginal = s.mode === 'original' && original
    const width = custom ? s.width : followOriginal ? String(nearest(ow)) : ''
    const height = custom ? s.height : followOriginal ? String(nearest(oh)) : ''
    const w = pixels(width), h = pixels(height)
    const automatic = !custom && !followOriginal
    const badWidth = !automatic && !valid(w), badHeight = !automatic && !valid(h)
    const error = badWidth && badHeight ? (en ? 'Enter width and height as positive multiples of 16.' : '请填写宽高，且均为 16 的正整数倍。')
      : badWidth ? (en ? 'Width must be a positive multiple of 16.' : '宽度须为 16 的正整数倍。')
      : badHeight ? (en ? 'Height must be a positive multiple of 16.' : '高度须为 16 的正整数倍。') : ''
    const different = s.kind === 'reverse' && custom && !error && (!original || w * oh !== h * ow)
    const fit = different ? s.fit : 'contain'
    const suggestion = error && w && h && [nearest(w), nearest(h)].every(valid) ? [nearest(w), nearest(h)] : null
    const canvas = automatic || error ? null : { width: w, height: h, fit }
    const key = automatic ? 'auto' : error ? 'invalid' : `${w}x${h}:${fit}`
    const summary = canvas ? describe(w, h, en) : ''
    const notice = followOriginal && canvas && (w !== ow || h !== oh)
      ? (en ? `Original ${ow}×${oh} aligned to the nearest multiples of 16: ${w}×${h}.`
        : `原图 ${ow}×${oh} 已对齐至最近的 16 倍数：${w}×${h}。`) : ''
    return { width, height, summary, notice, error, suggestion, different, canvas, key }
  }

  function edit(settings, action, value, meta) {
    const s = defaults(settings.kind, settings)
    const current = info(s, meta)
    if (action === 'mode' && value !== 'custom') return defaults(s.kind, { ...s, mode: value, fit: 'contain' })
    if (action === 'locked') {
      s.locked = !!value
      s.ratio = s.locked && pixels(current.height) ? pixels(current.width) / pixels(current.height) : 0
      return s
    }
    if (action === 'fit') return defaults(s.kind, { ...s, fit: value })
    if (s.mode !== 'custom') {
      s.mode = 'custom'
      s.width = current.width || s.width || '1024'
      s.height = current.height || s.height || '1536'
      const original = originalSize(meta)
      s.ratio = settings.mode === 'original' && original.every(positive) ? original[0] / original[1] : 0
    }
    // Keep a stable ratio while a field is cleared and retyped digit by digit.
    if (!s.ratio && pixels(s.height)) s.ratio = pixels(s.width) / pixels(s.height)
    if (action === 'width' || action === 'height') {
      s[action] = raw(value).trim()
      const n = pixels(s[action])
      if (s.locked && s.ratio && n) {
        if (action === 'width') s.height = String(nearest(n / s.ratio))
        else s.width = String(nearest(n * s.ratio))
      }
    } else if (action === 'swap') {
      ;[s.width, s.height] = [s.height, s.width]
      s.ratio = s.ratio ? 1 / s.ratio : 0
    } else if (action === 'preset' || action === 'align') {
      const pair = action === 'align' ? current.suggestion : value
      if (Array.isArray(pair) && pair.length === 2 && pair.every(valid)) {
        s.width = String(pair[0])
        s.height = String(pair[1])
        if (action === 'preset' || !s.locked || !s.ratio) s.ratio = pair[0] / pair[1]
      }
    }
    return s
  }

  // 只关联实际带入的结果与当前几何；替换输入后不借用上次画布或生成/反推的设置。
  function iteration(text, result, previous) {
    if (typeof text !== 'string' || !text.trimStart().startsWith('{')) return null
    let data
    try { data = JSON.parse(text) } catch { return null }
    if (!data?.summary || !Array.isArray(data.items) || !data.items.length) return null
    const key = JSON.stringify([data.bbox_coord_space, data.bbox_format, data.width, data.height,
      data.items.map(item => [item?.label, item?.bbox])])
    const source = typeof result?.positive === 'string' && text.trim() === result.positive.trim() ? result : null
    const width = data.width ?? source?.layout?.width
    const height = data.height ?? source?.layout?.height
    const size = valid(width) && valid(height) ? `${width}x${height}`
      : /^\d+\s*[x×]\s*\d+$/i.test(source?.params?.size) ? source.params.size
        : previous?.key === key ? previous.size : ''
    return { key, size, count: data.items.length }
  }

  // 编辑途中 JSON 可能短暂无效。保留上次有效的几何与选择，但只对当前有效输入提交锁。
  function iterationEdit(text, result, previous, locked, reset = false) {
    const layout = iteration(text, result, reset ? null : previous)
    const changed = layout && layout.key !== previous?.key
    return { layout, remembered: reset ? layout : layout || previous, locked: reset || !!changed || locked !== false }
  }

  function iterationOptions(layout, locked) {
    if (!layout) return {}
    if (locked === false) return { lockLayout: false }
    return { lockLayout: true, ...(layout.size ? { params: { size: layout.size } } : {}) }
  }

  // Derive all boxes from the *returned* target, never from the editable form.
  function preview(result, en = false, currentImage = null) {
    const layout = result?.layout
    if (!layout || !valid(layout.width) || !valid(layout.height) || result.validation?.valid === false) return null
    const { width, height } = layout
    let data
    try { data = JSON.parse(result.positive) } catch { return null }
    if (data?.bbox_coord_space !== 'abs_centralized' || data.bbox_format !== 'yxyx'
        || !Array.isArray(data.items) || !data.items.length || !data.summary?.caption) return null
    const boxes = []
    for (const item of data.items) {
      if (!Array.isArray(item?.bbox) || item.bbox.length !== 4 || !item.bbox.every(Number.isSafeInteger)) return null
      const [y1, x1, y2, x2] = item.bbox
      if (x1 >= x2 || y1 >= y2 || x1 < -width / 2 || y1 < -height / 2 || x2 > width / 2 || y2 > height / 2) return null
      boxes.push({ left: (x1 + width / 2) * 100 / width, top: (y1 + height / 2) * 100 / height,
        width: (x2 - x1) * 100 / width, height: (y2 - y1) * 100 / height,
        label: String(item.label || ''), caption: String(item.caption || '') })
    }
    const image = result.layoutPreview
    const fit = layout.fit || image?.fit || 'contain'
    const hasImageSize = positive(image?.sourceWidth) && positive(image?.sourceHeight)
    const sw = hasImageSize ? image.sourceWidth : layout.sourceWidth
    const sh = hasImageSize ? image.sourceHeight : layout.sourceHeight
    const key = layout.key || result.layoutKey
    let overlay = null
    // The response may arrive after another image or target was selected, even at the same size.
    if (currentImage?.id && currentImage.id === image?.imageId && currentImage.dataUrl
        && key && key === image.key && key === currentImage.key && positive(sw) && positive(sh)
        && fit !== 'recompose' && image.fit !== 'recompose') {
      const k = Math.min(width / sw, height / sh)
      const w = fit === 'stretch' ? 100 : Math.min(100, sw * k / width * 100)
      const h = fit === 'stretch' ? 100 : Math.min(100, sh * k / height * 100)
      overlay = { left: (100 - w) / 2, top: (100 - h) / 2, width: w, height: h }
    }
    return { width, height, summary: describe(width, height, en), boxes, overlay,
      full: JSON.stringify({ ...data, width, height }, null, 2) }
  }

  return Object.freeze({ presets, defaults, edit, info, preview, iteration, iterationEdit, iterationOptions })
})()
